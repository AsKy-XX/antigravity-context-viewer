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
const { spawn, spawnSync } = require('node:child_process');

const rehydrate = require('../lib/meter-rehydrate');
const autoguard = require('../lib/meter-autoguard');
const modulesCfg = require('../lib/modules-config');
const nativeBin = require('../lib/native-bin');

const REPO_ROOT = path.resolve(__dirname, '..');
const PY_SCRIPT = path.join(REPO_ROOT, 'rehydrate', 'rehydrate_after_compact.py');
const ROUNDS = 10;

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha16(buf) {
  return sha256Hex(buf).slice(0, 16);
}

function lfSha256(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function resolvePythonBin() {
  const info = rehydrate.resolvePython310();
  if (info && info.ok && (info.executable || info.command)) {
    return info.executable || info.command;
  }
  return null;
}

function resolveRustBin() {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const nativeKey = nativeBin.getNativePlatformKey();
  const nativeExe = nativeBin.getNativeExeName();
  const targetDir = process.env.ACV_NATIVE_TARGET_DIR || process.env.CARGO_TARGET_DIR || '';
  const candidates = [
    process.env.ACV_NATIVE_BIN,
    targetDir ? path.join(targetDir, 'x86_64-pc-windows-gnu', 'release', `acv-native${ext}`) : null,
    targetDir ? path.join(targetDir, 'release', `acv-native${ext}`) : null,
    targetDir ? path.join(targetDir, 'debug', `acv-native${ext}`) : null,
    nativeKey ? path.join(REPO_ROOT, 'native', 'bin', nativeKey, nativeExe) : null,
    nativeKey ? path.join(REPO_ROOT, 'dist', 'native', nativeKey, nativeExe) : null,
    path.join(REPO_ROOT, 'native', 'acv-native', 'target', 'release', `acv-native${ext}`),
    path.join(REPO_ROOT, 'native', 'acv-native', 'target', 'debug', `acv-native${ext}`)
  ].filter(Boolean);
  for (const cand of candidates) {
    if (fs.existsSync(cand)) return cand;
  }
  return null;
}

function resolveBashBin() {
  const candidates = [];
  if (process.platform === 'win32') {
    const whereRes = spawnSync('where.exe', ['bash.exe'], {
      encoding: 'utf8',
      windowsHide: true
    });
    if (whereRes.status === 0 && whereRes.stdout) {
      for (const line of whereRes.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && fs.existsSync(trimmed)) candidates.push(trimmed);
      }
    }
    candidates.push(
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
      'D:\\Program Files\\Git\\bin\\bash.exe',
      'D:\\Rust\\w64devkit\\bin\\bash.exe'
    );
  } else {
    candidates.push('/bin/bash', '/usr/bin/bash', 'bash');
  }
  for (const cand of candidates) {
    if (cand === 'bash' || fs.existsSync(cand)) return cand;
  }
  return null;
}

function buildCleanHookEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('AGY_REHYDRATE_')) continue;
    env[k] = v;
  }
  env.AGY_REHYDRATE_GIT_CONTEXT = '0';
  env.AGY_REHYDRATE_MICRO_BACKOFF_MS = '0';
  return env;
}

function makeS1Content() {
  const line0 = JSON.stringify({
    step_index: 0,
    type: 'USER_INPUT',
    content: `${'A'.repeat(95)}中🙂`
  });
  const line1 = JSON.stringify({
    step_index: 1,
    type: 'CHECKPOINT',
    content: 'Compacted',
    created_at: '2026-12-26T08:01:00Z'
  });
  return Buffer.from(`${line0}\n${line1}\n`, 'utf8');
}

function makeSessionSandbox(prefix, cid = 'audit-case') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const logsDir = path.join(root, cid, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const transcriptPath = path.join(logsDir, 'transcript.jsonl');
  const fullPath = path.join(logsDir, 'transcript_full.jsonl');
  const statePath = path.join(logsDir, 'rehydrate_state.json');
  const lockPath = path.join(logsDir, '.rehydrate_state.lock');
  return {
    root,
    cid,
    logsDir,
    transcriptPath,
    fullPath,
    statePath,
    lockPath,
    cleanup() {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {}
    }
  };
}

function runRehydrateSync(engine, binPath, transcriptPath, cid = 'audit-case') {
  const stdinPayload = JSON.stringify({
    transcriptPath,
    conversationId: cid
  });
  const env = buildCleanHookEnv();
  const args = engine === 'python' ? ['-B', '-X', 'utf8', PY_SCRIPT] : ['hook', 'rehydrate'];
  const res = spawnSync(binPath, args, {
    input: stdinPayload,
    env,
    windowsHide: true,
    maxBuffer: 10 * 1024 * 1024
  });
  assert.equal(res.error, undefined, `${engine} spawn error: ${res.error?.message}`);
  assert.equal(
    res.status,
    0,
    `${engine} exited with ${res.status}: ${Buffer.from(res.stderr || '').toString('utf8')}`
  );
  const stdoutBuf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout || '');
  return {
    stdoutBuf,
    stdoutText: stdoutBuf.toString('utf8'),
    hash16: sha16(stdoutBuf),
    json: JSON.parse(stdoutBuf.toString('utf8'))
  };
}

function spawnRehydrateAsync(engine, binPath, transcriptPath, cid = 'audit-case') {
  const stdinPayload = JSON.stringify({
    transcriptPath,
    conversationId: cid
  });
  const env = buildCleanHookEnv();
  const args = engine === 'python' ? ['-B', '-X', 'utf8', PY_SCRIPT] : ['hook', 'rehydrate'];
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, args, {
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const outChunks = [];
    const errChunks = [];
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      const stdoutBuf = Buffer.concat(outChunks);
      const stderrText = Buffer.concat(errChunks).toString('utf8');
      if (code !== 0) {
        reject(new Error(`${engine} exited ${code}: ${stderrText}`));
        return;
      }
      resolve({
        stdoutBuf,
        stdoutText: stdoutBuf.toString('utf8'),
        hash16: sha16(stdoutBuf),
        json: JSON.parse(stdoutBuf.toString('utf8'))
      });
    });
    child.stdin.end(stdinPayload);
  });
}

