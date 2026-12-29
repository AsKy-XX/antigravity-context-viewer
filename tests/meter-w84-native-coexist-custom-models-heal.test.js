'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const {
  createCloudCodeContextProxy,
  probeAcvCloudCodeProxyPing,
  ACV_CLOUDCODE_PROXY_PING_PATH,
  ACV_CLOUDCODE_PROXY_HEADER
} = require('../lib/cloudcode-proxy');
const { savePluginSettings } = require('../lib/meter-collector');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function httpGetRaw(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          Connection: 'close'
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        );
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function httpPostJson(port, reqPath, body = {}, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const raw = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(raw)),
          ...extraHeaders
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          resolve({ statusCode: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on('error', reject);
    req.end(raw);
  });
}

const DEEPSEEK_CUSTOM_MODELS = {
  enabled: true,
  providers: [
    {
      id: 'deepseek-main',
      name: 'DeepSeek',
      preset: 'deepseek',
      protocol: 'chat',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test-placeholder-w84',
      enabled: true,
      models: [
        {
          slot: 1612,
          id: 'deepseek-chat',
          label: 'DeepSeek-V4.1-Flash',
          enabled: true,
          effort: 'high',
          thinking: true,
          tools: true
        }
      ]
    }
  ]
};

test('W84-0: Modified files and new test maintain zero ordinary JS comments and Object.hasOwn hygiene', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const fullFileTargets = [
    'src/renderer/main.js',
    'lib/cloudcode-proxy.js',
    'sidecars/panel/main.mjs',
    'lib/live-host.js',
    'tests/meter-w84-native-coexist-custom-models-heal.test.js'
  ];

  for (const rel of fullFileTargets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter(
      (h) => !(h.kind === 'string_css' && /^\/\*\s*@[A-Z0-9_]+\s*\*\/$/.test(String(h.text || '')))
    );
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b/.test(code),
      false,
      `Legacy hasOwnProperty in ${rel}`
    );
  }

  const meterMainCode = readRepoFile('lib/meter-main.js');
  const cmStart = meterMainCode.indexOf('async function handleCustomModelsAction(');
  const cmEnd = meterMainCode.indexOf('function maybeStartMainCloudCodeProxyBootRestore(');
  assert.ok(cmStart > 0 && cmEnd > cmStart, 'must locate custom models block in lib/meter-main.js');
  const meterMainSliceHits = scanFn(meterMainCode.slice(cmStart, cmEnd));
  assert.deepEqual(
    meterMainSliceHits,
    [],
    `Unexpected ordinary comments in lib/meter-main.js custom models block: ${JSON.stringify(meterMainSliceHits.slice(0, 5))}`
  );
  assert.equal(
    /\bObject\.prototype\.hasOwnProperty\.call\b/.test(meterMainCode),
    false,
    'Legacy hasOwnProperty in lib/meter-main.js'
  );
});

