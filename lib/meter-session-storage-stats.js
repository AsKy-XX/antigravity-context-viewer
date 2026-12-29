'use strict';

const { sha256Buffer, yieldEventLoop } = require('./runtime-utils');

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const zlib = require('node:zlib');
const {
  BOOKMARKS_FILENAME,
  resolveBookmarksStateDir,
  resolveBookmarksFilePath,
  normalizeBookmarkCascadeId,
  extractCascadeIdFromBookmarkId,
  invalidateSessionBookmarksCache,
  checkBookmarkPathSymlinkAsync,
  readSessionBookmarksStoreSync,
  inspectSessionBookmarksStorage,
  dispatchSessionBookmarksAction
} = require('./meter-session-bookmarks');
const {
  SIDEBAR_DECORATIONS_FILENAME,
  resolveDecorationsStateDir,
  resolveDecorationsFilePath,
  normalizeDecorationCascadeId,
  invalidateSidebarDecorationsCache,
  checkDecorationsPathSymlinkAsync,
  readSidebarDecorationsStoreSync,
  inspectSidebarDecorationsStorage,
  dispatchSidebarDecorationsAction
} = require('./meter-sidebar-decorations');
const {
  withFileLockAsync,
  invalidateJsonReadCache
} = require('./meter-storage');
const {
  assertSafeWriteTarget,
  assertSafeWriteTargetAsync,
  isTestRuntime,
  isInsideSafeSandbox,
  ERR_TEST_PROD_LEAK_BLOCKED
} = require('./storage-guard');
const {
  ERR_PROTECTED_ASSET_BLOCKED,
  ERR_IMPACT_DRIFT_ABORTED,
  ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
  computeImpactFingerprint,
  validateTargetScopeIdentifiers,
  defaultSafeDeleteGuard
} = require('./safe-delete-guard');
const {
  scanRetentionCandidates,
  previewRetentionCleanup,
  previewRetentionCleanupAsync,
  executeRetentionCleanup,
  executeRetentionCleanupAsync
} = require('./storage-retention');

let sessionBatchModCache = null;
function loadSessionBatchModSafe() {
  if (!sessionBatchModCache) {
    try { sessionBatchModCache = require('./meter-session-batch'); } catch { sessionBatchModCache = null; }
  }
  return sessionBatchModCache;
}

const STATUS_BACKUP_BLOB_FILENAME = 'plugin_session_statuses.json.gz';
const MAX_STORAGE_STATS_CACHE_BYTES = 10 * 1024 * 1024;

let wslBridgeUtils = null;
try {
  wslBridgeUtils = require('./wsl-bridge-utils');
} catch {
  wslBridgeUtils = null;
}

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const CACHE_SCHEMA_VERSION = 1;
const CACHE_FILENAME = 'session_storage_stats_cache_v1.json';
const VAULT_DIRNAME = 'storage_reclaim_vault';

const VALID_CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const VALID_TX_ID_RE = /^tx_[0-9]{10,16}_[a-f0-9]{6,24}$/;
const TRANSCRIPT_FILENAME_RE = /^transcript(?:[_.-][a-zA-Z0-9_-]+)?\.jsonl$/i;
const PROTECTED_SQLITE_SUFFIXES = Object.freeze(['.db', '.db-wal', '.db-shm']);
const TRANSIENT_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const DEFAULT_RENAME_MAX_RETRIES = 5;
const DEFAULT_RENAME_BASE_DELAY_MS = 15;

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_AGE_DAYS = 3;
const DEFAULT_MIN_STEP_LOG_BYTES = 16 * 1024;
const DEFAULT_MIN_TASK_LOG_BYTES = 16 * 1024;
const DEFAULT_MIN_SCRATCH_BYTES = 1;
const DEFAULT_YIELD_EVERY_OPS = 32;
const DEFAULT_SCAN_CONCURRENCY = 16;
const DEFAULT_STAT_CONCURRENCY = 16;
const DEFAULT_CACHE_PERSIST_THROTTLE_MS = 1200;
const DEFAULT_DIR_REVALIDATE_MS = 30 * 1000;
const VAULT_LOCK_SUFFIX = '.op.lock';
const DEFAULT_VAULT_LOCK_STALE_MS = 60 * 1000;

const MB_UNIT = 1024 * 1024;
const RESTORABLE_MANIFEST_STATES = new Set(['committed', 'partial']);
const DEFAULT_MAX_RESTORE_BLOB_BYTES = 256 * MB_UNIT;
const DEFAULT_DRAFT_VAULT_BACKUP_MAX_BYTES = 16 * MB_UNIT;
const DEFAULT_VAULT_KEEP_MAX_COUNT = 20;
const DEFAULT_VAULT_MAX_TOTAL_BYTES = 128 * MB_UNIT;
const DEFAULT_VAULT_MAX_AGE_MS = 7 * DAY_MS;
const DEFAULT_VAULT_STAGING_GRACE_MS = 10 * 60 * 1000;
const DRAFT_BACKUP_BLOB_FILENAME = 'plugin_composer_drafts.json.gz';
const DEFAULT_HUGE_SESSION_THRESHOLD_BYTES = 50 * MB_UNIT;
const DEFAULT_HEAVY_MEDIA_RATIO_THRESHOLD = 0.60;
const DEFAULT_HEAVY_MEDIA_MIN_BYTES = 10 * MB_UNIT;
const DEFAULT_MODERATE_TOTAL_BYTES = 150 * MB_UNIT;
const DEFAULT_BLOATED_TOTAL_BYTES = 500 * MB_UNIT;
const DEFAULT_MODERATE_RECLAIM_BYTES = 15 * MB_UNIT;
const DEFAULT_BLOATED_RECLAIM_BYTES = 80 * MB_UNIT;

const MEDIA_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif', '.heic', '.heif', '.tif', '.tiff',
  '.mp4', '.webm', '.mov', '.avi', '.mkv', '.m4v', '.ogv',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.weba'
]);

const STORAGE_CATEGORIES = Object.freeze([
  'transcriptBytes',
  'mediaBytes',
  'tempSystemBytes',
  'artifactOtherBytes'
]);

const activeVaultOperations = new Map();

function isVaultLockPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function parseVaultLockPayload(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return { pid: null, op: '', txId: null, nonce: null, createdAtMs: 0 };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const pid = Number(parsed.pid);
      const createdAtMs = Number(parsed.createdAtMs);
      return {
        pid: Number.isInteger(pid) && pid > 0 ? pid : null,
        op: typeof parsed.op === 'string' ? parsed.op : '',
        txId: typeof parsed.txId === 'string' && parsed.txId ? parsed.txId : null,
        nonce: typeof parsed.nonce === 'string' && parsed.nonce ? parsed.nonce : null,
        createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : 0
      };
    }
  } catch { }
  return { pid: null, op: '', txId: null, nonce: null, createdAtMs: 0 };
}

function isDirectoryDueForRevalidation(prevDirNode, policy, options = {}) {
  const revalidateMs = Number.isFinite(Number(options?.dirRevalidateMs))
    ? Math.max(0, Number(options.dirRevalidateMs))
    : DEFAULT_DIR_REVALIDATE_MS;
  if (revalidateMs === 0) return true;
  const verifiedAtMs = Number(prevDirNode?.verifiedAtMs);
  if (!Number.isFinite(verifiedAtMs) || verifiedAtMs <= 0) return true;
  const nowMs = Number(policy?.nowMs);
  if (!Number.isFinite(nowMs) || nowMs <= 0) return true;
  return nowMs < verifiedAtMs || (nowMs - verifiedAtMs) >= revalidateMs;
}

function resolveVaultLockFilePath(vaultRoot) {
  const resolved = path.resolve(String(vaultRoot || '')).replace(/[\\/]+$/, '');
  return `${resolved}${VAULT_LOCK_SUFFIX}`;
}

async function acquireVaultOperationLock(fsp, vaultRoot, opInfo = {}, options = {}) {
  const vaultLockKey = normalizeFsPathForCompare(vaultRoot);
  const op = opInfo.op === 'restore' ? 'restore' : 'reclaim';
  const txId = typeof opInfo.txId === 'string' && opInfo.txId ? opInfo.txId : null;
  const createVaultDir = options.createVaultDir !== false;
  const staleMs = Number.isFinite(Number(options.vaultLockStaleMs))
    ? Math.max(100, Number(options.vaultLockStaleMs))
    : DEFAULT_VAULT_LOCK_STALE_MS;

  const existingMem = activeVaultOperations.get(vaultLockKey);
  if (existingMem) {
    return {
      acquired: false,
      source: 'memory',
      holderOp: existingMem.op,
      holderTxId: existingMem.txId,
      holderPid: process.pid
    };
  }

  const nonce = crypto.randomBytes(8).toString('hex');
  activeVaultOperations.set(vaultLockKey, {
    op,
    txId,
    nonce,
    startedAt: Date.now()
  });

  let acquiredLockFilePath = null;
  const release = async () => {
    try {
      if (acquiredLockFilePath) {
        if (fsp === fs.promises) {
          let shouldUnlink = true;
          try {
            const curRaw = fs.readFileSync(acquiredLockFilePath, 'utf8');
            const cur = parseVaultLockPayload(curRaw);
            if (cur.nonce && cur.nonce !== nonce) shouldUnlink = false;
          } catch (err) {
            if (err && err.code === 'ENOENT') shouldUnlink = false;
          }
          if (shouldUnlink) {
            try { fs.unlinkSync(acquiredLockFilePath); } catch { }
          }
        } else if (typeof fsp.unlink === 'function') {
          let shouldUnlink = true;
          if (typeof fsp.readFile === 'function') {
            try {
              const curRaw = await fsp.readFile(acquiredLockFilePath, 'utf8');
              const cur = parseVaultLockPayload(curRaw);
              if (cur.nonce && cur.nonce !== nonce) {
                shouldUnlink = false;
              }
            } catch (err) {
              if (err && err.code === 'ENOENT') shouldUnlink = false;
            }
          }
          if (shouldUnlink) {
            await fsp.unlink(acquiredLockFilePath).catch(() => { });
          }
        }
      }
    } finally {
      if (activeVaultOperations.get(vaultLockKey)?.nonce === nonce) {
        activeVaultOperations.delete(vaultLockKey);
      }
    }
  };

  try {
    const candidateLockPath = resolveVaultLockFilePath(vaultRoot);
    const lockParentDir = path.dirname(candidateLockPath);
    const resolvedParentDir = path.resolve(lockParentDir);
    const parsedParent = path.parse(resolvedParentDir);
    const relFromFsRoot = path.relative(parsedParent.root, resolvedParentDir);
    const ancestorParts = relFromFsRoot ? relFromFsRoot.split(/[\\/]+/).filter(Boolean) : [];
    let walkCur = parsedParent.root;
    for (let i = 0; i < ancestorParts.length; i += 1) {
      walkCur = path.join(walkCur, ancestorParts[i]);
      if (i === 0 && ancestorParts.length > 1) continue;
      const ancStat = await safeLstat(fsp, walkCur);
      if (ancStat && ancStat.isSymbolicLink()) {
        await release();
        return {
          acquired: false,
          source: 'security',
          errorCode: 'SYMLINK_PATH_BLOCKED',
          error: '保险箱锁父路径链路包含符号链接，已拦截'
        };
      }
    }
    const parentStat = await safeLstat(fsp, lockParentDir);
    if (parentStat && parentStat.isSymbolicLink()) {
      await release();
      return {
        acquired: false,
        source: 'security',
        errorCode: 'SYMLINK_PATH_BLOCKED',
        error: '保险箱锁父目录为符号链接，已拦截'
      };
    }
    const parentReady = Boolean(parentStat && parentStat.isDirectory());
    if (!parentReady) {
      if (parentStat && !parentStat.isDirectory()) {
        await release();
        return {
          acquired: false,
          source: 'security',
          errorCode: 'VAULT_PATH_UNSAFE',
          error: '保险箱锁父路径非有效目录，已拦截'
        };
      }
      if (!createVaultDir) {
        await release();
        return {
          acquired: false,
          source: 'missing_dir',
          errorCode: 'VAULT_DIR_MISSING',
          error: '保险箱父目录不存在'
        };
      }
      await fsp.mkdir(lockParentDir, { recursive: true, mode: 0o700 });
    }

    if (typeof fsp.open !== 'function' || typeof fsp.unlink !== 'function') {
      return { acquired: true, release };
    }

    const lockPayload = JSON.stringify({
      version: 1,
      pid: process.pid,
      op,
      txId,
      nonce,
      createdAtMs: Date.now()
    });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let fh = null;
      try {
        fh = await fsp.open(candidateLockPath, 'wx');
        await fh.writeFile(lockPayload, 'utf8');
        await fh.close();
        fh = null;
        acquiredLockFilePath = candidateLockPath;
        return { acquired: true, release };
      } catch (err) {
        if (fh) {
          await fh.close().catch(() => { });
        }
        if (!err || err.code !== 'EEXIST') {
          if (!createVaultDir && err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            await release();
            return {
              acquired: false,
              source: 'missing_dir',
              errorCode: err.code === 'ENOTDIR' ? 'VAULT_PATH_UNSAFE' : 'VAULT_DIR_MISSING',
              error: '保险箱锁目录不可用'
            };
          }
          throw err;
        }

        const lockStat = await safeLstat(fsp, candidateLockPath);
        if (!lockStat) {
          continue;
        }
        let rawLock = '';
        try {
          rawLock = await fsp.readFile(candidateLockPath, 'utf8');
        } catch { }
        const holder = parseVaultLockPayload(rawLock);
        const refCreatedAt = holder.createdAtMs || Number(lockStat.mtimeMs) || 0;
        const lockAgeMs = Math.max(0, Date.now() - refCreatedAt);
        const ownerDead = holder.pid !== null && holder.pid !== process.pid && !isVaultLockPidAlive(holder.pid);
        const expired = lockAgeMs >= staleMs;
        const corruptStale = holder.pid === null && lockAgeMs >= 200;

        if (attempt === 0 && (ownerDead || expired || corruptStale)) {
          await fsp.unlink(candidateLockPath).catch(() => { });
          continue;
        }

        if (activeVaultOperations.get(vaultLockKey)?.nonce === nonce) {
          activeVaultOperations.delete(vaultLockKey);
        }
        return {
          acquired: false,
          source: 'file',
          holderOp: holder.op || 'unknown',
          holderTxId: holder.txId || null,
          holderPid: holder.pid
        };
      }
    }

    if (activeVaultOperations.get(vaultLockKey)?.nonce === nonce) {
      activeVaultOperations.delete(vaultLockKey);
    }
    return {
      acquired: false,
      source: 'file',
      holderOp: 'unknown',
      holderTxId: null,
      holderPid: null
    };
  } catch (err) {
    await release();
    throw err;
  }
}

function isValidConversationId(id) {
  return typeof id === 'string' && VALID_CONVERSATION_ID_RE.test(id.trim());
}

function isRecognizedActiveSessionId(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('.') || trimmed.startsWith('__root_')) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (isValidConversationId(trimmed)) return true;
  return Boolean(normalizeBookmarkCascadeId(trimmed));
}

function isValidTxId(txId) {
  return typeof txId === 'string' && VALID_TX_ID_RE.test(txId.trim());
}

function toPosixRelPath(relPath) {
  return String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
}

function isSubPathSafe(parentDir, targetPath) {
  if (!parentDir || !targetPath) return false;
  const resolvedParent = path.resolve(parentDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedParent, resolvedTarget);
  if (!rel || rel === '') return false;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return true;
}

function normalizeScanConcurrency(value, fallback = DEFAULT_SCAN_CONCURRENCY) {
  const num = Number(value);
  if (Number.isFinite(num) && num >= 1) {
    return Math.max(1, Math.floor(num));
  }
  const fb = Number(fallback);
  return Number.isFinite(fb) && fb >= 1 ? Math.max(1, Math.floor(fb)) : DEFAULT_SCAN_CONCURRENCY;
}

async function runBoundedAsyncPool(items, concurrency, workerFn, options = {}) {
  const list = Array.isArray(items) ? items : Array.from(items || []);
  const len = list.length;
  if (len === 0) return [];
  const yieldEvery =
    Number.isFinite(Number(options?.yieldEvery)) && Number(options.yieldEvery) >= 1
      ? Math.floor(Number(options.yieldEvery))
      : 0;
  if (len === 1) {
    return [await workerFn(list[0], 0)];
  }
  const limit = Math.min(normalizeScanConcurrency(concurrency), len);
  const results = new Array(len);
  let nextIndex = 0;
  let completedCount = 0;
  let hasError = false;
  let firstError;

  async function runWorker() {
    while (!hasError) {
      const idx = nextIndex;
      if (idx >= len) return;
      nextIndex += 1;
      try {
        results[idx] = await workerFn(list[idx], idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
      completedCount += 1;
      if (!hasError && yieldEvery > 0 && completedCount % yieldEvery === 0 && nextIndex < len) {
        await yieldEventLoop();
      }
    }
  }

  const workers = [];
  for (let i = 0; i < limit; i += 1) {
    workers.push(runWorker());
  }
  await Promise.allSettled(workers);
  if (hasError) {
    throw firstError;
  }
  return results;
}

function resolveMaxRestoreBlobBytes(options = {}) {
  const raw = Number(options?.maxRestoreBlobBytes);
  if (Number.isFinite(raw) && raw >= 1) {
    return Math.floor(raw);
  }
  return DEFAULT_MAX_RESTORE_BLOB_BYTES;
}

function resolveGunzipMaxOutputLength(expectedSize, options = {}) {
  const hardMax = resolveMaxRestoreBlobBytes(options);
  const sizeNum = Number(expectedSize);
  if (!Number.isSafeInteger(sizeNum) || sizeNum < 0) {
    return null;
  }
  if (sizeNum > hardMax) {
    return { ok: false, hardMax, declaredSize: sizeNum };
  }
  return { ok: true, maxOutputLength: Math.max(1, sizeNum), hardMax, declaredSize: sizeNum };
}

function buildCanonicalManifestCore(m) {
  const core = {
    version: Number(m.version) || 1,
    txId: String(m.txId || ''),
    createdAt: Number(m.createdAt) || 0,
    totalReclaimedBytes: Number(m.totalReclaimedBytes) || 0,
    fileCount: Number(m.fileCount) || 0,
    policy: m.policy || null,
    entries: Array.isArray(m.entries) ? m.entries : []
  };
  if (m && m.pluginDraftBackup && typeof m.pluginDraftBackup === 'object') {
    core.pluginDraftBackup = m.pluginDraftBackup;
  }
  if (m && m.pluginBookmarkBackup && typeof m.pluginBookmarkBackup === 'object') {
    core.pluginBookmarkBackup = m.pluginBookmarkBackup;
  }
  if (m && m.pluginSidebarDecorationsBackup && typeof m.pluginSidebarDecorationsBackup === 'object') {
    core.pluginSidebarDecorationsBackup = m.pluginSidebarDecorationsBackup;
  }
  if (m && m.pluginStatusBackup && typeof m.pluginStatusBackup === 'object') {
    core.pluginStatusBackup = m.pluginStatusBackup;
  }
  return core;
}

function buildSignedManifestPayload(manifestBase) {
  const manifestHash = sha256Buffer(
    Buffer.from(JSON.stringify(buildCanonicalManifestCore(manifestBase)), 'utf8')
  );
  return { ...manifestBase, manifestHash };
}

function isProtectedSqliteConversationFilename(filename) {
  const lower = String(filename || '').toLowerCase();
  if (!lower) return false;
  for (const suffix of PROTECTED_SQLITE_SUFFIXES) {
    if (lower.endsWith(suffix) && lower.length > suffix.length) {
      return true;
    }
  }
  return false;
}

function extractConversationIdFromConvFilename(filename, allowExtendedBookmarkId = false) {
  const raw = String(filename || '');
  const lower = raw.toLowerCase();
  const checkFn = allowExtendedBookmarkId ? isRecognizedActiveSessionId : isValidConversationId;
  if (lower.endsWith('.pb')) {
    const cid = raw.slice(0, -3);
    return checkFn(cid) ? cid : '';
  }
  for (const suffix of PROTECTED_SQLITE_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      const cid = raw.slice(0, -suffix.length);
      return checkFn(cid) ? cid : '';
    }
  }
  return '';
}

function areConvDbFilesEqual(prevList, nextList) {
  const a = Array.isArray(prevList) ? prevList : [];
  const b = Array.isArray(nextList) ? nextList : [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      String(a[i]?.name || '') !== String(b[i]?.name || '')
      || Number(a[i]?.size) !== Number(b[i]?.size)
      || Number(a[i]?.mtimeMs) !== Number(b[i]?.mtimeMs)
    ) {
      return false;
    }
  }
  return true;
}

function discoverExistingProfileSubdirsSync(cliBaseDir, fsImpl = fs) {
  const out = [];
  if (!cliBaseDir || typeof cliBaseDir !== 'string') return out;
  const profilesRoot = path.join(path.resolve(cliBaseDir), 'profiles');
  try {
    const rootStat = fsImpl.lstatSync(profilesRoot);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return out;
    const entries = fsImpl.readdirSync(profilesRoot, { withFileTypes: true });
    const names = [];
    for (const entry of entries) {
      if (!entry || !entry.name || entry.name === '.' || entry.name === '..') continue;
      if (typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) continue;
      names.push(entry.name);
    }
    names.sort((a, b) => a.localeCompare(b));
    for (const name of names) {
      const subDir = path.join(profilesRoot, name);
      try {
        const st = fsImpl.lstatSync(subDir);
        if (st && !st.isSymbolicLink() && st.isDirectory()) {
          out.push(subDir);
        }
      } catch { }
    }
  } catch { }
  return out;
}

const IGNORED_STORAGE_WSL_DISTRO_RE = /^(?:docker-desktop(?:-data)?|rancher-desktop(?:-data)?|podman-machine.*)$/i;
const STORAGE_WSL_CACHE_BY_FS = new WeakMap();
const DEFAULT_STORAGE_WSL_CACHE_TTL_MS = 10000;
const DEFAULT_STORAGE_WSL_SYNC_BUDGET_MS = 200;
const MAX_STORAGE_WSL_DISTROS_SCAN = 16;
const MAX_STORAGE_WSL_HOMES_PER_DISTRO = 16;

function isStorageSandboxTestMode(options = {}) {
  const envObj = options.env || process.env || {};
  return Boolean(
    options.testMode === true
    || envObj.AG_METER_TEST_MODE === '1'
    || Boolean(envObj.NODE_TEST_CONTEXT)
  );
}

function hasExplicitWslStorageOptions(options = {}) {
  if (!options || typeof options !== 'object') return false;
  return Boolean(
    options.includeWsl === true
    || options.enableWslBridge === true
    || typeof options.wslBridgeProbe === 'function'
    || (Array.isArray(options.wslHomes) && options.wslHomes.length > 0)
    || (Array.isArray(options.wslRoots) && options.wslRoots.length > 0)
    || (Array.isArray(options.wslUncRoots) && options.wslUncRoots.length > 0)
    || (Array.isArray(options.wslDistros) && options.wslDistros.length > 0)
    || (typeof options.winUsersRoot === 'string' && options.winUsersRoot.trim())
  );
}

function joinStorageCrossPath(basePath, ...parts) {
  const baseStr = String(basePath || '').trim();
  if (!baseStr) return '';
  const useWinSep = baseStr.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(baseStr);
  const cleanBase = baseStr.replace(/[\\/]+$/, '');
  const cleanParts = parts
    .map((p) => String(p || '').replace(/^[\\/]+|[\\/]+$/g, ''))
    .filter(Boolean);
  if (cleanParts.length === 0) return cleanBase;
  return useWinSep
    ? [cleanBase, ...cleanParts].join('\\')
    : [cleanBase, ...cleanParts].join('/');
}

function safeIsRealDirSync(dirPath, fsImpl = fs) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    const lstatFn = typeof fsImpl.lstatSync === 'function' ? fsImpl.lstatSync : fsImpl.statSync;
    if (typeof lstatFn !== 'function') return false;
    const st = lstatFn.call(fsImpl, dirPath);
    if (!st) return false;
    if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) return false;
    return typeof st.isDirectory === 'function' ? Boolean(st.isDirectory()) : false;
  } catch {
    return false;
  }
}

function enumerateChildDirsBoundedSync(parentDir, fsImpl = fs, maxEntries = 16) {
  const out = [];
  if (!safeIsRealDirSync(parentDir, fsImpl)) return out;
  let entries = [];
  try {
    entries = fsImpl.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= maxEntries) break;
    const name = typeof entry === 'string' ? entry : entry?.name;
    if (!name || name === '.' || name === '..' || name.startsWith('.')) continue;
    if (entry && typeof entry === 'object' && typeof entry.isSymbolicLink === 'function' && entry.isSymbolicLink()) {
      continue;
    }
    const childPath = joinStorageCrossPath(parentDir, name);
    if (safeIsRealDirSync(childPath, fsImpl)) {
      out.push(childPath);
    }
  }
  return out;
}

function collectWslStorageAppDataDirsSync(options = {}, fsImpl = fs) {
  if (!options || typeof options !== 'object') return [];
  if (options.includeWsl === false || options.enableWslBridge === false) return [];
  const envObj = options.env || process.env || {};
  const platform = options.platform || process.platform;
  const explicitEnable = hasExplicitWslStorageOptions(options);
  if (!explicitEnable && String(envObj.AG_DISABLE_WSL_SCAN || '') === '1') return [];
  const sandboxMode = isStorageSandboxTestMode(options);
  const hasCustomFs = Boolean(options.fs && options.fs !== fs);
  if (sandboxMode && !explicitEnable && !hasCustomFs) return [];

  const discovered = [];
  const seen = new Set();
  const pushDir = (candidate) => {
    if (!candidate || typeof candidate !== 'string' || !candidate.trim()) return;
    const resolved = path.resolve(candidate.trim());
    const key = normalizeFsPathForCompare(resolved);
    if (key && !seen.has(key)) {
      seen.add(key);
      discovered.push(resolved);
    }
  };
  const pushHomeGeminiDirs = (userHome) => {
    if (!userHome || typeof userHome !== 'string' || !userHome.trim()) return;
    const geminiDir = joinStorageCrossPath(userHome, '.gemini');
    if (!safeIsRealDirSync(geminiDir, fsImpl)) return;
    const agDir = joinStorageCrossPath(geminiDir, 'antigravity');
    const cliDir = joinStorageCrossPath(geminiDir, 'antigravity-cli');
    if (safeIsRealDirSync(agDir, fsImpl)) pushDir(agDir);
    if (safeIsRealDirSync(cliDir, fsImpl)) {
      pushDir(cliDir);
      for (const sub of discoverExistingProfileSubdirsSync(cliDir, fsImpl)) {
        pushDir(sub);
      }
    }
  };
  const scanDistroRoot = (distroRoot, isOverBudget) => {
    if (!distroRoot || isOverBudget()) return;
    const homeRoot = joinStorageCrossPath(distroRoot, 'home');
    const userHomes = enumerateChildDirsBoundedSync(homeRoot, fsImpl, MAX_STORAGE_WSL_HOMES_PER_DISTRO);
    for (const uh of userHomes) {
      if (isOverBudget()) break;
      pushHomeGeminiDirs(uh);
    }
    if (!isOverBudget()) {
      const rootHome = joinStorageCrossPath(distroRoot, 'root');
      if (safeIsRealDirSync(rootHome, fsImpl)) {
        pushHomeGeminiDirs(rootHome);
      }
    }
  };

  if (Array.isArray(options.wslHomes)) {
    for (const rawHome of options.wslHomes) {
      if (typeof rawHome === 'string' && rawHome.trim()) {
        pushHomeGeminiDirs(rawHome.trim());
      }
    }
  }
  if (Array.isArray(options.wslRoots)) {
    for (const rawRoot of options.wslRoots) {
      if (typeof rawRoot === 'string' && rawRoot.trim()) {
        scanDistroRoot(rawRoot.trim(), () => false);
      }
    }
  }

  const probeFn = typeof options.wslBridgeProbe === 'function'
    ? options.wslBridgeProbe
    : (wslBridgeUtils && typeof wslBridgeUtils.probeWindowsHostPathsFromWsl === 'function'
      ? wslBridgeUtils.probeWindowsHostPathsFromWsl
      : null);
  const hasExplicitWinUsersRoot = typeof options.winUsersRoot === 'string' && Boolean(options.winUsersRoot.trim());
  if (probeFn && (platform === 'linux' || typeof options.wslBridgeProbe === 'function' || hasExplicitWinUsersRoot)) {
    try {
      const probe = probeFn({
        platform,
        env: envObj,
        homeDir: options.homeDir || undefined,
        fs: fsImpl,
        winUsersRoot: options.winUsersRoot,
        noCache: options.noCache
      });
      if (probe && (probe.runtime?.isWsl || typeof options.wslBridgeProbe === 'function' || hasExplicitWinUsersRoot)) {
        if (typeof probe.winUserProfileWsl === 'string' && probe.winUserProfileWsl.trim()) {
          pushHomeGeminiDirs(probe.winUserProfileWsl.trim());
        }
        if (Array.isArray(probe.appDataDirs)) {
          for (const d of probe.appDataDirs) {
            if (typeof d === 'string' && d.trim()) pushDir(d);
          }
        }
      }
    } catch { }
  }

  const hasExplicitUncRoots = Array.isArray(options.wslUncRoots) && options.wslUncRoots.length > 0;
  const hasExplicitDistros = Array.isArray(options.wslDistros) && options.wslDistros.length > 0;
  const allowUncScan = hasExplicitUncRoots
    || hasExplicitDistros
    || (platform === 'win32' && (!sandboxMode || explicitEnable || hasCustomFs));
  if (allowUncScan) {
    const uncRoots = hasExplicitUncRoots
      ? options.wslUncRoots.map((r) => String(r || '').trim()).filter(Boolean)
      : ['\\\\wsl.localhost'];
    const explicitDistros = hasExplicitDistros
      ? options.wslDistros.map((d) => String(d || '').trim()).filter((d) => d && !IGNORED_STORAGE_WSL_DISTRO_RE.test(d))
      : null;
    const ttlMs = Number.isFinite(Number(options.wslCacheTtlMs)) && Number(options.wslCacheTtlMs) >= 0
      ? Number(options.wslCacheTtlMs)
      : DEFAULT_STORAGE_WSL_CACHE_TTL_MS;
    const budgetMs = Number.isFinite(Number(options.wslSyncBudgetMs)) && Number(options.wslSyncBudgetMs) > 0
      ? Number(options.wslSyncBudgetMs)
      : DEFAULT_STORAGE_WSL_SYNC_BUDGET_MS;
    const cacheObjKey = (fsImpl && (typeof fsImpl === 'object' || typeof fsImpl === 'function')) ? fsImpl : fs;
    let cacheMap = STORAGE_WSL_CACHE_BY_FS.get(cacheObjKey);
    if (!cacheMap) {
      cacheMap = new Map();
      STORAGE_WSL_CACHE_BY_FS.set(cacheObjKey, cacheMap);
    }
    const cacheKey = `${platform}|${uncRoots.join(',')}|${explicitDistros ? explicitDistros.join(',') : '*'}`;
    const nowMs = Date.now();
    if (!options.forceWslRefresh && ttlMs > 0) {
      const hit = cacheMap.get(cacheKey);
      if (hit && hit.expiresAt > nowMs) {
        for (const d of hit.dirs) pushDir(d);
        return discovered;
      }
    }
    const beforeUncCount = discovered.length;
    const startedAt = Date.now();
    const isOverBudget = () => (Date.now() - startedAt) >= budgetMs;
    for (const uncRoot of uncRoots) {
      if (isOverBudget()) break;
      let distroNames = explicitDistros;
      if (!distroNames) {
        const distroDirs = enumerateChildDirsBoundedSync(uncRoot, fsImpl, MAX_STORAGE_WSL_DISTROS_SCAN);
        distroNames = distroDirs
          .map((d) => path.basename(d))
          .filter((n) => n && !IGNORED_STORAGE_WSL_DISTRO_RE.test(n));
      }
      for (let i = 0; i < distroNames.length && i < MAX_STORAGE_WSL_DISTROS_SCAN; i += 1) {
        if (isOverBudget()) break;
        const distroRoot = joinStorageCrossPath(uncRoot, distroNames[i]);
        scanDistroRoot(distroRoot, isOverBudget);
      }
    }
    if (ttlMs > 0) {
      cacheMap.set(cacheKey, {
        expiresAt: Date.now() + ttlMs,
        dirs: discovered.slice(beforeUncCount)
      });
    }
  }

  return discovered;
}

function hasExplicitT3StorageOptions(options = {}) {
  if (!options || typeof options !== 'object') return false;
  return Boolean(
    options.includeT3Code === true
    || (typeof options.t3UserdataDir === 'string' && options.t3UserdataDir.trim())
  );
}

const T3_EXTERNAL_ACP_PATH_RE = /(?:^|\/)(?:\.t3\/userdata\/)?providers\/antigravity\/[^/]+\/antigravity-acp$/i;

function isT3CodePathPattern(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const norm = path.resolve(dirPath.trim()).replace(/\\/g, '/').replace(/\/+$/, '');
  return T3_EXTERNAL_ACP_PATH_RE.test(norm);
}

function collectT3CodeStorageAppDataDirsSync(options = {}, fsImpl = fs) {
  try {
    const collectorMod = require('./meter-collector');
    if (!collectorMod || typeof collectorMod.discoverT3CodeAcpDirs !== 'function') return [];
    const envObj = options.env || process.env;
    return collectorMod.discoverT3CodeAcpDirs({
      ...options,
      env: envObj,
      fs: fsImpl
    });
  } catch {
    return [];
  }
}

function collectEnvExtraCliStorageDirsSync(options = {}) {
  try {
    const collectorMod = require('./meter-collector');
    if (!collectorMod || typeof collectorMod.parseEnvExtraCliDirs !== 'function') return [];
    return collectorMod.parseEnvExtraCliDirs({
      env: options.env || process.env,
      platform: options.platform
    });
  } catch {
    return [];
  }
}

function buildExternalT3DirSet(dirs = [], options = {}, fsImpl = fs) {
  const out = new Set();
  const discovered = collectT3CodeStorageAppDataDirsSync(options, fsImpl);
  for (const d of discovered) {
    out.add(normalizeFsPathForCompare(path.resolve(d)));
  }
  for (const d of (Array.isArray(dirs) ? dirs : [])) {
    if (!d || typeof d !== 'string') continue;
    if (isT3CodePathPattern(d)) {
      out.add(normalizeFsPathForCompare(path.resolve(d)));
    }
  }
  return out;
}

function isExternalT3CodeAppDataDir(dirPath, options = {}, externalT3Set = null, fsImpl = fs) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const norm = normalizeFsPathForCompare(path.resolve(dirPath));
  if (externalT3Set instanceof Set && externalT3Set.has(norm)) return true;
  if (isT3CodePathPattern(dirPath)) return true;
  if (!(externalT3Set instanceof Set)) {
    const discovered = collectT3CodeStorageAppDataDirsSync(options, fsImpl);
    for (const d of discovered) {
      if (normalizeFsPathForCompare(path.resolve(d)) === norm) return true;
    }
  }
  return false;
}

function filterMutableAppDataDirs(dirs = [], externalT3Set = null) {
  const list = Array.isArray(dirs) ? dirs : [];
  return list.filter((d) => {
    if (!d || typeof d !== 'string') return false;
    const norm = normalizeFsPathForCompare(path.resolve(d));
    if (externalT3Set instanceof Set && externalT3Set.has(norm)) return false;
    return !isT3CodePathPattern(d);
  });
}

function resolveAppDataDirs(options = {}) {
  const dirs = [];
  const seenNorm = new Set();
  const fsImpl = options.fs || fs;
  const pushUnique = (p) => {
    if (!p || typeof p !== 'string' || !p.trim()) return;
    const resolved = path.resolve(p.trim());
    const norm = normalizeFsPathForCompare(resolved);
    if (!seenNorm.has(norm)) {
      seenNorm.add(norm);
      dirs.push(resolved);
    }
  };
  if (options.appDataDir) {
    pushUnique(options.appDataDir);
    if (Array.isArray(options.extraDirs)) {
      for (const d of options.extraDirs) pushUnique(d);
    }
    if (hasExplicitWslStorageOptions(options)) {
      for (const wslDir of collectWslStorageAppDataDirsSync(options, fsImpl)) {
        pushUnique(wslDir);
      }
    }
    if (hasExplicitT3StorageOptions(options)) {
      for (const t3Dir of collectT3CodeStorageAppDataDirsSync(options, fsImpl)) {
        pushUnique(t3Dir);
      }
    }
    return dirs;
  }
  if (Array.isArray(options.appDataDirs) && options.appDataDirs.length > 0) {
    for (const d of options.appDataDirs) pushUnique(d);
    if (hasExplicitWslStorageOptions(options)) {
      for (const wslDir of collectWslStorageAppDataDirsSync(options, fsImpl)) {
        pushUnique(wslDir);
      }
    }
    if (hasExplicitT3StorageOptions(options)) {
      for (const t3Dir of collectT3CodeStorageAppDataDirsSync(options, fsImpl)) {
        pushUnique(t3Dir);
      }
    }
    return dirs;
  }
  const envObj = options.env || process.env;
  if (envObj.AG_DIR) pushUnique(envObj.AG_DIR);
  if (envObj.ANTIGRAVITY_APP_DATA_DIR) pushUnique(envObj.ANTIGRAVITY_APP_DATA_DIR);
  if (envObj.AG_CLI_DIR) pushUnique(envObj.AG_CLI_DIR);
  if (envObj.JETSKI_APP_DATA_DIR) pushUnique(envObj.JETSKI_APP_DATA_DIR);
  const home = options.homeDir ? path.resolve(String(options.homeDir)) : os.homedir();
  const defaultDesktopDir = path.join(home, '.gemini', 'antigravity');
  const defaultCliDir = path.join(home, '.gemini', 'antigravity-cli');
  pushUnique(defaultDesktopDir);
  pushUnique(defaultCliDir);
  const profileParentRoots = [defaultCliDir];
  if (envObj.AG_CLI_DIR && typeof envObj.AG_CLI_DIR === 'string' && envObj.AG_CLI_DIR.trim()) {
    profileParentRoots.push(path.resolve(envObj.AG_CLI_DIR.trim()));
  }
  for (const parentRoot of profileParentRoots) {
    const profileSubs = discoverExistingProfileSubdirsSync(parentRoot, fsImpl);
    for (const sub of profileSubs) {
      pushUnique(sub);
    }
  }
  for (const extraEnvDir of collectEnvExtraCliStorageDirsSync(options)) {
    pushUnique(extraEnvDir);
  }
  for (const t3Dir of collectT3CodeStorageAppDataDirsSync(options, fsImpl)) {
    pushUnique(t3Dir);
  }
  for (const wslDir of collectWslStorageAppDataDirsSync(options, fsImpl)) {
    pushUnique(wslDir);
  }
  return dirs;
}

function resolveStateRoot(options = {}, primaryAppDataDir = '') {
  if (options.stateDir && typeof options.stateDir === 'string') {
    return path.resolve(options.stateDir);
  }
  const baseDir = primaryAppDataDir || resolveAppDataDirs(options)[0] || path.join(os.tmpdir(), 'ag-session-storage-fallback');
  return path.join(path.resolve(baseDir), '.ag_storage_state');
}

function resolveCacheFilePath(options = {}, primaryAppDataDir = '') {
  if (options.cachePath && typeof options.cachePath === 'string') {
    return path.resolve(options.cachePath);
  }
  return path.join(resolveStateRoot(options, primaryAppDataDir), CACHE_FILENAME);
}

function resolveVaultRootDir(options = {}, primaryAppDataDir = '') {
  if (options.vaultDir && typeof options.vaultDir === 'string') {
    return path.resolve(options.vaultDir);
  }
  return path.join(resolveStateRoot(options, primaryAppDataDir), VAULT_DIRNAME);
}

const ALWAYS_STRIPPED_STORAGE_REQUEST_KEYS = [
  'fs',
  'fsp',
  'customFs',
  'filePath',
  'bookmarksFilePath',
  'decorationsFilePath',
  'draftsBackend',
  'wslBridgeProbe',
  'env',
  'disableLock',
  'revealFn',
  '_vaultLockAlreadyHeld',
  '_beforeDiskDelete',
  '_onDiskDeleteRollback',
  '_afterDiskDeleteInLock',
  '_afterRestoreInLock',
  '_readQuarantinedSessionIds',
  '_beforeEmptyVaultDiskPurge',
  '_afterEmptyVaultDiskPurge',
  '_quarantinedSessionIds',
  'forceNativeInTest',
  'allowMissing',
  'cliConfirmed',
  'safeDeleteGuard',
  'allowProdInTest',
  'allowExpiredEnhanceOrigBak',
  'allowSessionCoreDeletion',
  'verifySqliteQuickCheck',
  'explicitTargetPaths',
  '__proto__',
  'constructor',
  'prototype'
];

const TEST_ONLY_STORAGE_REQUEST_KEYS = [
  'appDataDir',
  'appDataDirs',
  'extraDirs',
  'wslRoots',
  'wslHomes',
  'wslUncRoots',
  'wslDistros',
  'winUsersRoot',
  'includeWsl',
  'enableWslBridge',
  't3UserdataDir',
  'includeT3Code',
  'allowZeroActiveSessions',
  'homeDir',
  'platform',
  'cliProfilesDir',
  'stateDir',
  'batchStateDir',
  'storageDir',
  'dataDir',
  'vaultDir',
  'cachePath',
  'bookmarksStateDir',
  'decorationsStateDir',
  'draftsHome',
  'draftsStateDir',
  'agDir',
  'agDirs',
  'statusStorePath',
  'statusStoreDir',
  'backupsDir',
  'enhanceDir',
  'settingsPath',
  'overridePathOrDir',
  'maxRestoreBlobBytes',
  'vaultKeepMaxCount',
  'vaultMaxTotalBytes',
  'vaultMaxAgeMs',
  'vaultStagingGraceMs',
  'vaultLockStaleMs',
  'skipActiveWriteCheck',
  'nativeArchivedIds',
  'nativeArchivedAuthoritative',
  'skipFingerprintCheck',
  'senderKey',
  'allowIssueTokenAction',
  'quarantinedSessionIds',
  'nowMs'
];

const CLIENT_STRIPPED_TOP_LEVEL_KEYS = new Set([
  'cachePath',
  'vaultManifestPath',
  'manifestPath',
  'restoredSessionDirs',
  'stateDir',
  'storageStateRoot',
  'draftsHome',
  'appDataDir',
  'appDataDirs',
  'sessionDir',
  'sourceSessionDirs',
  'sourceAppDataDirs',
  'vaultRoot',
  'txDir',
  'blobsDir',
  'storeFile',
  'home',
  'failedPath',
  'quarantinePath',
  'lockPath',
  'backupPath',
  'originalPath',
  'absPath',
  'filePath',
  'dataDir',
  'currentDir',
  'defaultDir',
  'dir',
  'pbPath',
  'convDbPaths'
]);

const CLIENT_STRIPPED_SESSION_KEYS = new Set([
  'appDataDir',
  'sessionDir',
  'sourceAppDataDirs',
  'sourceSessionDirs',
  'pbPath',
  'convDbPaths',
  'filePath',
  'failedPath',
  'path'
]);

const CLIENT_STRIPPED_CANDIDATE_KEYS = new Set([
  'appDataDir',
  'sessionDir',
  'absPath',
  'originalPath',
  'filePath',
  'path'
]);

const CLIENT_STRIPPED_PLUGIN_STORAGE_KEYS = new Set([
  'stateDir',
  'storageStateRoot',
  'draftsHome',
  'vaultRoot',
  'cachePath',
  'path'
]);

const CLIENT_STRIPPED_BOOKMARKS_KEYS = new Set([
  'filePath',
  'quarantinePath',
  'lockPath',
  'failedPath',
  'stateDir',
  'dir',
  'path'
]);

const CLIENT_STRIPPED_DECORATIONS_KEYS = new Set([
  'filePath',
  'quarantinePath',
  'lockPath',
  'failedPath',
  'stateDir',
  'dir',
  'path'
]);

const CLIENT_STRIPPED_DRAFTS_KEYS = new Set([
  'currentDir',
  'defaultDir',
  'filePath',
  'dataDir',
  'draftsHome',
  'storeFile',
  'home',
  'quarantinePath',
  'lockPath',
  'failedPath',
  'path'
]);

const CLIENT_STRIPPED_PLUGIN_FILE_KEYS = new Set([
  'path',
  'dataDir',
  'filePath',
  'dir'
]);

const SAFE_FS_ERROR_CODES = new Set([
  'ENOENT',
  'EACCES',
  'EPERM',
  'ENOSPC',
  'EDQUOT',
  'EBUSY',
  'EAGAIN',
  'ETXTBSY',
  'ENOTEMPTY',
  'EISDIR',
  'ENOTDIR',
  'EEXIST',
  'EMFILE',
  'ENFILE',
  'ENAMETOOLONG',
  'EROFS',
  'EINVAL',
  'ELOOP',
  'EXDEV',
  'EIO',
  'EFAULT',
  'ENODEV',
  'ESTALE',
  'ERR_BUFFER_TOO_LARGE'
]);

function escapeRegExpLiteral(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getHostSensitiveRootVariants() {
  const roots = new Set();
  const addPathVariants = (raw) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim().replace(/[\\/]+$/, '');
    if (trimmed.length < 4) return;
    roots.add(trimmed);
    roots.add(trimmed.replace(/\\/g, '/'));
    roots.add(trimmed.replace(/\//g, '\\'));
    if (/^[A-Za-z]:\\/.test(trimmed)) {
      roots.add(`\\\\?\\${trimmed}`);
    }
  };
  try { addPathVariants(os.homedir()); } catch { }
  try { addPathVariants(os.tmpdir()); } catch { }
  return Array.from(roots).sort((a, b) => b.length - a.length);
}

function redactHostPathsInText(rawText) {
  if (typeof rawText !== 'string' || !rawText) return '';
  let out = rawText;

  const SPACED_LEAF_EXT_TAIL = `(?:(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？:]+){1,6}\\.[A-Za-z0-9_-]{1,12}(?=$|[\\s'"\`<>|,\\)\\]\\};，。！？:]))?`;

  for (const root of getHostSensitiveRootVariants()) {
    const escaped = escapeRegExpLiteral(root);
    const tailRe = new RegExp(
      `${escaped}(?:[\\\\/][^\\s'"\`<>|,\\)\\]\\};，。！？]*(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？]*[\\\\/][^\\s'"\`<>|,\\)\\]\\};，。！？]*)*${SPACED_LEAF_EXT_TAIL})?`,
      'gi'
    );
    out = out.replace(tailRe, '[redacted-path]');
  }

  out = out.replace(/(['"`])file:\/\/[^'"`\r\n]*\1/gi, '$1[redacted-path]$1');
  out = out.replace(
    new RegExp(`file:\\/\\/[^\\s'"\`<>|,\\)\\]\\};，。！？]+${SPACED_LEAF_EXT_TAIL}`, 'gi'),
    '[redacted-path]'
  );

  out = out.replace(/(['"`])\\\\[?.]\\(?:UNC\\|[A-Za-z]:[\\/])[^'"`\r\n]*\1/gi, '$1[redacted-path]$1');
  out = out.replace(/(['"`])[A-Za-z]:[\\/][^'"`\r\n]*\1/g, '$1[redacted-path]$1');
  out = out.replace(/(['"`])\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9.$_-]+(?:\\[^'"`\r\n]*)?\1/g, '$1[redacted-path]$1');
  out = out.replace(/(['"`])(?:~\/|\/[A-Za-z0-9._-]+\/)[^'"`\r\n]*\1/g, '$1[redacted-path]$1');

  out = out.replace(
    /(\()\s*(?:file:\/\/|\\\\[?.]\\(?:UNC\\|[A-Za-z]:[\\/])|[A-Za-z]:[\\/]|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9.$_-]+\\|~\/|\/(?:Users|home\d*|root|var|tmp|private|etc|opt|mnt|media|Volumes|Library|System|Applications|srv|run|proc|sys|dev|usr|nix|snap|data|workspace|workspaces)\/)[^)\r\n]*(\))/gi,
    '$1[redacted-path]$2'
  );

  out = out.replace(
    new RegExp(`\\\\\\\\[?.]\\\\(?:UNC\\\\|[A-Za-z]:[\\\\/])[^\\s'"\`<>|,\\)\\]\\};，。！？]+(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？]*[\\\\/][^\\s'"\`<>|,\\)\\]\\};，。！？]*)*${SPACED_LEAF_EXT_TAIL}`, 'gi'),
    '[redacted-path]'
  );
  out = out.replace(
    new RegExp(`(?<![A-Za-z0-9_])[A-Za-z]:[\\\\/][^\\s'"\`<>|,\\)\\]\\};，。！？]+(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？]*[\\\\/][^\\s'"\`<>|,\\)\\]\\};，。！？]*)*${SPACED_LEAF_EXT_TAIL}`, 'g'),
    '[redacted-path]'
  );
  out = out.replace(
    new RegExp(`\\\\\\\\[A-Za-z0-9._-]+\\\\[A-Za-z0-9.$_-]+(?:\\\\[^\\s'"\`<>|,\\)\\]\\};，。！？]*)+(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？]*\\\\[^\\s'"\`<>|,\\)\\]\\};，。！？]*)*${SPACED_LEAF_EXT_TAIL}`, 'g'),
    '[redacted-path]'
  );

  out = out.replace(
    new RegExp(`(?<![A-Za-z0-9_:/])(?:~\\/|\\/(?:Users|home\\d*|root|var|tmp|private|etc|opt|mnt|media|Volumes|Library|System|Applications|srv|run|proc|sys|dev|usr|nix|snap|data|workspace|workspaces)\\/)[^\\s'"\`<>|,\\)\\]\\};，。！？]*(?:[ \\t]+[^\\s'"\`<>|,\\)\\]\\};，。！？]*\\/[^\\s'"\`<>|,\\)\\]\\};，。！？]*)*${SPACED_LEAF_EXT_TAIL}`, 'g'),
    '[redacted-path]'
  );

  return out;
}

function sanitizeStorageErrorForClient(errOrMsg, fallbackCode = 'session_storage_operation_failed') {
  const safeFallback = typeof fallbackCode === 'string' && fallbackCode.trim()
    ? fallbackCode.trim()
    : 'session_storage_operation_failed';

  if (errOrMsg && typeof errOrMsg === 'object') {
    const rawCode = typeof errOrMsg.code === 'string' ? errOrMsg.code.trim().toUpperCase() : '';
    const hasFsContext = Boolean(errOrMsg.syscall || errOrMsg.path || errOrMsg.dest || SAFE_FS_ERROR_CODES.has(rawCode));
    if (hasFsContext) {
      if (SAFE_FS_ERROR_CODES.has(rawCode)) {
        return `${safeFallback} (${rawCode})`;
      }
      return safeFallback;
    }
    const rawMsg = typeof errOrMsg.message === 'string' ? errOrMsg.message : '';
    const cleaned = redactHostPathsInText(rawMsg).trim();
    return cleaned && cleaned !== '[redacted-path]' ? cleaned : safeFallback;
  }

  if (typeof errOrMsg === 'string') {
    const cleaned = redactHostPathsInText(errOrMsg).trim();
    return cleaned && cleaned !== '[redacted-path]' ? cleaned : safeFallback;
  }

  return safeFallback;
}

function buildSanitizedStorageErrorResponse(err, fallbackCode = 'session_storage_operation_failed') {
  const safeFallback = typeof fallbackCode === 'string' && fallbackCode.trim()
    ? fallbackCode.trim()
    : 'session_storage_operation_failed';
  const rawCode = (err && typeof err === 'object' && typeof err.code === 'string')
    ? err.code.trim().toUpperCase()
    : '';
  const errorCode = SAFE_FS_ERROR_CODES.has(rawCode) ? rawCode : undefined;
  return {
    ok: false,
    ...(errorCode ? { errorCode } : {}),
    error: sanitizeStorageErrorForClient(err, safeFallback)
  };
}

function sanitizeSessionObjectForClient(sessionObj, opts = {}) {
  if (!sessionObj || typeof sessionObj !== 'object' || Array.isArray(sessionObj)) return sessionObj;
  const stripCandidates = opts.stripReclaimCandidates === true;
  const out = {};
  for (const [k, v] of Object.entries(sessionObj)) {
    if (CLIENT_STRIPPED_SESSION_KEYS.has(k)) continue;
    if (k === 'reclaimCandidates') {
      if (stripCandidates) continue;
      if (Array.isArray(v)) {
        out[k] = v.map((cand) => {
          if (!cand || typeof cand !== 'object' || Array.isArray(cand)) return cand;
          const cleanCand = {};
          for (const [ck, cv] of Object.entries(cand)) {
            if (CLIENT_STRIPPED_CANDIDATE_KEYS.has(ck)) continue;
            cleanCand[ck] = cv;
          }
          return cleanCand;
        });
      }
    } else if (Array.isArray(v)) {
      out[k] = v.slice();
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sanitizePluginStorageForClient(ps) {
  if (!ps || typeof ps !== 'object' || Array.isArray(ps)) return ps;
  const out = {};
  for (const [k, v] of Object.entries(ps)) {
    if (CLIENT_STRIPPED_PLUGIN_STORAGE_KEYS.has(k)) continue;
    if (k === 'bookmarks' && v && typeof v === 'object' && !Array.isArray(v)) {
      const bm = {};
      for (const [bk, bv] of Object.entries(v)) {
        if (CLIENT_STRIPPED_BOOKMARKS_KEYS.has(bk)) continue;
        if ((bk === 'readError' || bk === 'error' || bk === 'detail') && typeof bv === 'string') {
          bm[bk] = sanitizeStorageErrorForClient(bv, 'bookmarks_read_failed');
        } else {
          bm[bk] = bv;
        }
      }
      out.bookmarks = bm;
    } else if (k === 'sidebarDecorations' && v && typeof v === 'object' && !Array.isArray(v)) {
      const dec = {};
      for (const [dk, dv] of Object.entries(v)) {
        if (CLIENT_STRIPPED_DECORATIONS_KEYS.has(dk)) continue;
        if ((dk === 'readError' || dk === 'error' || dk === 'detail') && typeof dv === 'string') {
          dec[dk] = sanitizeStorageErrorForClient(dv, 'sidebar_decorations_read_failed');
        } else {
          dec[dk] = dv;
        }
      }
      out.sidebarDecorations = dec;
    } else if (k === 'drafts' && v && typeof v === 'object' && !Array.isArray(v)) {
      const dr = {};
      for (const [dk, dv] of Object.entries(v)) {
        if (CLIENT_STRIPPED_DRAFTS_KEYS.has(dk)) continue;
        if ((dk === 'readError' || dk === 'error' || dk === 'detail') && typeof dv === 'string') {
          dr[dk] = sanitizeStorageErrorForClient(dv, 'drafts_read_failed');
        } else {
          dr[dk] = dv;
        }
      }
      out.drafts = dr;
    } else if (k === 'statuses' && v && typeof v === 'object' && !Array.isArray(v)) {
      const stOut = {};
      for (const [sk, sv] of Object.entries(v)) {
        if (sk === 'filePath' || sk === 'path' || sk === 'dir' || sk === 'stateDir') continue;
        stOut[sk] = sv;
      }
      out.statuses = stOut;
    } else if (k === 'pluginStatsRetention' && v && typeof v === 'object' && !Array.isArray(v)) {
      const retOut = {};
      for (const [rk, rv] of Object.entries(v)) {
        if (rk === 'roots' || rk === 'protectedPaths') continue;
        if (rk === 'protectedCoreAssets' && Array.isArray(rv)) {
          retOut.protectedCoreAssets = rv.map((a) => (a && typeof a === 'object'
            ? { ruleId: a.ruleId, label: a.label, bytes: a.bytes, locked: a.locked !== false }
            : a));
        } else if (rk === 'subcategories' && rv && typeof rv === 'object' && !Array.isArray(rv)) {
          const cleanSubs = {};
          for (const [subKey, bucket] of Object.entries(rv)) {
            if (!bucket || typeof bucket !== 'object') { cleanSubs[subKey] = bucket; continue; }
            const cleanBucket = { ...bucket };
            if (Array.isArray(bucket.items)) {
              cleanBucket.items = bucket.items.map((it) => {
                if (!it || typeof it !== 'object') return it;
                return {
                  subcategory: it.subcategory,
                  name: it.name,
                  bytes: it.bytes,
                  fileCount: it.fileCount,
                  mtimeMs: it.mtimeMs,
                  isDir: it.isDir,
                  reason: it.reason,
                  ageMs: it.ageMs,
                  withinGracePeriod: it.withinGracePeriod,
                  eligibleForAutoGc: it.eligibleForAutoGc
                };
              });
            }
            cleanSubs[subKey] = cleanBucket;
          }
          retOut.subcategories = cleanSubs;
        } else {
          retOut[rk] = rv;
        }
      }
      out.pluginStatsRetention = retOut;
    } else if (k === 'files' && Array.isArray(v)) {
      out.files = v.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const cleanItem = {};
        for (const [fk, fv] of Object.entries(item)) {
          if (CLIENT_STRIPPED_PLUGIN_FILE_KEYS.has(fk)) continue;
          cleanItem[fk] = fv;
        }
        return cleanItem;
      });
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sanitizeStorageResponseForClient(res, opts = {}) {
  if (!res || typeof res !== 'object' || Array.isArray(res)) {
    return { ok: false, error: opts.fallbackError || 'session_storage_operation_failed' };
  }
  const out = {};
  for (const [k, v] of Object.entries(res)) {
    if (CLIENT_STRIPPED_TOP_LEVEL_KEYS.has(k)) continue;
    if ((k === 'error' || k === 'detail') && typeof v === 'string') {
      out[k] = sanitizeStorageErrorForClient(v, opts.fallbackError || 'session_storage_operation_failed');
    } else if (k === 'pluginStorage') {
      out.pluginStorage = sanitizePluginStorageForClient(v);
    } else if (k === 'session' && v && typeof v === 'object') {
      out.session = sanitizeSessionObjectForClient(v, opts);
    } else if (k === 'sessions' && Array.isArray(v)) {
      out.sessions = v.map((s) => sanitizeSessionObjectForClient(s, opts));
    } else if (k === 'affectedArtifacts' && Array.isArray(v)) {
      out.affectedArtifacts = v.map((art) => {
        if (!art || typeof art !== 'object') return art;
        const cleanArt = { ...art };
        if (typeof cleanArt.id === 'string' && (cleanArt.id.includes('\\') || cleanArt.id.includes('/'))) {
          cleanArt.id = cleanArt.name || path.basename(cleanArt.id);
        }
        delete cleanArt.path;
        delete cleanArt.rootDir;
        delete cleanArt.filePath;
        return cleanArt;
      });
    } else if (k === 'protectedCoreAssets' && Array.isArray(v)) {
      out.protectedCoreAssets = v.map((a) => (a && typeof a === 'object'
        ? { ruleId: a.ruleId, label: a.label, bytes: a.bytes, locked: a.locked !== false }
        : a));
    } else if ((k === 'deleted' || k === 'skipped') && Array.isArray(v)) {
      out[k] = v.map((it) => {
        if (!it || typeof it !== 'object') return it;
        const cleanIt = { ...it };
        if (!cleanIt.name && typeof cleanIt.path === 'string') cleanIt.name = path.basename(cleanIt.path);
        delete cleanIt.path;
        delete cleanIt.rootDir;
        if (typeof cleanIt.error === 'string') cleanIt.error = sanitizeStorageErrorForClient(cleanIt.error, 'cleanup_item_skipped');
        return cleanIt;
      });
    } else if (k === 'sessionById' && v && typeof v === 'object' && !Array.isArray(v)) {
      const cleanMap = {};
      for (const [cid, sess] of Object.entries(v)) {
        cleanMap[cid] = sanitizeSessionObjectForClient(sess, opts);
      }
      out.sessionById = cleanMap;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function sanitizeStorageRequestPayload(rawPayload, opts = {}) {
  const src = (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) ? rawPayload : {};
  const allowTestOverrides = opts.allowTestOverrides === true;
  const reqBody = {};
  for (const [k, v] of Object.entries(src)) {
    if (ALWAYS_STRIPPED_STORAGE_REQUEST_KEYS.includes(k)) continue;
    if (!allowTestOverrides && TEST_ONLY_STORAGE_REQUEST_KEYS.includes(k)) continue;
    reqBody[k] = v;
  }
  if (!allowTestOverrides && opts.clampVaultBackupMax === true && Object.hasOwn(reqBody, 'vaultBackupMaxBytes')) {
    const cap = DEFAULT_DRAFT_VAULT_BACKUP_MAX_BYTES;
    const n = Number(reqBody.vaultBackupMaxBytes);
    if (!Number.isFinite(n) || n < 0) delete reqBody.vaultBackupMaxBytes;
    else reqBody.vaultBackupMaxBytes = Math.min(Math.floor(n), cap);
  }
  return reqBody;
}

let cachedDraftsStorageBackend = null;
function loadDraftsStorageBackendSafe(options = {}) {
  if (options && options.draftsBackend && typeof options.draftsBackend === 'object') {
    return options.draftsBackend;
  }
  if (cachedDraftsStorageBackend) return cachedDraftsStorageBackend;
  try {
    const collector = require('./meter-collector');
    if (collector && typeof collector.inspectComposerDraftsStorageSync === 'function') {
      cachedDraftsStorageBackend = collector;
      return collector;
    }
  } catch { }
  return null;
}

function resolvePluginDraftsHome(options = {}, primaryAppDataDir = '') {
  for (const cand of [options.draftsHome, options.draftsStateDir, options.agDir, options.settingsPath]) {
    if (typeof cand === 'string' && cand.trim()) {
      const resolved = path.resolve(cand.trim());
      return resolved.endsWith('.json') ? path.dirname(resolved) : resolved;
    }
  }
  if (typeof primaryAppDataDir === 'string' && primaryAppDataDir.trim()) {
    return path.resolve(primaryAppDataDir.trim());
  }
  const resolvedDirs = resolveAppDataDirs(options);
  if (resolvedDirs.length > 0) {
    return path.resolve(resolvedDirs[0]);
  }
  return '';
}

function buildEmptyDraftsInfo(draftsHome = '') {
  const baseDir = draftsHome ? path.resolve(draftsHome) : '';
  const filePath = baseDir ? path.join(baseDir, 'composer_drafts_v1.json') : '';
  return {
    exists: false,
    unavailable: false,
    missingDir: false,
    pendingCleanup: false,
    isCustom: false,
    folderLabel: 'default',
    currentDir: baseDir,
    filePath,
    dataDir: filePath ? `${filePath}.data` : '',
    indexBytes: 0,
    dataDirBytes: 0,
    bytes: 0,
    totalCount: 0,
    attachmentCount: 0,
    attachmentBytes: 0,
    activeCount: 0,
    activeBytes: 0,
    newChatCount: 0,
    newChatBytes: 0,
    newChatAttachmentCount: 0,
    newChatScopeKeys: [],
    orphanCount: 0,
    orphanBytes: 0,
    orphanAttachmentCount: 0,
    orphanScopeKeys: [],
    unreferencedBytes: 0,
    reclaimableBytes: 0,
    bySession: {},
    byScope: {}
  };
}

function resolvePluginBookmarksOptions(options = {}, primaryAppDataDir = '', fsImpl = fs) {
  if (typeof options.bookmarksFilePath === 'string' && options.bookmarksFilePath.trim()) {
    return { filePath: path.resolve(options.bookmarksFilePath.trim()), fs: fsImpl };
  }
  if (typeof options.bookmarksStateDir === 'string' && options.bookmarksStateDir.trim()) {
    return { stateDir: path.resolve(options.bookmarksStateDir.trim()), fs: fsImpl };
  }
  const hasExplicitSandbox = Boolean(
    (typeof options.stateDir === 'string' && options.stateDir.trim())
    || (typeof options.appDataDir === 'string' && options.appDataDir.trim())
    || (Array.isArray(options.appDataDirs) && options.appDataDirs.length > 0)
    || (
      isTestRuntime(options.env || process.env, options)
      && typeof primaryAppDataDir === 'string'
      && primaryAppDataDir.trim()
      && isInsideSafeSandbox(primaryAppDataDir, options.env || process.env, options)
    )
  );
  if (hasExplicitSandbox) {
    return { stateDir: resolveStateRoot(options, primaryAppDataDir), fs: fsImpl };
  }
  return { stateDir: resolveBookmarksStateDir(options), fs: fsImpl };
}

function resolvePluginDecorationsOptions(options = {}, primaryAppDataDir = '', fsImpl = fs) {
  if (typeof options.decorationsFilePath === 'string' && options.decorationsFilePath.trim()) {
    return { filePath: path.resolve(options.decorationsFilePath.trim()), fs: fsImpl };
  }
  if (typeof options.decorationsStateDir === 'string' && options.decorationsStateDir.trim()) {
    return { stateDir: path.resolve(options.decorationsStateDir.trim()), fs: fsImpl };
  }
  const hasExplicitSandbox = Boolean(
    (typeof options.stateDir === 'string' && options.stateDir.trim())
    || (typeof options.appDataDir === 'string' && options.appDataDir.trim())
    || (Array.isArray(options.appDataDirs) && options.appDataDirs.length > 0)
    || (
      isTestRuntime(options.env || process.env, options)
      && typeof primaryAppDataDir === 'string'
      && primaryAppDataDir.trim()
      && isInsideSafeSandbox(primaryAppDataDir, options.env || process.env, options)
    )
  );
  if (hasExplicitSandbox) {
    return { stateDir: resolveStateRoot(options, primaryAppDataDir), fs: fsImpl };
  }
  try {
    return { stateDir: resolveDecorationsStateDir(options), fs: fsImpl };
  } catch (err) {
    if (err && err.code === 'SANDBOX_VIOLATION' && primaryAppDataDir) {
      return { stateDir: resolveStateRoot(options, primaryAppDataDir), fs: fsImpl };
    }
    throw err;
  }
}

function statRegularFileSizeSync(filePath, fsImpl = fs) {
  try {
    const st = fsImpl.lstatSync(filePath);
    if (st && st.isFile() && !st.isSymbolicLink()) return st.size;
  } catch { }
  return 0;
}

function computeDirBytesBoundedSync(dirPath, fsImpl = fs, maxDepth = 4, maxEntries = 2000) {
  let bytes = 0;
  let visited = 0;
  const stack = [{ dir: dirPath, depth: 0 }];
  while (stack.length > 0 && visited < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fsImpl.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of entries) {
      if (visited >= maxEntries) break;
      visited += 1;
      if (!d || !d.name || d.name === '.' || d.name === '..') continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(dir, d.name);
      let st;
      try {
        st = fsImpl.lstatSync(abs);
      } catch {
        continue;
      }
      if (!st || st.isSymbolicLink()) continue;
      if (st.isFile()) {
        bytes += st.size;
      } else if (st.isDirectory() && depth < maxDepth) {
        stack.push({ dir: abs, depth: depth + 1 });
      }
    }
  }
  return bytes;
}

const VAULT_BYTES_CACHE_TTL_MS = 5000;
const MAX_VAULT_BYTES_CACHE_ENTRIES = 16;
const vaultBytesCache = new Map();

function invalidateVaultBytesCache(vaultRoot = null) {
  if (!vaultRoot) {
    vaultBytesCache.clear();
    return;
  }
  const key = normalizeFsPathForCompare(vaultRoot);
  if (key) vaultBytesCache.delete(key);
}

function getVaultBytesCachedSync(vaultRoot, fsImpl = fs, nowMs = Date.now()) {
  let vst;
  try {
    vst = fsImpl.lstatSync(vaultRoot);
  } catch {
    invalidateVaultBytesCache(vaultRoot);
    return 0;
  }
  if (!vst || !vst.isDirectory() || vst.isSymbolicLink()) {
    invalidateVaultBytesCache(vaultRoot);
    return 0;
  }
  const canCache = fsImpl === fs;
  const key = canCache ? normalizeFsPathForCompare(vaultRoot) : '';
  if (canCache && key) {
    const cached = vaultBytesCache.get(key);
    if (
      cached
      && cached.mtimeMs === vst.mtimeMs
      && (nowMs - cached.checkedAtMs) >= 0
      && (nowMs - cached.checkedAtMs) <= VAULT_BYTES_CACHE_TTL_MS
    ) {
      return cached.bytes;
    }
  }
  const bytes = computeDirBytesBoundedSync(vaultRoot, fsImpl, 4, 2000);
  if (canCache && key) {
    if (vaultBytesCache.has(key)) vaultBytesCache.delete(key);
    vaultBytesCache.set(key, { mtimeMs: vst.mtimeMs, checkedAtMs: nowMs, bytes });
    while (vaultBytesCache.size > MAX_VAULT_BYTES_CACHE_ENTRIES) {
      const oldest = vaultBytesCache.keys().next().value;
      if (oldest === undefined) break;
      vaultBytesCache.delete(oldest);
    }
  }
  return bytes;
}

function inspectComposerDraftsForStorageSync(options = {}, primaryAppDataDir = '', activeSessionIds = null) {
  const draftsHome = resolvePluginDraftsHome(options, primaryAppDataDir);
  const draftsBackend = loadDraftsStorageBackendSafe(options);
  let draftsInfo = buildEmptyDraftsInfo(draftsHome);
  if (draftsBackend && typeof draftsBackend.inspectComposerDraftsStorageSync === 'function') {
    try {
      const inspected = draftsBackend.inspectComposerDraftsStorageSync({
        overridePathOrDir: draftsHome || undefined,
        ...(activeSessionIds ? { activeSessionIds } : {})
      });
      if (inspected && typeof inspected === 'object') {
        draftsInfo = inspected;
      }
    } catch { }
  }
  return { draftsHome, draftsInfo };
}

function resolveSessionStatusTargetDir(options = {}, primaryAppDataDir = '', fallbackStateDir = '', fsImpl = fs) {
  if (options && typeof options.statusStorePath === 'string' && options.statusStorePath.trim()) {
    return path.dirname(path.resolve(options.statusStorePath.trim()));
  }
  if (options && typeof options.statusStoreDir === 'string' && options.statusStoreDir.trim()) {
    return path.resolve(options.statusStoreDir.trim());
  }
  if (primaryAppDataDir) {
    const p1 = path.join(path.resolve(primaryAppDataDir), 'session_status_v1.json');
    try { if (fsImpl.lstatSync(p1)) return path.resolve(primaryAppDataDir); } catch { }
  }
  if (fallbackStateDir) {
    const p2 = path.join(path.resolve(fallbackStateDir), 'session_status_v1.json');
    try { if (fsImpl.lstatSync(p2)) return path.resolve(fallbackStateDir); } catch { }
  }
  return primaryAppDataDir ? path.resolve(primaryAppDataDir) : (fallbackStateDir ? path.resolve(fallbackStateDir) : '');
}

function inspectSessionStatusFileLightweightSync(stateDir, activeSessionIds = null, fsImpl = fs) {
  const statusPath = stateDir ? path.join(stateDir, 'session_status_v1.json') : '';
  const empty = {
    ok: true,
    exists: false,
    filePath: statusPath,
    bytes: 0,
    totalCount: 0,
    manualCount: 0,
    autoCount: 0,
    orphanCount: 0,
    orphanSessionIds: [],
    bySession: {},
    orphanDetectionUnavailable: !(activeSessionIds instanceof Set)
  };
  if (!statusPath) return empty;
  let st;
  try { st = fsImpl.lstatSync(statusPath); } catch { return empty; }
  if (!st || !st.isFile() || st.isSymbolicLink()) return empty;
  empty.exists = true;
  empty.bytes = st.size;
  let parsed = null;
  try { parsed = JSON.parse(fsImpl.readFileSync(statusPath, 'utf8')); } catch { return { ...empty, ok: false }; }
  const entries = (parsed && parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)) ? parsed.entries : {};
  const activeLower = activeSessionIds instanceof Set
    ? new Set(Array.from(activeSessionIds).map((id) => String(id || '').trim().toLowerCase()).filter(Boolean))
    : null;
  for (const [rawKey, entry] of Object.entries(entries)) {
    const sid = String(rawKey || '').trim().toLowerCase();
    if (!sid || !entry || typeof entry !== 'object' || !entry.status) continue;
    empty.totalCount += 1;
    const isAuto = String(entry.source || '').toLowerCase() === 'auto';
    if (isAuto) empty.autoCount += 1;
    else empty.manualCount += 1;
    const isOrphan = Boolean(activeLower && !activeLower.has(sid));
    if (isOrphan) {
      empty.orphanCount += 1;
      empty.orphanSessionIds.push(sid);
    }
    empty.bySession[sid] = {
      status: entry.status,
      source: isAuto ? 'auto' : 'manual',
      updatedAt: entry.updatedAt || null,
      isOrphan
    };
  }
  empty.orphanSessionIds.sort();
  return empty;
}

function inspectPluginStorageSync(options = {}, primaryAppDataDir = '', activeSessionIds = null, fsImpl = fs) {
  const storageStateRoot = resolveStateRoot(options, primaryAppDataDir);
  const vaultRoot = resolveVaultRootDir(options, primaryAppDataDir);
  const { draftsHome, draftsInfo } = options.preloadedDraftsResult && typeof options.preloadedDraftsResult === 'object'
    ? options.preloadedDraftsResult
    : inspectComposerDraftsForStorageSync(options, primaryAppDataDir, activeSessionIds);
  const bmOpts = resolvePluginBookmarksOptions(options, primaryAppDataDir, fsImpl);
  const bmInfo = inspectSessionBookmarksStorage({
    ...bmOpts,
    ...(options.preloadedBookmarksRead ? { preloadedRead: options.preloadedBookmarksRead } : {}),
    ...(activeSessionIds ? { activeSessionIds } : {})
  });
  const decorOpts = resolvePluginDecorationsOptions(options, primaryAppDataDir, fsImpl);
  const decorInfo = inspectSidebarDecorationsStorage({
    ...decorOpts,
    ...(activeSessionIds ? { activeSessionIds } : {})
  });
  const bmStateDir = path.dirname(bmInfo.filePath);
  const statusTargetDir = resolveSessionStatusTargetDir(options, primaryAppDataDir, bmStateDir, fsImpl);
  const statusInfo = inspectSessionStatusFileLightweightSync(statusTargetDir, activeSessionIds, fsImpl);

  let pluginStatsRetention = null;
  if (options.includePluginStatsRetention === true) {
    try {
      const agDirsForRetention = [];
      if (primaryAppDataDir) agDirsForRetention.push(primaryAppDataDir);
      if (options.agDir && !agDirsForRetention.includes(path.resolve(options.agDir))) {
        agDirsForRetention.push(path.resolve(options.agDir));
      }
      pluginStatsRetention = scanRetentionCandidates({
        agDirs: agDirsForRetention.length > 0 ? agDirsForRetention : undefined,
        stateDir: bmStateDir || storageStateRoot,
        backupsDir: options.backupsDir,
        enhanceDir: options.enhanceDir,
        fs: fsImpl,
        nowMs: options.nowMs
      });
    } catch {
      pluginStatsRetention = null;
    }
  }

  const trackedSpecs = [
    {
      key: 'bookmarks',
      name: BOOKMARKS_FILENAME,
      path: bmInfo.filePath,
      category: 'bookmarks',
      bytes: Number(bmInfo.bytes) || 0
    },
    {
      key: 'sidebarDecorations',
      name: SIDEBAR_DECORATIONS_FILENAME,
      path: decorInfo.filePath,
      category: 'cache',
      bytes: Number(decorInfo.bytes) || 0
    },
    {
      key: 'composerDrafts',
      name: 'composer_drafts_v1.json',
      path: draftsInfo.filePath || path.join(draftsHome || bmStateDir || storageStateRoot, 'composer_drafts_v1.json'),
      category: 'drafts',
      bytes: Number(draftsInfo.bytes) || 0,
      isCustom: Boolean(draftsInfo.isCustom),
      dataDir: draftsInfo.dataDir || ''
    },
    { key: 'storageCache', name: CACHE_FILENAME, path: resolveCacheFilePath(options, primaryAppDataDir), category: 'cache' },
    { key: 'settings', name: 'settings.json', path: path.join(bmStateDir, 'settings.json'), category: 'config' },
    { key: 'sessionTags', name: 'session_user_tags_v1.json', path: path.join(bmStateDir, 'session_user_tags_v1.json'), category: 'metadata' },
    { key: 'sessionBatchMeta', name: 'session_batch_meta_v1.json', path: path.join(bmStateDir, 'session_batch_meta_v1.json'), category: 'metadata' },
    { key: 'sessionStatus', name: 'session_status_v1.json', path: path.join(bmStateDir, 'session_status_v1.json'), category: 'metadata' }
  ];

  const seenPaths = new Set();
  const files = [];
  let totalBytes = 0;

  for (const spec of trackedSpecs) {
    const resolved = path.resolve(spec.path);
    const dedupKey = normalizeFsPathForCompare(resolved);
    if (seenPaths.has(dedupKey)) continue;
    seenPaths.add(dedupKey);
    const sz = typeof spec.bytes === 'number' ? spec.bytes : statRegularFileSizeSync(resolved, fsImpl);
    if (
      sz > 0
      || spec.key === 'bookmarks'
      || (spec.key === 'sidebarDecorations' && (decorInfo.exists || decorInfo.totalCount > 0))
      || (spec.key === 'composerDrafts' && (draftsInfo.exists || draftsInfo.totalCount > 0 || draftsInfo.unavailable))
    ) {
      files.push({
        key: spec.key,
        name: spec.name,
        path: resolved,
        bytes: sz,
        category: spec.category,
        ...(spec.key === 'composerDrafts' ? { isCustom: Boolean(spec.isCustom), dataDir: spec.dataDir || '' } : {})
      });
    }
    totalBytes += sz;
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const storageVaultBytes = options.includeVault === false ? 0 : getVaultBytesCachedSync(vaultRoot, fsImpl, nowMs);
  let batchBackupsBytes = 0;
  if (options.includeVault !== false) {
    const batchBackupRoots = [];
    const seenBackupRoots = new Set();
    const addBackupRoot = (baseDir) => {
      if (!baseDir) return;
      const cand = path.join(path.resolve(baseDir), 'session_batch_backups');
      const norm = normalizeFsPathForCompare(cand);
      if (seenBackupRoots.has(norm)) return;
      seenBackupRoots.add(norm);
      batchBackupRoots.push(cand);
    };
    addBackupRoot(storageStateRoot);
    if (options.batchStateDir) addBackupRoot(options.batchStateDir);
    try {
      const batchMod = require('./meter-session-batch');
      if (typeof batchMod?.resolveBatchStateDir === 'function' && !options.batchStateDir && !options.stateDir && !options.vaultDir) {
        addBackupRoot(batchMod.resolveBatchStateDir({ ...(options.homeDir ? { homeDir: options.homeDir } : {}), fs: fsImpl }));
      }
    } catch { }
    for (const bkRoot of batchBackupRoots) {
      batchBackupsBytes += getVaultBytesCachedSync(bkRoot, fsImpl, nowMs);
    }
  }
  const vaultBytes = storageVaultBytes + batchBackupsBytes;
  if (vaultBytes > 0) {
    files.push({
      key: 'reclaimVault',
      name: VAULT_DIRNAME,
      path: path.resolve(vaultRoot),
      bytes: vaultBytes,
      category: 'vault'
    });
    totalBytes += vaultBytes;
  }

  return {
    stateDir: bmStateDir,
    storageStateRoot,
    draftsHome,
    totalBytes,
    vaultBytes,
    reclaimableBytes: (Number(draftsInfo.reclaimableBytes) || 0) + (Number(bmInfo.orphanBytes) || 0) + (Number(decorInfo.orphanBytes) || 0) + (Number(pluginStatsRetention?.totalReclaimableBytes) || 0),
    drafts: draftsInfo,
    bookmarks: bmInfo,
    sidebarDecorations: decorInfo,
    statuses: statusInfo,
    ...(pluginStatsRetention ? { pluginStatsRetention } : {}),
    files
  };
}

async function statRegularFileSizeAsync(filePath, fsImpl = fs) {
  if (!filePath) return 0;
  try {
    const fspLocal = fsImpl && fsImpl.promises ? fsImpl.promises : null;
    const st = fspLocal && typeof fspLocal.lstat === 'function'
      ? await fspLocal.lstat(filePath)
      : fsImpl.lstatSync(filePath);
    if (!st || st.isSymbolicLink() || !st.isFile()) return 0;
    return Number(st.size) || 0;
  } catch {
    return 0;
  }
}

async function computeDirBytesAsync(dirPath, fsImpl = fs, maxDepth = 4, maxEntries = 2000) {
  const fspLocal = fsImpl && fsImpl.promises ? fsImpl.promises : null;
  if (!fspLocal || typeof fspLocal.readdir !== 'function') {
    return computeDirBytesBoundedSync(dirPath, fsImpl, maxDepth, maxEntries);
  }
  let total = 0;
  let visited = 0;
  const stack = [{ dir: dirPath, depth: 0 }];
  while (stack.length > 0 && visited < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = await fspLocal.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (let i = 0; i < entries.length && visited < maxEntries; i += 1) {
      const d = entries[i];
      visited += 1;
      if (!d || !d.name || d.name === '.' || d.name === '..') continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(dir, d.name);
      let st;
      try {
        st = await fspLocal.lstat(abs);
      } catch {
        continue;
      }
      if (!st || st.isSymbolicLink()) continue;
      if (st.isFile()) total += Number(st.size) || 0;
      else if (st.isDirectory() && depth < maxDepth) stack.push({ dir: abs, depth: depth + 1 });
      if ((visited & 63) === 0) await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return total;
}

async function getVaultBytesCachedAsync(vaultRoot, fsImpl = fs, nowMs = Date.now()) {
  if (!vaultRoot) return 0;
  const fspLocal = fsImpl && fsImpl.promises ? fsImpl.promises : null;
  let vst;
  try {
    vst = fspLocal && typeof fspLocal.lstat === 'function'
      ? await fspLocal.lstat(vaultRoot)
      : fsImpl.lstatSync(vaultRoot);
  } catch {
    return 0;
  }
  if (!vst || vst.isSymbolicLink() || !vst.isDirectory()) return 0;
  const canCache = fsImpl === fs;
  const cacheKey = canCache ? normalizeFsPathForCompare(path.resolve(vaultRoot)) : '';
  if (canCache && cacheKey) {
    const cached = vaultBytesCache.get(cacheKey);
    if (
      cached
      && cached.mtimeMs === vst.mtimeMs
      && (nowMs - cached.checkedAtMs) >= 0
      && (nowMs - cached.checkedAtMs) <= VAULT_BYTES_CACHE_TTL_MS
    ) {
      return cached.bytes;
    }
  }
  const bytes = await computeDirBytesAsync(vaultRoot, fsImpl, 4, 2000);
  if (canCache && cacheKey) {
    if (vaultBytesCache.has(cacheKey)) vaultBytesCache.delete(cacheKey);
    vaultBytesCache.set(cacheKey, { mtimeMs: vst.mtimeMs, checkedAtMs: nowMs, bytes });
    while (vaultBytesCache.size > MAX_VAULT_BYTES_CACHE_ENTRIES) {
      const oldest = vaultBytesCache.keys().next().value;
      if (oldest === undefined) break;
      vaultBytesCache.delete(oldest);
    }
  }
  return bytes;
}

async function inspectPluginStorageAsync(options = {}, primaryAppDataDir = '', activeSessionIds = null, fsImpl = fs) {
  const fspLocal = fsImpl && fsImpl.promises ? fsImpl.promises : null;
  if (!fspLocal || typeof fspLocal.lstat !== 'function') {
    return inspectPluginStorageSync(options, primaryAppDataDir, activeSessionIds, fsImpl);
  }
  const storageStateRoot = resolveStateRoot(options, primaryAppDataDir);
  const vaultRoot = resolveVaultRootDir(options, primaryAppDataDir);
  const { draftsHome, draftsInfo } = options.preloadedDraftsResult && typeof options.preloadedDraftsResult === 'object'
    ? options.preloadedDraftsResult
    : inspectComposerDraftsForStorageSync(options, primaryAppDataDir, activeSessionIds);
  const bmOpts = resolvePluginBookmarksOptions(options, primaryAppDataDir, fsImpl);
  const bmMod = require('./meter-session-bookmarks');
  const bmInfo = typeof bmMod.inspectSessionBookmarksStorageAsync === 'function'
    ? await bmMod.inspectSessionBookmarksStorageAsync({
        ...bmOpts,
        ...(options.preloadedBookmarksRead ? { preloadedRead: options.preloadedBookmarksRead } : {}),
        ...(activeSessionIds ? { activeSessionIds } : {})
      })
    : inspectSessionBookmarksStorage({
        ...bmOpts,
        ...(options.preloadedBookmarksRead ? { preloadedRead: options.preloadedBookmarksRead } : {}),
        ...(activeSessionIds ? { activeSessionIds } : {})
      });
  const decorOpts = resolvePluginDecorationsOptions(options, primaryAppDataDir, fsImpl);
  const decorInfo = inspectSidebarDecorationsStorage({
    ...decorOpts,
    ...(activeSessionIds ? { activeSessionIds } : {})
  });
  const bmStateDir = path.dirname(bmInfo.filePath);
  const statusTargetDir = resolveSessionStatusTargetDir(options, primaryAppDataDir, bmStateDir, fsImpl);
  const statusInfo = inspectSessionStatusFileLightweightSync(statusTargetDir, activeSessionIds, fsImpl);

  let pluginStatsRetention = null;
  if (options.includePluginStatsRetention === true) {
    try {
      const agDirsForRetention = [];
      if (primaryAppDataDir) agDirsForRetention.push(primaryAppDataDir);
      if (options.agDir && !agDirsForRetention.includes(path.resolve(options.agDir))) {
        agDirsForRetention.push(path.resolve(options.agDir));
      }
      const retentionMod = require('./storage-retention');
      const scanFn = typeof retentionMod.scanRetentionCandidatesAsync === 'function'
        ? retentionMod.scanRetentionCandidatesAsync
        : scanRetentionCandidates;
      pluginStatsRetention = await scanFn({
        agDirs: agDirsForRetention.length > 0 ? agDirsForRetention : undefined,
        stateDir: bmStateDir || storageStateRoot,
        backupsDir: options.backupsDir,
        enhanceDir: options.enhanceDir,
        fs: fsImpl,
        nowMs: options.nowMs
      });
    } catch {
      pluginStatsRetention = null;
    }
  }

  const trackedSpecs = [
    { key: 'bookmarks', name: BOOKMARKS_FILENAME, path: bmInfo.filePath, category: 'bookmarks', bytes: Number(bmInfo.bytes) || 0 },
    { key: 'sidebarDecorations', name: SIDEBAR_DECORATIONS_FILENAME, path: decorInfo.filePath, category: 'cache', bytes: Number(decorInfo.bytes) || 0 },
    {
      key: 'composerDrafts',
      name: 'composer_drafts_v1.json',
      path: draftsInfo.filePath || path.join(draftsHome || bmStateDir || storageStateRoot, 'composer_drafts_v1.json'),
      category: 'drafts',
      bytes: Number(draftsInfo.bytes) || 0,
      isCustom: Boolean(draftsInfo.isCustom),
      dataDir: draftsInfo.dataDir || ''
    },
    { key: 'storageCache', name: CACHE_FILENAME, path: resolveCacheFilePath(options, primaryAppDataDir), category: 'cache' },
    { key: 'settings', name: 'settings.json', path: path.join(bmStateDir, 'settings.json'), category: 'config' },
    { key: 'sessionTags', name: 'session_user_tags_v1.json', path: path.join(bmStateDir, 'session_user_tags_v1.json'), category: 'metadata' },
    { key: 'sessionBatchMeta', name: 'session_batch_meta_v1.json', path: path.join(bmStateDir, 'session_batch_meta_v1.json'), category: 'metadata' },
    { key: 'sessionStatus', name: 'session_status_v1.json', path: path.join(bmStateDir, 'session_status_v1.json'), category: 'metadata' }
  ];

  const seenPaths = new Set();
  const files = [];
  let totalBytes = 0;

  for (const spec of trackedSpecs) {
    const resolved = path.resolve(spec.path);
    const dedupKey = normalizeFsPathForCompare(resolved);
    if (seenPaths.has(dedupKey)) continue;
    seenPaths.add(dedupKey);
    const sz = typeof spec.bytes === 'number' ? spec.bytes : await statRegularFileSizeAsync(resolved, fsImpl);
    if (
      sz > 0
      || spec.key === 'bookmarks'
      || (spec.key === 'sidebarDecorations' && (decorInfo.exists || decorInfo.totalCount > 0))
      || (spec.key === 'composerDrafts' && (draftsInfo.exists || draftsInfo.totalCount > 0 || draftsInfo.unavailable))
    ) {
      files.push({
        key: spec.key,
        name: spec.name,
        path: resolved,
        bytes: sz,
        category: spec.category,
        ...(spec.key === 'composerDrafts' ? { isCustom: Boolean(spec.isCustom), dataDir: spec.dataDir || '' } : {})
      });
    }
    totalBytes += sz;
  }

  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const storageVaultBytes = options.includeVault === false ? 0 : await getVaultBytesCachedAsync(vaultRoot, fsImpl, nowMs);
  let batchBackupsBytes = 0;
  if (options.includeVault !== false) {
    const batchBackupRoots = [];
    const seenBackupRoots = new Set();
    const addBackupRoot = (baseDir) => {
      if (!baseDir) return;
      const cand = path.join(path.resolve(baseDir), 'session_batch_backups');
      const norm = normalizeFsPathForCompare(cand);
      if (seenBackupRoots.has(norm)) return;
      seenBackupRoots.add(norm);
      batchBackupRoots.push(cand);
    };
    addBackupRoot(storageStateRoot);
    if (options.batchStateDir) addBackupRoot(options.batchStateDir);
    try {
      const batchMod = require('./meter-session-batch');
      if (typeof batchMod?.resolveBatchStateDir === 'function' && !options.batchStateDir && !options.stateDir && !options.vaultDir) {
        addBackupRoot(batchMod.resolveBatchStateDir({ ...(options.homeDir ? { homeDir: options.homeDir } : {}), fs: fsImpl }));
      }
    } catch { }
    for (const bkRoot of batchBackupRoots) {
      batchBackupsBytes += await getVaultBytesCachedAsync(bkRoot, fsImpl, nowMs);
    }
  }
  const vaultBytes = storageVaultBytes + batchBackupsBytes;
  if (vaultBytes > 0) {
    files.push({
      key: 'reclaimVault',
      name: VAULT_DIRNAME,
      path: path.resolve(vaultRoot),
      bytes: vaultBytes,
      category: 'vault'
    });
    totalBytes += vaultBytes;
  }

  return {
    stateDir: bmStateDir,
    storageStateRoot,
    draftsHome,
    totalBytes,
    vaultBytes,
    reclaimableBytes: (Number(draftsInfo.reclaimableBytes) || 0) + (Number(bmInfo.orphanBytes) || 0) + (Number(decorInfo.orphanBytes) || 0) + (Number(pluginStatsRetention?.totalReclaimableBytes) || 0),
    drafts: draftsInfo,
    bookmarks: bmInfo,
    sidebarDecorations: decorInfo,
    statuses: statusInfo,
    ...(pluginStatsRetention ? { pluginStatsRetention } : {}),
    files
  };
}

function normalizeReclaimPolicy(options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  let minAgeMs;
  if (options.minAgeMs !== undefined && Number.isFinite(Number(options.minAgeMs))) {
    minAgeMs = Math.max(0, Number(options.minAgeMs));
  } else {
    const rawDays = options.minAgeDays !== undefined
      ? Number(options.minAgeDays)
      : (options.olderThanDays !== undefined ? Number(options.olderThanDays) : DEFAULT_MIN_AGE_DAYS);
    const days = Number.isFinite(rawDays) ? Math.max(0, rawDays) : DEFAULT_MIN_AGE_DAYS;
    minAgeMs = Math.round(days * DAY_MS);
  }

  const baseLogMin = options.minLogBytes !== undefined && Number.isFinite(Number(options.minLogBytes))
    ? Math.max(0, Number(options.minLogBytes))
    : null;

  const minStepLogBytes = options.minStepLogBytes !== undefined && Number.isFinite(Number(options.minStepLogBytes))
    ? Math.max(0, Number(options.minStepLogBytes))
    : (baseLogMin !== null ? baseLogMin : DEFAULT_MIN_STEP_LOG_BYTES);

  const minTaskLogBytes = options.minTaskLogBytes !== undefined && Number.isFinite(Number(options.minTaskLogBytes))
    ? Math.max(0, Number(options.minTaskLogBytes))
    : (baseLogMin !== null ? baseLogMin : DEFAULT_MIN_TASK_LOG_BYTES);

  const minScratchBytes = options.minScratchBytes !== undefined && Number.isFinite(Number(options.minScratchBytes))
    ? Math.max(0, Number(options.minScratchBytes))
    : DEFAULT_MIN_SCRATCH_BYTES;

  return {
    nowMs,
    minAgeMs,
    minAgeDays: Number((minAgeMs / DAY_MS).toFixed(4)),
    minStepLogBytes,
    minTaskLogBytes,
    minScratchBytes
  };
}

function isProtectedTranscriptFile(relPath, options = {}) {
  if (options && (options.isExternalPb === true || options.isExternalConvDb === true)) return true;
  const posix = toPosixRelPath(relPath);
  if (!posix) return false;
  const base = path.posix.basename(posix);
  const ext = path.posix.extname(base).toLowerCase();
  if (TRANSCRIPT_FILENAME_RE.test(base)) return true;
  if (/^transcript/i.test(base) && ext === '.jsonl') return true;
  if (ext === '.pb') return true;
  if (isProtectedSqliteConversationFilename(base)) return true;
  return false;
}

function classifyTempSystemSubkind(relPath) {
  const posix = toPosixRelPath(relPath);
  if (!posix) return '';
  if (isProtectedTranscriptFile(posix)) return '';

  const base = path.posix.basename(posix);
  const ext = path.posix.extname(base).toLowerCase();

  if (posix.startsWith('scratch/')) {
    return 'scratch';
  }
  if (posix.startsWith('.system_generated/steps/')) {
    return 'step_output';
  }
  if (posix.startsWith('.system_generated/tasks/')) {
    return ext === '.log' || ext === '.txt' || ext === '.out' ? 'task_log' : 'system_temp';
  }
  if (posix.startsWith('.system_generated/tmp/') || posix.startsWith('.system_generated/cache/')) {
    return 'system_temp';
  }
  if (posix.startsWith('.system_generated/logs/')) {
    if (ext !== '.jsonl' && (ext === '.log' || ext === '.tmp')) {
      return 'task_log';
    }
    return '';
  }
  return '';
}

function classifySessionFile(relPath, options = {}) {
  if (isProtectedTranscriptFile(relPath, options)) {
    return {
      category: 'transcriptBytes',
      protected: true,
      tempKind: ''
    };
  }

  const posix = toPosixRelPath(relPath);
  const tempKind = classifyTempSystemSubkind(posix);
  if (tempKind) {
    return {
      category: 'tempSystemBytes',
      protected: false,
      tempKind
    };
  }

  const ext = path.posix.extname(posix).toLowerCase();
  if (posix.startsWith('.user_uploaded/') || MEDIA_EXTENSIONS.has(ext)) {
    return {
      category: 'mediaBytes',
      protected: false,
      tempKind: ''
    };
  }

  return {
    category: 'artifactOtherBytes',
    protected: false,
    tempKind: ''
  };
}

function isTempCandidateReclaimable(fileEntry, policy) {
  if (!fileEntry || fileEntry.category !== 'tempSystemBytes') return false;
  if (fileEntry.protected) return false;
  if (isProtectedTranscriptFile(fileEntry.relPath)) return false;

  const size = Number(fileEntry.size) || 0;
  if (size <= 0) return false;

  const mtimeMs = Number(fileEntry.mtimeMs) || 0;
  const ageMs = Math.max(0, policy.nowMs - mtimeMs);
  if (ageMs < policy.minAgeMs) return false;

  if (fileEntry.tempKind === 'step_output') {
    return size >= policy.minStepLogBytes;
  }
  if (fileEntry.tempKind === 'task_log') {
    return size >= policy.minTaskLogBytes;
  }
  if (fileEntry.tempKind === 'scratch') {
    return size >= policy.minScratchBytes;
  }
  if (fileEntry.tempKind === 'system_temp') {
    return size >= policy.minStepLogBytes;
  }
  return false;
}

function isAllowedReclaimRelPath(relPath) {
  const posix = toPosixRelPath(relPath);
  if (!posix || posix.includes('..')) return false;
  if (isProtectedTranscriptFile(posix)) return false;
  const base = path.posix.basename(posix);
  const ext = path.posix.extname(base).toLowerCase();
  if (ext === '.jsonl' || ext === '.pb' || isProtectedSqliteConversationFilename(base)) return false;
  if (posix.startsWith('.user_uploaded/')) return false;

  const tempKind = classifyTempSystemSubkind(posix);
  return tempKind === 'step_output'
    || tempKind === 'task_log'
    || tempKind === 'scratch'
    || tempKind === 'system_temp';
}

function normalizeFsPathForCompare(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function safeLstat(fsp, targetPath) {
  try {
    return await fsp.lstat(targetPath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

async function safeRealpath(fsp, targetPath) {
  if (!fsp || typeof fsp.realpath !== 'function') return null;
  try {
    return await fsp.realpath(targetPath);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    if (err && err.code === 'ELOOP') {
      return { symlinkLoop: true };
    }
    return null;
  }
}

function captureFileFingerprint(statObj, realBrainRoot = null, realTargetPath = null) {
  if (!statObj) return null;
  return {
    dev: Number.isFinite(Number(statObj.dev)) ? Number(statObj.dev) : null,
    ino: Number.isFinite(Number(statObj.ino)) && Number(statObj.ino) > 0 ? Number(statObj.ino) : null,
    size: Number.isFinite(Number(statObj.size)) ? Number(statObj.size) : null,
    mtimeMs: Number.isFinite(Number(statObj.mtimeMs)) ? Number(statObj.mtimeMs) : null,
    realBrainRoot: typeof realBrainRoot === 'string' && realBrainRoot ? realBrainRoot : null,
    realTargetPath: typeof realTargetPath === 'string' && realTargetPath ? realTargetPath : null
  };
}

function isFileFingerprintMatching(fingerprint, currentStat) {
  if (!fingerprint || !currentStat) return false;
  if (fingerprint.size !== null && Number(currentStat.size) !== fingerprint.size) {
    return false;
  }
  if (fingerprint.mtimeMs !== null && Math.abs(Number(currentStat.mtimeMs) - fingerprint.mtimeMs) > 1) {
    return false;
  }
  if (
    fingerprint.ino !== null
    && Number.isFinite(Number(currentStat.ino))
    && Number(currentStat.ino) > 0
    && Number(currentStat.ino) !== fingerprint.ino
  ) {
    return false;
  }
  if (
    fingerprint.dev !== null
    && Number.isFinite(Number(currentStat.dev))
    && Number(currentStat.dev) !== fingerprint.dev
  ) {
    return false;
  }
  return true;
}

async function verifyPathChainNoSymlink(fsp, rootDir, targetPath, opts = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rootLstat = await safeLstat(fsp, resolvedRoot);
  let realRoot = resolvedRoot;
  let rootExists = false;
  if (rootLstat) {
    let rootStat = rootLstat;
    if (rootLstat.isSymbolicLink()) {
      try {
        rootStat = typeof fsp.stat === 'function' ? await fsp.stat(resolvedRoot) : rootLstat;
      } catch {
        return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', failedPath: resolvedRoot };
      }
    }
    if (!rootStat.isDirectory()) {
      return { ok: false, errorCode: 'INVALID_PARENT_DIR', failedPath: resolvedRoot };
    }
    rootExists = true;
    if (typeof fsp.realpath === 'function') {
      try {
        realRoot = await fsp.realpath(resolvedRoot);
      } catch {
        return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', failedPath: resolvedRoot };
      }
    }
  } else if (opts.requireRootExist) {
    return { ok: false, errorCode: 'ROOT_DIR_MISSING', failedPath: resolvedRoot };
  }

  let rel = '';
  const relFromResolved = path.relative(resolvedRoot, resolvedTarget);
  if (relFromResolved && !relFromResolved.startsWith('..') && !path.isAbsolute(relFromResolved)) {
    rel = relFromResolved;
  } else if (rootExists) {
    const relFromReal = path.relative(realRoot, resolvedTarget);
    if (relFromReal && !relFromReal.startsWith('..') && !path.isAbsolute(relFromReal)) {
      rel = relFromReal;
    }
  }
  if (!rel || rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, errorCode: 'PATH_OUTSIDE_ROOT', failedPath: resolvedTarget };
  }

  const segments = rel.split(/[\\/]+/).filter(Boolean);
  let cur = realRoot;
  let lastExistingPath = null;
  for (let i = 0; i < segments.length; i += 1) {
    cur = path.join(cur, segments[i]);
    const st = await safeLstat(fsp, cur);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', failedPath: cur };
    }
    const isLast = i === segments.length - 1;
    if (!isLast) {
      if (!st.isDirectory()) {
        return { ok: false, errorCode: 'INVALID_PARENT_DIR', failedPath: cur };
      }
    } else if (opts.expectFile === true && !st.isFile()) {
      return { ok: false, errorCode: 'TARGET_NOT_FILE', failedPath: cur };
    } else if (opts.expectDir === true && !st.isDirectory()) {
      return { ok: false, errorCode: 'TARGET_NOT_DIR', failedPath: cur };
    }
    lastExistingPath = cur;
  }

  if (rootExists && lastExistingPath && typeof fsp.realpath === 'function') {
    try {
      const realCheck = await fsp.realpath(lastExistingPath);
      const normRoot = process.platform === 'win32' ? realRoot.toLowerCase() : realRoot;
      const normCheck = process.platform === 'win32' ? realCheck.toLowerCase() : realCheck;
      if (normCheck !== normRoot && !normCheck.startsWith(normRoot + path.sep)) {
        return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', failedPath: lastExistingPath };
      }
    } catch {
      return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', failedPath: lastExistingPath };
    }
  }

  return { ok: true, realRoot };
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithRetryAsync(fsp, srcPath, destPath, options = {}) {
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0
    ? options.maxRetries
    : DEFAULT_RENAME_MAX_RETRIES;
  const baseDelayMs = Number.isFinite(Number(options.baseDelayMs)) && Number(options.baseDelayMs) >= 0
    ? Number(options.baseDelayMs)
    : DEFAULT_RENAME_BASE_DELAY_MS;
  const sleepFn = typeof options._sleep === 'function' ? options._sleep : sleepAsync;

  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      await fsp.rename(srcPath, destPath);
      return attempt + 1;
    } catch (err) {
      lastErr = err;
      const code = err && typeof err.code === 'string' ? err.code : '';
      if (!TRANSIENT_RENAME_ERROR_CODES.has(code) || attempt >= maxRetries) {
        throw lastErr;
      }
      const delayMs = baseDelayMs * (2 ** attempt);
      if (delayMs > 0) {
        await sleepFn(delayMs);
      }
    }
  }
  throw lastErr;
}

async function atomicWriteJsonAsync(fsp, filePath, payload, options = {}) {
  await assertSafeWriteTargetAsync(filePath, options);
  const dir = path.dirname(filePath);
  if (options.skipMkdir !== true) {
    const mkdirOpts = Number.isInteger(options.dirMode) ? { recursive: true, mode: options.dirMode } : { recursive: true };
    await fsp.mkdir(dir, mkdirOpts);
  }
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${rand}.tmp`);
  const raw = JSON.stringify(payload, null, 2);
  const writeOpts = Number.isInteger(options.mode) ? { encoding: 'utf8', mode: options.mode } : 'utf8';
  await fsp.writeFile(tmpPath, raw, writeOpts);
  try {
    await renameWithRetryAsync(fsp, tmpPath, filePath, options);
  } catch (err) {
    try { await fsp.unlink(tmpPath); } catch { }
    throw err;
  }
}

async function readJsonIfExistsAsync(fsp, filePath) {
  try {
    const raw = await fsp.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.name === 'SyntaxError')) return null;
    return null;
  }
}

function createEmptyCategoryBreakdown() {
  return {
    totalBytes: 0,
    transcriptBytes: 0,
    mediaBytes: 0,
    tempSystemBytes: 0,
    artifactOtherBytes: 0,
    reclaimableBytes: 0,
    reclaimableFileCount: 0,
    fileCount: 0
  };
}

function formatHealthBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < MB_UNIT) {
    const kb = n / 1024;
    return `${kb < 100 ? kb.toFixed(1).replace(/\.0$/, '') : Math.round(kb)} KB`;
  }
  const gbUnit = 1024 * MB_UNIT;
  if (n < gbUnit) {
    return `${(n / MB_UNIT).toFixed(1)} MB`;
  }
  return `${(n / gbUnit).toFixed(2)} GB`;
}

function formatStorageHealthMarkdown(report, options = {}) {
  if (!report || typeof report !== 'object') return '';
  const lang = String(options.lang || 'zh-CN').trim().toLowerCase();
  const isZh = lang.startsWith('zh');
  const totals = report.totals || {};
  const reclaim = report.reclaimSummary || {};
  const topList = Array.isArray(report.topSessions) ? report.topSessions : [];
  const heavyList = Array.isArray(report.heavyMediaSessions) ? report.heavyMediaSessions : [];
  const recs = Array.isArray(report.recommendations) ? report.recommendations : [];

  const gradeLabelMap = isZh
    ? { healthy: '清爽健康 (healthy)', moderate: '轻度膨胀 (moderate)', bloated: '空间膨胀 (bloated)' }
    : { healthy: 'Healthy', moderate: 'Moderate', bloated: 'Bloated' };
  const gradeText = gradeLabelMap[report.grade] || String(report.grade || 'healthy');

  const lines = [];
  if (isZh) {
    lines.push('# 会话存储与空间膨胀体检摘要');
    lines.push('');
    lines.push(`- 健康分级: ${gradeText} (得分 ${report.score}/100)`);
    lines.push(`- 本地会话总数: ${totals.sessionCount || 0} 个 (${totals.fileCount || 0} 个文件)`);
    lines.push(`- 磁盘总占用: ${formatHealthBytes(totals.totalBytes)}`);
    lines.push(`- 可无损回收临时日志: ${formatHealthBytes(reclaim.reclaimableBytes)} (${reclaim.reclaimableSessionCount || 0} 个会话, ${reclaim.reclaimableFileCount || 0} 个过期临时文件)`);
    lines.push(`- 巨型会话 (>= ${formatHealthBytes(report.thresholds?.hugeSessionThresholdBytes || DEFAULT_HUGE_SESSION_THRESHOLD_BYTES)}): ${report.hugeSessionCount || 0} 个 (合计 ${formatHealthBytes(report.hugeSessionsTotalBytes)})`);
    lines.push(`- 重度附件会话 (附件 >= 60% 且 >= 10.0 MB): ${report.heavyMediaSessionCount || 0} 个 (附件合计 ${formatHealthBytes(report.heavyMediaTotalBytes)})`);
    if (topList.length > 0) {
      lines.push('');
      lines.push('## Top 3 空间占用会话');
      for (const item of topList) {
        const label = item.title && item.title !== item.conversationId
          ? `${item.title} (${item.conversationId})`
          : item.conversationId;
        lines.push(`- #${item.rank} ${label}: ${formatHealthBytes(item.totalBytes)} (占比 ${item.shareOfTotalPct}%, 附件 ${formatHealthBytes(item.mediaBytes)}, 可回收 ${formatHealthBytes(item.reclaimableBytes)})`);
      }
    }
    if (heavyList.length > 0) {
      lines.push('');
      lines.push('## 重度媒体附件会话');
      for (const item of heavyList.slice(0, 5)) {
        const label = item.title && item.title !== item.conversationId
          ? `${item.title} (${item.conversationId})`
          : item.conversationId;
        lines.push(`- ${label}: 附件 ${formatHealthBytes(item.mediaBytes)} / 总计 ${formatHealthBytes(item.totalBytes)} (${item.mediaSharePct}%)`);
      }
    }
    if (recs.length > 0) {
      lines.push('');
      lines.push('## 建议治理动作');
      for (const rec of recs) {
        lines.push(`- ${rec.titleZh}: ${rec.detailZh}`);
      }
    }
  } else {
    lines.push('# Session Storage & Bloat Health Summary');
    lines.push('');
    lines.push(`- Health Grade: ${gradeText} (Score ${report.score}/100)`);
    lines.push(`- Total Sessions: ${totals.sessionCount || 0} (${totals.fileCount || 0} files)`);
    lines.push(`- Total Disk Usage: ${formatHealthBytes(totals.totalBytes)}`);
    lines.push(`- Safely Reclaimable Temp Space: ${formatHealthBytes(reclaim.reclaimableBytes)} (${reclaim.reclaimableSessionCount || 0} sessions, ${reclaim.reclaimableFileCount || 0} files)`);
    lines.push(`- Huge Sessions (>= ${formatHealthBytes(report.thresholds?.hugeSessionThresholdBytes || DEFAULT_HUGE_SESSION_THRESHOLD_BYTES)}): ${report.hugeSessionCount || 0} (${formatHealthBytes(report.hugeSessionsTotalBytes)})`);
    lines.push(`- Media-Heavy Sessions (>= 60% & >= 10.0 MB): ${report.heavyMediaSessionCount || 0} (${formatHealthBytes(report.heavyMediaTotalBytes)})`);
    if (topList.length > 0) {
      lines.push('');
      lines.push('## Top 3 Largest Sessions');
      for (const item of topList) {
        const label = item.title && item.title !== item.conversationId
          ? `${item.title} (${item.conversationId})`
          : item.conversationId;
        lines.push(`- #${item.rank} ${label}: ${formatHealthBytes(item.totalBytes)} (${item.shareOfTotalPct}%, Media ${formatHealthBytes(item.mediaBytes)}, Reclaimable ${formatHealthBytes(item.reclaimableBytes)})`);
      }
    }
    if (heavyList.length > 0) {
      lines.push('');
      lines.push('## Media-Heavy Sessions');
      for (const item of heavyList.slice(0, 5)) {
        const label = item.title && item.title !== item.conversationId
          ? `${item.title} (${item.conversationId})`
          : item.conversationId;
        lines.push(`- ${label}: Media ${formatHealthBytes(item.mediaBytes)} / Total ${formatHealthBytes(item.totalBytes)} (${item.mediaSharePct}%)`);
      }
    }
    if (recs.length > 0) {
      lines.push('');
      lines.push('## Recommended Actions');
      for (const rec of recs) {
        lines.push(`- ${rec.titleEn}: ${rec.detailEn}`);
      }
    }
  }
  return lines.join('\n');
}

function buildStorageHealthReport(scanSummary = {}, options = {}) {
  const rawSessions = Array.isArray(scanSummary)
    ? scanSummary
    : (Array.isArray(scanSummary?.sessions) ? scanSummary.sessions : []);

  const hugeSessionThresholdBytes = Number.isFinite(Number(options.hugeSessionThresholdBytes)) && Number(options.hugeSessionThresholdBytes) > 0
    ? Number(options.hugeSessionThresholdBytes)
    : DEFAULT_HUGE_SESSION_THRESHOLD_BYTES;
  const heavyMediaRatioThreshold = Number.isFinite(Number(options.heavyMediaRatioThreshold)) && Number(options.heavyMediaRatioThreshold) > 0
    ? Number(options.heavyMediaRatioThreshold)
    : DEFAULT_HEAVY_MEDIA_RATIO_THRESHOLD;
  const heavyMediaMinBytes = Number.isFinite(Number(options.heavyMediaMinBytes)) && Number(options.heavyMediaMinBytes) >= 0
    ? Number(options.heavyMediaMinBytes)
    : DEFAULT_HEAVY_MEDIA_MIN_BYTES;
  const moderateTotalBytes = Number.isFinite(Number(options.moderateTotalBytes)) && Number(options.moderateTotalBytes) > 0
    ? Number(options.moderateTotalBytes)
    : DEFAULT_MODERATE_TOTAL_BYTES;
  const bloatedTotalBytes = Number.isFinite(Number(options.bloatedTotalBytes)) && Number(options.bloatedTotalBytes) > 0
    ? Number(options.bloatedTotalBytes)
    : DEFAULT_BLOATED_TOTAL_BYTES;
  const moderateReclaimBytes = Number.isFinite(Number(options.moderateReclaimBytes)) && Number(options.moderateReclaimBytes) > 0
    ? Number(options.moderateReclaimBytes)
    : DEFAULT_MODERATE_RECLAIM_BYTES;
  const bloatedReclaimBytes = Number.isFinite(Number(options.bloatedReclaimBytes)) && Number(options.bloatedReclaimBytes) > 0
    ? Number(options.bloatedReclaimBytes)
    : DEFAULT_BLOATED_RECLAIM_BYTES;

  const computedTotals = createEmptyCategoryBreakdown();
  const normalizedSessions = [];

  for (const s of rawSessions) {
    if (!s || typeof s !== 'object') continue;
    const cid = String(s.conversationId || '').trim();
    if (!cid) continue;
    const transcriptBytes = Math.max(0, Number(s.transcriptBytes) || 0);
    const mediaBytes = Math.max(0, Number(s.mediaBytes) || 0);
    const tempSystemBytes = Math.max(0, Number(s.tempSystemBytes) || 0);
    const artifactOtherBytes = Math.max(0, Number(s.artifactOtherBytes) || 0);
    const totalBytes = Math.max(
      0,
      Number.isFinite(Number(s.totalBytes))
        ? Number(s.totalBytes)
        : (transcriptBytes + mediaBytes + tempSystemBytes + artifactOtherBytes)
    );
    const reclaimableBytes = Math.max(0, Number(s.reclaimableBytes) || 0);
    const reclaimableFileCount = Math.max(0, Number(s.reclaimableFileCount) || 0);
    const fileCount = Math.max(0, Number(s.fileCount) || 0);
    const title = String(s.title || '').trim();

    computedTotals.totalBytes += totalBytes;
    computedTotals.transcriptBytes += transcriptBytes;
    computedTotals.mediaBytes += mediaBytes;
    computedTotals.tempSystemBytes += tempSystemBytes;
    computedTotals.artifactOtherBytes += artifactOtherBytes;
    computedTotals.reclaimableBytes += reclaimableBytes;
    computedTotals.reclaimableFileCount += reclaimableFileCount;
    computedTotals.fileCount += fileCount;

    normalizedSessions.push({
      conversationId: cid,
      title: title || cid,
      totalBytes,
      transcriptBytes,
      mediaBytes,
      tempSystemBytes,
      artifactOtherBytes,
      reclaimableBytes,
      reclaimableFileCount,
      fileCount,
      updatedAtMs: Number(s.updatedAtMs) || 0
    });
  }

  const incomingTotals = (!Array.isArray(scanSummary) && scanSummary?.totals && typeof scanSummary.totals === 'object')
    ? scanSummary.totals
    : null;
  const totals = {
    totalBytes: incomingTotals && Number.isFinite(Number(incomingTotals.totalBytes)) ? Math.max(0, Number(incomingTotals.totalBytes)) : computedTotals.totalBytes,
    transcriptBytes: incomingTotals && Number.isFinite(Number(incomingTotals.transcriptBytes)) ? Math.max(0, Number(incomingTotals.transcriptBytes)) : computedTotals.transcriptBytes,
    mediaBytes: incomingTotals && Number.isFinite(Number(incomingTotals.mediaBytes)) ? Math.max(0, Number(incomingTotals.mediaBytes)) : computedTotals.mediaBytes,
    tempSystemBytes: incomingTotals && Number.isFinite(Number(incomingTotals.tempSystemBytes)) ? Math.max(0, Number(incomingTotals.tempSystemBytes)) : computedTotals.tempSystemBytes,
    artifactOtherBytes: incomingTotals && Number.isFinite(Number(incomingTotals.artifactOtherBytes)) ? Math.max(0, Number(incomingTotals.artifactOtherBytes)) : computedTotals.artifactOtherBytes,
    reclaimableBytes: incomingTotals && Number.isFinite(Number(incomingTotals.reclaimableBytes)) ? Math.max(0, Number(incomingTotals.reclaimableBytes)) : computedTotals.reclaimableBytes,
    reclaimableFileCount: incomingTotals && Number.isFinite(Number(incomingTotals.reclaimableFileCount)) ? Math.max(0, Number(incomingTotals.reclaimableFileCount)) : computedTotals.reclaimableFileCount,
    fileCount: incomingTotals && Number.isFinite(Number(incomingTotals.fileCount)) ? Math.max(0, Number(incomingTotals.fileCount)) : computedTotals.fileCount,
    sessionCount: normalizedSessions.length
  };

  const sortedByTotal = normalizedSessions
    .slice()
    .sort((a, b) => (b.totalBytes - a.totalBytes) || (b.updatedAtMs - a.updatedAtMs) || a.conversationId.localeCompare(b.conversationId));

  const toSharePct = (part, whole) => (whole > 0 ? Number(((part / whole) * 100).toFixed(1)) : 0);

  const topSessions = sortedByTotal
    .filter((s) => s.totalBytes > 0)
    .slice(0, 3)
    .map((s, idx) => ({
      rank: idx + 1,
      conversationId: s.conversationId,
      title: s.title,
      totalBytes: s.totalBytes,
      mediaBytes: s.mediaBytes,
      tempSystemBytes: s.tempSystemBytes,
      reclaimableBytes: s.reclaimableBytes,
      transcriptBytes: s.transcriptBytes,
      artifactOtherBytes: s.artifactOtherBytes,
      shareOfTotalPct: toSharePct(s.totalBytes, totals.totalBytes),
      isHuge: s.totalBytes >= hugeSessionThresholdBytes
    }));

  const hugeSessions = sortedByTotal
    .filter((s) => s.totalBytes >= hugeSessionThresholdBytes)
    .map((s, idx) => ({
      rank: idx + 1,
      conversationId: s.conversationId,
      title: s.title,
      totalBytes: s.totalBytes,
      mediaBytes: s.mediaBytes,
      tempSystemBytes: s.tempSystemBytes,
      reclaimableBytes: s.reclaimableBytes,
      shareOfTotalPct: toSharePct(s.totalBytes, totals.totalBytes)
    }));
  const topHugeSessions = hugeSessions.slice(0, 3);
  const hugeSessionsTotalBytes = hugeSessions.reduce((acc, s) => acc + s.totalBytes, 0);
  const hugeSessionIds = hugeSessions.map((s) => s.conversationId);

  const heavyMediaSessions = normalizedSessions
    .filter((s) => s.totalBytes > 0 && s.mediaBytes >= heavyMediaMinBytes && (s.mediaBytes / s.totalBytes) >= heavyMediaRatioThreshold)
    .sort((a, b) => (b.mediaBytes - a.mediaBytes) || (b.totalBytes - a.totalBytes) || a.conversationId.localeCompare(b.conversationId))
    .map((s) => {
      const ratio = s.mediaBytes / s.totalBytes;
      return {
        conversationId: s.conversationId,
        title: s.title,
        totalBytes: s.totalBytes,
        mediaBytes: s.mediaBytes,
        mediaRatio: Number(ratio.toFixed(4)),
        mediaSharePct: Number((ratio * 100).toFixed(1))
      };
    });
  const heavyMediaTotalBytes = heavyMediaSessions.reduce((acc, s) => acc + s.mediaBytes, 0);
  const heavyMediaSessionIds = heavyMediaSessions.map((s) => s.conversationId);

  const reclaimableSessions = normalizedSessions.filter((s) => s.reclaimableBytes > 0);
  const reclaimableSessionIds = reclaimableSessions.map((s) => s.conversationId);
  const reclaimSummary = {
    reclaimableBytes: totals.reclaimableBytes,
    reclaimableFileCount: totals.reclaimableFileCount,
    reclaimableSessionCount: reclaimableSessions.length,
    reclaimableSessionIds,
    tempSystemBytes: totals.tempSystemBytes,
    reclaimShareOfTotalPct: toSharePct(totals.reclaimableBytes, totals.totalBytes)
  };

  const maxSingleSessionBytes = sortedByTotal[0]?.totalBytes || 0;
  let grade = 'healthy';
  if (
    totals.totalBytes >= bloatedTotalBytes
    || totals.reclaimableBytes >= bloatedReclaimBytes
    || hugeSessions.length >= 3
    || maxSingleSessionBytes >= hugeSessionThresholdBytes * 4
    || (hugeSessions.length >= 1 && totals.reclaimableBytes >= moderateReclaimBytes && totals.totalBytes >= moderateTotalBytes)
  ) {
    grade = 'bloated';
  } else if (
    totals.totalBytes >= moderateTotalBytes
    || totals.reclaimableBytes >= moderateReclaimBytes
    || hugeSessions.length >= 1
    || heavyMediaSessions.length >= 1
  ) {
    grade = 'moderate';
  }

  let penalty = 0;
  if (totals.totalBytes > 0) {
    penalty += Math.min(30, Math.round((totals.totalBytes / bloatedTotalBytes) * 28));
  }
  if (totals.reclaimableBytes > 0) {
    penalty += Math.min(28, Math.round((totals.reclaimableBytes / bloatedReclaimBytes) * 26));
  }
  penalty += Math.min(24, hugeSessions.length * 8);
  penalty += Math.min(18, heavyMediaSessions.length * 6);
  let score = Math.max(10, Math.min(100, 100 - penalty));
  if (grade === 'healthy' && score < 82) score = 85;
  if (grade === 'moderate' && (score >= 85 || score < 50)) score = Math.max(55, Math.min(82, score));
  if (grade === 'bloated' && score >= 55) score = Math.min(52, score);

  const recommendations = [];
  if (reclaimSummary.reclaimableBytes > 0) {
    recommendations.push({
      id: 'rec-reclaim-temp-logs',
      actionType: 'reclaim_temp_logs',
      severity: reclaimSummary.reclaimableBytes >= moderateReclaimBytes ? 'high' : 'medium',
      count: reclaimSummary.reclaimableSessionCount,
      targetBytes: reclaimSummary.reclaimableBytes,
      sessionIds: reclaimableSessionIds,
      titleZh: '一键勾选并安全回收过期临时日志',
      titleEn: 'Select & safely reclaim expired temp logs',
      detailZh: `共有 ${reclaimSummary.reclaimableSessionCount} 个会话包含 ${formatHealthBytes(reclaimSummary.reclaimableBytes)} 过期步骤输出与草稿，可无损释放并保留全部核心对话与产物`,
      detailEn: `${reclaimSummary.reclaimableSessionCount} sessions hold ${formatHealthBytes(reclaimSummary.reclaimableBytes)} of expired temp logs and scratch files that can be safely reclaimed`
    });
  }
  if (hugeSessions.length > 0) {
    recommendations.push({
      id: 'rec-filter-huge-sessions',
      actionType: 'filter_huge_sessions',
      severity: hugeSessions.length >= 2 ? 'high' : 'medium',
      count: hugeSessions.length,
      targetBytes: hugeSessionsTotalBytes,
      sessionIds: hugeSessionIds,
      titleZh: `筛选巨型会话 (>= ${formatHealthBytes(hugeSessionThresholdBytes)})`,
      titleEn: `Filter huge sessions (>= ${formatHealthBytes(hugeSessionThresholdBytes)})`,
      detailZh: `识别出 ${hugeSessions.length} 个超 50MB 巨型会话（合计 ${formatHealthBytes(hugeSessionsTotalBytes)}），建议一键筛选优先治理空间大户`,
      detailEn: `Detected ${hugeSessions.length} huge sessions totaling ${formatHealthBytes(hugeSessionsTotalBytes)}; filter to inspect top disk consumers`
    });
  }
  if (heavyMediaSessions.length > 0) {
    recommendations.push({
      id: 'rec-inspect-heavy-media',
      actionType: 'inspect_heavy_media',
      severity: 'medium',
      count: heavyMediaSessions.length,
      targetBytes: heavyMediaTotalBytes,
      sessionIds: heavyMediaSessionIds,
      titleZh: '检视重度媒体附件会话',
      titleEn: 'Inspect media-heavy sessions',
      detailZh: `${heavyMediaSessions.length} 个会话的媒体附件占比 >= 60% 且超过 10MB（附件合计 ${formatHealthBytes(heavyMediaTotalBytes)}），所有媒体均处于保护状态`,
      detailEn: `${heavyMediaSessions.length} sessions have >= 60% media share (>= 10MB, totaling ${formatHealthBytes(heavyMediaTotalBytes)}); attachments remain protected`
    });
  }
  recommendations.push({
    id: 'rec-export-markdown-report',
    actionType: 'export_markdown_report',
    severity: 'info',
    count: totals.sessionCount,
    targetBytes: totals.totalBytes,
    sessionIds: [],
    titleZh: '导出 Markdown 空间体检摘要',
    titleEn: 'Export Markdown storage health summary',
    detailZh: '复制结构化空间分布与 Top 会话体检摘要，便于归档或排查空间增长趋势',
    detailEn: 'Copy a structured Markdown health summary of category breakdown and top sessions'
  });

  const reportCore = {
    grade,
    score,
    thresholds: {
      hugeSessionThresholdBytes,
      heavyMediaRatioThreshold,
      heavyMediaMinBytes,
      moderateTotalBytes,
      bloatedTotalBytes,
      moderateReclaimBytes,
      bloatedReclaimBytes
    },
    totals,
    topSessions,
    hugeSessions,
    topHugeSessions,
    hugeSessionCount: hugeSessions.length,
    hugeSessionsTotalBytes,
    hugeSessionIds,
    heavyMediaSessions,
    heavyMediaSessionCount: heavyMediaSessions.length,
    heavyMediaTotalBytes,
    heavyMediaSessionIds,
    reclaimSummary,
    recommendations
  };

  return {
    ...reportCore,
    markdownSummary: formatStorageHealthMarkdown(reportCore, { lang: options.lang || 'zh-CN' })
  };
}

function isAppendProneRelDir(relDir) {
  const posix = toPosixRelPath(relDir);
  if (!posix || posix === '.') return false;
  if (
    posix === '.system_generated'
    || posix.startsWith('.system_generated/')
    || posix === 'steps'
    || posix.startsWith('steps/')
    || posix === 'tasks'
    || posix.startsWith('tasks/')
    || posix === 'tmp'
    || posix.startsWith('tmp/')
    || posix === 'cache'
    || posix.startsWith('cache/')
    || posix === 'scratch'
    || posix.startsWith('scratch/')
  ) {
    return true;
  }
  const segments = posix.split('/');
  return segments.some((seg) => (
    seg === 'steps'
    || seg === 'tasks'
    || seg === 'tmp'
    || seg === 'cache'
    || seg === '.system_generated'
  ));
}

function isPrunableTempSubdir(relDir) {
  const posix = toPosixRelPath(relDir);
  if (!posix || posix === '.' || posix === '.system_generated') return false;
  if (posix === 'scratch' || posix.startsWith('scratch/')) return true;
  if (posix.startsWith('.system_generated/steps/')) return true;
  if (posix === '.system_generated/tasks' || posix.startsWith('.system_generated/tasks/')) return true;
  if (posix === '.system_generated/tmp' || posix.startsWith('.system_generated/tmp/')) return true;
  if (posix === '.system_generated/cache' || posix.startsWith('.system_generated/cache/')) return true;
  return false;
}

function computeDirFilesFingerprint(files) {
  if (!Array.isArray(files) || files.length === 0) return '';
  return files
    .map((f) => `${String(f.name || '')}:${Number(f.size) || 0}:${Number(f.mtimeMs) || 0}`)
    .sort()
    .join('|');
}

function getSnapshotLatestMtimeMs(snap) {
  if (!snap || typeof snap !== 'object') return 0;
  let latest = Number(snap.pbMeta?.mtimeMs) || 0;
  if (Array.isArray(snap.convDbFiles)) {
    for (const dbItem of snap.convDbFiles) {
      if (Number(dbItem?.mtimeMs) > latest) latest = Number(dbItem.mtimeMs);
    }
  }
  if (snap.dirs && typeof snap.dirs === 'object') {
    for (const dirNode of Object.values(snap.dirs)) {
      if (!dirNode || typeof dirNode !== 'object') continue;
      if (Number(dirNode.mtimeMs) > latest) latest = Number(dirNode.mtimeMs);
      if (Array.isArray(dirNode.files)) {
        for (const f of dirNode.files) {
          if (Number(f?.mtimeMs) > latest) latest = Number(f.mtimeMs);
        }
      }
    }
  }
  return latest;
}

function buildCandidateDedupKey(sessionDir, relPath) {
  return `${normalizeFsPathForCompare(sessionDir)}::${toPosixRelPath(relPath)}`;
}

function isSessionActiveForFingerprintCheck(cid, prevSnap, pbMeta, dirtyRelDirs, policy, options = {}, convDbFiles = []) {
  if (options && typeof options.activeConversationId === 'string' && options.activeConversationId.trim() === cid) {
    return true;
  }
  if (options && options.activeConversationIds) {
    if (options.activeConversationIds instanceof Set) {
      if (options.activeConversationIds.has(cid)) return true;
    } else if (Array.isArray(options.activeConversationIds)) {
      if (options.activeConversationIds.some((id) => String(id || '').trim() === cid)) return true;
    }
  }
  if (dirtyRelDirs && dirtyRelDirs.size > 0) return true;
  if (
    prevSnap
    && prevSnap.pbMeta
    && (
      Boolean(prevSnap.pbMeta.exists) !== Boolean(pbMeta.exists)
      || Number(prevSnap.pbMeta.size) !== Number(pbMeta.size)
      || Number(prevSnap.pbMeta.mtimeMs) !== Number(pbMeta.mtimeMs)
    )
  ) {
    return true;
  }
  if (prevSnap && !areConvDbFilesEqual(prevSnap.convDbFiles, convDbFiles)) {
    return true;
  }
  const activeWindowMs = Number.isFinite(Number(options?.activeSessionWindowMs))
    ? Math.max(0, Number(options.activeSessionWindowMs))
    : DAY_MS;
  if (activeWindowMs <= 0) return false;
  const latestMtimeMs = getSnapshotLatestMtimeMs(prevSnap);
  return latestMtimeMs > 0 && Math.max(0, policy.nowMs - latestMtimeMs) <= activeWindowMs;
}

function mergeSessionStats(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const existingCandidates = Array.isArray(existing.reclaimCandidates) ? existing.reclaimCandidates : [];
  const incomingCandidates = Array.isArray(incoming.reclaimCandidates) ? incoming.reclaimCandidates : [];
  const mergedCandidates = [];
  const seenCandidateKeys = new Set();

  const pushCandidate = (rawCand, fallbackAppDir, fallbackSessDir) => {
    if (!rawCand || typeof rawCand !== 'object') return;
    const posixRel = toPosixRelPath(rawCand.relPath);
    if (!posixRel) return;
    const rawSessDir = rawCand.sessionDir || fallbackSessDir;
    if (!rawSessDir) return;
    const candSessionDir = path.resolve(rawSessDir);
    const candAppDataDir = path.resolve(
      rawCand.appDataDir || fallbackAppDir || path.dirname(path.dirname(candSessionDir))
    );
    const key = buildCandidateDedupKey(candSessionDir, posixRel);
    if (seenCandidateKeys.has(key)) return;
    seenCandidateKeys.add(key);
    mergedCandidates.push({
      ...rawCand,
      appDataDir: candAppDataDir,
      sessionDir: candSessionDir,
      relPath: posixRel
    });
  };

  for (const c of existingCandidates) {
    pushCandidate(c, existing.appDataDir, existing.sessionDir);
  }
  for (const c of incomingCandidates) {
    pushCandidate(c, incoming.appDataDir, incoming.sessionDir);
  }

  const prevFromCache = Boolean(existing.fromCache);
  const nextFromCache = Boolean(incoming.fromCache);

  existing.totalBytes += incoming.totalBytes;
  existing.transcriptBytes += incoming.transcriptBytes;
  existing.mediaBytes += incoming.mediaBytes;
  existing.tempSystemBytes += incoming.tempSystemBytes;
  existing.artifactOtherBytes += incoming.artifactOtherBytes;
  existing.fileCount += incoming.fileCount;
  existing.protectedBytes += incoming.protectedBytes;
  existing.updatedAtMs = Math.max(existing.updatedAtMs, incoming.updatedAtMs);
  existing.fromCache = prevFromCache && nextFromCache;
  existing.partialCacheHit = Boolean(
    existing.partialCacheHit || incoming.partialCacheHit || (prevFromCache !== nextFromCache)
  );
  existing.reclaimCandidates = mergedCandidates;
  existing.reclaimableFileCount = mergedCandidates.length;
  existing.reclaimableBytes = mergedCandidates.reduce((sum, c) => sum + (Number(c.size) || 0), 0);

  if (!existing.title && incoming.title) {
    existing.title = incoming.title;
    if (!existing.titleSource && incoming.titleSource) existing.titleSource = incoming.titleSource;
  }
  if (!existing.promptSnippet && incoming.promptSnippet) {
    existing.promptSnippet = incoming.promptSnippet;
  }
  if (!existing.workspaceLabel && incoming.workspaceLabel) {
    existing.workspaceLabel = incoming.workspaceLabel;
  }
  if (incoming.archived === true) existing.archived = true;
  if (incoming.pinned === true) existing.pinned = true;
  if (incoming.isSubagent === true) existing.isSubagent = true;
  const recomputedRb = {
    step_output: { count: 0, bytes: 0 },
    task_log: { count: 0, bytes: 0 },
    scratch: { count: 0, bytes: 0 },
    system_temp: { count: 0, bytes: 0 }
  };
  for (const c of mergedCandidates) {
    const kind = c.tempKind || classifyTempSystemSubkind(c.relPath) || 'system_temp';
    const bucket = recomputedRb[kind] || recomputedRb.system_temp;
    bucket.count += 1;
    bucket.bytes += Math.max(0, Number(c.size) || 0);
  }
  existing.reclaimBreakdown = recomputedRb;
  if (!existing.pbPath && incoming.pbPath) {
    existing.pbPath = incoming.pbPath;
  }

  const existingConvDbPaths = Array.isArray(existing.convDbPaths) ? existing.convDbPaths.slice() : [];
  const incomingConvDbPaths = Array.isArray(incoming.convDbPaths) ? incoming.convDbPaths : [];
  const seenConvDbNorms = new Set(existingConvDbPaths.map((d) => normalizeFsPathForCompare(d)));
  for (const dp of incomingConvDbPaths) {
    if (!dp) continue;
    const norm = normalizeFsPathForCompare(dp);
    if (!seenConvDbNorms.has(norm)) {
      seenConvDbNorms.add(norm);
      existingConvDbPaths.push(dp);
    }
  }
  existing.convDbPaths = existingConvDbPaths;

  const existingSessionDirs = Array.isArray(existing.sourceSessionDirs)
    ? existing.sourceSessionDirs.slice()
    : (existing.sessionDir ? [existing.sessionDir] : []);
  const incomingSessionDirs = Array.isArray(incoming.sourceSessionDirs)
    ? incoming.sourceSessionDirs
    : (incoming.sessionDir ? [incoming.sessionDir] : []);
  const seenSessionDirNorms = new Set(existingSessionDirs.map((d) => normalizeFsPathForCompare(d)));
  for (const sd of incomingSessionDirs) {
    if (!sd) continue;
    const norm = normalizeFsPathForCompare(sd);
    if (!seenSessionDirNorms.has(norm)) {
      seenSessionDirNorms.add(norm);
      existingSessionDirs.push(sd);
    }
  }
  existing.sourceSessionDirs = existingSessionDirs;

  const existingAppDirs = Array.isArray(existing.sourceAppDataDirs)
    ? existing.sourceAppDataDirs.slice()
    : (existing.appDataDir ? [existing.appDataDir] : []);
  const incomingAppDirs = Array.isArray(incoming.sourceAppDataDirs)
    ? incoming.sourceAppDataDirs
    : (incoming.appDataDir ? [incoming.appDataDir] : []);
  const seenAppDirNorms = new Set(existingAppDirs.map((d) => normalizeFsPathForCompare(d)));
  for (const ad of incomingAppDirs) {
    if (!ad) continue;
    const norm = normalizeFsPathForCompare(ad);
    if (!seenAppDirNorms.has(norm)) {
      seenAppDirNorms.add(norm);
      existingAppDirs.push(ad);
    }
  }
  existing.sourceAppDataDirs = existingAppDirs;
  existing.readOnlyExternal = Boolean(existing.readOnlyExternal && incoming.readOnlyExternal);
  if (existing.readOnlyExternal && !existing.externalProvider && incoming.externalProvider) {
    existing.externalProvider = incoming.externalProvider;
  }

  return existing;
}

function aggregateSessionFromSnapshot(conversationId, appDataDir, sessionBrainDir, pbPath, snapshot, policy, metaFlags = {}) {
  const acc = createEmptyCategoryBreakdown();
  let latestMtimeMs = 0;

  if (snapshot.pbMeta && snapshot.pbMeta.exists && snapshot.pbMeta.size > 0) {
    const sz = Number(snapshot.pbMeta.size) || 0;
    acc.transcriptBytes += sz;
    acc.totalBytes += sz;
    acc.fileCount += 1;
    if (snapshot.pbMeta.mtimeMs > latestMtimeMs) {
      latestMtimeMs = snapshot.pbMeta.mtimeMs;
    }
  }

  const convDbPaths = [];
  if (Array.isArray(snapshot.convDbFiles)) {
    for (const dbItem of snapshot.convDbFiles) {
      if (!dbItem || typeof dbItem !== 'object') continue;
      const sz = Math.max(0, Number(dbItem.size) || 0);
      acc.transcriptBytes += sz;
      acc.totalBytes += sz;
      acc.fileCount += 1;
      if (Number(dbItem.mtimeMs) > latestMtimeMs) {
        latestMtimeMs = Number(dbItem.mtimeMs);
      }
      if (dbItem.name) {
        convDbPaths.push(path.join(appDataDir, 'conversations', dbItem.name));
      }
    }
  }

  const isReadOnlyExternal = Boolean(metaFlags.readOnlyExternal);
  const reclaimCandidates = [];
  const reclaimBreakdown = {
    step_output: { count: 0, bytes: 0 },
    task_log: { count: 0, bytes: 0 },
    scratch: { count: 0, bytes: 0 },
    system_temp: { count: 0, bytes: 0 }
  };
  const dirs = snapshot.dirs && typeof snapshot.dirs === 'object' ? snapshot.dirs : {};
  for (const relDir of Object.keys(dirs)) {
    const dirNode = dirs[relDir];
    if (!dirNode || !Array.isArray(dirNode.files)) continue;
    if (Number(dirNode.mtimeMs) > latestMtimeMs) {
      latestMtimeMs = Number(dirNode.mtimeMs);
    }
    for (const f of dirNode.files) {
      const sz = Number(f.size) || 0;
      const cat = STORAGE_CATEGORIES.includes(f.category) ? f.category : 'artifactOtherBytes';
      acc[cat] += sz;
      acc.totalBytes += sz;
      acc.fileCount += 1;
      if (Number(f.mtimeMs) > latestMtimeMs) {
        latestMtimeMs = Number(f.mtimeMs);
      }
      if (cat === 'tempSystemBytes' && !isReadOnlyExternal) {
        const relFile = toPosixRelPath(relDir === '.' ? f.name : `${relDir}/${f.name}`);
        const tempKind = f.tempKind || classifyTempSystemSubkind(relFile) || 'system_temp';
        const candidate = {
          appDataDir,
          sessionDir: sessionBrainDir,
          relPath: relFile,
          size: sz,
          mtimeMs: Number(f.mtimeMs) || 0,
          category: 'tempSystemBytes',
          protected: false,
          tempKind
        };
        if (isTempCandidateReclaimable(candidate, policy)) {
          acc.reclaimableBytes += sz;
          acc.reclaimableFileCount += 1;
          reclaimCandidates.push(candidate);
          const bucket = reclaimBreakdown[tempKind] || reclaimBreakdown.system_temp;
          bucket.count += 1;
          bucket.bytes += sz;
        }
      }
    }
  }

  return {
    conversationId,
    title: typeof snapshot.title === 'string' && snapshot.title ? snapshot.title : '',
    titleSource: typeof snapshot.titleSource === 'string' ? snapshot.titleSource : '',
    promptSnippet: typeof snapshot.promptSnippet === 'string' ? snapshot.promptSnippet : '',
    workspaceLabel: typeof snapshot.workspaceLabel === 'string' ? snapshot.workspaceLabel : '',
    archived: snapshot.archived === true,
    pinned: snapshot.pinned === true,
    isSubagent: snapshot.isSubagent === true,
    ...(isReadOnlyExternal ? { readOnlyExternal: true, externalProvider: 't3code' } : {}),
    appDataDir,
    sessionDir: sessionBrainDir,
    sourceAppDataDirs: [appDataDir],
    sourceSessionDirs: [sessionBrainDir],
    pbPath: snapshot.pbMeta?.exists ? pbPath : null,
    convDbPaths,
    totalBytes: acc.totalBytes,
    transcriptBytes: acc.transcriptBytes,
    mediaBytes: acc.mediaBytes,
    tempSystemBytes: acc.tempSystemBytes,
    artifactOtherBytes: acc.artifactOtherBytes,
    reclaimableBytes: acc.reclaimableBytes,
    reclaimableFileCount: acc.reclaimableFileCount,
    reclaimBreakdown,
    fileCount: acc.fileCount,
    protectedBytes: acc.transcriptBytes,
    updatedAtMs: latestMtimeMs,
    fromCache: Boolean(metaFlags.fromCache),
    partialCacheHit: Boolean(metaFlags.partialCacheHit),
    reclaimCandidates
  };
}

function createSessionStorageScanner(baseOptions = {}) {
  const fsImpl = baseOptions.fs || fs;
  const fsp = fsImpl.promises;
  const persistThrottleMs = Number.isFinite(Number(baseOptions.persistThrottleMs))
    ? Math.max(0, Number(baseOptions.persistThrottleMs))
    : DEFAULT_CACHE_PERSIST_THROTTLE_MS;
  const yieldEveryOps = Number.isFinite(Number(baseOptions.yieldEveryOps))
    ? Math.max(4, Number(baseOptions.yieldEveryOps))
    : DEFAULT_YIELD_EVERY_OPS;
  const baseScanConcurrency = normalizeScanConcurrency(
    baseOptions.scanConcurrency !== undefined
      ? baseOptions.scanConcurrency
      : baseOptions.concurrency,
    DEFAULT_SCAN_CONCURRENCY
  );
  const baseStatConcurrency = normalizeScanConcurrency(
    baseOptions.statConcurrency !== undefined
      ? baseOptions.statConcurrency
      : baseOptions.concurrency,
    DEFAULT_STAT_CONCURRENCY
  );

  let loadedCachePath = '';
  let loadedCacheMtimeMs = -1;
  let loadedCacheSize = -1;
  let cacheLoaded = false;
  let cacheDirty = false;
  let lastPersistAtMs = 0;
  let pendingPersistTimer = null;
  let activePersistPromise = null;

  const sessionCacheMap = new Map();
  const annotationMetaCache = new Map();
  const MAX_ANNOTATION_META_CACHE = 4096;

  function parseAnnotationPbtxtText(raw) {
    const out = { title: '', archived: null, pinned: null };
    if (typeof raw !== 'string' || !raw) return out;
    const titleMatch = raw.match(/(?:^|\n)\s*title\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (titleMatch && titleMatch[1]) {
      const unescaped = titleMatch[1]
        .replace(/\\n/g, ' ')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\')
        .replace(/\s+/g, ' ')
        .trim();
      if (unescaped) out.title = unescaped.slice(0, 100);
    }
    const stripped = raw
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/#[^\r\n]*/g, '');
    const archMatch = stripped.match(/(?:^|[\s\r\n])archived\s*:\s*(true|false)\b/i);
    if (archMatch) out.archived = archMatch[1].toLowerCase() === 'true';
    const pinMatch = stripped.match(/(?:^|[\s\r\n])pinned\s*:\s*(true|false)\b/i);
    if (pinMatch) out.pinned = pinMatch[1].toLowerCase() === 'true';
    return out;
  }

  function parseAnnotationPbtxtMetaSync(annPath) {
    const out = { title: '', archived: null, pinned: null, mtimeMs: 0, size: 0 };
    if (!annPath) return out;
    try {
      const st = fsImpl.lstatSync(annPath);
      if (!st || !st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > 65536) return out;
      const sig = `${st.size}:${st.mtimeMs}`;
      const cached = annotationMetaCache.get(annPath);
      if (cached && cached.sig === sig) {
        return { ...cached.meta };
      }
      const raw = fsImpl.readFileSync(annPath, 'utf8');
      const parsed = parseAnnotationPbtxtText(raw);
      const meta = { ...parsed, mtimeMs: Number(st.mtimeMs) || 0, size: Number(st.size) || 0 };
      if (annotationMetaCache.size >= MAX_ANNOTATION_META_CACHE) {
        const firstKey = annotationMetaCache.keys().next().value;
        if (firstKey !== undefined) annotationMetaCache.delete(firstKey);
      }
      annotationMetaCache.set(annPath, { sig, meta });
      return { ...meta };
    } catch { }
    return out;
  }

  async function readAnnotationPbtxtMetaCachedAsync(annPath) {
    const out = { title: '', archived: null, pinned: null, mtimeMs: 0, size: 0 };
    if (!annPath) return out;
    try {
      const st = await safeLstat(fsp, annPath);
      if (!st || !st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > 65536) {
        annotationMetaCache.delete(annPath);
        return out;
      }
      const sig = `${st.size}:${st.mtimeMs}`;
      const cached = annotationMetaCache.get(annPath);
      if (cached && cached.sig === sig) {
        return { ...cached.meta };
      }
      const raw = await fsp.readFile(annPath, 'utf8');
      const parsed = parseAnnotationPbtxtText(raw);
      const meta = { ...parsed, mtimeMs: Number(st.mtimeMs) || 0, size: Number(st.size) || 0 };
      if (annotationMetaCache.size >= MAX_ANNOTATION_META_CACHE) {
        const firstKey = annotationMetaCache.keys().next().value;
        if (firstKey !== undefined) annotationMetaCache.delete(firstKey);
      }
      annotationMetaCache.set(annPath, { sig, meta });
      return { ...meta };
    } catch { }
    return out;
  }

  async function extractSessionMetaFastAsync(
    sessionBrainDir,
    appDataDir = '',
    conversationId = '',
    statConcurrency = baseStatConcurrency,
    knownDirs = null
  ) {
    const out = { title: '', titleSource: '', promptSnippet: '', archived: null, pinned: null, annMtimeMs: 0, annSize: 0 };
    try {
      if (appDataDir && conversationId && isValidConversationId(conversationId)) {
        const annPath = path.join(appDataDir, 'annotations', `${conversationId}.pbtxt`);
        const annMeta = await readAnnotationPbtxtMetaCachedAsync(annPath);
        out.archived = annMeta.archived;
        out.pinned = annMeta.pinned;
        out.annMtimeMs = annMeta.mtimeMs;
        out.annSize = annMeta.size;
        if (annMeta.title) {
          out.title = annMeta.title;
          out.titleSource = 'annotation';
        }
      }
      if (sessionBrainDir) {
        const hasKnownFile = (relDir, fileName) => {
          if (!knownDirs || typeof knownDirs !== 'object') return true;
          const node = knownDirs[relDir];
          if (!node || !Array.isArray(node.files)) return false;
          return node.files.some((f) => f && f.name === fileName);
        };
        if (!out.title) {
          const metaNames = ['conversation_meta.json', 'metadata.json', 'session_meta.json'].filter(
            (metaName) => hasKnownFile('.', metaName)
          );
          if (metaNames.length > 0) {
            const metaRawList = await runBoundedAsyncPool(
              metaNames,
              statConcurrency,
              async (metaName) => {
                const metaPath = path.join(sessionBrainDir, metaName);
                try {
                  return await fsp.readFile(metaPath, 'utf8');
                } catch (err) {
                  if (
                    err &&
                    (err.code === 'ENOENT' ||
                      err.code === 'ENOTDIR' ||
                      err.code === 'EISDIR' ||
                      err.code === 'EACCES' ||
                      err.code === 'EPERM')
                  ) {
                    return null;
                  }
                  throw err;
                }
              }
            );
            for (const raw of metaRawList) {
              if (typeof raw !== 'string' || !raw) continue;
              try {
                const obj = JSON.parse(raw);
                const cand = String(obj?.title || obj?.summary || obj?.name || '').trim();
                if (cand) {
                  out.title = cand.slice(0, 80);
                  out.titleSource = 'meta';
                  break;
                }
              } catch { }
            }
          }
        }
        const logCandidates = [
          {
            relDir: '.system_generated/logs',
            name: 'transcript.jsonl',
            relLog: '.system_generated/logs/transcript.jsonl'
          },
          { relDir: '.', name: 'transcript.jsonl', relLog: 'transcript.jsonl' }
        ].filter((c) => hasKnownFile(c.relDir, c.name));
        for (const { relLog } of logCandidates) {
          const logPath = path.join(sessionBrainDir, relLog);
          let fh = null;
          try {
            fh = await fsp.open(logPath, 'r');
          } catch (err) {
            if (
              err &&
              (err.code === 'ENOENT' ||
                err.code === 'ENOTDIR' ||
                err.code === 'EISDIR' ||
                err.code === 'EACCES' ||
                err.code === 'EPERM')
            ) {
              continue;
            }
            throw err;
          }
          try {
            const buf = Buffer.alloc(8192);
            const { bytesRead } = await fh.read(buf, 0, 8192, 0);
            if (bytesRead <= 0) continue;
            const headStr = buf.subarray(0, bytesRead).toString('utf8');
            const lines = headStr.split(/\r?\n/);
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('{')) continue;
              try {
                const entry = JSON.parse(trimmed);
                const rawTxt = String(entry?.title || entry?.summary || entry?.content || entry?.text || entry?.message?.content || '').trim();
                const clean = rawTxt
                  .replace(/<USER_REQUEST>|<\/USER_REQUEST>|<CONTEXT_SUMMARY>[\s\S]*/gi, ' ')
                  .replace(/\s+/g, ' ')
                  .trim();
                if (clean && clean.length >= 2) {
                  out.promptSnippet = clean.slice(0, 100);
                  break;
                }
              } catch { }
            }
          } finally {
            await fh.close().catch(() => {});
          }
          if (out.promptSnippet) break;
        }
      }
    } catch { }
    return out;
  }

  async function extractSessionTitleFastAsync(
    sessionBrainDir,
    statConcurrency = baseStatConcurrency,
    knownDirs = null
  ) {
    const meta = await extractSessionMetaFastAsync(sessionBrainDir, '', '', statConcurrency, knownDirs);
    return meta.title || meta.promptSnippet || '';
  }

  function buildSessionCacheKey(appDataDir, conversationId) {
    const normDir = process.platform === 'win32'
      ? path.resolve(appDataDir).toLowerCase()
      : path.resolve(appDataDir);
    return `${normDir}::${conversationId}`;
  }

  async function ensureCacheLoaded(options = {}) {
    if (activePersistPromise) {
      await activePersistPromise.catch(() => {});
    }
    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const targetCachePath = resolveCacheFilePath({ ...baseOptions, ...options }, dirs[0] || '');
    const diskStat = await safeLstat(fsp, targetCachePath);
    const hasValidDiskFile = Boolean(diskStat && diskStat.isFile() && !diskStat.isSymbolicLink());
    const diskMtimeMs = hasValidDiskFile ? Number(diskStat.mtimeMs) : -1;
    const diskSize = hasValidDiskFile ? Number(diskStat.size) : -1;

    if (
      cacheLoaded
      && loadedCachePath === targetCachePath
      && diskMtimeMs === loadedCacheMtimeMs
      && diskSize === loadedCacheSize
    ) {
      return targetCachePath;
    }

    loadedCachePath = targetCachePath;
    loadedCacheMtimeMs = diskMtimeMs;
    loadedCacheSize = diskSize;
    cacheLoaded = true;
    cacheDirty = false;
    sessionCacheMap.clear();

    if (hasValidDiskFile) {
      const diskData = await readJsonIfExistsAsync(fsp, targetCachePath);
      if (diskData && diskData.version === CACHE_SCHEMA_VERSION && diskData.sessions && typeof diskData.sessions === 'object') {
        for (const [k, v] of Object.entries(diskData.sessions)) {
          if (v && typeof v === 'object' && v.conversationId) {
            sessionCacheMap.set(k, v);
          }
        }
      }
    }
    return targetCachePath;
  }

  function serializeCachePayload() {
    const entries = Array.from(sessionCacheMap.entries())
      .sort((a, b) => (Number(b[1]?.updatedAtMs || b[1]?.updatedAt || 0) - Number(a[1]?.updatedAtMs || a[1]?.updatedAt || 0)));
    const sessions = {};
    let estimatedBytes = 128;
    for (let i = 0; i < entries.length; i += 1) {
      const [k, v] = entries[i];
      if (!v || typeof v !== 'object') continue;
      const compactEntry = Array.isArray(v.reclaimCandidates) && v.reclaimCandidates.length > 50
        ? { ...v, reclaimCandidates: v.reclaimCandidates.slice(0, 50) }
        : v;
      const pieceSize = Buffer.byteLength(JSON.stringify(compactEntry), 'utf8') + Buffer.byteLength(k, 'utf8') + 8;
      if (estimatedBytes + pieceSize > MAX_STORAGE_STATS_CACHE_BYTES) break;
      sessions[k] = compactEntry;
      estimatedBytes += pieceSize;
    }
    return {
      version: CACHE_SCHEMA_VERSION,
      savedAt: Date.now(),
      sessions
    };
  }

  async function flushCache(options = {}) {
    if (pendingPersistTimer) {
      clearTimeout(pendingPersistTimer);
      pendingPersistTimer = null;
    }
    if (!cacheDirty && !options.force) {
      if (activePersistPromise) await activePersistPromise;
      return { persisted: false, cachePath: loadedCachePath };
    }
    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const targetPath = loadedCachePath || resolveCacheFilePath({ ...baseOptions, ...options }, dirs[0] || '');
    loadedCachePath = targetPath;
    cacheDirty = false;
    lastPersistAtMs = Date.now();

    const payload = serializeCachePayload();
    const run = atomicWriteJsonAsync(fsp, targetPath, payload).finally(() => {
      if (activePersistPromise === run) activePersistPromise = null;
    });
    activePersistPromise = run;
    await run;
    const afterStat = await safeLstat(fsp, targetPath);
    if (afterStat && afterStat.isFile() && !afterStat.isSymbolicLink()) {
      loadedCacheMtimeMs = Number(afterStat.mtimeMs);
      loadedCacheSize = Number(afterStat.size);
      cacheLoaded = true;
    }
    return { persisted: true, cachePath: targetPath };
  }

  function scheduleCachePersist(options = {}) {
    cacheDirty = true;
    if (options.persistNow === true || persistThrottleMs === 0) {
      return flushCache(options);
    }
    const elapsed = Date.now() - lastPersistAtMs;
    if (elapsed >= persistThrottleMs && !pendingPersistTimer) {
      return flushCache(options);
    }
    if (!pendingPersistTimer) {
      const wait = Math.max(20, persistThrottleMs - Math.max(0, elapsed));
      pendingPersistTimer = setTimeout(() => {
        pendingPersistTimer = null;
        flushCache(options).catch(() => {});
      }, wait);
      if (pendingPersistTimer && typeof pendingPersistTimer.unref === 'function') {
        pendingPersistTimer.unref();
      }
    }
    return Promise.resolve({ persisted: false, scheduled: true, cachePath: loadedCachePath });
  }

  function invalidateSessionCache(conversationId = null, appDataDir = null) {
    let changed = false;
    if (!conversationId) {
      if (sessionCacheMap.size > 0) {
        sessionCacheMap.clear();
        cacheDirty = true;
        changed = true;
      }
      if (changed) scheduleCachePersist().catch(() => {});
      return;
    }
    const cid = String(conversationId).trim();
    const cidLower = cid.toLowerCase();
    if (appDataDir) {
      const key = buildSessionCacheKey(appDataDir, cid);
      if (sessionCacheMap.delete(key)) {
        cacheDirty = true;
        changed = true;
      }
    }
    for (const [k, v] of Array.from(sessionCacheMap.entries())) {
      if (v && String(v.conversationId || '').trim().toLowerCase() === cidLower) {
        if (!appDataDir || !v.appDataDir || normalizeFsPathForCompare(v.appDataDir) === normalizeFsPathForCompare(appDataDir)) {
          sessionCacheMap.delete(k);
          cacheDirty = true;
          changed = true;
        }
      }
    }
    if (changed) scheduleCachePersist().catch(() => {});
  }

  async function scanSingleSessionInternal(
    conversationId,
    appDataDir,
    options = {},
    metrics = null
  ) {
    const cid = String(conversationId || '').trim();
    if (!isValidConversationId(cid)) {
      throw new Error(`无效的会话 ID: ${cid}`);
    }
    const resolvedAppDir = path.resolve(appDataDir);
    const sessionBrainDir = path.join(resolvedAppDir, 'brain', cid);
    const pbPath = path.join(resolvedAppDir, 'conversations', `${cid}.pb`);
    const policy = options._normalizedPolicy || normalizeReclaimPolicy({ ...baseOptions, ...options });
    const forceRefresh = Boolean(options.forceRefresh);
    const statConcurrency = normalizeScanConcurrency(
      options.statConcurrency !== undefined ? options.statConcurrency : options.concurrency,
      baseStatConcurrency
    );

    const cacheKey = buildSessionCacheKey(resolvedAppDir, cid);
    const prevSnap = !forceRefresh ? sessionCacheMap.get(cacheKey) : null;

    let opCounter = 0;
    const bumpOp = (kind) => {
      if (metrics) {
        if (kind === 'readdir') metrics.readdirCount += 1;
        else if (kind === 'stat') metrics.statCount += 1;
      }
      opCounter += 1;
      if (opCounter % yieldEveryOps === 0) {
        return yieldEventLoop();
      }
      return null;
    };

    const initialProbePaths = [
      pbPath,
      ...PROTECTED_SQLITE_SUFFIXES.map((suffix) =>
        path.join(resolvedAppDir, 'conversations', `${cid}${suffix}`)
      ),
      sessionBrainDir
    ];
    const initialProbeStats = await runBoundedAsyncPool(
      initialProbePaths,
      statConcurrency,
      async (probePath) => {
        const y = bumpOp('stat');
        if (y) await y;
        return safeLstat(fsp, probePath);
      }
    );

    const pbStat = initialProbeStats[0];
    const pbMeta = (pbStat && pbStat.isFile() && !pbStat.isSymbolicLink())
      ? { exists: true, size: pbStat.size, mtimeMs: pbStat.mtimeMs }
      : { exists: false, size: 0, mtimeMs: 0 };

    const convDbFiles = [];
    for (let i = 0; i < PROTECTED_SQLITE_SUFFIXES.length; i += 1) {
      const suffix = PROTECTED_SQLITE_SUFFIXES[i];
      const dbStat = initialProbeStats[1 + i];
      if (dbStat && dbStat.isFile() && !dbStat.isSymbolicLink()) {
        convDbFiles.push({
          name: `${cid}${suffix}`,
          size: dbStat.size,
          mtimeMs: dbStat.mtimeMs
        });
      }
    }
    const hasConvDb = convDbFiles.length > 0;

    const brainRootStat = initialProbeStats[1 + PROTECTED_SQLITE_SUFFIXES.length];
    const brainExists = Boolean(brainRootStat && brainRootStat.isDirectory() && !brainRootStat.isSymbolicLink());

    if (!brainExists && !pbMeta.exists && !hasConvDb) {
      if (sessionCacheMap.delete(cacheKey)) {
        cacheDirty = true;
      }
      return null;
    }

    const nextDirs = {};
    let hadAnyReaddir = false;
    let reusedDirCount = 0;

    if (brainExists) {
      const hotRelCandidates = [
        '.system_generated/logs/transcript.jsonl',
        '.system_generated/logs/transcript_full.jsonl',
        'transcript.jsonl'
      ];
      const hotStats = await runBoundedAsyncPool(
        hotRelCandidates,
        statConcurrency,
        async (hotRel) => {
          const hotAbs = path.join(sessionBrainDir, ...hotRel.split('/'));
          const y = bumpOp('stat');
          if (y) await y;
          return safeLstat(fsp, hotAbs);
        }
      );
      const currentHotFiles = {};
      for (let i = 0; i < hotRelCandidates.length; i += 1) {
        const hotSt = hotStats[i];
        if (hotSt && hotSt.isFile() && !hotSt.isSymbolicLink()) {
          currentHotFiles[hotRelCandidates[i]] = { size: hotSt.size, mtimeMs: hotSt.mtimeMs };
        }
      }

      const dirtyRelDirs = new Set();
      if (prevSnap && prevSnap.hotFiles) {
        const allHotKeys = new Set([
          ...Object.keys(prevSnap.hotFiles),
          ...Object.keys(currentHotFiles)
        ]);
        for (const hk of allHotKeys) {
          const p = prevSnap.hotFiles[hk];
          const c = currentHotFiles[hk];
          if (!p || !c || p.size !== c.size || p.mtimeMs !== c.mtimeMs) {
            const parentRel = path.posix.dirname(hk);
            dirtyRelDirs.add(parentRel === '' ? '.' : parentRel);
          }
        }
      }

      const isActiveSession = isSessionActiveForFingerprintCheck(
        cid,
        prevSnap,
        pbMeta,
        dirtyRelDirs,
        policy,
        options,
        convDbFiles
      );

      let queue = [{ relDir: '.', absDir: sessionBrainDir, knownStat: brainRootStat }];
      while (queue.length > 0) {
        const wave = queue;
        queue = [];
        const missingStatItems = wave.filter((item) => !item.knownStat);
        if (missingStatItems.length > 0) {
          const resolvedDirStats = await runBoundedAsyncPool(
            missingStatItems,
            statConcurrency,
            async (item) => {
              const y = bumpOp('stat');
              if (y) await y;
              return safeLstat(fsp, item.absDir);
            }
          );
          for (let i = 0; i < missingStatItems.length; i += 1) {
            missingStatItems[i].knownStat = resolvedDirStats[i];
          }
        }

        for (const item of wave) {
          const { relDir, absDir } = item;
          const dirStat = item.knownStat;
          if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
            continue;
          }

          const prevDirNode = prevSnap && prevSnap.dirs ? prevSnap.dirs[relDir] : null;
          if (
            prevDirNode &&
            Number(prevDirNode.mtimeMs) === Number(dirStat.mtimeMs) &&
            !dirtyRelDirs.has(relDir) &&
            Array.isArray(prevDirNode.childDirs) &&
            Array.isArray(prevDirNode.files)
          ) {
            let filesFingerprintMatched = true;
            const isTopLevelDir = relDir === '.';
            const dirRevalidateDue = isDirectoryDueForRevalidation(prevDirNode, policy, {
              ...baseOptions,
              ...options
            });
            const shouldVerifyFiles =
              isActiveSession || isAppendProneRelDir(relDir) || isTopLevelDir || dirRevalidateDue;
            if (shouldVerifyFiles && prevDirNode.files.length > 0) {
              await runBoundedAsyncPool(prevDirNode.files, statConcurrency, async (cachedFile) => {
                if (!filesFingerprintMatched) return;
                const fileAbs = path.join(absDir, cachedFile.name);
                const y = bumpOp('stat');
                if (y) await y;
                const fileSt = await safeLstat(fsp, fileAbs);
                if (
                  !fileSt ||
                  !fileSt.isFile() ||
                  fileSt.isSymbolicLink() ||
                  Number(fileSt.size) !== Number(cachedFile.size) ||
                  Number(fileSt.mtimeMs) !== Number(cachedFile.mtimeMs)
                ) {
                  filesFingerprintMatched = false;
                }
              });
            }
            if (filesFingerprintMatched) {
              reusedDirCount += 1;
              const reusedDirNode =
                shouldVerifyFiles && Number(prevDirNode.verifiedAtMs) !== Number(policy.nowMs)
                  ? { ...prevDirNode, verifiedAtMs: policy.nowMs }
                  : prevDirNode;
              if (reusedDirNode !== prevDirNode && prevSnap && prevSnap.dirs) {
                prevSnap.dirs[relDir] = reusedDirNode;
              }
              nextDirs[relDir] = reusedDirNode;
              for (const childName of reusedDirNode.childDirs) {
                const childRel = relDir === '.' ? childName : `${relDir}/${childName}`;
                const childAbs = path.join(absDir, childName);
                queue.push({ relDir: childRel, absDir: childAbs, knownStat: null });
              }
              continue;
            }
          }

          hadAnyReaddir = true;
          const yr = bumpOp('readdir');
          if (yr) await yr;
          let entries = [];
          try {
            entries = await fsp.readdir(absDir, { withFileTypes: true });
          } catch (err) {
            if (err && (err.code === 'ENOENT' || err.code === 'EACCES' || err.code === 'EPERM')) {
              continue;
            }
            throw err;
          }

          const validEntries = [];
          for (const dirent of entries) {
            const name = dirent.name;
            if (!name || name === '.' || name === '..') continue;
            if (typeof dirent.isSymbolicLink === 'function' && dirent.isSymbolicLink()) {
              continue;
            }
            validEntries.push({
              name,
              childAbs: path.join(absDir, name),
              childRel: relDir === '.' ? name : `${relDir}/${name}`
            });
          }

          const entryStats = await runBoundedAsyncPool(
            validEntries,
            statConcurrency,
            async (entry) => {
              const y = bumpOp('stat');
              if (y) await y;
              return safeLstat(fsp, entry.childAbs);
            }
          );

          const childDirs = [];
          const files = [];

          for (let i = 0; i < validEntries.length; i += 1) {
            const entry = validEntries[i];
            const st = entryStats[i];
            if (!st || st.isSymbolicLink()) continue;

            if (st.isDirectory()) {
              childDirs.push(entry.name);
              queue.push({ relDir: entry.childRel, absDir: entry.childAbs, knownStat: st });
            } else if (st.isFile()) {
              const cls = classifySessionFile(entry.childRel);
              files.push({
                name: entry.name,
                size: st.size,
                mtimeMs: st.mtimeMs,
                category: cls.category,
                tempKind: cls.tempKind
              });
            }
          }

          nextDirs[relDir] = {
            mtimeMs: dirStat.mtimeMs,
            verifiedAtMs: policy.nowMs,
            childDirs,
            files,
            fileFingerprint: computeDirFilesFingerprint(files)
          };
        }
      }

      const prevDirCount = prevSnap && prevSnap.dirs ? Object.keys(prevSnap.dirs).length : 0;
      const nextDirCount = Object.keys(nextDirs).length;
      const pbUnchanged = Boolean(
        prevSnap &&
        prevSnap.pbMeta &&
        Boolean(prevSnap.pbMeta.exists) === Boolean(pbMeta.exists) &&
        Number(prevSnap.pbMeta.size) === Number(pbMeta.size) &&
        Number(prevSnap.pbMeta.mtimeMs) === Number(pbMeta.mtimeMs)
      );
      const convDbUnchanged = Boolean(
        prevSnap &&
        areConvDbFilesEqual(prevSnap.convDbFiles, convDbFiles)
      );

      const fullCacheHit = Boolean(prevSnap && !hadAnyReaddir && pbUnchanged && convDbUnchanged && prevDirCount === nextDirCount);
      const partialCacheHit = Boolean(prevSnap && !fullCacheHit && reusedDirCount > 0);

      const hasTypedPrevTitle = Boolean(prevSnap && typeof prevSnap.titleSource === 'string' && prevSnap.titleSource);
      let sessionTitle = typeof prevSnap?.title === 'string' && prevSnap.title ? prevSnap.title : '';
      let sessionTitleSource = hasTypedPrevTitle ? prevSnap.titleSource : '';
      let sessionPromptSnippet = typeof prevSnap?.promptSnippet === 'string' ? prevSnap.promptSnippet : '';
      let sessionArchived = prevSnap?.archived === true;
      let sessionPinned = prevSnap?.pinned === true;
      let sessionAnnMtimeMs = Number(prevSnap?.annMtimeMs) || 0;
      let sessionAnnSize = Number(prevSnap?.annSize) || 0;

      const annPath = isValidConversationId(cid) ? path.join(resolvedAppDir, 'annotations', `${cid}.pbtxt`) : '';
      let annChanged = false;
      if (annPath) {
        const annSt = await safeLstat(fsp, annPath);
        const curAnnMtime = (annSt && annSt.isFile() && !annSt.isSymbolicLink()) ? (Number(annSt.mtimeMs) || 0) : 0;
        const curAnnSize = (annSt && annSt.isFile() && !annSt.isSymbolicLink()) ? (Number(annSt.size) || 0) : 0;
        if (curAnnMtime !== sessionAnnMtimeMs || curAnnSize !== sessionAnnSize) {
          annChanged = true;
        }
      }

      if (!fullCacheHit || annChanged || (!sessionTitle && !sessionPromptSnippet)) {
        const fastMeta = await extractSessionMetaFastAsync(
          sessionBrainDir,
          resolvedAppDir,
          cid,
          statConcurrency,
          nextDirs
        );
        sessionAnnMtimeMs = Number(fastMeta.annMtimeMs) || 0;
        sessionAnnSize = Number(fastMeta.annSize) || 0;
        if (fastMeta.title) {
          sessionTitle = fastMeta.title;
          sessionTitleSource = fastMeta.titleSource || 'meta';
        } else if (annChanged && sessionTitleSource === 'annotation') {
          sessionTitle = '';
          sessionTitleSource = '';
        }
        if (fastMeta.promptSnippet) {
          sessionPromptSnippet = fastMeta.promptSnippet;
        }
        if (fastMeta.archived !== null) {
          sessionArchived = fastMeta.archived;
        } else if (annChanged) {
          sessionArchived = false;
        }
        if (fastMeta.pinned !== null) {
          sessionPinned = fastMeta.pinned;
        } else if (annChanged) {
          sessionPinned = false;
        }
      }

      const nextSnapshot = {
        conversationId: cid,
        title: sessionTitle,
        titleSource: sessionTitleSource,
        promptSnippet: sessionPromptSnippet,
        archived: sessionArchived,
        pinned: sessionPinned,
        annMtimeMs: sessionAnnMtimeMs,
        annSize: sessionAnnSize,
        appDataDir: resolvedAppDir,
        pbMeta,
        convDbFiles,
        hotFiles: currentHotFiles,
        dirs: nextDirs,
        updatedAt: Date.now(),
        updatedAtMs: Date.now()
      };

      if (
        !fullCacheHit
        || annChanged
        || (sessionTitle && sessionTitle !== prevSnap?.title)
        || sessionArchived !== (prevSnap?.archived === true)
        || sessionPinned !== (prevSnap?.pinned === true)
      ) {
        sessionCacheMap.set(cacheKey, nextSnapshot);
        cacheDirty = true;
      }

      if (metrics) {
        metrics.totalSessions += 1;
        if (fullCacheHit) metrics.cacheHitSessions += 1;
        else if (partialCacheHit) metrics.partialCacheSessions += 1;
        else metrics.scannedSessions += 1;
      }

      const isReadOnlyExternal = isExternalT3CodeAppDataDir(
        resolvedAppDir,
        { ...baseOptions, ...options },
        options._externalT3DirSet || null,
        fsImpl
      );
      return aggregateSessionFromSnapshot(
        cid,
        resolvedAppDir,
        sessionBrainDir,
        pbPath,
        nextSnapshot,
        policy,
        { fromCache: fullCacheHit, partialCacheHit, readOnlyExternal: isReadOnlyExternal }
      );
    }

    const pbOnlyUnchanged = Boolean(
      prevSnap &&
      (!prevSnap.dirs || Object.keys(prevSnap.dirs).length === 0) &&
      prevSnap.pbMeta &&
      prevSnap.pbMeta.exists === pbMeta.exists &&
      Number(prevSnap.pbMeta.size) === Number(pbMeta.size) &&
      Number(prevSnap.pbMeta.mtimeMs) === Number(pbMeta.mtimeMs) &&
      areConvDbFilesEqual(prevSnap.convDbFiles, convDbFiles)
    );
    const nextSnapshot = {
      conversationId: cid,
      appDataDir: resolvedAppDir,
      pbMeta,
      convDbFiles,
      hotFiles: {},
      dirs: {},
      updatedAt: Date.now(),
      updatedAtMs: Date.now()
    };
    if (!pbOnlyUnchanged) {
      sessionCacheMap.set(cacheKey, nextSnapshot);
      cacheDirty = true;
    }
    if (metrics) {
      metrics.totalSessions += 1;
      if (pbOnlyUnchanged) metrics.cacheHitSessions += 1;
      else metrics.scannedSessions += 1;
    }
    const isReadOnlyExternalPbOnly = isExternalT3CodeAppDataDir(
      resolvedAppDir,
      { ...baseOptions, ...options },
      options._externalT3DirSet || null,
      fsImpl
    );
    return aggregateSessionFromSnapshot(
      cid,
      resolvedAppDir,
      sessionBrainDir,
      pbPath,
      nextSnapshot,
      policy,
      { fromCache: pbOnlyUnchanged, partialCacheHit: false, readOnlyExternal: isReadOnlyExternalPbOnly }
    );
  }

  async function scanSessionStorage(conversationId, options = {}) {
    const startMs = Date.now();
    await ensureCacheLoaded(options);
    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const policy = normalizeReclaimPolicy({ ...baseOptions, ...options });
    const metrics = {
      totalSessions: 0,
      cacheHitSessions: 0,
      partialCacheSessions: 0,
      scannedSessions: 0,
      readdirCount: 0,
      statCount: 0,
      elapsedMs: 0
    };

    const externalT3DirSet = buildExternalT3DirSet(dirs, { ...baseOptions, ...options }, fsImpl);
    let result = null;
    for (const appDir of dirs) {
      const stats = await scanSingleSessionInternal(
        conversationId,
        appDir,
        { ...options, _normalizedPolicy: policy, _externalT3DirSet: externalT3DirSet },
        metrics
      );
      if (stats) {
        result = result ? mergeSessionStats(result, stats) : stats;
      }
    }

    if (cacheDirty) {
      await scheduleCachePersist(options);
    }
    metrics.elapsedMs = Math.max(0, Date.now() - startMs);

    if (!result) {
      return {
        ok: false,
        errorCode: 'SESSION_NOT_FOUND',
        conversationId: String(conversationId || '').trim(),
        session: null,
        metrics
      };
    }

    const mergedOpts = { ...baseOptions, ...options };
    const primaryDir = dirs[0] || '';
    const pluginStorage = (mergedOpts.fullPluginStorage === true || mergedOpts.includeVault === true)
      ? await inspectPluginStorageAsync(
          { ...mergedOpts, includeVault: mergedOpts.includeVault === true },
          primaryDir,
          null,
          fsImpl
        )
      : (() => {
          const storageStateRoot = resolveStateRoot(mergedOpts, primaryDir);
          const { draftsHome, draftsInfo } = inspectComposerDraftsForStorageSync(mergedOpts, primaryDir, null);
          const bmOpts = resolvePluginBookmarksOptions(mergedOpts, primaryDir, fsImpl);
          const bmInfo = inspectSessionBookmarksStorage(bmOpts);
          const decorOpts = resolvePluginDecorationsOptions(mergedOpts, primaryDir, fsImpl);
          const decorInfo = inspectSidebarDecorationsStorage(decorOpts);
          const bmStateDir = path.dirname(bmInfo.filePath);
          const bmBytes = Number(bmInfo.bytes) || 0;
          const decorBytes = Number(decorInfo.bytes) || 0;
          const drBytes = Number(draftsInfo.bytes) || 0;
          return {
            stateDir: bmStateDir,
            storageStateRoot,
            draftsHome,
            totalBytes: drBytes + bmBytes + decorBytes,
            vaultBytes: 0,
            reclaimableBytes: (Number(draftsInfo.reclaimableBytes) || 0) + (Number(bmInfo.orphanBytes) || 0) + (Number(decorInfo.orphanBytes) || 0),
            drafts: draftsInfo,
            bookmarks: bmInfo,
            sidebarDecorations: decorInfo,
            files: []
          };
        })();
    const draftBySession = pluginStorage.drafts?.bySession || null;
    const draftByScope = pluginStorage.drafts?.byScope || null;
    const lowerCid = result.conversationId.toLowerCase();
    const lookupCaseInsensitive = (obj, exactKey, lowerKey) => {
      if (!obj || typeof obj !== 'object') return null;
      if (Object.hasOwn(obj, exactKey)) return obj[exactKey];
      if (Object.hasOwn(obj, lowerKey)) return obj[lowerKey];
      for (const k of Object.keys(obj)) {
        if (k.toLowerCase() === lowerKey) return obj[k];
      }
      return null;
    };
    const draftEntry = lookupCaseInsensitive(draftBySession, result.conversationId, lowerCid)
      || lookupCaseInsensitive(draftByScope, result.conversationId, lowerCid)
      || null;
    result.draftCount = Number(draftEntry?.count ?? (draftEntry ? 1 : 0)) || 0;
    result.draftBytes = Number(draftEntry?.bytes) || 0;
    result.draftTextBytes = Number(draftEntry?.textBytes) || 0;
    result.draftAttachmentCount = Number(draftEntry?.attachmentCount) || 0;
    result.draftAttachmentBytes = Number(draftEntry?.attachmentBytes) || 0;
    result.draftScopeKeys = Array.isArray(draftEntry?.scopeKeys)
      ? draftEntry.scopeKeys.slice()
      : (draftEntry?.scopeKey ? [draftEntry.scopeKey] : []);
    result.draftUpdatedAt = Number(draftEntry?.updatedAt) || 0;
    const normBmCid = normalizeBookmarkCascadeId(result.conversationId);
    const bmEntry = (normBmCid && pluginStorage.bookmarks?.bySession?.[normBmCid])
      || pluginStorage.bookmarks?.bySession?.[result.conversationId]
      || null;
    result.bookmarkCount = Number(bmEntry?.count) || 0;
    result.bookmarkBytes = Number(bmEntry?.bytes) || 0;
    const normDecorCid = normalizeDecorationCascadeId(result.conversationId);
    const decorEntry = (normDecorCid && pluginStorage.sidebarDecorations?.bySession?.[normDecorCid])
      || pluginStorage.sidebarDecorations?.bySession?.[result.conversationId]
      || null;
    result.decorationCount = Number(decorEntry?.count) || 0;
    result.decorationBytes = Number(decorEntry?.bytes) || 0;

    return {
      ok: true,
      conversationId: result.conversationId,
      session: result,
      pluginStorage,
      policy,
      metrics
    };
  }

  function collectRequiredConfiguredRoots(mergedOpts = {}) {
    const required = new Set();
    const addReq = (raw) => {
      if (typeof raw === 'string' && raw.trim()) {
        required.add(normalizeFsPathForCompare(path.resolve(raw.trim())));
      }
    };
    if (mergedOpts.appDataDir) addReq(mergedOpts.appDataDir);
    if (Array.isArray(mergedOpts.appDataDirs)) {
      for (const d of mergedOpts.appDataDirs) addReq(d);
    }
    if (Array.isArray(mergedOpts.extraDirs)) {
      for (const d of mergedOpts.extraDirs) addReq(d);
    }
    const envObj = mergedOpts.env || (mergedOpts.appDataDir || mergedOpts.appDataDirs ? {} : (process.env || {}));
    if (envObj.AG_DIR) addReq(envObj.AG_DIR);
    if (envObj.ANTIGRAVITY_APP_DATA_DIR) addReq(envObj.ANTIGRAVITY_APP_DATA_DIR);
    if (envObj.AG_CLI_DIR) addReq(envObj.AG_CLI_DIR);
    if (envObj.JETSKI_APP_DATA_DIR) addReq(envObj.JETSKI_APP_DATA_DIR);
    return required;
  }

  async function discoverActiveSessionsWithReliabilityAsync(dirs, discoveryOpts = {}) {
    const mergedDiscoveryOpts = { ...baseOptions, ...discoveryOpts };
    const activeIds = new Set();
    let readableRoots = 0;
    const errors = [];
    const requiredRootSet = collectRequiredConfiguredRoots(mergedDiscoveryOpts);
    const seenDirNorm = new Set();

    if (Array.isArray(mergedDiscoveryOpts.wslRoots)) {
      for (const wslRoot of mergedDiscoveryOpts.wslRoots) {
        if (typeof wslRoot !== 'string' || !wslRoot.trim()) continue;
        const resolvedWsl = path.resolve(wslRoot.trim());
        const wst = await safeLstat(fsp, resolvedWsl);
        if (!wst || wst.isSymbolicLink() || !wst.isDirectory()) {
          errors.push({ root: resolvedWsl, code: 'WSL_ROOT_UNAVAILABLE' });
        }
      }
    }
    if (Array.isArray(mergedDiscoveryOpts.wslHomes)) {
      for (const wslHome of mergedDiscoveryOpts.wslHomes) {
        if (typeof wslHome !== 'string' || !wslHome.trim()) continue;
        const resolvedHome = path.resolve(wslHome.trim());
        const hst = await safeLstat(fsp, resolvedHome);
        if (!hst || hst.isSymbolicLink() || !hst.isDirectory()) {
          errors.push({ root: resolvedHome, code: 'WSL_HOME_UNAVAILABLE' });
        }
      }
    }

    for (const appDir of dirs) {
      const resolvedApp = path.resolve(appDir);
      const normApp = normalizeFsPathForCompare(resolvedApp);
      seenDirNorm.add(normApp);
      const isRequiredRoot = requiredRootSet.has(normApp);
      const appLstat = await safeLstat(fsp, resolvedApp);
      let realApp = resolvedApp;
      let appStat = appLstat;
      if (appLstat && appLstat.isSymbolicLink()) {
        try {
          appStat = typeof fsp.stat === 'function' ? await fsp.stat(resolvedApp) : null;
          if (appStat && appStat.isDirectory() && typeof fsp.realpath === 'function') {
            realApp = await fsp.realpath(resolvedApp);
          }
        } catch {
          appStat = null;
        }
        if (!appStat || !appStat.isDirectory()) {
          errors.push({ root: resolvedApp, code: 'SYMLINK_APP_ROOT' });
          continue;
        }
      }
      const appExistsAsDir = Boolean(appStat && appStat.isDirectory());
      if (!appExistsAsDir) {
        if (isRequiredRoot) {
          errors.push({ root: resolvedApp, code: 'CONFIGURED_ROOT_UNAVAILABLE' });
        }
        continue;
      }

      const brainRoot = path.join(realApp, 'brain');
      const convRoot = path.join(realApp, 'conversations');
      let brainReadable = false;
      let convReadable = false;

      const brainLstat = await safeLstat(fsp, brainRoot);
      if (brainLstat && brainLstat.isSymbolicLink()) {
        errors.push({ root: brainRoot, code: 'SYMLINK_CHILD_ROOT' });
      } else {
        try {
          const brainEntries = await fsp.readdir(brainRoot, { withFileTypes: true });
          brainReadable = true;
          readableRoots += 1;
          for (const d of brainEntries) {
            if (!d || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
            if (d.isDirectory() && isRecognizedActiveSessionId(d.name)) activeIds.add(d.name);
          }
        } catch (err) {
          if (err && err.code !== 'ENOENT') {
            errors.push({ root: brainRoot, code: err.code || 'READDIR_ERROR' });
          }
        }
      }
      const convLstat = await safeLstat(fsp, convRoot);
      if (convLstat && convLstat.isSymbolicLink()) {
        errors.push({ root: convRoot, code: 'SYMLINK_CHILD_ROOT' });
      } else {
        try {
          const convEntries = await fsp.readdir(convRoot, { withFileTypes: true });
          convReadable = true;
          readableRoots += 1;
          for (const d of convEntries) {
            if (!d || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
            if (d.isFile()) {
              const cid = extractConversationIdFromConvFilename(d.name, true);
              if (cid) activeIds.add(cid);
            }
          }
        } catch (err) {
          if (err && err.code !== 'ENOENT') {
            errors.push({ root: convRoot, code: err.code || 'READDIR_ERROR' });
          }
        }
      }

      const cachedKeySuffix = process.platform === 'win32' ? resolvedApp.toLowerCase() : resolvedApp;
      const cachedBrain = sessionCacheMap.get(`__root_brain__::${cachedKeySuffix}`);
      const cachedConv = sessionCacheMap.get(`__root_conv__::${cachedKeySuffix}`);
      const hadKnownSessions = Boolean(
        (cachedBrain && Array.isArray(cachedBrain.ids) && cachedBrain.ids.length > 0)
        || (cachedConv && Array.isArray(cachedConv.ids) && cachedConv.ids.length > 0)
      );
      if (!brainReadable && !convReadable && (isRequiredRoot || hadKnownSessions)) {
        errors.push({ root: resolvedApp, code: 'BRAIN_AND_CONVERSATIONS_MISSING' });
      } else {
        if (!brainReadable && cachedBrain && Array.isArray(cachedBrain.ids) && cachedBrain.ids.length > 0) {
          errors.push({ root: brainRoot, code: 'KNOWN_BRAIN_DIR_MISSING' });
        }
        if (!convReadable && cachedConv && Array.isArray(cachedConv.ids) && cachedConv.ids.length > 0) {
          errors.push({ root: convRoot, code: 'KNOWN_CONVERSATIONS_DIR_MISSING' });
        }
      }
    }

    for (const reqNorm of requiredRootSet) {
      if (!seenDirNorm.has(reqNorm)) {
        errors.push({ root: reqNorm, code: 'CONFIGURED_ROOT_UNAVAILABLE' });
      }
    }

    if (
      activeIds.size === 0
      && (mergedDiscoveryOpts.hasPersistedBookmarks === true || mergedDiscoveryOpts.hasPersistedDecorations === true)
      && mergedDiscoveryOpts.allowZeroActiveSessions !== true
    ) {
      errors.push({ root: dirs[0] || '', code: 'ZERO_ACTIVE_SESSIONS_CIRCUIT_BREAKER' });
    }

    const reliable = readableRoots > 0 && errors.length === 0;
    return { activeIds, reliable, readableRoots, errors };
  }

  async function discoverAllActiveSessionIdsAsync(dirs, discoveryOpts = {}) {
    const res = await discoverActiveSessionsWithReliabilityAsync(dirs, discoveryOpts);
    return res.activeIds;
  }

  async function scanAllSessionsStorage(options = {}) {
    const startMs = Date.now();
    await ensureCacheLoaded(options);
    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const policy = normalizeReclaimPolicy({ ...baseOptions, ...options });
    const metrics = {
      totalSessions: 0,
      cacheHitSessions: 0,
      partialCacheSessions: 0,
      scannedSessions: 0,
      readdirCount: 0,
      statCount: 0,
      elapsedMs: 0
    };

    const discoveredPairs = [];
    const seenKeys = new Set();

    const filterIds = Array.isArray(options.conversationIds) && options.conversationIds.length > 0
      ? options.conversationIds.map((x) => String(x || '').trim()).filter(isValidConversationId)
      : null;

    for (const appDir of dirs) {
      const resolvedApp = path.resolve(appDir);
      if (filterIds) {
        for (const cid of filterIds) {
          const key = buildSessionCacheKey(resolvedApp, cid);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            discoveredPairs.push({ appDataDir: resolvedApp, conversationId: cid });
          }
        }
        continue;
      }

      const brainRoot = path.join(resolvedApp, 'brain');
      const convRoot = path.join(resolvedApp, 'conversations');

      const brainRootStat = await safeLstat(fsp, brainRoot);
      const brainMetaKey = `__root_brain__::${process.platform === 'win32' ? resolvedApp.toLowerCase() : resolvedApp}`;
      if (brainRootStat && brainRootStat.isDirectory() && !brainRootStat.isSymbolicLink()) {
        const cachedRoot = !options.forceRefresh ? sessionCacheMap.get(brainMetaKey) : null;
        if (cachedRoot && Number(cachedRoot.mtimeMs) === Number(brainRootStat.mtimeMs) && Array.isArray(cachedRoot.ids)) {
          for (const cid of cachedRoot.ids) {
            const key = buildSessionCacheKey(resolvedApp, cid);
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              discoveredPairs.push({ appDataDir: resolvedApp, conversationId: cid });
            }
          }
        } else {
          metrics.readdirCount += 1;
          const entries = await fsp.readdir(brainRoot, { withFileTypes: true }).catch(() => []);
          const ids = [];
          for (const d of entries) {
            if (!d || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
            if (d.isDirectory() && isValidConversationId(d.name)) {
              ids.push(d.name);
              const key = buildSessionCacheKey(resolvedApp, d.name);
              if (!seenKeys.has(key)) {
                seenKeys.add(key);
                discoveredPairs.push({ appDataDir: resolvedApp, conversationId: d.name });
              }
            }
          }
          sessionCacheMap.set(brainMetaKey, {
            conversationId: '__root_brain__',
            mtimeMs: brainRootStat.mtimeMs,
            ids
          });
          cacheDirty = true;
        }
      } else if (sessionCacheMap.delete(brainMetaKey)) {
        cacheDirty = true;
      }

      const convRootStat = await safeLstat(fsp, convRoot);
      const convMetaKey = `__root_conv__::${process.platform === 'win32' ? resolvedApp.toLowerCase() : resolvedApp}`;
      if (convRootStat && convRootStat.isDirectory() && !convRootStat.isSymbolicLink()) {
        const cachedConv = !options.forceRefresh ? sessionCacheMap.get(convMetaKey) : null;
        if (cachedConv && Number(cachedConv.mtimeMs) === Number(convRootStat.mtimeMs) && Array.isArray(cachedConv.ids)) {
          for (const cid of cachedConv.ids) {
            const key = buildSessionCacheKey(resolvedApp, cid);
            if (!seenKeys.has(key)) {
              seenKeys.add(key);
              discoveredPairs.push({ appDataDir: resolvedApp, conversationId: cid });
            }
          }
        } else {
          metrics.readdirCount += 1;
          const entries = await fsp.readdir(convRoot, { withFileTypes: true }).catch(() => []);
          const ids = [];
          const seenConvIds = new Set();
          for (const d of entries) {
            if (!d || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
            if (d.isFile()) {
              const cid = extractConversationIdFromConvFilename(d.name);
              if (cid && !seenConvIds.has(cid)) {
                seenConvIds.add(cid);
                ids.push(cid);
                const key = buildSessionCacheKey(resolvedApp, cid);
                if (!seenKeys.has(key)) {
                  seenKeys.add(key);
                  discoveredPairs.push({ appDataDir: resolvedApp, conversationId: cid });
                }
              }
            }
          }
          sessionCacheMap.set(convMetaKey, {
            conversationId: '__root_conv__',
            mtimeMs: convRootStat.mtimeMs,
            ids
          });
          cacheDirty = true;
        }
      } else if (sessionCacheMap.delete(convMetaKey)) {
        cacheDirty = true;
      }
    }

    const sessions = [];
    const sessionById = {};
    const totals = createEmptyCategoryBreakdown();
    const liveSessionCacheKeys = new Set();
    const scanConcurrency = normalizeScanConcurrency(
      options.scanConcurrency !== undefined ? options.scanConcurrency : options.concurrency,
      baseScanConcurrency
    );
    const externalT3DirSet = buildExternalT3DirSet(dirs, { ...baseOptions, ...options }, fsImpl);
    const scanOptions = { ...options, _normalizedPolicy: policy, _externalT3DirSet: externalT3DirSet };

    const scanResults = await runBoundedAsyncPool(
      discoveredPairs,
      scanConcurrency,
      (pair) =>
        scanSingleSessionInternal(pair.conversationId, pair.appDataDir, scanOptions, metrics),
      { yieldEvery: 8 }
    );

    for (let i = 0; i < discoveredPairs.length; i += 1) {
      const pair = discoveredPairs[i];
      const item = scanResults[i];
      if (item) {
        liveSessionCacheKeys.add(buildSessionCacheKey(pair.appDataDir, pair.conversationId));
        if (sessionById[item.conversationId]) {
          mergeSessionStats(sessionById[item.conversationId], item);
        } else {
          sessionById[item.conversationId] = item;
          sessions.push(item);
        }
      }
    }

    for (const sess of sessions) {
      totals.totalBytes += sess.totalBytes;
      totals.transcriptBytes += sess.transcriptBytes;
      totals.mediaBytes += sess.mediaBytes;
      totals.tempSystemBytes += sess.tempSystemBytes;
      totals.artifactOtherBytes += sess.artifactOtherBytes;
      totals.reclaimableBytes += sess.reclaimableBytes;
      totals.reclaimableFileCount += sess.reclaimableFileCount;
      totals.fileCount += sess.fileCount;
    }

    if (!filterIds) {
      const scannedAppDirPrefixes = dirs.map((d) => `${normalizeFsPathForCompare(d)}::`);
      for (const cacheKey of Array.from(sessionCacheMap.keys())) {
        if (cacheKey.startsWith('__root_brain__::') || cacheKey.startsWith('__root_conv__::')) {
          continue;
        }
        const belongsToScannedApp = scannedAppDirPrefixes.some((prefix) => cacheKey.startsWith(prefix));
        if (belongsToScannedApp && !liveSessionCacheKeys.has(cacheKey)) {
          if (sessionCacheMap.delete(cacheKey)) {
            cacheDirty = true;
          }
        }
      }
    }

    sessions.sort((a, b) => (b.totalBytes - a.totalBytes) || (b.updatedAtMs - a.updatedAtMs) || a.conversationId.localeCompare(b.conversationId));

    const mergedScanOpts = { ...baseOptions, ...options };
    const preBmOpts = resolvePluginBookmarksOptions(mergedScanOpts, dirs[0] || '', fsImpl);
    const preBmRead = readSessionBookmarksStoreSync(preBmOpts);
    const hasPersistedBookmarks = Boolean(preBmRead.readOk && Array.isArray(preBmRead.store?.bookmarks) && preBmRead.store.bookmarks.length > 0);
    const preDecorOpts = resolvePluginDecorationsOptions(mergedScanOpts, dirs[0] || '', fsImpl);
    const preDecorRead = readSidebarDecorationsStoreSync(preDecorOpts);
    const hasPersistedDecorations = Boolean(
      preDecorRead.readOk
      && preDecorRead.store?.scopes
      && Object.values(preDecorRead.store.scopes).some((sc) => sc && sc.entries && Object.keys(sc.entries).length > 0)
    );
    let activeSessionIds = null;
    let orphanDetectionUnavailable = false;
    const hasExtraWslOrRequiredRoots = Boolean(
      (Array.isArray(mergedScanOpts.wslRoots) && mergedScanOpts.wslRoots.length > 0)
      || (Array.isArray(mergedScanOpts.wslHomes) && mergedScanOpts.wslHomes.length > 0)
    );
    if (!filterIds && sessions.length > 0 && !hasExtraWslOrRequiredRoots && dirs.length <= 2 && typeof mergedScanOpts.discoverActiveSessionsAsync !== 'function') {
      let allConfiguredHealthy = true;
      for (const appDir of dirs) {
        const st = await safeLstat(fsp, path.resolve(appDir));
        if (!st || !st.isDirectory() || st.isSymbolicLink()) {
          allConfiguredHealthy = false;
          break;
        }
      }
      if (allConfiguredHealthy) {
        activeSessionIds = new Set(sessions.map((s) => s.conversationId).filter(isRecognizedActiveSessionId));
      } else {
        const postDiscovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
          ...mergedScanOpts,
          hasPersistedBookmarks,
          hasPersistedDecorations
        });
        if (postDiscovery.reliable) {
          activeSessionIds = new Set([...sessions.map((s) => s.conversationId), ...postDiscovery.activeIds]);
        } else {
          orphanDetectionUnavailable = true;
        }
      }
    } else {
      const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
        ...mergedScanOpts,
        hasPersistedBookmarks,
        hasPersistedDecorations
      });
      if (discovery.reliable) {
        activeSessionIds = !filterIds && sessions.length > 0
          ? new Set([...sessions.map((s) => s.conversationId), ...discovery.activeIds])
          : discovery.activeIds;
      } else {
        orphanDetectionUnavailable = true;
      }
    }
    const pluginStorage = await inspectPluginStorageAsync(
      { ...mergedScanOpts, preloadedBookmarksRead: preBmRead, includePluginStatsRetention: mergedScanOpts.includePluginStatsRetention !== false },
      dirs[0] || '',
      activeSessionIds,
      fsImpl
    );
    if (orphanDetectionUnavailable) {
      if (pluginStorage.drafts) {
        pluginStorage.drafts.orphanDetectionUnavailable = true;
      }
      if (pluginStorage.bookmarks) {
        pluginStorage.bookmarks.orphanDetectionUnavailable = true;
      }
      if (pluginStorage.sidebarDecorations) {
        pluginStorage.sidebarDecorations.orphanDetectionUnavailable = true;
      }
      if (pluginStorage.statuses) {
        pluginStorage.statuses.orphanDetectionUnavailable = true;
      }
    }
    const draftsBySession = pluginStorage.drafts?.bySession || {};
    const draftsBySessionLower = new Map();
    for (const [k, v] of Object.entries(draftsBySession)) {
      draftsBySessionLower.set(k.toLowerCase(), v);
    }
    const bmBySession = pluginStorage.bookmarks?.bySession || {};
    const decorBySession = pluginStorage.sidebarDecorations?.bySession || {};
    let summariesIdxMap = null;
    let hasSummariesSource = Boolean(options.summariesDbPath);
    if (!hasSummariesSource) {
      for (const d of dirs) {
        const dbSt = await safeLstat(fsp, path.join(d, 'conversation_summaries.db'));
        if (dbSt && !dbSt.isSymbolicLink()) {
          hasSummariesSource = true;
          break;
        }
        const annSt = await safeLstat(fsp, path.join(d, 'annotations'));
        if (annSt && !annSt.isSymbolicLink()) {
          hasSummariesSource = true;
          break;
        }
      }
    }
    if (hasSummariesSource) {
      try {
        const collectorMod = require('./meter-collector');
        if (collectorMod && typeof collectorMod.loadConversationSummariesIndex === 'function') {
          summariesIdxMap = fsImpl === fs
            ? collectorMod.loadConversationSummariesIndex(dirs)
            : collectorMod.loadConversationSummariesIndex(dirs, { fs: fsImpl });
        }
      } catch { }
    }
    const nativeArchivedSet = new Set();
    if (Array.isArray(options.nativeArchivedIds)) {
      for (const id of options.nativeArchivedIds) {
        const s = String(id || '').trim().toLowerCase();
        if (s) nativeArchivedSet.add(s);
      }
    } else if (options.nativeArchivedIds instanceof Set) {
      for (const id of options.nativeArchivedIds) {
        const s = String(id || '').trim().toLowerCase();
        if (s) nativeArchivedSet.add(s);
      }
    }
    const quarantinedLowerSet = new Set();
    const normalizedQuarantinedIds = [];
    if (Array.isArray(options.quarantinedSessionIds)) {
      for (const id of options.quarantinedSessionIds) {
        const clean = String(id || '').trim();
        const s = clean.toLowerCase();
        if (s && !quarantinedLowerSet.has(s)) {
          quarantinedLowerSet.add(s);
          normalizedQuarantinedIds.push(clean);
        }
      }
    } else if (options.quarantinedSessionIds instanceof Set) {
      for (const id of options.quarantinedSessionIds) {
        const clean = String(id || '').trim();
        const s = clean.toLowerCase();
        if (s && !quarantinedLowerSet.has(s)) {
          quarantinedLowerSet.add(s);
          normalizedQuarantinedIds.push(clean);
        }
      }
    }
    const draftsPreviewBySessionLower = new Map();
    const hasAnyDrafts = Number(pluginStorage.drafts?.totalCount || 0) > 0;
    if (hasAnyDrafts) {
      try {
        const draftsBackend = loadDraftsStorageBackendSafe(mergedScanOpts);
        const dHome = resolvePluginDraftsHome(mergedScanOpts, dirs[0] || '');
        if (draftsBackend && typeof draftsBackend.loadComposerDraftsStore === 'function' && dHome) {
          const dStore = draftsBackend.loadComposerDraftsStore(dHome, mergedScanOpts.nowMs);
          const entries = dStore && dStore.entries && typeof dStore.entries === 'object' ? dStore.entries : {};
          for (const [scopeKey, entry] of Object.entries(entries)) {
            if (!entry || typeof entry !== 'object') continue;
            const textPreview = String(entry.text || entry.preview || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            if (textPreview) {
              draftsPreviewBySessionLower.set(String(scopeKey || '').trim().toLowerCase(), textPreview);
            }
          }
        }
      } catch { }
    }
    const bookmarksPreviewBySessionLower = new Map();
    if (preBmRead.readOk && Array.isArray(preBmRead.store?.bookmarks)) {
      for (const bm of preBmRead.store.bookmarks) {
        if (!bm || typeof bm !== 'object') continue;
        const cidKey = normalizeBookmarkCascadeId(bm.cascadeId || '') || String(bm.cascadeId || '').trim().toLowerCase();
        if (!cidKey) continue;
        if (!bookmarksPreviewBySessionLower.has(cidKey)) bookmarksPreviewBySessionLower.set(cidKey, []);
        const arr = bookmarksPreviewBySessionLower.get(cidKey);
        if (arr.length < 5) {
          const snippet = String(bm.snippet || bm.text || bm.preview || bm.title || '').replace(/\s+/g, ' ').trim().slice(0, 100);
          arr.push({
            id: String(bm.id || ''),
            snippet,
            createdAt: Number(bm.createdAt || bm.updatedAt || 0)
          });
        }
      }
    }
    const visibleSessions = [];
    let archivedCount = 0;
    let reclaimableSessionCount = 0;
    const omitCandidates = options.includeCandidates === false;
    for (let sIdx = 0; sIdx < sessions.length; sIdx += 1) {
      const sess = sessions[sIdx];
      const cidLower = String(sess.conversationId || '').trim().toLowerCase();
      if (quarantinedLowerSet.has(cidLower)) {
        delete sessionById[sess.conversationId];
        totals.totalBytes = Math.max(0, totals.totalBytes - (Number(sess.totalBytes) || 0));
        totals.transcriptBytes = Math.max(0, totals.transcriptBytes - (Number(sess.transcriptBytes) || 0));
        totals.mediaBytes = Math.max(0, totals.mediaBytes - (Number(sess.mediaBytes) || 0));
        totals.tempSystemBytes = Math.max(0, totals.tempSystemBytes - (Number(sess.tempSystemBytes) || 0));
        totals.artifactOtherBytes = Math.max(0, totals.artifactOtherBytes - (Number(sess.artifactOtherBytes) || 0));
        totals.reclaimableBytes = Math.max(0, totals.reclaimableBytes - (Number(sess.reclaimableBytes) || 0));
        totals.reclaimableFileCount = Math.max(0, totals.reclaimableFileCount - (Number(sess.reclaimableFileCount) || 0));
        totals.fileCount = Math.max(0, totals.fileCount - (Number(sess.fileCount) || 0));
        continue;
      }
      const dbMeta = summariesIdxMap instanceof Map ? summariesIdxMap.get(cidLower) : null;
      let annMeta = null;
      if (sess.appDataDir && isValidConversationId(sess.conversationId)) {
        annMeta = await readAnnotationPbtxtMetaCachedAsync(path.join(sess.appDataDir, 'annotations', `${sess.conversationId}.pbtxt`));
      }
      if (annMeta && annMeta.title) {
        sess.title = annMeta.title;
        sess.titleSource = 'annotation';
      } else if (dbMeta && dbMeta.title && sess.titleSource !== 'annotation') {
        sess.title = dbMeta.title;
        sess.titleSource = 'summary';
      }
      if (!sess.promptSnippet && dbMeta && dbMeta.preview) {
        sess.promptSnippet = String(dbMeta.preview).slice(0, 100);
      }
      if (!sess.title && sess.promptSnippet) {
        sess.title = sess.promptSnippet;
        sess.titleSource = 'fallback_prompt';
      }
      if (dbMeta) {
        if (dbMeta.workspaceTag) {
          sess.workspaceLabel = dbMeta.workspaceTag;
        } else if (String(dbMeta.projectId || '').trim().toLowerCase() === 'outside-of-project') {
          sess.workspaceLabel = '';
        }
      }
      if (dbMeta && dbMeta.isSubagent) {
        sess.isSubagent = true;
      }
      if (dbMeta && Number(dbMeta.lastModifiedMs) > Number(sess.updatedAtMs || 0)) {
        sess.updatedAtMs = Number(dbMeta.lastModifiedMs);
      }
      let resolvedArchived = false;
      if (nativeArchivedSet.has(cidLower)) {
        resolvedArchived = true;
      } else if (options.nativeArchivedAuthoritative === true) {
        resolvedArchived = false;
      } else if (annMeta && annMeta.archived !== null) {
        resolvedArchived = annMeta.archived;
      } else if (dbMeta && typeof dbMeta.archived === 'boolean') {
        resolvedArchived = dbMeta.archived === true && !dbMeta.isSubagent;
      } else {
        resolvedArchived = sess.archived === true;
      }
      sess.archived = resolvedArchived;
      if (annMeta && annMeta.pinned !== null) {
        sess.pinned = annMeta.pinned;
      }
      if (sess.archived) archivedCount += 1;
      if (Number(sess.reclaimableBytes) > 0) reclaimableSessionCount += 1;
      const draftEntry = draftsBySession[sess.conversationId]
        || draftsBySessionLower.get(cidLower)
        || null;
      sess.draftCount = Number(draftEntry?.count) || 0;
      sess.draftBytes = Number(draftEntry?.bytes) || 0;
      sess.draftTextBytes = Number(draftEntry?.textBytes) || 0;
      sess.draftAttachmentCount = Number(draftEntry?.attachmentCount) || 0;
      sess.draftAttachmentBytes = Number(draftEntry?.attachmentBytes) || 0;
      sess.draftScopeKeys = Array.isArray(draftEntry?.scopeKeys) ? draftEntry.scopeKeys.slice() : [];
      sess.draftUpdatedAt = Number(draftEntry?.updatedAt) || 0;
      sess.draftPreview = draftsPreviewBySessionLower.get(cidLower)
        || (sess.draftScopeKeys.length > 0 ? (draftsPreviewBySessionLower.get(String(sess.draftScopeKeys[0] || '').toLowerCase()) || '') : '');
      const normBmCid = normalizeBookmarkCascadeId(sess.conversationId);
      const bmEntry = (normBmCid && bmBySession[normBmCid]) || bmBySession[sess.conversationId];
      sess.bookmarkCount = Number(bmEntry?.count) || 0;
      sess.bookmarkBytes = Number(bmEntry?.bytes) || 0;
      const normDecorCid = normalizeDecorationCascadeId(sess.conversationId);
      const decorEntry = (normDecorCid && decorBySession[normDecorCid]) || decorBySession[sess.conversationId];
      sess.decorationCount = Number(decorEntry?.count) || 0;
      sess.decorationBytes = Number(decorEntry?.bytes) || 0;
      sess.bookmarksPreview = bookmarksPreviewBySessionLower.get(normBmCid || cidLower) || [];
      if (omitCandidates) {
        delete sess.reclaimCandidates;
      }
      visibleSessions.push(sess);
      if ((sIdx + 1) % 64 === 0) {
        await yieldEventLoop();
      }
    }

    if (cacheDirty) {
      await scheduleCachePersist(options);
    }

    metrics.elapsedMs = Math.max(0, Date.now() - startMs);
    const totalsPayload = {
      ...totals,
      protectedBytes: totals.transcriptBytes,
      sessionCount: visibleSessions.length,
      archivedCount,
      reclaimableSessionCount
    };
    const healthReport = buildStorageHealthReport(
      { totals: totalsPayload, sessions: visibleSessions, policy },
      options
    );
    return {
      ok: true,
      totals: totalsPayload,
      sessions: visibleSessions,
      sessionById,
      quarantinedSessionIds: normalizedQuarantinedIds,
      pluginStorage,
      policy,
      healthReport,
      cachePath: loadedCachePath,
      metrics
    };
  }

  async function pruneEmptyTempSubdirs(sessionBrainDir, deletedRelPaths) {
    const candidateDirs = new Set();
    for (const rel of deletedRelPaths) {
      const posix = toPosixRelPath(rel);
      let dir = path.posix.dirname(posix);
      while (dir && dir !== '.' && isPrunableTempSubdir(dir)) {
        candidateDirs.add(dir);
        dir = path.posix.dirname(dir);
      }
    }
    const sorted = Array.from(candidateDirs).sort((a, b) => {
      const depthDiff = b.split('/').length - a.split('/').length;
      return depthDiff !== 0 ? depthDiff : b.length - a.length;
    });
    for (const relDir of sorted) {
      const absDir = path.join(sessionBrainDir, ...relDir.split('/'));
      if (!isSubPathSafe(sessionBrainDir, absDir)) continue;
      try {
        const dirStat = await safeLstat(fsp, absDir);
        if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) continue;
        const items = await fsp.readdir(absDir);
        if (items.length === 0) {
          await fsp.rmdir(absDir);
        }
      } catch { }
    }
  }

  async function rollbackUnpublishedReclaimDetailed(entries, blobsDir, options) {
    const failures = [];
    const unrecoveredEntries = [];
    for (const entry of entries) {
      try {
        const target = entry.originalPath;
        const root = path.resolve(entry.appDataDir, 'brain');
        const blob = path.join(blobsDir, entry.blobFile);
        const check = { requireRootExist: true, expectFile: true };
        const limit = resolveGunzipMaxOutputLength(entry.size, options);
        if (!limit?.ok || !(await verifyPathChainNoSymlink(fsp, blobsDir, blob, check)).ok) {
          throw new Error('Unsafe reclaim backup');
        }
        const buf = await gunzipAsync(await fsp.readFile(blob), { maxOutputLength: limit.maxOutputLength });
        if (buf.length !== entry.size || sha256Buffer(buf) !== entry.sha256) {
          throw new Error('Reclaim backup checksum mismatch');
        }
        if (!(await verifyPathChainNoSymlink(fsp, root, target, check)).ok) {
          throw new Error('Unsafe reclaim target');
        }
        const tmp = path.join(path.dirname(target), '.rollback-' + crypto.randomBytes(12).toString('hex'));
        const handle = await fsp.open(tmp, 'wx', 0o600);
        try {
          try {
            await handle.writeFile(buf);
            const mtime = new Date(entry.mtimeMs);
            await handle.utimes(mtime, mtime);
          } finally {
            await handle.close();
          }
          if (!(await verifyPathChainNoSymlink(fsp, root, target, check)).ok) {
            throw new Error('Unsafe reclaim target');
          }
          try {
            await fsp.link(tmp, target);
          } catch (err) {
            if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(err.code)) throw err;
            await fsp.copyFile(tmp, target, fs.constants.COPYFILE_EXCL);
          }
        } finally {
          await fsp.unlink(tmp).catch(() => {});
        }
      } catch (err) {
        failures.push(err);
        unrecoveredEntries.push(entry);
      }
    }
    return { failures, unrecoveredEntries };
  }

  async function rollbackUnpublishedReclaim(entries, blobsDir, options) {
    const { failures } = await rollbackUnpublishedReclaimDetailed(entries, blobsDir, options);
    return failures;
  }

  async function backupDraftSnapshotsToVaultAsync(payload, blobsDir, meta = {}, options = {}) {
    const rawBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    const expectedHash = sha256Buffer(rawBuf);
    const expectedSize = rawBuf.length;
    const verifyLimit = resolveGunzipMaxOutputLength(expectedSize, { ...baseOptions, ...options });
    if (!verifyLimit || !verifyLimit.ok) {
      throw new Error('草稿保险箱备份体积超出安全解压上限，已中止清理以保护原数据');
    }

    const blobFileName = DRAFT_BACKUP_BLOB_FILENAME;
    const blobAbsPath = path.join(blobsDir, blobFileName);
    const vaultRootForCheck = meta.vaultRoot ? path.resolve(String(meta.vaultRoot)) : path.dirname(path.dirname(blobsDir));
    if (!isSubPathSafe(vaultRootForCheck, blobAbsPath)) {
      throw new Error('草稿保险箱备份路径越界，已中止清理以保护原数据');
    }
    const preChain = await verifyPathChainNoSymlink(fsp, vaultRootForCheck, blobAbsPath, {
      requireRootExist: false,
      expectFile: true
    });
    if (!preChain.ok) {
      throw new Error('草稿保险箱目录安全校验未通过，已中止清理以保护原数据');
    }

    await fsp.mkdir(path.dirname(blobsDir), { recursive: true, mode: 0o700 });
    await fsp.mkdir(blobsDir, { recursive: true, mode: 0o700 });
    const postChain = await verifyPathChainNoSymlink(fsp, vaultRootForCheck, blobAbsPath, {
      requireRootExist: true,
      expectFile: true
    });
    if (!postChain.ok) {
      throw new Error('草稿保险箱落盘前安全校验未通过，已中止清理以保护原数据');
    }

    const compressed = await gzipAsync(rawBuf);
    await fsp.writeFile(blobAbsPath, compressed, { mode: 0o600 });

    const verifyCompressed = await fsp.readFile(blobAbsPath);
    const verifyUncompressed = await gunzipAsync(verifyCompressed, {
      maxOutputLength: verifyLimit.maxOutputLength
    });
    if (verifyUncompressed.length !== expectedSize || sha256Buffer(verifyUncompressed) !== expectedHash) {
      throw new Error('草稿保险箱备份哈希校验不一致，已中止清理以保护原数据');
    }

    return {
      draftsHome: path.resolve(String(meta.draftsHome || '')),
      storeFile: path.resolve(String(meta.storeFile || '')),
      blobFile: blobFileName,
      existed: true,
      size: expectedSize,
      sha256: expectedHash,
      mode: String(meta.mode || 'sessions'),
      removedCount: Number(meta.removedCount) || 0,
      removedAttachmentCount: Number(meta.removedAttachmentCount) || 0,
      removedScopeKeys: Array.isArray(meta.removedScopeKeys) ? meta.removedScopeKeys : []
    };
  }

  async function reclaimComposerDrafts(options = {}) {
    if (!options || options.confirmed !== true) {
      return {
        ok: false,
        errorCode: 'CONFIRMATION_REQUIRED',
        error: '执行输入框草稿清理必须显式确认 (confirmed === true)',
        txId: null,
        removedCount: 0,
        removedAttachmentCount: 0,
        removedScopeKeys: [],
        reclaimedBytes: 0,
        draftsChanged: false,
        vaultBackedUp: false
      };
    }

    const mergedOpts = { ...baseOptions, ...options };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const draftsHome = resolvePluginDraftsHome(mergedOpts, primaryAppDir);
    const draftsBackend = loadDraftsStorageBackendSafe(mergedOpts);
    if (!draftsBackend || typeof draftsBackend.deleteComposerDraftScopesLocked !== 'function') {
      return {
        ok: false,
        errorCode: 'DRAFTS_BACKEND_UNAVAILABLE',
        error: '输入框草稿存储后端不可用',
        txId: null,
        removedCount: 0,
        removedAttachmentCount: 0,
        removedScopeKeys: [],
        reclaimedBytes: 0,
        draftsChanged: false,
        vaultBackedUp: false
      };
    }

    const rawModeInput = (options.mode === undefined || options.mode === null || options.mode === '')
      ? 'sessions'
      : String(options.mode).trim().toLowerCase();
    const mode = rawModeInput === 'current' ? 'sessions' : rawModeInput;
    if (mode !== 'all' && mode !== 'orphans' && mode !== 'scopes' && mode !== 'sessions') {
      return {
        ok: false,
        action: 'reclaimComposerDrafts',
        mode: rawModeInput,
        errorCode: 'INVALID_RECLAIM_MODE',
        error: `不支持的草稿清理模式: ${rawModeInput}`,
        txId: null,
        removedCount: 0,
        removedAttachmentCount: 0,
        removedScopeKeys: [],
        reclaimedBytes: 0,
        draftsChanged: false,
        vaultBackedUp: false
      };
    }

    const vaultLock = options._vaultLockAlreadyHeld === true
      ? { acquired: true, release: async () => { } }
      : await acquireVaultOperationLock(
          fsp,
          vaultRoot,
          { op: 'reclaim', txId: null },
          { ...mergedOpts, createVaultDir: true }
        );
    if (!vaultLock.acquired) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          action: 'reclaimComposerDrafts',
          mode,
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || '保险箱路径安全校验未通过',
          txId: null,
          removedCount: 0,
          removedAttachmentCount: 0,
          removedScopeKeys: [],
          reclaimedBytes: 0,
          draftsChanged: false,
          vaultBackedUp: false
        };
      }
      const isRestoreBusy = vaultLock.holderOp === 'restore';
      return {
        ok: false,
        errorCode: isRestoreBusy ? 'VAULT_OPERATION_IN_PROGRESS' : 'RECLAIM_IN_PROGRESS',
        error: isRestoreBusy
          ? '当前回收站正在执行还原操作，请稍候重试清理'
          : '当前已有存储清理任务正在执行，请稍候重试',
        activeOperation: vaultLock.holderOp || 'reclaim',
        txId: null,
        removedCount: 0,
        removedAttachmentCount: 0,
        removedScopeKeys: [],
        reclaimedBytes: 0,
        draftsChanged: false,
        vaultBackedUp: false
      };
    }

    try {
      let cachedDiscovery = null;
      const getDiscoveryAsync = async () => {
        if (!cachedDiscovery) {
          cachedDiscovery = await discoverActiveSessionsWithReliabilityAsync(dirs, mergedOpts);
        }
        return cachedDiscovery;
      };
      const buildPluginStorageResultAsync = async () => {
        const disc = await getDiscoveryAsync();
        const ps = inspectPluginStorageSync(mergedOpts, primaryAppDir, disc.reliable ? disc.activeIds : null, fsImpl);
        if (!disc.reliable) {
          if (ps.drafts) ps.drafts.orphanDetectionUnavailable = true;
          if (ps.bookmarks) ps.bookmarks.orphanDetectionUnavailable = true;
          if (ps.sidebarDecorations) ps.sidebarDecorations.orphanDetectionUnavailable = true;
        }
        return ps;
      };

      let activeSessionIds = null;
      if (mode === 'orphans') {
        const discovery = await getDiscoveryAsync();
        if (!discovery.reliable) {
          return {
            ok: false,
            action: 'reclaimComposerDrafts',
            mode,
            errorCode: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
            error: '无法可靠枚举受管会话目录，已拒绝清理孤儿草稿以防误删有效草稿',
            txId: null,
            removedCount: 0,
            removedAttachmentCount: 0,
            removedScopeKeys: [],
            reclaimedBytes: 0,
            draftsChanged: false,
            vaultBackedUp: false
          };
        }
        activeSessionIds = discovery.activeIds;
      }

      const protectedScopeKeys = [];
      if (Array.isArray(options.protectedScopeKeys)) {
        for (const k of options.protectedScopeKeys) {
          if (typeof k === 'string' && k.trim()) protectedScopeKeys.push(k.trim());
        }
      }
      if (typeof options.activeConversationId === 'string' && options.activeConversationId.trim()) {
        protectedScopeKeys.push(options.activeConversationId.trim());
      }

      const maxRestoreBytes = resolveMaxRestoreBlobBytes(mergedOpts);
      const snapshotLimitBytes = options.skipVault === true
        ? 0
        : (Number.isFinite(Number(options.vaultBackupMaxBytes))
          ? Math.max(0, Number(options.vaultBackupMaxBytes))
          : DEFAULT_DRAFT_VAULT_BACKUP_MAX_BYTES);

      const commonTargetArgs = {
        overridePathOrDir: draftsHome || undefined,
        mode,
        scopeKeys: Array.isArray(options.scopeKeys) ? options.scopeKeys : undefined,
        conversationIds: Array.isArray(options.conversationIds) ? options.conversationIds : undefined,
        sessionIds: Array.isArray(options.sessionIds) ? options.sessionIds : undefined,
        activeSessionIds: activeSessionIds || undefined,
        protectedScopeKeys: protectedScopeKeys.length ? protectedScopeKeys : undefined,
        snapshotLimitBytes,
        maxEncodedJsonBytes: maxRestoreBytes,
        ...(Number.isFinite(Number(options.nowMs)) ? { nowMs: Number(options.nowMs) } : {})
      };

      if (typeof draftsBackend.prepareComposerDraftReclaimSnapshotLocked === 'function') {
        const prepRes = draftsBackend.prepareComposerDraftReclaimSnapshotLocked(commonTargetArgs);
        if (!prepRes || prepRes.ok !== true) {
          return {
            ok: false,
            action: 'reclaimComposerDrafts',
            mode,
            errorCode: prepRes?.errorCode || 'DRAFT_RECLAIM_FAILED',
            error: prepRes?.error || 'draft_reclaim_failed',
            txId: null,
            removedCount: 0,
            removedAttachmentCount: 0,
            removedScopeKeys: [],
            reclaimedBytes: 0,
            draftsChanged: false,
            vaultBackedUp: false
          };
        }

        const hasTargets = prepRes.targetKeys.length > 0;
        if (options.confirmToken || options.requireConfirmToken === true) {
          const guard = mergedOpts.safeDeleteGuard || defaultSafeDeleteGuard;
          const liveDraftsInspect = inspectComposerDraftsForStorageSync(mergedOpts, primaryAppDir, activeSessionIds);
          const byScopeMap = liveDraftsInspect.draftsInfo?.byScope || {};
          const actualFp = computeImpactFingerprint({
            category: 'composerDrafts',
            mode,
            itemCount: prepRes.targetKeys.length,
            reclaimableBytes: Number(prepRes.predictedReclaimableBytes ?? prepRes.estimatedBytes ?? 0),
            scopeIds: prepRes.targetKeys,
            targets: prepRes.targetKeys.map((sk) => {
              const info = byScopeMap[sk] || null;
              return {
                id: sk,
                bytes: Math.max(0, Number(info?.bytes || 0)),
                subkind: `draft_scope:${Math.max(0, Number(info?.attachmentCount || 0))}`
              };
            })
          });
          const tokRes = guard.verifyAndConsumeToken({
            confirmToken: options.confirmToken,
            expectedFingerprint: options.expectedFingerprint,
            actualFingerprint: actualFp,
            category: 'composerDrafts',
            expectedActiveSessionId: options.expectedActiveSessionId,
            currentActiveSessionId: options.currentActiveSessionId
          });
          if (!tokRes.ok) {
            return {
              ok: false,
              action: 'reclaimComposerDrafts',
              mode,
              errorCode: tokRes.code,
              error: tokRes.error,
              ...(tokRes.reason ? { reason: tokRes.reason } : {}),
              txId: null,
              removedCount: 0,
              removedAttachmentCount: 0,
              removedScopeKeys: [],
              reclaimedBytes: 0,
              draftsChanged: false,
              vaultBackedUp: false
            };
          }
        }
        if (!prepRes.needsLocationReset && !hasTargets && !prepRes.hasUnrefCleanup) {
          if (typeof draftsBackend.recordComposerDraftReclaimIntentWatermark === 'function') {
            try {
              draftsBackend.recordComposerDraftReclaimIntentWatermark({
                ...commonTargetArgs,
                storeFile: prepRes.storeFile
              });
            } catch { }
          }
          const pluginStorage = await buildPluginStorageResultAsync();
          return {
            ok: true,
            action: 'reclaimComposerDrafts',
            mode,
            txId: null,
            vaultManifestPath: null,
            vaultBackedUp: false,
            vaultSkippedReason: prepRes.snapshotSkippedReason || null,
            removedCount: 0,
            removedAttachmentCount: 0,
            removedScopeKeys: [],
            reclaimedBytes: 0,
            remainingCount: Number(prepRes.remainingCount) || 0,
            resetToDefault: false,
            draftsChanged: false,
            pluginStorage
          };
        }

        let txId = null;
        let txDir = null;
        let manifestPath = null;
        let createdAt = 0;
        let stagedBackupMeta = null;
        let vaultBackedUp = false;
        let vaultSkippedReason = prepRes.snapshotSkippedReason || null;
        const shouldStageVault = Boolean(
          options.skipVault !== true
          && !prepRes.needsLocationReset
          && Array.isArray(prepRes.snapshots)
          && prepRes.snapshots.length > 0
        );

        const discoveryPrefetch = mode !== 'orphans' ? getDiscoveryAsync().catch(() => null) : null;
        if (shouldStageVault) {
          txId = `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
          txDir = path.join(vaultRoot, txId);
          const blobsDir = path.join(txDir, 'blobs');
          manifestPath = path.join(txDir, 'manifest.json');
          createdAt = Date.now();
          try {
            stagedBackupMeta = await backupDraftSnapshotsToVaultAsync(
              {
                version: 1,
                mode,
                draftsHome: prepRes.home || draftsHome,
                storeFile: prepRes.storeFile,
                storeId: prepRes.storeId || null,
                snapshots: prepRes.snapshots
              },
              blobsDir,
              {
                vaultRoot,
                draftsHome: prepRes.home || draftsHome,
                storeFile: prepRes.storeFile,
                mode,
                removedCount: prepRes.targetKeys.length,
                removedAttachmentCount: Number(prepRes.removedAttachmentCount) || 0,
                removedScopeKeys: prepRes.targetKeys
              },
              mergedOpts
            );
            const stagingManifestPayload = buildSignedManifestPayload({
              version: 1,
              txId,
              state: 'staging',
              createdAt,
              restoredAt: null,
              totalReclaimedBytes: 0,
              fileCount: 0,
              policy: normalizeReclaimPolicy(mergedOpts),
              entries: [],
              pluginDraftBackup: stagedBackupMeta
            });
            await Promise.all([
              getDiscoveryAsync(),
              atomicWriteJsonAsync(fsp, manifestPath, stagingManifestPayload, { mode: 0o600, dirMode: 0o700 })
            ]);
          } catch (stageErr) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
            invalidateVaultBytesCache(vaultRoot);
            throw stageErr;
          }
        } else {
          await getDiscoveryAsync();
        }

        if (discoveryPrefetch) await discoveryPrefetch;
        else await getDiscoveryAsync();
        const delRes = draftsBackend.deleteComposerDraftScopesLocked({
          ...commonTargetArgs,
          skipInlineSnapshot: true,
          expectedTargetFingerprints: !prepRes.needsLocationReset ? prepRes.targetFingerprints : undefined,
          expectedStoreFile: !prepRes.needsLocationReset ? prepRes.storeFile : undefined
        });

        if (!delRes || delRes.ok !== true) {
          if (txDir) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
            invalidateVaultBytesCache(vaultRoot);
          }
          const pluginStorage = await buildPluginStorageResultAsync();
          return {
            ok: false,
            action: 'reclaimComposerDrafts',
            mode,
            errorCode: delRes?.errorCode || 'DRAFT_RECLAIM_FAILED',
            error: delRes?.error || 'draft_reclaim_failed',
            txId: null,
            removedCount: 0,
            removedAttachmentCount: 0,
            removedScopeKeys: [],
            reclaimedBytes: 0,
            draftsChanged: false,
            vaultBackedUp: false,
            pluginStorage
          };
        }

        const removedCount = Number(delRes.removedCount) || 0;
        const removedAttachmentCount = Number(delRes.removedAttachmentCount) || 0;
        const removedScopeKeys = Array.isArray(delRes.removedScopeKeys) ? delRes.removedScopeKeys : [];
        const reclaimedBytes = Math.max(0, Number(delRes.reclaimedBytes) || 0);
        const mutated = Boolean(removedCount > 0 || reclaimedBytes > 0 || delRes.resetToDefault === true);

        if (shouldStageVault && stagedBackupMeta && txDir && manifestPath) {
          if (!mutated || removedCount === 0) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
            txId = null;
            manifestPath = null;
            vaultBackedUp = false;
          } else {
            const finalBackupMeta = {
              ...stagedBackupMeta,
              removedCount,
              removedAttachmentCount,
              removedScopeKeys
            };
            const committedManifestPayload = buildSignedManifestPayload({
              version: 1,
              txId,
              state: 'committed',
              createdAt,
              committedAt: Date.now(),
              restoredAt: null,
              totalReclaimedBytes: reclaimedBytes,
              fileCount: removedCount + removedAttachmentCount,
              policy: normalizeReclaimPolicy(mergedOpts),
              entries: [],
              pluginDraftBackup: finalBackupMeta
            });
            try {
              await atomicWriteJsonAsync(fsp, manifestPath, committedManifestPayload, { mode: 0o600, dirMode: 0o700, skipMkdir: true });
              vaultBackedUp = true;
              vaultSkippedReason = null;
            } catch (commitErr) {
              let restoredOk = false;
              if (typeof draftsBackend.restoreComposerDraftSnapshotsLocked === 'function') {
                try {
                  const rbRes = draftsBackend.restoreComposerDraftSnapshotsLocked(prepRes.snapshots, {
                    overridePathOrDir: delRes.home || draftsHome || undefined
                  });
                  restoredOk = Boolean(rbRes && rbRes.ok === true);
                } catch {
                  restoredOk = false;
                }
              }
              if (restoredOk) {
                await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
              }
              invalidateVaultBytesCache(vaultRoot);
              throw commitErr;
            }
          }
        }

        if (vaultBackedUp) {
          let skipEmptyPrune = false;
          if (fsp && typeof fsp.readdir === 'function') {
            try {
              const rawEntries = await fsp.readdir(vaultRoot, { withFileTypes: true });
              const fastEntries = rawEntries.filter(
                (d) => d && d.name && d.isDirectory() && !d.isSymbolicLink() && isValidTxId(d.name)
              );
              if (fastEntries.length <= 1 && (!fastEntries[0] || fastEntries[0].name === txId)) {
                skipEmptyPrune = true;
              }
            } catch { }
          }
          if (!skipEmptyPrune) {
            await pruneVaultTransactionsAsync(vaultRoot, {
              ...mergedOpts,
              protectTxId: txId,
              knownVaultDirExists: true
            }).catch(() => { });
          }
        }
        invalidateVaultBytesCache(vaultRoot);
        const pluginStorage = await buildPluginStorageResultAsync();
        return {
          ok: true,
          action: 'reclaimComposerDrafts',
          mode,
          txId,
          vaultManifestPath: manifestPath,
          vaultBackedUp,
          vaultSkippedReason,
          removedCount,
          removedAttachmentCount,
          removedScopeKeys,
          reclaimedBytes,
          remainingCount: Number(delRes.remainingCount) || 0,
          resetToDefault: Boolean(delRes.resetToDefault),
          draftsChanged: mutated,
          pluginStorage
        };
      }

      await getDiscoveryAsync();
      const delRes = draftsBackend.deleteComposerDraftScopesLocked(commonTargetArgs);

      if (!delRes || delRes.ok !== true) {
        const pluginStorage = await buildPluginStorageResultAsync();
        return {
          ok: false,
          action: 'reclaimComposerDrafts',
          mode,
          errorCode: delRes?.errorCode || 'DRAFT_RECLAIM_FAILED',
          error: delRes?.error || 'draft_reclaim_failed',
          txId: null,
          removedCount: 0,
          removedAttachmentCount: 0,
          removedScopeKeys: [],
          reclaimedBytes: 0,
          draftsChanged: false,
          vaultBackedUp: false,
          pluginStorage
        };
      }

      const removedCount = Number(delRes.removedCount) || 0;
      const removedAttachmentCount = Number(delRes.removedAttachmentCount) || 0;
      const removedScopeKeys = Array.isArray(delRes.removedScopeKeys) ? delRes.removedScopeKeys : [];
      const reclaimedBytes = Math.max(0, Number(delRes.reclaimedBytes) || 0);
      const mutated = Boolean(removedCount > 0 || reclaimedBytes > 0 || delRes.resetToDefault === true);

      let txId = null;
      let manifestPath = null;
      let vaultBackedUp = false;
      let vaultSkippedReason = delRes.snapshotSkippedReason || null;

      if (mutated && Array.isArray(delRes.deletedSnapshots) && delRes.deletedSnapshots.length > 0) {
        txId = `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
        const txDir = path.join(vaultRoot, txId);
        const blobsDir = path.join(txDir, 'blobs');
        const createdAt = Date.now();
        try {
          const pluginDraftBackup = await backupDraftSnapshotsToVaultAsync(
            {
              version: 1,
              mode,
              draftsHome: delRes.home || draftsHome,
              storeFile: delRes.storeFile,
              storeId: delRes.storeId || null,
              snapshots: delRes.deletedSnapshots
            },
            blobsDir,
            {
              vaultRoot,
              draftsHome: delRes.home || draftsHome,
              storeFile: delRes.storeFile,
              mode,
              removedCount,
              removedAttachmentCount,
              removedScopeKeys
            },
            mergedOpts
          );

          const manifestPayload = buildSignedManifestPayload({
            version: 1,
            txId,
            state: 'committed',
            createdAt,
            committedAt: Date.now(),
            restoredAt: null,
            totalReclaimedBytes: reclaimedBytes,
            fileCount: removedCount + removedAttachmentCount,
            policy: normalizeReclaimPolicy(mergedOpts),
            entries: [],
            pluginDraftBackup
          });
          manifestPath = path.join(txDir, 'manifest.json');
          await atomicWriteJsonAsync(fsp, manifestPath, manifestPayload, { mode: 0o600, dirMode: 0o700 });
          vaultBackedUp = true;
          vaultSkippedReason = null;
        } catch (vaultErr) {
          let restoredOk = false;
          if (typeof draftsBackend.restoreComposerDraftSnapshotsLocked === 'function') {
            try {
              const rbRes = draftsBackend.restoreComposerDraftSnapshotsLocked(delRes.deletedSnapshots, {
                overridePathOrDir: delRes.home || draftsHome || undefined
              });
              restoredOk = Boolean(rbRes && rbRes.ok === true);
            } catch {
              restoredOk = false;
            }
          }
          if (restoredOk) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          }
          invalidateVaultBytesCache(vaultRoot);
          throw vaultErr;
        }
      }

      if (vaultBackedUp) {
        await pruneVaultTransactionsAsync(vaultRoot, {
          ...mergedOpts,
          protectTxId: txId
        }).catch(() => { });
      }
      invalidateVaultBytesCache(vaultRoot);
      const pluginStorage = await buildPluginStorageResultAsync();
      return {
        ok: true,
        action: 'reclaimComposerDrafts',
        mode,
        txId,
        vaultManifestPath: manifestPath,
        vaultBackedUp,
        vaultSkippedReason,
        removedCount,
        removedAttachmentCount,
        removedScopeKeys,
        reclaimedBytes,
        remainingCount: Number(delRes.remainingCount) || 0,
        resetToDefault: Boolean(delRes.resetToDefault),
        draftsChanged: mutated,
        pluginStorage
      };
    } finally {
      await vaultLock.release();
    }
  }

  async function verifyBookmarkParentNoSymlinkAsync(targetBmPath, opts = {}) {
    const check = await checkBookmarkPathSymlinkAsync(targetBmPath, fsp, {
      isRealFs: fsImpl === fs,
      expectFile: true,
      checkLockFile: opts && opts.checkLockFile === true
    });
    if (!check.ok) {
      return {
        ok: false,
        errorCode: check.code || (check.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'STAT_FAILED'),
        failedPath: check.failedPath || path.resolve(String(targetBmPath || ''))
      };
    }
    return { ok: true };
  }

  async function backupBookmarksFileToVaultAsync(bmFilePath, blobsDir, meta = {}, options = {}) {
    const safety = await verifyBookmarkParentNoSymlinkAsync(bmFilePath);
    if (!safety.ok) {
      throw new Error(`书签路径安全校验未通过 (${safety.errorCode})`);
    }
    const st = await safeLstat(fsp, bmFilePath);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      return null;
    }
    const rawBuf = await fsp.readFile(bmFilePath);
    const expectedHash = sha256Buffer(rawBuf);
    const expectedSize = rawBuf.length;
    await fsp.mkdir(blobsDir, { recursive: true, mode: 0o700 });
    const blobFileName = 'plugin_bookmarks.json.gz';
    const blobAbsPath = path.join(blobsDir, blobFileName);
    const compressed = await gzipAsync(rawBuf);
    await fsp.writeFile(blobAbsPath, compressed, { mode: 0o600 });

    const verifyLimit = resolveGunzipMaxOutputLength(expectedSize, { ...baseOptions, ...options });
    if (!verifyLimit || !verifyLimit.ok) {
      throw new Error('书签保险箱备份体积超出安全解压上限，已中止清理以保护原文件');
    }
    const verifyCompressed = await fsp.readFile(blobAbsPath);
    const verifyUncompressed = await gunzipAsync(verifyCompressed, {
      maxOutputLength: verifyLimit.maxOutputLength
    });
    if (verifyUncompressed.length !== expectedSize || sha256Buffer(verifyUncompressed) !== expectedHash) {
      throw new Error('书签保险箱备份哈希校验不一致，已中止清理以保护原文件');
    }

    return {
      filePath: path.resolve(bmFilePath),
      blobFile: blobFileName,
      existed: true,
      size: expectedSize,
      mtimeMs: st.mtimeMs,
      sha256: expectedHash,
      mode: String(meta.mode || 'orphans'),
      removedCount: Number(meta.removedCount) || 0,
      removedSessionIds: Array.isArray(meta.removedSessionIds) ? meta.removedSessionIds : []
    };
  }

  async function reclaimPluginBookmarks(options = {}) {
    if (!options || options.confirmed !== true) {
      return {
        ok: false,
        errorCode: 'CONFIRMATION_REQUIRED',
        error: '执行书签清理必须显式确认 (confirmed === true)',
        txId: null,
        removedCount: 0,
        reclaimedBytes: 0,
        deletedFileCount: 0,
        bookmarksChanged: false
      };
    }

    const mergedOpts = { ...baseOptions, ...options };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const bmOpts = resolvePluginBookmarksOptions(mergedOpts, primaryAppDir, fsImpl);
    const bmFilePath = resolveBookmarksFilePath(bmOpts);

    const rawMode = String(options.mode || 'orphans').trim().toLowerCase();
    const mode = (rawMode === 'all' || rawMode === 'sessions') ? rawMode : 'orphans';

    const skipVault = options.skipVault === true;
    const vaultLock = options._vaultLockAlreadyHeld === true
      ? { acquired: true, release: async () => { } }
      : await acquireVaultOperationLock(
          fsp,
          vaultRoot,
          { op: 'reclaim', txId: null },
          { ...mergedOpts, createVaultDir: !skipVault }
        );
    if (!vaultLock.acquired && !(skipVault && vaultLock.errorCode === 'VAULT_DIR_MISSING')) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          action: 'reclaimBookmarks',
          mode,
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || '保险箱路径安全校验未通过',
          txId: null,
          removedCount: 0,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          bookmarksChanged: false
        };
      }
      const isRestoreBusy = vaultLock.holderOp === 'restore';
      return {
        ok: false,
        errorCode: isRestoreBusy ? 'VAULT_OPERATION_IN_PROGRESS' : 'RECLAIM_IN_PROGRESS',
        error: isRestoreBusy
          ? '当前回收站正在执行还原操作，请稍候重试清理'
          : '当前已有存储清理任务正在执行，请稍候重试',
        activeOperation: vaultLock.holderOp || 'reclaim',
        txId: null,
        removedCount: 0,
        reclaimedBytes: 0,
        deletedFileCount: 0,
        bookmarksChanged: false
      };
    }

    try {
      const beforeRead = readSessionBookmarksStoreSync({ ...bmOpts, filePath: bmFilePath });
      if (beforeRead.symlinkBlocked || (beforeRead.exists && !beforeRead.readOk && !beforeRead.corrupted)) {
        return {
          ok: false,
          action: 'reclaimBookmarks',
          mode,
          errorCode: beforeRead.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'BOOKMARKS_STORE_READ_FAILED',
          error: beforeRead.readError || '无法安全读取书签文件，已中止清理以防数据丢失',
          txId: null,
          removedCount: 0,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          bookmarksChanged: false
        };
      }
      const hasPersistedBookmarks = Array.isArray(beforeRead.store?.bookmarks) && beforeRead.store.bookmarks.length > 0;
      const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
        ...mergedOpts,
        hasPersistedBookmarks
      });
      const activeSessionIds = discovery.reliable ? discovery.activeIds : null;

      let targetSessionIds = [];
      let willMutate = false;
      let predictedRemovedCount = 0;
      let predictedRemovedSessions = [];
      let predictedMatchedBookmarkIds = [];

      if (mode === 'orphans') {
        if (!discovery.reliable) {
          return {
            ok: false,
            action: 'reclaimBookmarks',
            mode,
            errorCode: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
            error: '无法可靠枚举受管会话目录，已拒绝清理孤儿书签以防误删有效书签',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
        }
        const info = inspectSessionBookmarksStorage({ ...bmOpts, filePath: bmFilePath, preloadedRead: beforeRead, activeSessionIds });
        const normActiveSet = new Set(Array.from(activeSessionIds).map((x) => normalizeBookmarkCascadeId(x)).filter(Boolean));
        const staleTombCount = Object.keys(beforeRead.store.tombstones || {}).filter((tid) => {
          const cid = extractCascadeIdFromBookmarkId(tid);
          return !cid || !normActiveSet.has(cid);
        }).length;
        const matchedOrphans = beforeRead.store.bookmarks.filter((b) => !normActiveSet.has(b.cascadeId));
        predictedRemovedCount = info.orphanCount;
        predictedRemovedSessions = info.orphanSessionIds;
        predictedMatchedBookmarkIds = matchedOrphans.map((b) => ({ id: b.id, bytes: 0, subkind: b.cascadeId }));
        willMutate = info.orphanCount > 0 || staleTombCount > 0;
      } else if (mode === 'all') {
        predictedRemovedCount = beforeRead.store.bookmarks.length;
        predictedRemovedSessions = Array.from(new Set(beforeRead.store.bookmarks.map((b) => b.cascadeId))).sort();
        predictedMatchedBookmarkIds = beforeRead.store.bookmarks.map((b) => ({ id: b.id, bytes: 0, subkind: b.cascadeId }));
        willMutate = predictedRemovedCount > 0 || beforeRead.exists;
      } else if (mode === 'sessions') {
        const rawIds = Array.isArray(options.conversationIds)
          ? options.conversationIds
          : (Array.isArray(options.sessionIds) ? options.sessionIds : []);
        const scCheck = validateTargetScopeIdentifiers(rawIds, { allowEmpty: false, fieldName: 'sessionIds' });
        if (!scCheck.ok) {
          return {
            ok: false,
            errorCode: scCheck.code,
            error: scCheck.error,
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
        }
        targetSessionIds = scCheck.ids.filter(isRecognizedActiveSessionId);
        if (targetSessionIds.length === 0) {
          return {
            ok: false,
            errorCode: 'INVALID_CONVERSATION_IDS',
            error: '未提供有效的目标会话 ID',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
        }
        const idSet = new Set(targetSessionIds.map((x) => normalizeBookmarkCascadeId(x)).filter(Boolean));
        const matched = beforeRead.store.bookmarks.filter((b) => idSet.has(b.cascadeId));
        predictedRemovedCount = matched.length;
        predictedRemovedSessions = Array.from(new Set(matched.map((b) => b.cascadeId))).sort();
        predictedMatchedBookmarkIds = matched.map((b) => ({ id: b.id, bytes: 0, subkind: b.cascadeId }));
        willMutate = matched.length > 0;
      }

      if (options.confirmToken || options.requireConfirmToken === true) {
        const guard = mergedOpts.safeDeleteGuard || defaultSafeDeleteGuard;
        const actualFp = computeImpactFingerprint({
          category: 'sessionBookmarks',
          mode,
          itemCount: predictedRemovedCount,
          reclaimableBytes: mode === 'all' ? beforeRead.fileBytes : Math.round((beforeRead.fileBytes * predictedRemovedCount) / Math.max(1, beforeRead.store.bookmarks.length)),
          scopeIds: predictedRemovedSessions,
          targets: predictedMatchedBookmarkIds
        });
        const tokRes = guard.verifyAndConsumeToken({
          confirmToken: options.confirmToken,
          expectedFingerprint: options.expectedFingerprint,
          actualFingerprint: actualFp,
          category: 'sessionBookmarks',
          expectedActiveSessionId: options.expectedActiveSessionId,
          currentActiveSessionId: options.currentActiveSessionId
        });
        if (!tokRes.ok) {
          return {
            ok: false,
            action: 'reclaimBookmarks',
            mode,
            errorCode: tokRes.code,
            error: tokRes.error,
            ...(tokRes.reason ? { reason: tokRes.reason } : {}),
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
        }
      }

      if (!willMutate) {
        const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, activeSessionIds, fsImpl);
        return {
          ok: true,
          action: 'reclaimBookmarks',
          mode,
          txId: null,
          vaultManifestPath: null,
          removedCount: 0,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          bookmarksChanged: false,
          bookmarks: beforeRead.store.bookmarks,
          pluginStorage
        };
      }

      const txId = skipVault ? null : `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
      const txDir = txId ? path.join(vaultRoot, txId) : null;
      const blobsDir = txDir ? path.join(txDir, 'blobs') : null;
      const manifestPath = txDir ? path.join(txDir, 'manifest.json') : null;
      const createdAt = Date.now();

      const preSafety = await verifyBookmarkParentNoSymlinkAsync(bmFilePath, { checkLockFile: true });
      if (!preSafety.ok) {
        return {
          ok: false,
          action: 'reclaimBookmarks',
          mode,
          errorCode: preSafety.errorCode,
          error: '书签路径安全校验未通过，已中止清理',
          txId: null,
          removedCount: 0,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          bookmarksChanged: false
        };
      }

      let pluginBookmarkBackup = null;
      let actionRes = null;
      let lockedBeforeBytes = beforeRead.fileBytes;
      let lockedBeforeExisted = beforeRead.exists;
      let finalActiveSessionIds = activeSessionIds;
      let lockedEarlyReturn = null;
      let finalRemovedCount = 0;
      let finalReclaimedBytes = 0;
      let finalDeletedFileCount = 0;

      const executeAtomicBackupAndMutate = async (lockHeld) => {
        const innerSafety = await verifyBookmarkParentNoSymlinkAsync(bmFilePath);
        if (!innerSafety.ok) {
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimBookmarks',
            mode,
            errorCode: innerSafety.errorCode,
            error: '书签路径锁内安全校验未通过，已中止清理',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
          return;
        }

        const liveRead = readSessionBookmarksStoreSync({ ...bmOpts, filePath: bmFilePath, cache: false });
        if (liveRead.symlinkBlocked || (liveRead.exists && !liveRead.readOk && !liveRead.corrupted)) {
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimBookmarks',
            mode,
            errorCode: liveRead.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'BOOKMARKS_STORE_READ_FAILED',
            error: liveRead.readError || '无法安全读取书签文件，已中止清理以防数据丢失',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
          return;
        }

        let lockedWillMutate = false;
        let lockedPredictedRemovedCount = 0;
        let lockedPredictedRemovedSessions = [];

        if (mode === 'orphans') {
          const liveDiscovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
            ...mergedOpts,
            hasPersistedBookmarks: Array.isArray(liveRead.store?.bookmarks) && liveRead.store.bookmarks.length > 0
          });
          if (!liveDiscovery.reliable) {
            lockedEarlyReturn = {
              ok: false,
              action: 'reclaimBookmarks',
              mode,
              errorCode: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
              error: '无法可靠枚举受管会话目录，已拒绝清理孤儿书签以防误删有效书签',
              txId: null,
              removedCount: 0,
              reclaimedBytes: 0,
              deletedFileCount: 0,
              bookmarksChanged: false
            };
            return;
          }
          finalActiveSessionIds = liveDiscovery.activeIds;
          const liveInfo = inspectSessionBookmarksStorage({
            ...bmOpts,
            filePath: bmFilePath,
            preloadedRead: liveRead,
            activeSessionIds: finalActiveSessionIds
          });
          const liveNormActiveSet = new Set(
            Array.from(finalActiveSessionIds).map((x) => normalizeBookmarkCascadeId(x)).filter(Boolean)
          );
          const liveStaleTombCount = Object.keys(liveRead.store.tombstones || {}).filter((tid) => {
            const cid = extractCascadeIdFromBookmarkId(tid);
            return !cid || !liveNormActiveSet.has(cid);
          }).length;
          lockedPredictedRemovedCount = liveInfo.orphanCount;
          lockedPredictedRemovedSessions = liveInfo.orphanSessionIds;
          lockedWillMutate = liveInfo.orphanCount > 0 || liveStaleTombCount > 0;
        } else if (mode === 'all') {
          lockedPredictedRemovedCount = liveRead.store.bookmarks.length;
          lockedPredictedRemovedSessions = Array.from(new Set(liveRead.store.bookmarks.map((b) => b.cascadeId))).sort();
          lockedWillMutate = lockedPredictedRemovedCount > 0 || liveRead.exists;
        } else {
          const idSet = new Set(targetSessionIds.map((x) => normalizeBookmarkCascadeId(x)).filter(Boolean));
          const matched = liveRead.store.bookmarks.filter((b) => idSet.has(b.cascadeId));
          lockedPredictedRemovedCount = matched.length;
          lockedPredictedRemovedSessions = Array.from(new Set(matched.map((b) => b.cascadeId))).sort();
          lockedWillMutate = matched.length > 0;
        }

        if (!lockedWillMutate) {
          lockedEarlyReturn = {
            ok: true,
            action: 'reclaimBookmarks',
            mode,
            txId: null,
            vaultManifestPath: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false,
            bookmarks: liveRead.store.bookmarks,
            _needsPluginStorage: true
          };
          return;
        }

        const liveBeforeStat = await safeLstat(fsp, bmFilePath);
        lockedBeforeExisted = Boolean(liveBeforeStat && liveBeforeStat.isFile() && !liveBeforeStat.isSymbolicLink());
        lockedBeforeBytes = lockedBeforeExisted ? (Number(liveBeforeStat.size) || 0) : 0;

        const reclaimPolicy = normalizeReclaimPolicy(mergedOpts);
        if (!skipVault && txDir && blobsDir && manifestPath) {
          pluginBookmarkBackup = await backupBookmarksFileToVaultAsync(bmFilePath, blobsDir, {
            mode,
            removedCount: lockedPredictedRemovedCount,
            removedSessionIds: lockedPredictedRemovedSessions
          }, mergedOpts);

          const stagingManifestPayload = buildSignedManifestPayload({
            version: 1,
            txId,
            state: 'staging',
            createdAt,
            restoredAt: null,
            totalReclaimedBytes: 0,
            fileCount: 0,
            policy: reclaimPolicy,
            entries: [],
            ...(pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
          });
          try {
            await atomicWriteJsonAsync(fsp, manifestPath, stagingManifestPayload);
          } catch (stageErr) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
            throw stageErr;
          }
        }

        const dispatchOpts = { ...bmOpts, filePath: bmFilePath, cache: false, ...(lockHeld ? { disableLock: true } : {}) };
        if (mode === 'orphans') {
          actionRes = dispatchSessionBookmarksAction(
            { action: 'pruneOrphans', activeSessionIds: finalActiveSessionIds },
            dispatchOpts
          );
        } else if (mode === 'all') {
          actionRes = dispatchSessionBookmarksAction(
            { action: 'clearAll', removeFileWhenEmpty: true },
            dispatchOpts
          );
        } else {
          actionRes = dispatchSessionBookmarksAction(
            { action: 'clearSession', sessionIds: targetSessionIds, removeFileWhenEmpty: true },
            dispatchOpts
          );
        }

        if (!actionRes || actionRes.ok === false) {
          if (txDir) await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimBookmarks',
            mode,
            errorCode: actionRes?.code || actionRes?.error || 'BOOKMARKS_RECLAIM_FAILED',
            error: actionRes?.error || '书签清理失败',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false
          };
          return;
        }

        const afterBytes = Number(actionRes?.afterBytes ?? actionRes?.fileBytes ?? 0);
        finalReclaimedBytes = Math.max(0, lockedBeforeBytes - afterBytes);
        finalRemovedCount = Number(actionRes?.removedCount) || 0;
        finalDeletedFileCount = lockedBeforeExisted
          && afterBytes === 0
          && (actionRes.removedFile === true || !fsImpl.existsSync(bmFilePath))
          ? 1
          : 0;

        if (!actionRes.written && finalRemovedCount === 0 && finalDeletedFileCount === 0) {
          if (txDir) await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          lockedEarlyReturn = {
            ok: true,
            action: 'reclaimBookmarks',
            mode,
            txId: null,
            vaultManifestPath: null,
            removedCount: 0,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            bookmarksChanged: false,
            bookmarks: Array.isArray(actionRes?.bookmarks) ? actionRes.bookmarks : [],
            _needsPluginStorage: true
          };
          return;
        }

        if (skipVault || !manifestPath) {
          return;
        }

        if (pluginBookmarkBackup) {
          pluginBookmarkBackup.removedCount = finalRemovedCount;
          if (Array.isArray(actionRes?.removedBookmarks) && actionRes.removedBookmarks.length > 0) {
            pluginBookmarkBackup.removedSessionIds = Array.from(
              new Set(actionRes.removedBookmarks.map((b) => b.cascadeId).filter(Boolean))
            ).sort();
          }
        }

        const manifestPayload = buildSignedManifestPayload({
          version: 1,
          txId,
          state: 'committed',
          createdAt,
          committedAt: Date.now(),
          restoredAt: null,
          totalReclaimedBytes: finalReclaimedBytes,
          fileCount: finalDeletedFileCount,
          policy: reclaimPolicy,
          entries: [],
          ...(pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
        });
        try {
          await atomicWriteJsonAsync(fsp, manifestPath, manifestPayload);
        } catch (commitErr) {
          let bmRollbackOk = true;
          const rollbackErrors = [];
          if (pluginBookmarkBackup) {
            try {
              bmRollbackOk = Boolean(await rollbackPluginBookmarkBackupAsync(
                pluginBookmarkBackup,
                blobsDir,
                { ...mergedOpts, lockAlreadyHeld: lockHeld }
              ));
              if (!bmRollbackOk) rollbackErrors.push(new Error('BOOKMARK_ROLLBACK_FAILED'));
            } catch (rbErr) {
              bmRollbackOk = false;
              rollbackErrors.push(rbErr);
            }
          }
          commitErr.rollbackErrors = rollbackErrors;
          if (bmRollbackOk) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          } else if (pluginBookmarkBackup) {
            const partialFallback = buildSignedManifestPayload({
              version: 1,
              txId,
              state: 'partial',
              createdAt,
              committedAt: Date.now(),
              restoredAt: null,
              totalReclaimedBytes: finalReclaimedBytes,
              fileCount: finalDeletedFileCount,
              policy: reclaimPolicy,
              entries: [],
              pluginBookmarkBackup
            });
            await atomicWriteJsonAsync(fsp, manifestPath, partialFallback).catch(() => { });
          }
          invalidateVaultBytesCache(vaultRoot);
          throw commitErr;
        }
      };

      if (fsImpl === fs && typeof withFileLockAsync === 'function') {
        await withFileLockAsync(
          bmFilePath,
          () => executeAtomicBackupAndMutate(true),
          { timeoutMs: 8000, staleMs: 30000, pollMs: 12 }
        );
      } else {
        await executeAtomicBackupAndMutate(false);
      }

      if (lockedEarlyReturn) {
        invalidateVaultBytesCache(vaultRoot);
        if (lockedEarlyReturn._needsPluginStorage) {
          const { _needsPluginStorage, ...rest } = lockedEarlyReturn;
          const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, finalActiveSessionIds, fsImpl);
          return { ...rest, pluginStorage };
        }
        return lockedEarlyReturn;
      }

      if (txId) {
        await pruneVaultTransactionsAsync(vaultRoot, {
          ...mergedOpts,
          protectTxId: txId
        }).catch(() => { });
      }
      invalidateVaultBytesCache(vaultRoot);
      const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, finalActiveSessionIds, fsImpl);

      return {
        ok: true,
        action: 'reclaimBookmarks',
        mode,
        txId,
        vaultManifestPath: manifestPath,
        removedCount: finalRemovedCount,
        reclaimedBytes: finalReclaimedBytes,
        deletedFileCount: finalDeletedFileCount,
        bookmarksChanged: Boolean(actionRes?.written || finalRemovedCount > 0 || finalReclaimedBytes > 0),
        bookmarks: Array.isArray(actionRes?.bookmarks) ? actionRes.bookmarks : [],
        pluginStorage
      };
    } finally {
      await vaultLock.release();
    }
  }

  async function rollbackPluginBookmarkBackupAsync(bmBackup, blobsDir, options = {}) {
    if (!bmBackup || bmBackup.existed === false) return false;
    const targetBmPath = path.resolve(String(bmBackup.filePath || ''));
    if (!targetBmPath || path.basename(targetBmPath) !== BOOKMARKS_FILENAME) return false;
    const blobName = path.basename(String(bmBackup.blobFile || '').trim());
    if (!blobName) return false;
    const blobAbs = path.join(blobsDir, blobName);
    if (!isSubPathSafe(blobsDir, blobAbs)) return false;
    const limit = resolveGunzipMaxOutputLength(bmBackup.size, { ...baseOptions, ...options });
    if (!limit || !limit.ok) return false;
    const compressedBuf = await fsp.readFile(blobAbs);
    const restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength: limit.maxOutputLength });
    if (restoredBuf.length !== Number(bmBackup.size) || sha256Buffer(restoredBuf) !== bmBackup.sha256) {
      return false;
    }
    const lockAlreadyHeld = options && options.lockAlreadyHeld === true;
    const preRollbackSafety = await verifyBookmarkParentNoSymlinkAsync(targetBmPath, {
      checkLockFile: !lockAlreadyHeld
    });
    if (!preRollbackSafety.ok) return false;
    const doWrite = async () => {
      const parentDir = path.dirname(targetBmPath);
      const innerSafety = await verifyBookmarkParentNoSymlinkAsync(targetBmPath);
      if (!innerSafety.ok) {
        throw new Error(`书签回滚路径安全校验未通过 (${innerSafety.errorCode})`);
      }
      await fsp.mkdir(parentDir, { recursive: true });
      const tmpPath = path.join(parentDir, `.rollback_bm_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.tmp`);
      await fsp.writeFile(tmpPath, restoredBuf);
      try {
        await renameWithRetryAsync(fsp, tmpPath, targetBmPath);
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => { });
        throw err;
      }
      if (Number.isFinite(Number(bmBackup.mtimeMs)) && Number(bmBackup.mtimeMs) > 0) {
        const dt = new Date(Number(bmBackup.mtimeMs));
        await fsp.utimes(targetBmPath, dt, dt).catch(() => { });
      }
      const diskVerifyBuf = await fsp.readFile(targetBmPath);
      if (diskVerifyBuf.length !== Number(bmBackup.size) || sha256Buffer(diskVerifyBuf) !== bmBackup.sha256) {
        throw new Error('书签回滚落盘二次校验失败');
      }
      invalidateJsonReadCache(targetBmPath);
      invalidateSessionBookmarksCache(targetBmPath);
    };
    if (!lockAlreadyHeld && fsImpl === fs && typeof withFileLockAsync === 'function') {
      await withFileLockAsync(targetBmPath, doWrite, { timeoutMs: 8000, staleMs: 30000, pollMs: 12 });
    } else {
      await doWrite();
    }
    return true;
  }

  async function verifyDecorationsParentNoSymlinkAsync(targetDecorPath, opts = {}) {
    const check = await checkDecorationsPathSymlinkAsync(targetDecorPath, fsp, {
      isRealFs: fsImpl === fs,
      expectFile: true,
      checkLockFile: opts && opts.checkLockFile === true
    });
    if (!check.ok) {
      return {
        ok: false,
        errorCode: check.code || (check.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'STAT_FAILED'),
        failedPath: check.failedPath || path.resolve(String(targetDecorPath || ''))
      };
    }
    return { ok: true };
  }

  async function backupDecorationsFileToVaultAsync(decorFilePath, blobsDir, meta = {}, options = {}) {
    const safety = await verifyDecorationsParentNoSymlinkAsync(decorFilePath);
    if (!safety.ok) {
      throw new Error(`Decorations path safety check failed (${safety.errorCode})`);
    }
    const st = await safeLstat(fsp, decorFilePath);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      return null;
    }
    const rawBuf = await fsp.readFile(decorFilePath);
    const expectedHash = sha256Buffer(rawBuf);
    const expectedSize = rawBuf.length;
    await fsp.mkdir(blobsDir, { recursive: true, mode: 0o700 });
    const blobFileName = 'plugin_sidebar_decorations.json.gz';
    const blobAbsPath = path.join(blobsDir, blobFileName);
    const compressed = await gzipAsync(rawBuf);
    await fsp.writeFile(blobAbsPath, compressed, { mode: 0o600 });

    const verifyLimit = resolveGunzipMaxOutputLength(expectedSize, { ...baseOptions, ...options });
    if (!verifyLimit || !verifyLimit.ok) {
      throw new Error('Decorations vault backup exceeds safe decompression limit');
    }
    const verifyCompressed = await fsp.readFile(blobAbsPath);
    const verifyUncompressed = await gunzipAsync(verifyCompressed, {
      maxOutputLength: verifyLimit.maxOutputLength
    });
    if (verifyUncompressed.length !== expectedSize || sha256Buffer(verifyUncompressed) !== expectedHash) {
      throw new Error('Decorations vault backup hash mismatch');
    }

    return {
      filePath: path.resolve(decorFilePath),
      blobFile: blobFileName,
      existed: true,
      size: expectedSize,
      mtimeMs: st.mtimeMs,
      sha256: expectedHash,
      mode: String(meta.mode || 'orphans'),
      removedCount: Number(meta.removedCount) || 0,
      removedSessionIds: Array.isArray(meta.removedSessionIds) ? meta.removedSessionIds : []
    };
  }

  async function rollbackPluginDecorationsBackupAsync(decorBackup, blobsDir, options = {}) {
    if (!decorBackup || decorBackup.existed === false) return false;
    const targetPath = path.resolve(String(decorBackup.filePath || ''));
    if (!targetPath || path.basename(targetPath) !== SIDEBAR_DECORATIONS_FILENAME) return false;
    const blobName = path.basename(String(decorBackup.blobFile || '').trim());
    if (!blobName) return false;
    const blobAbs = path.join(blobsDir, blobName);
    if (!isSubPathSafe(blobsDir, blobAbs)) return false;
    const limit = resolveGunzipMaxOutputLength(decorBackup.size, { ...baseOptions, ...options });
    if (!limit || !limit.ok) return false;
    const compressedBuf = await fsp.readFile(blobAbs);
    const restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength: limit.maxOutputLength });
    if (restoredBuf.length !== Number(decorBackup.size) || sha256Buffer(restoredBuf) !== decorBackup.sha256) {
      return false;
    }
    const lockAlreadyHeld = options && options.lockAlreadyHeld === true;
    const preRollbackSafety = await verifyDecorationsParentNoSymlinkAsync(targetPath, {
      checkLockFile: !lockAlreadyHeld
    });
    if (!preRollbackSafety.ok) return false;
    const doWrite = async () => {
      const parentDir = path.dirname(targetPath);
      const innerSafety = await verifyDecorationsParentNoSymlinkAsync(targetPath);
      if (!innerSafety.ok) {
        throw new Error(`Decorations rollback path safety check failed (${innerSafety.errorCode})`);
      }
      await fsp.mkdir(parentDir, { recursive: true, mode: 0o700 });
      const tmpPath = path.join(parentDir, `.rollback_dec_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.tmp`);
      await fsp.writeFile(tmpPath, restoredBuf, { mode: 0o600 });
      try {
        await renameWithRetryAsync(fsp, tmpPath, targetPath);
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => { });
        throw err;
      }
      if (Number.isFinite(Number(decorBackup.mtimeMs)) && Number(decorBackup.mtimeMs) > 0) {
        const dt = new Date(Number(decorBackup.mtimeMs));
        try { await fsp.utimes(targetPath, dt, dt); } catch { }
      }
      const diskVerifyBuf = await fsp.readFile(targetPath);
      if (diskVerifyBuf.length !== Number(decorBackup.size) || sha256Buffer(diskVerifyBuf) !== decorBackup.sha256) {
        throw new Error('Decorations rollback disk verification failed');
      }
      invalidateJsonReadCache(targetPath);
      invalidateSidebarDecorationsCache(targetPath, { clearWatermark: true });
    };
    if (!lockAlreadyHeld && fsImpl === fs && typeof withFileLockAsync === 'function') {
      await withFileLockAsync(targetPath, doWrite, { timeoutMs: 8000, staleMs: 30000, pollMs: 12 });
    } else {
      await doWrite();
    }
    return true;
  }

  async function reclaimSidebarDecorations(options = {}) {
    if (!options || options.confirmed !== true) {
      return {
        ok: false,
        errorCode: 'CONFIRMATION_REQUIRED',
        error: 'Decorations cleanup requires explicit confirmation (confirmed === true)',
        txId: null,
        removedCount: 0,
        removedSessionIds: [],
        reclaimedBytes: 0,
        deletedFileCount: 0,
        sidebarDecorationsChanged: false
      };
    }

    const mergedOpts = { ...baseOptions, ...options };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const decorOpts = resolvePluginDecorationsOptions(mergedOpts, primaryAppDir, fsImpl);
    const decorFilePath = resolveDecorationsFilePath(decorOpts);

    const rawMode = String(options.mode || 'orphans').trim().toLowerCase();
    const mode = (rawMode === 'all' || rawMode === 'sessions') ? rawMode : 'orphans';

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...mergedOpts, createVaultDir: true }
    );
    if (!vaultLock.acquired) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || '保险箱路径安全校验未通过',
          txId: null,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          blockedProtectedCount,
          affectedSessions: []
        };
      }
      const isRestoreBusy = vaultLock.holderOp === 'restore';
      return {
        ok: false,
        errorCode: isRestoreBusy ? 'VAULT_OPERATION_IN_PROGRESS' : 'RECLAIM_IN_PROGRESS',
        error: isRestoreBusy
          ? 'Vault restore operation is in progress'
          : 'Another storage cleanup operation is in progress',
        activeOperation: vaultLock.holderOp || 'reclaim',
        txId: null,
        removedCount: 0,
        removedSessionIds: [],
        reclaimedBytes: 0,
        deletedFileCount: 0,
        sidebarDecorationsChanged: false
      };
    }

    try {
      const beforeRead = readSidebarDecorationsStoreSync({ ...decorOpts, filePath: decorFilePath });
      if (beforeRead.symlinkBlocked || (beforeRead.exists && !beforeRead.readOk && !beforeRead.corrupted)) {
        return {
          ok: false,
          action: 'reclaimSidebarDecorations',
          mode,
          errorCode: beforeRead.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'DECORATIONS_STORE_READ_FAILED',
          error: beforeRead.readError || 'DECORATIONS_STORE_READ_FAILED',
          txId: null,
          removedCount: 0,
          removedSessionIds: [],
          reclaimedBytes: 0,
          deletedFileCount: 0,
          sidebarDecorationsChanged: false
        };
      }
      if (beforeRead.exists && beforeRead.corrupted && mode !== 'all') {
        return {
          ok: false,
          action: 'reclaimSidebarDecorations',
          mode,
          errorCode: 'DECORATIONS_STORE_CORRUPTED_UNQUARANTINED',
          error: 'DECORATIONS_STORE_CORRUPTED_UNQUARANTINED',
          txId: null,
          removedCount: 0,
          removedSessionIds: [],
          reclaimedBytes: 0,
          deletedFileCount: 0,
          sidebarDecorationsChanged: false
        };
      }
      const hasPersistedDecorations = Boolean(
        beforeRead.readOk
        && beforeRead.store?.scopes
        && Object.values(beforeRead.store.scopes).some((sc) => sc && sc.entries && Object.keys(sc.entries).length > 0)
      );
      const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
        ...mergedOpts,
        hasPersistedDecorations
      });
      const activeSessionIds = discovery.reliable ? discovery.activeIds : null;

      let targetSessionIds = [];
      let willMutate = false;
      if (mode === 'orphans') {
        if (!discovery.reliable) {
          return {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
            error: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
        }
        const info = inspectSidebarDecorationsStorage({ ...decorOpts, filePath: decorFilePath, preloadedRead: beforeRead, activeSessionIds });
        const normActiveSet = new Set(Array.from(activeSessionIds).map((x) => normalizeDecorationCascadeId(x)).filter(Boolean));
        let staleTombCount = 0;
        for (const sc of Object.values(beforeRead.store?.scopes || {})) {
          for (const cid of Object.keys(sc?.tombstones || {})) {
            if (!normActiveSet.has(cid)) staleTombCount += 1;
          }
        }
        willMutate = info.orphanCount > 0 || staleTombCount > 0;
      } else if (mode === 'all') {
        willMutate = hasPersistedDecorations || beforeRead.exists;
      } else {
        const rawIds = Array.isArray(options.conversationIds)
          ? options.conversationIds
          : (Array.isArray(options.sessionIds) ? options.sessionIds : []);
        targetSessionIds = rawIds.map((x) => String(x || '').trim()).filter(isRecognizedActiveSessionId);
        if (targetSessionIds.length === 0) {
          return {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: 'INVALID_CONVERSATION_IDS',
            error: 'INVALID_CONVERSATION_IDS',
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
        }
        const idSet = new Set(targetSessionIds.map((x) => normalizeDecorationCascadeId(x)).filter(Boolean));
        for (const sc of Object.values(beforeRead.store?.scopes || {})) {
          if (!sc || !sc.entries) continue;
          for (const cid of Object.keys(sc.entries)) {
            if (idSet.has(cid)) {
              willMutate = true;
              break;
            }
          }
          if (willMutate) break;
        }
      }

      if (!willMutate) {
        const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, activeSessionIds, fsImpl);
        return {
          ok: true,
          action: 'reclaimSidebarDecorations',
          mode,
          txId: null,
          vaultManifestPath: null,
          removedCount: 0,
          removedSessionIds: [],
          reclaimedBytes: 0,
          deletedFileCount: 0,
          sidebarDecorationsChanged: false,
          pluginStorage
        };
      }

      const txId = `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
      const txDir = path.join(vaultRoot, txId);
      const blobsDir = path.join(txDir, 'blobs');
      const manifestPath = path.join(txDir, 'manifest.json');
      const createdAt = Date.now();

      const preSafety = await verifyDecorationsParentNoSymlinkAsync(decorFilePath, { checkLockFile: true });
      if (!preSafety.ok) {
        return {
          ok: false,
          action: 'reclaimSidebarDecorations',
          mode,
          errorCode: preSafety.errorCode,
          error: preSafety.errorCode,
          txId: null,
          removedCount: 0,
          removedSessionIds: [],
          reclaimedBytes: 0,
          deletedFileCount: 0,
          sidebarDecorationsChanged: false
        };
      }

      let pluginSidebarDecorationsBackup = null;
      let actionRes = null;
      let finalActiveSessionIds = activeSessionIds;
      let lockedEarlyReturn = null;
      let finalRemovedCount = 0;
      let finalRemovedSessionIds = [];
      let finalReclaimedBytes = 0;
      let finalDeletedFileCount = 0;

      const executeAtomicBackupAndMutate = async (lockHeld) => {
        const innerSafety = await verifyDecorationsParentNoSymlinkAsync(decorFilePath);
        if (!innerSafety.ok) {
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: innerSafety.errorCode,
            error: innerSafety.errorCode,
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
          return;
        }

        const liveRead = readSidebarDecorationsStoreSync({ ...decorOpts, filePath: decorFilePath, cache: false });
        if (liveRead.symlinkBlocked || (liveRead.exists && !liveRead.readOk && !liveRead.corrupted)) {
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: liveRead.symlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'DECORATIONS_STORE_READ_FAILED',
            error: liveRead.readError || 'DECORATIONS_STORE_READ_FAILED',
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
          return;
        }
        if (liveRead.exists && liveRead.corrupted && mode !== 'all') {
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: 'DECORATIONS_STORE_CORRUPTED_UNQUARANTINED',
            error: 'DECORATIONS_STORE_CORRUPTED_UNQUARANTINED',
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
          return;
        }

        let lockedWillMutate = false;
        let lockedPredictedRemovedCount = 0;
        let lockedPredictedRemovedSessions = [];
        const liveHasPersisted = Boolean(
          liveRead.readOk
          && liveRead.store?.scopes
          && Object.values(liveRead.store.scopes).some((sc) => sc && sc.entries && Object.keys(sc.entries).length > 0)
        );

        if (mode === 'orphans') {
          const liveDiscovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
            ...mergedOpts,
            hasPersistedDecorations: liveHasPersisted
          });
          if (!liveDiscovery.reliable) {
            lockedEarlyReturn = {
              ok: false,
              action: 'reclaimSidebarDecorations',
              mode,
              errorCode: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
              error: 'ACTIVE_SESSIONS_DISCOVERY_FAILED',
              txId: null,
              removedCount: 0,
              removedSessionIds: [],
              reclaimedBytes: 0,
              deletedFileCount: 0,
              sidebarDecorationsChanged: false
            };
            return;
          }
          finalActiveSessionIds = liveDiscovery.activeIds;
          const liveInfo = inspectSidebarDecorationsStorage({
            ...decorOpts,
            filePath: decorFilePath,
            preloadedRead: liveRead,
            activeSessionIds: finalActiveSessionIds
          });
          const liveNormActiveSet = new Set(Array.from(finalActiveSessionIds).map((x) => normalizeDecorationCascadeId(x)).filter(Boolean));
          let liveStaleTombs = 0;
          for (const sc of Object.values(liveRead.store?.scopes || {})) {
            for (const cid of Object.keys(sc?.tombstones || {})) {
              if (!liveNormActiveSet.has(cid)) liveStaleTombs += 1;
            }
          }
          lockedPredictedRemovedCount = liveInfo.orphanCount;
          lockedPredictedRemovedSessions = liveInfo.orphanSessionIds;
          lockedWillMutate = liveInfo.orphanCount > 0 || liveStaleTombs > 0;
        } else if (mode === 'all') {
          const liveInfo = inspectSidebarDecorationsStorage({ ...decorOpts, filePath: decorFilePath, preloadedRead: liveRead });
          lockedPredictedRemovedCount = liveInfo.totalCount;
          lockedPredictedRemovedSessions = Object.keys(liveInfo.bySession).sort();
          lockedWillMutate = liveInfo.totalCount > 0 || liveRead.exists;
        } else {
          const idSet = new Set(targetSessionIds.map((x) => normalizeDecorationCascadeId(x)).filter(Boolean));
          const matchedSet = new Set();
          let matchedCount = 0;
          for (const sc of Object.values(liveRead.store?.scopes || {})) {
            for (const cid of Object.keys(sc?.entries || {})) {
              if (idSet.has(cid)) {
                matchedCount += 1;
                matchedSet.add(cid);
              }
            }
          }
          lockedPredictedRemovedCount = matchedCount;
          lockedPredictedRemovedSessions = Array.from(matchedSet).sort();
          lockedWillMutate = matchedCount > 0;
        }

        if (!lockedWillMutate) {
          lockedEarlyReturn = {
            ok: true,
            action: 'reclaimSidebarDecorations',
            mode,
            txId: null,
            vaultManifestPath: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false,
            _needsPluginStorage: true
          };
          return;
        }

        const liveBeforeStat = await safeLstat(fsp, decorFilePath);
        const lockedBeforeExisted = Boolean(liveBeforeStat && liveBeforeStat.isFile() && !liveBeforeStat.isSymbolicLink());
        const lockedBeforeBytes = lockedBeforeExisted ? (Number(liveBeforeStat.size) || 0) : 0;

        pluginSidebarDecorationsBackup = await backupDecorationsFileToVaultAsync(decorFilePath, blobsDir, {
          mode,
          removedCount: lockedPredictedRemovedCount,
          removedSessionIds: lockedPredictedRemovedSessions
        }, mergedOpts);

        const reclaimPolicy = normalizeReclaimPolicy(mergedOpts);
        const stagingManifestPayload = buildSignedManifestPayload({
          version: 1,
          txId,
          state: 'staging',
          createdAt,
          restoredAt: null,
          totalReclaimedBytes: 0,
          fileCount: 0,
          policy: reclaimPolicy,
          entries: [],
          ...(pluginSidebarDecorationsBackup ? { pluginSidebarDecorationsBackup } : {})
        });
        try {
          await atomicWriteJsonAsync(fsp, manifestPath, stagingManifestPayload, { mode: 0o600, dirMode: 0o700 });
        } catch (stageErr) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          throw stageErr;
        }

        const dispatchOpts = { ...decorOpts, filePath: decorFilePath, cache: false, ...(lockHeld ? { disableLock: true } : {}) };
        if (mode === 'orphans') {
          actionRes = dispatchSidebarDecorationsAction(
            { action: 'pruneOrphans', activeSessionIds: finalActiveSessionIds },
            dispatchOpts
          );
        } else if (mode === 'all') {
          actionRes = dispatchSidebarDecorationsAction(
            { action: 'clearAll', removeFileWhenEmpty: true },
            dispatchOpts
          );
        } else {
          actionRes = dispatchSidebarDecorationsAction(
            { action: 'clearSession', sessionIds: targetSessionIds, removeFileWhenEmpty: true },
            dispatchOpts
          );
        }

        if (!actionRes || actionRes.ok === false) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          lockedEarlyReturn = {
            ok: false,
            action: 'reclaimSidebarDecorations',
            mode,
            errorCode: actionRes?.code || actionRes?.error || 'DECORATIONS_RECLAIM_FAILED',
            error: actionRes?.error || 'DECORATIONS_RECLAIM_FAILED',
            txId: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false
          };
          return;
        }

        const afterBytes = Number(actionRes?.afterBytes ?? actionRes?.fileBytes ?? 0);
        finalReclaimedBytes = Math.max(0, lockedBeforeBytes - afterBytes);
        finalRemovedCount = Number(actionRes?.removedCount) || 0;
        finalRemovedSessionIds = Array.isArray(actionRes?.removedSessionIds) ? actionRes.removedSessionIds : [];
        finalDeletedFileCount = lockedBeforeExisted
          && afterBytes === 0
          && (actionRes.removedFile === true || !fsImpl.existsSync(decorFilePath))
          ? 1
          : 0;

        if (!actionRes.written && finalRemovedCount === 0 && finalDeletedFileCount === 0) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          lockedEarlyReturn = {
            ok: true,
            action: 'reclaimSidebarDecorations',
            mode,
            txId: null,
            vaultManifestPath: null,
            removedCount: 0,
            removedSessionIds: [],
            reclaimedBytes: 0,
            deletedFileCount: 0,
            sidebarDecorationsChanged: false,
            _needsPluginStorage: true
          };
          return;
        }

        if (pluginSidebarDecorationsBackup) {
          pluginSidebarDecorationsBackup.removedCount = finalRemovedCount;
          if (finalRemovedSessionIds.length > 0) {
            pluginSidebarDecorationsBackup.removedSessionIds = finalRemovedSessionIds.slice();
          }
        }

        const manifestPayload = buildSignedManifestPayload({
          version: 1,
          txId,
          state: 'committed',
          createdAt,
          committedAt: Date.now(),
          restoredAt: null,
          totalReclaimedBytes: finalReclaimedBytes,
          fileCount: finalDeletedFileCount,
          policy: reclaimPolicy,
          entries: [],
          ...(pluginSidebarDecorationsBackup ? { pluginSidebarDecorationsBackup } : {})
        });
        try {
          await atomicWriteJsonAsync(fsp, manifestPath, manifestPayload, { mode: 0o600, dirMode: 0o700 });
        } catch (commitErr) {
          let decRollbackOk = true;
          const rollbackErrors = [];
          if (pluginSidebarDecorationsBackup) {
            try {
              decRollbackOk = Boolean(await rollbackPluginDecorationsBackupAsync(
                pluginSidebarDecorationsBackup,
                blobsDir,
                { ...mergedOpts, lockAlreadyHeld: lockHeld }
              ));
              if (!decRollbackOk) rollbackErrors.push(new Error('DECORATIONS_ROLLBACK_FAILED'));
            } catch (rbErr) {
              decRollbackOk = false;
              rollbackErrors.push(rbErr);
            }
          }
          commitErr.rollbackErrors = rollbackErrors;
          if (decRollbackOk) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          } else if (pluginSidebarDecorationsBackup) {
            const partialFallback = buildSignedManifestPayload({
              version: 1,
              txId,
              state: 'partial',
              createdAt,
              committedAt: Date.now(),
              restoredAt: null,
              totalReclaimedBytes: finalReclaimedBytes,
              fileCount: finalDeletedFileCount,
              policy: reclaimPolicy,
              entries: [],
              pluginSidebarDecorationsBackup
            });
            await atomicWriteJsonAsync(fsp, manifestPath, partialFallback, { mode: 0o600, dirMode: 0o700 }).catch(() => { });
          }
          invalidateVaultBytesCache(vaultRoot);
          throw commitErr;
        }
      };

      if (fsImpl === fs && typeof withFileLockAsync === 'function') {
        await withFileLockAsync(
          decorFilePath,
          () => executeAtomicBackupAndMutate(true),
          { timeoutMs: 8000, staleMs: 30000, pollMs: 12 }
        );
      } else {
        await executeAtomicBackupAndMutate(false);
      }

      if (lockedEarlyReturn) {
        invalidateVaultBytesCache(vaultRoot);
        if (lockedEarlyReturn._needsPluginStorage) {
          const { _needsPluginStorage, ...rest } = lockedEarlyReturn;
          const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, finalActiveSessionIds, fsImpl);
          return { ...rest, pluginStorage };
        }
        return lockedEarlyReturn;
      }

      if (txId) {
        await pruneVaultTransactionsAsync(vaultRoot, {
          ...mergedOpts,
          protectTxId: txId
        }).catch(() => { });
      }
      invalidateVaultBytesCache(vaultRoot);
      const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, finalActiveSessionIds, fsImpl);

      return {
        ok: true,
        action: 'reclaimSidebarDecorations',
        mode,
        txId,
        vaultManifestPath: manifestPath,
        removedCount: finalRemovedCount,
        removedSessionIds: finalRemovedSessionIds,
        reclaimedBytes: finalReclaimedBytes,
        deletedFileCount: finalDeletedFileCount,
        clearedAt: Number(actionRes?.clearedAt) || 0,
        sidebarDecorationsChanged: Boolean(actionRes?.written || finalRemovedCount > 0 || finalReclaimedBytes > 0),
        pluginStorage
      };
    } finally {
      await vaultLock.release();
    }
  }

  async function reclaimSessionTempStorage(options = {}) {
    if (!options || options.confirmed !== true) {
      return {
        ok: false,
        errorCode: 'CONFIRMATION_REQUIRED',
        error: '执行存储清理必须显式确认 (confirmed === true)',
        txId: null,
        reclaimedBytes: 0,
        deletedFileCount: 0,
        blockedProtectedCount: 0,
        affectedSessions: []
      };
    }

    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir({ ...baseOptions, ...options }, primaryAppDir);
    const policy = normalizeReclaimPolicy({ ...baseOptions, ...options });

    let blockedProtectedCount = 0;
    if (Array.isArray(options.categories)) {
      for (const reqCat of options.categories) {
        if (reqCat !== 'tempSystemBytes') {
          blockedProtectedCount += 1;
        }
      }
    }
    if (Array.isArray(options.targetRelPaths)) {
      for (const rp of options.targetRelPaths) {
        if (!isAllowedReclaimRelPath(rp)) {
          blockedProtectedCount += 1;
        }
      }
    }

    const targetIds = Array.isArray(options.conversationIds) && options.conversationIds.length > 0
      ? options.conversationIds.map((x) => String(x || '').trim()).filter(isValidConversationId)
      : null;

    if (Array.isArray(options.conversationIds) && options.conversationIds.length > 0 && (!targetIds || targetIds.length === 0)) {
      return {
        ok: false,
        errorCode: 'INVALID_CONVERSATION_IDS',
        error: '未提供有效的目标会话 ID',
        txId: null,
        reclaimedBytes: 0,
        deletedFileCount: 0,
        blockedProtectedCount,
        affectedSessions: []
      };
    }

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...baseOptions, ...options, createVaultDir: true }
    );
    if (!vaultLock.acquired) {
      const isRestoreBusy = vaultLock.holderOp === 'restore';
      return {
        ok: false,
        errorCode: isRestoreBusy ? 'VAULT_OPERATION_IN_PROGRESS' : 'RECLAIM_IN_PROGRESS',
        error: isRestoreBusy
          ? '当前回收站正在执行还原操作，请稍候重试清理'
          : '当前已有存储清理任务正在执行，请稍候重试',
        activeOperation: vaultLock.holderOp || 'reclaim',
        txId: null,
        reclaimedBytes: 0,
        deletedFileCount: 0,
        blockedProtectedCount,
        affectedSessions: []
      };
    }

    try {
      const scanRes = await scanAllSessionsStorage({
        ...options,
        conversationIds: targetIds || undefined
      });

      const optionalRelFilter = Array.isArray(options.targetRelPaths) && options.targetRelPaths.length > 0
        ? new Set(options.targetRelPaths.map(toPosixRelPath).filter(isAllowedReclaimRelPath))
        : null;

      if (options.confirmToken || options.requireConfirmToken === true) {
        const guard = options.safeDeleteGuard || baseOptions.safeDeleteGuard || defaultSafeDeleteGuard;
        const fpTargets = [];
        let fpBytes = 0;
        let fpCount = 0;
        const fpScopes = [];
        for (const sess of scanRes.sessions) {
          const cands = (Array.isArray(sess.reclaimCandidates) ? sess.reclaimCandidates : [])
            .filter((c) => c && (!optionalRelFilter || optionalRelFilter.has(toPosixRelPath(c.relPath))));
          if (cands.length === 0) continue;
          fpScopes.push(sess.conversationId);
          for (const c of cands) {
            const sz = Math.max(0, Number(c.size) || 0);
            fpBytes += sz;
            fpCount += 1;
            fpTargets.push({ id: `${sess.conversationId}/${toPosixRelPath(c.relPath)}`, bytes: sz, subkind: 'temp' });
          }
        }
        const actualFp = computeImpactFingerprint({
          category: 'sessionTemp',
          mode: targetIds ? 'sessions' : 'all',
          itemCount: fpCount,
          reclaimableBytes: fpBytes,
          scopeIds: fpScopes,
          targets: fpTargets
        });
        const tokRes = guard.verifyAndConsumeToken({
          confirmToken: options.confirmToken,
          expectedFingerprint: options.expectedFingerprint,
          actualFingerprint: actualFp,
          category: 'sessionTemp',
          expectedActiveSessionId: options.expectedActiveSessionId,
          currentActiveSessionId: options.currentActiveSessionId
        });
        if (!tokRes.ok) {
          return {
            ok: false,
            errorCode: tokRes.code,
            error: tokRes.error,
            ...(tokRes.reason ? { reason: tokRes.reason } : {}),
            txId: null,
            reclaimedBytes: 0,
            deletedFileCount: 0,
            blockedProtectedCount,
            affectedSessions: []
          };
        }
      }

      const txId = `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
      const txDir = path.join(vaultRoot, txId);
      const blobsDir = path.join(txDir, 'blobs');
      const manifestPath = path.join(txDir, 'manifest.json');

      const stagedEntries = [];
      const stagedFingerprints = new Map();
      let stagedBytes = 0;
      let blobIndex = 0;
      let stagingDirCreated = false;
      const externalT3DirSet = buildExternalT3DirSet(dirs, { ...baseOptions, ...options }, fsImpl);
      const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
      const managedBrainRoots = mutableDirs.map((d) => path.resolve(d, 'brain'));
      const seenStagedCandidateKeys = new Set();

      try {
        for (const sess of scanRes.sessions) {
          const candidates = Array.isArray(sess.reclaimCandidates) ? sess.reclaimCandidates : [];
          if (candidates.length === 0) continue;

          const groupsBySessionDir = new Map();
          for (const cand of candidates) {
            if (!cand || typeof cand !== 'object') continue;
            const rawCandSessionDir = cand.sessionDir || sess.sessionDir;
            if (!rawCandSessionDir) continue;
            const resolvedCandSessionDir = path.resolve(rawCandSessionDir);
            const resolvedCandAppDataDir = path.resolve(
              cand.appDataDir || sess.appDataDir || path.dirname(path.dirname(resolvedCandSessionDir))
            );
            const groupKey = normalizeFsPathForCompare(resolvedCandSessionDir);
            if (!groupsBySessionDir.has(groupKey)) {
              groupsBySessionDir.set(groupKey, {
                appDataDir: resolvedCandAppDataDir,
                sessionDir: resolvedCandSessionDir,
                candidates: []
              });
            }
            groupsBySessionDir.get(groupKey).candidates.push(cand);
          }

          for (const group of groupsBySessionDir.values()) {
            const matchedBrainRoot = managedBrainRoots.find((brainRoot) => {
              const expectedSessionDir = path.resolve(brainRoot, sess.conversationId);
              return isSubPathSafe(brainRoot, group.sessionDir)
                && normalizeFsPathForCompare(group.sessionDir) === normalizeFsPathForCompare(expectedSessionDir);
            });
            if (!matchedBrainRoot) {
              blockedProtectedCount += group.candidates.length;
              continue;
            }
            const groupAppDataDir = path.dirname(matchedBrainRoot);

            for (const cand of group.candidates) {
              const posixRel = toPosixRelPath(cand.relPath);
              if (optionalRelFilter && !optionalRelFilter.has(posixRel)) {
                continue;
              }

              const dedupKey = buildCandidateDedupKey(group.sessionDir, posixRel);
              if (seenStagedCandidateKeys.has(dedupKey)) {
                continue;
              }

              if (!isAllowedReclaimRelPath(posixRel) || isProtectedTranscriptFile(posixRel)) {
                blockedProtectedCount += 1;
                continue;
              }

              const absFilePath = path.join(group.sessionDir, ...posixRel.split('/'));
              if (!isSubPathSafe(group.sessionDir, absFilePath)) {
                blockedProtectedCount += 1;
                continue;
              }

              const preBackupChain = await verifyPathChainNoSymlink(fsp, matchedBrainRoot, absFilePath, {
                requireRootExist: true,
                expectFile: true
              });
              if (!preBackupChain.ok) {
                if (preBackupChain.errorCode === 'SYMLINK_PATH_BLOCKED' || preBackupChain.errorCode === 'PATH_OUTSIDE_ROOT') {
                  blockedProtectedCount += 1;
                }
                continue;
              }

              const liveStat = await safeLstat(fsp, absFilePath);
              if (!liveStat || !liveStat.isFile() || liveStat.isSymbolicLink()) {
                continue;
              }
              const preRealBrainRoot = await safeRealpath(fsp, matchedBrainRoot);
              const preRealTarget = await safeRealpath(fsp, absFilePath);
              if (
                preRealBrainRoot?.symlinkLoop
                || preRealTarget?.symlinkLoop
                || (typeof preRealBrainRoot === 'string' && typeof preRealTarget === 'string' && !isSubPathSafe(preRealBrainRoot, preRealTarget))
              ) {
                blockedProtectedCount += 1;
                continue;
              }
              const liveCheck = {
                relPath: posixRel,
                size: liveStat.size,
                mtimeMs: liveStat.mtimeMs,
                category: 'tempSystemBytes',
                protected: false,
                tempKind: cand.tempKind || classifyTempSystemSubkind(posixRel)
              };
              if (!isTempCandidateReclaimable(liveCheck, policy)) {
                continue;
              }

              let rawBuf;
              try {
                rawBuf = await fsp.readFile(absFilePath);
              } catch (readErr) {
                if (readErr && readErr.code === 'ENOENT') {
                  continue;
                }
                throw readErr;
              }
              const postReadStat = await safeLstat(fsp, absFilePath);
              if (!postReadStat) {
                continue;
              }
              if (postReadStat.isSymbolicLink() || !postReadStat.isFile()) {
                blockedProtectedCount += 1;
                continue;
              }
              const liveFingerprint = captureFileFingerprint(liveStat, preRealBrainRoot, preRealTarget);
              if (rawBuf.length !== liveStat.size || !isFileFingerprintMatching(liveFingerprint, postReadStat)) {
                continue;
              }
              const expectedHash = sha256Buffer(rawBuf);
              const expectedSize = rawBuf.length;

              await fsp.mkdir(blobsDir, { recursive: true });
              stagingDirCreated = true;
              blobIndex += 1;
              const blobFileName = `blob_${String(blobIndex).padStart(5, '0')}.gz`;
              const blobAbsPath = path.join(blobsDir, blobFileName);
              const compressed = await gzipAsync(rawBuf);
              await fsp.writeFile(blobAbsPath, compressed);

              const verifyLimit = resolveGunzipMaxOutputLength(expectedSize, { ...baseOptions, ...options });
              if (!verifyLimit || !verifyLimit.ok) {
                throw new Error(`保险箱备份文件体积超出安全解压上限 (${posixRel})，已中止删除以保护原文件`);
              }
              const verifyCompressed = await fsp.readFile(blobAbsPath);
              const verifyUncompressed = await gunzipAsync(verifyCompressed, {
                maxOutputLength: verifyLimit.maxOutputLength
              });
              const verifyHash = sha256Buffer(verifyUncompressed);
              if (verifyUncompressed.length !== expectedSize || verifyHash !== expectedHash) {
                throw new Error(`保险箱备份哈希校验不一致 (${posixRel})，已中止删除以保护原文件`);
              }

              seenStagedCandidateKeys.add(dedupKey);
              stagedBytes += expectedSize;
              stagedFingerprints.set(blobIndex, liveFingerprint);
              stagedEntries.push({
                index: blobIndex,
                conversationId: sess.conversationId,
                appDataDir: groupAppDataDir,
                sessionDir: group.sessionDir,
                relPath: posixRel,
                originalPath: absFilePath,
                blobFile: blobFileName,
                size: expectedSize,
                mtimeMs: liveStat.mtimeMs,
                tempKind: liveCheck.tempKind,
                sha256: expectedHash
              });

              if (blobIndex % 16 === 0) {
                await yieldEventLoop();
              }
            }
          }
        }
      } catch (stagingErr) {
        if (stagingDirCreated) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
        }
        throw stagingErr;
      }

      const mergedOpts = { ...baseOptions, ...options };
      const includeOrphanBookmarks = options.includeOrphanBookmarks === true;

      if (stagedEntries.length === 0 && !includeOrphanBookmarks) {
        return {
          ok: true,
          txId: null,
          vaultManifestPath: null,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          blockedProtectedCount,
          affectedSessions: [],
          policy
        };
      }

      const createdAt = Date.now();
      if (stagedEntries.length > 0) {
        const stagingManifestPayload = buildSignedManifestPayload({
          version: 1,
          txId,
          state: 'staging',
          createdAt,
          restoredAt: null,
          totalReclaimedBytes: stagedBytes,
          fileCount: stagedEntries.length,
          policy,
          entries: stagedEntries
        });
        try {
          await atomicWriteJsonAsync(fsp, manifestPath, stagingManifestPayload);
        } catch (manifestErr) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          throw manifestErr;
        }
      }

      const committedEntries = [];
      const unusedEntries = [];
      const affectedSessionSet = new Set();
      const deletedBySessionDir = new Map();
      let reclaimedBytes = 0;
      let unlinkFailureError = null;

      for (let i = 0; i < stagedEntries.length; i += 1) {
        const entry = stagedEntries[i];
        const fingerprint = stagedFingerprints.get(entry.index) || null;
        const brainRoot = path.resolve(entry.appDataDir, 'brain');
        const chainCheck = await verifyPathChainNoSymlink(fsp, brainRoot, entry.originalPath, {
          requireRootExist: true,
          expectFile: true
        });
        if (!chainCheck.ok) {
          if (
            chainCheck.errorCode === 'SYMLINK_PATH_BLOCKED'
            || chainCheck.errorCode === 'PATH_OUTSIDE_ROOT'
            || chainCheck.errorCode === 'TARGET_NOT_FILE'
            || chainCheck.errorCode === 'INVALID_PARENT_DIR'
          ) {
            blockedProtectedCount += 1;
          }
          unusedEntries.push(entry);
          continue;
        }

        const preUnlinkStat = await safeLstat(fsp, entry.originalPath);
        if (!preUnlinkStat) {
          unusedEntries.push(entry);
          continue;
        }
        if (preUnlinkStat.isSymbolicLink() || !preUnlinkStat.isFile()) {
          blockedProtectedCount += 1;
          unusedEntries.push(entry);
          continue;
        }

        const curRealBrainRoot = await safeRealpath(fsp, brainRoot);
        const curRealTarget = await safeRealpath(fsp, entry.originalPath);
        if (
          curRealBrainRoot?.symlinkLoop
          || curRealTarget?.symlinkLoop
          || (typeof curRealBrainRoot === 'string' && typeof curRealTarget === 'string' && !isSubPathSafe(curRealBrainRoot, curRealTarget))
          || (
            fingerprint?.realBrainRoot
            && typeof curRealBrainRoot === 'string'
            && normalizeFsPathForCompare(curRealBrainRoot) !== normalizeFsPathForCompare(fingerprint.realBrainRoot)
          )
          || (
            fingerprint?.realTargetPath
            && typeof curRealTarget === 'string'
            && normalizeFsPathForCompare(curRealTarget) !== normalizeFsPathForCompare(fingerprint.realTargetPath)
          )
        ) {
          blockedProtectedCount += 1;
          unusedEntries.push(entry);
          continue;
        }

        if (fingerprint && !isFileFingerprintMatching(fingerprint, preUnlinkStat)) {
          blockedProtectedCount += 1;
          unusedEntries.push(entry);
          continue;
        }

        try {
          await fsp.unlink(entry.originalPath);
        } catch (unlinkErr) {
          if (unlinkErr && unlinkErr.code === 'ENOENT') {
            unusedEntries.push(entry);
            continue;
          }
          unlinkFailureError = unlinkErr;
          for (let j = i; j < stagedEntries.length; j += 1) {
            unusedEntries.push(stagedEntries[j]);
          }
          break;
        }

        committedEntries.push(entry);
        reclaimedBytes += entry.size;
        affectedSessionSet.add(entry.conversationId);
        const sessionDirKey = normalizeFsPathForCompare(entry.sessionDir);
        if (!deletedBySessionDir.has(sessionDirKey)) {
          deletedBySessionDir.set(sessionDirKey, {
            sessionDir: entry.sessionDir,
            relPaths: []
          });
        }
        deletedBySessionDir.get(sessionDirKey).relPaths.push(entry.relPath);

        if ((i + 1) % 16 === 0) {
          await yieldEventLoop();
        }
      }

      let pluginBookmarkBackup = null;
      let unusedBookmarkBlob = null;
      let removedBookmarkCount = 0;
      let bookmarksAfterReclaim = null;
      let orphanBookmarkReclaimedBytes = 0;
      let bookmarksMutatedInTx = false;
      let bookmarkPhaseError = null;
      let manifestCommittedInBookmarkLock = false;
      let rollbackHandledInBookmarkLock = false;
      let orphanBookmarksSkippedReason = null;

      if (!unlinkFailureError && includeOrphanBookmarks) {
        const bmOpts = resolvePluginBookmarksOptions(mergedOpts, primaryAppDir, fsImpl);
        const bmFilePath = resolveBookmarksFilePath(bmOpts);
        const preSafety = await verifyBookmarkParentNoSymlinkAsync(bmFilePath, { checkLockFile: true });
        if (!preSafety.ok) {
          if (preSafety.errorCode === 'SYMLINK_PATH_BLOCKED') {
            blockedProtectedCount += 1;
          }
          orphanBookmarksSkippedReason = preSafety.errorCode || 'BOOKMARK_PATH_UNSAFE';
        } else {
          const preStat = await safeLstat(fsp, bmFilePath);
          if (preStat && preStat.isFile() && !preStat.isSymbolicLink()) {
            const executeAtomicBookmarkOrphanPrune = async (lockHeld) => {
              const innerSafety = await verifyBookmarkParentNoSymlinkAsync(bmFilePath);
              if (!innerSafety.ok) {
                if (innerSafety.errorCode === 'SYMLINK_PATH_BLOCKED') {
                  blockedProtectedCount += 1;
                }
                orphanBookmarksSkippedReason = innerSafety.errorCode || 'BOOKMARK_PATH_UNSAFE';
                return;
              }
              const bmRead = readSessionBookmarksStoreSync({
                ...bmOpts,
                filePath: bmFilePath,
                cache: false
              });
              if (bmRead.symlinkBlocked) {
                blockedProtectedCount += 1;
                orphanBookmarksSkippedReason = 'SYMLINK_PATH_BLOCKED';
                return;
              }
              if (!bmRead.exists) {
                return;
              }
              if (!bmRead.readOk) {
                if (bmRead.corrupted) {
                  orphanBookmarksSkippedReason = 'CORRUPTED_JSON';
                  return;
                }
                const readErr = new Error(bmRead.readError || 'BOOKMARKS_STORE_READ_FAILED');
                readErr.code = bmRead.readCode || 'BOOKMARKS_STORE_READ_FAILED';
                throw readErr;
              }
              if (!Array.isArray(bmRead.store?.bookmarks) || bmRead.store.bookmarks.length === 0) {
                return;
              }

              const liveDiscovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
                ...mergedOpts,
                hasPersistedBookmarks: true
              });
              if (!liveDiscovery.reliable) {
                orphanBookmarksSkippedReason = 'ACTIVE_SESSIONS_DISCOVERY_FAILED';
                return;
              }

              const bmInfo = inspectSessionBookmarksStorage({
                ...bmOpts,
                filePath: bmFilePath,
                preloadedRead: bmRead,
                activeSessionIds: liveDiscovery.activeIds
              });
              if (bmInfo.orphanCount <= 0) {
                return;
              }

              const lockedBeforeBytes = bmRead.fileBytes;
              stagingDirCreated = true;
              const backup = await backupBookmarksFileToVaultAsync(bmFilePath, blobsDir, {
                mode: 'orphans',
                removedCount: bmInfo.orphanCount,
                removedSessionIds: bmInfo.orphanSessionIds
              }, mergedOpts);
              if (!backup) {
                return;
              }

              const updatedStagingManifest = buildSignedManifestPayload({
                version: 1,
                txId,
                state: 'staging',
                createdAt,
                restoredAt: null,
                totalReclaimedBytes: reclaimedBytes,
                fileCount: committedEntries.length,
                policy,
                entries: committedEntries,
                pluginBookmarkBackup: backup
              });
              try {
                await atomicWriteJsonAsync(fsp, manifestPath, updatedStagingManifest);
              } catch (stageErr) {
                await fsp.unlink(path.join(blobsDir, backup.blobFile)).catch(() => { });
                throw stageErr;
              }

              const pruneRes = dispatchSessionBookmarksAction(
                { action: 'pruneOrphans', activeSessionIds: liveDiscovery.activeIds },
                {
                  ...bmOpts,
                  filePath: bmFilePath,
                  cache: false,
                  ...(lockHeld ? { disableLock: true } : {})
                }
              );
              if (!pruneRes || pruneRes.ok === false) {
                await fsp.unlink(path.join(blobsDir, backup.blobFile)).catch(() => { });
                const pruneErr = new Error(pruneRes?.error || 'BOOKMARKS_PRUNE_FAILED');
                pruneErr.code = pruneRes?.code || pruneRes?.error || 'BOOKMARKS_PRUNE_FAILED';
                throw pruneErr;
              }

              if (pruneRes.written || (Number(pruneRes.removedCount) || 0) > 0) {
                removedBookmarkCount = Number(pruneRes.removedCount) || 0;
                bookmarksAfterReclaim = Array.isArray(pruneRes.bookmarks) ? pruneRes.bookmarks : [];
                orphanBookmarkReclaimedBytes = Math.max(
                  0,
                  lockedBeforeBytes - Number(pruneRes.afterBytes ?? pruneRes.fileBytes ?? 0)
                );
                reclaimedBytes += orphanBookmarkReclaimedBytes;
                bookmarksMutatedInTx = true;
                backup.removedCount = removedBookmarkCount;
                if (Array.isArray(pruneRes.removedBookmarks) && pruneRes.removedBookmarks.length > 0) {
                  backup.removedSessionIds = Array.from(
                    new Set(pruneRes.removedBookmarks.map((b) => b.cascadeId).filter(Boolean))
                  ).sort();
                }
                pluginBookmarkBackup = backup;

                const committedInLockPayload = buildSignedManifestPayload({
                  version: 1,
                  txId,
                  state: 'committed',
                  createdAt,
                  committedAt: Date.now(),
                  restoredAt: null,
                  totalReclaimedBytes: reclaimedBytes,
                  fileCount: committedEntries.length,
                  policy,
                  entries: committedEntries,
                  pluginBookmarkBackup: backup
                });
                try {
                  await atomicWriteJsonAsync(fsp, manifestPath, committedInLockPayload);
                  manifestCommittedInBookmarkLock = true;
                } catch (manifestErr) {
                  const { failures: tempRollbackErrors, unrecoveredEntries } = await rollbackUnpublishedReclaimDetailed(
                    committedEntries, blobsDir, mergedOpts
                  );
                  const rollbackErrors = [...tempRollbackErrors];
                  let bmRollbackOk = true;
                  try {
                    bmRollbackOk = Boolean(await rollbackPluginBookmarkBackupAsync(
                      backup,
                      blobsDir,
                      { ...mergedOpts, lockAlreadyHeld: lockHeld }
                    ));
                    if (!bmRollbackOk) rollbackErrors.push(new Error('BOOKMARK_ROLLBACK_FAILED'));
                  } catch (bmRbErr) {
                    bmRollbackOk = false;
                    rollbackErrors.push(bmRbErr);
                  }
                  manifestErr.rollbackErrors = rollbackErrors;
                  if (rollbackErrors.length === 0 && bmRollbackOk && stagingDirCreated) {
                    await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
                  } else if (unrecoveredEntries.length > 0 || !bmRollbackOk) {
                    const unrecoveredBytes = unrecoveredEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0)
                      + (!bmRollbackOk ? orphanBookmarkReclaimedBytes : 0);
                    const partialFallback = buildSignedManifestPayload({
                      version: 1,
                      txId,
                      state: 'partial',
                      createdAt,
                      committedAt: Date.now(),
                      restoredAt: null,
                      totalReclaimedBytes: unrecoveredBytes,
                      fileCount: unrecoveredEntries.length,
                      policy,
                      entries: unrecoveredEntries,
                      ...(!bmRollbackOk ? { pluginBookmarkBackup: backup } : {})
                    });
                    await atomicWriteJsonAsync(fsp, manifestPath, partialFallback).catch(() => { });
                  }
                  rollbackHandledInBookmarkLock = true;
                  throw manifestErr;
                }
              } else {
                unusedBookmarkBlob = backup.blobFile;
              }
            };

            try {
              if (fsImpl === fs && typeof withFileLockAsync === 'function') {
                await withFileLockAsync(
                  bmFilePath,
                  () => executeAtomicBookmarkOrphanPrune(true),
                  { timeoutMs: 8000, staleMs: 30000, pollMs: 12 }
                );
              } else {
                await executeAtomicBookmarkOrphanPrune(false);
              }
            } catch (bmErr) {
              bookmarkPhaseError = bmErr;
            }
          }
        }
      }

      if (bookmarkPhaseError) {
        if (rollbackHandledInBookmarkLock) {
          for (const cid of affectedSessionSet) invalidateSessionCache(cid);
          invalidateVaultBytesCache(vaultRoot);
          await flushCache({ ...options, force: true }).catch(() => { });
          throw bookmarkPhaseError;
        }
        if (committedEntries.length === 0 && !bookmarksMutatedInTx) {
          if (stagingDirCreated) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          }
          invalidateVaultBytesCache(vaultRoot);
          throw bookmarkPhaseError;
        }
        const { failures: tempRollbackErrors, unrecoveredEntries } = await rollbackUnpublishedReclaimDetailed(
          committedEntries, blobsDir, mergedOpts
        );
        const rollbackErrors = [...tempRollbackErrors];
        let bmRollbackOk = true;
        if (bookmarksMutatedInTx && pluginBookmarkBackup) {
          try {
            bmRollbackOk = Boolean(await rollbackPluginBookmarkBackupAsync(pluginBookmarkBackup, blobsDir, mergedOpts));
            if (!bmRollbackOk) rollbackErrors.push(new Error('BOOKMARK_ROLLBACK_FAILED'));
          } catch (bmRbErr) {
            bmRollbackOk = false;
            rollbackErrors.push(bmRbErr);
          }
        }
        bookmarkPhaseError.rollbackErrors = rollbackErrors;
        if (rollbackErrors.length === 0 && bmRollbackOk && stagingDirCreated) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
        } else if (unrecoveredEntries.length > 0 || (!bmRollbackOk && bookmarksMutatedInTx && pluginBookmarkBackup)) {
          const unrecoveredBytes = unrecoveredEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0)
            + (!bmRollbackOk && bookmarksMutatedInTx ? orphanBookmarkReclaimedBytes : 0);
          const partialFallback = buildSignedManifestPayload({
            version: 1,
            txId,
            state: 'partial',
            createdAt,
            committedAt: Date.now(),
            restoredAt: null,
            totalReclaimedBytes: unrecoveredBytes,
            fileCount: unrecoveredEntries.length,
            policy,
            entries: unrecoveredEntries,
            ...(!bmRollbackOk && bookmarksMutatedInTx && pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
          });
          await atomicWriteJsonAsync(fsp, manifestPath, partialFallback).catch(() => { });
        }
        for (const cid of affectedSessionSet) invalidateSessionCache(cid);
        invalidateVaultBytesCache(vaultRoot);
        await flushCache({ ...options, force: true }).catch(() => { });
        throw bookmarkPhaseError;
      }

      if (unlinkFailureError) {
        if (committedEntries.length === 0 && !bookmarksMutatedInTx) {
          if (stagingDirCreated) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          }
          invalidateVaultBytesCache(vaultRoot);
          throw unlinkFailureError;
        }
        try {
          const partialManifestPayload = buildSignedManifestPayload({
            version: 1,
            txId,
            state: 'partial',
            createdAt,
            committedAt: Date.now(),
            restoredAt: null,
            totalReclaimedBytes: reclaimedBytes,
            fileCount: committedEntries.length,
            policy,
            entries: committedEntries,
            ...(bookmarksMutatedInTx && pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
          });
          await atomicWriteJsonAsync(fsp, manifestPath, partialManifestPayload);
          for (const unused of unusedEntries) {
            await fsp.unlink(path.join(blobsDir, unused.blobFile)).catch(() => { });
          }
        } catch (manifestErr) {
          unlinkFailureError.manifestError = manifestErr;
        }
        for (const group of deletedBySessionDir.values()) {
          await pruneEmptyTempSubdirs(group.sessionDir, group.relPaths).catch(() => { });
        }
        for (const cid of affectedSessionSet) {
          invalidateSessionCache(cid);
        }
        invalidateVaultBytesCache(vaultRoot);
        await flushCache({ ...options, force: true }).catch(() => { });
        throw unlinkFailureError;
      }

      if (committedEntries.length === 0 && !bookmarksMutatedInTx) {
        if (stagingDirCreated) {
          await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
        }
        invalidateVaultBytesCache(vaultRoot);
        return {
          ok: true,
          txId: null,
          vaultManifestPath: null,
          reclaimedBytes: 0,
          deletedFileCount: 0,
          blockedProtectedCount,
          affectedSessions: [],
          ...(orphanBookmarksSkippedReason ? { orphanBookmarksSkippedReason } : {}),
          policy
        };
      }

      if (!manifestCommittedInBookmarkLock) {
        const committedManifestPayload = buildSignedManifestPayload({
          version: 1,
          txId,
          state: 'committed',
          createdAt,
          committedAt: Date.now(),
          restoredAt: null,
          totalReclaimedBytes: reclaimedBytes,
          fileCount: committedEntries.length,
          policy,
          entries: committedEntries,
          ...(bookmarksMutatedInTx && pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
        });
        try {
          await atomicWriteJsonAsync(fsp, manifestPath, committedManifestPayload);
        } catch (manifestErr) {
          const { failures: tempRollbackErrors, unrecoveredEntries } = await rollbackUnpublishedReclaimDetailed(
            committedEntries, blobsDir, mergedOpts
          );
          const rollbackErrors = [...tempRollbackErrors];
          let bmRollbackOk = true;
          if (bookmarksMutatedInTx && pluginBookmarkBackup) {
            try {
              bmRollbackOk = Boolean(await rollbackPluginBookmarkBackupAsync(pluginBookmarkBackup, blobsDir, mergedOpts));
              if (!bmRollbackOk) rollbackErrors.push(new Error('BOOKMARK_ROLLBACK_FAILED'));
            } catch (bmRbErr) {
              bmRollbackOk = false;
              rollbackErrors.push(bmRbErr);
            }
          }
          manifestErr.rollbackErrors = rollbackErrors;
          if (rollbackErrors.length === 0 && bmRollbackOk && stagingDirCreated) {
            await fsp.rm(txDir, { recursive: true, force: true }).catch(() => { });
          } else if (unrecoveredEntries.length > 0 || (!bmRollbackOk && bookmarksMutatedInTx && pluginBookmarkBackup)) {
            const unrecoveredBytes = unrecoveredEntries.reduce((acc, e) => acc + (Number(e.size) || 0), 0)
              + (!bmRollbackOk && bookmarksMutatedInTx ? orphanBookmarkReclaimedBytes : 0);
            const partialFallback = buildSignedManifestPayload({
              version: 1,
              txId,
              state: 'partial',
              createdAt,
              committedAt: Date.now(),
              restoredAt: null,
              totalReclaimedBytes: unrecoveredBytes,
              fileCount: unrecoveredEntries.length,
              policy,
              entries: unrecoveredEntries,
              ...(!bmRollbackOk && bookmarksMutatedInTx && pluginBookmarkBackup ? { pluginBookmarkBackup } : {})
            });
            await atomicWriteJsonAsync(fsp, manifestPath, partialFallback).catch(() => { });
          }
          for (const cid of affectedSessionSet) invalidateSessionCache(cid);
          invalidateVaultBytesCache(vaultRoot);
          throw manifestErr;
        }
      }

      for (const group of deletedBySessionDir.values()) {
        await pruneEmptyTempSubdirs(group.sessionDir, group.relPaths);
      }

      for (const unused of unusedEntries) {
        await fsp.unlink(path.join(blobsDir, unused.blobFile)).catch(() => { });
      }
      if (unusedBookmarkBlob) {
        await fsp.unlink(path.join(blobsDir, unusedBookmarkBlob)).catch(() => { });
      }

      for (const cid of affectedSessionSet) {
        invalidateSessionCache(cid);
      }
      await pruneVaultTransactionsAsync(vaultRoot, {
        ...baseOptions,
        ...options,
        protectTxId: txId
      }).catch(() => { });
      invalidateVaultBytesCache(vaultRoot);
      await flushCache({ ...options, force: true });

      return {
        ok: true,
        txId,
        vaultManifestPath: manifestPath,
        reclaimedBytes,
        deletedFileCount: committedEntries.length,
        blockedProtectedCount,
        affectedSessions: Array.from(affectedSessionSet),
        ...(orphanBookmarksSkippedReason ? { orphanBookmarksSkippedReason } : {}),
        ...(bookmarksMutatedInTx && pluginBookmarkBackup ? {
          removedBookmarkCount,
          bookmarksChanged: true,
          bookmarks: bookmarksAfterReclaim
        } : {}),
        policy
      };
    } finally {
      await vaultLock.release();
    }
  }

  async function inspectStagingRecoveryEntriesAsync(txDir, manifest, managedBrainRoots, options = {}) {
    const cleanTxId = typeof manifest?.txId === 'string' ? manifest.txId.trim() : '';
    const state = typeof manifest?.state === 'string' ? manifest.state.trim() : '';
    if (!cleanTxId || state !== 'staging' || !Array.isArray(manifest.entries) || manifest.entries.length === 0) {
      return {
        recoverable: false,
        reason: 'NO_STAGED_ENTRIES',
        missingCount: 0,
        existingCount: 0,
        missingBytes: 0,
        missingKeys: new Set()
      };
    }

    const prevRestoredAt = Number(manifest.restoredAt);
    if (Number.isFinite(prevRestoredAt) && prevRestoredAt > 0) {
      return {
        recoverable: false,
        reason: 'ALREADY_RESTORED',
        missingCount: 0,
        existingCount: 0,
        missingBytes: 0,
        missingKeys: new Set()
      };
    }

    if (typeof manifest.manifestHash !== 'string' || !manifest.manifestHash.trim()) {
      return {
        recoverable: false,
        reason: 'MANIFEST_HASH_MISMATCH',
        missingCount: 0,
        existingCount: 0,
        missingBytes: 0,
        missingKeys: new Set()
      };
    }
    const expectedManifestHash = sha256Buffer(Buffer.from(JSON.stringify(buildCanonicalManifestCore(manifest)), 'utf8'));
    if (expectedManifestHash !== manifest.manifestHash) {
      return {
        recoverable: false,
        reason: 'MANIFEST_HASH_MISMATCH',
        missingCount: 0,
        existingCount: 0,
        missingBytes: 0,
        missingKeys: new Set()
      };
    }

    const blobsDir = path.join(txDir, 'blobs');
    const blobsDirCheck = await verifyPathChainNoSymlink(fsp, txDir, blobsDir, {
      requireRootExist: true,
      expectDir: true
    });
    if (!blobsDirCheck.ok) {
      return {
        recoverable: false,
        reason: blobsDirCheck.errorCode || 'VAULT_PATH_UNSAFE',
        missingCount: 0,
        existingCount: 0,
        missingBytes: 0,
        missingKeys: new Set()
      };
    }

    let missingCount = 0;
    let existingCount = 0;
    let missingBytes = 0;
    const missingKeys = new Set();
    const seenKeys = new Set();

    for (let i = 0; i < manifest.entries.length; i += 1) {
      const entry = manifest.entries[i];
      if (!entry || typeof entry !== 'object') continue;
      const entryCid = String(entry.conversationId || '').trim();
      if (!isValidConversationId(entryCid)) continue;
      if (typeof entry.sessionDir !== 'string' || !entry.sessionDir.trim()) continue;

      const resolvedSessionDir = path.resolve(entry.sessionDir);
      const matchedBrainRoot = managedBrainRoots.find((brainRoot) => {
        const expectedSessionDir = path.resolve(brainRoot, entryCid);
        return isSubPathSafe(brainRoot, resolvedSessionDir)
          && normalizeFsPathForCompare(resolvedSessionDir) === normalizeFsPathForCompare(expectedSessionDir);
      });
      if (!matchedBrainRoot) continue;

      const posixRel = toPosixRelPath(entry.relPath);
      if (!isAllowedReclaimRelPath(posixRel) || isProtectedTranscriptFile(posixRel)) continue;

      const targetAbs = path.join(resolvedSessionDir, ...posixRel.split('/'));
      if (!isSubPathSafe(resolvedSessionDir, targetAbs)) continue;

      const dedupKey = buildCandidateDedupKey(resolvedSessionDir, posixRel);
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      const targetStat = await safeLstat(fsp, targetAbs);
      if (targetStat) {
        existingCount += 1;
        continue;
      }

      const targetChain = await verifyPathChainNoSymlink(fsp, matchedBrainRoot, targetAbs, {
        expectFile: true
      });
      if (!targetChain.ok) continue;

      const rawBlobFile = String(entry.blobFile || '').trim();
      const blobFileName = path.basename(rawBlobFile);
      if (!blobFileName || blobFileName !== rawBlobFile) continue;
      const blobAbs = path.join(blobsDir, blobFileName);
      if (!isSubPathSafe(blobsDir, blobAbs)) continue;
      const blobStat = await safeLstat(fsp, blobAbs);
      if (!blobStat || blobStat.isSymbolicLink() || !blobStat.isFile()) continue;

      const outputLimit = resolveGunzipMaxOutputLength(entry.size, { ...baseOptions, ...options });
      if (!outputLimit || !outputLimit.ok) continue;

      missingCount += 1;
      missingBytes += Math.max(0, Number(entry.size) || 0);
      missingKeys.add(dedupKey);
    }

    return {
      recoverable: missingCount > 0,
      reason: missingCount > 0 ? 'RECOVERABLE_MISSING_FILES' : 'ALL_FILES_PRESENT',
      missingCount,
      existingCount,
      missingBytes,
      missingKeys
    };
  }

  async function restoreReclaimedStorage(txId, options = {}) {
    const cleanTxId = String(txId || '').trim();
    if (!isValidTxId(cleanTxId)) {
      return {
        ok: false,
        errorCode: 'INVALID_TX_ID',
        error: `无效的还原事务 ID: ${cleanTxId}`,
        txId: cleanTxId,
        restoredBytes: 0,
        restoredFileCount: 0
      };
    }

    const dirs = resolveAppDataDirs({ ...baseOptions, ...options });
    const managedBrainRoots = dirs.map((d) => path.resolve(d, 'brain'));
    const vaultRoot = resolveVaultRootDir({ ...baseOptions, ...options }, dirs[0] || '');

    const vaultLock = options._vaultLockAlreadyHeld === true
      ? { acquired: true, release: async () => { } }
      : await acquireVaultOperationLock(
          fsp,
          vaultRoot,
          { op: 'restore', txId: cleanTxId },
          { ...baseOptions, ...options, createVaultDir: false }
        );
    if (!vaultLock.acquired) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || '保险箱路径安全校验未通过',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }
      if (vaultLock.errorCode === 'VAULT_DIR_MISSING') {
        return {
          ok: false,
          errorCode: 'TX_NOT_FOUND',
          error: `未找到清理事务记录: ${cleanTxId}`,
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }
      const isReclaimBusy = vaultLock.holderOp === 'reclaim';
      return {
        ok: false,
        errorCode: isReclaimBusy ? 'VAULT_OPERATION_IN_PROGRESS' : 'TX_RESTORE_IN_PROGRESS',
        error: isReclaimBusy
          ? '当前回收站正在执行清理操作，请稍候重试还原'
          : `事务 ${cleanTxId} 正在还原中`,
        activeOperation: vaultLock.holderOp || 'restore',
        txId: cleanTxId,
        restoredBytes: 0,
        restoredFileCount: 0
      };
    }

    try {
      const txDir = path.join(vaultRoot, cleanTxId);
      if (!isSubPathSafe(vaultRoot, txDir)) {
        return {
          ok: false,
          errorCode: 'VAULT_PATH_UNSAFE',
          error: '保险箱事务路径越界拦截',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const txChainCheck = await verifyPathChainNoSymlink(fsp, vaultRoot, txDir, {
        requireRootExist: true,
        expectDir: true
      });
      if (!txChainCheck.ok) {
        return {
          ok: false,
          errorCode: txChainCheck.errorCode === 'SYMLINK_PATH_BLOCKED' ? 'SYMLINK_PATH_BLOCKED' : 'VAULT_PATH_UNSAFE',
          error: '保险箱事务目录安全校验未通过',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const manifestPath = path.join(txDir, 'manifest.json');
      const manifestStat = await safeLstat(fsp, manifestPath);
      if (manifestStat && (manifestStat.isSymbolicLink() || !manifestStat.isFile())) {
        return {
          ok: false,
          errorCode: manifestStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'VAULT_PATH_UNSAFE',
          error: '保险箱清单路径安全校验未通过',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const manifest = await readJsonIfExistsAsync(fsp, manifestPath);
      if (!manifest || manifest.txId !== cleanTxId || !Array.isArray(manifest.entries)) {
        return {
          ok: false,
          errorCode: 'TX_NOT_FOUND',
          error: `未找到事务 ${cleanTxId} 的备份清单`,
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      if (typeof manifest.manifestHash !== 'string' || !manifest.manifestHash.trim()) {
        return {
          ok: false,
          errorCode: 'MANIFEST_HASH_MISMATCH',
          error: '保险箱备份清单缺少完整性校验哈希',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const expectedManifestHash = sha256Buffer(Buffer.from(JSON.stringify(buildCanonicalManifestCore(manifest)), 'utf8'));
      if (expectedManifestHash !== manifest.manifestHash) {
        return {
          ok: false,
          errorCode: 'MANIFEST_HASH_MISMATCH',
          error: '保险箱备份清单完整性校验未通过',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const manifestState = typeof manifest.state === 'string' ? manifest.state.trim() : '';
      const isStagingState = manifestState === 'staging';
      if (!RESTORABLE_MANIFEST_STATES.has(manifestState) && !isStagingState) {
        return {
          ok: false,
          errorCode: 'TX_STATE_NOT_RESTORABLE',
          error: `事务 ${cleanTxId} 状态 (${manifestState || 'unknown'}) 不允许执行还原`,
          txId: cleanTxId,
          state: manifestState || 'unknown',
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const prevRestoredAt = Number(manifest.restoredAt);
      if (Number.isFinite(prevRestoredAt) && prevRestoredAt > 0) {
        return {
          ok: false,
          alreadyRestored: true,
          errorCode: 'TX_ALREADY_RESTORED',
          error: `事务 ${cleanTxId} 已完成还原，跳过重复还原`,
          txId: cleanTxId,
          restoredAt: prevRestoredAt,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      if (isStagingState && manifest.entries.length === 0) {
        return {
          ok: false,
          errorCode: 'TX_STATE_STAGING_NOT_RESTORABLE',
          error: `事务 ${cleanTxId} 处于未提交的 staging 崩溃残留状态，原文件未被删除，已拒绝还原以防覆盖最新文件`,
          txId: cleanTxId,
          state: 'staging',
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const blobsDir = path.join(txDir, 'blobs');
      const blobsDirCheck = await verifyPathChainNoSymlink(fsp, txDir, blobsDir, {
        requireRootExist: true,
        expectDir: true
      });
      if (!blobsDirCheck.ok) {
        return {
          ok: false,
          errorCode: blobsDirCheck.errorCode === 'SYMLINK_PATH_BLOCKED' ? 'SYMLINK_PATH_BLOCKED' : 'VAULT_PATH_UNSAFE',
          error: '保险箱数据块目录安全校验未通过',
          txId: cleanTxId,
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const validatedEntries = [];
      const seenRestoreKeys = new Set();
      let skippedExistingCount = 0;
      for (let i = 0; i < manifest.entries.length; i += 1) {
        const entry = manifest.entries[i];
        if (!entry || typeof entry !== 'object') {
          return {
            ok: false,
            errorCode: 'INVALID_MANIFEST_ENTRY',
            error: `无效的还原清单项 #${i}`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const entryCid = String(entry.conversationId || '').trim();
        if (!isValidConversationId(entryCid)) {
          return {
            ok: false,
            errorCode: 'INVALID_CONVERSATION_ID',
            error: `还原清单包含非法会话 ID (${entryCid})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        if (typeof entry.sessionDir !== 'string' || !entry.sessionDir.trim()) {
          return {
            ok: false,
            errorCode: 'SESSION_DIR_OUTSIDE_MANAGED_BRAIN',
            error: `还原会话目录缺失 (${entryCid})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const resolvedSessionDir = path.resolve(entry.sessionDir);
        const matchedBrainRoot = managedBrainRoots.find((brainRoot) => {
          const expectedSessionDir = path.resolve(brainRoot, entryCid);
          return isSubPathSafe(brainRoot, resolvedSessionDir)
            && normalizeFsPathForCompare(resolvedSessionDir) === normalizeFsPathForCompare(expectedSessionDir);
        });
        if (!matchedBrainRoot) {
          return {
            ok: false,
            errorCode: 'SESSION_DIR_OUTSIDE_MANAGED_BRAIN',
            error: `还原会话目录不在当前受管 brain 根目录下 (${entryCid})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const posixRel = toPosixRelPath(entry.relPath);
        if (!isAllowedReclaimRelPath(posixRel) || isProtectedTranscriptFile(posixRel)) {
          return {
            ok: false,
            errorCode: 'RESTORE_PATH_NOT_ALLOWED',
            error: `还原目标路径不被允许 (${posixRel})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const targetAbs = path.join(resolvedSessionDir, ...posixRel.split('/'));
        if (!isSubPathSafe(resolvedSessionDir, targetAbs)) {
          return {
            ok: false,
            errorCode: 'RESTORE_PATH_UNSAFE',
            error: `还原目标路径越界 (${posixRel})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const chainCheck = await verifyPathChainNoSymlink(fsp, matchedBrainRoot, targetAbs, {
          expectFile: true
        });
        if (!chainCheck.ok) {
          return {
            ok: false,
            errorCode: chainCheck.errorCode,
            error: `还原路径安全链校验未通过 (${posixRel})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const restoreKey = buildCandidateDedupKey(resolvedSessionDir, posixRel);
        if (seenRestoreKeys.has(restoreKey)) {
          continue;
        }
        seenRestoreKeys.add(restoreKey);

        if (isStagingState) {
          const existingTargetStat = await safeLstat(fsp, targetAbs);
          if (existingTargetStat) {
            if (existingTargetStat.isSymbolicLink() || !existingTargetStat.isFile()) {
              return {
                ok: false,
                errorCode: existingTargetStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'TARGET_NOT_FILE',
                error: `还原目标文件异常拦截 (${posixRel})`,
                txId: cleanTxId,
                restoredBytes: 0,
                restoredFileCount: 0
              };
            }
            skippedExistingCount += 1;
            continue;
          }
        }

        const rawBlobFile = String(entry.blobFile || '').trim();
        const blobFileName = path.basename(rawBlobFile);
        if (!blobFileName || blobFileName !== rawBlobFile) {
          return {
            ok: false,
            errorCode: 'VAULT_PATH_UNSAFE',
            error: `备份块文件名非法 (${rawBlobFile})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }
        const blobAbs = path.join(blobsDir, blobFileName);
        if (!isSubPathSafe(blobsDir, blobAbs)) {
          return {
            ok: false,
            errorCode: 'VAULT_PATH_UNSAFE',
            error: `备份块路径越界 (${rawBlobFile})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }
        const blobStat = await safeLstat(fsp, blobAbs);
        if (!blobStat || blobStat.isSymbolicLink() || !blobStat.isFile()) {
          return {
            ok: false,
            errorCode: blobStat && blobStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'VAULT_BLOB_MISSING',
            error: `备份块安全校验未通过 (${rawBlobFile})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        const outputLimitInfo = resolveGunzipMaxOutputLength(entry.size, { ...baseOptions, ...options });
        if (!outputLimitInfo) {
          return {
            ok: false,
            errorCode: 'INVALID_MANIFEST_ENTRY',
            error: `还原清单项文件体积非法 (${posixRel})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }
        if (!outputLimitInfo.ok) {
          return {
            ok: false,
            errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            error: `备份块声明体积 (${outputLimitInfo.declaredSize}) 超过安全解压上限 (${outputLimitInfo.hardMax}) (${posixRel})`,
            txId: cleanTxId,
            restoredBytes: 0,
            restoredFileCount: 0
          };
        }

        validatedEntries.push({
          entry,
          entryCid,
          matchedBrainRoot,
          resolvedSessionDir,
          posixRel,
          targetAbs,
          blobAbs,
          maxOutputLength: outputLimitInfo.maxOutputLength
        });
      }

      if (isStagingState && validatedEntries.length === 0) {
        return {
          ok: false,
          errorCode: 'TX_STATE_STAGING_NOT_RESTORABLE',
          error: `事务 ${cleanTxId} 处于未提交的 staging 崩溃残留状态，原文件未被删除，已拒绝还原以防覆盖最新文件`,
          txId: cleanTxId,
          state: 'staging',
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      const restoreGroupsBySessionDir = new Map();
      for (const item of validatedEntries) {
        const groupKey = normalizeFsPathForCompare(item.resolvedSessionDir);
        if (!restoreGroupsBySessionDir.has(groupKey)) {
          restoreGroupsBySessionDir.set(groupKey, []);
        }
        restoreGroupsBySessionDir.get(groupKey).push(item);
      }

      let restoredBytes = 0;
      let restoredFileCount = 0;
      const restoredSessionSet = new Set();
      const restoredSessionDirMap = new Map();
      let restoreOpIndex = 0;

      for (const groupItems of restoreGroupsBySessionDir.values()) {
        for (const item of groupItems) {
          const { entry, entryCid, matchedBrainRoot, resolvedSessionDir, posixRel, targetAbs, blobAbs, maxOutputLength } = item;

          const compressedBuf = await fsp.readFile(blobAbs);
          let restoredBuf;
          try {
            restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength });
          } catch (decompressErr) {
            if (decompressErr && decompressErr.code === 'ERR_BUFFER_TOO_LARGE') {
              return {
                ok: false,
                errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
                error: `备份块解压输出超过声明上限 (${maxOutputLength} bytes)，已中止还原 (${posixRel})`,
                txId: cleanTxId,
                restoredBytes,
                restoredFileCount
              };
            }
            throw decompressErr;
          }
          const actualHash = sha256Buffer(restoredBuf);

          if (restoredBuf.length !== Number(entry.size) || actualHash !== entry.sha256) {
            throw new Error(`备份块哈希校验失败 (${posixRel}): expected=${entry.sha256}, actual=${actualHash}`);
          }

          const parentDir = path.dirname(targetAbs);
          const preMkdirCheck = await verifyPathChainNoSymlink(fsp, matchedBrainRoot, targetAbs, {
            expectFile: true
          });
          if (!preMkdirCheck.ok) {
            return {
              ok: false,
              errorCode: preMkdirCheck.errorCode,
              error: `还原目标父目录安全校验失败 (${posixRel})`,
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }

          await fsp.mkdir(parentDir, { recursive: true });

          const postMkdirCheck = await verifyPathChainNoSymlink(fsp, matchedBrainRoot, targetAbs, {
            expectFile: true
          });
          if (!postMkdirCheck.ok) {
            return {
              ok: false,
              errorCode: postMkdirCheck.errorCode,
              error: `还原落盘前路径安全复核失败 (${posixRel})`,
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }

          const tmpRestorePath = path.join(parentDir, `.restore_${process.pid}_${Date.now()}_${restoreOpIndex}.tmp`);
          if (isStagingState) {
            let skippedByRace = false;
            const tmpHandle = await fsp.open(tmpRestorePath, 'wx', 0o600);
            try {
              try {
                await tmpHandle.writeFile(restoredBuf);
                if (Number.isFinite(Number(entry.mtimeMs)) && Number(entry.mtimeMs) > 0) {
                  const mtimeDate = new Date(Number(entry.mtimeMs));
                  try {
                    await tmpHandle.utimes(mtimeDate, mtimeDate);
                  } catch { }
                }
              } finally {
                await tmpHandle.close();
              }
              const preLinkTargetStat = await safeLstat(fsp, targetAbs);
              if (preLinkTargetStat) {
                if (preLinkTargetStat.isSymbolicLink() || !preLinkTargetStat.isFile()) {
                  return {
                    ok: false,
                    errorCode: preLinkTargetStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'TARGET_NOT_FILE',
                    error: `还原目标文件异常拦截 (${posixRel})`,
                    txId: cleanTxId,
                    restoredBytes,
                    restoredFileCount
                  };
                }
                skippedByRace = true;
              } else {
                try {
                  await fsp.link(tmpRestorePath, targetAbs);
                } catch (linkErr) {
                  if (linkErr && linkErr.code === 'EEXIST') {
                    skippedByRace = true;
                  } else if (linkErr && ['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(linkErr.code)) {
                    try {
                      await fsp.copyFile(tmpRestorePath, targetAbs, fs.constants.COPYFILE_EXCL);
                    } catch (copyErr) {
                      if (copyErr && copyErr.code === 'EEXIST') {
                        skippedByRace = true;
                      } else {
                        throw copyErr;
                      }
                    }
                  } else {
                    throw linkErr;
                  }
                }
              }
            } finally {
              try { await fsp.unlink(tmpRestorePath); } catch { }
            }
            if (skippedByRace) {
              skippedExistingCount += 1;
              continue;
            }
          } else {
            await fsp.writeFile(tmpRestorePath, restoredBuf);
            try {
              const preRenameTargetStat = await safeLstat(fsp, targetAbs);
              if (preRenameTargetStat && (preRenameTargetStat.isSymbolicLink() || !preRenameTargetStat.isFile())) {
                try { await fsp.unlink(tmpRestorePath); } catch { }
                return {
                  ok: false,
                  errorCode: preRenameTargetStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'TARGET_NOT_FILE',
                  error: `还原目标文件异常拦截 (${posixRel})`,
                  txId: cleanTxId,
                  restoredBytes,
                  restoredFileCount
                };
              }
              await fsp.rename(tmpRestorePath, targetAbs);
            } catch (err) {
              try { await fsp.unlink(tmpRestorePath); } catch { }
              throw err;
            }

            if (Number.isFinite(Number(entry.mtimeMs)) && Number(entry.mtimeMs) > 0) {
              const mtimeDate = new Date(Number(entry.mtimeMs));
              try {
                await fsp.utimes(targetAbs, mtimeDate, mtimeDate);
              } catch { }
            }
          }

          const diskVerifyBuf = await fsp.readFile(targetAbs);
          if (diskVerifyBuf.length !== Number(entry.size) || sha256Buffer(diskVerifyBuf) !== entry.sha256) {
            throw new Error(`还原落盘二次校验失败 (${posixRel})`);
          }

          restoredBytes += restoredBuf.length;
          restoredFileCount += 1;
          restoreOpIndex += 1;
          restoredSessionSet.add(entryCid);
          restoredSessionDirMap.set(normalizeFsPathForCompare(resolvedSessionDir), resolvedSessionDir);

          if (restoreOpIndex % 16 === 0) {
            await yieldEventLoop();
          }
        }
      }

      if (isStagingState && restoredFileCount === 0) {
        return {
          ok: false,
          errorCode: 'TX_STATE_STAGING_NOT_RESTORABLE',
          error: `事务 ${cleanTxId} 处于未提交的 staging 崩溃残留状态，原文件未被删除，已拒绝还原以防覆盖最新文件`,
          txId: cleanTxId,
          state: 'staging',
          restoredBytes: 0,
          restoredFileCount: 0
        };
      }

      let restoredDraftScopeKeys = null;
      let restoredDraftCount = 0;
      let restoredDraftAttachmentCount = 0;
      if (!isStagingState && manifest.pluginDraftBackup && manifest.pluginDraftBackup.existed !== false) {
        const draftBackup = manifest.pluginDraftBackup;
        const rawDraftBlob = String(draftBackup.blobFile || '').trim();
        const draftBlobName = path.basename(rawDraftBlob);
        if (!draftBlobName || draftBlobName !== rawDraftBlob || draftBlobName !== DRAFT_BACKUP_BLOB_FILENAME) {
          throw new Error(`草稿备份块文件名非法 (${rawDraftBlob})`);
        }
        const expectedDraftsHome = resolvePluginDraftsHome({ ...baseOptions, ...options }, dirs[0] || '');
        const rawRecordedDraftsHome = typeof draftBackup.draftsHome === 'string' ? draftBackup.draftsHome.trim() : '';
        if (!rawRecordedDraftsHome || !path.isAbsolute(rawRecordedDraftsHome)) {
          return {
            ok: false,
            errorCode: 'DRAFT_RESTORE_PATH_MISMATCH',
            error: '草稿还原目录缺失或非绝对路径，已拒绝还原',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const recordedDraftsHome = path.resolve(rawRecordedDraftsHome);
        if (
          !expectedDraftsHome
          || normalizeFsPathForCompare(expectedDraftsHome) !== normalizeFsPathForCompare(recordedDraftsHome)
        ) {
          return {
            ok: false,
            errorCode: 'DRAFT_RESTORE_PATH_MISMATCH',
            error: '草稿还原目录不在当前受管草稿目录下',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const draftBlobAbs = path.join(blobsDir, draftBlobName);
        if (!isSubPathSafe(blobsDir, draftBlobAbs)) {
          throw new Error(`草稿备份块路径越界 (${draftBackup.blobFile})`);
        }
        const draftBlobStat = await safeLstat(fsp, draftBlobAbs);
        if (!draftBlobStat || draftBlobStat.isSymbolicLink() || !draftBlobStat.isFile()) {
          throw new Error(`草稿备份块安全校验未通过 (${draftBackup.blobFile})`);
        }
        const draftLimit = resolveGunzipMaxOutputLength(draftBackup.size, { ...baseOptions, ...options });
        if (!draftLimit || !draftLimit.ok) {
          return {
            ok: false,
            errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            error: '草稿备份块体积超出安全解压上限',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const compressedBuf = await fsp.readFile(draftBlobAbs);
        let restoredBuf;
        try {
          restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength: draftLimit.maxOutputLength });
        } catch (decompressErr) {
          if (decompressErr && decompressErr.code === 'ERR_BUFFER_TOO_LARGE') {
            return {
              ok: false,
              errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
              error: '草稿备份块解压输出超过声明上限，已中止还原',
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }
          throw decompressErr;
        }
        const actualHash = sha256Buffer(restoredBuf);
        if (restoredBuf.length !== Number(draftBackup.size) || actualHash !== draftBackup.sha256) {
          throw new Error(`草稿备份块哈希校验失败: expected=${draftBackup.sha256}, actual=${actualHash}`);
        }
        const parsedBackup = JSON.parse(restoredBuf.toString('utf8'));
        if (!parsedBackup || typeof parsedBackup !== 'object' || !Array.isArray(parsedBackup.snapshots)) {
          throw new Error('草稿备份快照结构无效');
        }
        const draftsBackend = loadDraftsStorageBackendSafe({ ...baseOptions, ...options });
        if (!draftsBackend || typeof draftsBackend.restoreComposerDraftSnapshotsLocked !== 'function') {
          throw new Error('输入框草稿还原后端不可用');
        }
        const restoreRes = draftsBackend.restoreComposerDraftSnapshotsLocked(
          parsedBackup.snapshots,
          {
            overridePathOrDir: expectedDraftsHome,
            clearAllWatermark: draftBackup.mode === 'all',
            ...(Number.isFinite(Number(options.nowMs)) ? { nowMs: Number(options.nowMs) } : {})
          }
        );
        if (!restoreRes || restoreRes.ok !== true) {
          throw new Error(restoreRes?.error || '草稿快照还原失败');
        }
        restoredDraftCount = Number(restoreRes.restoredCount) || 0;
        restoredDraftAttachmentCount = Number(restoreRes.restoredAttachmentCount) || 0;
        restoredDraftScopeKeys = Array.isArray(restoreRes.restoredScopeKeys) ? restoreRes.restoredScopeKeys : [];
        restoredBytes += Math.max(0, Number(restoreRes.restoredBytes) || 0);
        restoredFileCount += restoredDraftCount + restoredDraftAttachmentCount;
      }

      let restoredBookmarks = null;
      let restoredBookmarkCount = 0;
      if (!isStagingState && manifest.pluginBookmarkBackup && manifest.pluginBookmarkBackup.existed !== false) {
        const bmBackup = manifest.pluginBookmarkBackup;
        const targetBmPath = path.resolve(String(bmBackup.filePath || ''));
        if (!targetBmPath || path.basename(targetBmPath) !== BOOKMARKS_FILENAME) {
          throw new Error(`书签还原目标文件名不被允许 (${bmBackup.filePath})`);
        }
        const expectedBmOpts = resolvePluginBookmarksOptions({ ...baseOptions, ...options }, dirs[0] || '', fsImpl);
        const expectedBmPath = resolveBookmarksFilePath(expectedBmOpts);
        if (normalizeFsPathForCompare(targetBmPath) !== normalizeFsPathForCompare(expectedBmPath)) {
          return {
            ok: false,
            errorCode: 'BOOKMARK_RESTORE_PATH_MISMATCH',
            error: '书签还原目标路径不在当前受管书签目录下',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const rawBmBlob = String(bmBackup.blobFile || '').trim();
        const bmBlobName = path.basename(rawBmBlob);
        if (!bmBlobName || bmBlobName !== rawBmBlob) {
          throw new Error(`书签备份块文件名非法 (${rawBmBlob})`);
        }
        const blobAbs = path.join(blobsDir, bmBlobName);
        if (!isSubPathSafe(blobsDir, blobAbs)) {
          throw new Error(`书签备份块路径越界 (${bmBackup.blobFile})`);
        }
        const bmBlobStat = await safeLstat(fsp, blobAbs);
        if (!bmBlobStat || bmBlobStat.isSymbolicLink() || !bmBlobStat.isFile()) {
          throw new Error(`书签备份块安全校验未通过 (${bmBackup.blobFile})`);
        }
        const bmLimit = resolveGunzipMaxOutputLength(bmBackup.size, { ...baseOptions, ...options });
        if (!bmLimit || !bmLimit.ok) {
          return {
            ok: false,
            errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            error: '书签备份块体积超出安全解压上限',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const compressedBuf = await fsp.readFile(blobAbs);
        let restoredBuf;
        try {
          restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength: bmLimit.maxOutputLength });
        } catch (decompressErr) {
          if (decompressErr && decompressErr.code === 'ERR_BUFFER_TOO_LARGE') {
            return {
              ok: false,
              errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
              error: '书签备份块解压输出超过声明上限，已中止还原',
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }
          throw decompressErr;
        }
        const actualHash = sha256Buffer(restoredBuf);
        if (restoredBuf.length !== Number(bmBackup.size) || actualHash !== bmBackup.sha256) {
          throw new Error(`书签备份块哈希校验失败: expected=${bmBackup.sha256}, actual=${actualHash}`);
        }
        const parentDir = path.dirname(targetBmPath);
        const preMkdirBmSafety = await verifyBookmarkParentNoSymlinkAsync(targetBmPath, { checkLockFile: true });
        if (!preMkdirBmSafety.ok) {
          return {
            ok: false,
            errorCode: preMkdirBmSafety.errorCode,
            error: `书签还原路径安全链校验未通过 (${targetBmPath})`,
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        await fsp.mkdir(parentDir, { recursive: true });
        const bmChainCheck = await verifyPathChainNoSymlink(fsp, parentDir, targetBmPath, {
          requireRootExist: true,
          expectFile: true
        });
        if (!bmChainCheck.ok) {
          return {
            ok: false,
            errorCode: bmChainCheck.errorCode,
            error: `书签还原路径安全链校验未通过 (${targetBmPath})`,
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const writeRestoredBookmarks = async () => {
          const innerBmSafety = await verifyBookmarkParentNoSymlinkAsync(targetBmPath);
          if (!innerBmSafety.ok) {
            const safetyErr = new Error(`书签还原路径锁内安全校验未通过 (${innerBmSafety.errorCode})`);
            safetyErr.restoreErrorCode = innerBmSafety.errorCode || 'SYMLINK_PATH_BLOCKED';
            throw safetyErr;
          }
          const preTargetStat = await safeLstat(fsp, targetBmPath);
          if (preTargetStat && (preTargetStat.isSymbolicLink() || !preTargetStat.isFile())) {
            const targetErr = new Error(`书签还原目标异常拦截 (${targetBmPath})`);
            targetErr.restoreErrorCode = preTargetStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'TARGET_NOT_FILE';
            throw targetErr;
          }
          const tmpRestorePath = path.join(parentDir, `.restore_bm_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.tmp`);
          await fsp.writeFile(tmpRestorePath, restoredBuf);
          try {
            await renameWithRetryAsync(fsp, tmpRestorePath, targetBmPath);
          } catch (err) {
            try { await fsp.unlink(tmpRestorePath); } catch { }
            throw err;
          }
          if (Number.isFinite(Number(bmBackup.mtimeMs)) && Number(bmBackup.mtimeMs) > 0) {
            const mtimeDate = new Date(Number(bmBackup.mtimeMs));
            try { await fsp.utimes(targetBmPath, mtimeDate, mtimeDate); } catch { }
          }
          const diskVerifyBuf = await fsp.readFile(targetBmPath);
          if (diskVerifyBuf.length !== Number(bmBackup.size) || sha256Buffer(diskVerifyBuf) !== bmBackup.sha256) {
            throw new Error('书签还原落盘二次校验失败');
          }
          invalidateJsonReadCache(targetBmPath);
          invalidateSessionBookmarksCache(targetBmPath);
        };
        try {
          if (fsImpl === fs && typeof withFileLockAsync === 'function') {
            await withFileLockAsync(targetBmPath, writeRestoredBookmarks, { timeoutMs: 8000, staleMs: 30000, pollMs: 12 });
          } else {
            await writeRestoredBookmarks();
          }
        } catch (bmWriteErr) {
          if (bmWriteErr && bmWriteErr.restoreErrorCode) {
            return {
              ok: false,
              errorCode: bmWriteErr.restoreErrorCode,
              error: bmWriteErr.message,
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }
          throw bmWriteErr;
        }
        const restoredStore = readSessionBookmarksStoreSync({ filePath: targetBmPath, fs: fsImpl, cache: false });
        restoredBookmarks = restoredStore.store.bookmarks;
        restoredBookmarkCount = restoredBookmarks.length;
        restoredBytes += restoredBuf.length;
        restoredFileCount += 1;
      }

      let restoredDecorations = false;
      let restoredDecorationCount = 0;
      if (!isStagingState && manifest.pluginSidebarDecorationsBackup && manifest.pluginSidebarDecorationsBackup.existed !== false) {
        const decBackup = manifest.pluginSidebarDecorationsBackup;
        const targetDecPath = path.resolve(String(decBackup.filePath || ''));
        if (!targetDecPath || path.basename(targetDecPath) !== SIDEBAR_DECORATIONS_FILENAME) {
          throw new Error(`Invalid decorations restore target filename (${decBackup.filePath})`);
        }
        const expectedDecOpts = resolvePluginDecorationsOptions({ ...baseOptions, ...options }, dirs[0] || '', fsImpl);
        const expectedDecPath = resolveDecorationsFilePath(expectedDecOpts);
        if (normalizeFsPathForCompare(targetDecPath) !== normalizeFsPathForCompare(expectedDecPath)) {
          return {
            ok: false,
            errorCode: 'DECORATIONS_RESTORE_PATH_MISMATCH',
            error: 'DECORATIONS_RESTORE_PATH_MISMATCH',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const rawDecBlob = String(decBackup.blobFile || '').trim();
        const decBlobName = path.basename(rawDecBlob);
        if (!decBlobName || decBlobName !== rawDecBlob) {
          throw new Error(`Invalid decorations backup blob filename (${rawDecBlob})`);
        }
        const decBlobAbs = path.join(blobsDir, decBlobName);
        if (!isSubPathSafe(blobsDir, decBlobAbs)) {
          throw new Error(`Decorations backup blob path out of bounds (${decBackup.blobFile})`);
        }
        const decBlobStat = await safeLstat(fsp, decBlobAbs);
        if (!decBlobStat || decBlobStat.isSymbolicLink() || !decBlobStat.isFile()) {
          throw new Error(`Decorations backup blob failed safety check (${decBackup.blobFile})`);
        }
        const decLimit = resolveGunzipMaxOutputLength(decBackup.size, { ...baseOptions, ...options });
        if (!decLimit || !decLimit.ok) {
          return {
            ok: false,
            errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            error: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const compressedDecBuf = await fsp.readFile(decBlobAbs);
        let restoredDecBuf;
        try {
          restoredDecBuf = await gunzipAsync(compressedDecBuf, { maxOutputLength: decLimit.maxOutputLength });
        } catch (decompressErr) {
          if (decompressErr && decompressErr.code === 'ERR_BUFFER_TOO_LARGE') {
            return {
              ok: false,
              errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
              error: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }
          throw decompressErr;
        }
        const actualDecHash = sha256Buffer(restoredDecBuf);
        if (restoredDecBuf.length !== Number(decBackup.size) || actualDecHash !== decBackup.sha256) {
          throw new Error(`Decorations backup hash mismatch: expected=${decBackup.sha256}, actual=${actualDecHash}`);
        }
        const parentDir = path.dirname(targetDecPath);
        const preMkdirDecSafety = await verifyDecorationsParentNoSymlinkAsync(targetDecPath, { checkLockFile: true });
        if (!preMkdirDecSafety.ok) {
          return {
            ok: false,
            errorCode: preMkdirDecSafety.errorCode,
            error: preMkdirDecSafety.errorCode,
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        await fsp.mkdir(parentDir, { recursive: true, mode: 0o700 });
        const decChainCheck = await verifyPathChainNoSymlink(fsp, parentDir, targetDecPath, {
          requireRootExist: true,
          expectFile: true
        });
        if (!decChainCheck.ok) {
          return {
            ok: false,
            errorCode: decChainCheck.errorCode,
            error: decChainCheck.errorCode,
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const writeRestoredDecorations = async () => {
          const innerSafety = await verifyDecorationsParentNoSymlinkAsync(targetDecPath);
          if (!innerSafety.ok) {
            const safetyErr = new Error(`Decorations restore lock safety failed (${innerSafety.errorCode})`);
            safetyErr.restoreErrorCode = innerSafety.errorCode || 'SYMLINK_PATH_BLOCKED';
            throw safetyErr;
          }
          const preTargetStat = await safeLstat(fsp, targetDecPath);
          if (preTargetStat && (preTargetStat.isSymbolicLink() || !preTargetStat.isFile())) {
            const targetErr = new Error(`Decorations restore target blocked (${targetDecPath})`);
            targetErr.restoreErrorCode = preTargetStat.isSymbolicLink() ? 'SYMLINK_PATH_BLOCKED' : 'TARGET_NOT_FILE';
            throw targetErr;
          }
          const tmpRestorePath = path.join(parentDir, `.restore_dec_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.tmp`);
          await fsp.writeFile(tmpRestorePath, restoredDecBuf, { mode: 0o600 });
          try {
            await renameWithRetryAsync(fsp, tmpRestorePath, targetDecPath);
          } catch (err) {
            try { await fsp.unlink(tmpRestorePath); } catch { }
            throw err;
          }
          if (Number.isFinite(Number(decBackup.mtimeMs)) && Number(decBackup.mtimeMs) > 0) {
            const mtimeDate = new Date(Number(decBackup.mtimeMs));
            try { await fsp.utimes(targetDecPath, mtimeDate, mtimeDate); } catch { }
          }
          const diskVerifyBuf = await fsp.readFile(targetDecPath);
          if (diskVerifyBuf.length !== Number(decBackup.size) || sha256Buffer(diskVerifyBuf) !== decBackup.sha256) {
            throw new Error('Decorations restore disk verification failed');
          }
          invalidateJsonReadCache(targetDecPath);
          invalidateSidebarDecorationsCache(targetDecPath, { clearWatermark: true });
        };
        try {
          if (fsImpl === fs && typeof withFileLockAsync === 'function') {
            await withFileLockAsync(targetDecPath, writeRestoredDecorations, { timeoutMs: 8000, staleMs: 30000, pollMs: 12 });
          } else {
            await writeRestoredDecorations();
          }
        } catch (decWriteErr) {
          if (decWriteErr && decWriteErr.restoreErrorCode) {
            return {
              ok: false,
              errorCode: decWriteErr.restoreErrorCode,
              error: decWriteErr.message,
              txId: cleanTxId,
              restoredBytes,
              restoredFileCount
            };
          }
          throw decWriteErr;
        }
        const restoredDecInfo = inspectSidebarDecorationsStorage({ filePath: targetDecPath, fs: fsImpl, cache: false });
        restoredDecorations = true;
        restoredDecorationCount = Number(restoredDecInfo.totalCount) || 0;
        restoredBytes += restoredDecBuf.length;
        restoredFileCount += 1;
      }

      let restoredStatuses = null;
      let restoredStatusCount = 0;
      if (!isStagingState && manifest.pluginStatusBackup && manifest.pluginStatusBackup.existed !== false) {
        const stBackup = manifest.pluginStatusBackup;
        const targetStPath = path.resolve(String(stBackup.filePath || ''));
        if (!targetStPath || path.basename(targetStPath) !== 'session_status_v1.json') {
          throw new Error(`会话状态还原目标文件名不被允许 (${stBackup.filePath})`);
        }
        const rawStBlob = String(stBackup.blobFile || '').trim();
        const stBlobName = path.basename(rawStBlob);
        if (!stBlobName || stBlobName !== rawStBlob) {
          throw new Error(`会话状态备份块文件名非法 (${rawStBlob})`);
        }
        const blobAbs = path.join(blobsDir, stBlobName);
        if (!isSubPathSafe(blobsDir, blobAbs)) {
          throw new Error(`会话状态备份块路径越界 (${stBackup.blobFile})`);
        }
        const stBlobStat = await safeLstat(fsp, blobAbs);
        if (!stBlobStat || stBlobStat.isSymbolicLink() || !stBlobStat.isFile()) {
          throw new Error(`会话状态备份块安全校验未通过 (${stBackup.blobFile})`);
        }
        const stLimit = resolveGunzipMaxOutputLength(stBackup.size, { ...baseOptions, ...options });
        if (!stLimit || !stLimit.ok) {
          return {
            ok: false,
            errorCode: 'BLOB_DECOMPRESS_LIMIT_EXCEEDED',
            error: '会话状态备份块体积超出安全解压上限',
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        const compressedBuf = await fsp.readFile(blobAbs);
        const restoredBuf = await gunzipAsync(compressedBuf, { maxOutputLength: stLimit.maxOutputLength });
        const actualHash = sha256Buffer(restoredBuf);
        if (restoredBuf.length !== Number(stBackup.size) || actualHash !== stBackup.sha256) {
          throw new Error(`会话状态备份块哈希校验失败: expected=${stBackup.sha256}, actual=${actualHash}`);
        }
        assertSafeWriteTarget(targetStPath, { ...baseOptions, ...options });
        const parentDir = path.dirname(targetStPath);
        await fsp.mkdir(parentDir, { recursive: true });
        const stChainCheck = await verifyPathChainNoSymlink(fsp, parentDir, targetStPath, {
          requireRootExist: true,
          expectFile: true
        });
        if (!stChainCheck.ok) {
          return {
            ok: false,
            errorCode: stChainCheck.errorCode,
            error: `会话状态还原路径安全链校验未通过 (${targetStPath})`,
            txId: cleanTxId,
            restoredBytes,
            restoredFileCount
          };
        }
        await withFileLockAsync(targetStPath, async () => {
          const tmpRestorePath = `${targetStPath}.${process.pid}.${Date.now()}.restore.tmp`;
          await fsp.writeFile(tmpRestorePath, restoredBuf, { mode: 0o600 });
          await renameWithRetryAsync(fsp, tmpRestorePath, targetStPath);
          invalidateJsonReadCache(targetStPath);
        });
        try {
          const parsedSt = JSON.parse(restoredBuf.toString('utf8'));
          restoredStatuses = parsedSt.entries || {};
          restoredStatusCount = Object.keys(restoredStatuses).length;
        } catch {
          restoredStatuses = {};
          restoredStatusCount = 0;
        }
        restoredBytes += restoredBuf.length;
        restoredFileCount += 1;
      }

      const restoredAt = Date.now();
      const updatedManifest = {
        ...manifest,
        restoredAt
      };
      await atomicWriteJsonAsync(
        fsp,
        manifestPath,
        updatedManifest,
        manifest.pluginDraftBackup || manifest.pluginBookmarkBackup || manifest.pluginSidebarDecorationsBackup || manifest.pluginStatusBackup ? { mode: 0o600, dirMode: 0o700 } : {}
      );

      for (const cid of restoredSessionSet) {
        invalidateSessionCache(cid);
      }
      invalidateVaultBytesCache(vaultRoot);
      await flushCache({ ...options, force: true });

      let restoredPluginStorage = null;
      if (restoredDraftScopeKeys || restoredBookmarks || restoredDecorations || restoredStatuses) {
        const mergedRestoreOpts = { ...baseOptions, ...options };
        const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
          ...mergedRestoreOpts,
          hasPersistedBookmarks: Boolean(restoredBookmarks && restoredBookmarks.length > 0),
          hasPersistedDecorations: Boolean(restoredDecorations && restoredDecorationCount > 0)
        });
        restoredPluginStorage = inspectPluginStorageSync(
          mergedRestoreOpts,
          dirs[0] || '',
          discovery.reliable ? discovery.activeIds : null,
          fsImpl
        );
        if (!discovery.reliable) {
          if (restoredPluginStorage.drafts) restoredPluginStorage.drafts.orphanDetectionUnavailable = true;
          if (restoredPluginStorage.bookmarks) restoredPluginStorage.bookmarks.orphanDetectionUnavailable = true;
          if (restoredPluginStorage.sidebarDecorations) restoredPluginStorage.sidebarDecorations.orphanDetectionUnavailable = true;
          if (restoredPluginStorage.statuses) restoredPluginStorage.statuses.orphanDetectionUnavailable = true;
        }
      }

      return {
        ok: true,
        txId: cleanTxId,
        restoredAt,
        restoredBytes,
        restoredFileCount,
        ...(skippedExistingCount > 0 ? { skippedExistingFileCount: skippedExistingCount } : {}),
        restoredSessions: Array.from(restoredSessionSet),
        restoredSessionDirs: Array.from(restoredSessionDirMap.values()),
        ...(restoredPluginStorage ? { pluginStorage: restoredPluginStorage } : {}),
        ...(restoredDraftScopeKeys ? {
          restoredDraftCount,
          restoredDraftAttachmentCount,
          restoredDraftScopeKeys,
          draftsChanged: true
        } : {}),
        ...(restoredBookmarks ? {
          restoredBookmarks,
          restoredBookmarkCount,
          bookmarksChanged: true
        } : {}),
        ...(restoredDecorations ? {
          restoredDecorationCount,
          sidebarDecorationsChanged: true
        } : {}),
        ...(restoredStatuses ? {
          restoredStatuses,
          restoredStatusCount,
          statusesChanged: true
        } : {})
      };
    } finally {
      await vaultLock.release();
    }
  }

  function resolveEffectiveBatchStateDir(mergedOpts = {}, primaryAppDir = '') {
    if (typeof mergedOpts.batchStateDir === 'string' && mergedOpts.batchStateDir.trim()) {
      return path.resolve(mergedOpts.batchStateDir.trim());
    }
    return resolveStateRoot(mergedOpts, primaryAppDir);
  }

  function resolveQuarantineLinksPath(mergedOpts = {}, primaryAppDir = '') {
    return path.join(resolveStateRoot(mergedOpts, primaryAppDir), 'vault_delete_links_v1.json');
  }

  async function readDeleteLinksMapAsync(mergedOpts = {}, primaryAppDir = '') {
    const p = resolveQuarantineLinksPath(mergedOpts, primaryAppDir);
    const data = await readJsonIfExistsAsync(fsp, p);
    return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
  }

  async function writeDeleteLinksMapAsync(mergedOpts = {}, primaryAppDir = '', mapObj = {}) {
    const p = resolveQuarantineLinksPath(mergedOpts, primaryAppDir);
    await atomicWriteJsonAsync(fsp, p, mapObj || {});
  }

  async function archiveSessionsAction(req = {}) {
    const rawIds = Array.isArray(req.conversationIds)
      ? req.conversationIds
      : (Array.isArray(req.sessionIds) ? req.sessionIds : []);
    const sessionIds = Array.from(new Set(rawIds.map((x) => String(x || '').trim()).filter(isValidConversationId)));
    if (sessionIds.length === 0) {
      return { ok: false, errorCode: 'INVALID_CONVERSATION_IDS', error: 'No valid session IDs provided' };
    }
    const archived = req.action === 'unarchiveSessions' ? false : (req.archived !== false);
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const externalT3DirSet = buildExternalT3DirSet(dirs, mergedOpts, fsImpl);
    const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
    const primaryAppDir = mutableDirs[0] || dirs[0] || '';
    const batchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);

    let reclaimResult = null;
    if (archived && req.reclaimTemp === true) {
      reclaimResult = await reclaimSessionTempStorage({
        ...mergedOpts,
        conversationIds: sessionIds,
        confirmed: true
      });
    }

    const batchMod = require('./meter-session-batch');
    const batchRes = batchMod.batchSetArchived(
      { sessionIds, archived },
      { appDataDir: primaryAppDir, appDataDirs: mutableDirs, stateDir: batchStateDir, fs: fsImpl }
    );
    for (const cid of sessionIds) {
      invalidateSessionCache(cid);
    }
    return {
      ok: Boolean(batchRes && batchRes.ok !== false),
      action: archived ? 'archiveSessions' : 'unarchiveSessions',
      archived,
      sessionIds,
      affectedCount: sessionIds.length,
      txId: reclaimResult?.txId || batchRes?.txId || null,
      batchTxId: batchRes?.txId || null,
      reclaimedBytes: Number(reclaimResult?.reclaimedBytes) || 0,
      deletedFileCount: Number(reclaimResult?.deletedFileCount) || 0,
      nativeSyncRequired: true
    };
  }

  async function detectRecentlyModifiedSessionsAsync(sessionIds, dirs, nowMs) {
    const recent = [];
    for (const cid of sessionIds) {
      let newestMtime = 0;
      for (const appDir of dirs) {
        const resolvedApp = path.resolve(appDir);
        const candidates = [
          path.join(resolvedApp, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl'),
          path.join(resolvedApp, 'brain', cid, 'transcript.jsonl'),
          path.join(resolvedApp, 'conversations', `${cid}.pb`),
          path.join(resolvedApp, 'conversations', `${cid}.sqlite`),
          path.join(resolvedApp, 'conversations', `${cid}.sqlite-wal`),
          path.join(resolvedApp, 'conversations', `${cid}.db`),
          path.join(resolvedApp, 'conversations', `${cid}.db-wal`),
          path.join(resolvedApp, 'annotations', `${cid}.pbtxt`)
        ];
        for (const p of candidates) {
          const st = await safeLstat(fsp, p);
          if (st && st.isFile() && !st.isSymbolicLink() && Number(st.mtimeMs) > newestMtime) {
            newestMtime = Number(st.mtimeMs);
          }
        }
      }
      if (newestMtime > 0 && (nowMs - newestMtime) >= 0 && (nowMs - newestMtime) < 15 * 1000) {
        recent.push(cid);
      }
    }
    return recent;
  }

  async function previewDeleteSessionsAction(req = {}) {
    const rawIds = Array.isArray(req.conversationIds)
      ? req.conversationIds
      : (Array.isArray(req.sessionIds) ? req.sessionIds : []);
    const sessionIds = Array.from(new Set(rawIds.map((x) => String(x || '').trim()).filter(isValidConversationId)));
    if (sessionIds.length === 0) {
      return { ok: false, errorCode: 'INVALID_CONVERSATION_IDS', error: 'No valid session IDs provided' };
    }
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const externalT3DirSet = buildExternalT3DirSet(dirs, mergedOpts, fsImpl);
    const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
    const primaryAppDir = mutableDirs[0] || dirs[0] || '';
    const nowMs = Number.isFinite(Number(mergedOpts.nowMs)) ? Number(mergedOpts.nowMs) : Date.now();
    const runningSet = new Set(
      (Array.isArray(req.runningSessionIds) ? req.runningSessionIds : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
    );

    const scanRes = await scanAllSessionsStorage({ ...mergedOpts, conversationIds: sessionIds });
    const byId = scanRes && scanRes.sessionById ? scanRes.sessionById : {};
    const batchMod = require('./meter-session-batch');

    const blockedRunningIds = [];
    const blockedExternalIds = [];
    const eligibleIds = [];
    const frozenTargets = [];
    let totalBytes = 0;
    let companionFileCount = 0;
    let draftCount = 0;
    let bookmarkCount = 0;

    for (const cid of sessionIds) {
      const sess = byId[cid] || null;
      const appDir = sess?.appDataDir || primaryAppDir;
      const isExternalReadOnly = Boolean(
        sess?.readOnlyExternal === true
        || (sess && externalT3DirSet.has(normalizeFsPathForCompare(path.resolve(appDir))) && !(Array.isArray(sess.sourceAppDataDirs) && sess.sourceAppDataDirs.some((d) => !externalT3DirSet.has(normalizeFsPathForCompare(path.resolve(d))))))
      );
      const companionFiles = (!isExternalReadOnly && typeof batchMod.collectSessionCompanionFilesSync === 'function' && appDir)
        ? batchMod.collectSessionCompanionFilesSync(cid, appDir, fsImpl)
        : [];
      const recentlyModified = Boolean(
        req.skipActiveWriteCheck !== true
        && sess
        && Number(sess.updatedAtMs) > 0
        && (nowMs - Number(sess.updatedAtMs)) >= 0
        && (nowMs - Number(sess.updatedAtMs)) < 15 * 1000
      );
      const isRunning = runningSet.has(cid) || recentlyModified || isExternalReadOnly;
      if (isExternalReadOnly) {
        blockedExternalIds.push(cid);
        blockedRunningIds.push(cid);
      } else if (isRunning) {
        blockedRunningIds.push(cid);
      } else {
        eligibleIds.push(cid);
      }
      const sessBytes = Number(sess?.totalBytes) || 0;
      const dCount = Number(sess?.draftCount) || 0;
      const bCount = Number(sess?.bookmarkCount) || 0;
      totalBytes += sessBytes;
      companionFileCount += companionFiles.length;
      draftCount += dCount;
      bookmarkCount += bCount;
      frozenTargets.push({
        conversationId: cid,
        title: sess?.title || '',
        promptSnippet: sess?.promptSnippet || '',
        totalBytes: sessBytes,
        archived: sess?.archived === true,
        pinned: sess?.pinned === true,
        ...(isExternalReadOnly ? { readOnlyExternal: true } : {}),
        draftCount: dCount,
        bookmarkCount: bCount,
        companionFileCount: companionFiles.length,
        isRunning
      });
    }

    const tokenSessionIds = eligibleIds.length > 0 ? eligibleIds : sessionIds;
    const fileFingerprints = typeof batchMod.computeSessionCoreFingerprintsSync === 'function'
      ? batchMod.computeSessionCoreFingerprintsSync(tokenSessionIds, mutableDirs, fsImpl)
      : null;
    const senderKey = String(req.senderKey || mergedOpts.senderKey || '').trim();
    const issueFn = typeof batchMod.issueStatefulConfirmToken === 'function'
      ? batchMod.issueStatefulConfirmToken
      : batchMod.issueBatchConfirmToken;
    const requestedMode = String(req.mode || '').trim().toLowerCase();
    const confirmToken = issueFn({
      action: requestedMode === 'permanent' ? 'delete_permanent' : (requestedMode === 'vault' ? 'delete_vault' : 'delete'),
      mode: requestedMode === 'permanent' ? 'permanent' : (requestedMode === 'vault' ? 'vault' : 'any'),
      sessionIds: tokenSessionIds,
      senderKey,
      fileFingerprints,
      nowMs
    });
    const vaultConfirmToken = issueFn({
      action: 'delete_vault',
      mode: 'vault',
      sessionIds: tokenSessionIds,
      senderKey,
      fileFingerprints,
      nowMs
    });
    const permanentConfirmToken = issueFn({
      action: 'delete_permanent',
      mode: 'permanent',
      sessionIds: tokenSessionIds,
      senderKey,
      fileFingerprints,
      nowMs
    });
    const tokenDigest = crypto.createHash('sha256').update(String(confirmToken || '')).digest('hex').slice(0, 12);

    return {
      ok: true,
      action: 'previewDeleteSessions',
      confirmToken,
      vaultConfirmToken,
      permanentConfirmToken,
      tokenDigest,
      eligibleIds,
      blockedRunningIds,
      ...(blockedExternalIds.length > 0 ? { blockedExternalIds } : {}),
      frozenTargets,
      totalBytes,
      companionFileCount,
      draftCount,
      bookmarkCount,
      mediaCasIsolated: true
    };
  }

  async function deleteSessionsAction(req = {}) {
    if (req.confirmed !== true) {
      return { ok: false, errorCode: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation is required to delete sessions' };
    }
    const rawIds = Array.isArray(req.conversationIds)
      ? req.conversationIds
      : (Array.isArray(req.sessionIds) ? req.sessionIds : []);
    const sessionIds = Array.from(new Set(rawIds.map((x) => String(x || '').trim()).filter(isValidConversationId)));
    if (sessionIds.length === 0) {
      return { ok: false, errorCode: 'INVALID_CONVERSATION_IDS', error: 'No valid session IDs provided' };
    }
    const mode = String(req.mode || 'vault').trim().toLowerCase() === 'permanent' ? 'permanent' : 'vault';
    if (mode === 'permanent') {
      const phrase = String(req.permanentPhrase || '').trim().toUpperCase();
      if (req.permanentConfirmed !== true || phrase !== 'DELETE') {
        return {
          ok: false,
          errorCode: 'PERMANENT_PHRASE_REQUIRED',
          error: 'Permanent deletion requires permanentConfirmed=true and permanentPhrase="DELETE"'
        };
      }
    }

    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const externalT3DirSet = buildExternalT3DirSet(dirs, mergedOpts, fsImpl);
    const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
    const primaryAppDir = mutableDirs[0] || dirs[0] || '';
    const batchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const batchMod = require('./meter-session-batch');
    const nowMs = Number.isFinite(Number(mergedOpts.nowMs)) ? Number(mergedOpts.nowMs) : Date.now();

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...mergedOpts, createVaultDir: true }
    );
    if (!vaultLock.acquired) {
      return {
        ok: false,
        action: 'deleteSessions',
        errorCode: vaultLock.errorCode || 'VAULT_OPERATION_IN_PROGRESS',
        error: vaultLock.error || 'Vault is busy'
      };
    }

    const runDeleteInLocks = async () => {
      const externalOnlyIds = [];
      if (externalT3DirSet.size > 0) {
        const externalDirsList = dirs.filter((d) => externalT3DirSet.has(normalizeFsPathForCompare(path.resolve(d))));
        for (const sid of sessionIds) {
          let inExternal = false;
          for (const extDir of externalDirsList) {
            const brainSt = await safeLstat(fsp, path.join(extDir, 'brain', sid));
            const dbSt = await safeLstat(fsp, path.join(extDir, 'conversations', `${sid}.db`));
            if (brainSt || dbSt) {
              inExternal = true;
              break;
            }
          }
          if (!inExternal) continue;
          let inMutable = false;
          for (const mutDir of mutableDirs) {
            const brainSt = await safeLstat(fsp, path.join(mutDir, 'brain', sid));
            const dbSt = await safeLstat(fsp, path.join(mutDir, 'conversations', `${sid}.db`));
            const pbSt = await safeLstat(fsp, path.join(mutDir, 'conversations', `${sid}.pb`));
            if (brainSt || dbSt || pbSt) {
              inMutable = true;
              break;
            }
          }
          if (!inMutable) externalOnlyIds.push(sid);
        }
      }
      if (externalOnlyIds.length > 0 && req.skipRunning !== true) {
        return {
          ok: false,
          action: 'deleteSessions',
          errorCode: 'EXTERNAL_PROVIDER_SESSION_PROTECTED',
          error: `Blocked deleting ${externalOnlyIds.length} external T3 Code session(s)`,
          blockedExternalIds: externalOnlyIds,
          blockedRunningIds: externalOnlyIds
        };
      }
      const externalOnlyLowerSet = new Set(externalOnlyIds.map((id) => id.toLowerCase()));
      const runningSet = new Set(
        (Array.isArray(req.runningSessionIds) ? req.runningSessionIds : [])
          .map((x) => String(x || '').trim().toLowerCase())
          .filter(Boolean)
      );
      if (req.skipActiveWriteCheck !== true) {
        const recentIds = await detectRecentlyModifiedSessionsAsync(sessionIds, mutableDirs, nowMs);
        for (const rcid of recentIds) runningSet.add(String(rcid || '').trim().toLowerCase());
      }
      const runningList = [];
      const blockedRunningIds = [...externalOnlyIds];
      const eligibleIds = [];
      for (const sid of sessionIds) {
        if (externalOnlyLowerSet.has(sid.toLowerCase())) {
          runningList.push(sid);
        } else if (runningSet.has(sid.toLowerCase())) {
          blockedRunningIds.push(sid);
          runningList.push(sid);
        } else {
          eligibleIds.push(sid);
        }
      }
      if (blockedRunningIds.length > 0 && req.skipRunning !== true) {
        return {
          ok: false,
          action: 'deleteSessions',
          errorCode: 'RUNNING_SESSION_LOCKED',
          error: `Blocked deleting ${blockedRunningIds.length} active/running session(s)`,
          blockedRunningIds
        };
      }
      if (eligibleIds.length === 0) {
        return {
          ok: false,
          action: 'deleteSessions',
          errorCode: externalOnlyIds.length > 0 ? 'EXTERNAL_PROVIDER_SESSION_PROTECTED' : 'ALL_TARGETS_RUNNING_LOCKED',
          error: externalOnlyIds.length > 0
            ? 'All selected sessions belong to protected external T3 Code provider state'
            : 'All selected sessions are currently running and protected',
          blockedRunningIds
        };
      }

      if (req.respectProtection === true && req.overrideProtection !== true) {
        const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
        const activeLower = String(req.activeConversationId || req.activeId || '').trim().toLowerCase();
        const protectedScan = await scanAllSessionsStorage({ ...mergedOpts, conversationIds: eligibleIds }).catch(() => null);
        const byId = protectedScan && protectedScan.sessionById ? protectedScan.sessionById : {};
        const protectedSessionIds = [];
        for (const sid of eligibleIds) {
          const sess = byId[sid] || null;
          const isAct = Boolean(activeLower && sid.toLowerCase() === activeLower);
          const isPinned = Boolean(sess && sess.pinned === true);
          const updMs = Number(sess?.updatedAtMs) || 0;
          const isRecent7d = updMs > 0 && (nowMs - updMs) >= 0 && (nowMs - updMs) < SEVEN_DAYS_MS;
          if (isAct || isPinned || isRecent7d) {
            protectedSessionIds.push(sid);
          }
        }
        if (protectedSessionIds.length > 0) {
          return {
            ok: false,
            action: 'deleteSessions',
            errorCode: 'PROTECTED_SESSION_LOCKED',
            error: `Blocked deleting ${protectedSessionIds.length} protected recent/pinned session(s)`,
            protectedSessionIds,
            blockedRunningIds
          };
        }
      }

      const senderKeyEff = String(req.senderKey || mergedOpts.senderKey || '').trim();
      const liveFingerprints = req.skipFingerprintCheck === true
        ? null
        : (typeof batchMod.computeSessionCoreFingerprintsAsync === 'function'
            ? await batchMod.computeSessionCoreFingerprintsAsync(eligibleIds, mutableDirs, fsImpl)
            : (typeof batchMod.computeSessionCoreFingerprintsSync === 'function'
                ? batchMod.computeSessionCoreFingerprintsSync(eligibleIds, mutableDirs, fsImpl)
                : null));
      const preSpecBase = {
        action: mode === 'permanent' ? 'delete_permanent' : 'delete_vault',
        mode,
        senderKey: senderKeyEff,
        strictSender: Boolean(senderKeyEff),
        requireStateful: Boolean(senderKeyEff),
        currentFingerprints: liveFingerprints,
        consume: false
      };
      let tokenTargetIds = eligibleIds;
      let preCheck = batchMod.verifyBatchConfirmation(
        { confirmed: true, confirmToken: req.confirmToken },
        { ...preSpecBase, sessionIds: eligibleIds }
      );
      if (!preCheck.ok && blockedRunningIds.length > 0 && req.skipRunning === true) {
        const fallbackCheck = batchMod.verifyBatchConfirmation(
          { confirmed: true, confirmToken: req.confirmToken },
          { ...preSpecBase, sessionIds }
        );
        if (fallbackCheck.ok) {
          preCheck = fallbackCheck;
          tokenTargetIds = sessionIds;
        }
      }
      if (!preCheck.ok) {
        return {
          ok: false,
          action: 'deleteSessions',
          errorCode: preCheck.code || 'CONFIRM_TOKEN_MISMATCH',
          error: preCheck.error || 'Confirmation token validation failed',
          blockedRunningIds
        };
      }

      let hookRes = null;
      if (typeof req._beforeDiskDelete === 'function') {
        hookRes = await req._beforeDiskDelete({
          eligibleIds,
          blockedRunningIds,
          mode,
          dirs: mutableDirs,
          batchStateDir
        });
      }

      const includeCompanionFiles = hookRes && typeof hookRes.includeCompanionFiles === 'boolean'
        ? hookRes.includeCompanionFiles
        : (req.includeCompanionFiles !== false);
      const companionSessionIds = hookRes && Array.isArray(hookRes.companionSessionIds)
        ? hookRes.companionSessionIds
        : (Array.isArray(req.companionSessionIds) ? req.companionSessionIds : null);
      const allowMissingEff = Boolean(req.allowMissing === true || (hookRes && hookRes.allowMissing === true));
      const skipFingerprintAfterLs = Boolean(req.skipFingerprintCheck === true || (hookRes && hookRes.skipFingerprintCheck === true));
      const prevAnnotationsById = (hookRes && hookRes.prevAnnotationsById && typeof hookRes.prevAnnotationsById === 'object')
        ? hookRes.prevAnnotationsById
        : ((req.prevAnnotationsById && typeof req.prevAnnotationsById === 'object') ? req.prevAnnotationsById : {});
      const quarantinedFlag = Boolean((hookRes && hookRes.quarantined === true) || req.quarantined === true);
      const lsQuarantinedIds = hookRes && Array.isArray(hookRes.lsQuarantinedIds) ? hookRes.lsQuarantinedIds : null;

      const deleteAsyncFn = typeof batchMod.batchDeleteSessionsWithBackupAsync === 'function'
        ? batchMod.batchDeleteSessionsWithBackupAsync
        : batchMod.batchDeleteSessionsWithBackup;
      const delRes = await deleteAsyncFn(
        {
          sessionIds,
          eligibleSessionIds: tokenTargetIds,
          runningSessionIds: runningList,
          skipRunning: req.skipRunning === true,
          confirmed: true,
          confirmToken: req.confirmToken,
          senderKey: senderKeyEff,
          includeCompanionFiles,
          ...(companionSessionIds ? { companionSessionIds } : {}),
          skipBackup: mode === 'permanent',
          permanentConfirmed: mode === 'permanent' && req.permanentConfirmed === true,
          permanentPhrase: mode === 'permanent' ? String(req.permanentPhrase || '') : undefined,
          skipFingerprintCheck: skipFingerprintAfterLs,
          allowMissing: allowMissingEff
        },
        {
          appDataDir: primaryAppDir,
          appDataDirs: mutableDirs,
          stateDir: batchStateDir,
          senderKey: senderKeyEff,
          requirePermanentPhrase: mode === 'permanent',
          fs: fsImpl
        }
      );
      if (!delRes || delRes.ok !== true) {
        if (typeof req._onDiskDeleteRollback === 'function') {
          try { await req._onDiskDeleteRollback({ eligibleIds, mode, prevAnnotationsById, hookRes }); } catch { }
        }
        return {
          ok: false,
          action: 'deleteSessions',
          errorCode: delRes?.code || 'DELETE_SESSIONS_FAILED',
          error: delRes?.error || 'Failed to delete sessions',
          blockedRunningIds: Array.isArray(delRes?.blockedRunningIds) ? delRes.blockedRunningIds : blockedRunningIds
        };
      }

      const deletedIds = Array.isArray(delRes.deletedIds) ? delRes.deletedIds.slice() : [];
      const skipVaultForCompanions = mode === 'permanent';

      let draftRes = null;
      let bookmarkRes = null;
      if (deletedIds.length > 0) {
        const companionClearTokenOpts = {
          confirmToken: undefined,
          expectedFingerprint: undefined,
          requireConfirmToken: false,
          expectedActiveSessionId: undefined,
          currentActiveSessionId: undefined
        };
        try {
          draftRes = await reclaimComposerDrafts({
            ...mergedOpts,
            ...companionClearTokenOpts,
            mode: 'sessions',
            conversationIds: deletedIds,
            sessionIds: deletedIds,
            scopeKeys: undefined,
            confirmed: true,
            cliConfirmed: true,
            skipVault: skipVaultForCompanions,
            _vaultLockAlreadyHeld: true
          });
        } catch { }
        try {
          bookmarkRes = await reclaimPluginBookmarks({
            ...mergedOpts,
            ...companionClearTokenOpts,
            mode: 'sessions',
            conversationIds: deletedIds,
            sessionIds: deletedIds,
            scopeKeys: undefined,
            confirmed: true,
            cliConfirmed: true,
            skipVault: skipVaultForCompanions,
            _vaultLockAlreadyHeld: true
          });
        } catch { }
        for (const cid of deletedIds) {
          invalidateSessionCache(cid);
        }
      }

      if (mode === 'vault' && delRes.txId) {
        try {
          const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
          linksMap[delRes.txId] = {
            txId: delRes.txId,
            batchStateDir,
            deletedIds,
            createdAt: Date.now(),
            totalBytes: Number(delRes.totalBytes) || 0,
            totalFiles: Number(delRes.totalFiles) || 0,
            companionFileCount: Number(delRes.companionFileCount) || 0,
            draftReclaimTxId: draftRes?.txId || null,
            bookmarkReclaimTxId: bookmarkRes?.txId || null,
            prevAnnotationsById,
            quarantined: quarantinedFlag,
            undoneAt: null
          };
          await writeDeleteLinksMapAsync(mergedOpts, primaryAppDir, linksMap);
        } catch { }
      }

      if (typeof req._afterDiskDeleteInLock === 'function') {
        try {
          await req._afterDiskDeleteInLock({
            mode,
            deletedIds,
            txId: delRes.txId || '',
            quarantined: quarantinedFlag,
            lsQuarantinedIds,
            prevAnnotationsById
          });
        } catch { }
      }

      invalidateVaultBytesCache(vaultRoot);
      invalidateVaultBytesCache(path.join(batchStateDir, 'session_batch_backups'));

      return {
        ok: true,
        action: 'deleteSessions',
        mode,
        permanent: mode === 'permanent',
        txId: delRes.txId || '',
        batchTxId: delRes.txId || '',
        deletedIds,
        sessionIds: deletedIds,
        blockedRunningIds: Array.isArray(delRes.blockedRunningIds) ? delRes.blockedRunningIds : blockedRunningIds,
        freedBytes: Number(delRes.freedBytes || delRes.totalBytes || 0),
        totalFiles: Number(delRes.totalFiles || 0),
        companionFileCount: Number(delRes.companionFileCount || 0),
        quarantined: quarantinedFlag,
        prevAnnotationsById,
        ...(hookRes && typeof hookRes.nativeSyncedCount === 'number' ? { nativeSyncedCount: hookRes.nativeSyncedCount } : {}),
        ...(hookRes && Array.isArray(hookRes.nativeSyncErrors) && hookRes.nativeSyncErrors.length > 0 ? { nativeSyncErrors: hookRes.nativeSyncErrors } : {}),
        mediaCasIsolated: true,
        draftsChanged: Boolean(draftRes && draftRes.draftsChanged),
        bookmarksChanged: Boolean(bookmarkRes && bookmarkRes.bookmarksChanged),
        draftReclaimTxId: draftRes?.txId || null,
        bookmarkReclaimTxId: bookmarkRes?.txId || null,
        nativeSyncRequired: !(hookRes && hookRes.nativeHandled === true)
      };
    };

    try {
      if (typeof batchMod?.withBatchStateLock === 'function' && batchStateDir) {
        return await batchMod.withBatchStateLock(batchStateDir, runDeleteInLocks);
      }
      return await runDeleteInLocks();
    } finally {
      await vaultLock.release();
    }
  }

  async function restoreDeletedSessionsAction(req = {}) {
    const txId = String(req.txId || '').trim();
    if (!txId) {
      return { ok: false, errorCode: 'MISSING_TX_ID', error: 'Missing transaction ID' };
    }
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const defaultBatchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);
    const batchMod = require('./meter-session-batch');

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'restore', txId },
      { ...mergedOpts, createVaultDir: false }
    );
    if (!vaultLock.acquired && vaultLock.errorCode !== 'VAULT_DIR_MISSING') {
      return {
        ok: false,
        action: 'restoreDeletedSessions',
        errorCode: vaultLock.errorCode || 'VAULT_OPERATION_IN_PROGRESS',
        error: vaultLock.error || 'Vault is busy'
      };
    }

    const runRestoreInLocks = async (linksMap, linkRec, effectiveBatchStateDir) => {
      const undoAsyncFn = typeof batchMod.undoBatchTransactionAsync === 'function'
        ? batchMod.undoBatchTransactionAsync
        : batchMod.undoBatchTransaction;
      const undoRes = await undoAsyncFn(txId, {
        appDataDir: primaryAppDir,
        appDataDirs: dirs,
        stateDir: effectiveBatchStateDir,
        fs: fsImpl
      });
      if (!undoRes || undoRes.ok !== true) {
        return { ok: false, errorCode: undoRes?.code || 'RESTORE_FAILED', error: undoRes?.error || 'Restore failed' };
      }

      const restoredIds = Array.isArray(undoRes.restoredIds) ? undoRes.restoredIds.slice() : [];
      let restoredBytes = Number(undoRes.totalBytes) || 0;
      let restoredFileCount = Number(undoRes.verifiedFileCount) || 0;
      let draftsChanged = false;
      let bookmarksChanged = Boolean(undoRes.restoredBookmarkCount > 0);
      let restoredDraftScopeKeys = null;
      let restoredDraftCount = 0;
      let restoredBookmarks = Array.isArray(undoRes.restoredBookmarks) ? undoRes.restoredBookmarks : null;
      let restoredBookmarkCount = Number(undoRes.restoredBookmarkCount) || 0;

      const draftTxId = String(req.draftReclaimTxId || linkRec?.draftReclaimTxId || '').trim();
      if (draftTxId) {
        try {
          const dr = await restoreReclaimedStorage(draftTxId, { ...mergedOpts, _vaultLockAlreadyHeld: true });
          if (dr && dr.ok) {
            if (dr.draftsChanged) draftsChanged = true;
            if (Array.isArray(dr.restoredDraftScopeKeys)) restoredDraftScopeKeys = dr.restoredDraftScopeKeys;
            restoredDraftCount = Number(dr.restoredDraftCount) || (restoredDraftScopeKeys ? restoredDraftScopeKeys.length : 0);
            restoredBytes += Number(dr.restoredBytes) || 0;
            restoredFileCount += Number(dr.restoredFileCount) || 0;
          }
        } catch { }
      }
      const bookmarkTxId = String(req.bookmarkReclaimTxId || linkRec?.bookmarkReclaimTxId || '').trim();
      if (bookmarkTxId) {
        try {
          const br = await restoreReclaimedStorage(bookmarkTxId, { ...mergedOpts, _vaultLockAlreadyHeld: true });
          if (br && br.ok) {
            if (br.bookmarksChanged) bookmarksChanged = true;
            if (Array.isArray(br.restoredBookmarks)) restoredBookmarks = br.restoredBookmarks;
            restoredBookmarkCount = Math.max(restoredBookmarkCount, Number(br.restoredBookmarkCount) || (restoredBookmarks ? restoredBookmarks.length : 0));
            restoredBytes += Number(br.restoredBytes) || 0;
            restoredFileCount += Number(br.restoredFileCount) || 0;
          }
        } catch { }
      }

      if (linkRec) {
        linkRec.undoneAt = Date.now();
        linkRec.quarantined = false;
        try { await writeDeleteLinksMapAsync(mergedOpts, primaryAppDir, linksMap); } catch { }
      }

      let hookPrevAnn = {};
      if (typeof req._afterRestoreInLock === 'function') {
        try {
          const hookOut = await req._afterRestoreInLock({
            txId,
            restoredIds
          });
          if (hookOut && hookOut.prevById && typeof hookOut.prevById === 'object') {
            hookPrevAnn = hookOut.prevById;
          }
        } catch { }
      }

      invalidateSessionCache(null);
      invalidateVaultBytesCache(vaultRoot);
      invalidateVaultBytesCache(path.join(effectiveBatchStateDir, 'session_batch_backups'));

      const mergedAnnotations = {
        ...(undoRes.restoredAnnotationsById || {}),
        ...(linkRec?.prevAnnotationsById || {}),
        ...hookPrevAnn
      };

      return {
        ok: true,
        action: 'restoreDeletedSessions',
        txId,
        restoredIds,
        restoredSessionIds: restoredIds,
        restoredBytes,
        restoredFileCount,
        restoredAnnotationsById: mergedAnnotations,
        ...(restoredDraftScopeKeys ? { restoredDraftScopeKeys, restoredDraftCount } : {}),
        ...(restoredBookmarks ? { restoredBookmarks, restoredBookmarkCount } : {}),
        draftsChanged,
        bookmarksChanged
      };
    };

    try {
      const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
      const linkRec = linksMap[txId] && typeof linksMap[txId] === 'object' ? linksMap[txId] : null;
      const effectiveBatchStateDir = (linkRec && linkRec.batchStateDir && !req.batchStateDir)
        ? linkRec.batchStateDir
        : defaultBatchStateDir;
      if (typeof batchMod?.withBatchStateLock === 'function' && effectiveBatchStateDir) {
        return await batchMod.withBatchStateLock(effectiveBatchStateDir, () =>
          runRestoreInLocks(linksMap, linkRec, effectiveBatchStateDir)
        );
      }
      return await runRestoreInLocks(linksMap, linkRec, effectiveBatchStateDir);
    } finally {
      if (vaultLock.acquired && typeof vaultLock.release === 'function') {
        await vaultLock.release();
      }
    }
  }

  async function collectEmptyVaultTargetsAsync({
    mergedOpts,
    primaryAppDir,
    stateRoot,
    batchStateDir,
    vaultRoot,
    extraQuarantinedIds = [],
    activeId = ''
  }) {
    const activeLower = String(activeId || '').trim().toLowerCase();
    const purgedQuarantinedIds = new Set();
    for (const sid of (Array.isArray(extraQuarantinedIds) ? extraQuarantinedIds : [])) {
      const clean = String(sid || '').trim();
      if (!isValidConversationId(clean)) continue;
      if (activeLower && clean.toLowerCase() === activeLower) continue;
      purgedQuarantinedIds.add(clean);
    }

    const vaultTxDirs = [];
    let totalBytes = 0;
    const rootStat = await safeLstat(fsp, vaultRoot);
    if (rootStat && rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
      const entries = await fsp.readdir(vaultRoot, { withFileTypes: true }).catch(() => []);
      for (const d of entries) {
        if (!d || !d.isDirectory() || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
        if (!isValidTxId(d.name)) continue;
        const txDir = path.join(vaultRoot, d.name);
        if (!isSubPathSafe(vaultRoot, txDir)) continue;
        const chainCheck = await verifyPathChainNoSymlink(fsp, vaultRoot, txDir, { requireRootExist: true, expectDir: true });
        if (!chainCheck.ok) continue;
        const bytes = await computeSafeDirectoryBytesAsync(txDir, 3, 2000);
        vaultTxDirs.push({ txId: d.name, txDir, bytes });
        totalBytes += bytes;
      }
    }

    const backupRoots = [];
    const seenBackupNorms = new Set();
    for (const baseDir of [stateRoot, batchStateDir]) {
      if (!baseDir) continue;
      const cand = path.join(path.resolve(baseDir), 'session_batch_backups');
      const norm = normalizeFsPathForCompare(cand);
      if (seenBackupNorms.has(norm)) continue;
      seenBackupNorms.add(norm);
      backupRoots.push(cand);
    }

    const verifiedDeleteBackupTxDirs = [];
    const deleteBackupTxIdSet = new Set();
    for (const bkRoot of backupRoots) {
      const bkStat = await safeLstat(fsp, bkRoot);
      if (!bkStat || !bkStat.isDirectory() || bkStat.isSymbolicLink()) continue;
      const bkEntries = await fsp.readdir(bkRoot, { withFileTypes: true }).catch(() => []);
      for (const d of bkEntries) {
        if (!d || !d.isDirectory() || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
        if (!/^[a-zA-Z0-9_-]{4,120}$/.test(d.name)) continue;
        const txDir = path.join(bkRoot, d.name);
        if (!isSubPathSafe(bkRoot, txDir)) continue;
        const chainCheck = await verifyPathChainNoSymlink(fsp, bkRoot, txDir, { requireRootExist: true, expectDir: true });
        if (!chainCheck.ok) continue;
        const manifestPath = path.join(txDir, 'manifest.json');
        const mfStat = await safeLstat(fsp, manifestPath);
        if (!mfStat || mfStat.isSymbolicLink() || !mfStat.isFile()) continue;
        const mf = await readJsonIfExistsAsync(fsp, manifestPath).catch(() => null);
        if (!mf || mf.action !== 'delete' || mf.undoneAt || mf.rolledBackAt) continue;
        const bytes = await computeSafeDirectoryBytesAsync(txDir, 5, 4000);
        verifiedDeleteBackupTxDirs.push({ bkRoot, txDir, txId: String(mf.txId || d.name), bytes });
        deleteBackupTxIdSet.add(String(mf.txId || d.name));
        totalBytes += bytes;
        if (Array.isArray(mf.sessionIds)) {
          for (const sid of mf.sessionIds) {
            const clean = String(sid || '').trim();
            if (!isValidConversationId(clean)) continue;
            if (activeLower && clean.toLowerCase() === activeLower) continue;
            purgedQuarantinedIds.add(clean);
          }
        }
      }
    }

    const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir).catch(() => ({}));
    const clearedLinkTxIds = new Set();
    for (const [txKey, rec] of Object.entries(linksMap)) {
      if (!rec || rec.undoneAt) continue;
      clearedLinkTxIds.add(txKey);
      if (Array.isArray(rec.deletedIds)) {
        for (const sid of rec.deletedIds) {
          const clean = String(sid || '').trim();
          if (!isValidConversationId(clean)) continue;
          if (activeLower && clean.toLowerCase() === activeLower) continue;
          purgedQuarantinedIds.add(clean);
        }
      }
    }

    const purgedIdList = Array.from(purgedQuarantinedIds).sort();
    const fpPayload = JSON.stringify({
      vaultTxIds: vaultTxDirs.map((x) => `${x.txId}:${x.bytes}`).sort(),
      deleteBackupTxIds: verifiedDeleteBackupTxDirs.map((x) => `${x.txId}:${x.bytes}`).sort(),
      purgedIds: purgedIdList,
      totalBytes
    });
    const vaultFingerprint = crypto.createHash('sha256').update(fpPayload, 'utf8').digest('hex').slice(0, 24);

    return {
      vaultTxDirs,
      verifiedDeleteBackupTxDirs,
      deleteBackupTxIdSet,
      backupRoots,
      linksMap,
      clearedLinkTxIds,
      purgedIdList,
      totalBytes,
      removedCount: vaultTxDirs.length + verifiedDeleteBackupTxDirs.length,
      vaultFingerprint
    };
  }

  async function previewEmptyVaultAction(req = {}) {
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const stateRoot = resolveStateRoot(mergedOpts, primaryAppDir);
    const batchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const batchMod = require('./meter-session-batch');
    const nowMs = Number.isFinite(Number(mergedOpts.nowMs)) ? Number(mergedOpts.nowMs) : Date.now();
    const senderKeyEff = String(req.senderKey || mergedOpts.senderKey || '').trim();

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...mergedOpts, createVaultDir: false }
    );
    if (!vaultLock.acquired) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          action: 'previewEmptyVault',
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || 'Vault path safety check failed'
        };
      }
      if (vaultLock.errorCode !== 'VAULT_DIR_MISSING') {
        return { ok: false, action: 'previewEmptyVault', errorCode: 'VAULT_OPERATION_IN_PROGRESS', error: 'Vault is busy' };
      }
    }

    const runPreviewBody = async () => {
      const liveQuarantined = typeof req._readQuarantinedSessionIds === 'function'
        ? await Promise.resolve(req._readQuarantinedSessionIds())
        : (Array.isArray(req._quarantinedSessionIds) ? req._quarantinedSessionIds : []);
      const targets = await collectEmptyVaultTargetsAsync({
        mergedOpts,
        primaryAppDir,
        stateRoot,
        batchStateDir,
        vaultRoot,
        extraQuarantinedIds: liveQuarantined,
        activeId: req.activeConversationId || req.activeId || ''
      });
      const confirmToken = batchMod.issueStatefulConfirmToken({
        action: 'emptyVault',
        mode: 'permanent',
        allowEmptySessionIds: true,
        sessionIds: targets.purgedIdList,
        senderKey: senderKeyEff,
        fileFingerprints: { __vault__: targets.vaultFingerprint },
        nowMs
      });
      const tokenDigest = crypto.createHash('sha256').update(String(confirmToken || '')).digest('hex').slice(0, 12);
      return {
        ok: true,
        action: 'previewEmptyVault',
        confirmToken,
        tokenDigest,
        removedCount: targets.removedCount,
        reclaimTxCount: targets.vaultTxDirs.length,
        deleteBackupTxCount: targets.verifiedDeleteBackupTxDirs.length,
        totalBytes: targets.totalBytes,
        purgedQuarantinedSessionIds: targets.purgedIdList,
        vaultFingerprint: targets.vaultFingerprint
      };
    };

    try {
      if (typeof batchMod?.withBatchStateLock === 'function' && batchStateDir) {
        return await batchMod.withBatchStateLock(batchStateDir, runPreviewBody);
      }
      return await runPreviewBody();
    } finally {
      if (vaultLock.acquired && typeof vaultLock.release === 'function') {
        await vaultLock.release();
      }
    }
  }

  async function emptyVaultAction(req = {}) {
    if (req.confirmed !== true) {
      return { ok: false, action: 'emptyVault', errorCode: 'CONFIRMATION_REQUIRED', error: 'Explicit confirmation required to empty vault' };
    }
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const stateRoot = resolveStateRoot(mergedOpts, primaryAppDir);
    const batchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const batchMod = require('./meter-session-batch');
    const senderKeyEff = String(req.senderKey || mergedOpts.senderKey || '').trim();
    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...mergedOpts, createVaultDir: false }
    );
    if (!vaultLock.acquired) {
      if (vaultLock.errorCode === 'SYMLINK_PATH_BLOCKED' || vaultLock.errorCode === 'VAULT_PATH_UNSAFE') {
        return {
          ok: false,
          action: 'emptyVault',
          errorCode: vaultLock.errorCode,
          error: vaultLock.error || 'Vault path safety check failed'
        };
      }
      if (vaultLock.errorCode !== 'VAULT_DIR_MISSING') {
        return { ok: false, action: 'emptyVault', errorCode: 'VAULT_OPERATION_IN_PROGRESS', error: 'Vault is busy' };
      }
    }
    const runEmptyVaultBody = async () => {
      const liveQuarantined = typeof req._readQuarantinedSessionIds === 'function'
        ? await Promise.resolve(req._readQuarantinedSessionIds())
        : (Array.isArray(req._quarantinedSessionIds) ? req._quarantinedSessionIds : []);
      const targets = await collectEmptyVaultTargetsAsync({
        mergedOpts,
        primaryAppDir,
        stateRoot,
        batchStateDir,
        vaultRoot,
        extraQuarantinedIds: liveQuarantined,
        activeId: req.activeConversationId || req.activeId || ''
      });

      const confirmCheck = batchMod.verifyBatchConfirmation(
        { confirmed: true, confirmToken: req.confirmToken },
        {
          action: 'emptyVault',
          mode: 'permanent',
          sessionIds: targets.purgedIdList,
          senderKey: senderKeyEff,
          strictSender: Boolean(senderKeyEff),
          requireStateful: true,
          currentFingerprints: { __vault__: targets.vaultFingerprint }
        }
      );
      if (!confirmCheck.ok) {
        return {
          ok: false,
          action: 'emptyVault',
          errorCode: confirmCheck.code || 'CONFIRM_TOKEN_REQUIRED',
          error: confirmCheck.error || 'Valid stateful confirmation token is required to empty vault'
        };
      }

      let removedCount = 0;
      let freedBytes = 0;
      let nativePurgedCount = 0;
      let nativePurgeErrors = [];
      const purgedIdList = targets.purgedIdList;
      if (purgedIdList.length > 0 && typeof req._beforeEmptyVaultDiskPurge === 'function') {
        const lsHookRes = await req._beforeEmptyVaultDiskPurge({
          purgedQuarantinedSessionIds: purgedIdList,
          dirs
        });
        if (lsHookRes && typeof lsHookRes.nativePurgedCount === 'number') {
          nativePurgedCount = lsHookRes.nativePurgedCount;
        }
        if (lsHookRes && Array.isArray(lsHookRes.nativeErrors)) {
          nativePurgeErrors = lsHookRes.nativeErrors;
        }
      }

      for (const { txDir, bytes } of targets.vaultTxDirs) {
        const chainCheck = await verifyPathChainNoSymlink(fsp, vaultRoot, txDir, { requireRootExist: true, expectDir: true });
        if (!chainCheck.ok) continue;
        try {
          await fsp.rm(txDir, { recursive: true, force: true });
          removedCount += 1;
          freedBytes += bytes;
        } catch { }
      }
      invalidateVaultBytesCache(vaultRoot);

      const actuallyPurgedTxIds = new Set();
      for (const { bkRoot, txDir, txId: delTxId, bytes } of targets.verifiedDeleteBackupTxDirs) {
        const chainCheck = await verifyPathChainNoSymlink(fsp, bkRoot, txDir, { requireRootExist: true, expectDir: true });
        if (!chainCheck.ok) continue;
        try {
          await fsp.rm(txDir, { recursive: true, force: true });
          removedCount += 1;
          freedBytes += bytes;
          actuallyPurgedTxIds.add(delTxId);
        } catch { }
      }
      for (const bkRoot of targets.backupRoots) {
        invalidateVaultBytesCache(bkRoot);
      }

      if (actuallyPurgedTxIds.size > 0 && batchStateDir && typeof batchMod.updateBatchMetaLockedAsync === 'function') {
        try {
          await batchMod.updateBatchMetaLockedAsync(
            batchStateDir,
            fsImpl,
            (diskMeta) => {
              if (Array.isArray(diskMeta.transactions)) {
                diskMeta.transactions = diskMeta.transactions.filter(
                  (tx) => !(tx && tx.action === 'delete' && actuallyPurgedTxIds.has(String(tx.txId || '')))
                );
              }
            },
            undefined,
            { stateDir: batchStateDir, fs: fsImpl }
          );
        } catch { }
      }

      try {
        const nextLinks = {};
        for (const [txKey, rec] of Object.entries(targets.linksMap || {})) {
          if (targets.clearedLinkTxIds.has(txKey) || actuallyPurgedTxIds.has(txKey)) continue;
          nextLinks[txKey] = rec;
        }
        if (Object.keys(targets.linksMap || {}).length !== Object.keys(nextLinks).length) {
          await writeDeleteLinksMapAsync(mergedOpts, primaryAppDir, nextLinks);
        }
      } catch { }

      if (typeof req._afterEmptyVaultDiskPurge === 'function') {
        try {
          await req._afterEmptyVaultDiskPurge({
            purgedQuarantinedSessionIds: purgedIdList,
            dirs
          });
        } catch { }
      }

      const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, null, fsImpl);
      return {
        ok: true,
        action: 'emptyVault',
        removedCount,
        freedBytes,
        purgedQuarantinedSessionIds: purgedIdList,
        ...(nativePurgedCount > 0 ? { nativePurgedCount } : {}),
        ...(nativePurgeErrors.length > 0 ? { nativeSyncErrors: nativePurgeErrors } : {}),
        pluginStorage
      };
    };

    try {
      if (typeof batchMod?.withBatchStateLock === 'function' && batchStateDir) {
        return await batchMod.withBatchStateLock(batchStateDir, runEmptyVaultBody);
      }
      return await runEmptyVaultBody();
    } finally {
      if (vaultLock.acquired && typeof vaultLock.release === 'function') {
        await vaultLock.release();
      }
    }
  }

  async function openSessionDirAction(req = {}) {
    const cid = String(req.conversationId || '').trim();
    if (!isValidConversationId(cid)) {
      return { ok: false, errorCode: 'INVALID_CONVERSATION_ID', error: 'Invalid conversation ID' };
    }
    const mergedOpts = { ...baseOptions, ...req };
    const dirs = resolveAppDataDirs(mergedOpts);
    let targetDir = '';
    let expectedRealPath = '';
    let sawSymlinkBlocked = false;
    for (const appDir of dirs) {
      const resolvedApp = path.resolve(appDir);
      const cand = path.join(resolvedApp, 'brain', cid);
      const st = await safeLstat(fsp, cand);
      if (!st) continue;
      const chainCheck = await verifyPathChainNoSymlink(fsp, resolvedApp, cand, {
        requireRootExist: true,
        expectDir: true
      });
      if (!chainCheck.ok) {
        if (chainCheck.errorCode === 'SYMLINK_PATH_BLOCKED') sawSymlinkBlocked = true;
        continue;
      }
      if (st.isDirectory() && !st.isSymbolicLink()) {
        try {
          expectedRealPath = typeof fsp.realpath === 'function' ? await fsp.realpath(cand) : cand;
        } catch {
          expectedRealPath = cand;
        }
        targetDir = cand;
        break;
      }
    }
    if (!targetDir) {
      return {
        ok: false,
        errorCode: sawSymlinkBlocked ? 'SYMLINK_PATH_BLOCKED' : 'SESSION_DIR_NOT_FOUND',
        error: sawSymlinkBlocked ? 'Session directory symlink blocked' : 'Session brain directory not found'
      };
    }
    try {
      const revealFn = typeof baseOptions.revealFn === 'function'
        ? baseOptions.revealFn
        : (() => {
            const revealMod = require('./meter-file-reveal');
            return revealMod.revealLocalFileInManagerAsync || revealMod.revealLocalFileInManager;
          })();
      if (typeof revealFn === 'function') {
        const r = await revealFn(targetDir, { fs: fsImpl, expectedRealPath });
        return {
          ok: Boolean(r && r.ok !== false),
          action: 'openSessionDir',
          conversationId: cid,
          ...(r && r.ok === false ? { errorCode: r.errorCode || r.code || 'REVEAL_FAILED', error: r.error || 'Reveal failed' } : {})
        };
      }
    } catch { }
    return { ok: false, errorCode: 'REVEAL_UNAVAILABLE', error: 'File reveal unavailable' };
  }

  async function previewStorageCleanupImpact(req = {}, options = {}) {
    const merged = { ...baseOptions, ...options, ...(req && typeof req === 'object' ? req : {}) };
    const category = String(merged.category || '').trim();
    const mode = String(merged.mode || 'sessions').trim().toLowerCase();
    const guard = merged.safeDeleteGuard || defaultSafeDeleteGuard;
    const dirs = resolveAppDataDirs(merged);
    const primaryAppDir = dirs[0] || '';
    const activeSessionId = typeof merged.activeSessionId === 'string' && merged.activeSessionId.trim()
      ? merged.activeSessionId.trim()
      : null;

    if (category === 'pluginStatsAndBackups') {
      const externalT3DirSet = buildExternalT3DirSet(dirs, merged, fsImpl);
      const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
      const bmOpts = resolvePluginBookmarksOptions(merged, primaryAppDir, fsImpl);
      return await previewRetentionCleanupAsync(merged, {
        ...merged,
        agDirs: mutableDirs.length > 0 ? mutableDirs : undefined,
        stateDir: merged.stateDir || path.dirname(resolveBookmarksFilePath(bmOpts)),
        fs: fsImpl,
        safeDeleteGuard: guard
      });
    }

    if (category === 'batchSessions') {
      const batchMod = loadSessionBatchModSafe();
      if (!batchMod || typeof batchMod.previewBatchImpact !== 'function') {
        return { ok: false, errorCode: 'BATCH_BACKEND_UNAVAILABLE', error: 'Batch session module unavailable.' };
      }
      const res = batchMod.previewBatchImpact(
        { action: 'delete', sessionIds: merged.sessionIds || merged.conversationIds || [], activeSessionId },
        { ...merged, safeDeleteGuard: guard }
      );
      if (!res || !res.ok) return res;
      return {
        ...res,
        category: 'batchSessions',
        confirmToken: res.safeDeleteConfirmToken || res.confirmToken,
        batchConfirmToken: res.confirmToken,
        fingerprint: res.safeDeleteFingerprint
      };
    }

    if (category === 'sessionTemp') {
      const rawIds = merged.conversationIds || merged.sessionIds;
      let targetIds = null;
      if (Array.isArray(rawIds)) {
        const sc = validateTargetScopeIdentifiers(rawIds, { allowEmpty: false, fieldName: 'conversationIds' });
        if (!sc.ok) return { ok: false, errorCode: sc.code, error: sc.error };
        targetIds = sc.ids.filter(isValidConversationId);
        if (targetIds.length === 0) return { ok: false, errorCode: 'INVALID_CONVERSATION_IDS', error: 'No valid conversationIds provided.' };
      }
      const optionalRelFilter = Array.isArray(merged.targetRelPaths) && merged.targetRelPaths.length > 0
        ? new Set(merged.targetRelPaths.map(toPosixRelPath).filter(isAllowedReclaimRelPath))
        : null;
      const scanRes = await scanAllSessionsStorage({ ...merged, conversationIds: targetIds || undefined });
      const affectedSessions = [];
      const targets = [];
      let totalBytes = 0;
      let fileCount = 0;
      for (const sess of (scanRes.sessions || [])) {
        const cands = (Array.isArray(sess.reclaimCandidates) ? sess.reclaimCandidates : [])
          .filter((c) => c && (!optionalRelFilter || optionalRelFilter.has(toPosixRelPath(c.relPath))));
        if (cands.length === 0) continue;
        let sessBytes = 0;
        for (const c of cands) {
          const sz = Math.max(0, Number(c.size) || 0);
          sessBytes += sz;
          totalBytes += sz;
          fileCount += 1;
          targets.push({ id: `${sess.conversationId}/${toPosixRelPath(c.relPath)}`, bytes: sz, subkind: 'temp' });
        }
        affectedSessions.push({
          id: sess.conversationId,
          title: sess.title || sess.conversationId,
          fileCount: cands.length,
          bytes: sessBytes
        });
      }
      const scopeIds = affectedSessions.map((s) => s.id);
      const effectiveMode = targetIds ? 'sessions' : 'all';
      const fp = computeImpactFingerprint({
        category: 'sessionTemp',
        mode: effectiveMode,
        itemCount: fileCount,
        reclaimableBytes: totalBytes,
        scopeIds,
        targets
      });
      return guard.issuePreviewToken({
        category: 'sessionTemp',
        mode: effectiveMode,
        fingerprint: fp,
        itemCount: fileCount,
        reclaimableBytes: totalBytes,
        scopeIds,
        activeSessionId,
        affectedSessions,
        affectedArtifacts: targets.slice(0, 50),
        cascadeEffects: [],
        untouchedGuarantees: [
          'Core transcripts (transcript.jsonl), conversation databases, and media artifacts remain untouched',
          'Composer drafts, session bookmarks, session statuses, and pricing_ledger_v1.sqlite remain untouched'
        ],
        reversible: true,
        undoWindowHint: 'Backed up in storage reclaim vault (7-day undo window).'
      });
    }

    if (category === 'composerDrafts') {
      const normMode = mode === 'current' ? 'sessions' : mode;
      if (!['all', 'orphans', 'scopes', 'sessions'].includes(normMode)) {
        return { ok: false, errorCode: 'INVALID_RECLAIM_MODE', error: `Unsupported draft mode: ${normMode}` };
      }
      if (normMode === 'sessions' || normMode === 'scopes') {
        const rawList = normMode === 'scopes' ? (merged.scopeKeys || []) : (merged.conversationIds || merged.sessionIds || []);
        const sc = validateTargetScopeIdentifiers(rawList, { allowEmpty: false, fieldName: normMode === 'scopes' ? 'scopeKeys' : 'conversationIds' });
        if (!sc.ok) return { ok: false, errorCode: sc.code, error: sc.error };
      }
      const draftsHome = resolvePluginDraftsHome(merged, primaryAppDir);
      const draftsBackend = loadDraftsStorageBackendSafe(merged);
      if (!draftsBackend || typeof draftsBackend.prepareComposerDraftReclaimSnapshotLocked !== 'function') {
        return { ok: false, errorCode: 'DRAFTS_BACKEND_UNAVAILABLE', error: 'Composer drafts storage backend unavailable.' };
      }
      let activeSessionIds = null;
      if (normMode === 'orphans') {
        const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, merged);
        if (!discovery.reliable) {
          return {
            ok: false,
            errorCode: ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
            error: 'Active session enumeration is unreliable; orphan draft cleanup aborted.'
          };
        }
        activeSessionIds = discovery.activeIds;
      }
      const draftsInspect = inspectComposerDraftsForStorageSync(merged, primaryAppDir, activeSessionIds);
      const totalBaselineCount = Number(draftsInspect.draftsInfo?.totalCount || 0);
      const prepRes = draftsBackend.prepareComposerDraftReclaimSnapshotLocked({
        overridePathOrDir: draftsHome || undefined,
        mode: normMode,
        scopeKeys: Array.isArray(merged.scopeKeys) ? merged.scopeKeys : undefined,
        conversationIds: Array.isArray(merged.conversationIds) ? merged.conversationIds : undefined,
        sessionIds: Array.isArray(merged.sessionIds) ? merged.sessionIds : undefined,
        activeSessionIds: activeSessionIds || undefined,
        protectedScopeKeys: Array.isArray(merged.protectedScopeKeys) ? merged.protectedScopeKeys : undefined,
        snapshotLimitBytes: 0
      });
      if (!prepRes || !prepRes.ok) {
        return { ok: false, errorCode: prepRes?.errorCode || 'DRAFT_PREVIEW_FAILED', error: prepRes?.error || 'Draft preview failed.' };
      }
      const targetKeys = Array.isArray(prepRes.targetKeys) ? prepRes.targetKeys : [];
      const reclaimBytes = Number(prepRes.predictedReclaimableBytes ?? prepRes.estimatedBytes ?? 0);
      const byScopeMap = draftsInspect.draftsInfo?.byScope || {};
      const fp = computeImpactFingerprint({
        category: 'composerDrafts',
        mode: normMode,
        itemCount: targetKeys.length,
        reclaimableBytes: reclaimBytes,
        scopeIds: targetKeys,
        targets: targetKeys.map((sk) => {
          const info = byScopeMap[sk] || null;
          return {
            id: sk,
            bytes: Math.max(0, Number(info?.bytes || 0)),
            subkind: `draft_scope:${Math.max(0, Number(info?.attachmentCount || 0))}`
          };
        })
      });
      return guard.issuePreviewToken({
        category: 'composerDrafts',
        mode: normMode,
        fingerprint: fp,
        itemCount: targetKeys.length,
        totalBaselineCount,
        reclaimableBytes: reclaimBytes,
        scopeIds: targetKeys,
        activeSessionId,
        affectedSessions: targetKeys.map((sk) => ({ id: sk, title: sk })),
        affectedArtifacts: [{
          id: draftsInspect.draftsInfo?.filePath || 'composer_drafts_v1.json',
          attachmentCount: Number(prepRes.predictedAttachmentCount || 0),
          bytes: reclaimBytes
        }],
        cascadeEffects: [],
        untouchedGuarantees: [
          'Original local files on disk remain completely untouched',
          'Core conversations, session bookmarks, session statuses, and pricing_ledger_v1.sqlite remain untouched'
        ],
        reversible: true,
        undoWindowHint: 'Backed up in storage reclaim vault (one-click undo supported).'
      });
    }

    if (category === 'sessionBookmarks') {
      const normMode = (mode === 'all' || mode === 'sessions') ? mode : 'orphans';
      if (normMode === 'sessions') {
        const sc = validateTargetScopeIdentifiers(merged.sessionIds || merged.conversationIds || [], { allowEmpty: false, fieldName: 'sessionIds' });
        if (!sc.ok) return { ok: false, errorCode: sc.code, error: sc.error };
      }
      const bmOpts = resolvePluginBookmarksOptions(merged, primaryAppDir, fsImpl);
      const bmFilePath = resolveBookmarksFilePath(bmOpts);
      const beforeRead = readSessionBookmarksStoreSync({ ...bmOpts, filePath: bmFilePath });
      const allBookmarks = Array.isArray(beforeRead.store?.bookmarks) ? beforeRead.store.bookmarks : [];
      let matched = [];
      if (normMode === 'all') {
        matched = allBookmarks.slice();
      } else if (normMode === 'orphans') {
        const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, {
          ...merged,
          hasPersistedBookmarks: allBookmarks.length > 0
        });
        if (!discovery.reliable) {
          return {
            ok: false,
            errorCode: ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
            error: 'Active session enumeration is unreliable; orphan bookmark cleanup aborted.'
          };
        }
        const activeNorm = new Set(Array.from(discovery.activeIds).map((id) => normalizeBookmarkCascadeId(id)).filter(Boolean));
        matched = allBookmarks.filter((b) => !activeNorm.has(b.cascadeId));
      } else {
        const idSet = new Set((merged.sessionIds || merged.conversationIds || []).map((id) => normalizeBookmarkCascadeId(id)).filter(Boolean));
        matched = allBookmarks.filter((b) => idSet.has(b.cascadeId));
      }
      const scopeIds = Array.from(new Set(matched.map((b) => b.cascadeId))).sort();
      const approxBytes = normMode === 'all'
        ? beforeRead.fileBytes
        : Math.round((beforeRead.fileBytes * matched.length) / Math.max(1, allBookmarks.length));
      const fp = computeImpactFingerprint({
        category: 'sessionBookmarks',
        mode: normMode,
        itemCount: matched.length,
        reclaimableBytes: approxBytes,
        scopeIds,
        targets: matched.map((b) => ({ id: b.id, bytes: 0, subkind: b.cascadeId }))
      });
      return guard.issuePreviewToken({
        category: 'sessionBookmarks',
        mode: normMode,
        fingerprint: fp,
        itemCount: matched.length,
        totalBaselineCount: allBookmarks.length,
        reclaimableBytes: approxBytes,
        scopeIds,
        activeSessionId,
        affectedSessions: scopeIds.map((cid) => ({
          id: cid,
          count: matched.filter((b) => b.cascadeId === cid).length
        })),
        affectedArtifacts: [{ id: bmFilePath, count: matched.length, bytes: approxBytes }],
        cascadeEffects: [],
        untouchedGuarantees: [
          'Only removes persisted bookmark index entries',
          'Conversations, composer drafts, session statuses, and pricing_ledger_v1.sqlite remain untouched'
        ],
        reversible: true,
        undoWindowHint: 'Backed up in storage reclaim vault (one-click undo supported).'
      });
    }

    if (category === 'sessionStatus') {
      const normMode = (mode === 'all' || mode === 'sessions') ? mode : 'orphans';
      if (normMode === 'sessions') {
        const sc = validateTargetScopeIdentifiers(merged.sessionIds || merged.conversationIds || [], { allowEmpty: false, fieldName: 'sessionIds' });
        if (!sc.ok) return { ok: false, errorCode: sc.code, error: sc.error };
      }
      const batchMod = loadSessionBatchModSafe();
      if (!batchMod || typeof batchMod.inspectSessionStatusStorageSync !== 'function') {
        return { ok: false, errorCode: 'STATUS_BACKEND_UNAVAILABLE', error: 'Session status backend unavailable.' };
      }
      const bmOpts = resolvePluginBookmarksOptions(merged, primaryAppDir, fsImpl);
      const bmStateDir = path.dirname(resolveBookmarksFilePath(bmOpts));
      let activeSessionIds = null;
      if (normMode === 'orphans') {
        const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, merged);
        if (!discovery.reliable) {
          return {
            ok: false,
            errorCode: ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
            error: 'Active session enumeration is unreliable; orphan session status cleanup aborted.'
          };
        }
        activeSessionIds = discovery.activeIds;
      }
      const statusTargetDir = resolveSessionStatusTargetDir(merged, primaryAppDir, bmStateDir, fsImpl);
      const stInfo = batchMod.inspectSessionStatusStorageSync({
        stateDir: bmStateDir,
        agDir: primaryAppDir,
        statusStoreDir: statusTargetDir,
        ...(merged.statusStorePath ? { statusStorePath: merged.statusStorePath } : {}),
        syncStatusStore: true,
        fs: fsImpl,
        ...(activeSessionIds ? { activeSessionIds } : {})
      });
      let targetSessionIds = [];
      if (normMode === 'all') {
        targetSessionIds = Object.keys(stInfo.bySession || {}).sort();
      } else if (normMode === 'orphans') {
        targetSessionIds = (stInfo.orphanSessionIds || []).slice().sort();
      } else {
        const reqSet = new Set((merged.sessionIds || merged.conversationIds || []).map((id) => batchMod.normalizeSessionStatusStoreKey(id)).filter(Boolean));
        targetSessionIds = Object.keys(stInfo.bySession || {}).filter((sid) => reqSet.has(sid)).sort();
      }
      let manualCount = 0;
      let autoCount = 0;
      for (const sid of targetSessionIds) {
        const item = stInfo.bySession[sid];
        if (item && item.source === 'auto') autoCount += 1;
        else manualCount += 1;
      }
      const approxBytes = normMode === 'all'
        ? stInfo.bytes
        : Math.round((stInfo.bytes * targetSessionIds.length) / Math.max(1, stInfo.totalCount));
      const fp = computeImpactFingerprint({
        category: 'sessionStatus',
        mode: normMode,
        itemCount: targetSessionIds.length,
        reclaimableBytes: approxBytes,
        scopeIds: targetSessionIds,
        targets: targetSessionIds.map((sid) => ({
          id: sid,
          bytes: 0,
          subkind: `status_session:${stInfo.bySession[sid]?.status || ''}:${stInfo.bySession[sid]?.source || ''}`
        }))
      });
      return guard.issuePreviewToken({
        category: 'sessionStatus',
        mode: normMode,
        fingerprint: fp,
        itemCount: targetSessionIds.length,
        totalBaselineCount: stInfo.totalCount,
        reclaimableBytes: approxBytes,
        scopeIds: targetSessionIds,
        activeSessionId,
        affectedSessions: targetSessionIds.map((sid) => ({
          id: sid,
          status: stInfo.bySession[sid]?.status || null,
          source: stInfo.bySession[sid]?.source || 'manual'
        })),
        affectedArtifacts: [{ id: stInfo.filePath, count: targetSessionIds.length, bytes: approxBytes }],
        cascadeEffects: [],
        untouchedGuarantees: [
          'Only clears persisted session status badges (session_status_v1.json)',
          'Conversations, composer drafts, bookmarks, and pricing_ledger_v1.sqlite remain untouched'
        ],
        reversible: true,
        undoWindowHint: 'Backed up in storage reclaim vault (one-click undo supported).',
        extra: { manualCount, autoCount }
      });
    }

    return { ok: false, errorCode: 'INVALID_CLEANUP_CATEGORY', error: `Unsupported cleanup preview category: ${category}` };
  }

  async function reclaimSessionStatuses(options = {}) {
    if (!options || options.confirmed !== true) {
      return {
        ok: false,
        action: 'reclaimSessionStatuses',
        errorCode: 'CONFIRMATION_REQUIRED',
        error: '执行会话状态清理必须显式确认 (confirmed === true)',
        txId: null,
        removedCount: 0,
        reclaimedBytes: 0,
        statusesChanged: false
      };
    }

    const mergedOpts = { ...baseOptions, ...options };
    const batchMod = loadSessionBatchModSafe();
    if (!batchMod || typeof batchMod.inspectSessionStatusStorageSync !== 'function' || typeof batchMod.updateSessionStatusStoreLockedSync !== 'function') {
      return {
        ok: false,
        action: 'reclaimSessionStatuses',
        errorCode: 'STATUS_BACKEND_UNAVAILABLE',
        error: '会话状态存储后端不可用',
        txId: null,
        removedCount: 0,
        reclaimedBytes: 0,
        statusesChanged: false
      };
    }

    const rawMode = String(options.mode || 'orphans').trim().toLowerCase();
    const mode = (rawMode === 'all' || rawMode === 'sessions') ? rawMode : 'orphans';
    if (mode === 'sessions') {
      const sc = validateTargetScopeIdentifiers(options.sessionIds || options.conversationIds || [], { allowEmpty: false, fieldName: 'sessionIds' });
      if (!sc.ok) {
        return { ok: false, action: 'reclaimSessionStatuses', mode, errorCode: sc.code, error: sc.error, txId: null, removedCount: 0, reclaimedBytes: 0, statusesChanged: false };
      }
    }

    const dirs = resolveAppDataDirs(mergedOpts);
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const bmOpts = resolvePluginBookmarksOptions(mergedOpts, primaryAppDir, fsImpl);
    const bmStateDir = path.dirname(resolveBookmarksFilePath(bmOpts));

    const vaultLock = await acquireVaultOperationLock(
      fsp,
      vaultRoot,
      { op: 'reclaim', txId: null },
      { ...mergedOpts, createVaultDir: true }
    );
    if (!vaultLock.acquired) {
      return {
        ok: false,
        action: 'reclaimSessionStatuses',
        mode,
        errorCode: vaultLock.holderOp === 'restore' ? 'VAULT_OPERATION_IN_PROGRESS' : 'RECLAIM_IN_PROGRESS',
        error: '当前已有存储清理或还原任务正在执行，请稍候重试',
        txId: null,
        removedCount: 0,
        reclaimedBytes: 0,
        statusesChanged: false
      };
    }

    try {
      let activeSessionIds = null;
      if (mode === 'orphans') {
        const discovery = await discoverActiveSessionsWithReliabilityAsync(dirs, mergedOpts);
        if (!discovery.reliable) {
          return {
            ok: false,
            action: 'reclaimSessionStatuses',
            mode,
            errorCode: ERR_ACTIVE_SESSION_ENUM_UNRELIABLE,
            error: '活跃会话枚举不可靠，已中止孤儿状态清理以防误删',
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            statusesChanged: false
          };
        }
        activeSessionIds = discovery.activeIds;
      }

      const statusTargetDir = resolveSessionStatusTargetDir(mergedOpts, primaryAppDir, bmStateDir, fsImpl);
      const stInfo = batchMod.inspectSessionStatusStorageSync({
        stateDir: bmStateDir,
        agDir: primaryAppDir,
        statusStoreDir: statusTargetDir,
        ...(mergedOpts.statusStorePath ? { statusStorePath: mergedOpts.statusStorePath } : {}),
        syncStatusStore: true,
        fs: fsImpl,
        ...(activeSessionIds ? { activeSessionIds } : {})
      });
      const statusFilePath = stInfo.filePath;
      let targetSessionIds = [];
      if (mode === 'all') {
        targetSessionIds = Object.keys(stInfo.bySession || {}).sort();
      } else if (mode === 'orphans') {
        targetSessionIds = (stInfo.orphanSessionIds || []).slice().sort();
      } else {
        const reqSet = new Set((options.sessionIds || options.conversationIds || []).map((id) => batchMod.normalizeSessionStatusStoreKey(id)).filter(Boolean));
        targetSessionIds = Object.keys(stInfo.bySession || {}).filter((sid) => reqSet.has(sid)).sort();
      }

      const approxBytes = mode === 'all'
        ? stInfo.bytes
        : Math.round((stInfo.bytes * targetSessionIds.length) / Math.max(1, stInfo.totalCount));
      const actualFp = computeImpactFingerprint({
        category: 'sessionStatus',
        mode,
        itemCount: targetSessionIds.length,
        reclaimableBytes: approxBytes,
        scopeIds: targetSessionIds,
        targets: targetSessionIds.map((sid) => ({
          id: sid,
          bytes: 0,
          subkind: `status_session:${stInfo.bySession[sid]?.status || ''}:${stInfo.bySession[sid]?.source || ''}`
        }))
      });

      if (options.cliConfirmed !== true) {
        const guard = mergedOpts.safeDeleteGuard || defaultSafeDeleteGuard;
        const tokRes = guard.verifyAndConsumeToken({
          confirmToken: options.confirmToken,
          expectedFingerprint: options.expectedFingerprint,
          actualFingerprint: actualFp,
          category: 'sessionStatus',
          expectedActiveSessionId: options.expectedActiveSessionId,
          currentActiveSessionId: options.currentActiveSessionId
        });
        if (!tokRes.ok) {
          return {
            ok: false,
            action: 'reclaimSessionStatuses',
            mode,
            errorCode: tokRes.code,
            error: tokRes.error,
            ...(tokRes.reason ? { reason: tokRes.reason } : {}),
            txId: null,
            removedCount: 0,
            reclaimedBytes: 0,
            statusesChanged: false
          };
        }
      }

      if (targetSessionIds.length === 0) {
        const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, activeSessionIds, fsImpl);
        return {
          ok: true,
          action: 'reclaimSessionStatuses',
          mode,
          txId: null,
          removedCount: 0,
          removedSessionIds: [],
          reclaimedBytes: 0,
          statusesChanged: false,
          pluginStorage
        };
      }

      assertSafeWriteTarget(statusFilePath, mergedOpts);
      const chainCheck = await verifyPathChainNoSymlink(fsp, path.dirname(statusFilePath), statusFilePath, {
        requireRootExist: true,
        expectFile: true
      });
      if (!chainCheck.ok) {
        return {
          ok: false,
          action: 'reclaimSessionStatuses',
          mode,
          errorCode: chainCheck.errorCode || 'SYMLINK_PATH_BLOCKED',
          error: '会话状态文件路径安全链校验未通过',
          txId: null,
          removedCount: 0,
          reclaimedBytes: 0,
          statusesChanged: false
        };
      }

      const txId = `tx_${Date.now()}_${crypto.randomBytes(5).toString('hex')}`;
      const txDir = path.join(vaultRoot, txId);
      const blobsDir = path.join(txDir, 'blobs');
      const manifestPath = path.join(txDir, 'manifest.json');
      const createdAt = Date.now();
      const rawBeforeBuf = await fsp.readFile(statusFilePath);
      const beforeBytes = rawBeforeBuf.length;
      const beforeSha = sha256Buffer(rawBeforeBuf);

      await fsp.mkdir(blobsDir, { recursive: true, mode: 0o700 });
      const compressed = await gzipAsync(rawBeforeBuf);
      const blobAbs = path.join(blobsDir, STATUS_BACKUP_BLOB_FILENAME);
      await fsp.writeFile(blobAbs, compressed, { mode: 0o600 });

      const pluginStatusBackup = {
        existed: true,
        filePath: statusFilePath,
        blobFile: STATUS_BACKUP_BLOB_FILENAME,
        size: beforeBytes,
        sha256: beforeSha,
        mode,
        removedCount: targetSessionIds.length,
        removedSessionIds: targetSessionIds
      };

      const stagingManifest = buildSignedManifestPayload({
        version: 1,
        txId,
        createdAt,
        state: 'staging',
        totalReclaimedBytes: 0,
        fileCount: 0,
        policy: null,
        entries: [],
        pluginStatusBackup
      });
      await atomicWriteJsonAsync(fsp, manifestPath, stagingManifest, { mode: 0o600, dirMode: 0o700 });

      const targetSet = new Set(targetSessionIds);
      let removedCount = 0;
      const writeRes = batchMod.updateSessionStatusStoreLockedSync(statusFilePath, fsImpl, (entries) => {
        for (const k of Object.keys(entries)) {
          if (targetSet.has(batchMod.normalizeSessionStatusStoreKey(k))) {
            delete entries[k];
            removedCount += 1;
          }
        }
      }, mergedOpts.lockOptions);

      if (!writeRes || !writeRes.ok) {
        return {
          ok: false,
          action: 'reclaimSessionStatuses',
          mode,
          errorCode: writeRes?.code || 'STATUS_WRITE_FAILED',
          error: writeRes?.error || '写入会话状态文件失败',
          txId,
          removedCount: 0,
          reclaimedBytes: 0,
          statusesChanged: false
        };
      }

      let afterBytes = 0;
      try { afterBytes = fsImpl.statSync(statusFilePath).size; } catch { }
      const reclaimedBytes = Math.max(0, beforeBytes - afterBytes);
      pluginStatusBackup.removedCount = removedCount;

      const committedManifest = buildSignedManifestPayload({
        version: 1,
        txId,
        createdAt,
        committedAt: Date.now(),
        state: 'committed',
        totalReclaimedBytes: reclaimedBytes,
        fileCount: removedCount,
        policy: null,
        entries: [],
        pluginStatusBackup
      });
      await atomicWriteJsonAsync(fsp, manifestPath, committedManifest, { mode: 0o600, dirMode: 0o700 });
      invalidateVaultBytesCache(vaultRoot);

      const pluginStorage = inspectPluginStorageSync(mergedOpts, primaryAppDir, activeSessionIds, fsImpl);
      return {
        ok: true,
        action: 'reclaimSessionStatuses',
        mode,
        txId,
        vaultManifestPath: manifestPath,
        removedCount,
        removedSessionIds: targetSessionIds,
        reclaimedBytes,
        statusesChanged: removedCount > 0,
        pluginStorage
      };
    } finally {
      await vaultLock.release();
    }
  }

  async function reclaimPluginStatsAndBackups(options = {}) {
    const merged = { ...baseOptions, ...options };
    const dirs = resolveAppDataDirs(merged);
    const externalT3DirSet = buildExternalT3DirSet(dirs, merged, fsImpl);
    const mutableDirs = filterMutableAppDataDirs(dirs, externalT3DirSet);
    const primaryAppDir = mutableDirs[0] || dirs[0] || '';
    const bmOpts = resolvePluginBookmarksOptions(merged, primaryAppDir, fsImpl);
    const res = await executeRetentionCleanupAsync(merged, {
      ...merged,
      agDirs: mutableDirs.length > 0 ? mutableDirs : undefined,
      stateDir: merged.stateDir || path.dirname(resolveBookmarksFilePath(bmOpts)),
      fs: fsImpl,
      safeDeleteGuard: merged.safeDeleteGuard || defaultSafeDeleteGuard
    });
    if (res && res.ok) {
      const pluginStorage = inspectPluginStorageSync({ ...merged, includePluginStatsRetention: true }, primaryAppDir, null, fsImpl);
      return { ...res, pluginStorage };
    }
    return res;
  }

  async function dispatchStorageCleanupAction(payload = {}, options = {}) {
    const trustedHooks = (options && typeof options === 'object')
      ? {
          ...(typeof options._beforeDiskDelete === 'function' ? { _beforeDiskDelete: options._beforeDiskDelete } : {}),
          ...(typeof options._onDiskDeleteRollback === 'function' ? { _onDiskDeleteRollback: options._onDiskDeleteRollback } : {}),
          ...(typeof options._afterDiskDeleteInLock === 'function' ? { _afterDiskDeleteInLock: options._afterDiskDeleteInLock } : {}),
          ...(typeof options._afterRestoreInLock === 'function' ? { _afterRestoreInLock: options._afterRestoreInLock } : {}),
          ...(typeof options._readQuarantinedSessionIds === 'function' ? { _readQuarantinedSessionIds: options._readQuarantinedSessionIds } : {}),
          ...(typeof options._beforeEmptyVaultDiskPurge === 'function' ? { _beforeEmptyVaultDiskPurge: options._beforeEmptyVaultDiskPurge } : {}),
          ...(typeof options._afterEmptyVaultDiskPurge === 'function' ? { _afterEmptyVaultDiskPurge: options._afterEmptyVaultDiskPurge } : {}),
          ...(Array.isArray(options._quarantinedSessionIds) ? { _quarantinedSessionIds: options._quarantinedSessionIds } : {})
        }
      : {};
    const req = (payload && typeof payload === 'object')
      ? { ...options, ...payload, ...trustedHooks }
      : { ...options };
    const action = String(req.action || '').trim();
    if (action === 'previewImpact' || action === 'preview_impact') {
      return previewStorageCleanupImpact(req, options);
    }
    if (action === 'restore') {
      return restoreReclaimedStorage(req.txId, req);
    }
    if (action === 'listTransactions') {
      const txs = await listReclaimTransactions(req);
      return { ok: true, transactions: txs };
    }
    if (action === 'reclaimComposerDrafts' || action === 'reclaim_composer_drafts' || action === 'reclaimDrafts') {
      return reclaimComposerDrafts(req);
    }
    if (action === 'reclaimBookmarks' || action === 'reclaim_bookmarks') {
      return reclaimPluginBookmarks(req);
    }
    if (action === 'reclaimSidebarDecorations' || action === 'reclaim_sidebar_decorations' || action === 'reclaimDecorations') {
      return reclaimSidebarDecorations(req);
    }
    if (action === 'archiveSessions' || action === 'unarchiveSessions') {
      return archiveSessionsAction(req);
    }
    if (action === 'previewDeleteSessions') {
      return previewDeleteSessionsAction(req);
    }
    if (action === 'deleteSessions') {
      return deleteSessionsAction(req);
    }
    if (action === 'restoreDeletedSessions') {
      return restoreDeletedSessionsAction(req);
    }
    if (action === 'previewEmptyVault') {
      return previewEmptyVaultAction(req);
    }
    if (action === 'emptyVault') {
      return emptyVaultAction(req);
    }
    if (action === 'openSessionDir') {
      return openSessionDirAction(req);
    }
    if (action === 'reclaimSessionStatuses' || action === 'reclaim_session_statuses') {
      return reclaimSessionStatuses(req);
    }
    if (action === 'reclaimPluginStatsAndBackups' || action === 'reclaim_plugin_stats_backups') {
      return reclaimPluginStatsAndBackups(req);
    }
    return reclaimSessionTempStorage(req);
  }

  async function listReclaimTransactions(options = {}) {
    const mergedOpts = { ...baseOptions, ...options };
    const dirs = resolveAppDataDirs(mergedOpts);
    const managedBrainRoots = dirs.map((d) => path.resolve(d, 'brain'));
    const primaryAppDir = dirs[0] || '';
    const vaultRoot = resolveVaultRootDir(mergedOpts, primaryAppDir);
    const stateRoot = resolveStateRoot(mergedOpts, primaryAppDir);
    const batchStateDir = resolveEffectiveBatchStateDir(mergedOpts, primaryAppDir);
    const out = [];
    const seenTxIds = new Set();

    const rootStat = await safeLstat(fsp, vaultRoot);
    if (rootStat && rootStat.isDirectory() && !rootStat.isSymbolicLink()) {
      const includeStaging = options.includeStaging === true;
      const entries = await fsp.readdir(vaultRoot, { withFileTypes: true }).catch(() => []);
      for (const d of entries) {
        if (!d || !d.isDirectory() || !isValidTxId(d.name)) continue;
        const txDir = path.join(vaultRoot, d.name);
        const txChainCheck = await verifyPathChainNoSymlink(fsp, vaultRoot, txDir, {
          requireRootExist: true,
          expectDir: true
        });
        if (!txChainCheck.ok) continue;
        const manifestPath = path.join(txDir, 'manifest.json');
        const manifestStat = await safeLstat(fsp, manifestPath);
        if (!manifestStat || manifestStat.isSymbolicLink() || !manifestStat.isFile()) continue;
        const mf = await readJsonIfExistsAsync(fsp, manifestPath);
        if (mf && mf.txId === d.name) {
          const txState = typeof mf.state === 'string' && mf.state.trim() ? mf.state.trim() : 'unknown';
          const isStagingResidual = txState === 'staging';
          const isRestorableState = RESTORABLE_MANIFEST_STATES.has(txState);
          let stagingRecovery = null;
          if (isStagingResidual) {
            stagingRecovery = await inspectStagingRecoveryEntriesAsync(txDir, mf, managedBrainRoots, options);
          }
          const isRecoverableStaging = Boolean(stagingRecovery && stagingRecovery.recoverable);
          if (!isRestorableState && !isRecoverableStaging && !includeStaging) {
            continue;
          }
          const restoredAt = mf.restoredAt || null;
          const alreadyRestored = Number.isFinite(Number(restoredAt)) && Number(restoredAt) > 0;
          seenTxIds.add(mf.txId);
          out.push({
            txId: mf.txId,
            txKind: 'reclaim',
            state: txState,
            restorable: (isRestorableState || isRecoverableStaging) && !alreadyRestored,
            uncommittedResidual: isStagingResidual,
            ...(isRecoverableStaging ? {
              recoverableMissingFileCount: stagingRecovery.missingCount,
              recoverableMissingBytes: stagingRecovery.missingBytes
            } : {}),
            createdAt: mf.createdAt,
            restoredAt,
            totalReclaimedBytes: mf.totalReclaimedBytes || 0,
            fileCount: mf.fileCount || 0,
            hasDraftBackup: Boolean(mf.pluginDraftBackup),
            draftMode: mf.pluginDraftBackup?.mode || null,
            hasBookmarkBackup: Boolean(mf.pluginBookmarkBackup),
            bookmarkMode: mf.pluginBookmarkBackup?.mode || null,
            hasDecorationBackup: Boolean(mf.pluginSidebarDecorationsBackup),
            decorationMode: mf.pluginSidebarDecorationsBackup?.mode || null,
            hasStatusBackup: Boolean(mf.pluginStatusBackup),
            statusMode: mf.pluginStatusBackup?.mode || null
          });
        }
      }
    }

    const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
    const backupRoots = [];
    const seenBackupNorms = new Set();
    for (const baseDir of [stateRoot, batchStateDir]) {
      if (!baseDir) continue;
      const cand = path.join(path.resolve(baseDir), 'session_batch_backups');
      const norm = normalizeFsPathForCompare(cand);
      if (seenBackupNorms.has(norm)) continue;
      seenBackupNorms.add(norm);
      backupRoots.push(cand);
    }
    for (const bkRoot of backupRoots) {
      const bkStat = await safeLstat(fsp, bkRoot);
      if (!bkStat || !bkStat.isDirectory() || bkStat.isSymbolicLink()) continue;
      const bkEntries = await fsp.readdir(bkRoot, { withFileTypes: true }).catch(() => []);
      for (const d of bkEntries) {
        if (!d || !d.isDirectory() || (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())) continue;
        if (seenTxIds.has(d.name)) continue;
        const mf = await readJsonIfExistsAsync(fsp, path.join(bkRoot, d.name, 'manifest.json'));
        if (!mf || mf.txId !== d.name || mf.action !== 'delete') continue;
        seenTxIds.add(mf.txId);
        const createdMs = Date.parse(String(mf.createdAt || '')) || Number(mf.createdAt) || 0;
        const restoredMs = mf.undoneAt ? (Date.parse(String(mf.undoneAt)) || Number(mf.undoneAt) || Date.now()) : null;
        const linkRec = linksMap[mf.txId] || null;
        out.push({
          txId: mf.txId,
          txKind: 'session_delete',
          state: restoredMs ? 'restored' : 'committed',
          restorable: !restoredMs && !mf.rolledBackAt,
          uncommittedResidual: false,
          createdAt: createdMs,
          restoredAt: restoredMs,
          totalReclaimedBytes: Number(mf.totalBytes) || 0,
          fileCount: Number(mf.totalFiles) || 0,
          sessionIds: Array.isArray(mf.sessionIds) ? mf.sessionIds.slice() : [],
          sessionCount: Array.isArray(mf.sessionIds) ? mf.sessionIds.length : 0,
          draftReclaimTxId: linkRec?.draftReclaimTxId || null,
          bookmarkReclaimTxId: linkRec?.bookmarkReclaimTxId || null,
          hasDraftBackup: Boolean(linkRec?.draftReclaimTxId),
          hasBookmarkBackup: Boolean(linkRec?.bookmarkReclaimTxId)
        });
      }
    }

    out.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return out;
  }

  async function computeSafeDirectoryBytesAsync(dirPath, maxDepth = 4, maxEntries = 2000) {
    let bytes = 0;
    let visited = 0;
    const stack = [{ dir: dirPath, depth: 0 }];
    while (stack.length > 0 && visited < maxEntries) {
      const { dir, depth } = stack.pop();
      let entries;
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const d of entries) {
        if (visited >= maxEntries) break;
        visited += 1;
        if (!d || !d.name || d.name === '.' || d.name === '..') continue;
        if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
        const abs = path.join(dir, d.name);
        const st = await safeLstat(fsp, abs);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isFile()) {
          bytes += st.size;
        } else if (st.isDirectory() && depth < maxDepth) {
          stack.push({ dir: abs, depth: depth + 1 });
        }
      }
    }
    return bytes;
  }

  async function pruneVaultTransactionsAsync(vaultRootArg = null, pruneOpts = {}) {
    const mergedOpts = { ...baseOptions, ...pruneOpts };
    const pruneDirs = resolveAppDataDirs(mergedOpts);
    const managedBrainRoots = pruneDirs.map((d) => path.resolve(d, 'brain'));
    const resolvedVaultRoot = (typeof vaultRootArg === 'string' && vaultRootArg.trim())
      ? path.resolve(vaultRootArg.trim())
      : resolveVaultRootDir(mergedOpts, pruneDirs[0] || '');
    if (mergedOpts.knownVaultDirExists !== true) {
      const rootStat = await safeLstat(fsp, resolvedVaultRoot);
      if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        return { ok: true, prunedCount: 0, prunedBytes: 0, prunedTxIds: [] };
      }
    }

    const keepMaxCount = Number.isFinite(Number(mergedOpts.keepMaxCount ?? mergedOpts.vaultKeepMaxCount))
      ? Math.max(1, Math.floor(Number(mergedOpts.keepMaxCount ?? mergedOpts.vaultKeepMaxCount)))
      : DEFAULT_VAULT_KEEP_MAX_COUNT;
    const maxTotalBytes = Number.isFinite(Number(mergedOpts.maxTotalBytes ?? mergedOpts.vaultMaxTotalBytes))
      ? Math.max(0, Math.floor(Number(mergedOpts.maxTotalBytes ?? mergedOpts.vaultMaxTotalBytes)))
      : DEFAULT_VAULT_MAX_TOTAL_BYTES;
    const maxAgeMs = Number.isFinite(Number(mergedOpts.maxAgeMs ?? mergedOpts.vaultMaxAgeMs))
      ? Math.max(0, Math.floor(Number(mergedOpts.maxAgeMs ?? mergedOpts.vaultMaxAgeMs)))
      : DEFAULT_VAULT_MAX_AGE_MS;
    const stagingGraceMs = Number.isFinite(Number(mergedOpts.stagingGraceMs ?? mergedOpts.vaultStagingGraceMs))
      ? Math.max(0, Math.floor(Number(mergedOpts.stagingGraceMs ?? mergedOpts.vaultStagingGraceMs)))
      : DEFAULT_VAULT_STAGING_GRACE_MS;
    const nowMs = Number.isFinite(Number(mergedOpts.nowMs)) ? Number(mergedOpts.nowMs) : Date.now();
    const protectTxId = typeof mergedOpts.protectTxId === 'string' ? mergedOpts.protectTxId.trim() : '';

    let dirEntries = [];
    try {
      dirEntries = await fsp.readdir(resolvedVaultRoot, { withFileTypes: true });
    } catch {
      return { ok: true, prunedCount: 0, prunedBytes: 0, prunedTxIds: [] };
    }

    const validTxEntries = dirEntries.filter((d) => (
      d && d.name && d.isDirectory()
      && !(typeof d.isSymbolicLink === 'function' && d.isSymbolicLink())
      && isValidTxId(d.name)
    ));
    if (validTxEntries.length === 0 || (protectTxId && validTxEntries.length === 1 && validTxEntries[0].name === protectTxId)) {
      return { ok: true, prunedCount: 0, prunedBytes: 0, prunedTxIds: [] };
    }

    const records = [];
    for (const d of dirEntries) {
      if (!d || !d.name || !d.isDirectory()) continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      if (!isValidTxId(d.name)) continue;
      const txId = d.name;
      const txDir = path.join(resolvedVaultRoot, txId);
      if (!isSubPathSafe(resolvedVaultRoot, txDir)) continue;
      const chainCheck = await verifyPathChainNoSymlink(fsp, resolvedVaultRoot, txDir, {
        requireRootExist: true,
        expectDir: true
      });
      if (!chainCheck.ok) continue;
      const txStat = await safeLstat(fsp, txDir);
      if (!txStat || !txStat.isDirectory() || txStat.isSymbolicLink()) continue;

      const manifestPath = path.join(txDir, 'manifest.json');
      const manifestStat = await safeLstat(fsp, manifestPath);
      if (manifestStat && manifestStat.isSymbolicLink()) continue;
      const mf = (manifestStat && manifestStat.isFile())
        ? await readJsonIfExistsAsync(fsp, manifestPath)
        : null;

      const blobsDir = path.join(txDir, 'blobs');
      const blobsStat = await safeLstat(fsp, blobsDir);
      if (blobsStat && blobsStat.isSymbolicLink()) continue;

      const txBytes = await computeSafeDirectoryBytesAsync(txDir, 3, 2000);
      const state = typeof mf?.state === 'string' && mf.state.trim() ? mf.state.trim() : 'staging';
      const createdAt = Number.isFinite(Number(mf?.createdAt)) && Number(mf.createdAt) > 0
        ? Number(mf.createdAt)
        : (Number(txStat.mtimeMs) || nowMs);
      const restoredAt = Number.isFinite(Number(mf?.restoredAt)) && Number(mf.restoredAt) > 0
        ? Number(mf.restoredAt)
        : 0;
      const ageMs = Math.max(0, nowMs - createdAt);
      let isRecoverableStaging = false;
      if (state === 'staging' && mf && mf.txId === txId && restoredAt === 0 && ageMs >= stagingGraceMs) {
        const stg = await inspectStagingRecoveryEntriesAsync(txDir, mf, managedBrainRoots, mergedOpts);
        isRecoverableStaging = Boolean(stg && stg.recoverable);
      }
      const isProtected = Boolean(
        (protectTxId && txId === protectTxId)
        || (state === 'staging' && ageMs < stagingGraceMs)
      );

      records.push({
        txId,
        txDir,
        txBytes,
        state,
        isRecoverableStaging,
        createdAt,
        restoredAt,
        ageMs,
        isProtected
      });
    }

    const toDelete = [];
    const survivors = [];
    for (const rec of records) {
      if (rec.isProtected) {
        survivors.push(rec);
        continue;
      }
      const isExpired = maxAgeMs > 0 && rec.ageMs > maxAgeMs;
      const isStaleStaging = rec.state === 'staging' && !rec.isRecoverableStaging && rec.ageMs >= stagingGraceMs;
      if (isExpired || isStaleStaging) {
        toDelete.push(rec);
      } else {
        survivors.push(rec);
      }
    }

    let remainingCount = survivors.length;
    let remainingBytes = survivors.reduce((sum, r) => sum + r.txBytes, 0);

    if (remainingCount > keepMaxCount || remainingBytes > maxTotalBytes) {
      const candidates = survivors
        .filter((r) => !r.isProtected)
        .sort((a, b) => {
          const aRestored = a.restoredAt > 0 ? 1 : 0;
          const bRestored = b.restoredAt > 0 ? 1 : 0;
          if (aRestored !== bRestored) return bRestored - aRestored;
          if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
          return a.txId.localeCompare(b.txId);
        });
      for (const cand of candidates) {
        if (remainingCount <= keepMaxCount && remainingBytes <= maxTotalBytes) break;
        toDelete.push(cand);
        remainingCount -= 1;
        remainingBytes = Math.max(0, remainingBytes - cand.txBytes);
      }
    }

    const prunedTxIds = [];
    let prunedBytes = 0;
    for (const item of toDelete) {
      const recheck = await verifyPathChainNoSymlink(fsp, resolvedVaultRoot, item.txDir, {
        requireRootExist: true,
        expectDir: true
      });
      if (!recheck.ok) continue;
      const preRmStat = await safeLstat(fsp, item.txDir);
      if (!preRmStat || !preRmStat.isDirectory() || preRmStat.isSymbolicLink()) continue;
      try {
        await fsp.rm(item.txDir, { recursive: true, force: true });
        prunedTxIds.push(item.txId);
        prunedBytes += item.txBytes;
      } catch { }
    }

    if (prunedTxIds.length > 0) {
      invalidateVaultBytesCache(resolvedVaultRoot);
    }

    return {
      ok: true,
      prunedCount: prunedTxIds.length,
      prunedBytes,
      prunedTxIds
    };
  }

  return {
    scanSessionStorage,
    scanAllSessionsStorage,
    reclaimSessionTempStorage,
    reclaimComposerDrafts,
    reclaimPluginBookmarks,
    reclaimSidebarDecorations,
    reclaimSessionStatuses,
    reclaimPluginStatsAndBackups,
    previewStorageCleanupImpact,
    restoreReclaimedStorage,
    listReclaimTransactions,
    pruneVaultTransactionsAsync,
    dispatchStorageCleanupAction,
    detectRecentlyModifiedSessionsAsync,
    recordDeleteLinkAsync: async (txId, linkData, opts = {}) => {
      const mergedOpts = { ...baseOptions, ...opts };
      const dirs = resolveAppDataDirs(mergedOpts);
      const primaryAppDir = dirs[0] || '';
      const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
      linksMap[String(txId)] = { txId: String(txId), ...(linkData || {}) };
      await writeDeleteLinksMapAsync(mergedOpts, primaryAppDir, linksMap);
    },
    readDeleteLinkAsync: async (txId, opts = {}) => {
      const mergedOpts = { ...baseOptions, ...opts };
      const dirs = resolveAppDataDirs(mergedOpts);
      const primaryAppDir = dirs[0] || '';
      const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
      return linksMap[String(txId)] || null;
    },
    markDeleteLinkUndoneAsync: async (txId, opts = {}) => {
      const mergedOpts = { ...baseOptions, ...opts };
      const dirs = resolveAppDataDirs(mergedOpts);
      const primaryAppDir = dirs[0] || '';
      const linksMap = await readDeleteLinksMapAsync(mergedOpts, primaryAppDir);
      if (linksMap[String(txId)]) {
        linksMap[String(txId)].undoneAt = Date.now();
        linksMap[String(txId)].quarantined = false;
        await writeDeleteLinksMapAsync(mergedOpts, primaryAppDir, linksMap);
      }
    },
    buildStorageHealthReport,
    formatStorageHealthMarkdown,
    flushCache,
    invalidateSessionCache,
    getCacheSize: () => sessionCacheMap.size
  };
}

const defaultScanner = createSessionStorageScanner();

module.exports = {
  CACHE_SCHEMA_VERSION,
  CACHE_FILENAME,
  VAULT_DIRNAME,
  VAULT_LOCK_SUFFIX,
  DEFAULT_VAULT_LOCK_STALE_MS,
  DEFAULT_DIR_REVALIDATE_MS,
  DEFAULT_MAX_RESTORE_BLOB_BYTES,
  DEFAULT_DRAFT_VAULT_BACKUP_MAX_BYTES,
  STORAGE_CATEGORIES,
  PROTECTED_SQLITE_SUFFIXES,
  MEDIA_EXTENSIONS,
  DEFAULT_MIN_AGE_DAYS,
  DEFAULT_MIN_STEP_LOG_BYTES,
  DEFAULT_MIN_TASK_LOG_BYTES,
  DEFAULT_MIN_SCRATCH_BYTES,
  DEFAULT_SCAN_CONCURRENCY,
  DEFAULT_STAT_CONCURRENCY,
  DEFAULT_HUGE_SESSION_THRESHOLD_BYTES,
  DEFAULT_HEAVY_MEDIA_RATIO_THRESHOLD,
  DEFAULT_HEAVY_MEDIA_MIN_BYTES,
  DEFAULT_MODERATE_TOTAL_BYTES,
  DEFAULT_BLOATED_TOTAL_BYTES,
  DEFAULT_MODERATE_RECLAIM_BYTES,
  DEFAULT_BLOATED_RECLAIM_BYTES,
  isValidConversationId,
  isRecognizedActiveSessionId,
  isValidTxId,
  normalizeReclaimPolicy,
  isProtectedTranscriptFile,
  classifyTempSystemSubkind,
  classifySessionFile,
  isTempCandidateReclaimable,
  isAllowedReclaimRelPath,
  resolveAppDataDirs,
  resolveCacheFilePath,
  resolveVaultRootDir,
  resolveVaultLockFilePath,
  acquireVaultOperationLock,
  atomicWriteJsonAsync,
  sanitizeStorageRequestPayload,
  redactHostPathsInText,
  sanitizeStorageErrorForClient,
  buildSanitizedStorageErrorResponse,
  sanitizeStorageResponseForClient,
  resolvePluginDraftsHome,
  resolvePluginBookmarksOptions,
  resolvePluginDecorationsOptions,
  inspectPluginStorageSync,
  inspectPluginStorageAsync,
  formatHealthBytes,
  formatStorageHealthMarkdown,
  buildStorageHealthReport,
  createSessionStorageScanner,
  scanSessionStorage: (conversationId, options) => defaultScanner.scanSessionStorage(conversationId, options),
  scanAllSessionsStorage: (options) => defaultScanner.scanAllSessionsStorage(options),
  reclaimSessionTempStorage: (options) => defaultScanner.reclaimSessionTempStorage(options),
  reclaimComposerDrafts: (options) => defaultScanner.reclaimComposerDrafts(options),
  reclaimPluginBookmarks: (options) => defaultScanner.reclaimPluginBookmarks(options),
  reclaimSidebarDecorations: (options) => defaultScanner.reclaimSidebarDecorations(options),
  reclaimSessionStatuses: (options) => defaultScanner.reclaimSessionStatuses(options),
  reclaimPluginStatsAndBackups: (options) => defaultScanner.reclaimPluginStatsAndBackups(options),
  previewStorageCleanupImpact: (req, options) => defaultScanner.previewStorageCleanupImpact(req, options),
  restoreReclaimedStorage: (txId, options) => defaultScanner.restoreReclaimedStorage(txId, options),
  listReclaimTransactions: (options) => defaultScanner.listReclaimTransactions(options),
  pruneVaultTransactionsAsync: (vaultRoot, options) => defaultScanner.pruneVaultTransactionsAsync(vaultRoot, options),
  dispatchStorageCleanupAction: (payload, options) => defaultScanner.dispatchStorageCleanupAction(payload, options),
  detectRecentlyModifiedSessionsAsync: (sessionIds, dirs, nowMs) => defaultScanner.detectRecentlyModifiedSessionsAsync(sessionIds, dirs, nowMs),
  recordDeleteLinkAsync: (txId, linkData, opts) => defaultScanner.recordDeleteLinkAsync(txId, linkData, opts),
  readDeleteLinkAsync: (txId, opts) => defaultScanner.readDeleteLinkAsync(txId, opts),
  markDeleteLinkUndoneAsync: (txId, opts) => defaultScanner.markDeleteLinkUndoneAsync(txId, opts),
  flushStorageStatsCache: (options) => defaultScanner.flushCache(options),
  invalidateStorageStatsCache: (cid, appDataDir) => defaultScanner.invalidateSessionCache(cid, appDataDir)
};
