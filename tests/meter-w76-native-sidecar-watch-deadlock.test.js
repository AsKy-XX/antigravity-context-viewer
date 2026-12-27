'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const liveHost = require('../lib/live-host');

function makeSandboxCdpClient(env) {
  return {
    async evaluateValue(expr) {
      const sandbox = {
        window: env.window || {},
        document: env.document
      };
      return vm.runInNewContext(expr, sandbox);
    },
    close() {}
  };
}

function makeMockDocument({
  hasHost = false,
  hostVer = '',
  docVer = '',
  docSuspended = false,
  docNativePlugin = false,
  hostNativePlugin = false,
  hostBackendSource = ''
} = {}) {
  return {
    documentElement: {
      getAttribute(key) {
        if (key === 'data-ag-meter-version') return docVer || null;
        if (key === 'data-ag-plugin-suspended') return docSuspended ? 'true' : null;
        if (key === 'data-ag-native-plugin') return docNativePlugin ? 'true' : null;
        return null;
      }
    },
    getElementById(id) {
      if (id !== 'ag-context-meter' || !hasHost) return null;
      return {
        getAttribute(key) {
          if (key === 'data-meter-version') return hostVer || null;
          if (key === 'data-ag-native-plugin') return hostNativePlugin ? 'true' : null;
          if (key === 'data-backend-source') return hostBackendSource || null;
          return null;
        }
      };
    }
  };
}

function writeActiveWatchLocks(stateDir) {
  fs.writeFileSync(path.join(stateDir, 'watch.pid'), JSON.stringify({ pid: process.ppid }), 'utf8');
  const guardDir = path.join(stateDir, 'targets', 'legacy-client');
  fs.mkdirSync(guardDir, { recursive: true });
  fs.writeFileSync(
    path.join(guardDir, 'guard.lock'),
    JSON.stringify({ pid: process.ppid }),
    'utf8'
  );
}