function waitForFile(filePath, timeoutMs = 8000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fs.existsSync(filePath)) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out waiting for barrier file: ${filePath}`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

function spawnPythonTracedBarrier(
  pyBin,
  mode,
  readyFile,
  goFile,
  transcriptPath,
  cid = 'audit-case'
) {
  const driver = [
    'import importlib.util, io, json, os, sys, time',
    'script_path, mode, ready_file, go_file, payload_json = sys.argv[1:6]',
    'spec = importlib.util.spec_from_file_location("acv_rh", script_path)',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'orig_save = mod._save_state',
    'orig_load = mod._load_state',
    'triggered = False',
    'def barrier():',
    '    global triggered',
    '    if triggered: return',
    '    triggered = True',
    '    with open(ready_file, "w", encoding="utf-8") as rf:',
    '        rf.write("ready\\n")',
    '    while not os.path.exists(go_file):',
    '        time.sleep(0.005)',
    'def wrapped_load(path):',
    '    res = orig_load(path)',
    '    if mode == "after_load_before_in_progress":',
    '        barrier()',
    '    return res',
    'def wrapped_save(path, state):',
    '    ok = orig_save(path, state)',
    '    if mode == "after_in_progress_save" and isinstance(state, dict) and state.get("in_progress_cp_token"):',
    '        barrier()',
    '    return ok',
    'mod._load_state = wrapped_load',
    'mod._save_state = wrapped_save',
    'sys.stdin = io.StringIO(payload_json)',
    'mod.main()'
  ].join('\n');
  const payloadJson = JSON.stringify({ transcriptPath, conversationId: cid });
  const env = buildCleanHookEnv();
  const child = spawn(
    pyBin,
    ['-B', '-X', 'utf8', '-c', driver, PY_SCRIPT, mode, readyFile, goFile, payloadJson],
    {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const outChunks = [];
  const errChunks = [];
  const done = new Promise((resolve, reject) => {
    child.stdout.on('data', (c) => outChunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      const stdoutBuf = Buffer.concat(outChunks);
      const stderrText = Buffer.concat(errChunks).toString('utf8');
      if (code !== 0) {
        reject(new Error(`traced python exited ${code}: ${stderrText}`));
        return;
      }
      resolve({
        stdoutBuf,
        stdoutText: stdoutBuf.toString('utf8'),
        hash16: sha16(stdoutBuf),
        json: JSON.parse(stdoutBuf.toString('utf8'))
      });
    });
  });
  return { child, done };
}

function spawnExternalLockHolder(pyBin, logsDir, readyFile, goFile) {
  const driver = [
    'import importlib.util, os, sys, time',
    'from pathlib import Path',
    'script_path, logs_dir, ready_file, go_file = sys.argv[1:5]',
    'spec = importlib.util.spec_from_file_location("acv_rh", script_path)',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'lock = mod._acquire_session_lock(Path(logs_dir))',
    'assert lock is not None',
    'try:',
    '    with open(ready_file, "w", encoding="utf-8") as f: f.write("locked\\n")',
    '    while not os.path.exists(go_file):',
    '        time.sleep(0.005)',
    'finally:',
    '    lock.release()'
  ].join('\n');
  const child = spawn(
    pyBin,
    ['-B', '-X', 'utf8', '-c', driver, PY_SCRIPT, logsDir, readyFile, goFile],
    {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const errChunks = [];
  const done = new Promise((resolve, reject) => {
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(
          new Error(`lock holder exited ${code}: ${Buffer.concat(errChunks).toString('utf8')}`)
        );
        return;
      }
      resolve();
    });
  });
  return { child, done };
}

function countTmpFiles(dir) {
  return fs.readdirSync(dir).filter((n) => n.startsWith('.rehydrate_state.') && n.endsWith('.tmp'))
    .length;
}

function stripTimingTelemetry(state) {
  const clone = JSON.parse(JSON.stringify(state));
  if (clone.last_telemetry && typeof clone.last_telemetry === 'object') {
    delete clone.last_telemetry.elapsed_ms;
    delete clone.last_telemetry.git_ms;
  }
  return clone;
}

function makeConfigEnv(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const stateDir = path.join(root, 'state');
  const configDir = path.join(root, 'gemini-config');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return {
    root,
    stateDir,
    configDir,
    hooksDir: path.join(configDir, 'hooks'),
    hooksJsonPath: path.join(configDir, 'hooks.json'),
    modulesJsonPath: path.join(stateDir, 'modules.json'),
    rehydrateScriptPath: path.join(configDir, 'hooks', rehydrate.SCRIPT_FILENAME),
    autoguardScriptPath: path.join(configDir, 'hooks', autoguard.SCRIPT_FILENAME),
    cleanup() {
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
      } catch {}
    }
  };
}

function fileHashOrNull(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return sha256Hex(fs.readFileSync(filePath));
}

function openFenceCheck(text) {
  let ch = '';
  let n = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const st = line.replace(/^ +/, '');
    if (line.length - st.length > 3) continue;
    if (!ch) {
      if (st.startsWith('```')) {
        const count = st.match(/^`+/)[0].length;
        if (!st.slice(count).includes('`')) {
          ch = '`';
          n = count;
        }
      } else if (st.startsWith('~~~')) {
        const count = st.match(/^~+/)[0].length;
        ch = '~';
        n = count;
      }
    } else if (st.startsWith(ch.repeat(n))) {
      const rest = st.replace(new RegExp(`^\\${ch}+`), '');
      if (!rest.trim()) {
        ch = '';
        n = 0;
      }
    }
  }
  return ch.repeat(n);
}

