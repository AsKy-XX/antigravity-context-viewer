'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { builtinAsar, computeAsarTargetKey } = require('../lib/asar-engine');
const { install } = require('../lib/install');
const {
  inspectCleanHostArchive,
  backupHostAsarByVersion,
  updateInstallationManifestLocked
} = require('../lib/host-recovery');
const { TAGS } = require('../lib/modular-installer');
const hostGuard = require('../lib/host-guard');

const INSTALL_MOD_PATH = path.resolve(__dirname, '..', 'lib', 'install.js');
const STORAGE_MOD_PATH = path.resolve(__dirname, '..', 'lib', 'meter-storage.js');
const HOST_GUARD_MOD_PATH = path.resolve(__dirname, '..', 'lib', 'host-guard.js');

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function makeSandboxDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `acv-w66-${prefix}-`));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  return dir;
}

async function createHostAsarFixture(destPath, options = {}) {
  const version = options.version || '2.45.0';
  const marker = options.marker || 'clean-v1';
  const utilsExtra = options.utilsExtra || '';
  const preloadExtra = options.preloadExtra || '';
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-w66-src-'));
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
      '}',
      utilsExtra
    ].join('\n');
    const preloadSrc = ['const electron_1 = require("electron");', preloadExtra].join('\n');
    fs.writeFileSync(path.join(staging, 'dist', 'utils.js'), utilsSrc, 'utf8');
    fs.writeFileSync(path.join(staging, 'dist', 'preload.js'), preloadSrc, 'utf8');
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    await builtinAsar.createPackageWithOptions(staging, destPath, {});
    return sha256File(destPath);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function runNodeChild(code, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], {
      env: { ...process.env, AG_METER_TEST_MODE: '1', NODE_ENV: 'test', ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      resolve({ exitCode, stdout, stderr });
    });
  });
}

