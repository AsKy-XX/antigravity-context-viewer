'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const resolveRepoSource = (rel) => {
  const candidates = [
    path.join(root, rel),
    path.join(root, 'lib', rel),
    path.join(root, 'docs', 'readme', rel),
    path.join(root, 'scripts', 'installers', rel)
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
};

const runtimeManifest = require(resolveRepoSource('runtime-manifest.js'));
const {
  INSTALL_ADDITIONS: required,
  RESTORE_ADDITIONS: restoreAdditions,
  LIVE_RUNTIME_FILES: liveRuntime,
  NATIVE_PLUGIN_FILES: nativePluginFiles,
  COMMON_FILES: common,
  VSCODE_RUNTIME_FILES: vscodeRuntimeFiles,
  buildRequiredNativePluginFiles,
  buildWatchBundleBuildFiles
} = runtimeManifest;

const manifestEntries = [
  ['INSTALL_ADDITIONS', required],
  ['RESTORE_ADDITIONS', restoreAdditions],
  ['LIVE_RUNTIME_FILES', liveRuntime],
  ['NATIVE_PLUGIN_FILES', nativePluginFiles],
  ['COMMON_FILES', common],
  ['VSCODE_RUNTIME_FILES', vscodeRuntimeFiles]
];
for (const [name, list] of manifestEntries) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`Invalid or empty manifest array: ${name}`);
  }
  if (new Set(list).size !== list.length) {
    throw new Error(`Duplicate entries detected in ${name}`);
  }
}

const commonSet = new Set(common);
const liveRuntimeSet = new Set(liveRuntime);
const nativePluginSet = new Set(nativePluginFiles);
const restoreSet = new Set(restoreAdditions);
const vscodeRuntimeSet = new Set(vscodeRuntimeFiles);

function loadExportedManifestArray(moduleFile, exportName, fallbackBuilder) {
  try {
    const mod = require(resolveRepoSource(moduleFile));
    if (mod && Array.isArray(mod[exportName])) {
      return Array.from(mod[exportName]);
    }
  } catch (err) {
    const asarEnginePath = resolveRepoSource('asar-engine.js');
    const isSyntheticStubDir =
      !fs.existsSync(asarEnginePath) || fs.readFileSync(asarEnginePath, 'utf8').trim().length === 0;
    if (!isSyntheticStubDir || typeof fallbackBuilder !== 'function') {
      throw err;
    }
  }
  if (typeof fallbackBuilder === 'function') {
    return Array.from(fallbackBuilder());
  }
  throw new Error(`Unable to load ${exportName} from ${moduleFile}`);
}

function assertValidManifestPathEntries(listName, list) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`Empty or invalid manifest list: ${listName}`);
  }
  for (const entry of list) {
    if (
      typeof entry !== 'string' ||
      !entry.trim() ||
      entry === '/' ||
      entry.startsWith('.') ||
      !/[a-z0-9]/i.test(entry)
    ) {
      throw new Error(`Malformed path entry "${String(entry)}" in ${listName}`);
    }
  }
}

const requiredNativePluginFiles = loadExportedManifestArray(
  'native-plugin-installer.js',
  'REQUIRED_NATIVE_PLUGIN_FILES',
  () => buildRequiredNativePluginFiles(nativePluginFiles)
);
const watchBundleFiles = loadExportedManifestArray('install.js', 'WATCH_BUNDLE_BUILD_FILES', () =>
  buildWatchBundleBuildFiles(required)
);

assertValidManifestPathEntries('REQUIRED_NATIVE_PLUGIN_FILES', requiredNativePluginFiles);
assertValidManifestPathEntries('WATCH_BUNDLE_BUILD_FILES', watchBundleFiles);

