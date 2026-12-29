'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SKILL_MD_BYTES = 32 * 1024;
const MAX_PLUGIN_JSON_BYTES = 32 * 1024;
const MAX_RULE_FILE_BYTES = 64 * 1024;
const MAX_ACTION_PAYLOAD_BYTES = 32 * 1024;
const MAX_DESCRIPTION_CHARS = 360;
const DORMANT_THRESHOLD_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const VALID_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const MUTABLE_SKILL_SCOPES = new Set(['user', 'agents', 'workspace', 'workspace-gemini']);
const RULE_FILE_EXT_RE = /\.(?:md|js|mjs|cjs|py|sh|ps1|bat|cmd)$/i;
const WINDOWS_ABS_PATH_RE = /[A-Za-z]:[\\/][^\s'"`<>|;]+/g;
const UNC_PATH_RE = /\\\\[^\s'"`<>|;]+/g;
const UNIX_ABS_PATH_RE = /\/(?:Users|home|var|tmp|private|etc|opt|mnt|Volumes)\/[^\s'"`<>|;]+/g;

function normalizeForCompare(p, platform = process.platform) {
  const resolved = path.resolve(String(p || ''));
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathWithinRoot(rootReal, targetReal, platform = process.platform) {
  if (!rootReal || !targetReal) return false;
  const r = normalizeForCompare(rootReal, platform);
  const t = normalizeForCompare(targetReal, platform);
  if (t === r) return true;
  const prefix = r.endsWith(path.sep) ? r : r + path.sep;
  return t.startsWith(prefix);
}

function isSafeItemId(raw) {
  if (typeof raw !== 'string') return false;
  const id = raw.trim();
  if (!id || id !== raw) return false;
  if (id === '.' || id === '..') return false;
  return VALID_ID_RE.test(id);
}

function resolveSkillsManagerRoots(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let geminiRoot = '';
  if (typeof opts.geminiRoot === 'string' && opts.geminiRoot.trim()) {
    geminiRoot = path.resolve(opts.geminiRoot.trim());
  } else {
    const rawAgDir =
      typeof opts.agDir === 'string' && opts.agDir.trim()
        ? opts.agDir.trim()
        : typeof process.env.AG_DIR === 'string'
          ? process.env.AG_DIR.trim()
          : '';
    if (rawAgDir) {
      const absAg = path.resolve(rawAgDir);
      geminiRoot =
        path.basename(absAg).toLowerCase() === 'antigravity' ? path.dirname(absAg) : absAg;
    } else {
      geminiRoot = path.join(os.homedir(), '.gemini');
    }
  }
  const isCustomRoot = Boolean(
    (typeof opts.geminiRoot === 'string' && opts.geminiRoot.trim()) ||
      (typeof opts.agDir === 'string' && opts.agDir.trim()) ||
      (typeof process.env.AG_DIR === 'string' && process.env.AG_DIR.trim())
  );
  const agentsRoot =
    typeof opts.agentsRoot === 'string' && opts.agentsRoot.trim()
      ? path.resolve(opts.agentsRoot.trim())
      : isCustomRoot
        ? path.join(path.dirname(geminiRoot), '.agents')
        : path.join(os.homedir(), '.agents');

  let workspacePath = '';
  if (typeof opts.workspacePath === 'string' && opts.workspacePath.trim()) {
    const candidate = path.resolve(opts.workspacePath.trim());
    try {
      const st = fs.statSync(candidate);
      if (st && st.isDirectory()) {
        workspacePath = candidate;
      }
    } catch {}
  }
  return { geminiRoot, agentsRoot, workspacePath };
}

function readBoundedFileUtf8(filePath, maxBytes) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    if (!st || !st.isFile()) return null;
    const totalBytes = Number(st.size) || 0;
    const toRead = Math.min(totalBytes, maxBytes);
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const n = fs.readSync(fd, buf, offset, toRead - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return {
      text: buf.subarray(0, offset).toString('utf8'),
      bytes: totalBytes,
      mtimeMs: Number.isFinite(Number(st.mtimeMs)) ? Math.trunc(Number(st.mtimeMs)) : 0,
      truncated: totalBytes > maxBytes
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function estimateFullTokens(bytes) {
  const n = Number(bytes) || 0;
  if (!(n > 0)) return 0;
  return Math.max(10, Math.round(n / 3.6));
}

function estimateCatalogTokens(name, description) {
  const nm = String(name || '');
  const desc = String(description || '');
  return Math.max(12, Math.round((nm.length + desc.length + 24) / 3.6));
}

function stripYamlScalarQuotes(raw) {
  const s = String(raw || '').trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s
      .slice(1, -1)
      .replace(/\\n/g, ' ')
      .replace(/\\t/g, ' ')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .trim();
  }
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'").trim();
  }
  return s;
}

function normalizeDescriptionText(raw) {
  const collapsed = String(raw || '')
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= MAX_DESCRIPTION_CHARS) return collapsed;
  return collapsed.slice(0, MAX_DESCRIPTION_CHARS - 1).trimEnd() + '\u2026';
}

function stripLightMarkdownInline(raw) {
  return String(raw || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFallbackProseParagraph(bodyText) {
  const lines = String(bodyText || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  let inFence = false;
  const para = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      if (para.length > 0) break;
      continue;
    }
    if (inFence) continue;
    if (!trimmed) {
      if (para.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      if (para.length > 0) break;
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      if (para.length > 0) break;
      continue;
    }
    if (/^<\s*[a-z!/]/i.test(trimmed) && para.length === 0) {
      continue;
    }
    const cleanLine = trimmed.replace(/^>\s*/, '').replace(/^[-*+]\s+/, '');
    if (cleanLine) {
      para.push(cleanLine);
      if (para.join(' ').length >= MAX_DESCRIPTION_CHARS) break;
    }
  }
  return normalizeDescriptionText(stripLightMarkdownInline(para.join(' ')));
}

function parseYamlFrontmatterFields(fmText) {
  const lines = String(fmText || '')
    .replace(/\r\n/g, '\n')
    .split('\n');
  const fields = Object.create(null);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const match = /^([ \t]*)([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) {
      i += 1;
      continue;
    }
    const keyIndent = match[1].length;
    const key = match[2].toLowerCase();
    const rest = match[3].trim();
    if (keyIndent > 0) {
      i += 1;
      continue;
    }
    if (/^[>|][+-]?\d*[+-]?$/.test(rest)) {
      const isFolded = rest.startsWith('>');
      const blockLines = [];
      let minIndent = Infinity;
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          blockLines.push('');
          i += 1;
          continue;
        }
        const indentMatch = /^([ \t]*)/.exec(nextLine);
        const curIndent = indentMatch ? indentMatch[1].length : 0;
        if (curIndent <= keyIndent) break;
        if (curIndent < minIndent) minIndent = curIndent;
        blockLines.push(nextLine);
        i += 1;
      }
      const trimIndent = Number.isFinite(minIndent) ? minIndent : 0;
      const stripped = blockLines.map((ln) => (ln.trim() ? ln.slice(trimIndent) : ''));
      while (stripped.length > 0 && stripped[stripped.length - 1] === '') stripped.pop();
      const joined = isFolded
        ? stripped
            .map((ln) => ln.trim())
            .filter(Boolean)
            .join(' ')
        : stripped.join('\n').trim();
      fields[key] = joined;
      continue;
    }
    if (!rest) {
      const contLines = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          i += 1;
          continue;
        }
        const indentMatch = /^([ \t]*)/.exec(nextLine);
        const curIndent = indentMatch ? indentMatch[1].length : 0;
        if (curIndent <= keyIndent) break;
        contLines.push(nextLine.trim());
        i += 1;
      }
      fields[key] = stripYamlScalarQuotes(contLines.join(' '));
      continue;
    }
    const parts = [rest];
    const isQuoted =
      (rest.startsWith('"') && rest.endsWith('"') && rest.length >= 2) ||
      (rest.startsWith("'") && rest.endsWith("'") && rest.length >= 2);
    i += 1;
    if (!isQuoted) {
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) break;
        const indentMatch = /^([ \t]*)/.exec(nextLine);
        const curIndent = indentMatch ? indentMatch[1].length : 0;
        if (curIndent <= keyIndent) break;
        parts.push(nextLine.trim());
        i += 1;
      }
    }
    fields[key] = stripYamlScalarQuotes(parts.join(' '));
  }
  return fields;
}