test('W84-1: findHostLsClientFromDom discovers ConnectRPC client from React Fiber in pure Native Plugin mode and dispatches userStatus into Redux', async () => {
  const mainSrc = readRepoFile('src/renderer/main.js');
  const startIdx = mainSrc.indexOf('  let cachedHostReduxStore = null;');
  const endIdx = mainSrc.indexOf('  let cachedHostLiveTrajectoryState = null;');
  assert.ok(
    startIdx > 0 && endIdx > startIdx,
    'must locate host Redux/LS client discovery block in main.js'
  );
  const snippet = mainSrc.slice(startIdx, endIdx);

  const dispatchedActions = [];
  const reduxState = {
    trajectorySummaries: { summaries: {}, indexes: { active: {} } },
    userStatus: {
      cascadeModelConfigData: {
        clientModelConfigs: [{ label: 'Gemini Neon' }]
      }
    }
  };
  const fakeStore = {
    getState: () => reduxState,
    dispatch: (action) => {
      dispatchedActions.push(action);
      if (action?.type === 'userStatus/setUserStatus' && action.payload) {
        reduxState.userStatus = action.payload;
      }
    }
  };

  const getUserStatusCalls = [];
  const fakeLsClient = {
    async getUserStatus(req) {
      getUserStatusCalls.push(req);
      if (req && req.forceRefresh === true) {
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: [
                { label: 'Gemini Neon' },
                { label: 'DeepSeek-V4.1-Flash (High)' }
              ]
            }
          }
        };
      }
      return {
        userStatus: {
          cascadeModelConfigData: {
            clientModelConfigs: [{ label: 'Gemini Neon' }]
          }
        }
      };
    },
    async sendUserCascadeMessage() {
      return { ok: true };
    }
  };

  const lsProviderFiber = {
    memoizedProps: { value: fakeLsClient },
    child: null,
    sibling: null,
    return: null
  };
  const storeProviderFiber = {
    memoizedProps: { value: { store: fakeStore } },
    child: lsProviderFiber,
    sibling: null,
    return: null
  };
  lsProviderFiber.return = storeProviderFiber;
  const leafFiber = {
    memoizedProps: {},
    child: null,
    sibling: null,
    return: lsProviderFiber
  };
  lsProviderFiber.child = leafFiber;

  const sidebarNode = {
    __reactFiber$native: leafFiber
  };
  const rootEl = {
    firstElementChild: sidebarNode,
    __reactContainer$native: { current: storeProviderFiber }
  };

  const events = [];
  const mockWindow = {
    dispatchEvent: (ev) => events.push(`win:${ev.type}`)
  };
  const mockDocument = {
    body: { firstElementChild: rootEl },
    getElementById: (id) => (id === 'root' ? rootEl : null),
    querySelector: (sel) =>
      sel === '[data-testid="conversation-list-sidebar"]' ? sidebarNode : null,
    dispatchEvent: (ev) => events.push(`doc:${ev.type}`)
  };
  class MockEvent {
    constructor(type) {
      this.type = type;
    }
  }

  const sandbox = {
    window: mockWindow,
    document: mockDocument,
    Event: MockEvent,
    Date,
    Set,
    Array,
    Object,
    String,
    Math,
    Promise,
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    `${snippet}\nthis.__exported = { findHostLsClientFromDom, findHostReduxStoreFromDom };`,
    sandbox
  );

  assert.equal(sandbox.__AG_METER_HOST_LS_CLIENT__, undefined);
  assert.equal(typeof mockWindow.__AG_METER_REFRESH_HOST_MODELS__, 'function');

  const refreshRes = await mockWindow.__AG_METER_REFRESH_HOST_MODELS__({
    expectedLabels: ['DeepSeek-V4.1-Flash']
  });
  assert.equal(refreshRes.refreshed, true);
  assert.equal(sandbox.__AG_METER_HOST_LS_CLIENT__, fakeLsClient);
  assert.equal(getUserStatusCalls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(getUserStatusCalls)), [{}, { forceRefresh: true }]);
  assert.equal(dispatchedActions.length, 2);
  assert.equal(dispatchedActions[1].type, 'userStatus/setUserStatus');
  assert.ok(
    reduxState.userStatus.cascadeModelConfigData.clientModelConfigs.some((c) =>
      c.label.includes('DeepSeek-V4.1-Flash')
    )
  );

  const fallbackCalls = [];
  const strictLsClient = {
    async getUserStatus(req) {
      fallbackCalls.push(req);
      if (req && req.forceRefresh === true) {
        throw new Error('unknown field forceRefresh');
      }
      return {
        userStatus: {
          cascadeModelConfigData: {
            clientModelConfigs: [{ label: 'Gemini Neon' }, { label: 'DeepSeek-V4.1-Flash' }]
          }
        }
      };
    }
  };
  sandbox.__AG_METER_HOST_LS_CLIENT__ = strictLsClient;
  const fallbackRes = await mockWindow.__AG_METER_REFRESH_HOST_MODELS__({
    expectedLabels: ['DeepSeek-V4.1-Flash'],
    forceRefresh: true
  });
  assert.equal(fallbackRes.refreshed, true);
  assert.deepEqual(JSON.parse(JSON.stringify(fallbackCalls)), [{ forceRefresh: true }, {}]);

  assert.ok(
    mainSrc.includes('function maybeHealHostCustomModelsRedux('),
    'main.js must define cooldown-guarded maybeHealHostCustomModelsRedux'
  );
  assert.equal(
    mainSrc.includes('startupCustomModelsReduxHealAttempted'),
    false,
    'one-shot startupCustomModelsReduxHealAttempted boolean must be replaced by cooldown-guarded self-heal'
  );
});