const requiredNativePluginSet = new Set(requiredNativePluginFiles);
if (!requiredNativePluginSet.has('attachment_scan.py')) {
  throw new Error('Missing attachment_scan.py in REQUIRED_NATIVE_PLUGIN_FILES');
}
for (const file of nativePluginFiles) {
  if (!file.includes('/') && (file.endsWith('.js') || file.endsWith('.py'))) {
    if (!requiredNativePluginSet.has(file)) {
      throw new Error(`Missing top-level native plugin runtime file in REQUIRED_NATIVE_PLUGIN_FILES: ${file}`);
    }
  }
}
for (const file of requiredNativePluginFiles) {
  if (!nativePluginSet.has(file)) {
    throw new Error(`REQUIRED_NATIVE_PLUGIN_FILES entry missing from NATIVE_PLUGIN_FILES: ${file}`);
  }
  if (!fs.existsSync(resolveRepoSource(file))) {
    throw new Error(`Missing REQUIRED_NATIVE_PLUGIN_FILES source: ${file}`);
  }
}

const installSource = fs.readFileSync(resolveRepoSource('install.js'), 'utf8');
function extractLiteralArrayItems(source, pattern, label) {
  const match = source.match(pattern);
  if (!match) throw new Error(`Release file list not found: ${label}`);
  const items = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assertValidManifestPathEntries(label, items);
  return items;
}
const rehydrateScriptsToPack = extractLiteralArrayItems(
  installSource,
  /const rehydrateScriptsToPack = \[([\s\S]*?)\];/,
  'rehydrateScriptsToPack'
);
const installAllowedChanges = extractLiteralArrayItems(
  installSource,
  /const allowedChanges = \[([\s\S]*?)\]\.map\(/,
  'allowedChanges'
);

const mandatoryRuntimeModules = [
  'runtime-manifest.js',
  'runtime-utils.js',
  'cloudcode-proxy.js',
  'custom-generation.js',
  'custom-models.js',
  'host-guard.js',
  'host-recovery.js',
  'live-i18n.js',
  'local-api.js',
  'meter-accounts.js',
  'meter-autoguard.js',
  'meter-cli-monitor.js',
  'meter-cli-launcher.js',
  'meter-context-unlock.js',
  'meter-enhance.js',
  'meter-file-reveal.js',
  'meter-rehydrate.js',
  'meter-renderer.js',
  'meter-core.js',
  'meter-collector.js',
  'meter-storage.js',
  'meter-task-quota.js',
  'meter-quota-ledger.js',
  'meter-next-prompt.js',
  'meter-quota-autostart.js',
  'meter-step-translator.js',
  'meter-github-http.js',
  'meter-star-badge.js',
  'meter-community-submit.js',
  'meter-metrics-spec.js',
  'meter-session-batch.js',
  'proto-patch.js',
  'rehome-drivers.js',
  'meter-session-rehome.js',
  'meter-session-bookmarks.js',
  'meter-sidebar-decorations.js',
  'meter-session-export.js',
  'meter-usage-report-art.js',
  'meter-usage-report-haidou.js',
  'meter-usage-report.js',
  'meter-redaction.js',
  'meter-ledger-export.js',
  'meter-ledger-filter.js',
  'meter-annotations.js',
  'meter-otlp-exporter.js',
  'request-replay.js',
  'meter-session-storage-stats.js',
  'session-lifecycle-service.js',
  'storage-guard.js',
  'safe-delete-guard.js',
  'storage-retention.js',
  'meter-session-search-index.js',
  'meter-workspace-fs.js',
  'meter-media-preview.js',
  'meter-webhook.js',
  'meter-mcp.js',
  'meter-config-sync.js',
  'model-icons.js',
  'model-pricing.js',
  'native-bin.js',
  'provider-catalog.js',
  'role-picker.js',
  'swarm-native-bridge.js',
  'wsl-bridge-utils.js'
];
for (const file of mandatoryRuntimeModules) {
  if (!required.includes(file)) throw new Error('Missing mandatory runtime module in install additions. ' + file);
  if (!common.includes(file)) throw new Error('Missing mandatory runtime module in release manifest. ' + file);
  if (!liveRuntime.includes(file)) throw new Error('Missing mandatory runtime module in LIVE_RUNTIME_FILES. ' + file);
  if (!nativePluginFiles.includes(file)) throw new Error('Missing mandatory runtime module in NATIVE_PLUGIN_FILES. ' + file);
  if (!restoreAdditions.includes(file)) throw new Error('Missing mandatory runtime module in restore additions. ' + file);
}
for (const file of required) {
  if (!commonSet.has(file)) throw new Error('Missing installer dependency in release manifest. ' + file);
  if (!liveRuntimeSet.has(file)) throw new Error('Missing installer dependency in LIVE_RUNTIME_FILES. ' + file);
  if (!nativePluginSet.has(file)) throw new Error('Missing installer dependency in NATIVE_PLUGIN_FILES. ' + file);
  if (!restoreSet.has(file)) throw new Error('Missing installer dependency in restore additions. ' + file);
}
const mandatoryHookSubdirAssets = Array.from(
  new Set([
    'rehydrate/rehydrate_after_compact.py',
    'rehydrate/empty_response_guard.py',
    'rehydrate/silent_turn_nudge.py',
    'autoguard/auto_guard_hook.js',
    ...rehydrateScriptsToPack.map((name) => `rehydrate/${name}`)
  ])
);
for (const asset of mandatoryHookSubdirAssets) {
  if (!fs.existsSync(resolveRepoSource(asset))) throw new Error('Missing hook subdir asset source. ' + asset);
  if (asset.startsWith('rehydrate/')) {
    const base = asset.slice('rehydrate/'.length);
    if (!rehydrateScriptsToPack.includes(base)) throw new Error('Missing rehydrate script in install rehydrateScriptsToPack. ' + base);
  }
  if (!installAllowedChanges.includes(`dist/${asset}`)) throw new Error('Missing hook subdir asset in install allowedChanges. ' + asset);
  if (!watchBundleFiles.includes(asset)) throw new Error('Missing hook subdir asset in install WATCH_BUNDLE_BUILD_FILES. ' + asset);
  if (!common.includes(asset)) throw new Error('Missing hook subdir asset in COMMON_FILES. ' + asset);
  if (!liveRuntime.includes(asset)) throw new Error('Missing hook subdir asset in LIVE_RUNTIME_FILES. ' + asset);
  if (!nativePluginFiles.includes(asset)) throw new Error('Missing hook subdir asset in NATIVE_PLUGIN_FILES. ' + asset);
  if (!requiredNativePluginFiles.includes(asset)) throw new Error('Missing hook subdir asset in REQUIRED_NATIVE_PLUGIN_FILES. ' + asset);
}
const manifestRehydrateAssets = Array.from(
  new Set([
    ...common.filter((f) => f.startsWith('rehydrate/') && f.endsWith('.py')),
    ...liveRuntime.filter((f) => f.startsWith('rehydrate/') && f.endsWith('.py')),
    ...nativePluginFiles.filter((f) => f.startsWith('rehydrate/') && f.endsWith('.py')),
    ...requiredNativePluginFiles.filter((f) => f.startsWith('rehydrate/') && f.endsWith('.py')),
    ...watchBundleFiles.filter((f) => f.startsWith('rehydrate/') && f.endsWith('.py'))
  ])
);
for (const asset of manifestRehydrateAssets) {
  const base = asset.slice('rehydrate/'.length);
  if (!rehydrateScriptsToPack.includes(base)) throw new Error('Manifest rehydrate script missing from install rehydrateScriptsToPack. ' + asset);
  if (!common.includes(asset)) throw new Error('Manifest rehydrate script missing from COMMON_FILES. ' + asset);
  if (!liveRuntime.includes(asset)) throw new Error('Manifest rehydrate script missing from LIVE_RUNTIME_FILES. ' + asset);
  if (!nativePluginFiles.includes(asset)) throw new Error('Manifest rehydrate script missing from NATIVE_PLUGIN_FILES. ' + asset);
  if (!requiredNativePluginFiles.includes(asset)) throw new Error('Manifest rehydrate script missing from REQUIRED_NATIVE_PLUGIN_FILES. ' + asset);
  if (!watchBundleFiles.includes(asset)) throw new Error('Manifest rehydrate script missing from WATCH_BUNDLE_BUILD_FILES. ' + asset);
}
for (const file of common) {
  if (!fs.existsSync(resolveRepoSource(file))) throw new Error('Missing release source. ' + file);
}
for (const file of liveRuntime) {
  if (!fs.existsSync(resolveRepoSource(file))) throw new Error('Missing live runtime source. ' + file);
}
for (const file of nativePluginFiles) {
  if (!fs.existsSync(resolveRepoSource(file))) throw new Error('Missing native plugin source. ' + file);
}
for (const file of vscodeRuntimeFiles) {
  if (!fs.existsSync(resolveRepoSource(file))) throw new Error('Missing VS Code runtime source. ' + file);
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'of',
  'await',
  'yield'
]);
const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);
const EXPR_BRACE_PREV_PUNCT = new Set(['=', ':', '(', '[', ',', '?', '=>', '${']);
const EXPR_BRACE_PREV_KEYWORDS = new Set(['return', 'throw', 'yield', 'await', 'case']);