function parseSkillMarkdown(content, fallbackName = '') {
  const clean = String(content || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n');
  let name = String(fallbackName || '').trim();
  let description = '';
  let body = clean;

  if (clean.startsWith('---\n') || clean === '---') {
    const rest = clean.slice(4);
    const lines = rest.split('\n');
    let endIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const t = lines[i].trim();
      if (t === '---' || t === '...') {
        endIdx = i;
        break;
      }
    }
    if (endIdx >= 0) {
      const fmText = lines.slice(0, endIdx).join('\n');
      body = lines.slice(endIdx + 1).join('\n');
      const fields = parseYamlFrontmatterFields(fmText);
      if (fields.name) name = fields.name.trim();
      if (fields.description) description = normalizeDescriptionText(fields.description);
    }
  }
  if (!description) {
    description = extractFallbackProseParagraph(body);
  }
  return {
    name: name || String(fallbackName || '').trim(),
    description
  };
}

function normalizeSkillUsageMap(options = {}) {
  const lookup = new Map();
  const mergeRecord = (rawName, rawRec) => {
    const cleanName = String(rawName || '').trim();
    if (!cleanName) return;
    const count = Math.max(0, Math.round(Number(rawRec?.count ?? rawRec?.usageCount ?? 0) || 0));
    let lastUsedAtMs = Number(rawRec?.lastUsedAtMs ?? rawRec?.lastUsedAt ?? 0);
    if (!Number.isFinite(lastUsedAtMs) || lastUsedAtMs <= 0) {
      lastUsedAtMs = 0;
      const byDate = rawRec?.byDate;
      if (byDate && typeof byDate === 'object') {
        let maxDateKey = '';
        for (const [dk, cnt] of Object.entries(byDate)) {
          if (!(Number(cnt) > 0)) continue;
          if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && dk > maxDateKey) {
            maxDateKey = dk;
          }
        }
        if (maxDateKey) {
          const parsed = Date.parse(`${maxDateKey}T12:00:00Z`);
          if (Number.isFinite(parsed) && parsed > 0) lastUsedAtMs = parsed;
        }
      }
    }
    const keys = [cleanName, cleanName.toLowerCase()];
    for (const k of keys) {
      const prev = lookup.get(k);
      if (!prev) {
        lookup.set(k, {
          count,
          lastUsedAtMs: lastUsedAtMs > 0 ? Math.trunc(lastUsedAtMs) : null
        });
      } else {
        prev.count = Math.max(prev.count, count);
        if (lastUsedAtMs > 0 && (!prev.lastUsedAtMs || lastUsedAtMs > prev.lastUsedAtMs)) {
          prev.lastUsedAtMs = Math.trunc(lastUsedAtMs);
        }
      }
    }
  };

  const rawMap = options?.skillUsageMap;
  if (rawMap instanceof Map) {
    for (const [k, v] of rawMap.entries()) mergeRecord(k, v);
  } else if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
    for (const [k, v] of Object.entries(rawMap)) mergeRecord(k, v);
  }
  if (Array.isArray(options?.topSkills)) {
    for (const entry of options.topSkills) {
      if (entry && typeof entry === 'object' && entry.name) {
        mergeRecord(entry.name, entry);
      }
    }
  }
  return lookup;
}