test('W63-0: acv-native version --json parity pin matches rehydrate_after_compact.py LF SHA-256', () => {
  const pyBin = resolvePythonBin();
  const rustBin = resolveRustBin();
  assert.ok(pyBin, 'Python 3.10+ interpreter must be available for parity verification');
  assert.ok(rustBin, 'Built acv-native binary must be available for parity verification');

  const verRes = spawnSync(rustBin, ['version', '--json'], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(verRes.status, 0, verRes.stderr);
  const info = JSON.parse(verRes.stdout);
  assert.equal(info.parityPins['rehydrate_after_compact.py'], lfSha256(PY_SCRIPT));
});

test('W63-1: Cross-process non-blocking lock prevents duplicate injection across all interleavings (10/10)', async () => {
  const pyBin = resolvePythonBin();
  const rustBin = resolveRustBin();
  assert.ok(pyBin && rustBin);
  const s1 = makeS1Content();
  assert.equal(s1.length, 247);

  for (let round = 0; round < ROUNDS; round++) {
    for (const mode of ['after_load_before_in_progress', 'after_in_progress_save']) {
      const sb = makeSessionSandbox(`acv-w63-g1-${mode}-r${round}-`);
      try {
        fs.writeFileSync(sb.transcriptPath, s1);
        fs.writeFileSync(sb.fullPath, s1);
        const readyFile = path.join(sb.root, 'ready.flag');
        const goFile = path.join(sb.root, 'go.flag');

        const pyTask = spawnPythonTracedBarrier(pyBin, mode, readyFile, goFile, sb.transcriptPath);
        await waitForFile(readyFile);

        const stateBeforeRust = fileHashOrNull(sb.statePath);
        const rustDuring = runRehydrateSync('rust', rustBin, sb.transcriptPath);
        assert.equal(rustDuring.stdoutBuf.length, 3);
        assert.equal(rustDuring.hash16, 'ca3d163bab055381');
        assert.equal(fileHashOrNull(sb.statePath), stateBeforeRust);

        fs.writeFileSync(goFile, 'go\n');
        const pyRes = await pyTask.done;
        assert.equal(pyRes.stdoutBuf.length, 636);
        assert.equal(pyRes.hash16, '10b490f33ab40d9d');
        assert.equal(countTmpFiles(sb.logsDir), 0);

        const finalState = JSON.parse(fs.readFileSync(sb.statePath, 'utf8'));
        assert.equal(finalState.done_cp_token, '1:d2212d4a2c2b');
        assert.equal(Object.hasOwn(finalState, 'in_progress_cp_token'), false);

        const replayPy = runRehydrateSync('python', pyBin, sb.transcriptPath);
        const replayRust = runRehydrateSync('rust', rustBin, sb.transcriptPath);
        assert.equal(replayPy.stdoutBuf.length, 3);
        assert.equal(replayRust.stdoutBuf.length, 3);
      } finally {
        sb.cleanup();
      }
    }

    const sbPP = makeSessionSandbox(`acv-w63-g1-pp-r${round}-`);
    try {
      fs.writeFileSync(sbPP.transcriptPath, s1);
      fs.writeFileSync(sbPP.fullPath, s1);
      const readyFile = path.join(sbPP.root, 'ready.flag');
      const goFile = path.join(sbPP.root, 'go.flag');
      const pyA = spawnPythonTracedBarrier(
        pyBin,
        'after_load_before_in_progress',
        readyFile,
        goFile,
        sbPP.transcriptPath
      );
      await waitForFile(readyFile);
      const pyB = runRehydrateSync('python', pyBin, sbPP.transcriptPath);
      assert.equal(pyB.stdoutBuf.length, 3);
      fs.writeFileSync(goFile, 'go\n');
      const resA = await pyA.done;
      assert.equal(resA.stdoutBuf.length, 636);
      assert.equal(runRehydrateSync('python', pyBin, sbPP.transcriptPath).stdoutBuf.length, 3);
    } finally {
      sbPP.cleanup();
    }

    const sbRR = makeSessionSandbox(`acv-w63-g1-rr-r${round}-`);
    try {
      fs.writeFileSync(sbRR.transcriptPath, s1);
      fs.writeFileSync(sbRR.fullPath, s1);
      const [r1, r2] = await Promise.all([
        spawnRehydrateAsync('rust', rustBin, sbRR.transcriptPath),
        spawnRehydrateAsync('rust', rustBin, sbRR.transcriptPath)
      ]);
      const lens = [r1.stdoutBuf.length, r2.stdoutBuf.length].sort((a, b) => a - b);
      assert.deepEqual(lens, [3, 636]);
      assert.equal(countTmpFiles(sbRR.logsDir), 0);
      assert.equal(runRehydrateSync('rust', rustBin, sbRR.transcriptPath).stdoutBuf.length, 3);
    } finally {
      sbRR.cleanup();
    }

    const sbRev = makeSessionSandbox(`acv-w63-g1-rev-r${round}-`);
    try {
      fs.writeFileSync(sbRev.transcriptPath, s1);
      fs.writeFileSync(sbRev.fullPath, s1);
      const readyFile = path.join(sbRev.root, 'lock-ready.flag');
      const goFile = path.join(sbRev.root, 'lock-go.flag');
      const holder = spawnExternalLockHolder(pyBin, sbRev.logsDir, readyFile, goFile);
      await waitForFile(readyFile);
      const busyRust = runRehydrateSync('rust', rustBin, sbRev.transcriptPath);
      const busyPy = runRehydrateSync('python', pyBin, sbRev.transcriptPath);
      assert.equal(busyRust.stdoutBuf.length, 3);
      assert.equal(busyPy.stdoutBuf.length, 3);
      assert.equal(fs.existsSync(sbRev.statePath), false);
      fs.writeFileSync(goFile, 'release\n');
      await holder.done;

      const [mixedR, mixedP] = await Promise.all([
        spawnRehydrateAsync('rust', rustBin, sbRev.transcriptPath),
        spawnRehydrateAsync('python', pyBin, sbRev.transcriptPath)
      ]);
      const mixedLens = [mixedR.stdoutBuf.length, mixedP.stdoutBuf.length].sort((a, b) => a - b);
      assert.deepEqual(mixedLens, [3, 636]);
      assert.equal(runRehydrateSync('rust', rustBin, sbRev.transcriptPath).stdoutBuf.length, 3);
    } finally {
      sbRev.cleanup();
    }

    const sbDiffA = makeSessionSandbox(`acv-w63-g1-diffA-r${round}-`, 'session-a');
    const sbDiffB = makeSessionSandbox(`acv-w63-g1-diffB-r${round}-`, 'session-b');
    try {
      fs.writeFileSync(sbDiffA.transcriptPath, s1);
      fs.writeFileSync(sbDiffA.fullPath, s1);
      fs.writeFileSync(sbDiffB.transcriptPath, s1);
      fs.writeFileSync(sbDiffB.fullPath, s1);
      const readyFile = path.join(sbDiffA.root, 'ready.flag');
      const goFile = path.join(sbDiffA.root, 'go.flag');
      const taskA = spawnPythonTracedBarrier(
        pyBin,
        'after_load_before_in_progress',
        readyFile,
        goFile,
        sbDiffA.transcriptPath,
        'session-a'
      );
      await waitForFile(readyFile);
      const resB = runRehydrateSync('rust', rustBin, sbDiffB.transcriptPath, 'session-b');
      assert.equal(resB.stdoutBuf.length, 636);
      fs.writeFileSync(goFile, 'go\n');
      const resA = await taskA.done;
      assert.equal(resA.stdoutBuf.length, 636);
    } finally {
      sbDiffA.cleanup();
      sbDiffB.cleanup();
    }
  }

  for (const engine of ['python', 'rust']) {
    const sbKill = makeSessionSandbox(`acv-w63-g1-kill-${engine}-`);
    try {
      fs.writeFileSync(sbKill.transcriptPath, s1);
      fs.writeFileSync(sbKill.fullPath, s1);
      fs.writeFileSync(
        sbKill.statePath,
        JSON.stringify({ schema_version: 2, in_progress_cp_token: '1:d2212d4a2c2b' }, null, 2) +
          '\n'
      );
      const res = runRehydrateSync(
        engine,
        engine === 'python' ? pyBin : rustBin,
        sbKill.transcriptPath
      );
      assert.equal(res.stdoutBuf.length, 3);
      const st = JSON.parse(fs.readFileSync(sbKill.statePath, 'utf8'));
      assert.equal(st.done_cp_token, '1:d2212d4a2c2b');
      assert.equal(Object.hasOwn(st, 'in_progress_cp_token'), false);
    } finally {
      sbKill.cleanup();
    }
  }
});

test('W63-2: Config commit failures roll back cleanly without overwriting concurrent edits (10/10)', async (t) => {
  const prevStateDir = process.env.AG_METER_STATE_DIR;
  const mockPy = () => ({ ok: true, command: 'python', executable: 'python', version: '3.12.2' });
  const mockNode = () => ({ ok: true, command: 'node', version: process.version });

  const origRename = fs.renameSync;
  function withRenameFail(targetPath, fn, onBeforeThrow = null) {
    let hits = 0;
    const mock = t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.resolve(to) === path.resolve(targetPath) && hits === 0) {
        hits += 1;
        if (onBeforeThrow) onBeforeThrow();
        const err = new Error('simulated EIO on rename');
        err.code = 'EIO';
        throw err;
      }
      return origRename(from, to);
    });
    return Promise.resolve()
      .then(() => fn())
      .finally(() => {
        mock.mock.restore();
        assert.equal(hits, 1);
      });
  }

  try {
    for (let round = 0; round < ROUNDS; round++) {
      const isAsync = round % 2 === 1;
      const env = makeConfigEnv(`acv-w63-g2-r${round}-`);
      process.env.AG_METER_STATE_DIR = env.stateDir;
      try {
        const scriptV1 = path.join(env.root, 'rh_v1.py');
        const scriptV2 = path.join(env.root, 'rh_v2.py');
        const agV1 = path.join(env.root, 'ag_v1.js');
        const agV2 = path.join(env.root, 'ag_v2.js');
        fs.writeFileSync(scriptV1, 'print("{}")\n', 'utf8');
        fs.writeFileSync(scriptV2, 'print("{}")\nX_VER = 2\n', 'utf8');
        fs.writeFileSync(agV1, 'module.exports = { runCliHook() {}, ver: 1 };\n', 'utf8');
        fs.writeFileSync(agV2, 'module.exports = { runCliHook() {}, ver: 2 };\n', 'utf8');

        fs.mkdirSync(env.hooksDir, { recursive: true });
        fs.writeFileSync(env.rehydrateScriptPath, 'ORIG_RH = 1\n', 'utf8');
        fs.writeFileSync(env.autoguardScriptPath, 'module.exports = { orig: 1 };\n', 'utf8');

        const rhOpts = {
          configDir: env.configDir,
          stateDir: env.stateDir,
          bundledScriptPath: scriptV1,
          _pythonProbe: mockPy,
          _nativeDisabled: true
        };
        const agOpts = {
          configDir: env.configDir,
          stateDir: env.stateDir,
          bundledScriptPath: agV1,
          _nodeProbe: mockNode
        };

        const rApply1 = isAsync
          ? await rehydrate.applyRehydrateAsync(rhOpts)
          : rehydrate.applyRehydrate(rhOpts);
        const aApply1 = isAsync
          ? await autoguard.applyAutoGuardAsync(agOpts)
          : autoguard.applyAutoGuard(agOpts);
        assert.equal(rApply1.ok, true);
        assert.equal(aApply1.ok, true);

        const rPreBak = env.rehydrateScriptPath + '.pre-plugin.bak';
        const aPreBak = env.autoguardScriptPath + '.pre-plugin.bak';
        assert.equal(fs.existsSync(rPreBak), true);
        assert.equal(fs.existsSync(aPreBak), true);

        const hooksBeforeDis = fileHashOrNull(env.hooksJsonPath);
        const modBeforeDis = fileHashOrNull(env.modulesJsonPath);
        const rDisFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? rehydrate.disableRehydrateAsync(rhOpts) : rehydrate.disableRehydrate(rhOpts)
        );
        assert.equal(rDisFail.ok, false);
        assert.equal(rDisFail.rolledBack, true);
        assert.equal(rDisFail.pendingRecovery, false);
        assert.equal(fileHashOrNull(env.hooksJsonPath), hooksBeforeDis);
        assert.equal(fileHashOrNull(env.modulesJsonPath), modBeforeDis);
        assert.equal(
          JSON.parse(fs.readFileSync(env.hooksJsonPath, 'utf8'))[rehydrate.HOOK_NAME].enabled,
          true
        );

        const aDisFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? autoguard.disableAutoGuardAsync(agOpts) : autoguard.disableAutoGuard(agOpts)
        );
        assert.equal(aDisFail.ok, false);
        assert.equal(aDisFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.hooksJsonPath), hooksBeforeDis);
        assert.equal(
          JSON.parse(fs.readFileSync(env.hooksJsonPath, 'utf8'))[autoguard.HOOK_NAME].enabled,
          true
        );

        assert.equal(
          (isAsync
            ? await rehydrate.disableRehydrateAsync(rhOpts)
            : rehydrate.disableRehydrate(rhOpts)
          ).ok,
          true
        );
        assert.equal(
          (isAsync
            ? await autoguard.disableAutoGuardAsync(agOpts)
            : autoguard.disableAutoGuard(agOpts)
          ).ok,
          true
        );

        const hooksWhileDis = fileHashOrNull(env.hooksJsonPath);
        const rReenableFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? rehydrate.applyRehydrateAsync(rhOpts) : rehydrate.applyRehydrate(rhOpts)
        );
        assert.equal(rReenableFail.ok, false);
        assert.equal(rReenableFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.hooksJsonPath), hooksWhileDis);

        const aReenableFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? autoguard.applyAutoGuardAsync(agOpts) : autoguard.applyAutoGuard(agOpts)
        );
        assert.equal(aReenableFail.ok, false);
        assert.equal(aReenableFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.hooksJsonPath), hooksWhileDis);

        assert.equal(
          (isAsync ? await rehydrate.applyRehydrateAsync(rhOpts) : rehydrate.applyRehydrate(rhOpts))
            .ok,
          true
        );
        assert.equal(
          (isAsync ? await autoguard.applyAutoGuardAsync(agOpts) : autoguard.applyAutoGuard(agOpts))
            .ok,
          true
        );

        const rScriptV1Hash = fileHashOrNull(env.rehydrateScriptPath);
        const aScriptV1Hash = fileHashOrNull(env.autoguardScriptPath);
        const rUpgFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync
            ? rehydrate.applyRehydrateAsync({ ...rhOpts, bundledScriptPath: scriptV2 })
            : rehydrate.applyRehydrate({ ...rhOpts, bundledScriptPath: scriptV2 })
        );
        assert.equal(rUpgFail.ok, false);
        assert.equal(rUpgFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.rehydrateScriptPath), rScriptV1Hash);

        const aUpgFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync
            ? autoguard.applyAutoGuardAsync({
                ...agOpts,
                bundledScriptPath: agV2,
                mode: 'guard_only'
              })
            : autoguard.applyAutoGuard({ ...agOpts, bundledScriptPath: agV2, mode: 'guard_only' })
        );
        assert.equal(aUpgFail.ok, false);
        assert.equal(aUpgFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.autoguardScriptPath), aScriptV1Hash);
        assert.equal(
          modulesCfg.loadModulesConfig({ stateDir: env.stateDir, bypassCache: true }).modules
            .autoguard.mode,
          'smart'
        );

        const hooksBeforeUpgWriteFail = fileHashOrNull(env.hooksJsonPath);
        const rScriptWriteFail = await withRenameFail(env.rehydrateScriptPath, () =>
          isAsync
            ? rehydrate.applyRehydrateAsync({ ...rhOpts, bundledScriptPath: scriptV2 })
            : rehydrate.applyRehydrate({ ...rhOpts, bundledScriptPath: scriptV2 })
        );
        assert.equal(rScriptWriteFail.ok, false);
        assert.equal(fileHashOrNull(env.rehydrateScriptPath), rScriptV1Hash);
        assert.equal(fileHashOrNull(env.hooksJsonPath), hooksBeforeUpgWriteFail);

        const rRestFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? rehydrate.restoreRehydrateAsync(rhOpts) : rehydrate.restoreRehydrate(rhOpts)
        );
        assert.equal(rRestFail.ok, false);
        assert.equal(rRestFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.rehydrateScriptPath), rScriptV1Hash);
        assert.equal(fs.existsSync(rPreBak), true);

        const aRestFail = await withRenameFail(env.modulesJsonPath, () =>
          isAsync ? autoguard.restoreAutoGuardAsync(agOpts) : autoguard.restoreAutoGuard(agOpts)
        );
        assert.equal(aRestFail.ok, false);
        assert.equal(aRestFail.rolledBack, true);
        assert.equal(fileHashOrNull(env.autoguardScriptPath), aScriptV1Hash);
        assert.equal(fs.existsSync(aPreBak), true);

        const extModContent =
          JSON.stringify({ thirdPartyConcurrent: { enabled: true } }, null, 2) + '\n';
        const rExtFail = await withRenameFail(
          env.modulesJsonPath,
          () =>
            isAsync ? rehydrate.disableRehydrateAsync(rhOpts) : rehydrate.disableRehydrate(rhOpts),
          () => {
            fs.writeFileSync(env.hooksJsonPath, extModContent, 'utf8');
          }
        );
        assert.equal(rExtFail.ok, false);
        assert.equal(rExtFail.rolledBack, false);
        assert.equal(rExtFail.pendingRecovery, true);
        assert.equal(fs.readFileSync(env.hooksJsonPath, 'utf8'), extModContent);
        assert.ok(rExtFail.externalModifiedFiles.includes(env.hooksJsonPath));
        assert.ok(rExtFail.affectedFiles.includes(env.hooksJsonPath));
      } finally {
        env.cleanup();
      }
    }

    const envNat = makeConfigEnv('acv-w63-g2-native-gc-');
    process.env.AG_METER_STATE_DIR = envNat.stateDir;
    try {
      const nativeBin = require('../lib/native-bin');
      const bundledSha = nativeBin.normalizedPySha256(fs.readFileSync(PY_SCRIPT));
      const ext = process.platform === 'win32' ? '.exe' : '';
      const bin1Path = path.join(envNat.root, `bin1${ext}`);
      const bin2Path = path.join(envNat.root, `bin2${ext}`);
      const bin1Buf = Buffer.from('native-bin-v1');
      const bin2Buf = Buffer.from('native-bin-v2');
      fs.writeFileSync(bin1Path, bin1Buf);
      fs.writeFileSync(bin2Path, bin2Buf);
      const bin1Name = `acv-rehydrate-${sha256Hex(bin1Buf).slice(0, 12)}${ext}`;
      const bin2Name = `acv-rehydrate-${sha256Hex(bin2Buf).slice(0, 12)}${ext}`;
      const makeInfo = (ver) => ({
        name: 'acv-native',
        protocol: nativeBin.NATIVE_PROTOCOL,
        engineVersion: ver,
        productVersion: ver,
        capabilities: [nativeBin.CAP_REHYDRATE],
        parityPins: { [rehydrate.SCRIPT_FILENAME]: bundledSha }
      });
      const baseNatOpts = {
        configDir: envNat.configDir,
        stateDir: envNat.stateDir,
        allowNativeInTest: true,
        _pythonProbe: () => ({ ok: false, command: null, executable: null, version: null }),
        _probeDeployedNative: () => ({ ok: true, info: makeInfo('1.0.0') })
      };
      const firstApply = rehydrate.applyRehydrate({
        ...baseNatOpts,
        _nativeProbe: () => ({ ok: true, path: bin1Path, info: makeInfo('1.0.0') })
      });
      assert.equal(firstApply.ok, true);
      assert.equal(fs.existsSync(path.join(envNat.hooksDir, bin1Name)), true);

      const failUpgrade = await withRenameFail(envNat.modulesJsonPath, () =>
        rehydrate.applyRehydrate({
          ...baseNatOpts,
          _nativeProbe: () => ({ ok: true, path: bin2Path, info: makeInfo('1.0.1') })
        })
      );
      assert.equal(failUpgrade.ok, false);
      assert.equal(failUpgrade.rolledBack, true);
      assert.equal(fs.existsSync(path.join(envNat.hooksDir, bin1Name)), true);
      assert.equal(fs.existsSync(path.join(envNat.hooksDir, bin2Name)), false);

      const retryUpgrade = rehydrate.applyRehydrate({
        ...baseNatOpts,
        _nativeProbe: () => ({ ok: true, path: bin2Path, info: makeInfo('1.0.1') })
      });
      assert.equal(retryUpgrade.ok, true);
      assert.equal(fs.existsSync(path.join(envNat.hooksDir, bin1Name)), false);
      assert.equal(fs.existsSync(path.join(envNat.hooksDir, bin2Name)), true);
      const hooksAfterRetry = JSON.parse(fs.readFileSync(envNat.hooksJsonPath, 'utf8'));
      assert.equal(hooksAfterRetry[rehydrate.HOOK_NAME].PreInvocation.length, 1);
    } finally {
      envNat.cleanup();
    }
  } finally {
    if (prevStateDir !== undefined) process.env.AG_METER_STATE_DIR = prevStateDir;
    else delete process.env.AG_METER_STATE_DIR;
  }
});

