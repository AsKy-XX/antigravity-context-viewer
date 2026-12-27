'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ERR_PROTECTED_ASSET_BLOCKED = 'ERR_PROTECTED_ASSET_BLOCKED';
const ERR_IMPACT_DRIFT_ABORTED = 'ERR_IMPACT_DRIFT_ABORTED';
const ERR_CONFIRM_TOKEN_INVALID = 'ERR_CONFIRM_TOKEN_INVALID';
const ERR_CONFIRM_TOKEN_EXPIRED = 'ERR_CONFIRM_TOKEN_EXPIRED';
const ERR_CONFIRM_TOKEN_SCOPE_MISMATCH = 'ERR_CONFIRM_TOKEN_SCOPE_MISMATCH';
const ERR_ACTIVE_SESSION_ENUM_UNRELIABLE = 'ACTIVE_SESSION_ENUM_UNRELIABLE';
const ERR_IMPLICIT_CASCADE_FORBIDDEN = 'ERR_IMPLICIT_CASCADE_FORBIDDEN';
const ERR_SYMLINK_BLOCKED = 'ERR_SYMLINK_BLOCKED';

const CLEANUP_CATEGORIES = Object.freeze([
  'sessionTemp',
  'composerDrafts',
  'sessionBookmarks',
  'sessionStatus',
  'pluginStatsAndBackups',
  'batchSessions'
]);

const CLEANUP_CATEGORY_SET = new Set(CLEANUP_CATEGORIES);

const DEFAULT_TOKEN_TTL_MS = 120 * 1000;
const DEFAULT_MAX_TOKENS = 32;

const PROTECTED_CORE_LEDGER_FILES = new Set([
  'pricing_ledger_v1.sqlite',
  'pricing_ledger_v1.sqlite-wal',
  'pricing_ledger_v1.sqlite-shm',
  'pricing_ledger_v1.cold-archive.sqlite',
  'pricing_ledger_v1.cold-archive.sqlite-wal',
  'pricing_ledger_v1.cold-archive.sqlite-shm'
]);

const PROTECTED_CREDENTIAL_AND_ACCOUNT_FILES = new Set([
  'credentials_v1.vault',
  'accounts_state_v1.json',
  'accounts_v1.json',
  'quota_intervals_v1.json'
]);

const PROTECTED_CORE_BRAIN_BASENAMES = new Set([
  'task.md',
  'implementation_plan.md',
  'walkthrough.md',
  'transcript.jsonl',
  'metadata.json',
  'plan.md',
  'spec.md'
]);

const PROTECTED_CORE_ASSET_RULES = Object.freeze([
  {
    id: 'main_sqlite_ledger',
    label: 'pricing_ledger_v1.sqlite (+ -wal/-shm)',
    reason: 'Primary pricing & token SSOT ledger cannot be deleted.'
  },
  {
    id: 'credentials_and_accounts',
    label: 'credentials_v1.vault & accounts_state_v1.json',
    reason: 'Encrypted OAuth credential vault and account state metadata cannot be deleted.'
  },
  {
    id: 'host_baseline_backups',
    label: 'Current & previous host base.asar / pre-meter backups',
    reason: 'Current and previous host baseline backups must remain intact for safe restoration.'
  },
  {
    id: 'active_enhance_orig_bak',
    label: 'Active enhance/*.orig.bak',
    reason: 'Active host enhancement rollback backups cannot be deleted.'
  },
  {
    id: 'session_conversations_core',
    label: 'conversations/* core dialogue databases',
    reason: 'Core conversation databases cannot be deleted by cleanup routines.'
  },
  {
    id: 'session_brain_core',
    label: 'brain/<id> core artifacts & transcripts',
    reason: 'Core session brain artifacts and transcripts cannot be deleted by cleanup routines.'
  }
]);

function normalizePathCompare(rawPath, platform = process.platform) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  const resolved = path
    .resolve(rawPath)
    .replace(/[\\/]+/g, path.sep)
    .replace(/[\\/]+$/, '');
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSubPathSafe(parentDir, targetPath, platform = process.platform) {
  if (!parentDir || !targetPath) return false;
  const p = normalizePathCompare(parentDir, platform);
  const t = normalizePathCompare(targetPath, platform);
  if (!p || !t) return false;
  return t === p || t.startsWith(p + path.sep);
}