function lookupSkillUsage(usageLookup, id, displayName) {
  const candidates = [
    id,
    String(id || '').toLowerCase(),
    displayName,
    String(displayName || '').toLowerCase()
  ];
  for (const key of candidates) {
    if (!key) continue;
    const hit = usageLookup.get(key);
    if (hit) return hit;
  }
  return { count: 0, lastUsedAtMs: null };
}

function readDisabledPluginsMap(geminiRoot) {
  const disabledSet = new Set();
  const cfgPath = path.join(geminiRoot, 'config', 'config.json');
  try {
    const lst = fs.lstatSync(cfgPath);
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) return disabledSet;
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const parsed = JSON.parse(raw);
    const plugins = parsed && typeof parsed === 'object' ? parsed.plugins : null;
    if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return disabledSet;
    for (const [pluginName, val] of Object.entries(plugins)) {
      if (!pluginName) continue;
      if (val === false || (val && typeof val === 'object' && val.enabled === false)) {
        disabledSet.add(pluginName);
      }
    }
  } catch {}
  return disabledSet;
}

function scanSkillsDirectory({ dirPath, rootBoundary, scope, vaulted, usageLookup, nowMs }) {
  const items = [];
  let rootReal = '';
  let dirReal = '';
  try {
    const lst = fs.lstatSync(dirPath);
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return items;
    rootReal = fs.realpathSync(rootBoundary);
    dirReal = fs.realpathSync(dirPath);
    if (!isPathWithinRoot(rootReal, dirReal)) return items;
  } catch {
    return items;
  }

  let entries = [];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return items;
  }

  for (const ent of entries) {
    const id = ent.name;
    if (!isSafeItemId(id)) continue;
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const skillDir = path.join(dirPath, id);
    let isSymlinkDir = false;
    let dirMtimeMs = 0;
    try {
      const dLst = fs.lstatSync(skillDir);
      isSymlinkDir = Boolean(dLst && dLst.isSymbolicLink());
      const dSt = fs.statSync(skillDir);
      if (!dSt || !dSt.isDirectory()) continue;
      dirMtimeMs = Number.isFinite(Number(dSt.mtimeMs)) ? Math.trunc(Number(dSt.mtimeMs)) : 0;
      const skillDirReal = fs.realpathSync(skillDir);
      if (!isPathWithinRoot(dirReal, skillDirReal) && isSymlinkDir) {
        continue;
      }
    } catch {
      continue;
    }

    const skillMdPath = path.join(skillDir, 'SKILL.md');
    let mdRead = null;
    try {
      const mLst = fs.lstatSync(skillMdPath);
      if (!mLst || mLst.isSymbolicLink() || !mLst.isFile()) continue;
      const mdReal = fs.realpathSync(skillMdPath);
      if (!isPathWithinRoot(dirReal, mdReal)) continue;
      mdRead = readBoundedFileUtf8(skillMdPath, MAX_SKILL_MD_BYTES);
    } catch {
      continue;
    }
    if (!mdRead) continue;

    const parsed = parseSkillMarkdown(mdRead.text, id);
    const displayName = parsed.name || id;
    const description = parsed.description || '';
    const mtimeMs = Math.max(mdRead.mtimeMs, dirMtimeMs);
    const usage = lookupSkillUsage(usageLookup, id, displayName);
    const lastUsedAtMs = usage.lastUsedAtMs;
    const anchorMs = lastUsedAtMs || mtimeMs || nowMs;
    const dormantDays = Math.max(0, Math.floor((nowMs - anchorMs) / DAY_MS));
    const canVault = scope !== 'builtin' && !isSymlinkDir;

    items.push({
      kind: 'skill',
      scope,
      id,
      name: displayName,
      description,
      status: vaulted ? 'vaulted' : 'active',
      enabled: !vaulted,
      canVault,
      canToggle: false,
      isSelf: false,
      readOnly: !canVault,
      bytes: mdRead.bytes,
      estimatedTokens: estimateFullTokens(mdRead.bytes),
      catalogTokens: estimateCatalogTokens(displayName, description),
      mtimeMs,
      usageCount: usage.count,
      lastUsedAtMs,
      dormantDays,
      isDormant: dormantDays >= DORMANT_THRESHOLD_DAYS
    });
  }
  return items;
}