test('W63-3: Re-apply, upgrade, disable/re-enable and restore preserve user-appended commands and report ambiguous conflicts (10/10)', () => {
  const prevStateDir = process.env.AG_METER_STATE_DIR;
  const mockPy = () => ({ ok: true, command: 'python', executable: 'python', version: '3.12.2' });
  const mockNode = () => ({ ok: true, command: 'node', version: process.version });

  try {
    for (let round = 0; round < ROUNDS; round++) {
      const env = makeConfigEnv(`acv-w63-g3-r${round}-`);
      process.env.AG_METER_STATE_DIR = env.stateDir;
      try {
        const sibling = {
          enabled: true,
          PreInvocation: [{ type: 'command', command: 'node D:/sibling.js', timeout: 5 }]
        };
        fs.writeFileSync(env.hooksJsonPath, JSON.stringify({ sibling }, null, 2) + '\n', 'utf8');

        const rhV1 = path.join(env.root, 'rh_v1.py');
        const rhV2 = path.join(env.root, 'rh_v2.py');
        const agV1 = path.join(env.root, 'ag_v1.js');
        const agV2 = path.join(env.root, 'ag_v2.js');
        fs.writeFileSync(rhV1, 'print("{}")\n', 'utf8');
        fs.writeFileSync(rhV2, 'print("{}")\nUPG = 2\n', 'utf8');
        fs.writeFileSync(agV1, 'module.exports = { runCliHook() {}, v: 1 };\n', 'utf8');
        fs.writeFileSync(agV2, 'module.exports = { runCliHook() {}, v: 2 };\n', 'utf8');

        const rhOpts = {
          configDir: env.configDir,
          stateDir: env.stateDir,
          bundledScriptPath: rhV1,
          _pythonProbe: mockPy,
          _nativeDisabled: true
        };
        const agOpts = {
          configDir: env.configDir,
          stateDir: env.stateDir,
          bundledScriptPath: agV1,
          _nodeProbe: mockNode
        };

        assert.equal(rehydrate.applyRehydrate(rhOpts).ok, true);
        assert.equal(autoguard.applyAutoGuard(agOpts).ok, true);

        const userSameBasePre = {
          type: 'command',
          command: 'python -X utf8 D:/project/hooks/rehydrate_after_compact.py',
          timeout: 6
        };
        const userAmbiguousPre = {
          type: 'command',
          command: 'python rehydrate_after_compact.py',
          timeout: 6
        };
        const userAgCheck = {
          type: 'command',
          command: 'node D:/project/check.js',
          timeout: 6
        };
        const userAgSecondGroup = {
          matcher: 'custom_tool',
          hooks: [{ type: 'command', command: 'node D:/project/other-group.js', timeout: 4 }],
          customGroupTag: 'keep-me'
        };
        const userAgAmbiguous = {
          type: 'command',
          command: 'node auto_guard_hook.js',
          timeout: 6
        };

        const hooksData = JSON.parse(fs.readFileSync(env.hooksJsonPath, 'utf8'));
        hooksData[rehydrate.HOOK_NAME].PreInvocation.push(userSameBasePre, userAmbiguousPre);
        hooksData[autoguard.HOOK_NAME].PreToolUse[0].hooks.push(userAgCheck, userAgAmbiguous);
        hooksData[autoguard.HOOK_NAME].PreToolUse.push(userAgSecondGroup);
        hooksData[autoguard.HOOK_NAME].PostToolUse = [
          { type: 'command', command: 'node D:/project/post.js', timeout: 5 }
        ];
        hooksData[autoguard.HOOK_NAME].customMeta = { owner: 'user' };
        fs.writeFileSync(env.hooksJsonPath, JSON.stringify(hooksData, null, 2) + '\n', 'utf8');

        const rhReapply = rehydrate.applyRehydrate(rhOpts);
        assert.equal(rhReapply.ok, true);
        assert.equal(rhReapply.unmanagedConflicts.length, 1);
        assert.equal(rhReapply.unmanagedConflicts[0].command, userAmbiguousPre.command);

        const agReapply = autoguard.applyAutoGuard(agOpts);
        assert.equal(agReapply.ok, true);
        assert.equal(agReapply.unmanagedConflicts.length, 1);
        assert.equal(agReapply.unmanagedConflicts[0].command, userAgAmbiguous.command);

        assert.equal(rehydrate.applyRehydrate({ ...rhOpts, bundledScriptPath: rhV2 }).ok, true);
        assert.equal(autoguard.applyAutoGuard({ ...agOpts, bundledScriptPath: agV2 }).ok, true);

        assert.equal(rehydrate.disableRehydrate(rhOpts).ok, true);
        assert.equal(rehydrate.applyRehydrate({ ...rhOpts, bundledScriptPath: rhV2 }).ok, true);
        assert.equal(autoguard.disableAutoGuard(agOpts).ok, true);
        assert.equal(autoguard.applyAutoGuard({ ...agOpts, bundledScriptPath: agV2 }).ok, true);

        const hooksEnabled = JSON.parse(fs.readFileSync(env.hooksJsonPath, 'utf8'));
        assert.deepEqual(hooksEnabled.sibling, sibling);
        assert.equal(hooksEnabled[rehydrate.HOOK_NAME].PreInvocation.length, 3);
        assert.deepEqual(hooksEnabled[rehydrate.HOOK_NAME].PreInvocation[1], userSameBasePre);
        assert.deepEqual(hooksEnabled[rehydrate.HOOK_NAME].PreInvocation[2], userAmbiguousPre);

        const agEntryEn = hooksEnabled[autoguard.HOOK_NAME];
        assert.equal(agEntryEn.PreToolUse.length, 2);
        assert.equal(agEntryEn.PreToolUse[0].matcher, autoguard.TOOL_MATCHER);
        assert.equal(agEntryEn.PreToolUse[0].hooks.length, 3);
        assert.deepEqual(agEntryEn.PreToolUse[0].hooks[1], userAgCheck);
        assert.deepEqual(agEntryEn.PreToolUse[0].hooks[2], userAgAmbiguous);
        assert.deepEqual(agEntryEn.PreToolUse[1], userAgSecondGroup);
        assert.deepEqual(agEntryEn.PostToolUse, [
          { type: 'command', command: 'node D:/project/post.js', timeout: 5 }
        ]);
        assert.deepEqual(agEntryEn.customMeta, { owner: 'user' });

        assert.equal(rehydrate.restoreRehydrate({ ...rhOpts, bundledScriptPath: rhV2 }).ok, true);
        assert.equal(autoguard.restoreAutoGuard({ ...agOpts, bundledScriptPath: agV2 }).ok, true);

        const hooksAfterRestore = JSON.parse(fs.readFileSync(env.hooksJsonPath, 'utf8'));
        assert.deepEqual(hooksAfterRestore.sibling, sibling);
        assert.deepEqual(hooksAfterRestore[rehydrate.HOOK_NAME].PreInvocation, [
          userSameBasePre,
          userAmbiguousPre
        ]);
        assert.equal(fs.existsSync(env.rehydrateScriptPath), false);

        const agEntryRest = hooksAfterRestore[autoguard.HOOK_NAME];
        assert.equal(agEntryRest.PreToolUse.length, 2);
        assert.equal(agEntryRest.PreToolUse[0].matcher, autoguard.TOOL_MATCHER);
        assert.deepEqual(agEntryRest.PreToolUse[0].hooks, [userAgCheck, userAgAmbiguous]);
        assert.deepEqual(agEntryRest.PreToolUse[1], userAgSecondGroup);
        assert.deepEqual(agEntryRest.PostToolUse, [
          { type: 'command', command: 'node D:/project/post.js', timeout: 5 }
        ]);
        assert.deepEqual(agEntryRest.customMeta, { owner: 'user' });
        assert.equal(fs.existsSync(env.autoguardScriptPath), false);
        assert.equal(autoguard.getAutoGuardStatus(agOpts).status, 'not_installed');
      } finally {
        env.cleanup();
      }
    }
  } finally {
    if (prevStateDir !== undefined) process.env.AG_METER_STATE_DIR = prevStateDir;
    else delete process.env.AG_METER_STATE_DIR;
  }
});

