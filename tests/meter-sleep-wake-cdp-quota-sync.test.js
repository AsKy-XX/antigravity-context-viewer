'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const liveHost = require('../lib/live-host');
const collector = require('../lib/meter-collector');

const ROOT = path.resolve(__dirname, '..');
const SIDECAR_MAIN_URL = pathToFileURL(path.join(ROOT, 'sidecars', 'panel', 'main.mjs')).href;

test('CDP bridge: inconclusive probe during sleep-freeze does not poison direct-ok cache, and ever-bridged page auto-reattaches after disconnect', async () => {
  let phase = 'frozen';
  let closeCb = null;
  let attachEvalCount = 0;

  const mockFactory = async () => {
    if (phase === 'frozen') {
      throw new Error('CDP eval timeout (page frozen after sleep)');
    }
    return {
      call: async () => ({}),
      evaluateValue: async (expr) => {
        if (expr.includes('__AGContextMeterNeedCdpBridge')) return 'blocked';
        if (expr.includes('__agMeterCdpBridgeId || ""')) return '';
        if (expr.includes('__AGContextMeterHostTransport')) {
          attachEvalCount += 1;
          return true;
        }
        return true;
      },
      evaluate: async () => ({ result: { value: true } }),
      onEvent: () => () => {},
      onClose: (fn) => {
        closeCb = fn;
        return () => {};
      },
      close: () => {}
    };
  };

  const mgr = liveHost.createCdpBridgeManager({
    secret: 'test-sleep-secret',
    getPort: () => 53718,
    createCdpClientFn: mockFactory,
    backendSource: 'native-sidecar'
  });

  const page = {
    id: 'sleep-page-1',
    type: 'page',
    url: 'http://127.0.0.1:63648/c/test-session',
    webSocketDebuggerUrl: 'ws://127.0.0.1:63615/devtools/page/sleep-page-1'
  };

  try {
    await mgr.syncPages([page]);
    assert.equal(mgr.getActiveCount(), 0);

    phase = 'awake';
    await mgr.syncPages([page]);
    assert.equal(mgr.getActiveCount(), 1);
    assert.equal(attachEvalCount, 1);

    assert.equal(typeof closeCb, 'function');
    closeCb();
    assert.equal(mgr.getActiveCount(), 0);

    await mgr.syncPages([page]);
    assert.equal(mgr.getActiveCount(), 1);
    assert.equal(attachEvalCount, 2);

    assert.equal(typeof mgr.clearDirectProbeCache, 'function');
    mgr.clearDirectProbeCache();
  } finally {
    mgr.closeAll();
  }
});

test('sidecar host liveness watcher: sleep time jump triggers onSleepResume callback', async () => {
  const mainMod = await import(SIDECAR_MAIN_URL);
  let fakeNow = 1000000;
  const resumeEvents = [];

  const watcher = mainMod.createHostLivenessWatcher({
    lsAddress: '127.0.0.1:63648',
    intervalMs: 4000,
    sleepJumpFactor: 3,
    now: () => fakeNow,
    probe: async () => true,
    onSleepResume: (info) => resumeEvents.push(info),
    autoStart: false
  });

  try {
    await watcher.checkOnce();
    assert.equal(resumeEvents.length, 0);

    fakeNow += 4000;
    await watcher.checkOnce();
    assert.equal(resumeEvents.length, 0);

    fakeNow += 600000;
    await watcher.checkOnce();
    assert.equal(resumeEvents.length, 1);
    assert.equal(resumeEvents[0].jumpMs, 600000);
  } finally {
    watcher.stop();
  }
});