function scanPluginRuleFootprint(pluginDir, pluginDirReal) {
  const rulesDir = path.join(pluginDir, 'rules');
  let ruleFilesCount = 0;
  let totalBytes = 0;
  try {
    const rLst = fs.lstatSync(rulesDir);
    if (!rLst || rLst.isSymbolicLink() || !rLst.isDirectory()) {
      return { ruleFilesCount: 0, ruleBytes: 0, ruleTokens: 0 };
    }
    const rReal = fs.realpathSync(rulesDir);
    if (!isPathWithinRoot(pluginDirReal, rReal)) {
      return { ruleFilesCount: 0, ruleBytes: 0, ruleTokens: 0 };
    }
    for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      if (!RULE_FILE_EXT_RE.test(ent.name)) continue;
      const full = path.join(rulesDir, ent.name);
      try {
        const fLst = fs.lstatSync(full);
        if (!fLst || fLst.isSymbolicLink() || !fLst.isFile()) continue;
        const size = Math.min(Number(fLst.size) || 0, MAX_RULE_FILE_BYTES * 8);
        ruleFilesCount += 1;
        totalBytes += size;
      } catch {}
    }
  } catch {}
  return {
    ruleFilesCount,
    ruleBytes: totalBytes,
    ruleTokens: estimateFullTokens(totalBytes)
  };
}

function scanPluginsDirectory({ geminiRoot, nowMs }) {
  const items = [];
  const pluginsDir = path.join(geminiRoot, 'config', 'plugins');
  let geminiReal = '';
  let pluginsReal = '';
  try {
    const pLst = fs.lstatSync(pluginsDir);
    if (!pLst || pLst.isSymbolicLink() || !pLst.isDirectory()) return items;
    geminiReal = fs.realpathSync(geminiRoot);
    pluginsReal = fs.realpathSync(pluginsDir);
    if (!isPathWithinRoot(geminiReal, pluginsReal)) return items;
  } catch {
    return items;
  }

  const disabledSet = readDisabledPluginsMap(geminiRoot);
  let entries = [];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return items;
  }

  for (const ent of entries) {
    const id = ent.name;
    if (!isSafeItemId(id)) continue;
    if (!ent.isDirectory()) continue;
    const pluginDir = path.join(pluginsDir, id);
    let pluginDirReal = '';
    let dirMtimeMs = 0;
    try {
      const dLst = fs.lstatSync(pluginDir);
      if (!dLst || dLst.isSymbolicLink() || !dLst.isDirectory()) continue;
      pluginDirReal = fs.realpathSync(pluginDir);
      if (!isPathWithinRoot(pluginsReal, pluginDirReal)) continue;
      dirMtimeMs = Number.isFinite(Number(dLst.mtimeMs)) ? Math.trunc(Number(dLst.mtimeMs)) : 0;
    } catch {
      continue;
    }

    const manifestPath = path.join(pluginDir, 'plugin.json');
    let manifestRead = null;
    try {
      const mLst = fs.lstatSync(manifestPath);
      if (!mLst || mLst.isSymbolicLink() || !mLst.isFile()) continue;
      const mReal = fs.realpathSync(manifestPath);
      if (!isPathWithinRoot(pluginDirReal, mReal)) continue;
      manifestRead = readBoundedFileUtf8(manifestPath, MAX_PLUGIN_JSON_BYTES);
    } catch {
      continue;
    }
    if (!manifestRead) continue;

    let manifest = {};
    try {
      const parsed = JSON.parse(manifestRead.text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        manifest = parsed;
      }
    } catch {
      continue;
    }

    const manifestName = typeof manifest.name === 'string' ? manifest.name.trim() : '';
    const displayName = manifestName || id;
    const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
    const description = normalizeDescriptionText(
      typeof manifest.description === 'string' ? manifest.description : ''
    );
    const isSelf = id === 'context-viewer' || manifestName === 'context-viewer';
    const enabled = !disabledSet.has(id);
    const mtimeMs = Math.max(manifestRead.mtimeMs, dirMtimeMs);
    const dormantDays = Math.max(0, Math.floor((nowMs - (mtimeMs || nowMs)) / DAY_MS));
    const footprint = scanPluginRuleFootprint(pluginDir, pluginDirReal);

    items.push({
      kind: 'plugin',
      scope: 'plugin',
      id,
      name: displayName,
      version,
      description,
      status: enabled ? 'active' : 'disabled',
      enabled,
      canVault: false,
      canToggle: !isSelf,
      isSelf,
      readOnly: isSelf,
      ruleFilesCount: footprint.ruleFilesCount,
      bytes: footprint.ruleBytes,
      estimatedTokens: footprint.ruleTokens,
      catalogTokens: footprint.ruleTokens,
      mtimeMs,
      usageCount: null,
      lastUsedAtMs: null,
      dormantDays,
      isDormant: false
    });
  }
  return items;
}