function resolveCanonicalComparePath(rawPath, fsImpl = fs, platform = process.platform) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let cur = path.resolve(rawPath);
  const tail = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const rp = typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(cur) : cur;
      const joined = tail.length > 0 ? path.join(rp, ...tail.reverse()) : rp;
      return normalizePathCompare(joined, platform);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return normalizePathCompare(rawPath, platform);
}

function classifyProtectedCoreAsset(targetPath, context = {}) {
  if (!targetPath || typeof targetPath !== 'string') return null;
  const platform = context.platform || process.platform;
  const fsImpl = context.fs || fs;
  const resolved = path.resolve(targetPath);
  const norm = normalizePathCompare(resolved, platform);
  const canonNorm = resolveCanonicalComparePath(resolved, fsImpl, platform);
  const targetNorms = canonNorm && canonNorm !== norm ? [norm, canonNorm] : [norm];
  const baseLower = path.basename(resolved).toLowerCase();
  const segmentsLower = resolved.replace(/\\/g, '/').toLowerCase().split('/').filter(Boolean);

  if (PROTECTED_CORE_LEDGER_FILES.has(baseLower)) {
    return {
      ruleId: 'main_sqlite_ledger',
      reason: `Protected primary SQLite ledger asset: ${baseLower}`
    };
  }

  if (PROTECTED_CREDENTIAL_AND_ACCOUNT_FILES.has(baseLower)) {
    return {
      ruleId: 'credentials_and_accounts',
      reason: `Protected credential/account asset: ${baseLower}`
    };
  }

  // Check explicit protected host backup paths passed by StorageRetentionManager (both raw & canonical realpath)
  const protectedPathList = Array.isArray(context.protectedPaths) ? context.protectedPaths : [];
  for (const pp of protectedPathList) {
    if (!pp) continue;
    const pNorm = normalizePathCompare(pp, platform);
    const pCanon = resolveCanonicalComparePath(pp, fsImpl, platform);
    const pNorms = pCanon && pCanon !== pNorm ? [pNorm, pCanon] : [pNorm];
    for (const tn of targetNorms) {
      for (const pn of pNorms) {
        if (pn && (tn === pn || tn.startsWith(pn + path.sep))) {
          return {
            ruleId: 'host_baseline_backups',
            reason: `Protected host baseline backup path: ${path.basename(resolved)}`
          };
        }
      }
    }
  }

  // Active enhance/*.orig.bak protection unless explicitly marked expired
  const isEnhanceOrigBak = segmentsLower.includes('enhance') && baseLower.endsWith('.orig.bak');
  if (isEnhanceOrigBak && context.allowExpiredEnhanceOrigBak !== true) {
    return {
      ruleId: 'active_enhance_orig_bak',
      reason: `Protected active enhance backup: ${baseLower}`
    };
  }

  // Protect backups/ directory itself from whole-folder wipe (both standard and custom backupsDir, raw & canonical)
  const explicitBackupsNorm = context.backupsDir
    ? normalizePathCompare(context.backupsDir, platform)
    : '';
  const explicitBackupsCanon = context.backupsDir
    ? resolveCanonicalComparePath(context.backupsDir, fsImpl, platform)
    : '';
  if (
    (baseLower === 'backups' && segmentsLower.includes('antigravitycontextmeter')) ||
    (explicitBackupsNorm && targetNorms.includes(explicitBackupsNorm)) ||
    (explicitBackupsCanon && targetNorms.includes(explicitBackupsCanon))
  ) {
    return {
      ruleId: 'host_baseline_backups',
      reason: 'Protected host backups root directory cannot be deleted wholesale.'
    };
  }

  // Unless caller explicitly handles verified batch session deletion, protect conversations/ & brain/ core files
  if (context.allowSessionCoreDeletion !== true) {
    const convIdx = segmentsLower.lastIndexOf('conversations');
    if (convIdx !== -1 && convIdx >= segmentsLower.length - 3) {
      return {
        ruleId: 'session_conversations_core',
        reason: `Protected core conversations path: ${baseLower}`
      };
    }
    const brainIdx = segmentsLower.lastIndexOf('brain');
    if (brainIdx !== -1) {
      const afterBrain = segmentsLower.slice(brainIdx + 1);
      // brain root itself or brain/<sessionId> root or core artifact file
      if (afterBrain.length <= 1) {
        return {
          ruleId: 'session_brain_core',
          reason: 'Protected session brain directory root.'
        };
      }
      const inTempSubdir =
        afterBrain.includes('.system_generated') ||
        afterBrain.includes('tmp') ||
        afterBrain.includes('temp');
      if (!inTempSubdir || PROTECTED_CORE_BRAIN_BASENAMES.has(baseLower)) {
        return {
          ruleId: 'session_brain_core',
          reason: `Protected session brain core artifact: ${baseLower}`
        };
      }
    }
  }

  return null;
}

