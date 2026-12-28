'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const meterMain = require('../lib/meter-main');
const meterEnhance = require('../lib/meter-enhance');
const collector = require('../lib/meter-collector');
const storage = require('../lib/meter-storage');
const uiFeedback = require('../src/renderer/ui-feedback');
const sidebarRecent = require('../src/renderer/sidebar-recent');
const composerDrafts = require('../src/renderer/composer-drafts');

const ROOT = path.resolve(__dirname, '..');

function mkTmpDir(t, prefix = 'ag-w71-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  return dir;
}

test('W71 P0-1: verifyLsRpcReadyOnPort verifies real ConnectRPC server via daemon CSRF when GET / returns 404 and respects rpcProbeTimeoutMs', async (t) => {
  const expectedToken = 'w71-daemon-csrf-token-9988';
  const receivedHeaders = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    if (
      req.method === 'POST' &&
      req.url === '/exa.language_server_pb.LanguageServerService/GetWorkingDirectories'
    ) {
      receivedHeaders.push(req.headers['x-codeium-csrf-token']);
      if (req.headers['x-codeium-csrf-token'] === expectedToken) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workingDirectories: [] }));
        return;
      }
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    try {
      server.close();
    } catch {}
  });
  const port = server.address().port;

  const tmp = mkTmpDir(t, 'ag-w71-daemon-');
  const daemonDir = path.join(tmp, 'daemon');
  fs.mkdirSync(daemonDir, { recursive: true });
  fs.writeFileSync(
    path.join(daemonDir, 'ls_new.json'),
    JSON.stringify({
      pid: process.pid,
      httpPort: port,
      csrfToken: expectedToken
    }),
    'utf8'
  );

  const readyOk = await meterMain.verifyLsRpcReadyOnPort(port, {
    daemonDir,
    newPid: process.pid,
    rpcProbeTimeoutMs: 800
  });
  assert.equal(readyOk, true);
  assert.ok(receivedHeaders.includes(expectedToken));

  const hangSockets = new Set();
  const hangServer = http.createServer((req) => {
    hangSockets.add(req.socket);
  });
  await new Promise((resolve) => hangServer.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const s of hangSockets) {
      try {
        s.destroy();
      } catch {}
    }
    try {
      hangServer.close();
    } catch {}
  });
  const hangPort = hangServer.address().port;

  const t0 = Date.now();
  const hangRes = await meterMain.verifyLsRpcReadyOnPort(hangPort, {
    rpcProbeTimeoutMs: 300,
    _discoverLiveDaemonHubs: () => [],
    authBootstrap: null
  });
  const elapsed = Date.now() - t0;
  assert.equal(hangRes, false);
  assert.ok(elapsed < 3500, `expected fast probe timeout, got ${elapsed}ms`);
});