test('W76-1: native-sidecar bypasses watch lock and upgrades older preload renderer when native transport is pre-bound', async (t) => {
  const tmpStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w76-deadlock-'));
  t.after(() => fs.rmSync(tmpStateDir, { recursive: true, force: true }));
  writeActiveWatchLocks(tmpStateDir);

  assert.equal(liveHost.isExternalWatchDaemonRunning(tmpStateDir), true);

  const page = {
    id: 'page-legacy-preload-1',
    type: 'page',
    title: 'Antigravity',
    url: 'http://127.0.0.1:43100/workbench',
    webSocketDebuggerUrl: 'ws://127.0.0.1:59123/devtools/page/page-legacy-preload-1'
  };

  for (const variant of ['isolated-world-preload', 'main-world-preload']) {
    const winState = {
      __AGContextMeterHostTransport: {
        backendSource: 'native-sidecar',
        version: '1.2.16'
      },
      ...(variant === 'main-world-preload' ? { __AGContextMeter: { version: '1.2.13' } } : {})
    };
    const docState = makeMockDocument({
      hasHost: true,
      hostVer: '1.2.13'
    });
    const env = { window: winState, document: docState };
    const cdpClientFactory = async () => makeSandboxCdpClient(env);

    const inspected = await liveHost.inspectPageInjectionState(
      await cdpClientFactory(),
      '1.2.16',
      46100
    );
    assert.equal(inspected.mounted, true);
    assert.equal(inspected.ownerKind, 'preload');
    assert.equal(inspected.version, '1.2.13');
    assert.equal(inspected.nativePluginActive, true);
    assert.equal(inspected.nativeTransportPresent, true);

    const externalVerdict = await liveHost.evaluatePageNeedsReinject(page, {
      expectedVer: '1.2.16',
      expectedPort: 46100,
      nativeSidecarMode: false,
      backendSource: 'live-host',
      cdpClientFactory,
      probeOwnerHealthFn: async () => false
    });
    assert.equal(externalVerdict.status, 'native_plugin_active');
    assert.equal(externalVerdict.needsInject, false);
    assert.equal(externalVerdict.skipped, true);

    const nativeVerdict = await liveHost.evaluatePageNeedsReinject(page, {
      expectedVer: '1.2.16',
      expectedPort: 46100,
      nativeSidecarMode: true,
      backendSource: 'native-sidecar',
      cdpClientFactory,
      probeOwnerHealthFn: async () => false
    });
    assert.equal(nativeVerdict.status, 'upgrade_older_owner');
    assert.equal(nativeVerdict.needsInject, true);
    assert.equal(nativeVerdict.ownerKind, 'preload');
    assert.equal(nativeVerdict.ownerVersion, '1.2.13');

    const cdpSnap = {
      cdpPortAlive: true,
      port: 59123,
      pages: [page],
      origins: ['http://127.0.0.1:43100']
    };

    const externalReinject = await liveHost.reinjectMissingCdpPagesIfNeeded(
      cdpSnap,
      {
        port: 46101,
        pid: process.pid,
        token: 'ext-tok',
        version: '1.2.16',
        backendSource: 'live-host',
        nativePlugin: false
      },
      {
        stateDir: tmpStateDir,
        _createCdpClient: cdpClientFactory,
        _hotInject: async () => {
          throw new Error('external caller must yield to watch lock');
        }
      }
    );
    assert.equal(externalReinject.reinjected, false);
    assert.equal(externalReinject.skippedReason, 'watch_active');

    let injectCalls = 0;
    const verifiedPageMap = new Map();
    const nativeReinject = await liveHost.reinjectMissingCdpPagesIfNeeded(
      cdpSnap,
      {
        port: 46100,
        pid: process.pid,
        token: 'native-tok',
        version: '1.2.16',
        backendSource: 'native-sidecar',
        nativePlugin: true
      },
      {
        stateDir: tmpStateDir,
        nativeSidecarMode: true,
        verifiedPageMap,
        _createCdpClient: cdpClientFactory,
        _probeOwnerHealth: async () => false,
        _hotInject: async (opts) => {
          injectCalls += 1;
          assert.equal(opts.nativeSidecarMode, true);
          assert.equal(opts.backendSource, 'native-sidecar');
          assert.equal(opts.source, 'native-sidecar-reopen');
          assert.equal(opts.targetPages.length, 1);
          env.window.__AGContextMeter = { version: '1.2.16' };
          env.window.__AGContextMeterLive = {
            version: '1.2.16',
            port: 46100,
            pid: process.pid,
            token: 'native-tok',
            nativePlugin: true,
            backendSource: 'native-sidecar'
          };
          env.document = makeMockDocument({
            hasHost: true,
            hostVer: '1.2.16',
            docNativePlugin: true,
            hostNativePlugin: true,
            hostBackendSource: 'native-sidecar'
          });
          return { ok: true, injectedCount: 1, failedCount: 0 };
        }
      }
    );
    assert.equal(nativeReinject.reinjected, true);
    assert.equal(injectCalls, 1);
    assert.equal(nativeReinject.skippedReason, undefined);

    const postUpgradeVerdict = await liveHost.evaluatePageNeedsReinject(page, {
      expectedVer: '1.2.16',
      expectedPort: 46100,
      nativeSidecarMode: true,
      backendSource: 'native-sidecar',
      cdpClientFactory,
      probeOwnerHealthFn: async () => true
    });
    assert.equal(postUpgradeVerdict.status, 'owned_by_self');
    assert.equal(postUpgradeVerdict.needsInject, false);
  }
});