function assertNotProtectedCoreAsset(targetPath, context = {}) {
  const hit = classifyProtectedCoreAsset(targetPath, context);
  if (hit) {
    const err = new Error(`[${ERR_PROTECTED_ASSET_BLOCKED}] ${hit.reason} (${targetPath})`);
    err.code = ERR_PROTECTED_ASSET_BLOCKED;
    err.ruleId = hit.ruleId;
    err.targetPath = path.resolve(String(targetPath));
    throw err;
  }
  return { ok: true };
}

function verifyPathChainNoSymlinkSync(rootDir, targetPath, opts = {}) {
  const fsImpl = opts.fs || fs;
  const platform = opts.platform || process.platform;
  if (!rootDir || !targetPath)
    return { ok: false, code: 'INVALID_PATH', error: 'rootDir/targetPath required' };
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  let realRoot = resolvedRoot;
  let rootExists = false;
  let rootLstat = null;
  try {
    rootLstat = fsImpl.lstatSync(resolvedRoot);
  } catch (err) {
    if (opts.requireRootExist) {
      return { ok: false, code: err?.code || 'ROOT_MISSING', error: 'Managed root does not exist' };
    }
  }
  if (rootLstat) {
    let rootStat = rootLstat;
    if (rootLstat.isSymbolicLink()) {
      // Allow a legitimate symlink/junction on the managed root itself (e.g. ~/.gemini/antigravity -> D:\appdata),
      // resolving it to canonical realRoot and strictly banning symlinks on every descendant under realRoot.
      try {
        rootStat =
          typeof fsImpl.statSync === 'function' ? fsImpl.statSync(resolvedRoot) : rootLstat;
      } catch (err) {
        return {
          ok: false,
          code: ERR_SYMLINK_BLOCKED,
          error: 'Managed root symlink target is inaccessible'
        };
      }
    }
    if (!rootStat.isDirectory()) {
      return { ok: false, code: 'INVALID_PARENT_DIR', error: 'Managed root is not a directory' };
    }
    rootExists = true;
    try {
      realRoot =
        typeof fsImpl.realpathSync === 'function'
          ? fsImpl.realpathSync(resolvedRoot)
          : resolvedRoot;
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'REALPATH_FAILED',
        error: err?.message || 'Managed root realpath failed'
      };
    }
  }

  let rel;
  if (isSubPathSafe(resolvedRoot, resolvedTarget, platform)) {
    rel = path.relative(resolvedRoot, resolvedTarget);
  } else if (rootExists && isSubPathSafe(realRoot, resolvedTarget, platform)) {
    rel = path.relative(realRoot, resolvedTarget);
  } else {
    return { ok: false, code: 'PATH_OUTSIDE_ROOT', error: 'Target escapes managed root' };
  }

  if (!rel || rel === '.') return { ok: true, resolvedTarget: realRoot, realRoot };
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cur = realRoot;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    let st;
    try {
      st = fsImpl.lstatSync(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT' && opts.allowMissingLeaf && i === parts.length - 1) {
        return { ok: true, resolvedTarget: cur, realRoot, missingLeaf: true };
      }
      return { ok: false, code: err?.code || 'STAT_FAILED', error: err?.message || 'stat failed' };
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        code: ERR_SYMLINK_BLOCKED,
        error: `Symlink/junction blocked at: ${parts[i]}`
      };
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      return {
        ok: false,
        code: 'INVALID_PARENT_DIR',
        error: `Parent component is not a directory: ${parts[i]}`
      };
    }
  }
  try {
    const canonicalRoot =
      rootExists && typeof fsImpl.realpathSync === 'function'
        ? fsImpl.realpathSync(resolvedRoot)
        : realRoot;
    const realTarget = typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(cur) : cur;
    if (!isSubPathSafe(canonicalRoot, realTarget, platform)) {
      return { ok: false, code: ERR_SYMLINK_BLOCKED, error: 'Realpath escapes managed root' };
    }
  } catch (err) {
    if (!opts.allowMissingLeaf) {
      return {
        ok: false,
        code: err?.code || 'REALPATH_FAILED',
        error: err?.message || 'realpath failed'
      };
    }
  }
  return { ok: true, resolvedTarget: cur, realRoot };
}