test('W71 P0-2: EPERM never counts as alive, exited handle aborts escalation, and stale/reused daemon PID is rejected', async () => {
  const epermErr = Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
  assert.equal(
    meterEnhance.isProcessPidAliveSafe(54321, {
      _kill: () => {
        throw epermErr;
      }
    }),
    false
  );

  const execCalls = [];
  await meterMain.terminateSingleHostLsPidGracefullyAsync(
    {
      pid: 11111,
      exitCode: 0,
      signalCode: null,
      kill: () => {
        execCalls.push('proc.kill');
      }
    },
    11111,
    {
      platform: 'win32',
      _execFile: (cmd, args, _opts, cb) => {
        execCalls.push([cmd, args]);
        cb(null, '');
      }
    }
  );
  assert.equal(execCalls.length, 0);

  const winForceCalls = [];
  await meterMain.terminateSingleHostLsPidGracefullyAsync(
    { pid: 22222, exitCode: null, signalCode: null },
    22222,
    {
      platform: 'win32',
      gracefulWaitMs: 30,
      _kill: () => {
        throw epermErr;
      },
      _execFile: (cmd, args, _opts, cb) => {
        winForceCalls.push(args);
        cb(new Error('access denied'), '');
      }
    }
  );
  assert.equal(
    winForceCalls.some((a) => a.includes('/F')),
    false
  );

  const posixSignals = [];
  await meterMain.terminateSingleHostLsPidGracefullyAsync(
    { pid: 33333, exitCode: null, signalCode: null, kill: (sig) => posixSignals.push(sig) },
    33333,
    {
      platform: 'linux',
      gracefulWaitMs: 20,
      _kill: (_p, sig) => {
        if (sig === 0) return true;
        posixSignals.push(sig);
        return true;
      },
      _verifyPidIdentity: () => false
    }
  );
  assert.equal(posixSignals.includes('SIGKILL'), false);

  const now = Date.now();
  const stalePid = meterMain.resolveOriginDaemonLsPid('http://127.0.0.1:41234', {
    now,
    maxDaemonAgeMs: 60000,
    _discoverLiveDaemonHubs: () => [
      { origin: 'http://127.0.0.1:41234', pid: 44444, mtimeMs: now - 120000 }
    ],
    _isPidAlive: () => true,
    _verifyPidIdentity: () => true
  });
  assert.equal(stalePid, null);

  const mismatchedIdentityPid = meterMain.resolveOriginDaemonLsPid('http://127.0.0.1:41234', {
    now,
    _discoverLiveDaemonHubs: () => [
      { origin: 'http://127.0.0.1:41234', pid: 44445, mtimeMs: now - 1000 }
    ],
    _isPidAlive: () => true,
    _verifyPidIdentity: () => false
  });
  assert.equal(mismatchedIdentityPid, null);

  const validPid = meterMain.resolveOriginDaemonLsPid('http://127.0.0.1:41234', {
    now,
    _discoverLiveDaemonHubs: () => [
      { origin: 'http://127.0.0.1:41234', pid: 44446, mtimeMs: now - 1000 }
    ],
    _isPidAlive: () => true,
    _verifyPidIdentity: () => true
  });
  assert.equal(validPid, 44446);
});