function isJsIdentStart(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isJsIdentPart(code) {
  return isJsIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code) {
  return code >= 48 && code <= 57;
}

function canStartRegexLiteral(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === 'literal' || prevToken.type === 'number' || prevToken.type === 'string') {
    return false;
  }
  if (prevToken.type === 'ident') {
    return !prevToken.afterDot && REGEX_PRECEDING_KEYWORDS.has(prevToken.value);
  }
  if (prevToken.type === 'punct') {
    if (prevToken.value === ')') return Boolean(prevToken.closesControlHeader);
    if (prevToken.value === '}') return !prevToken.closesExprBrace;
    return prevToken.value !== ']' && prevToken.value !== '++' && prevToken.value !== '--';
  }
  return true;
}

function extractLexicalModuleRefs(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  let prevToken = null;
  let prevPrevToken = null;
  let inTemplateText = false;
  let braceDepth = 0;
  let pendingTryBlock = false;
  const templateBraceDepthStack = [];
  const parenControlStack = [];
  const braceKindStack = [];
  let activeTryDepth = 0;

  const emit = (type, value, tokLine, extra = {}) => {
    const afterDot =
      prevToken !== null &&
      prevToken.type === 'punct' &&
      (prevToken.value === '.' || prevToken.value === '?.');
    const tok = {
      type,
      value,
      line: tokLine,
      afterDot,
      braceDepth,
      inTryBlock: activeTryDepth > 0,
      ...extra
    };
    prevPrevToken = prevToken;
    prevToken = tok;
    tokens.push(tok);
  };

  if (len >= 2 && source[0] === '#' && source[1] === '!') {
    i = 2;
    while (i < len && source[i] !== '\n') i += 1;
  }

  while (i < len) {
    if (inTemplateText) {
      const ch = source[i];
      if (ch === '\\') {
        if (source[i + 1] === '\r' && source[i + 2] === '\n') {
          line += 1;
          i += 3;
        } else {
          if (source[i + 1] === '\n') line += 1;
          i += 2;
        }
        continue;
      }
      if (ch === '$' && source[i + 1] === '{') {
        inTemplateText = false;
        templateBraceDepthStack.push(0);
        emit('punct', '${', line);
        i += 2;
        continue;
      }
      if (ch === '`') {
        inTemplateText = false;
        emit('literal', 'template', line);
        i += 1;
        continue;
      }
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    const ch = source[i];
    const code = source.charCodeAt(i);

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < len) {
        if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        }
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const startLine = line;
      let raw = '';
      i += 1;
      while (i < len) {
        const c2 = source[i];
        if (c2 === '\\') {
          if (source[i + 1] === '\r' && source[i + 2] === '\n') {
            line += 1;
            i += 3;
          } else {
            if (source[i + 1] === '\n') line += 1;
            raw += source[i + 1] || '';
            i += 2;
          }
          continue;
        }
        if (c2 === quote) {
          i += 1;
          break;
        }
        if (c2 === '\n') break;
        raw += c2;
        i += 1;
      }
      emit('string', raw, startLine);
      continue;
    }
    if (ch === '`') {
      inTemplateText = true;
      i += 1;
      continue;
    }
    if (ch === '/' && canStartRegexLiteral(prevToken)) {
      const startLine = line;
      let j = i + 1;
      let inCharClass = false;
      let closed = false;
      while (j < len) {
        const c2 = source[j];
        if (c2 === '\n' || c2 === '\r') break;
        if (c2 === '\\') {
          j += 2;
          continue;
        }
        if (c2 === '[') {
          inCharClass = true;
          j += 1;
          continue;
        }
        if (c2 === ']' && inCharClass) {
          inCharClass = false;
          j += 1;
          continue;
        }
        if (c2 === '/' && !inCharClass) {
          j += 1;
          while (j < len && isJsIdentStart(source.charCodeAt(j))) j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        i = j;
        emit('literal', 'regex', startLine);
        continue;
      }
    }
    if (isJsIdentStart(code)) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < len && isJsIdentPart(source.charCodeAt(i))) i += 1;
      const word = source.slice(start, i);
      emit('ident', word, startLine);
      if (word === 'try' && !prevToken.afterDot) {
        pendingTryBlock = true;
      } else {
        pendingTryBlock = false;
      }
      continue;
    }
    if (isDigit(code) || (ch === '.' && i + 1 < len && isDigit(source.charCodeAt(i + 1)))) {
      const startLine = line;
      i += 1;
      while (i < len) {
        const c2 = source.charCodeAt(i);
        if (isJsIdentPart(c2) || source[i] === '.') {
          i += 1;
        } else if (
          (source[i] === '+' || source[i] === '-') &&
          (source[i - 1] === 'e' || source[i - 1] === 'E')
        ) {
          i += 1;
        } else {
          break;
        }
      }
      pendingTryBlock = false;
      emit('number', '0', startLine);
      continue;
    }
    if (ch === '?' && source[i + 1] === '.' && !isDigit(source.charCodeAt(i + 2))) {
      pendingTryBlock = false;
      emit('punct', '?.', line);
      i += 2;
      continue;
    }
    if ((ch === '+' && source[i + 1] === '+') || (ch === '-' && source[i + 1] === '-')) {
      pendingTryBlock = false;
      emit('punct', ch + ch, line);
      i += 2;
      continue;
    }
    if (ch === '=' && source[i + 1] === '>') {
      pendingTryBlock = false;
      emit('punct', '=>', line);
      i += 2;
      continue;
    }
    if (ch === '(') {
      const isCtrl =
        prevToken !== null &&
        prevToken.type === 'ident' &&
        !prevToken.afterDot &&
        (CONTROL_PAREN_KEYWORDS.has(prevToken.value) ||
          (prevToken.value === 'await' &&
            prevPrevToken !== null &&
            prevPrevToken.type === 'ident' &&
            !prevPrevToken.afterDot &&
            prevPrevToken.value === 'for'));
      parenControlStack.push(isCtrl);
      pendingTryBlock = false;
      emit('punct', '(', line);
      i += 1;
      continue;
    }
    if (ch === ')') {
      const closesControlHeader = parenControlStack.pop() === true;
      pendingTryBlock = false;
      emit('punct', ')', line, { closesControlHeader });
      i += 1;
      continue;
    }
    if (ch === '{') {
      if (templateBraceDepthStack.length > 0) {
        templateBraceDepthStack[templateBraceDepthStack.length - 1] += 1;
      }
      const isExprBrace =
        prevToken !== null &&
        ((prevToken.type === 'punct' && EXPR_BRACE_PREV_PUNCT.has(prevToken.value)) ||
          (prevToken.type === 'ident' &&
            !prevToken.afterDot &&
            EXPR_BRACE_PREV_KEYWORDS.has(prevToken.value)));
      const isTry = pendingTryBlock;
      pendingTryBlock = false;
      if (isTry) activeTryDepth += 1;
      braceKindStack.push({ isExprBrace, isTry });
      braceDepth += 1;
      emit('punct', '{', line);
      i += 1;
      continue;
    }
    if (ch === '}') {
      pendingTryBlock = false;
      braceDepth = Math.max(0, braceDepth - 1);
      const popped = braceKindStack.pop() || { isExprBrace: false, isTry: false };
      if (popped.isTry) activeTryDepth = Math.max(0, activeTryDepth - 1);
      if (templateBraceDepthStack.length > 0) {
        const topIdx = templateBraceDepthStack.length - 1;
        if (templateBraceDepthStack[topIdx] > 0) {
          templateBraceDepthStack[topIdx] -= 1;
          emit('punct', '}', line, { closesExprBrace: popped.isExprBrace });
        } else {
          templateBraceDepthStack.pop();
          inTemplateText = true;
          emit('punct', '}', line, { closesExprBrace: true });
        }
        i += 1;
        continue;
      }
      emit('punct', '}', line, { closesExprBrace: popped.isExprBrace });
      i += 1;
      continue;
    }

    pendingTryBlock = false;
    emit('punct', ch, line);
    i += 1;
  }

  const refs = [];
  for (let idx = 0; idx < tokens.length; idx += 1) {
    const t = tokens[idx];
    if (
      t.type === 'ident' &&
      !t.afterDot &&
      t.value === 'require' &&
      tokens[idx + 1]?.type === 'punct' &&
      tokens[idx + 1]?.value === '('
    ) {
      if (tokens[idx + 2]?.type === 'string' && tokens[idx + 3]?.value === ')') {
        refs.push({
          spec: tokens[idx + 2].value,
          pluginRoot: false,
          braceDepth: t.braceDepth,
          inTryBlock: t.inTryBlock,
          line: t.line
        });
      } else if (
        tokens[idx + 2]?.type === 'ident' &&
        tokens[idx + 2]?.value === 'join' &&
        tokens[idx + 3]?.value === '(' &&
        tokens[idx + 4]?.type === 'ident' &&
        tokens[idx + 4]?.value === 'PLUGIN_ROOT' &&
        tokens[idx + 5]?.value === ',' &&
        tokens[idx + 6]?.type === 'string' &&
        tokens[idx + 7]?.value === ')' &&
        tokens[idx + 8]?.value === ')'
      ) {
        refs.push({
          spec: tokens[idx + 6].value,
          pluginRoot: true,
          braceDepth: t.braceDepth,
          inTryBlock: t.inTryBlock,
          line: t.line
        });
      }
      continue;
    }
    if (
      t.type === 'ident' &&
      !t.afterDot &&
      t.value === 'resolvePluginModule' &&
      tokens[idx + 1]?.value === '(' &&
      tokens[idx + 2]?.type === 'string' &&
      tokens[idx + 3]?.value === ')'
    ) {
      refs.push({
        spec: tokens[idx + 2].value,
        pluginRoot: true,
        braceDepth: t.braceDepth,
        inTryBlock: t.inTryBlock,
        line: t.line
      });
      continue;
    }
    if (t.type === 'ident' && !t.afterDot && t.value === 'import') {
      if (
        tokens[idx + 1]?.value === '(' &&
        tokens[idx + 2]?.type === 'string' &&
        tokens[idx + 3]?.value === ')'
      ) {
        refs.push({
          spec: tokens[idx + 2].value,
          pluginRoot: false,
          braceDepth: t.braceDepth,
          inTryBlock: t.inTryBlock,
          line: t.line
        });
      } else if (tokens[idx + 1]?.type === 'string') {
        refs.push({
          spec: tokens[idx + 1].value,
          pluginRoot: false,
          braceDepth: t.braceDepth,
          inTryBlock: t.inTryBlock,
          line: t.line
        });
      } else {
        for (let k = idx + 1; k < Math.min(tokens.length, idx + 40); k += 1) {
          if (tokens[k].value === ';') break;
          if (
            tokens[k].type === 'ident' &&
            tokens[k].value === 'from' &&
            tokens[k + 1]?.type === 'string'
          ) {
            refs.push({
              spec: tokens[k + 1].value,
              pluginRoot: false,
              braceDepth: t.braceDepth,
              inTryBlock: t.inTryBlock,
              line: t.line
            });
            break;
          }
        }
      }
    }
  }
  return refs;
}