async function verifyPathChainNoSymlinkAsync(fsp, rootDir, targetPath, opts = {}) {
  const fspImpl = fsp || fs.promises;
  const platform = opts.platform || process.platform;
  if (!rootDir || !targetPath)
    return { ok: false, code: 'INVALID_PATH', error: 'rootDir/targetPath required' };
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);

  let realRoot = resolvedRoot;
  let rootExists = false;
  let rootLstat = null;
  try {
    rootLstat = await fspImpl.lstat(resolvedRoot);
  } catch (err) {
    if (opts.requireRootExist) {
      return { ok: false, code: err?.code || 'ROOT_MISSING', error: 'Managed root does not exist' };
    }
  }
  if (rootLstat) {
    let rootStat = rootLstat;
    if (rootLstat.isSymbolicLink()) {
      try {
        rootStat =
          typeof fspImpl.stat === 'function' ? await fspImpl.stat(resolvedRoot) : rootLstat;
      } catch (err) {
        return {
          ok: false,
          code: ERR_SYMLINK_BLOCKED,
          error: 'Managed root symlink target is inaccessible'
        };
      }
    }
    if (!rootStat.isDirectory()) {
      return { ok: false, code: 'INVALID_PARENT_DIR', error: 'Managed root is not a directory' };
    }
    rootExists = true;
    try {
      realRoot =
        typeof fspImpl.realpath === 'function'
          ? await fspImpl.realpath(resolvedRoot)
          : resolvedRoot;
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'REALPATH_FAILED',
        error: err?.message || 'Managed root realpath failed'
      };
    }
  }

  let rel;
  if (isSubPathSafe(resolvedRoot, resolvedTarget, platform)) {
    rel = path.relative(resolvedRoot, resolvedTarget);
  } else if (rootExists && isSubPathSafe(realRoot, resolvedTarget, platform)) {
    rel = path.relative(realRoot, resolvedTarget);
  } else {
    return { ok: false, code: 'PATH_OUTSIDE_ROOT', error: 'Target escapes managed root' };
  }

  if (!rel || rel === '.') return { ok: true, resolvedTarget: realRoot, realRoot };
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cur = realRoot;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    let st;
    try {
      st = await fspImpl.lstat(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT' && opts.allowMissingLeaf && i === parts.length - 1) {
        return { ok: true, resolvedTarget: cur, realRoot, missingLeaf: true };
      }
      return { ok: false, code: err?.code || 'STAT_FAILED', error: err?.message || 'stat failed' };
    }
    if (st.isSymbolicLink()) {
      return {
        ok: false,
        code: ERR_SYMLINK_BLOCKED,
        error: `Symlink/junction blocked at: ${parts[i]}`
      };
    }
    if (i < parts.length - 1 && !st.isDirectory()) {
      return {
        ok: false,
        code: 'INVALID_PARENT_DIR',
        error: `Parent component is not a directory: ${parts[i]}`
      };
    }
  }
  try {
    const canonicalRoot =
      rootExists && typeof fspImpl.realpath === 'function'
        ? await fspImpl.realpath(resolvedRoot)
        : realRoot;
    const realTarget = typeof fspImpl.realpath === 'function' ? await fspImpl.realpath(cur) : cur;
    if (!isSubPathSafe(canonicalRoot, realTarget, platform)) {
      return { ok: false, code: ERR_SYMLINK_BLOCKED, error: 'Realpath escapes managed root' };
    }
  } catch (err) {
    if (!opts.allowMissingLeaf) {
      return {
        ok: false,
        code: err?.code || 'REALPATH_FAILED',
        error: err?.message || 'realpath failed'
      };
    }
  }
  return { ok: true, resolvedTarget: cur, realRoot };
}