function listSkillsAndPlugins(options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const { geminiRoot, agentsRoot, workspacePath } = resolveSkillsManagerRoots(options);
  const usageLookup = normalizeSkillUsageMap(options);

  const skillScopes = [
    {
      dirPath: path.join(geminiRoot, 'config', 'skills'),
      rootBoundary: geminiRoot,
      scope: 'user',
      vaulted: false
    },
    {
      dirPath: path.join(agentsRoot, 'skills'),
      rootBoundary: agentsRoot,
      scope: 'agents',
      vaulted: false
    },
    ...(workspacePath
      ? [
          {
            dirPath: path.join(workspacePath, '.agents', 'skills'),
            rootBoundary: workspacePath,
            scope: 'workspace',
            vaulted: false
          },
          {
            dirPath: path.join(workspacePath, '.gemini', 'skills'),
            rootBoundary: workspacePath,
            scope: 'workspace-gemini',
            vaulted: false
          }
        ]
      : []),
    {
      dirPath: path.join(geminiRoot, 'antigravity', 'builtin', 'skills'),
      rootBoundary: geminiRoot,
      scope: 'builtin',
      vaulted: false
    },
    {
      dirPath: path.join(geminiRoot, 'config', 'skills-vault'),
      rootBoundary: geminiRoot,
      scope: 'user',
      vaulted: true
    },
    {
      dirPath: path.join(agentsRoot, 'skills-vault'),
      rootBoundary: agentsRoot,
      scope: 'agents',
      vaulted: true
    },
    ...(workspacePath
      ? [
          {
            dirPath: path.join(workspacePath, '.agents', 'skills-vault'),
            rootBoundary: workspacePath,
            scope: 'workspace',
            vaulted: true
          },
          {
            dirPath: path.join(workspacePath, '.gemini', 'skills-vault'),
            rootBoundary: workspacePath,
            scope: 'workspace-gemini',
            vaulted: true
          }
        ]
      : [])
  ];

  const skills = [];
  for (const spec of skillScopes) {
    const found = scanSkillsDirectory({ ...spec, usageLookup, nowMs });
    for (let i = 0; i < found.length; i += 1) {
      skills.push(found[i]);
    }
  }
  skills.sort((a, b) => b.dormantDays - a.dormantDays || a.name.localeCompare(b.name));

  const plugins = scanPluginsDirectory({ geminiRoot, nowMs });
  plugins.sort((a, b) => Number(b.isSelf) - Number(a.isSelf) || a.name.localeCompare(b.name));

  let activeSkillsCount = 0;
  let vaultedSkillsCount = 0;
  let builtinSkillsCount = 0;
  let dormantSkillsCount = 0;
  let activeCatalogTokens = 0;
  let activeFullTokens = 0;
  let savedCatalogTokens = 0;
  let savedFullTokens = 0;

  for (const sk of skills) {
    if (sk.scope === 'builtin') builtinSkillsCount += 1;
    if (sk.status === 'vaulted') {
      vaultedSkillsCount += 1;
      savedCatalogTokens += sk.catalogTokens;
      savedFullTokens += sk.estimatedTokens;
    } else {
      activeSkillsCount += 1;
      activeCatalogTokens += sk.catalogTokens;
      activeFullTokens += sk.estimatedTokens;
      if (sk.isDormant) dormantSkillsCount += 1;
    }
  }

  let enabledPluginsCount = 0;
  let disabledPluginsCount = 0;
  let activePluginRuleTokens = 0;
  let savedPluginRuleTokens = 0;
  for (const pl of plugins) {
    if (pl.enabled) {
      enabledPluginsCount += 1;
      activePluginRuleTokens += pl.estimatedTokens;
    } else {
      disabledPluginsCount += 1;
      savedPluginRuleTokens += pl.estimatedTokens;
    }
  }

  return {
    ok: true,
    scannedAt: nowMs,
    summary: {
      activeSkillsCount,
      vaultedSkillsCount,
      builtinSkillsCount,
      dormantSkillsCount,
      activeCatalogTokens,
      activeFullTokens,
      savedCatalogTokens,
      savedFullTokens,
      pluginsCount: plugins.length,
      enabledPluginsCount,
      disabledPluginsCount,
      activePluginRuleTokens,
      savedPluginRuleTokens,
      hasWorkspace: Boolean(workspacePath)
    },
    skills,
    plugins,
    items: [...skills, ...plugins]
  };
}

function resolveScopeDirs(scope, roots) {
  if (scope === 'user') {
    return {
      scopeRoot: roots.geminiRoot,
      activeDir: path.join(roots.geminiRoot, 'config', 'skills'),
      vaultDir: path.join(roots.geminiRoot, 'config', 'skills-vault')
    };
  }
  if (scope === 'agents') {
    return {
      scopeRoot: roots.agentsRoot,
      activeDir: path.join(roots.agentsRoot, 'skills'),
      vaultDir: path.join(roots.agentsRoot, 'skills-vault')
    };
  }
  if (scope === 'workspace') {
    if (!roots.workspacePath) return null;
    return {
      scopeRoot: roots.workspacePath,
      activeDir: path.join(roots.workspacePath, '.agents', 'skills'),
      vaultDir: path.join(roots.workspacePath, '.agents', 'skills-vault')
    };
  }
  if (scope === 'workspace-gemini') {
    if (!roots.workspacePath) return null;
    return {
      scopeRoot: roots.workspacePath,
      activeDir: path.join(roots.workspacePath, '.gemini', 'skills'),
      vaultDir: path.join(roots.workspacePath, '.gemini', 'skills-vault')
    };
  }
  return null;
}