test('W71 P0-3: Pending-Send Vault obeys switches, purges on TTL/confirm/clearAll/dispose, and guards localStorage quota', async (t) => {
  const tmp = mkTmpDir(t, 'ag-w71-vault-');
  const agDir = path.join(tmp, '.antigravity');
  fs.mkdirSync(agDir, { recursive: true });
  const storeOpts = { agDir };

  const disabledSave = collector.handleComposerDraftsAction(
    { action: 'save', scopeKey: 'vault:11111111-1111-4111-8111-111111111111', text: 'secret' },
    storeOpts
  );
  assert.equal(disabledSave.ok, false);
  assert.equal(disabledSave.error, 'disabled');

  const disabledAttach = collector.handleComposerDraftFile(
    {
      action: 'attach',
      scopeKey: 'vault:11111111-1111-4111-8111-111111111111',
      name: 'a.png',
      data: Buffer.from([1, 2, 3])
    },
    storeOpts
  );
  assert.equal(disabledAttach.ok, false);
  assert.equal(disabledAttach.error, 'disabled');

  let curNow = 1766700000000;
  const memStore = new Map();
  let maxStorageBytes = 1024 * 1024;
  const storageShim = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => {
      const str = String(v);
      if (Buffer.byteLength(str, 'utf8') > maxStorageBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      memStore.set(k, str);
    },
    removeItem: (k) => memStore.delete(k)
  };
  const deletedRemoteScopes = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const addL = (m, ev, fn) => {
    if (!m.has(ev)) m.set(ev, []);
    m.get(ev).push(fn);
  };
  const remL = (m, ev, fn) => {
    const a = m.get(ev);
    if (a) {
      const i = a.indexOf(fn);
      if (i >= 0) a.splice(i, 1);
    }
  };
  const emitL = (m, ev) => {
    for (const fn of (m.get(ev.type) || []).slice()) fn(ev);
  };
  const makeNode = (tag) => {
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      children: [],
      style: {},
      textContent: '',
      className: '',
      isConnected: true,
      parentElement: null,
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => {
        el.children.push(c);
        return c;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({
        width: 300,
        height: 50,
        top: 100,
        bottom: 150,
        left: 10,
        right: 310
      })
    };
    return el;
  };
  const cid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const editorEl = makeNode('div');
  editorEl.isContentEditable = true;
  editorEl.offsetWidth = 300;
  editorEl.offsetHeight = 50;
  editorEl.textContent = 'Normal send message to auto-purge';
  editorEl.setAttribute('contenteditable', 'true');
  editorEl.setAttribute('role', 'textbox');
  editorEl.setAttribute('data-lexical-editor', 'true');
  editorEl.matches = (sel) => /contenteditable|textbox|lexical/i.test(String(sel || ''));
  const composerBox = makeNode('div');
  composerBox.className = 'surface-composer';
  composerBox.setAttribute('data-testid', 'agent-input-box');
  composerBox.matches = (sel) => /surface-composer|agent-input-box/.test(String(sel || ''));
  composerBox.closest = (sel) =>
    /surface-composer|agent-input-box/.test(String(sel || '')) ? composerBox : null;
  composerBox.querySelectorAll = (sel) =>
    /contenteditable|textbox|lexical/i.test(String(sel || '')) ? [editorEl] : [];
  composerBox.querySelector = (sel) =>
    /contenteditable|textbox|lexical/i.test(String(sel || '')) ? editorEl : null;
  editorEl.closest = (sel) =>
    /surface-composer|agent-input-box/.test(String(sel || '')) ? composerBox : null;
  const doc = {
    nodeType: 9,
    activeElement: editorEl,
    body: makeNode('body'),
    head: makeNode('head'),
    documentElement: makeNode('html'),
    getElementById: () => null,
    querySelector: (sel) => {
      const s = String(sel || '');
      if (/contenteditable|textbox|lexical/i.test(s)) return editorEl;
      if (/surface-composer|agent-input-box/.test(s)) return composerBox;
      return null;
    },
    querySelectorAll: (sel) => {
      const s = String(sel || '');
      if (/contenteditable|textbox|lexical/i.test(s)) return [editorEl];
      if (/surface-composer|agent-input-box/.test(s)) return [composerBox];
      return [];
    },
    addEventListener: (ev, fn) => addL(docListeners, ev, fn),
    removeEventListener: (ev, fn) => remL(docListeners, ev, fn),
    createElement: makeNode
  };
  const win = {
    document: doc,
    location: { pathname: `/c/${cid}`, href: `http://127.0.0.1/c/${cid}` },
    localStorage: storageShim,
    addEventListener: (ev, fn) => addL(winListeners, ev, fn),
    removeEventListener: (ev, fn) => remL(winListeners, ev, fn),
    dispatchEvent: (ev) => {
      emitL(winListeners, ev);
      return true;
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (cb) => cb(),
    cancelAnimationFrame: () => {}
  };
  doc.defaultView = win;

  let resolveInFlightVaultSave;
  let clearRemoteCalls = 0;
  let saveCompletedBeforeClear = false;
  const ctrl = composerDrafts.createComposerDraftsController({
    document: doc,
    window: win,
    storage: storageShim,
    enabled: true,
    policy: { includeAttachments: false },
    now: () => curNow,
    getRouteId: () => cid,
    saveDraftRemote: async () =>
      new Promise((r) => {
        resolveInFlightVaultSave = () => {
          saveCompletedBeforeClear = true;
          r({ ok: true });
        };
      }),
    deleteDraftRemote: async (scopeKey) => {
      deletedRemoteScopes.push(scopeKey);
      return { ok: true };
    },
    clearDraftsRemote: async () => {
      clearRemoteCalls += 1;
      assert.equal(saveCompletedBeforeClear, true);
      return { ok: true, count: 0 };
    },
    fileAction: async () => {
      throw new Error('fileAction must never be called when includeAttachments is false');
    }
  });
  ctrl.start();

  emitL(docListeners, {
    type: 'keydown',
    key: 'Enter',
    isTrusted: true,
    target: editorEl,
    defaultPrevented: false
  });
  assert.equal(ctrl.getPendingSendVaultEntries().length, 1);

  const clearPromise = ctrl.clearAllDrafts();
  assert.equal(clearRemoteCalls, 0);
  resolveInFlightVaultSave();
  await clearPromise;
  assert.equal(clearRemoteCalls, 1);
  assert.equal(ctrl.getPendingSendVaultEntries().length, 0);
  assert.equal(memStore.has(composerDrafts.PENDING_SEND_VAULT_KEY), false);

  storageShim.setItem(
    composerDrafts.PENDING_SEND_VAULT_KEY,
    JSON.stringify({
      [cid]: {
        scopeKey: cid,
        vaultScopeKey: `vault:${cid}`,
        text: 'expired pending send',
        sentAtMs: curNow - 25 * 60 * 1000
      }
    })
  );
  assert.equal(ctrl.getPendingSendVaultEntries().length, 0);
  assert.ok(deletedRemoteScopes.includes(`vault:${cid}`));

  storageShim.setItem(
    composerDrafts.PENDING_SEND_VAULT_KEY,
    JSON.stringify({
      [cid]: {
        scopeKey: cid,
        vaultScopeKey: `vault:${cid}`,
        text: 'confirmed send',
        sentAtMs: curNow
      }
    })
  );
  assert.equal(ctrl.confirmPendingSendPersisted(cid), true);
  assert.equal(ctrl.getPendingSendVaultEntries().length, 0);

  const overflowMap = {};
  for (let i = 0; i < 12; i += 1) {
    const idStr = `11111111-1111-4111-8111-1111111111${String(i).padStart(2, '0')}`;
    overflowMap[idStr] = {
      scopeKey: idStr,
      vaultScopeKey: `vault:${idStr}`,
      text: `msg-${i}`,
      sentAtMs: curNow + i * 1000
    };
  }
  storageShim.setItem(composerDrafts.PENDING_SEND_VAULT_KEY, JSON.stringify(overflowMap));
  maxStorageBytes = 500;
  ctrl.dispose();
  assert.equal(memStore.has(composerDrafts.PENDING_SEND_VAULT_KEY), false);
});

test('W71 P1-1: Sidecar allowlist, Live Host origin isolation, vscode-file main frame trust, and auth 401/403 probe non-false-positive', async () => {
  const sidecarMod = await import(pathToFileURL(path.join(ROOT, 'sidecars/panel/main.mjs')).href);
  assert.equal(sidecarMod.ALLOWED_SIDECAR_INVOKE_ROUTES.has('/ls-health-alert-state'), true);
  assert.equal(sidecarMod.ALLOWED_SIDECAR_INVOKE_ROUTES.has('/check-ls-health'), true);
  assert.equal(sidecarMod.ALLOWED_SIDECAR_INVOKE_ROUTES.has('/verify-pending-send'), true);
  assert.equal(sidecarMod.SIDECAR_READ_ONLY_INVOKE_ROUTES.has('/ls-health-alert-state'), true);

  const liveHostSrc = fs.readFileSync(path.join(ROOT, 'lib/live-host.js'), 'utf8');
  assert.equal(
    /routePath === '\/check-ls-health'[\s\S]{0,160}req\.headers\?\.origin/.test(liveHostSrc),
    false
  );
  assert.equal(
    /routePath === '\/verify-pending-send'[\s\S]{0,160}req\.headers\?\.origin/.test(liveHostSrc),
    false
  );
  assert.equal(
    /routePath === '\/restart-language-servers'[\s\S]{0,200}req\.headers\?\.origin/.test(
      liveHostSrc
    ),
    false
  );
  assert.match(
    liveHostSrc,
    /routePath === '\/restart-language-servers'[\s\S]{0,650}includeCli === true/
  );

  const mainSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-main.js'), 'utf8');
  assert.match(
    mainSrc,
    /ipcMain\.handle\('context-meter:check-ls-health'[\s\S]{0,300}buildSenderOriginAuthOptions/
  );
  assert.match(
    mainSrc,
    /ipcMain\.handle\('context-meter:verify-pending-send'[\s\S]{0,300}buildSenderOriginAuthOptions/
  );

  const desktopWc = {
    id: 99,
    mainFrame: { url: 'vscode-file://vscode-app/out/vs/workbench/workbench.desktop.main.html' },
    getURL: () => 'vscode-file://vscode-app/out/vs/workbench/workbench.desktop.main.html'
  };
  assert.equal(
    meterMain.isTrustedMainFrameConsoleEvent(
      desktopWc,
      { frame: desktopWc.mainFrame },
      'vscode-file://vscode-app/out/workbench.js'
    ),
    true
  );
  assert.equal(
    meterMain.isTrustedMainFrameConsoleEvent(
      desktopWc,
      { frame: desktopWc.mainFrame },
      'https://evil.example/inject.js'
    ),
    false
  );
  assert.equal(
    meterMain.isTrustedMainFrameConsoleEvent(
      desktopWc,
      { frame: { url: 'https://evil.example/' } },
      'vscode-file://vscode-app/out/workbench.js'
    ),
    false
  );

  meterMain.resetLsWatchdogStateForTest();
  const authMismatch = await meterMain.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:45678',
    { cascadeId: '55555555-5555-4555-8555-555555555555', stalledMs: 95000, expectedRunning: true },
    {
      probeDelayMs: 0,
      _callRpc: async () => {
        throw new Error('HTTP 403: invalid csrf token');
      }
    }
  );
  assert.equal(authMismatch.ok, true);
  assert.equal(authMismatch.state, 'probe_unavailable');
  assert.equal(authMismatch.unresponsive, false);
  assert.equal(meterMain.getActiveLsHealthAlertState(), null);
});

test('W71 P1-2 & P1-3: Session-scoped alerts target only offending window, renderer filters sleep jumps, and hot restart rebinds cloudcode-proxy without blocking custom model saves', async () => {
  meterMain.resetLsWatchdogStateForTest();
  const targetSent = [];
  const otherSent = [];
  const targetWc = {
    id: 101,
    mainFrame: { url: 'http://127.0.0.1:45678/' },
    isDestroyed: () => false,
    getURL: () => 'http://127.0.0.1:45678/',
    send: (ch, p) => targetSent.push({ ch, p })
  };
  const alert = meterMain.handleRendererConsoleForLsWatchdog(
    targetWc,
    'Executor has not processed the previous input yet',
    { level: 3, frame: targetWc.mainFrame, now: 500000, captureSnapshot: false }
  );
  assert.equal(alert.kind, 'executor_input_stalled');
  assert.equal(alert.targetWcId, 101);
  assert.equal(targetSent.length, 1);
  assert.equal(otherSent.length, 0);
  assert.ok(meterMain.getActiveLsHealthAlertState({ wcId: 101 }));
  assert.equal(meterMain.getActiveLsHealthAlertState({ wcId: 202 }), null);

  const rendererMainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  const rendererWatchdogSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/ls-watchdog.js'), 'utf8');
  assert.match(rendererMainSrc, /SILENT_HANG_WAKE_GAP_MS/);
  assert.match(rendererMainSrc, /readMonoNowMs/);
  assert.match(rendererMainSrc, /streamProgressSig/);
  assert.match(rendererWatchdogSrc, /initialProbeDone/);

  meterMain.resetLsWatchdogStateForTest();
  let rebindCalls = 0;
  let rebindOptsSeen = null;
  let currentPid = 7001;
  const restartRes = await meterMain.restartCurrentHostLanguageServer({
    restartCooldownMs: 0,
    lsReadyTimeoutMs: 1000,
    lsReadyPollMs: 20,
    verifyRpcReady: false,
    languageServerModule: {
      getLsProcess: () => ({ pid: currentPid, exitCode: null, signalCode: null }),
      getLsPort: () => 51234,
      setIntentionalTermination: () => {}
    },
    _terminateHostProc: async () => {
      currentPid = 7002;
    },
    cloudCodeProxy: {
      getStatus: () => ({ enabled: true }),
      ensureLanguageServerBound: async (opts) => {
        rebindCalls += 1;
        rebindOptsSeen = opts;
      }
    }
  });
  assert.equal(restartRes.ok, true);
  assert.equal(rebindCalls, 1);
  assert.equal(rebindOptsSeen?.minIntervalMs, 0);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-main.js'), 'utf8');
  assert.match(
    mainSrc,
    /const restartRes = await restartCurrentHostLanguageServer\(\{\s*\.\.\.options,\s*restartCooldownMs:\s*0\s*\}\)/
  );
  meterMain.resetLsWatchdogStateForTest();
});

test('W71 P1-4: verifyPendingSendOnOrigin prevents cross-session false match on generic attachments, short prompts, wrong workspaces, and ambiguous duplicates', async () => {
  const now = Date.now();
  const cid1 = '11111111-1111-4111-8111-111111111111';
  const cid2 = '22222222-2222-4222-8222-222222222222';
  const uniquePrompt = 'Investigate the race condition in watchdog port probing module';

  const genericAttachment = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:43210',
    { promptText: '', attachmentNames: ['image.png'], sentAtMs: now },
    {
      _callRpc: async () => {
        throw new Error('must not scan global trajectories for generic attachment only');
      }
    }
  );
  assert.equal(genericAttachment.ok, true);
  assert.equal(genericAttachment.status, 'not_found');
  assert.equal(genericAttachment.reason, 'insufficient_new_chat_fingerprint');

  const shortPrompt = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:43210',
    { promptText: 'fix this', sentAtMs: now },
    {
      _callRpc: async () => {
        throw new Error('must not scan global trajectories for short prompt');
      }
    }
  );
  assert.equal(shortPrompt.ok, true);
  assert.equal(shortPrompt.status, 'not_found');
  assert.equal(shortPrompt.reason, 'insufficient_new_chat_fingerprint');

  const ambiguous = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:43210',
    { promptText: uniquePrompt, workspacePath: '/repo/alpha', sentAtMs: now },
    {
      _callRpc: async (method) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cid1]: {
                lastModifiedTime: new Date(now + 1000).toISOString(),
                workspacePath: '/repo/alpha'
              },
              [cid2]: {
                lastModifiedTime: new Date(now + 2000).toISOString(),
                workspacePath: '/repo/alpha'
              }
            }
          };
        }
        return {
          steps: [{ userInput: { userResponse: uniquePrompt } }]
        };
      }
    }
  );
  assert.equal(ambiguous.ok, true);
  assert.equal(ambiguous.status, 'not_found');
  assert.equal(ambiguous.reason, 'ambiguous_new_chat_match');

  const workspaceFiltered = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:43210',
    { promptText: uniquePrompt, workspacePath: '/repo/alpha', sentAtMs: now },
    {
      _callRpc: async (method, body) => {
        if (method === 'GetAllCascadeTrajectories') {
          return {
            trajectorySummaries: {
              [cid1]: {
                lastModifiedTime: new Date(now + 1000).toISOString(),
                workspacePath: '/repo/beta'
              },
              [cid2]: {
                lastModifiedTime: new Date(now + 1500).toISOString(),
                workspacePath: '/repo/alpha'
              }
            }
          };
        }
        if (body?.cascadeId === cid2) {
          return { steps: [{ userInput: { userResponse: uniquePrompt } }] };
        }
        return { steps: [] };
      }
    }
  );
  assert.equal(workspaceFiltered.ok, true);
  assert.equal(workspaceFiltered.status, 'persisted');
  assert.equal(workspaceFiltered.matchedCascadeId, cid2);
});