function canonicalizeTargetList(items = []) {
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => {
      if (typeof item === 'string') return { id: item.trim(), bytes: 0 };
      if (!item || typeof item !== 'object') return null;
      return {
        id: String(item.id || item.path || item.scopeKey || item.sessionId || '').trim(),
        bytes: Number.isFinite(Number(item.bytes))
          ? Math.max(0, Math.trunc(Number(item.bytes)))
          : 0,
        ...(item.subkind ? { subkind: String(item.subkind) } : {})
      };
    })
    .filter((x) => x && x.id)
    .sort((a, b) => a.id.localeCompare(b.id) || a.bytes - b.bytes);
}

function computeImpactFingerprint(descriptor = {}) {
  const payload = {
    v: 1,
    category: String(descriptor.category || '').trim(),
    mode: String(descriptor.mode || '').trim(),
    itemCount: Math.max(0, Math.trunc(Number(descriptor.itemCount) || 0)),
    reclaimableBytes: Math.max(0, Math.trunc(Number(descriptor.reclaimableBytes) || 0)),
    scopeIds: Array.from(
      new Set(
        (Array.isArray(descriptor.scopeIds) ? descriptor.scopeIds : [])
          .map((s) => String(s || '').trim())
          .filter(Boolean)
      )
    ).sort(),
    targets: canonicalizeTargetList(descriptor.targets || [])
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function validateTargetScopeIdentifiers(
  ids = [],
  { allowEmpty = false, fieldName = 'sessionIds' } = {}
) {
  if (!Array.isArray(ids)) {
    return {
      ok: false,
      code: 'INVALID_TARGET_SCOPE',
      error: `${fieldName} must be an explicit array`
    };
  }
  if (!allowEmpty && ids.length === 0) {
    return { ok: false, code: 'EMPTY_TARGET_SCOPE', error: `${fieldName} cannot be empty` };
  }
  const normalized = [];
  const seen = new Set();
  for (const raw of ids) {
    const str = typeof raw === 'string' ? raw.trim() : '';
    if (!str) {
      return {
        ok: false,
        code: 'INVALID_TARGET_SCOPE',
        error: `${fieldName} contains empty identifier`
      };
    }
    if (
      str.includes('*') ||
      str.includes('?') ||
      str.includes('..') ||
      str.includes('/') ||
      str.includes('\\') ||
      str.includes('\0')
    ) {
      return {
        ok: false,
        code: 'INVALID_TARGET_SCOPE',
        error: `Wildcard or path-traversal rejected in ${fieldName}`
      };
    }
    if (!seen.has(str)) {
      seen.add(str);
      normalized.push(str);
    }
  }
  return { ok: true, ids: normalized };
}

function createSafeDeleteGuard(options = {}) {
  const ttlMs =
    Number.isFinite(Number(options.ttlMs)) && Number(options.ttlMs) > 0
      ? Math.trunc(Number(options.ttlMs))
      : DEFAULT_TOKEN_TTL_MS;
  const maxTokens =
    Number.isFinite(Number(options.maxTokens)) && Number(options.maxTokens) > 0
      ? Math.trunc(Number(options.maxTokens))
      : DEFAULT_MAX_TOKENS;
  const tokens = new Map();

  function pruneExpired(nowMs) {
    for (const [k, rec] of tokens.entries()) {
      if (!rec || rec.expiresAt <= nowMs) {
        tokens.delete(k);
      }
    }
    while (tokens.size >= maxTokens) {
      const oldestKey = tokens.keys().next().value;
      if (oldestKey === undefined) break;
      tokens.delete(oldestKey);
    }
  }

  function issuePreviewToken(impactPlan = {}, opts = {}) {
    const category = String(impactPlan.category || '').trim();
    if (!CLEANUP_CATEGORY_SET.has(category)) {
      const err = new Error(`Invalid cleanup category: ${category}`);
      err.code = 'INVALID_CLEANUP_CATEGORY';
      throw err;
    }

    const cascadeEffects = Array.isArray(impactPlan.cascadeEffects)
      ? impactPlan.cascadeEffects
      : [];
    if (category !== 'batchSessions' && cascadeEffects.length > 0) {
      const err = new Error(
        `[${ERR_IMPLICIT_CASCADE_FORBIDDEN}] Non-batch category "${category}" cannot declare cascadeEffects.`
      );
      err.code = ERR_IMPLICIT_CASCADE_FORBIDDEN;
      throw err;
    }

    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    pruneExpired(nowMs);

    const mode = String(impactPlan.mode || 'selected').trim();
    const itemCount = Math.max(0, Math.trunc(Number(impactPlan.itemCount) || 0));
    const reclaimableBytes = Math.max(0, Math.trunc(Number(impactPlan.reclaimableBytes) || 0));
    const totalBaselineCount = Math.max(0, Math.trunc(Number(impactPlan.totalBaselineCount) || 0));

    const requiresElevatedWarning = Boolean(
      impactPlan.requiresElevatedWarning ||
        (mode === 'orphans' &&
          totalBaselineCount > 0 &&
          itemCount > 10 &&
          itemCount / totalBaselineCount > 0.8)
    );
    const elevatedWarningReason = requiresElevatedWarning
      ? impactPlan.elevatedWarningReason || 'ORPHAN_RATIO_EXCEEDS_80PCT'
      : null;

    const fingerprint =
      typeof impactPlan.fingerprint === 'string' && impactPlan.fingerprint.length === 64
        ? impactPlan.fingerprint
        : computeImpactFingerprint({
            category,
            mode,
            itemCount,
            reclaimableBytes,
            scopeIds:
              impactPlan.scopeIds ||
              (Array.isArray(impactPlan.affectedSessions)
                ? impactPlan.affectedSessions.map((s) => s && (s.id || s.sessionId || s.scopeKey))
                : []),
            targets: impactPlan.targets || impactPlan.affectedArtifacts || []
          });

    const confirmToken = `acv_del_${crypto.randomBytes(18).toString('base64url')}`;
    const tokenTtl =
      Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) > 0
        ? Math.trunc(Number(opts.ttlMs))
        : ttlMs;
    const expiresAt = nowMs + tokenTtl;
    const activeSessionId =
      typeof impactPlan.activeSessionId === 'string' && impactPlan.activeSessionId.trim()
        ? impactPlan.activeSessionId.trim()
        : null;

    const record = {
      confirmToken,
      fingerprint,
      category,
      mode,
      itemCount,
      reclaimableBytes,
      activeSessionId,
      createdAt: nowMs,
      expiresAt,
      requiresElevatedWarning,
      elevatedWarningReason
    };
    tokens.set(confirmToken, record);

    return {
      ok: true,
      confirmToken,
      fingerprint,
      expiresAt,
      category,
      mode,
      itemCount,
      reclaimableBytes,
      affectedSessions: Array.isArray(impactPlan.affectedSessions)
        ? impactPlan.affectedSessions
        : [],
      affectedArtifacts: Array.isArray(impactPlan.affectedArtifacts)
        ? impactPlan.affectedArtifacts
        : [],
      cascadeEffects: category === 'batchSessions' ? cascadeEffects : [],
      untouchedGuarantees: Array.isArray(impactPlan.untouchedGuarantees)
        ? impactPlan.untouchedGuarantees
        : [],
      reversible: Boolean(impactPlan.reversible),
      undoWindowHint: impactPlan.undoWindowHint || null,
      requiresElevatedWarning,
      ...(elevatedWarningReason ? { elevatedWarningReason } : {}),
      ...(activeSessionId ? { activeSessionId } : {}),
      ...(impactPlan.extra && typeof impactPlan.extra === 'object' ? impactPlan.extra : {})
    };
  }

  function verifyAndConsumeToken({
    confirmToken,
    expectedFingerprint,
    actualFingerprint = null,
    category = null,
    expectedActiveSessionId = null,
    currentActiveSessionId = null,
    nowMs = Date.now()
  } = {}) {
    const tok = typeof confirmToken === 'string' ? confirmToken.trim() : '';
    if (!tok || !tokens.has(tok)) {
      return {
        ok: false,
        code: ERR_CONFIRM_TOKEN_INVALID,
        error:
          'Confirmation token is missing, invalid, or already consumed. Please preview impact again.'
      };
    }

    const rec = tokens.get(tok);
    // Single-use: always consume immediately to prevent replay or race reuse.
    tokens.delete(tok);

    if (!rec || rec.expiresAt <= nowMs) {
      return {
        ok: false,
        code: ERR_CONFIRM_TOKEN_EXPIRED,
        error: 'Confirmation preview expired. Please preview impact again before confirming.'
      };
    }

    if (category && rec.category !== category) {
      return {
        ok: false,
        code: ERR_CONFIRM_TOKEN_SCOPE_MISMATCH,
        error: `Confirmation token category mismatch (expected ${rec.category}, got ${category}).`
      };
    }

    const cleanExpectedActive =
      typeof expectedActiveSessionId === 'string' && expectedActiveSessionId.trim()
        ? expectedActiveSessionId.trim()
        : rec.activeSessionId;
    const cleanCurrentActive =
      typeof currentActiveSessionId === 'string' && currentActiveSessionId.trim()
        ? currentActiveSessionId.trim()
        : null;

    if (cleanExpectedActive && cleanCurrentActive && cleanExpectedActive !== cleanCurrentActive) {
      return {
        ok: false,
        code: ERR_IMPACT_DRIFT_ABORTED,
        reason: 'active_session_changed',
        error:
          'Active session changed while confirmation modal was open. Operation aborted to prevent cross-session deletion.'
      };
    }

    const cleanExpectedFp =
      typeof expectedFingerprint === 'string' ? expectedFingerprint.trim() : '';
    if (!cleanExpectedFp || cleanExpectedFp !== rec.fingerprint) {
      return {
        ok: false,
        code: ERR_IMPACT_DRIFT_ABORTED,
        reason: 'expected_fingerprint_mismatch',
        error: 'Impact fingerprint mismatch. Please preview impact again before confirming.'
      };
    }

    if (
      typeof actualFingerprint === 'string' &&
      actualFingerprint.trim() &&
      actualFingerprint.trim() !== rec.fingerprint
    ) {
      return {
        ok: false,
        code: ERR_IMPACT_DRIFT_ABORTED,
        reason: 'live_state_drifted',
        error:
          'Target items changed on disk since preview. Operation aborted to prevent unintended deletion.'
      };
    }

    return { ok: true, tokenRecord: rec };
  }

  function invalidateToken(confirmToken) {
    if (typeof confirmToken === 'string' && confirmToken.trim()) {
      return tokens.delete(confirmToken.trim());
    }
    return false;
  }

  function getActiveTokenCount() {
    pruneExpired(Date.now());
    return tokens.size;
  }

  function clearAllTokensForTest() {
    tokens.clear();
  }

  return {
    issuePreviewToken,
    verifyAndConsumeToken,
    invalidateToken,
    getActiveTokenCount,
    clearAllTokensForTest
  };
}

const defaultSafeDeleteGuard = createSafeDeleteGuard();

module.exports = {
  ERR_PROTECTED_ASSET_BLOCKED,
  ERR_IMPACT_DRIFT_ABORTED,
  ERR_CONFIRM_TOKEN_INVALID,
  ERR_CONFIRM_TOKEN_EXPIRED,
  ERR_CONFIRM_TOKEN_SCOPE_MISMATCH,
  ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
  ERR_IMPLICIT_CASCADE_FORBIDDEN,
  ERR_SYMLINK_BLOCKED,
  CLEANUP_CATEGORIES,
  CLEANUP_CATEGORY_SET,
  PROTECTED_CORE_ASSET_RULES,
  DEFAULT_TOKEN_TTL_MS,
  DEFAULT_MAX_TOKENS,
  isSubPathSafe,
  classifyProtectedCoreAsset,
  assertNotProtectedCoreAsset,
  verifyPathChainNoSymlinkSync,
  verifyPathChainNoSymlinkAsync,
  computeImpactFingerprint,
  validateTargetScopeIdentifiers,
  createSafeDeleteGuard,
  defaultSafeDeleteGuard
};