test('W63-4: Unterminated full-log tails match across Python and Rust including waits and completion (10/10)', () => {
  const pyBin = resolvePythonBin();
  const rustBin = resolveRustBin();
  assert.ok(pyBin && rustBin);
  const s1 = makeS1Content();
  const s1NoLf = s1.subarray(0, s1.length - 1);
  const s1CrOnly = Buffer.concat([s1NoLf, Buffer.from('\r', 'utf8')]);
  const emojiPartial = Buffer.concat([
    s1,
    Buffer.from('\n\r\n{"step_index":2,"type":"USER_INPUT","content":"', 'utf8'),
    Buffer.from('🙂', 'utf8').subarray(0, 2)
  ]);

  for (let round = 0; round < ROUNDS; round++) {
    for (const [label, fullInit, fullFinal] of [
      ['missing_lf', s1NoLf, s1],
      ['cr_only', s1CrOnly, s1]
    ]) {
      const sbP = makeSessionSandbox(`acv-w63-g4-py-${label}-r${round}-`);
      const sbR = makeSessionSandbox(`acv-w63-g4-rs-${label}-r${round}-`);
      try {
        fs.writeFileSync(sbP.transcriptPath, s1);
        fs.writeFileSync(sbP.fullPath, fullInit);
        fs.writeFileSync(sbR.transcriptPath, s1);
        fs.writeFileSync(sbR.fullPath, fullInit);

        const p1 = runRehydrateSync('python', pyBin, sbP.transcriptPath);
        const r1 = runRehydrateSync('rust', rustBin, sbR.transcriptPath);
        assert.equal(p1.stdoutBuf.length, 3);
        assert.equal(r1.stdoutBuf.length, 3);
        assert.equal(p1.hash16, r1.hash16);

        const stP1 = JSON.parse(fs.readFileSync(sbP.statePath, 'utf8'));
        const stR1 = JSON.parse(fs.readFileSync(sbR.statePath, 'utf8'));
        assert.equal(stP1.pending_cp_token, '1:d2212d4a2c2b');
        assert.equal(stR1.pending_cp_token, '1:d2212d4a2c2b');
        assert.equal(stP1.missing_waits['1:d2212d4a2c2b'], 1);
        assert.equal(stR1.missing_waits['1:d2212d4a2c2b'], 1);
        assert.equal(Object.hasOwn(stP1, 'done_cp_token'), false);
        assert.equal(Object.hasOwn(stR1, 'done_cp_token'), false);

        fs.writeFileSync(sbP.fullPath, fullFinal);
        fs.writeFileSync(sbR.fullPath, fullFinal);

        const p2 = runRehydrateSync('python', pyBin, sbP.transcriptPath);
        const r2 = runRehydrateSync('rust', rustBin, sbR.transcriptPath);
        assert.equal(p2.stdoutBuf.length, 636);
        assert.equal(r2.stdoutBuf.length, 636);
        assert.equal(p2.hash16, '10b490f33ab40d9d');
        assert.equal(r2.hash16, '10b490f33ab40d9d');

        const p3 = runRehydrateSync('python', pyBin, sbP.transcriptPath);
        const r3 = runRehydrateSync('rust', rustBin, sbR.transcriptPath);
        assert.equal(p3.stdoutBuf.length, 3);
        assert.equal(r3.stdoutBuf.length, 3);
      } finally {
        sbP.cleanup();
        sbR.cleanup();
      }
    }

    const sbMidP = makeSessionSandbox(`acv-w63-g4-mid-py-r${round}-`);
    const sbMidR = makeSessionSandbox(`acv-w63-g4-mid-rs-r${round}-`);
    try {
      fs.writeFileSync(sbMidP.transcriptPath, emojiPartial);
      fs.writeFileSync(sbMidP.fullPath, emojiPartial);
      fs.writeFileSync(sbMidR.transcriptPath, emojiPartial);
      fs.writeFileSync(sbMidR.fullPath, emojiPartial);

      const pMid = runRehydrateSync('python', pyBin, sbMidP.transcriptPath);
      const rMid = runRehydrateSync('rust', rustBin, sbMidR.transcriptPath);
      assert.equal(pMid.hash16, rMid.hash16);
      const stP = stripTimingTelemetry(JSON.parse(fs.readFileSync(sbMidP.statePath, 'utf8')));
      const stR = stripTimingTelemetry(JSON.parse(fs.readFileSync(sbMidR.statePath, 'utf8')));
      assert.equal(stP.checked_offset, 250);
      assert.equal(stR.checked_offset, 250);
      assert.equal(stP.last_telemetry.scanned_bytes, 250);
      assert.equal(stR.last_telemetry.scanned_bytes, 250);
    } finally {
      sbMidP.cleanup();
      sbMidR.cleanup();
    }

    const sbCapP = makeSessionSandbox(`acv-w63-g4-cap-py-r${round}-`);
    const sbCapR = makeSessionSandbox(`acv-w63-g4-cap-rs-r${round}-`);
    try {
      fs.writeFileSync(sbCapP.transcriptPath, s1);
      fs.writeFileSync(sbCapP.fullPath, Buffer.from('{"step_index":0,"type":"USER_INPUT"', 'utf8'));
      fs.writeFileSync(sbCapR.transcriptPath, s1);
      fs.writeFileSync(sbCapR.fullPath, Buffer.from('{"step_index":0,"type":"USER_INPUT"', 'utf8'));
      for (let w = 1; w <= 3; w++) {
        assert.equal(runRehydrateSync('python', pyBin, sbCapP.transcriptPath).stdoutBuf.length, 3);
        assert.equal(runRehydrateSync('rust', rustBin, sbCapR.transcriptPath).stdoutBuf.length, 3);
        assert.equal(
          JSON.parse(fs.readFileSync(sbCapP.statePath, 'utf8')).missing_waits['1:d2212d4a2c2b'],
          w
        );
        assert.equal(
          JSON.parse(fs.readFileSync(sbCapR.statePath, 'utf8')).missing_waits['1:d2212d4a2c2b'],
          w
        );
      }
      assert.equal(runRehydrateSync('python', pyBin, sbCapP.transcriptPath).stdoutBuf.length, 3);
      assert.equal(runRehydrateSync('rust', rustBin, sbCapR.transcriptPath).stdoutBuf.length, 3);
      assert.equal(
        JSON.parse(fs.readFileSync(sbCapP.statePath, 'utf8')).done_cp_token,
        '1:d2212d4a2c2b'
      );
      assert.equal(
        JSON.parse(fs.readFileSync(sbCapR.statePath, 'utf8')).done_cp_token,
        '1:d2212d4a2c2b'
      );
    } finally {
      sbCapP.cleanup();
      sbCapR.cleanup();
    }
  }
});

