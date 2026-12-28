'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { assertSafeWriteTarget, ERR_TEST_PROD_LEAK_BLOCKED } = require('./storage-guard');
const {
  ERR_PROTECTED_ASSET_BLOCKED,
  ERR_IMPACT_DRIFT_ABORTED,
  ERR_SYMLINK_BLOCKED,
  PROTECTED_CORE_ASSET_RULES,
  assertNotProtectedCoreAsset,
  verifyPathChainNoSymlinkSync,
  computeImpactFingerprint,
  defaultSafeDeleteGuard
} = require('./safe-delete-guard');
const {
  getPricingLedgerSqlitePath,
  getScanCacheSqlitePath,
  checkpointSqliteWalIfIdleSync,
  runSqliteMaintenanceSync,
  withFileLockSync,
  withFileLockAsync
} = require('./meter-storage');

const DEFAULT_GRACE_PERIOD_DAYS = 7;
const DEFAULT_GRACE_PERIOD_MS = DEFAULT_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000;
const DEFAULT_REPAIR_DELTA_KEEP_COUNT = 2;
const DEFAULT_REPAIR_DELTA_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_HOST_VERSION_KEEP_COUNT = 2;
const DEFAULT_PREINSTALL_KEEP_COUNT = 2;
const DEFAULT_PRIVATE_BEFORE_TTL_DAYS = 14;
const DEFAULT_PRIVATE_BEFORE_TTL_MS = DEFAULT_PRIVATE_BEFORE_TTL_DAYS * 24 * 60 * 60 * 1000;

const RETENTION_SUBCATEGORIES = Object.freeze([
  'legacyAccountPartitions',
  'migratedLegacyLedgerJson',
  'legacyRepairJsonBackups',
  'expiredHostBackups',
  'rebuildableCaches'
]);

const RETENTION_SUBCATEGORY_SET = new Set(RETENTION_SUBCATEGORIES);

const SUBCATEGORY_META = Object.freeze({
  legacyAccountPartitions: {
    id: 'legacyAccountPartitions',
    safetyLevel: 'safe',
    reversible: false,
    impactSummary:
      'Redundant per-account JSON mirrors (account_ledgers/*.json). Primary SQLite ledger remains untouched.'
  },
  migratedLegacyLedgerJson: {
    id: 'migratedLegacyLedgerJson',
    safetyLevel: 'safe',
    reversible: false,
    impactSummary:
      'Migrated legacy JSON ledger files (pricing_ledger_v1.json / .bak.json) superseded by verified SQLite ledger.'
  },
  legacyRepairJsonBackups: {
    id: 'legacyRepairJsonBackups',
    safetyLevel: 'safe',
    reversible: false,
    impactSummary:
      'Legacy full-JSON attribution backups (*.bak-pre-elv89-*) and expired repair delta logs beyond latest 2.'
  },
  expiredHostBackups: {
    id: 'expiredHostBackups',
    safetyLevel: 'caution',
    reversible: false,
    impactSummary:
      'Expired host installer backups (strictly retains current & previous host versions, latest 2 preinstall snapshots, and active enhance/*.orig.bak).'
  },
  rebuildableCaches: {
    id: 'rebuildableCaches',
    safetyLevel: 'safe',
    reversible: true,
    impactSummary:
      'Derived token history & session storage caches. Zero data loss — automatically rebuilt on next refresh.'
  }
});

function safeLstatSync(fsImpl, p) {
  try {
    return fsImpl.lstatSync(p);
  } catch {
    return null;
  }
}

function pathExistsViaStatSync(fsImpl, p) {
  if (!p) return false;
  try {
    fsImpl.statSync(p);
    return true;
  } catch {
    return false;
  }
}

function computeFileOrDirBytesSync(fsImpl, targetPath, maxDepth = 4, maxEntries = 4000) {
  const st = safeLstatSync(fsImpl, targetPath);
  if (!st || st.isSymbolicLink()) return { bytes: 0, fileCount: 0, mtimeMs: 0, isDir: false };
  if (st.isFile()) return { bytes: st.size, fileCount: 1, mtimeMs: st.mtimeMs || 0, isDir: false };
  if (!st.isDirectory()) return { bytes: 0, fileCount: 0, mtimeMs: st.mtimeMs || 0, isDir: false };

  let bytes = 0;
  let fileCount = 0;
  let maxMtime = st.mtimeMs || 0;
  let visited = 0;
  const stack = [{ dir: targetPath, depth: 0 }];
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
      const childSt = safeLstatSync(fsImpl, abs);
      if (!childSt || childSt.isSymbolicLink()) continue;
      if ((childSt.mtimeMs || 0) > maxMtime) maxMtime = childSt.mtimeMs || 0;
      if (childSt.isFile()) {
        bytes += childSt.size;
        fileCount += 1;
      } else if (childSt.isDirectory() && depth < maxDepth) {
        stack.push({ dir: abs, depth: depth + 1 });
      }
    }
  }
  return { bytes, fileCount, mtimeMs: maxMtime, isDir: true };
}

function isSqliteLedgerHealthyForPreview(ledgerJsonPath, options = {}) {
  const fsImpl = options.fs || fs;
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!sqlitePath || !pathExistsViaStatSync(fsImpl, sqlitePath)) {
    return { ok: false, reason: 'sqlite_missing', sqlitePath };
  }
  if (typeof options.verifySqliteQuickCheck === 'function') {
    const ok = Boolean(options.verifySqliteQuickCheck(sqlitePath));
    return { ok, reason: ok ? 'ok' : 'quick_check_failed', sqlitePath };
  }
  try {
    const { resolveSqliteDatabaseSync } = require('./meter-storage');
    const DatabaseSync = resolveSqliteDatabaseSync(options);
    if (!DatabaseSync) return { ok: false, reason: 'sqlite_unavailable', sqlitePath };
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const metaRows = db.prepare('SELECT key, value FROM ledger_meta').all();
      const meta = Object.create(null);
      for (const r of metaRows) meta[r.key] = r.value;
      const schemaOk = meta.schema_version === '1' || meta.schema_version === '2';
      const hasCallsTbl = Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='calls'").get());
      return {
        ok: Boolean(schemaOk && hasCallsTbl),
        reason: (schemaOk && hasCallsTbl) ? 'ok_preview_fast' : 'schema_unverified',
        previewFast: true,
        sqlitePath
      };
    } finally {
      try { db.close(); } catch { }
    }
  } catch (err) {
    return { ok: false, reason: err?.message || 'sqlite_preview_probe_failed', sqlitePath };
  }
}

function isSqliteLedgerHealthyForCleanup(ledgerJsonPath, options = {}) {
  const fsImpl = options.fs || fs;
  const sqlitePath = getPricingLedgerSqlitePath(ledgerJsonPath);
  if (!sqlitePath || !pathExistsViaStatSync(fsImpl, sqlitePath)) {
    return { ok: false, reason: 'sqlite_missing', sqlitePath };
  }
  if (typeof options.verifySqliteQuickCheck === 'function') {
    const ok = Boolean(options.verifySqliteQuickCheck(sqlitePath));
    return { ok, reason: ok ? 'ok' : 'quick_check_failed', sqlitePath };
  }
  try {
    const { resolveSqliteDatabaseSync } = require('./meter-storage');
    const DatabaseSync = resolveSqliteDatabaseSync(options);
    if (!DatabaseSync) return { ok: false, reason: 'sqlite_unavailable', sqlitePath };
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const qcRows = db.prepare('PRAGMA quick_check').all();
      const quickCheckOk =
        Array.isArray(qcRows) &&
        qcRows.length === 1 &&
        String(qcRows[0]?.quick_check || '').toLowerCase() === 'ok';
      const metaRows = db.prepare('SELECT key, value FROM ledger_meta').all();
      const meta = Object.create(null);
      for (const r of metaRows) meta[r.key] = r.value;
      const schemaOk = meta.schema_version === '1' || meta.schema_version === '2';
      return {
        ok: Boolean(quickCheckOk && schemaOk),
        reason:
          quickCheckOk && schemaOk
            ? 'ok'
            : !quickCheckOk
              ? 'quick_check_failed'
              : 'schema_unverified',
        sqlitePath
      };
    } finally {
      try {
        db.close();
      } catch {}
    }
  } catch (err) {
    return { ok: false, reason: err?.message || 'sqlite_check_error', sqlitePath };
  }
}