function checkAncestorsNotSymlink(targetDir, stopRoot) {
  const stopNorm = normalizeForCompare(stopRoot);
  let cur = path.resolve(targetDir);
  let guard = 0;
  while (guard < 32) {
    guard += 1;
    try {
      const lst = fs.lstatSync(cur);
      if (lst && lst.isSymbolicLink()) return false;
    } catch (err) {
      if (err && err.code !== 'ENOENT') return false;
    }
    if (normalizeForCompare(cur) === stopNorm) return true;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return true;
}

function invalidateCollectorEnvInventory(roots, options = {}) {
  try {
    const collector = options.collector || require('./meter-collector');
    if (typeof collector.invalidateContextEnvInventoryCache === 'function') {
      collector.invalidateContextEnvInventoryCache();
    }
    if (typeof collector.collectContextEnvInventory === 'function') {
      const hasCustomRoot = Boolean(options.geminiRoot || options.agentsRoot || options.agDir);
      collector.collectContextEnvInventory({
        force: true,
        ...(hasCustomRoot ? { geminiRoot: roots.geminiRoot, agentsRoot: roots.agentsRoot } : {})
      });
    }
  } catch {}
}

function setSkillVaultState(params = {}, options = {}) {
  const scope = typeof params?.scope === 'string' ? params.scope.trim() : '';
  const id = typeof params?.id === 'string' ? params.id : '';
  const vaulted = Boolean(params?.vaulted);

  if (scope === 'builtin') {
    return {
      ok: false,
      code: 'ERR_BUILTIN_READONLY',
      error: 'Built-in skills are read-only and cannot be vaulted'
    };
  }
  if (!MUTABLE_SKILL_SCOPES.has(scope)) {
    return { ok: false, code: 'ERR_INVALID_SCOPE', error: 'Unsupported skill scope' };
  }
  if (!isSafeItemId(id)) {
    return { ok: false, code: 'ERR_INVALID_ID', error: 'Invalid skill identifier' };
  }

  const roots = resolveSkillsManagerRoots(options);
  const dirs = resolveScopeDirs(scope, roots);
  if (!dirs) {
    return {
      ok: false,
      code: 'ERR_WORKSPACE_UNAVAILABLE',
      error: 'Workspace directory is unavailable'
    };
  }

  const srcParent = vaulted ? dirs.activeDir : dirs.vaultDir;
  const destParent = vaulted ? dirs.vaultDir : dirs.activeDir;
  const srcDir = path.join(srcParent, id);
  const destDir = path.join(destParent, id);

  let scopeRootReal = '';
  try {
    const rootLst = fs.lstatSync(dirs.scopeRoot);
    if (!rootLst || rootLst.isSymbolicLink() || !rootLst.isDirectory()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Scope root must be a local directory'
      };
    }
    scopeRootReal = fs.realpathSync(dirs.scopeRoot);
  } catch {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Scope root directory not found' };
  }

  if (!checkAncestorsNotSymlink(srcParent, dirs.scopeRoot)) {
    return {
      ok: false,
      code: 'ERR_SYMLINK_NOT_ALLOWED',
      error: 'Symbolic link path is not allowed'
    };
  }
  let srcParentReal = '';
  try {
    const spLst = fs.lstatSync(srcParent);
    if (!spLst || spLst.isSymbolicLink() || !spLst.isDirectory()) {
      return {
        ok: false,
        code: spLst?.isSymbolicLink() ? 'ERR_SYMLINK_NOT_ALLOWED' : 'ERR_NOT_FOUND',
        error: 'Source skill container is invalid'
      };
    }
    srcParentReal = fs.realpathSync(srcParent);
    if (!isPathWithinRoot(scopeRootReal, srcParentReal)) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Source directory escapes scope root'
      };
    }
  } catch {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Source skill directory not found' };
  }

  let srcLst = null;
  try {
    srcLst = fs.lstatSync(srcDir);
  } catch {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Skill directory not found' };
  }
  if (srcLst.isSymbolicLink()) {
    return {
      ok: false,
      code: 'ERR_SYMLINK_NOT_ALLOWED',
      error: 'Symbolic link skill directories cannot be moved'
    };
  }
  if (!srcLst.isDirectory()) {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Skill entry is not a directory' };
  }
  try {
    const srcReal = fs.realpathSync(srcDir);
    if (!isPathWithinRoot(srcParentReal, srcReal)) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Skill directory escapes parent root'
      };
    }
  } catch {
    return {
      ok: false,
      code: 'ERR_SYMLINK_NOT_ALLOWED',
      error: 'Unable to verify skill directory real path'
    };
  }

  const skillMdPath = path.join(srcDir, 'SKILL.md');
  try {
    const mdLst = fs.lstatSync(skillMdPath);
    if (mdLst.isSymbolicLink()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Symbolic link SKILL.md is not allowed'
      };
    }
    if (!mdLst.isFile()) {
      return {
        ok: false,
        code: 'ERR_INVALID_SKILL',
        error: 'Skill directory does not contain SKILL.md'
      };
    }
  } catch {
    return {
      ok: false,
      code: 'ERR_INVALID_SKILL',
      error: 'Skill directory does not contain SKILL.md'
    };
  }

  if (!checkAncestorsNotSymlink(destParent, dirs.scopeRoot)) {
    return {
      ok: false,
      code: 'ERR_SYMLINK_NOT_ALLOWED',
      error: 'Destination parent contains a symbolic link'
    };
  }
  try {
    const dpLst = fs.lstatSync(destParent);
    if (dpLst.isSymbolicLink()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Destination vault directory cannot be a symbolic link'
      };
    }
    if (!dpLst.isDirectory()) {
      return {
        ok: false,
        code: 'ERR_INVALID_DESTINATION',
        error: 'Destination parent is not a directory'
      };
    }
    const dpReal = fs.realpathSync(destParent);
    if (!isPathWithinRoot(scopeRootReal, dpReal)) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Destination directory escapes scope root'
      };
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return {
        ok: false,
        code: 'ERR_INVALID_DESTINATION',
        error: 'Unable to verify destination directory'
      };
    }
  }

  try {
    fs.lstatSync(destDir);
    return {
      ok: false,
      code: 'ERR_TARGET_EXISTS',
      error: 'Destination skill directory already exists'
    };
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return {
        ok: false,
        code: 'ERR_TARGET_EXISTS',
        error: 'Destination path could not be verified'
      };
    }
  }

  try {
    fs.mkdirSync(destParent, { recursive: true });
    const dpRealAfter = fs.realpathSync(destParent);
    if (!isPathWithinRoot(scopeRootReal, dpRealAfter)) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Destination directory escapes scope root'
      };
    }
    fs.renameSync(srcDir, destDir);
  } catch (err) {
    const code = err && err.code === 'EEXIST' ? 'ERR_TARGET_EXISTS' : 'ERR_MOVE_FAILED';
    return { ok: false, code, error: 'Failed to move skill directory' };
  }

  invalidateCollectorEnvInventory(roots, options);
  return {
    ok: true,
    changed: true,
    kind: 'skill',
    scope,
    id,
    vaulted,
    status: vaulted ? 'vaulted' : 'active'
  };
}