test('W76-2: blank page with pre-synced native-sidecar transport makes external watch yield while native-sidecar treats it as missing and injects', async (t) => {
  const tmpStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w76-blank-'));
  t.after(() => fs.rmSync(tmpStateDir, { recursive: true, force: true }));
  writeActiveWatchLocks(tmpStateDir);

  const page = {
    id: 'page-blank-native-1',
    type: 'page',
    title: 'Antigravity',
    url: 'http://127.0.0.1:43200/workbench',
    webSocketDebuggerUrl: 'ws://127.0.0.1:59124/devtools/page/page-blank-native-1'
  };
  const env = {
    window: {
      __AGContextMeterHostTransport: {
        backendSource: 'native-sidecar',
        version: '1.2.16'
      }
    },
    document: makeMockDocument({ hasHost: false })
  };
  const cdpClientFactory = async () => makeSandboxCdpClient(env);

  const inspected = await liveHost.inspectPageInjectionState(
    await cdpClientFactory(),
    '1.2.16',
    46200
  );
  assert.equal(inspected.mounted, false);
  assert.equal(inspected.nativePluginActive, true);
  assert.equal(inspected.nativeTransportPresent, true);
  assert.equal(inspected.backendSource, 'native-sidecar');

  const externalVerdict = await liveHost.evaluatePageNeedsReinject(page, {
    expectedVer: '1.2.16',
    expectedPort: 46201,
    nativeSidecarMode: false,
    backendSource: 'live-host',
    cdpClientFactory,
    probeOwnerHealthFn: async () => false
  });
  assert.equal(externalVerdict.status, 'native_plugin_active');
  assert.equal(externalVerdict.needsInject, false);
  assert.equal(externalVerdict.ownedByAnother, true);
  assert.equal(externalVerdict.skipped, true);

  const externalReinjectIgnoreWatch = await liveHost.reinjectMissingCdpPagesIfNeeded(
    {
      cdpPortAlive: true,
      port: 59124,
      pages: [page],
      origins: ['http://127.0.0.1:43200']
    },
    {
      port: 46201,
      pid: process.pid,
      token: 'ext-tok',
      version: '1.2.16',
      backendSource: 'live-host',
      nativePlugin: false
    },
    {
      stateDir: tmpStateDir,
      _ignoreWatchLock: true,
      _createCdpClient: cdpClientFactory,
      _hotInject: async () => {
        throw new Error('external watch must yield when native transport is present');
      }
    }
  );
  assert.equal(externalReinjectIgnoreWatch.reinjected, false);
  assert.equal(externalReinjectIgnoreWatch.skipped, true);
  assert.equal(externalReinjectIgnoreWatch.skippedReason, 'native_plugin_active');

  const nativeVerdict = await liveHost.evaluatePageNeedsReinject(page, {
    expectedVer: '1.2.16',
    expectedPort: 46200,
    nativeSidecarMode: true,
    backendSource: 'native-sidecar',
    cdpClientFactory,
    probeOwnerHealthFn: async () => false
  });
  assert.equal(nativeVerdict.status, 'missing');
  assert.equal(nativeVerdict.needsInject, true);

  let nativeInjectCount = 0;
  const nativeReinject = await liveHost.reinjectMissingCdpPagesIfNeeded(
    {
      cdpPortAlive: true,
      port: 59124,
      pages: [page],
      origins: ['http://127.0.0.1:43200']
    },
    {
      port: 46200,
      pid: process.pid,
      token: 'native-tok',
      version: '1.2.16',
      backendSource: 'native-sidecar',
      nativePlugin: true
    },
    {
      stateDir: tmpStateDir,
      nativeSidecarMode: true,
      _createCdpClient: cdpClientFactory,
      _probeOwnerHealth: async () => false,
      _hotInject: async () => {
        nativeInjectCount += 1;
        return { ok: true, injectedCount: 1, failedCount: 0 };
      }
    }
  );
  assert.equal(nativeReinject.reinjected, true);
  assert.equal(nativeInjectCount, 1);

  const detachedDomEnv = {
    window: {
      __AGContextMeter: { version: '1.2.16', isPluginSuspended: () => false },
      __AGContextMeterLive: {
        version: '1.2.16',
        port: 46200,
        pid: process.pid,
        token: 'native-tok',
        nativePlugin: true,
        backendSource: 'native-sidecar'
      },
      __AGContextMeterHostTransport: {
        backendSource: 'native-sidecar',
        version: '1.2.16'
      }
    },
    document: makeMockDocument({ hasHost: false, docNativePlugin: true })
  };
  const detachedFactory = async () => makeSandboxCdpClient(detachedDomEnv);
  const detachedExt = await liveHost.evaluatePageNeedsReinject(page, {
    expectedVer: '1.2.16',
    expectedPort: 46201,
    nativeSidecarMode: false,
    backendSource: 'live-host',
    cdpClientFactory: detachedFactory,
    probeOwnerHealthFn: async () => true
  });
  assert.equal(detachedExt.status, 'native_plugin_active');
  assert.equal(detachedExt.needsInject, false);

  const detachedNative = await liveHost.evaluatePageNeedsReinject(page, {
    expectedVer: '1.2.16',
    expectedPort: 46200,
    nativeSidecarMode: true,
    backendSource: 'native-sidecar',
    cdpClientFactory: detachedFactory,
    probeOwnerHealthFn: async () => true
  });
  assert.equal(detachedNative.status, 'missing');
  assert.equal(detachedNative.needsInject, true);
});

test('W76-3: sidecar panel explicitly passes nativeSidecarMode to reinjectMissingCdpPagesFn', () => {
  const sidecarSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'panel', 'main.mjs'), 'utf8');
  const idx = sidecarSrc.indexOf('reinjectMissingCdpPagesFn(ownedSnap, liveInfo,');
  assert.ok(idx > 0);
  const callBlock = sidecarSrc.slice(idx, idx + 420);
  assert.equal(callBlock.includes('nativeSidecarMode: true'), true);
});
