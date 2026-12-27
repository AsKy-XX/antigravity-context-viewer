'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { builtinAsar } = require('../lib/asar-engine');
const {
  install,
  pruneUnreferencedBackupSnapshots,
  findReusableBackupSnapshotBySha,
  DEFAULT_MAX_UNREFERENCED_SNAPSHOTS
} = require('../lib/install');
const hostRecovery = require('../lib/host-recovery');
const hostGuard = require('../lib/host-guard');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function makeSandboxDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acv-snap-guard-${prefix}-`));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  return dir;
}

async function createHostAsarFixture(destPath, options = {}) {
  const version = options.version || '2.43.1';
  const marker = options.marker || 'clean-build-1';
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-snap-src-'));
  try {
    fs.mkdirSync(path.join(staging, 'dist'), { recursive: true });
    fs.writeFileSync(
      path.join(staging, 'package.json'),
      JSON.stringify({ name: 'antigravity', version }, null, 2),
      'utf8'
    );
    const utilsSrc = [
      '"use strict";',
      `const HOST_BUILD_MARKER = ${JSON.stringify(marker)};`,
      'function setupNodeWrapper(env) {',
      '  return env || HOST_BUILD_MARKER;',
      '}',
      'function createWindow(url, storageManager, options) {',
      '  const win = { loadURL: async () => url, storageManager, options };',
      '  void win.loadURL(url);',
      '  return win;',
      '}'
    ].join('\n');
    fs.writeFileSync(path.join(staging, 'dist', 'utils.js'), utilsSrc, 'utf8');
    fs.writeFileSync(
      path.join(staging, 'dist', 'preload.js'),
      'const electron_1 = require("electron");\n',
      'utf8'
    );
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    await builtinAsar.createPackageWithOptions(staging, destPath, {});
    return sha256File(destPath);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function inspectSnapshotsDir(stateDir) {
  const snapshotDir = path.join(stateDir, 'backups', 'snapshots');
  if (!fs.existsSync(snapshotDir)) {
    return { files: [], totalBytes: 0, byHash: {} };
  }
  const names = fs.readdirSync(snapshotDir).filter((n) => n.toLowerCase().endsWith('.asar'));
  const files = [];
  const byHash = {};
  let totalBytes = 0;
  for (const name of names) {
    const fullPath = path.join(snapshotDir, name);
    const st = fs.statSync(fullPath);
    if (!st.isFile()) continue;
    const digest = sha256File(fullPath);
    totalBytes += st.size;
    files.push({ name, fullPath, size: st.size, sha256: digest });
    if (!Object.hasOwn(byHash, digest)) {
      byHash[digest] = [];
    }
    byHash[digest].push(fullPath);
  }
  return { files, totalBytes, byHash };
}

test('Case 1A: 5 consecutive locked installs (EBUSY/EPERM preflight and hostRunning) produce 0 snapshot writes and 0 byte growth', async (t) => {
  const root = makeSandboxDir(t, 'locked-preflight');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const targetAsar = path.join(root, 'antigravity-test', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  await createHostAsarFixture(targetAsar, { version: '2.43.1', marker: 'locked-fixture' });

  let snapshotCopyAttempts = 0;
  const lockCodes = ['EBUSY', 'EPERM', 'EBUSY', 'EPERM'];
  for (let i = 0; i < 4; i += 1) {
    const lockCode = lockCodes[i];
    const lockedOpenFs = new Proxy(fs, {
      get(target, prop) {
        if (prop === 'openSync') {
          return (p, flags, ...rest) => {
            if (path.resolve(String(p)) === path.resolve(targetAsar) && flags === 'r+') {
              const err = new Error(`${lockCode}: file locked by running host`);
              err.code = lockCode;
              throw err;
            }
            return target.openSync(p, flags, ...rest);
          };
        }
        if (prop === 'copyFileSync') {
          return (src, dest, ...rest) => {
            if (String(dest).includes('snapshots')) {
              snapshotCopyAttempts += 1;
            }
            return target.copyFileSync(src, dest, ...rest);
          };
        }
        const val = target[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    await assert.rejects(
      () =>
        install({
          path: targetAsar,
          stateDir,
          homeDir,
          noHotInject: true,
          skipGuardRefresh: true,
          skipPluginRegistration: true,
          skipMacResign: true,
          silent: true,
          _rawFs: lockedOpenFs
        }),
      (err) => {
        assert.equal(err.asarLocked, true);
        assert.equal(err.code, lockCode);
        assert.equal(err.waitingReason, 'waiting_for_host_unlock');
        return true;
      }
    );
  }

  await assert.rejects(
    () =>
      install({
        path: targetAsar,
        stateDir,
        homeDir,
        noHotInject: true,
        skipGuardRefresh: true,
        skipPluginRegistration: true,
        skipMacResign: true,
        silent: true,
        _isHostRunning: async () => true
      }),
    (err) => {
      assert.equal(err.asarLocked, true);
      assert.equal(err.waitingReason, 'waiting_for_host_unlock');
      return true;
    }
  );

  const recLocked = await hostRecovery.recoverHostInstallation({
    asarPath: targetAsar,
    stateDir,
    forceInstall: true,
    noHotInject: true,
    skipGuardRefresh: true,
    _probeFileWritable: () => ({ unlocked: false, locked: true, reason: 'EBUSY' })
  });
  assert.equal(recLocked.ok, false);
  assert.equal(recLocked.action, 'locked');
  assert.equal(recLocked.waitingReason, 'waiting_for_host_unlock');

  const stats = inspectSnapshotsDir(stateDir);
  assert.equal(snapshotCopyAttempts, 0);
  assert.equal(stats.files.length, 0);
  assert.equal(stats.totalBytes, 0);
});

test('Case 1B: 5 consecutive mid-install rename EPERM/EBUSY failures keep same-hash snapshots <= 1 with constant directory bytes', async (t) => {
  const root = makeSandboxDir(t, 'mid-failure');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const targetAsar = path.join(root, 'client', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  const origSha = await createHostAsarFixture(targetAsar, {
    version: '2.43.1',
    marker: 'mid-fail'
  });

  let snapshotCopyCount = 0;
  let baselineBytes = null;
  for (let i = 0; i < 5; i += 1) {
    const failCode = i % 2 === 0 ? 'EBUSY' : 'EPERM';
    const failOnRenameFs = new Proxy(fs, {
      get(target, prop) {
        if (prop === 'copyFileSync') {
          return (src, dest, ...rest) => {
            if (String(dest).includes('snapshots')) {
              snapshotCopyCount += 1;
            }
            return target.copyFileSync(src, dest, ...rest);
          };
        }
        if (prop === 'renameSync') {
          return (fromPath, toPath) => {
            if (path.resolve(String(toPath)) === path.resolve(targetAsar)) {
              const err = new Error(`${failCode}: locked during rename`);
              err.code = failCode;
              throw err;
            }
            return target.renameSync(fromPath, toPath);
          };
        }
        const val = target[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });

    await assert.rejects(
      () =>
        install({
          path: targetAsar,
          stateDir,
          homeDir,
          noHotInject: true,
          skipGuardRefresh: true,
          skipPluginRegistration: true,
          skipMacResign: true,
          silent: true,
          _rawFs: failOnRenameFs
        }),
      (err) => {
        assert.equal(err.asarLocked, true);
        assert.equal(err.code, failCode);
        return true;
      }
    );

    const stats = inspectSnapshotsDir(stateDir);
    const sameHashCount = Object.hasOwn(stats.byHash, origSha) ? stats.byHash[origSha].length : 0;
    assert.ok(
      sameHashCount <= 1,
      `Attempt ${i + 1}: same-hash count must stay <= 1, got ${sameHashCount}`
    );
    if (baselineBytes === null) {
      baselineBytes = stats.totalBytes;
    } else {
      assert.equal(
        stats.totalBytes,
        baselineBytes,
        `Attempt ${i + 1}: snapshot directory bytes must not grow`
      );
    }
  }

  assert.equal(snapshotCopyCount, 1);
  assert.equal(sha256File(targetAsar), origSha);
});

test('Case 2: 4+ consecutive successful installs/reinstalls of the same app.asar never duplicate same-hash preinstall snapshots', async (t) => {
  const root = makeSandboxDir(t, 'repeat-reinstall');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const targetAsar = path.join(root, 'client', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  await createHostAsarFixture(targetAsar, { version: '2.43.1', marker: 'repeat-ok' });

  let snapshotCopyCount = 0;
  const trackingFs = new Proxy(fs, {
    get(target, prop) {
      if (prop === 'copyFileSync') {
        return (src, dest, ...rest) => {
          if (String(dest).includes('snapshots')) {
            snapshotCopyCount += 1;
          }
          return target.copyFileSync(src, dest, ...rest);
        };
      }
      const val = target[prop];
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });

  const runInstall = () =>
    install({
      path: targetAsar,
      stateDir,
      homeDir,
      noHotInject: true,
      pureMeterOnly: true,
      skipGuardRefresh: true,
      skipPluginRegistration: true,
      skipMacResign: true,
      silent: true,
      _rawFs: trackingFs
    });

  await runInstall();
  const afterFirst = inspectSnapshotsDir(stateDir);
  assert.ok(afterFirst.files.length <= 1);

  const patchedSha = sha256File(targetAsar);
  const patchedCopyBase = path.join(root, 'patched-identical.asar');
  fs.copyFileSync(targetAsar, patchedCopyBase);

  for (let i = 0; i < 4; i += 1) {
    fs.copyFileSync(patchedCopyBase, targetAsar);
    await runInstall();
    const stats = inspectSnapshotsDir(stateDir);
    for (const digest of Object.keys(stats.byHash)) {
      if (Object.hasOwn(stats.byHash, digest)) {
        assert.ok(stats.byHash[digest].length <= 1, `Duplicate snapshots for hash ${digest}`);
      }
    }
  }

  const finalStats = inspectSnapshotsDir(stateDir);
  const patchedHashCount = Object.hasOwn(finalStats.byHash, patchedSha)
    ? finalStats.byHash[patchedSha].length
    : 0;
  assert.ok(patchedHashCount <= 1);
  assert.ok(finalStats.files.length <= DEFAULT_MAX_UNREFERENCED_SNAPSHOTS);
  assert.ok(
    snapshotCopyCount <= 2,
    `Expected at most 2 unique snapshot copies (clean + patched), got ${snapshotCopyCount}`
  );

  const reusable = findReusableBackupSnapshotBySha(
    path.join(stateDir, 'backups'),
    path.join(stateDir, 'backups', 'snapshots'),
    patchedSha,
    fs.statSync(patchedCopyBase).size,
    fs,
    targetAsar
  );
  assert.ok(reusable && fs.existsSync(reusable));
});

test('Case 3: pruneUnreferencedBackupSnapshots dedupes identical hashes, enforces default limit 3, handles missing/corrupt manifests', (t) => {
  assert.equal(DEFAULT_MAX_UNREFERENCED_SNAPSHOTS, 3);
  const root = makeSandboxDir(t, 'prune-dedupe');
  const backupsDir = path.join(root, 'backups');
  const snapshotsDir = path.join(backupsDir, 'snapshots');
  fs.mkdirSync(snapshotsDir, { recursive: true });

  const topBase = path.join(backupsDir, 'app-2.43.1-test-base.asar');
  fs.writeFileSync(topBase, 'top-base-archive', 'utf8');

  const baseSec = Math.floor(Date.now() / 1000) - 5000;
  const dupPayload = 'identical-52mb-simulated-asar-payload';
  const dupHash8 = sha256Buffer(Buffer.from(dupPayload, 'utf8')).slice(0, 8);
  const dupOld = path.join(snapshotsDir, `app-2.43.1-preinstall-20261227-010000-${dupHash8}.asar`);
  const dupMid = path.join(snapshotsDir, `app-2.43.1-preinstall-20261227-020000-${dupHash8}.asar`);
  const dupNew = path.join(snapshotsDir, `app-2.43.1-preinstall-20261227-030000-${dupHash8}.asar`);
  fs.writeFileSync(dupOld, dupPayload, 'utf8');
  fs.writeFileSync(dupMid, dupPayload, 'utf8');
  fs.writeFileSync(dupNew, dupPayload, 'utf8');
  fs.utimesSync(dupOld, baseSec + 10, baseSec + 10);
  fs.utimesSync(dupMid, baseSec + 20, baseSec + 20);
  fs.utimesSync(dupNew, baseSec + 30, baseSec + 30);

  const uniqueSnaps = [];
  for (let i = 0; i < 4; i += 1) {
    const p = path.join(snapshotsDir, `app-2.43.1-preinstall-20261227-04000${i}-deadbeef.asar`);
    fs.writeFileSync(p, `unique-content-${i}`, 'utf8');
    fs.utimesSync(p, baseSec + 100 + i * 10, baseSec + 100 + i * 10);
    uniqueSnaps.push(p);
  }

  const noManifestRes = pruneUnreferencedBackupSnapshots(root);
  assert.equal(noManifestRes.skipped, false);
  assert.equal(noManifestRes.deduped, 2);
  assert.equal(noManifestRes.keptUnreferenced, 3);
  assert.equal(noManifestRes.removed, 4);
  assert.equal(fs.existsSync(topBase), true);
  assert.equal(fs.existsSync(dupOld), false);
  assert.equal(fs.existsSync(dupMid), false);
  assert.equal(fs.existsSync(dupNew), false);
  assert.equal(fs.existsSync(uniqueSnaps[0]), false);
  assert.equal(fs.existsSync(uniqueSnaps[1]), true);
  assert.equal(fs.existsSync(uniqueSnaps[2]), true);
  assert.equal(fs.existsSync(uniqueSnaps[3]), true);

  const manifestPath = path.join(root, 'installation.json');
  fs.writeFileSync(manifestPath, '{corrupted-json', 'utf8');
  const extraSnap = path.join(
    snapshotsDir,
    `app-2.43.1-preinstall-20261227-090000-${dupHash8}.asar`
  );
  fs.writeFileSync(extraSnap, dupPayload, 'utf8');
  const corruptRes = pruneUnreferencedBackupSnapshots(root);
  assert.equal(corruptRes.skipped, true);
  assert.equal(corruptRes.reason, 'manifest_parse_failed');
  assert.equal(fs.existsSync(extraSnap), true);

  const refSnap = path.join(snapshotsDir, 'app-2.43.1-preinstall-ref-11111111.asar');
  const dupOfRef = path.join(snapshotsDir, 'app-2.43.1-preinstall-dupofref-11111111.asar');
  fs.writeFileSync(refSnap, 'referenced-snap-bytes', 'utf8');
  fs.writeFileSync(dupOfRef, 'referenced-snap-bytes', 'utf8');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      backup: topBase,
      targets: {
        t1: {
          backupsByVersion: {
            '2.43.1': { backup: refSnap }
          }
        }
      }
    }),
    'utf8'
  );
  const withRefRes = pruneUnreferencedBackupSnapshots(root);
  assert.equal(withRefRes.skipped, false);
  assert.equal(withRefRes.keptReferenced, 1);
  assert.equal(fs.existsSync(refSnap), true);
  assert.equal(fs.existsSync(dupOfRef), false);
  assert.equal(fs.existsSync(topBase), true);
});

test('Case 4: host-guard non-healthy recovery branch stops at file lock preflight without invoking recoverHostInstallation', async (t) => {
  const root = makeSandboxDir(t, 'guard-preflight');
  const stateDir = path.join(root, 'state');
  const asarPath = path.join(root, 'Antigravity', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  await createHostAsarFixture(asarPath, { version: '2.43.1', marker: 'guard-clean' });
  await install({
    path: asarPath,
    stateDir,
    noHotInject: true,
    pureMeterOnly: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  await createHostAsarFixture(asarPath, { version: '2.43.1', marker: 'guard-overwritten' });

  const tracker = hostGuard.createGuardTracker();
  let recoverCalls = 0;
  const tickRes = await hostGuard.evaluateGuardTick({
    stateDir,
    platform: 'win32',
    customPath: asarPath,
    debounceStableChecks: 1,
    tracker,
    ignoreGuardLockOwnership: true,
    _isHostRunning: async () => false,
    _isInstallerRunning: async () => false,
    _probeFileWritable: () => ({ unlocked: false, locked: true, reason: 'EBUSY' }),
    _recoverHost: async () => {
      recoverCalls += 1;
      return { ok: true, action: 'recovered' };
    }
  });

  assert.equal(tickRes.ok, true);
  assert.equal(tickRes.action, 'waiting_for_host_unlock');
  assert.equal(tickRes.status, 'waiting_for_host_unlock');
  assert.equal(recoverCalls, 0);
});
