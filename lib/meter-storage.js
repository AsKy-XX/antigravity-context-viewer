'use strict';

const { sleepSyncMs } = require('./runtime-utils');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');
const {
  assertSafeWriteTarget,
  assertSafeWriteTargetAsync,
  ERR_TEST_PROD_LEAK_BLOCKED
} = require('./storage-guard');

const SUPPORTED_LEDGER_SCHEMA_VERSIONS = new Set(['1', '2']);
const CURRENT_LEDGER_SCHEMA_VERSION = '2';
const CURRENT_RESPONSE_ID_BACKFILL_VERSION = '2';
const SQL_SELECT_CALL_BY_SOURCE_RESPONSE = "SELECT call_key FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''";

function isSupportedLedgerSchemaVersion(v) {
  return SUPPORTED_LEDGER_SCHEMA_VERSIONS.has(String(v || ''));
}

function assertMonotonicArchiveWrite(targetPath, prevObj, nextObj, options = {}) {
  if (options && options.allowMonotonicRegression === true) return { ok: true };
  if (!prevObj || typeof prevObj !== 'object' || !nextObj || typeof nextObj !== 'object') return { ok: true };
  const prevDaily = (prevObj.dailyMap && typeof prevObj.dailyMap === 'object') ? Object.keys(prevObj.dailyMap).length : 0;
  const nextDaily = (nextObj.dailyMap && typeof nextObj.dailyMap === 'object') ? Object.keys(nextObj.dailyMap).length : 0;
  const prevRev = Number(prevObj.archiveRevision || 0);
  const nextRev = Number(nextObj.archiveRevision || 0);
  if (prevRev > 0 && nextRev > 0 && nextRev < prevRev) {
    const err = new Error(`[MONOTONIC_REGRESSION_BLOCKED] Refusing archiveRevision regression (${nextRev} < ${prevRev}) for ${targetPath}`);
    err.code = 'MONOTONIC_REGRESSION_BLOCKED';
    throw err;
  }
  const minDaysThreshold = Number.isFinite(Number(options.minDaysThreshold)) ? Number(options.minDaysThreshold) : 3;
  const maxDropRatio = Number.isFinite(Number(options.maxDropRatio)) ? Number(options.maxDropRatio) : 0.5;
  if (prevDaily >= minDaysThreshold && (nextDaily === 0 || nextDaily < Math.floor(prevDaily * maxDropRatio))) {
    const err = new Error(
      `[MONOTONIC_REGRESSION_BLOCKED] Refusing steep archive dailyMap shrink (${prevDaily} -> ${nextDaily}) for ${targetPath}`
    );
    err.code = 'MONOTONIC_REGRESSION_BLOCKED';
    throw err;
  }
  return { ok: true };
}

const TRANSIENT_RENAME_ERROR_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const MAX_SQLITE_WRITE_EPOCH_ENTRIES = 64;
const sqliteWriteEpochByPath = new Map();
const sqliteCallsWriteEpochByPath = new Map();
let globalSqliteWriteEpochSeq = 0;
let globalSqliteCallsWriteEpochSeq = 0;
const MAX_LEDGER_PAGE_SUMMARY_CACHE_ENTRIES = 32;
const ledgerPageSummaryCache = new Map();
const ledgerPageModelsCache = new Map();
const ledgerPageCallbackIds = new WeakMap();
let nextLedgerPageCallbackId = 1;

function getLedgerPageCallbackId(fn) {
  if (typeof fn !== 'function') return 0;
  let id = ledgerPageCallbackIds.get(fn);
  if (!id) {
    id = nextLedgerPageCallbackId++;
    ledgerPageCallbackIds.set(fn, id);
  }
  return id;
}

function invalidateLedgerPageCachesForPath(normalizedKey) {
  if (!normalizedKey) return;
  for (const [k, entry] of ledgerPageSummaryCache.entries()) {
    if (entry.hotPathKey === normalizedKey || entry.coldPathKey === normalizedKey) {
      ledgerPageSummaryCache.delete(k);
    }
  }
  for (const [k, entry] of ledgerPageModelsCache.entries()) {
    if (entry.hotPathKey === normalizedKey || entry.coldPathKey === normalizedKey) {
      ledgerPageModelsCache.delete(k);
    }
  }
}

function isAsciiOnlyString(str) {
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}
let registeredCostDetailResolver = null;
let registeredPricingSigGetter = null;
const schemaInitMemoByPath = new Map();
const initializedDbHandles = new WeakSet();
const walLastCheckpointMsByPath = new Map();
const WAL_JOURNAL_SIZE_LIMIT_BYTES = 16 * 1024 * 1024;
const WAL_PASSIVE_CHECKPOINT_BYTES = 8 * 1024 * 1024;
const WAL_TRUNCATE_CHECKPOINT_BYTES = 24 * 1024 * 1024;
const WAL_CHECKPOINT_MIN_INTERVAL_MS = 15000;
const WAL_IDLE_TRUNCATE_DEBOUNCE_MS = 1800;
const ELECTRON_MAIN_BACKFILL_CHUNK_ROWS = 4000;
const IDLE_BACKFILL_RESUME_DELAY_MS = 250;
const CURRENT_SCHEMA_MEMO_KEY = 'v2-wave1-6-perf-1';
const idleWalTimersByPath = new Map();
const idleBackfillTimersByPath = new Map();
const activeSyncLocksByFile = new Map();
const scanCacheMemByKey = new Map();
const MAX_SCAN_CACHE_MEM_ENTRIES = 12;

function isElectronMainProcessRuntime(opts = undefined) {
  if (opts && typeof opts.isElectronMainProcess === 'boolean') {
    return opts.isElectronMainProcess;
  }
  return Boolean(
    typeof process !== 'undefined'
    && process
    && process.versions
    && process.versions.electron
    && process.type === 'browser'
  );
}

function resolveEffectiveBackfillRowBudget(opts = undefined) {
  const raw = opts && opts.maxBackfillRows;
  if (raw === Infinity) return Infinity;
  if (Number.isFinite(Number(raw)) && Number(raw) > 0) {
    return Math.trunc(Number(raw));
  }
  if (isElectronMainProcessRuntime(opts)) {
    return ELECTRON_MAIN_BACKFILL_CHUNK_ROWS;
  }
  return Infinity;
}

function registerLedgerCostDetailResolver(fn, pricingSigFn = null) {
  registeredCostDetailResolver = typeof fn === 'function' ? fn : null;
  registeredPricingSigGetter = typeof pricingSigFn === 'function' ? pricingSigFn : null;
  schemaInitMemoByPath.clear();
}

function normalizeSqliteEpochKey(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function bumpSqliteWriteEpoch(targetPath, opts = undefined) {
  const key = normalizeSqliteEpochKey(targetPath);
  if (!key) return 0;
  globalSqliteWriteEpochSeq += 1;
  if (sqliteWriteEpochByPath.has(key)) sqliteWriteEpochByPath.delete(key);
  sqliteWriteEpochByPath.set(key, globalSqliteWriteEpochSeq);
  while (sqliteWriteEpochByPath.size > MAX_SQLITE_WRITE_EPOCH_ENTRIES) {
    const oldest = sqliteWriteEpochByPath.keys().next().value;
    if (oldest === undefined) break;
    sqliteWriteEpochByPath.delete(oldest);
  }
  if (!opts || opts.touchCallsEpoch !== false) {
    bumpSqliteCallsWriteEpoch(targetPath);
  }
  invalidateLedgerPageCachesForPath(key);
  return globalSqliteWriteEpochSeq;
}

function bumpSqliteCallsWriteEpoch(targetPath) {
  const key = normalizeSqliteEpochKey(targetPath);
  if (!key) return 0;
  globalSqliteCallsWriteEpochSeq += 1;
  if (sqliteCallsWriteEpochByPath.has(key)) sqliteCallsWriteEpochByPath.delete(key);
  sqliteCallsWriteEpochByPath.set(key, globalSqliteCallsWriteEpochSeq);
  while (sqliteCallsWriteEpochByPath.size > MAX_SQLITE_WRITE_EPOCH_ENTRIES) {
    const oldest = sqliteCallsWriteEpochByPath.keys().next().value;
    if (oldest === undefined) break;
    sqliteCallsWriteEpochByPath.delete(oldest);
  }
  return globalSqliteCallsWriteEpochSeq;
}

function getSqliteWriteEpoch(ledgerPathOrSqlitePath) {
  if (!ledgerPathOrSqlitePath || typeof ledgerPathOrSqlitePath !== 'string') return 0;
  const resolved = path.resolve(ledgerPathOrSqlitePath);
  const target = resolved.endsWith('.sqlite') ? resolved : getPricingLedgerSqlitePath(resolved);
  const key = normalizeSqliteEpochKey(target);
  return sqliteWriteEpochByPath.get(key) || 0;
}

function getSqliteCallsWriteEpoch(ledgerPathOrSqlitePath) {
  if (!ledgerPathOrSqlitePath || typeof ledgerPathOrSqlitePath !== 'string') return 0;
  const resolved = path.resolve(ledgerPathOrSqlitePath);
  const target = resolved.endsWith('.sqlite') ? resolved : getPricingLedgerSqlitePath(resolved);
  const key = normalizeSqliteEpochKey(target);
  return sqliteCallsWriteEpochByPath.get(key) || 0;
}

function bumpCallsWriteRevInDb(db) {
  try {
    const row = db.prepare("SELECT value FROM ledger_meta WHERE key = 'calls_write_rev'").get();
    const next = (row && Number.isFinite(Number(row.value)) ? Math.trunc(Number(row.value)) : 0) + 1;
    db.prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('calls_write_rev', ?)").run(String(next));
    return next;
  } catch {
    return 0;
  }
}

function resolveSqliteOrLedgerPath(ledgerOrSqlitePath) {
  if (!ledgerOrSqlitePath || typeof ledgerOrSqlitePath !== 'string') return '';
  if (/\.sqlite$/i.test(ledgerOrSqlitePath)) return path.resolve(ledgerOrSqlitePath);
  return getPricingLedgerSqlitePath(ledgerOrSqlitePath);
}

function scheduleIdleSqliteWalCheckpoint(ledgerOrSqlitePath, opts = undefined) {
  const sqlitePath = resolveSqliteOrLedgerPath(ledgerOrSqlitePath);
  if (!sqlitePath) return { scheduled: false, reason: 'no_path' };
  const key = normalizeSqliteEpochKey(sqlitePath);
  const walPath = `${sqlitePath}-wal`;
  const threshold = Number.isFinite(Number(opts?.minBytes))
    ? Math.max(0, Number(opts.minBytes))
    : WAL_TRUNCATE_CHECKPOINT_BYTES;
  let walBytes = 0;
  try {
    const st = fs.statSync(walPath);
    walBytes = st && st.isFile() ? st.size : 0;
  } catch {
    walBytes = 0;
  }
  const existing = idleWalTimersByPath.get(key);
  if (walBytes < threshold && opts?.force !== true) {
    if (existing) {
      clearTimeout(existing.timer);
      idleWalTimersByPath.delete(key);
    }
    return { scheduled: false, walBytes };
  }
  if (existing) {
    clearTimeout(existing.timer);
    idleWalTimersByPath.delete(key);
  }
  const debounceMs = Number.isFinite(Number(opts?.idleWalDebounceMs))
    ? Math.max(0, Math.trunc(Number(opts.idleWalDebounceMs)))
    : WAL_IDLE_TRUNCATE_DEBOUNCE_MS;
  const idleBusyTimeoutMs = Number.isFinite(Number(opts?.idleBusyTimeoutMs))
    ? Math.max(0, Math.trunc(Number(opts.idleBusyTimeoutMs)))
    : 500;
  const timer = setTimeout(() => {
    idleWalTimersByPath.delete(key);
    try {
      checkpointSqliteWalIfIdleSync(sqlitePath, {
        minBytes: threshold,
        busyTimeoutMs: idleBusyTimeoutMs,
        truncate: true,
        force: opts?.force === true
      });
    } catch { }
  }, debounceMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  idleWalTimersByPath.set(key, { timer, sqlitePath, threshold, busyTimeoutMs: idleBusyTimeoutMs });
  return { scheduled: true, sqlitePath, walBytes, debounceMs };
}

function cancelIdleSqliteWalCheckpoints() {
  let cancelled = 0;
  for (const entry of idleWalTimersByPath.values()) {
    try {
      clearTimeout(entry.timer);
      cancelled += 1;
    } catch { }
  }
  idleWalTimersByPath.clear();
  return cancelled;
}

function flushIdleSqliteWalCheckpointsSync(opts = {}) {
  const pending = Array.from(idleWalTimersByPath.values());
  cancelIdleSqliteWalCheckpoints();
  const results = [];
  for (const entry of pending) {
    try {
      const r = checkpointSqliteWalIfIdleSync(entry.sqlitePath, {
        minBytes: entry.threshold,
        busyTimeoutMs: Number.isFinite(Number(opts.busyTimeoutMs)) ? Number(opts.busyTimeoutMs) : entry.busyTimeoutMs,
        truncate: true
      });
      results.push({ sqlitePath: entry.sqlitePath, ...r });
    } catch { }
  }
  return { flushed: results.filter((r) => r.ran).length, results };
}

function maybeCheckpointSqliteWalSync(db, sqlitePath, opts = undefined) {
  if (!db || !sqlitePath) return { ran: false, mode: null, walBytes: 0 };
  const walPath = `${sqlitePath}-wal`;
  let walBytes = 0;
  try {
    const st = fs.statSync(walPath);
    walBytes = st && st.isFile() ? st.size : 0;
  } catch {
    return { ran: false, mode: null, walBytes: 0 };
  }
  const idle = Boolean(opts && opts.idle);
  const force = Boolean(opts && opts.force);
  if (walBytes < WAL_PASSIVE_CHECKPOINT_BYTES) {
    return { ran: false, mode: null, walBytes };
  }
  const key = normalizeSqliteEpochKey(sqlitePath);
  const nowMs = Date.now();
  const lastMs = walLastCheckpointMsByPath.get(key) || 0;
  const isTruncate = idle && walBytes >= WAL_TRUNCATE_CHECKPOINT_BYTES;
  let ran = false;
  let mode = null;
  if (force || isTruncate || nowMs - lastMs >= WAL_CHECKPOINT_MIN_INTERVAL_MS) {
    mode = isTruncate ? 'TRUNCATE' : 'PASSIVE';
    try {
      db.exec(`PRAGMA wal_checkpoint(${mode});`);
      walLastCheckpointMsByPath.set(key, nowMs);
      ran = true;
    } catch {
      ran = false;
      mode = null;
    }
  }
  if (!idle && opts?.scheduleIdle !== false) {
    let postWalBytes = walBytes;
    if (ran) {
      try {
        const pst = fs.statSync(walPath);
        postWalBytes = pst && pst.isFile() ? pst.size : 0;
      } catch {
        postWalBytes = 0;
      }
    }
    if (postWalBytes >= WAL_TRUNCATE_CHECKPOINT_BYTES) {
      scheduleIdleSqliteWalCheckpoint(sqlitePath, opts);
    }
  }
  return { ran, mode, walBytes };
}

function checkpointSqliteWalIfIdleSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = resolveSqliteOrLedgerPath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, ran: false, reason: 'sqlite_unavailable' };
  }
  const walPath = `${sqlitePath}-wal`;
  let walBytes = 0;
  try {
    const st = fs.statSync(walPath);
    walBytes = st && st.isFile() ? st.size : 0;
  } catch {
    return { ok: true, ran: false, walBytes: 0 };
  }
  const threshold = Number.isFinite(Number(options.minBytes))
    ? Math.max(0, Number(options.minBytes))
    : WAL_TRUNCATE_CHECKPOINT_BYTES;
  if (walBytes < threshold && options.force !== true) {
    return { ok: true, ran: false, walBytes };
  }
  try {
    assertSafeWriteTarget(sqlitePath, options);
    const db = new DatabaseSync(sqlitePath);
    try {
      db.exec(`PRAGMA busy_timeout = ${resolveSqliteBusyTimeoutMs(options)};`);
      db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`);
      const mode = walBytes >= WAL_TRUNCATE_CHECKPOINT_BYTES || options.truncate === true ? 'TRUNCATE' : 'PASSIVE';
      db.exec(`PRAGMA wal_checkpoint(${mode});`);
      walLastCheckpointMsByPath.set(normalizeSqliteEpochKey(sqlitePath), Date.now());
      let afterWalBytes = 0;
      try {
        const ast = fs.statSync(walPath);
        afterWalBytes = ast && ast.isFile() ? ast.size : 0;
      } catch { }
      return { ok: true, ran: true, mode, walBytes, afterWalBytes };
    } finally {
      try { db.close(); } catch { }
    }
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, ran: false, walBytes, error: err?.message || 'wal_checkpoint_failed' };
  }
}
const DEFAULT_RENAME_RETRY_DELAYS_MS = [12, 28, 60];
const DEFAULT_REAL_FS_RENAME_RETRY_DELAYS_MS = [15, 35, 80, 160, 300, 500];
const LARGE_JSON_LIGHT_VERIFY_BYTES = 256 * 1024;
const MAX_SKIP_UNCHANGED_JSON_BYTES = 2 * 1024 * 1024;
const MAX_JSON_READ_CACHE_ENTRIES = 128;
const MAX_JSON_READ_CACHE_FILE_BYTES = 8 * 1024 * 1024;
const SAFE_WRITE_JSON_TMP_PATTERN = /^\.(.+)\.(\d+)\.(\d+)\.([0-9a-f]{8})\.tmp$/;
const DEFAULT_STALE_JSON_TMP_MAX_AGE_MS = 15 * 60 * 1000;
const DEFAULT_STALE_JSON_TMP_FORCE_AGE_MS = 60 * 60 * 1000;
const DEFAULT_STALE_TMP_EPERM_HARD_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const origStorageFsReadFileSync = fs.readFileSync;
const origStorageFsStatSync = fs.statSync;
const origStorageFsPromisesReadFile = fs.promises.readFile;
const origStorageFsPromisesStat = fs.promises.stat;
const jsonReadCacheByPath = new Map();
const jsonReadCacheStats = {
  hits: 0,
  misses: 0,
  invalidations: 0
};

function normalizeJsonCacheKey(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canUseStorageJsonCache(fsImpl, options = {}) {
  if (options && options.cache === false) return false;
  return fsImpl === fs
    && fs.readFileSync === origStorageFsReadFileSync
    && fs.statSync === origStorageFsStatSync;
}

function cloneJsonCacheData(val) {
  if (val === null || typeof val !== 'object') return val;
  return structuredClone(val);
}

function setBoundedJsonReadCache(key, entry) {
  if (!key) return;
  if (jsonReadCacheByPath.has(key)) jsonReadCacheByPath.delete(key);
  jsonReadCacheByPath.set(key, entry);
  while (jsonReadCacheByPath.size > MAX_JSON_READ_CACHE_ENTRIES) {
    const oldest = jsonReadCacheByPath.keys().next().value;
    if (oldest === undefined) break;
    jsonReadCacheByPath.delete(oldest);
  }
}

function invalidateJsonReadCache(targetPath = null) {
  if (!targetPath) {
    if (jsonReadCacheByPath.size > 0) {
      jsonReadCacheStats.invalidations += jsonReadCacheByPath.size;
      jsonReadCacheByPath.clear();
    }
    return;
  }
  const key = normalizeJsonCacheKey(targetPath);
  if (key && jsonReadCacheByPath.delete(key)) {
    jsonReadCacheStats.invalidations += 1;
  }
}

function getJsonReadCacheStats() {
  return {
    ...jsonReadCacheStats,
    entries: jsonReadCacheByPath.size
  };
}

function resetJsonReadCacheForTest() {
  jsonReadCacheByPath.clear();
  jsonReadCacheStats.hits = 0;
  jsonReadCacheStats.misses = 0;
  jsonReadCacheStats.invalidations = 0;
}

function isTransientFileLockError(err) {
  const code = String(err?.code || '').toUpperCase();
  return TRANSIENT_RENAME_ERROR_CODES.has(code)
    || (code === '' && /\b(EPERM|EBUSY|EACCES)\b/i.test(String(err?.message || '')));
}

function unlinkTempWithDeferredRetry(fsImpl, tmpPath, delayMs = 1500) {
  if (!tmpPath || !fsImpl) return;
  try {
    if (typeof fsImpl.existsSync === 'function' ? fsImpl.existsSync(tmpPath) : true) {
      if (typeof fsImpl.unlinkSync === 'function') {
        fsImpl.unlinkSync(tmpPath);
      }
    }
  } catch (err) {
    if (fsImpl === fs && isTransientFileLockError(err)) {
      try {
        const waitMs = Math.max(100, Number(delayMs) || 1500);
        const timer = setTimeout(() => {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch { }
        }, waitMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      } catch { }
    }
  }
}

function verifyLargeJsonBoundarySync(fsImpl, filePath, expectedBytes, expectedFirstChar, expectedLastChar) {
  const fd = fsImpl.openSync(filePath, 'r');
  try {
    const st = fsImpl.fstatSync(fd);
    if (!st.isFile() || st.size !== expectedBytes || st.size < 2) {
      throw new Error(`大型 JSON 文件大小校验失败 (expected=${expectedBytes}, actual=${st.size})`);
    }
    const headLen = Math.min(64, st.size);
    const headBuf = Buffer.allocUnsafe(headLen);
    const headRead = fsImpl.readSync(fd, headBuf, 0, headLen, 0);
    const headTrimmed = headBuf.subarray(0, headRead).toString('utf8').trimStart();
    if (!headTrimmed || (expectedFirstChar && headTrimmed.charAt(0) !== expectedFirstChar)) {
      throw new Error('大型 JSON 文件头部边界校验失败');
    }
    const tailLen = Math.min(64, st.size);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    const tailRead = fsImpl.readSync(fd, tailBuf, 0, tailLen, st.size - tailLen);
    const tailTrimmed = tailBuf.subarray(0, tailRead).toString('utf8').trimEnd();
    if (!tailTrimmed || (expectedLastChar && tailTrimmed.charAt(tailTrimmed.length - 1) !== expectedLastChar)) {
      throw new Error('大型 JSON 文件尾部边界校验失败');
    }
  } finally {
    try { fsImpl.closeSync(fd); } catch { }
  }
}

function renameFileWithTransientRetrySync(fsImpl, srcPath, destPath, options = {}) {
  const retryDelays = Array.isArray(options.renameRetryDelaysMs)
    ? options.renameRetryDelaysMs
    : (fsImpl === fs ? DEFAULT_REAL_FS_RENAME_RETRY_DELAYS_MS : DEFAULT_RENAME_RETRY_DELAYS_MS);
  const maxRetries = Number.isInteger(options.renameMaxRetries)
    ? Math.max(0, options.renameMaxRetries)
    : retryDelays.length;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      fsImpl.renameSync(srcPath, destPath);
      invalidateJsonReadCache(destPath);
      return { ok: true, attempts: attempt + 1 };
    } catch (err) {
      lastErr = err;
      const isTransient = isTransientFileLockError(err);
      if (!isTransient || attempt >= maxRetries) {
        throw lastErr;
      }
      const delayMs = Number(retryDelays[Math.min(attempt, retryDelays.length - 1)]) || 15;
      if (delayMs > 0) sleepSyncMs(delayMs);
    }
  }
  throw lastErr;
}

function safeWriteJsonSync(targetPath, data, options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const fsImpl = opts.fs || fs;
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, phase: 'argument', error: '目标文件路径无效', path: targetPath };
  }

  const resolved = path.resolve(targetPath);
  assertSafeWriteTarget(resolved, opts);
  const dir = path.dirname(resolved);

  try {
    fsImpl.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { ok: false, phase: 'mkdir', ...(err?.code ? { code: err.code } : {}), error: err?.message || '创建父目录失败', path: resolved };
  }

  let existingTargetStat = null;
  try {
    if (fsImpl.existsSync(resolved)) {
      const st = fsImpl.statSync(resolved);
      if (st.isDirectory()) {
        return { ok: false, phase: 'validate_target', code: 'EISDIR', error: '目标路径是一个目录，无法写入文件', path: resolved };
      }
      existingTargetStat = st;
    }
  } catch (err) {
    return { ok: false, phase: 'stat', ...(err?.code ? { code: err.code } : {}), error: err?.message || '检查目标路径失败', path: resolved };
  }

  let serialized;
  try {
    if (typeof opts.validate === 'function') {
      const valid = opts.validate(data);
      if (!valid) {
        return { ok: false, phase: 'pre_verify', error: '临时文件内容未通过业务校验规则', path: resolved };
      }
    }
    const indent = opts.indent !== undefined ? opts.indent : 2;
    serialized = JSON.stringify(data, null, indent) + '\n';
  } catch (err) {
    return { ok: false, phase: 'serialize', error: err?.message || 'JSON 序列化失败', path: resolved };
  }

  const expectedBytes = Buffer.byteLength(serialized, 'utf8');
  const skipIfUnchanged = opts.skipIfUnchanged === true;
  const expectedBuf = (skipIfUnchanged && expectedBytes <= MAX_SKIP_UNCHANGED_JSON_BYTES)
    ? Buffer.from(serialized, 'utf8')
    : null;

  if (
    skipIfUnchanged
    && expectedBuf
    && existingTargetStat
    && typeof existingTargetStat.isFile === 'function'
    && existingTargetStat.isFile()
    && existingTargetStat.size === expectedBytes
  ) {
    let isRegularTarget = true;
    if (typeof fsImpl.lstatSync === 'function') {
      try {
        const lst = fsImpl.lstatSync(resolved);
        if (!lst || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink()) || (typeof lst.isFile === 'function' && !lst.isFile())) {
          isRegularTarget = false;
        }
      } catch {
        isRegularTarget = false;
      }
    }
    if (isRegularTarget) {
      const canCache = canUseStorageJsonCache(fsImpl, opts);
      const cacheKey = canCache ? normalizeJsonCacheKey(resolved) : '';
      let sameBytes = false;
      let cacheChecked = false;
      let matchedFromCache = false;

      if (canCache && cacheKey) {
        const cached = jsonReadCacheByPath.get(cacheKey);
        const sameIno = existingTargetStat.ino == null || cached?.ino == null || cached.ino === existingTargetStat.ino;
        const sameCtime = existingTargetStat.ctimeMs == null || cached?.ctimeMs == null || cached.ctimeMs === existingTargetStat.ctimeMs;
        if (
          cached
          && Buffer.isBuffer(cached.rawBuffer)
          && cached.size === existingTargetStat.size
          && cached.mtimeMs === existingTargetStat.mtimeMs
          && sameCtime
          && sameIno
        ) {
          cacheChecked = true;
          sameBytes = cached.rawBuffer.length === expectedBuf.length && cached.rawBuffer.equals(expectedBuf);
          matchedFromCache = sameBytes;
        }
      }

      if (!cacheChecked) {
        try {
          const diskRaw = fsImpl.readFileSync(resolved);
          const diskBuf = Buffer.isBuffer(diskRaw)
            ? diskRaw
            : Buffer.from(String(diskRaw), 'utf8');
          sameBytes = diskBuf.length === expectedBuf.length && diskBuf.equals(expectedBuf);
        } catch {
          sameBytes = false;
        }
      }

      if (sameBytes) {
        let parsedForCheck;
        if (typeof opts.validate === 'function' || !matchedFromCache) {
          try {
            parsedForCheck = JSON.parse(serialized);
            if (typeof opts.validate === 'function') {
              const valid = opts.validate(parsedForCheck);
              if (!valid) {
                throw new Error('临时文件内容未通过业务校验规则');
              }
            }
          } catch (err) {
            return {
              ok: false,
              phase: 'pre_verify',
              ...(err?.code ? { code: err.code } : {}),
              error: err?.message || '临时文件校验失败',
              path: resolved
            };
          }
        }
        if (!matchedFromCache && canCache && cacheKey && parsedForCheck !== undefined) {
          setBoundedJsonReadCache(cacheKey, {
            size: existingTargetStat.size,
            mtimeMs: existingTargetStat.mtimeMs,
            ctimeMs: existingTargetStat.ctimeMs ?? null,
            ino: existingTargetStat.ino ?? null,
            data: cloneJsonCacheData(parsedForCheck),
            hasData: true,
            rawBuffer: expectedBuf
          });
        }
        return {
          ok: true,
          path: resolved,
          bytes: expectedBytes,
          skippedUnchanged: true
        };
      }
    }
  }

  const useLightVerify = expectedBytes > 65536
    && fsImpl === fs
    && typeof fsImpl.openSync === 'function'
    && typeof fsImpl.fstatSync === 'function'
    && typeof fsImpl.readSync === 'function'
    && typeof fsImpl.closeSync === 'function';
  const trimmedHead = serialized.slice(0, 64).trimStart();
  const trimmedTail = serialized.slice(-64).trimEnd();
  const expectedFirstChar = trimmedHead ? trimmedHead.charAt(0) : '';
  const expectedLastChar = trimmedTail ? trimmedTail.charAt(trimmedTail.length - 1) : '';
  const baseName = path.basename(resolved);
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpName = `.${baseName}.${process.pid}.${Date.now()}.${rand}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  try {
    fsImpl.writeFileSync(tmpPath, serialized, 'utf8');
  } catch (err) {
    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'write_temp', ...(err?.code ? { code: err.code } : {}), error: err?.message || '写入临时文件失败', path: resolved };
  }

  try {
    if (useLightVerify) {
      verifyLargeJsonBoundarySync(fsImpl, tmpPath, expectedBytes, expectedFirstChar, expectedLastChar);
    } else {
      const tmpContent = fsImpl.readFileSync(tmpPath, 'utf8');
      if (Buffer.byteLength(tmpContent, 'utf8') !== expectedBytes) {
        throw new Error('临时文件字节长度校验失败');
      }
      const head = tmpContent.slice(0, 64).trimStart();
      const tail = tmpContent.slice(-64).trimEnd();
      if ((expectedFirstChar && (!head || head.charAt(0) !== expectedFirstChar))
        || (expectedLastChar && (!tail || tail.charAt(tail.length - 1) !== expectedLastChar))) {
        throw new Error('临时文件边界校验失败');
      }
    }
  } catch (err) {
    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'pre_verify', ...(err?.code ? { code: err.code } : {}), error: err?.message || '临时文件校验失败', path: resolved };
  }

  try {
    renameFileWithTransientRetrySync(fsImpl, tmpPath, resolved, opts);
  } catch (renameErr) {

    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'rename', ...(renameErr?.code ? { code: renameErr.code } : {}), error: renameErr?.message || '重命名替换目标文件失败', path: resolved };
  }

  let postVerifiedParsed;
  try {
    if (useLightVerify) {
      verifyLargeJsonBoundarySync(fsImpl, resolved, expectedBytes, expectedFirstChar, expectedLastChar);
      if (typeof opts.validate === 'function') {
        const postValid = opts.validate(data);
        if (!postValid) {
          throw new Error('替换后文件内容未通过业务规则校验');
        }
      }
      postVerifiedParsed = data;
    } else {
      const finalContent = fsImpl.readFileSync(resolved, 'utf8');
      const finalParsed = JSON.parse(finalContent);
      if (typeof opts.validate === 'function') {
        const postValid = opts.validate(finalParsed);
        if (!postValid) {
          throw new Error('替换后文件内容未通过业务规则校验');
        }
      }
      if (Buffer.byteLength(finalContent, 'utf8') !== expectedBytes) {
        throw new Error('目标文件写后字节长度校验失败');
      }
      postVerifiedParsed = finalParsed;
    }
  } catch (postErr) {
    return { ok: false, phase: 'post_verify', ...(postErr?.code ? { code: postErr.code } : {}), error: postErr?.message || '替换后读回校验失败', path: resolved };
  }

  if (skipIfUnchanged && expectedBuf && canUseStorageJsonCache(fsImpl, opts)) {
    try {
      const postSt = fsImpl.statSync(resolved);
      if (postSt && typeof postSt.isFile === 'function' && postSt.isFile() && postSt.size === expectedBytes) {
        const postCacheKey = normalizeJsonCacheKey(resolved);
        if (postCacheKey) {
          setBoundedJsonReadCache(postCacheKey, {
            size: postSt.size,
            mtimeMs: postSt.mtimeMs,
            ctimeMs: postSt.ctimeMs ?? null,
            ino: postSt.ino ?? null,
            data: postVerifiedParsed !== undefined ? cloneJsonCacheData(postVerifiedParsed) : undefined,
            hasData: postVerifiedParsed !== undefined,
            rawBuffer: expectedBuf
          });
        }
      }
    } catch { }
  }

  return {
    ok: true,
    path: resolved,
    bytesWritten: expectedBytes
  };
}

function safeWriteJsonIfChangedSync(targetPath, data, options = {}) {
  const opts = (options && typeof options === 'object')
    ? { ...options, skipIfUnchanged: true }
    : { skipIfUnchanged: true };
  return safeWriteJsonSync(targetPath, data, opts);
}

function resolveAsyncFsImpl(customFs) {
  if (!customFs || customFs === fs || customFs === fs.promises) {
    return { fsp: fs.promises, isRealFs: true };
  }
  if (customFs.promises && typeof customFs.promises === 'object') {
    return { fsp: customFs.promises, isRealFs: customFs.promises === fs.promises };
  }
  return { fsp: customFs, isRealFs: false };
}

function canUseStorageJsonCacheAsync(fsp, isRealFs, options = {}) {
  if (options && options.cache === false) return false;
  return isRealFs
    && fsp === fs.promises
    && fs.promises.readFile === origStorageFsPromisesReadFile
    && fs.promises.stat === origStorageFsPromisesStat;
}

async function unlinkTempWithDeferredRetryAsync(fsp, tmpPath, delayMs = 1500, isRealFs = (fsp === fs.promises)) {
  if (!tmpPath || !fsp || typeof fsp.unlink !== 'function') return;
  try {
    await fsp.unlink(tmpPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
    if (isRealFs && isTransientFileLockError(err)) {
      try {
        const waitMs = Math.max(100, Number(delayMs) || 1500);
        const timer = setTimeout(() => {
          fs.promises.unlink(tmpPath).catch(() => {});
        }, waitMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
      } catch { }
    }
  }
}

async function verifyLargeJsonBoundaryAsync(fsp, filePath, expectedBytes, expectedFirstChar, expectedLastChar) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size !== expectedBytes || st.size < 2) {
      throw new Error(`大型 JSON 文件大小校验失败 (expected=${expectedBytes}, actual=${st.size})`);
    }
    const headLen = Math.min(64, st.size);
    const headBuf = Buffer.allocUnsafe(headLen);
    const headRes = await fh.read(headBuf, 0, headLen, 0);
    const headTrimmed = headBuf.subarray(0, headRes.bytesRead).toString('utf8').trimStart();
    if (!headTrimmed || (expectedFirstChar && headTrimmed.charAt(0) !== expectedFirstChar)) {
      throw new Error('大型 JSON 文件头部边界校验失败');
    }
    const tailLen = Math.min(64, st.size);
    const tailBuf = Buffer.allocUnsafe(tailLen);
    const tailRes = await fh.read(tailBuf, 0, tailLen, st.size - tailLen);
    const tailTrimmed = tailBuf.subarray(0, tailRes.bytesRead).toString('utf8').trimEnd();
    if (!tailTrimmed || (expectedLastChar && tailTrimmed.charAt(tailTrimmed.length - 1) !== expectedLastChar)) {
      throw new Error('大型 JSON 文件尾部边界校验失败');
    }
  } finally {
    try { await fh.close(); } catch { }
  }
}

async function renameFileWithTransientRetryAsync(fsp, srcPath, destPath, options = {}, isRealFs = (fsp === fs.promises)) {
  const retryDelays = Array.isArray(options.renameRetryDelaysMs)
    ? options.renameRetryDelaysMs
    : (isRealFs ? DEFAULT_REAL_FS_RENAME_RETRY_DELAYS_MS : DEFAULT_RENAME_RETRY_DELAYS_MS);
  const maxRetries = Number.isInteger(options.renameMaxRetries)
    ? Math.max(0, options.renameMaxRetries)
    : retryDelays.length;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await fsp.rename(srcPath, destPath);
      invalidateJsonReadCache(destPath);
      return { ok: true, attempts: attempt + 1 };
    } catch (err) {
      lastErr = err;
      const isTransient = isTransientFileLockError(err);
      if (!isTransient || attempt >= maxRetries) {
        throw lastErr;
      }
      const delayMs = Number(retryDelays[Math.min(attempt, retryDelays.length - 1)]) || 15;
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastErr;
}

async function safeWriteJsonAsync(targetPath, data, options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const { fsp, isRealFs } = resolveAsyncFsImpl(opts.fs);
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, phase: 'argument', error: '目标文件路径无效', path: targetPath };
  }

  const resolved = path.resolve(targetPath);
  await assertSafeWriteTargetAsync(resolved, opts);
  const dir = path.dirname(resolved);

  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch (err) {
    return { ok: false, phase: 'mkdir', ...(err?.code ? { code: err.code } : {}), error: err?.message || '创建父目录失败', path: resolved };
  }

  let existingTargetStat = null;
  try {
    const st = await fsp.stat(resolved);
    if (st && typeof st.isDirectory === 'function' && st.isDirectory()) {
      return { ok: false, phase: 'validate_target', code: 'EISDIR', error: '目标路径是一个目录，无法写入文件', path: resolved };
    }
    existingTargetStat = st;
  } catch (err) {
    if (!(err && err.code === 'ENOENT')) {
      return { ok: false, phase: 'stat', ...(err?.code ? { code: err.code } : {}), error: err?.message || '检查目标路径失败', path: resolved };
    }
  }

  let serialized;
  try {
    if (typeof opts.validate === 'function') {
      const valid = await opts.validate(data);
      if (!valid) {
        return { ok: false, phase: 'pre_verify', error: '临时文件内容未通过业务校验规则', path: resolved };
      }
    }
    const indent = opts.indent !== undefined ? opts.indent : 2;
    serialized = JSON.stringify(data, null, indent) + '\n';
  } catch (err) {
    return { ok: false, phase: 'serialize', error: err?.message || 'JSON 序列化失败', path: resolved };
  }

  const expectedBytes = Buffer.byteLength(serialized, 'utf8');
  const skipIfUnchanged = opts.skipIfUnchanged === true;
  const expectedBuf = (skipIfUnchanged && expectedBytes <= MAX_SKIP_UNCHANGED_JSON_BYTES)
    ? Buffer.from(serialized, 'utf8')
    : null;

  if (
    skipIfUnchanged
    && expectedBuf
    && existingTargetStat
    && typeof existingTargetStat.isFile === 'function'
    && existingTargetStat.isFile()
    && existingTargetStat.size === expectedBytes
  ) {
    let isRegularTarget = true;
    if (typeof fsp.lstat === 'function') {
      try {
        const lst = await fsp.lstat(resolved);
        if (!lst || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink()) || (typeof lst.isFile === 'function' && !lst.isFile())) {
          isRegularTarget = false;
        }
      } catch {
        isRegularTarget = false;
      }
    }
    if (isRegularTarget) {
      const canCache = canUseStorageJsonCacheAsync(fsp, isRealFs, opts);
      const cacheKey = canCache ? normalizeJsonCacheKey(resolved) : '';
      let sameBytes = false;
      let cacheChecked = false;
      let matchedFromCache = false;

      if (canCache && cacheKey) {
        const cached = jsonReadCacheByPath.get(cacheKey);
        const sameIno = existingTargetStat.ino == null || cached?.ino == null || cached.ino === existingTargetStat.ino;
        const sameCtime = existingTargetStat.ctimeMs == null || cached?.ctimeMs == null || cached.ctimeMs === existingTargetStat.ctimeMs;
        if (
          cached
          && Buffer.isBuffer(cached.rawBuffer)
          && cached.size === existingTargetStat.size
          && cached.mtimeMs === existingTargetStat.mtimeMs
          && sameCtime
          && sameIno
        ) {
          cacheChecked = true;
          sameBytes = cached.rawBuffer.length === expectedBuf.length && cached.rawBuffer.equals(expectedBuf);
          matchedFromCache = sameBytes;
        }
      }

      if (!cacheChecked) {
        try {
          const diskRaw = await fsp.readFile(resolved);
          const diskBuf = Buffer.isBuffer(diskRaw)
            ? diskRaw
            : Buffer.from(String(diskRaw), 'utf8');
          sameBytes = diskBuf.length === expectedBuf.length && diskBuf.equals(expectedBuf);
        } catch {
          sameBytes = false;
        }
      }

      if (sameBytes) {
        let parsedForCheck;
        if (typeof opts.validate === 'function' || !matchedFromCache) {
          try {
            parsedForCheck = JSON.parse(serialized);
            if (typeof opts.validate === 'function') {
              const valid = await opts.validate(parsedForCheck);
              if (!valid) {
                throw new Error('临时文件内容未通过业务校验规则');
              }
            }
          } catch (err) {
            return {
              ok: false,
              phase: 'pre_verify',
              ...(err?.code ? { code: err.code } : {}),
              error: err?.message || '临时文件校验失败',
              path: resolved
            };
          }
        }
        if (!matchedFromCache && canCache && cacheKey && parsedForCheck !== undefined) {
          setBoundedJsonReadCache(cacheKey, {
            size: existingTargetStat.size,
            mtimeMs: existingTargetStat.mtimeMs,
            ctimeMs: existingTargetStat.ctimeMs ?? null,
            ino: existingTargetStat.ino ?? null,
            data: cloneJsonCacheData(parsedForCheck),
            hasData: true,
            rawBuffer: expectedBuf
          });
        }
        return {
          ok: true,
          path: resolved,
          bytes: expectedBytes,
          skippedUnchanged: true
        };
      }
    }
  }

  const useLightVerify = expectedBytes > 65536 && isRealFs && typeof fsp.open === 'function';
  const trimmedHead = serialized.slice(0, 64).trimStart();
  const trimmedTail = serialized.slice(-64).trimEnd();
  const expectedFirstChar = trimmedHead ? trimmedHead.charAt(0) : '';
  const expectedLastChar = trimmedTail ? trimmedTail.charAt(trimmedTail.length - 1) : '';
  const baseName = path.basename(resolved);
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpName = `.${baseName}.${process.pid}.${Date.now()}.${rand}.tmp`;
  const tmpPath = path.join(dir, tmpName);

  try {
    await fsp.writeFile(tmpPath, serialized, 'utf8');
  } catch (err) {
    await unlinkTempWithDeferredRetryAsync(fsp, tmpPath, 1500, isRealFs);
    return { ok: false, phase: 'write_temp', ...(err?.code ? { code: err.code } : {}), error: err?.message || '写入临时文件失败', path: resolved };
  }

  try {
    if (useLightVerify) {
      await verifyLargeJsonBoundaryAsync(fsp, tmpPath, expectedBytes, expectedFirstChar, expectedLastChar);
    } else {
      const tmpContent = await fsp.readFile(tmpPath, 'utf8');
      if (Buffer.byteLength(tmpContent, 'utf8') !== expectedBytes) {
        throw new Error('临时文件字节长度校验失败');
      }
      const head = tmpContent.slice(0, 64).trimStart();
      const tail = tmpContent.slice(-64).trimEnd();
      if ((expectedFirstChar && (!head || head.charAt(0) !== expectedFirstChar))
        || (expectedLastChar && (!tail || tail.charAt(tail.length - 1) !== expectedLastChar))) {
        throw new Error('临时文件边界校验失败');
      }
    }
  } catch (err) {
    await unlinkTempWithDeferredRetryAsync(fsp, tmpPath, 1500, isRealFs);
    return { ok: false, phase: 'pre_verify', ...(err?.code ? { code: err.code } : {}), error: err?.message || '临时文件校验失败', path: resolved };
  }

  try {
    await renameFileWithTransientRetryAsync(fsp, tmpPath, resolved, opts, isRealFs);
  } catch (renameErr) {
    await unlinkTempWithDeferredRetryAsync(fsp, tmpPath, 1500, isRealFs);
    return { ok: false, phase: 'rename', ...(renameErr?.code ? { code: renameErr.code } : {}), error: renameErr?.message || '重命名替换目标文件失败', path: resolved };
  }

  let postVerifiedParsed;
  try {
    if (useLightVerify) {
      await verifyLargeJsonBoundaryAsync(fsp, resolved, expectedBytes, expectedFirstChar, expectedLastChar);
      if (typeof opts.validate === 'function') {
        const postValid = await opts.validate(data);
        if (!postValid) {
          throw new Error('替换后文件内容未通过业务规则校验');
        }
      }
      postVerifiedParsed = data;
    } else {
      const finalContent = await fsp.readFile(resolved, 'utf8');
      const finalParsed = JSON.parse(finalContent);
      if (typeof opts.validate === 'function') {
        const postValid = await opts.validate(finalParsed);
        if (!postValid) {
          throw new Error('替换后文件内容未通过业务规则校验');
        }
      }
      if (Buffer.byteLength(finalContent, 'utf8') !== expectedBytes) {
        throw new Error('目标文件写后字节长度校验失败');
      }
      postVerifiedParsed = finalParsed;
    }
  } catch (postErr) {
    return { ok: false, phase: 'post_verify', ...(postErr?.code ? { code: postErr.code } : {}), error: postErr?.message || '替换后读回校验失败', path: resolved };
  }

  if (skipIfUnchanged && expectedBuf && canUseStorageJsonCacheAsync(fsp, isRealFs, opts)) {
    try {
      const postSt = await fsp.stat(resolved);
      if (postSt && typeof postSt.isFile === 'function' && postSt.isFile() && postSt.size === expectedBytes) {
        const postCacheKey = normalizeJsonCacheKey(resolved);
        if (postCacheKey) {
          setBoundedJsonReadCache(postCacheKey, {
            size: postSt.size,
            mtimeMs: postSt.mtimeMs,
            ctimeMs: postSt.ctimeMs ?? null,
            ino: postSt.ino ?? null,
            data: postVerifiedParsed !== undefined ? cloneJsonCacheData(postVerifiedParsed) : undefined,
            hasData: postVerifiedParsed !== undefined,
            rawBuffer: expectedBuf
          });
        }
      }
    } catch { }
  }

  return {
    ok: true,
    path: resolved,
    bytesWritten: expectedBytes
  };
}

const CORRUPT_KEEP_COUNT = 3;
const CORRUPT_KEEP_TOTAL_BYTES = 64 * 1024 * 1024;

function quarantineCorruptCopy(fsImpl, resolved, content, options = {}) {
  const keepCount = Number.isInteger(options.corruptKeepCount) ? options.corruptKeepCount : CORRUPT_KEEP_COUNT;
  const keepBytes = Number.isFinite(options.corruptKeepBytes) ? options.corruptKeepBytes : CORRUPT_KEEP_TOTAL_BYTES;
  const dir = path.dirname(resolved);
  const base = path.basename(resolved).replace(/\.json$/i, '');
  const prefix = `${base}.corrupt.`;
  const size = Buffer.byteLength(content, 'utf8');
  const entries = [];
  for (const name of fsImpl.readdirSync(dir)) {
    if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    try {
      const st = fsImpl.statSync(full);
      if (st.isFile()) entries.push({ full, size: st.size, mtimeMs: st.mtimeMs });
    } catch {}
  }
  for (const e of entries) {
    if (e.size !== size) continue;
    try {
      if (fsImpl.readFileSync(e.full, 'utf8') === content) return e.full;
    } catch {}
  }
  if (size > keepBytes) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, `${prefix}${stamp}.json`);
  fsImpl.copyFileSync(resolved, target);
  entries.push({ full: target, size, mtimeMs: Date.now() + 1 });
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let total = 0;
  entries.forEach((e, i) => {
    total += e.size;
    if (e.full === target) return;
    if (i >= keepCount || total > keepBytes) {
      try { fsImpl.unlinkSync(e.full); } catch {}
    }
  });
  return target;
}

function safeReadJsonSync(targetPath, fallbackValue = null, options = {}) {
  const fsImpl = options.fs || fs;
  if (!targetPath) {
    return { ok: false, data: fallbackValue, exists: false, corrupted: false, error: '未指定目标路径' };
  }

  const resolved = path.resolve(targetPath);
  const canCache = canUseStorageJsonCache(fsImpl, options);
  const cacheKey = canCache ? normalizeJsonCacheKey(resolved) : '';
  let st = null;
  if (typeof fsImpl.statSync === 'function') {
    try {
      st = fsImpl.statSync(resolved);
      if (st && typeof st.isDirectory === 'function' && st.isDirectory()) {
        if (cacheKey) invalidateJsonReadCache(resolved);
        return { ok: false, data: fallbackValue, exists: true, corrupted: false, code: 'EISDIR', error: '目标路径是一个目录，无法作为文件读取' };
      }
    } catch (statErr) {
      if (cacheKey) invalidateJsonReadCache(resolved);
      if (statErr && statErr.code === 'ENOENT') {
        return { ok: true, data: fallbackValue, exists: false, corrupted: false };
      }
      return {
        ok: false,
        data: fallbackValue,
        exists: true,
        corrupted: false,
        code: statErr?.code,
        error: statErr?.message || '检查目标文件状态失败'
      };
    }
  } else if (!fsImpl.existsSync(resolved)) {
    if (cacheKey) invalidateJsonReadCache(resolved);
    return { ok: true, data: fallbackValue, exists: false, corrupted: false };
  }

  if (canCache && cacheKey && st && st.size > 0 && st.size <= MAX_JSON_READ_CACHE_FILE_BYTES) {
    const cached = jsonReadCacheByPath.get(cacheKey);
    const sameIno = st.ino == null || cached?.ino == null || cached.ino === st.ino;
    const sameCtime = st.ctimeMs == null || cached?.ctimeMs == null || cached.ctimeMs === st.ctimeMs;
    if (cached && cached.hasData !== false && cached.size === st.size && cached.mtimeMs === st.mtimeMs && sameCtime && sameIno) {
      let validHit = true;
      if (typeof options.validate === 'function') {
        try {
          validHit = Boolean(options.validate(cached.data));
        } catch {
          validHit = false;
        }
      }
      if (validHit) {
        jsonReadCacheStats.hits += 1;
        setBoundedJsonReadCache(cacheKey, cached);
        const outData = options.clone === false ? cached.data : cloneJsonCacheData(cached.data);
        return { ok: true, data: outData, exists: true, corrupted: false, fromCache: true };
      }
    }
  }
  if (canCache) {
    jsonReadCacheStats.misses += 1;
  }

  let content = '';
  try {
    content = fsImpl.readFileSync(resolved, 'utf8');
  } catch (err) {
    if (cacheKey) invalidateJsonReadCache(resolved);
    return { ok: false, data: fallbackValue, exists: true, corrupted: false, code: err?.code, error: err?.message || '读取文件失败' };
  }

  if (!content.trim()) {
    if (cacheKey) invalidateJsonReadCache(resolved);
    return { ok: false, data: fallbackValue, exists: true, corrupted: true, error: '文件内容为空' };
  }

  try {
    const parsed = JSON.parse(content);
    if (typeof options.validate === 'function') {
      const valid = options.validate(parsed);
      if (!valid) {
        throw new Error('数据结构未通过业务校验');
      }
    }
    if (canCache && cacheKey && st && st.size > 0 && st.size <= MAX_JSON_READ_CACHE_FILE_BYTES) {
      let rawBuffer = null;
      if (st.size <= MAX_SKIP_UNCHANGED_JSON_BYTES) {
        const candidateBuf = Buffer.from(content, 'utf8');
        if (candidateBuf.length === st.size) {
          rawBuffer = candidateBuf;
        }
      }
      setBoundedJsonReadCache(cacheKey, {
        size: st.size,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs ?? null,
        ino: st.ino ?? null,
        data: options.clone === false ? parsed : cloneJsonCacheData(parsed),
        hasData: true,
        ...(rawBuffer ? { rawBuffer } : {})
      });
    }
    return { ok: true, data: parsed, exists: true, corrupted: false };
  } catch (parseErr) {
    if (cacheKey) invalidateJsonReadCache(resolved);
    let quarantinePath = null;
    if (options.quarantineCorrupt !== false) {
      try {
        quarantinePath = quarantineCorruptCopy(fsImpl, resolved, content, options);
      } catch {}
    }

    if (options.backupPath && fsImpl.existsSync(options.backupPath)) {
      try {
        const bakContent = fsImpl.readFileSync(options.backupPath, 'utf8');
        const bakParsed = JSON.parse(bakContent);
        if (!options.validate || options.validate(bakParsed)) {
          return {
            ok: true,
            data: bakParsed,
            exists: true,
            corrupted: true,
            recoveredFromBackup: true,
            backupPath: options.backupPath,
            quarantinePath,
            error: parseErr?.message || '原始文件损坏，已从备份恢复'
          };
        }
      } catch {}
    }

    return {
      ok: false,
      data: fallbackValue,
      exists: true,
      corrupted: true,
      quarantinePath,
      error: parseErr?.message || 'JSON 解析失败'
    };
  }
}

const DEFAULT_FILE_LOCK_TIMEOUT_MS = 15000;
const DEFAULT_FILE_LOCK_STALE_MS = 30000;
const DEFAULT_EMPTY_LOCK_GRACE_MS = 50;
const DEFAULT_FILE_LOCK_POLL_MS = 15;

function isLockPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function parseLockFileMetadata(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return { validOwner: false, emptyOrCorrupt: true, pid: null, createdAtMs: null, heartbeatAtMs: null, nonce: null };
  }
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const pid = Number(parsed?.pid);
      const createdAtMs = Number(parsed?.createdAtMs);
      const heartbeatAtMs = Number(parsed?.heartbeatAtMs);
      const nonce = typeof parsed?.nonce === 'string' && parsed.nonce ? parsed.nonce : null;
      if (Number.isInteger(pid) && pid > 0) {
        return {
          validOwner: true,
          emptyOrCorrupt: false,
          pid,
          createdAtMs: Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : null,
          heartbeatAtMs: Number.isFinite(heartbeatAtMs) && heartbeatAtMs > 0 ? heartbeatAtMs : null,
          nonce
        };
      }
    } catch { }
    return { validOwner: false, emptyOrCorrupt: true, pid: null, createdAtMs: null, heartbeatAtMs: null, nonce: null };
  }
  const parts = text.split(':');
  const pid = parseInt(parts[0], 10);
  const ts = parts[1] ? Number(parts[1]) : NaN;
  if (Number.isInteger(pid) && pid > 0) {
    return {
      validOwner: true,
      emptyOrCorrupt: false,
      pid,
      createdAtMs: Number.isFinite(ts) && ts > 0 ? ts : null,
      heartbeatAtMs: null,
      nonce: null
    };
  }
  return { validOwner: false, emptyOrCorrupt: true, pid: null, createdAtMs: null, heartbeatAtMs: null, nonce: null };
}

function computeLockRetryDelayMs(pollMs, attempt, remainingMs) {
  const basePoll = Math.max(5, Number(pollMs) || DEFAULT_FILE_LOCK_POLL_MS);
  const maxPoll = Math.min(120, Math.max(basePoll * 4, 40));
  const stepPoll = Math.min(maxPoll, basePoll + Math.min(attempt, 6) * 5);
  const jitterSpan = Math.max(4, Math.floor(basePoll / 2));
  const delay = stepPoll + Math.floor(Math.random() * jitterSpan);
  if (Number.isFinite(remainingMs) && remainingMs > 0) {
    return Math.max(5, Math.min(delay, Math.ceil(remainingMs)));
  }
  return delay;
}

function parseStorageFiniteNum(raw) {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'string' && !raw.trim()) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function normalizeStoragePosMs(raw) {
  const n = parseStorageFiniteNum(raw);
  if (n === null || n <= 0) return null;
  return (n > 1e9 && n < 1e11) ? Math.round(n * 1000) : n;
}

function isSafeLockNonce(nonce) {
  return typeof nonce === 'string' && /^[a-zA-Z0-9_-]{4,64}$/.test(nonce);
}

const MAX_LOCK_FUTURE_CLOCK_SKEW_MS = 5000;

function resolveSafeLockAliveMs(recordedAliveMs, statMtimeMs, nowMs) {
  const safeNow = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const rec = Number(recordedAliveMs);
  if (Number.isFinite(rec) && rec > 0 && rec <= safeNow + MAX_LOCK_FUTURE_CLOCK_SKEW_MS) {
    return rec;
  }
  const mt = Number(statMtimeMs);
  if (Number.isFinite(mt) && mt > 0 && mt <= safeNow + MAX_LOCK_FUTURE_CLOCK_SKEW_MS) {
    return mt;
  }
  return 0;
}

function cleanupOrphanLockHeartbeatsSync(lockFile, activeNonce, staleMs, nowMs = Date.now()) {
  if (!lockFile) return 0;
  const dir = path.dirname(lockFile);
  const basePrefix = `${path.basename(lockFile)}.`;
  const activeName = activeNonce ? `${basePrefix}${activeNonce}.hb` : '';
  const maxAgeMs = Math.max(1000, (Number(staleMs) || DEFAULT_FILE_LOCK_STALE_MS) * 2);
  let removed = 0;
  try {
    const names = fs.readdirSync(dir);
    for (const name of names) {
      if (!name.startsWith(basePrefix) || !name.endsWith('.hb')) continue;
      if (activeName && name === activeName) continue;
      const fullPath = path.join(dir, name);
      try {
        const st = fs.statSync(fullPath);
        const mt = Number(st?.mtimeMs) || 0;
        const isOrphanExpired = mt <= 0
          || mt > nowMs + MAX_LOCK_FUTURE_CLOCK_SKEW_MS
          || (nowMs - mt) >= maxAgeMs;
        if (isOrphanExpired) {
          fs.unlinkSync(fullPath);
          removed += 1;
        }
      } catch { }
    }
  } catch { }
  return removed;
}

const ORPHAN_HEARTBEAT_CLEANUP_THROTTLE_MS = 30000;
const lastOrphanHeartbeatCleanupByDir = new Map();

async function cleanupOrphanLockHeartbeatsAsync(lockFile, activeNonce, staleMs, nowMs = Date.now(), options = null) {
  if (!lockFile) return 0;
  const dir = path.dirname(lockFile);
  const force = Boolean(options && options.force === true);
  if (!force) {
    const dirKey = process.platform === 'win32' ? dir.toLowerCase() : dir;
    const prevAt = lastOrphanHeartbeatCleanupByDir.get(dirKey) || 0;
    if (prevAt > 0 && (nowMs - prevAt) < ORPHAN_HEARTBEAT_CLEANUP_THROTTLE_MS) {
      return 0;
    }
    if (lastOrphanHeartbeatCleanupByDir.has(dirKey)) lastOrphanHeartbeatCleanupByDir.delete(dirKey);
    lastOrphanHeartbeatCleanupByDir.set(dirKey, nowMs);
    while (lastOrphanHeartbeatCleanupByDir.size > 64) {
      const oldest = lastOrphanHeartbeatCleanupByDir.keys().next().value;
      if (oldest === undefined) break;
      lastOrphanHeartbeatCleanupByDir.delete(oldest);
    }
  }
  const basePrefix = `${path.basename(lockFile)}.`;
  const activeName = activeNonce ? `${basePrefix}${activeNonce}.hb` : '';
  const maxAgeMs = Math.max(1000, (Number(staleMs) || DEFAULT_FILE_LOCK_STALE_MS) * 2);
  let removed = 0;
  try {
    const names = await fs.promises.readdir(dir);
    for (const name of names) {
      if (!name.startsWith(basePrefix) || !name.endsWith('.hb')) continue;
      if (activeName && name === activeName) continue;
      const fullPath = path.join(dir, name);
      try {
        const st = await fs.promises.stat(fullPath);
        const mt = Number(st?.mtimeMs) || 0;
        const isOrphanExpired = mt <= 0
          || mt > nowMs + MAX_LOCK_FUTURE_CLOCK_SKEW_MS
          || (nowMs - mt) >= maxAgeMs;
        if (isOrphanExpired) {
          await fs.promises.unlink(fullPath);
          removed += 1;
        }
      } catch { }
    }
  } catch { }
  return removed;
}

function getLockHeartbeatPath(lockFile, nonce) {
  if (!lockFile || !isSafeLockNonce(nonce)) return '';
  return `${lockFile}.${nonce}.hb`;
}

function isRetryableLockAcquireError(err) {
  const code = String(err?.code || '');
  if (code === 'EEXIST') return true;
  if (process.platform === 'win32' && (code === 'EPERM' || code === 'EBUSY')) return true;
  return false;
}

function readLockHeartbeatMsSync(lockFile, nonce) {
  const hbPath = getLockHeartbeatPath(lockFile, nonce);
  if (!hbPath) return 0;
  try {
    const raw = fs.readFileSync(hbPath, 'utf8');
    const parsed = JSON.parse(raw);
    const hb = parseStorageFiniteNum(parsed?.heartbeatAtMs);
    if (hb !== null && hb > 0) return hb;
  } catch { }
  try {
    const st = fs.statSync(hbPath);
    const mt = Number(st?.mtimeMs);
    return Number.isFinite(mt) && mt > 0 ? mt : 0;
  } catch {
    return 0;
  }
}

async function readLockHeartbeatMsAsync(lockFile, nonce) {
  const hbPath = getLockHeartbeatPath(lockFile, nonce);
  if (!hbPath) return 0;
  try {
    const raw = await fs.promises.readFile(hbPath, 'utf8');
    const parsed = JSON.parse(raw);
    const hb = parseStorageFiniteNum(parsed?.heartbeatAtMs);
    if (hb !== null && hb > 0) return hb;
  } catch { }
  try {
    const st = await fs.promises.stat(hbPath);
    const mt = Number(st?.mtimeMs);
    return Number.isFinite(mt) && mt > 0 ? mt : 0;
  } catch {
    return 0;
  }
}

function tryAcquireReclaimGuardSync(reclaimFile, staleReclaimMs) {
  const reclaimNonce = crypto.randomBytes(8).toString('hex');
  const payload = JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), nonce: reclaimNonce });
  const tryOpen = () => {
    const fd = fs.openSync(reclaimFile, 'wx');
    try {
      fs.writeSync(fd, payload, 0, 'utf8');
    } finally {
      try { fs.closeSync(fd); } catch { }
    }
    return reclaimNonce;
  };
  try {
    return tryOpen();
  } catch (err) {
    if (!err || err.code !== 'EEXIST') return null;
    try {
      const st = fs.statSync(reclaimFile);
      let pid = 0;
      let createdAt = Number(st.mtimeMs) || 0;
      try {
        const parsed = JSON.parse(fs.readFileSync(reclaimFile, 'utf8'));
        pid = Number(parsed?.pid) || 0;
        if (Number.isFinite(Number(parsed?.createdAtMs))) createdAt = Number(parsed.createdAtMs);
      } catch { }
      const age = Math.max(0, Date.now() - createdAt);
      if ((pid > 0 && !isLockPidAlive(pid)) || age >= staleReclaimMs) {
        try { fs.unlinkSync(reclaimFile); } catch { }
        try { return tryOpen(); } catch { return null; }
      }
    } catch { }
    return null;
  }
}

function releaseReclaimGuardSync(reclaimFile, reclaimNonce) {
  if (!reclaimFile || !reclaimNonce) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(reclaimFile, 'utf8'));
    if (parsed?.nonce && parsed.nonce !== reclaimNonce) return;
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
  }
  try { fs.unlinkSync(reclaimFile); } catch { }
}

async function tryAcquireReclaimGuardAsync(reclaimFile, staleReclaimMs) {
  const reclaimNonce = crypto.randomBytes(8).toString('hex');
  const payload = JSON.stringify({ pid: process.pid, createdAtMs: Date.now(), nonce: reclaimNonce });
  const tryOpen = async () => {
    const fh = await fs.promises.open(reclaimFile, 'wx');
    try {
      const buf = Buffer.from(payload, 'utf8');
      await fh.write(buf, 0, buf.length, 0);
    } finally {
      try { await fh.close(); } catch { }
    }
    return reclaimNonce;
  };
  try {
    return await tryOpen();
  } catch (err) {
    if (!err || err.code !== 'EEXIST') return null;
    try {
      const st = await fs.promises.stat(reclaimFile);
      let pid = 0;
      let createdAt = Number(st.mtimeMs) || 0;
      try {
        const parsed = JSON.parse(await fs.promises.readFile(reclaimFile, 'utf8'));
        pid = Number(parsed?.pid) || 0;
        if (Number.isFinite(Number(parsed?.createdAtMs))) createdAt = Number(parsed.createdAtMs);
      } catch { }
      const age = Math.max(0, Date.now() - createdAt);
      if ((pid > 0 && !isLockPidAlive(pid)) || age >= staleReclaimMs) {
        try { await fs.promises.unlink(reclaimFile); } catch { }
        try { return await tryOpen(); } catch { return null; }
      }
    } catch { }
    return null;
  }
}

async function releaseReclaimGuardAsync(reclaimFile, reclaimNonce) {
  if (!reclaimFile || !reclaimNonce) return;
  try {
    const parsed = JSON.parse(await fs.promises.readFile(reclaimFile, 'utf8'));
    if (parsed?.nonce && parsed.nonce !== reclaimNonce) return;
  } catch (err) {
    if (err && err.code === 'ENOENT') return;
  }
  try { await fs.promises.unlink(reclaimFile); } catch { }
}

function tryReclaimStaleFileLock(lockFile, options = {}) {
  const rawStale = parseStorageFiniteNum(options.staleMs);
  const staleMs = (rawStale !== null && rawStale > 0)
    ? rawStale
    : DEFAULT_FILE_LOCK_STALE_MS;
  const rawEmptyGrace = parseStorageFiniteNum(options.emptyGraceMs);
  const emptyGraceMs = (rawEmptyGrace !== null && rawEmptyGrace >= 0)
    ? rawEmptyGrace
    : DEFAULT_EMPTY_LOCK_GRACE_MS;

  const inspectStaleSync = () => {
    const nowMs = Date.now();
    let st;
    try {
      st = fs.statSync(lockFile);
    } catch (err) {
      return { missing: Boolean(err && err.code === 'ENOENT'), stale: false, nonce: '' };
    }
    let raw = '';
    try {
      raw = fs.readFileSync(lockFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return { missing: true, stale: false, nonce: '' };
      return {
        missing: false,
        stale: Math.max(0, nowMs - (Number(st.mtimeMs) || 0)) >= emptyGraceMs,
        nonce: ''
      };
    }
    const meta = parseLockFileMetadata(raw);
    if (meta.emptyOrCorrupt) {
      return {
        missing: false,
        stale: Math.max(0, nowMs - (Number(st.mtimeMs) || 0)) >= emptyGraceMs,
        nonce: ''
      };
    }
    const hbMs = meta.nonce ? readLockHeartbeatMsSync(lockFile, meta.nonce) : 0;
    const recordedAliveMs = Math.max(
      hbMs || 0,
      meta.heartbeatAtMs || 0,
      meta.createdAtMs || 0
    );
    const lastAliveMs = resolveSafeLockAliveMs(recordedAliveMs, st.mtimeMs, nowMs);
    const lockAgeMs = Math.max(0, nowMs - lastAliveMs);
    return {
      missing: false,
      stale: !isLockPidAlive(meta.pid) || lockAgeMs >= staleMs,
      nonce: meta.nonce || ''
    };
  };

  const preCheck = inspectStaleSync();
  if (preCheck.missing) return true;
  if (!preCheck.stale) return false;

  const reclaimFile = `${lockFile}.reclaim`;
  const staleReclaimMs = Math.max(5000, emptyGraceMs * 2);
  const reclaimNonce = tryAcquireReclaimGuardSync(reclaimFile, staleReclaimMs);
  if (!reclaimNonce) {
    return false;
  }
  try {
    const fresh = inspectStaleSync();
    if (fresh.missing) return true;
    if (!fresh.stale) return false;
    const hbPath = getLockHeartbeatPath(lockFile, fresh.nonce);
    if (hbPath) {
      try { fs.unlinkSync(hbPath); } catch { }
    }
    cleanupOrphanLockHeartbeatsSync(lockFile, '', staleMs);
    try { fs.unlinkSync(lockFile); return true; } catch (err) { return Boolean(err && err.code === 'ENOENT'); }
  } finally {
    releaseReclaimGuardSync(reclaimFile, reclaimNonce);
  }
}

function tryAcquireFileLockOnce(lockFile) {
  const nonce = crypto.randomBytes(6).toString('hex');
  const payload = JSON.stringify({
    pid: process.pid,
    createdAtMs: Date.now(),
    nonce
  });
  const fd = fs.openSync(lockFile, 'wx');
  try {
    fs.writeSync(fd, payload, 0, 'utf8');
  } catch (writeErr) {
    try { fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(lockFile); } catch {}
    throw writeErr;
  }
  fs.closeSync(fd);
  const hbPath = getLockHeartbeatPath(lockFile, nonce);
  return {
    lockFile,
    pid: process.pid,
    nonce,
    release: () => {
      if (hbPath) {
        try { fs.unlinkSync(hbPath); } catch {}
      }
      try {
        if (!fs.existsSync(lockFile)) return;
        const cur = parseLockFileMetadata(fs.readFileSync(lockFile, 'utf8'));
        if (cur.nonce && cur.nonce !== nonce) return;
        if (!cur.nonce && cur.pid && cur.pid !== process.pid) return;
        fs.unlinkSync(lockFile);
      } catch {}
    }
  };
}

function normalizeLockOptions(timeoutOrOptions = DEFAULT_FILE_LOCK_TIMEOUT_MS) {
  if (typeof timeoutOrOptions === 'number') {
    return {
      timeoutMs: timeoutOrOptions,
      staleMs: DEFAULT_FILE_LOCK_STALE_MS,
      emptyGraceMs: DEFAULT_EMPTY_LOCK_GRACE_MS,
      pollMs: DEFAULT_FILE_LOCK_POLL_MS
    };
  }
  const opts = timeoutOrOptions && typeof timeoutOrOptions === 'object' ? timeoutOrOptions : {};
  const rawTimeout = parseStorageFiniteNum(opts.timeoutMs);
  const rawStale = parseStorageFiniteNum(opts.staleMs);
  const rawEmptyGrace = parseStorageFiniteNum(opts.emptyGraceMs);
  const rawPoll = parseStorageFiniteNum(opts.pollMs);
  return {
    timeoutMs: (rawTimeout !== null && rawTimeout > 0)
      ? rawTimeout
      : DEFAULT_FILE_LOCK_TIMEOUT_MS,
    staleMs: (rawStale !== null && rawStale > 0)
      ? rawStale
      : DEFAULT_FILE_LOCK_STALE_MS,
    emptyGraceMs: (rawEmptyGrace !== null && rawEmptyGrace >= 0)
      ? rawEmptyGrace
      : DEFAULT_EMPTY_LOCK_GRACE_MS,
    pollMs: (rawPoll !== null && rawPoll > 0)
      ? Math.max(5, rawPoll)
      : DEFAULT_FILE_LOCK_POLL_MS
  };
}

async function tryReclaimStaleFileLockAsync(lockFile, options = {}) {
  const rawStale = parseStorageFiniteNum(options.staleMs);
  const staleMs = (rawStale !== null && rawStale > 0)
    ? rawStale
    : DEFAULT_FILE_LOCK_STALE_MS;
  const rawEmptyGrace = parseStorageFiniteNum(options.emptyGraceMs);
  const emptyGraceMs = (rawEmptyGrace !== null && rawEmptyGrace >= 0)
    ? rawEmptyGrace
    : DEFAULT_EMPTY_LOCK_GRACE_MS;

  const inspectStaleAsync = async () => {
    const nowMs = Date.now();
    let st;
    try {
      st = await fs.promises.stat(lockFile);
    } catch (err) {
      return { missing: Boolean(err && err.code === 'ENOENT'), stale: false, nonce: '' };
    }
    let raw = '';
    try {
      raw = await fs.promises.readFile(lockFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') return { missing: true, stale: false, nonce: '' };
      return {
        missing: false,
        stale: Math.max(0, nowMs - (Number(st.mtimeMs) || 0)) >= emptyGraceMs,
        nonce: ''
      };
    }
    const meta = parseLockFileMetadata(raw);
    if (meta.emptyOrCorrupt) {
      return {
        missing: false,
        stale: Math.max(0, nowMs - (Number(st.mtimeMs) || 0)) >= emptyGraceMs,
        nonce: ''
      };
    }
    const hbMs = meta.nonce ? await readLockHeartbeatMsAsync(lockFile, meta.nonce) : 0;
    const recordedAliveMs = Math.max(
      hbMs || 0,
      meta.heartbeatAtMs || 0,
      meta.createdAtMs || 0
    );
    const lastAliveMs = resolveSafeLockAliveMs(recordedAliveMs, st.mtimeMs, nowMs);
    const lockAgeMs = Math.max(0, nowMs - lastAliveMs);
    return {
      missing: false,
      stale: !isLockPidAlive(meta.pid) || lockAgeMs >= staleMs,
      nonce: meta.nonce || ''
    };
  };

  const preCheck = await inspectStaleAsync();
  if (preCheck.missing) return true;
  if (!preCheck.stale) return false;

  const reclaimFile = `${lockFile}.reclaim`;
  const staleReclaimMs = Math.max(5000, emptyGraceMs * 2);
  const reclaimNonce = await tryAcquireReclaimGuardAsync(reclaimFile, staleReclaimMs);
  if (!reclaimNonce) {
    return false;
  }
  try {
    const fresh = await inspectStaleAsync();
    if (fresh.missing) return true;
    if (!fresh.stale) return false;
    const hbPath = getLockHeartbeatPath(lockFile, fresh.nonce);
    if (hbPath) {
      try { await fs.promises.unlink(hbPath); } catch { }
    }
    await cleanupOrphanLockHeartbeatsAsync(lockFile, '', staleMs, Date.now(), { force: true });
    try { await fs.promises.unlink(lockFile); return true; } catch (err) { return Boolean(err && err.code === 'ENOENT'); }
  } finally {
    await releaseReclaimGuardAsync(reclaimFile, reclaimNonce);
  }
}

async function tryAcquireFileLockOnceAsync(lockFile) {
  const nonce = crypto.randomBytes(6).toString('hex');
  const createdAtMs = Date.now();
  const payload = JSON.stringify({
    pid: process.pid,
    createdAtMs,
    nonce
  });
  const fh = await fs.promises.open(lockFile, 'wx');
  try {
    const buf = Buffer.from(payload, 'utf8');
    await fh.write(buf, 0, buf.length, 0);
  } catch (writeErr) {
    try { await fh.close(); } catch {}
    try { await fs.promises.unlink(lockFile); } catch {}
    throw writeErr;
  }
  await fh.close();
  const hbPath = getLockHeartbeatPath(lockFile, nonce);
  let released = false;
  let inFlightRefresh = null;
  return {
    lockFile,
    hbPath,
    pid: process.pid,
    nonce,
    refreshAsync: () => {
      if (released || !hbPath) return Promise.resolve(false);
      if (inFlightRefresh) return inFlightRefresh;
      const job = (async () => {
        if (released) return false;
        try {
          const raw = await fs.promises.readFile(lockFile, 'utf8');
          const cur = parseLockFileMetadata(raw);
          if (!cur.validOwner || cur.nonce !== nonce || released) return false;
          const hbPayload = JSON.stringify({
            pid: process.pid,
            createdAtMs,
            heartbeatAtMs: Date.now(),
            nonce
          });
          await fs.promises.writeFile(hbPath, hbPayload, 'utf8');
          if (released) {
            try { await fs.promises.unlink(hbPath); } catch {}
            return false;
          }
          return true;
        } catch {
          return false;
        }
      })().finally(() => {
        if (inFlightRefresh === job) inFlightRefresh = null;
      });
      inFlightRefresh = job;
      return job;
    },
    release: () => {
      released = true;
      if (hbPath) {
        try { fs.unlinkSync(hbPath); } catch {}
      }
      try {
        if (!fs.existsSync(lockFile)) return;
        const cur = parseLockFileMetadata(fs.readFileSync(lockFile, 'utf8'));
        if (cur.nonce && cur.nonce !== nonce) return;
        if (!cur.nonce && cur.pid && cur.pid !== process.pid) return;
        fs.unlinkSync(lockFile);
      } catch {}
    },
    releaseAsync: async (staleMsForCleanup = DEFAULT_FILE_LOCK_STALE_MS) => {
      released = true;
      if (inFlightRefresh) {
        try { await inFlightRefresh; } catch {}
      }
      if (hbPath) {
        try { await fs.promises.unlink(hbPath); } catch {}
      }
      try {
        let raw;
        try {
          raw = await fs.promises.readFile(lockFile, 'utf8');
        } catch (err) {
          if (err && err.code === 'ENOENT') {
            await cleanupOrphanLockHeartbeatsAsync(lockFile, '', staleMsForCleanup);
            return;
          }
          throw err;
        }
        const cur = parseLockFileMetadata(raw);
        if (cur.nonce && cur.nonce !== nonce) return;
        if (!cur.nonce && cur.pid && cur.pid !== process.pid) return;
        await fs.promises.unlink(lockFile);
        await cleanupOrphanLockHeartbeatsAsync(lockFile, '', staleMsForCleanup);
      } catch {}
    }
  };
}

async function acquireFileLockAsync(targetPath, timeoutOrOptions = DEFAULT_FILE_LOCK_TIMEOUT_MS) {
  const opts = normalizeLockOptions(timeoutOrOptions);
  const resolved = path.resolve(targetPath);
  const lockFile = `${resolved}.lock`;
  try { await fs.promises.mkdir(path.dirname(lockFile), { recursive: true }); } catch {}
  const start = Date.now();
  let attempt = 0;
  while (true) {
    try {
      return await tryAcquireFileLockOnceAsync(lockFile);
    } catch (err) {
      if (!isRetryableLockAcquireError(err)) {
        throw err;
      }
      const elapsed = Date.now() - start;
      if (elapsed >= opts.timeoutMs) {
        throw new Error(`获取文件写锁超时 (${lockFile})`);
      }
      const reclaimed = await tryReclaimStaleFileLockAsync(lockFile, opts);
      if (reclaimed) continue;
      const delayMs = computeLockRetryDelayMs(opts.pollMs, attempt, opts.timeoutMs - elapsed);
      attempt += 1;
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
}

async function withFileLockAsync(targetPath, fn, timeoutOrOptions = DEFAULT_FILE_LOCK_TIMEOUT_MS) {
  const opts = normalizeLockOptions(timeoutOrOptions);
  const lock = await acquireFileLockAsync(targetPath, opts);
  let heartbeatTimer = null;
  if (typeof lock.refreshAsync === 'function' && opts.staleMs >= 150) {
    const intervalMs = Math.max(50, Math.min(Math.floor(opts.staleMs / 3), 15000));
    heartbeatTimer = setInterval(() => {
      void lock.refreshAsync().catch(() => { });
    }, intervalMs);
    try { heartbeatTimer.unref?.(); } catch { }
  }
  try {
    return await fn();
  } finally {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (typeof lock.releaseAsync === 'function') {
      await lock.releaseAsync(opts.staleMs);
    } else {
      lock.release();
    }
  }
}

function acquireSyncFileLock(targetPath, timeoutOrOptions = DEFAULT_FILE_LOCK_TIMEOUT_MS) {
  const opts = normalizeLockOptions(timeoutOrOptions);
  const resolved = path.resolve(targetPath);
  const lockFile = `${resolved}.lock`;
  try { fs.mkdirSync(path.dirname(lockFile), { recursive: true }); } catch {}
  const start = Date.now();
  let attempt = 0;
  while (true) {
    try {
      return tryAcquireFileLockOnce(lockFile);
    } catch (err) {
      if (!isRetryableLockAcquireError(err)) {
        throw err;
      }
      const elapsed = Date.now() - start;
      if (elapsed >= opts.timeoutMs) {
        throw new Error(`获取文件写锁超时 (${lockFile})`);
      }
      const reclaimed = tryReclaimStaleFileLock(lockFile, opts);
      if (reclaimed) continue;
      const delayMs = computeLockRetryDelayMs(opts.pollMs, attempt, opts.timeoutMs - elapsed);
      attempt += 1;
      sleepSyncMs(delayMs);
    }
  }
}

function withFileLockSync(targetPath, fn, timeoutOrOptions = DEFAULT_FILE_LOCK_TIMEOUT_MS) {
  const resolved = path.resolve(targetPath);
  const rawLockFile = `${resolved}.lock`;
  const lockKey = process.platform === 'win32' ? rawLockFile.toLowerCase() : rawLockFile;
  const existing = activeSyncLocksByFile.get(lockKey);
  if (existing) {
    existing.count += 1;
    try {
      return fn();
    } finally {
      existing.count -= 1;
    }
  }
  const lock = acquireSyncFileLock(targetPath, timeoutOrOptions);
  const entry = { count: 1, lock };
  activeSyncLocksByFile.set(lockKey, entry);
  try {
    return fn();
  } finally {
    entry.count -= 1;
    if (entry.count <= 0) {
      activeSyncLocksByFile.delete(lockKey);
      lock.release();
    }
  }
}

const LARGE_JSON_STREAM_CHUNK_BYTES = 1024 * 1024;
const MAX_SINGLE_LEDGER_VALUE_CHARS = 16 * 1024 * 1024;
const MAX_LEDGER_TIMESTAMP_MS = 8640000000000000 - 1;
const MAX_LEDGER_SAFE_NONNEG_INT = Number.MAX_SAFE_INTEGER;
const MAX_LEDGER_STEP_INDEX = 2147483647;
const LEDGER_TIMESTAMP_FIELDS = ['timestamp', 'timestampMs', 'tsMs', 'recordedAtMs'];
const LEDGER_NONNEG_INT_FIELDS = [
  'inputTokens', 'input_tokens', 'outputTokens', 'output_tokens',
  'cacheTokens', 'cacheReadTokens', 'cache_read_tokens',
  'cacheCreationInputTokens', 'cache_creation_input_tokens', 'cache_creation_tokens',
  'cacheWriteTokens', 'cacheWriteInputTokens', 'cacheCreationTokens',
  'thinkingTokens', 'thinking_output_tokens', 'totalTokens'
];

function isNonEmptyPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(value).length > 0;
}

function clampLedgerTimestampMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const asMs = n < 1e11 ? n * 1000 : n;
  if (!Number.isFinite(asMs) || asMs <= 0) return 0;
  if (asMs > MAX_LEDGER_TIMESTAMP_MS) return MAX_LEDGER_TIMESTAMP_MS;
  return Math.trunc(asMs);
}

function clampLedgerNonNegSafeInt(raw, maxVal = MAX_LEDGER_SAFE_NONNEG_INT) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > maxVal) return maxVal;
  return Math.trunc(n);
}

function sanitizeStreamedLedgerCallEntry(entry) {
  if (!isNonEmptyPlainObject(entry)) return null;
  for (const field of LEDGER_TIMESTAMP_FIELDS) {
    if (!Object.hasOwn(entry, field)) continue;
    const val = entry[field];
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val < 0) {
        entry[field] = 0;
      } else if (val > MAX_LEDGER_TIMESTAMP_MS) {
        entry[field] = MAX_LEDGER_TIMESTAMP_MS;
      } else if (!Number.isInteger(val)) {
        entry[field] = Math.trunc(val);
      }
    }
  }
  if (Object.hasOwn(entry, 'stepIndex') && typeof entry.stepIndex === 'number') {
    if (!Number.isFinite(entry.stepIndex) || entry.stepIndex < 0) {
      entry.stepIndex = 0;
    } else if (entry.stepIndex > MAX_LEDGER_STEP_INDEX) {
      entry.stepIndex = MAX_LEDGER_STEP_INDEX;
    } else if (!Number.isInteger(entry.stepIndex)) {
      entry.stepIndex = Math.trunc(entry.stepIndex);
    }
  }
  for (const field of LEDGER_NONNEG_INT_FIELDS) {
    if (!Object.hasOwn(entry, field)) continue;
    const val = entry[field];
    if (typeof val === 'number') {
      if (!Number.isFinite(val) || val < 0) {
        entry[field] = 0;
      } else if (val > MAX_LEDGER_SAFE_NONNEG_INT) {
        entry[field] = MAX_LEDGER_SAFE_NONNEG_INT;
      } else if (!Number.isInteger(val)) {
        entry[field] = Math.trunc(val);
      }
    }
  }
  return entry;
}

function streamLedgerCallsSync(targetPath, onCall, options = {}) {
  const fsImpl = options.fs || fs;
  const resolved = path.resolve(targetPath);
  const fd = fsImpl.openSync(resolved, 'r');
  const readChunkBuf = Buffer.allocUnsafe(LARGE_JSON_STREAM_CHUNK_BYTES);
  let buf = Buffer.alloc(0);
  let bufFileStart = 0;
  let pos = 0;
  let eof = false;

  const compactBuf = (force = false) => {
    if (pos > 0 && (force || pos >= 262144 || pos >= buf.length)) {
      buf = pos >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(pos));
      bufFileStart += pos;
      pos = 0;
    }
  };

  const refill = () => {
    if (eof) return false;
    compactBuf(false);
    const bytesRead = fsImpl.readSync(fd, readChunkBuf, 0, readChunkBuf.length, null);
    if (bytesRead <= 0) {
      eof = true;
      return pos < buf.length;
    }
    const nextChunk = Buffer.from(readChunkBuf.subarray(0, bytesRead));
    buf = buf.length === 0 ? nextChunk : Buffer.concat([buf, nextChunk]);
    return true;
  };

  const ensure = (minBytes = 1) => {
    while (buf.length - pos < minBytes && !eof) {
      if (!refill()) break;
    }
    return buf.length - pos >= minBytes;
  };

  const skipBomIfPresent = () => {
    if (bufFileStart === 0 && pos === 0 && ensure(3)) {
      if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) {
        pos = 3;
      }
    }
  };

  const skipWs = () => {
    skipBomIfPresent();
    while (true) {
      while (pos < buf.length) {
        const c = buf[pos];
        if (c === 32 || c === 10 || c === 13 || c === 9) {
          pos++;
        } else {
          return;
        }
      }
      if (!refill()) return;
    }
  };

  const peekByte = () => {
    skipWs();
    if (!ensure(1)) return -1;
    return buf[pos];
  };

  const expectByte = (expectedCode) => {
    skipWs();
    if (!ensure(1) || buf[pos] !== expectedCode) {
      const got = pos < buf.length ? String.fromCharCode(buf[pos]) : 'EOF';
      throw new SyntaxError(`Unexpected token in streaming JSON (expected '${String.fromCharCode(expectedCode)}', got '${got}')`);
    }
    pos++;
  };

  const readJsonStringLiteral = () => {
    skipWs();
    if (!ensure(1) || buf[pos] !== 34) {
      const got = pos < buf.length ? String.fromCharCode(buf[pos]) : 'EOF';
      throw new SyntaxError(`Expected JSON string opening quote, got '${got}'`);
    }
    let start = pos;
    let i = pos + 1;
    let escaped = false;
    while (true) {
      while (i < buf.length) {
        const ch = buf[i];
        if (escaped) {
          escaped = false;
        } else if (ch === 92) {
          escaped = true;
        } else if (ch === 34) {
          const rawStr = buf.subarray(start, i + 1).toString('utf8');
          pos = i + 1;
          return JSON.parse(rawStr);
        }
        i++;
      }
      if (buf.length - start > MAX_SINGLE_LEDGER_VALUE_CHARS) {
        throw new SyntaxError('JSON string literal exceeds streaming safety limit');
      }
      if (start > 0) {
        buf = Buffer.from(buf.subarray(start));
        bufFileStart += start;
        i -= start;
        pos = 0;
        start = 0;
      }
      const prevLen = buf.length;
      if (!refill() && buf.length === prevLen) {
        throw new SyntaxError('Unterminated JSON string in streaming ledger');
      }
    }
  };

  const readJsonValueWithRange = () => {
    skipWs();
    if (!ensure(1)) {
      throw new SyntaxError('Unexpected EOF while reading JSON value');
    }
    const first = buf[pos];
    if (first === 34) {
      let start = pos;
      const byteStart = bufFileStart + start;
      let i = pos + 1;
      let escaped = false;
      while (true) {
        while (i < buf.length) {
          const ch = buf[i];
          if (escaped) escaped = false;
          else if (ch === 92) escaped = true;
          else if (ch === 34) {
            const raw = buf.subarray(start, i + 1).toString('utf8');
            const byteEnd = bufFileStart + i + 1;
            pos = i + 1;
            return { raw, byteStart, byteEnd };
          }
          i++;
        }
        if (buf.length - start > MAX_SINGLE_LEDGER_VALUE_CHARS) {
          throw new SyntaxError('JSON string value exceeds streaming safety limit');
        }
        if (start > 0) {
          buf = Buffer.from(buf.subarray(start));
          bufFileStart += start;
          i -= start;
          pos = 0;
          start = 0;
        }
        if (!refill()) throw new SyntaxError('Unterminated JSON string value');
      }
    }
    if (first === 123 || first === 91) {
      let start = pos;
      const byteStart = bufFileStart + start;
      let i = pos + 1;
      let depth = 1;
      let inStr = false;
      let escaped = false;
      while (true) {
        while (i < buf.length) {
          const ch = buf[i];
          if (inStr) {
            if (escaped) escaped = false;
            else if (ch === 92) escaped = true;
            else if (ch === 34) inStr = false;
          } else if (ch === 34) {
            inStr = true;
          } else if (ch === 123 || ch === 91) {
            depth++;
          } else if (ch === 125 || ch === 93) {
            depth--;
            if (depth === 0) {
              const raw = buf.subarray(start, i + 1).toString('utf8');
              const byteEnd = bufFileStart + i + 1;
              pos = i + 1;
              return { raw, byteStart, byteEnd };
            }
          }
          i++;
        }
        if (buf.length - start > MAX_SINGLE_LEDGER_VALUE_CHARS) {
          throw new SyntaxError('JSON object/array entry exceeds streaming safety limit');
        }
        if (start > 0) {
          buf = Buffer.from(buf.subarray(start));
          bufFileStart += start;
          i -= start;
          pos = 0;
          start = 0;
        }
        if (!refill()) throw new SyntaxError('Unterminated JSON object/array in streaming ledger');
      }
    }
    let start = pos;
    const byteStart = bufFileStart + start;
    let i = pos;
    while (true) {
      while (i < buf.length) {
        const c = buf[i];
        if (c === 44 || c === 125 || c === 93 || c === 32 || c === 10 || c === 13 || c === 9) {
          const raw = buf.subarray(start, i).toString('utf8');
          const byteEnd = bufFileStart + i;
          pos = i;
          return { raw, byteStart, byteEnd };
        }
        i++;
      }
      if (buf.length - start > 1024) {
        throw new SyntaxError('Invalid JSON primitive literal in streaming ledger');
      }
      if (start > 0) {
        buf = Buffer.from(buf.subarray(start));
        bufFileStart += start;
        i -= start;
        pos = 0;
        start = 0;
      }
      if (!refill()) {
        const raw = buf.subarray(start).toString('utf8');
        const byteEnd = bufFileStart + buf.length;
        pos = buf.length;
        return { raw, byteStart, byteEnd };
      }
    }
  };

  try {
    const meta = {
      totalCalls: 0,
      skippedCorruptCalls: 0,
      hasCalls: false,
      totalAnnotationConfigs: 0,
      totalRequestAnnotations: 0
    };
    const onAnnotationConfig =
      typeof options.onAnnotationConfig === 'function' ? options.onAnnotationConfig : null;
    const onRequestAnnotation =
      typeof options.onRequestAnnotation === 'function' ? options.onRequestAnnotation : null;
    expectByte(123);
    let firstTop = true;
    while (true) {
      const ch = peekByte();
      if (ch === 125) {
        pos++;
        break;
      }
      if (!firstTop) {
        expectByte(44);
      }
      firstTop = false;
      const topKey = readJsonStringLiteral();
      expectByte(58);
      if (topKey === 'calls' && peekByte() === 123) {
        meta.hasCalls = true;
        expectByte(123);
        let firstCall = true;
        while (true) {
          const cCh = peekByte();
          if (cCh === 125) {
            pos++;
            break;
          }
          if (!firstCall) {
            expectByte(44);
          }
          firstCall = false;
          const callKey = readJsonStringLiteral();
          expectByte(58);
          const { raw, byteStart, byteEnd } = readJsonValueWithRange();
          let parsedEntry = null;
          try {
            parsedEntry = JSON.parse(raw);
          } catch {
            meta.skippedCorruptCalls += 1;
            compactBuf(false);
            continue;
          }
          const sanitizedEntry = sanitizeStreamedLedgerCallEntry(parsedEntry);
          if (!sanitizedEntry) {
            meta.skippedCorruptCalls += 1;
            compactBuf(false);
            continue;
          }
          meta.totalCalls += 1;
          if (typeof onCall === 'function') {
            onCall(callKey, sanitizedEntry, byteStart, byteEnd);
          }
          compactBuf(false);
        }
      } else if (
        (topKey === 'annotationConfigs' || topKey === 'requestAnnotations') &&
        peekByte() === 91
      ) {
        expectByte(91);
        let firstItem = true;
        while (true) {
          const aCh = peekByte();
          if (aCh === 93) {
            pos++;
            break;
          }
          if (!firstItem) {
            expectByte(44);
          }
          firstItem = false;
          const { raw } = readJsonValueWithRange();
          let parsedItem = null;
          try {
            parsedItem = JSON.parse(raw);
          } catch {
            compactBuf(false);
            continue;
          }
          if (parsedItem && typeof parsedItem === 'object' && !Array.isArray(parsedItem)) {
            if (topKey === 'annotationConfigs') {
              meta.totalAnnotationConfigs += 1;
              if (onAnnotationConfig) onAnnotationConfig(parsedItem);
            } else {
              meta.totalRequestAnnotations += 1;
              if (onRequestAnnotation) onRequestAnnotation(parsedItem);
            }
          }
          compactBuf(false);
        }
      } else {
        const { raw } = readJsonValueWithRange();
        const parsedTop = JSON.parse(raw);
        if (topKey !== '__proto__' && topKey !== 'constructor' && topKey !== 'prototype') {
          meta[topKey] = parsedTop;
        }
      }
      compactBuf(false);
    }
    skipWs();
    if (ensure(1)) {
      throw new SyntaxError(`Unexpected trailing character '${String.fromCharCode(buf[pos])}' after root JSON object`);
    }
    meta.fileSize = bufFileStart + buf.length;
    return meta;
  } finally {
    try { fsImpl.closeSync(fd); } catch { }
  }
}

function readLedgerCallSlicesSync(targetPath, byteRanges = [], options = {}) {
  if (!Array.isArray(byteRanges) || byteRanges.length === 0) return [];
  const fsImpl = options.fs || fs;
  const resolved = path.resolve(targetPath);
  const validRanges = [];
  for (const r of byteRanges) {
    if (!Array.isArray(r) || r.length < 2) continue;
    const s = Number(r[0]);
    const e = Number(r[1]);
    if (Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e > s && (e - s) <= MAX_SINGLE_LEDGER_VALUE_CHARS) {
      validRanges.push([s, e]);
    }
  }
  if (validRanges.length === 0) return [];
  validRanges.sort((a, b) => a[0] - b[0]);

  const mergeGap = Number.isInteger(options.mergeGapBytes) ? Math.max(0, options.mergeGapBytes) : 32768;
  const maxBatchBytes = Number.isInteger(options.maxBatchBytes) ? Math.max(65536, options.maxBatchBytes) : 512 * 1024;
  const batches = [];
  for (const range of validRanges) {
    const prev = batches[batches.length - 1];
    if (prev && (range[0] - prev.end) <= mergeGap && (range[1] - prev.start) <= maxBatchBytes) {
      prev.end = Math.max(prev.end, range[1]);
      prev.ranges.push(range);
    } else {
      batches.push({ start: range[0], end: range[1], ranges: [range] });
    }
  }

  const out = [];
  const fd = fsImpl.openSync(resolved, 'r');
  try {
    for (const batch of batches) {
      const len = batch.end - batch.start;
      const chunk = Buffer.allocUnsafe(len);
      let filled = 0;
      while (filled < len) {
        const n = fsImpl.readSync(fd, chunk, filled, len - filled, batch.start + filled);
        if (n <= 0) break;
        filled += n;
      }
      if (filled <= 0) continue;
      for (const [s, e] of batch.ranges) {
        const relStart = s - batch.start;
        const relEnd = e - batch.start;
        if (relStart < 0 || relEnd > filled) continue;
        try {
          const parsed = JSON.parse(chunk.subarray(relStart, relEnd).toString('utf8'));
          const sanitized = sanitizeStreamedLedgerCallEntry(parsed);
          if (sanitized) out.push(sanitized);
        } catch { }
      }
    }
  } finally {
    try { fsImpl.closeSync(fd); } catch { }
  }
  return out;
}

function computeFileHeadTailFingerprintSync(targetPath, options = {}) {
  const fsImpl = options.fs || fs;
  const resolved = path.resolve(targetPath);
  const st = fsImpl.statSync(resolved);
  if (!st || !st.isFile()) return null;
  const sampleBytes = 32768;
  const fd = fsImpl.openSync(resolved, 'r');
  try {
    const headLen = Math.min(st.size, sampleBytes);
    const headBuf = Buffer.allocUnsafe(headLen);
    let headRead = 0;
    while (headRead < headLen) {
      const n = fsImpl.readSync(fd, headBuf, headRead, headLen - headRead, headRead);
      if (n <= 0) break;
      headRead += n;
    }
    const headHash = crypto.createHash('sha256').update(headBuf.subarray(0, headRead)).digest('hex').slice(0, 16);
    let tailHash = headHash;
    if (st.size > sampleBytes) {
      const tailLen = Math.min(st.size, sampleBytes);
      const tailPos = Math.max(0, st.size - tailLen);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      let tailRead = 0;
      while (tailRead < tailLen) {
        const n = fsImpl.readSync(fd, tailBuf, tailRead, tailLen - tailRead, tailPos + tailRead);
        if (n <= 0) break;
        tailRead += n;
      }
      tailHash = crypto.createHash('sha256').update(tailBuf.subarray(0, tailRead)).digest('hex').slice(0, 16);
    }
    return {
      size: st.size,
      mtimeMs: Math.trunc(st.mtimeMs),
      headHash,
      tailHash
    };
  } finally {
    try { fsImpl.closeSync(fd); } catch { }
  }
}

function cleanupStaleLedgerTempFiles(targetDir, options = {}) {
  const fsImpl = options.fs || fs;
  const rawMinAge = parseStorageFiniteNum(options.minAgeMs);
  const minAgeMs = (rawMinAge !== null && rawMinAge >= 0) ? rawMinAge : 60000;
  const rawNow = parseStorageFiniteNum(options.nowMs);
  const nowMs = (rawNow !== null && rawNow > 0) ? rawNow : Date.now();
  const rawEpermMaxAge = parseStorageFiniteNum(
    options.epermMaxAgeMs !== undefined ? options.epermMaxAgeMs : options.hardMaxAgeMs
  );
  const epermMaxAgeMs = (rawEpermMaxAge !== null && rawEpermMaxAge >= 0)
    ? rawEpermMaxAge
    : DEFAULT_STALE_TMP_EPERM_HARD_MAX_AGE_MS;
  const result = { ok: true, skippedReason: null, removed: [], kept: [], totalFreedBytes: 0 };
  if (!targetDir || typeof targetDir !== 'string') {
    return { ...result, ok: false, skippedReason: 'invalid_dir' };
  }
  const dir = path.resolve(targetDir);
  const resolvedLedger = path.resolve(dir, 'pricing_ledger_v1.json');
  const lockCandidates = [
    `${resolvedLedger}.lock`,
    path.join(dir, `.${path.basename(resolvedLedger)}.lock`)
  ];
  let ledgerSt = null;
  try {
    if (!fsImpl.existsSync(resolvedLedger)) {
      return { ...result, skippedReason: 'ledger_missing' };
    }
    ledgerSt = fsImpl.statSync(resolvedLedger);
    if (!ledgerSt.isFile() || ledgerSt.size <= 0) {
      return { ...result, skippedReason: 'ledger_invalid' };
    }
  } catch {
    return { ...result, skippedReason: 'ledger_stat_failed' };
  }

  for (const lockPath of lockCandidates) {
    try {
      if (fsImpl.existsSync(lockPath)) {
        const lockSt = fsImpl.statSync(lockPath);
        const lockAge = nowMs - (lockSt.mtimeMs || 0);
        let lockActive = lockAge < 60000;
        try {
          const meta = parseLockFileMetadata(fsImpl.readFileSync(lockPath, 'utf8'));
          if (meta && Number.isInteger(meta.pid) && meta.pid > 0) {
            const lockPidState = resolveTempPidState(meta.pid, options);
            if (lockPidState === 'alive') {
              lockActive = true;
            } else if (lockPidState === 'eperm') {
              lockActive = lockAge < 60000;
            } else {
              lockActive = lockAge < 15000;
            }
          }
        } catch { }
        if (lockActive) {
          return { ...result, skippedReason: 'lock_active' };
        }
      }
    } catch { }
  }

  const tmpPattern = /^\.pricing_ledger_v1\.json\.(\d+)\.\d+\.[0-9a-f]+\.tmp$/i;
  let names = [];
  try {
    names = fsImpl.readdirSync(dir);
  } catch {
    return { ...result, ok: false, skippedReason: 'readdir_failed' };
  }

  for (const name of names) {
    const m = tmpPattern.exec(name);
    if (!m) continue;
    const fullPath = path.join(dir, name);
    try {
      const lst = typeof fsImpl.lstatSync === 'function' ? fsImpl.lstatSync(fullPath) : fsImpl.statSync(fullPath);
      if (!lst.isFile() || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink())) {
        result.kept.push({ name, reason: 'not_regular_file' });
        continue;
      }
      if (!(lst.mtimeMs < ledgerSt.mtimeMs)) {
        result.kept.push({ name, reason: 'not_older_than_ledger', size: lst.size });
        continue;
      }
      const ageMs = nowMs - (lst.mtimeMs || 0);
      if (ageMs < minAgeMs) {
        result.kept.push({ name, reason: 'too_recent', size: lst.size });
        continue;
      }
      const tmpPid = Number(m[1]);
      if (Number.isInteger(tmpPid) && tmpPid === process.pid) {
        result.kept.push({ name, reason: 'current_process_pid', size: lst.size });
        continue;
      }
      const pidState = resolveTempPidState(tmpPid, options);
      if (pidState === 'alive') {
        result.kept.push({ name, reason: 'process_alive', pid: tmpPid, size: lst.size });
        continue;
      }
      if (pidState === 'eperm' && ageMs < epermMaxAgeMs) {
        result.kept.push({ name, reason: 'process_eperm_within_cap', pid: tmpPid, size: lst.size });
        continue;
      }
      fsImpl.unlinkSync(fullPath);
      result.removed.push({
        name,
        path: fullPath,
        size: lst.size,
        mtimeMs: Math.trunc(lst.mtimeMs),
        ...(pidState === 'eperm' ? { reason: 'eperm_hard_age_cap' } : {})
      });
      result.totalFreedBytes += lst.size;
    } catch (err) {
      result.kept.push({ name, reason: err?.code || 'unlink_failed' });
    }
  }
  return result;
}

function probeProcessAliveState(pid, killFn = process.kill) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return 'dead';
  if (num === process.pid) return 'alive';
  try {
    killFn(num, 0);
    return 'alive';
  } catch (err) {
    if (err && err.code === 'ESRCH') return 'dead';
    if (err && err.code === 'EPERM') return 'eperm';
    return 'alive';
  }
}

function resolveTempPidState(pid, options = {}) {
  if (typeof options.isProcessAlive === 'function') {
    try {
      const status = options.isProcessAlive(pid);
      if (status === 'eperm' || status === 'alive' || status === 'dead') return status;
      return status ? 'alive' : 'dead';
    } catch (err) {
      if (err && err.code === 'EPERM') return 'eperm';
      if (err && err.code === 'ESRCH') return 'dead';
      return 'alive';
    }
  }
  const killFn = typeof options.processKill === 'function' ? options.processKill : process.kill;
  return probeProcessAliveState(pid, killFn);
}

function isProcessAliveSafe(pid) {
  return probeProcessAliveState(pid) !== 'dead';
}

function cleanupStalePluginDataTempFiles(agDir, options = {}) {
  const fsImpl = options.fs || fs;
  const rawMinAge = parseStorageFiniteNum(options.minAgeMs);
  const minAgeMs = (rawMinAge !== null && rawMinAge >= 0) ? rawMinAge : 60000;
  const rawEpermMaxAge = parseStorageFiniteNum(
    options.epermMaxAgeMs !== undefined ? options.epermMaxAgeMs : options.hardMaxAgeMs
  );
  const epermMaxAgeMs = (rawEpermMaxAge !== null && rawEpermMaxAge >= 0)
    ? rawEpermMaxAge
    : DEFAULT_STALE_TMP_EPERM_HARD_MAX_AGE_MS;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const result = { ok: true, agDir: agDir ? path.resolve(agDir) : '', removed: [], kept: [], totalFreedBytes: 0 };
  if (!agDir || typeof agDir !== 'string') {
    return { ...result, ok: false, skippedReason: 'invalid_dir' };
  }

  const resolvedAgDir = path.resolve(agDir);
  result.agDir = resolvedAgDir;
  const rootTmpPattern = /^\.?(?:pricing_ledger_v1|transcript_scan_cache_v1|token_history_snapshot_cache_v1|db_speed_meta_cache_v1|token_usage_archive_v\d+|custom_plan_v1|session_status_v1)\.json\.(\d+)(?:\.[0-9a-f.]+)?\.tmp$/i;
  const partTmpPattern = /^\.?(?:acct_[0-9a-f]{16}|unattributed)\.json\.(\d+)(?:\.[0-9a-f.]+)?\.tmp$/i;

  const scanTargets = [
    { dir: resolvedAgDir, pattern: rootTmpPattern, scope: 'root' },
    { dir: path.join(resolvedAgDir, 'account_ledgers'), pattern: partTmpPattern, scope: 'account_ledgers' }
  ];

  for (const target of scanTargets) {
    let names = [];
    try {
      if (!fsImpl.existsSync(target.dir)) continue;
      names = fsImpl.readdirSync(target.dir);
    } catch {
      continue;
    }
    for (const name of names) {
      const m = target.pattern.exec(name);
      if (!m) continue;
      const fullPath = path.join(target.dir, name);
      try {
        const lst = typeof fsImpl.lstatSync === 'function' ? fsImpl.lstatSync(fullPath) : fsImpl.statSync(fullPath);
        if (!lst.isFile() || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink())) {
          result.kept.push({ scope: target.scope, name, reason: 'not_regular_file' });
          continue;
        }
        const ageMs = nowMs - (lst.mtimeMs || 0);
        if (ageMs < minAgeMs) {
          result.kept.push({ scope: target.scope, name, reason: 'too_recent', size: lst.size });
          continue;
        }
        const tmpPid = Number(m[1]);
        const pidState = resolveTempPidState(tmpPid, options);
        if (pidState === 'alive') {
          result.kept.push({ scope: target.scope, name, reason: 'process_alive', pid: tmpPid, size: lst.size });
          continue;
        }
        if (pidState === 'eperm' && ageMs < epermMaxAgeMs) {
          result.kept.push({ scope: target.scope, name, reason: 'process_eperm_within_cap', pid: tmpPid, size: lst.size });
          continue;
        }
        fsImpl.unlinkSync(fullPath);
        result.removed.push({
          scope: target.scope,
          name,
          path: fullPath,
          pid: tmpPid,
          size: lst.size,
          mtimeMs: Math.trunc(lst.mtimeMs || 0),
          ...(pidState === 'eperm' ? { reason: 'eperm_hard_age_cap' } : {})
        });
        result.totalFreedBytes += lst.size;
      } catch (err) {
        result.kept.push({ scope: target.scope, name, reason: err?.code || 'unlink_failed' });
      }
    }
  }
  return result;
}

function pruneStaleJsonTempFilesSync(dirPath, options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const fsImpl = opts.fs || fs;
  const rawMaxAge = parseStorageFiniteNum(opts.maxAgeMs);
  const maxAgeMs = (rawMaxAge !== null && rawMaxAge >= 0) ? rawMaxAge : DEFAULT_STALE_JSON_TMP_MAX_AGE_MS;
  const rawForceAge = parseStorageFiniteNum(opts.forceAgeMs);
  const forceAgeMs = (rawForceAge !== null && rawForceAge >= 0) ? rawForceAge : DEFAULT_STALE_JSON_TMP_FORCE_AGE_MS;
  const rawNow = parseStorageFiniteNum(opts.nowMs);
  const nowMs = (rawNow !== null && rawNow > 0) ? rawNow : Date.now();
  const isAliveFn = typeof opts.isProcessAlive === 'function' ? opts.isProcessAlive : isProcessAliveSafe;

  const summary = { scanned: 0, removed: 0, skipped: 0 };
  if (!dirPath || typeof dirPath !== 'string') {
    return summary;
  }

  const resolvedDir = path.resolve(dirPath);
  let names;
  try {
    names = fsImpl.readdirSync(resolvedDir);
  } catch {
    return summary;
  }
  if (!Array.isArray(names) || names.length === 0) {
    return summary;
  }

  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (typeof name !== 'string') continue;
    const match = SAFE_WRITE_JSON_TMP_PATTERN.exec(name);
    if (!match) continue;

    const baseName = match[1];
    const tmpPid = Number(match[2]);
    const tmpTs = Number(match[3]);
    if (
      !baseName
      || baseName === '.'
      || baseName === '..'
      || !baseName.trim()
      || !Number.isInteger(tmpPid)
      || tmpPid <= 0
      || !Number.isFinite(tmpTs)
      || tmpTs <= 0
    ) {
      continue;
    }

    summary.scanned += 1;
    const fullPath = path.join(resolvedDir, name);
    try {
      const lst = typeof fsImpl.lstatSync === 'function'
        ? fsImpl.lstatSync(fullPath)
        : fsImpl.statSync(fullPath);
      if (
        !lst
        || typeof lst.isFile !== 'function'
        || !lst.isFile()
        || (typeof lst.isSymbolicLink === 'function' && lst.isSymbolicLink())
      ) {
        summary.skipped += 1;
        continue;
      }

      const ageMs = nowMs - (Number(lst.mtimeMs) || 0);
      if (!Number.isFinite(ageMs) || ageMs < maxAgeMs) {
        summary.skipped += 1;
        continue;
      }

      const forceExpired = ageMs >= forceAgeMs;
      if (!forceExpired && isAliveFn(tmpPid)) {
        summary.skipped += 1;
        continue;
      }

      fsImpl.unlinkSync(fullPath);
      summary.removed += 1;
    } catch {
      summary.skipped += 1;
    }
  }

  return summary;
}

function readLedgerJsonStreamingSync(targetPath, options = {}) {
  const plainCalls = {};
  const meta = streamLedgerCallsSync(targetPath, (callKey, parsedEntry) => {
    if (callKey !== '__proto__' && callKey !== 'constructor' && callKey !== 'prototype') {
      plainCalls[callKey] = parsedEntry;
    }
  }, options);
  const result = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k === 'totalCalls' || k === 'skippedCorruptCalls' || k === 'hasCalls' || k === 'fileSize') continue;
    result[k] = v;
  }
  if (meta.hasCalls) {
    result.calls = plainCalls;
  }
  return result;
}

function writeMapJsonStreamingSync(targetPath, headerFields = {}, mapKey = 'calls', mapObj = {}, options = {}) {
  const fsImpl = options.fs || fs;
  if (!targetPath || typeof targetPath !== 'string') {
    return { ok: false, phase: 'argument', error: '目标文件路径无效', path: targetPath };
  }
  const resolved = path.resolve(targetPath);
  assertSafeWriteTarget(resolved, options);
  const dir = path.dirname(resolved);
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return { ok: false, phase: 'mkdir', ...(err?.code ? { code: err.code } : {}), error: err?.message || '创建父目录失败', path: resolved };
  }
  try {
    if (fsImpl.existsSync(resolved)) {
      const st = fsImpl.statSync(resolved);
      if (st.isDirectory()) {
        return { ok: false, phase: 'validate_target', code: 'EISDIR', error: '目标路径是一个目录，无法写入文件', path: resolved };
      }
    }
  } catch (err) {
    return { ok: false, phase: 'stat', ...(err?.code ? { code: err.code } : {}), error: err?.message || '检查目标路径失败', path: resolved };
  }

  const baseName = path.basename(resolved);
  const rand = crypto.randomBytes(4).toString('hex');
  const tmpPath = path.join(dir, `.${baseName}.${process.pid}.${Date.now()}.${rand}.tmp`);

  let fd = null;
  let bytesWritten = 0;
  const writeChunk = (str) => {
    const b = Buffer.from(str, 'utf8');
    fsImpl.writeSync(fd, b, 0, b.length);
    bytesWritten += b.length;
  };

  try {
    fd = fsImpl.openSync(tmpPath, 'w');
    const headParts = [];
    for (const k of Object.keys(headerFields || {})) {
      const v = headerFields[k];
      if (v === undefined) continue;
      headParts.push(`${JSON.stringify(k)}:${JSON.stringify(v)}`);
    }
    const prefix = headParts.length
      ? `{${headParts.join(',')},${JSON.stringify(mapKey)}:{\n`
      : `{${JSON.stringify(mapKey)}:{\n`;
    writeChunk(prefix);

    const BATCH_SIZE = 256;
    const batch = [];
    let firstEntry = true;
    const srcMap = mapObj && typeof mapObj === 'object' ? mapObj : {};
    for (const k in srcMap) {
      if (!Object.hasOwn(srcMap, k)) continue;
      const val = srcMap[k];
      if (val === undefined) continue;
      const serializedVal = JSON.stringify(val);
      if (serializedVal === undefined) continue;
      batch.push(`${firstEntry ? '' : ',\n'}${JSON.stringify(k)}:${serializedVal}`);
      firstEntry = false;
      if (batch.length >= BATCH_SIZE) {
        writeChunk(batch.join(''));
        batch.length = 0;
      }
    }
    if (batch.length) {
      writeChunk(batch.join(''));
      batch.length = 0;
    }
    writeChunk('\n}}\n');
    const tmpStat = fsImpl.fstatSync(fd);
    fsImpl.closeSync(fd);
    fd = null;
    if (tmpStat.size !== bytesWritten) {
      throw new Error(`临时文件字节数不匹配 (expected=${bytesWritten}, actual=${tmpStat.size})`);
    }
  } catch (err) {
    if (fd !== null) {
      try { fsImpl.closeSync(fd); } catch { }
      fd = null;
    }
    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'write_temp', ...(err?.code ? { code: err.code } : {}), error: err?.message || '流式写入临时文件失败', path: resolved };
  }

  try {
    const vfd = fsImpl.openSync(tmpPath, 'r');
    try {
      const st = fsImpl.fstatSync(vfd);
      if (st.size !== bytesWritten || st.size < 6) {
        throw new Error('临时文件大小校验失败');
      }
      const headLen = Math.min(256, st.size);
      const headBuf = Buffer.allocUnsafe(headLen);
      fsImpl.readSync(vfd, headBuf, 0, headLen, 0);
      const headStr = headBuf.toString('utf8');
      if (!headStr.startsWith('{') || !headStr.includes(JSON.stringify(mapKey))) {
        throw new Error('临时文件头部结构校验失败');
      }
      const tailLen = Math.min(16, st.size);
      const tailBuf = Buffer.allocUnsafe(tailLen);
      fsImpl.readSync(vfd, tailBuf, 0, tailLen, st.size - tailLen);
      if (!tailBuf.toString('utf8').trimEnd().endsWith('}}')) {
        throw new Error('临时文件尾部结构校验失败');
      }
    } finally {
      try { fsImpl.closeSync(vfd); } catch { }
    }
  } catch (err) {
    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'pre_verify', ...(err?.code ? { code: err.code } : {}), error: err?.message || '流式临时文件校验失败', path: resolved };
  }

  try {
    renameFileWithTransientRetrySync(fsImpl, tmpPath, resolved, options);
  } catch (renameErr) {
    unlinkTempWithDeferredRetry(fsImpl, tmpPath);
    return { ok: false, phase: 'rename', ...(renameErr?.code ? { code: renameErr.code } : {}), error: renameErr?.message || '重命名替换目标文件失败', path: resolved };
  }

  try {
    const finalStat = fsImpl.statSync(resolved);
    if (!finalStat.isFile() || finalStat.size !== bytesWritten) {
      throw new Error(`替换后文件大小不匹配 (expected=${bytesWritten}, actual=${finalStat.size})`);
    }
  } catch (postErr) {
    return { ok: false, phase: 'post_verify', ...(postErr?.code ? { code: postErr.code } : {}), error: postErr?.message || '替换后校验失败', path: resolved };
  }

  return { ok: true, path: resolved, bytesWritten };
}

const PERSONAL_RULE_HEADER = '---\ntrigger: always_on\ndescription: Personal reply preferences from Antigravity settings\n---\n';

function personalInstructions(request, home = require('os').homedir()) {
  const file = path.join(home, '.gemini', 'config', 'rules', 'context-viewer-reply-preferences.md');
  function read() {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 24000) throw new Error('conflict');
      const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      if (!raw.startsWith(PERSONAL_RULE_HEADER)) throw new Error('conflict');
      return { text: raw.slice(PERSONAL_RULE_HEADER.length), exists: true };
    } catch (error) {
      if (error.code === 'ENOENT') return { text: '', exists: false };
      throw error;
    }
  }
  try {
    if (request?.action === 'read') return { ok: true, text: read().text };
    if (request?.action !== 'save' || typeof request.text !== 'string' || typeof request.previous !== 'string') {
      return { ok: false, code: 'invalid' };
    }
    const text = request.text.trim() ? request.text.replace(/\r\n/g, '\n') : '';
    const raw = PERSONAL_RULE_HEADER + text;
    if (Buffer.byteLength(raw, 'utf8') > 24000) return { ok: false, code: 'size' };
    return withFileLockSync(file, () => {
      const current = read();
      if (current.text !== request.previous) {
        if (current.text === text) return { ok: true, text };
        return { ok: false, code: 'conflict' };
      }
      if (!text && current.exists) fs.unlinkSync(file);
      if (text && text !== current.text) {
        const temp = file + '.' + crypto.randomUUID() + '.tmp';
        try {
          fs.writeFileSync(temp, raw, { flag: 'wx', mode: 0o600 });
          renameFileWithTransientRetrySync(fs, temp, file);
        } finally {
          fs.rmSync(temp, { force: true });
        }
      }
      return { ok: true, text };
    });
  } catch (error) {
    return { ok: false, code: error.message === 'conflict' ? 'conflict' : 'io' };
  }
}

async function getConnectorNames(home = require('os').homedir()) {
  const file = path.join(home, '.gemini', 'config', 'mcp_config.json');
  try {
    const raw = await fs.promises.readFile(file, 'utf8');
    const trimmed = raw.replace(/^\uFEFF/, '').trim();
    if (!trimmed) return { ok: true, connectors: [] };
    const data = JSON.parse(trimmed);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false };
    const servers = data.mcpServers !== undefined ? data.mcpServers : {};
    if (servers === null || typeof servers !== 'object' || Array.isArray(servers)) return { ok: false };
    return { ok: true, connectors: Object.keys(servers) };
  } catch (error) {
    return error.code === 'ENOENT' ? { ok: true, connectors: [] } : { ok: false };
  }
}

const PROJECT_MEMORY_HEADER = '---\ntrigger: always_on\ndescription: AGY project memory\n---\n<!-- agy-project-memory:v1 ';
const AGENT_NOTE_MAX_BYTES = 32 * 1024;
const AGENT_NOTE_PREFIX = 'agent-file/';
const AGENT_MEMORY_GUIDE = [
  'Project auto memory is enabled. Use file tools to read relevant Markdown notes in the project memory directory when starting work.',
  'As you work, save durable corrections, verified project facts, team preferences and the reasons behind decisions there, without waiting to be asked. Skip temporary tasks, credentials and information already saved.',
  'Write in the conversation language. Use one YYYY-MM-DD-topic.md per learning, with a descriptive heading, what was learned, why it matters and when to apply it. Update an existing topic when appropriate.',
  'Before accessing notes, confirm the active agy-project-memory.md rule still exists in this project. If it is gone, stop reading and writing memory. Respect a request to pause or forget. Never edit project instructions or this managed rule to store a note.'
].join('\n');

function isAgentNoteName(name) {
  return typeof name === 'string'
    && name.length > 0
    && name.length <= 180
    && !name.startsWith('.')
    && !name.includes('..')
    && !name.includes('/')
    && !name.includes('\\')
    && path.basename(name) === name
    && /^[\p{L}\p{N} _.-]+\.md$/iu.test(name);
}

function readAgentMemoryNote(folder, name) {
  if (!isAgentNoteName(name)) return null;
  const resolvedFolder = path.resolve(folder);
  const file = path.resolve(resolvedFolder, name);
  if (!file.startsWith(resolvedFolder + path.sep)) return null;
  const entry = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!entry?.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 || entry.size > AGENT_NOTE_MAX_BYTES) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const stat = fs.fstatSync(fd);
    if (stat.dev !== entry.dev || stat.ino !== entry.ino || !stat.isFile() || stat.nlink !== 1 || stat.size > AGENT_NOTE_MAX_BYTES) return null;
    const text = fs.readFileSync(fd, 'utf8');
    const title = text.match(/^#\s+(.+?)\s*$/m)?.[1] || name.slice(0, -3);
    const day = /^(\d{4}-\d{2}-\d{2})(?:[-_ ]|$)/.exec(name.slice(0, -3))?.[1];
    return { id: AGENT_NOTE_PREFIX + name, source: 'agent', title, text, path: file, day, at: stat.birthtimeMs || stat.mtimeMs, updatedAt: stat.mtimeMs };
  } finally { fs.closeSync(fd); }
}
const PROJECT_MEMORY_SENSITIVE_PATTERN = /(?:api.?key|password|secret|bearer\s|token\s*[:=]|private_key\s*[:=]|authorization\s*[:=]\s*(?:basic|bearer)\b|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|密码|密钥|私钥|https?:\/\/\S+\?|\b(?:sk-(?:ant-)?[a-z0-9_-]{16,}|gh[po]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[a-z0-9-]{10,})\b)/i;

function isSensitiveProjectMemoryText(text) {
  return typeof text === 'string' && PROJECT_MEMORY_SENSITIVE_PATTERN.test(text);
}

function computeProjectMemoryNoteId(text) {
  return crypto.createHash('sha256').update(String(text).normalize('NFC')).digest('hex').slice(0, 24);
}

function projectMemoryCandidates(input) {
  const preference=/^(?:请(?:帮我)?记住|记住|以后|今后|在这个项目|这个项目(?:里|中|默认)|本项目|项目约定|我的偏好|remember\b|for this project\b|in this project\b|we (?:always|prefer|decided)\b|i prefer\b|always use\b)/i;
  const listHeader=/^(?:(?:请(?:帮我)?)?记住|(?:以下(?:是|为))?.*(?:长期约定|项目约定|长期偏好)|(?:please )?remember\b|(?:long.term|project) (?:conventions|preferences|rules)\b).*[:：]$/i;
  const temporary=/(?:不要记住|不要保存|仅限本轮|只(?:在|限)本次|仅供本次|本轮临时|do not (?:remember|save)|this (?:turn|demo) only)/i;
  const result=[];
  let inCode=false, inList=false;
  for (const raw of input.split(/\r?\n/)) {
    const line=raw.trim();
    if (/^(?:~~~|\x60\x60\x60)/.test(line)) {inCode=!inCode;inList=false;continue;}
    if (inCode || !line) continue;
    const item=/^(?:[-*+]|\d{1,3}[.)、])\s*(\S.*)$/.exec(line);
    if (!item) {
      inList=listHeader.test(line) && !temporary.test(line) && !isSensitiveProjectMemoryText(line);
      if(inList)continue;
    }
    const value=(item?item[1]:line).replace(/([。！？.!?])\s*(?:只(?:需)?回复|请(?:只|简单)回复|不要调用工具|just (?:reply|respond)|reply only).*$/iu,'$1').trim();
    if ((item && inList || preference.test(value)) && value.length>=5 && value.length<=420 && !isSensitiveProjectMemoryText(value) && !temporary.test(value))result.push(value);
  }
  return result;
}
function normalizeProjectMemoryNoteText(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

function manageProjectMemory(root, request) {
  const legacyPrompt = '\n# Project memory\nUse these preferences from earlier local chats only when relevant to the current project. Current user instructions take precedence.\n\n';
  const oldPrompt = legacyPrompt.trimEnd() + '\nThis file is generated by Antigravity Context Viewer. The app saves notes from user messages. Do not edit this file or create another memory file.\n\n';
  const rulePrompt = legacyPrompt.trimEnd() + '\n' + AGENT_MEMORY_GUIDE + '\nProject memory directory (relative to this workspace): .agents/project-memory/\n\n';
  try {
    if (!root || !path.isAbsolute(root)) return { ok: false, code: 'no-project' };
    const workspace = fs.realpathSync(root);
    if (workspace === path.parse(workspace).root || /^[\\/]{2}/.test(workspace)) return { ok:false, code:'no-project' };
    const dir = path.join(workspace, '.agents');
    const rules = path.join(dir, 'rules');
    const active = path.join(rules, 'agy-project-memory.md');
    const parked = path.join(dir, 'agy-project-memory.paused');
    const agentFolder = path.join(dir, 'project-memory');
    const checked = (file, directory) => {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && (stat.isSymbolicLink() || !(directory ? stat.isDirectory() : stat.isFile()) || (!directory && stat.nlink !== 1))) {
        throw Error('conflict');
      }
      return Boolean(stat);
    };
    checked(dir, true);
    checked(rules, true);
    function load() {
      const enabled = checked(active, false);
      const paused = checked(parked, false);
      if (enabled && paused) throw Error('conflict');
      const file = enabled ? active : parked;
      if (!enabled && !paused) return { enabled, data: { since: 0, notes: [], removed: [] }, tail: '' };
      if (fs.statSync(file).size > 192 * 1024) throw Error('conflict');
      const raw = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      if (!raw.startsWith(PROJECT_MEMORY_HEADER)) throw Error('conflict');
      const end = raw.indexOf(' -->\n', PROJECT_MEMORY_HEADER.length);
      if (end < 0) throw Error('conflict');
      const data = JSON.parse(raw.slice(PROJECT_MEMORY_HEADER.length, end));
      if (!data || typeof data !== 'object' || !Array.isArray(data.notes) || !Array.isArray(data.removed)) throw Error('conflict');
      let tail = '';
      if (data.format === 2 || data.format === 3) {
        const body = raw.slice(end + ' -->\n'.length);
        const prefix = [rulePrompt, oldPrompt, legacyPrompt].find(candidate => body.startsWith(candidate));
        if (!prefix) throw Error('conflict');
        let offset = prefix.length;
        data.notes = data.notes.map(note => {
          if (!note || typeof note.id !== 'string' || !note.id || !Number.isInteger(note.size) || note.size < 1 || note.size > 600 || body.slice(offset, offset + 2) !== '- ') throw Error('conflict');
          const start = offset + 2;
          offset = start + note.size + 1;
          if (offset > body.length || body[offset - 1] !== '\n') throw Error('conflict');
          const text = body.slice(start, offset - 1);
          if (text.includes('\n')) throw Error('conflict');
          const prevIds = Array.isArray(note.prevIds) ? note.prevIds.filter(x => typeof x === 'string' && x) : [];
          return prevIds.length ? { id: note.id, at: note.at, text, prevIds } : { id: note.id, at: note.at, text };
        });
        if (offset !== body.length) {
          const remaining = body.slice(offset);
          if (request.action === 'capture') {
            const turns = Array.isArray(request.turns) ? request.turns : [];
            const allowed = new Set(turns.flatMap(t =>
              t && t.at >= data.since && typeof t.text === 'string' ? projectMemoryCandidates(t.text) : []));
            const lines = remaining.trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            const items = lines.filter(line => !/^#{1,6}\s/.test(line));
            if (!items.length || !items.every(line => /^[-*]\s+/.test(line) && allowed.has(line.replace(/^[-*]\s+/, '')))) throw Error('conflict');
          } else {
            tail = remaining;
          }
        }
      }
      return { enabled, data, tail };
    }
    function result(state) {
      const notes = state.enabled
        ? state.data.notes.map(note => ({ id: note.id, at: note.at, text: note.text, source: 'chat', path: active }))
        : [];
      if (state.enabled && checked(agentFolder, true)) {
        for (const name of fs.readdirSync(agentFolder)) {
          const note = readAgentMemoryNote(agentFolder, name);
          if (note) notes.push(note);
        }
      }
      return { ok: true, project: path.basename(workspace), workspacePath:workspace, enabled: state.enabled, notes };
    }
    function write(file, data, tail = '') {
      checked(dir, true);
      checked(rules, true);
      checked(file, false);
      const index = {
        format: 3,
        since: data.since,
        removed: data.removed,
        notes: data.notes.map(n => ({
          id: n.id,
          at: n.at,
          size: n.text.length,
          ...(Array.isArray(n.prevIds) && n.prevIds.length ? { prevIds: n.prevIds } : {})
        }))
      };
      const meta = JSON.stringify(index).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
      const unmanagedTail = typeof tail === 'string' && tail.length > 0 ? tail : '';
      const content = PROJECT_MEMORY_HEADER + meta + ' -->\n' + rulePrompt + data.notes.map(n => '- ' + n.text + '\n').join('') + unmanagedTail;
      const temp = path.join(dir, '.agy-memory-' + crypto.randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
        renameFileWithTransientRetrySync(fs, temp, file);
      } finally { fs.rmSync(temp, { force: true }); }
    }
    const hasActiveFile = checked(active, false);
    const hasParkedFile = checked(parked, false);
    if (!hasActiveFile && !hasParkedFile) {
      if (request.action === 'read' || (request.action === 'toggle' && request.enabled === false)) {
        return { ok: true, project: path.basename(workspace), workspacePath: workspace, enabled: false, notes: [] };
      }
      if (request.action === 'capture') return { ok: true };
      if (!(request.action === 'toggle' && request.enabled === true)) return { ok: false, code: 'invalid' };
    }
    if (request.action === 'read') {
      const state = load();
      if (!state.enabled || state.data.format === 3) return result(state);
    }
    if (request.action === 'capture' && !hasActiveFile) return { ok: true };
    return withFileLockSync(path.join(dir, 'agy-project-memory'), () => {
      const state = load();
      const { data } = state;
      if (state.enabled && data.format !== 3) {
        checked(agentFolder, true);
        fs.mkdirSync(agentFolder, { recursive:true });
        write(active, data, state.tail);
      }
      if (request.action === 'read') return result(state);
      if (request.action === 'toggle' && typeof request.enabled === 'boolean') {
        if (state.enabled !== request.enabled) {
          if (request.enabled) {
            fs.mkdirSync(rules, { recursive: true });
            checked(agentFolder, true);
            fs.mkdirSync(agentFolder, { recursive:true });
            data.since = Date.now();
            write(parked, data, state.tail);
            renameFileWithTransientRetrySync(fs, parked, active);
          } else renameFileWithTransientRetrySync(fs, active, parked);
          state.enabled = request.enabled;
        }
      } else if (request.action === 'capture') {
        if (!state.enabled) return { ok: true };
        let changed = false;
        for (const turn of request.turns) {
          if (!(turn.at >= data.since) || typeof turn.text !== 'string') continue;
          for (const rawCandidate of projectMemoryCandidates(turn.text)) {
            const text = normalizeProjectMemoryNoteText(rawCandidate);
            if (!text || text.length > 600 || isSensitiveProjectMemoryText(text)) continue;
            const id = computeProjectMemoryNoteId(text);
            if (data.removed.includes(id) || data.notes.some(n => n.id === id) || data.notes.length >= 30) continue;
            data.notes.push({ id, text, at: turn.at });
            changed = true;
          }
        }
        if (changed) write(active, data, state.tail);
        if (request.quiet) return {ok:true};
      } else if (state.enabled && request.action === 'add') {
        const text = normalizeProjectMemoryNoteText(request.text);
        if (!text || text.length > 600 || isSensitiveProjectMemoryText(text)) return { ok: false, code: 'invalid' };
        const id = computeProjectMemoryNoteId(text);
        if (!data.notes.some(n => n.id === id)) {
          if (data.notes.length >= 30) return { ok: false, code: 'invalid' };
          data.removed = data.removed.filter(removedId => removedId !== id);
          const at = Number.isFinite(Number(request.at)) && Number(request.at) > 0
            ? Math.trunc(Number(request.at))
            : Date.now();
          data.notes.push({ id, text, at });
          write(active, data, state.tail);
        }
      } else if (state.enabled && ['edit', 'delete'].includes(request.action)) {
        if (typeof request.id === 'string' && request.id.startsWith(AGENT_NOTE_PREFIX)) {
          if (!checked(agentFolder, true)) return {ok:false, code:'conflict'};
          const note = readAgentMemoryNote(agentFolder, request.id.slice(AGENT_NOTE_PREFIX.length));
          if (!note || note.text !== request.previous) return {ok:false, code:'conflict'};
          if (request.action === 'delete') fs.unlinkSync(note.path);
          else {
            if (typeof request.text !== 'string' || !request.text.trim() || Buffer.byteLength(request.text) > AGENT_NOTE_MAX_BYTES || isSensitiveProjectMemoryText(request.text)) return {ok:false, code:'invalid'};
            const temp = path.join(agentFolder, '.' + crypto.randomUUID() + '.tmp');
            try {
              fs.writeFileSync(temp, request.text, {flag:'wx', mode:0o600});
              renameFileWithTransientRetrySync(fs, temp, note.path);
            } finally { fs.rmSync(temp,{force:true}); }
          }
          return result(state);
        }
        let index = data.notes.findIndex(n => n.id === request.id);
        if (index < 0 && typeof request.id === 'string' && request.id) {
          const aliasMatches = [];
          for (let i = 0; i < data.notes.length; i++) {
            const item = data.notes[i];
            if (Array.isArray(item.prevIds) && item.prevIds.includes(request.id) && item.text === request.previous) {
              aliasMatches.push(i);
            }
          }
          if (aliasMatches.length === 1) index = aliasMatches[0];
        }
        if (index < 0 || data.notes[index].text !== request.previous) return { ok: false, code: 'conflict' };
        if (request.action === 'delete') {
          const target = data.notes[index];
          const idsToRemove = [target.id, ...(Array.isArray(target.prevIds) ? target.prevIds : [])];
          if (typeof request.id === 'string' && request.id && !idsToRemove.includes(request.id)) {
            idsToRemove.push(request.id);
          }
          const nextRemoved = data.removed.slice();
          for (const rid of idsToRemove) {
            if (rid && !nextRemoved.includes(rid)) nextRemoved.push(rid);
          }
          data.removed = nextRemoved.slice(-512);
          data.notes.splice(index, 1);
        } else {
          const normalizedText = normalizeProjectMemoryNoteText(request.text);
          if (!normalizedText || normalizedText.length > 600 || isSensitiveProjectMemoryText(normalizedText)) return { ok: false, code: 'invalid' };
          const oldNote = data.notes[index];
          const oldId = oldNote.id;
          const nextId = computeProjectMemoryNoteId(normalizedText);
          if (data.notes.some((n, i) => i !== index && n.id === nextId)) return { ok: false, code: 'conflict' };
          if (nextId !== oldId) {
            const prevSet = new Set(Array.isArray(oldNote.prevIds) ? oldNote.prevIds : []);
            prevSet.add(oldId);
            prevSet.delete(nextId);
            oldNote.prevIds = Array.from(prevSet).slice(-8);
            if (!data.removed.includes(oldId)) {
              data.removed = [...data.removed.slice(-511), oldId];
            }
          }
          data.removed = data.removed.filter(removedId => removedId !== nextId);
          oldNote.id = nextId;
          oldNote.text = normalizedText;
        }
        write(active, data, state.tail);
      } else return { ok: false, code: 'invalid' };
      return result(state);
    });
  } catch (error) { return { ok: false, code: error.message === 'conflict' ? 'conflict' : 'io' }; }
}

let cachedStorageNodeDatabaseSync;
function getStorageDatabaseSync() {
  if (cachedStorageNodeDatabaseSync !== undefined) return cachedStorageNodeDatabaseSync;
  try {
    const sqlite = require('node:sqlite');
    cachedStorageNodeDatabaseSync = sqlite && typeof sqlite.DatabaseSync === 'function' ? sqlite.DatabaseSync : null;
  } catch {
    cachedStorageNodeDatabaseSync = null;
  }
  return cachedStorageNodeDatabaseSync;
}

function getPricingLedgerSqlitePath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  return path.resolve(targetPath).replace(/\.json$/i, '') + '.sqlite';
}

function getPricingLedgerColdArchivePath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  return path.resolve(targetPath).replace(/\.json$/i, '') + '.cold-archive.sqlite';
}

const DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000;
const DEFAULT_SQLITE_BUSY_MAX_ATTEMPTS = 5;

function isSqliteBusyError(err) {
  if (!err) return false;
  const errcodeNum = Number(err.errcode);
  const baseErrcode = Number.isInteger(errcodeNum) && errcodeNum > 0 ? (errcodeNum & 0xff) : 0;
  if (baseErrcode === 5 || baseErrcode === 6) return true;
  const code = String(err.code || err.errcode || '').toUpperCase();
  const errstr = String(err.errstr || '').toLowerCase();
  const msg = String(err.message || '').toLowerCase();
  return code === 'SQLITE_BUSY'
    || code === 'SQLITE_LOCKED'
    || code.startsWith('SQLITE_BUSY_')
    || code.startsWith('SQLITE_LOCKED_')
    || errstr.includes('database is locked')
    || errstr.includes('database table is locked')
    || errstr.includes('database schema is locked')
    || msg.includes('database is locked')
    || msg.includes('database table is locked')
    || msg.includes('database schema is locked')
    || msg.includes('sqlite_busy')
    || msg.includes('sqlite_locked');
}

function runWithSqliteBusyRetry(fn, maxAttempts = DEFAULT_SQLITE_BUSY_MAX_ATTEMPTS, baseDelayMs = 20) {
  const attemptsLimit = Number.isInteger(maxAttempts) && maxAttempts >= 1 ? maxAttempts : DEFAULT_SQLITE_BUSY_MAX_ATTEMPTS;
  const delayBase = Number.isFinite(baseDelayMs) && baseDelayMs >= 0 ? baseDelayMs : 20;
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return fn();
    } catch (err) {
      if (!isSqliteBusyError(err) || attempt >= attemptsLimit) throw err;
      const waitMs = Math.min(200, delayBase * Math.pow(2, attempt - 1));
      if (waitMs > 0) sleepSyncMs(waitMs);
    }
  }
}

const SQLITE_CALL_OPTION_KEYS = [
  'DatabaseSync',
  'db',
  'stateDir',
  'agDir',
  'ledgerJsonPath',
  'sqlitePath',
  'busyRetries',
  'maxBusyAttempts',
  'busyTimeoutMs',
  'busyRetryBaseDelayMs',
  'busyRetryDelayMs',
  'readOnly'
];

function resolveSqliteCallOptions(primaryOptions, fallbackContainer = null) {
  const hasPrimary = Boolean(primaryOptions && typeof primaryOptions === 'object');
  const hasFallback = Boolean(fallbackContainer && typeof fallbackContainer === 'object');
  if (!hasPrimary && !hasFallback) return {};
  if (hasPrimary && !hasFallback) return primaryOptions;
  const merged = hasPrimary ? { ...primaryOptions } : {};
  for (let i = 0; i < SQLITE_CALL_OPTION_KEYS.length; i++) {
    const key = SQLITE_CALL_OPTION_KEYS[i];
    if (merged[key] === undefined && Object.hasOwn(fallbackContainer, key)) {
      merged[key] = fallbackContainer[key];
    }
  }
  return merged;
}

function extractInjectedSqliteDbHandle(options) {
  if (!options || typeof options !== 'object') return null;
  const candidate = options.db;
  if (
    candidate
    && typeof candidate === 'object'
    && typeof candidate.prepare === 'function'
    && typeof candidate.exec === 'function'
  ) {
    return candidate;
  }
  return null;
}

function resolveLedgerJsonPathWithOptions(ledgerJsonPath, options) {
  const opts = options && typeof options === 'object' ? options : null;
  const stateDir = opts && typeof opts.stateDir === 'string' && opts.stateDir.trim()
    ? path.resolve(opts.stateDir.trim())
    : '';
  const agDir = opts && typeof opts.agDir === 'string' && opts.agDir.trim()
    ? path.resolve(opts.agDir.trim())
    : '';
  const baseDir = stateDir || agDir;

  if (typeof ledgerJsonPath === 'string' && ledgerJsonPath.trim()) {
    const trimmed = ledgerJsonPath.trim();
    if (!path.isAbsolute(trimmed) && baseDir) {
      return path.resolve(baseDir, trimmed);
    }
    return path.resolve(trimmed);
  }
  if (opts && typeof opts.ledgerJsonPath === 'string' && opts.ledgerJsonPath.trim()) {
    const trimmed = opts.ledgerJsonPath.trim();
    if (!path.isAbsolute(trimmed) && baseDir) {
      return path.resolve(baseDir, trimmed);
    }
    return path.resolve(trimmed);
  }
  if (baseDir) {
    return path.resolve(baseDir, 'pricing_ledger_v1.json');
  }
  return '';
}

function resolveSqliteTargetPathWithOptions(ledgerJsonPath, options) {
  const resolvedJsonPath = resolveLedgerJsonPathWithOptions(ledgerJsonPath, options);
  if (resolvedJsonPath) {
    return {
      resolvedJsonPath,
      sqlitePath: getPricingLedgerSqlitePath(resolvedJsonPath)
    };
  }
  const opts = options && typeof options === 'object' ? options : null;
  if (opts && typeof opts.sqlitePath === 'string' && opts.sqlitePath.trim()) {
    return {
      resolvedJsonPath: '',
      sqlitePath: path.resolve(opts.sqlitePath.trim())
    };
  }
  return {
    resolvedJsonPath: '',
    sqlitePath: ''
  };
}

function resolveSqliteDatabaseSync(options) {
  if (options && typeof options === 'object') {
    if (options.DatabaseSync === null || options.DatabaseSync === false) {
      return null;
    }
    if (typeof options.DatabaseSync === 'function') {
      return options.DatabaseSync;
    }
    if (options.db === null || options.db === false) {
      return null;
    }
    if (typeof options.db === 'function') {
      return options.db;
    }
    const injectedDb = extractInjectedSqliteDbHandle(options);
    if (injectedDb) {
      return function InjectedDatabaseSyncAdapter() {
        return injectedDb;
      };
    }
  }
  return getStorageDatabaseSync();
}

function resolveSqliteBusyTimeoutMs(options) {
  const parsed = options && typeof options === 'object' ? parseStorageFiniteNum(options.busyTimeoutMs) : null;
  return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : DEFAULT_SQLITE_BUSY_TIMEOUT_MS;
}

function resolveSqliteBusyMaxAttempts(options) {
  if (options && typeof options === 'object') {
    const parsedMax = parseStorageFiniteNum(options.maxBusyAttempts);
    if (parsedMax !== null && parsedMax >= 1) {
      return Math.trunc(parsedMax);
    }
    const parsedRetries = parseStorageFiniteNum(options.busyRetries);
    if (parsedRetries !== null && parsedRetries >= 0) {
      return Math.trunc(parsedRetries) + 1;
    }
  }
  return DEFAULT_SQLITE_BUSY_MAX_ATTEMPTS;
}

function resolveSqliteBusyBaseDelayMs(options) {
  if (options && typeof options === 'object') {
    const rawDelay = options.busyRetryBaseDelayMs !== undefined
      ? options.busyRetryBaseDelayMs
      : options.busyRetryDelayMs;
    const parsed = parseStorageFiniteNum(rawDelay);
    if (parsed !== null && parsed >= 0) {
      return parsed;
    }
  }
  return 20;
}

function withSqliteBusyRetrySync(fn, options = {}) {
  return runWithSqliteBusyRetry(
    fn,
    resolveSqliteBusyMaxAttempts(options),
    resolveSqliteBusyBaseDelayMs(options)
  );
}

function execSqliteReadOnlyPragmas(db, busyTimeoutMs) {
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
  db.exec('PRAGMA query_only = ON;');
}

function closeSqliteIteratorSafe(iter) {
  if (iter && typeof iter.return === 'function') {
    try { iter.return(); } catch { }
  }
}

function finishSqliteReadTransactionSafe(db, inTransaction, shouldCommit) {
  if (!inTransaction || !db) return;
  try {
    db.exec(shouldCommit ? 'COMMIT' : 'ROLLBACK');
  } catch {
    if (shouldCommit) {
      try { db.exec('ROLLBACK'); } catch { }
    }
  }
}

const CALL_REPORT_FLAGS = Object.freeze({
  IS_SUBAGENT: 1 << 0,
  IS_EXCLUDED_PROBE_OR_SYNTHETIC: 1 << 1,
  IS_UNATTRIBUTED_CONFIDENCE: 1 << 2,
  IS_EXTERNAL_MODEL: 1 << 3,
  IS_IDE_SOURCE: 1 << 4,
  NEEDS_PAYLOAD_TOKEN_NORM: 1 << 5
});

const CALLS_INSERT_SQL =
  'INSERT OR REPLACE INTO calls (call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload, input_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd, allow_stored_cost, is_in_flight, fast_eligible, pricing_date, cache_write_tokens, is_priced, is_unattributed, has_speed_metrics, duration_ms, report_flags) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

const CALL_PAYLOAD_COMPACT_BITS = Object.freeze({
  callId: 1 << 0,
  responseId: 1 << 1,
  cascadeId: 1 << 2,
  stepIndex: 1 << 3,
  source: 1 << 4,
  accountScopeKey: 1 << 5,
  date: 1 << 6,
  timestamp: 1 << 7,
  modelExactId: 1 << 8,
  model: 1 << 9,
  cacheReadTokens: 1 << 10,
  cacheTokens: 1 << 11,
  cacheCreationInputTokens: 1 << 12,
  costUSD: 1 << 13,
  costUsd: 1 << 14,
  isPriced: 1 << 15,
  cacheSavingsUSD: 1 << 16
});

const CALLS_HYDRATE_COL_LIST = Object.freeze([
  'call_key',
  'response_id',
  'cascade_id_lower',
  'step_index',
  'source',
  'account_scope_key',
  'date',
  'timestamp',
  'model_exact_id',
  'cache_read_tokens',
  'cost_usd',
  'cache_saved_usd',
  'cache_write_tokens',
  'is_priced',
  'payload'
]);

const CALLS_HYDRATE_SELECT_COLS = CALLS_HYDRATE_COL_LIST.join(', ');

const _dbCallsColumnsCache = new WeakMap();

function getCallsHydrateSelectColsForDb(db, alias = '') {
  const prefix = alias ? `${alias}.` : '';
  if (!db || typeof db.prepare !== 'function') {
    return prefix ? CALLS_HYDRATE_COL_LIST.map((col) => `${prefix}${col}`).join(', ') : CALLS_HYDRATE_SELECT_COLS;
  }
  let colSet = _dbCallsColumnsCache.get(db);
  if (!colSet) {
    try {
      const info = db.prepare('PRAGMA table_info(calls)').all();
      colSet = new Set(Array.isArray(info) ? info.map((r) => String(r?.name || '')) : []);
    } catch {
      colSet = new Set(CALLS_HYDRATE_COL_LIST);
    }
    _dbCallsColumnsCache.set(db, colSet);
  }
  const parts = [];
  for (let i = 0; i < CALLS_HYDRATE_COL_LIST.length; i += 1) {
    const col = CALLS_HYDRATE_COL_LIST[i];
    if (colSet.has(col)) parts.push(`${prefix}${col}`);
  }
  return parts.length > 0 ? parts.join(', ') : `${prefix}call_key, ${prefix}payload`;
}

function compactCallPayloadForSqlite(callObj, cols) {
  const c = (callObj && typeof callObj === 'object' && !Array.isArray(callObj)) ? callObj : {};
  if (!cols || typeof cols !== 'object') return JSON.stringify(c);
  let mask = 0;
  const B = CALL_PAYLOAD_COMPACT_BITS;
  const omitKeys = new Set();

  if (Object.hasOwn(c, 'callId') && typeof c.callId === 'string' && c.callId === cols.callKey) {
    mask |= B.callId; omitKeys.add('callId');
  }
  if (Object.hasOwn(c, 'responseId') && typeof c.responseId === 'string' && cols.responseId && c.responseId === cols.responseId) {
    mask |= B.responseId; omitKeys.add('responseId');
  }
  if (Object.hasOwn(c, 'cascadeId') && typeof c.cascadeId === 'string' && cols.cascadeIdLower && c.cascadeId === cols.cascadeIdLower) {
    mask |= B.cascadeId; omitKeys.add('cascadeId');
  }
  if (Object.hasOwn(c, 'stepIndex') && typeof c.stepIndex === 'number' && cols.stepIndex !== null && c.stepIndex === cols.stepIndex) {
    mask |= B.stepIndex; omitKeys.add('stepIndex');
  }
  if (Object.hasOwn(c, 'source') && typeof c.source === 'string' && cols.source && c.source === cols.source) {
    mask |= B.source; omitKeys.add('source');
  }
  if (Object.hasOwn(c, 'accountScopeKey') && typeof c.accountScopeKey === 'string' && cols.accountScopeKey && c.accountScopeKey === cols.accountScopeKey) {
    mask |= B.accountScopeKey; omitKeys.add('accountScopeKey');
  }
  if (Object.hasOwn(c, 'timestamp') && typeof c.timestamp === 'number' && Number.isFinite(cols.ts) && c.timestamp === cols.ts) {
    mask |= B.timestamp; omitKeys.add('timestamp');
  }
  if (Object.hasOwn(c, 'modelExactId') && typeof c.modelExactId === 'string' && cols.modelExactId && c.modelExactId === cols.modelExactId) {
    mask |= B.modelExactId; omitKeys.add('modelExactId');
  }
  if (Object.hasOwn(c, 'cacheTokens') && typeof c.cacheTokens === 'number' && c.cacheTokens === cols.cr) {
    mask |= B.cacheTokens; omitKeys.add('cacheTokens');
  }
  if (Object.hasOwn(c, 'cacheCreationInputTokens') && typeof c.cacheCreationInputTokens === 'number' && c.cacheCreationInputTokens === cols.cacheWriteTokens) {
    mask |= B.cacheCreationInputTokens; omitKeys.add('cacheCreationInputTokens');
  }
  if (Object.hasOwn(c, 'costUsd') && typeof c.costUsd === 'number' && c.costUsd === cols.storedCostUsd) {
    mask |= B.costUsd; omitKeys.add('costUsd');
  }
  if (Object.hasOwn(c, 'isPriced') && typeof c.isPriced === 'boolean' && c.isPriced === (cols.isPriced === 1)) {
    mask |= B.isPriced; omitKeys.add('isPriced');
  }
  if (Object.hasOwn(c, 'cacheSavingsUSD') && typeof c.cacheSavingsUSD === 'number' && cols.effectiveCacheSavedUsd > 0 && c.cacheSavingsUSD === cols.effectiveCacheSavedUsd) {
    mask |= B.cacheSavingsUSD; omitKeys.add('cacheSavingsUSD');
  }

  if (mask === 0 || Object.hasOwn(c, '_c')) {
    return JSON.stringify(c);
  }
  const slim = { _c: mask };
  const keys = Object.keys(c);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (omitKeys.has(k)) continue;
    slim[k] = c[k];
  }
  return JSON.stringify(slim);
}

function parseCallRowFromDb(row) {
  if (!row || typeof row.payload !== 'string' || !row.payload) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(row.payload);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  const mask = parsed._c;
  if (typeof mask !== 'number' || !(mask > 0)) return parsed;
  const B = CALL_PAYLOAD_COMPACT_BITS;
  delete parsed._c;
  if ((mask & B.callId) && row.call_key !== undefined && row.call_key !== null) parsed.callId = row.call_key;
  if ((mask & B.responseId) && row.response_id !== undefined && row.response_id !== null) parsed.responseId = row.response_id;
  if ((mask & B.cascadeId) && row.cascade_id_lower !== undefined && row.cascade_id_lower !== null) parsed.cascadeId = row.cascade_id_lower;
  if ((mask & B.stepIndex) && row.step_index !== undefined && row.step_index !== null) parsed.stepIndex = Number(row.step_index);
  if ((mask & B.source) && row.source !== undefined && row.source !== null) parsed.source = row.source;
  if ((mask & B.accountScopeKey) && row.account_scope_key !== undefined && row.account_scope_key !== null) parsed.accountScopeKey = row.account_scope_key;
  if ((mask & B.date) && row.date !== undefined && row.date !== null) parsed.date = row.date;
  if ((mask & B.timestamp) && row.timestamp !== undefined && row.timestamp !== null) parsed.timestamp = Number(row.timestamp);
  if ((mask & B.modelExactId) && row.model_exact_id !== undefined && row.model_exact_id !== null) parsed.modelExactId = row.model_exact_id;
  if ((mask & B.model) && row.model_exact_id !== undefined && row.model_exact_id !== null) parsed.model = row.model_exact_id;
  if ((mask & B.cacheReadTokens) && row.cache_read_tokens !== undefined && row.cache_read_tokens !== null) parsed.cacheReadTokens = Number(row.cache_read_tokens);
  if ((mask & B.cacheTokens) && row.cache_read_tokens !== undefined && row.cache_read_tokens !== null) parsed.cacheTokens = Number(row.cache_read_tokens);
  if ((mask & B.cacheCreationInputTokens) && row.cache_write_tokens !== undefined && row.cache_write_tokens !== null) parsed.cacheCreationInputTokens = Number(row.cache_write_tokens);
  if ((mask & B.costUSD) && row.cost_usd !== undefined && row.cost_usd !== null) parsed.costUSD = Number(row.cost_usd);
  if ((mask & B.costUsd) && row.cost_usd !== undefined && row.cost_usd !== null) parsed.costUsd = Number(row.cost_usd);
  if ((mask & B.isPriced) && row.is_priced !== undefined && row.is_priced !== null) parsed.isPriced = Number(row.is_priced) === 1;
  if ((mask & B.cacheSavingsUSD) && row.cache_saved_usd !== undefined && row.cache_saved_usd !== null) parsed.cacheSavingsUSD = Number(row.cache_saved_usd);
  return parsed;
}

function formatLocalYmdFromMs(ms) {
  const dt = new Date(ms);
  if (Number.isNaN(dt.getTime())) return '2026-11-08';
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

const UUID_RESPONSE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURE_HEX_RESPONSE_ID_RE = /^[0-9a-f]+$/i;
const PURE_DIGITS_RESPONSE_ID_RE = /^\d+$/;
const BARE_BASE64URL_RPC_ID_RE = /^[A-Za-z0-9_-]{18,40}$/;
const SYNTHETIC_CALL_KEY_PREFIX_RE = /^(?:call|req|step|cas|cascade|session|sess|turn|synth|synthetic|fixture|fallback|test|mock|seed|bulk|dup|high|low|unattr|cli|desktop|ide|sqlite|zero|legacy)[_-]/i;
const TRANSCRIPT_SYNTHETIC_PREFIX_RE = /^(?:test|fixture|synthetic|synth|mock|fallback|call|step|cascade|session|unattr|sqlite|legacy)[_-]/i;
const HUMAN_KEY_SEGMENT_RE = /^(?:\d+|[a-z]+|[A-Z]+|[a-z]+(?:[A-Z][a-z]+)+|(?:[A-Z][a-z]+)+)$/;

function isDelimitedHumanKey(raw) {
  if (!/[-_]/.test(raw)) return false;
  if (/^[-_]|[-_]$|--|__/.test(raw)) return false;
  const parts = raw.split(/[-_]/);
  if (parts.length < 2) return false;
  return parts.every((p) => HUMAN_KEY_SEGMENT_RE.test(p));
}

function isBareBase64UrlRpcResponseId(raw, callObj) {
  if (typeof raw !== 'string' || !BARE_BASE64URL_RPC_ID_RE.test(raw)) return false;
  if (UUID_RESPONSE_ID_RE.test(raw) || PURE_DIGITS_RESPONSE_ID_RE.test(raw) || PURE_HEX_RESPONSE_ID_RE.test(raw)) return false;
  const cascadeId = typeof callObj?.cascadeId === 'string' ? callObj.cascadeId.trim() : '';
  if (cascadeId && raw.toLowerCase() === cascadeId.toLowerCase()) return false;
  if (isDelimitedHumanKey(raw)) return false;
  const isTranscriptOrigin = String(callObj?.dateSource || '').trim().toLowerCase() === 'transcript';
  if (isTranscriptOrigin) {
    if (TRANSCRIPT_SYNTHETIC_PREFIX_RE.test(raw)) return false;
  } else if (SYNTHETIC_CALL_KEY_PREFIX_RE.test(raw)) {
    return false;
  }
  const hasUpper = /[A-Z]/.test(raw);
  const hasLower = /[a-z]/.test(raw);
  const hasDigit = /[0-9]/.test(raw);
  const hasB64Punct = /[_-]/.test(raw);
  if (hasUpper && hasLower) {
    if (hasDigit || hasB64Punct) return true;
    if (raw.length >= 20) {
      const upperCount = (raw.match(/[A-Z]/g) || []).length;
      const lowerCount = (raw.match(/[a-z]/g) || []).length;
      if (upperCount >= 3 && lowerCount >= 3) return true;
    }
    return false;
  }
  if (isTranscriptOrigin && (hasUpper || hasLower) && hasDigit && hasB64Punct) {
    return true;
  }
  return false;
}

function extractCanonicalResponseId(callKey, callObj) {
  const c = (callObj && typeof callObj === 'object' && !Array.isArray(callObj)) ? callObj : {};
  for (const cand of [c.responseId, c.response_id]) {
    if (typeof cand === 'string' && cand.trim()) return cand.trim();
  }
  const probeStrings = [];
  if (typeof callKey === 'string' && callKey.trim()) probeStrings.push(callKey.trim());
  if (typeof c.callId === 'string' && c.callId.trim()) probeStrings.push(c.callId.trim());
  for (const raw of probeStrings) {
    const directResp = /^(?:(?:cli|desktop|ide):)?resp:([^\s|]+)$/i.exec(raw);
    if (directResp && directResp[1]) return directResp[1].trim();
    const taggedResp = /(?:^|[:|])resp(?:onse)?[:=]([A-Za-z0-9._-]{4,})$/i.exec(raw);
    if (taggedResp && taggedResp[1]) return taggedResp[1].trim();
    if (/^(?:resp_[A-Za-z0-9._-]{6,}|msg_[A-Za-z0-9._-]{6,}|chatcmpl-[A-Za-z0-9._-]{6,})$/.test(raw)) {
      return raw;
    }
  }
  for (const raw of probeStrings) {
    if (raw.includes('#') || raw.includes(':') || raw.includes('|')) continue;
    if (isBareBase64UrlRpcResponseId(raw, c)) {
      return raw;
    }
  }
  return null;
}

function normalizeCallTokenAccounting(callObj) {
  const c = (callObj && typeof callObj === 'object' && !Array.isArray(callObj)) ? callObj : {};
  const toNonNegInt = (v) => {
    if (v === null || v === undefined || typeof v === 'boolean' || v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  };
  const cacheWrite = toNonNegInt(
    c.cacheCreationInputTokens
    ?? c.cache_creation_input_tokens
    ?? c.cache_creation_tokens
    ?? c.cacheWriteTokens
    ?? c.cacheWriteInputTokens
    ?? c.cacheCreationTokens
    ?? c.cache_write_tokens
    ?? c.cacheWrite
  );
  const explicitInput = c.inputTokens ?? c.promptTokens ?? c.input_tokens ?? c.input;
  const input = explicitInput == null
    ? Math.max(0, toNonNegInt(c.uncachedInput) - cacheWrite)
    : toNonNegInt(explicitInput);
  const cacheRead = toNonNegInt(
    c.cacheTokens
    ?? c.cacheReadTokens
    ?? c.cache_read_tokens
    ?? c.cache_read_input_tokens
    ?? c.cachedTokens
    ?? c.cached
  );
  const output = toNonNegInt(c.outputTokens ?? c.completionTokens ?? c.output_tokens ?? c.output);
  const rawTotal = toNonNegInt(c.totalTokens ?? c.total_tokens);
  const componentSum = input + cacheWrite + cacheRead + output;
  const effInput = (componentSum === 0 && rawTotal > 0) ? rawTotal : input;
  const total = effInput + cacheWrite + cacheRead + output;

  const rawCost = Number(c.costUSD ?? c.costUsd ?? c.cost ?? 0);
  const costUsd = Number.isFinite(rawCost) && rawCost >= 0 ? rawCost : 0;
  const pricingStatus = String(c.pricingStatus || '').toLowerCase();
  const isUnpriced = Boolean(
    pricingStatus === 'unpriced'
    || pricingStatus === 'unknown_model'
    || (c.unpriced === true)
    || (costUsd === 0 && total > 0 && !c.isFreeModel && pricingStatus !== 'free' && c.costUSD == null && c.costUsd == null)
  );
  const isBilled = !isUnpriced && (costUsd > 0 || pricingStatus === 'priced' || pricingStatus === 'billed' || c.costUSD != null || c.costUsd != null);

  return {
    input: effInput,
    cacheWrite,
    cacheRead,
    output,
    total,
    costUsd,
    isBilled,
    isUnpriced
  };
}

function normalizeCallRecordTokensInPlace(callObj) {
  if (!callObj || typeof callObj !== 'object' || Array.isArray(callObj)) return callObj;
  const acc = normalizeCallTokenAccounting(callObj);
  if (acc.input + acc.cacheWrite + acc.cacheRead + acc.output !== Number(callObj.totalTokens || 0)) {
    callObj.inputTokens = acc.input;
    if (acc.cacheWrite > 0) callObj.cacheCreationInputTokens = acc.cacheWrite;
    callObj.cacheReadTokens = acc.cacheRead;
    callObj.cacheTokens = acc.cacheRead;
    callObj.outputTokens = acc.output;
    callObj.totalTokens = acc.total;
  }
  return callObj;
}

function extractRollupDimensionsAndMetrics(callObj, costDetailResolver = null) {
  const c = (callObj && typeof callObj === 'object' && !Array.isArray(callObj)) ? callObj : {};
  const date = typeof c.date === 'string' && c.date.trim() ? c.date.trim().slice(0, 10) : '';
  const rawScope = typeof c.accountScopeKey === 'string' && c.accountScopeKey.trim() && c.accountAttributionConfidence !== 'unattributed'
    ? c.accountScopeKey.trim()
    : 'unattributed';
  const rawSource = typeof c.source === 'string' ? c.source.trim().toLowerCase() : '';
  const source = rawSource === 'cli' ? 'cli' : (rawSource === 'ide' ? 'ide' : 'desktop');
  const modelKey = (typeof c.modelExactId === 'string' && c.modelExactId.trim())
    || (typeof c.model === 'string' && c.model.trim())
    || 'unknown';
  const acc = normalizeCallTokenAccounting(c);
  const resolver = typeof costDetailResolver === 'function' ? costDetailResolver : registeredCostDetailResolver;
  let cacheSavedUsd = 0;
  let pricedCalls = acc.isBilled ? 1 : 0;
  let inputCostUsd = 0;
  let cacheCreationCostUsd = 0;
  let cacheReadCostUsd = 0;
  let outputCostUsd = 0;
  let summaryModelKey = '';
  if (resolver) {
    try {
      const detail = resolver(c);
      if (detail && typeof detail === 'object') {
        cacheSavedUsd = Number.isFinite(Number(detail.cacheSavingsUsd)) ? Number(detail.cacheSavingsUsd) : 0;
        pricedCalls = detail.isPriced ? 1 : 0;
        inputCostUsd = Number.isFinite(Number(detail.inputUsd)) ? Number(detail.inputUsd) : 0;
        cacheCreationCostUsd = Number.isFinite(Number(detail.cacheCreationUsd)) ? Number(detail.cacheCreationUsd) : 0;
        cacheReadCostUsd = Number.isFinite(Number(detail.cacheReadUsd)) ? Number(detail.cacheReadUsd) : 0;
        outputCostUsd = Number.isFinite(Number(detail.outputUsd)) ? Number(detail.outputUsd) : 0;
        summaryModelKey = detail.modelKey ? String(detail.modelKey) : '';
      }
    } catch { }
  } else {
    const rawSaved = c.cacheSavingsUSD ?? c.cacheSavedUsd ?? c.savedUSD;
    if (rawSaved != null && typeof rawSaved !== 'boolean' && Number.isFinite(Number(rawSaved)) && Number(rawSaved) > 0) {
      cacheSavedUsd = Number(rawSaved);
    }
  }
  return {
    date,
    accountScopeKey: rawScope,
    source,
    modelKey,
    summaryModelKey,
    calls: 1,
    inputTokens: acc.input,
    cacheWriteTokens: acc.cacheWrite,
    cacheReadTokens: acc.cacheRead,
    outputTokens: acc.output,
    totalTokens: acc.total,
    costUsd: acc.costUsd,
    billedCalls: acc.isBilled ? 1 : 0,
    unpricedCalls: acc.isUnpriced ? 1 : 0,
    cacheSavedUsd,
    pricedCalls,
    inputCostUsd,
    cacheCreationCostUsd,
    cacheReadCostUsd,
    outputCostUsd
  };
}

function accumulateRollupDelta(deltaMap, callObj, sign) {
  if (!deltaMap || !callObj || typeof callObj !== 'object') return;
  const m = extractRollupDimensionsAndMetrics(callObj);
  if (!m.date) return;
  const s = sign >= 0 ? 1 : -1;
  const k = `${m.date}\0${m.accountScopeKey}\0${m.source}\0${m.modelKey}`;
  let b = deltaMap.get(k);
  if (!b) {
    b = {
      date: m.date,
      accountScopeKey: m.accountScopeKey,
      source: m.source,
      modelKey: m.modelKey,
      calls: 0,
      inputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      billedCalls: 0,
      unpricedCalls: 0,
      cacheSavedUsd: 0,
      pricedCalls: 0,
      inputCostUsd: 0,
      cacheCreationCostUsd: 0,
      cacheReadCostUsd: 0,
      outputCostUsd: 0,
      summaryModelKey: m.summaryModelKey || ''
    };
    deltaMap.set(k, b);
  }
  b.calls += s * m.calls;
  b.inputTokens += s * m.inputTokens;
  b.cacheWriteTokens += s * m.cacheWriteTokens;
  b.cacheReadTokens += s * m.cacheReadTokens;
  b.outputTokens += s * m.outputTokens;
  b.totalTokens += s * m.totalTokens;
  b.costUsd += s * m.costUsd;
  b.billedCalls += s * m.billedCalls;
  b.unpricedCalls += s * m.unpricedCalls;
  b.cacheSavedUsd += s * m.cacheSavedUsd;
  b.pricedCalls += s * m.pricedCalls;
  b.inputCostUsd += s * m.inputCostUsd;
  b.cacheCreationCostUsd += s * m.cacheCreationCostUsd;
  b.cacheReadCostUsd += s * m.cacheReadCostUsd;
  b.outputCostUsd += s * m.outputCostUsd;
  if (m.summaryModelKey && !b.summaryModelKey) b.summaryModelKey = m.summaryModelKey;
}

function flushRollupDeltaMapInDb(rollupUpsertStmt, rollupDeleteEmptyStmt, deltaMap, nowMs) {
  if (!deltaMap || deltaMap.size === 0) return;
  for (const b of deltaMap.values()) {
    const cleanCost = Math.abs(b.costUsd) < 1e-12 ? 0 : b.costUsd;
    const cleanSaved = Math.abs(b.cacheSavedUsd) < 1e-12 ? 0 : b.cacheSavedUsd;
    const cleanInUsd = Math.abs(b.inputCostUsd) < 1e-12 ? 0 : b.inputCostUsd;
    const cleanCwUsd = Math.abs(b.cacheCreationCostUsd) < 1e-12 ? 0 : b.cacheCreationCostUsd;
    const cleanCrUsd = Math.abs(b.cacheReadCostUsd) < 1e-12 ? 0 : b.cacheReadCostUsd;
    const cleanOutUsd = Math.abs(b.outputCostUsd) < 1e-12 ? 0 : b.outputCostUsd;
    if (
      b.calls === 0
      && b.inputTokens === 0
      && b.cacheWriteTokens === 0
      && b.cacheReadTokens === 0
      && b.outputTokens === 0
      && b.totalTokens === 0
      && b.billedCalls === 0
      && b.unpricedCalls === 0
      && b.pricedCalls === 0
      && cleanCost === 0
      && cleanSaved === 0
    ) {
      continue;
    }
    rollupUpsertStmt.run(
      b.date,
      b.accountScopeKey,
      b.source,
      b.modelKey,
      b.calls,
      b.inputTokens,
      b.cacheWriteTokens,
      b.cacheReadTokens,
      b.outputTokens,
      b.totalTokens,
      cleanCost,
      b.billedCalls,
      b.unpricedCalls,
      nowMs,
      cleanSaved,
      b.pricedCalls,
      cleanInUsd,
      cleanCwUsd,
      cleanCrUsd,
      cleanOutUsd,
      b.summaryModelKey || ''
    );
    if (b.calls <= 0 && rollupDeleteEmptyStmt) {
      rollupDeleteEmptyStmt.run(b.date, b.accountScopeKey, b.source, b.modelKey);
    }
  }
}

function applyRollupDeltaInDb(rollupUpsertStmt, rollupDeleteEmptyStmt, callObj, sign, nowMs) {
  if (!callObj || typeof callObj !== 'object') return;
  const m = extractRollupDimensionsAndMetrics(callObj);
  if (!m.date) return;
  const s = sign >= 0 ? 1 : -1;
  rollupUpsertStmt.run(
    m.date,
    m.accountScopeKey,
    m.source,
    m.modelKey,
    s * m.calls,
    s * m.inputTokens,
    s * m.cacheWriteTokens,
    s * m.cacheReadTokens,
    s * m.outputTokens,
    s * m.totalTokens,
    s * m.costUsd,
    s * m.billedCalls,
    s * m.unpricedCalls,
    nowMs,
    s * m.cacheSavedUsd,
    s * m.pricedCalls,
    s * m.inputCostUsd,
    s * m.cacheCreationCostUsd,
    s * m.cacheReadCostUsd,
    s * m.outputCostUsd,
    m.summaryModelKey || ''
  );
  if (s < 0 && rollupDeleteEmptyStmt) {
    rollupDeleteEmptyStmt.run(m.date, m.accountScopeKey, m.source, m.modelKey);
  }
}

function prepareRollupStatements(db) {
  const upsertRollup = db.prepare(`
    INSERT INTO daily_account_rollup (
      date, account_scope_key, source, model_key,
      calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, total_tokens,
      cost_usd, billed_calls, unpriced_calls, updated_at,
      cache_saved_usd, priced_calls, input_cost_usd, cache_creation_cost_usd, cache_read_cost_usd, output_cost_usd, summary_model_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date, account_scope_key, source, model_key) DO UPDATE SET
      calls = MAX(0, daily_account_rollup.calls + excluded.calls),
      input_tokens = MAX(0, daily_account_rollup.input_tokens + excluded.input_tokens),
      cache_write_tokens = MAX(0, daily_account_rollup.cache_write_tokens + excluded.cache_write_tokens),
      cache_read_tokens = MAX(0, daily_account_rollup.cache_read_tokens + excluded.cache_read_tokens),
      output_tokens = MAX(0, daily_account_rollup.output_tokens + excluded.output_tokens),
      total_tokens = MAX(0, daily_account_rollup.total_tokens + excluded.total_tokens),
      cost_usd = MAX(0.0, daily_account_rollup.cost_usd + excluded.cost_usd),
      billed_calls = MAX(0, daily_account_rollup.billed_calls + excluded.billed_calls),
      unpriced_calls = MAX(0, daily_account_rollup.unpriced_calls + excluded.unpriced_calls),
      updated_at = excluded.updated_at,
      cache_saved_usd = MAX(0.0, daily_account_rollup.cache_saved_usd + excluded.cache_saved_usd),
      priced_calls = MAX(0, daily_account_rollup.priced_calls + excluded.priced_calls),
      input_cost_usd = MAX(0.0, daily_account_rollup.input_cost_usd + excluded.input_cost_usd),
      cache_creation_cost_usd = MAX(0.0, daily_account_rollup.cache_creation_cost_usd + excluded.cache_creation_cost_usd),
      cache_read_cost_usd = MAX(0.0, daily_account_rollup.cache_read_cost_usd + excluded.cache_read_cost_usd),
      output_cost_usd = MAX(0.0, daily_account_rollup.output_cost_usd + excluded.output_cost_usd),
      summary_model_key = CASE WHEN excluded.summary_model_key != '' THEN excluded.summary_model_key ELSE daily_account_rollup.summary_model_key END
  `);
  const deleteEmptyRollup = db.prepare(
    'DELETE FROM daily_account_rollup WHERE date = ? AND account_scope_key = ? AND source = ? AND model_key = ? AND calls <= 0'
  );
  return { upsertRollup, deleteEmptyRollup };
}

const AUTHORITATIVE_DATE_PRESERVE_KEYS = [
  'date',
  'dateSource',
  'dateIsProvisional',
  'provisional',
  'timestamp',
  'timestampMs',
  'tsMs',
  'recordedAtMs',
  'created_at',
  'createdAt',
  'updatedAt',
  'updated_at',
  'sourceUpdatedAt',
  'sourceRevision'
];

const DUPLICATE_MERGE_CORE_TOKEN_KEYS = [
  'inputTokens',
  'promptTokens',
  'input_tokens',
  'input',
  'uncachedInput',
  'outputTokens',
  'completionTokens',
  'output_tokens',
  'output',
  'totalTokens',
  'total_tokens',
  'cacheTokens',
  'cacheReadTokens',
  'cacheReadInputTokens',
  'cachedTokens',
  'cache_read_tokens',
  'cache_read_input_tokens',
  'cached',
  'cacheCreationInputTokens',
  'cacheWriteTokens',
  'cacheCreationTokens',
  'cacheCreation',
  'cacheWrite',
  'cacheWriteInputTokens',
  'cache_creation_input_tokens',
  'cache_creation_tokens',
  'cache_write_tokens',
  'cache_write_input_tokens',
  'cache_creation',
  'cache_write'
];

const DUPLICATE_MERGE_AUX_TOKEN_KEYS = [
  'thinkingTokens',
  'reasoningTokens',
  'contextTokens',
  'billableInputTokens',
  'billedTokens',
  'cacheWriteOneHourTokens'
];

const DUPLICATE_MERGE_COST_FIELDS = [
  'costUSD',
  'costUsd',
  'cost',
  'totalCostUSD',
  'estimatedCostUSD',
  'apiValueUSD',
  'inputCostUSD',
  'outputCostUSD',
  'cacheReadCostUSD',
  'cacheWriteCostUSD'
];

function isProvisionalCallRecord(obj) {
  if (!obj || typeof obj !== 'object') return false;
  const ds = typeof obj.dateSource === 'string' ? obj.dateSource.trim().toLowerCase() : '';
  return obj.provisional === true || obj.dateIsProvisional === true || ds === 'provisional';
}

function hasNonEmptyCallDate(obj) {
  return Boolean(obj && typeof obj.date === 'string' && obj.date.trim());
}

function hasCallDateOrTimestamp(obj) {
  if (!obj || typeof obj !== 'object') return false;
  if (hasNonEmptyCallDate(obj)) return true;
  if (typeof obj.created_at === 'string' && obj.created_at.trim()) return true;
  return Number(obj.timestamp || 0) > 0;
}

function isStructuredCascadeStepKey(callKey, obj) {
  const primaryCandidate = (typeof callKey === 'string' && callKey.trim())
    ? callKey.trim()
    : (typeof obj?.callId === 'string' && obj.callId.trim() ? obj.callId.trim() : '');
  return Boolean(primaryCandidate && /^[^\s#]+#\d+$/.test(primaryCandidate));
}

function getCallTokenTieBreakMetrics(obj) {
  if (!obj || typeof obj !== 'object') return { totalTokens: 0, outputTokens: 0 };
  const acc = normalizeCallTokenAccounting(obj);
  const rawTotal = Number(obj.totalTokens ?? obj.total_tokens ?? 0);
  const rawOutput = Number(obj.outputTokens ?? obj.completionTokens ?? obj.output_tokens ?? obj.output ?? 0);
  return {
    totalTokens: Math.max(acc.total, Number.isFinite(rawTotal) && rawTotal > 0 ? Math.trunc(rawTotal) : 0),
    outputTokens: Math.max(acc.output, Number.isFinite(rawOutput) && rawOutput > 0 ? Math.trunc(rawOutput) : 0)
  };
}

function buildDuplicateCallCandidate(key, obj) {
  const metrics = getCallTokenTieBreakMetrics(obj);
  return {
    key,
    obj,
    score: scoreCallRecordCompleteness(obj),
    totalTokens: metrics.totalTokens,
    outputTokens: metrics.outputTokens,
    structuredKey: isStructuredCascadeStepKey(key, obj) ? 1 : 0
  };
}

function compareDuplicateCallCandidates(a, b) {
  return (
    (b.score - a.score)
    || (b.totalTokens - a.totalTokens)
    || (b.outputTokens - a.outputTokens)
    || (b.structuredKey - a.structuredKey)
    || (a.key < b.key ? -1 : (a.key > b.key ? 1 : 0))
  );
}

function hasExplicitTokenComponents(obj) {
  if (!obj || typeof obj !== 'object') return false;
  return Boolean(
    (obj.inputTokens ?? obj.promptTokens ?? obj.input_tokens ?? obj.input ?? obj.uncachedInput) != null
    || (obj.outputTokens ?? obj.completionTokens ?? obj.output_tokens ?? obj.output) != null
    || extractCacheReadAliasInfo(obj).value !== null
    || extractCacheWriteAliasInfo(obj).value !== null
  );
}

function mergeDuplicateResponseIdCallRecords(primaryObj, dupObj) {
  if (!primaryObj || typeof primaryObj !== 'object') {
    return (dupObj && typeof dupObj === 'object') ? { ...dupObj } : {};
  }
  if (!dupObj || typeof dupObj !== 'object') {
    return { ...primaryObj };
  }

  const primaryIsProv = isProvisionalCallRecord(primaryObj);
  const dupIsProv = isProvisionalCallRecord(dupObj);
  const primaryHasAuthDate = !primaryIsProv && hasNonEmptyCallDate(primaryObj);
  const dupHasAuthDate = !dupIsProv && hasNonEmptyCallDate(dupObj);
  const primaryDateSource = typeof primaryObj.dateSource === 'string' ? primaryObj.dateSource.trim().toLowerCase() : '';
  const dupDateSource = typeof dupObj.dateSource === 'string' ? dupObj.dateSource.trim().toLowerCase() : '';
  const primaryIsTranscript = primaryHasAuthDate && primaryDateSource === 'transcript';
  const dupIsTranscript = dupHasAuthDate && dupDateSource === 'transcript';

  const incomingForMerge = (primaryHasAuthDate && dupIsProv && dupObj.provisional !== true)
    ? { ...dupObj, provisional: true }
    : dupObj;
  const { merged: rawMerged } = mergeExternalJsonCallRecord(primaryObj, incomingForMerge);
  const merged = { ...(rawMerged || primaryObj) };

  const mergedUnattributed = !merged.accountScopeKey || merged.accountAttributionConfidence === 'unattributed';
  const dupAttributed = Boolean(
    typeof dupObj.accountScopeKey === 'string'
    && dupObj.accountScopeKey.trim()
    && dupObj.accountAttributionConfidence
    && dupObj.accountAttributionConfidence !== 'unattributed'
  );
  if (mergedUnattributed && dupAttributed) {
    merged.accountScopeKey = dupObj.accountScopeKey;
    merged.accountAttributionConfidence = dupObj.accountAttributionConfidence;
    for (const attrKey of ['accountAttributionSource', 'accountEmail', 'attributionRepairVersion']) {
      if (isEmptyLedgerField(merged[attrKey]) && !isEmptyLedgerField(dupObj[attrKey])) {
        merged[attrKey] = dupObj[attrKey];
      }
    }
    if (Object.hasOwn(merged, 'unattributedReason')) {
      delete merged.unattributedReason;
    }
  }
  for (const metaKey of ['cascadeId', 'stepIndex', 'model', 'modelExactId', 'source']) {
    if (isEmptyLedgerField(merged[metaKey]) && !isEmptyLedgerField(dupObj[metaKey])) {
      merged[metaKey] = dupObj[metaKey];
    }
  }
  if (primaryIsProv && !dupIsProv && (merged.stepIndex === 0 || isEmptyLedgerField(merged.stepIndex)) && Number(dupObj.stepIndex) > 0) {
    merged.stepIndex = dupObj.stepIndex;
  }
  if (!hasNonEmptyCallDate(merged) && hasNonEmptyCallDate(dupObj)) {
    merged.date = dupObj.date.trim();
  }

  const primaryAcc = normalizeCallTokenAccounting(primaryObj);
  const dupAcc = normalizeCallTokenAccounting(dupObj);
  const primaryStatus = typeof primaryObj.status === 'string' ? primaryObj.status.trim().toLowerCase() : '';
  const dupStatus = typeof dupObj.status === 'string' ? dupObj.status.trim().toLowerCase() : '';
  const dupIsStaleStreaming = primaryStatus === 'final' && primaryObj.provisional !== true && dupStatus === 'streaming';
  const primaryIsStreamingAndDupIsAuthFinal = (
    primaryStatus === 'streaming'
    && dupStatus === 'final'
    && dupObj.provisional !== true
    && (!dupIsProv || primaryIsProv)
  );
  const dupHasFullerTokens = (
    !dupIsStaleStreaming
    && (
      dupAcc.total > primaryAcc.total
      || (dupAcc.total === primaryAcc.total && dupAcc.output > primaryAcc.output)
    )
  );
  const dupHasComponents = hasExplicitTokenComponents(dupObj);
  const primaryHasComponents = hasExplicitTokenComponents(primaryObj);
  const adoptDupTokens = !dupIsStaleStreaming && (
    primaryIsStreamingAndDupIsAuthFinal
    || (dupHasFullerTokens && (dupHasComponents || !primaryHasComponents || primaryAcc.total === 0))
  );

  const tokenWinner = adoptDupTokens ? dupObj : primaryObj;
  const tokenLoser = adoptDupTokens ? primaryObj : dupObj;
  const loserAcc = adoptDupTokens ? primaryAcc : dupAcc;

  for (let i = 0; i < DUPLICATE_MERGE_CORE_TOKEN_KEYS.length; i++) {
    const tk = DUPLICATE_MERGE_CORE_TOKEN_KEYS[i];
    if (Object.hasOwn(tokenWinner, tk)) {
      merged[tk] = tokenWinner[tk];
    } else {
      delete merged[tk];
    }
  }
  const winnerCacheRead = extractCacheReadAliasInfo(merged);
  if (winnerCacheRead.hasDivergence && winnerCacheRead.value !== null) {
    for (const ck of winnerCacheRead.keys) merged[ck] = winnerCacheRead.value;
  }
  const winnerCacheWrite = extractCacheWriteAliasInfo(merged);
  if (winnerCacheWrite.hasDivergence && winnerCacheWrite.value !== null) {
    for (const ck of winnerCacheWrite.keys) merged[ck] = winnerCacheWrite.value;
  }
  const finalAcc = normalizeCallTokenAccounting(merged);
  if (Object.hasOwn(merged, 'totalTokens') && finalAcc.total > 0) {
    merged.totalTokens = finalAcc.total;
  }
  if (Object.hasOwn(merged, 'total_tokens') && finalAcc.total > 0) {
    merged.total_tokens = finalAcc.total;
  }
  for (let i = 0; i < DUPLICATE_MERGE_AUX_TOKEN_KEYS.length; i++) {
    const ak = DUPLICATE_MERGE_AUX_TOKEN_KEYS[i];
    if (Object.hasOwn(tokenWinner, ak)) {
      merged[ak] = tokenWinner[ak];
    } else {
      delete merged[ak];
    }
    if (!dupIsStaleStreaming) {
      const curVal = Number(merged[ak]);
      const loseVal = Number(tokenLoser[ak]);
      if ((!Number.isFinite(curVal) || curVal <= 0) && Number.isFinite(loseVal) && loseVal > 0 && loserAcc.total <= finalAcc.total) {
        merged[ak] = loseVal;
      }
    }
  }
  for (let i = 0; i < DUPLICATE_MERGE_COST_FIELDS.length; i++) {
    const ck = DUPLICATE_MERGE_COST_FIELDS[i];
    if (Object.hasOwn(tokenWinner, ck)) {
      merged[ck] = tokenWinner[ck];
    } else {
      delete merged[ck];
    }
    if (!dupIsStaleStreaming) {
      const curCost = Number(merged[ck]);
      const safeCur = Number.isFinite(curCost) && curCost > 0 ? curCost : 0;
      const loseCost = Number(tokenLoser[ck]);
      if (Number.isFinite(loseCost) && loseCost > safeCur) {
        const allowCostFromLoser = (
          (safeCur === 0 && (loserAcc.total > 0 || finalAcc.total === 0))
          || (!primaryIsStreamingAndDupIsAuthFinal && loserAcc.total >= finalAcc.total)
        );
        if (allowCostFromLoser) {
          merged[ck] = loseCost;
        }
      }
    }
  }

  const preservePrimaryDateAuthority = (
    (primaryHasAuthDate && dupIsProv)
    || (primaryIsTranscript && !dupIsTranscript)
  );
  const upgradeToDupDateAuthority = (
    (primaryIsProv && dupHasAuthDate)
    || (!primaryIsTranscript && dupIsTranscript)
  );

  if (preservePrimaryDateAuthority) {
    for (let i = 0; i < AUTHORITATIVE_DATE_PRESERVE_KEYS.length; i++) {
      const k = AUTHORITATIVE_DATE_PRESERVE_KEYS[i];
      if (Object.hasOwn(primaryObj, k)) {
        merged[k] = primaryObj[k];
      } else {
        delete merged[k];
      }
    }
  } else if (upgradeToDupDateAuthority) {
    for (let i = 0; i < AUTHORITATIVE_DATE_PRESERVE_KEYS.length; i++) {
      const k = AUTHORITATIVE_DATE_PRESERVE_KEYS[i];
      if (Object.hasOwn(dupObj, k) && !isEmptyLedgerField(dupObj[k])) {
        merged[k] = dupObj[k];
      } else {
        delete merged[k];
      }
    }
    if (typeof merged.date === 'string') merged.date = merged.date.trim();
    if (typeof merged.dateSource === 'string') merged.dateSource = merged.dateSource.trim();
    if (!Object.hasOwn(dupObj, 'dateIsProvisional')) {
      merged.dateIsProvisional = false;
    }
    delete merged.provisional;
  }

  const aliases = new Set();
  const primaryCascadeClean = typeof merged.cascadeId === 'string' ? merged.cascadeId.trim() : '';
  const addAlias = (cid) => {
    const clean = typeof cid === 'string' ? cid.trim() : '';
    if (clean && clean !== primaryCascadeClean) aliases.add(clean);
  };
  if (Array.isArray(primaryObj?.aliasCascadeIds)) primaryObj.aliasCascadeIds.forEach(addAlias);
  if (Array.isArray(dupObj?.aliasCascadeIds)) dupObj.aliasCascadeIds.forEach(addAlias);
  addAlias(primaryObj?.cascadeId);
  addAlias(dupObj?.cascadeId);
  if (aliases.size > 0) {
    merged.aliasCascadeIds = Array.from(aliases).sort();
  }
  const canonicalRespId = extractCanonicalResponseId(merged.callId || '', merged)
    || extractCanonicalResponseId(dupObj?.callId || '', dupObj);
  if (canonicalRespId && !merged.responseId) {
    merged.responseId = canonicalRespId;
  }
  return merged;
}

function isPlaceholderPricingSig(sig) {
  const s = String(sig || '').trim();
  return !s || s === '0::0:0' || /^\d+::0(?::0)?$/.test(s);
}

function shouldPricingSigTriggerRebuild(storedSig, expectedSig) {
  const exp = String(expectedSig || '').trim();
  if (!exp) return false;
  const stored = String(storedSig || '').trim();
  if (stored === exp) return false;
  if (isPlaceholderPricingSig(exp) && stored) {
    return false;
  }
  return true;
}

function isLegacyEmptyUnstampedColdArchiveDb(db, meta) {
  if (!db || !meta || typeof meta !== 'object') return false;
  if (meta.schema_version) return false;
  if (meta.rollup_ready !== '1' && meta.v2_dedup_applied !== '1') return false;
  try {
    const anyRow = db.prepare('SELECT 1 FROM calls LIMIT 1').get();
    return !anyRow;
  } catch {
    return false;
  }
}

function rebuildDailyAccountRollupInDb(db, nowMs = Date.now(), costDetailResolver = null) {
  const resolver = typeof costDetailResolver === 'function' ? costDetailResolver : registeredCostDetailResolver;
  const buckets = new Map();
  const stmt = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls`);
  const processRow = (row) => {
    const obj = parseCallRowFromDb(row);
    if (!obj || typeof obj !== 'object') return;
    const m = extractRollupDimensionsAndMetrics(obj, resolver);
    if (!m.date) return;
    const k = `${m.date}\0${m.accountScopeKey}\0${m.source}\0${m.modelKey}`;
    let b = buckets.get(k);
    if (!b) {
      b = {
        date: m.date,
        accountScopeKey: m.accountScopeKey,
        source: m.source,
        modelKey: m.modelKey,
        calls: 0,
        inputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        billedCalls: 0,
        unpricedCalls: 0,
        cacheSavedUsd: 0,
        pricedCalls: 0,
        inputCostUsd: 0,
        cacheCreationCostUsd: 0,
        cacheReadCostUsd: 0,
        outputCostUsd: 0,
        summaryModelKey: m.summaryModelKey || ''
      };
      buckets.set(k, b);
    }
    b.calls += m.calls;
    b.inputTokens += m.inputTokens;
    b.cacheWriteTokens += m.cacheWriteTokens;
    b.cacheReadTokens += m.cacheReadTokens;
    b.outputTokens += m.outputTokens;
    b.totalTokens += m.totalTokens;
    b.costUsd += m.costUsd;
    b.billedCalls += m.billedCalls;
    b.unpricedCalls += m.unpricedCalls;
    b.cacheSavedUsd += m.cacheSavedUsd;
    b.pricedCalls += m.pricedCalls;
    b.inputCostUsd += m.inputCostUsd;
    b.cacheCreationCostUsd += m.cacheCreationCostUsd;
    b.cacheReadCostUsd += m.cacheReadCostUsd;
    b.outputCostUsd += m.outputCostUsd;
    if (m.summaryModelKey && !b.summaryModelKey) b.summaryModelKey = m.summaryModelKey;
  };
  let iter = null;
  try {
    if (typeof stmt.iterate === 'function') {
      iter = stmt.iterate();
      for (let step = iter.next(); !step.done; step = iter.next()) {
        processRow(step.value);
      }
      iter = null;
    } else {
      const rows = stmt.all();
      for (let i = 0; i < rows.length; i++) {
        processRow(rows[i]);
      }
    }
  } finally {
    closeSqliteIteratorSafe(iter);
  }
  db.exec('DELETE FROM daily_account_rollup');
  const ins = db.prepare(`
    INSERT INTO daily_account_rollup (
      date, account_scope_key, source, model_key,
      calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, total_tokens,
      cost_usd, billed_calls, unpriced_calls, updated_at,
      cache_saved_usd, priced_calls, input_cost_usd, cache_creation_cost_usd, cache_read_cost_usd, output_cost_usd, summary_model_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const b of buckets.values()) {
    ins.run(
      b.date,
      b.accountScopeKey,
      b.source,
      b.modelKey,
      b.calls,
      b.inputTokens,
      b.cacheWriteTokens,
      b.cacheReadTokens,
      b.outputTokens,
      b.totalTokens,
      b.costUsd,
      b.billedCalls,
      b.unpricedCalls,
      nowMs,
      b.cacheSavedUsd,
      b.pricedCalls,
      b.inputCostUsd,
      b.cacheCreationCostUsd,
      b.cacheReadCostUsd,
      b.outputCostUsd,
      b.summaryModelKey || ''
    );
  }
  try {
    db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
      'rollup_cost_breakdown_ready',
      resolver ? '1' : '0'
    );
    if (registeredPricingSigGetter) {
      const nextSig = String(registeredPricingSigGetter() || '');
      let existingSig = '';
      try {
        const row = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('rollup_pricing_sig');
        existingSig = row && typeof row.value === 'string' ? row.value : '';
      } catch { }
      if (!isPlaceholderPricingSig(nextSig) || !existingSig || isPlaceholderPricingSig(existingSig)) {
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
          'rollup_pricing_sig',
          nextSig
        );
      }
    }
  } catch { }
  return buckets.size;
}

function scoreCallRecordCompleteness(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  let score = 0;
  const status = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : '';
  const dateSource = typeof obj.dateSource === 'string' ? obj.dateSource.trim().toLowerCase() : '';
  const isProv = isProvisionalCallRecord(obj);
  if (status === 'final') score += isProv ? 5 : 40;
  if (!isProv) {
    score += 20;
    if (dateSource === 'transcript' && hasCallDateOrTimestamp(obj)) score += 15;
  }
  if (obj.accountScopeKey && obj.accountAttributionConfidence !== 'unattributed') score += 25;
  if (obj.responseId) score += 15;
  if (obj.modelExactId || obj.model) score += 10;
  const metrics = getCallTokenTieBreakMetrics(obj);
  if (metrics.totalTokens > 0) score += 10;
  if (Number(obj.costUSD || obj.costUsd || 0) > 0) score += 8;
  if (obj.created_at || Number(obj.timestamp || 0) > 0) score += 6;
  return score;
}

function needsSqliteV2SelfHeal(meta) {
  if (!meta || typeof meta !== 'object') return true;
  if (meta.schema_version && !isSupportedLedgerSchemaVersion(meta.schema_version)) return false;
  return (
    meta.schema_version !== CURRENT_LEDGER_SCHEMA_VERSION
    || meta.v2_dedup_applied !== '1'
    || meta.rollup_ready !== '1'
    || meta.v2_response_id_backfill_ver !== CURRENT_RESPONSE_ID_BACKFILL_VERSION
  );
}

function ensureSqliteV2MigrationInDb(db, opts = undefined) {
  const meta = readLedgerSqliteMetaMap(db);
  if (meta.schema_version && !isSupportedLedgerSchemaVersion(meta.schema_version)) {
    return { migrated: false, backfilledResponseIds: 0, deduplicatedGroups: 0, deduplicatedRowsRemoved: 0 };
  }
  if (!needsSqliteV2SelfHeal(meta)) {
    try {
      db.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;');
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_source_response_uniq
          ON calls(source, response_id)
          WHERE response_id IS NOT NULL AND response_id != '';
      `);
    } catch { }
    const expectedPricingSig = registeredPricingSigGetter ? String(registeredPricingSigGetter() || '') : '';
    const needsRollupBreakdown = Boolean(
      !(opts && opts.deferRollupBreakdown === true)
      && typeof registeredCostDetailResolver === 'function'
      && (
        meta.rollup_cost_breakdown_ready !== '1'
        || shouldPricingSigTriggerRebuild(meta.rollup_pricing_sig, expectedPricingSig)
      )
    );
    if (needsRollupBreakdown) {
      let inLocalRollupTx = false;
      try {
        db.exec('BEGIN IMMEDIATE');
        inLocalRollupTx = true;
      } catch (txErr) {
        if (!/within a transaction/i.test(String(txErr && txErr.message || ''))) throw txErr;
      }
      try {
        rebuildDailyAccountRollupInDb(db, Date.now());
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run('rollup_ready', '1');
        bumpCallsWriteRevInDb(db);
        if (inLocalRollupTx) db.exec('COMMIT');
        return { migrated: true, rebuiltRollupBreakdown: true, backfilledResponseIds: 0, deduplicatedGroups: 0, deduplicatedRowsRemoved: 0 };
      } catch (rollupErr) {
        if (inLocalRollupTx) { try { db.exec('ROLLBACK'); } catch { } }
        throw rollupErr;
      }
    }
    return { migrated: false, backfilledResponseIds: 0, deduplicatedGroups: 0, deduplicatedRowsRemoved: 0 };
  }

  let backfilledResponseIds = 0;
  let deduplicatedGroups = 0;
  let deduplicatedRowsRemoved = 0;
  let inLocalTx = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    inLocalTx = true;
  } catch (txBeginErr) {
    if (!/within a transaction/i.test(String(txBeginErr && txBeginErr.message || ''))) {
      throw txBeginErr;
    }
  }

  try {
    db.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
    db.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;');
    db.exec(`
      UPDATE calls
      SET source = CASE
        WHEN LOWER(TRIM(COALESCE(source, ''))) = 'cli' THEN 'cli'
        WHEN LOWER(TRIM(COALESCE(source, ''))) = 'ide' THEN 'ide'
        ELSE 'desktop'
      END
      WHERE source IS NULL OR source NOT IN ('cli', 'ide', 'desktop');
    `);

    const selNullBatch = db.prepare(
      `SELECT rowid, ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE rowid > ? AND (response_id IS NULL OR response_id = '') ORDER BY rowid ASC LIMIT 2000`
    );
    const updRespFull = db.prepare(
      'UPDATE calls SET response_id = ?, cascade_id_lower = ?, step_index = ?, source = ?, account_scope_key = ?, date = ?, timestamp = ?, model_exact_id = ?, payload = ?, input_tokens = ?, cache_read_tokens = ?, output_tokens = ?, cost_usd = ?, cache_saved_usd = ?, allow_stored_cost = ?, is_in_flight = ?, fast_eligible = ?, pricing_date = ?, cache_write_tokens = ?, is_priced = ?, is_unattributed = ?, has_speed_metrics = ? WHERE call_key = ?'
    );
    let lastNullRowid = 0;
    while (true) {
      const batchRows = selNullBatch.all(lastNullRowid);
      if (!Array.isArray(batchRows) || batchRows.length === 0) break;
      for (let i = 0; i < batchRows.length; i += 1) {
        const r = batchRows[i];
        lastNullRowid = Number(r.rowid || lastNullRowid);
        const obj = parseCallRowFromDb(r);
        if (!obj) continue;
        const extracted = extractCanonicalResponseId(r.call_key, obj);
        if (extracted) {
          if (!obj.responseId) obj.responseId = extracted;
          const cols = extractSqliteCallRowFullColumns(r.call_key, obj);
          updRespFull.run(
            cols[1], cols[2], cols[3], cols[4], cols[5], cols[6], cols[7], cols[8], cols[9],
            cols[10], cols[11], cols[12], cols[13], cols[14], cols[15], cols[16], cols[17], cols[18],
            cols[19], cols[20], cols[21], cols[22],
            cols[0]
          );
          backfilledResponseIds += 1;
        }
      }
      if (batchRows.length < 2000) break;
    }

    const dupGroups = db.prepare(`
      SELECT source, response_id, COUNT(*) AS cnt
      FROM calls
      WHERE response_id IS NOT NULL AND response_id != ''
      GROUP BY source, response_id
      HAVING cnt > 1
    `).all();

    if (dupGroups.length > 0) {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_calls_source_response_tmp
          ON calls(source, response_id)
          WHERE response_id IS NOT NULL AND response_id != '';
      `);
      try {
        const selGroup = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''`);
        const updRow = db.prepare(
          'UPDATE calls SET response_id = ?, cascade_id_lower = ?, step_index = ?, source = ?, account_scope_key = ?, date = ?, timestamp = ?, model_exact_id = ?, payload = ?, input_tokens = ?, cache_read_tokens = ?, output_tokens = ?, cost_usd = ?, cache_saved_usd = ?, allow_stored_cost = ?, is_in_flight = ?, fast_eligible = ?, pricing_date = ?, cache_write_tokens = ?, is_priced = ?, is_unattributed = ?, has_speed_metrics = ? WHERE call_key = ?'
        );
        const delRow = db.prepare('DELETE FROM calls WHERE call_key = ?');
        for (let i = 0; i < dupGroups.length; i++) {
          const g = dupGroups[i];
          const rows = selGroup.all(g.source, g.response_id);
          if (rows.length <= 1) continue;
          deduplicatedGroups += 1;
          const parsed = rows.map((r) => {
            const obj = parseCallRowFromDb(r) || {};
            return buildDuplicateCallCandidate(r.call_key, obj);
          });
          parsed.sort(compareDuplicateCallCandidates);
          let merged = parsed[0].obj;
          const canonicalKey = parsed[0].key;
          for (let j = 1; j < parsed.length; j++) {
            merged = mergeDuplicateResponseIdCallRecords(merged, parsed[j].obj);
            delRow.run(parsed[j].key);
            deduplicatedRowsRemoved += 1;
          }
          const cols = extractSqliteCallRowFullColumns(canonicalKey, merged);
          updRow.run(
            cols[1], cols[2], cols[3], cols[4], cols[5], cols[6], cols[7], cols[8], cols[9],
            cols[10], cols[11], cols[12], cols[13], cols[14], cols[15], cols[16], cols[17], cols[18],
            cols[19], cols[20], cols[21], cols[22],
            cols[0]
          );
        }
      } finally {
        try { db.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;'); } catch { }
      }
    }

    db.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;');
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_source_response_uniq
        ON calls(source, response_id)
        WHERE response_id IS NOT NULL AND response_id != '';
    `);

    const rollupRows = rebuildDailyAccountRollupInDb(db, Date.now());
    const metaStmt = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
    metaStmt.run('v2_dedup_applied', '1');
    metaStmt.run('rollup_ready', '1');
    metaStmt.run('v2_response_id_backfill_ver', CURRENT_RESPONSE_ID_BACKFILL_VERSION);
    if (isSupportedLedgerSchemaVersion(meta.schema_version) || Boolean(db.prepare('SELECT 1 FROM calls LIMIT 1').get())) {
      metaStmt.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
    }

    if (inLocalTx) db.exec('COMMIT');
    return {
      migrated: true,
      backfilledResponseIds,
      deduplicatedGroups,
      deduplicatedRowsRemoved,
      rollupRows
    };
  } catch (err) {
    if (inLocalTx) {
      try { db.exec('ROLLBACK'); } catch { }
    }
    throw err;
  }
}

function upsertCallRowWithDedupAndRollupInTx(db, stmts, callKey, callObj, nowMs, rollupDeltaMap = null) {
  if (!callKey || !callObj || typeof callObj !== 'object') return null;
  const cols = extractSqliteCallRowFullColumns(callKey, callObj);
  const responseId = cols[1];
  const source = cols[4];

  const existingByKey = stmts.selectByKey.get(callKey);
  const oldByKeyObj = existingByKey ? parseCallRowFromDb(existingByKey) : null;

  let existingByResp = null;
  if (responseId) {
    existingByResp = stmts.selectBySourceResp.get(source, responseId);
  }

  const recordRollupDelta = (obj, sign) => {
    if (rollupDeltaMap) {
      accumulateRollupDelta(rollupDeltaMap, obj, sign);
    } else {
      applyRollupDeltaInDb(stmts.upsertRollup, stmts.deleteEmptyRollup, obj, sign, nowMs);
    }
  };

  if (existingByResp && existingByResp.call_key && existingByResp.call_key !== callKey) {
    const primaryRow = existingByResp.payload !== undefined
      ? existingByResp
      : stmts.selectByKey.get(existingByResp.call_key);
    const primaryObj = (primaryRow ? parseCallRowFromDb(primaryRow) : null) || {};
    if (oldByKeyObj) {
      recordRollupDelta(oldByKeyObj, -1);
    }
    if (existingByKey) {
      stmts.deleteByKey.run(callKey);
    }
    recordRollupDelta(primaryObj, -1);
    const mergedObj = mergeDuplicateResponseIdCallRecords(primaryObj, callObj);
    const mergedCols = extractSqliteCallRowFullColumns(existingByResp.call_key, mergedObj);
    stmts.insertCall.run(...mergedCols);
    recordRollupDelta(mergedObj, 1);
    return {
      callKey: mergedCols[0],
      timestamp: mergedCols[7],
      effectiveKey: existingByResp.call_key,
      effectiveValue: mergedObj,
      droppedKey: callKey
    };
  }

  if (oldByKeyObj) {
    recordRollupDelta(oldByKeyObj, -1);
  }
  stmts.insertCall.run(...cols);
  recordRollupDelta(callObj, 1);
  return {
    callKey: cols[0],
    timestamp: cols[7],
    effectiveKey: callKey,
    effectiveValue: callObj,
    droppedKey: null
  };
}

function extractSqliteCallRowFullColumns(callKey, callObj) {
  const c = (callObj && typeof callObj === 'object' && !Array.isArray(callObj)) ? callObj : {};
  const responseId = extractCanonicalResponseId(callKey, c);
  const cascadeIdLower = typeof c.cascadeId === 'string' && c.cascadeId.trim() ? c.cascadeId.trim().toLowerCase() : null;
  const rawStep = c.stepIndex;
  const stepNum = (rawStep !== null && rawStep !== undefined && typeof rawStep !== 'boolean' && rawStep !== '')
    ? Number(rawStep)
    : NaN;
  const stepIndex = Number.isFinite(stepNum) && stepNum >= 0
    ? clampLedgerNonNegSafeInt(stepNum, MAX_LEDGER_STEP_INDEX)
    : null;
  const rawSource = typeof c.source === 'string' ? c.source.trim().toLowerCase() : '';
  const source = rawSource === 'cli' ? 'cli' : (rawSource === 'ide' ? 'ide' : 'desktop');
  const accountScopeKey = typeof c.accountScopeKey === 'string' && c.accountScopeKey.trim() ? c.accountScopeKey.trim() : null;
  const date = typeof c.date === 'string' && c.date.trim() ? c.date.trim() : '';
  let ts = 0;
  for (const cand of [c.timestamp, c.timestampMs, c.tsMs, c.recordedAtMs]) {
    if (cand === null || cand === undefined || typeof cand === 'boolean' || cand === '') continue;
    const clamped = clampLedgerTimestampMs(cand);
    if (clamped > 0) {
      ts = clamped;
      break;
    }
  }
  if (!Number.isFinite(ts) || ts <= 0) {
    const parsed = c.created_at ? Date.parse(c.created_at) : (c.createdAt ? Date.parse(c.createdAt) : (date ? Date.parse(date) : 0));
    ts = clampLedgerTimestampMs(parsed);
  }
  const modelExactId = typeof c.modelExactId === 'string' && c.modelExactId.trim()
    ? c.modelExactId.trim()
    : (typeof c.model === 'string' && c.model.trim() ? c.model.trim() : null);

  const inp =
    c.inputTokens != null && typeof c.inputTokens !== 'boolean' && Number.isFinite(Number(c.inputTokens))
      ? Math.max(0, Math.round(Number(c.inputTokens)))
      : 0;
  const rawCr = c.cacheReadTokens ?? c.cacheTokens;
  const cr =
    rawCr != null && typeof rawCr !== 'boolean' && Number.isFinite(Number(rawCr))
      ? Math.max(0, Math.round(Number(rawCr)))
      : 0;
  const outp =
    c.outputTokens != null && typeof c.outputTokens !== 'boolean' && Number.isFinite(Number(c.outputTokens))
      ? Math.max(0, Math.round(Number(c.outputTokens)))
      : 0;
  const allowStoredCost = c.isPriced === false ? 0 : 1;
  let storedCostUsd = 0;
  let storedCacheSavedUsd = 0;
  if (allowStoredCost === 1) {
    const directCost = c.costUsd != null && typeof c.costUsd !== 'boolean' ? Number(c.costUsd) : NaN;
    const upperCost = c.costUSD != null && typeof c.costUSD !== 'boolean' ? Number(c.costUSD) : NaN;
    if (Number.isFinite(directCost) && directCost >= 0) {
      storedCostUsd = directCost;
    } else if (Number.isFinite(upperCost) && upperCost >= 0 && (c.isPriced === true || upperCost > 0)) {
      storedCostUsd = upperCost;
    }
    const rawSaved = c.cacheSavingsUSD ?? c.cacheSavedUsd ?? c.savedUSD;
    if (
      (storedCostUsd > 0 || c.costUsd != null || c.isPriced === true) &&
      rawSaved != null &&
      typeof rawSaved !== 'boolean' &&
      Number.isFinite(Number(rawSaved)) &&
      Number(rawSaved) > 0
    ) {
      storedCacheSavedUsd = Number(rawSaved);
    }
  }

  const outStatus = String(c.outcomeStatus || '').trim().toLowerCase();
  const isInFlight = Boolean(
    c.isInFlight ||
      c.status === 'streaming' ||
      c.status === 'queued' ||
      c.status === 'pending' ||
      outStatus === 'streaming'
  )
    ? 1
    : 0;
  const isError =
    !isInFlight && Boolean(c.error || (outStatus && outStatus !== 'success' && outStatus !== 'final'));
  const hasComplex = Boolean(
    ts <= 0 ||
      rawSource === 'ide' ||
      c.inputIncludesCache === true ||
      c.uncachedInputTokens != null ||
      c.cacheCreationInputTokens != null ||
      c.cacheWriteTokens != null ||
      c.cache_creation_input_tokens != null ||
      c.cache_creation_tokens != null ||
      c.cacheWriteInputTokens != null ||
      c.cacheCreationTokens != null ||
      c.cacheWrite != null ||
      c.externalModel === true ||
      c.input_tokens != null ||
      c.input != null ||
      c.cache_read_tokens != null ||
      c.cached != null ||
      c.output_tokens != null ||
      c.output != null ||
      (typeof c.modelKey === 'string' && c.modelKey.trim() && c.modelKey.trim() !== (modelExactId || '')) ||
      (typeof c.modelLabel === 'string' && c.modelLabel.trim() && !modelExactId)
  );
  const fastEligible = hasComplex ? 2 : inp + cr + outp > 0 || isError || isInFlight === 1 ? 1 : 0;
  const pricingDate =
    date && /^\d{4}-\d{2}-\d{2}/.test(date)
      ? date.slice(0, 10)
      : ts > 0
        ? formatLocalYmdFromMs(ts)
        : '2026-11-08';

  const rawCw =
    c.cacheCreationInputTokens
    ?? c.cache_creation_input_tokens
    ?? c.cache_creation_tokens
    ?? c.cacheWriteTokens
    ?? c.cacheWriteInputTokens
    ?? c.cacheCreationTokens
    ?? c.cache_write_tokens
    ?? c.cacheWrite;
  const cacheWriteTokens =
    rawCw != null && typeof rawCw !== 'boolean' && Number.isFinite(Number(rawCw))
      ? Math.max(0, Math.round(Number(rawCw)))
      : 0;
  const isPriced = c.isPriced === true ? 1 : 0;
  const rawAnyScope = String(c.accountScopeKey || c.accountEmail || c.email || '').trim().toLowerCase();
  const isUnattributed = (c.accountAttributionConfidence === 'unattributed' || !rawAnyScope || rawAnyScope === 'unattributed') ? 1 : 0;
  const hasSpeedMetrics = (c.durationSec != null || c.tps != null || c.ttftSec != null || c.streamingSec != null) ? 1 : 0;
  const rawDur = c.durationMs ?? c.duration_ms ?? c.elapsedMs ?? c.latencyMs;
  const durNum = (rawDur !== null && rawDur !== undefined && rawDur !== '' && typeof rawDur !== 'boolean')
    ? Number(rawDur)
    : NaN;
  const durationMs = Number.isFinite(durNum) && durNum > 0
    ? Math.min(86400000, Math.round(durNum))
    : 0;
  let reportFlags = 0;
  if (
    c.isSubagent === true
    || Boolean(c.subagentType)
    || Boolean(c.parentCascadeId)
    || Boolean(c.parentConversationId)
    || String(c.agentRole || '').trim().toLowerCase() === 'subagent'
    || (typeof c.role === 'string' && /subagent/i.test(c.role))
  ) {
    reportFlags |= CALL_REPORT_FLAGS.IS_SUBAGENT;
  }
  if (
    c.isQuotaAutoStartProbe === true
    || c.quotaAutoStartProbe === true
    || c.isSynthetic === true
    || c.synthetic === true
    || /^(?:synthetic|probe|autostart)[:_-]/i.test(String(callKey || c.callId || ''))
  ) {
    reportFlags |= CALL_REPORT_FLAGS.IS_EXCLUDED_PROBE_OR_SYNTHETIC;
  }
  const acctLow = accountScopeKey ? accountScopeKey.toLowerCase() : '';
  const confLow = typeof c.accountAttributionConfidence === 'string'
    ? c.accountAttributionConfidence.trim().toLowerCase()
    : '';
  if (
    c.forceUnattributed === true
    || confLow === 'unattributed'
    || !acctLow
    || acctLow === 'unattributed'
    || acctLow === '__unattributed__'
  ) {
    reportFlags |= CALL_REPORT_FLAGS.IS_UNATTRIBUTED_CONFIDENCE;
  }
  if (
    c.externalModel === true
    || c.isExternalModel === true
    || String(c.providerKind || '').trim().toLowerCase() === 'external'
    || acctLow === 'external'
  ) {
    reportFlags |= CALL_REPORT_FLAGS.IS_EXTERNAL_MODEL;
  }
  if (rawSource === 'ide') {
    reportFlags |= CALL_REPORT_FLAGS.IS_IDE_SOURCE;
  }
  if (
    c.inputIncludesCache === true
    || c.uncachedInputTokens != null
    || c.input_tokens != null
    || c.input != null
    || c.cache_read_tokens != null
    || c.cached != null
    || c.output_tokens != null
    || c.output != null
    || (typeof c.modelKey === 'string' && c.modelKey.trim() && c.modelKey.trim() !== (modelExactId || ''))
    || (typeof c.modelLabel === 'string' && c.modelLabel.trim() && !modelExactId)
  ) {
    reportFlags |= CALL_REPORT_FLAGS.NEEDS_PAYLOAD_TOKEN_NORM;
  }
  let effectiveCacheSavedUsd = storedCacheSavedUsd;
  if (
    allowStoredCost === 1 &&
    isInFlight === 0 &&
    isPriced === 1 &&
    storedCostUsd > 0 &&
    cr > 0 &&
    !(effectiveCacheSavedUsd > 0) &&
    date &&
    modelExactId &&
    typeof registeredCostDetailResolver === 'function'
  ) {
    try {
      const det = registeredCostDetailResolver({
        model: modelExactId,
        modelExactId,
        inputTokens: inp,
        cacheCreationInputTokens: cacheWriteTokens,
        cacheReadTokens: cr,
        outputTokens: outp,
        costUsd: storedCostUsd,
        date
      });
      if (det && Number.isFinite(Number(det.cacheSavingsUsd)) && Number(det.cacheSavingsUsd) >= 0) {
        effectiveCacheSavedUsd = Number(det.cacheSavingsUsd);
      }
    } catch { }
  }

  const compactPayload = compactCallPayloadForSqlite(c, {
    callKey,
    responseId,
    cascadeIdLower,
    stepIndex,
    source,
    accountScopeKey,
    date,
    ts,
    modelExactId,
    cr,
    storedCostUsd,
    effectiveCacheSavedUsd,
    cacheWriteTokens,
    isPriced
  });

  return [
    callKey,
    responseId,
    cascadeIdLower,
    stepIndex,
    source,
    accountScopeKey,
    date,
    ts,
    modelExactId,
    compactPayload,
    inp,
    cr,
    outp,
    storedCostUsd,
    effectiveCacheSavedUsd,
    allowStoredCost,
    isInFlight,
    fastEligible,
    pricingDate,
    cacheWriteTokens,
    isPriced,
    isUnattributed,
    hasSpeedMetrics,
    durationMs,
    reportFlags
  ];
}

function extractSqliteCallRowColumns(callKey, callObj) {
  return extractSqliteCallRowFullColumns(callKey, callObj).slice(0, 10);
}

function needsCallsCacheSavedBackfill(meta) {
  if (!meta || typeof meta !== 'object') return false;
  if (typeof registeredCostDetailResolver !== 'function') return false;
  const sig = registeredPricingSigGetter ? String(registeredPricingSigGetter() || '') : '';
  if (sig) return shouldPricingSigTriggerRebuild(meta.calls_cache_saved_pricing_sig, sig);
  return meta.calls_cache_saved_backfilled !== '1';
}

function backfillCallsCacheSavedInDb(db, meta, opts = {}, remainingBudget = Infinity) {
  if (typeof registeredCostDetailResolver !== 'function') {
    return { complete: true, updated: 0 };
  }
  const currentSig = registeredPricingSigGetter ? String(registeredPricingSigGetter() || '') : '';
  const prevSig = String((meta && meta.calls_cache_saved_pricing_sig) || '');
  const forceSaved = opts.forceBackfill === true || opts.forceCacheSavedBackfill === true;
  const sigNeedsRebuild = currentSig ? shouldPricingSigTriggerRebuild(prevSig, currentSig) : false;
  const needSaved = forceSaved || (currentSig ? sigNeedsRebuild : (!meta || meta.calls_cache_saved_backfilled !== '1'));
  if (!needSaved) {
    return { complete: true, updated: 0 };
  }
  const eligibleSql = "allow_stored_cost = 1 AND is_in_flight = 0 AND is_priced = 1 AND cost_usd > 0 AND date IS NOT NULL AND date != '' AND model_exact_id IS NOT NULL AND model_exact_id != ''";
  const rescanAllPositive = Boolean(forceSaved || (prevSig && sigNeedsRebuild));
  const whereExtra = rescanAllPositive ? '' : ' AND (cache_saved_usd IS NULL OR cache_saved_usd <= 0)';
  const selectStmt = db.prepare(
    `SELECT rowid, call_key, date, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd FROM calls WHERE rowid > ? AND cache_read_tokens > 0${whereExtra} AND ${eligibleSql} ORDER BY rowid ASC LIMIT ?`
  );
  const sampleModelStmt = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE model_exact_id = ? LIMIT 1`);
  const sampleModelByExactId = new Map();
  const resolveSampleModelName = (exactId) => {
    if (!exactId || !/^model_placeholder_/i.test(exactId)) return exactId;
    if (sampleModelByExactId.has(exactId)) return sampleModelByExactId.get(exactId);
    let resolvedName = exactId;
    try {
      const sRow = sampleModelStmt.get(exactId);
      const parsed = sRow ? parseCallRowFromDb(sRow) : null;
      if (parsed && typeof parsed.model === 'string' && parsed.model.trim()) {
        resolvedName = parsed.model.trim();
      }
    } catch { }
    sampleModelByExactId.set(exactId, resolvedName);
    return resolvedName;
  };
  const updateStmt = db.prepare('UPDATE calls SET cache_saved_usd = ? WHERE call_key = ?');
  const setMeta = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
  const delMeta = db.prepare('DELETE FROM ledger_meta WHERE key = ?');
  const chunkSize = 1000;
  const savedCursorSig = String((meta && meta.calls_cache_saved_backfill_sig) || '');
  const savedCursorRowid = Number(meta && meta.calls_cache_saved_backfill_rowid);
  let lastRowid = (!forceSaved && savedCursorSig === currentSig && Number.isFinite(savedCursorRowid) && savedCursorRowid > 0)
    ? Math.trunc(savedCursorRowid)
    : 0;
  let scanned = 0;
  let updated = 0;
  const markDone = () => {
    setMeta.run('calls_cache_saved_backfilled', '1');
    if (currentSig && (!isPlaceholderPricingSig(currentSig) || !prevSig || isPlaceholderPricingSig(prevSig))) {
      setMeta.run('calls_cache_saved_pricing_sig', currentSig);
    }
    delMeta.run('calls_cache_saved_backfill_rowid');
    delMeta.run('calls_cache_saved_backfill_sig');
  };
  const saveProgress = () => {
    if (lastRowid > 0) {
      setMeta.run('calls_cache_saved_backfill_rowid', String(lastRowid));
      setMeta.run('calls_cache_saved_backfill_sig', currentSig);
    }
  };
  const applyRows = (rows) => {
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      lastRowid = Number(r.rowid || lastRowid);
      let nextSaved = 0;
      try {
        const det = registeredCostDetailResolver({
          model: resolveSampleModelName(r.model_exact_id),
          modelExactId: r.model_exact_id,
          inputTokens: Number(r.input_tokens) || 0,
          cacheCreationInputTokens: Number(r.cache_write_tokens) || 0,
          cacheReadTokens: Number(r.cache_read_tokens) || 0,
          outputTokens: Number(r.output_tokens) || 0,
          costUsd: Number(r.cost_usd) || 0,
          date: r.date || ''
        });
        if (det && Number.isFinite(Number(det.cacheSavingsUsd)) && Number(det.cacheSavingsUsd) >= 0) {
          nextSaved = Number(det.cacheSavingsUsd);
        }
      } catch {
        continue;
      }
      const prevVal = r.cache_saved_usd == null ? null : Number(r.cache_saved_usd);
      if (prevVal === null || Math.abs(prevVal - nextSaved) > 1e-12) {
        updateStmt.run(nextSaved, r.call_key);
        updated += 1;
      }
    }
  };
  while (scanned < remainingBudget) {
    const take = Math.min(chunkSize, remainingBudget - scanned);
    const rows = selectStmt.all(lastRowid, take);
    if (!rows || rows.length === 0) {
      markDone();
      return { complete: true, updated, scanned };
    }
    let began = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      began = true;
    } catch (txErr) {
      if (!/within a transaction/i.test(String((txErr && txErr.message) || ''))) throw txErr;
    }
    try {
      applyRows(rows);
      scanned += rows.length;
      if (rows.length < take) {
        markDone();
        if (began) db.exec('COMMIT');
        return { complete: true, updated, scanned };
      }
      if (scanned >= remainingBudget) {
        saveProgress();
      }
      if (began) db.exec('COMMIT');
    } catch (err) {
      if (began) { try { db.exec('ROLLBACK'); } catch { } }
      throw err;
    }
  }
  const rem = selectStmt.get(lastRowid, 1);
  if (!rem) {
    markDone();
    return { complete: true, updated, scanned };
  }
  saveProgress();
  return { complete: false, updated, scanned };
}

function backfillWave1CallColumnsInDb(db, opts = {}) {
  const meta = readLedgerSqliteMetaMap(db);
  const maxRows = resolveEffectiveBackfillRowBudget(opts);
  let updated = 0;
  let wave1Complete = meta.calls_wave1_cols_ready === '1' && meta.calls_report_flags_ready === '1' && !opts.forceBackfill;
  if (!wave1Complete) {
    const chunkSize = 1000;
    const selectMissing = db.prepare(
      `SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE cache_write_tokens IS NULL OR is_priced IS NULL OR is_unattributed IS NULL OR has_speed_metrics IS NULL OR report_flags IS NULL LIMIT ?`
    );
    const updateStmt = db.prepare(
      'UPDATE calls SET cache_write_tokens = ?, is_priced = ?, is_unattributed = ?, has_speed_metrics = ?, report_flags = ? WHERE call_key = ?'
    );
    const setReady = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
    while (updated < maxRows) {
      const take = Math.min(chunkSize, maxRows - updated);
      const rows = selectMissing.all(take);
      if (!rows || rows.length === 0) {
        setReady.run('calls_wave1_cols_ready', '1');
        setReady.run('calls_report_flags_ready', '1');
        wave1Complete = true;
        break;
      }
      let began = false;
      try {
        db.exec('BEGIN IMMEDIATE');
        began = true;
      } catch (txErr) {
        if (!/within a transaction/i.test(String((txErr && txErr.message) || ''))) throw txErr;
      }
      try {
        for (let i = 0; i < rows.length; i += 1) {
          const r = rows[i];
          const c = parseCallRowFromDb(r) || {};
          const cols = extractSqliteCallRowFullColumns(r.call_key, c);
          updateStmt.run(cols[19], cols[20], cols[21], cols[22], cols[24], r.call_key);
        }
        updated += rows.length;
        if (rows.length < take) {
          setReady.run('calls_wave1_cols_ready', '1');
          setReady.run('calls_report_flags_ready', '1');
          wave1Complete = true;
          if (began) db.exec('COMMIT');
          break;
        }
        if (began) db.exec('COMMIT');
      } catch (err) {
        if (began) { try { db.exec('ROLLBACK'); } catch { } }
        throw err;
      }
    }
    if (!wave1Complete && !selectMissing.get(1)) {
      setReady.run('calls_wave1_cols_ready', '1');
      setReady.run('calls_report_flags_ready', '1');
      wave1Complete = true;
    }
  }
  let savedComplete = true;
  let savedUpdated = 0;
  let savedScanned = 0;
  if (wave1Complete && opts.skipCacheSavedBackfill !== true) {
    const remBudget = Number.isFinite(maxRows) ? Math.max(0, maxRows - updated) : Infinity;
    const savedRes = backfillCallsCacheSavedInDb(db, meta, opts, remBudget);
    savedComplete = Boolean(savedRes.complete);
    savedUpdated = savedRes.updated || 0;
    savedScanned = savedRes.scanned || 0;
    updated += savedUpdated;
  }
  return {
    complete: Boolean(wave1Complete && savedComplete),
    wave1Complete,
    savedComplete,
    updated,
    savedUpdated,
    savedScanned,
    budgetRows: maxRows
  };
}

function cancelIdleLedgerBackfills() {
  let cancelled = 0;
  for (const entry of idleBackfillTimersByPath.values()) {
    try {
      clearTimeout(entry.timer);
      cancelled += 1;
    } catch { }
  }
  idleBackfillTimersByPath.clear();
  return cancelled;
}

function scheduleIdleLedgerBackfill(ledgerOrSqlitePath, opts = undefined) {
  const sqlitePath = resolveSqliteOrLedgerPath(ledgerOrSqlitePath);
  if (!sqlitePath || !fs.existsSync(sqlitePath)) {
    return { scheduled: false, reason: 'no_path' };
  }
  const key = normalizeSqliteEpochKey(sqlitePath);
  if (idleBackfillTimersByPath.has(key)) {
    return { scheduled: true, alreadyScheduled: true, sqlitePath };
  }
  const chunkRows = Number.isFinite(Number(opts?.maxBackfillRows)) && Number(opts.maxBackfillRows) > 0
    ? Math.trunc(Number(opts.maxBackfillRows))
    : ELECTRON_MAIN_BACKFILL_CHUNK_ROWS;
  const delayMs = Number.isFinite(Number(opts?.delayMs)) && Number(opts.delayMs) >= 0
    ? Math.trunc(Number(opts.delayMs))
    : IDLE_BACKFILL_RESUME_DELAY_MS;
  const busyTimeoutMs = Number.isFinite(Number(opts?.busyTimeoutMs)) && Number(opts.busyTimeoutMs) > 0
    ? Math.trunc(Number(opts.busyTimeoutMs))
    : 500;
  const timer = setTimeout(() => {
    idleBackfillTimersByPath.delete(key);
    try {
      const res = backfillCallsCacheSavedUsdSync(sqlitePath, {
        ...opts,
        maxBackfillRows: chunkRows,
        busyTimeoutMs
      });
      if (res && res.ok && res.complete === false) {
        scheduleIdleLedgerBackfill(sqlitePath, { ...opts, maxBackfillRows: chunkRows, delayMs, busyTimeoutMs });
      } else if (res && res.ok && res.complete === true) {
        const DatabaseSync = resolveSqliteDatabaseSync(opts);
        if (DatabaseSync && fs.existsSync(sqlitePath)) {
          const finDb = new DatabaseSync(sqlitePath);
          try {
            finDb.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
            const v2Fin = ensureSqliteV2MigrationInDb(finDb);
            if (v2Fin && v2Fin.migrated) {
              bumpSqliteWriteEpoch(sqlitePath);
              maybeCheckpointSqliteWalSync(finDb, sqlitePath, { busyTimeoutMs });
            }
          } finally {
            try { finDb.close(); } catch { }
          }
        }
      }
    } catch (err) {
      if (isSqliteBusyError(err)) {
        scheduleIdleLedgerBackfill(sqlitePath, {
          ...opts,
          maxBackfillRows: chunkRows,
          delayMs: Math.min(2000, Math.max(delayMs * 2, 250)),
          busyTimeoutMs
        });
      }
    }
  }, delayMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  idleBackfillTimersByPath.set(key, { timer, sqlitePath, chunkRows });
  return { scheduled: true, sqlitePath, chunkRows, delayMs };
}

function initLedgerSqliteSchema(db, opts = {}) {
  const sqlitePath = opts && typeof opts.sqlitePath === 'string' && opts.sqlitePath ? path.resolve(opts.sqlitePath) : '';
  const memoKey = sqlitePath ? normalizeSqliteEpochKey(sqlitePath) : '';
  const currentPricingSig = registeredPricingSigGetter ? String(registeredPricingSigGetter() || '') : '';
  let fileIno = 0;
  if (memoKey && !opts.force) {
    try {
      const st = fs.statSync(sqlitePath);
      if (st && st.isFile() && st.size > 0 && st.ino) fileIno = st.ino;
    } catch { }
    if (fileIno) {
      const cached = schemaInitMemoByPath.get(memoKey);
      let curDbSchemaVersion = -1;
      if (
        cached
        && cached.ino === fileIno
        && cached.schemaKey === CURRENT_SCHEMA_MEMO_KEY
        && cached.pricingSig === currentPricingSig
      ) {
        try {
          const svRow = db.prepare('PRAGMA schema_version').get();
          if (svRow && Number.isFinite(Number(svRow.schema_version))) {
            curDbSchemaVersion = Number(svRow.schema_version);
          }
        } catch { }
      }
      if (
        cached
        && cached.ino === fileIno
        && cached.schemaKey === CURRENT_SCHEMA_MEMO_KEY
        && cached.pricingSig === currentPricingSig
        && curDbSchemaVersion > 0
        && cached.dbSchemaVersion === curDbSchemaVersion
      ) {
        try {
          db.exec('PRAGMA busy_timeout = 5000;');
          db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`);
        } catch { }
        return null;
      }
    }
  }
  if (!opts.force && !memoKey && initializedDbHandles.has(db)) {
    return null;
  }
  try {
    const pageCountRow = db.prepare('PRAGMA page_count').get();
    if (!pageCountRow || Number(pageCountRow.page_count || 0) === 0) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
    }
  } catch { }
  let hadTsKeyIndex = false;
  try {
    hadTsKeyIndex = Boolean(
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_ts_key' LIMIT 1"
        )
        .get()
    );
  } catch {
    hadTsKeyIndex = false;
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA wal_autocheckpoint = 1000;
    PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};
    PRAGMA temp_store = MEMORY;
    CREATE TABLE IF NOT EXISTS ledger_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS calls (
      call_key TEXT PRIMARY KEY,
      response_id TEXT,
      cascade_id_lower TEXT,
      step_index INTEGER,
      source TEXT,
      account_scope_key TEXT,
      date TEXT,
      timestamp INTEGER,
      model_exact_id TEXT,
      payload TEXT NOT NULL,
      input_tokens INTEGER,
      cache_read_tokens INTEGER,
      output_tokens INTEGER,
      cost_usd REAL,
      cache_saved_usd REAL,
      allow_stored_cost INTEGER,
      is_in_flight INTEGER,
      fast_eligible INTEGER,
      pricing_date TEXT,
      cache_write_tokens INTEGER,
      is_priced INTEGER,
      is_unattributed INTEGER,
      has_speed_metrics INTEGER,
      duration_ms INTEGER,
      report_flags INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_calls_cascade_step ON calls(cascade_id_lower, step_index);
    CREATE INDEX IF NOT EXISTS idx_calls_response ON calls(response_id);
    CREATE INDEX IF NOT EXISTS idx_calls_date ON calls(date);
    CREATE INDEX IF NOT EXISTS idx_calls_source ON calls(source);
    DROP INDEX IF EXISTS idx_calls_ts;
    CREATE INDEX IF NOT EXISTS idx_calls_ts_key ON calls(timestamp, call_key);
    CREATE INDEX IF NOT EXISTS idx_calls_account_ts ON calls(account_scope_key, timestamp);
    CREATE INDEX IF NOT EXISTS idx_calls_account_lower_ts ON calls(LOWER(account_scope_key), timestamp);
    CREATE INDEX IF NOT EXISTS idx_calls_model ON calls(model_exact_id);

    CREATE TABLE IF NOT EXISTS daily_account_rollup (
      date TEXT NOT NULL,
      account_scope_key TEXT NOT NULL,
      source TEXT NOT NULL,
      model_key TEXT NOT NULL,
      calls INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      billed_calls INTEGER NOT NULL DEFAULT 0,
      unpriced_calls INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      cache_saved_usd REAL NOT NULL DEFAULT 0,
      priced_calls INTEGER NOT NULL DEFAULT 0,
      input_cost_usd REAL NOT NULL DEFAULT 0,
      cache_creation_cost_usd REAL NOT NULL DEFAULT 0,
      cache_read_cost_usd REAL NOT NULL DEFAULT 0,
      output_cost_usd REAL NOT NULL DEFAULT 0,
      summary_model_key TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (date, account_scope_key, source, model_key)
    );
    CREATE INDEX IF NOT EXISTS idx_dar_account_date ON daily_account_rollup(account_scope_key, date);

    CREATE TABLE IF NOT EXISTS quota_boundary_snapshots (
      snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_scope_key TEXT NOT NULL,
      pool_key TEXT NOT NULL,
      window_key TEXT NOT NULL,
      day_ymd TEXT NOT NULL,
      slot_idx INTEGER NOT NULL,
      trigger_kind TEXT NOT NULL,
      sampled_at_ms INTEGER NOT NULL,
      remaining_fraction REAL NOT NULL,
      precision_decimals INTEGER NOT NULL DEFAULT 0,
      reset_at_ms INTEGER,
      source TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_qbs_acct_pool_win_ts
      ON quota_boundary_snapshots(account_scope_key, pool_key, window_key, sampled_at_ms);
    CREATE INDEX IF NOT EXISTS idx_qbs_day
      ON quota_boundary_snapshots(account_scope_key, day_ymd, slot_idx);

    CREATE TABLE IF NOT EXISTS quota_slot_ledger (
      account_scope_key TEXT NOT NULL,
      pool_key TEXT NOT NULL,
      window_key TEXT NOT NULL,
      day_ymd TEXT NOT NULL,
      slot_idx INTEGER NOT NULL,
      consumed_pp REAL NOT NULL DEFAULT 0,
      sample_count INTEGER NOT NULL DEFAULT 0,
      start_fraction REAL,
      end_fraction REAL,
      min_precision_decimals INTEGER NOT NULL DEFAULT 0,
      estimated INTEGER NOT NULL DEFAULT 0,
      reset_crossed INTEGER NOT NULL DEFAULT 0,
      first_ts_ms INTEGER,
      last_ts_ms INTEGER,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (account_scope_key, pool_key, window_key, day_ymd, slot_idx)
    );
    CREATE INDEX IF NOT EXISTS idx_qsl_acct_win_day
      ON quota_slot_ledger(account_scope_key, window_key, day_ymd);

    CREATE TABLE IF NOT EXISTS quota_ledger_cursors (
      account_scope_key TEXT NOT NULL,
      pool_key TEXT NOT NULL,
      window_key TEXT NOT NULL,
      last_ts_ms INTEGER NOT NULL,
      last_fraction REAL NOT NULL,
      last_reset_at_ms INTEGER,
      last_precision_decimals INTEGER NOT NULL DEFAULT 0,
      cycle_min_fraction REAL,
      cycle_min_ts_ms INTEGER,
      cycle_min_precision_decimals INTEGER,
      PRIMARY KEY (account_scope_key, pool_key, window_key)
    );

    CREATE TABLE IF NOT EXISTS otlp_export_state (
      call_key TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'exported',
      exported_at_ms INTEGER NOT NULL,
      rejected_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_otlp_export_state_status
      ON otlp_export_state(status);

    CREATE TABLE IF NOT EXISTS annotation_configs (
      config_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      spec_json TEXT NOT NULL,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS request_annotations (
      annotation_id TEXT PRIMARY KEY,
      call_key TEXT NOT NULL DEFAULT '',
      cascade_id_lower TEXT NOT NULL DEFAULT '',
      step_index INTEGER,
      config_key TEXT NOT NULL DEFAULT 'user_feedback',
      score_name TEXT NOT NULL DEFAULT 'user_feedback',
      score_type TEXT NOT NULL DEFAULT 'categorical',
      boolean_value INTEGER,
      numeric_value REAL,
      string_value TEXT,
      labels_json TEXT NOT NULL DEFAULT '[]',
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'ui',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_req_ann_call_key
      ON request_annotations(call_key);
    CREATE INDEX IF NOT EXISTS idx_req_ann_cascade_step
      ON request_annotations(cascade_id_lower, step_index);
    CREATE INDEX IF NOT EXISTS idx_req_ann_config
      ON request_annotations(config_key);
    CREATE INDEX IF NOT EXISTS idx_req_ann_updated
      ON request_annotations(updated_at_ms);
  `);
  if (!hadTsKeyIndex) {
    const hasNullTimestamp = db
      .prepare('SELECT 1 FROM calls WHERE timestamp IS NULL LIMIT 1')
      .get();
    if (hasNullTimestamp) {
      db.exec('UPDATE calls SET timestamp = 0 WHERE timestamp IS NULL;');
    }
  }
  const seedNowMs = Date.now();
  const defaultUserFeedbackSpec = JSON.stringify({
    boolean: {
      enabled: true,
      positiveLabel: 'thumbs_up',
      negativeLabel: 'thumbs_down'
    },
    numeric: {
      enabled: true,
      min: 1,
      max: 5,
      step: 1
    },
    categorical: {
      enabled: true,
      options: ['hallucination', 'wrong_tool', 'slow', 'incomplete', 'helpful', 'accurate']
    }
  });
  db.prepare(
    `
    INSERT OR IGNORE INTO annotation_configs (
      config_key, name, kind, description, spec_json, is_builtin, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  `
  ).run(
    'user_feedback',
    'User Feedback',
    'composite',
    'Built-in rubric with thumbs up/down, 1-5 numeric rating, and categorical failure/quality labels.',
    defaultUserFeedbackSpec,
    seedNowMs,
    seedNowMs
  );
  const cursorCols = new Set(
    db.prepare('PRAGMA table_info(quota_ledger_cursors)').all().map(r => r && r.name).filter(Boolean)
  );
  const addCursorColIfMissing = (name, typeSql) => {
    if (cursorCols.has(name)) return;
    try {
      db.exec(`ALTER TABLE quota_ledger_cursors ADD COLUMN ${name} ${typeSql};`);
    } catch (err) {
      if (!/duplicate column/i.test(String(err && err.message || ''))) throw err;
    }
  };
  addCursorColIfMissing('cycle_min_fraction', 'REAL');
  addCursorColIfMissing('cycle_min_ts_ms', 'INTEGER');
  addCursorColIfMissing('cycle_min_precision_decimals', 'INTEGER');

  const callCols = new Set(
    db.prepare('PRAGMA table_info(calls)').all().map((r) => r && r.name).filter(Boolean)
  );
  const addCallColIfMissing = (name, typeSql) => {
    if (callCols.has(name)) return;
    try {
      db.exec(`ALTER TABLE calls ADD COLUMN ${name} ${typeSql};`);
      callCols.add(name);
    } catch (err) {
      if (!/duplicate column/i.test(String((err && err.message) || ''))) throw err;
    }
  };
  addCallColIfMissing('input_tokens', 'INTEGER');
  addCallColIfMissing('cache_read_tokens', 'INTEGER');
  addCallColIfMissing('output_tokens', 'INTEGER');
  addCallColIfMissing('cost_usd', 'REAL');
  addCallColIfMissing('cache_saved_usd', 'REAL');
  addCallColIfMissing('allow_stored_cost', 'INTEGER');
  addCallColIfMissing('is_in_flight', 'INTEGER');
  addCallColIfMissing('fast_eligible', 'INTEGER');
  addCallColIfMissing('pricing_date', 'TEXT');
  addCallColIfMissing('cache_write_tokens', 'INTEGER');
  addCallColIfMissing('is_priced', 'INTEGER');
  addCallColIfMissing('is_unattributed', 'INTEGER');
  addCallColIfMissing('has_speed_metrics', 'INTEGER');
  addCallColIfMissing('duration_ms', 'INTEGER');
  addCallColIfMissing('report_flags', 'INTEGER');
  const rollupCols = new Set(
    db.prepare('PRAGMA table_info(daily_account_rollup)').all().map((r) => r && r.name).filter(Boolean)
  );
  const addRollupColIfMissing = (name, typeSql) => {
    if (rollupCols.has(name)) return;
    try {
      db.exec(`ALTER TABLE daily_account_rollup ADD COLUMN ${name} ${typeSql};`);
      rollupCols.add(name);
    } catch (err) {
      if (!/duplicate column/i.test(String((err && err.message) || ''))) throw err;
    }
  };
  addRollupColIfMissing('cache_saved_usd', 'REAL NOT NULL DEFAULT 0');
  addRollupColIfMissing('priced_calls', 'INTEGER NOT NULL DEFAULT 0');
  addRollupColIfMissing('input_cost_usd', 'REAL NOT NULL DEFAULT 0');
  addRollupColIfMissing('cache_creation_cost_usd', 'REAL NOT NULL DEFAULT 0');
  addRollupColIfMissing('cache_read_cost_usd', 'REAL NOT NULL DEFAULT 0');
  addRollupColIfMissing('output_cost_usd', 'REAL NOT NULL DEFAULT 0');
  addRollupColIfMissing('summary_model_key', "TEXT NOT NULL DEFAULT ''");
  db.exec('DROP INDEX IF EXISTS idx_calls_cascade;');
  db.exec('DROP INDEX IF EXISTS idx_calls_account;');
  db.exec('DROP INDEX IF EXISTS idx_dar_date;');
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_calls_inflight ON calls(is_in_flight) WHERE is_in_flight = 1;'
  );
  const existingSpeedIdx = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_has_speed_metrics'"
  ).get();
  const desiredSpeedIdxSql = "CREATE INDEX IF NOT EXISTS idx_calls_has_speed_metrics ON calls(LOWER(COALESCE(model_exact_id, ''))) WHERE has_speed_metrics = 1;";
  if (!existingSpeedIdx || !String(existingSpeedIdx.sql || '').includes('LOWER(COALESCE(model_exact_id')) {
    db.exec('DROP INDEX IF EXISTS idx_calls_has_speed_metrics;');
  }
  db.exec(desiredSpeedIdxSql);
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_calls_unpriced ON calls(call_key) WHERE is_priced = 0;'
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_calls_missing_cache_saved ON calls(timestamp) WHERE cache_read_tokens > 0 AND (cache_saved_usd IS NULL OR cache_saved_usd <= 0);'
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_calls_window_agg_cov ON calls(timestamp, account_scope_key, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd) WHERE is_unattributed = 0 AND account_scope_key IS NOT NULL AND account_scope_key != '' AND allow_stored_cost = 1 AND is_in_flight = 0 AND is_priced = 1 AND cost_usd > 0 AND date IS NOT NULL AND date != '' AND model_exact_id IS NOT NULL AND model_exact_id != '';"
  );
  db.exec(
    'DROP INDEX IF EXISTS idx_calls_summary_exceptions;'
  );
  const existingExcIdx = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_summary_exceptions_v2'"
  ).get();
  const desiredExcIdxSql = "CREATE INDEX IF NOT EXISTS idx_calls_summary_exceptions_v2 ON calls(account_scope_key, timestamp) WHERE allow_stored_cost = 0 OR is_in_flight = 1 OR is_priced != 1 OR cost_usd <= 0 OR date IS NULL OR date = '' OR timestamp IS NULL OR timestamp <= 0 OR model_exact_id IS NULL OR model_exact_id = '' OR (is_unattributed = 0 AND (account_scope_key IS NULL OR account_scope_key = ''));";
  if (!existingExcIdx || !String(existingExcIdx.sql || '').includes('model_exact_id IS NULL')) {
    db.exec('DROP INDEX IF EXISTS idx_calls_summary_exceptions_v2;');
  }
  db.exec(desiredExcIdxSql);
  let wave1BackfillComplete = false;
  if (opts && opts.skipWave1Backfill !== true) {
    try {
      const bfRes = backfillWave1CallColumnsInDb(db, opts);
      wave1BackfillComplete = Boolean(bfRes && bfRes.complete);
      if (!wave1BackfillComplete && sqlitePath && opts?.scheduleBackgroundBackfill !== false) {
        const nextChunk = Number.isFinite(Number(bfRes?.budgetRows)) && Number(bfRes.budgetRows) > 0
          ? Number(bfRes.budgetRows)
          : ELECTRON_MAIN_BACKFILL_CHUNK_ROWS;
        scheduleIdleLedgerBackfill(sqlitePath, {
          maxBackfillRows: nextChunk,
          delayMs: opts?.idleBackfillDelayMs
        });
      }
    } catch {
      wave1BackfillComplete = false;
    }
  }
  const skippedV2 = Boolean(opts && opts.skipV2Migration === true);
  const v2Ret = skippedV2
    ? null
    : ensureSqliteV2MigrationInDb(db, {
      deferRollupBreakdown: Boolean(opts?.skipWave1Backfill !== true && !wave1BackfillComplete)
    });
  if (!skippedV2 && opts?.skipWave1Backfill !== true && wave1BackfillComplete) {
    initializedDbHandles.add(db);
    if (memoKey) {
      try {
        const st = fs.statSync(sqlitePath);
        if (st && st.isFile() && st.size > 0 && st.ino) {
          let postDbSchemaVersion = 0;
          try {
            const svRow = db.prepare('PRAGMA schema_version').get();
            if (svRow && Number.isFinite(Number(svRow.schema_version))) {
              postDbSchemaVersion = Number(svRow.schema_version);
            }
          } catch { }
          if (postDbSchemaVersion > 0) {
            schemaInitMemoByPath.set(memoKey, {
              ino: st.ino,
              schemaKey: CURRENT_SCHEMA_MEMO_KEY,
              dbSchemaVersion: postDbSchemaVersion,
              pricingSig: currentPricingSig
            });
          }
        }
      } catch { }
    }
  }
  return v2Ret;
}

function withPricingDatabaseSync(ledgerJsonPath, readOnly, action, options = undefined) {
  let rawPath = ledgerJsonPath;
  let isReadOnly = Boolean(readOnly);
  let callback = action;
  let opts;
  if (rawPath && typeof rawPath === 'object') {
    if (typeof readOnly === 'function') {
      opts = resolveSqliteCallOptions(action, rawPath);
      isReadOnly = Boolean(opts.readOnly);
      callback = readOnly;
    } else {
      opts = resolveSqliteCallOptions(options, rawPath);
    }
    rawPath = '';
  } else if (readOnly && typeof readOnly === 'object' && typeof action === 'function') {
    opts = resolveSqliteCallOptions(options, readOnly);
    isReadOnly = Boolean(opts.readOnly);
  } else {
    opts = resolveSqliteCallOptions(options);
  }

  const injectedDb = extractInjectedSqliteDbHandle(opts);
  const DatabaseSync = resolveSqliteDatabaseSync(opts);
  if (!injectedDb && !DatabaseSync) return { ok: false, reason: 'sqlite_unavailable' };
  const { resolvedJsonPath, sqlitePath } = resolveSqliteTargetPathWithOptions(rawPath, opts);
  if (!injectedDb) {
    if (!sqlitePath) return { ok: false, reason: 'no_ledger' };
    if (!isReadOnly) {
      assertSafeWriteTarget(sqlitePath, opts);
      if (resolvedJsonPath) {
        const ready = ensureSqliteLedgerMigratedSync(resolvedJsonPath, { ...opts, force: true, readOnly: false });
        if (!ready.ok) return { ok: false, reason: ready.reason || 'migration_failed' };
      } else {
        const dir = path.dirname(sqlitePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      }
    } else if (!fs.existsSync(sqlitePath)) {
      return { ok: false, reason: 'no_ledger' };
    }
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  return withSqliteBusyRetrySync(() => {
    const ownsDb = !injectedDb;
    const db = injectedDb || new DatabaseSync(sqlitePath, { readOnly: isReadOnly });
    try {
      if (!isReadOnly) initLedgerSqliteSchema(db, { sqlitePath });
      db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
      if (!isReadOnly) {
        try { db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`); } catch { }
      }
      db.exec(isReadOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const result = callback(db);
        db.exec('COMMIT');
        if (!isReadOnly && sqlitePath) {
          bumpSqliteWriteEpoch(sqlitePath, { touchCallsEpoch: opts.touchCallsEpoch === true });
          maybeCheckpointSqliteWalSync(db, sqlitePath);
        }
        return result;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { }
        throw err;
      }
    } finally {
      if (ownsDb) {
        try { db.close(); } catch { }
      }
    }
  }, opts);
}

function readLedgerSqliteMetaMap(db) {
  const meta = Object.create(null);
  try {
    const rows = db.prepare('SELECT key, value FROM ledger_meta').all();
    for (let i = 0; i < rows.length; i++) {
      meta[rows[i].key] = rows[i].value;
    }
  } catch (err) {
    if (isSqliteBusyError(err)) throw err;
  }
  return meta;
}

function isEmptyLedgerField(val) {
  return val === undefined || val === null || val === '';
}

const CACHE_READ_TOKEN_ALIAS_KEYS = [
  'cacheTokens',
  'cacheReadTokens',
  'cacheReadInputTokens',
  'cachedTokens',
  'cache_read_tokens',
  'cache_read_input_tokens',
  'cached'
];

const CACHE_READ_TOKEN_ALIAS_KEY_SET = new Set(CACHE_READ_TOKEN_ALIAS_KEYS);

const CACHE_WRITE_TOKEN_ALIAS_KEYS = [
  'cacheCreationInputTokens',
  'cacheWriteTokens',
  'cacheCreationTokens',
  'cacheCreation',
  'cacheWrite',
  'cacheWriteInputTokens',
  'cache_creation_input_tokens',
  'cache_creation_tokens',
  'cache_write_tokens',
  'cache_write_input_tokens',
  'cache_creation',
  'cache_write'
];

const CACHE_WRITE_TOKEN_ALIAS_KEY_SET = new Set(CACHE_WRITE_TOKEN_ALIAS_KEYS);

const EXTERNAL_JSON_NUMERIC_USAGE_KEYS = new Set([
  'inputTokens',
  'outputTokens',
  'totalTokens',
  ...CACHE_READ_TOKEN_ALIAS_KEYS,
  ...CACHE_WRITE_TOKEN_ALIAS_KEYS,
  'cacheWriteOneHourTokens',
  'thinkingTokens',
  'reasoningTokens',
  'promptTokens',
  'completionTokens',
  'contextTokens',
  'billableInputTokens',
  'billedTokens',
  'costUSD',
  'inputCostUSD',
  'outputCostUSD',
  'cacheReadCostUSD',
  'cacheWriteCostUSD',
  'totalCostUSD',
  'estimatedCostUSD',
  'apiValueUSD'
]);

const EXTERNAL_JSON_FINAL_UPGRADE_KEYS = new Set([
  'status',
  'outcomeStatus',
  'isPriced',
  'date',
  'dateSource',
  'dateIsProvisional',
  'provisional',
  'durationSec',
  'streamingSec',
  'ttftSec',
  'tps',
  'streamingTps',
  'timestamp',
  'updatedAt',
  'updated_at',
  'sourceUpdatedAt',
  'sourceRevision'
]);

const EXTERNAL_JSON_TIMESTAMP_KEYS = new Set([
  'timestamp',
  'updatedAt',
  'updated_at',
  'sourceUpdatedAt',
  'sourceRevision'
]);

function parseCallRecordTimeMs(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return null;
    return val < 1e11 ? Math.round(val * 1000) : Math.round(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e11 ? Math.round(num * 1000) : Math.round(num);
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function extractCallRecordTimestampMs(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const updatedMs = parseCallRecordTimeMs(obj.updatedAt)
    ?? parseCallRecordTimeMs(obj.updated_at)
    ?? parseCallRecordTimeMs(obj.sourceUpdatedAt);
  if (updatedMs !== null) return updatedMs;
  return parseCallRecordTimeMs(obj.timestamp) ?? parseCallRecordTimeMs(obj.created_at);
}

function extractCallRecordRevision(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.sourceRevision;
  if (raw === undefined || raw === null || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function getCallCompletenessRank(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  const rawStatus = typeof obj.status === 'string' ? obj.status.trim().toLowerCase() : '';
  if (rawStatus === 'final') {
    if (obj.provisional === true) return 1;
    if (obj.dateIsProvisional === true || obj.dateSource === 'provisional') return 2;
    return 3;
  }
  if (rawStatus) return 1;
  if (obj.provisional === true) return 1;
  return 0;
}

function extractTokenAliasInfo(obj, aliasKeys) {
  const keys = [];
  let maxVal = null;
  let firstVal = null;
  let hasDivergence = false;
  if (!obj || typeof obj !== 'object' || !Array.isArray(aliasKeys)) {
    return { keys, value: null, hasDivergence: false };
  }
  for (let i = 0; i < aliasKeys.length; i++) {
    const key = aliasKeys[i];
    if (!Object.hasOwn(obj, key)) continue;
    const raw = obj[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) continue;
    keys.push(key);
    if (firstVal === null) {
      firstVal = raw;
    } else if (raw !== firstVal) {
      hasDivergence = true;
    }
    if (maxVal === null || raw > maxVal) {
      maxVal = raw;
    }
  }
  return { keys, value: maxVal, hasDivergence };
}

function extractCacheReadAliasInfo(obj) {
  return extractTokenAliasInfo(obj, CACHE_READ_TOKEN_ALIAS_KEYS);
}

function extractCacheWriteAliasInfo(obj) {
  return extractTokenAliasInfo(obj, CACHE_WRITE_TOKEN_ALIAS_KEYS);
}

function reconcileTokenAliasFamily(merged, existingInfo, incomingInfo, flags) {
  let changed = false;
  let usageUpgraded = false;
  const {
    existingIsFinal,
    isFinalStatusUpgrade,
    isCompletenessUpgrade,
    isSameOrHigherCompleteness,
    incomingIsNewer
  } = flags;

  if (incomingInfo.value === null) {
    if (existingInfo.hasDivergence) {
      for (const aliasKey of existingInfo.keys) {
        if (merged[aliasKey] !== existingInfo.value) {
          merged[aliasKey] = existingInfo.value;
          changed = true;
        }
      }
    }
    return { changed, usageUpgraded };
  }

  if (existingInfo.value === null) {
    for (const aliasKey of incomingInfo.keys) {
      if (merged[aliasKey] !== incomingInfo.value) {
        merged[aliasKey] = incomingInfo.value;
        changed = true;
      }
    }
    if (incomingInfo.value > 0) usageUpgraded = true;
    return { changed, usageUpgraded };
  }

  const zeroToPositive = existingInfo.value === 0 && incomingInfo.value > 0;
  const finalUpgrade = isFinalStatusUpgrade && incomingInfo.value >= 0 && incomingInfo.value !== existingInfo.value;
  const monotonicIncrease = (isCompletenessUpgrade || isSameOrHigherCompleteness || incomingIsNewer)
    && incomingInfo.value > existingInfo.value;
  const shouldAdoptIncoming = zeroToPositive || finalUpgrade || monotonicIncrease;
  const reconciledValue = shouldAdoptIncoming ? incomingInfo.value : existingInfo.value;
  if (shouldAdoptIncoming) {
    usageUpgraded = true;
  }
  for (const aliasKey of existingInfo.keys) {
    if (merged[aliasKey] !== reconciledValue) {
      merged[aliasKey] = reconciledValue;
      changed = true;
    }
  }
  const isFinalZeroRegression = existingIsFinal && !isFinalStatusUpgrade && incomingInfo.value === 0 && existingInfo.value > 0;
  if (
    shouldAdoptIncoming
    || isFinalStatusUpgrade
    || isCompletenessUpgrade
    || incomingInfo.value >= existingInfo.value
    || (isSameOrHigherCompleteness && !isFinalZeroRegression)
  ) {
    for (const aliasKey of incomingInfo.keys) {
      if (merged[aliasKey] !== reconciledValue) {
        merged[aliasKey] = reconciledValue;
        changed = true;
      }
    }
  }
  return { changed, usageUpgraded };
}

function mergeExternalJsonCallRecord(existingObj, incomingObj) {
  if (!incomingObj || typeof incomingObj !== 'object') {
    return { merged: existingObj, changed: false };
  }
  if (!existingObj || typeof existingObj !== 'object') {
    return { merged: incomingObj, changed: true };
  }

  const existingStatus = typeof existingObj.status === 'string' ? existingObj.status.trim().toLowerCase() : '';
  const incomingStatus = typeof incomingObj.status === 'string' ? incomingObj.status.trim().toLowerCase() : '';
  const existingIsFinal = existingStatus === 'final' && existingObj.provisional !== true;
  const incomingIsFinal = incomingStatus === 'final' && incomingObj.provisional !== true;
  const incomingIsStaleStatus = existingIsFinal && Boolean(incomingStatus) && !incomingIsFinal;
  if (incomingIsStaleStatus) {
    return { merged: existingObj, changed: false };
  }

  const existingRank = getCallCompletenessRank(existingObj);
  const incomingRank = getCallCompletenessRank(incomingObj);
  const isCompletenessUpgrade = incomingRank > existingRank;
  const isSameOrHigherCompleteness = incomingRank >= existingRank;
  const isFinalStatusUpgrade = !existingIsFinal && incomingIsFinal;

  const existingTs = extractCallRecordTimestampMs(existingObj);
  const incomingTs = extractCallRecordTimestampMs(incomingObj);
  const existingRev = extractCallRecordRevision(existingObj);
  const incomingRev = extractCallRecordRevision(incomingObj);
  const incomingIsNewer = (
    (incomingTs !== null && existingTs !== null && incomingTs > existingTs)
    || (incomingRev !== null && existingRev !== null && incomingRev > existingRev)
    || (incomingTs !== null && existingTs === null)
  );

  const merged = { ...existingObj };
  let changed = false;
  let usageUpgraded = false;
  const existingUnattributed = !merged.accountScopeKey || merged.accountAttributionConfidence === 'unattributed';
  const incomingAttributed = Boolean(
    typeof incomingObj.accountScopeKey === 'string'
    && incomingObj.accountScopeKey.trim()
    && incomingObj.accountAttributionConfidence
    && incomingObj.accountAttributionConfidence !== 'unattributed'
  );
  for (const key of Object.keys(incomingObj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const incVal = incomingObj[key];
    if (
      (CACHE_READ_TOKEN_ALIAS_KEY_SET.has(key) || CACHE_WRITE_TOKEN_ALIAS_KEY_SET.has(key))
      && !(incVal && typeof incVal === 'object')
    ) {
      continue;
    }
    if (isEmptyLedgerField(incVal)) continue;
    const curVal = merged[key];
    if (isEmptyLedgerField(curVal)) {
      merged[key] = incVal;
      changed = true;
    } else if (typeof incVal === 'number' && Number.isFinite(incVal) && incVal > 0 && curVal === 0) {
      merged[key] = incVal;
      changed = true;
      if (EXTERNAL_JSON_NUMERIC_USAGE_KEYS.has(key)) usageUpgraded = true;
    } else if (
      EXTERNAL_JSON_NUMERIC_USAGE_KEYS.has(key)
      && typeof incVal === 'number'
      && Number.isFinite(incVal)
      && typeof curVal === 'number'
      && Number.isFinite(curVal)
    ) {
      if ((isFinalStatusUpgrade && incVal >= 0 && curVal !== incVal) || ((isCompletenessUpgrade || incomingIsNewer) && incVal > curVal)) {
        merged[key] = incVal;
        changed = true;
        usageUpgraded = true;
      }
    } else if (isCompletenessUpgrade && EXTERNAL_JSON_FINAL_UPGRADE_KEYS.has(key)) {
      if (curVal !== incVal) {
        merged[key] = incVal;
        changed = true;
      }
    } else if (existingUnattributed && incomingAttributed && (key === 'accountAttributionConfidence' || key === 'attributionRepairVersion')) {
      if (curVal !== incVal) {
        merged[key] = incVal;
        changed = true;
      }
    }
  }

  if (
    isFinalStatusUpgrade
    && merged.provisional === true
    && !Object.hasOwn(incomingObj, 'provisional')
  ) {
    delete merged.provisional;
    changed = true;
  }

  const reconcileFlags = {
    existingIsFinal,
    isFinalStatusUpgrade,
    isCompletenessUpgrade,
    isSameOrHigherCompleteness,
    incomingIsNewer
  };

  const cacheReadResult = reconcileTokenAliasFamily(
    merged,
    extractCacheReadAliasInfo(existingObj),
    extractCacheReadAliasInfo(incomingObj),
    reconcileFlags
  );
  if (cacheReadResult.changed) changed = true;
  if (cacheReadResult.usageUpgraded) usageUpgraded = true;

  const cacheWriteResult = reconcileTokenAliasFamily(
    merged,
    extractCacheWriteAliasInfo(existingObj),
    extractCacheWriteAliasInfo(incomingObj),
    reconcileFlags
  );
  if (cacheWriteResult.changed) changed = true;
  if (cacheWriteResult.usageUpgraded) usageUpgraded = true;

  if (incomingIsNewer && usageUpgraded && !isCompletenessUpgrade) {
    for (const tsKey of EXTERNAL_JSON_TIMESTAMP_KEYS) {
      if (!Object.hasOwn(incomingObj, tsKey)) continue;
      const incVal = incomingObj[tsKey];
      if (!isEmptyLedgerField(incVal) && merged[tsKey] !== incVal) {
        merged[tsKey] = incVal;
        changed = true;
      }
    }
  }
  if (existingUnattributed && incomingAttributed && Object.hasOwn(merged, 'unattributedReason')) {
    delete merged.unattributedReason;
    changed = true;
  }
  return { merged, changed };
}

const MAX_STORAGE_ANNOTATION_ID_LENGTH = 128;
const MAX_STORAGE_ANNOTATION_CALL_KEY_LENGTH = 512;
const MAX_STORAGE_ANNOTATION_CASCADE_ID_LENGTH = 256;
const MAX_STORAGE_ANNOTATION_NAME_LENGTH = 120;
const MAX_STORAGE_ANNOTATION_DESCRIPTION_LENGTH = 500;
const MAX_STORAGE_ANNOTATION_NOTE_LENGTH = 4000;
const MAX_STORAGE_ANNOTATION_LABEL_LENGTH = 64;
const MAX_STORAGE_ANNOTATION_LABELS_COUNT = 20;
const MAX_STORAGE_ANNOTATION_SOURCE_LENGTH = 64;
const MAX_STORAGE_ANNOTATION_SPEC_JSON_LENGTH = 32768;
const VALID_STORAGE_ANNOTATION_SCORE_TYPES = new Set([
  'boolean',
  'numeric',
  'categorical',
  'composite',
  'note'
]);

function sanitizeStorageAnnotationText(raw, maxLen) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/\0/g, '');
  if (!maxLen || cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen);
}

function sanitizeStorageJsonNode(val, depth = 0) {
  if (depth > 10) return null;
  if (typeof val === 'string') return val.replace(/\0/g, '');
  if (
    val === null ||
    typeof val === 'boolean' ||
    (typeof val === 'number' && Number.isFinite(val))
  ) {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeStorageJsonNode(item, depth + 1));
  }
  if (val && typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const cleanKey = k.replace(/\0/g, '');
      if (!cleanKey) continue;
      const cleanVal = sanitizeStorageJsonNode(v, depth + 1);
      if (cleanVal !== undefined) out[cleanKey] = cleanVal;
    }
    return out;
  }
  return undefined;
}

function normalizeStorageAnnotationSpecJson(entry) {
  let parsed = null;
  if (typeof entry.specJson === 'string' && entry.specJson.trim()) {
    try {
      parsed = JSON.parse(entry.specJson);
    } catch {
      parsed = null;
    }
  } else if (typeof entry.spec_json === 'string' && entry.spec_json.trim()) {
    try {
      parsed = JSON.parse(entry.spec_json);
    } catch {
      parsed = null;
    }
  } else if (entry.spec && typeof entry.spec === 'object' && !Array.isArray(entry.spec)) {
    parsed = entry.spec;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '{}';
  try {
    const sanitized = sanitizeStorageJsonNode(parsed, 0);
    const serialized = JSON.stringify(sanitized);
    if (
      typeof serialized === 'string' &&
      serialized.length <= MAX_STORAGE_ANNOTATION_SPEC_JSON_LENGTH
    ) {
      return serialized;
    }
  } catch {}
  return '{}';
}

function normalizeStorageAnnotationLabelsJson(entry) {
  let rawLabels = null;
  if (typeof entry.labelsJson === 'string' && entry.labelsJson.trim()) {
    try {
      const parsed = JSON.parse(entry.labelsJson);
      if (Array.isArray(parsed)) rawLabels = parsed;
    } catch {}
  } else if (typeof entry.labels_json === 'string' && entry.labels_json.trim()) {
    try {
      const parsed = JSON.parse(entry.labels_json);
      if (Array.isArray(parsed)) rawLabels = parsed;
    } catch {}
  } else if (Array.isArray(entry.labels)) {
    rawLabels = entry.labels;
  }
  if (!Array.isArray(rawLabels)) return '[]';
  const out = [];
  const seen = new Set();
  for (const item of rawLabels) {
    if (out.length >= MAX_STORAGE_ANNOTATION_LABELS_COUNT) break;
    const clean = sanitizeStorageAnnotationText(item, MAX_STORAGE_ANNOTATION_LABEL_LENGTH);
    if (clean === null) continue;
    const trimmed = clean.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(trimmed);
  }
  try {
    return JSON.stringify(out);
  } catch {
    return '[]';
  }
}

function extractAnnotationConfigRowColumns(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rawConfigKey = sanitizeStorageAnnotationText(
    entry.configKey ?? entry.config_key,
    MAX_STORAGE_ANNOTATION_NAME_LENGTH
  );
  const configKey = rawConfigKey ? rawConfigKey.trim() : '';
  if (!configKey) return null;
  const rawName = sanitizeStorageAnnotationText(entry.name, MAX_STORAGE_ANNOTATION_NAME_LENGTH);
  const name = (rawName ? rawName.trim() : '') || configKey;
  const rawKind = sanitizeStorageAnnotationText(entry.kind, 32);
  const kindCandidate = rawKind ? rawKind.trim().toLowerCase() : '';
  const kind = VALID_STORAGE_ANNOTATION_SCORE_TYPES.has(kindCandidate)
    ? kindCandidate
    : 'composite';
  const rawDesc = sanitizeStorageAnnotationText(
    entry.description,
    MAX_STORAGE_ANNOTATION_DESCRIPTION_LENGTH
  );
  const description = rawDesc ? rawDesc.trim() : '';
  const specJson = normalizeStorageAnnotationSpecJson(entry);
  const rawBuiltin = entry.isBuiltin ?? entry.is_builtin;
  const isBuiltin = rawBuiltin === true || rawBuiltin === 1 ? 1 : 0;
  const nowMs = Date.now();
  const createdAtMs = parseStorageFiniteNum(entry.createdAtMs ?? entry.created_at_ms) ?? nowMs;
  const updatedAtMs =
    parseStorageFiniteNum(entry.updatedAtMs ?? entry.updated_at_ms) ?? createdAtMs;
  return [
    configKey,
    name,
    kind,
    description,
    specJson,
    isBuiltin,
    Math.trunc(createdAtMs),
    Math.trunc(updatedAtMs)
  ];
}

function extractRequestAnnotationRowColumns(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rawAnnotationId = sanitizeStorageAnnotationText(
    entry.annotationId ?? entry.annotation_id,
    MAX_STORAGE_ANNOTATION_ID_LENGTH
  );
  const annotationId = rawAnnotationId ? rawAnnotationId.trim() : '';
  if (!annotationId) return null;
  const rawCallKeyVal = entry.callKey ?? entry.call_key;
  let callKey = '';
  if (rawCallKeyVal !== undefined && rawCallKeyVal !== null) {
    if (typeof rawCallKeyVal !== 'string') return null;
    const cleanedCallKey = rawCallKeyVal.replace(/\0/g, '').trim();
    if (cleanedCallKey.length > MAX_STORAGE_ANNOTATION_CALL_KEY_LENGTH) return null;
    callKey = cleanedCallKey;
  }
  const rawCascadeVal = entry.cascadeIdLower ?? entry.cascade_id_lower ?? entry.cascadeId;
  let cascadeIdLower = '';
  if (rawCascadeVal !== undefined && rawCascadeVal !== null) {
    if (typeof rawCascadeVal !== 'string') return null;
    cascadeIdLower = rawCascadeVal
      .replace(/\0/g, '')
      .slice(0, MAX_STORAGE_ANNOTATION_CASCADE_ID_LENGTH)
      .trim()
      .toLowerCase();
  }
  const rawStep = parseStorageFiniteNum(entry.stepIndex ?? entry.step_index);
  const stepIndex = rawStep !== null && rawStep >= 0 ? Math.floor(rawStep) : null;
  const rawConfigKey = sanitizeStorageAnnotationText(
    entry.configKey ?? entry.config_key,
    MAX_STORAGE_ANNOTATION_NAME_LENGTH
  );
  const configKey = (rawConfigKey ? rawConfigKey.trim() : '') || 'user_feedback';
  const rawScoreName = sanitizeStorageAnnotationText(
    entry.scoreName ?? entry.score_name,
    MAX_STORAGE_ANNOTATION_NAME_LENGTH
  );
  const scoreName = (rawScoreName ? rawScoreName.trim() : '') || configKey;
  const rawScoreType = sanitizeStorageAnnotationText(entry.scoreType ?? entry.score_type, 32);
  const scoreTypeCandidate = rawScoreType ? rawScoreType.trim().toLowerCase() : '';
  const scoreType = VALID_STORAGE_ANNOTATION_SCORE_TYPES.has(scoreTypeCandidate)
    ? scoreTypeCandidate
    : 'categorical';
  const rawBool = entry.booleanValue ?? entry.boolean_value;
  const booleanValue =
    typeof rawBool === 'boolean'
      ? rawBool
        ? 1
        : 0
      : rawBool === 1 || rawBool === 0
        ? rawBool
        : null;
  const numericValue = parseStorageFiniteNum(entry.numericValue ?? entry.numeric_value);
  const rawStr = entry.stringValue ?? entry.string_value;
  const stringValue =
    typeof rawStr === 'string'
      ? rawStr.replace(/\0/g, '').slice(0, MAX_STORAGE_ANNOTATION_CALL_KEY_LENGTH)
      : null;
  const labelsJson = normalizeStorageAnnotationLabelsJson(entry);
  const rawNote = sanitizeStorageAnnotationText(entry.note, MAX_STORAGE_ANNOTATION_NOTE_LENGTH);
  const note = rawNote ? rawNote.trim() : '';
  const rawSource = sanitizeStorageAnnotationText(
    entry.source,
    MAX_STORAGE_ANNOTATION_SOURCE_LENGTH
  );
  const source = (rawSource ? rawSource.trim() : '') || 'ui';
  const nowMs = Date.now();
  const createdAtMs = parseStorageFiniteNum(entry.createdAtMs ?? entry.created_at_ms) ?? nowMs;
  const updatedAtMs =
    parseStorageFiniteNum(entry.updatedAtMs ?? entry.updated_at_ms) ?? createdAtMs;
  return [
    annotationId,
    callKey,
    cascadeIdLower,
    stepIndex,
    configKey,
    scoreName,
    scoreType,
    booleanValue,
    numericValue,
    stringValue,
    labelsJson,
    note,
    source,
    Math.trunc(createdAtMs),
    Math.trunc(updatedAtMs)
  ];
}

function syncExternalJsonIntoSqliteDb(db, resolvedJson, jsonSt) {
  const selectStmt = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE call_key = ?`);
  const selectBySourceResp = db.prepare(SQL_SELECT_CALL_BY_SOURCE_RESPONSE);
  const upsertStmt = db.prepare(CALLS_INSERT_SQL);
  const deleteByKey = db.prepare('DELETE FROM calls WHERE call_key = ?');
  const selectConfigStmt = db.prepare(
    'SELECT updated_at_ms FROM annotation_configs WHERE config_key = ?'
  );
  const upsertConfigStmt = db.prepare(
    'INSERT OR REPLACE INTO annotation_configs (config_key, name, kind, description, spec_json, is_builtin, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const selectAnnStmt = db.prepare(
    'SELECT updated_at_ms FROM request_annotations WHERE annotation_id = ?'
  );
  const upsertAnnStmt = db.prepare(
    'INSERT OR REPLACE INTO request_annotations (annotation_id, call_key, cascade_id_lower, step_index, config_key, score_name, score_type, boolean_value, numeric_value, string_value, labels_json, note, source, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const { upsertRollup, deleteEmptyRollup } = prepareRollupStatements(db);
  const stmts = { selectByKey: selectStmt, selectBySourceResp, insertCall: upsertStmt, deleteByKey, upsertRollup, deleteEmptyRollup };
  const upsertMeta = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
  let mergedCalls = 0;
  let mergedAnnotationConfigs = 0;
  let mergedRequestAnnotations = 0;
  const nowMs = Date.now();
  const rollupDeltaMap = new Map();
  db.exec('BEGIN IMMEDIATE');
  try {
    const latestMeta = readLedgerSqliteMetaMap(db);
    const sizeStr = String(jsonSt.size);
    const mtimeStr = String(Math.trunc(jsonSt.mtimeMs));
    if (latestMeta.migrated_from_json_size === sizeStr && latestMeta.migrated_from_json_mtime_ms === mtimeStr) {
      db.exec('COMMIT');
      return {
        synced: false,
        mergedCalls: 0,
        mergedAnnotationConfigs: 0,
        mergedRequestAnnotations: 0
      };
    }
    const otlpRewindTracker = createOtlpHighWaterRewindTracker(db);
    if (jsonSt.size > 0) {
      streamLedgerCallsSync(
        resolvedJson,
        (callKey, parsedEntry) => {
          if (!callKey || callKey === '__proto__' || callKey === 'constructor' || callKey === 'prototype') return;
          if (!parsedEntry || typeof parsedEntry !== 'object') return;
          const row = selectStmt.get(callKey);
          if (!row) {
            const writtenRow = upsertCallRowWithDedupAndRollupInTx(db, stmts, callKey, parsedEntry, nowMs, rollupDeltaMap);
            if (writtenRow) otlpRewindTracker.track(writtenRow.timestamp, writtenRow.callKey);
            mergedCalls += 1;
            return;
          }
          const existingObj = parseCallRowFromDb(row);
          const { merged, changed } = mergeExternalJsonCallRecord(existingObj, parsedEntry);
          if (changed) {
            const writtenRow = upsertCallRowWithDedupAndRollupInTx(db, stmts, callKey, merged, nowMs, rollupDeltaMap);
            if (writtenRow) otlpRewindTracker.track(writtenRow.timestamp, writtenRow.callKey);
            mergedCalls += 1;
          }
        },
        {
          onAnnotationConfig: (entry) => {
            const cols = extractAnnotationConfigRowColumns(entry);
            if (!cols) return;
            const existing = selectConfigStmt.get(cols[0]);
            if (!existing || cols[7] > Number(existing.updated_at_ms || 0)) {
              upsertConfigStmt.run(...cols);
              mergedAnnotationConfigs += 1;
            }
          },
          onRequestAnnotation: (entry) => {
            const cols = extractRequestAnnotationRowColumns(entry);
            if (!cols) return;
            const existing = selectAnnStmt.get(cols[0]);
            if (!existing || cols[14] > Number(existing.updated_at_ms || 0)) {
              upsertAnnStmt.run(...cols);
              mergedRequestAnnotations += 1;
            }
          }
        }
      );
    }
    otlpRewindTracker.flush();
    flushRollupDeltaMapInDb(upsertRollup, deleteEmptyRollup, rollupDeltaMap, nowMs);
    upsertMeta.run('migrated_from_json_size', sizeStr);
    upsertMeta.run('migrated_from_json_mtime_ms', mtimeStr);
    if (mergedCalls > 0) bumpCallsWriteRevInDb(db);
    db.exec('COMMIT');
    return { synced: true, mergedCalls, mergedAnnotationConfigs, mergedRequestAnnotations };
  } catch (txErr) {
    try { db.exec('ROLLBACK'); } catch { }
    throw txErr;
  }
}

function parseStoragePositiveMs(val) {
  const n = parseStorageFiniteNum(val);
  if (n === null || n <= 0) return null;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}

function ensureSqliteLedgerMigratedSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync || options.fs) {
    return { ok: false, available: false, reason: 'sqlite_unavailable' };
  }
  const resolvedJson = path.resolve(ledgerJsonPath);
  const sqlitePath = getPricingLedgerSqlitePath(resolvedJson);
  const parsedMinBytes = parseStorageFiniteNum(options.minBytes);
  const minBytes = parsedMinBytes !== null && parsedMinBytes >= 0 ? parsedMinBytes : (2 * 1024 * 1024);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);

  let jsonSt = null;
  try {
    if (fs.existsSync(resolvedJson)) {
      const st = fs.statSync(resolvedJson);
      if (st.isFile()) jsonSt = st;
    }
  } catch { }

  if (fs.existsSync(sqlitePath)) {
    let needsExternalJsonSync = false;
    let precheckResult = null;
    try {
      precheckResult = runWithSqliteBusyRetry(() => {
        let db = null;
        let inTx = false;
        let completed = false;
        try {
          db = new DatabaseSync(sqlitePath, { readOnly: true });
          execSqliteReadOnlyPragmas(db, busyTimeoutMs);
          db.exec('BEGIN DEFERRED');
          inTx = true;
          const meta = readLedgerSqliteMetaMap(db);
          completed = true;
          if (isSupportedLedgerSchemaVersion(meta.schema_version)) {
            const needsV2SelfHeal = !options.readOnly && needsSqliteV2SelfHeal(meta);
            const needsSavedBf = !options.readOnly && (meta.calls_wave1_cols_ready !== '1' || needsCallsCacheSavedBackfill(meta));
            const needsExtSync = Boolean(
              !options.readOnly
              && jsonSt
              && (
                String(jsonSt.size) !== meta.migrated_from_json_size
                || String(Math.trunc(jsonSt.mtimeMs)) !== meta.migrated_from_json_mtime_ms
              )
            );
            return { ready: true, needsExternalJsonSync: needsExtSync, needsV2SelfHeal, needsSavedBf };
          }
          return { ready: false, needsExternalJsonSync: false, needsV2SelfHeal: false, needsSavedBf: false };
        } finally {
          finishSqliteReadTransactionSafe(db, inTx, completed);
          if (db) { try { db.close(); } catch { } }
        }
      }, maxBusyAttempts, busyRetryBaseDelayMs);
    } catch (precheckErr) {
      if (isSqliteBusyError(precheckErr)) {
        return {
          ok: false,
          available: true,
          sqlitePath,
          reason: 'sqlite_busy',
          error: precheckErr?.message || 'sqlite_busy'
        };
      }
    }

    let needsV2SelfHeal = false;
    let needsSavedBf = false;
    if (precheckResult && precheckResult.ready) {
      if (!precheckResult.needsExternalJsonSync && !precheckResult.needsV2SelfHeal && !precheckResult.needsSavedBf) {
        return { ok: true, available: true, sqlitePath, migrated: false, alreadyReady: true };
      }
      needsExternalJsonSync = Boolean(precheckResult.needsExternalJsonSync);
      needsV2SelfHeal = Boolean(precheckResult.needsV2SelfHeal);
      needsSavedBf = Boolean(precheckResult.needsSavedBf);
    }

    if ((needsV2SelfHeal || needsSavedBf || (needsExternalJsonSync && jsonSt)) && !options.readOnly) {
      assertSafeWriteTarget(sqlitePath, options);
      try {
        return withFileLockSync(resolvedJson, () => {
          return runWithSqliteBusyRetry(() => {
            const rwDb = new DatabaseSync(sqlitePath);
            try {
              const lockedMeta = readLedgerSqliteMetaMap(rwDb);
              const stillNeedsV2 = needsSqliteV2SelfHeal(lockedMeta);
              const stillNeedsSavedBf = lockedMeta.calls_wave1_cols_ready !== '1' || needsCallsCacheSavedBackfill(lockedMeta);
              const stillNeedsExt = Boolean(
                needsExternalJsonSync
                && jsonSt
                && (
                  String(jsonSt.size) !== lockedMeta.migrated_from_json_size
                  || String(Math.trunc(jsonSt.mtimeMs)) !== lockedMeta.migrated_from_json_mtime_ms
                )
              );
              if (!stillNeedsV2 && !stillNeedsSavedBf && !stillNeedsExt) {
                return { ok: true, available: true, sqlitePath, migrated: false, alreadyReady: true };
              }
              const v2Res = initLedgerSqliteSchema(rwDb, {
                sqlitePath,
                force: stillNeedsV2 || stillNeedsSavedBf,
                maxBackfillRows: options.maxBackfillRows,
                isElectronMainProcess: options.isElectronMainProcess,
                idleBackfillDelayMs: options.idleBackfillDelayMs,
                scheduleBackgroundBackfill: options.scheduleBackgroundBackfill
              });
              let syncRes = { synced: false, mergedCalls: 0 };
              if (stillNeedsExt && jsonSt) {
                syncRes = syncExternalJsonIntoSqliteDb(rwDb, resolvedJson, jsonSt);
              }
              if ((v2Res && v2Res.migrated) || syncRes.synced || stillNeedsSavedBf) bumpSqliteWriteEpoch(sqlitePath);
              maybeCheckpointSqliteWalSync(rwDb, sqlitePath);
              return {
                ok: true,
                available: true,
                sqlitePath,
                migrated: Boolean(v2Res && v2Res.migrated),
                alreadyReady: true,
                ...(v2Res && v2Res.migrated ? { v2SelfHealed: true, backfilledResponseIds: v2Res.backfilledResponseIds, deduplicatedGroups: v2Res.deduplicatedGroups } : {}),
                syncedExternalJson: syncRes.synced,
                mergedCalls: syncRes.mergedCalls,
                mergedAnnotationConfigs: syncRes.mergedAnnotationConfigs,
                mergedRequestAnnotations: syncRes.mergedRequestAnnotations
              };
            } finally {
              try { rwDb.close(); } catch { }
            }
          }, maxBusyAttempts, busyRetryBaseDelayMs);
        }, { timeoutMs: 5000, staleMs: 30000, pollMs: 25 });
      } catch (err) {
        if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
        if (isSqliteBusyError(err)) {
          return {
            ok: false,
            available: true,
            sqlitePath,
            reason: 'sqlite_busy',
            error: err?.message || 'sqlite_busy'
          };
        }
        return { ok: true, available: true, sqlitePath, migrated: false, alreadyReady: true };
      }
    }
  }

  if (options.readOnly) {
    return { ok: false, available: true, sqlitePath, reason: 'not_migrated_readonly' };
  }

  if (!options.force && (!jsonSt || jsonSt.size < minBytes)) {
    return { ok: false, available: true, sqlitePath, reason: 'below_threshold' };
  }

  if (!options.readOnly) {
    assertSafeWriteTarget(sqlitePath, options);
  }
  const dir = path.dirname(sqlitePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  try {
    return runWithSqliteBusyRetry(() => {
      const db = new DatabaseSync(sqlitePath);
      try {
        initLedgerSqliteSchema(db, { sqlitePath });
        const existingMeta = readLedgerSqliteMetaMap(db);
        if (isSupportedLedgerSchemaVersion(existingMeta.schema_version)) {
          if (
            jsonSt
            && (
              String(jsonSt.size) !== existingMeta.migrated_from_json_size
              || String(Math.trunc(jsonSt.mtimeMs)) !== existingMeta.migrated_from_json_mtime_ms
            )
          ) {
            const syncRes = syncExternalJsonIntoSqliteDb(db, resolvedJson, jsonSt);
            if (syncRes.synced) bumpSqliteWriteEpoch(sqlitePath);
            return {
              ok: true,
              available: true,
              sqlitePath,
              migrated: false,
              alreadyReady: true,
              syncedExternalJson: syncRes.synced,
              mergedCalls: syncRes.mergedCalls,
              mergedAnnotationConfigs: syncRes.mergedAnnotationConfigs,
              mergedRequestAnnotations: syncRes.mergedRequestAnnotations
            };
          }
          return { ok: true, available: true, sqlitePath, migrated: false, alreadyReady: true };
        }
        const selectByKey = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE call_key = ?`);
        const selectBySourceResp = db.prepare(SQL_SELECT_CALL_BY_SOURCE_RESPONSE);
        const insertStmt = db.prepare(CALLS_INSERT_SQL);
        const deleteByKey = db.prepare('DELETE FROM calls WHERE call_key = ?');
        const upsertConfigStmt = db.prepare(
          'INSERT OR REPLACE INTO annotation_configs (config_key, name, kind, description, spec_json, is_builtin, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        );
        const upsertAnnStmt = db.prepare(
          'INSERT OR REPLACE INTO request_annotations (annotation_id, call_key, cascade_id_lower, step_index, config_key, score_name, score_type, boolean_value, numeric_value, string_value, labels_json, note, source, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
        );
        const { upsertRollup, deleteEmptyRollup } = prepareRollupStatements(db);
        const stmts = { selectByKey, selectBySourceResp, insertCall: insertStmt, deleteByKey, upsertRollup, deleteEmptyRollup };
        const upsertMeta = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
        let totalCalls = 0;
        let restoredAnnotationConfigs = 0;
        let restoredRequestAnnotations = 0;
        let headerVersion = '1.0.0';
        let headerUpdatedAt = '';
        const nowMs = Date.now();
        const rollupDeltaMap = new Map();
        db.exec('BEGIN IMMEDIATE');
        try {
          const otlpRewindTracker = createOtlpHighWaterRewindTracker(db);
          if (jsonSt && jsonSt.size > 0) {
            const meta = streamLedgerCallsSync(
              resolvedJson,
              (callKey, parsedEntry) => {
                if (callKey === '__proto__' || callKey === 'constructor' || callKey === 'prototype') return;
                const writtenRow = upsertCallRowWithDedupAndRollupInTx(db, stmts, callKey, parsedEntry, nowMs, rollupDeltaMap);
                if (writtenRow) otlpRewindTracker.track(writtenRow.timestamp, writtenRow.callKey);
                totalCalls += 1;
              },
              {
                onAnnotationConfig: (entry) => {
                  const cols = extractAnnotationConfigRowColumns(entry);
                  if (!cols) return;
                  upsertConfigStmt.run(...cols);
                  restoredAnnotationConfigs += 1;
                },
                onRequestAnnotation: (entry) => {
                  const cols = extractRequestAnnotationRowColumns(entry);
                  if (!cols) return;
                  upsertAnnStmt.run(...cols);
                  restoredRequestAnnotations += 1;
                }
              }
            );
            if (typeof meta.version === 'string' && meta.version) headerVersion = meta.version;
            if (typeof meta.updatedAt === 'string') headerUpdatedAt = meta.updatedAt;
          }
          otlpRewindTracker.flush();
          flushRollupDeltaMapInDb(upsertRollup, deleteEmptyRollup, rollupDeltaMap, nowMs);
          upsertMeta.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
          upsertMeta.run('v2_dedup_applied', '1');
          upsertMeta.run('rollup_ready', '1');
          upsertMeta.run('rollup_cost_breakdown_ready', registeredCostDetailResolver ? '1' : '0');
          if (registeredPricingSigGetter) {
            const sigNow = String(registeredPricingSigGetter() || '');
            if (sigNow) {
              let existingSig = '';
              try {
                const sigRow = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('rollup_pricing_sig');
                existingSig = sigRow && typeof sigRow.value === 'string' ? sigRow.value : '';
              } catch { }
              if (!isPlaceholderPricingSig(sigNow) || !existingSig || isPlaceholderPricingSig(existingSig)) {
                upsertMeta.run('rollup_pricing_sig', sigNow);
              }
            }
          }
          upsertMeta.run('calls_wave1_cols_ready', '1');
          upsertMeta.run('v2_response_id_backfill_ver', CURRENT_RESPONSE_ID_BACKFILL_VERSION);
          bumpCallsWriteRevInDb(db);
          upsertMeta.run('version', headerVersion);
          upsertMeta.run('updatedAt', headerUpdatedAt);
          if (jsonSt) {
            upsertMeta.run('migrated_from_json_size', String(jsonSt.size));
            upsertMeta.run('migrated_from_json_mtime_ms', String(Math.trunc(jsonSt.mtimeMs)));
          }
          upsertMeta.run('migrated_at', new Date().toISOString());
          db.exec('COMMIT');
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
        bumpSqliteWriteEpoch(sqlitePath);
        return {
          ok: true,
          available: true,
          sqlitePath,
          migrated: true,
          totalCalls,
          restoredAnnotationConfigs,
          restoredRequestAnnotations
        };
      } finally {
        try { db.close(); } catch { }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch (err) {
    return {
      ok: false,
      available: true,
      sqlitePath,
      ...(isSqliteBusyError(err) ? { reason: 'sqlite_busy' } : {}),
      error: err?.message || 'sqlite_migrate_failed'
    };
  }
}

function readSqliteLedgerFileAllSync(sqlitePath, options = {}) {
  const injectedDb = extractInjectedSqliteDbHandle(options);
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if ((!injectedDb && !DatabaseSync) || (!injectedDb && (!sqlitePath || !fs.existsSync(sqlitePath)))) return null;
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      let db = null;
      const ownsDb = !injectedDb;
      let inTx = false;
      let completed = false;
      let iter = null;
      try {
        db = injectedDb || new DatabaseSync(sqlitePath, { readOnly: true });
        if (ownsDb) {
          execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        } else {
          db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        }
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
          if (options && options.allowLegacyEmptyColdArchive === true && isLegacyEmptyUnstampedColdArchiveDb(db, meta)) {
            completed = true;
            return {
              version: meta.version || '1.0.0',
              updatedAt: meta.updatedAt || '',
              callsWriteRev: 0,
              calls: {}
            };
          }
          completed = true;
          if (typeof options.onError === 'function') {
            try { options.onError(new Error('sqlite_schema_version_mismatch')); } catch { }
          }
          return null;
        }
        const calls = {};
        const stmt = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls`);
        if (typeof stmt.iterate === 'function') {
          iter = stmt.iterate();
          for (let step = iter.next(); !step.done; step = iter.next()) {
            const row = step.value;
            const k = row && row.call_key;
            if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const parsed = parseCallRowFromDb(row);
            if (parsed !== null) calls[k] = parsed;
          }
          iter = null;
        } else {
          const rows = stmt.all();
          for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const k = row && row.call_key;
            if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
            const parsed = parseCallRowFromDb(row);
            if (parsed !== null) calls[k] = parsed;
          }
        }
        completed = true;
        return {
          version: meta.version || '1.0.0',
          updatedAt: meta.updatedAt || '',
          callsWriteRev: Number.isFinite(Number(meta.calls_write_rev)) ? Math.trunc(Number(meta.calls_write_rev)) : 0,
          calls
        };
      } finally {
        closeSqliteIteratorSafe(iter);
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (ownsDb && db) { try { db.close(); } catch { } }
      }
    }, options);
  } catch (err) {
    if (typeof options.onError === 'function') {
      try { options.onError(err); } catch { }
    }
    return null;
  }
}

function streamSqliteLedgerFileRowsSync(dbPath, sql, params, onParsedRow, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  const boundParams = Array.isArray(params) ? params : [];
  const emittedKeys = new Set();
  let userCallbackError = null;

  try {
    const result = runWithSqliteBusyRetry(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      let iter = null;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
          if (options && options.allowLegacyEmptyColdArchive === true && isLegacyEmptyUnstampedColdArchiveDb(db, meta)) {
            completed = true;
            return { ok: true, meta };
          }
          completed = true;
          return { ok: false, meta: null };
        }
        const rawSqlToRun = typeof sql === 'function' ? sql(meta, db) : sql;
        const hydrateCols = getCallsHydrateSelectColsForDb(db);
        const sqlToRun = typeof rawSqlToRun === 'string'
          ? rawSqlToRun.replace(/SELECT\s+call_key\s*,\s*payload\s+FROM\s+calls/gi, `SELECT ${hydrateCols} FROM calls`)
          : rawSqlToRun;
        const stmt = db.prepare(sqlToRun);
        iter = boundParams.length > 0 ? stmt.iterate(...boundParams) : stmt.iterate();
        let step = iter.next();
        while (!step.done) {
          const row = step.value;
          const k = row && row.call_key;
          if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && !emittedKeys.has(k)) {
            const parsed = parseCallRowFromDb(row);
            if (parsed && typeof parsed === 'object') {
              try {
                onParsedRow(parsed, k);
              } catch (cbErr) {
                userCallbackError = cbErr;
                throw new Error('sqlite_stream_callback_aborted');
              }
              emittedKeys.add(k);
            }
          }
          step = iter.next();
        }
        iter = null;
        completed = true;
        return { ok: true, meta };
      } finally {
        closeSqliteIteratorSafe(iter);
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
    return result;
  } catch (err) {
    if (userCallbackError) throw userCallbackError;
    throw err;
  }
}

function probeSqliteColdArchiveSync(coldPath) {
  if (!coldPath) return { exists: false, readableFile: false, error: null };
  try {
    const st = fs.statSync(coldPath);
    if (!st || typeof st.isFile !== 'function' || !st.isFile()) {
      const errMsg = st && typeof st.isDirectory === 'function' && st.isDirectory()
        ? 'EISDIR: cold archive path is a directory'
        : 'EINVAL: cold archive path is not a regular file';
      return { exists: true, readableFile: false, error: errMsg };
    }
    return { exists: true, readableFile: true, error: null };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { exists: false, readableFile: false, error: null };
    }
    return {
      exists: true,
      readableFile: false,
      error: String(err?.message || err?.code || err || 'sqlite_cold_archive_stat_failed')
    };
  }
}

function forEachSqliteLedgerCallSync(ledgerJsonPath, onCall, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync || typeof onCall !== 'function') {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: false, coldArchiveFailed: false, coldError: null, scanned: 0 };
  }
  const hotPath = options.includeHot !== false ? getPricingLedgerSqlitePath(ledgerJsonPath) : '';
  const coldPath = options.includeColdArchive !== false ? getPricingLedgerColdArchivePath(ledgerJsonPath) : '';
  const hasHot = Boolean(hotPath && fs.existsSync(hotPath));
  const coldProbe = coldPath ? probeSqliteColdArchiveSync(coldPath) : { exists: false, readableFile: false, error: null };
  const hasCold = Boolean(coldProbe.exists);
  if (!hasHot && !hasCold) {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: false, coldArchiveFailed: false, coldError: null, scanned: 0 };
  }

  const seenKeys = hasHot && hasCold && coldProbe.readableFile ? new Set() : null;
  let scanned = 0;
  let hotOk = false;
  let coldOk = false;
  let coldError = coldProbe.error || null;

  const streamOneFile = (dbPath, isHot) => {
    try {
      const res = streamSqliteLedgerFileRowsSync(
        dbPath,
        'SELECT call_key, payload FROM calls',
        [],
        (parsed, k) => {
          if (seenKeys) {
            if (isHot) {
              seenKeys.add(k);
            } else if (seenKeys.has(k)) {
              return;
            }
          }
          onCall(parsed, k, isHot ? 'hot' : 'cold');
          scanned += 1;
        },
        isHot ? options : { ...(options || {}), allowLegacyEmptyColdArchive: true }
      );
      if (!res || !res.ok) {
        if (!isHot) coldError = String(res?.error || 'sqlite_schema_version_mismatch');
        return false;
      }
      return true;
    } catch (err) {
      if (!isHot) {
        coldError = String(err?.message || err?.code || err || 'sqlite_cold_archive_read_failed');
      }
      return false;
    }
  };

  if (hasHot) hotOk = streamOneFile(hotPath, true);
  if (options.requireHot && !hotOk) {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: hasCold, coldArchiveFailed: false, coldError: null, scanned };
  }
  if (hasCold && coldProbe.readableFile) coldOk = streamOneFile(coldPath, false);
  const coldArchiveFailed = Boolean(hasCold && !coldOk);
  const finalColdError = coldArchiveFailed ? (coldError || 'sqlite_cold_archive_read_failed') : null;
  const ok = (hotOk || coldOk) && !(options.requireColdArchive && coldArchiveFailed);
  return {
    ok,
    hotOk,
    coldOk,
    hasColdArchive: hasCold,
    coldArchiveFailed,
    coldError: finalColdError,
    scanned
  };
}

function listSqliteLedgerAccountScopesSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync) return { ok: false, rawScopes: [] };
  const hotPath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!hotPath || !fs.existsSync(hotPath)) return { ok: false, rawScopes: [] };
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      const db = new DatabaseSync(hotPath, { open: true, readOnly: true });
      try {
        try { db.exec('PRAGMA query_only = ON;'); } catch { }
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'calls'").get();
        if (!tbl) {
          return { ok: false, rawScopes: [], error: 'sqlite_calls_table_missing' };
        }
        const rows = db.prepare('SELECT DISTINCT account_scope_key FROM calls').all();
        const rawScopes = [];
        let hasNull = false;
        for (const r of rows || []) {
          const val = r?.account_scope_key;
          if (val === null || val === undefined || String(val).trim() === '') {
            hasNull = true;
          } else {
            rawScopes.push(String(val));
          }
        }
        return { ok: true, rawScopes, hasNull, sqlitePath: hotPath };
      } finally {
        try { db.close(); } catch { }
      }
    }, options);
  } catch (err) {
    return { ok: false, rawScopes: [], error: err?.message || 'sqlite_list_scopes_failed' };
  }
}

function countSqliteSpeedSamplesByModelsInDb(db, modelExactIds = []) {
  const counts = Object.create(null);
  const cleanIds = Array.from(new Set((Array.isArray(modelExactIds) ? modelExactIds : []).map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true, counts, nullModelCount: 0 };
  const meta = readLedgerSqliteMetaMap(db);
  if (meta.calls_wave1_cols_ready !== '1') {
    return { ok: false, reason: 'wave1_not_ready', counts, nullModelCount: 0 };
  }
  const ph = cleanIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT LOWER(COALESCE(model_exact_id, '')) AS mid, COUNT(*) AS cnt FROM calls WHERE has_speed_metrics = 1 AND LOWER(COALESCE(model_exact_id, '')) IN (${ph}) GROUP BY mid`
  ).all(...cleanIds);
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r && r.mid) counts[String(r.mid)] = Number(r.cnt || 0);
  }
  const nullRow = db.prepare(
    "SELECT COUNT(*) AS cnt FROM calls WHERE has_speed_metrics = 1 AND LOWER(COALESCE(model_exact_id, '')) = ''"
  ).get();
  return { ok: true, counts, nullModelCount: Number(nullRow?.cnt || 0) };
}

function countSqliteSpeedSamplesByModelsSync(ledgerJsonPath, modelExactIds = [], options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const hotPath = getPricingLedgerSqlitePath(ledgerJsonPath);
  const counts = Object.create(null);
  if (!DatabaseSync || !hotPath || !fs.existsSync(hotPath)) {
    return { ok: false, counts, nullModelCount: 0 };
  }
  const cleanIds = Array.from(new Set((Array.isArray(modelExactIds) ? modelExactIds : []).map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)));
  if (cleanIds.length === 0) return { ok: true, counts, nullModelCount: 0 };
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      const db = new DatabaseSync(hotPath, { readOnly: true });
      try {
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        return countSqliteSpeedSamplesByModelsInDb(db, cleanIds);
      } finally {
        try { db.close(); } catch { }
      }
    }, options);
  } catch {
    return { ok: false, counts, nullModelCount: 0 };
  }
}

function buildSqliteHotCallsQuery(meta, options = {}, paramsOut = []) {
  const wave1Ready = meta && meta.calls_wave1_cols_ready === '1';
  const whereClauses = [];
  paramsOut.length = 0;
  if (options.unpricedOnly) {
    whereClauses.push(wave1Ready ? 'is_priced = 0' : "COALESCE(json_extract(payload, '$.isPriced'), 0) != 1");
  }
  if (options.speedMetricsOnly) {
    whereClauses.push(
      wave1Ready
        ? 'has_speed_metrics = 1'
        : "(json_extract(payload, '$.durationSec') IS NOT NULL"
          + " OR json_extract(payload, '$.tps') IS NOT NULL"
          + " OR json_extract(payload, '$.ttftSec') IS NOT NULL"
          + " OR json_extract(payload, '$.streamingSec') IS NOT NULL)"
    );
  }
  if (Array.isArray(options.modelExactIds) && options.modelExactIds.length > 0) {
    const cleanIds = Array.from(new Set(options.modelExactIds.map((m) => String(m || '').trim().toLowerCase()).filter(Boolean)));
    if (cleanIds.length > 0) {
      const idClause = `LOWER(COALESCE(model_exact_id, '')) IN (${cleanIds.map(() => '?').join(',')})`;
      if (options.includeNullModelExactId === true) {
        whereClauses.push(`(${idClause} OR model_exact_id IS NULL OR model_exact_id = '')`);
      } else {
        whereClauses.push(idClause);
      }
      paramsOut.push(...cleanIds);
    }
  }
  if (Array.isArray(options.exactAccountScopeKeys)) {
    const nonNull = [];
    let includeNull = false;
    for (const k of options.exactAccountScopeKeys) {
      if (k === null || k === undefined || k === '') includeNull = true;
      else nonNull.push(String(k));
    }
    if (nonNull.length === 0 && !includeNull) {
      return 'SELECT call_key, payload FROM calls WHERE 1 = 0';
    }
    const parts = [];
    if (nonNull.length > 0) {
      parts.push(`account_scope_key IN (${nonNull.map(() => '?').join(',')})`);
      paramsOut.push(...nonNull);
    }
    if (includeNull) {
      parts.push("(account_scope_key IS NULL OR account_scope_key = '')");
    }
    whereClauses.push(`(${parts.join(' OR ')})`);
  } else if (Array.isArray(options.excludeAccountScopeKeys) && options.excludeAccountScopeKeys.length > 0) {
    const excl = options.excludeAccountScopeKeys.filter((k) => typeof k === 'string' && k.length > 0);
    if (excl.length > 0) {
      whereClauses.push(`(account_scope_key IS NULL OR account_scope_key = '' OR account_scope_key NOT IN (${excl.map(() => '?').join(',')}))`);
      paramsOut.push(...excl);
    }
  }
  return whereClauses.length > 0
    ? `SELECT call_key, payload FROM calls WHERE ${whereClauses.join(' AND ')}`
    : 'SELECT call_key, payload FROM calls';
}

function forEachSqliteLedgerHotCallsInDb(db, optionsOrCb, maybeOnCall) {
  const options = typeof optionsOrCb === 'function' ? {} : (optionsOrCb && typeof optionsOrCb === 'object' ? optionsOrCb : {});
  const onCall = typeof optionsOrCb === 'function' ? optionsOrCb : maybeOnCall;
  if (!db || typeof onCall !== 'function') return { ok: false, scanned: 0 };
  const meta = readLedgerSqliteMetaMap(db);
  if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
    return { ok: false, scanned: 0 };
  }
  const params = [];
  const rawSql = buildSqliteHotCallsQuery(meta, options, params);
  const hydrateCols = getCallsHydrateSelectColsForDb(db);
  const sql = rawSql.replace(/SELECT\s+call_key\s*,\s*payload\s+FROM\s+calls/gi, `SELECT ${hydrateCols} FROM calls`);
  const stmt = db.prepare(sql);
  const emittedKeys = new Set();
  let scanned = 0;
  let iter = null;
  try {
    iter = params.length > 0 ? stmt.iterate(...params) : stmt.iterate();
    for (let step = iter.next(); !step.done; step = iter.next()) {
      const row = step.value;
      const k = row && row.call_key;
      if (k && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && !emittedKeys.has(k)) {
        const parsed = parseCallRowFromDb(row);
        if (parsed && typeof parsed === 'object') {
          scanned += 1;
          onCall(parsed, k);
          emittedKeys.add(k);
        }
      }
    }
    iter = null;
  } finally {
    closeSqliteIteratorSafe(iter);
  }
  return {
    ok: true,
    scanned,
    version: meta.version || '1.0.0',
    updatedAt: meta.updatedAt || ''
  };
}

function forEachSqliteLedgerHotCallsSync(ledgerJsonPath, optionsOrCb, maybeOnCall) {
  const options = typeof optionsOrCb === 'function' ? {} : (optionsOrCb && typeof optionsOrCb === 'object' ? optionsOrCb : {});
  const onCall = typeof optionsOrCb === 'function' ? optionsOrCb : maybeOnCall;
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync || typeof onCall !== 'function') return { ok: false, scanned: 0 };
  const hotPath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!hotPath || !fs.existsSync(hotPath)) return { ok: false, scanned: 0 };

  let scanned = 0;
  try {
    const params = [];
    const res = streamSqliteLedgerFileRowsSync(
      hotPath,
      (meta) => buildSqliteHotCallsQuery(meta, options, params),
      params,
      (parsed, k) => {
        scanned += 1;
        onCall(parsed, k);
      },
      options
    );
    if (!res || !res.ok || !res.meta) return { ok: false, scanned };
    return {
      ok: true,
      scanned,
      version: res.meta.version || '1.0.0',
      updatedAt: res.meta.updatedAt || '',
      sqlitePath: hotPath
    };
  } catch (err) {
    return { ok: false, scanned, error: err?.message || 'sqlite_hot_stream_failed' };
  }
}

function forEachSqliteLedgerCallsInWindowSync(ledgerJsonPath, query = {}, onCall) {
  const DatabaseSync = resolveSqliteDatabaseSync(query);
  if (!DatabaseSync || typeof onCall !== 'function') {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: false, coldArchiveFailed: false, coldError: null, scanned: 0 };
  }
  const hotPath = query.includeHot !== false ? getPricingLedgerSqlitePath(ledgerJsonPath) : '';
  const coldPath = query.includeColdArchive !== false ? getPricingLedgerColdArchivePath(ledgerJsonPath) : '';
  const hasHot = Boolean(hotPath && fs.existsSync(hotPath));
  const coldProbe = coldPath ? probeSqliteColdArchiveSync(coldPath) : { exists: false, readableFile: false, error: null };
  const hasCold = Boolean(coldProbe.exists);
  if (!hasHot && !hasCold) {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: false, coldArchiveFailed: false, coldError: null, scanned: 0 };
  }

  const scopeKey = query.accountScopeKey ? String(query.accountScopeKey).trim() : '';
  const scopeKeyLower = scopeKey ? scopeKey.toLowerCase() : '';
  const isAsciiScopeKey = scopeKey ? isAsciiOnlyString(scopeKey) : true;
  const sourceFilter = typeof query.source === 'string' ? query.source.trim().toLowerCase() : 'all';
  const rawModels = Array.isArray(query.models) ? query.models : [];
  const modelFilterList = Array.from(
    new Set(
      rawModels.map((m) => String(m || '').trim()).filter((m) => m && m.toLowerCase() !== 'all')
    )
  );
  const parsedStartMs = normalizeStoragePosMs(query.startMs);
  const parsedEndMs = normalizeStoragePosMs(query.endMs);
  const hasStart = parsedStartMs !== null;
  const hasEnd = parsedEndMs !== null;
  const startMs = hasStart ? Math.floor(parsedStartMs) : 0;
  const endMs = hasEnd ? Math.ceil(parsedEndMs) : Number.MAX_SAFE_INTEGER;
  const seenKeys = hasHot && hasCold && coldProbe.readableFile ? new Set() : null;
  let scanned = 0;
  let hotOk = false;
  let coldOk = false;
  let coldError = coldProbe.error || null;

  const streamWindowFromFile = (dbPath, isHot) => {
    try {
      const baseConds = [];
      const baseParams = [];

      if (scopeKey) {
        if (isAsciiScopeKey) {
          baseConds.push('LOWER(account_scope_key) = ?');
          baseParams.push(scopeKeyLower);
        } else {
          baseConds.push("account_scope_key IS NOT NULL AND account_scope_key != ''");
        }
      }

      if (sourceFilter === 'cli') {
        baseConds.push('source = ?');
        baseParams.push('cli');
      } else if (sourceFilter === 'desktop' || sourceFilter === 'ide') {
        baseConds.push("(source != 'cli' OR source IS NULL)");
      }

      if (modelFilterList.length > 0) {
        const modelLowers = Array.from(
          new Set(modelFilterList.map((m) => m.toLowerCase()).filter(Boolean))
        );
        if (modelLowers.length > 0) {
          const perModelConds = modelLowers.map(
            () =>
              "(INSTR(LOWER(COALESCE(model_exact_id, '')), ?) > 0 OR INSTR(LOWER(COALESCE(payload, '')), ?) > 0)"
          );
          baseConds.push(
            `(${perModelConds.join(' OR ')} OR model_exact_id IS NULL OR model_exact_id = '' OR model_exact_id LIKE 'MODEL_PLACEHOLDER_%')`
          );
          for (const ml of modelLowers) {
            baseParams.push(ml, ml);
          }
        }
      }

      const buildBranch = (extraConds, extraParams) => {
        const conds = [...baseConds, ...extraConds];
        const where = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
        return {
          sql: `SELECT call_key, payload FROM calls${where}`,
          params: [...baseParams, ...extraParams]
        };
      };

      const branches = [];
      if (hasStart || hasEnd) {
        if (startMs > 0) {
          branches.push(buildBranch(['timestamp >= ?', 'timestamp <= ?'], [startMs, endMs]));
          branches.push(buildBranch(['timestamp <= 0'], []));
          branches.push(buildBranch(['timestamp IS NULL'], []));
        } else {
          branches.push(buildBranch(['timestamp <= ?'], [endMs]));
          branches.push(buildBranch(['timestamp IS NULL'], []));
        }
      } else {
        branches.push(buildBranch([], []));
      }

      const sql = branches.map((b) => b.sql).join(' UNION ALL ');
      const params = branches.flatMap((b) => b.params);

      const res = streamSqliteLedgerFileRowsSync(
        dbPath,
        sql,
        params,
        (parsed, k) => {
          if (seenKeys) {
            if (isHot) seenKeys.add(k);
            else if (seenKeys.has(k)) return;
          }
          if (scopeKey && !isAsciiScopeKey) {
            const recScope =
              typeof parsed?.accountScopeKey === 'string'
                ? parsed.accountScopeKey.trim().toLowerCase()
                : '';
            if (recScope !== scopeKeyLower) return;
          }
          scanned += 1;
          onCall(parsed, k, isHot ? 'hot' : 'cold');
        },
        isHot ? query : { ...(query || {}), allowLegacyEmptyColdArchive: true }
      );
      if (!res || !res.ok) {
        if (!isHot) coldError = String(res?.error || 'sqlite_schema_version_mismatch');
        return false;
      }
      return true;
    } catch (err) {
      if (!isHot) {
        coldError = String(err?.message || err?.code || err || 'sqlite_cold_archive_read_failed');
      }
      return false;
    }
  };

  if (hasHot) hotOk = streamWindowFromFile(hotPath, true);
  if (query.requireHot && !hotOk) {
    return { ok: false, hotOk: false, coldOk: false, hasColdArchive: hasCold, coldArchiveFailed: false, coldError: null, scanned };
  }
  if (hasCold && coldProbe.readableFile) coldOk = streamWindowFromFile(coldPath, false);
  const coldArchiveFailed = Boolean(hasCold && !coldOk);
  const finalColdError = coldArchiveFailed ? (coldError || 'sqlite_cold_archive_read_failed') : null;
  const ok = (hotOk || coldOk) && !(query.requireColdArchive && coldArchiveFailed);

  return {
    ok,
    hotOk,
    coldOk,
    hasColdArchive: hasCold,
    coldArchiveFailed,
    coldError: finalColdError,
    scanned
  };
}

function compareLedgerMatchedEntries(a, b, sortKey) {
  const fa = a.isInFlight ? 1 : 0;
  const fb = b.isInFlight ? 1 : 0;
  if (fa !== fb) return fb - fa;

  if (sortKey === 'time_asc') {
    const diff = a.timestampMs - b.timestampMs;
    return diff !== 0 ? diff : a.callId.localeCompare(b.callId);
  }
  if (sortKey === 'tokens_desc') {
    const diff = b.totalTokens - a.totalTokens;
    return diff !== 0 ? diff : b.timestampMs - a.timestampMs;
  }
  if (sortKey === 'cost_desc') {
    const diff = b.costUsd - a.costUsd;
    return Math.abs(diff) > 1e-12 ? (diff > 0 ? 1 : -1) : b.timestampMs - a.timestampMs;
  }
  if (sortKey === 'duration_desc') {
    const diff = b.durationMs - a.durationMs;
    return diff !== 0 ? diff : b.timestampMs - a.timestampMs;
  }
  if (sortKey === 'speed_desc') {
    const va = a.tps !== null && Number.isFinite(a.tps) && a.tps > 0;
    const vb = b.tps !== null && Number.isFinite(b.tps) && b.tps > 0;
    if (va !== vb) return va ? -1 : 1;
    if (va && vb && a.tps !== b.tps) return b.tps - a.tps;
    return b.timestampMs - a.timestampMs;
  }
  if (sortKey === 'cache_hit_asc') {
    const va = a.cacheHitPct !== null && Number.isFinite(a.cacheHitPct);
    const vb = b.cacheHitPct !== null && Number.isFinite(b.cacheHitPct);
    if (va !== vb) return va ? -1 : 1;
    if (va && vb && Math.abs(a.cacheHitPct - b.cacheHitPct) > 1e-6) {
      return a.cacheHitPct - b.cacheHitPct;
    }
    return b.timestampMs - a.timestampMs;
  }
  const tDiff = b.timestampMs - a.timestampMs;
  return tDiff !== 0 ? tDiff : b.callId.localeCompare(a.callId);
}

function insertBoundedSortedEntry(buffer, item, maxItems, sortKey) {
  if (maxItems <= 0) return;
  const len = buffer.length;
  if (len >= maxItems && compareLedgerMatchedEntries(item, buffer[len - 1], sortKey) >= 0) {
    return;
  }
  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareLedgerMatchedEntries(item, buffer[mid], sortKey) < 0) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  if (lo >= maxItems) return;
  buffer.splice(lo, 0, item);
  if (buffer.length > maxItems) {
    buffer.pop();
  }
}

function buildSqlPushdownWhereForLedger(safeQuery) {
  const conds = [];
  const params = [];
  const scopeRaw = String(safeQuery.accountScopeKey || 'all').trim();
  const scopeNorm = scopeRaw.toLowerCase();
  if (scopeNorm === 'unattributed') {
    conds.push("(account_scope_key IS NULL OR account_scope_key = '' OR LOWER(account_scope_key) = 'unattributed')");
  } else if (scopeNorm && scopeNorm !== 'all') {
    if (isAsciiOnlyString(scopeNorm)) {
      conds.push('LOWER(account_scope_key) = ?');
      params.push(scopeNorm);
    } else {
      return { whereSql: '', params: [], requiresJsScopeFilter: true };
    }
  }
  if (safeQuery.source === 'cli') {
    conds.push('source = ?');
    params.push('cli');
  } else if (safeQuery.source === 'desktop' || safeQuery.source === 'ide') {
    conds.push("(source != 'cli' OR source IS NULL)");
  }
  if (safeQuery.startMs !== null) {
    conds.push('timestamp >= ?');
    params.push(Math.floor(safeQuery.startMs));
  }
  if (safeQuery.endMs !== null) {
    conds.push('timestamp <= ?');
    params.push(Math.ceil(safeQuery.endMs));
  }
  return {
    whereSql: conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '',
    params,
    requiresJsScopeFilter: false
  };
}

function aggregateSqlitePricingSummarySync(db, whereSql, params = [], options = {}) {
  const safeWhere = typeof whereSql === 'string' ? whereSql : '';
  const safeParams = Array.isArray(params) ? params : [];
  const extraCond = typeof options.extraCondSql === 'string' && options.extraCondSql.trim()
    ? options.extraCondSql.trim()
    : 'fast_eligible = 1';
  const condPrefix = safeWhere ? `${safeWhere} AND ${extraCond}` : ` WHERE ${extraCond}`;
  const callCols = new Set(
    db.prepare('PRAGMA table_info(calls)').all().map((r) => r && r.name).filter(Boolean)
  );
  const cwExpr = callCols.has('cache_write_tokens') ? 'COALESCE(cache_write_tokens, 0)' : '0';
  let calcFn = typeof options.calcFn === 'function' ? options.calcFn : null;
  if (!calcFn && options.calcFn !== false) {
    try {
      const { calculateRequestApiCost } = require('./meter-core');
      if (typeof calculateRequestApiCost === 'function') calcFn = calculateRequestApiCost;
    } catch { }
  }

  const aggGroups = db
    .prepare(
      `SELECT
         COALESCE(model_exact_id, '') AS model_id,
         COALESCE(pricing_date, '') AS req_date,
         CASE
           WHEN (COALESCE(input_tokens, 0) + ${cwExpr} + COALESCE(cache_read_tokens, 0)) > 200000 THEN 2
           WHEN (COALESCE(input_tokens, 0) + ${cwExpr} + COALESCE(cache_read_tokens, 0)) > 128000 THEN 1
           ELSE 0
         END AS prompt_tier,
         COALESCE(allow_stored_cost, 0) AS allow_stored_cost,
         COUNT(*) AS cnt,
         SUM(COALESCE(input_tokens, 0)) AS sum_inp,
         SUM(${cwExpr}) AS sum_cw,
         SUM(COALESCE(cache_read_tokens, 0)) AS sum_cr,
         SUM(COALESCE(output_tokens, 0)) AS sum_out,
         SUM(COALESCE(cost_usd, 0)) AS sum_stored_cost,
         SUM(COALESCE(cache_saved_usd, 0)) AS sum_stored_saved
       FROM calls${condPrefix}
       GROUP BY model_id, req_date, prompt_tier, allow_stored_cost`
    )
    .all(...safeParams);

  let totalCount = 0;
  let totalTokens = 0;
  let totalInputOnly = 0;
  let totalCacheWriteAll = 0;
  let totalCacheReadAll = 0;
  let totalOutputAll = 0;
  let totalInputAll = 0;
  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  const byModel = Object.create(null);

  const perRowRoundedCostStmt =
    calcFn && aggGroups.length > 0
      ? db.prepare(
          `SELECT
             SUM(ROUND((COALESCE(input_tokens, 0) * ? / 1000000.0) + (${cwExpr} * ? / 1000000.0) + (COALESCE(cache_read_tokens, 0) * ? / 1000000.0) + (COALESCE(output_tokens, 0) * ? / 1000000.0), 6)) AS rounded_cost,
             SUM(ROUND((COALESCE(cache_read_tokens, 0) * ? / 1000000.0), 6)) AS rounded_saved
           FROM calls${condPrefix}
             AND COALESCE(model_exact_id, '') = ?
             AND COALESCE(pricing_date, '') = ?
             AND (CASE
               WHEN (COALESCE(input_tokens, 0) + ${cwExpr} + COALESCE(cache_read_tokens, 0)) > 200000 THEN 2
               WHEN (COALESCE(input_tokens, 0) + ${cwExpr} + COALESCE(cache_read_tokens, 0)) > 128000 THEN 1
               ELSE 0
             END) = ?
             AND COALESCE(allow_stored_cost, 0) = COALESCE(?, 0)`
        )
      : null;

  for (const grp of aggGroups) {
    const cnt = Number(grp.cnt || 0);
    if (cnt <= 0) continue;
    const sumInp = Number(grp.sum_inp || 0);
    const sumCw = Number(grp.sum_cw || 0);
    const sumCr = Number(grp.sum_cr || 0);
    const sumOut = Number(grp.sum_out || 0);
    const grpTotalInp = sumInp + sumCw + sumCr;
    const grpTotalTok = grpTotalInp + sumOut;
    totalCount += cnt;
    totalInputOnly += sumInp;
    totalCacheWriteAll += sumCw;
    totalCacheReadAll += sumCr;
    totalOutputAll += sumOut;
    totalInputAll += grpTotalInp;
    totalTokens += grpTotalTok;

    let grpCost = 0;
    let grpSaved = 0;
    let pricedViaCalc = false;
    if (calcFn && grp.model_id) {
      const probeInput = grp.prompt_tier === 2 ? 250000 : grp.prompt_tier === 1 ? 150000 : 1000;
      const probe = calcFn({
        model: grp.model_id,
        modelExactId: grp.model_id,
        date: grp.req_date || undefined,
        dateSource: grp.req_date ? 'explicit' : undefined,
        inputTokens: probeInput,
        uncachedInputTokens: probeInput,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: probeInput
      });
      if (probe && probe.isPriced && probe.matchedTier) {
        const inRate = Number(probe.matchedTier.inputPerMillion || 0);
        const cwRate = Number(
          probe.matchedTier.cacheWritePerMillion
            ?? probe.matchedTier.cacheCreationPerMillion
            ?? inRate
        );
        const crRate = Number(
          probe.matchedTier.cacheReadPerMillion ?? probe.matchedTier.cachedInputPerMillion ?? inRate
        );
        const outRate = Number(probe.matchedTier.outputPerMillion || 0);
        const savedDiffRate = Math.max(0, inRate - crRate);
        const roundedRow = perRowRoundedCostStmt
          ? perRowRoundedCostStmt.get(
              inRate,
              cwRate,
              crRate,
              outRate,
              savedDiffRate,
              ...safeParams,
              grp.model_id,
              grp.req_date,
              grp.prompt_tier,
              grp.allow_stored_cost
            )
          : null;
        if (roundedRow && roundedRow.rounded_cost !== null && roundedRow.rounded_cost !== undefined) {
          grpCost = Number(roundedRow.rounded_cost || 0);
          grpSaved = Number(roundedRow.rounded_saved || 0);
        } else {
          grpCost = (sumInp * inRate + sumCw * cwRate + sumCr * crRate + sumOut * outRate) / 1e6;
          grpSaved = (sumCr * savedDiffRate) / 1e6;
        }
        pricedViaCalc = true;
      }
    }
    if (!pricedViaCalc && Number(grp.allow_stored_cost) === 1) {
      grpCost = Number(grp.sum_stored_cost || 0);
      grpSaved = Number(grp.sum_stored_saved || 0);
    }
    totalCostUsd += grpCost;
    totalCacheSavedUsd += grpSaved;

    const mKey = grp.model_id || 'unknown';
    if (!byModel[mKey]) {
      byModel[mKey] = {
        model: mKey,
        calls: 0,
        inputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
        cacheSavedUsd: 0
      };
    }
    const mb = byModel[mKey];
    mb.calls += cnt;
    mb.inputTokens += sumInp;
    mb.cacheWriteTokens += sumCw;
    mb.cacheReadTokens += sumCr;
    mb.outputTokens += sumOut;
    mb.totalTokens += grpTotalTok;
    mb.costUsd += grpCost;
    mb.cacheSavedUsd += grpSaved;
  }

  const avgCacheHitPct =
    totalInputAll > 0 ? Number(((totalCacheReadAll / totalInputAll) * 100).toFixed(1)) : null;

  return {
    count: totalCount,
    totalTokens,
    totalInputOnly,
    totalCacheWriteAll,
    totalInputAll,
    totalCacheReadAll,
    totalOutputAll,
    avgCacheHitPct,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(6)),
    byModel
  };
}

function tryFastSingleDbTimePageQuerySync(dbPath, safeQuery, options, helpers) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync || !dbPath || !fs.existsSync(dbPath)) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${resolveSqliteBusyTimeoutMs(options)};`);
    const meta = readLedgerSqliteMetaMap(db);
    if (!isSupportedLedgerSchemaVersion(meta.schema_version)) return null;

    const callCols = new Set(
      db.prepare('PRAGMA table_info(calls)').all().map((r) => r && r.name).filter(Boolean)
    );
    if (!callCols.has('fast_eligible') || !callCols.has('input_tokens')) {
      return null;
    }

    const { whereSql, params, requiresJsScopeFilter } = buildSqlPushdownWhereForLedger(safeQuery);
    if (requiresJsScopeFilter) {
      return null;
    }
    const fallbackRow = db
      .prepare(
        `SELECT 1 AS hit FROM calls${whereSql}${whereSql ? ' AND ' : ' WHERE '}(fast_eligible IS NULL OR fast_eligible = 2) LIMIT 1`
      )
      .get(...params);
    if (fallbackRow && fallbackRow.hit === 1) {
      return null;
    }

    const targetNeed = safeQuery.offset + safeQuery.limit;
    const orderDir = safeQuery.sortBy === 'time_asc' ? 'ASC' : 'DESC';
    const seenIds = new Set();
    const collected = [];
    let scanned = 0;

    const pushRow = (row) => {
      if (!row || typeof row.payload !== 'string') return;
      scanned += 1;
      const call = parseCallRowFromDb(row);
      if (!call || typeof call !== 'object') return;
      const callKey = String(row.call_key || '');
      const metrics = helpers.extractLedgerRecordMetrics(call, {
        resolveCost: helpers.resolveCost,
        getSessionTitle: options.getSessionTitle,
        callKey
      });
      const dedupKey = String(
        call.callId ||
          callKey ||
          `${metrics.source}:${metrics.cascadeId}:${call.stepIndex ?? ''}:${metrics.timestampMs}`
      );
      if (seenIds.has(dedupKey)) return;
      if (
        !helpers.matchesLedgerFilter(call, helpers.normalizedFilter, {
          metrics,
          requirePositiveTokensOrError: true
        })
      ) {
        return;
      }
      seenIds.add(dedupKey);
      collected.push({
        record: call.callId ? call : { ...call, callId: String(callKey || dedupKey) },
        callKey,
        timestampMs: metrics.timestampMs,
        isInFlight: metrics.status.isStreaming,
        callId: metrics.callId || String(callKey || dedupKey)
      });
    };

    const hydrateCols = getCallsHydrateSelectColsForDb(db);
    const inFlightRows = db
      .prepare(
        `SELECT ${hydrateCols} FROM calls${whereSql}${whereSql ? ' AND ' : ' WHERE '}is_in_flight = 1 ORDER BY timestamp ${orderDir}, call_key ${orderDir}`
      )
      .all(...params);
    for (const r of inFlightRows) {
      pushRow(r);
    }

    if (collected.length < targetNeed) {
      const fetchLimit = Math.max(targetNeed + 8, 16);
      const pageRows = db
        .prepare(
          `SELECT ${hydrateCols} FROM calls${whereSql}${whereSql ? ' AND ' : ' WHERE '}fast_eligible = 1 ORDER BY timestamp ${orderDir}, call_key ${orderDir} LIMIT ?`
        )
        .all(...params, fetchLimit);
      for (let i = 0; i < pageRows.length; i++) {
        pushRow(pageRows[i]);
        if (collected.length >= targetNeed) break;
      }
    }

    collected.sort((a, b) => compareLedgerMatchedEntries(a, b, safeQuery.sortBy));
    const pageSlice = collected
      .slice(safeQuery.offset, safeQuery.offset + safeQuery.limit)
      .map(formatLedgerPageRecord);

    const modelRows = db
      .prepare(
        `SELECT DISTINCT model_exact_id AS mid FROM calls${whereSql}${whereSql ? ' AND ' : ' WHERE '}model_exact_id IS NOT NULL AND model_exact_id != ''`
      )
      .all(...params);
    const modelSet = new Set();
    for (const mr of modelRows) {
      const s = String(mr?.mid || '').trim();
      if (!s || s === 'unattributed' || /^model_placeholder_/i.test(s) || /^unknown$/i.test(s)) {
        continue;
      }
      modelSet.add(s);
    }

    const summaryAgg = aggregateSqlitePricingSummarySync(db, whereSql, params, {
      extraCondSql: 'fast_eligible = 1',
      calcFn: helpers.calcFn || false
    });
    const totalCount = summaryAgg.count;

    return {
      ok: true,
      sqliteOk: true,
      scanned,
      totalCount,
      offset: safeQuery.offset,
      limit: safeQuery.limit,
      hasMore: safeQuery.offset + pageSlice.length < totalCount,
      records: pageSlice,
      availableModels: Array.from(modelSet).sort((a, b) => a.localeCompare(b)),
      filters: helpers.buildActiveFilterMetadata(safeQuery),
      summary: {
        count: summaryAgg.count,
        totalTokens: summaryAgg.totalTokens,
        totalInputAll: summaryAgg.totalInputAll,
        totalCacheReadAll: summaryAgg.totalCacheReadAll,
        avgCacheHitPct: summaryAgg.avgCacheHitPct,
        totalCostUsd: summaryAgg.totalCostUsd,
        totalCacheSavedUsd: summaryAgg.totalCacheSavedUsd
      }
    };
  } catch {
    return null;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {}
    }
  }
}

function getLedgerLruCacheEntry(cache, key) {
  if (!cache.has(key)) return null;
  const entry = cache.get(key);
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function setLedgerLruCacheEntry(cache, key, entry) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_LEDGER_PAGE_SUMMARY_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function readFileHeaderSliceHexSync(filePath, offset, length) {
  if (!filePath || length <= 0) return '';
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, offset);
    return bytesRead > 0 ? buf.subarray(0, bytesRead).toString('hex') : '';
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function readSqliteFileStatRevisionSync(dbPath) {
  if (!dbPath) return 'none';
  let mtimeNs = '0';
  let ctimeNs = '0';
  let size = '0';
  let ino = '0';
  try {
    const st = fs.statSync(dbPath, { bigint: true });
    mtimeNs = String(st.mtimeNs ?? 0n);
    ctimeNs = String(st.ctimeNs ?? 0n);
    size = String(st.size ?? 0n);
    ino = String(st.ino ?? 0n);
  } catch {
    return 'missing';
  }
  const changeCounterHex = readFileHeaderSliceHexSync(dbPath, 24, 4);
  const walPath = `${dbPath}-wal`;
  let walMtimeNs = '0';
  let walCtimeNs = '0';
  let walSize = '0';
  let walIno = '0';
  let walHeaderHex = '';
  try {
    const wst = fs.statSync(walPath, { bigint: true });
    if (wst.size > 0n) {
      walMtimeNs = String(wst.mtimeNs ?? 0n);
      walCtimeNs = String(wst.ctimeNs ?? 0n);
      walSize = String(wst.size ?? 0n);
      walIno = String(wst.ino ?? 0n);
      walHeaderHex = readFileHeaderSliceHexSync(walPath, 0, 24);
    }
  } catch {}
  const epoch = getSqliteWriteEpoch(dbPath);
  return `${ino}:${mtimeNs}:${ctimeNs}:${size}:${changeCounterHex}:${walIno}:${walMtimeNs}:${walCtimeNs}:${walSize}:${walHeaderHex}:${epoch}`;
}

function isLedgerHandleRevisionStableSync(handle) {
  if (!handle || !handle.dbPath) return true;
  return readSqliteFileStatRevisionSync(handle.dbPath) === handle.preStatRev;
}

function openLedgerReadOnlyHandleSync(dbPath, DatabaseSync, busyTimeoutMs) {
  let db = null;
  let inTx = false;
  try {
    const preStatRev = readSqliteFileStatRevisionSync(dbPath);
    db = new DatabaseSync(dbPath, { readOnly: true });
    execSqliteReadOnlyPragmas(db, busyTimeoutMs);
    db.exec('BEGIN DEFERRED');
    inTx = true;
    const meta = readLedgerSqliteMetaMap(db);
    if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
      finishSqliteReadTransactionSafe(db, inTx, true);
      try {
        db.close();
      } catch {}
      return {
        ok: false,
        error: 'sqlite_schema_version_mismatch',
        db: null,
        dbPath,
        meta: null,
        preStatRev: '',
        revision: ''
      };
    }
    const updatedAt = meta && typeof meta.updatedAt === 'string' ? meta.updatedAt : '';
    const revision = `${preStatRev}:${updatedAt}`;
    return { ok: true, error: null, db, dbPath, inTx: true, meta, preStatRev, revision };
  } catch (err) {
    finishSqliteReadTransactionSafe(db, inTx, false);
    if (db) {
      try {
        db.close();
      } catch {}
    }
    return {
      ok: false,
      error: String(err?.message || err?.code || err || 'sqlite_open_failed'),
      db: null,
      dbPath,
      meta: null,
      preStatRev: '',
      revision: ''
    };
  }
}

function closeLedgerReadOnlyHandleSync(handle) {
  if (!handle || !handle.db) return;
  finishSqliteReadTransactionSafe(handle.db, Boolean(handle.inTx), true);
  try {
    handle.db.close();
  } catch {}
  handle.db = null;
  handle.inTx = false;
}

function formatLedgerPageRecord(item) {
  return item.callKey ? { ...item.record, callKey: item.callKey } : item.record;
}

function streamLedgerWindowFromOpenHandleSync(handle, sqliteQuery, onRow) {
  if (!handle || !handle.db || typeof onRow !== 'function') {
    return { ok: false, scanned: 0, error: 'sqlite_handle_unavailable' };
  }
  let scanned = 0;
  let activeIter = null;
  try {
    const scopeKey = sqliteQuery.accountScopeKey ? String(sqliteQuery.accountScopeKey).trim() : '';
    const scopeKeyLower = scopeKey ? scopeKey.toLowerCase() : '';
    const isAsciiScopeKey = scopeKey ? isAsciiOnlyString(scopeKey) : true;
    const sourceFilter =
      typeof sqliteQuery.source === 'string' ? sqliteQuery.source.trim().toLowerCase() : 'all';
    const rawModels = Array.isArray(sqliteQuery.models) ? sqliteQuery.models : [];
    const modelFilterList = Array.from(
      new Set(
        rawModels.map((m) => String(m || '').trim()).filter((m) => m && m.toLowerCase() !== 'all')
      )
    );
    const parsedStartMs = normalizeStoragePosMs(sqliteQuery.startMs);
    const parsedEndMs = normalizeStoragePosMs(sqliteQuery.endMs);
    const hasStart = parsedStartMs !== null;
    const hasEnd = parsedEndMs !== null;
    const startMs = hasStart ? Math.floor(parsedStartMs) : 0;
    const endMs = hasEnd ? Math.ceil(parsedEndMs) : Number.MAX_SAFE_INTEGER;

    const baseConds = [];
    const baseParams = [];
    if (scopeKey) {
      if (isAsciiScopeKey) {
        baseConds.push('LOWER(account_scope_key) = ?');
        baseParams.push(scopeKeyLower);
      } else {
        baseConds.push("account_scope_key IS NOT NULL AND account_scope_key != ''");
      }
    }
    if (sourceFilter === 'cli') {
      baseConds.push('source = ?');
      baseParams.push('cli');
    } else if (sourceFilter === 'desktop' || sourceFilter === 'ide') {
      baseConds.push("(source != 'cli' OR source IS NULL)");
    }
    if (modelFilterList.length > 0) {
      const modelLowers = Array.from(
        new Set(modelFilterList.map((m) => m.toLowerCase()).filter(Boolean))
      );
      if (modelLowers.length > 0) {
        const perModelConds = modelLowers.map(
          () =>
            "(INSTR(LOWER(COALESCE(model_exact_id, '')), ?) > 0 OR INSTR(LOWER(COALESCE(payload, '')), ?) > 0)"
        );
        baseConds.push(
          `(${perModelConds.join(' OR ')} OR model_exact_id IS NULL OR model_exact_id = '' OR model_exact_id LIKE 'MODEL_PLACEHOLDER_%')`
        );
        for (const ml of modelLowers) {
          baseParams.push(ml, ml);
        }
      }
    }

    const hydrateCols = getCallsHydrateSelectColsForDb(handle.db);
    const buildBranch = (extraConds, extraParams) => {
      const conds = [...baseConds, ...extraConds];
      const where = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
      return {
        sql: `SELECT ${hydrateCols} FROM calls${where}`,
        params: [...baseParams, ...extraParams]
      };
    };

    const branches = [];
    if (hasStart || hasEnd) {
      if (startMs > 0) {
        branches.push(buildBranch(['timestamp >= ?', 'timestamp <= ?'], [startMs, endMs]));
        branches.push(buildBranch(['timestamp <= 0'], []));
        branches.push(buildBranch(['timestamp IS NULL'], []));
      } else {
        branches.push(buildBranch(['timestamp <= ?'], [endMs]));
        branches.push(buildBranch(['timestamp IS NULL'], []));
      }
    } else {
      branches.push(buildBranch([], []));
    }

    const sql = branches.map((b) => b.sql).join(' UNION ALL ');
    const params = branches.flatMap((b) => b.params);
    const stmt = handle.db.prepare(sql);
    const handleRow = (row) => {
      if (!row || typeof row.payload !== 'string') return;
      const k = row.call_key;
      if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
      const parsed = parseCallRowFromDb(row);
      if (!parsed || typeof parsed !== 'object') return;
      if (scopeKey && !isAsciiScopeKey) {
        const recScope =
          typeof parsed.accountScopeKey === 'string'
            ? parsed.accountScopeKey.trim().toLowerCase()
            : '';
        if (recScope !== scopeKeyLower) return;
      }
      scanned += 1;
      onRow(parsed, k, row.timestamp);
    };

    try {
      if (typeof stmt.iterate === 'function') {
        activeIter = params.length > 0 ? stmt.iterate(...params) : stmt.iterate();
        for (let step = activeIter.next(); !step.done; step = activeIter.next()) {
          handleRow(step.value);
        }
        activeIter = null;
      } else {
        const rows = params.length > 0 ? stmt.all(...params) : stmt.all();
        for (let i = 0; i < rows.length; i++) {
          handleRow(rows[i]);
        }
      }
    } finally {
      closeSqliteIteratorSafe(activeIter);
      activeIter = null;
    }
    return { ok: true, scanned, error: null };
  } catch (err) {
    return {
      ok: false,
      scanned,
      error: String(err?.message || err?.code || err || 'sqlite_window_stream_failed')
    };
  }
}

function buildLedgerPageErrorResponse(error, safeQuery, scanned, buildActiveFilterMetadata) {
  return {
    ok: false,
    error,
    sqliteOk: false,
    scanned,
    totalCount: 0,
    offset: safeQuery.offset,
    limit: safeQuery.limit,
    hasMore: false,
    records: [],
    availableModels: [],
    filters: buildActiveFilterMetadata(safeQuery),
    summary: {
      count: 0,
      totalTokens: 0,
      totalInputAll: 0,
      totalCacheReadAll: 0,
      avgCacheHitPct: null,
      totalCostUsd: 0,
      totalCacheSavedUsd: 0
    }
  };
}

function buildLedgerMatchedItem(call, callKey, metrics, dedupKey) {
  const rawTps = Number(call.tps);
  const durSec =
    metrics.durationMs !== null && metrics.durationMs > 0 ? metrics.durationMs / 1000 : null;
  const tps =
    Number.isFinite(rawTps) && rawTps > 0
      ? rawTps
      : metrics.tokens.outputTokens > 0 && durSec !== null && durSec >= 0.25
        ? metrics.tokens.outputTokens / durSec
        : null;

  return {
    record: call.callId ? call : { ...call, callId: String(callKey || dedupKey) },
    callKey: String(callKey || ''),
    timestampMs: metrics.timestampMs,
    totalTokens: metrics.tokens.totalTokens,
    totalInput: metrics.tokens.totalInput,
    cacheRead: metrics.tokens.cacheRead,
    costUsd: metrics.costUsd ?? 0,
    rawCostUsd: metrics.costUsd,
    cacheSavedUsd: metrics.cacheSavedUsd || 0,
    durationMs: metrics.durationMs ?? 0,
    tps,
    cacheHitPct: metrics.cacheHitPct,
    isInFlight: metrics.status.isStreaming,
    callId: metrics.callId || String(callKey || dedupKey)
  };
}

function buildLedgerWindowWhereParts(sqliteQuery) {
  const scopeKey = sqliteQuery.accountScopeKey ? String(sqliteQuery.accountScopeKey).trim() : '';
  const sourceFilter =
    typeof sqliteQuery.source === 'string' ? sqliteQuery.source.trim().toLowerCase() : 'all';
  const rawModels = Array.isArray(sqliteQuery.models) ? sqliteQuery.models : [];
  const modelFilterList = Array.from(
    new Set(
      rawModels.map((m) => String(m || '').trim()).filter((m) => m && m.toLowerCase() !== 'all')
    )
  );
  const parsedStartMs = normalizeStoragePosMs(sqliteQuery.startMs);
  const parsedEndMs = normalizeStoragePosMs(sqliteQuery.endMs);
  const hasStart = parsedStartMs !== null;
  const hasEnd = parsedEndMs !== null;
  const startMs = hasStart ? Math.floor(parsedStartMs) : 0;
  const endMs = hasEnd ? Math.ceil(parsedEndMs) : Number.MAX_SAFE_INTEGER;

  const baseConds = [];
  const baseParams = [];

  const scopeLower = scopeKey ? scopeKey.toLowerCase() : '';
  const isAsciiScopeKey = scopeKey ? isAsciiOnlyString(scopeKey) : true;
  if (scopeLower) {
    if (isAsciiScopeKey) {
      baseConds.push('LOWER(account_scope_key) = ?');
      baseParams.push(scopeLower);
    } else {
      baseConds.push("account_scope_key IS NOT NULL AND account_scope_key != ''");
    }
  }

  if (sourceFilter === 'cli') {
    baseConds.push('source = ?');
    baseParams.push('cli');
  } else if (sourceFilter === 'desktop' || sourceFilter === 'ide') {
    baseConds.push("(source != 'cli' OR source IS NULL)");
  }

  if (modelFilterList.length > 0) {
    const modelLowers = Array.from(
      new Set(modelFilterList.map((m) => m.toLowerCase()).filter(Boolean))
    );
    if (modelLowers.length > 0) {
      const perModelConds = modelLowers.map(
        () =>
          "(INSTR(LOWER(COALESCE(model_exact_id, '')), ?) > 0 OR INSTR(LOWER(COALESCE(payload, '')), ?) > 0)"
      );
      baseConds.push(
        `(${perModelConds.join(' OR ')} OR model_exact_id IS NULL OR model_exact_id = '' OR model_exact_id LIKE 'MODEL_PLACEHOLDER_%')`
      );
      for (const ml of modelLowers) {
        baseParams.push(ml, ml);
      }
    }
  }

  if (hasStart || hasEnd) {
    if (startMs > 0) {
      baseConds.push(
        '((timestamp >= ? AND timestamp <= ?) OR timestamp <= 0 OR timestamp IS NULL)'
      );
      baseParams.push(startMs, endMs);
    } else {
      baseConds.push('(timestamp <= ? OR timestamp IS NULL)');
      baseParams.push(endMs);
    }
  }

  return {
    scopeLower,
    sourceFilter,
    hasStart,
    hasEnd,
    startMs,
    endMs,
    baseConds,
    baseParams
  };
}

function isEligibleForIndexedTimePagination(safeQuery) {
  if (safeQuery.sortBy !== 'time_desc' && safeQuery.sortBy !== 'time_asc') return false;
  if (safeQuery.annotationFilter && safeQuery.annotationFilter !== 'all') return false;
  if (safeQuery.query) return false;
  if (Array.isArray(safeQuery.models) && safeQuery.models.length > 0) return false;
  if (safeQuery.status && safeQuery.status !== 'all') return false;
  if (safeQuery.minCostUsd !== null || safeQuery.maxCostUsd !== null) return false;
  if (safeQuery.minDurationMs !== null || safeQuery.maxDurationMs !== null) return false;
  if (safeQuery.minTokens !== null || safeQuery.maxTokens !== null) return false;
  if (safeQuery.maxCacheHitPct !== null) return false;
  const scopeNorm = String(safeQuery.accountScopeKey || 'all')
    .trim()
    .toLowerCase();
  if (scopeNorm === 'unattributed') return false;
  return true;
}

function buildLedgerPageCacheKey(
  safeQuery,
  sqliteQuery,
  hotPathKey,
  coldPathKey,
  hotRev,
  coldRev,
  options,
  windowModelsOnly,
  calcFn,
  pricingVersion
) {
  const calcId = getLedgerPageCallbackId(calcFn || options.calculateCost);
  const titleId = getLedgerPageCallbackId(options.getSessionTitle);
  const parts = [
    hotPathKey,
    coldPathKey,
    hotRev,
    coldRev,
    sqliteQuery.includeHot ? '1' : '0',
    sqliteQuery.includeColdArchive ? '1' : '0',
    String(safeQuery.accountScopeKey || 'all').toLowerCase(),
    safeQuery.source || 'all',
    safeQuery.startMs ?? '',
    safeQuery.endMs ?? '',
    (safeQuery.models || []).join('\x1e')
  ];
  if (!windowModelsOnly) {
    parts.push(
      safeQuery.status || 'all',
      safeQuery.annotationFilter || 'all',
      safeQuery.query || '',
      safeQuery.minCostUsd ?? '',
      safeQuery.maxCostUsd ?? '',
      safeQuery.minDurationMs ?? '',
      safeQuery.maxDurationMs ?? '',
      safeQuery.minTokens ?? '',
      safeQuery.maxTokens ?? '',
      safeQuery.maxCacheHitPct ?? '',
      calcId,
      pricingVersion ?? '',
      titleId
    );
  }
  return parts.join('\x1f');
}

function fetchCallsByKeysFromDb(db, keys) {
  const out = [];
  if (!db || !Array.isArray(keys) || keys.length === 0) return out;
  const hydrateCols = getCallsHydrateSelectColsForDb(db);
  const CHUNK = 400;
  for (let i = 0; i < keys.length; i += CHUNK) {
    const chunk = keys.slice(i, i + CHUNK);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT ${hydrateCols} FROM calls WHERE call_key IN (${placeholders})`)
      .all(...chunk);
    for (let r = 0; r < rows.length; r++) out.push(rows[r]);
  }
  return out;
}

function createIndexedLedgerCursor(
  db,
  tier,
  scopeLower,
  sourceFilter,
  rangeBounds,
  isAsc,
  initialBatchSize,
  includeNullPhase
) {
  const baseConds = [];
  const baseParams = [];
  if (scopeLower) {
    if (isAsciiOnlyString(scopeLower)) {
      baseConds.push('LOWER(account_scope_key) = ?');
      baseParams.push(scopeLower);
    } else {
      baseConds.push("account_scope_key IS NOT NULL AND account_scope_key != ''");
    }
  }
  if (sourceFilter === 'cli') {
    baseConds.push('source = ?');
    baseParams.push('cli');
  } else if (sourceFilter === 'desktop' || sourceFilter === 'ide') {
    baseConds.push("(source != 'cli' OR source IS NULL)");
  }

  const hasRange = Boolean(rangeBounds.hasStart || rangeBounds.hasEnd);
  const nonNullConds = [...baseConds];
  const nonNullParams = [...baseParams];
  if (hasRange) {
    const effStart = rangeBounds.hasStart ? Math.max(1, rangeBounds.startMs) : 1;
    nonNullConds.push('timestamp >= ?', 'timestamp <= ?');
    nonNullParams.push(effStart, rangeBounds.endMs);
  } else {
    nonNullConds.push('timestamp IS NOT NULL');
  }

  const orderDir = isAsc ? 'ASC' : 'DESC';
  const cmpOp = isAsc ? '>' : '<';
  const hydrateCols = getCallsHydrateSelectColsForDb(db);
  const nonNullFirstSql = `SELECT rowid AS _rowid, ${hydrateCols} FROM calls WHERE ${nonNullConds.join(' AND ')} ORDER BY timestamp ${orderDir}, rowid ${orderDir} LIMIT ?`;
  const nonNullNextSql = `SELECT rowid AS _rowid, ${hydrateCols} FROM calls WHERE ${[...nonNullConds, `(timestamp, rowid) ${cmpOp} (?, ?)`].join(' AND ')} ORDER BY timestamp ${orderDir}, rowid ${orderDir} LIMIT ?`;

  const nullConds = [...baseConds, 'timestamp IS NULL'];
  const nullFirstSql = `SELECT rowid AS _rowid, ${hydrateCols} FROM calls WHERE ${nullConds.join(' AND ')} ORDER BY rowid ${orderDir} LIMIT ?`;
  const nullNextSql = `SELECT rowid AS _rowid, ${hydrateCols} FROM calls WHERE ${[...nullConds, `rowid ${cmpOp} ?`].join(' AND ')} ORDER BY rowid ${orderDir} LIMIT ?`;

  const phases =
    !hasRange && includeNullPhase
      ? isAsc
        ? ['null', 'non_null']
        : ['non_null', 'null']
      : ['non_null'];

  const cursor = {
    tier,
    db,
    buffer: [],
    index: 0,
    exhausted: false,
    phaseIdx: 0,
    phaseExhausted: false,
    lastTs: null,
    lastRowId: null,
    batchSize: initialBatchSize,
    hotShadowSet: null,
    refill(requestedSize) {
      while (!this.exhausted) {
        if (this.phaseExhausted) {
          this.phaseIdx += 1;
          this.phaseExhausted = false;
          this.lastTs = null;
          this.lastRowId = null;
          if (this.phaseIdx >= phases.length) {
            this.exhausted = true;
            this.buffer = [];
            this.index = 0;
            this.hotShadowSet = null;
            return;
          }
        }
        const phase = phases[this.phaseIdx];
        const limit = Math.max(32, requestedSize || this.batchSize);
        let rows;
        if (phase === 'null') {
          rows =
            this.lastRowId === null
              ? this.db.prepare(nullFirstSql).all(...baseParams, limit)
              : this.db.prepare(nullNextSql).all(...baseParams, this.lastRowId, limit);
        } else {
          rows =
            this.lastRowId === null
              ? this.db.prepare(nonNullFirstSql).all(...nonNullParams, limit)
              : this.db
                  .prepare(nonNullNextSql)
                  .all(...nonNullParams, this.lastTs, this.lastRowId, limit);
        }
        this.batchSize = Math.min(512, Math.max(64, this.batchSize * 2));
        if (rows.length < limit) {
          this.phaseExhausted = true;
          if (this.phaseIdx + 1 >= phases.length) {
            this.exhausted = true;
          }
        }
        if (rows.length > 0) {
          const last = rows[rows.length - 1];
          this.lastTs = last.timestamp;
          this.lastRowId = last._rowid;
          this.buffer = rows;
          this.index = 0;
          this.hotShadowSet = null;
          return;
        }
      }
      this.buffer = [];
      this.index = 0;
      this.hotShadowSet = null;
    },
    peek() {
      if (this.index >= this.buffer.length) {
        if (this.exhausted && !this.phaseExhausted) return null;
        this.refill(this.batchSize);
      }
      return this.index < this.buffer.length ? this.buffer[this.index] : null;
    },
    pop() {
      const row = this.peek();
      if (!row) return null;
      this.index += 1;
      return row;
    }
  };
  return cursor;
}

function queryIndexedTimeOrderedPageSync(
  hotHandle,
  coldHandle,
  safeQuery,
  sqliteQuery,
  normalizedFilter,
  cachedSummary,
  options,
  resolveCost,
  extractLedgerRecordMetrics,
  matchesLedgerFilter,
  buildActiveFilterMetadata
) {
  const isAsc = safeQuery.sortBy === 'time_asc';
  const targetCount = safeQuery.offset + safeQuery.limit;
  let scanned = 0;

  if (safeQuery.offset >= cachedSummary.totalCount) {
    return {
      ok: true,
      sqliteOk: true,
      scanned: 0,
      totalCount: cachedSummary.totalCount,
      offset: safeQuery.offset,
      limit: safeQuery.limit,
      hasMore: false,
      records: [],
      availableModels: cachedSummary.availableModels.slice(),
      filters: buildActiveFilterMetadata(safeQuery),
      summary: { ...cachedSummary.summary }
    };
  }

  const seenCallIds = new Set();
  const seenHotKeys = new Set();
  const pinnedInFlight = [];

  const evalRow = (row, tier) => {
    const callKey = row && row.call_key;
    if (
      !callKey ||
      callKey === '__proto__' ||
      callKey === 'constructor' ||
      callKey === 'prototype'
    ) {
      return null;
    }
    const parsed = parseCallRowFromDb(row);
    if (!parsed || typeof parsed !== 'object') return null;
    scanned += 1;
    const metrics = extractLedgerRecordMetrics(parsed, {
      resolveCost,
      getSessionTitle: options.getSessionTitle,
      callKey
    });
    const dedupKey = String(
      parsed.callId ||
        callKey ||
        `${metrics.source}:${metrics.cascadeId}:${parsed.stepIndex ?? ''}:${metrics.timestampMs}`
    );
    if (seenCallIds.has(dedupKey)) return null;
    if (
      !matchesLedgerFilter(parsed, normalizedFilter, {
        metrics,
        requirePositiveTokensOrError: true
      })
    ) {
      return null;
    }
    seenCallIds.add(dedupKey);
    if (tier === 'hot') seenHotKeys.add(callKey);
    return buildLedgerMatchedItem(parsed, callKey, metrics, dedupKey);
  };

  if (hotHandle && cachedSummary.inFlightHotKeys.length > 0) {
    const rows = fetchCallsByKeysFromDb(hotHandle.db, cachedSummary.inFlightHotKeys);
    for (let i = 0; i < rows.length; i++) {
      const item = evalRow(rows[i], 'hot');
      if (item && item.isInFlight) pinnedInFlight.push(item);
    }
  }
  if (coldHandle && cachedSummary.inFlightColdKeys.length > 0) {
    const coldKeys = cachedSummary.inFlightColdKeys.filter((k) => !seenHotKeys.has(k));
    if (coldKeys.length > 0) {
      const rows = fetchCallsByKeysFromDb(coldHandle.db, coldKeys);
      for (let i = 0; i < rows.length; i++) {
        const item = evalRow(rows[i], 'cold');
        if (item && item.isInFlight) pinnedInFlight.push(item);
      }
    }
  }
  if (pinnedInFlight.length > 1) {
    pinnedInFlight.sort((a, b) => compareLedgerMatchedEntries(a, b, safeQuery.sortBy));
  }

  if (targetCount <= pinnedInFlight.length) {
    const pageSlice = pinnedInFlight
      .slice(safeQuery.offset, targetCount)
      .map(formatLedgerPageRecord);
    return {
      ok: true,
      sqliteOk: true,
      scanned,
      totalCount: cachedSummary.totalCount,
      offset: safeQuery.offset,
      limit: safeQuery.limit,
      hasMore: safeQuery.offset + pageSlice.length < cachedSummary.totalCount,
      records: pageSlice,
      availableModels: cachedSummary.availableModels.slice(),
      filters: buildActiveFilterMetadata(safeQuery),
      summary: { ...cachedSummary.summary }
    };
  }

  const remainingNeeded = targetCount - pinnedInFlight.length;
  const scopeKey = sqliteQuery.accountScopeKey ? String(sqliteQuery.accountScopeKey).trim() : '';
  const scopeLower = scopeKey ? scopeKey.toLowerCase() : '';
  const sourceFilter =
    typeof sqliteQuery.source === 'string' ? sqliteQuery.source.trim().toLowerCase() : 'all';
  const parsedStartMs = normalizeStoragePosMs(sqliteQuery.startMs);
  const parsedEndMs = normalizeStoragePosMs(sqliteQuery.endMs);
  const rangeBounds = {
    hasStart: parsedStartMs !== null,
    hasEnd: parsedEndMs !== null,
    startMs: parsedStartMs !== null ? Math.floor(parsedStartMs) : 0,
    endMs: parsedEndMs !== null ? Math.ceil(parsedEndMs) : Number.MAX_SAFE_INTEGER
  };
  const includeNullPhase = Boolean(cachedSummary.hasNullTimestamps);

  const cursors = [];
  const addCursorsForHandle = (handle, tier, initialSize) => {
    if (!handle || !handle.db) return;
    cursors.push(
      createIndexedLedgerCursor(
        handle.db,
        tier,
        scopeLower,
        sourceFilter,
        rangeBounds,
        isAsc,
        initialSize,
        includeNullPhase
      )
    );
  };

  const hotBatch = Math.min(512, Math.max(64, remainingNeeded + 16));
  const coldBatch = Math.min(64, Math.max(32, remainingNeeded + 16));
  addCursorsForHandle(hotHandle, 'hot', hotBatch);
  addCursorsForHandle(coldHandle, 'cold', coldBatch);

  const ensureColdShadowChecked = (cursor) => {
    if (cursor.hotShadowSet !== null) return;
    cursor.hotShadowSet = new Set();
    if (!hotHandle || !hotHandle.db || cursor.buffer.length === 0) return;
    const keysToCheck = [];
    for (let i = cursor.index; i < cursor.buffer.length; i++) {
      const k = cursor.buffer[i].call_key;
      if (k && !seenHotKeys.has(k)) keysToCheck.push(k);
    }
    if (keysToCheck.length === 0) return;
    const CHUNK = 400;
    for (let i = 0; i < keysToCheck.length; i += CHUNK) {
      const chunk = keysToCheck.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const found = hotHandle.db
        .prepare(`SELECT call_key FROM calls WHERE call_key IN (${placeholders})`)
        .all(...chunk);
      for (let j = 0; j < found.length; j++) {
        cursor.hotShadowSet.add(found[j].call_key);
      }
    }
  };

  const completedMatched = [];
  let boundaryTs = null;

  while (true) {
    let bestCursor = null;
    let bestRow = null;
    for (let i = 0; i < cursors.length; i++) {
      const cur = cursors[i];
      const row = cur.peek();
      if (!row) continue;
      if (!bestRow) {
        bestRow = row;
        bestCursor = cur;
        continue;
      }
      const rTs = Number(row.timestamp) || 0;
      const bTs = Number(bestRow.timestamp) || 0;
      const better = isAsc
        ? rTs < bTs || (rTs === bTs && cur.tier === 'hot' && bestCursor.tier !== 'hot')
        : rTs > bTs || (rTs === bTs && cur.tier === 'hot' && bestCursor.tier !== 'hot');
      if (better) {
        bestRow = row;
        bestCursor = cur;
      }
    }
    if (!bestRow || !bestCursor) break;

    const nextTs = Number(bestRow.timestamp) || 0;
    if (boundaryTs !== null) {
      const pastBoundary = isAsc ? nextTs > boundaryTs : nextTs < boundaryTs;
      if (pastBoundary) break;
    }

    bestCursor.pop();

    if (bestCursor.tier === 'cold') {
      if (seenHotKeys.has(bestRow.call_key)) continue;
      if (hotHandle) {
        ensureColdShadowChecked(bestCursor);
        if (bestCursor.hotShadowSet.has(bestRow.call_key)) continue;
      }
    } else if (bestRow.call_key) {
      seenHotKeys.add(bestRow.call_key);
    }

    const item = evalRow(bestRow, bestCursor.tier);
    if (!item || item.isInFlight) continue;

    completedMatched.push(item);
    if (boundaryTs === null && completedMatched.length >= remainingNeeded) {
      boundaryTs = item.timestampMs;
    }
  }

  completedMatched.sort((a, b) => compareLedgerMatchedEntries(a, b, safeQuery.sortBy));
  const combined =
    pinnedInFlight.length > 0 ? [...pinnedInFlight, ...completedMatched] : completedMatched;
  const pageSlice = combined.slice(safeQuery.offset, targetCount).map(formatLedgerPageRecord);

  return {
    ok: true,
    sqliteOk: true,
    scanned,
    totalCount: cachedSummary.totalCount,
    offset: safeQuery.offset,
    limit: safeQuery.limit,
    hasMore: safeQuery.offset + pageSlice.length < cachedSummary.totalCount,
    records: pageSlice,
    availableModels: cachedSummary.availableModels.slice(),
    filters: buildActiveFilterMetadata(safeQuery),
    summary: { ...cachedSummary.summary }
  };
}

function queryAnnotationFirstPageSync(
  ledgerJsonPath,
  hotHandle,
  coldHandle,
  hotPathKey,
  coldPathKey,
  safeQuery,
  sqliteQuery,
  normalizedFilter,
  options,
  calcFn,
  pricingVersion,
  resolveCost,
  extractLedgerRecordMetrics,
  matchesLedgerFilter,
  resolvePrimaryModelId,
  buildActiveFilterMetadata
) {
  const { loadAnnotationFilterCandidatesSync, makeCascadeStepKey } = require('./meter-annotations');
  const candidateRes = loadAnnotationFilterCandidatesSync(
    ledgerJsonPath,
    safeQuery.annotationFilter,
    options
  );
  const annotationsIndex = candidateRes.annotationsIndex || {
    byCallKey: {},
    byCascadeStep: {},
    byUnboundCascadeStep: {}
  };
  const callKeys = candidateRes.callKeys || [];
  const unboundSteps = candidateRes.unboundSteps || [];
  const allSteps = candidateRes.allSteps || [];

  const hotRev = hotHandle ? hotHandle.revision : 'none';
  const coldRev = coldHandle ? coldHandle.revision : 'none';
  const modelsCacheKey = buildLedgerPageCacheKey(
    safeQuery,
    sqliteQuery,
    hotPathKey,
    coldPathKey,
    hotRev,
    coldRev,
    options,
    true,
    calcFn,
    pricingVersion
  );
  const cachedModelsEntry = getLedgerLruCacheEntry(ledgerPageModelsCache, modelsCacheKey);
  const needModels = !cachedModelsEntry;

  const modelSet = new Set(cachedModelsEntry ? cachedModelsEntry.availableModels : []);
  const matched = [];
  const seenCallIds = new Set();
  const seenHotKeys = new Set();
  const foundCallKeys = new Set();
  const foundPayloadCallIds = new Set();
  const coldModelSamples = [];
  let scanned = 0;

  const resolveSummary = (item) => {
    const ck = String(item.callKey || '').trim();
    const cid = String(item.record?.callId || '').trim();
    if (ck && annotationsIndex.byCallKey[ck]) return annotationsIndex.byCallKey[ck];
    if (cid && annotationsIndex.byCallKey[cid]) return annotationsIndex.byCallKey[cid];
    const stepKey = makeCascadeStepKey(
      item.record?.cascadeId || item.record?.sessionId || '',
      item.record?.stepIndex
    );
    if (!stepKey) return null;
    if (ck || cid) {
      return annotationsIndex.byUnboundCascadeStep?.[stepKey] || null;
    }
    return annotationsIndex.byCascadeStep?.[stepKey] || null;
  };
  const af = safeQuery.annotationFilter;
  const matchesAnnotation = (item) => {
    const annSummary = resolveSummary(item);
    if (af === 'annotated') return Boolean(annSummary && annSummary.count > 0);
    if (af === 'positive') return annSummary?.sentiment === 'positive';
    if (af === 'negative') return annSummary?.sentiment === 'negative';
    return true;
  };

  const windowParts = buildLedgerWindowWhereParts(sqliteQuery);
  const windowAnd =
    windowParts.baseConds.length > 0 ? ` AND ${windowParts.baseConds.join(' AND ')}` : '';
  const nonPlaceholderCond =
    "model_exact_id IS NOT NULL AND model_exact_id != '' AND model_exact_id NOT LIKE 'MODEL_PLACEHOLDER_%'";
  const placeholderCond =
    "(model_exact_id IS NULL OR model_exact_id = '' OR model_exact_id LIKE 'MODEL_PLACEHOLDER_%')";

  const buildModelSampleSql = (db) => {
    const hydrateCols = getCallsHydrateSelectColsForDb(db);
    const hydrateColsC = getCallsHydrateSelectColsForDb(db, 'c');
    const concreteSql =
      `SELECT 1 AS _kind, ${hydrateColsC} FROM ` +
      `(SELECT DISTINCT model_exact_id FROM calls WHERE ${nonPlaceholderCond}${windowAnd}) d ` +
      `JOIN calls c ON c.rowid = (SELECT rowid FROM calls WHERE model_exact_id = d.model_exact_id${windowAnd} LIMIT 1)`;
    const placeholderSql = `SELECT 2 AS _kind, ${hydrateCols} FROM calls WHERE ${placeholderCond}${windowAnd}`;
    return {
      sql: `${concreteSql} UNION ALL ${placeholderSql}`,
      params: [...windowParts.baseParams, ...windowParts.baseParams, ...windowParts.baseParams]
    };
  };

  const checkHotShadowedKeys = (keys) => {
    const shadowed = new Set();
    if (!hotHandle || !hotHandle.db || !Array.isArray(keys) || keys.length === 0) return shadowed;
    const CHUNK = 400;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const chunk = keys.slice(i, i + CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      const found = hotHandle.db
        .prepare(`SELECT call_key FROM calls WHERE call_key IN (${placeholders})`)
        .all(...chunk);
      for (let j = 0; j < found.length; j++) shadowed.add(found[j].call_key);
    }
    return shadowed;
  };

  const scanDivergentModelExactId = (db, tier, modelExactId) => {
    if (!db || !modelExactId) return;
    const hydrateCols = getCallsHydrateSelectColsForDb(db);
    const rows = db
      .prepare(`SELECT ${hydrateCols} FROM calls WHERE model_exact_id = ?${windowAnd}`)
      .all(modelExactId, ...windowParts.baseParams);
    let shadowedSet = null;
    if (tier === 'cold' && hotHandle && hotHandle.db && rows.length > 0) {
      shadowedSet = checkHotShadowedKeys(rows.map((r) => r.call_key).filter(Boolean));
    }
    for (let i = 0; i < rows.length; i++) {
      if (shadowedSet && shadowedSet.has(rows[i].call_key)) continue;
      const parsed = parseCallRowFromDb(rows[i]);
      if (!parsed || typeof parsed !== 'object') continue;
      const pm = resolvePrimaryModelId(parsed);
      if (pm) modelSet.add(pm);
    }
  };

  const emittedHotKeys = new Set();
  const emittedColdKeys = new Set();

  const processCandidateRow = (row, tier) => {
    const k = row && row.call_key;
    if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    foundCallKeys.add(k);
    const emittedKeys = tier === 'hot' ? emittedHotKeys : emittedColdKeys;
    if (emittedKeys.has(k)) return;
    emittedKeys.add(k);
    if (tier === 'hot') seenHotKeys.add(k);
    else if (seenHotKeys.has(k)) return;

    const parsed = parseCallRowFromDb(row);
    if (!parsed || typeof parsed !== 'object') return;
    if (parsed.callId) foundPayloadCallIds.add(String(parsed.callId).trim());
    scanned += 1;
    const metrics = extractLedgerRecordMetrics(parsed, {
      resolveCost,
      getSessionTitle: options.getSessionTitle,
      callKey: k
    });
    const dedupKey = String(
      parsed.callId ||
        k ||
        `${metrics.source}:${metrics.cascadeId}:${parsed.stepIndex ?? ''}:${metrics.timestampMs}`
    );
    if (seenCallIds.has(dedupKey)) return;
    if (metrics.primaryModel) modelSet.add(metrics.primaryModel);
    if (
      !matchesLedgerFilter(parsed, normalizedFilter, {
        metrics,
        requirePositiveTokensOrError: true
      })
    ) {
      return;
    }
    const item = buildLedgerMatchedItem(parsed, k, metrics, dedupKey);
    if (!matchesAnnotation(item)) return;
    seenCallIds.add(dedupKey);
    matched.push(item);
  };

  const fetchFromHandle = (handle, tier) => {
    if (!handle || !handle.db) return;
    const db = handle.db;
    const hydrateCols = getCallsHydrateSelectColsForDb(db);
    const divergentHotModelExactIds = new Set();

    const processHotModelSampleRow = (row) => {
      if (!row || !row.payload) return;
      const parsed = parseCallRowFromDb(row);
      if (!parsed || typeof parsed !== 'object') return;
      const pm = resolvePrimaryModelId(parsed);
      if (pm) modelSet.add(pm);
      if (
        row._kind === 1 &&
        row.model_exact_id &&
        typeof parsed.modelKey === 'string' &&
        parsed.modelKey.trim() &&
        parsed.modelKey.trim() !== row.model_exact_id
      ) {
        divergentHotModelExactIds.add(row.model_exact_id);
      }
    };

    const subqueries = [];
    const KEY_CHUNK = 400;
    const STEP_CHUNK = 200;

    for (let i = 0; i < callKeys.length; i += KEY_CHUNK) {
      const chunk = callKeys.slice(i, i + KEY_CHUNK);
      const placeholders = chunk.map(() => '?').join(',');
      subqueries.push({
        sql: `SELECT 0 AS _kind, ${hydrateCols} FROM calls WHERE call_key IN (${placeholders})`,
        params: chunk
      });
    }
    for (let i = 0; i < unboundSteps.length; i += STEP_CHUNK) {
      const chunk = unboundSteps.slice(i, i + STEP_CHUNK);
      const clauses = [];
      const params = [];
      for (let j = 0; j < chunk.length; j++) {
        clauses.push('(cascade_id_lower = ? AND step_index = ?)');
        params.push(chunk[j].cascadeIdLower, chunk[j].stepIndex);
      }
      subqueries.push({
        sql: `SELECT 0 AS _kind, ${hydrateCols} FROM calls WHERE ${clauses.join(' OR ')}`,
        params
      });
    }

    if (needModels) {
      const modelSub = buildModelSampleSql(db);
      if (subqueries.length === 0) {
        subqueries.push(modelSub);
      } else {
        subqueries[0] = {
          sql: `${subqueries[0].sql} UNION ALL ${modelSub.sql}`,
          params: [...subqueries[0].params, ...modelSub.params]
        };
      }
    }

    for (let i = 0; i < subqueries.length; i++) {
      const sq = subqueries[i];
      const rows =
        sq.params.length > 0 ? db.prepare(sq.sql).all(...sq.params) : db.prepare(sq.sql).all();
      for (let r = 0; r < rows.length; r++) {
        if (rows[r]._kind === 1 || rows[r]._kind === 2) {
          if (tier === 'hot') processHotModelSampleRow(rows[r]);
          else coldModelSamples.push(rows[r]);
        } else {
          processCandidateRow(rows[r], tier);
        }
      }
    }

    for (const modelExactId of divergentHotModelExactIds) {
      scanDivergentModelExactId(db, 'hot', modelExactId);
    }
  };

  fetchFromHandle(hotHandle, 'hot');
  fetchFromHandle(coldHandle, 'cold');

  const unmatchedCallKeys = callKeys.filter(
    (k) => !foundCallKeys.has(k) && !foundPayloadCallIds.has(k)
  );
  if (unmatchedCallKeys.length > 0) {
    const unboundStepKeySet = new Set(
      unboundSteps.map((s) => `${s.cascadeIdLower}#${s.stepIndex}`)
    );
    const extraSteps = allSteps.filter(
      (s) => !unboundStepKeySet.has(`${s.cascadeIdLower}#${s.stepIndex}`)
    );
    const runFallbackCandidateQueries = (handle, tier) => {
      if (!handle || !handle.db) return;
      const db = handle.db;
      const hydrateCols = getCallsHydrateSelectColsForDb(db);
      const KEY_CHUNK = 400;
      const STEP_CHUNK = 200;
      for (let i = 0; i < unmatchedCallKeys.length; i += KEY_CHUNK) {
        const chunk = unmatchedCallKeys.slice(i, i + KEY_CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const rows = db
          .prepare(`SELECT ${hydrateCols} FROM calls WHERE response_id IN (${placeholders})`)
          .all(...chunk);
        for (let r = 0; r < rows.length; r++) processCandidateRow(rows[r], tier);
      }
      for (let i = 0; i < extraSteps.length; i += STEP_CHUNK) {
        const chunk = extraSteps.slice(i, i + STEP_CHUNK);
        const clauses = [];
        const params = [];
        for (let j = 0; j < chunk.length; j++) {
          clauses.push('(cascade_id_lower = ? AND step_index = ?)');
          params.push(chunk[j].cascadeIdLower, chunk[j].stepIndex);
        }
        const rows = db
          .prepare(`SELECT ${hydrateCols} FROM calls WHERE ${clauses.join(' OR ')}`)
          .all(...params);
        for (let r = 0; r < rows.length; r++) processCandidateRow(rows[r], tier);
      }
    };
    runFallbackCandidateQueries(hotHandle, 'hot');
    runFallbackCandidateQueries(coldHandle, 'cold');

    const stillUnmatched = unmatchedCallKeys.filter(
      (k) => !foundCallKeys.has(k) && !foundPayloadCallIds.has(k)
    );
    if (stillUnmatched.length > 0) {
      const runPayloadCallIdFallback = (handle, tier) => {
        if (!handle || !handle.db) return;
        const db = handle.db;
        const hydrateCols = getCallsHydrateSelectColsForDb(db);
        const PAYLOAD_CHUNK = 50;
        for (let i = 0; i < stillUnmatched.length; i += PAYLOAD_CHUNK) {
          const chunk = stillUnmatched.slice(i, i + PAYLOAD_CHUNK);
          const clauses = chunk.map(() => 'INSTR(payload, ?) > 0').join(' OR ');
          const rows = db
            .prepare(`SELECT ${hydrateCols} FROM calls WHERE ${clauses}`)
            .all(...chunk);
          for (let r = 0; r < rows.length; r++) processCandidateRow(rows[r], tier);
        }
      };
      runPayloadCallIdFallback(hotHandle, 'hot');
      runPayloadCallIdFallback(coldHandle, 'cold');
    }
  }

  if (needModels && coldModelSamples.length > 0) {
    const coldSampleKeys = coldModelSamples.map((r) => r.call_key).filter(Boolean);
    const shadowedKeys =
      hotHandle && hotHandle.db ? checkHotShadowedKeys(coldSampleKeys) : new Set();
    const shadowedConcreteModelExactIds = new Set();
    const divergentColdModelExactIds = new Set();

    for (let i = 0; i < coldModelSamples.length; i++) {
      const row = coldModelSamples[i];
      if (row.call_key && shadowedKeys.has(row.call_key)) {
        if (row._kind === 1 && row.model_exact_id) {
          shadowedConcreteModelExactIds.add(row.model_exact_id);
        }
        continue;
      }
      if (!row.payload) continue;
      const parsed = parseCallRowFromDb(row);
      if (!parsed || typeof parsed !== 'object') continue;
      const pm = resolvePrimaryModelId(parsed);
      if (pm) modelSet.add(pm);
      if (
        row._kind === 1 &&
        row.model_exact_id &&
        typeof parsed.modelKey === 'string' &&
        parsed.modelKey.trim() &&
        parsed.modelKey.trim() !== row.model_exact_id
      ) {
        divergentColdModelExactIds.add(row.model_exact_id);
      }
    }

    if (coldHandle && coldHandle.db) {
      const coldHydrateCols = getCallsHydrateSelectColsForDb(coldHandle.db);
      for (const modelExactId of shadowedConcreteModelExactIds) {
        const rows = coldHandle.db
          .prepare(`SELECT ${coldHydrateCols} FROM calls WHERE model_exact_id = ?${windowAnd}`)
          .all(modelExactId, ...windowParts.baseParams);
        if (rows.length === 0) continue;
        const batchShadowed = checkHotShadowedKeys(rows.map((r) => r.call_key).filter(Boolean));
        for (let i = 0; i < rows.length; i++) {
          if (batchShadowed.has(rows[i].call_key)) continue;
          const parsed = parseCallRowFromDb(rows[i]);
          if (!parsed || typeof parsed !== 'object') continue;
          const pm = resolvePrimaryModelId(parsed);
          if (pm) modelSet.add(pm);
          if (
            typeof parsed.modelKey === 'string' &&
            parsed.modelKey.trim() &&
            parsed.modelKey.trim() !== modelExactId
          ) {
            divergentColdModelExactIds.add(modelExactId);
          } else {
            break;
          }
        }
      }
      for (const modelExactId of divergentColdModelExactIds) {
        scanDivergentModelExactId(coldHandle.db, 'cold', modelExactId);
      }
    }
  }

  const availableModels = Array.from(modelSet).sort((a, b) => a.localeCompare(b));
  if (
    needModels &&
    isLedgerHandleRevisionStableSync(hotHandle) &&
    isLedgerHandleRevisionStableSync(coldHandle)
  ) {
    setLedgerLruCacheEntry(ledgerPageModelsCache, modelsCacheKey, {
      hotPathKey,
      coldPathKey,
      availableModels
    });
  }

  let totalTokens = 0;
  let totalInputAll = 0;
  let totalCacheReadAll = 0;
  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  for (let i = 0; i < matched.length; i++) {
    const item = matched[i];
    totalTokens += item.totalTokens;
    totalInputAll += item.totalInput;
    totalCacheReadAll += item.cacheRead;
    if (item.rawCostUsd !== null && Number.isFinite(item.rawCostUsd)) {
      totalCostUsd += item.rawCostUsd;
    }
    totalCacheSavedUsd += item.cacheSavedUsd || 0;
  }

  matched.sort((a, b) => compareLedgerMatchedEntries(a, b, safeQuery.sortBy));

  const totalCount = matched.length;
  const pageSlice = matched
    .slice(safeQuery.offset, safeQuery.offset + safeQuery.limit)
    .map(formatLedgerPageRecord);
  const avgCacheHitPct =
    totalInputAll > 0 ? Number(((totalCacheReadAll / totalInputAll) * 100).toFixed(1)) : null;

  return {
    ok: true,
    sqliteOk: true,
    scanned,
    totalCount,
    offset: safeQuery.offset,
    limit: safeQuery.limit,
    hasMore: safeQuery.offset + pageSlice.length < totalCount,
    records: pageSlice,
    availableModels,
    filters: buildActiveFilterMetadata(safeQuery),
    summary: {
      count: totalCount,
      totalTokens,
      totalInputAll,
      totalCacheReadAll,
      avgCacheHitPct,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(6))
    }
  };
}

function querySqliteLedgerPageSync(ledgerJsonPath, rawQuery = {}, options = {}) {
  const {
    pickLedgerQueryRequest,
    resolveLedgerRecordCost,
    extractLedgerRecordMetrics,
    matchesLedgerFilter,
    resolvePrimaryModelId,
    buildActiveFilterMetadata
  } = require('./meter-ledger-filter');

  const safeQuery = pickLedgerQueryRequest(rawQuery);
  const normalizedFilter = { ...safeQuery, __normalized: true };

  const hasCustomCalcCost = typeof options.calculateCost === 'function';
  let calcFn = hasCustomCalcCost ? options.calculateCost : null;
  let pricingVersion = '';
  try {
    const meterCore = require('./meter-core');
    if (!calcFn && typeof meterCore.calculateRequestApiCost === 'function') {
      calcFn = meterCore.calculateRequestApiCost;
    }
    if (typeof meterCore.getPricingCatalogVersion === 'function') {
      pricingVersion = String(meterCore.getPricingCatalogVersion() ?? '');
    }
  } catch {}

  const resolveCost = (rec, tokens) =>
    resolveLedgerRecordCost(rec, tokens, { calculateCost: calcFn });

  const sqliteQuery = {
    includeHot:
      options.includeHot !== undefined ? options.includeHot !== false : safeQuery.includeHot,
    includeColdArchive:
      options.includeColdArchive !== undefined
        ? options.includeColdArchive !== false
        : safeQuery.includeColdArchive,
    ...(options.DatabaseSync ? { DatabaseSync: options.DatabaseSync } : {})
  };
  const scopeNorm = String(safeQuery.accountScopeKey || 'all')
    .trim()
    .toLowerCase();
  if (scopeNorm && scopeNorm !== 'all' && scopeNorm !== 'unattributed') {
    sqliteQuery.accountScopeKey = safeQuery.accountScopeKey;
  }
  if (safeQuery.source !== 'all') sqliteQuery.source = safeQuery.source;
  if (safeQuery.startMs !== null) sqliteQuery.startMs = safeQuery.startMs;
  if (safeQuery.endMs !== null) sqliteQuery.endMs = safeQuery.endMs;
  if (safeQuery.models.length > 0) sqliteQuery.models = safeQuery.models;

  const DatabaseSync = resolveSqliteDatabaseSync(sqliteQuery);
  const hotPath = sqliteQuery.includeHot ? getPricingLedgerSqlitePath(ledgerJsonPath) : '';
  const coldPath = sqliteQuery.includeColdArchive
    ? getPricingLedgerColdArchivePath(ledgerJsonPath)
    : '';
  const hasHot = Boolean(DatabaseSync && hotPath && fs.existsSync(hotPath));
  const coldProbe =
    DatabaseSync && coldPath
      ? probeSqliteColdArchiveSync(coldPath)
      : { exists: false, readableFile: false, error: null };
  const hasCold = Boolean(coldProbe.exists);
  const hotPathKey = hasHot ? normalizeSqliteEpochKey(hotPath) : '';
  const coldPathKey = hasCold ? normalizeSqliteEpochKey(coldPath) : '';

  const canTrySqlTimePushdown =
    !hasCustomCalcCost &&
    (safeQuery.sortBy === 'time_desc' || safeQuery.sortBy === 'time_asc') &&
    safeQuery.status === 'all' &&
    (!safeQuery.annotationFilter || safeQuery.annotationFilter === 'all') &&
    !safeQuery.query &&
    safeQuery.models.length === 0 &&
    safeQuery.minCostUsd === null &&
    safeQuery.maxCostUsd === null &&
    safeQuery.minDurationMs === null &&
    safeQuery.maxDurationMs === null &&
    safeQuery.minTokens === null &&
    safeQuery.maxTokens === null &&
    safeQuery.maxCacheHitPct === null;

  if (canTrySqlTimePushdown && !hasCold && hasHot) {
    const fastRes = tryFastSingleDbTimePageQuerySync(hotPath, safeQuery, options, {
      calcFn,
      resolveCost,
      normalizedFilter,
      extractLedgerRecordMetrics,
      matchesLedgerFilter,
      buildActiveFilterMetadata
    });
    if (fastRes) return fastRes;
  }

  const isAnnotationFiltered = Boolean(
    safeQuery.annotationFilter && safeQuery.annotationFilter !== 'all'
  );
  const indexedEligible = isEligibleForIndexedTimePagination(safeQuery);
  const canUseDirectSqliteSnapshot =
    Boolean(DatabaseSync) && (hasHot || hasCold) && (!sqliteQuery.includeHot || hasHot);

  const useAnnotationPostFilter = isAnnotationFiltered;
  const sortKey = safeQuery.sortBy;
  const maxPageWindow = safeQuery.offset + safeQuery.limit;
  const useBoundedTopK = !useAnnotationPostFilter && !canUseDirectSqliteSnapshot && maxPageWindow <= 5000;

  const matched = [];
  const seenCallIds = new Set();
  const modelSet = new Set();
  const inFlightHotKeys = [];
  const inFlightColdKeys = [];
  let hasTimestampMismatch = false;
  let hasNullTimestamps = false;
  let streamedTotalCount = 0;
  let streamedTotalTokens = 0;
  let streamedTotalInputAll = 0;
  let streamedTotalCacheReadAll = 0;
  let streamedTotalCostUsd = 0;
  let streamedTotalCacheSavedUsd = 0;

  const collect = (call, callKey, tier, rowTimestamp = undefined) => {
    if (!call || typeof call !== 'object') return;
    const metrics = extractLedgerRecordMetrics(call, {
      resolveCost,
      getSessionTitle: options.getSessionTitle,
      callKey
    });

    const dedupKey = String(
      call.callId ||
        callKey ||
        `${metrics.source}:${metrics.cascadeId}:${call.stepIndex ?? ''}:${metrics.timestampMs}`
    );
    if (seenCallIds.has(dedupKey)) return;

    if (metrics.primaryModel) modelSet.add(metrics.primaryModel);

    if (indexedEligible && !hasTimestampMismatch && rowTimestamp !== undefined) {
      if (rowTimestamp === null) {
        if (metrics.timestampMs !== 0) hasTimestampMismatch = true;
      } else {
        const colTsNum = Number(rowTimestamp);
        if (!Number.isFinite(colTsNum) || colTsNum < 0 || colTsNum !== metrics.timestampMs) {
          hasTimestampMismatch = true;
        }
      }
    }

    if (
      !matchesLedgerFilter(call, normalizedFilter, {
        metrics,
        requirePositiveTokensOrError: true
      })
    ) {
      return;
    }

    seenCallIds.add(dedupKey);
    if (indexedEligible && rowTimestamp === null) {
      hasNullTimestamps = true;
    }

    const entry = buildLedgerMatchedItem(call, callKey, metrics, dedupKey);
    if (entry.isInFlight && callKey) {
      if (tier === 'cold') inFlightColdKeys.push(String(callKey));
      else inFlightHotKeys.push(String(callKey));
    }

    if (useBoundedTopK) {
      streamedTotalCount += 1;
      streamedTotalTokens += entry.totalTokens;
      streamedTotalInputAll += entry.totalInput;
      streamedTotalCacheReadAll += entry.cacheRead;
      if (entry.rawCostUsd !== null && Number.isFinite(entry.rawCostUsd)) {
        streamedTotalCostUsd += entry.rawCostUsd;
      }
      streamedTotalCacheSavedUsd += entry.cacheSavedUsd || 0;
      insertBoundedSortedEntry(matched, entry, maxPageWindow, sortKey);
    } else {
      matched.push(entry);
    }
  };

  if (canUseDirectSqliteSnapshot) {
    if (hasCold && !coldProbe.readableFile) {
      return buildLedgerPageErrorResponse(
        coldProbe.error || 'sqlite_cold_archive_read_failed',
        safeQuery,
        0,
        buildActiveFilterMetadata
      );
    }
    const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
    let hotHandle = null;
    let coldHandle = null;
    let scanned = 0;
    try {
      if (hasHot) {
        hotHandle = openLedgerReadOnlyHandleSync(hotPath, DatabaseSync, busyTimeoutMs);
        if (!hotHandle.ok) {
          return buildLedgerPageErrorResponse(
            'sqlite_hot_stream_failed',
            safeQuery,
            0,
            buildActiveFilterMetadata
          );
        }
      }
      if (hasCold) {
        coldHandle = openLedgerReadOnlyHandleSync(coldPath, DatabaseSync, busyTimeoutMs);
        if (!coldHandle.ok) {
          return buildLedgerPageErrorResponse(
            coldHandle.error || 'sqlite_cold_archive_read_failed',
            safeQuery,
            0,
            buildActiveFilterMetadata
          );
        }
      }

      if (isAnnotationFiltered) {
        return queryAnnotationFirstPageSync(
          ledgerJsonPath,
          hotHandle,
          coldHandle,
          hotPathKey,
          coldPathKey,
          safeQuery,
          sqliteQuery,
          normalizedFilter,
          options,
          calcFn,
          pricingVersion,
          resolveCost,
          extractLedgerRecordMetrics,
          matchesLedgerFilter,
          resolvePrimaryModelId,
          buildActiveFilterMetadata
        );
      }

      const hotRevStr = hotHandle ? hotHandle.revision : 'none';
      const coldRevStr = coldHandle ? coldHandle.revision : 'none';

      if (indexedEligible) {
        const summaryCacheKey = buildLedgerPageCacheKey(
          safeQuery,
          sqliteQuery,
          hotPathKey,
          coldPathKey,
          hotRevStr,
          coldRevStr,
          options,
          false,
          calcFn,
          pricingVersion
        );
        const cachedEntry = getLedgerLruCacheEntry(ledgerPageSummaryCache, summaryCacheKey);
        if (cachedEntry && cachedEntry.value && !cachedEntry.value.hasTimestampMismatch) {
          return queryIndexedTimeOrderedPageSync(
            hotHandle,
            coldHandle,
            safeQuery,
            sqliteQuery,
            normalizedFilter,
            cachedEntry.value,
            options,
            resolveCost,
            extractLedgerRecordMetrics,
            matchesLedgerFilter,
            buildActiveFilterMetadata
          );
        }
      }

      const seenHotKeys = hotHandle && coldHandle ? new Set() : null;
      if (hotHandle) {
        const hotStreamRes = streamLedgerWindowFromOpenHandleSync(
          hotHandle,
          sqliteQuery,
          (parsed, k, rowTs) => {
            if (seenHotKeys) seenHotKeys.add(k);
            collect(parsed, k, 'hot', rowTs);
          }
        );
        scanned += hotStreamRes.scanned || 0;
        if (!hotStreamRes.ok) {
          return buildLedgerPageErrorResponse(
            'sqlite_hot_stream_failed',
            safeQuery,
            scanned,
            buildActiveFilterMetadata
          );
        }
      }
      if (coldHandle) {
        const coldStreamRes = streamLedgerWindowFromOpenHandleSync(
          coldHandle,
          sqliteQuery,
          (parsed, k, rowTs) => {
            if (seenHotKeys && seenHotKeys.has(k)) return;
            collect(parsed, k, 'cold', rowTs);
          }
        );
        scanned += coldStreamRes.scanned || 0;
        if (!coldStreamRes.ok) {
          return buildLedgerPageErrorResponse(
            coldStreamRes.error || 'sqlite_cold_archive_read_failed',
            safeQuery,
            scanned,
            buildActiveFilterMetadata
          );
        }
      }

      let totalTokens = 0;
      let totalInputAll = 0;
      let totalCacheReadAll = 0;
      let totalCostUsd = 0;
      let totalCacheSavedUsd = 0;
      for (const item of matched) {
        totalTokens += item.totalTokens;
        totalInputAll += item.totalInput;
        totalCacheReadAll += item.cacheRead;
        if (item.rawCostUsd !== null && Number.isFinite(item.rawCostUsd)) {
          totalCostUsd += item.rawCostUsd;
        }
        totalCacheSavedUsd += item.cacheSavedUsd || 0;
      }

      matched.sort((a, b) => compareLedgerMatchedEntries(a, b, sortKey));
      const totalCount = matched.length;
      const pageSlice = matched
        .slice(safeQuery.offset, safeQuery.offset + safeQuery.limit)
        .map(formatLedgerPageRecord);
      const avgCacheHitPct =
        totalInputAll > 0 ? Number(((totalCacheReadAll / totalInputAll) * 100).toFixed(1)) : null;
      const availableModels = Array.from(modelSet).sort((a, b) => a.localeCompare(b));
      const summary = {
        count: totalCount,
        totalTokens,
        totalInputAll,
        totalCacheReadAll,
        avgCacheHitPct,
        totalCostUsd: Number(totalCostUsd.toFixed(6)),
        totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(6))
      };

      if (
        isLedgerHandleRevisionStableSync(hotHandle) &&
        isLedgerHandleRevisionStableSync(coldHandle)
      ) {
        if (indexedEligible) {
          const summaryCacheKey = buildLedgerPageCacheKey(
            safeQuery,
            sqliteQuery,
            hotPathKey,
            coldPathKey,
            hotRevStr,
            coldRevStr,
            options,
            false,
            calcFn,
            pricingVersion
          );
          setLedgerLruCacheEntry(ledgerPageSummaryCache, summaryCacheKey, {
            hotPathKey,
            coldPathKey,
            value: {
              totalCount,
              availableModels,
              summary,
              inFlightHotKeys,
              inFlightColdKeys,
              hasTimestampMismatch,
              hasNullTimestamps
            }
          });
        }
        const modelsCacheKey = buildLedgerPageCacheKey(
          safeQuery,
          sqliteQuery,
          hotPathKey,
          coldPathKey,
          hotRevStr,
          coldRevStr,
          options,
          true,
          calcFn,
          pricingVersion
        );
        setLedgerLruCacheEntry(ledgerPageModelsCache, modelsCacheKey, {
          hotPathKey,
          coldPathKey,
          availableModels
        });
      }

      return {
        ok: true,
        sqliteOk: true,
        scanned,
        totalCount,
        offset: safeQuery.offset,
        limit: safeQuery.limit,
        hasMore: safeQuery.offset + pageSlice.length < totalCount,
        records: pageSlice,
        availableModels,
        filters: buildActiveFilterMetadata(safeQuery),
        summary
      };
    } finally {
      closeLedgerReadOnlyHandleSync(hotHandle);
      closeLedgerReadOnlyHandleSync(coldHandle);
    }
  }

  const streamRes = forEachSqliteLedgerCallsInWindowSync(ledgerJsonPath, sqliteQuery, collect);
  let scanned = streamRes.scanned || 0;
  if (streamRes.coldArchiveFailed) {
    return buildLedgerPageErrorResponse(
      streamRes.coldError || 'sqlite_cold_archive_read_failed',
      safeQuery,
      scanned,
      buildActiveFilterMetadata
    );
  }
  if (sqliteQuery.includeHot && !streamRes.hotOk) {
    if (fs.existsSync(hotPath)) {
      return buildLedgerPageErrorResponse(
        'sqlite_hot_stream_failed',
        safeQuery,
        scanned,
        buildActiveFilterMetadata
      );
    }
    if (fs.existsSync(ledgerJsonPath)) {
      const meta = streamLedgerCallsSync(ledgerJsonPath, (key, call) => collect(call, key, 'hot'));
      scanned += meta.totalCalls;
    }
  }

  let filteredMatched = matched;
  if (safeQuery.annotationFilter && safeQuery.annotationFilter !== 'all' && matched.length > 0) {
    const {
      loadAnnotationFilterCandidatesSync,
      makeCascadeStepKey
    } = require('./meter-annotations');
    const candidateRes = loadAnnotationFilterCandidatesSync(
      ledgerJsonPath,
      safeQuery.annotationFilter,
      options
    );
    const annotationsIndex = candidateRes.annotationsIndex || {
      byCallKey: {},
      byCascadeStep: {},
      byUnboundCascadeStep: {}
    };
    const resolveSummary = (item) => {
      const ck = String(item.callKey || '').trim();
      const cid = String(item.record?.callId || '').trim();
      if (ck && annotationsIndex.byCallKey[ck]) return annotationsIndex.byCallKey[ck];
      if (cid && annotationsIndex.byCallKey[cid]) return annotationsIndex.byCallKey[cid];
      const stepKey = makeCascadeStepKey(
        item.record?.cascadeId || item.record?.sessionId || '',
        item.record?.stepIndex
      );
      if (!stepKey) return null;
      if (ck || cid) {
        return annotationsIndex.byUnboundCascadeStep?.[stepKey] || null;
      }
      return annotationsIndex.byCascadeStep?.[stepKey] || null;
    };
    const af = safeQuery.annotationFilter;
    filteredMatched = matched.filter((item) => {
      const annSummary = resolveSummary(item);
      if (af === 'annotated') return Boolean(annSummary && annSummary.count > 0);
      if (af === 'positive') return annSummary?.sentiment === 'positive';
      if (af === 'negative') return annSummary?.sentiment === 'negative';
      return true;
    });
  }

  let totalTokens = 0;
  let totalInputAll = 0;
  let totalCacheReadAll = 0;
  let totalCostUsd = 0;
  let totalCacheSavedUsd = 0;
  let totalCount = 0;
  let pageSlice = [];

  if (useBoundedTopK) {
    totalCount = streamedTotalCount;
    totalTokens = streamedTotalTokens;
    totalInputAll = streamedTotalInputAll;
    totalCacheReadAll = streamedTotalCacheReadAll;
    totalCostUsd = streamedTotalCostUsd;
    totalCacheSavedUsd = streamedTotalCacheSavedUsd;
    pageSlice = matched
      .slice(safeQuery.offset, safeQuery.offset + safeQuery.limit)
      .map(formatLedgerPageRecord);
  } else {
    for (const item of filteredMatched) {
      totalTokens += item.totalTokens;
      totalInputAll += item.totalInput;
      totalCacheReadAll += item.cacheRead;
      if (item.rawCostUsd !== null && Number.isFinite(item.rawCostUsd)) {
        totalCostUsd += item.rawCostUsd;
      }
      totalCacheSavedUsd += item.cacheSavedUsd || 0;
    }
    filteredMatched.sort((a, b) => compareLedgerMatchedEntries(a, b, sortKey));
    totalCount = filteredMatched.length;
    pageSlice = filteredMatched
      .slice(safeQuery.offset, safeQuery.offset + safeQuery.limit)
      .map(formatLedgerPageRecord);
  }

  const avgCacheHitPct =
    totalInputAll > 0 ? Number(((totalCacheReadAll / totalInputAll) * 100).toFixed(1)) : null;

  return {
    ok: true,
    sqliteOk: Boolean(streamRes && streamRes.ok),
    scanned,
    totalCount,
    offset: safeQuery.offset,
    limit: safeQuery.limit,
    hasMore: safeQuery.offset + pageSlice.length < totalCount,
    records: pageSlice,
    availableModels: Array.from(modelSet).sort((a, b) => a.localeCompare(b)),
    filters: buildActiveFilterMetadata(safeQuery),
    summary: {
      count: totalCount,
      totalTokens,
      totalInputAll,
      totalCacheReadAll,
      avgCacheHitPct,
      totalCostUsd: Number(totalCostUsd.toFixed(6)),
      totalCacheSavedUsd: Number(totalCacheSavedUsd.toFixed(6))
    }
  };
}

function forEachSqliteLedgerCallsBySourceSync(ledgerJsonPath, sourceValue, onCall, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const cleanSource = String(sourceValue || '').trim().toLowerCase();
  if (!DatabaseSync || !cleanSource || typeof onCall !== 'function') return { ok: false, hotOk: false, coldOk: false, scanned: 0 };
  const hotPath = options.includeHot !== false ? getPricingLedgerSqlitePath(ledgerJsonPath) : '';
  const coldPath = options.includeColdArchive === true ? getPricingLedgerColdArchivePath(ledgerJsonPath) : '';
  const hasHot = Boolean(hotPath && fs.existsSync(hotPath));
  const hasCold = Boolean(coldPath && fs.existsSync(coldPath));
  if (!hasHot && !hasCold) return { ok: false, hotOk: false, coldOk: false, scanned: 0 };

  const seenKeys = hasHot && hasCold ? new Set() : null;
  let scanned = 0;
  let hotOk = false;
  let coldOk = false;

  const streamBySource = (dbPath, isHot) => {
    try {
      const sourceCandidates = Array.from(new Set([
        cleanSource,
        cleanSource.toUpperCase(),
        cleanSource.charAt(0).toUpperCase() + cleanSource.slice(1)
      ]));
      const srcPlaceholders = sourceCandidates.map(() => '?').join(',');
      const sql = `SELECT call_key, payload FROM calls WHERE source IN (${srcPlaceholders})`;
      const res = streamSqliteLedgerFileRowsSync(
        dbPath,
        sql,
        sourceCandidates,
        (parsed, k) => {
          if (seenKeys) {
            if (isHot) seenKeys.add(k);
            else if (seenKeys.has(k)) return;
          }
          scanned += 1;
          onCall(parsed, k, isHot ? 'hot' : 'cold');
        },
        options
      );
      return Boolean(res && res.ok);
    } catch {
      return false;
    }
  };

  if (hasHot) hotOk = streamBySource(hotPath, true);
  if (options.requireHot && !hotOk) {
    return { ok: false, hotOk: false, coldOk: false, scanned };
  }
  if (hasCold) coldOk = streamBySource(coldPath, false);
  return { ok: hotOk || coldOk, hotOk, coldOk, scanned };
}

function querySqliteLedgerDetailsPageSync(ledgerJsonPath, query = {}, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, reason: 'sqlite_unavailable' };
  }
  const coldPath = getPricingLedgerColdArchivePath(ledgerJsonPath);
  if (coldPath && fs.existsSync(coldPath)) {
    return { ok: false, reason: 'has_cold_archive' };
  }
  const kind = String(query.kind || 'usageBilling').trim();
  const page = Math.max(1, Math.trunc(Number(query.page) || 1));
  const pageSize = Math.max(1, Math.min(5000, Math.trunc(Number(query.pageSize) || 200)));
  const offset = (page - 1) * pageSize;
  const accountScopeKey = typeof query.accountScopeKey === 'string' && query.accountScopeKey.trim()
    ? query.accountScopeKey.trim()
    : null;
  const startDate = typeof query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.startDate.trim())
    ? query.startDate.trim()
    : null;
  const endDate = typeof query.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.endDate.trim())
    ? query.endDate.trim()
    : null;
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      try {
        db = new DatabaseSync(sqlitePath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
          completed = true;
          return { ok: false, reason: 'schema_mismatch' };
        }
        const conds = [];
        const params = [];
        const scopeLow = (accountScopeKey && accountScopeKey !== 'all') ? accountScopeKey.toLowerCase() : null;
        if (scopeLow) {
          if (scopeLow === 'external') {
            conds.push('payload LIKE \'%"externalModel":true%\'');
          } else if (scopeLow === 'unattributed') {
            conds.push("(COALESCE(is_unattributed, 0) = 1 OR account_scope_key IS NULL OR account_scope_key = '' OR LOWER(account_scope_key) = 'unattributed')");
            conds.push('payload NOT LIKE \'%"externalModel":true%\'');
          } else {
            conds.push('LOWER(COALESCE(account_scope_key, \'\')) = ?');
            params.push(scopeLow);
            conds.push('COALESCE(is_unattributed, 0) = 0');
            conds.push('payload NOT LIKE \'%"externalModel":true%\'');
          }
        }
        if (startDate) {
          conds.push("date >= ?");
          params.push(startDate);
        }
        if (endDate) {
          conds.push("date <= ?");
          params.push(`${endDate}\uffff`);
        }
        if (kind === 'speedRecords') {
          conds.push('has_speed_metrics = 1');
        } else if (kind === 'usageBilling') {
          conds.push("date != '' AND (input_tokens > 0 OR cache_read_tokens > 0 OR output_tokens > 0 OR COALESCE(cache_write_tokens, 0) > 0)");
          conds.push("COALESCE(source, '') != 'quota_autostart_probe'");
          conds.push('payload NOT LIKE \'%"quotaAutoStartProbe":true%\'');
          conds.push('payload NOT LIKE \'%"isQuotaAutoStartProbe":true%\'');
        }
        const whereSql = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
        const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM calls${whereSql}`).get(...params);
        const total = Number(countRow?.cnt || 0);
        if (total === 0 && meta.wave1_cols_ready !== '1') {
          if (kind === 'speedRecords') {
            const nullSp = db.prepare('SELECT 1 AS hit FROM calls WHERE has_speed_metrics IS NULL LIMIT 1').get();
            if (nullSp) {
              completed = true;
              return { ok: false, reason: 'wave1_cols_not_ready' };
            }
          }
          if (scopeLow && scopeLow !== 'external') {
            const nullUn = db.prepare('SELECT 1 AS hit FROM calls WHERE is_unattributed IS NULL LIMIT 1').get();
            if (nullUn) {
              completed = true;
              return { ok: false, reason: 'wave1_cols_not_ready' };
            }
          }
        }
        const hydrateCols = getCallsHydrateSelectColsForDb(db);
        const rawRows = total > offset
          ? db.prepare(`SELECT ${hydrateCols} FROM calls${whereSql} ORDER BY timestamp DESC, call_key DESC LIMIT ? OFFSET ?`).all(...params, pageSize, offset)
          : [];
        const rows = [];
        for (let i = 0; i < rawRows.length; i += 1) {
          const parsed = parseCallRowFromDb(rawRows[i]);
          if (parsed && typeof parsed === 'object') {
            if (scopeLow === 'external' && !parsed.externalModel) continue;
            if (scopeLow && scopeLow !== 'external' && parsed.externalModel) continue;
            rows.push({ callKey: String(rawRows[i].call_key || ''), record: parsed });
          }
        }
        completed = true;
        return {
          ok: true,
          kind,
          page,
          pageSize,
          total,
          hasMore: offset + rows.length < total,
          rows
        };
      } finally {
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, options);
  } catch (err) {
    return { ok: false, reason: err?.message || 'sqlite_details_page_failed' };
  }
}

function readSqliteLedgerAllSync(ledgerJsonPath, options = {}) {
  const { sqlitePath } = resolveSqliteTargetPathWithOptions(ledgerJsonPath, options);
  return readSqliteLedgerFileAllSync(sqlitePath, options);
}

function readSqliteColdArchiveAllSync(ledgerJsonPath, options = {}) {
  return readSqliteLedgerFileAllSync(getPricingLedgerColdArchivePath(ledgerJsonPath), {
    ...(options && typeof options === 'object' ? options : {}),
    allowLegacyEmptyColdArchive: true
  });
}

function lookupSqliteLedgerCallsInDb(db, query = {}) {
  const meta = readLedgerSqliteMetaMap(db);
  if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
    return null;
  }
  const hydrateCols = getCallsHydrateSelectColsForDb(db);
  const matched = {};
  const addRow = (row) => {
    if (!row || !row.call_key) return;
    const k = row.call_key;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    if (Object.hasOwn(matched, k)) return;
    const parsed = parseCallRowFromDb(row);
    if (parsed !== null) matched[k] = parsed;
  };
  const keys = Array.isArray(query.keys) ? Array.from(new Set(query.keys.filter(Boolean))) : [];
  const responseIds = Array.isArray(query.responseIds) ? Array.from(new Set(query.responseIds.filter(Boolean))) : [];
  const cascadeStepPairs = Array.isArray(query.cascadeStepPairs) ? query.cascadeStepPairs : [];

  for (let i = 0; i < keys.length; i += 200) {
    const slice = keys.slice(i, i + 200);
    const placeholders = slice.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ${hydrateCols} FROM calls WHERE call_key IN (${placeholders})`).all(...slice);
    for (let j = 0; j < rows.length; j++) addRow(rows[j]);
  }
  for (let i = 0; i < responseIds.length; i += 200) {
    const slice = responseIds.slice(i, i + 200);
    const placeholders = slice.map(() => '?').join(',');
    const rows = db.prepare(`SELECT ${hydrateCols} FROM calls WHERE response_id IN (${placeholders})`).all(...slice);
    for (let j = 0; j < rows.length; j++) addRow(rows[j]);
  }
  if (cascadeStepPairs.length > 0) {
    const stepStmt = db.prepare(`SELECT ${hydrateCols} FROM calls WHERE cascade_id_lower = ? AND step_index = ?`);
    const seenPair = new Set();
    for (let i = 0; i < cascadeStepPairs.length; i++) {
      const pair = cascadeStepPairs[i];
      if (!pair || !pair.cascadeIdLower || !Number.isInteger(pair.stepIndex)) continue;
      const pk = `${pair.cascadeIdLower}#${pair.stepIndex}`;
      if (seenPair.has(pk)) continue;
      seenPair.add(pk);
      const rows = stepStmt.all(pair.cascadeIdLower, pair.stepIndex);
      for (let j = 0; j < rows.length; j++) addRow(rows[j]);
    }
  }
  const out = {
    ok: true,
    version: meta.version || '1.0.0',
    updatedAt: meta.updatedAt || '',
    callsWriteRev: Number.isFinite(Number(meta.calls_write_rev)) ? Math.trunc(Number(meta.calls_write_rev)) : 0,
    calls: matched
  };
  if (query.skipTotalCount !== true) {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM calls').get();
    out.totalCalls = Number(countRow?.cnt || 0);
  }
  return out;
}

function lookupSqliteLedgerCallsSync(ledgerJsonPath, query = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(query);
  const sqlitePath = (typeof query.targetSqlitePath === 'string' && query.targetSqlitePath.trim())
    ? path.resolve(query.targetSqlitePath.trim())
    : getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) return null;
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(query);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(query);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(query);
  try {
    return runWithSqliteBusyRetry(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      try {
        db = new DatabaseSync(sqlitePath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const result = lookupSqliteLedgerCallsInDb(db, query);
        completed = true;
        return result;
      } finally {
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch {
    return null;
  }
}

function lookupSqliteColdArchiveCallsSync(ledgerJsonPath, query = {}) {
  const coldPath = getPricingLedgerColdArchivePath(ledgerJsonPath);
  if (!coldPath || !fs.existsSync(coldPath)) return null;
  return lookupSqliteLedgerCallsSync(ledgerJsonPath, {
    ...(query && typeof query === 'object' ? query : {}),
    targetSqlitePath: coldPath
  });
}

function upsertSqliteColdArchiveCallsSync(ledgerJsonPath, changes = {}, options = {}) {
  const coldPath = getPricingLedgerColdArchivePath(ledgerJsonPath);
  const opts = options && typeof options === 'object' ? options : {};
  const DatabaseSync = resolveSqliteDatabaseSync(opts);
  if (!DatabaseSync || !coldPath || !fs.existsSync(coldPath)) {
    return { ok: false, error: 'sqlite_cold_archive_unavailable' };
  }
  assertSafeWriteTarget(coldPath, opts);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  const upserts = Array.isArray(changes?.upserts) ? changes.upserts : [];
  if (upserts.length === 0) {
    return { ok: true, updated: 0, coldPath };
  }
  try {
    return withSqliteBusyRetrySync(() => {
      const db = new DatabaseSync(coldPath);
      try {
        initLedgerSqliteSchema(db);
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const insertStmt = db.prepare(CALLS_INSERT_SQL);
        const metaStmt = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
        const nowMs = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
          for (let i = 0; i < upserts.length; i += 1) {
            const item = upserts[i];
            if (!item || !item.key || !item.value || typeof item.value !== 'object') continue;
            insertStmt.run(...extractSqliteCallRowFullColumns(item.key, item.value));
          }
          const rollupRows = rebuildDailyAccountRollupInDb(db, nowMs);
          metaStmt.run('rollup_ready', '1');
          metaStmt.run('updatedAt', changes.updatedAt || new Date(nowMs).toISOString());
          db.exec('COMMIT');
          bumpSqliteWriteEpoch(coldPath);
          return { ok: true, updated: upserts.length, rollupRows, coldPath };
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
      } finally {
        try { db.close(); } catch { }
      }
    }, opts);
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, error: err?.message || 'sqlite_cold_upsert_failed', coldPath };
  }
}

function applySqliteLedgerCallChangesInTx(db, ctx, payload = {}, opts = {}) {
  const upserts = Array.isArray(payload.upserts) ? payload.upserts : [];
  const deletes = Array.isArray(payload.deletes) ? payload.deletes : [];
  const upsertKeysSet = new Set(
    upserts.map((item) => (item && item.key ? String(item.key) : '')).filter(Boolean)
  );
  const selectByKey = db.prepare(`SELECT ${getCallsHydrateSelectColsForDb(db)} FROM calls WHERE call_key = ?`);
  const selectBySourceResp = db.prepare(SQL_SELECT_CALL_BY_SOURCE_RESPONSE);
  let coldArchivedKeys = null;
  if (deletes.length > 0 && opts.preserveAnnotations !== true && ctx.DatabaseSync) {
    const coldCandidatePath = getPricingLedgerColdArchivePath(ctx.resolvedJsonPath || ctx.sqlitePath);
    if (coldCandidatePath && coldCandidatePath !== ctx.sqlitePath && fs.existsSync(coldCandidatePath)) {
      let coldCheckDb = null;
      try {
        coldCheckDb = new ctx.DatabaseSync(coldCandidatePath, { readOnly: true });
        coldCheckDb.exec(`PRAGMA busy_timeout = ${ctx.busyTimeoutMs};`);
        const coldCheckStmt = coldCheckDb.prepare('SELECT 1 AS hit FROM calls WHERE call_key = ? LIMIT 1');
        coldArchivedKeys = new Set();
        for (let i = 0; i < deletes.length; i++) {
          const dk = deletes[i] ? String(deletes[i]) : '';
          if (!dk || upsertKeysSet.has(dk)) continue;
          const found = coldCheckStmt.get(dk);
          if (found && found.hit === 1) coldArchivedKeys.add(dk);
        }
      } catch {
        coldArchivedKeys = new Set(deletes.map((d) => String(d || '')).filter(Boolean));
      } finally {
        if (coldCheckDb) {
          try { coldCheckDb.close(); } catch { }
        }
      }
    }
  }
  const insertStmt = db.prepare(CALLS_INSERT_SQL);
  const deleteStmt = db.prepare('DELETE FROM calls WHERE call_key = ?');
  const deleteOtlpStateStmt = db.prepare('DELETE FROM otlp_export_state WHERE call_key = ?');
  const deleteAnnotationStmt =
    opts.preserveAnnotations === true
      ? null
      : db.prepare('DELETE FROM request_annotations WHERE call_key = ?');
  const { upsertRollup, deleteEmptyRollup } = prepareRollupStatements(db);
  const stmts = { selectByKey, selectBySourceResp, insertCall: insertStmt, deleteByKey: deleteStmt, upsertRollup, deleteEmptyRollup };
  const metaStmt = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
  const nowMs = Date.now();
  const rollupDeltaMap = new Map();
  const otlpRewindTracker = createOtlpHighWaterRewindTracker(db);
  const effectiveUpsertsByKey = new Map();
  const effectiveDeletesSet = new Set();
  for (let i = 0; i < deletes.length; i++) {
    const dk = deletes[i];
    if (!dk) continue;
    const prevRow = selectByKey.get(dk);
    if (prevRow && prevRow.payload) {
      const prevObj = parseCallRowFromDb(prevRow);
      if (prevObj) accumulateRollupDelta(rollupDeltaMap, prevObj, -1);
    }
    deleteStmt.run(dk);
    deleteOtlpStateStmt.run(dk);
    effectiveDeletesSet.add(String(dk));
    if (
      deleteAnnotationStmt &&
      !upsertKeysSet.has(String(dk)) &&
      !(coldArchivedKeys && coldArchivedKeys.has(String(dk)))
    ) {
      deleteAnnotationStmt.run(dk);
    }
  }
  for (let i = 0; i < upserts.length; i++) {
    const item = upserts[i];
    if (!item || !item.key || !item.value) continue;
    const dedupOutcome = upsertCallRowWithDedupAndRollupInTx(db, stmts, item.key, item.value, nowMs, rollupDeltaMap);
    if (dedupOutcome) {
      otlpRewindTracker.track(dedupOutcome.timestamp, dedupOutcome.callKey);
      if (dedupOutcome.droppedKey) {
        effectiveUpsertsByKey.delete(dedupOutcome.droppedKey);
        effectiveDeletesSet.add(dedupOutcome.droppedKey);
      }
      if (dedupOutcome.effectiveKey) {
        effectiveDeletesSet.delete(dedupOutcome.effectiveKey);
        effectiveUpsertsByKey.set(dedupOutcome.effectiveKey, dedupOutcome.effectiveValue);
      }
    }
  }
  otlpRewindTracker.flush();
  flushRollupDeltaMapInDb(upsertRollup, deleteEmptyRollup, rollupDeltaMap, nowMs);
  metaStmt.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
  metaStmt.run('v2_dedup_applied', '1');
  metaStmt.run('rollup_ready', '1');
  if (typeof registeredCostDetailResolver === 'function') {
    metaStmt.run('rollup_cost_breakdown_ready', '1');
    if (registeredPricingSigGetter) {
      const sigNow = String(registeredPricingSigGetter() || '');
      if (sigNow) {
        let existingSig = '';
        try {
          const sigRow = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('rollup_pricing_sig');
          existingSig = sigRow && typeof sigRow.value === 'string' ? sigRow.value : '';
        } catch { }
        if (!isPlaceholderPricingSig(sigNow) || !existingSig || isPlaceholderPricingSig(existingSig)) {
          metaStmt.run('rollup_pricing_sig', sigNow);
        }
      }
    }
  }
  metaStmt.run('v2_response_id_backfill_ver', CURRENT_RESPONSE_ID_BACKFILL_VERSION);
  if (payload.version) metaStmt.run('version', String(payload.version));
  if (payload.updatedAt) metaStmt.run('updatedAt', String(payload.updatedAt));
  const callsWriteRev = bumpCallsWriteRevInDb(db);
  const effectiveUpserts = [];
  for (const [key, value] of effectiveUpsertsByKey.entries()) {
    effectiveUpserts.push({ key, value });
  }
  return {
    ok: true,
    sqlitePath: ctx.sqlitePath,
    upserted: upserts.length,
    deleted: deletes.length,
    callsWriteRev,
    effectiveUpserts,
    effectiveDeletes: Array.from(effectiveDeletesSet)
  };
}

function isSqliteCorruptOrNotDbError(err) {
  if (!err) return false;
  const errcodeNum = Number(err.errcode);
  const baseErrcode = Number.isInteger(errcodeNum) && errcodeNum > 0 ? (errcodeNum & 0xff) : 0;
  if (baseErrcode === 11 || baseErrcode === 26) return true;
  const code = String(err.code || err.errcode || '').toUpperCase();
  const msg = String(err.message || err.errstr || '').toLowerCase();
  return code === 'SQLITE_NOTADB'
    || code === 'SQLITE_CORRUPT'
    || code.startsWith('SQLITE_CORRUPT_')
    || msg.includes('file is not a database')
    || msg.includes('database disk image is malformed')
    || msg.includes('sqlite_notadb')
    || msg.includes('sqlite_corrupt');
}

function withSqliteLedgerWriteTransactionSync(ledgerJsonPath, callback, options = undefined) {
  if (typeof callback !== 'function') {
    return { ok: false, phase: 'init', error: 'sqlite_tx_callback_required' };
  }
  const opts = resolveSqliteCallOptions(options);
  const injectedDb = extractInjectedSqliteDbHandle(opts);
  const DatabaseSync = resolveSqliteDatabaseSync(opts);
  const { resolvedJsonPath, sqlitePath } = resolveSqliteTargetPathWithOptions(ledgerJsonPath, opts);
  if ((!injectedDb && !DatabaseSync) || (!injectedDb && !sqlitePath)) {
    return { ok: false, phase: 'init', error: 'sqlite_unavailable' };
  }
  if (!injectedDb) {
    assertSafeWriteTarget(sqlitePath, opts);
    const dir = path.dirname(sqlitePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  try {
    return withSqliteBusyRetrySync(() => {
      const ownsDb = !injectedDb;
      let db = null;
      let inTx = false;
      let phase = 'open';
      try {
        db = injectedDb || new DatabaseSync(sqlitePath);
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        phase = 'schema';
        initLedgerSqliteSchema(db, { sqlitePath });
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        try { db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`); } catch { }
        phase = 'begin';
        db.exec('BEGIN IMMEDIATE');
        inTx = true;

        let mutated = false;
        const tx = {
          sqlitePath,
          lookupCalls: (query = {}) => lookupSqliteLedgerCallsInDb(db, { skipTotalCount: true, ...(query && typeof query === 'object' ? query : {}) }),
          countSpeedSamplesByModels: (modelExactIds = []) => countSqliteSpeedSamplesByModelsInDb(db, modelExactIds),
          forEachHotCalls: (queryOpts, onCall) => forEachSqliteLedgerHotCallsInDb(db, queryOpts, onCall),
          applyChanges: (changes = {}, changeOpts = undefined) => {
            phase = 'apply';
            const mergedChangeOpts = changeOpts && typeof changeOpts === 'object' ? { ...opts, ...changeOpts } : opts;
            const res = applySqliteLedgerCallChangesInTx(
              db,
              { resolvedJsonPath, sqlitePath, DatabaseSync, busyTimeoutMs },
              changes && typeof changes === 'object' ? changes : {},
              mergedChangeOpts
            );
            mutated = true;
            return res;
          }
        };

        phase = 'callback';
        const value = callback(tx);
        let postCallsWriteRev = null;
        if (mutated) {
          phase = 'commit';
          db.exec('COMMIT');
          inTx = false;
          try { maybeCheckpointSqliteWalSync(db, sqlitePath); } catch { }
          if (sqlitePath) {
            try { bumpSqliteWriteEpoch(sqlitePath); } catch { }
          }
          try {
            const revRow = db.prepare("SELECT value FROM ledger_meta WHERE key = 'calls_write_rev'").get();
            if (revRow && Number.isFinite(Number(revRow.value))) {
              postCallsWriteRev = Math.trunc(Number(revRow.value));
            }
          } catch { }
        } else {
          db.exec('ROLLBACK');
          inTx = false;
        }
        return { ok: true, sqlitePath, mutated, value, postCallsWriteRev };
      } catch (txErr) {
        if (inTx && db) {
          try { db.exec('ROLLBACK'); } catch { }
          inTx = false;
        }
        if (txErr && typeof txErr === 'object' && !txErr._txPhase) {
          try { txErr._txPhase = phase; } catch { }
        }
        throw txErr;
      } finally {
        if (ownsDb && db) {
          try { db.close(); } catch { }
        }
      }
    }, opts);
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return {
      ok: false,
      sqlitePath,
      phase: err?._txPhase || 'tx',
      error: err?.message || 'sqlite_tx_failed',
      code: err?.code,
      isCorruptOrNotDb: isSqliteCorruptOrNotDbError(err)
    };
  }
}

function upsertSqliteLedgerCallsSync(ledgerJsonPath, changes = {}, options = undefined) {
  let rawPath = ledgerJsonPath;
  let payload = changes && typeof changes === 'object' ? changes : {};
  let opts;
  if (rawPath && typeof rawPath === 'object') {
    if (Array.isArray(rawPath.upserts) || Array.isArray(rawPath.deletes)) {
      payload = rawPath;
      opts = resolveSqliteCallOptions(changes, payload);
    } else {
      opts = resolveSqliteCallOptions(options, rawPath);
    }
    rawPath = '';
  } else {
    opts = resolveSqliteCallOptions(options, payload);
  }

  const injectedDb = extractInjectedSqliteDbHandle(opts);
  const DatabaseSync = resolveSqliteDatabaseSync(opts);
  const { resolvedJsonPath, sqlitePath } = resolveSqliteTargetPathWithOptions(rawPath, opts);
  if ((!injectedDb && !DatabaseSync) || (!injectedDb && !sqlitePath)) {
    return { ok: false, error: 'sqlite_unavailable' };
  }
  if (!injectedDb) {
    assertSafeWriteTarget(sqlitePath, opts);
    const dir = path.dirname(sqlitePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  try {
    return withSqliteBusyRetrySync(() => {
      const ownsDb = !injectedDb;
      const db = injectedDb || new DatabaseSync(sqlitePath);
      try {
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        initLedgerSqliteSchema(db, { sqlitePath });
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        try { db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`); } catch { }
        db.exec('BEGIN IMMEDIATE');
        let applyRes;
        try {
          applyRes = applySqliteLedgerCallChangesInTx(
            db,
            { resolvedJsonPath, sqlitePath, DatabaseSync, busyTimeoutMs },
            payload,
            opts
          );
          db.exec('COMMIT');
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
        maybeCheckpointSqliteWalSync(db, sqlitePath);
        if (sqlitePath) bumpSqliteWriteEpoch(sqlitePath);
        return applyRes;
      } finally {
        if (ownsDb) {
          try { db.close(); } catch { }
        }
      }
    }, opts);
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, sqlitePath, error: err?.message || 'sqlite_upsert_failed', code: err?.code };
  }
}

function writeSqliteLedgerAllSync(ledgerJsonPath, ledger = {}, options = undefined) {
  let rawPath = ledgerJsonPath;
  let payload = ledger && typeof ledger === 'object' ? ledger : {};
  let opts;
  if (rawPath && typeof rawPath === 'object') {
    if (rawPath.calls && typeof rawPath.calls === 'object') {
      payload = rawPath;
      opts = resolveSqliteCallOptions(ledger, payload);
    } else {
      opts = resolveSqliteCallOptions(options, rawPath);
    }
    rawPath = '';
  } else {
    opts = resolveSqliteCallOptions(options, payload);
  }

  const injectedDb = extractInjectedSqliteDbHandle(opts);
  const DatabaseSync = resolveSqliteDatabaseSync(opts);
  const { resolvedJsonPath: resolvedJson, sqlitePath } = resolveSqliteTargetPathWithOptions(rawPath, opts);
  if ((!injectedDb && !DatabaseSync) || (!injectedDb && !sqlitePath)) {
    return { ok: false, error: 'sqlite_unavailable' };
  }
  if (!injectedDb) {
    assertSafeWriteTarget(sqlitePath, opts);
    const dir = path.dirname(sqlitePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  try {
    return withSqliteBusyRetrySync(() => {
      const ownsDb = !injectedDb;
      const db = injectedDb || new DatabaseSync(sqlitePath);
      try {
        initLedgerSqliteSchema(db, { sqlitePath });
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        try { db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`); } catch { }
        if (opts.allowFullSqliteReplace !== true) {
          const existingRow = db.prepare('SELECT 1 AS hit FROM calls LIMIT 1').get();
          if (existingRow && existingRow.hit === 1) {
            return {
              ok: false,
              sqlitePath,
              error: 'Refusing destructive DELETE FROM calls on populated SQLite ledger without allowFullSqliteReplace: true',
              code: 'SQLITE_FULL_REPLACE_BLOCKED'
            };
          }
        }
        const callsObj = (payload.calls && typeof payload.calls === 'object') ? payload.calls : {};
        const dedupedByKey = new Map();
        const keyBySourceResp = new Map();
        for (const k in callsObj) {
          if (!Object.hasOwn(callsObj, k)) continue;
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          const val = callsObj[k];
          if (!val || typeof val !== 'object') continue;
          const cols = extractSqliteCallRowFullColumns(k, val);
          const respId = cols[1];
          const src = cols[4];
          if (respId) {
            const srKey = `${src}\0${respId}`;
            const prevKey = keyBySourceResp.get(srKey);
            if (prevKey && prevKey !== k && dedupedByKey.has(prevKey)) {
              const prevVal = dedupedByKey.get(prevKey);
              const prevCand = buildDuplicateCallCandidate(prevKey, prevVal);
              const nextCand = buildDuplicateCallCandidate(k, val);
              if (compareDuplicateCallCandidates(nextCand, prevCand) < 0) {
                const merged = mergeDuplicateResponseIdCallRecords(val, prevVal);
                dedupedByKey.delete(prevKey);
                dedupedByKey.set(k, merged);
                keyBySourceResp.set(srKey, k);
              } else {
                const merged = mergeDuplicateResponseIdCallRecords(prevVal, val);
                dedupedByKey.set(prevKey, merged);
              }
              continue;
            }
            keyBySourceResp.set(srKey, k);
          }
          dedupedByKey.set(k, val);
        }
        const insertStmt = db.prepare(CALLS_INSERT_SQL);
        const metaStmt = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
        const deleteMetaStmt = db.prepare('DELETE FROM ledger_meta WHERE key = ?');
        let written = 0;
        const nowMs = Date.now();
        db.exec('BEGIN IMMEDIATE');
        try {
          const otlpRewindTracker = createOtlpHighWaterRewindTracker(db);
          db.exec('DELETE FROM calls');
          db.exec('DELETE FROM daily_account_rollup');
          const rollupBuckets = new Map();
          const resolver = typeof opts.resolveCostDetail === 'function' ? opts.resolveCostDetail : registeredCostDetailResolver;
          for (const [k, val] of dedupedByKey.entries()) {
            const cols = extractSqliteCallRowFullColumns(k, val);
            insertStmt.run(...cols);
            otlpRewindTracker.track(cols[7], cols[0]);
            written += 1;
            const m = extractRollupDimensionsAndMetrics(val, resolver);
            if (m.date) {
              const rk = `${m.date}\0${m.accountScopeKey}\0${m.source}\0${m.modelKey}`;
              let b = rollupBuckets.get(rk);
              if (!b) {
                b = {
                  date: m.date,
                  accountScopeKey: m.accountScopeKey,
                  source: m.source,
                  modelKey: m.modelKey,
                  calls: 0,
                  inputTokens: 0,
                  cacheWriteTokens: 0,
                  cacheReadTokens: 0,
                  outputTokens: 0,
                  totalTokens: 0,
                  costUsd: 0,
                  billedCalls: 0,
                  unpricedCalls: 0,
                  cacheSavedUsd: 0,
                  pricedCalls: 0,
                  inputCostUsd: 0,
                  cacheCreationCostUsd: 0,
                  cacheReadCostUsd: 0,
                  outputCostUsd: 0,
                  summaryModelKey: m.summaryModelKey || ''
                };
                rollupBuckets.set(rk, b);
              }
              b.calls += m.calls;
              b.inputTokens += m.inputTokens;
              b.cacheWriteTokens += m.cacheWriteTokens;
              b.cacheReadTokens += m.cacheReadTokens;
              b.outputTokens += m.outputTokens;
              b.totalTokens += m.totalTokens;
              b.costUsd += m.costUsd;
              b.billedCalls += m.billedCalls;
              b.unpricedCalls += m.unpricedCalls;
              b.cacheSavedUsd += m.cacheSavedUsd;
              b.pricedCalls += m.pricedCalls;
              b.inputCostUsd += m.inputCostUsd;
              b.cacheCreationCostUsd += m.cacheCreationCostUsd;
              b.cacheReadCostUsd += m.cacheReadCostUsd;
              b.outputCostUsd += m.outputCostUsd;
              if (m.summaryModelKey && !b.summaryModelKey) b.summaryModelKey = m.summaryModelKey;
            }
          }
          db.exec(
            'DELETE FROM otlp_export_state WHERE call_key NOT IN (SELECT call_key FROM calls)'
          );
          otlpRewindTracker.flush();
          const insRollup = db.prepare(`
            INSERT INTO daily_account_rollup (
              date, account_scope_key, source, model_key,
              calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, total_tokens,
              cost_usd, billed_calls, unpriced_calls, updated_at,
              cache_saved_usd, priced_calls, input_cost_usd, cache_creation_cost_usd, cache_read_cost_usd, output_cost_usd, summary_model_key
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (const b of rollupBuckets.values()) {
            insRollup.run(
              b.date, b.accountScopeKey, b.source, b.modelKey,
              b.calls, b.inputTokens, b.cacheWriteTokens, b.cacheReadTokens, b.outputTokens, b.totalTokens,
              b.costUsd, b.billedCalls, b.unpricedCalls, nowMs,
              b.cacheSavedUsd, b.pricedCalls, b.inputCostUsd, b.cacheCreationCostUsd, b.cacheReadCostUsd, b.outputCostUsd,
              b.summaryModelKey || ''
            );
          }
          metaStmt.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
          metaStmt.run('v2_dedup_applied', '1');
          metaStmt.run('rollup_ready', '1');
          metaStmt.run('rollup_cost_breakdown_ready', resolver ? '1' : '0');
          if (registeredPricingSigGetter) {
            const sigNow = String(registeredPricingSigGetter() || '');
            let existingRollupSig = '';
            let existingCacheSavedSig = '';
            try {
              const rRow = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('rollup_pricing_sig');
              existingRollupSig = rRow && typeof rRow.value === 'string' ? rRow.value : '';
              const cRow = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get('calls_cache_saved_pricing_sig');
              existingCacheSavedSig = cRow && typeof cRow.value === 'string' ? cRow.value : '';
            } catch { }
            if (!isPlaceholderPricingSig(sigNow) || !existingRollupSig || isPlaceholderPricingSig(existingRollupSig)) {
              metaStmt.run('rollup_pricing_sig', sigNow);
            }
            if (resolver && sigNow && (!isPlaceholderPricingSig(sigNow) || !existingCacheSavedSig || isPlaceholderPricingSig(existingCacheSavedSig))) {
              metaStmt.run('calls_cache_saved_pricing_sig', sigNow);
            }
          }
          if (resolver) metaStmt.run('calls_cache_saved_backfilled', '1');
          metaStmt.run('calls_wave1_cols_ready', '1');
          metaStmt.run('v2_response_id_backfill_ver', CURRENT_RESPONSE_ID_BACKFILL_VERSION);
          bumpCallsWriteRevInDb(db);
          metaStmt.run('version', String(payload.version || '1.0.0'));
          metaStmt.run('updatedAt', String(payload.updatedAt || new Date().toISOString()));
          let jsonSt = null;
          if (!injectedDb && resolvedJson && resolvedJson !== sqlitePath) {
            try {
              if (fs.existsSync(resolvedJson)) {
                const st = fs.statSync(resolvedJson);
                if (st.isFile()) jsonSt = st;
              }
            } catch { }
          }
          if (jsonSt) {
            metaStmt.run('migrated_from_json_size', String(jsonSt.size));
            metaStmt.run('migrated_from_json_mtime_ms', String(Math.trunc(jsonSt.mtimeMs)));
          } else {
            deleteMetaStmt.run('migrated_from_json_size');
            deleteMetaStmt.run('migrated_from_json_mtime_ms');
          }
          db.exec('COMMIT');
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
        maybeCheckpointSqliteWalSync(db, sqlitePath);
        if (sqlitePath) bumpSqliteWriteEpoch(sqlitePath);
        return { ok: true, sqlitePath, written };
      } finally {
        if (ownsDb) {
          try { db.close(); } catch { }
        }
      }
    }, opts);
  } catch (err) {
    return { ok: false, sqlitePath, error: err?.message || 'sqlite_write_all_failed', code: err?.code };
  }
}

function querySqliteFileByCascadeIdsSync(sqlitePath, cascadeIds = [], options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) return null;
  const ids = Array.from(new Set(
    (Array.isArray(cascadeIds) ? cascadeIds : [cascadeIds])
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean)
  ));
  if (ids.length === 0) return [];
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  try {
    return runWithSqliteBusyRetry(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      let activeIter = null;
      try {
        db = new DatabaseSync(sqlitePath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
          if (options && options.allowLegacyEmptyColdArchive === true && isLegacyEmptyUnstampedColdArchiveDb(db, meta)) {
            completed = true;
            return [];
          }
          completed = true;
          return null;
        }
        const hydrateCols = getCallsHydrateSelectColsForDb(db);
        const out = [];
        for (let i = 0; i < ids.length; i += 200) {
          const slice = ids.slice(i, i + 200);
          const placeholders = slice.map(() => '?').join(',');
          const stmt = db.prepare(`SELECT ${hydrateCols} FROM calls WHERE cascade_id_lower IN (${placeholders})`);
          if (typeof stmt.iterate === 'function') {
            activeIter = stmt.iterate(...slice);
            for (let step = activeIter.next(); !step.done; step = activeIter.next()) {
              const row = step.value;
              const parsed = parseCallRowFromDb(row);
              if (parsed && typeof parsed === 'object') out.push(parsed);
            }
            activeIter = null;
          } else {
            const rows = stmt.all(...slice);
            for (let j = 0; j < rows.length; j++) {
              const parsed = parseCallRowFromDb(rows[j]);
              if (parsed && typeof parsed === 'object') out.push(parsed);
            }
          }
        }
        completed = true;
        return out;
      } finally {
        closeSqliteIteratorSafe(activeIter);
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch {
    return null;
  }
}

function querySqliteLedgerByCascadeIdsSync(ledgerJsonPath, cascadeIds = [], options = {}) {
  return querySqliteFileByCascadeIdsSync(getPricingLedgerSqlitePath(ledgerJsonPath), cascadeIds, options);
}

function querySqliteColdArchiveByCascadeIdsSync(ledgerJsonPath, cascadeIds = [], options = {}) {
  return querySqliteFileByCascadeIdsSync(getPricingLedgerColdArchivePath(ledgerJsonPath), cascadeIds, {
    ...(options && typeof options === 'object' ? options : {}),
    allowLegacyEmptyColdArchive: true
  });
}

function exportSqliteLedgerToJsonSync(ledgerJsonPath, outPath = null, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, error: 'sqlite_ledger_not_found' };
  }
  const includeColdArchive = options && options.includeColdArchive === true;
  const coldPath = includeColdArchive ? getPricingLedgerColdArchivePath(ledgerJsonPath) : '';
  const hasCold = Boolean(includeColdArchive && coldPath && fs.existsSync(coldPath));
  const target = path.resolve(outPath || ledgerJsonPath);
  assertSafeWriteTarget(target, options);
  const dir = path.dirname(target);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  try {
    return runWithSqliteBusyRetry(() => {
      const tmpPath = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      let db = null;
      let coldDb = null;
      let inHotTx = false;
      let hotCompleted = false;
      let inColdTx = false;
      let coldCompleted = false;
      let activeIter = null;
      let fd = null;
      try {
        db = new DatabaseSync(sqlitePath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inHotTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        if (!isSupportedLedgerSchemaVersion(meta.schema_version)) {
          hotCompleted = true;
          return { ok: false, error: 'sqlite_ledger_invalid_schema' };
        }
        fd = fs.openSync(tmpPath, 'w');
        const FLUSH_BYTES = 64 * 1024;
        let buf = `{"version":${JSON.stringify(meta.version || '1.0.0')},"updatedAt":${JSON.stringify(meta.updatedAt || '')},"calls":{`;
        const flushIfNeeded = (force = false) => {
          if ((force && buf.length > 0) || buf.length >= FLUSH_BYTES) {
            fs.writeSync(fd, buf, null, 'utf8');
            buf = '';
          }
        };
        let written = 0;
        let hotWritten = 0;
        let coldWritten = 0;
        const seenKeys = hasCold ? new Set() : null;
        const writeRowsFromDb = (conn, isHot) => {
          const stmt = conn.prepare(`SELECT ${getCallsHydrateSelectColsForDb(conn)} FROM calls`);
          const processRow = (row) => {
            const k = row && row.call_key;
            if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') return;
            if (seenKeys) {
              if (isHot) seenKeys.add(k);
              else if (seenKeys.has(k)) return;
            }
            if (typeof row.payload !== 'string' || !row.payload) return;
            let rawJsonOut = row.payload;
            if (row.payload.includes('"_c":')) {
              const parsed = parseCallRowFromDb(row);
              if (!parsed || typeof parsed !== 'object') return;
              rawJsonOut = JSON.stringify(parsed);
            } else {
              try {
                const parsed = JSON.parse(row.payload);
                if (!parsed || typeof parsed !== 'object') return;
              } catch {
                return;
              }
            }
            if (written > 0) buf += ',';
            buf += `${JSON.stringify(k)}:${rawJsonOut}`;
            written += 1;
            if (isHot) hotWritten += 1;
            else coldWritten += 1;
            flushIfNeeded(false);
          };
          try {
            if (typeof stmt.iterate === 'function') {
              activeIter = stmt.iterate();
              for (let step = activeIter.next(); !step.done; step = activeIter.next()) {
                processRow(step.value);
              }
              activeIter = null;
            } else {
              const rows = stmt.all();
              for (let i = 0; i < rows.length; i++) {
                processRow(rows[i]);
              }
            }
          } finally {
            closeSqliteIteratorSafe(activeIter);
            activeIter = null;
          }
        };
        writeRowsFromDb(db, true);
        let coldArchiveSkipped = false;
        if (hasCold) {
          try {
            coldDb = new DatabaseSync(coldPath, { readOnly: true });
            execSqliteReadOnlyPragmas(coldDb, busyTimeoutMs);
            coldDb.exec('BEGIN DEFERRED');
            inColdTx = true;
            const coldMeta = readLedgerSqliteMetaMap(coldDb);
            if (isSupportedLedgerSchemaVersion(coldMeta.schema_version)) {
              writeRowsFromDb(coldDb, false);
            } else {
              coldArchiveSkipped = true;
            }
            coldCompleted = true;
          } catch (coldErr) {
            if (isSqliteBusyError(coldErr)) throw coldErr;
            coldArchiveSkipped = true;
          }
        }

        let annotationConfigsWritten = 0;
        let requestAnnotationsWritten = 0;
        const isMissingTableErr = (err) => /no such table/i.test(String(err?.message || ''));
        const streamTableArray = (sql, mapRow, onItemWritten) => {
          let first = true;
          try {
            const stmt = db.prepare(sql);
            const writeItem = (row) => {
              const serialized = mapRow(row);
              if (!serialized) return;
              if (!first) buf += ',';
              first = false;
              buf += JSON.stringify(serialized);
              onItemWritten();
              flushIfNeeded(false);
            };
            try {
              if (typeof stmt.iterate === 'function') {
                activeIter = stmt.iterate();
                for (let step = activeIter.next(); !step.done; step = activeIter.next()) {
                  writeItem(step.value);
                }
                activeIter = null;
              } else {
                const rows = stmt.all();
                for (let i = 0; i < rows.length; i++) {
                  writeItem(rows[i]);
                }
              }
            } finally {
              closeSqliteIteratorSafe(activeIter);
              activeIter = null;
            }
          } catch (tableErr) {
            if (!isMissingTableErr(tableErr)) throw tableErr;
          }
        };

        buf += '},"annotationConfigs":[';
        flushIfNeeded(false);
        streamTableArray(
          'SELECT config_key, name, kind, description, spec_json, is_builtin, created_at_ms, updated_at_ms FROM annotation_configs ORDER BY is_builtin DESC, config_key ASC',
          (row) => {
            if (!row || !row.config_key) return null;
            return {
              configKey: String(row.config_key),
              name: String(row.name ?? row.config_key),
              kind: String(row.kind ?? 'composite'),
              description: typeof row.description === 'string' ? row.description : '',
              specJson: typeof row.spec_json === 'string' ? row.spec_json : '{}',
              isBuiltin: Boolean(row.is_builtin),
              createdAtMs: Number(row.created_at_ms) || 0,
              updatedAtMs: Number(row.updated_at_ms) || 0
            };
          },
          () => {
            annotationConfigsWritten += 1;
          }
        );

        buf += '],"requestAnnotations":[';
        flushIfNeeded(false);
        streamTableArray(
          'SELECT annotation_id, call_key, cascade_id_lower, step_index, config_key, score_name, score_type, boolean_value, numeric_value, string_value, labels_json, note, source, created_at_ms, updated_at_ms FROM request_annotations ORDER BY created_at_ms ASC, annotation_id ASC',
          (row) => {
            if (!row || !row.annotation_id) return null;
            return {
              annotationId: String(row.annotation_id),
              callKey: row.call_key ?? '',
              cascadeIdLower: row.cascade_id_lower ?? '',
              stepIndex:
                row.step_index === null || row.step_index === undefined
                  ? null
                  : Number(row.step_index),
              configKey: row.config_key ?? 'user_feedback',
              scoreName: row.score_name ?? 'user_feedback',
              scoreType: row.score_type ?? 'categorical',
              booleanValue:
                row.boolean_value === null || row.boolean_value === undefined
                  ? null
                  : Boolean(row.boolean_value),
              numericValue:
                row.numeric_value === null || row.numeric_value === undefined
                  ? null
                  : Number(row.numeric_value),
              stringValue:
                row.string_value === null || row.string_value === undefined
                  ? null
                  : String(row.string_value),
              labelsJson: typeof row.labels_json === 'string' ? row.labels_json : '[]',
              note: typeof row.note === 'string' ? row.note : '',
              source: row.source ?? 'ui',
              createdAtMs: Number(row.created_at_ms) || 0,
              updatedAtMs: Number(row.updated_at_ms) || 0
            };
          },
          () => {
            requestAnnotationsWritten += 1;
          }
        );
        hotCompleted = true;

        buf += ']}';
        flushIfNeeded(true);
        fs.closeSync(fd);
        fd = null;
        renameFileWithTransientRetrySync(fs, tmpPath, target);
        return {
          ok: true,
          path: target,
          written,
          hotWritten,
          coldWritten,
          annotationConfigsWritten,
          requestAnnotationsWritten,
          ...(coldArchiveSkipped ? { coldArchiveSkipped: true } : {})
        };
      } catch (err) {
        if (fd !== null) { try { fs.closeSync(fd); } catch { } }
        try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch { }
        throw err;
      } finally {
        closeSqliteIteratorSafe(activeIter);
        activeIter = null;
        finishSqliteReadTransactionSafe(coldDb, inColdTx, coldCompleted);
        finishSqliteReadTransactionSafe(db, inHotTx, hotCompleted);
        if (coldDb) { try { coldDb.close(); } catch { } }
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch (err) {
    return { ok: false, error: err?.message || 'sqlite_export_failed', code: err?.code };
  }
}

const DEFAULT_ARCHIVE_BATCH_SIZE = 256;

function archiveOldSqliteLedgerCallsSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, error: 'sqlite_ledger_not_found' };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const parsedRetention = parseStorageFiniteNum(options.retentionDays);
  const retentionDays = parsedRetention !== null ? Math.max(1, Math.trunc(parsedRetention)) : 30;
  const nowMs = parseStoragePositiveMs(options.nowMs) ?? Date.now();
  const cutoffMs = nowMs - retentionDays * 86400000;
  const parsedTzOffset = parseStorageFiniteNum(options.tzOffsetMinutes);
  let cutoffDate;
  if (parsedTzOffset !== null) {
    const shifted = new Date(cutoffMs + parsedTzOffset * 60000);
    cutoffDate = `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
  } else {
    const cutoffDt = new Date(cutoffMs);
    cutoffDate = `${cutoffDt.getFullYear()}-${String(cutoffDt.getMonth() + 1).padStart(2, '0')}-${String(cutoffDt.getDate()).padStart(2, '0')}`;
  }
  const includeArchivedCalls = options.includeArchivedCalls !== false;
  const coldPath = getPricingLedgerColdArchivePath(ledgerJsonPath);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  const parsedBatchSize = parseStorageFiniteNum(options.batchSize);
  const batchSize = parsedBatchSize !== null
    ? Math.max(1, Math.min(DEFAULT_ARCHIVE_BATCH_SIZE, Math.trunc(parsedBatchSize)))
    : DEFAULT_ARCHIVE_BATCH_SIZE;
  const parsedBudgetMs = parseStorageFiniteNum(options.budgetMs !== undefined ? options.budgetMs : options.maxDurationMs);
  const budgetMs = parsedBudgetMs !== null && parsedBudgetMs >= 0 ? Math.trunc(parsedBudgetMs) : null;
  const deadlineAt = budgetMs !== null ? (Date.now() + budgetMs) : null;
  const hooks = (options._archiveHooks && typeof options._archiveHooks === 'object') ? options._archiveHooks : null;
  const getRemainingBudgetMs = () => (deadlineAt === null ? null : Math.max(0, deadlineAt - Date.now()));
  const applyEffectiveBusyTimeout = (dbConn) => {
    const rem = getRemainingBudgetMs();
    const eff = rem === null ? busyTimeoutMs : Math.min(busyTimeoutMs, rem);
    dbConn.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(eff))};`);
  };

  let hotDb = null;
  let coldDb = null;
  let activeIter = null;
  let totalArchivedCount = 0;
  let totalColdCommittedCount = 0;
  let coldCommittedAny = false;
  let hotCommittedAny = false;
  const archivedCalls = [];
  let batchesCompleted = 0;
  let maxBatchSize = 0;
  let maxTxHoldMs = 0;
  let totalBusyRetries = 0;

  const buildFailure = (err, failedPhase) => ({
    ok: false,
    error: err?.message || 'cold_archive_failed',
    ...(err?.code !== undefined ? { code: err.code } : {}),
    failedPhase,
    archivedCount: totalArchivedCount,
    coldCommittedCount: totalColdCommittedCount,
    remainingCount: null,
    coldArchivePath: coldPath,
    cutoffDate,
    archivedCalls,
    partialCommitted: totalArchivedCount > 0 || coldCommittedAny,
    batchesCompleted,
    maxBatchSize,
    maxTxHoldMs,
    retries: totalBusyRetries
  });

  try {
    let initAttempt = 0;
    while (true) {
      initAttempt += 1;
      try {
        if (deadlineAt !== null && Date.now() >= deadlineAt) {
          const budgetErr = new Error('SQLITE_BUSY: archive budget exhausted during init');
          budgetErr.code = 'SQLITE_BUSY';
          budgetErr.errcode = 5;
          throw budgetErr;
        }
        hotDb = new DatabaseSync(sqlitePath);
        applyEffectiveBusyTimeout(hotDb);
        initLedgerSqliteSchema(hotDb);
        applyEffectiveBusyTimeout(hotDb);
        break;
      } catch (initErr) {
        if (hotDb) { try { hotDb.close(); } catch { } hotDb = null; }
        if (isSqliteBusyError(initErr) && initAttempt < maxBusyAttempts) {
          const remBudget = getRemainingBudgetMs();
          if (remBudget === null || remBudget > 0) {
            const rawWait = Math.min(200, busyRetryBaseDelayMs * Math.pow(2, initAttempt - 1));
            const waitMs = remBudget === null ? rawWait : Math.min(rawWait, remBudget);
            totalBusyRetries += 1;
            if (waitMs > 0) sleepSyncMs(waitMs);
            continue;
          }
        }
        return buildFailure(initErr, 'init');
      }
    }

    const selectMaxKeyStmt = hotDb.prepare('SELECT MAX(call_key) AS max_key FROM calls');
    const selectAnyArchivableStmt = hotDb.prepare(
      "SELECT 1 AS hit FROM calls "
      + "WHERE ((timestamp > 0 AND timestamp < ?) "
      + "OR (timestamp <= 0 AND date != '' AND date < ?) "
      + "OR (timestamp IS NULL AND date != '' AND date < ?)) "
      + "LIMIT 1"
    );
    const countHotStmt = hotDb.prepare('SELECT COUNT(*) AS cnt FROM calls');
    const hasAnyArchivable = Boolean(selectAnyArchivableStmt.get(cutoffMs, cutoffDate, cutoffDate));
    if (!hasAnyArchivable) {
      let healedEmptyColdArchive = false;
      const existingColdProbe = probeSqliteColdArchiveSync(coldPath);
      if (existingColdProbe.exists && existingColdProbe.readableFile) {
        let healDb = null;
        try {
          healDb = new DatabaseSync(coldPath);
          applyEffectiveBusyTimeout(healDb);
          const coldMetaCheck = readLedgerSqliteMetaMap(healDb);
          if (isLegacyEmptyUnstampedColdArchiveDb(healDb, coldMetaCheck)) {
            healDb.exec('BEGIN IMMEDIATE');
            try {
              const healMetaStmt = healDb.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
              healMetaStmt.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
              healMetaStmt.run('v2_dedup_applied', '1');
              healMetaStmt.run('rollup_ready', '1');
              healMetaStmt.run('calls_wave1_cols_ready', '1');
              healMetaStmt.run('updatedAt', new Date(nowMs).toISOString());
              healDb.exec('COMMIT');
              bumpSqliteWriteEpoch(coldPath);
              healedEmptyColdArchive = true;
            } catch {
              try { healDb.exec('ROLLBACK'); } catch { }
            }
          }
        } catch {
        } finally {
          if (healDb) { try { healDb.close(); } catch { } }
        }
      }
      let remainingCount = 0;
      let countAttempt = 0;
      while (true) {
        countAttempt += 1;
        try {
          if (hooks && typeof hooks.onBeforeRemainingCount === 'function') {
            hooks.onBeforeRemainingCount({ totalArchivedCount: 0, hotDb, coldDb: null });
          }
          applyEffectiveBusyTimeout(hotDb);
          const rem = countHotStmt.get();
          remainingCount = Number(rem?.cnt || 0);
          break;
        } catch (countErr) {
          if (isSqliteBusyError(countErr) && countAttempt < maxBusyAttempts) {
            const remBudget = getRemainingBudgetMs();
            if (remBudget === null || remBudget > 0) {
              const rawWait = Math.min(200, busyRetryBaseDelayMs * Math.pow(2, countAttempt - 1));
              const waitMs = remBudget === null ? rawWait : Math.min(rawWait, remBudget);
              totalBusyRetries += 1;
              if (waitMs > 0) sleepSyncMs(waitMs);
              continue;
            }
          }
          return buildFailure(countErr, 'remaining_count');
        }
      }
      return {
        ok: true,
        archivedCount: 0,
        coldCommittedCount: 0,
        remainingCount,
        coldArchivePath: coldPath,
        cutoffDate,
        archivedCalls: [],
        batchesCompleted: 0,
        maxBatchSize: 0,
        maxTxHoldMs: 0,
        retries: totalBusyRetries,
        ...(healedEmptyColdArchive ? { healedEmptyColdArchive: true } : {})
      };
    }

    let coldInitAttempt = 0;
    while (true) {
      coldInitAttempt += 1;
      try {
        if (deadlineAt !== null && Date.now() >= deadlineAt) {
          const budgetErr = new Error('SQLITE_BUSY: archive budget exhausted during cold init');
          budgetErr.code = 'SQLITE_BUSY';
          budgetErr.errcode = 5;
          throw budgetErr;
        }
        coldDb = new DatabaseSync(coldPath);
        applyEffectiveBusyTimeout(coldDb);
        initLedgerSqliteSchema(coldDb);
        applyEffectiveBusyTimeout(coldDb);
        break;
      } catch (coldInitErr) {
        if (coldDb) { try { coldDb.close(); } catch { } coldDb = null; }
        if (isSqliteBusyError(coldInitErr) && coldInitAttempt < maxBusyAttempts) {
          const remBudget = getRemainingBudgetMs();
          if (remBudget === null || remBudget > 0) {
            const rawWait = Math.min(200, busyRetryBaseDelayMs * Math.pow(2, coldInitAttempt - 1));
            const waitMs = remBudget === null ? rawWait : Math.min(rawWait, remBudget);
            totalBusyRetries += 1;
            if (waitMs > 0) sleepSyncMs(waitMs);
            continue;
          }
        }
        return buildFailure(coldInitErr, 'init');
      }
    }

    const selectBatchStmt = hotDb.prepare(
      `SELECT ${getCallsHydrateSelectColsForDb(hotDb)} `
      + "FROM calls "
      + "WHERE (? = 0 OR call_key > ?) AND call_key <= ? "
      + "AND ((timestamp > 0 AND timestamp < ?) "
      + "OR (timestamp <= 0 AND date != '' AND date < ?) "
      + "OR (timestamp IS NULL AND date != '' AND date < ?)) "
      + "ORDER BY call_key ASC LIMIT ?"
    );
    const selectColdByKeyStmt = coldDb.prepare(`SELECT ${getCallsHydrateSelectColsForDb(coldDb)} FROM calls WHERE call_key = ?`);
    const insertColdStmt = coldDb.prepare(CALLS_INSERT_SQL);
    const coldRollupStmts = prepareRollupStatements(coldDb);
    const hotRollupStmts = prepareRollupStatements(hotDb);
    const coldMetaStmt = coldDb.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
    const delHotOtlpState = hotDb.prepare('DELETE FROM otlp_export_state WHERE call_key = ?');
    const delHotStmt = hotDb.prepare('DELETE FROM calls WHERE call_key = ?');
    const hotMetaStmt = hotDb.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
    const initHotMeta = readLedgerSqliteMetaMap(hotDb);
    const initColdMeta = readLedgerSqliteMetaMap(coldDb);
    const expectedPricingSigStr = registeredPricingSigGetter ? String(registeredPricingSigGetter() || '') : '';
    const hasCostResolver = typeof registeredCostDetailResolver === 'function';
    const coldExistingCount = Number(coldDb.prepare('SELECT COUNT(*) AS cnt FROM calls').get()?.cnt || 0);
    const hotPricingSigOk = !shouldPricingSigTriggerRebuild(initHotMeta.rollup_pricing_sig, expectedPricingSigStr);
    const coldPricingSigOk = coldExistingCount === 0 || !shouldPricingSigTriggerRebuild(initColdMeta.rollup_pricing_sig, expectedPricingSigStr);
    const useIncrementalHotRollup = initHotMeta.rollup_ready === '1' && hotPricingSigOk;
    const useIncrementalColdRollup = (initColdMeta.rollup_ready === '1' && coldPricingSigOk) || coldExistingCount === 0;

    let hasCursor = false;
    let cursorKey = '';
    let upperBoundKey;
    let done = false;

    while (!done) {
      let batchAttempt = 0;
      while (true) {
        batchAttempt += 1;
        let inHotTx = false;
        let inColdTx = false;
        let coldCommittedThisBatch = false;
        let failedPhase = 'hot_begin';
        const txStartMs = Date.now();
        try {
          if (deadlineAt !== null && Date.now() >= deadlineAt) {
            const budgetErr = new Error('SQLITE_BUSY: archive budget exhausted before batch');
            budgetErr.code = 'SQLITE_BUSY';
            budgetErr.errcode = 5;
            throw budgetErr;
          }
          applyEffectiveBusyTimeout(hotDb);
          applyEffectiveBusyTimeout(coldDb);

          hotDb.exec('BEGIN IMMEDIATE');
          inHotTx = true;
          failedPhase = 'hot_select';

          if (upperBoundKey === undefined) {
            const maxRow = selectMaxKeyStmt.get();
            upperBoundKey = (maxRow && maxRow.max_key !== null && maxRow.max_key !== undefined)
              ? String(maxRow.max_key)
              : null;
          }
          if (upperBoundKey === null) {
            hotDb.exec('ROLLBACK');
            inHotTx = false;
            maxTxHoldMs = Math.max(maxTxHoldMs, Date.now() - txStartMs);
            done = true;
            break;
          }

          const batchRows = [];
          try {
            if (typeof selectBatchStmt.iterate === 'function') {
              activeIter = selectBatchStmt.iterate(
                hasCursor ? 1 : 0,
                cursorKey,
                upperBoundKey,
                cutoffMs,
                cutoffDate,
                cutoffDate,
                batchSize
              );
              for (let step = activeIter.next(); !step.done; step = activeIter.next()) {
                batchRows.push(step.value);
              }
              activeIter = null;
            } else {
              const rows = selectBatchStmt.all(
                hasCursor ? 1 : 0,
                cursorKey,
                upperBoundKey,
                cutoffMs,
                cutoffDate,
                cutoffDate,
                batchSize
              );
              for (let i = 0; i < rows.length; i++) {
                batchRows.push(rows[i]);
              }
            }
          } finally {
            closeSqliteIteratorSafe(activeIter);
            activeIter = null;
          }

          if (batchRows.length === 0) {
            hotDb.exec('ROLLBACK');
            inHotTx = false;
            maxTxHoldMs = Math.max(maxTxHoldMs, Date.now() - txStartMs);
            done = true;
            break;
          }

          if (hooks && typeof hooks.onAfterSelectBatch === 'function') {
            hooks.onAfterSelectBatch({
              batchIndex: batchesCompleted,
              rows: batchRows,
              cursor: hasCursor ? cursorKey : null,
              upperBoundKey,
              hotDb,
              coldDb
            });
          }

          failedPhase = 'cold_begin';
          coldDb.exec('BEGIN IMMEDIATE');
          inColdTx = true;

          failedPhase = 'cold_write';
          const coldRewindTracker = createOtlpHighWaterRewindTracker(coldDb);
          const coldRollupDeltaMap = useIncrementalColdRollup ? new Map() : null;
          const parsedBatchByKey = new Map();
          for (let i = 0; i < batchRows.length; i++) {
            const r = batchRows[i];
            const callObj = parseCallRowFromDb(r);
            parsedBatchByKey.set(r.call_key, callObj);
            if (coldRollupDeltaMap && callObj) {
              const prevCold = selectColdByKeyStmt.get(r.call_key);
              const prevObj = prevCold ? parseCallRowFromDb(prevCold) : null;
              if (prevObj) accumulateRollupDelta(coldRollupDeltaMap, prevObj, -1);
              accumulateRollupDelta(coldRollupDeltaMap, callObj, 1);
            }
            const fullCols = extractSqliteCallRowFullColumns(r.call_key, callObj || {
              callId: r.call_key,
              responseId: r.response_id,
              cascadeId: r.cascade_id_lower,
              stepIndex: r.step_index,
              source: r.source,
              accountScopeKey: r.account_scope_key,
              date: r.date,
              timestamp: r.timestamp,
              modelExactId: r.model_exact_id
            });
            insertColdStmt.run(...fullCols);
            const rowTs = Number.isFinite(Number(fullCols[7]))
              ? Math.max(0, Math.floor(Number(fullCols[7])))
              : 0;
            coldRewindTracker.track(rowTs, r.call_key);
          }
          coldRewindTracker.flush();
          coldMetaStmt.run('schema_version', CURRENT_LEDGER_SCHEMA_VERSION);
          coldMetaStmt.run('v2_dedup_applied', '1');
          coldMetaStmt.run('v2_response_id_backfill_ver', CURRENT_RESPONSE_ID_BACKFILL_VERSION);
          coldMetaStmt.run('updatedAt', new Date(nowMs).toISOString());
          coldMetaStmt.run('calls_wave1_cols_ready', '1');
          if (expectedPricingSigStr && (!isPlaceholderPricingSig(expectedPricingSigStr) || !initColdMeta.calls_cache_saved_pricing_sig || isPlaceholderPricingSig(initColdMeta.calls_cache_saved_pricing_sig))) {
            coldMetaStmt.run('calls_cache_saved_pricing_sig', expectedPricingSigStr);
          }
          bumpCallsWriteRevInDb(coldDb);
          if (coldRollupDeltaMap) {
            flushRollupDeltaMapInDb(coldRollupStmts.upsertRollup, coldRollupStmts.deleteEmptyRollup, coldRollupDeltaMap, nowMs);
            coldMetaStmt.run('rollup_ready', '1');
            if (hasCostResolver && (initColdMeta.rollup_cost_breakdown_ready === '1' || Number(initColdMeta.rollup_ready !== '1'))) {
              coldMetaStmt.run('rollup_cost_breakdown_ready', '1');
              if (expectedPricingSigStr && (!isPlaceholderPricingSig(expectedPricingSigStr) || !initColdMeta.rollup_pricing_sig || isPlaceholderPricingSig(initColdMeta.rollup_pricing_sig))) {
                coldMetaStmt.run('rollup_pricing_sig', expectedPricingSigStr);
              }
            }
          } else {
            coldMetaStmt.run('rollup_ready', '0');
          }

          if (hooks && typeof hooks.onBeforeColdCommit === 'function') {
            hooks.onBeforeColdCommit({
              batchIndex: batchesCompleted,
              rows: batchRows,
              hotDb,
              coldDb
            });
          }

          failedPhase = 'cold_commit';
          coldDb.exec('COMMIT');
          inColdTx = false;
          coldCommittedThisBatch = true;
          coldCommittedAny = true;
          totalColdCommittedCount += batchRows.length;
          bumpSqliteWriteEpoch(coldPath);

          if (hooks && typeof hooks.onAfterColdCommitBeforeHotDelete === 'function') {
            hooks.onAfterColdCommitBeforeHotDelete({
              batchIndex: batchesCompleted,
              rows: batchRows,
              hotDb,
              coldDb
            });
          }

          failedPhase = 'hot_delete';
          let batchDeletedCount = 0;
          const deletedRows = [];
          const hotRollupDeltaMap = useIncrementalHotRollup ? new Map() : null;
          for (let i = 0; i < batchRows.length; i++) {
            const delInfo = delHotStmt.run(batchRows[i].call_key);
            const changes = (delInfo && typeof delInfo === 'object' && Number.isFinite(Number(delInfo.changes)))
              ? Number(delInfo.changes)
              : 1;
            if (changes > 0) {
              batchDeletedCount += changes;
              delHotOtlpState.run(batchRows[i].call_key);
              deletedRows.push(batchRows[i]);
              if (hotRollupDeltaMap) {
                const delObj = parsedBatchByKey.get(batchRows[i].call_key);
                if (delObj) accumulateRollupDelta(hotRollupDeltaMap, delObj, -1);
              }
            }
          }
          if (hotRollupDeltaMap) {
            flushRollupDeltaMapInDb(hotRollupStmts.upsertRollup, hotRollupStmts.deleteEmptyRollup, hotRollupDeltaMap, nowMs);
          } else {
            hotMetaStmt.run('rollup_ready', '0');
          }
          hotMetaStmt.run('last_cold_archive_at', new Date(nowMs).toISOString());
          hotMetaStmt.run('last_cold_archive_cutoff', cutoffDate);
          bumpCallsWriteRevInDb(hotDb);

          if (hooks && typeof hooks.onAfterHotDeleteBeforeHotCommit === 'function') {
            hooks.onAfterHotDeleteBeforeHotCommit({
              batchIndex: batchesCompleted,
              rows: batchRows,
              deletedCount: batchDeletedCount,
              hotDb,
              coldDb
            });
          }

          failedPhase = 'hot_commit';
          hotDb.exec('COMMIT');
          inHotTx = false;
          hotCommittedAny = true;
          bumpSqliteWriteEpoch(sqlitePath);
          maxTxHoldMs = Math.max(maxTxHoldMs, Date.now() - txStartMs);

          totalArchivedCount += batchDeletedCount;
          batchesCompleted += 1;
          if (batchRows.length > maxBatchSize) maxBatchSize = batchRows.length;
          if (includeArchivedCalls) {
            for (let i = 0; i < deletedRows.length; i++) {
              const parsedArchived = parseCallRowFromDb(deletedRows[i]);
              if (parsedArchived) archivedCalls.push(parsedArchived);
            }
          }
          cursorKey = String(batchRows[batchRows.length - 1].call_key);
          hasCursor = true;

          if (hooks && typeof hooks.onAfterBatchCommitted === 'function') {
            hooks.onAfterBatchCommitted({
              batchIndex: batchesCompleted - 1,
              deletedCount: batchDeletedCount,
              cursor: cursorKey,
              totalArchivedCount
            });
          }

          if (batchRows.length < batchSize) {
            done = true;
          }
          break;
        } catch (batchErr) {
          closeSqliteIteratorSafe(activeIter);
          activeIter = null;
          if (inColdTx) {
            try { coldDb.exec('ROLLBACK'); } catch { }
            inColdTx = false;
          }
          if (inHotTx) {
            try { hotDb.exec('ROLLBACK'); } catch { }
            inHotTx = false;
          }
          maxTxHoldMs = Math.max(maxTxHoldMs, Date.now() - txStartMs);

          if (isSqliteBusyError(batchErr) && !coldCommittedThisBatch && batchAttempt < maxBusyAttempts) {
            const remBudget = getRemainingBudgetMs();
            if (remBudget === null || remBudget > 0) {
              const rawWait = Math.min(200, busyRetryBaseDelayMs * Math.pow(2, batchAttempt - 1));
              const waitMs = remBudget === null ? rawWait : Math.min(rawWait, remBudget);
              totalBusyRetries += 1;
              if (waitMs > 0) sleepSyncMs(waitMs);
              continue;
            }
          }
          return buildFailure(batchErr, failedPhase);
        }
      }
    }

    if (coldCommittedAny && !useIncrementalColdRollup) {
      try {
        coldDb.exec('BEGIN IMMEDIATE');
        rebuildDailyAccountRollupInDb(coldDb, nowMs);
        coldMetaStmt.run('rollup_ready', '1');
        if (hasCostResolver) {
          coldMetaStmt.run('rollup_cost_breakdown_ready', '1');
          if (expectedPricingSigStr) coldMetaStmt.run('rollup_pricing_sig', expectedPricingSigStr);
        }
        coldDb.exec('COMMIT');
        bumpSqliteWriteEpoch(coldPath);
      } catch {
        try { coldDb.exec('ROLLBACK'); } catch { }
      }
    }
    if (hotCommittedAny && !useIncrementalHotRollup) {
      try {
        hotDb.exec('BEGIN IMMEDIATE');
        rebuildDailyAccountRollupInDb(hotDb, nowMs);
        hotMetaStmt.run('rollup_ready', '1');
        if (hasCostResolver) {
          hotMetaStmt.run('rollup_cost_breakdown_ready', '1');
          if (expectedPricingSigStr) hotMetaStmt.run('rollup_pricing_sig', expectedPricingSigStr);
        }
        hotDb.exec('COMMIT');
        bumpSqliteWriteEpoch(sqlitePath);
      } catch {
        try { hotDb.exec('ROLLBACK'); } catch { }
      }
    }

    if (coldCommittedAny) {
      try { coldDb.exec('PRAGMA wal_checkpoint(PASSIVE);'); } catch { }
    }
    if (hotCommittedAny) {
      try { hotDb.exec('PRAGMA wal_checkpoint(PASSIVE);'); } catch { }
    }

    let remainingCount = 0;
    let countAttempt = 0;
    while (true) {
      countAttempt += 1;
      try {
        if (hooks && typeof hooks.onBeforeRemainingCount === 'function') {
          hooks.onBeforeRemainingCount({ totalArchivedCount, hotDb, coldDb });
        }
        applyEffectiveBusyTimeout(hotDb);
        const rem = countHotStmt.get();
        remainingCount = Number(rem?.cnt || 0);
        break;
      } catch (countErr) {
        if (isSqliteBusyError(countErr) && countAttempt < maxBusyAttempts) {
          const remBudget = getRemainingBudgetMs();
          if (remBudget === null || remBudget > 0) {
            const rawWait = Math.min(200, busyRetryBaseDelayMs * Math.pow(2, countAttempt - 1));
            const waitMs = remBudget === null ? rawWait : Math.min(rawWait, remBudget);
            totalBusyRetries += 1;
            if (waitMs > 0) sleepSyncMs(waitMs);
            continue;
          }
        }
        return buildFailure(countErr, 'remaining_count');
      }
    }

    return {
      ok: true,
      archivedCount: totalArchivedCount,
      coldCommittedCount: totalColdCommittedCount,
      remainingCount,
      coldArchivePath: coldPath,
      cutoffDate,
      archivedCalls,
      batchesCompleted,
      maxBatchSize,
      maxTxHoldMs,
      retries: totalBusyRetries
    };
  } catch (err) {
    return buildFailure(err, 'unexpected');
  } finally {
    closeSqliteIteratorSafe(activeIter);
    activeIter = null;
    if (coldDb) {
      try { coldDb.exec('ROLLBACK'); } catch { }
      try { coldDb.close(); } catch { }
    }
    if (hotDb) {
      try { hotDb.exec('ROLLBACK'); } catch { }
      try { hotDb.close(); } catch { }
    }
  }
}

function readSqliteLedgerMetaValueSync(ledgerJsonPath, metaKey, options = undefined) {
  const key = String(metaKey || '').trim();
  if (!key) return { ok: false, reason: 'invalid_key', value: null };
  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      true,
      (db) => {
        const row = db.prepare('SELECT value FROM ledger_meta WHERE key = ?').get(key);
        return { ok: true, value: row && typeof row.value === 'string' ? row.value : null };
      },
      options
    );
    return res && typeof res === 'object'
      ? res
      : { ok: false, reason: 'unknown_error', value: null };
  } catch (err) {
    return { ok: false, reason: err?.message || 'meta_read_failed', value: null };
  }
}

function writeSqliteLedgerMetaValueSync(ledgerJsonPath, metaKey, metaValue, options = undefined) {
  const key = String(metaKey || '').trim();
  if (!key) return { ok: false, reason: 'invalid_key' };
  const valStr = typeof metaValue === 'string' ? metaValue : JSON.stringify(metaValue ?? null);
  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      false,
      (db) => {
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
          key,
          valStr
        );
        return { ok: true };
      },
      options
    );
    return res && typeof res === 'object' ? res : { ok: false, reason: 'unknown_error' };
  } catch (err) {
    return { ok: false, reason: err?.message || 'meta_write_failed' };
  }
}

const OTLP_EXPORT_STATE_SEEDED_META_KEY = 'otlp_export_state_seeded_v1';
const OTLP_SCAN_HIGH_WATER_META_KEY = 'otlp_scan_high_water_v1';

function normalizeOtlpScanCursor(cursor) {
  if (!cursor || typeof cursor !== 'object') return null;
  const lastTimestamp = Number.isFinite(Number(cursor.lastTimestamp))
    ? Math.max(0, Math.floor(Number(cursor.lastTimestamp)))
    : 0;
  const lastCallKey = typeof cursor.lastCallKey === 'string' ? cursor.lastCallKey : '';
  if (lastTimestamp === 0 && lastCallKey === '') return null;
  return { lastTimestamp, lastCallKey };
}

function parseOtlpScanHighWaterValue(rawValue) {
  if (!rawValue || typeof rawValue !== 'string') return null;
  try {
    const parsed = JSON.parse(rawValue);
    return normalizeOtlpScanCursor(parsed);
  } catch {
    return null;
  }
}

function compareOtlpCursor(tsA, keyA, tsB, keyB) {
  if (tsA !== tsB) return tsA < tsB ? -1 : 1;
  if (keyA === keyB) return 0;
  return Buffer.compare(Buffer.from(keyA, 'utf8'), Buffer.from(keyB, 'utf8'));
}

function otlpCursorsEqual(a, b) {
  const normA = normalizeOtlpScanCursor(a);
  const normB = normalizeOtlpScanCursor(b);
  if (!normA && !normB) return true;
  if (!normA || !normB) return false;
  return normA.lastTimestamp === normB.lastTimestamp && normA.lastCallKey === normB.lastCallKey;
}

function createOtlpHighWaterRewindTracker(db) {
  let highWater = null;
  try {
    const row = db
      .prepare('SELECT value FROM ledger_meta WHERE key = ?')
      .get(OTLP_SCAN_HIGH_WATER_META_KEY);
    highWater = parseOtlpScanHighWaterValue(row?.value);
  } catch {
    highWater = null;
  }
  if (!highWater) {
    return {
      track() {},
      flush() {}
    };
  }
  let checkExportedStmt = null;
  let hasExportStateTable = true;
  try {
    checkExportedStmt = db.prepare('SELECT 1 AS ok FROM otlp_export_state WHERE call_key = ?');
  } catch {
    hasExportStateTable = false;
  }
  let minRewindTs = null;
  let minRewindKey = '';

  return {
    track(rawTs, rawCallKey) {
      const ts = Number.isFinite(Number(rawTs)) ? Math.max(0, Math.floor(Number(rawTs))) : 0;
      const callKey = typeof rawCallKey === 'string' ? rawCallKey : String(rawCallKey || '');
      if (compareOtlpCursor(ts, callKey, highWater.lastTimestamp, highWater.lastCallKey) > 0) {
        return;
      }
      if (minRewindTs !== null && ts >= minRewindTs) {
        return;
      }
      if (hasExportStateTable && checkExportedStmt) {
        const exportedRow = checkExportedStmt.get(callKey);
        if (exportedRow) return;
      }
      if (minRewindTs === null || compareOtlpCursor(ts, callKey, minRewindTs, minRewindKey) < 0) {
        minRewindTs = ts;
        minRewindKey = callKey;
      }
    },
    flush() {
      if (minRewindTs === null) return;
      if (minRewindTs <= 1) {
        db.prepare('DELETE FROM ledger_meta WHERE key = ?').run(OTLP_SCAN_HIGH_WATER_META_KEY);
      } else {
        const rewound = { lastTimestamp: minRewindTs - 1, lastCallKey: '' };
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
          OTLP_SCAN_HIGH_WATER_META_KEY,
          JSON.stringify(rewound)
        );
      }
    }
  };
}

function readSqliteOtlpScanHighWaterSync(ledgerJsonPath, options = undefined) {
  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      true,
      (db) => {
        const row = db
          .prepare('SELECT value FROM ledger_meta WHERE key = ?')
          .get(OTLP_SCAN_HIGH_WATER_META_KEY);
        return { ok: true, cursor: parseOtlpScanHighWaterValue(row?.value) };
      },
      options
    );
    return res && typeof res === 'object'
      ? res
      : { ok: false, reason: 'unknown_error', cursor: null };
  } catch (err) {
    return {
      ok: false,
      reason: err?.message || 'otlp_high_water_read_failed',
      cursor: null
    };
  }
}

function advanceSqliteOtlpScanHighWaterSync(
  ledgerJsonPath,
  nextCursor = null,
  expectedPrevCursor = null,
  options = undefined
) {
  const opts = options && typeof options === 'object' ? options : {};
  const targetCursor = normalizeOtlpScanCursor(nextCursor);
  const expectedCursor = normalizeOtlpScanCursor(expectedPrevCursor);
  const advanceToTailWhenCaughtUp = Boolean(opts.advanceToTailWhenCaughtUp);

  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      false,
      (db) => {
        const currentRow = db
          .prepare('SELECT value FROM ledger_meta WHERE key = ?')
          .get(OTLP_SCAN_HIGH_WATER_META_KEY);
        const currentCursor = parseOtlpScanHighWaterValue(currentRow?.value);
        if (!otlpCursorsEqual(currentCursor, expectedCursor)) {
          return { ok: true, advanced: false, cursor: currentCursor };
        }

        let resolvedCursor = targetCursor;
        if (advanceToTailWhenCaughtUp) {
          const tailRow = db
            .prepare(
              'SELECT timestamp, call_key FROM calls ORDER BY timestamp DESC, call_key DESC LIMIT 1'
            )
            .get();
          const tailCursor = tailRow
            ? normalizeOtlpScanCursor({
                lastTimestamp: tailRow.timestamp,
                lastCallKey: tailRow.call_key
              })
            : null;
          if (
            tailCursor &&
            (!resolvedCursor ||
              compareOtlpCursor(
                tailCursor.lastTimestamp,
                tailCursor.lastCallKey,
                resolvedCursor.lastTimestamp,
                resolvedCursor.lastCallKey
              ) > 0)
          ) {
            const stateTbl = db
              .prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'otlp_export_state' LIMIT 1"
              )
              .get();
            let pendingAfter = null;
            if (stateTbl) {
              if (resolvedCursor) {
                pendingAfter = db
                  .prepare(
                    `SELECT c.timestamp, c.call_key
                     FROM calls c
                     LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
                     WHERE s.call_key IS NULL
                       AND (c.timestamp, c.call_key) > (?, ?)
                     ORDER BY c.timestamp ASC, c.call_key ASC
                     LIMIT 1`
                  )
                  .get(resolvedCursor.lastTimestamp, resolvedCursor.lastCallKey);
              } else {
                pendingAfter = db
                  .prepare(
                    `SELECT c.timestamp, c.call_key
                     FROM calls c
                     LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
                     WHERE s.call_key IS NULL
                     ORDER BY c.timestamp ASC, c.call_key ASC
                     LIMIT 1`
                  )
                  .get();
              }
            } else if (resolvedCursor) {
              pendingAfter = db
                .prepare(
                  `SELECT timestamp, call_key
                   FROM calls
                   WHERE (timestamp, call_key) > (?, ?)
                   ORDER BY timestamp ASC, call_key ASC
                   LIMIT 1`
                )
                .get(resolvedCursor.lastTimestamp, resolvedCursor.lastCallKey);
            } else {
              pendingAfter = db
                .prepare(
                  `SELECT timestamp, call_key
                   FROM calls
                   ORDER BY timestamp ASC, call_key ASC
                   LIMIT 1`
                )
                .get();
            }
            if (!pendingAfter) {
              resolvedCursor = tailCursor;
            }
          }
        }

        if (!resolvedCursor) {
          return { ok: true, advanced: false, cursor: currentCursor };
        }
        if (
          currentCursor &&
          compareOtlpCursor(
            resolvedCursor.lastTimestamp,
            resolvedCursor.lastCallKey,
            currentCursor.lastTimestamp,
            currentCursor.lastCallKey
          ) <= 0
        ) {
          return { ok: true, advanced: false, cursor: currentCursor };
        }

        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
          OTLP_SCAN_HIGH_WATER_META_KEY,
          JSON.stringify(resolvedCursor)
        );
        return { ok: true, advanced: true, cursor: resolvedCursor };
      },
      options
    );
    return res && typeof res === 'object'
      ? res
      : { ok: false, reason: 'unknown_error', advanced: false, cursor: null };
  } catch (err) {
    return {
      ok: false,
      reason: err?.message || 'otlp_high_water_write_failed',
      advanced: false,
      cursor: null
    };
  }
}

function parseLegacyOtlpCheckpointValue(rawValue) {
  if (!rawValue || typeof rawValue !== 'string') return null;
  try {
    const parsed = JSON.parse(rawValue);
    if (!parsed || typeof parsed !== 'object') return null;
    const lastTimestamp = Number.isFinite(Number(parsed.lastTimestamp))
      ? Math.max(0, Math.floor(Number(parsed.lastTimestamp)))
      : 0;
    const lastCallKey = typeof parsed.lastCallKey === 'string' ? parsed.lastCallKey : '';
    const exportedCount = Number.isFinite(Number(parsed.exportedCount))
      ? Math.max(0, Math.floor(Number(parsed.exportedCount)))
      : 0;
    return { lastTimestamp, lastCallKey, exportedCount };
  } catch {
    return null;
  }
}

function ensureSqliteOtlpExportStateInitializedSync(
  ledgerJsonPath,
  legacyCheckpointMetaKey = 'otlp_export_checkpoint_v1',
  options = undefined
) {
  const legacyKey = String(legacyCheckpointMetaKey || 'otlp_export_checkpoint_v1').trim();
  try {
    const probeRes = withPricingDatabaseSync(
      ledgerJsonPath,
      true,
      (db) => {
        const tbl = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'otlp_export_state'"
          )
          .get();
        if (!tbl || tbl.name !== 'otlp_export_state') {
          return { ok: true, needsInit: true };
        }
        const idx = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_ts_key'"
          )
          .get();
        if (!idx || idx.name !== 'idx_calls_ts_key') {
          return { ok: true, needsInit: true };
        }
        const metaRow = db
          .prepare('SELECT value FROM ledger_meta WHERE key = ?')
          .get(OTLP_EXPORT_STATE_SEEDED_META_KEY);
        if (metaRow && metaRow.value === '1') {
          return { ok: true, needsInit: false };
        }
        return { ok: true, needsInit: true };
      },
      options
    );
    if (!probeRes || !probeRes.ok) {
      return probeRes && typeof probeRes === 'object'
        ? probeRes
        : { ok: false, reason: 'unknown_error' };
    }
    if (!probeRes.needsInit) {
      return { ok: true, alreadySeeded: true, seededCount: 0 };
    }

    const writeRes = withPricingDatabaseSync(
      ledgerJsonPath,
      false,
      (db) => {
        const seededRow = db
          .prepare('SELECT value FROM ledger_meta WHERE key = ?')
          .get(OTLP_EXPORT_STATE_SEEDED_META_KEY);
        if (seededRow && seededRow.value === '1') {
          return { ok: true, alreadySeeded: true, seededCount: 0 };
        }
        let seededCount = 0;
        let legacyCheckpoint = null;
        if (legacyKey) {
          const legacyRow = db
            .prepare('SELECT value FROM ledger_meta WHERE key = ?')
            .get(legacyKey);
          legacyCheckpoint = parseLegacyOtlpCheckpointValue(legacyRow?.value);
          if (
            legacyCheckpoint &&
            (legacyCheckpoint.lastTimestamp > 0 || legacyCheckpoint.lastCallKey !== '')
          ) {
            const nowMs = Date.now();
            const info = db
              .prepare(
                `INSERT OR IGNORE INTO otlp_export_state (call_key, status, exported_at_ms, rejected_count)
                 SELECT call_key, 'seeded', ?, 0
                 FROM calls
                 WHERE (timestamp, call_key) <= (?, ?)`
              )
              .run(nowMs, legacyCheckpoint.lastTimestamp, legacyCheckpoint.lastCallKey);
            seededCount = Number(info?.changes || 0);
            const existingHw = db
              .prepare('SELECT value FROM ledger_meta WHERE key = ?')
              .get(OTLP_SCAN_HIGH_WATER_META_KEY);
            if (!parseOtlpScanHighWaterValue(existingHw?.value)) {
              const seededCursor = normalizeOtlpScanCursor(legacyCheckpoint);
              if (seededCursor) {
                db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
                  OTLP_SCAN_HIGH_WATER_META_KEY,
                  JSON.stringify(seededCursor)
                );
              }
            }
          }
        }
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run(
          OTLP_EXPORT_STATE_SEEDED_META_KEY,
          '1'
        );
        return { ok: true, alreadySeeded: false, seededCount, legacyCheckpoint };
      },
      options
    );
    return writeRes && typeof writeRes === 'object'
      ? writeRes
      : { ok: false, reason: 'unknown_error' };
  } catch (err) {
    return { ok: false, reason: err?.message || 'otlp_state_init_failed' };
  }
}

function querySqliteLedgerPendingOtlpCallsSync(
  ledgerJsonPath,
  queryOptions = {},
  options = undefined
) {
  const qOpts =
    typeof queryOptions === 'number'
      ? { limit: queryOptions }
      : queryOptions && typeof queryOptions === 'object'
        ? queryOptions
        : {};
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(qOpts.limit) || 50)));
  const afterCursor =
    qOpts.afterCursor && typeof qOpts.afterCursor === 'object' ? qOpts.afterCursor : null;
  const hasAfterCursor = Boolean(
    afterCursor &&
      (Number.isFinite(Number(afterCursor.lastTimestamp)) ||
        (typeof afterCursor.lastCallKey === 'string' && afterCursor.lastCallKey !== ''))
  );
  const afterTs = hasAfterCursor
    ? Math.max(0, Math.floor(Number(afterCursor.lastTimestamp) || 0))
    : 0;
  const afterKey =
    hasAfterCursor && typeof afterCursor.lastCallKey === 'string' ? afterCursor.lastCallKey : '';

  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      true,
      (db) => {
        const schemaRows = db
          .prepare(
            "SELECT type, name FROM sqlite_master WHERE (type = 'table' AND name = 'otlp_export_state') OR (type = 'index' AND name = 'idx_calls_ts_key')"
          )
          .all();
        const hasStateTable = schemaRows.some(
          (r) => r.type === 'table' && r.name === 'otlp_export_state'
        );
        const hasTsKeyIndex = schemaRows.some(
          (r) => r.type === 'index' && r.name === 'idx_calls_ts_key'
        );
        const hydrateCols = getCallsHydrateSelectColsForDb(db);
        const hydrateColsC = getCallsHydrateSelectColsForDb(db, 'c');
        let rawRows;
        if (hasStateTable) {
          if (hasTsKeyIndex) {
            if (hasAfterCursor) {
              const sql = `
                SELECT ${hydrateColsC}
                FROM calls c
                LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
                WHERE s.call_key IS NULL
                  AND (c.timestamp, c.call_key) > (?, ?)
                ORDER BY c.timestamp ASC, c.call_key ASC
                LIMIT ?
              `;
              rawRows = db.prepare(sql).all(afterTs, afterKey, safeLimit + 1);
            } else {
              const sql = `
                SELECT ${hydrateColsC}
                FROM calls c
                LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
                WHERE s.call_key IS NULL
                ORDER BY c.timestamp ASC, c.call_key ASC
                LIMIT ?
              `;
              rawRows = db.prepare(sql).all(safeLimit + 1);
            }
          } else if (hasAfterCursor) {
            const sql = `
              SELECT ${hydrateColsC}
              FROM calls c
              LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
              WHERE s.call_key IS NULL
                AND (
                  (COALESCE(c.timestamp, 0) > ?)
                  OR (COALESCE(c.timestamp, 0) = ? AND c.call_key > ?)
                )
              ORDER BY COALESCE(c.timestamp, 0) ASC, c.call_key ASC
              LIMIT ?
            `;
            rawRows = db.prepare(sql).all(afterTs, afterTs, afterKey, safeLimit + 1);
          } else {
            const sql = `
              SELECT ${hydrateColsC}
              FROM calls c
              LEFT JOIN otlp_export_state s ON s.call_key = c.call_key
              WHERE s.call_key IS NULL
              ORDER BY COALESCE(c.timestamp, 0) ASC, c.call_key ASC
              LIMIT ?
            `;
            rawRows = db.prepare(sql).all(safeLimit + 1);
          }
        } else if (hasTsKeyIndex) {
          if (hasAfterCursor) {
            const sql = `
              SELECT ${hydrateCols}
              FROM calls
              WHERE (timestamp, call_key) > (?, ?)
              ORDER BY timestamp ASC, call_key ASC
              LIMIT ?
            `;
            rawRows = db.prepare(sql).all(afterTs, afterKey, safeLimit + 1);
          } else {
            const sql = `
              SELECT ${hydrateCols}
              FROM calls
              ORDER BY timestamp ASC, call_key ASC
              LIMIT ?
            `;
            rawRows = db.prepare(sql).all(safeLimit + 1);
          }
        } else if (hasAfterCursor) {
          const sql = `
            SELECT ${hydrateCols}
            FROM calls
            WHERE (COALESCE(timestamp, 0) > ?)
               OR (COALESCE(timestamp, 0) = ? AND call_key > ?)
            ORDER BY COALESCE(timestamp, 0) ASC, call_key ASC
            LIMIT ?
          `;
          rawRows = db.prepare(sql).all(afterTs, afterTs, afterKey, safeLimit + 1);
        } else {
          const sql = `
            SELECT ${hydrateCols}
            FROM calls
            ORDER BY COALESCE(timestamp, 0) ASC, call_key ASC
            LIMIT ?
          `;
          rawRows = db.prepare(sql).all(safeLimit + 1);
        }

        const hasMore = rawRows.length > safeLimit;
        const slice = hasMore ? rawRows.slice(0, safeLimit) : rawRows;
        const rows = [];
        for (let i = 0; i < slice.length; i++) {
          const r = slice[i];
          const parsed = parseCallRowFromDb(r);
          rows.push({
            callKey: String(r.call_key || ''),
            timestamp: Number.isFinite(Number(r.timestamp))
              ? Math.max(0, Math.floor(Number(r.timestamp)))
              : 0,
            record: parsed
          });
        }
        return { ok: true, rows, hasMore };
      },
      options
    );
    return res && typeof res === 'object'
      ? res
      : { ok: false, reason: 'unknown_error', rows: [], hasMore: false };
  } catch (err) {
    return {
      ok: false,
      reason: err?.message || 'pending_otlp_query_failed',
      rows: [],
      hasMore: false
    };
  }
}

function markSqliteOtlpCallsExportedSync(ledgerJsonPath, entries = [], options = undefined) {
  const list = Array.isArray(entries) ? entries : [];
  if (list.length === 0) return { ok: true, markedCount: 0 };
  const defaultNowMs = Date.now();
  try {
    const res = withPricingDatabaseSync(
      ledgerJsonPath,
      false,
      (db) => {
        const stmt = db.prepare(
          'INSERT OR REPLACE INTO otlp_export_state (call_key, status, exported_at_ms, rejected_count) VALUES (?, ?, ?, ?)'
        );
        let markedCount = 0;
        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          const callKey =
            typeof item === 'string'
              ? item.trim()
              : typeof item?.callKey === 'string'
                ? item.callKey.trim()
                : '';
          if (!callKey) continue;
          const status =
            typeof item === 'object' && typeof item?.status === 'string' && item.status.trim()
              ? item.status.trim()
              : 'exported';
          const exportedAtMs =
            typeof item === 'object' && Number.isFinite(Number(item?.exportedAtMs))
              ? Math.max(0, Math.floor(Number(item.exportedAtMs)))
              : defaultNowMs;
          const rejectedCount =
            typeof item === 'object' && Number.isFinite(Number(item?.rejectedCount))
              ? Math.max(0, Math.floor(Number(item.rejectedCount)))
              : 0;
          stmt.run(callKey, status, exportedAtMs, rejectedCount);
          markedCount += 1;
        }
        return { ok: true, markedCount };
      },
      options
    );
    return res && typeof res === 'object'
      ? res
      : { ok: false, reason: 'unknown_error', markedCount: 0 };
  } catch (err) {
    return {
      ok: false,
      reason: err?.message || 'otlp_state_write_failed',
      markedCount: 0
    };
  }
}

function upgradeSqliteLedgerSchemaV2Sync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, error: 'sqlite_ledger_not_found', sqlitePath };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  return runWithSqliteBusyRetry(() => {
    const db = new DatabaseSync(sqlitePath);
    try {
      db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
      initLedgerSqliteSchema(db, { sqlitePath, skipV2Migration: true });
      const res = ensureSqliteV2MigrationInDb(db);
      if (res.migrated) bumpSqliteWriteEpoch(sqlitePath);
      return { ok: true, sqlitePath, ...res };
    } finally {
      try { db.close(); } catch { }
    }
  }, maxBusyAttempts, busyRetryBaseDelayMs);
}

function rebuildDailyAccountRollupSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, error: 'sqlite_ledger_not_found', sqlitePath };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  return runWithSqliteBusyRetry(() => {
    const db = new DatabaseSync(sqlitePath);
    try {
      initLedgerSqliteSchema(db, { sqlitePath });
      db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
      try { db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`); } catch { }
      db.exec('BEGIN IMMEDIATE');
      let rows = 0;
      try {
        rows = rebuildDailyAccountRollupInDb(db, Date.now());
        db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)').run('rollup_ready', '1');
        bumpCallsWriteRevInDb(db);
        db.exec('COMMIT');
      } catch (txErr) {
        try { db.exec('ROLLBACK'); } catch { }
        throw txErr;
      }
      maybeCheckpointSqliteWalSync(db, sqlitePath);
      bumpSqliteWriteEpoch(sqlitePath);
      return { ok: true, sqlitePath, rows };
    } finally {
      try { db.close(); } catch { }
    }
  }, maxBusyAttempts, busyRetryBaseDelayMs);
}

function queryDailyAccountRollupSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return null;
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(options);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(options);
  try {
    return runWithSqliteBusyRetry(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      try {
        db = new DatabaseSync(sqlitePath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        const allowStaleSchema = Boolean(options && options.allowStaleSchema === true);
        const schemaOk = allowStaleSchema
          ? isSupportedLedgerSchemaVersion(meta.schema_version)
          : meta.schema_version === CURRENT_LEDGER_SCHEMA_VERSION;
        if (!schemaOk || meta.rollup_ready !== '1') {
          completed = true;
          return null;
        }
        const where = [];
        const params = [];
        if (options.accountScopeKey) {
          where.push('account_scope_key = ?');
          params.push(String(options.accountScopeKey).trim());
        }
        if (options.source) {
          where.push('source = ?');
          params.push(String(options.source).trim().toLowerCase());
        }
        if (options.startDate) {
          where.push('date >= ?');
          params.push(String(options.startDate).trim());
        }
        if (options.endDate) {
          where.push('date <= ?');
          params.push(String(options.endDate).trim());
        }
        const sql = `SELECT date, account_scope_key, source, model_key, calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, total_tokens, cost_usd, billed_calls, unpriced_calls FROM daily_account_rollup${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY date ASC, account_scope_key ASC`;
        const rows = params.length > 0 ? db.prepare(sql).all(...params) : db.prepare(sql).all();
        completed = true;
        return { ok: true, rows };
      } finally {
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch {
    return null;
  }
}

function querySqliteAccountUsageTwoTierDataSync(ledgerJsonPath, query = {}, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const DatabaseSync = resolveSqliteDatabaseSync({ ...opts, ...query });
  if (!DatabaseSync) return { ok: false, reason: 'sqlite_unavailable' };
  const hotPath = getPricingLedgerSqlitePath(ledgerJsonPath);
  const coldPath = query.includeColdArchive !== false ? getPricingLedgerColdArchivePath(ledgerJsonPath) : '';
  if (!hotPath || !fs.existsSync(hotPath)) return { ok: false, reason: 'no_hot_sqlite' };
  const coldProbe = coldPath ? probeSqliteColdArchiveSync(coldPath) : { exists: false, readableFile: false, error: null };
  const hasCold = Boolean(coldProbe.exists);
  const coldArchiveFailed = Boolean(hasCold && !coldProbe.readableFile);
  const coldError = coldArchiveFailed ? (coldProbe.error || 'sqlite_cold_archive_read_failed') : null;
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(opts);
  const maxBusyAttempts = resolveSqliteBusyMaxAttempts(opts);
  const busyRetryBaseDelayMs = resolveSqliteBusyBaseDelayMs(opts);

  let coldCallsWriteRev = '';
  let coldUpdatedAt = '';
  let coldReadable = false;
  let coldMetaMap = null;
  let coldLegacyEmpty = false;
  if (hasCold && coldProbe.readableFile) {
    try {
      const coldMetaRes = runWithSqliteBusyRetry(() => {
        let cdb = null;
        let inTx = false;
        let completed = false;
        try {
          cdb = new DatabaseSync(coldPath, { readOnly: true });
          execSqliteReadOnlyPragmas(cdb, busyTimeoutMs);
          cdb.exec('BEGIN DEFERRED');
          inTx = true;
          const m = readLedgerSqliteMetaMap(cdb);
          const isLegacyEmpty = !isSupportedLedgerSchemaVersion(m.schema_version)
            && isLegacyEmptyUnstampedColdArchiveDb(cdb, m);
          completed = true;
          return { meta: m, isLegacyEmpty };
        } finally {
          finishSqliteReadTransactionSafe(cdb, inTx, completed);
          if (cdb) { try { cdb.close(); } catch { } }
        }
      }, maxBusyAttempts, busyRetryBaseDelayMs);
      coldReadable = true;
      coldMetaMap = coldMetaRes?.meta || null;
      coldLegacyEmpty = Boolean(coldMetaRes?.isLegacyEmpty);
      coldCallsWriteRev = String(coldMetaMap?.calls_write_rev || '');
      coldUpdatedAt = String(coldMetaMap?.updatedAt || '');
    } catch {
      coldReadable = false;
    }
  }

  try {
    return runWithSqliteBusyRetry(() => {
      let db = null;
      let inTx = false;
      let completed = false;
      try {
        db = new DatabaseSync(hotPath, { readOnly: true });
        execSqliteReadOnlyPragmas(db, busyTimeoutMs);
        db.exec('BEGIN DEFERRED');
        inTx = true;
        const meta = readLedgerSqliteMetaMap(db);
        const schemaOk = isSupportedLedgerSchemaVersion(meta.schema_version);
        const wave1ColsReady = meta.calls_wave1_cols_ready === '1';
        const rollupBreakdownReady = meta.rollup_ready === '1' && meta.rollup_cost_breakdown_ready === '1';
        const expectedPricingSig = query.pricingSig ? String(query.pricingSig) : '';
        const pricingSigMatch = !expectedPricingSig || !shouldPricingSigTriggerRebuild(meta.rollup_pricing_sig, expectedPricingSig);
        const callsCacheSavedPricingSig = String(meta.calls_cache_saved_pricing_sig || '');
        const callsCacheSavedReady = !expectedPricingSig || !shouldPricingSigTriggerRebuild(callsCacheSavedPricingSig, expectedPricingSig);
        const coldTwoTierReady = Boolean(
          hasCold && coldReadable && coldMetaMap && (
            coldLegacyEmpty || (
              isSupportedLedgerSchemaVersion(coldMetaMap.schema_version)
              && coldMetaMap.calls_wave1_cols_ready === '1'
              && coldMetaMap.rollup_ready === '1'
              && coldMetaMap.rollup_cost_breakdown_ready === '1'
              && (!expectedPricingSig || !shouldPricingSigTriggerRebuild(coldMetaMap.rollup_pricing_sig, expectedPricingSig))
            )
          )
        );
        const twoTierReady = Boolean(schemaOk && wave1ColsReady && rollupBreakdownReady && pricingSigMatch && (!(hasCold && coldReadable) || coldTwoTierReady));
        const hotMetaInfo = {
          ok: true,
          schemaOk,
          callsWriteRev: String(meta.calls_write_rev || ''),
          updatedAt: String(meta.updatedAt || ''),
          rollupPricingSig: String(meta.rollup_pricing_sig || ''),
          callsCacheSavedPricingSig,
          callsCacheSavedReady,
          callsWave1ColsReady: wave1ColsReady,
          rollupBreakdownReady,
          pricingSigMatch,
          hasColdArchive: hasCold,
          coldReadable,
          coldTwoTierReady,
          coldArchiveFailed: Boolean(hasCold && !coldReadable),
          coldError: (hasCold && !coldReadable) ? (coldError || 'sqlite_cold_archive_read_failed') : null,
          coldCallsWriteRev,
          coldUpdatedAt,
          twoTierReady
        };
        if (query.probeOnly || !twoTierReady) {
          completed = true;
          return hotMetaInfo;
        }
        const eligibleClause = "is_unattributed = 0 AND account_scope_key IS NOT NULL AND account_scope_key != '' AND allow_stored_cost = 1 AND is_in_flight = 0 AND is_priced = 1 AND cost_usd > 0 AND date IS NOT NULL AND date != '' AND model_exact_id IS NOT NULL AND model_exact_id != ''";
        const exceptionWhereSql = "allow_stored_cost = 0 OR is_in_flight = 1 OR is_priced != 1 OR cost_usd <= 0 OR date IS NULL OR date = '' OR timestamp IS NULL OR timestamp <= 0 OR model_exact_id IS NULL OR model_exact_id = '' OR (is_unattributed = 0 AND (account_scope_key IS NULL OR account_scope_key = ''))";
        const minTs = Number.isFinite(Number(query.minWindowStartMs)) ? Math.floor(Number(query.minWindowStartMs)) : 0;
        const maxTs = Number.isFinite(Number(query.maxWindowEndMs)) ? Math.ceil(Number(query.maxWindowEndMs)) : Number.MAX_SAFE_INTEGER;
        const reqRanges = Array.isArray(query.windowRanges) ? query.windowRanges : null;
        const canUseWindowAgg = Boolean(reqRanges && reqRanges.length <= 16);

        const querySingleTwoTierDb = (targetDb) => {
          const rRows = targetDb.prepare(
            'SELECT date, account_scope_key, source, model_key, summary_model_key, calls, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, total_tokens, cost_usd, billed_calls, unpriced_calls, cache_saved_usd, priced_calls, input_cost_usd, cache_creation_cost_usd, cache_read_cost_usd, output_cost_usd FROM daily_account_rollup'
          ).all();
          const eRows = targetDb.prepare(
            `SELECT call_key, response_id, cascade_id_lower, step_index, date, account_scope_key, source, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd, is_priced, is_unattributed, timestamp, payload FROM calls WHERE ${exceptionWhereSql}`
          ).all();
          let wRows = [];
          let fAgg = null;
          let wBuckets = null;
          if (canUseWindowAgg) {
            fAgg = {
              rolling7d: targetDb.prepare(
                `SELECT account_scope_key, SUM(COALESCE(input_tokens,0) + COALESCE(cache_write_tokens,0) + COALESCE(cache_read_tokens,0) + COALESCE(output_tokens,0)) AS tot, SUM(COALESCE(cost_usd,0)) AS cost, MIN(timestamp) AS min_ts FROM calls WHERE timestamp >= ? AND timestamp <= ? AND ${eligibleClause} GROUP BY account_scope_key`
              ).all(Number(query.rolling7dStartMs) || minTs, maxTs),
              today: targetDb.prepare(
                `SELECT account_scope_key, SUM(COALESCE(input_tokens,0) + COALESCE(cache_write_tokens,0) + COALESCE(cache_read_tokens,0) + COALESCE(output_tokens,0)) AS tot, SUM(COALESCE(cost_usd,0)) AS cost FROM calls WHERE timestamp >= ? AND timestamp <= ? AND ${eligibleClause} GROUP BY account_scope_key`
              ).all(Number(query.todayStartMs) || minTs, maxTs)
            };
            if (reqRanges.length > 0) {
              const aggStmt = targetDb.prepare(
                `SELECT account_scope_key, model_exact_id, COUNT(*) AS cnt, SUM(COALESCE(input_tokens,0)) AS inp, SUM(COALESCE(cache_write_tokens,0)) AS cw, SUM(COALESCE(cache_read_tokens,0)) AS cr, SUM(COALESCE(output_tokens,0)) AS outp, SUM(COALESCE(cost_usd,0)) AS cost, SUM(COALESCE(cache_saved_usd,0)) AS saved, MIN(timestamp) AS min_ts FROM calls WHERE timestamp >= ? AND timestamp <= ? AND ${eligibleClause} GROUP BY account_scope_key, model_exact_id`
              );
              const missingSavedStmt = targetDb.prepare(
                `SELECT account_scope_key, date, timestamp, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd FROM calls WHERE timestamp >= ? AND timestamp <= ? AND ${eligibleClause} AND cache_read_tokens > 0 AND (cache_saved_usd IS NULL OR cache_saved_usd <= 0)`
              );
              wBuckets = [];
              for (let ri = 0; ri < reqRanges.length; ri += 1) {
                const rg = reqRanges[ri];
                if (!rg) continue;
                const startMs = Math.floor(Number(rg.startMs) || 0);
                const endMs = Math.ceil(Number(rg.endMs) || maxTs);
                wBuckets.push({
                  id: String(rg.id || `${startMs}:${endMs}`),
                  startMs,
                  endMs,
                  rows: aggStmt.all(startMs, endMs),
                  missingSavedRows: missingSavedStmt.all(startMs, endMs)
                });
              }
            }
          } else {
            wRows = targetDb.prepare(
              `SELECT call_key, date, account_scope_key, timestamp, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd FROM calls WHERE timestamp >= ? AND timestamp <= ? AND ${eligibleClause}`
            ).all(minTs, maxTs);
          }
          const sampleMeta = Object.create(null);
          const placeholderIds = new Set();
          const collectEid = (eid) => {
            if (typeof eid === 'string' && eid && /^model_placeholder_/i.test(eid)) placeholderIds.add(eid);
          };
          if (Array.isArray(wBuckets)) {
            for (let bi = 0; bi < wBuckets.length; bi += 1) {
              const b = wBuckets[bi];
              if (!b) continue;
              for (let i = 0; i < (b.rows ? b.rows.length : 0); i += 1) collectEid(b.rows[i]?.model_exact_id);
              for (let i = 0; i < (b.missingSavedRows ? b.missingSavedRows.length : 0); i += 1) collectEid(b.missingSavedRows[i]?.model_exact_id);
            }
          }
          for (let i = 0; i < wRows.length; i += 1) collectEid(wRows[i]?.model_exact_id);
          if (placeholderIds.size > 0) {
            const sampleStmt = targetDb.prepare(`SELECT ${getCallsHydrateSelectColsForDb(targetDb)} FROM calls WHERE model_exact_id = ? LIMIT 1`);
            for (const eid of placeholderIds) {
              try {
                const sRow = sampleStmt.get(eid);
                const p = sRow ? parseCallRowFromDb(sRow) : null;
                if (p && typeof p === 'object') {
                  sampleMeta[eid] = {
                    ...(typeof p.model === 'string' && p.model.trim() ? { model: p.model.trim() } : {}),
                    ...(typeof p.rawPlaceholderId === 'string' && p.rawPlaceholderId.trim() ? { rawPlaceholderId: p.rawPlaceholderId.trim() } : {}),
                    ...(typeof p.attributedModelLabel === 'string' && p.attributedModelLabel.trim() ? { attributedModelLabel: p.attributedModelLabel.trim() } : {})
                  };
                }
              } catch { }
            }
          }
          return { rollupRows: rRows, exceptionRows: eRows, windowRows: wRows, fastRollupAgg: fAgg, windowAggBuckets: wBuckets, modelSampleMetaByExactId: sampleMeta };
        };

        const hotPart = querySingleTwoTierDb(db);
        let rollupRows = hotPart.rollupRows;
        let exceptionRows = hotPart.exceptionRows;
        let windowRows = hotPart.windowRows;
        let fastRollupAgg = hotPart.fastRollupAgg;
        let windowAggBuckets = hotPart.windowAggBuckets;
        const modelSampleMetaByExactId = Object.assign(Object.create(null), hotPart.modelSampleMetaByExactId);

        if (hasCold && coldReadable && coldTwoTierReady && !coldLegacyEmpty) {
          let cdb = null;
          let coldInTx = false;
          let coldDone = false;
          try {
            cdb = new DatabaseSync(coldPath, { readOnly: true });
            execSqliteReadOnlyPragmas(cdb, busyTimeoutMs);
            cdb.exec('BEGIN DEFERRED');
            coldInTx = true;
            let hasHotColdOverlap = false;
            try {
              const hotMinRow = db.prepare('SELECT MIN(timestamp) AS min_ts FROM calls WHERE timestamp IS NOT NULL').get();
              const coldMaxRow = cdb.prepare('SELECT MAX(timestamp) AS max_ts FROM calls WHERE timestamp IS NOT NULL').get();
              const hotMinTs = hotMinRow && hotMinRow.min_ts != null ? Number(hotMinRow.min_ts) : null;
              const coldMaxTs = coldMaxRow && coldMaxRow.max_ts != null ? Number(coldMaxRow.max_ts) : null;
              if (hotMinTs !== null && coldMaxTs !== null && coldMaxTs >= hotMinTs) {
                const candidateHotKeys = db
                  .prepare('SELECT call_key FROM calls WHERE timestamp IS NOT NULL AND timestamp <= ? LIMIT 512')
                  .all(coldMaxTs)
                  .map((r) => r && r.call_key)
                  .filter(Boolean);
                if (candidateHotKeys.length > 0) {
                  const checkColdStmt = cdb.prepare('SELECT 1 AS hit FROM calls WHERE call_key = ? LIMIT 1');
                  for (let ci = 0; ci < candidateHotKeys.length; ci += 1) {
                    if (checkColdStmt.get(candidateHotKeys[ci])) {
                      hasHotColdOverlap = true;
                      break;
                    }
                  }
                }
              }
            } catch {
              hasHotColdOverlap = true;
            }
            if (hasHotColdOverlap) {
              coldDone = true;
              completed = true;
              return {
                ...hotMetaInfo,
                coldTwoTierReady: false,
                twoTierReady: false,
                hotColdOverlapDetected: true
              };
            }
            const coldPart = querySingleTwoTierDb(cdb);
            coldDone = true;

            const rollupMap = new Map();
            const addRollupRows = (rows) => {
              for (let i = 0; i < rows.length; i += 1) {
                const r = rows[i];
                if (!r) continue;
                const rk = `${r.date || ''}\0${r.account_scope_key || ''}\0${r.source || ''}\0${r.model_key || ''}`;
                const cur = rollupMap.get(rk);
                if (!cur) {
                  rollupMap.set(rk, { ...r });
                } else {
                  cur.calls = Number(cur.calls || 0) + Number(r.calls || 0);
                  cur.input_tokens = Number(cur.input_tokens || 0) + Number(r.input_tokens || 0);
                  cur.cache_write_tokens = Number(cur.cache_write_tokens || 0) + Number(r.cache_write_tokens || 0);
                  cur.cache_read_tokens = Number(cur.cache_read_tokens || 0) + Number(r.cache_read_tokens || 0);
                  cur.output_tokens = Number(cur.output_tokens || 0) + Number(r.output_tokens || 0);
                  cur.total_tokens = Number(cur.total_tokens || 0) + Number(r.total_tokens || 0);
                  cur.cost_usd = Number(cur.cost_usd || 0) + Number(r.cost_usd || 0);
                  cur.billed_calls = Number(cur.billed_calls || 0) + Number(r.billed_calls || 0);
                  cur.unpriced_calls = Number(cur.unpriced_calls || 0) + Number(r.unpriced_calls || 0);
                  cur.cache_saved_usd = Number(cur.cache_saved_usd || 0) + Number(r.cache_saved_usd || 0);
                  cur.priced_calls = Number(cur.priced_calls || 0) + Number(r.priced_calls || 0);
                  cur.input_cost_usd = Number(cur.input_cost_usd || 0) + Number(r.input_cost_usd || 0);
                  cur.cache_creation_cost_usd = Number(cur.cache_creation_cost_usd || 0) + Number(r.cache_creation_cost_usd || 0);
                  cur.cache_read_cost_usd = Number(cur.cache_read_cost_usd || 0) + Number(r.cache_read_cost_usd || 0);
                  cur.output_cost_usd = Number(cur.output_cost_usd || 0) + Number(r.output_cost_usd || 0);
                  if (!cur.summary_model_key && r.summary_model_key) cur.summary_model_key = r.summary_model_key;
                }
              }
            };
            addRollupRows(rollupRows);
            addRollupRows(coldPart.rollupRows);
            rollupRows = Array.from(rollupMap.values());

            const seenExcKeys = new Set(exceptionRows.map((r) => r && r.call_key).filter(Boolean));
            for (let i = 0; i < coldPart.exceptionRows.length; i += 1) {
              const r = coldPart.exceptionRows[i];
              if (r && r.call_key && !seenExcKeys.has(r.call_key)) {
                seenExcKeys.add(r.call_key);
                exceptionRows.push(r);
              }
            }
            if (windowRows.length || coldPart.windowRows.length) {
              const seenWinKeys = new Set(windowRows.map((r) => r && r.call_key).filter(Boolean));
              for (let i = 0; i < coldPart.windowRows.length; i += 1) {
                const r = coldPart.windowRows[i];
                if (r && r.call_key && !seenWinKeys.has(r.call_key)) {
                  seenWinKeys.add(r.call_key);
                  windowRows.push(r);
                }
              }
            }
            if (fastRollupAgg && coldPart.fastRollupAgg) {
              const mergeAcctAgg = (aRows, bRows, withMinTs) => {
                const mp = new Map();
                for (const list of [aRows || [], bRows || []]) {
                  for (let i = 0; i < list.length; i += 1) {
                    const r = list[i];
                    if (!r) continue;
                    const k = String(r.account_scope_key || '');
                    const cur = mp.get(k);
                    if (!cur) {
                      mp.set(k, { ...r });
                    } else {
                      cur.tot = Number(cur.tot || 0) + Number(r.tot || 0);
                      cur.cost = Number(cur.cost || 0) + Number(r.cost || 0);
                      if (withMinTs && r.min_ts != null) {
                        cur.min_ts = cur.min_ts == null ? r.min_ts : Math.min(Number(cur.min_ts), Number(r.min_ts));
                      }
                    }
                  }
                }
                return Array.from(mp.values());
              };
              fastRollupAgg = {
                rolling7d: mergeAcctAgg(fastRollupAgg.rolling7d, coldPart.fastRollupAgg.rolling7d, true),
                today: mergeAcctAgg(fastRollupAgg.today, coldPart.fastRollupAgg.today, false)
              };
            }
            if (Array.isArray(windowAggBuckets) && Array.isArray(coldPart.windowAggBuckets)) {
              for (let bi = 0; bi < windowAggBuckets.length; bi += 1) {
                const hb = windowAggBuckets[bi];
                const cb = coldPart.windowAggBuckets[bi];
                if (!hb || !cb) continue;
                const rowMap = new Map();
                for (const list of [hb.rows || [], cb.rows || []]) {
                  for (let i = 0; i < list.length; i += 1) {
                    const r = list[i];
                    if (!r) continue;
                    const gk = `${r.account_scope_key || ''}\0${r.model_exact_id || ''}`;
                    const cur = rowMap.get(gk);
                    if (!cur) {
                      rowMap.set(gk, { ...r });
                    } else {
                      cur.cnt = Number(cur.cnt || 0) + Number(r.cnt || 0);
                      cur.inp = Number(cur.inp || 0) + Number(r.inp || 0);
                      cur.cw = Number(cur.cw || 0) + Number(r.cw || 0);
                      cur.cr = Number(cur.cr || 0) + Number(r.cr || 0);
                      cur.outp = Number(cur.outp || 0) + Number(r.outp || 0);
                      cur.cost = Number(cur.cost || 0) + Number(r.cost || 0);
                      cur.saved = Number(cur.saved || 0) + Number(r.saved || 0);
                      if (r.min_ts != null) {
                        cur.min_ts = cur.min_ts == null ? r.min_ts : Math.min(Number(cur.min_ts), Number(r.min_ts));
                      }
                    }
                  }
                }
                hb.rows = Array.from(rowMap.values());
                if (Array.isArray(cb.missingSavedRows) && cb.missingSavedRows.length > 0) {
                  hb.missingSavedRows = (hb.missingSavedRows || []).concat(cb.missingSavedRows);
                }
              }
            }
            for (const [eid, metaObj] of Object.entries(coldPart.modelSampleMetaByExactId || {})) {
              if (!modelSampleMetaByExactId[eid]) modelSampleMetaByExactId[eid] = metaObj;
            }
          } finally {
            finishSqliteReadTransactionSafe(cdb, coldInTx, coldDone);
            if (cdb) { try { cdb.close(); } catch { } }
          }
        }

        completed = true;
        return {
          ...hotMetaInfo,
          rollupRows,
          exceptionRows,
          windowRows,
          fastRollupAgg,
          windowAggBuckets,
          modelSampleMetaByExactId
        };
      } finally {
        finishSqliteReadTransactionSafe(db, inTx, completed);
        if (db) { try { db.close(); } catch { } }
      }
    }, maxBusyAttempts, busyRetryBaseDelayMs);
  } catch (err) {
    return { ok: false, reason: err?.message || 'two_tier_query_failed' };
  }
}

function runSqliteMaintenanceSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, error: 'sqlite_ledger_not_found', sqlitePath };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const vacuumPages = Number.isFinite(Number(options.incrementalVacuumPages))
    ? Math.max(0, Math.trunc(Number(options.incrementalVacuumPages)))
    : 200;
  try {
    let quickCheckOk = false;
    let walCheckpoint = null;
    let autoVacuumMode = 0;
    let migratedAutoVacuum = false;
    let freelistBefore = 0;
    let freelistAfter = 0;
    let vacuumBusySkipped = false;
    let vacuumError = '';
    let incrementalVacuumBusySkipped = false;
    let incrementalVacuumError = '';

    const db = withSqliteBusyRetrySync(() => {
      const conn = new DatabaseSync(sqlitePath);
      try {
        conn.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const qcRows = conn.prepare('PRAGMA quick_check').all();
        quickCheckOk = Array.isArray(qcRows) && qcRows.length === 1 && String(qcRows[0]?.quick_check || '').toLowerCase() === 'ok';
        try {
          walCheckpoint = conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
        } catch { }
        try {
          const avRow = conn.prepare('PRAGMA auto_vacuum').get();
          autoVacuumMode = Number(avRow?.auto_vacuum ?? 0);
          const flBefore = conn.prepare('PRAGMA freelist_count').get();
          freelistBefore = Number(flBefore?.freelist_count ?? 0);
        } catch { }
        return conn;
      } catch (err) {
        try { conn.close(); } catch { }
        throw err;
      }
    }, options);

    try {
      if (autoVacuumMode !== 2 && options.migrateAutoVacuum !== false) {
        try {
          withSqliteBusyRetrySync(() => {
            db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
            db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
            db.exec('VACUUM;');
          }, options);
          migratedAutoVacuum = true;
          try {
            const avAfter = db.prepare('PRAGMA auto_vacuum').get();
            autoVacuumMode = Number(avAfter?.auto_vacuum ?? 2);
          } catch {
            autoVacuumMode = 2;
          }
        } catch (vacErr) {
          vacuumBusySkipped = isSqliteBusyError(vacErr);
          vacuumError = vacErr?.message || 'sqlite_vacuum_failed';
        }
      }
      if (vacuumPages > 0) {
        try {
          withSqliteBusyRetrySync(() => {
            db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
            db.exec(`PRAGMA incremental_vacuum(${vacuumPages});`);
          }, options);
        } catch (ivErr) {
          incrementalVacuumBusySkipped = isSqliteBusyError(ivErr);
          incrementalVacuumError = ivErr?.message || 'sqlite_incremental_vacuum_failed';
        }
      }
      try {
        const flAfter = db.prepare('PRAGMA freelist_count').get();
        freelistAfter = Number(flAfter?.freelist_count ?? 0);
      } catch { }
      if (migratedAutoVacuum || (vacuumPages > 0 && freelistAfter < freelistBefore)) {
        bumpSqliteWriteEpoch(sqlitePath);
      }
      return {
        ok: quickCheckOk,
        quickCheckOk,
        sqlitePath,
        walCheckpoint,
        autoVacuumMode,
        migratedAutoVacuum,
        freelistBefore,
        freelistAfter,
        ...(vacuumBusySkipped ? { vacuumBusySkipped: true } : {}),
        ...(vacuumError ? { vacuumError } : {}),
        ...(incrementalVacuumBusySkipped ? { incrementalVacuumBusySkipped: true } : {}),
        ...(incrementalVacuumError ? { incrementalVacuumError } : {})
      };
    } finally {
      try { db.close(); } catch { }
    }
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, sqlitePath, error: err?.message || 'sqlite_maintenance_failed' };
  }
}

const pendingHotWriteFlushers = new Set();
let hotWriteProcessExitHookBound = false;

function ensureHotWriteProcessExitHookBound() {
  if (hotWriteProcessExitHookBound) return;
  hotWriteProcessExitHookBound = true;
  if (typeof process !== 'undefined' && typeof process.once === 'function') {
    process.once('exit', () => {
      try {
        flushAllPendingHotWritesSync();
      } catch { }
    });
  }
}
const pendingHotWriteFlushersByKey = new Map();

function registerHotWriteFlusher(fn, key = '') {
  if (typeof fn !== 'function') return () => {};
  ensureHotWriteProcessExitHookBound();
  const cleanKey = typeof key === 'string' ? key.trim() : '';
  if (cleanKey) {
    pendingHotWriteFlushersByKey.set(cleanKey, fn);
    return () => {
      if (pendingHotWriteFlushersByKey.get(cleanKey) === fn) {
        pendingHotWriteFlushersByKey.delete(cleanKey);
      }
    };
  }
  pendingHotWriteFlushers.add(fn);
  return () => pendingHotWriteFlushers.delete(fn);
}

ensureHotWriteProcessExitHookBound();

function flushAllPendingHotWritesSync() {
  let flushed = 0;
  for (const fn of Array.from(pendingHotWriteFlushersByKey.values())) {
    try {
      fn();
      flushed += 1;
    } catch { }
  }
  for (const fn of Array.from(pendingHotWriteFlushers)) {
    try {
      fn();
      flushed += 1;
    } catch { }
  }
  return flushed;
}

function getScanCacheSqlitePath(agDir) {
  if (!agDir || typeof agDir !== 'string') return '';
  return path.join(path.resolve(agDir), 'scan_cache_v1.sqlite');
}

function initScanCacheSqliteSchema(db) {
  try {
    const pc = db.prepare('PRAGMA page_count').get();
    if (!pc || Number(pc.page_count || 0) === 0) {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
    }
  } catch { }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA wal_autocheckpoint = 500;
    PRAGMA journal_size_limit = 8388608;
    PRAGMA temp_store = MEMORY;
    CREATE TABLE IF NOT EXISTS cache_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS transcript_entries (
      path_key TEXT PRIMARY KEY,
      size INTEGER,
      mtime_ms REAL,
      ino INTEGER,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS db_speed_entries (
      path_key TEXT PRIMARY KEY,
      sig TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);
}

function getScanCacheDiskSig(sqlitePath) {
  const part = (p) => {
    try {
      const st = fs.statSync(p);
      if (!st || !st.isFile()) return '0';
      if (p.endsWith('-wal') && st.size === 0) return '0';
      return `${st.size}:${st.mtimeMs}:${st.ino || 0}`;
    } catch {
      return '0';
    }
  };
  return `${part(sqlitePath)}|${part(`${sqlitePath}-wal`)}`;
}

function invalidateScanCacheMem(sqlitePath, kind = null) {
  const base = normalizeSqliteEpochKey(sqlitePath);
  if (!base) return;
  if (kind) {
    scanCacheMemByKey.delete(`${base}:${kind}`);
    return;
  }
  scanCacheMemByKey.delete(`${base}:transcript`);
  scanCacheMemByKey.delete(`${base}:db_speed`);
}

function readScanCacheEntriesSync(agDir, kind, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getScanCacheSqlitePath(agDir);
  if (!DatabaseSync || !sqlitePath) return { ok: false, reason: 'sqlite_unavailable', entries: Object.create(null) };
  if (!fs.existsSync(sqlitePath)) return { ok: false, reason: 'not_initialized', entries: Object.create(null) };
  const memKey = `${normalizeSqliteEpochKey(sqlitePath)}:${kind === 'transcript' ? 'transcript' : 'db_speed'}`;
  const diskSig = options.bypassCache === true ? '' : getScanCacheDiskSig(sqlitePath);
  if (diskSig) {
    const cached = scanCacheMemByKey.get(memKey);
    if (cached && cached.diskSig === diskSig) {
      return {
        ok: true,
        sqlitePath,
        version: cached.version,
        migrated: cached.migrated,
        cacheHit: true,
        entries: Object.assign(Object.create(null), cached.entries)
      };
    }
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      const db = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        try { db.exec('PRAGMA query_only = ON;'); } catch { }
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const entries = Object.create(null);
        const metaRows = db.prepare('SELECT key, value FROM cache_meta').all();
        const meta = Object.create(null);
        for (const r of metaRows) meta[r.key] = r.value;
        let version = 0;
        let migrated = false;
        if (kind === 'transcript') {
          const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='transcript_entries'").get();
          if (!tbl) return { ok: false, reason: 'table_missing', entries };
          const rows = db.prepare('SELECT path_key, payload FROM transcript_entries').all();
          for (let i = 0; i < rows.length; i += 1) {
            const r = rows[i];
            if (!r || !r.path_key || !r.payload) continue;
            try { entries[r.path_key] = JSON.parse(r.payload); } catch { }
          }
          version = Number(meta.transcript_version || 0);
          migrated = meta.migrated_transcript === '1';
        } else {
          const tbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='db_speed_entries'").get();
          if (!tbl) return { ok: false, reason: 'table_missing', entries };
          const rows = db.prepare('SELECT path_key, sig, payload FROM db_speed_entries').all();
          for (let i = 0; i < rows.length; i += 1) {
            const r = rows[i];
            if (!r || !r.path_key || !r.payload) continue;
            try { entries[r.path_key] = { sig: r.sig, steps: JSON.parse(r.payload) }; } catch { }
          }
          version = Number(meta.db_speed_version || 0);
          migrated = meta.migrated_db_speed === '1';
        }
        if (diskSig) {
          if (scanCacheMemByKey.has(memKey)) scanCacheMemByKey.delete(memKey);
          scanCacheMemByKey.set(memKey, { diskSig, version, migrated, entries });
          while (scanCacheMemByKey.size > MAX_SCAN_CACHE_MEM_ENTRIES) {
            const oldest = scanCacheMemByKey.keys().next().value;
            if (oldest === undefined) break;
            scanCacheMemByKey.delete(oldest);
          }
        }
        return { ok: true, sqlitePath, version, migrated, cacheHit: false, entries: Object.assign(Object.create(null), entries) };
      } finally {
        try { db.close(); } catch { }
      }
    }, options);
  } catch (err) {
    return { ok: false, reason: err?.message || 'scan_cache_read_failed', entries: Object.create(null) };
  }
}

function applyScanCacheDeltaSync(agDir, delta = {}, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getScanCacheSqlitePath(agDir);
  if (!DatabaseSync || !sqlitePath) return { ok: false, reason: 'sqlite_unavailable' };
  const tUpserts = Array.isArray(delta.transcriptUpserts) ? delta.transcriptUpserts : [];
  const tDeletes = Array.isArray(delta.transcriptDeletes) ? delta.transcriptDeletes : [];
  const sUpserts = Array.isArray(delta.dbSpeedUpserts) ? delta.dbSpeedUpserts : [];
  const sDeletes = Array.isArray(delta.dbSpeedDeletes) ? delta.dbSpeedDeletes : [];
  const metaUpdates = delta.meta && typeof delta.meta === 'object' ? Object.entries(delta.meta) : [];
  if (!tUpserts.length && !tDeletes.length && !sUpserts.length && !sDeletes.length && !metaUpdates.length && !options.ensureCreated) {
    return { ok: true, sqlitePath, written: 0, deleted: 0 };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const dir = path.dirname(sqlitePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      let preDiskSig = '';
      const db = new DatabaseSync(sqlitePath);
      try {
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        initScanCacheSqliteSchema(db);
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const nowMs = Date.now();
        const upT = db.prepare('INSERT OR REPLACE INTO transcript_entries (path_key, size, mtime_ms, ino, payload, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        const delT = db.prepare('DELETE FROM transcript_entries WHERE path_key = ?');
        const upS = db.prepare('INSERT OR REPLACE INTO db_speed_entries (path_key, sig, payload, updated_at) VALUES (?, ?, ?, ?)');
        const delS = db.prepare('DELETE FROM db_speed_entries WHERE path_key = ?');
        const upM = db.prepare('INSERT OR REPLACE INTO cache_meta (key, value) VALUES (?, ?)');
        db.exec('BEGIN IMMEDIATE');
        preDiskSig = getScanCacheDiskSig(sqlitePath);
        try {
          for (let i = 0; i < tDeletes.length; i += 1) {
            if (tDeletes[i]) delT.run(String(tDeletes[i]));
          }
          for (let i = 0; i < tUpserts.length; i += 1) {
            const it = tUpserts[i];
            if (!it || !it.pathKey || !it.entry) continue;
            const e = it.entry;
            upT.run(String(it.pathKey), Number(e.size) || 0, Number(e.mtimeMs) || 0, e.ino == null ? null : Number(e.ino), JSON.stringify(e), nowMs);
          }
          for (let i = 0; i < sDeletes.length; i += 1) {
            if (sDeletes[i]) delS.run(String(sDeletes[i]));
          }
          for (let i = 0; i < sUpserts.length; i += 1) {
            const it = sUpserts[i];
            if (!it || !it.pathKey || !it.entry) continue;
            upS.run(String(it.pathKey), String(it.entry.sig || ''), JSON.stringify(it.entry.steps || {}), nowMs);
          }
          for (const [mk, mv] of metaUpdates) {
            if (mk) upM.run(String(mk), String(mv ?? ''));
          }
          db.exec('COMMIT');
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
        maybeCheckpointSqliteWalSync(db, sqlitePath);
      } finally {
        try { db.close(); } catch { }
      }
      const postDiskSig = getScanCacheDiskSig(sqlitePath);
      const baseKey = normalizeSqliteEpochKey(sqlitePath);
      const metaObj = Object.create(null);
      for (const [mk, mv] of metaUpdates) {
        if (mk) metaObj[String(mk)] = String(mv ?? '');
      }
      const patchMemKind = (kindName, upsertsList, deletesList, versionKey, migratedKey, toMemVal) => {
        const mk = `${baseKey}:${kindName}`;
        const cached = scanCacheMemByKey.get(mk);
        if (!cached || !cached.entries) return;
        if (!preDiskSig || !postDiskSig || cached.diskSig !== preDiskSig) {
          invalidateScanCacheMem(sqlitePath, kindName);
          return;
        }
        for (let i = 0; i < deletesList.length; i += 1) {
          if (deletesList[i]) delete cached.entries[String(deletesList[i])];
        }
        for (let i = 0; i < upsertsList.length; i += 1) {
          const it = upsertsList[i];
          if (!it || !it.pathKey || !it.entry) continue;
          cached.entries[String(it.pathKey)] = toMemVal(it.entry);
        }
        if (Object.hasOwn(metaObj, versionKey)) cached.version = Number(metaObj[versionKey] || 0);
        if (Object.hasOwn(metaObj, migratedKey)) cached.migrated = metaObj[migratedKey] === '1';
        cached.diskSig = postDiskSig;
      };
      const syncUnchangedKindDiskSig = (kindName) => {
        const cached = scanCacheMemByKey.get(`${baseKey}:${kindName}`);
        if (!cached) return;
        if (preDiskSig && postDiskSig && cached.diskSig === preDiskSig) {
          cached.diskSig = postDiskSig;
        } else {
          invalidateScanCacheMem(sqlitePath, kindName);
        }
      };
      const touchedTranscript = tUpserts.length > 0 || tDeletes.length > 0 || metaUpdates.some(([mk]) => String(mk).startsWith('transcript') || mk === 'migrated_transcript');
      const touchedDbSpeed = sUpserts.length > 0 || sDeletes.length > 0 || metaUpdates.some(([mk]) => String(mk).startsWith('db_speed') || mk === 'migrated_db_speed');
      const migratedTranscriptNow = Object.hasOwn(metaObj, 'migrated_transcript');
      const migratedDbSpeedNow = Object.hasOwn(metaObj, 'migrated_db_speed');
      if (touchedTranscript) {
        if (migratedTranscriptNow) invalidateScanCacheMem(sqlitePath, 'transcript');
        else patchMemKind('transcript', tUpserts, tDeletes, 'transcript_version', 'migrated_transcript', (e) => e);
        if (!touchedDbSpeed) syncUnchangedKindDiskSig('db_speed');
      }
      if (touchedDbSpeed) {
        if (migratedDbSpeedNow) invalidateScanCacheMem(sqlitePath, 'db_speed');
        else patchMemKind('db_speed', sUpserts, sDeletes, 'db_speed_version', 'migrated_db_speed', (e) => ({ sig: String(e.sig || ''), steps: e.steps || {} }));
        if (!touchedTranscript) syncUnchangedKindDiskSig('transcript');
      }
      if (!touchedTranscript && !touchedDbSpeed) {
        syncUnchangedKindDiskSig('transcript');
        syncUnchangedKindDiskSig('db_speed');
      }
      return { ok: true, sqlitePath, written: tUpserts.length + sUpserts.length, deleted: tDeletes.length + sDeletes.length };
    }, options);
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, sqlitePath, error: err?.message || 'scan_cache_write_failed' };
  }
}

function readScanCacheEntryByKeySync(agDir, kind, pathKey, options = {}) {
  const res = readScanCacheEntriesByKeysSync(agDir, kind, pathKey ? [pathKey] : [], options);
  const k = pathKey ? String(pathKey) : '';
  return {
    ok: res.ok,
    sqlitePath: res.sqlitePath,
    version: res.version || 0,
    migrated: Boolean(res.migrated),
    found: Boolean(k && Object.hasOwn(res.entries, k)),
    entry: k && Object.hasOwn(res.entries, k) ? res.entries[k] : null
  };
}

function readScanCacheEntriesByKeysSync(agDir, kind, pathKeys = [], options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getScanCacheSqlitePath(agDir);
  const entries = Object.create(null);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, reason: 'not_initialized', entries };
  }
  const cleanKeys = Array.from(new Set((Array.isArray(pathKeys) ? pathKeys : []).map((k) => String(k || '')).filter(Boolean)));
  const isTranscript = kind === 'transcript';
  const memKey = `${normalizeSqliteEpochKey(sqlitePath)}:${isTranscript ? 'transcript' : 'db_speed'}`;
  const diskSig = options.bypassCache === true ? '' : getScanCacheDiskSig(sqlitePath);
  if (diskSig) {
    const cached = scanCacheMemByKey.get(memKey);
    if (cached && cached.diskSig === diskSig) {
      for (let i = 0; i < cleanKeys.length; i += 1) {
        const k = cleanKeys[i];
        if (Object.hasOwn(cached.entries, k)) entries[k] = cached.entries[k];
      }
      return { ok: true, sqlitePath, version: cached.version, migrated: cached.migrated, cacheHit: true, entries };
    }
  }
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      const db = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        try { db.exec('PRAGMA query_only = ON;'); } catch { }
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const metaRows = db.prepare('SELECT key, value FROM cache_meta').all();
        const meta = Object.create(null);
        for (const r of metaRows) meta[r.key] = r.value;
        const version = Number(isTranscript ? meta.transcript_version : meta.db_speed_version) || 0;
        const migrated = (isTranscript ? meta.migrated_transcript : meta.migrated_db_speed) === '1';
        if (cleanKeys.length === 0) {
          return { ok: true, sqlitePath, version, migrated, cacheHit: false, entries };
        }
        const tblName = isTranscript ? 'transcript_entries' : 'db_speed_entries';
        const tbl = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='${tblName}'`).get();
        if (!tbl) return { ok: false, reason: 'table_missing', entries };
        const CHUNK = 200;
        for (let off = 0; off < cleanKeys.length; off += CHUNK) {
          const chunk = cleanKeys.slice(off, off + CHUNK);
          const ph = chunk.map(() => '?').join(',');
          if (isTranscript) {
            const rows = db.prepare(`SELECT path_key, payload FROM transcript_entries WHERE path_key IN (${ph})`).all(...chunk);
            for (let i = 0; i < rows.length; i += 1) {
              const r = rows[i];
              if (!r || !r.path_key || !r.payload) continue;
              try { entries[r.path_key] = JSON.parse(r.payload); } catch { }
            }
          } else {
            const rows = db.prepare(`SELECT path_key, sig, payload FROM db_speed_entries WHERE path_key IN (${ph})`).all(...chunk);
            for (let i = 0; i < rows.length; i += 1) {
              const r = rows[i];
              if (!r || !r.path_key || !r.payload) continue;
              try { entries[r.path_key] = { sig: r.sig, steps: JSON.parse(r.payload) }; } catch { }
            }
          }
        }
        return { ok: true, sqlitePath, version, migrated, cacheHit: false, entries };
      } finally {
        try { db.close(); } catch { }
      }
    }, options);
  } catch (err) {
    return { ok: false, reason: err?.message || 'scan_cache_keyed_read_failed', entries };
  }
}

function pruneScanCacheOrphansSync(agDir, policy = {}, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = getScanCacheSqlitePath(agDir);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: true, sqlitePath, prunedTranscripts: 0, prunedDbSpeed: 0 };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const nowMs = Number.isFinite(Number(policy.nowMs)) ? Number(policy.nowMs) : Date.now();
  const maxDbSpeedEntries = Number.isFinite(Number(policy.maxDbSpeedEntries)) ? Math.max(10, Math.trunc(Number(policy.maxDbSpeedEntries))) : 500;
  const maxAgeMs = Number.isFinite(Number(policy.maxAgeMs)) ? Math.max(86400000, Math.trunc(Number(policy.maxAgeMs))) : (90 * 86400000);
  const activeDbSpeedSet = policy.activeDbSpeedKeys instanceof Set
    ? policy.activeDbSpeedKeys
    : (Array.isArray(policy.activeDbSpeedKeys) ? new Set(policy.activeDbSpeedKeys) : null);
  const activeTranscriptSet = policy.activeTranscriptKeys instanceof Set
    ? policy.activeTranscriptKeys
    : (Array.isArray(policy.activeTranscriptKeys) ? new Set(policy.activeTranscriptKeys) : null);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  try {
    return withSqliteBusyRetrySync(() => {
      const deletedDbSpeedKeys = [];
      const deletedTranscriptKeys = [];
      let preDiskSig = '';
      const db = new DatabaseSync(sqlitePath);
      try {
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        initScanCacheSqliteSchema(db);
        db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        const cutoffTs = nowMs - maxAgeMs;
        db.exec('BEGIN IMMEDIATE');
        preDiskSig = getScanCacheDiskSig(sqlitePath);
        try {
          if (activeTranscriptSet) {
            const tKeys = db.prepare('SELECT path_key FROM transcript_entries').all();
            const delT = db.prepare('DELETE FROM transcript_entries WHERE path_key = ?');
            for (let i = 0; i < tKeys.length; i += 1) {
              const pk = tKeys[i]?.path_key;
              if (pk && !activeTranscriptSet.has(pk)) {
                delT.run(pk);
                deletedTranscriptKeys.push(pk);
              }
            }
          }
          const sRows = db.prepare('SELECT path_key, updated_at FROM db_speed_entries ORDER BY updated_at DESC').all();
          const delS = db.prepare('DELETE FROM db_speed_entries WHERE path_key = ?');
          let keptSpeed = 0;
          for (let i = 0; i < sRows.length; i += 1) {
            const pk = sRows[i]?.path_key;
            if (!pk) continue;
            const upd = Number(sRows[i]?.updated_at || 0);
            const isOrphan = activeDbSpeedSet ? !activeDbSpeedSet.has(pk) : false;
            const isExpired = upd > 0 && upd < cutoffTs;
            const overCap = keptSpeed >= maxDbSpeedEntries;
            if (isOrphan || isExpired || overCap) {
              delS.run(pk);
              deletedDbSpeedKeys.push(pk);
            } else {
              keptSpeed += 1;
            }
          }
          db.exec('COMMIT');
        } catch (txErr) {
          try { db.exec('ROLLBACK'); } catch { }
          throw txErr;
        }
        if (deletedDbSpeedKeys.length > 0 || deletedTranscriptKeys.length > 0) {
          try { db.exec('PRAGMA incremental_vacuum(200);'); } catch { }
          maybeCheckpointSqliteWalSync(db, sqlitePath);
        }
      } finally {
        try { db.close(); } catch { }
      }
      if (deletedDbSpeedKeys.length > 0 || deletedTranscriptKeys.length > 0) {
        const postDiskSig = getScanCacheDiskSig(sqlitePath);
        const baseKey = normalizeSqliteEpochKey(sqlitePath);
        const tMem = scanCacheMemByKey.get(`${baseKey}:transcript`);
        if (tMem && tMem.entries) {
          if (preDiskSig && postDiskSig && tMem.diskSig === preDiskSig) {
            for (const k of deletedTranscriptKeys) delete tMem.entries[k];
            tMem.diskSig = postDiskSig;
          } else {
            invalidateScanCacheMem(sqlitePath, 'transcript');
          }
        }
        const sMem = scanCacheMemByKey.get(`${baseKey}:db_speed`);
        if (sMem && sMem.entries) {
          if (preDiskSig && postDiskSig && sMem.diskSig === preDiskSig) {
            for (const k of deletedDbSpeedKeys) delete sMem.entries[k];
            sMem.diskSig = postDiskSig;
          } else {
            invalidateScanCacheMem(sqlitePath, 'db_speed');
          }
        }
      }
      return {
        ok: true,
        sqlitePath,
        prunedTranscripts: deletedTranscriptKeys.length,
        prunedDbSpeed: deletedDbSpeedKeys.length
      };
    }, options);
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, sqlitePath, prunedTranscripts: 0, prunedDbSpeed: 0, error: err?.message || 'scan_cache_prune_failed' };
  }
}

function migrateLegacyScanCacheJsonSync(agDir, legacyPath, kind, expectedVersion, options = {}) {
  if (!agDir || !legacyPath || !fs.existsSync(legacyPath)) {
    return { ok: true, migrated: false, count: 0 };
  }
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  if (!DatabaseSync) return { ok: false, migrated: false, reason: 'sqlite_unavailable' };
  try {
    const raw = fs.readFileSync(legacyPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== expectedVersion || !parsed.files || typeof parsed.files !== 'object') {
      return { ok: true, migrated: false, count: 0 };
    }
    const keys = Object.keys(parsed.files);
    const upserts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const e = parsed.files[k];
      if (!e || typeof e !== 'object') continue;
      upserts.push({ pathKey: k, entry: e });
    }
    const meta = kind === 'transcript'
      ? { transcript_version: String(expectedVersion), migrated_transcript: '1' }
      : { db_speed_version: String(expectedVersion), migrated_db_speed: '1' };
    const delta = kind === 'transcript'
      ? { transcriptUpserts: upserts, meta }
      : { dbSpeedUpserts: upserts, meta };
    const wr = applyScanCacheDeltaSync(agDir, delta, { ...options, ensureCreated: true });
    if (!wr || !wr.ok) return { ok: false, migrated: false, reason: wr?.error || 'write_failed' };
    if (options.removeLegacy !== false) {
      try { fs.unlinkSync(legacyPath); } catch { }
    }
    return { ok: true, migrated: true, count: upserts.length, sqlitePath: wr.sqlitePath };
  } catch (err) {
    if (err && err.code === ERR_TEST_PROD_LEAK_BLOCKED) throw err;
    return { ok: false, migrated: false, reason: err?.message || 'legacy_migrate_failed' };
  }
}

function backfillCallsCacheSavedUsdSync(ledgerJsonPath, options = {}) {
  const DatabaseSync = resolveSqliteDatabaseSync(options);
  const sqlitePath = resolveSqliteOrLedgerPath(ledgerJsonPath);
  if (!DatabaseSync || !sqlitePath || !fs.existsSync(sqlitePath)) {
    return { ok: false, reason: 'sqlite_unavailable' };
  }
  assertSafeWriteTarget(sqlitePath, options);
  const busyTimeoutMs = resolveSqliteBusyTimeoutMs(options);
  const db = new DatabaseSync(sqlitePath);
  try {
    db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    db.exec(`PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES};`);
    try {
      db.exec('CREATE INDEX IF NOT EXISTS idx_calls_missing_cache_saved ON calls(timestamp) WHERE cache_read_tokens > 0 AND (cache_saved_usd IS NULL OR cache_saved_usd <= 0);');
      db.exec("CREATE INDEX IF NOT EXISTS idx_calls_window_agg_cov ON calls(timestamp, account_scope_key, model_exact_id, input_tokens, cache_write_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd) WHERE is_unattributed = 0 AND account_scope_key IS NOT NULL AND account_scope_key != '' AND allow_stored_cost = 1 AND is_in_flight = 0 AND is_priced = 1 AND cost_usd > 0 AND date IS NOT NULL AND date != '' AND model_exact_id IS NOT NULL AND model_exact_id != '';");
    } catch { }
    const bf = backfillWave1CallColumnsInDb(db, options);
    if (bf.updated > 0) {
      bumpCallsWriteRevInDb(db);
      bumpSqliteWriteEpoch(sqlitePath);
    }
    maybeCheckpointSqliteWalSync(db, sqlitePath, options);
    return { ok: true, sqlitePath, ...bf };
  } finally {
    try { db.close(); } catch { }
  }
}

module.exports = {
  SUPPORTED_LEDGER_SCHEMA_VERSIONS,
  CURRENT_LEDGER_SCHEMA_VERSION,
  CURRENT_RESPONSE_ID_BACKFILL_VERSION,
  SQL_SELECT_CALL_BY_SOURCE_RESPONSE,
  isSupportedLedgerSchemaVersion,
  assertMonotonicArchiveWrite,
  extractCanonicalResponseId,
  scoreCallRecordCompleteness,
  mergeDuplicateResponseIdCallRecords,
  ensureSqliteV2MigrationInDb,
  normalizeCallTokenAccounting,
  normalizeCallRecordTokensInPlace,
  upgradeSqliteLedgerSchemaV2Sync,
  rebuildDailyAccountRollupSync,
  queryDailyAccountRollupSync,
  runSqliteMaintenanceSync,
  getConnectorNames,
  manageProjectMemory,
  AGENT_MEMORY_GUIDE,
  personalInstructions,
  safeWriteJsonSync,
  safeWriteJsonIfChangedSync,
  safeWriteJsonAsync,
  renameFileWithTransientRetrySync,
  renameFileWithTransientRetryAsync,
  unlinkTempWithDeferredRetry,
  unlinkTempWithDeferredRetryAsync,
  safeReadJsonSync,
  invalidateJsonReadCache,
  getJsonReadCacheStats,
  resetJsonReadCacheForTest,
  readLedgerJsonStreamingSync,
  CALL_REPORT_FLAGS,
  extractSqliteCallRowColumns,
  aggregateSqlitePricingSummarySync,
  extractSqliteCallRowFullColumns,
  CALLS_HYDRATE_SELECT_COLS,
  getCallsHydrateSelectColsForDb,
  compactCallPayloadForSqlite,
  parseCallRowFromDb,
  streamLedgerCallsSync,
  readLedgerCallSlicesSync,
  computeFileHeadTailFingerprintSync,
  cleanupStaleLedgerTempFiles,
  cleanupStalePluginDataTempFiles,
  pruneStaleJsonTempFilesSync,
  probeProcessAliveState,
  isProcessAliveSafe,
  DEFAULT_STALE_TMP_EPERM_HARD_MAX_AGE_MS,
  writeMapJsonStreamingSync,
  resolveSqliteDatabaseSync,
  withSqliteBusyRetrySync,
  withPricingDatabaseSync,
  readSqliteLedgerMetaValueSync,
  writeSqliteLedgerMetaValueSync,
  ensureSqliteOtlpExportStateInitializedSync,
  querySqliteLedgerPendingOtlpCallsSync,
  markSqliteOtlpCallsExportedSync,
  getPricingLedgerSqlitePath,
  getPricingLedgerColdArchivePath,
  getSqliteWriteEpoch,
  getSqliteCallsWriteEpoch,
  registerLedgerCostDetailResolver,
  checkpointSqliteWalIfIdleSync,
  scheduleIdleSqliteWalCheckpoint,
  cancelIdleSqliteWalCheckpoints,
  flushIdleSqliteWalCheckpointsSync,
  scheduleIdleLedgerBackfill,
  cancelIdleLedgerBackfills,
  ELECTRON_MAIN_BACKFILL_CHUNK_ROWS,
  backfillCallsCacheSavedUsdSync,
  WAL_TRUNCATE_CHECKPOINT_BYTES,
  WAL_IDLE_TRUNCATE_DEBOUNCE_MS,
  querySqliteAccountUsageTwoTierDataSync,
  registerHotWriteFlusher,
  flushAllPendingHotWritesSync,
  getScanCacheSqlitePath,
  readScanCacheEntriesSync,
  readScanCacheEntryByKeySync,
  readScanCacheEntriesByKeysSync,
  applyScanCacheDeltaSync,
  pruneScanCacheOrphansSync,
  migrateLegacyScanCacheJsonSync,
  CACHE_READ_TOKEN_ALIAS_KEYS,
  CACHE_WRITE_TOKEN_ALIAS_KEYS,
  EXTERNAL_JSON_NUMERIC_USAGE_KEYS,
  mergeExternalJsonCallRecord,
  ensureSqliteLedgerMigratedSync,
  readSqliteLedgerAllSync,
  readSqliteColdArchiveAllSync,
  forEachSqliteLedgerCallSync,
  listSqliteLedgerAccountScopesSync,
  countSqliteSpeedSamplesByModelsSync,
  forEachSqliteLedgerHotCallsSync,
  forEachSqliteLedgerCallsInWindowSync,
  querySqliteLedgerPageSync,
  querySqliteLedgerDetailsPageSync,
  forEachSqliteLedgerCallsBySourceSync,
  lookupSqliteLedgerCallsSync,
  lookupSqliteColdArchiveCallsSync,
  withSqliteLedgerWriteTransactionSync,
  upsertSqliteLedgerCallsSync,
  upsertSqliteColdArchiveCallsSync,
  writeSqliteLedgerAllSync,
  querySqliteLedgerByCascadeIdsSync,
  querySqliteColdArchiveByCascadeIdsSync,
  exportSqliteLedgerToJsonSync,
  archiveOldSqliteLedgerCallsSync,
  withFileLockSync,
  acquireSyncFileLock,
  withFileLockAsync,
  acquireFileLockAsync,
  parseLockFileMetadata,
  OTLP_SCAN_HIGH_WATER_META_KEY,
  readSqliteOtlpScanHighWaterSync,
  advanceSqliteOtlpScanHighWaterSync
};