test('W66-01: dual-target concurrent multi-process install preserves both manifest targets and supports non-top reinstall', async (t) => {
  const root = makeSandboxDir(t, 'dual-concurrent');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const prodAsar = path.join(root, 'Antigravity', 'resources', 'app.asar');
  const testAsar = path.join(root, 'antigravity-test', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const prodOrigSha = await createHostAsarFixture(prodAsar, {
    version: '2.45.0',
    marker: 'prod-channel-build'
  });
  const testOrigSha = await createHostAsarFixture(testAsar, {
    version: '2.45.1',
    marker: 'test-channel-build'
  });

  const prodKey = computeAsarTargetKey(prodAsar);
  const testKey = computeAsarTargetKey(testAsar);
  assert.notEqual(prodKey, testKey);

  const workerCode = [
    'process.noAsar = true;',
    `const { install } = require(${JSON.stringify(INSTALL_MOD_PATH)});`,
    '(async () => {',
    '  const res = await install({',
    '    path: process.env.W66_TARGET_ASAR,',
    '    stateDir: process.env.W66_STATE_DIR,',
    '    homeDir: process.env.W66_HOME_DIR,',
    '    noHotInject: true,',
    '    skipGuardRefresh: true,',
    '    skipPluginRegistration: true,',
    '    skipMacResign: true,',
    '    silent: true',
    '  });',
    '  process.stdout.write(JSON.stringify({',
    '    version: res.version,',
    '    originalSha256: res.originalSha256,',
    '    patchedSha256: res.patchedSha256,',
    '    backup: res.backup',
    '  }));',
    '})().catch((err) => {',
    '  process.stderr.write(String(err && err.stack ? err.stack : err));',
    '  process.exit(1);',
    '});'
  ].join('\n');

  const [prodProc, testProc] = await Promise.all([
    runNodeChild(workerCode, {
      W66_TARGET_ASAR: prodAsar,
      W66_STATE_DIR: stateDir,
      W66_HOME_DIR: homeDir
    }),
    runNodeChild(workerCode, {
      W66_TARGET_ASAR: testAsar,
      W66_STATE_DIR: stateDir,
      W66_HOME_DIR: homeDir
    })
  ]);

  assert.equal(prodProc.exitCode, 0, `prod child failed: ${prodProc.stderr}`);
  assert.equal(testProc.exitCode, 0, `test child failed: ${testProc.stderr}`);

  const prodRes = JSON.parse(prodProc.stdout);
  const testRes = JSON.parse(testProc.stdout);
  const manifestPath = path.join(stateDir, 'installation.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.ok(manifest.targets && typeof manifest.targets === 'object');
  assert.equal(Object.hasOwn(manifest.targets, prodKey), true);
  assert.equal(Object.hasOwn(manifest.targets, testKey), true);

  const prodRec = manifest.targets[prodKey];
  const testRec = manifest.targets[testKey];
  assert.equal(prodRec.version, '2.45.0');
  assert.equal(testRec.version, '2.45.1');
  assert.equal(prodRec.originalSha256, prodOrigSha);
  assert.equal(testRec.originalSha256, testOrigSha);
  assert.equal(prodRec.patchedSha256, sha256File(prodAsar));
  assert.equal(testRec.patchedSha256, sha256File(testAsar));
  assert.equal(prodRec.patchedSha256, prodRes.patchedSha256);
  assert.equal(testRec.patchedSha256, testRes.patchedSha256);
  assert.equal(sha256File(prodRec.backup), prodOrigSha);
  assert.equal(sha256File(testRec.backup), testOrigSha);
  assert.equal(sha256File(prodRec.previousInstalledBackup), prodOrigSha);
  assert.equal(sha256File(testRec.previousInstalledBackup), testOrigSha);
  assert.equal(prodRec.backupsByVersion['2.45.0'].sha256, prodOrigSha);
  assert.equal(testRec.backupsByVersion['2.45.1'].sha256, testOrigSha);

  const nonTopAsar = manifest.installed === prodAsar ? testAsar : prodAsar;
  const otherKey = nonTopAsar === prodAsar ? testKey : prodKey;
  const reinstallRes = await install({
    path: nonTopAsar,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  assert.equal(reinstallRes.patchedSha256, sha256File(nonTopAsar));

  const afterReinstall = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(Object.hasOwn(afterReinstall.targets, prodKey), true);
  assert.equal(Object.hasOwn(afterReinstall.targets, testKey), true);
  assert.equal(
    afterReinstall.targets[otherKey].patchedSha256,
    manifest.targets[otherKey].patchedSha256
  );
});

test('W66-02: updateInstallationManifestLocked interoperates with JSON lock payloads and waits cleanly with backoff', async (t) => {
  const root = makeSandboxDir(t, 'lock-interop');
  const manifestPath = path.join(root, 'installation.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ installed: 'init', targets: { initKey: { version: '1.0.0' } } }, null, 2),
    'utf8'
  );

  const holderCode = [
    'const fs = require("fs");',
    `const { withFileLockSync } = require(${JSON.stringify(STORAGE_MOD_PATH)});`,
    `const manifestPath = ${JSON.stringify(manifestPath)};`,
    'withFileLockSync(manifestPath, () => {',
    '  process.stdout.write("LOCK_HELD\\n");',
    '  const buf = new Int32Array(new SharedArrayBuffer(4));',
    '  Atomics.wait(buf, 0, 0, 260);',
    '  const cur = JSON.parse(fs.readFileSync(manifestPath, "utf8"));',
    '  cur.targets.fromJsonLockHolder = { version: "2.45.0" };',
    '  fs.writeFileSync(manifestPath, JSON.stringify(cur, null, 2), "utf8");',
    '}, 5000);'
  ].join('\n');

  const holder = spawn(process.execPath, ['-e', holderCode], {
    env: { ...process.env, AG_METER_TEST_MODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('holder startup timeout')), 5000);
    holder.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      if (out.includes('LOCK_HELD')) {
        clearTimeout(timer);
        resolve();
      }
    });
    holder.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const merged = updateInstallationManifestLocked(
    manifestPath,
    (latest) => ({
      ...latest,
      targets: {
        ...(latest?.targets || {}),
        fromAcquireLockCaller: { version: '2.45.1' }
      }
    }),
    { manifestLockTimeoutMs: 5000 }
  );

  const holderExit = await new Promise((resolve) => holder.on('close', (code) => resolve(code)));
  assert.equal(holderExit, 0);

  assert.equal(Object.hasOwn(merged.targets, 'initKey'), true);
  assert.equal(Object.hasOwn(merged.targets, 'fromJsonLockHolder'), true);
  assert.equal(Object.hasOwn(merged.targets, 'fromAcquireLockCaller'), true);

  const disk = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(disk.targets.fromJsonLockHolder.version, '2.45.0');
  assert.equal(disk.targets.fromAcquireLockCaller.version, '2.45.1');
});

test('W66-03: patched or truncated archives never overwrite an existing clean backup', async (t) => {
  const root = makeSandboxDir(t, 'backup-guard');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const targetAsar = path.join(root, 'client', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const cleanOrigSha = await createHostAsarFixture(targetAsar, {
    version: '2.45.0',
    marker: 'clean-base-original'
  });

  const firstManifest = await install({
    path: targetAsar,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  assert.equal(firstManifest.originalSha256, cleanOrigSha);
  assert.equal(sha256File(firstManifest.backup), cleanOrigSha);
  assert.equal(sha256File(firstManifest.previousInstalledBackup), cleanOrigSha);

  const preloadPatchedAsar = path.join(root, 'preload-patched.asar');
  await createHostAsarFixture(preloadPatchedAsar, {
    version: '2.45.0',
    marker: 'preload-only-patched',
    preloadExtra: `${TAGS.CHINESE_START}\nconsole.log('zh');\n${TAGS.CHINESE_END}\n`
  });
  const preloadCheck = inspectCleanHostArchive(preloadPatchedAsar, { expectedVersion: '2.45.0' });
  assert.equal(preloadCheck.ok, false);
  assert.equal(preloadCheck.patched, true);
  assert.equal(preloadCheck.clean, false);

  fs.copyFileSync(preloadPatchedAsar, targetAsar);
  const backupPatchedRes = backupHostAsarByVersion({
    asarPath: targetAsar,
    stateDir,
    bypassCache: true
  });
  assert.equal(backupPatchedRes.ok, false);
  assert.equal(backupPatchedRes.reason, 'target_already_patched');
  assert.equal(sha256File(firstManifest.backup), cleanOrigSha);

  const reinstallFromPatched = await install({
    path: targetAsar,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  assert.equal(reinstallFromPatched.originalSha256, cleanOrigSha);
  assert.equal(sha256File(firstManifest.backup), cleanOrigSha);
  assert.equal(sha256File(firstManifest.previousInstalledBackup), cleanOrigSha);

  const rawBytes = fs.readFileSync(targetAsar);
  fs.writeFileSync(targetAsar, rawBytes.subarray(0, Math.floor(rawBytes.length / 2)));

  const corruptCheck = inspectCleanHostArchive(targetAsar, { expectedVersion: '2.45.0' });
  assert.equal(corruptCheck.ok, false);
  assert.equal(corruptCheck.corrupted, true);

  const backupCorruptRes = backupHostAsarByVersion({
    asarPath: targetAsar,
    stateDir,
    bypassCache: true
  });
  assert.equal(backupCorruptRes.ok, false);
  assert.equal(sha256File(firstManifest.backup), cleanOrigSha);

  await assert.rejects(async () => {
    await install({
      path: targetAsar,
      stateDir,
      homeDir,
      noHotInject: true,
      skipGuardRefresh: true,
      skipPluginRegistration: true,
      skipMacResign: true,
      silent: true
    });
  }, /无法解析当前目标 ASAR 内容/);
  assert.equal(sha256File(firstManifest.backup), cleanOrigSha);
  assert.equal(sha256File(firstManifest.previousInstalledBackup), cleanOrigSha);
});

test('W66-04: same-version repack failure rolls back target and preserves clean backup and sibling manifest records', async (t) => {
  const root = makeSandboxDir(t, 'repack-rollback');
  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const targetA = path.join(root, 'clientA', 'resources', 'app.asar');
  const targetB = path.join(root, 'clientB', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  const shaA1 = await createHostAsarFixture(targetA, { version: '2.45.0', marker: 'a-hotfix-1' });
  const shaB1 = await createHostAsarFixture(targetB, { version: '2.45.0', marker: 'b-stable-1' });

  const manifestA1 = await install({
    path: targetA,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  const manifestB1 = await install({
    path: targetB,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });

  const keyA = computeAsarTargetKey(targetA);
  const keyB = computeAsarTargetKey(targetB);
  const manifestPath = path.join(stateDir, 'installation.json');
  const beforeManifestText = fs.readFileSync(manifestPath, 'utf8');
  const backupA = manifestA1.backup;
  const prevBackupA = manifestA1.previousInstalledBackup;

  const shaA2 = await createHostAsarFixture(targetA, { version: '2.45.0', marker: 'a-hotfix-2' });
  assert.notEqual(shaA2, shaA1);

  const failingRenameFs = new Proxy(fs, {
    get(target, prop) {
      if (prop === 'renameSync') {
        return (src, dst) => {
          if (path.resolve(String(dst)) === path.resolve(targetA)) {
            const err = new Error('simulated disk EIO during app.asar swap');
            err.code = 'EIO';
            throw err;
          }
          return target.renameSync(src, dst);
        };
      }
      const val = target[prop];
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });

  await assert.rejects(async () => {
    await install({
      path: targetA,
      stateDir,
      homeDir,
      _rawFs: failingRenameFs,
      noHotInject: true,
      skipGuardRefresh: true,
      skipPluginRegistration: true,
      skipMacResign: true,
      silent: true
    });
  }, /simulated disk EIO/);

  assert.equal(sha256File(targetA), shaA2);
  assert.equal(sha256File(backupA), shaA1);
  assert.equal(sha256File(prevBackupA), shaA1);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), beforeManifestText);

  const corruptSwapFs = new Proxy(fs, {
    get(target, prop) {
      if (prop === 'renameSync') {
        return (src, dst) => {
          const srcBase = path.basename(String(src));
          const isSwapToTarget =
            path.resolve(String(dst)) === path.resolve(targetA) &&
            srcBase.includes('.ag-install-') &&
            !srcBase.includes('rollback');
          if (isSwapToTarget) {
            target.renameSync(src, dst);
            target.appendFileSync(dst, Buffer.from('corrupt-tail'));
            return;
          }
          return target.renameSync(src, dst);
        };
      }
      const val = target[prop];
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });

  await assert.rejects(async () => {
    await install({
      path: targetA,
      stateDir,
      homeDir,
      _rawFs: corruptSwapFs,
      noHotInject: true,
      skipGuardRefresh: true,
      skipPluginRegistration: true,
      skipMacResign: true,
      silent: true
    });
  }, /Installed checksum mismatch/);

  assert.equal(sha256File(targetA), shaA2);
  assert.equal(sha256File(backupA), shaA1);
  assert.equal(sha256File(prevBackupA), shaA1);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), beforeManifestText);

  const backupDirEntries = fs.readdirSync(path.join(stateDir, 'backups'));
  assert.equal(
    backupDirEntries.some((name) => name.includes('.ag-backup-') && name.endsWith('.tmp')),
    false
  );

  const recoveredManifest = await install({
    path: targetA,
    stateDir,
    homeDir,
    noHotInject: true,
    skipGuardRefresh: true,
    skipPluginRegistration: true,
    skipMacResign: true,
    silent: true
  });
  assert.equal(recoveredManifest.originalSha256, shaA2);
  assert.equal(sha256File(backupA), shaA2);
  assert.equal(sha256File(prevBackupA), shaA2);

  const finalManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(finalManifest.targets[keyA].originalSha256, shaA2);
  assert.equal(finalManifest.targets[keyA].backupsByVersion['2.45.0'].sha256, shaA2);
  assert.equal(finalManifest.targets[keyB].originalSha256, shaB1);
  assert.equal(finalManifest.targets[keyB].patchedSha256, manifestB1.patchedSha256);
});

test('W66-05: abnormal daemon termination, PID reuse, and startup crash locks are detected and reclaimed without deadlock', async (t) => {
  const root = makeSandboxDir(t, 'guard-reclaim');
  const stateDir = path.join(root, 'state');
  const targetAsar = path.join(root, 'host', 'resources', 'app.asar');
  fs.mkdirSync(stateDir, { recursive: true });
  await createHostAsarFixture(targetAsar, { version: '2.45.0', marker: 'guard-test' });
  const targetKey = computeAsarTargetKey(targetAsar);
  const guardPaths = hostGuard.getTargetGuardPaths(stateDir, targetKey);

  const crashWorkerCode = [
    'const fs = require("fs");',
    'const path = require("path");',
    `const hg = require(${JSON.stringify(HOST_GUARD_MOD_PATH)});`,
    `const stateDir = ${JSON.stringify(stateDir)};`,
    `const targetKey = ${JSON.stringify(targetKey)};`,
    `const targetAsar = ${JSON.stringify(targetAsar)};`,
    'const lk = hg.acquireTargetGuardLock(stateDir, targetKey, { pid: process.pid, targetPath: targetAsar, mode: "persistent" });',
    'fs.writeFileSync(path.join(stateDir, "watch.pid"), JSON.stringify({ pid: process.pid }), "utf8");',
    'process.stdout.write(JSON.stringify({ pid: process.pid, acquired: lk.acquired }) + "\\n");',
    'setInterval(() => {}, 1000);'
  ].join('\n');

  const child = spawn(process.execPath, ['-e', crashWorkerCode], {
    env: { ...process.env, AG_METER_TEST_MODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  const childInfo = await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('guard child lock timeout')), 5000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      const idx = out.indexOf('\n');
      if (idx !== -1) {
        clearTimeout(timer);
        resolve(JSON.parse(out.slice(0, idx)));
      }
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  assert.equal(childInfo.acquired, true);
  assert.equal(fs.existsSync(guardPaths.lockPath), true);

  child.kill('SIGKILL');
  await new Promise((resolve) => child.on('close', resolve));

  const deadStatus = hostGuard.inspectGuardLockStatus(stateDir, targetKey);
  assert.equal(deadStatus.exists, true);
  assert.equal(deadStatus.alive, false);
  assert.equal(deadStatus.stale, true);
  assert.equal(deadStatus.reason, 'dead_pid');

  let spawnCount = 0;
  const spawnAfterCrash = hostGuard.spawnPersistentGuardDaemon({
    stateDir,
    targetKey,
    targetPath: targetAsar,
    skipRuntimeSync: true,
    _spawnDaemon: () => {
      spawnCount += 1;
      return 61234;
    }
  });
  assert.equal(spawnAfterCrash.ok, true);
  assert.equal(spawnCount, 1);
  assert.equal(fs.existsSync(guardPaths.lockPath), false);

  fs.mkdirSync(guardPaths.targetDir, { recursive: true });
  fs.writeFileSync(
    guardPaths.lockPath,
    JSON.stringify({
      pid: 55555,
      instanceToken: 'reused-pid-tok',
      targetKey,
      execBase: 'node.exe',
      script: 'cli.js',
      updatedAt: new Date().toISOString()
    }),
    'utf8'
  );

  const reusedStatus = hostGuard.inspectGuardLockStatus(stateDir, targetKey, {
    _isPidAlive: () => true,
    _inspectProcessCommand: () => 'C:\\Windows\\System32\\notepad.exe'
  });
  assert.equal(reusedStatus.alive, false);
  assert.equal(reusedStatus.stale, true);
  assert.equal(reusedStatus.reason, 'pid_reused');

  const genuineStatus = hostGuard.inspectGuardLockStatus(stateDir, targetKey, {
    _isPidAlive: () => true,
    _inspectProcessCommand: () => 'C:\\Program Files\\nodejs\\node.exe cli.js watch --persistent'
  });
  assert.equal(genuineStatus.alive, true);
  assert.equal(genuineStatus.stale, false);

  const reclaimedReused = hostGuard.acquireTargetGuardLock(
    stateDir,
    targetKey,
    { pid: process.pid, instanceToken: 'fresh-after-reuse', targetPath: targetAsar },
    {
      _isPidAlive: () => true,
      _inspectProcessCommand: () => 'C:\\Windows\\System32\\notepad.exe'
    }
  );
  assert.equal(reclaimedReused.acquired, true);
  assert.equal(reclaimedReused.instanceToken, 'fresh-after-reuse');
  assert.equal(reclaimedReused.release(), true);

  const crashedEnableRes = await hostGuard.enableHostGuard({
    stateDir,
    platform: 'win32',
    asarPath: targetAsar,
    registerAutostart: false,
    skipRuntimeSync: true,
    verifyDaemonStartup: true,
    startupVerifyTimeoutMs: 300,
    _isPidAlive: () => false,
    _spawnDaemon: () => {
      fs.mkdirSync(guardPaths.targetDir, { recursive: true });
      fs.writeFileSync(guardPaths.lockPath, '{"pid": 77777', 'utf8');
      return 77777;
    }
  });
  assert.equal(crashedEnableRes.ok, false);
  assert.equal(crashedEnableRes.action, 'daemon_start_failed');
  assert.equal(fs.existsSync(guardPaths.lockPath), false);

  const immediateAcquire = hostGuard.acquireTargetGuardLock(stateDir, targetKey, {
    pid: process.pid,
    instanceToken: 'after-crash-cleanup',
    targetPath: targetAsar
  });
  assert.equal(immediateAcquire.acquired, true);
  assert.equal(immediateAcquire.release(), true);
});