function extractHostVersionKeyFromName(name) {
  const m = /(?:^|[-_])v?(\d+\.\d+\.\d+(?:[-+._][A-Za-z0-9]+)?)/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : null;
}

function compareSemverDesc(a, b) {
  const pa = String(a || '')
    .split(/[^0-9]+/)
    .map((n) => Number(n) || 0);
  const pb = String(b || '')
    .split(/[^0-9]+/)
    .map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return String(b || '').localeCompare(String(a || ''));
}

function resolveRetentionRoots(options = {}) {
  const agDirs = [];
  const addAg = (p) => {
    if (typeof p === 'string' && p.trim()) {
      const r = path.resolve(p.trim());
      if (!agDirs.includes(r)) agDirs.push(r);
    }
  };
  if (Array.isArray(options.agDirs)) options.agDirs.forEach(addAg);
  addAg(options.agDir);
  if (agDirs.length === 0) {
    const home = options.homeDir || require('node:os').homedir();
    addAg(path.join(home, '.gemini', 'antigravity'));
  }

  let stateDir = '';
  if (typeof options.stateDir === 'string' && options.stateDir.trim()) {
    stateDir = path.resolve(options.stateDir.trim());
  } else {
    try {
      stateDir = path.resolve(require('./asar-engine').getStateDir());
    } catch {
      stateDir = '';
    }
  }
  const backupsDir = options.backupsDir
    ? path.resolve(String(options.backupsDir))
    : stateDir
      ? path.join(stateDir, 'backups')
      : '';
  const enhanceDir = options.enhanceDir
    ? path.resolve(String(options.enhanceDir))
    : stateDir
      ? path.join(stateDir, 'enhance')
      : '';
  const enhanceDirs = [];
  const addEnhanceDir = (p) => {
    if (typeof p === 'string' && p.trim()) {
      const r = path.resolve(p.trim());
      if (!enhanceDirs.includes(r)) enhanceDirs.push(r);
    }
  };
  if (Array.isArray(options.enhanceDirs)) options.enhanceDirs.forEach(addEnhanceDir);
  addEnhanceDir(enhanceDir);
  if (backupsDir) addEnhanceDir(path.join(backupsDir, 'context-unlock', 'enhance'));
  if (stateDir) addEnhanceDir(path.join(stateDir, 'enhance'));
  return { agDirs, stateDir, backupsDir, enhanceDir, enhanceDirs };
}

function scanProtectedCoreAssets(roots, fsImpl) {
  const protectedAssets = [];
  const protectedPaths = [];

  const recordProtected = (ruleId, absPath, label) => {
    if (!absPath) return;
    const st = safeLstatSync(fsImpl, absPath);
    if (!st) return;
    const info = computeFileOrDirBytesSync(fsImpl, absPath, 2, 500);
    const resolved = path.resolve(absPath);
    protectedPaths.push(resolved);
    try {
      if (typeof fsImpl.realpathSync === 'function') {
        const real = fsImpl.realpathSync(resolved);
        if (real && real !== resolved) protectedPaths.push(real);
      }
    } catch {}
    protectedAssets.push({
      ruleId,
      label: label || path.basename(absPath),
      path: absPath,
      bytes: info.bytes,
      locked: true
    });
  };

  for (const agDir of roots.agDirs) {
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.sqlite'),
      'pricing_ledger_v1.sqlite'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.sqlite-wal'),
      'pricing_ledger_v1.sqlite-wal'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.sqlite-shm'),
      'pricing_ledger_v1.sqlite-shm'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.cold-archive.sqlite'),
      'pricing_ledger_v1.cold-archive.sqlite'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.cold-archive.sqlite-wal'),
      'pricing_ledger_v1.cold-archive.sqlite-wal'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'pricing_ledger_v1.cold-archive.sqlite-shm'),
      'pricing_ledger_v1.cold-archive.sqlite-shm'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'token_history_archive_v2.json'),
      'token_history_archive_v2.json'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'token_history_archive_v2.bak.json'),
      'token_history_archive_v2.bak.json'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'token_history_archive.json'),
      'token_history_archive.json'
    );
    recordProtected(
      'main_sqlite_ledger',
      path.join(agDir, 'token_history_archive.bak.json'),
      'token_history_archive.bak.json'
    );
  }
  if (roots.stateDir) {
    recordProtected(
      'credentials_and_accounts',
      path.join(roots.stateDir, 'credentials_v1.vault'),
      'credentials_v1.vault'
    );
    recordProtected(
      'credentials_and_accounts',
      path.join(roots.stateDir, 'accounts_state_v1.json'),
      'accounts_state_v1.json'
    );
    recordProtected(
      'credentials_and_accounts',
      path.join(roots.stateDir, 'quota_intervals_v1.json'),
      'quota_intervals_v1.json'
    );
  }

  return { protectedAssets, protectedPaths };
}

