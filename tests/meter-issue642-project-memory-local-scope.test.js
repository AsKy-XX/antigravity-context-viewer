'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const installMod = require('../lib/install');
const liveHost = require('../lib/live-host');
const collector = require('../lib/meter-collector');
const { manageProjectMemory } = require('../lib/meter-storage');

const REPO_ROOT = path.resolve(__dirname, '..');

function createFakeBridgeCdpClient({ probeStatus = 'blocked', initialBridgeId = null } = {}) {
  let closed = false;
  let storedBridgeId = initialBridgeId;
  const closeListeners = new Set();
  const eventListeners = new Set();

  return {
    isClosed: () => closed,
    async call() {
      if (closed) throw new Error('CDP closed');
      return {};
    },
    async evaluateValue(expr) {
      if (closed) throw new Error('CDP closed');
      const match = expr.match(/const bridgeId = ("[^"]*")/);
      if (match) {
        storedBridgeId = JSON.parse(match[1]);
        return true;
      }
      if (expr.includes('data-ag-native-plugin')) {
        return false;
      }
      if (expr.includes('__AGContextMeterNeedCdpBridge')) {
        return probeStatus;
      }
      if (expr.includes('window.__agMeterCdpBridgeId || ""')) {
        return storedBridgeId || '';
      }
      return true;
    },
    async evaluate() {
      if (closed) throw new Error('CDP closed');
      return { result: { value: true } };
    },
    onEvent(fn) {
      eventListeners.add(fn);
      return () => eventListeners.delete(fn);
    },
    onClose(fn) {
      closeListeners.add(fn);
      return () => closeListeners.delete(fn);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const fn of Array.from(closeListeners)) fn();
    }
  };
}

function postJson(port, routePath, origin, token, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload || {});
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: routePath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Origin: origin,
          'X-AG-Context-Token': token
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ statusCode: res.statusCode, body: text ? JSON.parse(text) : null });
        });
      }
    );
    req.on('error', reject);
    req.end(body);
  });
}