function normalizeManifestRelPath(absFilePath) {
  const rel = path.relative(root, absFilePath).replace(/\\/g, '/');
  if (rel.startsWith('lib/')) return rel.slice(4);
  return rel;
}

function resolveLocalDependencyFile(fromFilePath, specifier, isPluginRootRelative) {
  if (!specifier || typeof specifier !== 'string') return null;
  const cleaned = specifier.trim();
  if (!cleaned) return null;
  if (!isPluginRootRelative && !cleaned.startsWith('.')) return null;
  const baseDir = isPluginRootRelative ? root : path.dirname(fromFilePath);
  const candidates = [];
  const rawTargets = isPluginRootRelative
    ? [path.resolve(root, cleaned), path.resolve(root, 'lib', cleaned)]
    : [path.resolve(baseDir, cleaned)];
  for (const target of rawTargets) {
    if (path.extname(target)) {
      candidates.push(target);
    } else {
      candidates.push(target + '.js', target + '.mjs', target + '.cjs', target + '.json');
    }
  }
  for (const cand of candidates) {
    const rel = path.relative(root, cand);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    } catch {}
  }
  return null;
}

function collectStaticLocalDependencies(entryRelPaths) {
  const queue = [];
  const visited = new Set();
  const discovered = new Map();
  for (const entryRel of entryRelPaths) {
    const full = resolveRepoSource(entryRel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const normalized = path.resolve(full);
      if (!visited.has(normalized)) {
        visited.add(normalized);
        queue.push(normalized);
      }
    }
  }
  while (queue.length > 0) {
    const currentFile = queue.shift();
    let src = '';
    try {
      src = fs.readFileSync(currentFile, 'utf8');
    } catch {
      continue;
    }
    if (!src.trim()) continue;
    const refs = extractLexicalModuleRefs(src);
    const fromRel = path.relative(root, currentFile).replace(/\\/g, '/');
    for (const ref of refs) {
      const resolved = resolveLocalDependencyFile(currentFile, ref.spec, ref.pluginRoot);
      if (!resolved) continue;
      const manifestRel = normalizeManifestRelPath(resolved);
      if (!discovered.has(manifestRel)) {
        discovered.set(manifestRel, `${fromRel}:${ref.line}`);
      }
      if (!visited.has(resolved) && /\.(?:[cm]?js)$/i.test(resolved)) {
        visited.add(resolved);
        queue.push(resolved);
      }
    }
  }
  return discovered;
}