function setPluginEnabledState(params = {}, options = {}) {
  const id = typeof params?.id === 'string' ? params.id : '';
  const enabled = Boolean(params?.enabled);

  if (!isSafeItemId(id)) {
    return { ok: false, code: 'ERR_INVALID_ID', error: 'Invalid plugin identifier' };
  }
  if (id === 'context-viewer') {
    return {
      ok: false,
      code: 'ERR_SELF_PROTECTED',
      error: 'Context Viewer plugin cannot disable itself'
    };
  }

  const roots = resolveSkillsManagerRoots(options);
  const configDir = path.join(roots.geminiRoot, 'config');
  const pluginsDir = path.join(configDir, 'plugins');
  const pluginDir = path.join(pluginsDir, id);

  let geminiReal = '';
  try {
    const gLst = fs.lstatSync(roots.geminiRoot);
    if (!gLst || gLst.isSymbolicLink() || !gLst.isDirectory()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Gemini root directory is invalid'
      };
    }
    geminiReal = fs.realpathSync(roots.geminiRoot);
  } catch {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Gemini root directory not found' };
  }

  if (!checkAncestorsNotSymlink(pluginsDir, roots.geminiRoot)) {
    return {
      ok: false,
      code: 'ERR_SYMLINK_NOT_ALLOWED',
      error: 'Plugins directory contains a symbolic link'
    };
  }

  try {
    const pLst = fs.lstatSync(pluginDir);
    if (pLst.isSymbolicLink()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'Symbolic link plugin directory is not allowed'
      };
    }
    if (!pLst.isDirectory()) {
      return { ok: false, code: 'ERR_NOT_FOUND', error: 'Plugin directory not found' };
    }
    const pReal = fs.realpathSync(pluginDir);
    if (!isPathWithinRoot(geminiReal, pReal)) {
      return { ok: false, code: 'ERR_SYMLINK_NOT_ALLOWED', error: 'Plugin directory escapes root' };
    }
    const manifestPath = path.join(pluginDir, 'plugin.json');
    try {
      const mLst = fs.lstatSync(manifestPath);
      if (mLst && !mLst.isSymbolicLink() && mLst.isFile()) {
        const mf = readBoundedFileUtf8(manifestPath, MAX_PLUGIN_JSON_BYTES);
        if (mf) {
          const parsedMf = JSON.parse(mf.text);
          if (
            parsedMf &&
            typeof parsedMf.name === 'string' &&
            parsedMf.name.trim() === 'context-viewer'
          ) {
            return {
              ok: false,
              code: 'ERR_SELF_PROTECTED',
              error: 'Context Viewer plugin cannot disable itself'
            };
          }
        }
      }
    } catch {}
  } catch {
    return { ok: false, code: 'ERR_NOT_FOUND', error: 'Plugin directory not found' };
  }

  const cfgPath = path.join(configDir, 'config.json');
  let parsedCfg = {};
  try {
    const cLst = fs.lstatSync(cfgPath);
    if (cLst.isSymbolicLink()) {
      return {
        ok: false,
        code: 'ERR_SYMLINK_NOT_ALLOWED',
        error: 'config.json cannot be a symbolic link'
      };
    }
    if (!cLst.isFile()) {
      return { ok: false, code: 'ERR_CONFIG_CORRUPT', error: 'config.json is not a regular file' };
    }
    const raw = fs.readFileSync(cfgPath, 'utf8');
    if (raw.trim()) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          ok: false,
          code: 'ERR_CONFIG_CORRUPT',
          error: 'config.json root must be a JSON object'
        };
      }
      parsedCfg = parsed;
    }
  } catch (err) {
    if (!err || err.code !== 'ENOENT') {
      return {
        ok: false,
        code: 'ERR_CONFIG_CORRUPT',
        error: 'Failed to read or parse config.json'
      };
    }
  }

  const existingPlugins =
    parsedCfg.plugins && typeof parsedCfg.plugins === 'object' && !Array.isArray(parsedCfg.plugins)
      ? parsedCfg.plugins
      : {};
  const prevEntry = existingPlugins[id];
  const nextEntry =
    prevEntry && typeof prevEntry === 'object' && !Array.isArray(prevEntry)
      ? { ...prevEntry, enabled }
      : { enabled };
  const nextCfg = {
    ...parsedCfg,
    plugins: {
      ...existingPlugins,
      [id]: nextEntry
    }
  };

  fs.mkdirSync(configDir, { recursive: true });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(configDir, `.config.json.${process.pid}.${Date.now()}.${rand}.tmp`);
  let written = false;
  let renamed = false;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(nextCfg, null, 2) + '\n', 'utf8');
    written = true;
    fs.renameSync(tmpPath, cfgPath);
    renamed = true;
  } catch {
    return {
      ok: false,
      code: 'ERR_WRITE_FAILED',
      error: 'Failed to update config.json atomically'
    };
  } finally {
    if (written && !renamed) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
    }
  }

  invalidateCollectorEnvInventory(roots, options);
  return {
    ok: true,
    changed: true,
    kind: 'plugin',
    scope: 'plugin',
    id,
    enabled,
    status: enabled ? 'active' : 'disabled'
  };
}

