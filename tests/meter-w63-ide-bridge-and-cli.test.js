'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const { createAccountsManager } = require(path.join(REPO_ROOT, 'lib', 'meter-accounts.js'));
const { refreshQuotaLedgerBoundary, startQuotaAutoStartHost, savePluginSettings } = require(
  path.join(REPO_ROOT, 'lib', 'meter-collector.js')
);
const { createIdeBridge, startIdeBridgeServer } = require(
  path.join(REPO_ROOT, 'lib', 'ide-bridge.js')
);
const { createExtensionController } = require(
  path.join(REPO_ROOT, 'ide', 'vscode', 'extension.js')
);
const { buildWebviewHtml } = require(path.join(REPO_ROOT, 'ide', 'vscode', 'webview-html.js'));
const { scanCliSessions } = require(path.join(REPO_ROOT, 'lib', 'meter-cli-monitor.js'));
const { readFileTailChunkSync, readTailJsonlRecordsSync } = require(
  path.join(REPO_ROOT, 'lib', 'meter-cli-adapter.js')
);
const { collectCliSessionTailSummary, clearCompanionCaches, recordProcessSessionBinding } = require(
  path.join(REPO_ROOT, 'lib', 'meter-cli-companion.js')
);

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMockVscode(workspacePath = '/workspace/demo') {
  const statusBarItem = {
    text: '',
    tooltip: '',
    color: undefined,
    backgroundColor: undefined,
    command: '',
    visible: false,
    show() {
      this.visible = true;
    },
    hide() {
      this.visible = false;
    },
    dispose() {
      this.visible = false;
    }
  };
  let reloadCalls = 0;
  return {
    getReloadCalls: () => reloadCalls,
    statusBarItem,
    vscode: {
      env: { language: 'en' },
      StatusBarAlignment: { Right: 2 },
      ThemeColor: class ThemeColor {
        constructor(id) {
          this.id = id;
        }
      },
      Uri: {
        file: (fsPath) => ({ fsPath, toString: () => `file://${fsPath}` }),
        parse: (s) => ({ toString: () => s })
      },
      workspace: {
        workspaceFolders: workspacePath ? [{ uri: { fsPath: workspacePath } }] : [],
        getConfiguration: () => ({
          get: (k, def) => (k === 'refreshIntervalMs' ? 60000 : def)
        })
      },
      window: {
        createStatusBarItem: () => statusBarItem,
        createOutputChannel: () => ({ appendLine() {}, show() {}, dispose() {} })
      },
      commands: {
        executeCommand: async (cmd) => {
          if (cmd === 'workbench.action.reloadWindow') reloadCalls += 1;
        }
      }
    }
  };
}

function parseHexToRgb(hex) {
  const clean = String(hex || '')
    .replace('#', '')
    .trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16)
  };
}

function relLum(rgb) {
  const ch = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(rgb.r) + 0.7152 * ch(rgb.g) + 0.0722 * ch(rgb.b);
}