function collectVsCodeRuntimeDependencies(entryRelPaths) {
  const queue = [];
  const entrySet = new Set();
  const visited = new Set();
  const discovered = new Map();
  for (const entryRel of entryRelPaths) {
    const full = resolveRepoSource(entryRel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const normalized = path.resolve(full);
      entrySet.add(normalized);
      if (!visited.has(normalized)) {
        visited.add(normalized);
        queue.push(normalized);
      }
    }
  }
  while (queue.length > 0) {
    const currentFile = queue.shift();
    let src = '';
    try {
      src = fs.readFileSync(currentFile, 'utf8');
    } catch {
      continue;
    }
    if (!src.trim()) continue;
    const isBridgeEntry = entrySet.has(currentFile);
    const refs = extractLexicalModuleRefs(src);
    const fromRel = path.relative(root, currentFile).replace(/\\/g, '/');
    for (const ref of refs) {
      if (ref.inTryBlock) continue;
      if (!isBridgeEntry && ref.braceDepth > 0) continue;
      const resolved = resolveLocalDependencyFile(currentFile, ref.spec, ref.pluginRoot);
      if (!resolved) continue;
      const manifestRel = normalizeManifestRelPath(resolved);
      if (!discovered.has(manifestRel)) {
        discovered.set(manifestRel, `${fromRel}:${ref.line}`);
      }
      if (!visited.has(resolved) && /\.(?:[cm]?js)$/i.test(resolved)) {
        visited.add(resolved);
        queue.push(resolved);
      }
    }
  }
  return discovered;
}