function scanHostBackupRetention(roots, options = {}, fsImpl = fs) {
  const items = [];
  const protectedHostBackupPaths = [];
  const protectedHostPathSet = new Set();
  const addProtectedHostPath = (p) => {
    if (!p) return;
    const resolved = path.resolve(p);
    const pushOne = (cand) => {
      const key = process.platform === 'win32' ? cand.toLowerCase() : cand;
      if (!protectedHostPathSet.has(key)) {
        protectedHostPathSet.add(key);
        protectedHostBackupPaths.push(cand);
      }
    };
    pushOne(resolved);
    try {
      if (typeof fsImpl.realpathSync === 'function') {
        const real = fsImpl.realpathSync(resolved);
        if (real && real !== resolved) pushOne(real);
      }
    } catch {}
  };
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const keepHostVersions = Number.isFinite(Number(options.keepHostVersions))
    ? Math.max(2, Math.trunc(Number(options.keepHostVersions)))
    : DEFAULT_HOST_VERSION_KEEP_COUNT;
  const keepPreinstall = Number.isFinite(Number(options.keepPreinstallSnapshots))
    ? Math.max(2, Math.trunc(Number(options.keepPreinstallSnapshots)))
    : DEFAULT_PREINSTALL_KEEP_COUNT;
  const privateBeforeTtlMs =
    Number.isFinite(Number(options.privateBeforeTtlMs)) && Number(options.privateBeforeTtlMs) >= 0
      ? Number(options.privateBeforeTtlMs)
      : DEFAULT_PRIVATE_BEFORE_TTL_MS;
  const currentHostVersion =
    typeof options.currentHostVersion === 'string' && options.currentHostVersion.trim()
      ? options.currentHostVersion.trim().toLowerCase()
      : '';

  if (roots.backupsDir && pathExistsViaStatSync(fsImpl, roots.backupsDir)) {
    let entries = [];
    try {
      entries = fsImpl.readdirSync(roots.backupsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }

    const asarBackups = [];
    const preinstallSnapshots = [];
    const otherExpired = [];

    for (const d of entries) {
      if (!d || !d.name || d.name === '.' || d.name === '..') continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(roots.backupsDir, d.name);
      const lower = d.name.toLowerCase();

      if (lower === 'snapshots' || lower === 'context-unlock' || lower === 'enhance') {
        continue;
      }

      const info = computeFileOrDirBytesSync(fsImpl, abs, 3, 2000);

      if (lower.startsWith('private-before-')) {
        const ageMs = Math.max(0, nowMs - (info.mtimeMs || nowMs));
        if (ageMs > privateBeforeTtlMs) {
          items.push({
            subcategory: 'expiredHostBackups',
            rootDir: roots.backupsDir,
            path: abs,
            name: d.name,
            bytes: info.bytes,
            fileCount: info.isDir ? Math.max(1, info.fileCount) : info.fileCount,
            mtimeMs: info.mtimeMs,
            isDir: info.isDir,
            reason: `Stale private-before backup older than ${Math.round(privateBeforeTtlMs / (24 * 60 * 60 * 1000))} days`
          });
        } else {
          addProtectedHostPath(abs);
        }
        continue;
      }

      if (lower.includes('preinstall') || lower.startsWith('snapshot-')) {
        preinstallSnapshots.push({ name: d.name, path: abs, rootDir: roots.backupsDir, ...info });
        continue;
      }
      if (lower.endsWith('.asar') || lower.includes('base.asar') || lower.includes('pre-meter')) {
        asarBackups.push({
          name: d.name,
          path: abs,
          version: extractHostVersionKeyFromName(d.name),
          ...info
        });
        continue;
      }
      if (lower.endsWith('.bak') || lower.endsWith('.tmp') || lower.endsWith('.old')) {
        otherExpired.push({ name: d.name, path: abs, rootDir: roots.backupsDir, ...info });
      }
    }

    const snapshotsDir = path.join(roots.backupsDir, 'snapshots');
    const snapshotsSt = safeLstatSync(fsImpl, snapshotsDir);
    if (snapshotsSt && snapshotsSt.isDirectory() && !snapshotsSt.isSymbolicLink()) {
      let snapEntries = [];
      try {
        snapEntries = fsImpl.readdirSync(snapshotsDir, { withFileTypes: true });
      } catch {
        snapEntries = [];
      }
      for (const d of snapEntries) {
        if (!d || !d.name || d.name === '.' || d.name === '..') continue;
        if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
        const abs = path.join(snapshotsDir, d.name);
        const lower = d.name.toLowerCase();
        if (
          lower.includes('preinstall') ||
          lower.includes('prerestore') ||
          lower.startsWith('snapshot-') ||
          lower.endsWith('.asar')
        ) {
          const info = computeFileOrDirBytesSync(fsImpl, abs, 2, 500);
          preinstallSnapshots.push({
            name: `snapshots/${d.name}`,
            path: abs,
            rootDir: roots.backupsDir,
            ...info
          });
        }
      }
    }

    const versionGroups = new Map();
    const unversionedAsars = [];
    for (const item of asarBackups) {
      if (item.version) {
        if (!versionGroups.has(item.version)) versionGroups.set(item.version, []);
        versionGroups.get(item.version).push(item);
      } else {
        unversionedAsars.push(item);
      }
    }

    const sortedVersions = Array.from(versionGroups.keys()).sort(compareSemverDesc);
    const keptVersions = new Set();
    if (currentHostVersion && versionGroups.has(currentHostVersion)) {
      keptVersions.add(currentHostVersion);
    }
    for (const v of sortedVersions) {
      if (keptVersions.size >= keepHostVersions) break;
      keptVersions.add(v);
    }

    for (const [ver, group] of versionGroups.entries()) {
      group.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
      if (keptVersions.has(ver)) {
        for (const g of group) addProtectedHostPath(g.path);
      } else {
        for (const g of group) {
          items.push({
            subcategory: 'expiredHostBackups',
            rootDir: roots.backupsDir,
            path: g.path,
            name: g.name,
            bytes: g.bytes,
            fileCount: g.fileCount,
            mtimeMs: g.mtimeMs,
            isDir: g.isDir,
            reason: `Expired host backup (version ${ver}; retained latest ${keepHostVersions} versions)`
          });
        }
      }
    }

    unversionedAsars.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    for (let i = 0; i < unversionedAsars.length; i += 1) {
      const g = unversionedAsars[i];
      if (i < keepHostVersions) {
        addProtectedHostPath(g.path);
      } else {
        items.push({
          subcategory: 'expiredHostBackups',
          rootDir: roots.backupsDir,
          path: g.path,
          name: g.name,
          bytes: g.bytes,
          fileCount: g.fileCount,
          mtimeMs: g.mtimeMs,
          isDir: g.isDir,
          reason: `Expired unversioned host backup (retained latest ${keepHostVersions})`
        });
      }
    }

    preinstallSnapshots.sort(
      (a, b) =>
        (b.mtimeMs || 0) - (a.mtimeMs || 0) ||
        String(b.name || '').localeCompare(String(a.name || ''))
    );
    for (let i = 0; i < preinstallSnapshots.length; i += 1) {
      const s = preinstallSnapshots[i];
      if (i < keepPreinstall) {
        addProtectedHostPath(s.path);
      } else {
        items.push({
          subcategory: 'expiredHostBackups',
          rootDir: s.rootDir || roots.backupsDir,
          path: s.path,
          name: s.name,
          bytes: s.bytes,
          fileCount: s.fileCount,
          mtimeMs: s.mtimeMs,
          isDir: s.isDir,
          reason: `Expired preinstall snapshot (retained latest ${keepPreinstall})`
        });
      }
    }

    for (const o of otherExpired) {
      items.push({
        subcategory: 'expiredHostBackups',
        rootDir: o.rootDir || roots.backupsDir,
        path: o.path,
        name: o.name,
        bytes: o.bytes,
        fileCount: o.fileCount,
        mtimeMs: o.mtimeMs,
        isDir: o.isDir,
        reason: 'Stale temporary/old backup artifact'
      });
    }
  }

  const enhanceDirs =
    Array.isArray(roots.enhanceDirs) && roots.enhanceDirs.length > 0
      ? roots.enhanceDirs
      : roots.enhanceDir
        ? [roots.enhanceDir]
        : [];
  for (const enhDir of enhanceDirs) {
    if (!enhDir) continue;
    const enhLstat = safeLstatSync(fsImpl, enhDir);
    let enhStat = enhLstat;
    if (enhLstat && enhLstat.isSymbolicLink()) {
      try {
        enhStat = typeof fsImpl.statSync === 'function' ? fsImpl.statSync(enhDir) : null;
      } catch {
        enhStat = null;
      }
    }
    if (!enhStat || !enhStat.isDirectory()) continue;
    try {
      const enhEntries = fsImpl.readdirSync(enhDir, { withFileTypes: true });
      for (const d of enhEntries) {
        if (!d || !d.name || d.name === '.' || d.name === '..') continue;
        if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
        const abs = path.join(enhDir, d.name);
        const lower = d.name.toLowerCase();
        if (lower.endsWith('.orig.bak')) {
          addProtectedHostPath(abs);
          continue;
        }
        if (/\.orig\.bak\.(?:tmp|old|\d+)$/i.test(lower)) {
          const info = computeFileOrDirBytesSync(fsImpl, abs, 1, 1);
          if (info.fileCount > 0) {
            items.push({
              subcategory: 'expiredHostBackups',
              rootDir: enhDir,
              path: abs,
              name: `enhance/${d.name}`,
              bytes: info.bytes,
              fileCount: info.fileCount,
              mtimeMs: info.mtimeMs,
              isDir: false,
              reason:
                'Superseded/orphaned enhance temporary backup artifact (active *.orig.bak remains protected)'
            });
          }
        }
      }
    } catch {}
  }

  return { items, protectedHostBackupPaths };
}

function scanRetentionCandidates(options = {}) {
  const fsImpl = options.fs || fs;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const gracePeriodMs =
    Number.isFinite(Number(options.gracePeriodMs)) && Number(options.gracePeriodMs) >= 0
      ? Number(options.gracePeriodMs)
      : DEFAULT_GRACE_PERIOD_MS;
  const respectGracePeriod = options.respectGracePeriod === true;
  const roots = resolveRetentionRoots(options);

  const { protectedAssets, protectedPaths } = scanProtectedCoreAssets(roots, fsImpl);
  const hostScan = scanHostBackupRetention(roots, options, fsImpl);
  for (const pp of hostScan.protectedHostBackupPaths) {
    protectedPaths.push(pp);
    const info = computeFileOrDirBytesSync(fsImpl, pp, 2, 200);
    protectedAssets.push({
      ruleId: pp.toLowerCase().endsWith('.orig.bak')
        ? 'active_enhance_orig_bak'
        : 'host_baseline_backups',
      label: path.basename(pp),
      path: pp,
      bytes: info.bytes,
      locked: true
    });
  }

  const bySubcategory = {};
  for (const sub of RETENTION_SUBCATEGORIES) {
    bySubcategory[sub] = {
      ...SUBCATEGORY_META[sub],
      items: [],
      fileCount: 0,
      bytes: 0,
      eligibleBytes: 0,
      eligibleFileCount: 0,
      blockedReason: null
    };
  }

  const pushCandidate = (sub, item) => {
    const bucket = bySubcategory[sub];
    if (!bucket) return;
    const ageMs = Math.max(0, nowMs - (item.mtimeMs || nowMs));
    const withinGrace = gracePeriodMs > 0 && ageMs < gracePeriodMs;
    const enriched = {
      ...item,
      subcategory: sub,
      ageMs,
      withinGracePeriod: withinGrace,
      eligibleForAutoGc: !withinGrace
    };
    if (respectGracePeriod && withinGrace) {
      return;
    }
    bucket.items.push(enriched);
    bucket.bytes += item.bytes;
    bucket.fileCount += item.fileCount;
    if (!withinGrace) {
      bucket.eligibleBytes += item.bytes;
      bucket.eligibleFileCount += item.fileCount;
    }
  };

  for (const agDir of roots.agDirs) {
    if (!pathExistsViaStatSync(fsImpl, agDir)) continue;
    const ledgerJsonPath = path.join(agDir, 'pricing_ledger_v1.json');
    const sqliteHealth = options.isPreview === true
      ? isSqliteLedgerHealthyForPreview(ledgerJsonPath, options)
      : isSqliteLedgerHealthyForCleanup(ledgerJsonPath, options);

    const partDir = path.join(agDir, 'account_ledgers');
    if (pathExistsViaStatSync(fsImpl, partDir)) {
      if (!sqliteHealth.ok) {
        bySubcategory.legacyAccountPartitions.blockedReason = `SQLite ledger not verified (${sqliteHealth.reason})`;
      } else {
        let entries = [];
        try {
          entries = fsImpl.readdirSync(partDir, { withFileTypes: true });
        } catch {
          entries = [];
        }
        for (const d of entries) {
          if (!d || !d.name || !d.name.toLowerCase().endsWith('.json')) continue;
          if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
          const abs = path.join(partDir, d.name);
          const info = computeFileOrDirBytesSync(fsImpl, abs, 1, 1);
          if (info.fileCount === 0) continue;
          pushCandidate('legacyAccountPartitions', {
            rootDir: partDir,
            path: abs,
            name: d.name,
            bytes: info.bytes,
            fileCount: info.fileCount,
            mtimeMs: info.mtimeMs,
            isDir: false,
            reason: 'Legacy redundant per-account JSON mirror'
          });
        }
      }
    }

    const legacyLedgerNames = ['pricing_ledger_v1.json', 'pricing_ledger_v1.bak.json'];
    for (const fn of legacyLedgerNames) {
      const abs = path.join(agDir, fn);
      const st = safeLstatSync(fsImpl, abs);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      if (!sqliteHealth.ok) {
        bySubcategory.migratedLegacyLedgerJson.blockedReason = `SQLite ledger quick_check required (${sqliteHealth.reason})`;
        continue;
      }
      pushCandidate('migratedLegacyLedgerJson', {
        rootDir: agDir,
        path: abs,
        name: fn,
        bytes: st.size,
        fileCount: 1,
        mtimeMs: st.mtimeMs || 0,
        isDir: false,
        reason: 'Migrated legacy JSON ledger superseded by verified SQLite ledger'
      });
    }

    let agEntries = [];
    try {
      agEntries = fsImpl.readdirSync(agDir, { withFileTypes: true });
    } catch {
      agEntries = [];
    }
    const deltaLogs = [];
    for (const d of agEntries) {
      if (!d || !d.name) continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(agDir, d.name);
      if (d.name.includes('.bak-pre-elv89-')) {
        const st = safeLstatSync(fsImpl, abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        pushCandidate('legacyRepairJsonBackups', {
          rootDir: agDir,
          path: abs,
          name: d.name,
          bytes: st.size,
          fileCount: 1,
          mtimeMs: st.mtimeMs || 0,
          isDir: false,
          reason: 'Legacy full-JSON attribution repair backup'
        });
      } else if (/^ledger-repair-delta-.*\.jsonl\.gz$/i.test(d.name)) {
        const st = safeLstatSync(fsImpl, abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        deltaLogs.push({ path: abs, name: d.name, bytes: st.size, mtimeMs: st.mtimeMs || 0 });
      }
    }
    deltaLogs.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    for (let i = 0; i < deltaLogs.length; i += 1) {
      const dl = deltaLogs[i];
      const expired = nowMs - (dl.mtimeMs || nowMs) > DEFAULT_REPAIR_DELTA_TTL_MS;
      if (i >= DEFAULT_REPAIR_DELTA_KEEP_COUNT || expired) {
        pushCandidate('legacyRepairJsonBackups', {
          rootDir: agDir,
          path: dl.path,
          name: dl.name,
          bytes: dl.bytes,
          fileCount: 1,
          mtimeMs: dl.mtimeMs,
          isDir: false,
          reason: expired
            ? 'Repair delta log exceeded 30-day TTL'
            : `Repair delta log beyond latest ${DEFAULT_REPAIR_DELTA_KEEP_COUNT}`
        });
      }
    }

    const cacheNames = [
      'token_history_snapshot_cache_v1.json',
      'session_storage_stats_cache_v1.json'
    ];
    const scanCacheSqlitePath = getScanCacheSqlitePath(agDir);
    if (scanCacheSqlitePath && pathExistsViaStatSync(fsImpl, scanCacheSqlitePath)) {
      cacheNames.push('transcript_scan_cache_v1.json', 'db_speed_meta_cache_v1.json');
    }
    for (const fn of cacheNames) {
      const abs = path.join(agDir, fn);
      const st = safeLstatSync(fsImpl, abs);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      pushCandidate('rebuildableCaches', {
        rootDir: agDir,
        path: abs,
        name: fn,
        bytes: st.size,
        fileCount: 1,
        mtimeMs: st.mtimeMs || 0,
        isDir: false,
        reason: 'Rebuildable derived cache (reconstructed automatically on next refresh)'
      });
    }
  }

  if (roots.stateDir && pathExistsViaStatSync(fsImpl, roots.stateDir)) {
    const stateCache = path.join(roots.stateDir, 'session_storage_stats_cache_v1.json');
    const st = safeLstatSync(fsImpl, stateCache);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      const already = bySubcategory.rebuildableCaches.items.some(
        (it) => path.resolve(it.path) === path.resolve(stateCache)
      );
      if (!already) {
        pushCandidate('rebuildableCaches', {
          rootDir: roots.stateDir,
          path: stateCache,
          name: path.basename(stateCache),
          bytes: st.size,
          fileCount: 1,
          mtimeMs: st.mtimeMs || 0,
          isDir: false,
          reason: 'Rebuildable session storage stats cache'
        });
      }
    }
  }

  for (const hItem of hostScan.items) {
    pushCandidate('expiredHostBackups', hItem);
  }

  let totalReclaimableBytes = 0;
  let totalFileCount = 0;
  for (const sub of RETENTION_SUBCATEGORIES) {
    totalReclaimableBytes += bySubcategory[sub].bytes;
    totalFileCount += bySubcategory[sub].fileCount;
  }

  return {
    ok: true,
    scannedAtMs: nowMs,
    gracePeriodDays: Math.round(gracePeriodMs / (24 * 60 * 60 * 1000)),
    roots,
    subcategories: bySubcategory,
    totalReclaimableBytes,
    totalFileCount,
    protectedCoreAssets: protectedAssets,
    protectedCoreAssetRules: PROTECTED_CORE_ASSET_RULES,
    protectedPaths
  };
}

function resolveSelectedSubcategories(rawSubcategories) {
  if (!rawSubcategories || (Array.isArray(rawSubcategories) && rawSubcategories.length === 0)) {
    return RETENTION_SUBCATEGORIES.slice();
  }
  const list = Array.isArray(rawSubcategories) ? rawSubcategories : [rawSubcategories];
  const valid = [];
  for (const raw of list) {
    const s = String(raw || '').trim();
    if (RETENTION_SUBCATEGORY_SET.has(s) && !valid.includes(s)) valid.push(s);
  }
  return valid;
}

function previewRetentionCleanup(req = {}, options = {}) {
  const guard = options.safeDeleteGuard || defaultSafeDeleteGuard;
  const selectedSubs = resolveSelectedSubcategories(req.subcategories || req.categories);
  if (selectedSubs.length === 0) {
    return {
      ok: false,
      code: 'INVALID_SUBCATEGORIES',
      error: 'No valid plugin stats/backup subcategories selected.'
    };
  }

  const scan = scanRetentionCandidates({ ...options, ...req, isPreview: true });
  const chosenItems = [];
  const affectedArtifacts = [];
  const subcategoryBreakdown = [];

  for (const sub of selectedSubs) {
    const bucket = scan.subcategories[sub];
    if (!bucket) continue;
    subcategoryBreakdown.push({
      id: sub,
      safetyLevel: bucket.safetyLevel,
      reversible: bucket.reversible,
      impactSummary: bucket.impactSummary,
      fileCount: bucket.fileCount,
      bytes: bucket.bytes,
      blockedReason: bucket.blockedReason || null
    });
    for (const item of bucket.items) {
      assertNotProtectedCoreAsset(item.path, {
        protectedPaths: scan.protectedPaths,
        backupsDir: scan.roots.backupsDir
      });
      chosenItems.push(item);
      affectedArtifacts.push({
        id: item.path,
        name: item.name,
        subcategory: sub,
        bytes: item.bytes,
        fileCount: item.fileCount,
        reason: item.reason
      });
    }
  }

  const totalBytes = chosenItems.reduce((sum, it) => sum + (it.bytes || 0), 0);
  const totalFiles = chosenItems.reduce((sum, it) => sum + (it.fileCount || 0), 0);
  const fingerprint = computeImpactFingerprint({
    category: 'pluginStatsAndBackups',
    mode: selectedSubs.join(','),
    itemCount: totalFiles,
    reclaimableBytes: totalBytes,
    scopeIds: selectedSubs,
    targets: chosenItems.map((it) => ({ id: it.path, bytes: it.bytes, subkind: it.subcategory }))
  });

  return guard.issuePreviewToken(
    {
      category: 'pluginStatsAndBackups',
      mode: selectedSubs.join(','),
      fingerprint,
      itemCount: totalFiles,
      reclaimableBytes: totalBytes,
      scopeIds: selectedSubs,
      affectedSessions: [],
      affectedArtifacts,
      cascadeEffects: [],
      untouchedGuarantees: [
        'pricing_ledger_v1.sqlite (+ -wal/-shm)',
        'credentials_v1.vault & accounts_state_v1.json',
        'Current & previous host base.asar / pre-meter backups & active enhance/*.orig.bak',
        'All session conversations, brain artifacts, composer drafts, bookmarks, and statuses'
      ],
      reversible: selectedSubs.every((s) => s === 'rebuildableCaches'),
      undoWindowHint: selectedSubs.every((s) => s === 'rebuildableCaches')
        ? 'Derived caches rebuild automatically on next refresh.'
        : 'Redundant mirrors/backups are permanently removed while primary SQLite ledger and core backups remain locked.',
      extra: {
        subcategories: selectedSubs,
        subcategoryBreakdown,
        protectedCoreAssets: scan.protectedCoreAssets,
        dryRun: true
      }
    },
    options
  );
}

async function safeLstatAsync(fsImpl, p) {
  try {
    if (fsImpl && fsImpl.promises && typeof fsImpl.promises.lstat === 'function') {
      return await fsImpl.promises.lstat(p);
    }
    return safeLstatSync(fsImpl, p);
  } catch {
    return null;
  }
}

async function pathExistsViaStatAsync(fsImpl, p) {
  return Boolean(await safeLstatAsync(fsImpl, p));
}

async function computeFileOrDirBytesAsync(fsImpl, targetPath, maxDepth = 4, maxEntries = 2000) {
  const st = await safeLstatAsync(fsImpl, targetPath);
  if (!st || st.isSymbolicLink()) return { bytes: 0, fileCount: 0, mtimeMs: 0, isDir: false };
  if (st.isFile()) {
    return { bytes: st.size, fileCount: 1, mtimeMs: st.mtimeMs || 0, isDir: false };
  }
  if (!st.isDirectory()) return { bytes: 0, fileCount: 0, mtimeMs: 0, isDir: false };
  const fspReaddir = fsImpl && fsImpl.promises && typeof fsImpl.promises.readdir === 'function'
    ? fsImpl.promises.readdir.bind(fsImpl.promises)
    : null;
  let bytes = 0;
  let fileCount = 0;
  let maxMtime = st.mtimeMs || 0;
  let visited = 0;
  const stack = [{ dir: targetPath, depth: 0 }];
  while (stack.length > 0 && visited < maxEntries) {
    const { dir, depth } = stack.pop();
    let entries;
    try {
      entries = fspReaddir
        ? await fspReaddir(dir, { withFileTypes: true })
        : fsImpl.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of entries) {
      if (visited >= maxEntries) break;
      visited += 1;
      if (!d || !d.name || d.name === '.' || d.name === '..') continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(dir, d.name);
      const cst = await safeLstatAsync(fsImpl, abs);
      if (!cst || cst.isSymbolicLink()) continue;
      if (cst.mtimeMs > maxMtime) maxMtime = cst.mtimeMs;
      if (cst.isFile()) {
        bytes += cst.size;
        fileCount += 1;
      } else if (cst.isDirectory() && depth < maxDepth) {
        stack.push({ dir: abs, depth: depth + 1 });
      }
      if ((visited & 63) === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
  }
  return { bytes, fileCount, mtimeMs: maxMtime, isDir: true };
}

async function scanRetentionCandidatesAsync(options = {}) {
  const fsImpl = options.fs || fs;
  if (fsImpl !== fs && !(fsImpl && fsImpl.promises && typeof fsImpl.promises.readdir === 'function')) {
    await new Promise((resolve) => setImmediate(resolve));
    return scanRetentionCandidates(options);
  }
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const gracePeriodMs =
    Number.isFinite(Number(options.gracePeriodMs)) && Number(options.gracePeriodMs) >= 0
      ? Number(options.gracePeriodMs)
      : DEFAULT_GRACE_PERIOD_MS;
  const respectGracePeriod = options.respectGracePeriod === true;
  const roots = resolveRetentionRoots(options);

  await new Promise((resolve) => setImmediate(resolve));
  const { protectedAssets, protectedPaths } = scanProtectedCoreAssets(roots, fsImpl);
  await new Promise((resolve) => setImmediate(resolve));
  const hostScan = scanHostBackupRetention(roots, options, fsImpl);
  for (const pp of hostScan.protectedHostBackupPaths) {
    protectedPaths.push(pp);
    const info = await computeFileOrDirBytesAsync(fsImpl, pp, 2, 200);
    protectedAssets.push({
      ruleId: pp.toLowerCase().endsWith('.orig.bak')
        ? 'active_enhance_orig_bak'
        : 'host_baseline_backups',
      label: path.basename(pp),
      path: pp,
      bytes: info.bytes,
      locked: true
    });
  }

  const bySubcategory = {};
  for (const sub of RETENTION_SUBCATEGORIES) {
    bySubcategory[sub] = {
      ...SUBCATEGORY_META[sub],
      items: [],
      fileCount: 0,
      bytes: 0,
      eligibleBytes: 0,
      eligibleFileCount: 0,
      blockedReason: null
    };
  }

  const pushCandidate = (sub, item) => {
    const bucket = bySubcategory[sub];
    if (!bucket) return;
    const ageMs = Math.max(0, nowMs - (item.mtimeMs || nowMs));
    const withinGrace = gracePeriodMs > 0 && ageMs < gracePeriodMs;
    const enriched = {
      ...item,
      subcategory: sub,
      ageMs,
      withinGracePeriod: withinGrace,
      eligibleForAutoGc: !withinGrace
    };
    if (respectGracePeriod && withinGrace) return;
    bucket.items.push(enriched);
    bucket.bytes += item.bytes;
    bucket.fileCount += item.fileCount;
    if (!withinGrace) {
      bucket.eligibleBytes += item.bytes;
      bucket.eligibleFileCount += item.fileCount;
    }
  };

  for (const agDir of roots.agDirs) {
    if (!(await pathExistsViaStatAsync(fsImpl, agDir))) continue;
    const ledgerJsonPath = path.join(agDir, 'pricing_ledger_v1.json');
    const sqliteHealth = options.isPreview === true
      ? isSqliteLedgerHealthyForPreview(ledgerJsonPath, options)
      : isSqliteLedgerHealthyForCleanup(ledgerJsonPath, options);

    const partDir = path.join(agDir, 'account_ledgers');
    if (await pathExistsViaStatAsync(fsImpl, partDir)) {
      if (!sqliteHealth.ok) {
        bySubcategory.legacyAccountPartitions.blockedReason = `SQLite ledger not verified (${sqliteHealth.reason})`;
      } else {
        let entries = [];
        try {
          entries = await fsImpl.promises.readdir(partDir, { withFileTypes: true });
        } catch {
          entries = [];
        }
        for (const d of entries) {
          if (!d || !d.name || !d.name.toLowerCase().endsWith('.json')) continue;
          if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
          const abs = path.join(partDir, d.name);
          const info = await computeFileOrDirBytesAsync(fsImpl, abs, 1, 1);
          if (info.fileCount === 0) continue;
          pushCandidate('legacyAccountPartitions', {
            rootDir: partDir,
            path: abs,
            name: d.name,
            bytes: info.bytes,
            fileCount: info.fileCount,
            mtimeMs: info.mtimeMs,
            isDir: false,
            reason: 'Legacy redundant per-account JSON mirror'
          });
        }
      }
    }

    const legacyLedgerNames = ['pricing_ledger_v1.json', 'pricing_ledger_v1.bak.json'];
    for (const fn of legacyLedgerNames) {
      const abs = path.join(agDir, fn);
      const st = await safeLstatAsync(fsImpl, abs);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      if (!sqliteHealth.ok) {
        bySubcategory.migratedLegacyLedgerJson.blockedReason = `SQLite ledger quick_check required (${sqliteHealth.reason})`;
        continue;
      }
      pushCandidate('migratedLegacyLedgerJson', {
        rootDir: agDir,
        path: abs,
        name: fn,
        bytes: st.size,
        fileCount: 1,
        mtimeMs: st.mtimeMs || 0,
        isDir: false,
        reason: 'Migrated legacy JSON ledger superseded by verified SQLite ledger'
      });
    }

    let agEntries = [];
    try {
      agEntries = await fsImpl.promises.readdir(agDir, { withFileTypes: true });
    } catch {
      agEntries = [];
    }
    const deltaLogs = [];
    for (const d of agEntries) {
      if (!d || !d.name) continue;
      if (typeof d.isSymbolicLink === 'function' && d.isSymbolicLink()) continue;
      const abs = path.join(agDir, d.name);
      if (d.name.includes('.bak-pre-elv89-')) {
        const st = await safeLstatAsync(fsImpl, abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        pushCandidate('legacyRepairJsonBackups', {
          rootDir: agDir,
          path: abs,
          name: d.name,
          bytes: st.size,
          fileCount: 1,
          mtimeMs: st.mtimeMs || 0,
          isDir: false,
          reason: 'Legacy full-JSON attribution repair backup'
        });
      } else if (/^ledger-repair-delta-.*\.jsonl\.gz$/i.test(d.name)) {
        const st = await safeLstatAsync(fsImpl, abs);
        if (!st || !st.isFile() || st.isSymbolicLink()) continue;
        deltaLogs.push({ path: abs, name: d.name, bytes: st.size, mtimeMs: st.mtimeMs || 0 });
      }
    }
    deltaLogs.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
    for (let i = 0; i < deltaLogs.length; i += 1) {
      const dl = deltaLogs[i];
      const expired = nowMs - (dl.mtimeMs || nowMs) > DEFAULT_REPAIR_DELTA_TTL_MS;
      if (i >= DEFAULT_REPAIR_DELTA_KEEP_COUNT || expired) {
        pushCandidate('legacyRepairJsonBackups', {
          rootDir: agDir,
          path: dl.path,
          name: dl.name,
          bytes: dl.bytes,
          fileCount: 1,
          mtimeMs: dl.mtimeMs,
          isDir: false,
          reason: expired
            ? 'Repair delta log exceeded 30-day TTL'
            : `Repair delta log beyond latest ${DEFAULT_REPAIR_DELTA_KEEP_COUNT}`
        });
      }
    }

    const cacheNames = [
      'token_history_snapshot_cache_v1.json',
      'session_storage_stats_cache_v1.json'
    ];
    const scanCacheSqlitePath = getScanCacheSqlitePath(agDir);
    if (scanCacheSqlitePath && (await pathExistsViaStatAsync(fsImpl, scanCacheSqlitePath))) {
      cacheNames.push('transcript_scan_cache_v1.json', 'db_speed_meta_cache_v1.json');
    }
    for (const fn of cacheNames) {
      const abs = path.join(agDir, fn);
      const st = await safeLstatAsync(fsImpl, abs);
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      pushCandidate('rebuildableCaches', {
        rootDir: agDir,
        path: abs,
        name: fn,
        bytes: st.size,
        fileCount: 1,
        mtimeMs: st.mtimeMs || 0,
        isDir: false,
        reason: 'Rebuildable derived cache (reconstructed automatically on next refresh)'
      });
    }
    await new Promise((resolve) => setImmediate(resolve));
  }

  if (roots.stateDir && (await pathExistsViaStatAsync(fsImpl, roots.stateDir))) {
    const stateCache = path.join(roots.stateDir, 'session_storage_stats_cache_v1.json');
    const st = await safeLstatAsync(fsImpl, stateCache);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      const already = bySubcategory.rebuildableCaches.items.some(
        (it) => path.resolve(it.path) === path.resolve(stateCache)
      );
      if (!already) {
        pushCandidate('rebuildableCaches', {
          rootDir: roots.stateDir,
          path: stateCache,
          name: path.basename(stateCache),
          bytes: st.size,
          fileCount: 1,
          mtimeMs: st.mtimeMs || 0,
          isDir: false,
          reason: 'Rebuildable session storage stats cache'
        });
      }
    }
  }

  for (const hItem of hostScan.items) {
    pushCandidate('expiredHostBackups', hItem);
  }

  let totalReclaimableBytes = 0;
  let totalFileCount = 0;
  for (const sub of RETENTION_SUBCATEGORIES) {
    totalReclaimableBytes += bySubcategory[sub].bytes;
    totalFileCount += bySubcategory[sub].fileCount;
  }

  return {
    ok: true,
    scannedAtMs: nowMs,
    gracePeriodDays: Math.round(gracePeriodMs / (24 * 60 * 60 * 1000)),
    roots,
    subcategories: bySubcategory,
    totalReclaimableBytes,
    totalFileCount,
    protectedCoreAssets: protectedAssets,
    protectedCoreAssetRules: PROTECTED_CORE_ASSET_RULES,
    protectedPaths
  };
}

async function previewRetentionCleanupAsync(req = {}, options = {}) {
  const guard = options.safeDeleteGuard || defaultSafeDeleteGuard;
  const selectedSubs = resolveSelectedSubcategories(req.subcategories || req.categories);
  if (selectedSubs.length === 0) {
    return {
      ok: false,
      code: 'INVALID_SUBCATEGORIES',
      error: 'No valid plugin stats/backup subcategories selected.'
    };
  }

  const scan = await scanRetentionCandidatesAsync({ ...options, ...req, isPreview: true });
  const chosenItems = [];
  const affectedArtifacts = [];
  const subcategoryBreakdown = [];

  for (const sub of selectedSubs) {
    const bucket = scan.subcategories[sub];
    if (!bucket) continue;
    subcategoryBreakdown.push({
      id: sub,
      safetyLevel: bucket.safetyLevel,
      reversible: bucket.reversible,
      impactSummary: bucket.impactSummary,
      fileCount: bucket.fileCount,
      bytes: bucket.bytes,
      blockedReason: bucket.blockedReason || null
    });
    for (const item of bucket.items) {
      assertNotProtectedCoreAsset(item.path, {
        protectedPaths: scan.protectedPaths,
        backupsDir: scan.roots.backupsDir
      });
      chosenItems.push(item);
      affectedArtifacts.push({
        id: item.path,
        name: item.name,
        path: item.path,
        bytes: item.bytes,
        fileCount: item.fileCount,
        subcategory: sub,
        mtimeMs: item.mtimeMs,
        withinGracePeriod: item.withinGracePeriod,
        reason: item.reason
      });
    }
  }

  const totalBytes = chosenItems.reduce((sum, it) => sum + (it.bytes || 0), 0);
  const totalFiles = chosenItems.reduce((sum, it) => sum + (it.fileCount || 0), 0);
  const fingerprint = computeImpactFingerprint({
    category: 'pluginStatsAndBackups',
    mode: selectedSubs.join(','),
    itemCount: totalFiles,
    reclaimableBytes: totalBytes,
    scopeIds: selectedSubs,
    targets: chosenItems.map((it) => ({ id: it.path, bytes: it.bytes, subkind: it.subcategory }))
  });

  return guard.issuePreviewToken(
    {
      category: 'pluginStatsAndBackups',
      mode: selectedSubs.join(','),
      fingerprint,
      itemCount: totalFiles,
      reclaimableBytes: totalBytes,
      scopeIds: selectedSubs,
      affectedSessions: [],
      affectedArtifacts,
      cascadeEffects: [],
      untouchedGuarantees: [
        'pricing_ledger_v1.sqlite (+ -wal/-shm)',
        'credentials_v1.vault & accounts_state_v1.json',
        'Current & previous host base.asar / pre-meter backups & active enhance/*.orig.bak',
        'All session conversations, brain artifacts, composer drafts, bookmarks, and statuses'
      ],
      reversible: selectedSubs.every((s) => s === 'rebuildableCaches'),
      undoWindowHint: selectedSubs.every((s) => s === 'rebuildableCaches')
        ? 'Derived caches rebuild automatically on next refresh.'
        : 'Redundant mirrors/backups are permanently removed while primary SQLite ledger and core backups remain locked.',
      extra: {
        subcategories: selectedSubs,
        subcategoryBreakdown,
        protectedCoreAssets: scan.protectedCoreAssets,
        dryRun: true
      }
    },
    options
  );
}

function executeRetentionCleanup(req = {}, options = {}) {
  const fsImpl = options.fs || fs;
  const guard = options.safeDeleteGuard || defaultSafeDeleteGuard;
  const selectedSubs = resolveSelectedSubcategories(req.subcategories || req.categories);
  if (selectedSubs.length === 0) {
    return { ok: false, code: 'INVALID_SUBCATEGORIES', error: 'No valid subcategories selected.' };
  }

  if (req.dryRun === true) {
    return previewRetentionCleanup(req, options);
  }

  const roots = resolveRetentionRoots({ ...options, ...req });
  const lockBaseDir = roots.stateDir || roots.agDirs[0] || '';
  const lockTarget = lockBaseDir ? path.join(lockBaseDir, 'storage_retention.lock') : '';

  const runUnderLock = () => {
    const scan = scanRetentionCandidates({ ...options, ...req });

    if (Array.isArray(req.explicitTargetPaths) && req.explicitTargetPaths.length > 0) {
      for (const p of req.explicitTargetPaths) {
        assertNotProtectedCoreAsset(p, {
          protectedPaths: scan.protectedPaths,
          backupsDir: scan.roots.backupsDir
        });
      }
    }

    const chosenItems = [];
    for (const sub of selectedSubs) {
      const bucket = scan.subcategories[sub];
      if (!bucket) continue;
      for (const item of bucket.items) {
        chosenItems.push(item);
      }
    }

    const totalBytes = chosenItems.reduce((sum, it) => sum + (it.bytes || 0), 0);
    const totalFiles = chosenItems.reduce((sum, it) => sum + (it.fileCount || 0), 0);
    const actualFingerprint = computeImpactFingerprint({
      category: 'pluginStatsAndBackups',
      mode: selectedSubs.join(','),
      itemCount: totalFiles,
      reclaimableBytes: totalBytes,
      scopeIds: selectedSubs,
      targets: chosenItems.map((it) => ({ id: it.path, bytes: it.bytes, subkind: it.subcategory }))
    });

    const bypassTokenForCliConfirm = Boolean(req.cliConfirmed === true && !req.confirmToken);
    if (!bypassTokenForCliConfirm) {
      if (req.confirmed !== true) {
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          error:
            'Explicit user confirmation and preview token are required before deleting plugin stats/backups.'
        };
      }
      const tokenRes = guard.verifyAndConsumeToken({
        confirmToken: req.confirmToken,
        expectedFingerprint: req.expectedFingerprint,
        actualFingerprint,
        category: 'pluginStatsAndBackups',
        expectedActiveSessionId: req.expectedActiveSessionId,
        currentActiveSessionId: req.currentActiveSessionId,
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {})
      });
      if (!tokenRes.ok) {
        return tokenRes;
      }
    }

    const deleted = [];
    const skipped = [];
    let reclaimedBytes = 0;

    for (const item of chosenItems) {
      assertSafeWriteTarget(item.path, options);
      assertNotProtectedCoreAsset(item.path, {
        protectedPaths: scan.protectedPaths,
        backupsDir: scan.roots.backupsDir
      });

      const chainCheck = verifyPathChainNoSymlinkSync(item.rootDir, item.path, {
        fs: fsImpl,
        requireRootExist: true
      });
      if (!chainCheck.ok) {
        skipped.push({
          path: item.path,
          code: chainCheck.code || ERR_SYMLINK_BLOCKED,
          error: chainCheck.error
        });
        continue;
      }

      try {
        if (item.isDir) {
          fsImpl.rmSync(item.path, { recursive: true, force: false });
        } else {
          fsImpl.unlinkSync(item.path);
        }
        deleted.push({
          path: item.path,
          name: item.name,
          subcategory: item.subcategory,
          bytes: item.bytes,
          fileCount: item.fileCount
        });
        reclaimedBytes += item.bytes;
      } catch (err) {
        if (
          err &&
          (err.code === ERR_PROTECTED_ASSET_BLOCKED || err.code === ERR_TEST_PROD_LEAK_BLOCKED)
        ) {
          throw err;
        }
        skipped.push({
          path: item.path,
          code: err?.code || 'DELETE_FAILED',
          error: err?.message || 'delete failed'
        });
      }
    }

    let sqliteMaintenance = null;
    if (req.runSqliteMaintenance !== false) {
      for (const agDir of scan.roots.agDirs) {
        const lp = path.join(agDir, 'pricing_ledger_v1.json');
        if (pathExistsViaStatSync(fsImpl, getPricingLedgerSqlitePath(lp))) {
          try {
            sqliteMaintenance = runSqliteMaintenanceSync(lp, options);
          } catch {}
        }
        const scanSql = getScanCacheSqlitePath(agDir);
        if (scanSql && pathExistsViaStatSync(fsImpl, scanSql)) {
          try {
            checkpointSqliteWalIfIdleSync(scanSql, {
              minBytes: 0,
              truncate: true,
              force: true,
              busyTimeoutMs: 200
            });
          } catch {}
        }
      }
    }

    return {
      ok: true,
      category: 'pluginStatsAndBackups',
      subcategories: selectedSubs,
      deletedCount: deleted.reduce((s, d) => s + (d.fileCount || 1), 0),
      deletedEntries: deleted.length,
      reclaimedBytes,
      deleted,
      skipped,
      protectedCoreAssets: scan.protectedCoreAssets,
      ...(sqliteMaintenance ? { sqliteMaintenance } : {})
    };
  };

  if (lockTarget && fsImpl === fs && typeof withFileLockSync === 'function') {
    assertSafeWriteTarget(lockTarget, options);
    return withFileLockSync(lockTarget, runUnderLock, options.lockOptions);
  }
  return runUnderLock();
}

async function verifyPathChainNoSymlinkAsync(rootDir, targetPath, fsImpl) {
  const fsp = fsImpl && fsImpl.promises ? fsImpl.promises : null;
  if (!fsp || typeof fsp.lstat !== 'function') {
    return verifyPathChainNoSymlinkSync(rootDir, targetPath, {
      fs: fsImpl,
      requireRootExist: true
    });
  }
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(targetPath);
  try {
    const rootLst = await fsp.lstat(absRoot);
    if (rootLst.isSymbolicLink()) {
      return { ok: false, code: ERR_SYMLINK_BLOCKED, error: `Root is symlink: ${absRoot}` };
    }
  } catch (err) {
    return { ok: false, code: err?.code || ERR_SYMLINK_BLOCKED, error: err?.message || 'root_stat_failed' };
  }
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, code: ERR_SYMLINK_BLOCKED, error: `Path outside root: ${absTarget}` };
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = absRoot;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    try {
      const lst = await fsp.lstat(cur);
      if (lst.isSymbolicLink()) {
        return { ok: false, code: ERR_SYMLINK_BLOCKED, error: `Symlink detected in path chain: ${cur}` };
      }
    } catch (err) {
      if (err && err.code === 'ENOENT') break;
      return { ok: false, code: err?.code || ERR_SYMLINK_BLOCKED, error: err?.message || 'chain_lstat_failed' };
    }
  }
  return { ok: true };
}