test('W63-5: Cross-engine Windows 64-bit identity preserves 6-round alternating delta scans and safely falls back on anomalies (10/10)', () => {
  const pyBin = resolvePythonBin();
  const rustBin = resolveRustBin();
  assert.ok(pyBin && rustBin);
  const s1 = makeS1Content();

  function makeNextPair(userStep, cpStep) {
    const uLine = JSON.stringify({
      step_index: userStep,
      type: 'USER_INPUT',
      content: `${'B'.repeat(95)}🙂中${userStep}`
    });
    const mm = String(cpStep).padStart(2, '0');
    const cLine = JSON.stringify({
      step_index: cpStep,
      type: 'CHECKPOINT',
      content: 'Compacted',
      created_at: `2026-12-26T08:${mm}:00Z`
    });
    return Buffer.from(`${uLine}\n${cLine}\n`, 'utf8');
  }

  for (let round = 0; round < ROUNDS; round++) {
    const sbRef = makeSessionSandbox(`acv-w63-g5-ref-r${round}-`);
    const sbAltPR = makeSessionSandbox(`acv-w63-g5-pr-r${round}-`);
    const sbAltRP = makeSessionSandbox(`acv-w63-g5-rp-r${round}-`);
    try {
      for (const sb of [sbRef, sbAltPR, sbAltRP]) {
        fs.writeFileSync(sb.transcriptPath, s1);
        fs.writeFileSync(sb.fullPath, s1);
      }
      const ref0 = runRehydrateSync('python', pyBin, sbRef.transcriptPath);
      const pr0 = runRehydrateSync('python', pyBin, sbAltPR.transcriptPath);
      const rp0 = runRehydrateSync('rust', rustBin, sbAltRP.transcriptPath);
      assert.equal(pr0.hash16, ref0.hash16);
      assert.equal(rp0.hash16, ref0.hash16);

      const stPR0 = JSON.parse(fs.readFileSync(sbAltPR.statePath, 'utf8'));
      const stRP0 = JSON.parse(fs.readFileSync(sbAltRP.statePath, 'utf8'));
      assert.equal(stPR0.checked_dev, stRP0.checked_dev);
      assert.equal(stPR0.full_scan_dev, stRP0.full_scan_dev);
      assert.equal(stPR0.done_cp_t_dev, stRP0.done_cp_t_dev);

      for (let turn = 1; turn <= 5; turn++) {
        const chunk = makeNextPair(turn * 2, turn * 2 + 1);
        for (const sb of [sbRef, sbAltPR, sbAltRP]) {
          fs.appendFileSync(sb.transcriptPath, chunk);
          fs.appendFileSync(sb.fullPath, chunk);
        }
        const engPR = turn % 2 === 1 ? 'rust' : 'python';
        const engRP = turn % 2 === 1 ? 'python' : 'rust';
        const refRes = runRehydrateSync('python', pyBin, sbRef.transcriptPath);
        const prRes = runRehydrateSync(
          engPR,
          engPR === 'python' ? pyBin : rustBin,
          sbAltPR.transcriptPath
        );
        const rpRes = runRehydrateSync(
          engRP,
          engRP === 'python' ? pyBin : rustBin,
          sbAltRP.transcriptPath
        );

        assert.equal(prRes.hash16, refRes.hash16);
        assert.equal(rpRes.hash16, refRes.hash16);
        assert.equal(prRes.stdoutBuf.equals(refRes.stdoutBuf), true);
        assert.equal(rpRes.stdoutBuf.equals(refRes.stdoutBuf), true);

        const stRef = JSON.parse(fs.readFileSync(sbRef.statePath, 'utf8'));
        const stPR = JSON.parse(fs.readFileSync(sbAltPR.statePath, 'utf8'));
        const stRP = JSON.parse(fs.readFileSync(sbAltRP.statePath, 'utf8'));
        assert.equal(stPR.last_telemetry.scan_mode, 'delta');
        assert.equal(stRP.last_telemetry.scan_mode, 'delta');
        assert.equal(stPR.last_telemetry.scanned_bytes, stRef.last_telemetry.scanned_bytes);
        assert.equal(stRP.last_telemetry.scanned_bytes, stRef.last_telemetry.scanned_bytes);
        assert.equal(stPR.checked_dev, stRP.checked_dev);
        assert.equal(stPR.full_scan_dev, stRP.full_scan_dev);
        assert.equal(
          prRes.json.injectSteps[0].systemMessage.systemMessage.includes('Original Session Goal'),
          refRes.json.injectSteps[0].systemMessage.systemMessage.includes('Original Session Goal')
        );
      }
    } finally {
      sbRef.cleanup();
      sbAltPR.cleanup();
      sbAltRP.cleanup();
    }
  }

  for (const engine of ['python', 'rust']) {
    const bin = engine === 'python' ? pyBin : rustBin;
    const sbFallback = makeSessionSandbox(`acv-w63-g5-fb-${engine}-`);
    try {
      fs.writeFileSync(sbFallback.transcriptPath, s1);
      fs.writeFileSync(sbFallback.fullPath, s1);
      runRehydrateSync(engine, bin, sbFallback.transcriptPath);

      const st = JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8'));
      const origDev = st.full_scan_dev;
      const low32Dev = Number(BigInt(origDev) & 0xffffffffn);
      const diffHighDev = Number(
        (BigInt(origDev) & 0xffffffffn) |
          (0x123400000000n ^ (BigInt(origDev) & 0xffffffff00000000n))
      );

      const chunk2 = makeNextPair(2, 3);
      fs.appendFileSync(sbFallback.transcriptPath, chunk2);
      fs.appendFileSync(sbFallback.fullPath, chunk2);

      st.full_scan_dev = diffHighDev === origDev ? origDev + 0x100000000 : diffHighDev;
      fs.writeFileSync(sbFallback.statePath, JSON.stringify(st, null, 2) + '\n');
      runRehydrateSync(engine, bin, sbFallback.transcriptPath);
      const stAfterHigh = JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8'));
      assert.equal(stAfterHigh.last_telemetry.scan_mode, 'full');
      assert.equal(stAfterHigh.full_scan_dev, origDev);

      if (process.platform === 'win32' && low32Dev !== origDev) {
        const chunk3 = makeNextPair(4, 5);
        fs.appendFileSync(sbFallback.transcriptPath, chunk3);
        fs.appendFileSync(sbFallback.fullPath, chunk3);
        stAfterHigh.full_scan_dev = low32Dev;
        fs.writeFileSync(sbFallback.statePath, JSON.stringify(stAfterHigh, null, 2) + '\n');
        runRehydrateSync(engine, bin, sbFallback.transcriptPath);
        const stAfterLegacy = JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8'));
        assert.equal(stAfterLegacy.last_telemetry.scan_mode, 'full');
        assert.equal(stAfterLegacy.full_scan_dev, origDev);

        const chunk4 = makeNextPair(6, 7);
        fs.appendFileSync(sbFallback.transcriptPath, chunk4);
        fs.appendFileSync(sbFallback.fullPath, chunk4);
        runRehydrateSync(engine, bin, sbFallback.transcriptPath);
        const stAfterDelta = JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8'));
        assert.equal(stAfterDelta.last_telemetry.scan_mode, 'delta');
      }

      const stBeforeDigest = JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8'));
      const chunk5 = makeNextPair(8, 9);
      fs.appendFileSync(sbFallback.transcriptPath, chunk5);
      fs.appendFileSync(sbFallback.fullPath, chunk5);
      stBeforeDigest.full_scan_digest = 'deadbeefdeadbeefdeadbeefdeadbeef';
      fs.writeFileSync(sbFallback.statePath, JSON.stringify(stBeforeDigest, null, 2) + '\n');
      runRehydrateSync(engine, bin, sbFallback.transcriptPath);
      assert.equal(
        JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8')).last_telemetry.scan_mode,
        'full'
      );

      const chunk6 = makeNextPair(10, 11);
      const replacedFull = Buffer.concat([fs.readFileSync(sbFallback.fullPath), chunk6]);
      fs.appendFileSync(sbFallback.transcriptPath, chunk6);
      const tmpFull = sbFallback.fullPath + '.new';
      fs.writeFileSync(tmpFull, replacedFull);
      fs.renameSync(tmpFull, sbFallback.fullPath);
      runRehydrateSync(engine, bin, sbFallback.transcriptPath);
      assert.equal(
        JSON.parse(fs.readFileSync(sbFallback.statePath, 'utf8')).last_telemetry.scan_mode,
        'full'
      );
    } finally {
      sbFallback.cleanup();
    }
  }
});