const staticGraphEntries = [
  'sidecars/panel/main.mjs',
  'lib/live-host.js',
  'lib/native-plugin-installer.js'
];
const staticDependencies = collectStaticLocalDependencies(staticGraphEntries);
for (const [depRel, importedBy] of staticDependencies.entries()) {
  if (!commonSet.has(depRel)) {
    throw new Error(`Missing static runtime dependency in COMMON_FILES: ${depRel} (referenced by ${importedBy})`);
  }
  if (!liveRuntimeSet.has(depRel)) {
    throw new Error(`Missing static runtime dependency in LIVE_RUNTIME_FILES: ${depRel} (referenced by ${importedBy})`);
  }
  if (!nativePluginSet.has(depRel)) {
    throw new Error(`Missing static runtime dependency in NATIVE_PLUGIN_FILES: ${depRel} (referenced by ${importedBy})`);
  }
}

const vscodeStaticDependencies = collectVsCodeRuntimeDependencies(['lib/ide-bridge.js']);
for (const [depRel, importedBy] of vscodeStaticDependencies.entries()) {
  if (!vscodeRuntimeSet.has(depRel)) {
    throw new Error(`Missing static runtime dependency in VSCODE_RUNTIME_FILES: ${depRel} (referenced by ${importedBy})`);
  }
}