function contrastRatioRgb(a, b) {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function compositeRgba(fg, bg) {
  const a = fg.a ?? 1;
  return {
    r: Math.round(fg.r * a + bg.r * (1 - a)),
    g: Math.round(fg.g * a + bg.g * (1 - a)),
    b: Math.round(fg.b * a + bg.b * (1 - a))
  };
}

test('W63-A disabled proxy accounts are blocked before boundary clock and quota autostart RPCs without permanent ban', async () => {
  const tmpDir = makeTmpDir('acv-w63-group-a-');
  const origin = 'http://127.0.0.1:41901';
  try {
    savePluginSettings(
      {
        uiPreferences: {
          scheduledQuotaSnapshotEnabled: true,
          quotaSnapshotGranularity: '6h',
          quotaAutoStart: {
            weeklyEnabled: true,
            fiveHourEnabled: true,
            enabledPools: ['shared_gemini_main'],
            channel: 'conversation_ls'
          }
        }
      },
      { stateDir: tmpDir }
    );

    const manager = createAccountsManager({ stateDir: tmpDir, origin });
    const email = 'disabled-check@example.com';

    for (const flagName of ['disabled', 'proxy_disabled', 'proxyDisabled']) {
      let boundaryFetches = 0;
      const storeFile = path.join(tmpDir, 'accounts_v1.json');
      fs.writeFileSync(
        storeFile,
        JSON.stringify(
          {
            schemaVersion: 1,
            activeAccountEmail: email,
            accounts: {
              [email]: {
                email,
                [flagName]: true,
                source: 'manual',
                addedAtMs: Date.now()
              }
            },
            accountSessions: []
          },
          null,
          2
        ),
        'utf8'
      );

      const ov = manager.getOverviewState();
      const activeAcc = ov.accounts.find((a) => a.isActive);
      assert.equal(activeAcc.disabled, true, `${flagName} must map to overview.disabled`);

      const bRes = await refreshQuotaLedgerBoundary(
        { dayYmd: '2026-12-27', slotIdx: 1 },
        {
          stateDir: tmpDir,
          agDir: tmpDir,
          resolveActive: async () => ({
            ...activeAcc,
            origin,
            accountScopeKey: activeAcc.accountScopeKey
          }),
          fetchQuota: async () => {
            boundaryFetches += 1;
            return { ok: true };
          }
        }
      );
      assert.equal(bRes.skipped, 'no_active_account');
      assert.equal(boundaryFetches, 0, `boundary fetch must be 0 when ${flagName}=true`);

      const defaultRes = await refreshQuotaLedgerBoundary(
        { dayYmd: '2026-12-27', slotIdx: 2 },
        {
          stateDir: tmpDir,
          agDir: tmpDir,
          getOrigins: async () => [origin],
          fetchQuota: async () => {
            boundaryFetches += 1;
            return { ok: true };
          }
        }
      );
      assert.equal(defaultRes.skipped, 'no_active_account');
      assert.equal(
        boundaryFetches,
        0,
        `default isolated boundary resolver must skip when ${flagName}=true`
      );

      const rpcCalls = [];
      let scheduledCb = null;
      const host = startQuotaAutoStartHost({
        stateDir: tmpDir,
        agDir: tmpDir,
        getOrigins: async () => [origin],
        resolveActive: () => manager.getOverviewState().accounts.find((a) => a.isActive) || null,
        setTimer: (fn) => {
          scheduledCb = fn;
          return { unref() {} };
        },
        clearTimer: () => {},
        connect: async () => ({
          origin,
          callQuotaAutoStart: async (method) => {
            rpcCalls.push(method);
            return {};
          }
        })
      });
      try {
        assert.equal(typeof scheduledCb, 'function');
        const autoRes = await host.check();
        assert.equal(autoRes.skipped, 'account_disabled');
        assert.deepEqual(rpcCalls, [], `autostart RPCs must be 0 when ${flagName}=true`);
      } finally {
        host.dispose();
      }
    }

    const storeFile = path.join(tmpDir, 'accounts_v1.json');
    fs.writeFileSync(
      storeFile,
      JSON.stringify(
        {
          schemaVersion: 1,
          activeAccountEmail: email,
          accounts: {
            [email]: { email, source: 'manual', addedAtMs: Date.now() }
          },
          accountSessions: []
        },
        null,
        2
      ),
      'utf8'
    );

    const midRpcCalls = [];
    const midHost = startQuotaAutoStartHost({
      stateDir: tmpDir,
      agDir: tmpDir,
      getOrigins: async () => [origin],
      resolveActive: () => manager.getOverviewState().accounts.find((a) => a.isActive) || null,
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {},
      connect: async () => ({
        origin,
        callQuotaAutoStart: async (method) => {
          midRpcCalls.push(method);
          if (method === 'GetUserStatus') {
            fs.writeFileSync(
              storeFile,
              JSON.stringify(
                {
                  schemaVersion: 1,
                  activeAccountEmail: email,
                  accounts: {
                    [email]: {
                      email,
                      proxy_disabled: true,
                      source: 'manual',
                      addedAtMs: Date.now()
                    }
                  },
                  accountSessions: []
                },
                null,
                2
              ),
              'utf8'
            );
            return { userStatus: { email } };
          }
          return { groups: [] };
        }
      })
    });
    try {
      const midRes = await midHost.check();
      assert.equal(midRes.ok, false);
      assert.deepEqual(
        midRpcCalls,
        ['GetUserStatus'],
        'RetrieveUserQuotaSummary must not run after mid-flight disable'
      );
    } finally {
      midHost.dispose();
    }

    fs.writeFileSync(
      storeFile,
      JSON.stringify(
        {
          schemaVersion: 1,
          activeAccountEmail: email,
          accounts: {
            [email]: { email, source: 'manual', addedAtMs: Date.now() }
          },
          accountSessions: []
        },
        null,
        2
      ),
      'utf8'
    );

    const reEnabledRpcCalls = [];
    const okHost = startQuotaAutoStartHost({
      stateDir: tmpDir,
      agDir: tmpDir,
      getOrigins: async () => [origin],
      resolveActive: () => manager.getOverviewState().accounts.find((a) => a.isActive) || null,
      setTimer: () => ({ unref() {} }),
      clearTimer: () => {},
      connect: async () => ({
        origin,
        callQuotaAutoStart: async (method) => {
          reEnabledRpcCalls.push(method);
          if (method === 'GetUserStatus')
            return { userStatus: { email, cascadeModelConfigData: { clientModelConfigs: [] } } };
          return { groups: [] };
        }
      })
    });
    try {
      await okHost.check();
      assert.equal(
        reEnabledRpcCalls.includes('GetUserStatus'),
        true,
        're-enabling disabled account must immediately work without 6h block'
      );
      assert.equal(reEnabledRpcCalls.includes('RetrieveUserQuotaSummary'), true);
    } finally {
      okHost.dispose();
    }

    let claimSwitchFetches = 0;
    let resolveCount = 0;
    const scopeA = manager.getOverviewState().accounts.find((a) => a.isActive).accountScopeKey;
    const midClaimRes = await refreshQuotaLedgerBoundary(
      { dayYmd: '2026-12-27', slotIdx: 3 },
      {
        stateDir: tmpDir,
        agDir: tmpDir,
        resolveActive: async () => {
          resolveCount += 1;
          if (resolveCount === 1) return { origin, accountScopeKey: scopeA };
          return { origin, accountScopeKey: scopeA, proxy_disabled: true };
        },
        fetchQuota: async () => {
          claimSwitchFetches += 1;
          return { ok: true };
        }
      }
    );
    assert.equal(midClaimRes.skipped, 'context_changed');
    assert.equal(
      claimSwitchFetches,
      0,
      'boundary fetch must abort when account becomes disabled during slot claim'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W63-B single trajectory enumeration per refresh, consistent sidebar/statusBar session, and error preservation without scan', async () => {
  const origin = 'http://127.0.0.1:41902';
  let trajCalls = 0;
  let collectCalls = 0;
  let quotaCalls = 0;
  const bigSummaries = {};
  for (let i = 0; i < 2000; i += 1) {
    bigSummaries[`sess-${i}`] = {
      summary: `Session-${i}`,
      workspacePath: '/workspace/demo',
      lastModifiedTime: 1700000000000 + i
    };
  }

  const controllers = [];
  const createdBridges = [];
  try {
    for (let w = 0; w < 4; w += 1) {
      const mock = createMockVscode('/workspace/demo');
      const bridge = createIdeBridge({
        workspacePath: '/workspace/demo',
        strictWorkspaceIsolation: true,
        discoverLiveDaemonHubs: () => [
          { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
        ],
        connect: async () => ({
          origin,
          call: async (method) => {
            if (method === 'GetAllCascadeTrajectories') {
              trajCalls += 1;
              return { trajectorySummaries: bigSummaries };
            }
            return {};
          }
        }),
        collect: async () => {
          collectCalls += 1;
          return { latest: { model: 'gemini-4-neon', actual: 1000, budget: 256000 } };
        },
        fetchQuotaSnapshotFromHost: async () => {
          quotaCalls += 1;
          return { ok: true, snapshot: { badgeText: '88%', pools: [] } };
        },
        startQuotaBoundaryClock: () => () => {},
        startQuotaAutoStartHost: () => ({ dispose() {} })
      });
      createdBridges.push(bridge);
      const ctrl = createExtensionController(mock.vscode, { bridge });
      controllers.push(ctrl);
    }
    await Promise.all(controllers.map((c) => c.refreshAll({ force: false })));
    assert.equal(trajCalls, 4, 'four windows must execute only 4 trajectory enumerations total');
    assert.equal(quotaCalls, 4);
    assert.equal(collectCalls, 4);
  } finally {
    for (const c of controllers) c.dispose();
    for (const b of createdBridges) b.dispose();
  }

  let seq = 0;
  const mockFlip = createMockVscode('/workspace/demo');
  const flipBridge = createIdeBridge({
    workspacePath: '/workspace/demo',
    strictWorkspaceIsolation: true,
    discoverLiveDaemonHubs: () => [
      { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
    ],
    connect: async () => ({
      origin,
      call: async () => {
        seq += 1;
        if (seq === 1) {
          return {
            trajectorySummaries: {
              'sess-A': {
                summary: 'Session-A',
                workspacePath: '/workspace/demo',
                lastModifiedTime: 1700000001000
              }
            }
          };
        }
        return {
          trajectorySummaries: {
            'sess-B': {
              summary: 'Session-B',
              workspacePath: '/workspace/demo',
              lastModifiedTime: 1700000002000
            }
          }
        };
      }
    }),
    collect: async (_o, sid) => ({
      latest: { model: 'gemini-4-neon', actual: 500, budget: 256000 },
      sessionId: sid
    }),
    fetchQuotaSnapshotFromHost: async () => ({
      ok: true,
      snapshot: { badgeText: '90%', pools: [] }
    }),
    startQuotaBoundaryClock: () => () => {},
    startQuotaAutoStartHost: () => ({ dispose() {} })
  });
  const flipCtrl = createExtensionController(mockFlip.vscode, { bridge: flipBridge });
  try {
    const summary = await flipCtrl.refreshAll({ force: false });
    assert.equal(flipCtrl.getStateForTest().activeSessionId, 'sess-A');
    assert.equal(summary.activeSessionId, 'sess-A');
    assert.ok(mockFlip.statusBarItem.tooltip.includes('Session-A'));
    assert.equal(mockFlip.statusBarItem.tooltip.includes('Session-B'), false);
  } finally {
    flipCtrl.dispose();
    flipBridge.dispose();
  }

  let errCollectCount = 0;
  let shouldFail = true;
  const mockErr = createMockVscode('/workspace/demo');
  const errBridge = createIdeBridge({
    workspacePath: '/workspace/demo',
    strictWorkspaceIsolation: true,
    discoverLiveDaemonHubs: () => [
      { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
    ],
    connect: async () => ({
      origin,
      call: async () => {
        if (shouldFail) throw new Error('sidecar reset\nline2');
        return {
          trajectorySummaries: {
            'sess-OK': {
              summary: 'Session-OK',
              workspacePath: '/workspace/demo',
              lastModifiedTime: 1700000003000
            }
          }
        };
      }
    }),
    collect: async () => {
      errCollectCount += 1;
      return { latest: { actual: 100, budget: 256000 } };
    },
    fetchQuotaSnapshotFromHost: async () => ({
      ok: true,
      snapshot: { badgeText: '80%', pools: [] }
    }),
    startQuotaBoundaryClock: () => () => {},
    startQuotaAutoStartHost: () => ({ dispose() {} })
  });
  const errCtrl = createExtensionController(mockErr.vscode, { bridge: errBridge });
  try {
    await errCtrl.refreshAll({ force: false });
    const stFail = errCtrl.getStateForTest();
    assert.equal(stFail.connected, false);
    assert.equal(stFail.lastSessionsError, 'sidecar reset');
    assert.equal(errCollectCount, 0, 'failed session listing must not trigger collect scan');

    shouldFail = false;
    await errCtrl.refreshAll({ force: true });
    const stOk = errCtrl.getStateForTest();
    assert.equal(stOk.connected, true);
    assert.equal(stOk.lastSessionsError, null);
  } finally {
    errCtrl.dispose();
    errBridge.dispose();
  }
});

test('W63-C snapshot cache prevents slow-response rollback, replaces cache on force refresh, and respects file/epoch invalidation', async () => {
  const tmpDir = makeTmpDir('acv-w63-group-c-');
  const snapFile = path.join(tmpDir, 'snap.json');
  fs.writeFileSync(snapFile, '{}', 'utf8');
  const origin = 'http://127.0.0.1:41903';

  let quotaSeq = 0;
  let releaseSlowFirst = null;
  let nextQuotaPct = '88%';

  const bridge = createIdeBridge({
    workspacePath: '/workspace/demo',
    snapshotFiles: [snapFile],
    discoverLiveDaemonHubs: () => [
      { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
    ],
    connect: async () => ({
      origin,
      call: async () => ({
        trajectorySummaries: {
          'sess-1': {
            summary: 'S1',
            workspacePath: '/workspace/demo',
            lastModifiedTime: 1700000001000
          }
        }
      })
    }),
    collect: async () => ({ latest: { model: 'gemini-4-neon', actual: 1000, budget: 256000 } }),
    fetchQuotaSnapshotFromHost: async () => {
      quotaSeq += 1;
      const mySeq = quotaSeq;
      if (mySeq === 1) {
        return await new Promise((resolve) => {
          releaseSlowFirst = () => resolve({ ok: true, snapshot: { badgeText: '12%', pools: [] } });
        });
      }
      return { ok: true, snapshot: { badgeText: nextQuotaPct, pools: [] } };
    },
    startQuotaBoundaryClock: () => () => {},
    startQuotaAutoStartHost: () => ({ dispose() {} })
  });

  try {
    const req1 = bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    await new Promise((r) => setTimeout(r, 10));
    const res2 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    assert.equal(res2.quotaSummary, '88%');

    releaseSlowFirst();
    const res1 = await req1;
    assert.equal(res1.quotaSummary, '12%');

    const res3 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    assert.equal(
      res3.quotaSummary,
      '88%',
      'slow older response must not overwrite newer cached 88%'
    );

    nextQuotaPct = '95%';
    const res4 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1', force: true });
    assert.equal(res4.quotaSummary, '95%');

    const res5 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    assert.equal(
      res5.quotaSummary,
      '95%',
      'force refresh must replace cached value rather than leaving stale 88%'
    );
    assert.equal(bridge.getSnapshotCacheStats().inFlightKeys, 0);

    bridge.invalidateSnapshotCache();
    nextQuotaPct = '77%';
    const res6 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    assert.equal(res6.quotaSummary, '77%');

    fs.writeFileSync(snapFile, '{"changed":true}', 'utf8');
    nextQuotaPct = '66%';
    const res7 = await bridge.dispatch('/ide-status-summary', { sessionId: 'sess-1' });
    assert.equal(res7.quotaSummary, '66%', 'snapshot file signature change must refresh cache');
  } finally {
    bridge.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W63-D/E server close and controller dispose cancel pending scans, borrowed bridge stays alive, and delayed reload settles cleanly', async () => {
  const origin = 'http://127.0.0.1:41904';
  let releaseList = null;
  let collectCalls = 0;
  let quotaCalls = 0;

  const srv = await startIdeBridgeServer({
    port: 0,
    token: 'test-token-d',
    discoverLiveDaemonHubs: () => [
      { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
    ],
    connect: async () => ({
      origin,
      call: async () =>
        await new Promise((resolve) => {
          releaseList = () =>
            resolve({
              trajectorySummaries: {
                'sess-A': {
                  summary: 'A',
                  workspacePath: '/workspace/demo',
                  lastModifiedTime: 1700000001000
                }
              }
            });
        })
    }),
    collect: async () => {
      collectCalls += 1;
      return { latest: { actual: 100, budget: 256000 } };
    },
    fetchQuotaSnapshotFromHost: async () => {
      quotaCalls += 1;
      return { ok: true, snapshot: { badgeText: '80%', pools: [] } };
    },
    startQuotaBoundaryClock: () => () => {},
    startQuotaAutoStartHost: () => ({ dispose() {} })
  });

  const postReq = http.request({
    hostname: '127.0.0.1',
    port: srv.port,
    path: '/ide-status-summary',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-AG-Context-Token': 'test-token-d'
    }
  });
  postReq.on('error', () => {});
  postReq.end(JSON.stringify({ sessionId: 'sess-A' }));

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(typeof releaseList, 'function');

  await srv.close();
  const afterClose = await srv.bridge.dispatch('/ide-status-summary', {});
  assert.equal(afterClose.statusCode, 410);

  releaseList();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(collectCalls, 0, 'collect must not start after server close');
  assert.equal(quotaCalls, 0, 'quota fetch must not start after server close');

  let sharedCollectCalls = 0;
  let sharedRelease = null;
  const sharedBridge = createIdeBridge({
    discoverLiveDaemonHubs: () => [
      { origin, hostKind: 'vscode', workspacePath: '/workspace/demo' }
    ],
    connect: async () => ({
      origin,
      call: async () =>
        await new Promise((resolve) => {
          if (!sharedRelease) {
            sharedRelease = () =>
              resolve({
                trajectorySummaries: {
                  s1: { summary: 'S1', workspacePath: '/workspace/demo', lastModifiedTime: 1 }
                }
              });
          } else {
            resolve({
              trajectorySummaries: {
                s1: { summary: 'S1', workspacePath: '/workspace/demo', lastModifiedTime: 1 }
              }
            });
          }
        })
    }),
    collect: async () => {
      sharedCollectCalls += 1;
      return { latest: { actual: 10, budget: 256000 } };
    },
    fetchQuotaSnapshotFromHost: async () => ({
      ok: true,
      snapshot: { badgeText: '99%', pools: [] }
    }),
    startQuotaBoundaryClock: () => () => {},
    startQuotaAutoStartHost: () => ({ dispose() {} })
  });
  try {
    const borrowedSrv = await startIdeBridgeServer({
      bridge: sharedBridge,
      port: 0,
      token: 'borrowed-tok'
    });
    const req2 = http.request({
      hostname: '127.0.0.1',
      port: borrowedSrv.port,
      path: '/ide-status-summary',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AG-Context-Token': 'borrowed-tok' }
    });
    req2.on('error', () => {});
    req2.end('{}');
    await new Promise((r) => setTimeout(r, 35));
    await borrowedSrv.close();
    sharedRelease();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(sharedCollectCalls, 0, 'closing borrowed server must cancel its own request');
    const stillLive = await sharedBridge.dispatch('/runtime-info', {});
    assert.equal(stillLive.ok, true, 'borrowed bridge must remain usable for other consumers');

    const mockBorrowedCtrl = createMockVscode('/workspace/demo');
    const borrowedCtrl = createExtensionController(mockBorrowedCtrl.vscode, {
      bridge: sharedBridge
    });
    borrowedCtrl.dispose();
    const stillLiveAfterCtrlDispose = await sharedBridge.dispatch('/runtime-info', {});
    assert.equal(
      stillLiveAfterCtrlDispose.ok,
      true,
      'disposing controller with borrowed bridge must not dispose shared bridge'
    );
  } finally {
    sharedBridge.dispose();
  }

  let capturedRestartHost = null;
  const mockReload = createMockVscode('/workspace/demo');
  const reloadCtrl = createExtensionController(mockReload.vscode, {
    reloadDelayMs: 100,
    ideBridgeModule: {
      IDE_BRIDGE_CAPABILITIES: {},
      createIdeBridge: (opts) => {
        capturedRestartHost = opts.restartHost;
        return {
          capabilities: {},
          dispatch: async () => ({ ok: true }),
          dispose() {}
        };
      }
    }
  });
  assert.equal(typeof capturedRestartHost, 'function');
  const reloadPromise = capturedRestartHost();
  reloadCtrl.dispose();
  reloadCtrl.dispose();
  const reloadRes = await reloadPromise;
  assert.equal(reloadRes.ok, false);
  assert.equal(reloadRes.cancelled, true);
  assert.equal(mockReload.getReloadCalls(), 0);
});

test('W63-F/G webview invoke cleans abort listeners and banner contrast stays >= 4.5:1 across all polarity inversions', async () => {
  const bootstrapSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'ide', 'vscode', 'webview-bootstrap.js'),
    'utf8'
  );
  const html = buildWebviewHtml({
    cspSource: "'self'",
    coreUri: 'core.js',
    bootstrapUri: 'boot.js',
    rendererUri: 'rend.js',
    nonce: 'nonce123',
    lang: 'en',
    bootConfig: { connected: false, version: '1.1.98', defaultPanel: 'context' }
  });
  assert.ok(html.includes('ag-ide-conn-banner-desc'));

  const postedMessages = [];
  const winListeners = new Map();
  const rootProps = new Map();
  let currentBodyClasses = new Set(['vscode-dark']);
  let currentVars = {};

  const docEl = {
    style: {
      setProperty(k, v) {
        rootProps.set(k, v);
      },
      getPropertyValue(k) {
        return rootProps.get(k) || '';
      }
    },
    setAttribute() {},
    getAttribute() {
      return null;
    }
  };
  const bodyEl = {
    classList: {
      contains: (c) => currentBodyClasses.has(c)
    }
  };
  const docObj = {
    documentElement: docEl,
    body: bodyEl,
    hidden: false,
    getElementById: (id) => {
      if (id === 'ag-ide-boot-config') {
        return {
          textContent: JSON.stringify({
            connected: false,
            version: '1.1.98',
            defaultPanel: 'context',
            i18n: {}
          })
        };
      }
      return null;
    },
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const winObj = {
    document: docObj,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(winListeners.get(ev.type) || [])) fn(ev);
    },
    getComputedStyle: () => ({
      getPropertyValue: (name) => currentVars[name] || ''
    })
  };
  const sandbox = {
    window: winObj,
    document: docObj,
    getComputedStyle: winObj.getComputedStyle,
    acquireVsCodeApi: () => ({
      postMessage(msg) {
        postedMessages.push(msg);
      },
      getState() {
        return {};
      },
      setState() {}
    }),
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    console: { log() {}, warn() {}, error() {} }
  };
  sandbox.globalThis = sandbox;
  vm.runInContext(bootstrapSrc, vm.createContext(sandbox), { filename: 'webview-bootstrap.js' });

  const transport = winObj.__AGContextMeterHostTransport;
  const ac = new AbortController();
  let activeListeners = 0;
  let abortCallbacksInvoked = 0;
  const wrappedSignal = {
    get aborted() {
      return ac.signal.aborted;
    },
    addEventListener(type, fn, opts) {
      if (type === 'abort') activeListeners += 1;
      const wrapped = (...args) => {
        if (type === 'abort') {
          abortCallbacksInvoked += 1;
          activeListeners = Math.max(0, activeListeners - 1);
        }
        return fn(...args);
      };
      fn.__w = wrapped;
      ac.signal.addEventListener(type, wrapped, opts);
    },
    removeEventListener(type, fn) {
      if (type === 'abort' && fn.__w) {
        activeListeners = Math.max(0, activeListeners - 1);
        ac.signal.removeEventListener(type, fn.__w);
        fn.__w = null;
      }
    }
  };

  for (let i = 0; i < 8; i += 1) {
    const p = transport.invoke('/runtime-info', {}, { signal: wrappedSignal });
    const lastReq = postedMessages[postedMessages.length - 1];
    winObj.dispatchEvent({
      type: 'message',
      data: { type: 'bridge-result', reqId: lastReq.reqId, result: { ok: true, i } }
    });
    const val = await p;
    assert.equal(val.i, i);
    winObj.dispatchEvent({
      type: 'message',
      data: { type: 'bridge-result', reqId: lastReq.reqId, result: { ok: true, late: true } }
    });
  }
  assert.equal(activeListeners, 0, 'successful invokes must remove abort listeners');

  const pErr = transport.invoke('/runtime-info', {}, { signal: wrappedSignal });
  const errReq = postedMessages[postedMessages.length - 1];
  winObj.dispatchEvent({
    type: 'message',
    data: { type: 'bridge-result', reqId: errReq.reqId, error: 'boom' }
  });
  await assert.rejects(pErr, /boom/);
  assert.equal(activeListeners, 0, 'failed invoke must remove abort listener');

  const pTimeout = transport.invoke(
    '/runtime-info',
    {},
    { signal: wrappedSignal, timeoutMs: 1000 }
  );
  await assert.rejects(pTimeout, /Bridge timeout/);
  assert.equal(activeListeners, 0, 'timed-out invoke must remove abort listener');

  ac.abort();
  assert.equal(
    abortCallbacksInvoked,
    0,
    'aborting shared signal after completed calls must invoke 0 stale callbacks'
  );

  const combos = [
    {
      name: 'dark-normal',
      cls: 'vscode-dark',
      bg: '#1e1e1e',
      fg: '#eeeeee',
      desc: '#cccccc',
      warn: '#352b20'
    },
    {
      name: 'dark-inverted',
      cls: 'vscode-dark',
      bg: '#1e1e1e',
      fg: '#eeeeee',
      desc: '#cccccc',
      warn: '#fff4ce'
    },
    {
      name: 'light-inverted',
      cls: 'vscode-light',
      bg: '#ffffff',
      fg: '#222222',
      desc: '#444444',
      warn: '#352b20'
    },
    {
      name: 'light-normal',
      cls: 'vscode-light',
      bg: '#ffffff',
      fg: '#222222',
      desc: '#444444',
      warn: '#fff4ce'
    },
    {
      name: 'hc-dark-inverted',
      cls: 'vscode-high-contrast',
      bg: '#000000',
      fg: '#ffffff',
      desc: '#d6dbe5',
      warn: '#fff4ce'
    },
    {
      name: 'hc-light-inverted',
      cls: 'vscode-high-contrast-light',
      bg: '#ffffff',
      fg: '#000000',
      desc: '#000000',
      warn: '#352b20'
    },
    {
      name: 'dark-translucent-warn',
      cls: 'vscode-dark',
      bg: '#1e1e1e',
      fg: '#eeeeee',
      desc: '#cccccc',
      warn: 'rgba(255, 244, 206, 0.85)',
      warnRgba: { r: 255, g: 244, b: 206, a: 0.85 }
    }
  ];

  for (const c of combos) {
    currentBodyClasses = new Set([c.cls]);
    currentVars = {
      '--vscode-sideBar-background': c.bg,
      '--vscode-foreground': c.fg,
      '--vscode-descriptionForeground': c.desc,
      '--vscode-inputValidation-warningBackground': c.warn
    };
    winObj.dispatchEvent({ type: 'ag-host-theme-palette-change' });
    const titleHex = rootProps.get('--ag-ide-banner-fg');
    const descHex = rootProps.get('--ag-ide-banner-desc-fg');
    const surfaceRgb = c.warnRgba
      ? compositeRgba(c.warnRgba, parseHexToRgb(c.bg))
      : parseHexToRgb(c.warn);
    const titleRatio = contrastRatioRgb(parseHexToRgb(titleHex), surfaceRgb);
    const descRatio = contrastRatioRgb(parseHexToRgb(descHex), surfaceRgb);
    assert.ok(titleRatio >= 4.5, `${c.name} title contrast ${titleRatio.toFixed(2)} < 4.5`);
    assert.ok(descRatio >= 4.5, `${c.name} desc contrast ${descRatio.toFixed(2)} < 4.5`);
  }
});

test('W63-H/I/J CLI single-session read reads only 1 of 128 histories, avoids stale PID fallback, and avoids cross-profile mix', () => {
  const tmpDir = makeTmpDir('acv-w63-cli-hij-');
  const cliDir = path.join(tmpDir, 'cli');
  const stateDir = path.join(tmpDir, 'state');
  const agDir = path.join(tmpDir, 'ag');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(agDir, { recursive: true });

  const makePaddedLine = (obj) => {
    const base = JSON.stringify(obj);
    const pad = Math.max(0, 4095 - Buffer.byteLength(base, 'utf8'));
    return `${base}${' '.repeat(pad)}\n`;
  };

  try {
    const targetId = 'aaaaaaaa-1111-4222-8333-000000000001';
    for (let i = 1; i <= 128; i += 1) {
      const sid = i === 1 ? targetId : `bbbbbbbb-1111-4222-8333-${String(i).padStart(12, '0')}`;
      const logDir = path.join(cliDir, 'brain', sid, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, 'transcript.jsonl'),
        makePaddedLine({ model: 'gemini-4-neon', input_tokens: 1100, output_tokens: 134 }),
        'utf8'
      );
    }

    const probePath = path.join(tmpDir, 'fs-probe.cjs');
    const probeOutPath = path.join(tmpDir, 'probe-counts.json');
    fs.writeFileSync(
      probePath,
      `
      'use strict';
      const fs = require('node:fs');
      const stats = { files: new Set(), statCalls: 0, openCalls: 0, readBytes: 0 };
      const trackedFds = new Set();
      const isTarget = (p) => String(p || '').replace(/\\\\/g, '/').endsWith('/transcript.jsonl');
      const origStat = fs.statSync;
      fs.statSync = function(p, ...rest) {
        if (isTarget(p)) { stats.statCalls += 1; stats.files.add(String(p)); }
        return origStat.call(this, p, ...rest);
      };
      const origOpen = fs.openSync;
      fs.openSync = function(p, ...rest) {
        const fd = origOpen.call(this, p, ...rest);
        if (isTarget(p)) { stats.openCalls += 1; stats.files.add(String(p)); trackedFds.add(fd); }
        return fd;
      };
      const origRead = fs.readSync;
      fs.readSync = function(fd, ...rest) {
        const n = origRead.call(this, fd, ...rest);
        if (trackedFds.has(fd) && n > 0) stats.readBytes += n;
        return n;
      };
      const origClose = fs.closeSync;
      fs.closeSync = function(fd, ...rest) {
        trackedFds.delete(fd);
        return origClose.call(this, fd, ...rest);
      };
      process.on('exit', () => {
        fs.writeFileSync(${JSON.stringify(probeOutPath)}, JSON.stringify({
          fileCount: stats.files.size,
          statCalls: stats.statCalls,
          openCalls: stats.openCalls,
          readBytes: stats.readBytes
        }));
      });
    `,
      'utf8'
    );

    const statusOut = execFileSync(
      process.execPath,
      [
        '-r',
        probePath,
        path.join(REPO_ROOT, 'cli.js'),
        'statusline',
        '--session',
        targetId,
        '--cli-dir',
        cliDir,
        '--state-dir',
        stateDir,
        '--ag-dir',
        agDir
      ],
      { encoding: 'utf8', input: '', windowsHide: true }
    );
    const statusProbe = JSON.parse(fs.readFileSync(probeOutPath, 'utf8'));
    assert.equal(
      statusProbe.fileCount,
      1,
      'statusline --session must read only 1 transcript out of 128'
    );
    assert.ok(
      statusProbe.readBytes <= 8192,
      `statusline readBytes ${statusProbe.readBytes} > 8192`
    );
    assert.ok(statusOut.includes('1.2K'), `expected 1.2K in statusline output, got: ${statusOut}`);

    const monOut = execFileSync(
      process.execPath,
      [
        '-r',
        probePath,
        path.join(REPO_ROOT, 'cli.js'),
        'monitor',
        '--once',
        '--json',
        '--session',
        targetId.slice(0, 8),
        '--cli-dir',
        cliDir,
        '--state-dir',
        stateDir,
        '--ag-dir',
        agDir
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    const monProbe = JSON.parse(fs.readFileSync(probeOutPath, 'utf8'));
    const monJson = JSON.parse(monOut);
    assert.equal(
      monProbe.fileCount,
      1,
      'monitor --session shortId must read only 1 transcript out of 128'
    );
    assert.ok(monProbe.readBytes <= 8192);
    assert.equal(monJson.sessions.length, 1);
    assert.equal(monJson.sessions[0].sessionId, targetId);

    const fullScan = scanCliSessions({ agCliDir: cliDir, agDir, stateDir, bypassCache: true });
    assert.equal(
      fullScan.sessions.length,
      128,
      'unfiltered scan must still return all 128 sessions'
    );

    const livePid = process.pid;
    recordProcessSessionBinding({ pid: livePid, sessionId: targetId, stateDir });
    const uncreatedId = 'cccccccc-1111-4222-8333-000000000099';
    const missingOut = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'cli.js'),
        'statusline',
        '--session',
        uncreatedId,
        '--target-pid',
        String(livePid),
        '--cli-dir',
        cliDir,
        '--state-dir',
        stateDir,
        '--ag-dir',
        agDir
      ],
      { encoding: 'utf8', input: '', windowsHide: true }
    );
    assert.equal(
      missingOut.includes('1.2K'),
      false,
      'explicit missing --session B must not fall back to PID-bound session A'
    );

    const conflictOut = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'cli.js'),
        'statusline',
        '--session',
        uncreatedId,
        '--target-pid',
        String(livePid),
        '--cli-dir',
        cliDir,
        '--state-dir',
        stateDir,
        '--ag-dir',
        agDir
      ],
      { encoding: 'utf8', input: JSON.stringify({ session_id: targetId }), windowsHide: true }
    );
    assert.equal(
      conflictOut.includes('1.2K'),
      false,
      'explicit --session must take precedence over conflicting stdin session_id'
    );

    const profileRoot = path.join(tmpDir, 'multi-profile');
    const sharedId = 'dddddddd-1111-4222-8333-000000000007';
    const profAFile = path.join(
      profileRoot,
      'profiles',
      'profA',
      'brain',
      sharedId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    const profBFile = path.join(
      profileRoot,
      'profiles',
      'profB',
      'brain',
      sharedId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    );
    fs.mkdirSync(path.dirname(profAFile), { recursive: true });
    fs.mkdirSync(path.dirname(profBFile), { recursive: true });
    fs.writeFileSync(
      profAFile,
      `${JSON.stringify({ model: 'model-X', input_tokens: 1100, output_tokens: 134 })}\n`,
      'utf8'
    );
    fs.writeFileSync(
      profBFile,
      `${JSON.stringify({ type: 'USER_INPUT', model: 'model-Y' })}\n`,
      'utf8'
    );
    fs.utimesSync(profAFile, 1700000000, 1700000000);
    fs.utimesSync(profBFile, 1800000000, 1800000000);

    const multiScan = scanCliSessions({
      agCliDir: profileRoot,
      agDir,
      stateDir,
      bypassCache: true
    });
    assert.equal(multiScan.sessions.length, 1);
    const mergedSess = multiScan.sessions[0];
    assert.equal(mergedSess.model, 'model-Y');
    assert.equal(
      mergedSess.contextUsedTokens,
      null,
      'newer profile unknown usage must not inherit stale profile tokens'
    );
    assert.equal(mergedSess.sessionTotalTokens, 0);
    assert.equal(mergedSess.stepCount, 1);

    const ledgerPathJ = path.join(stateDir, 'usage_ledger.json');
    fs.writeFileSync(
      ledgerPathJ,
      JSON.stringify({
        version: 1,
        calls: {
          [`cli-${sharedId}-1`]: {
            callId: `cli-${sharedId}-1`,
            cascadeId: sharedId,
            source: 'cli',
            model: 'model-Y',
            inputTokens: 500,
            outputTokens: 100,
            totalTokens: 600,
            timestampMs: 1800000100000,
            stepIndex: 1,
            status: 'final'
          }
        }
      }),
      'utf8'
    );
    const multiWithLedger = scanCliSessions({
      agCliDir: profileRoot,
      agDir,
      stateDir,
      ledgerPath: ledgerPathJ,
      bypassCache: true
    });
    assert.equal(multiWithLedger.sessions.length, 1);
    assert.equal(
      multiWithLedger.sessions[0].sessionTotalTokens,
      600,
      'real ledger must merge verified session calls without amplifying across duplicate profile IDs'
    );
    assert.equal(multiWithLedger.sessions[0].contextUsedTokens, 600);

    const emptyScan = scanCliSessions({
      agCliDir: path.join(tmpDir, 'empty-cli'),
      agDir,
      stateDir,
      bypassCache: true
    });
    assert.deepEqual(emptyScan.sessions, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W63-K tail reader preserves exact-boundary full lines and companion summary stops at session boundary with maxRecords cache key', () => {
  const tmpDir = makeTmpDir('acv-w63-group-k-');
  try {
    const boundaryLog = path.join(tmpDir, 'boundary.jsonl');
    const prefixLine = '{"sessionId":"A"}\n';
    assert.equal(Buffer.byteLength(prefixLine, 'utf8'), 18);
    const tailBase = '{"sessionId":"B","usedTokens":1234}';
    const tailLine = `${tailBase}${' '.repeat(65535 - Buffer.byteLength(tailBase, 'utf8'))}\n`;
    assert.equal(Buffer.byteLength(tailLine, 'utf8'), 65536);
    fs.writeFileSync(boundaryLog, prefixLine + tailLine, 'utf8');

    const res65537 = readTailJsonlRecordsSync(boundaryLog, { maxBytes: 65537 });
    assert.equal(res65537.stats.validLines, 1);
    assert.equal(res65537.stats.oversizedLines, 0);
    assert.equal(res65537.latest.sessionId, 'B');
    assert.equal(res65537.latest.usedTokens, 1234);

    const res65536 = readTailJsonlRecordsSync(boundaryLog, { maxBytes: 65536 });
    assert.equal(
      res65536.stats.validLines,
      1,
      'exact 65536 line boundary must preserve full record B'
    );
    assert.equal(res65536.stats.oversizedLines, 0);
    assert.equal(res65536.stats.droppedPartialHead, false);
    assert.equal(res65536.latest.sessionId, 'B');
    assert.equal(res65536.latest.usedTokens, 1234);

    const res65535 = readTailJsonlRecordsSync(boundaryLog, { maxBytes: 65535 });
    assert.equal(
      res65535.stats.validLines,
      0,
      'mid-line start at 65535 must continue dropping partial head'
    );
    assert.equal(res65535.stats.droppedPartialHead, true);

    const crlfLog = path.join(tmpDir, 'crlf.jsonl');
    const crlfPrefix = '{"sessionId":"A"}\r\n';
    const crlfTail = '{"sessionId":"B","usedTokens":77}\r\n';
    fs.writeFileSync(crlfLog, crlfPrefix + crlfTail, 'utf8');
    const crlfRes = readTailJsonlRecordsSync(crlfLog, {
      maxBytes: Buffer.byteLength(crlfTail, 'utf8')
    });
    assert.equal(crlfRes.stats.validLines, 1);
    assert.equal(crlfRes.latest.sessionId, 'B');
    assert.equal(crlfRes.latest.usedTokens, 77);

    const utf8Log = path.join(tmpDir, 'utf8-partial.jsonl');
    fs.writeFileSync(
      utf8Log,
      '{"sessionId":"A","note":"中文测试内容"}\n{"sessionId":"B","usedTokens":42}\n{"partial":',
      'utf8'
    );
    const utf8Chunk = readFileTailChunkSync(utf8Log, { maxBytes: 54 });
    assert.equal(utf8Chunk.droppedPartialHead, true);
    const utf8Parsed = readTailJsonlRecordsSync(utf8Log, { maxBytes: 54 });
    assert.equal(utf8Parsed.stats.validLines, 1);
    assert.equal(utf8Parsed.latest.sessionId, 'B');
    assert.equal(utf8Parsed.stats.droppedPartialTail, true);

    clearCompanionCaches();
    const crossSessionLog = path.join(tmpDir, 'cross-session.jsonl');
    fs.writeFileSync(
      crossSessionLog,
      [
        JSON.stringify({ sessionId: 'A', model: 'X', usedTokens: 1234, limitTokens: 2000 }),
        JSON.stringify({ sessionId: 'B', model: 'Y' })
      ].join('\n') + '\n',
      'utf8'
    );

    const crossSum = collectCliSessionTailSummary(crossSessionLog, { maxRecords: 2 });
    assert.equal(crossSum.sessionId, 'B');
    assert.equal(crossSum.model, 'Y');
    assert.equal(crossSum.usedTokens, null, 'must not backfill tokens from different session A');
    assert.equal(crossSum.limitTokens, null);

    const sparseSameLog = path.join(tmpDir, 'sparse-same.jsonl');
    fs.writeFileSync(
      sparseSameLog,
      [
        JSON.stringify({ sessionId: 'S1', model: 'X', usedTokens: 1234, limitTokens: 2000 }),
        JSON.stringify({ sessionId: 'S1', model: 'Y' })
      ].join('\n') + '\n',
      'utf8'
    );

    const sMax2 = collectCliSessionTailSummary(sparseSameLog, { maxRecords: 2 });
    assert.equal(sMax2.usedTokens, 1234);
    assert.equal(sMax2.limitTokens, 2000);
    assert.equal(sMax2.fromCache, false);

    const sMax1Cached = collectCliSessionTailSummary(sparseSameLog, { maxRecords: 1 });
    const sMax1NoCache = collectCliSessionTailSummary(sparseSameLog, {
      maxRecords: 1,
      noCache: true
    });
    assert.equal(
      sMax1Cached.usedTokens,
      null,
      'maxRecords=1 must not hit maxRecords=2 cache entry'
    );
    assert.equal(sMax1Cached.limitTokens, null);
    assert.equal(sMax1Cached.usedTokens, sMax1NoCache.usedTokens);
    assert.equal(sMax1Cached.limitTokens, sMax1NoCache.limitTokens);
  } finally {
    clearCompanionCaches();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