test('W63-6: Delegated brief truncation respects 2400B budget, UTF-8 boundaries, and byte-exact parity (10/10)', () => {
  const pyBin = resolvePythonBin();
  const rustBin = resolveRustBin();
  assert.ok(pyBin && rustBin);

  const cases = [
    {
      name: 'single_backtick',
      body: `\`PLAN.md\` ${'中'.repeat(1700)}END`,
      checkPrefix: 'PLAN.md'
    },
    { name: 'single_tilde', body: `~PLAN.md~ ${'中'.repeat(1700)}END`, checkPrefix: 'PLAN.md' },
    {
      name: 'triple_backtick',
      body: `\`\`\`python ${'中'.repeat(1700)}END`,
      checkPrefix: '```python'
    },
    { name: 'triple_tilde', body: `~~~txt ${'中'.repeat(1700)}END`, checkPrefix: '~~~txt' },
    {
      name: 'real_multiline_fence',
      body: `Start:\n\`\`\`js\n${'const row = "中🙂";\n'.repeat(160)}\`\`\`\nTail END`
    },
    {
      name: 'plain_control',
      body: `${'a'.repeat(1599)}🙂${'中'.repeat(200)}🙂${'z'.repeat(598)}`,
      expectedStdoutBytes: 4947,
      expectedHash16: '4ccb2f6063dc4cca'
    },
    {
      name: 'utf8_boundary_cjk_emoji',
      body: `${'x'.repeat(1598)}🙂${'中'.repeat(400)}🙂${'y'.repeat(597)}END`
    }
  ];

  for (const tc of cases) {
    const sysLine = JSON.stringify({
      step_index: 0,
      type: 'SYSTEM_MESSAGE',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-26T08:00:00Z sender=worker-alpha priority=MESSAGE_PRIORITY_HIGH content=${tc.body}\n</SYSTEM_MESSAGE>`
    });
    const cpLine = JSON.stringify({
      step_index: 1,
      type: 'CHECKPOINT',
      content: 'Compacted',
      created_at: '2026-12-26T08:01:00Z'
    });
    const logBuf = Buffer.from(`${sysLine}\n${cpLine}\n`, 'utf8');

    for (let round = 0; round < ROUNDS; round++) {
      const sbP = makeSessionSandbox(`acv-w63-g6-py-${tc.name}-r${round}-`);
      const sbR = makeSessionSandbox(`acv-w63-g6-rs-${tc.name}-r${round}-`);
      try {
        fs.writeFileSync(sbP.transcriptPath, logBuf);
        fs.writeFileSync(sbP.fullPath, logBuf);
        fs.writeFileSync(sbR.transcriptPath, logBuf);
        fs.writeFileSync(sbR.fullPath, logBuf);

        const pRes = runRehydrateSync('python', pyBin, sbP.transcriptPath);
        const rRes = runRehydrateSync('rust', rustBin, sbR.transcriptPath);
        assert.equal(
          pRes.stdoutBuf.equals(rRes.stdoutBuf),
          true,
          `${tc.name} round ${round} mismatch`
        );
        assert.equal(pRes.hash16, rRes.hash16);

        if (tc.expectedStdoutBytes) {
          assert.equal(pRes.stdoutBuf.length, tc.expectedStdoutBytes);
          assert.equal(pRes.hash16, tc.expectedHash16);
        }

        const stP = JSON.parse(fs.readFileSync(sbP.statePath, 'utf8'));
        const stR = JSON.parse(fs.readFileSync(sbR.statePath, 'utf8'));
        assert.equal(stP.latest_user_prompt, stR.latest_user_prompt);
        const promptBytes = Buffer.byteLength(stP.latest_user_prompt, 'utf8');
        assert.ok(promptBytes <= 2400, `${tc.name} promptBytes=${promptBytes} > 2400`);
        assert.equal(stP.latest_user_prompt.includes('\uFFFD'), false);
        assert.equal(openFenceCheck(stP.latest_user_prompt), '');
        if (tc.body.endsWith('END')) {
          assert.ok(stP.latest_user_prompt.includes('END'));
        }
        if (tc.checkPrefix) {
          const count = stP.latest_user_prompt.split(tc.checkPrefix).length - 1;
          assert.equal(count, 1, `${tc.name} duplicated prefix count=${count}`);
        }
      } finally {
        sbP.cleanup();
        sbR.cleanup();
      }
    }
  }
});

test('W63-7: POSIX hook commands preserve literal backslashes and special characters without cross-claiming sibling paths (10/10)', () => {
  const bashBin = resolveBashBin();
  assert.ok(bashBin, 'POSIX bash must be available to verify shell argument fidelity');

  const pathSamples = [
    '/tmp/audit\\team/hooks/rehydrate_after_compact.py',
    "/tmp/audit\\team 中文 & 'quote' dir/hooks/rehydrate_after_compact.py"
  ];
  const agSamples = [
    '/tmp/audit\\team/hooks/auto_guard_hook.js',
    "/tmp/audit\\team 中文 & 'quote' dir/hooks/auto_guard_hook.js"
  ];

  function capturePosixArgs(cmdStr) {
    const script = `capture() { for a in "$@"; do printf '%s\\0' "$a"; done; }\ncapture_cmd() { eval "capture $1"; }\n${cmdStr}\n`;
    const res = spawnSync(bashBin, ['-c', script], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(res.status, 0, res.stderr);
    const parts = res.stdout.split('\0');
    if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop();
    return parts;
  }

  function captureLastPosixArg(cmdStr) {
    const args = capturePosixArgs(cmdStr);
    return args.length > 0 ? args[args.length - 1] : '';
  }

  for (let round = 0; round < ROUNDS; round++) {
    for (const sp of pathSamples) {
      const pyCmd = rehydrate.buildHookCommand('capture', sp, 'linux');
      assert.equal(captureLastPosixArg(pyCmd), sp);
      assert.equal(rehydrate.commandTargetsScript(pyCmd, sp, 'linux'), true);
      const slashSibling = sp.replace(/\\/g, '/');
      assert.equal(rehydrate.commandTargetsScript(pyCmd, slashSibling, 'linux'), false);

      const natBin = path.posix.join(path.posix.dirname(sp), 'acv-rehydrate-0123456789ab');
      const natCmd = rehydrate.buildNativeHookCommand(natBin, 'rehydrate', sp, 'linux');
      const natArgs = capturePosixArgs(`capture ${natCmd}`);
      assert.equal(natArgs.length, 5);
      assert.equal(natArgs[0], natBin);
      assert.equal(natArgs[1], 'hook');
      assert.equal(natArgs[2], 'rehydrate');
      assert.equal(natArgs[3], '--script');
      assert.equal(natArgs[4], sp);
      assert.equal(rehydrate.commandTargetsScript(natCmd, sp, 'linux'), true);
      assert.equal(rehydrate.commandTargetsScript(natCmd, slashSibling, 'linux'), false);
    }

    for (const sp of agSamples) {
      const agCmd = autoguard.buildAutoGuardHookCommand('capture', sp, 'linux');
      assert.equal(captureLastPosixArg(agCmd), sp);
      assert.equal(rehydrate.commandTargetsScript(agCmd, sp, 'linux'), true);
      const slashSibling = sp.replace(/\\/g, '/');
      assert.equal(rehydrate.commandTargetsScript(agCmd, slashSibling, 'linux'), false);
    }
  }
});