test('Issue #642: install.js /attach-cdp-bridge preserves local isRemote=false while blocking SSH remote origins on /project-memory', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue642-bridge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stateDir = path.join(root, 'state');
  const homeDir = path.join(root, 'home');
  const appDataDir = path.join(root, 'appdata');
  const projDir = path.join(root, 'local-workspace');
  for (const d of [stateDir, homeDir, appDataDir, projDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const prevEnv = {};
  for (const [k, sub] of Object.entries({
    AG_DIR: 'ag',
    AG_CLI_DIR: 'cli',
    AG_METER_STATE_DIR: 'meter-state'
  })) {
    prevEnv[k] = process.env[k];
    process.env[k] = path.join(root, sub);
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const localOrigin = 'http://127.0.0.1:41951';
  const localBoolOrigin = 'http://127.0.0.1:41954';
  const sshOrigin = 'http://127.0.0.1:41952';
  const docTitleSshOrigin = 'http://127.0.0.1:41953';
  const convId = crypto.randomUUID();
  const projUri = pathToFileURL(projDir).href;
  const secret = 'issue642-bridge-secret';

  const attachBodies = [];
  const bridgeMgr = liveHost.createCdpBridgeManager({
    secret,
    backendSource: 'native-sidecar',
    getPort: () => server.address().port,
    createCdpClientFn: async () => createFakeBridgeCdpClient({ probeStatus: 'blocked' })
  });
  t.after(() => bridgeMgr.closeAll());

  const sessionFetchFixture = async (url) => {
    const method = String(url).split('/').pop();
    const data =
      method === 'GetCascadeTrajectory'
        ? {
            status: 'CASCADE_RUN_STATUS_IDLE',
            numTotalSteps: 1,
            numTotalGeneratorMetadata: 0,
            trajectory: {
              cascadeId: convId,
              steps: [
                {
                  status: 'DONE',
                  metadata: { createdAt: new Date().toISOString() },
                  userInput: { userResponse: 'hello local project' }
                }
              ],
              metadata: { workspaceUris: [projUri] }
            }
          }
        : method === 'GetAllCascadeTrajectories'
          ? {
              trajectorySummaries: {
                [convId]: {
                  status: 'CASCADE_RUN_STATUS_IDLE',
                  stepCount: 1,
                  workspaces: [{ workspaceFolderAbsoluteUri: projUri }]
                }
              }
            }
          : {};
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(data),
      json: async () => data
    };
  };

  const handler = liveHost.createLiveRequestHandler({
    api: {
      origin: localOrigin,
      origins: [localOrigin, localBoolOrigin, sshOrigin, docTitleSshOrigin]
    },
    secret,
    getAllowedOrigins: () => [localOrigin, localBoolOrigin, sshOrigin, docTitleSshOrigin],
    hasCdpBridgeForOrigin: (o) => bridgeMgr.hasBridgeForOrigin(o),
    isRemoteCdpOrigin: (o) => bridgeMgr.isRemoteOrigin(o),
    getCdpSessionFetch: () => sessionFetchFixture,
    getCdpCsrfTokenResolver: () => async () => 'csrf-issue642',
    onAttachCdpBridge: async (reqBody) => {
      attachBodies.push(reqBody);
      return bridgeMgr.attachPage(
        {
          id: reqBody?.id,
          url: reqBody?.url,
          title: reqBody?.title,
          webSocketDebuggerUrl: reqBody?.webSocketDebuggerUrl,
          ...(typeof reqBody?.isRemote === 'boolean' ? { isRemote: reqBody.isRemote } : {})
        },
        { force: reqBody?.force === true }
      );
    }
  });

  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  const port = server.address().port;

  const injectReport = await installMod.tryHotInjectDetailed({
    stateDir,
    homeDir,
    appDataDir,
    bundleDir: REPO_ROOT,
    nativeSidecarMode: true,
    liveInfo: {
      port,
      token: secret,
      origin: localOrigin,
      origins: [localOrigin, localBoolOrigin, sshOrigin, docTitleSshOrigin],
      version: '1.2.22',
      backendSource: 'native-sidecar',
      nativePlugin: true
    },
    liveVerified: true,
    targetPages: [
      {
        id: 'page-local',
        url: `${localOrigin}/c/${convId}`,
        title: 'local-workspace - Antigravity',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-local'
      },
      {
        id: 'page-local-bool',
        url: `${localBoolOrigin}/c/${convId}`,
        title: 'local-workspace - Antigravity',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-local-bool'
      },
      {
        id: 'page-ssh',
        url: `${sshOrigin}/c/${convId}`,
        title: 'proj (SSH: devbox)',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-ssh'
      },
      {
        id: 'page-doc-ssh',
        url: `${docTitleSshOrigin}/c/${convId}`,
        title: 'Antigravity',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/page-doc-ssh'
      }
    ],
    _createCdpClient: async (wsUrl) => ({
      evaluate: async () => ({
        result: {
          value: {
            rendererVersion: '1.2.22',
            backendSource: 'native-sidecar',
            backendVersion: '1.2.22'
          }
        }
      }),
      evaluateValue: async (expr) => {
        if (expr.includes('/runtime-info')) {
          if (wsUrl.endsWith('/page-doc-ssh')) {
            return { blocked: true, isRemote: true, title: 'remote-repo (SSH: prod-host)' };
          }
          if (wsUrl.endsWith('/page-local-bool')) {
            return true;
          }
          return { blocked: true, isRemote: false, title: 'local-workspace - Antigravity' };
        }
        return false;
      },
      call: async () => ({ identifier: 'script-642' }),
      close: () => {}
    })
  });

  assert.equal(injectReport.ok, true);
  assert.equal(attachBodies.length, 4);

  const localAttach = attachBodies.find((b) => b.id === 'page-local');
  const localBoolAttach = attachBodies.find((b) => b.id === 'page-local-bool');
  const sshAttach = attachBodies.find((b) => b.id === 'page-ssh');
  const docSshAttach = attachBodies.find((b) => b.id === 'page-doc-ssh');
  assert.equal(localAttach?.isRemote, false);
  assert.equal(localBoolAttach?.isRemote, false);
  assert.equal(sshAttach?.isRemote, true);
  assert.equal(docSshAttach?.isRemote, true);

  assert.equal(bridgeMgr.hasBridgeForOrigin(localOrigin), true);
  assert.equal(bridgeMgr.isRemoteOrigin(localOrigin), false);
  assert.equal(bridgeMgr.hasBridgeForOrigin(localBoolOrigin), true);
  assert.equal(bridgeMgr.isRemoteOrigin(localBoolOrigin), false);
  assert.equal(bridgeMgr.hasBridgeForOrigin(sshOrigin), true);
  assert.equal(bridgeMgr.isRemoteOrigin(sshOrigin), true);
  assert.equal(bridgeMgr.hasBridgeForOrigin(docTitleSshOrigin), true);
  assert.equal(bridgeMgr.isRemoteOrigin(docTitleSshOrigin), true);

  const localStandalone = await postJson(port, '/project-memory', localOrigin, secret, {
    action: 'standalone-status'
  });
  assert.equal(localStandalone.statusCode, 200);
  assert.equal(localStandalone.body.ok, true);
  assert.notEqual(localStandalone.body.code, 'no-project');

  const localRead = await postJson(port, '/project-memory', localOrigin, secret, {
    action: 'read',
    conversation: convId
  });
  assert.equal(localRead.statusCode, 200);
  assert.equal(localRead.body.ok, true);
  assert.equal(localRead.body.enabled, false);
  assert.equal(localRead.body.project, 'local-workspace');

  const localToggle = await postJson(port, '/project-memory', localOrigin, secret, {
    action: 'toggle',
    enabled: true,
    conversation: convId
  });
  assert.equal(localToggle.statusCode, 200);
  assert.equal(localToggle.body.ok, true);
  assert.equal(localToggle.body.enabled, true);

  const sshStandalone = await postJson(port, '/project-memory', sshOrigin, secret, {
    action: 'standalone-status'
  });
  assert.equal(sshStandalone.body.ok, false);
  assert.equal(sshStandalone.body.code, 'no-project');

  const sshRead = await postJson(port, '/project-memory', sshOrigin, secret, {
    action: 'read',
    conversation: convId
  });
  assert.equal(sshRead.body.ok, false);
  assert.equal(sshRead.body.code, 'no-project');

  const docSshRead = await postJson(port, '/project-memory', docTitleSshOrigin, secret, {
    action: 'read',
    conversation: convId
  });
  assert.equal(docSshRead.body.ok, false);
  assert.equal(docSshRead.body.code, 'no-project');
});

test('Issue #642: re-attaching or syncing a poisoned isRemote=true local entry self-heals isRemoteOrigin to false while keeping SSH titles remote', async () => {
  const origin = 'http://127.0.0.1:41960';
  const wsUrl = 'ws://127.0.0.1:9222/devtools/page/heal-1';

  const mgr = liveHost.createCdpBridgeManager({
    secret: 'heal-secret',
    getPort: () => 45960,
    createCdpClientFn: async () => createFakeBridgeCdpClient({ probeStatus: 'blocked' })
  });

  try {
    const poisoned = await mgr.attachPage({
      id: 'heal-1',
      url: `${origin}/c/1`,
      title: 'local-repo - Antigravity',
      webSocketDebuggerUrl: wsUrl,
      isRemote: true
    });
    assert.equal(poisoned.ok, true);
    assert.equal(poisoned.isRemote, true);
    assert.equal(mgr.isRemoteOrigin(origin), true);

    const healedReuse = await mgr.attachPage({
      id: 'heal-1',
      url: `${origin}/c/1`,
      title: 'local-repo - Antigravity',
      webSocketDebuggerUrl: wsUrl,
      isRemote: false
    });
    assert.equal(healedReuse.ok, true);
    assert.equal(healedReuse.reused, true);
    assert.equal(healedReuse.isRemote, false);
    assert.equal(mgr.isRemoteOrigin(origin), false);

    await mgr.attachPage({
      id: 'heal-1',
      url: `${origin}/c/1`,
      title: 'local-repo - Antigravity',
      webSocketDebuggerUrl: wsUrl,
      isRemote: true
    });
    assert.equal(mgr.isRemoteOrigin(origin), true);

    const healedRebind = await mgr.attachPage(
      {
        id: 'heal-1',
        url: `${origin}/c/1`,
        title: '',
        webSocketDebuggerUrl: wsUrl,
        isRemote: false
      },
      { force: true }
    );
    assert.equal(healedRebind.ok, true);
    assert.equal(healedRebind.rebound, true);
    assert.equal(healedRebind.isRemote, false);
    assert.equal(mgr.isRemoteOrigin(origin), false);

    await mgr.attachPage({
      id: 'heal-1',
      url: `${origin}/c/1`,
      title: 'proj (SSH: devbox)',
      webSocketDebuggerUrl: wsUrl,
      isRemote: false
    });
    assert.equal(mgr.isRemoteOrigin(origin), true);

    await mgr.syncPages([
      {
        id: 'heal-1',
        url: `${origin}/c/2`,
        title: 'local-repo - Antigravity',
        webSocketDebuggerUrl: wsUrl
      }
    ]);
    assert.equal(mgr.isRemoteOrigin(origin), false);
  } finally {
    mgr.closeAll();
  }
});

test('Issue #642: multi-step incremental collect preserves memoryScope and trajectoryCascadeId across cache hit, delta, running tail, and idle reuse', async (t) => {
  collector.clearIncrementalReadCachesForTest();
  t.after(() => collector.clearIncrementalReadCachesForTest());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue642-inc-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projDir = path.join(root, 'my-local-app');
  fs.mkdirSync(projDir, { recursive: true });
  const realProjDir = fs.realpathSync(projDir);
  const projUri = pathToFileURL(projDir).href;

  const prevEnv = {};
  for (const [k, sub] of Object.entries({
    AG_DIR: 'host',
    AG_CLI_DIR: 'cli',
    AG_METER_STATE_DIR: 'meter'
  })) {
    prevEnv[k] = process.env[k];
    process.env[k] = path.join(root, sub);
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const enabledInit = manageProjectMemory(projDir, { action: 'toggle', enabled: true });
  assert.equal(enabledInit.ok, true);
  assert.equal(enabledInit.enabled, true);

  const origin = 'http://127.0.0.1:41971';
  const convId = crypto.randomUUID();
  const baseMs = Date.now() + 2000;
  let status = 'CASCADE_RUN_STATUS_IDLE';
  let lastModifiedTime = new Date(baseMs).toISOString();
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'DONE',
      metadata: { createdAt: new Date(baseMs).toISOString() },
      userInput: { userResponse: '记住：构建产物目录统一使用 dist-out。' }
    }
  ];
  const gmRows = [
    {
      chatModel: {
        model: 'MODEL_PLACEHOLDER_M532',
        usage: { inputTokens: 1200, outputTokens: 150, cacheReadTokens: 400 }
      },
      stepIndices: [0]
    }
  ];

  const sessionFetch = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    let data = {};
    if (method === 'GetAllCascadeTrajectories') {
      data = {
        trajectorySummaries: {
          [convId]: {
            status,
            stepCount: steps.length,
            summary: 'Local Project Session',
            lastModifiedTime,
            workspaces: [{ workspaceFolderAbsoluteUri: projUri }]
          }
        }
      };
    } else if (method === 'GetCascadeTrajectorySteps') {
      const off = Math.max(0, Number(body.stepOffset || 0));
      data = { steps: steps.slice(off) };
    } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      const off = Math.max(0, Number(body.generatorMetadataOffset || 0));
      data = { generatorMetadata: gmRows.slice(off) };
    } else if (method === 'GetCascadeTrajectory') {
      data = {
        status,
        numTotalSteps: steps.length,
        numTotalGeneratorMetadata: gmRows.length,
        trajectory: {
          cascadeId: convId,
          steps: Number(body.trajectoryVerbosity) === 0 ? [] : steps,
          generatorMetadata: gmRows,
          metadata: { workspaceUris: [projUri] }
        }
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(data),
      json: async () => data
    };
  };

  const opts = { csrfToken: 'csrf-inc-642', projectMemoryLocal: true, sessionFetch };

  const scan1 = await collector.collect(origin, convId, opts);
  assert.equal(scan1.session.isRemote, false);
  assert.equal(scan1.session.trajectoryCascadeId, convId);
  assert.deepEqual(scan1.session.memoryScope, { kind: 'project', path: realProjDir });

  const mem1 = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(mem1.ok, true);
  assert.equal(mem1.enabled, true);
  assert.ok(mem1.notes.some((n) => String(n.text || '').includes('dist-out')));

  const scanCacheHit = await collector.collect(origin, convId, opts);
  assert.equal(scanCacheHit.session.trajectoryCascadeId, convId);
  assert.deepEqual(scanCacheHit.session.memoryScope, { kind: 'project', path: realProjDir });

  steps.push(
    {
      type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
      status: 'DONE',
      metadata: { createdAt: new Date(baseMs + 5000).toISOString() },
      plannerResponse: { response: '收到，已记录构建产物目录约定。' }
    },
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'RUNNING',
      metadata: { createdAt: new Date(baseMs + 10000).toISOString() },
      userInput: { userResponse: '记住：默认端口范围固定为 41000-42000。' }
    }
  );
  status = 'CASCADE_RUN_STATUS_RUNNING';
  lastModifiedTime = new Date(baseMs + 10000).toISOString();

  const statsBeforeDelta = collector.getIncrementalReadStats();
  const scanDelta = await collector.collect(origin, convId, { ...opts, force: true });
  const statsAfterDelta = collector.getIncrementalReadStats();
  assert.ok(statsAfterDelta.collectIncrementalRuns > statsBeforeDelta.collectIncrementalRuns);
  assert.equal(scanDelta.session.steps, 3);
  assert.equal(scanDelta.session.trajectoryCascadeId, convId);
  assert.deepEqual(scanDelta.session.memoryScope, { kind: 'project', path: realProjDir });

  const memAfterDelta = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(memAfterDelta.ok, true);
  assert.ok(memAfterDelta.notes.some((n) => String(n.text || '').includes('dist-out')));
  assert.ok(memAfterDelta.notes.some((n) => String(n.text || '').includes('41000-42000')));

  steps[2] = {
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'RUNNING',
    metadata: { createdAt: new Date(baseMs + 15000).toISOString() },
    plannerResponse: { response: '正在处理流式增量输出，补充说明细节。' }
  };
  lastModifiedTime = new Date(baseMs + 15000).toISOString();

  const statsBeforeTail = collector.getIncrementalReadStats();
  const scanRunningTail = await collector.collect(origin, convId, { ...opts, force: true });
  const statsAfterTail = collector.getIncrementalReadStats();
  assert.ok(statsAfterTail.collectStreamingTailRuns > statsBeforeTail.collectStreamingTailRuns);
  assert.equal(scanRunningTail.session.trajectoryCascadeId, convId);
  assert.deepEqual(scanRunningTail.session.memoryScope, { kind: 'project', path: realProjDir });

  const memAfterTail = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(memAfterTail.ok, true);
  assert.equal(memAfterTail.project, 'my-local-app');
  assert.equal(memAfterTail.notes.length, 2);

  status = 'CASCADE_RUN_STATUS_IDLE';
  steps[2] = {
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'DONE',
    metadata: { createdAt: new Date(baseMs + 20000).toISOString() },
    plannerResponse: { response: '流式输出完成。' }
  };
  lastModifiedTime = new Date(baseMs + 20000).toISOString();
  const scanTransitionIdle = await collector.collect(origin, convId, { ...opts, force: true });
  assert.equal(scanTransitionIdle.session.trajectoryCascadeId, convId);
  assert.deepEqual(scanTransitionIdle.session.memoryScope, { kind: 'project', path: realProjDir });

  const scanIdleReuse = await collector.collect(origin, convId, { ...opts, force: true });
  assert.equal(scanIdleReuse.session.trajectoryCascadeId, convId);
  assert.deepEqual(scanIdleReuse.session.memoryScope, { kind: 'project', path: realProjDir });

  const memAfterIdleReuse = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(memAfterIdleReuse.ok, true);
  assert.equal(memAfterIdleReuse.notes.length, 2);
});