test('W71 P1-5: lock reclaim resists future clock skew, sweeps orphan .hb files, and async partition sync avoids blocking sync lock', async (t) => {
  const tmp = mkTmpDir(t, 'ag-w71-lock-');
  const target = path.join(tmp, 'clock-skew.json');
  const lockFile = `${target}.lock`;
  const futureMs = Date.now() + 600000;
  fs.writeFileSync(
    lockFile,
    JSON.stringify({
      pid: process.pid,
      createdAtMs: futureMs,
      heartbeatAtMs: futureMs,
      nonce: 'futurenonce'
    }),
    'utf8'
  );
  const pastSec = (Date.now() - 10000) / 1000;
  fs.utimesSync(lockFile, pastSec, pastSec);

  const orphanHb = `${lockFile}.deadnonce99.hb`;
  fs.writeFileSync(orphanHb, JSON.stringify({ heartbeatAtMs: Date.now() - 60000 }), 'utf8');
  fs.utimesSync(orphanHb, pastSec, pastSec);

  const acquired = await storage.acquireFileLockAsync(target, { timeoutMs: 1000, staleMs: 500 });
  assert.ok(acquired && acquired.nonce);
  assert.equal(fs.existsSync(orphanHb), false);
  await acquired.releaseAsync();

  const sqlDir = path.join(tmp, 'sql-async');
  fs.mkdirSync(sqlDir, { recursive: true });
  collector.resetSqlitePartitionSyncThrottleForTest();
  const scopeA = 'acct_abcdef0123456789';
  const recRes = await collector.recordModelCallsLockedAsync(
    [
      {
        callId: 'w71-async-1',
        cascadeId: 'cas-w71',
        model: 'gemini-4-neon',
        inputTokens: 120,
        outputTokens: 30,
        totalTokens: 150,
        date: '2026-12-27',
        timestamp: 1766800001000,
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'explicit_account_email',
        accountEmail: 'w71@example.com'
      }
    ],
    { agDir: sqlDir, useSqlite: true, partitionSyncThrottleMs: 0, writeLegacyAccountPartitions: true }
  );
  assert.equal(recRes.ok, true);
  const partFile = path.join(sqlDir, 'account_ledgers', `${scopeA}.json`);
  assert.equal(fs.existsSync(partFile), true);

  const partLock = await storage.acquireFileLockAsync(
    path.join(sqlDir, 'account_ledgers', '.partition-sync'),
    {
      timeoutMs: 1500,
      staleMs: 30000
    }
  );
  try {
    let timerTicks = 0;
    const tickTimer = setInterval(() => {
      timerTicks += 1;
    }, 10);
    try {
      const busyRes = await collector.syncSqliteAccountLedgerPartitionsThrottledAsync(
        path.join(sqlDir, 'pricing_ledger_v1.json'),
        new Set([scopeA]),
        { throttleMs: 0, force: false, _fromTrailingFlush: true }
      );
      assert.equal(busyRes.synced, false);
      assert.equal(busyRes.busy, true);
      assert.ok(timerTicks >= 1, 'async lock wait must keep event loop unblocked');
    } finally {
      clearInterval(tickTimer);
    }
  } finally {
    await partLock.releaseAsync();
  }
});