async function executeRetentionCleanupAsync(req = {}, options = {}) {
  const fsImpl = options.fs || fs;
  const fsp = fsImpl.promises || fs.promises;
  const guard = options.safeDeleteGuard || defaultSafeDeleteGuard;
  const selectedSubs = resolveSelectedSubcategories(req.subcategories || req.categories);
  if (selectedSubs.length === 0) {
    return { ok: false, code: 'INVALID_SUBCATEGORIES', error: 'No valid subcategories selected.' };
  }
  if (req.dryRun === true) {
    return previewRetentionCleanupAsync(req, options);
  }
  const roots = resolveRetentionRoots({ ...options, ...req });
  const lockBaseDir = roots.stateDir || roots.agDirs[0] || '';
  const lockTarget = lockBaseDir ? path.join(lockBaseDir, 'storage_retention.lock') : '';

  const runUnderLockAsync = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const scan = scanRetentionCandidates({ ...options, ...req });
    if (Array.isArray(req.explicitTargetPaths) && req.explicitTargetPaths.length > 0) {
      for (const p of req.explicitTargetPaths) {
        assertNotProtectedCoreAsset(p, {
          protectedPaths: scan.protectedPaths,
          backupsDir: scan.roots.backupsDir
        });
      }
    }
    const chosenItems = [];
    for (const sub of selectedSubs) {
      const bucket = scan.subcategories[sub];
      if (!bucket) continue;
      for (const item of bucket.items) chosenItems.push(item);
    }
    const totalBytes = chosenItems.reduce((sum, it) => sum + (it.bytes || 0), 0);
    const totalFiles = chosenItems.reduce((sum, it) => sum + (it.fileCount || 0), 0);
    const actualFingerprint = computeImpactFingerprint({
      category: 'pluginStatsAndBackups',
      mode: selectedSubs.join(','),
      itemCount: totalFiles,
      reclaimableBytes: totalBytes,
      scopeIds: selectedSubs,
      targets: chosenItems.map((it) => ({ id: it.path, bytes: it.bytes, subkind: it.subcategory }))
    });
    const bypassTokenForCliConfirm = Boolean(req.cliConfirmed === true && !req.confirmToken);
    if (!bypassTokenForCliConfirm) {
      if (req.confirmed !== true) {
        return {
          ok: false,
          code: 'CONFIRMATION_REQUIRED',
          error: 'Explicit user confirmation and preview token are required before deleting plugin stats/backups.'
        };
      }
      const tokenRes = guard.verifyAndConsumeToken({
        confirmToken: req.confirmToken,
        expectedFingerprint: req.expectedFingerprint,
        actualFingerprint,
        category: 'pluginStatsAndBackups',
        expectedActiveSessionId: req.expectedActiveSessionId,
        currentActiveSessionId: req.currentActiveSessionId,
        ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {})
      });
      if (!tokenRes.ok) return tokenRes;
    }

    const deleted = [];
    const skipped = [];
    let reclaimedBytes = 0;
    for (let i = 0; i < chosenItems.length; i += 1) {
      const item = chosenItems[i];
      if (i > 0 && i % 16 === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      assertSafeWriteTarget(item.path, options);
      assertNotProtectedCoreAsset(item.path, {
        protectedPaths: scan.protectedPaths,
        backupsDir: scan.roots.backupsDir
      });
      const chainCheck = await verifyPathChainNoSymlinkAsync(item.rootDir, item.path, fsImpl);
      if (!chainCheck.ok) {
        skipped.push({
          path: item.path,
          code: chainCheck.code || ERR_SYMLINK_BLOCKED,
          error: chainCheck.error
        });
        continue;
      }
      try {
        if (item.isDir) {
          if (fsp && typeof fsp.rm === 'function') {
            await fsp.rm(item.path, { recursive: true, force: false });
          } else {
            fsImpl.rmSync(item.path, { recursive: true, force: false });
          }
        } else if (fsp && typeof fsp.unlink === 'function') {
          await fsp.unlink(item.path);
        } else {
          fsImpl.unlinkSync(item.path);
        }
        deleted.push({
          path: item.path,
          name: item.name,
          subcategory: item.subcategory,
          bytes: item.bytes,
          fileCount: item.fileCount
        });
        reclaimedBytes += item.bytes;
      } catch (err) {
        if (err && (err.code === ERR_PROTECTED_ASSET_BLOCKED || err.code === ERR_TEST_PROD_LEAK_BLOCKED)) {
          throw err;
        }
        skipped.push({
          path: item.path,
          code: err?.code || 'DELETE_FAILED',
          error: err?.message || 'delete failed'
        });
      }
    }

    let sqliteMaintenance = null;
    if (req.runSqliteMaintenance !== false) {
      await new Promise((resolve) => setImmediate(resolve));
      for (const agDir of scan.roots.agDirs) {
        const lp = path.join(agDir, 'pricing_ledger_v1.json');
        if (pathExistsViaStatSync(fsImpl, getPricingLedgerSqlitePath(lp))) {
          try {
            sqliteMaintenance = runSqliteMaintenanceSync(lp, options);
          } catch {}
        }
        const scanSql = getScanCacheSqlitePath(agDir);
        if (scanSql && pathExistsViaStatSync(fsImpl, scanSql)) {
          try {
            checkpointSqliteWalIfIdleSync(scanSql, {
              minBytes: 0,
              truncate: true,
              force: true,
              busyTimeoutMs: 200
            });
          } catch {}
        }
      }
    }
    return {
      ok: true,
      category: 'pluginStatsAndBackups',
      subcategories: selectedSubs,
      deletedCount: deleted.reduce((s, d) => s + (d.fileCount || 1), 0),
      deletedEntries: deleted.length,
      reclaimedBytes,
      deleted,
      skipped,
      protectedCoreAssets: scan.protectedCoreAssets,
      ...(sqliteMaintenance ? { sqliteMaintenance } : {})
    };
  };

  if (lockTarget && fsImpl === fs && typeof withFileLockAsync === 'function') {
    assertSafeWriteTarget(lockTarget, options);
    return await withFileLockAsync(lockTarget, runUnderLockAsync, options.lockOptions);
  }
  return await runUnderLockAsync();
}

module.exports = {
  DEFAULT_GRACE_PERIOD_DAYS,
  DEFAULT_GRACE_PERIOD_MS,
  DEFAULT_REPAIR_DELTA_KEEP_COUNT,
  DEFAULT_REPAIR_DELTA_TTL_MS,
  DEFAULT_HOST_VERSION_KEEP_COUNT,
  DEFAULT_PREINSTALL_KEEP_COUNT,
  DEFAULT_PRIVATE_BEFORE_TTL_DAYS,
  DEFAULT_PRIVATE_BEFORE_TTL_MS,
  RETENTION_SUBCATEGORIES,
  SUBCATEGORY_META,
  ERR_PROTECTED_ASSET_BLOCKED,
  ERR_IMPACT_DRIFT_ABORTED,
  isSqliteLedgerHealthyForCleanup,
  isSqliteLedgerHealthyForPreview,
  resolveRetentionRoots,
  scanRetentionCandidates,
  scanRetentionCandidatesAsync,
  previewRetentionCleanup,
  previewRetentionCleanupAsync,
  executeRetentionCleanup,
  executeRetentionCleanupAsync
};