test('W84-2: Coexisting plugin hijack wiping DeepSeek from LS GetUserStatus triggers live catalog recovery even with autoRebind=false', async () => {
  const upstream = http.createServer((req, res) => {
    req.resume();
    if (req.url.includes('fetchAvailableModels')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          models: {
            'gemini-neon': { displayName: 'Gemini Neon' }
          }
        })
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;

  let lsEndpoint = upstreamUrl;
  let lsCachedModels = [{ label: 'Gemini Neon' }];
  const rpcCalls = [];

  const fetchCatalogFromEndpoint = async (endpointUrl) => {
    const parsed = new URL('/v1internal:fetchAvailableModels', endpointUrl);
    const r = await httpPostJson(Number(parsed.port), parsed.pathname, {});
    const modelsMap = r.json?.models || {};
    return Object.values(modelsMap)
      .map((m) => ({ label: String(m?.displayName || '') }))
      .filter((m) => m.label);
  };

  const mockApi = {
    origin: 'http://127.0.0.1:64101',
    async rpc(method, payload) {
      rpcCalls.push({ method, payload });
      if (method === 'SetCloudCodeURL') {
        lsEndpoint = payload.url;
        return { ok: true };
      }
      if (method === 'GetUserStatus') {
        if (payload && payload.forceRefresh === true) {
          lsCachedModels = await fetchCatalogFromEndpoint(lsEndpoint);
        }
        return {
          userStatus: {
            cascadeModelConfigData: {
              clientModelConfigs: lsCachedModels.slice()
            }
          }
        };
      }
      return { ok: true };
    }
  };

  const proxy = createCloudCodeContextProxy({
    upstreamUrl,
    allowLoopbackUpstreamForTest: true,
    proxyOptions: { _env: {} },
    autoRebind: false,
    lsCatalogCheckIntervalMs: 0,
    customModels: DEEPSEEK_CUSTOM_MODELS
  });

  try {
    const started = await proxy.applyConfig({
      enabled: true,
      overrides: {},
      syncLs: true,
      skipProbe: true,
      rpcOptions: { api: mockApi }
    });
    assert.equal(started.ok, true);
    assert.equal(started.autoRebind, false);
    assert.equal(lsEndpoint, started.localUrl);
    assert.ok(lsCachedModels.some((m) => m.label.includes('DeepSeek-V4.1-Flash')));

    lsEndpoint = upstreamUrl;
    lsCachedModels = [{ label: 'Gemini Neon' }];
    rpcCalls.length = 0;

    const healRes = await proxy.ensureLanguageServerBound({
      api: mockApi,
      minIntervalMs: 0
    });
    assert.equal(healRes.ok, true);
    assert.equal(healRes.rebound, true);
    assert.equal(healRes.lsCatalogMissingCustom, true);
    assert.equal(lsEndpoint, started.localUrl);
    assert.ok(
      lsCachedModels.some((m) => m.label.includes('DeepSeek-V4.1-Flash')),
      'LS cached userStatus must have DeepSeek restored after live catalog heal'
    );
    assert.deepEqual(
      rpcCalls.map((c) => `${c.method}:${Boolean(c.payload?.forceRefresh)}`),
      [
        'GetUserStatus:false',
        'SetCloudCodeURL:false',
        'GetMendelFlags:false',
        'GetUserStatus:true',
        'SetCloudCodeURL:false'
      ]
    );

    rpcCalls.length = 0;
    const steadyRes = await proxy.ensureLanguageServerBound({
      api: mockApi,
      minIntervalMs: 0
    });
    assert.equal(steadyRes.ok, true);
    assert.equal(steadyRes.rebound, false);
    assert.deepEqual(
      rpcCalls.map((c) => `${c.method}:${Boolean(c.payload?.forceRefresh)}`),
      ['GetUserStatus:false'],
      'Healthy LS catalog should only run fast in-memory GetUserStatus({}) without rebinding'
    );
  } finally {
    await proxy.stop({ restoreUpstream: false });
    await new Promise((r) => upstream.close(r));
  }
});

test('W84-3: sidecars/panel/main.mjs /api/custom-models handles ensureBound=true by starting proxy and forcing catalog refresh', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-w84-sidecar-'));
  const stateDir = path.join(root, 'state');
  const modelSettingsFile = path.join(root, 'custom-models.json');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(modelSettingsFile, JSON.stringify(DEEPSEEK_CUSTOM_MODELS, null, 2), 'utf8');

  savePluginSettings(
    {
      cloudCodeContextAutoRebind: false,
      cloudCodeContextProxyEnabled: false
    },
    { stateDir }
  );

  const prevTestMode = process.env.AG_METER_TEST_MODE;
  const prevStateDir = process.env.AG_METER_STATE_DIR;
  process.env.AG_METER_TEST_MODE = '1';
  process.env.AG_METER_STATE_DIR = stateDir;
  t.after(() => {
    if (prevTestMode === undefined) delete process.env.AG_METER_TEST_MODE;
    else process.env.AG_METER_TEST_MODE = prevTestMode;
    if (prevStateDir === undefined) delete process.env.AG_METER_STATE_DIR;
    else process.env.AG_METER_STATE_DIR = prevStateDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const updateCalls = [];
  const applyCalls = [];
  const ensureCalls = [];
  let running = false;
  let lsConnected = false;

  const mockCloudCodeProxy = {
    updateCustomModels: (cfg) => {
      updateCalls.push(cfg);
    },
    getStatus: () => ({
      ok: true,
      enabled: running,
      running,
      proxyActive: running,
      languageServerConnected: lsConnected,
      overrides: {},
      customModels: [{ name: 'DeepSeek-V4.1-Flash', enabled: true, catalogReady: lsConnected }]
    }),
    applyConfig: async (cfg) => {
      applyCalls.push(cfg);
      running = Boolean(cfg?.enabled);
      if (running && cfg?.syncLs) lsConnected = true;
      return { ok: true, enabled: running, running };
    },
    ensureLanguageServerBound: async (opts) => {
      ensureCalls.push(opts);
      lsConnected = true;
      return { ok: true, rebound: true };
    },
    cancelBootRestore: () => {},
    stop: async () => ({ ok: true, stopped: true })
  };

  const mockEmbeddedHost = {
    port: 0,
    token: 'w84-embedded-token',
    getOrigins: () => [],
    registerOrigin: () => {},
    setWindowCount: () => {},
    getLiveInfo: () => ({ port: 0, token: 'w84-embedded-token', origins: [] }),
    invokeLocal: async () => ({ ok: true }),
    stop: async () => {}
  };

  const panelMod = await import(
    pathToFileURL(path.join(ROOT, 'sidecars', 'panel', 'main.mjs')).href
  );
  const runtime = await panelMod.bootNativeSidecarRuntime({
    testMode: true,
    forceStandalone: true,
    standalonePort: 0,
    stateDir,
    modelSettingsFile,
    cloudCodeProxy: mockCloudCodeProxy,
    embeddedHost: mockEmbeddedHost
  });
  t.after(async () => {
    await runtime.shutdown({ disposeWindows: false });
  });

  const res = await httpPostJson(
    runtime.webPort,
    '/api/custom-models',
    { ensureBound: true },
    {
      Origin: `http://127.0.0.1:${runtime.webPort}`,
      'X-Sidecar-Token': runtime.standaloneToken
    }
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.modelsEnabled, true);
  assert.equal(res.json.connected, true);
  assert.equal(res.json.lsAttached, true);
  assert.ok(
    Array.isArray(res.json.brandMeta) &&
      res.json.brandMeta.some((b) => b.label === 'DeepSeek-V4.1-Flash')
  );
  assert.equal(updateCalls.length, 1);
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].enabled, true);
  assert.equal(applyCalls[0].autoRebind, true);
  assert.equal(applyCalls[0].syncLs, true);
  assert.equal(applyCalls[0].skipProbe, true);
  assert.equal(ensureCalls.length, 1);
  assert.equal(ensureCalls[0].force, true);
  assert.equal(ensureCalls[0].refreshModelCatalog, true);
  assert.equal(ensureCalls[0].minIntervalMs, 2500);
  assert.equal(ensureCalls[0].connectOptions?.useSidecarEnv, true);
});