test('meter-collector: non-forced query upgrades once to forceRefresh for passed unfull reset bucket and bounds recovery bypass', async () => {
  collector.resetQuotaHostCacheForTest();
  let calls = [];
  const baseNow = 1798463647000;
  const passedIso = new Date(baseNow - 40 * 60 * 1000).toISOString();
  const futureIso = new Date(baseNow + 4 * 3600 * 1000).toISOString();

  const mockConnect = async () => ({
    origin: 'http://127.0.0.1:63648',
    call: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            email: 'quota-test@example.com',
            planStatus: { planInfo: { teamsTier: 'TEAMS_TIER_PRO', planName: 'Pro' } },
            cascadeModelConfigData: {
              clientModelConfigs: [
                {
                  modelId: 'gemini-4-neon-high',
                  label: 'Gemini Neon (High)',
                  modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
                  quotaInfo: { remainingFraction: 1, resetTime: futureIso }
                }
              ]
            }
          }
        };
      }
      if (method === 'RetrieveUserQuotaSummary') {
        if (payload && payload.forceRefresh === true) {
          return {
            response: {
              groups: [
                {
                  displayName: 'Gemini Models',
                  buckets: [
                    {
                      bucketId: 'gemini-5h',
                      window: '5h',
                      remainingFraction: 1,
                      resetTime: futureIso
                    }
                  ]
                }
              ]
            }
          };
        }
        return {
          response: {
            groups: [
              {
                displayName: 'Gemini Models',
                buckets: [
                  {
                    bucketId: 'gemini-5h',
                    window: '5h',
                    remainingFraction: 0.17,
                    resetTime: passedIso
                  }
                ]
              }
            ]
          }
        };
      }
      return {};
    }
  });

  const res1 = await collector.fetchQuotaSnapshotFromHost({
    origin: 'http://127.0.0.1:63648',
    source: 'auto_poll',
    force: false,
    manual: false,
    enforceAutoQuotaGate: true,
    autoQuotaRefreshEnabled: true,
    autoQuotaRefreshIntervalMin: 15,
    nowMs: baseNow,
    connect: mockConnect
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.snapshot.pools[0].buckets[0].remainingFraction, 1);
  assert.equal(res1.forceRefreshApplied, true);
  assert.equal(calls.filter((c) => c.method === 'RetrieveUserQuotaSummary').length, 2);

  calls = [];
  const resHealthyGated = await collector.fetchQuotaSnapshotFromHost({
    origin: 'http://127.0.0.1:63648',
    source: 'transport_ready',
    force: false,
    manual: false,
    allowRecoveryRefresh: true,
    enforceAutoQuotaGate: true,
    autoQuotaRefreshEnabled: true,
    autoQuotaRefreshIntervalMin: 15,
    nowMs: baseNow + 40000,
    connect: mockConnect
  });
  assert.equal(resHealthyGated.gated, true);
  assert.equal(resHealthyGated.fromCacheOnly, true);
  assert.equal(calls.length, 0);

  collector.resetQuotaHostCacheForTest();
  let returnStalePassedOnForce = true;
  const mockStaleThenRecoverConnect = async () => ({
    origin: 'http://127.0.0.1:63648',
    call: async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'GetUserStatus') {
        return {
          userStatus: {
            email: 'quota-test@example.com',
            planStatus: { planInfo: { teamsTier: 'TEAMS_TIER_PRO', planName: 'Pro' } },
            cascadeModelConfigData: {
              clientModelConfigs: [
                {
                  modelId: 'gemini-4-neon-high',
                  label: 'Gemini Neon (High)',
                  modelOrAlias: { model: 'MODEL_PLACEHOLDER_M532' },
                  quotaInfo: { remainingFraction: 0.17, resetTime: passedIso }
                }
              ]
            }
          }
        };
      }
      if (method === 'RetrieveUserQuotaSummary') {
        if (!returnStalePassedOnForce && payload && payload.forceRefresh === true) {
          return {
            response: {
              groups: [
                {
                  displayName: 'Gemini Models',
                  buckets: [
                    {
                      bucketId: 'gemini-5h',
                      window: '5h',
                      remainingFraction: 1,
                      resetTime: futureIso
                    }
                  ]
                }
              ]
            }
          };
        }
        return {
          response: {
            groups: [
              {
                displayName: 'Gemini Models',
                buckets: [
                  {
                    bucketId: 'gemini-5h',
                    window: '5h',
                    remainingFraction: 0.17,
                    resetTime: passedIso
                  }
                ]
              }
            ]
          }
        };
      }
      return {};
    }
  });

  calls = [];
  const resSeed = await collector.fetchQuotaSnapshotFromHost({
    origin: 'http://127.0.0.1:63648',
    source: 'auto_poll',
    force: false,
    manual: false,
    enforceAutoQuotaGate: true,
    autoQuotaRefreshEnabled: true,
    autoQuotaRefreshIntervalMin: 15,
    nowMs: baseNow,
    connect: mockStaleThenRecoverConnect
  });
  assert.equal(resSeed.ok, true);
  assert.equal(resSeed.snapshot.pools[0].buckets[0].remainingFraction, 0.17);

  calls = [];
  returnStalePassedOnForce = false;
  const res2 = await collector.fetchQuotaSnapshotFromHost({
    origin: 'http://127.0.0.1:63648',
    source: 'transport_ready',
    force: false,
    manual: false,
    allowRecoveryRefresh: true,
    enforceAutoQuotaGate: true,
    autoQuotaRefreshEnabled: true,
    autoQuotaRefreshIntervalMin: 15,
    nowMs: baseNow + 40000,
    connect: mockStaleThenRecoverConnect
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.gated, undefined);
  assert.ok(calls.length >= 2);

  calls = [];
  const res3 = await collector.fetchQuotaSnapshotFromHost({
    origin: 'http://127.0.0.1:63648',
    source: 'transport_ready',
    force: false,
    manual: false,
    allowRecoveryRefresh: true,
    enforceAutoQuotaGate: true,
    autoQuotaRefreshEnabled: true,
    autoQuotaRefreshIntervalMin: 15,
    nowMs: baseNow + 50000,
    connect: mockStaleThenRecoverConnect
  });
  assert.equal(res3.gated, true);
  assert.equal(calls.length, 0);
});