test('Issue #642: projectMemoryRequest resolves workspace scope via verbosity=0 header fallback when paginated summary omits workspaces', async (t) => {
  collector.clearIncrementalReadCachesForTest();
  t.after(() => collector.clearIncrementalReadCachesForTest());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue642-fallback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projDir = path.join(root, 'summary-omits-ws');
  fs.mkdirSync(projDir, { recursive: true });
  const projUri = pathToFileURL(projDir).href;

  const prevEnv = {};
  for (const [k, sub] of Object.entries({
    AG_DIR: 'host',
    AG_CLI_DIR: 'cli',
    AG_METER_STATE_DIR: 'meter'
  })) {
    prevEnv[k] = process.env[k];
    process.env[k] = path.join(root, sub);
  }
  t.after(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const origin = 'http://127.0.0.1:41972';
  const convId = crypto.randomUUID();
  const rpcCalls = [];
  const sessionFetch = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    rpcCalls.push({ method, body });
    let data = {};
    if (method === 'GetAllCascadeTrajectories') {
      data = {
        trajectorySummaries: {
          [convId]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 1,
            summary: 'Summary Without Workspace'
          }
        }
      };
    } else if (method === 'GetCascadeTrajectorySteps') {
      data = {
        steps: [
          {
            type: 'CORTEX_STEP_TYPE_USER_INPUT',
            status: 'DONE',
            userInput: { userResponse: 'hello' }
          }
        ]
      };
    } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      data = { generatorMetadata: [] };
    } else if (method === 'GetCascadeTrajectory') {
      data = {
        status: 'CASCADE_RUN_STATUS_IDLE',
        numTotalSteps: 1,
        trajectory: {
          cascadeId: convId,
          steps: [],
          metadata: { workspaceUris: [projUri] }
        }
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(data),
      json: async () => data
    };
  };

  const opts = { csrfToken: 'csrf-fallback-642', projectMemoryLocal: true, sessionFetch };
  const initialScan = await collector.collect(origin, convId, opts);
  assert.equal(initialScan.session.memoryScope, null);
  assert.equal(rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory').length, 0);

  const memRead = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(memRead.ok, true);
  assert.equal(memRead.project, 'summary-omits-ws');
  const headerCalls = rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory');
  assert.equal(headerCalls.length, 1);
  assert.equal(headerCalls[0].body.trajectoryVerbosity, 0);

  const memReadAgain = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(memReadAgain.ok, true);
  assert.equal(memReadAgain.project, 'summary-omits-ws');
  assert.equal(rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory').length, 1);
});

test('Issue #642: resolveCdpPageRemoteState handles all local/SSH/self-heal combinations and collector preserves valid null memoryScope on multi-folder workspaces', async (t) => {
  assert.equal(
    liveHost.resolveCdpPageRemoteState({ title: 'proj (SSH: devbox)', isRemote: false }, false),
    true
  );
  assert.equal(
    liveHost.resolveCdpPageRemoteState({ title: 'local-proj', isRemote: false }, true),
    false
  );
  assert.equal(liveHost.resolveCdpPageRemoteState({ title: '', isRemote: false }, true), false);
  assert.equal(liveHost.resolveCdpPageRemoteState({ title: 'local-proj' }, true), false);
  assert.equal(liveHost.resolveCdpPageRemoteState({ id: 'p1' }, true), true);
  assert.equal(liveHost.resolveCdpPageRemoteState({ id: 'p1' }, false), false);

  collector.clearIncrementalReadCachesForTest();
  t.after(() => collector.clearIncrementalReadCachesForTest());

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-issue642-multifolder-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirA = path.join(root, 'a');
  const dirB = path.join(root, 'b');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });
  const uriA = pathToFileURL(dirA).href;
  const uriB = pathToFileURL(dirB).href;

  const origin = 'http://127.0.0.1:41973';
  const convId = crypto.randomUUID();
  const steps = [
    {
      type: 'CORTEX_STEP_TYPE_USER_INPUT',
      status: 'DONE',
      userInput: { userResponse: 'multi-folder step 1' }
    }
  ];
  const sessionFetch = async (url, init) => {
    const method = String(url).split('/').pop();
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    let data = {};
    if (method === 'GetAllCascadeTrajectories') {
      data = {
        trajectorySummaries: {
          [convId]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: steps.length,
            workspaces: [{ workspaceFolderAbsoluteUri: uriA }, { workspaceFolderAbsoluteUri: uriB }]
          }
        }
      };
    } else if (method === 'GetCascadeTrajectorySteps') {
      data = { steps: steps.slice(Math.max(0, Number(body.stepOffset || 0))) };
    } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      data = { generatorMetadata: [] };
    } else if (method === 'GetCascadeTrajectory') {
      data = {
        status: 'CASCADE_RUN_STATUS_IDLE',
        numTotalSteps: steps.length,
        trajectory: {
          cascadeId: convId,
          steps: [],
          metadata: { workspaceUris: [uriA, uriB] }
        }
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(data),
      json: async () => data
    };
  };

  const opts = { csrfToken: 'csrf-multi-642', projectMemoryLocal: true, sessionFetch };
  const s1 = await collector.collect(origin, convId, opts);
  assert.equal(s1.session.memoryScope, null);

  steps.push({
    type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
    status: 'DONE',
    plannerResponse: { response: 'step 2' }
  });
  const s2 = await collector.collect(origin, convId, { ...opts, force: true });
  assert.equal(s2.session.memoryScope, null);
  assert.equal(s2.session.trajectoryCascadeId, convId);

  const mem = await collector.projectMemoryRequest(
    origin,
    { action: 'read', conversation: convId },
    opts
  );
  assert.equal(mem.ok, false);
  assert.equal(mem.code, 'no-project');
});