const nativeBinJsPath = resolveRepoSource('native-bin.js');
const versionRsPath = path.join(root, 'native', 'acv-native', 'src', 'version.rs');
if (fs.existsSync(nativeBinJsPath) && fs.existsSync(versionRsPath)) {
  const jsProto = fs.readFileSync(nativeBinJsPath, 'utf8').match(/const NATIVE_PROTOCOL = (\d+);/);
  const rsProto = fs.readFileSync(versionRsPath, 'utf8').match(/pub const PROTOCOL:\s*u32\s*=\s*(\d+);/);
  if (!jsProto || !rsProto || jsProto[1] !== rsProto[1]) {
    throw new Error('NATIVE_PROTOCOL mismatch between lib/native-bin.js and native/acv-native/src/version.rs');
  }
}
console.log(
  'Release manifest includes all ' +
    required.length +
    ' installer dependencies and ' +
    requiredNativePluginFiles.length +
    ' required native plugin files (verified across release, live, native-plugin, restore and VS Code manifests).'
);
const rootPkgVer = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const pluginJsonVer = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')).version;
const vscodePkgVer = JSON.parse(
  fs.readFileSync(path.join(root, 'ide', 'vscode', 'package.json'), 'utf8')
).version;
if (rootPkgVer !== pluginJsonVer || rootPkgVer !== vscodePkgVer) {
  throw new Error(
    `Manifest version mismatch: package.json=${rootPkgVer}, plugin.json=${pluginJsonVer}, ide/vscode/package.json=${vscodePkgVer}`
  );
}