function sanitizeErrorString(raw) {
  return String(raw || '')
    .replace(WINDOWS_ABS_PATH_RE, '[local-path]')
    .replace(UNC_PATH_RE, '[local-path]')
    .replace(UNIX_ABS_PATH_RE, '[local-path]')
    .trim();
}

function sanitizeSkillsManagerResponseForClient(
  res,
  { fallbackError = 'skills_manager_failed' } = {}
) {
  if (!res || typeof res !== 'object') {
    return { ok: false, error: fallbackError };
  }
  const clean = { ...res };
  if (typeof clean.error === 'string') {
    clean.error = sanitizeErrorString(clean.error) || fallbackError;
  }
  delete clean.geminiRoot;
  delete clean.agentsRoot;
  delete clean.workspacePath;
  delete clean.filePath;
  delete clean.dirPath;
  return clean;
}

function stripUntrustedSkillsManagerFields(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (typeof raw.action === 'string') out.action = raw.action.trim();
  if (typeof raw.scope === 'string') out.scope = raw.scope.trim();
  if (typeof raw.id === 'string') out.id = raw.id;
  if (typeof raw.vaulted === 'boolean') out.vaulted = raw.vaulted;
  if (typeof raw.enabled === 'boolean') out.enabled = raw.enabled;
  return out;
}

function dispatchSkillsManagerAction(payload = {}, options = {}) {
  const req = stripUntrustedSkillsManagerFields(payload);
  const action = req.action || 'list';

  if (action === 'list') {
    return sanitizeSkillsManagerResponseForClient(listSkillsAndPlugins(options));
  }
  if (action === 'set_skill_vault' || action === 'vault' || action === 'restore') {
    const vaulted = action === 'vault' ? true : action === 'restore' ? false : Boolean(req.vaulted);
    const res = setSkillVaultState({ scope: req.scope, id: req.id, vaulted }, options);
    if (!res.ok) return sanitizeSkillsManagerResponseForClient(res);
    const listed = listSkillsAndPlugins(options);
    return sanitizeSkillsManagerResponseForClient({
      ...res,
      ...listed,
      changed: true,
      kind: 'skill',
      scope: res.scope,
      id: res.id,
      vaulted: res.vaulted,
      status: res.status
    });
  }
  if (action === 'set_plugin_enabled') {
    const res = setPluginEnabledState({ id: req.id, enabled: Boolean(req.enabled) }, options);
    if (!res.ok) return sanitizeSkillsManagerResponseForClient(res);
    const listed = listSkillsAndPlugins(options);
    return sanitizeSkillsManagerResponseForClient({
      ...res,
      ...listed,
      changed: true,
      kind: 'plugin',
      scope: 'plugin',
      id: res.id,
      enabled: res.enabled,
      status: res.status
    });
  }
  return { ok: false, code: 'ERR_UNKNOWN_ACTION', error: 'Unknown skills manager action' };
}

module.exports = {
  MAX_ACTION_PAYLOAD_BYTES,
  VALID_ID_RE,
  MUTABLE_SKILL_SCOPES,
  parseSkillMarkdown,
  listSkillsAndPlugins,
  setSkillVaultState,
  setPluginEnabledState,
  stripUntrustedSkillsManagerFields,
  sanitizeSkillsManagerResponseForClient,
  dispatchSkillsManagerAction
};