test('W84-4: Ping header distinguishes ACV host proxy from third-party --cloud_code_endpoint wrapper', async () => {
  const acvHostProxy = createCloudCodeContextProxy({
    customModels: DEEPSEEK_CUSTOM_MODELS
  });
  const thirdPartyServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'third_party_not_found' }));
  });
  await new Promise((r) => thirdPartyServer.listen(0, '127.0.0.1', r));
  const thirdPartyPort = thirdPartyServer.address().port;

  let sidecarProxyNonAcv = null;
  let sidecarProxyAcv = null;
  try {
    const startedHost = await acvHostProxy.start();
    assert.equal(startedHost.ok, true);
    const acvPort = startedHost.port;

    const getPing = await httpGetRaw(acvPort, ACV_CLOUDCODE_PROXY_PING_PATH, 'GET');
    assert.equal(getPing.statusCode, 200);
    assert.equal(getPing.headers[ACV_CLOUDCODE_PROXY_HEADER], '1');
    assert.deepEqual(JSON.parse(getPing.body), { ok: true, acvProxy: true });

    const headPing = await httpGetRaw(acvPort, ACV_CLOUDCODE_PROXY_PING_PATH, 'HEAD');
    assert.equal(headPing.statusCode, 200);
    assert.equal(headPing.headers[ACV_CLOUDCODE_PROXY_HEADER], '1');
    assert.equal(headPing.body, '');

    const acvProbe = await probeAcvCloudCodeProxyPing(acvPort, { timeoutMs: 350 });
    assert.deepEqual(acvProbe, { reachable: true, isAcv: true, statusCode: 200 });

    const thirdPartyProbe = await probeAcvCloudCodeProxyPing(thirdPartyPort, { timeoutMs: 350 });
    assert.deepEqual(thirdPartyProbe, { reachable: true, isAcv: false, statusCode: 404 });

    const setUrlCallsNonAcv = [];
    sidecarProxyNonAcv = createCloudCodeContextProxy({
      customModels: DEEPSEEK_CUSTOM_MODELS,
      yieldToHostFixedProxy: true,
      setCloudCodeUrlFn: async (u) => {
        setUrlCallsNonAcv.push(u);
        return { ok: true };
      },
      detectExternalHostCloudCodeEndpointFn: async () => ({
        externalManaged: true,
        endpoint: `http://127.0.0.1:${thirdPartyPort}`,
        port: thirdPartyPort,
        pid: 8801
      }),
      probeAcvProxyPingFn: probeAcvCloudCodeProxyPing
    });

    const nonAcvRes = await sidecarProxyNonAcv.ensureLanguageServerBound({
      yieldToHostFixedProxy: true,
      force: true,
      minIntervalMs: 0
    });
    assert.equal(nonAcvRes.ok, true);
    assert.notEqual(
      nonAcvRes.yieldedToHostProxy,
      true,
      'must NOT yield enabled custom models to a non-ACV third-party proxy'
    );
    assert.equal(setUrlCallsNonAcv.length, 1);

    const setUrlCallsAcv = [];
    sidecarProxyAcv = createCloudCodeContextProxy({
      customModels: DEEPSEEK_CUSTOM_MODELS,
      yieldToHostFixedProxy: true,
      setCloudCodeUrlFn: async (u) => {
        setUrlCallsAcv.push(u);
        return { ok: true };
      },
      detectExternalHostCloudCodeEndpointFn: async () => ({
        externalManaged: true,
        endpoint: `http://127.0.0.1:${acvPort}`,
        port: acvPort,
        pid: 8802
      }),
      probeAcvProxyPingFn: probeAcvCloudCodeProxyPing
    });

    const acvYieldRes = await sidecarProxyAcv.ensureLanguageServerBound({
      yieldToHostFixedProxy: true,
      force: true,
      minIntervalMs: 0
    });
    assert.equal(acvYieldRes.ok, true);
    assert.equal(
      acvYieldRes.yieldedToHostProxy,
      true,
      'must still yield cleanly to our own ACV host proxy'
    );
    assert.equal(setUrlCallsAcv.length, 0);
  } finally {
    if (sidecarProxyNonAcv) await sidecarProxyNonAcv.stop({ restoreUpstream: false });
    if (sidecarProxyAcv) await sidecarProxyAcv.stop({ restoreUpstream: false });
    await acvHostProxy.stop({ restoreUpstream: false });
    await new Promise((r) => thirdPartyServer.close(r));
  }
});