test('W71 P2-1, P2-2 & P2-3: overlay ownership attrs, aria-busy contrast CSS, sidebar RPC cascade_id/cache/rename/rollback', async () => {
  const nodesById = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      children: [],
      hidden: false,
      disabled: false,
      textContent: '',
      className: '',
      isConnected: true,
      style: { setProperty() {} },
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x)
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === 'id') nodesById.set(String(v), el);
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => {
        el.children.push(c);
        if (c.id) nodesById.set(c.id, c);
        return c;
      },
      contains: (t) => t === el || el.children.some((c) => c.contains?.(t)),
      querySelector: () => null,
      addEventListener: () => {}
    };
    Object.defineProperty(el, 'id', {
      get: () => attrs.get('id') || '',
      set: (v) => el.setAttribute('id', v)
    });
    return el;
  };
  const doc = {
    nodeType: 9,
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: makeEl('html'),
    activeElement: null,
    createElement: makeEl,
    getElementById: (id) => nodesById.get(id) || null,
    addEventListener: () => {}
  };
  doc.defaultView = {
    document: doc,
    requestAnimationFrame: (cb) => cb(),
    HTMLElement: { prototype: {} }
  };

  const alertEl = uiFeedback.showLsHealthAlertBanner(
    { kind: 'ls_rpc_unresponsive' },
    { document: doc }
  );
  const regionEl = doc.getElementById('ag-ls-health-alert-region');
  const toastEl = uiFeedback.showFeedbackToast('Done', { document: doc, tone: 'ok' });
  for (const node of [regionEl, alertEl, toastEl]) {
    assert.ok(node);
    assert.equal(node.getAttribute('data-ag-ws-owned'), 'true');
    assert.equal(node.getAttribute('data-ag-meter-ui'), 'true');
    assert.equal(node.getAttribute('data-ag-plugin-i18n'), 'true');
  }

  const feedbackSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/ui-feedback.js'), 'utf8');
  assert.match(feedbackSrc, /\.ag-ls-alert-btn:disabled:not\(\[aria-busy="true"\]\)/);
  assert.match(feedbackSrc, /\.ag-ls-alert-btn\[aria-busy="true"\]\s*\{[\s\S]*opacity:\s*1/);

  const rpcCalls = [];
  const snakeCaseSvc = {
    async updateConversationAnnotations(arg1, arg2) {
      rpcCalls.push({ arg1, arg2 });
      if (typeof arg1 === 'string') {
        throw new Error('missing required field cascade_ids: invalid uuid');
      }
      return { ok: true };
    }
  };
  await sidebarRecent.invokeAgentUpdateConversationAnnotations(snakeCaseSvc, 'conv-snake', {
    pinned: true
  });
  assert.equal(rpcCalls.length, 2);
  assert.deepEqual(rpcCalls[1].arg1, { cascadeId: 'conv-snake', annotations: { pinned: true } });

  const dispatched = [];
  const noOpArchive = await sidebarRecent.executeRecentHostNativeAction(
    'archive',
    { sessionId: 'conv-noop', row: null },
    {
      document: doc,
      window: doc.defaultView,
      services: {
        reduxStore: {
          getState: () => ({ trajectorySummaries: { summaries: {} } }),
          dispatch: (act) => dispatched.push(act)
        },
        hostActions: {},
        agentService: {}
      }
    }
  );
  assert.equal(noOpArchive.ok, false);
  assert.equal(noOpArchive.invoked, false);
  assert.equal(dispatched.length, 0);

  const noOpDelete = await sidebarRecent.executeRecentHostNativeAction(
    'delete',
    { sessionId: 'conv-noop', row: null },
    {
      document: doc,
      window: doc.defaultView,
      services: {
        reduxStore: {
          getState: () => ({ trajectorySummaries: { summaries: {} } }),
          dispatch: (act) => dispatched.push(act)
        },
        hostActions: {},
        agentService: {}
      }
    }
  );
  assert.equal(noOpDelete.ok, false);
  assert.equal(noOpDelete.invoked, false);
  assert.equal(
    dispatched.some((a) => a.type === 'trajectorySummaries/removeSummary'),
    false
  );

  const renameDispatches = [];
  const makeRenameNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const n = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      children: [],
      hidden: false,
      value: '',
      title: '',
      textContent: '',
      className: '',
      isConnected: true,
      parentElement: null,
      style: {},
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => {
        c.parentElement = n;
        n.children.push(c);
        return c;
      },
      insertBefore: (c) => {
        c.parentElement = n;
        n.children.unshift(c);
        return c;
      },
      remove: () => {
        if (n.parentElement) {
          const i = n.parentElement.children.indexOf(n);
          if (i >= 0) n.parentElement.children.splice(i, 1);
          n.parentElement = null;
        }
      },
      querySelector: (sel) => {
        if (sel === '.ag-sbr-title')
          return n.children.find((c) => c.className === 'ag-sbr-title') || null;
        return null;
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      trigger: (ev, payload) => {
        for (const fn of listeners.get(ev) || []) fn(payload);
      },
      focus() {},
      select() {}
    };
    return n;
  };
  const renameDoc = {
    nodeType: 9,
    head: makeRenameNode('head'),
    body: makeRenameNode('body'),
    documentElement: makeRenameNode('html'),
    createElement: makeRenameNode,
    getElementById: () => null,
    querySelectorAll: () => []
  };
  renameDoc.defaultView = { document: renameDoc };
  const rowEl = makeRenameNode('div');
  const titleSpan = makeRenameNode('span');
  titleSpan.className = 'ag-sbr-title';
  titleSpan.textContent = 'Original Title';
  rowEl.appendChild(titleSpan);
  rowEl.ownerDocument = renameDoc;
  const renameInput = sidebarRecent.startInlineRenameForRecentRow(rowEl, 'conv-ren-1', {
    document: renameDoc,
    window: renameDoc.defaultView,
    initialTitle: 'Original Title',
    services: {
      reduxStore: {
        getState: () => ({
          trajectorySummaries: {
            summaries: { 'conv-ren-1': { summary: 'Original Title', annotations: {} } }
          }
        }),
        dispatch: (act) => renameDispatches.push(act)
      },
      hostActions: {
        rename: () => {
          throw new Error('sync rename failure');
        }
      }
    }
  });
  assert.ok(renameInput);
  renameInput.value = 'Broken Title';
  renameInput.trigger('keydown', { key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.equal(titleSpan.textContent, 'Original Title');
  assert.equal(renameDispatches.length, 2);
  assert.equal(renameDispatches[0].payload.annotations.title, 'Broken Title');
  assert.equal(renameDispatches[1].payload.annotations.title, 'Original Title');
});
