'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const taskQuota = require(path.join(ROOT, 'lib', 'meter-task-quota.js'));
const collector = require(path.join(ROOT, 'lib', 'meter-collector.js'));

function makeHostSnap({
  accountScopeKey = 'acct:test-user',
  accountMasked = 'u***@example.com',
  fetchedAtMs,
  h5 = 0.9,
  d7 = 0.9,
  h5ResetMs = null,
  d7ResetMs = null,
  thirdPartyH5 = 0.95,
  thirdPartyD7 = 0.95
}) {
  const defaultH5Reset = h5ResetMs ?? fetchedAtMs + 4 * 3600 * 1000;
  const defaultD7Reset = d7ResetMs ?? fetchedAtMs + 6 * 24 * 3600 * 1000;
  return {
    ok: true,
    accountScopeKey,
    accountMasked,
    identityVerified: Boolean(accountScopeKey),
    fetchedAtMs,
    lastSuccessAtMs: fetchedAtMs,
    dataFreshness: 'host_default',
    snapshot: {
      fetchedAtMs,
      pools: [
        {
          poolKey: 'shared_gemini_main',
          title: 'Gemini',
          sourceType: 'quota_summary_and_configs',
          buckets: [
            {
              bucketId: 'b-5h',
              windowKey: '5h',
              remainingFraction: h5,
              resetAtMs: defaultH5Reset,
              resetTimeIso: new Date(defaultH5Reset).toISOString()
            },
            {
              bucketId: 'b-7d',
              windowKey: 'weekly',
              remainingFraction: d7,
              resetAtMs: defaultD7Reset,
              resetTimeIso: new Date(defaultD7Reset).toISOString()
            }
          ]
        },
        {
          poolKey: 'shared_3p_pool',
          title: 'Third Party',
          sourceType: 'quota_summary_and_configs',
          buckets: [
            {
              bucketId: 'b3-5h',
              windowKey: '5h',
              remainingFraction: thirdPartyH5,
              resetAtMs: defaultH5Reset,
              resetTimeIso: new Date(defaultH5Reset).toISOString()
            },
            {
              bucketId: 'b3-7d',
              windowKey: 'weekly',
              remainingFraction: thirdPartyD7,
              resetAtMs: defaultD7Reset,
              resetTimeIso: new Date(defaultD7Reset).toISOString()
            }
          ]
        }
      ]
    }
  };
}

function extractFunctionSource(code, fnName) {
  const sig = `function ${fnName}(`;
  const start = code.indexOf(sig);
  assert.ok(start >= 0, `Missing function ${fnName}`);
  const parenStart = code.indexOf('(', start);
  let parenDepth = 0;
  let parenEnd = -1;
  for (let i = parenStart; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  assert.ok(parenEnd >= 0, `Missing closing paren for ${fnName}`);
  const braceStart = code.indexOf('{', parenEnd);
  assert.ok(braceStart >= 0, `Missing body for ${fnName}`);
  let depth = 0;
  for (let i = braceStart; i < code.length; i += 1) {
    const ch = code[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body for ${fnName}`);
}

test('Same-tree parent and subagent are exempt from concurrent_ambiguous while unrelated tasks still flag concurrency', () => {
  const t0 = 1_760_000_000_000;
  const tracker = taskQuota.createTaskQuotaTracker({ syncWindowMs: 60_000 });
  const startSnap = makeHostSnap({ fetchedAtMs: t0, h5: 0.9, d7: 0.9 });
  tracker.recordSnapshot(startSnap, { nowMs: t0 });

  tracker.beginTask({
    taskId: 'parent-sess::user_1',
    sessionId: 'parent-sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    modelId: 'gemini-4-neon',
    nowMs: t0 + 1000
  });

  tracker.beginTask({
    taskId: 'child-sess::user_0',
    sessionId: 'child-sess',
    parentTaskId: 'parent-sess::user_1',
    rootTaskId: 'parent-sess::user_1',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    modelId: 'gemini-4-neon',
    nowMs: t0 + 2000
  });

  const rollupObs = tracker.attachSubagentToTask('parent-sess::user_1', {
    childSessionId: 'child-sess',
    modelId: 'claude-sonnet-4',
    poolKey: 'shared_3p_pool',
    isSubagent: true,
    waiting: true,
    nowMs: t0 + 2500
  });
  assert.equal(rollupObs.subagentRollup.childCount, 1);
  assert.deepEqual(rollupObs.subagentRollup.childSessionIds, ['child-sess']);
  assert.equal(rollupObs.subagentRollup.subagentCallCount, 1);
  assert.equal(rollupObs.subagentRollup.waitingForSubagents, true);
  assert.equal(rollupObs.mixedPool, true);
  assert.ok(rollupObs.poolKeys.includes('shared_3p_pool'));

  tracker.finishTask('child-sess::user_0', { nowMs: t0 + 5000 });
  const endSnap = makeHostSnap({ fetchedAtMs: t0 + 7000, h5: 0.82, d7: 0.8 });
  tracker.recordSnapshot(endSnap, { nowMs: t0 + 7000 });
  const finalParent = tracker.finishTask('parent-sess::user_1', {
    endSnapshot: endSnap,
    nowMs: t0 + 7000
  });

  assert.equal(finalParent.windows['5h'].status, 'observed');
  assert.equal(finalParent.windows.weekly.status, 'observed');
  assert.equal(finalParent.windows['5h'].deltaPp, 8);
  assert.equal(finalParent.windows.weekly.deltaPp, 10);
  assert.equal(finalParent.subagentRollup.waitingForSubagents, undefined);
  assert.equal(finalParent.accountSegments[0].concurrentTaskIds.length, 0);

  const t1 = t0 + 100_000;
  const s1 = makeHostSnap({ fetchedAtMs: t1, h5: 0.8, d7: 0.8 });
  tracker.recordSnapshot(s1, { nowMs: t1 });
  tracker.beginTask({
    taskId: 'sess-a::user_1',
    sessionId: 'sess-a',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    nowMs: t1 + 1000
  });
  tracker.beginTask({
    taskId: 'sess-b::user_1',
    sessionId: 'sess-b',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    nowMs: t1 + 2000
  });
  const s2 = makeHostSnap({ fetchedAtMs: t1 + 5000, h5: 0.75, d7: 0.78 });
  const obsA = tracker.finishTask('sess-a::user_1', { endSnapshot: s2, nowMs: t1 + 5000 });
  assert.equal(obsA.windows.weekly.status, 'concurrent_ambiguous');
});

test('findActiveSubagentsForParent defers only on running children, ignores idle residents, and guards stale timeouts', () => {
  const now = 1_760_000_600_000;
  const parentId = '11111111-1111-1111-1111-111111111111';
  const trajectories = {
    [parentId]: {
      status: 'CASCADE_RUN_STATUS_IDLE',
      lastModifiedTime: new Date(now - 2000).toISOString()
    },
    '22222222-2222-2222-2222-222222222222': {
      parentConversationId: parentId,
      status: 'CASCADE_RUN_STATUS_RUNNING',
      lastModifiedTime: new Date(now - 3000).toISOString()
    },
    '33333333-3333-3333-3333-333333333333': {
      parentCascadeId: parentId,
      status: 'CASCADE_RUN_STATUS_IDLE',
      lastModifiedTime: new Date(now - 10_000).toISOString()
    },
    '44444444-4444-4444-4444-444444444444': {
      parentCascadeId: parentId,
      status: 'CASCADE_RUN_STATUS_IDLE',
      lastModifiedTime: new Date(now - 3_600_000).toISOString()
    },
    '55555555-5555-5555-5555-555555555555': {
      rootCascadeId: parentId,
      status: 'CASCADE_RUN_STATUS_RUNNING',
      lastModifiedTime: new Date(now - 10 * 60 * 1000).toISOString()
    }
  };

  const res = collector.findActiveSubagentsForParent(parentId, trajectories, {
    nowMs: now,
    turnStartedAtMs: now - 30_000,
    staleWaitMs: 5 * 60 * 1000
  });
  assert.deepEqual(
    res.activeRunningChildren.map((c) => c.cascadeId),
    ['22222222-2222-2222-2222-222222222222']
  );
  assert.deepEqual(res.timedOutChildIds, ['55555555-5555-5555-5555-555555555555']);
  assert.ok(res.recentChildren.some((c) => c.cascadeId === '33333333-3333-3333-3333-333333333333'));
  assert.ok(
    !res.recentChildren.some((c) => c.cascadeId === '44444444-4444-4444-4444-444444444444')
  );

  const resBudget = collector.findActiveSubagentsForParent(parentId, trajectories, {
    nowMs: now,
    turnStartedAtMs: now - 30_000,
    waitStartedAtMs: now - 20 * 60 * 1000,
    maxWaitMs: 15 * 60 * 1000
  });
  assert.equal(resBudget.activeRunningChildren.length, 0);
  assert.ok(resBudget.timedOutChildIds.includes('22222222-2222-2222-2222-222222222222'));
});

test('End-to-end collect() defers parent task settlement while child subagent is running and settles once child finishes', async () => {
  collector.resetTaskQuotaHistoryForTest();
  collector.clearIncrementalReadCachesForTest();
  const tmpStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-subagent-defer-'));
  const parentId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const childId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  let phase = 0;
  const baseSteps = [
    {
      userInput: { userResponse: 'Summarize the local video via subagent' },
      createdAt: new Date(Date.now() - 5000).toISOString()
    },
    {
      plannerResponse: { response: 'Delegating to subagent...' },
      createdAt: new Date(Date.now() - 3000).toISOString()
    }
  ];
  const gmRows = [
    {
      stepIndices: [1],
      chatModel: {
        model: 'MODEL_GEMINI_4_NEON',
        modelDisplayName: 'Gemini 4 Neon',
        usage: { inputTokens: 10000, outputTokens: 500 }
      }
    }
  ];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const method = String(req.url || '')
        .split('/')
        .pop();
      const nowIso = new Date().toISOString();
      let payload = {};
      if (method === 'GetAllCascadeTrajectories') {
        payload = {
          trajectorySummaries: {
            [parentId]: {
              status: phase === 0 ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
              stepCount: baseSteps.length,
              lastModifiedTime: nowIso
            },
            [childId]: {
              parentConversationId: parentId,
              status: phase === 1 ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
              stepCount: 2,
              lastModifiedTime: nowIso
            }
          }
        };
      } else if (method === 'GetCascadeTrajectorySteps') {
        const parsed = body ? JSON.parse(body) : {};
        const off = Number(parsed.stepOffset || 0);
        payload = { steps: baseSteps.slice(off) };
      } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
        const parsed = body ? JSON.parse(body) : {};
        const off = Number(parsed.generatorMetadataOffset || 0);
        payload = { generatorMetadata: gmRows.slice(off) };
      } else if (method === 'GetUserStatus') {
        payload = {
          userStatus: {
            email: 'tester@example.com',
            cascadeModelConfigData: { clientModelConfigs: [] }
          }
        };
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  const acctKey = collector.buildAccountScopeKey('tester@example.com');

  try {
    const tracker = collector.getTaskQuotaTracker();
    const tStart = Date.now() - 2000;
    const snapStart = makeHostSnap({
      accountScopeKey: acctKey,
      fetchedAtMs: tStart,
      h5: 0.9,
      d7: 0.9
    });
    tracker.recordSnapshot(snapStart, { nowMs: tStart });
    collector.rememberQuotaFetchForTaskQuota(snapStart, tStart);

    phase = 0;
    const r0 = await collector.collect(origin, parentId, {
      csrfToken: 'test-token',
      force: true,
      stateDir: tmpStateDir
    });
    assert.equal(r0.taskQuotaSnapshots[0].taskStatus, 'running');

    phase = 1;
    const r1 = await collector.collect(origin, parentId, {
      csrfToken: 'test-token',
      force: true,
      stateDir: tmpStateDir
    });
    assert.equal(r1.taskQuotaSnapshots[0].taskStatus, 'running');
    assert.equal(r1.taskQuotaSnapshots[0].subagentRollup?.waitingForSubagents, true);
    assert.ok(r1.taskQuotaSnapshots[0].subagentRollup?.childSessionIds?.includes(childId));

    phase = 2;
    const tEnd = Date.now() + 200;
    const snapEnd = makeHostSnap({
      accountScopeKey: acctKey,
      fetchedAtMs: tEnd,
      h5: 0.8,
      d7: 0.81
    });
    collector.rememberQuotaFetchForTaskQuota(snapEnd);

    const r2 = await collector.collect(origin, parentId, {
      csrfToken: 'test-token',
      force: true,
      stateDir: tmpStateDir
    });
    tracker.recordSnapshot(snapEnd, { nowMs: tEnd });
    const finalObs = tracker.getTaskObservation(r2.taskQuotaSnapshots[0].taskId, tEnd);
    assert.equal(finalObs.taskStatus, 'completed');
    assert.equal(finalObs.subagentRollup?.waitingForSubagents, undefined);
    assert.ok(finalObs.subagentRollup?.childSessionIds?.includes(childId));
    assert.equal(finalObs.windows.weekly.status, 'observed');
    assert.equal(finalObs.windows.weekly.deltaPp, 9);
  } finally {
    server.close();
    collector.resetTaskQuotaHistoryForTest();
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(tmpStateDir, { recursive: true, force: true });
  }
});

test('reconcileEstimatedTurnsWithRealSnapshot weights by costUSD when complete and safely falls back to tokens on mixed pricing', () => {
  const t0 = 1_760_100_000_000;
  const prevSnap = makeHostSnap({ fetchedAtMs: t0, h5: 0.9, d7: 0.9 });
  const nextSnap = makeHostSnap({ fetchedAtMs: t0 + 30_000, h5: 0.8, d7: 0.8 });

  const turnA = taskQuota.createEstimatedTurnQuotaObservation({
    taskId: 'sess::turn-a',
    sessionId: 'sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    turnTokens: 200_000,
    turnCostUSD: 0.1,
    startedAtMs: t0 + 1000,
    endedAtMs: t0 + 5000,
    nowMs: t0 + 5000
  });
  const turnB = taskQuota.createEstimatedTurnQuotaObservation({
    taskId: 'sess::turn-b',
    sessionId: 'sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    turnTokens: 200_000,
    turnCostUSD: 0.9,
    subagentCount: 2,
    subagentTokens: 160_000,
    subagentCostUSD: 0.8,
    startedAtMs: t0 + 6000,
    endedAtMs: t0 + 25_000,
    nowMs: t0 + 25_000
  });

  const recCost = taskQuota.reconcileEstimatedTurnsWithRealSnapshot({
    prevRealSnap: prevSnap,
    nextRealSnap: nextSnap,
    estimatedTurns: [turnA, turnB],
    nowMs: t0 + 31_000
  });
  assert.equal(recCost.ok, true);
  assert.equal(
    recCost.windowReports['shared_gemini_main:weekly'].apportionmentWeightBasis,
    'cost_usd'
  );
  assert.equal(recCost.turns[0].windows.weekly.apportionmentWeightBasis, 'cost_usd');
  assert.equal(recCost.turns[0].windows.weekly.deltaPp, 1);
  assert.equal(recCost.turns[1].windows.weekly.deltaPp, 9);
  assert.equal(recCost.turns[1].subagentRollup.childCount, 2);

  const turnUnpriced = taskQuota.createEstimatedTurnQuotaObservation({
    taskId: 'sess::turn-unpriced',
    sessionId: 'sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    turnTokens: 200_000,
    startedAtMs: t0 + 6000,
    endedAtMs: t0 + 25_000,
    nowMs: t0 + 25_000
  });
  const recFallback = taskQuota.reconcileEstimatedTurnsWithRealSnapshot({
    prevRealSnap: prevSnap,
    nextRealSnap: nextSnap,
    estimatedTurns: [turnA, turnUnpriced],
    nowMs: t0 + 31_000
  });
  assert.equal(recFallback.ok, true);
  assert.equal(
    recFallback.windowReports['shared_gemini_main:weekly'].apportionmentWeightBasis,
    'tokens'
  );
  assert.equal(recFallback.turns[0].windows.weekly.deltaPp, 5);
  assert.equal(recFallback.turns[1].windows.weekly.deltaPp, 5);

  const resetMs = t0 + 10_000;
  const preResetSnap = makeHostSnap({
    fetchedAtMs: t0,
    h5: 0.4,
    d7: 0.4,
    h5ResetMs: resetMs,
    d7ResetMs: resetMs
  });
  const postResetSnap = makeHostSnap({
    fetchedAtMs: t0 + 40_000,
    h5: 0.9,
    d7: 0.9,
    h5ResetMs: resetMs + 5 * 3600 * 1000,
    d7ResetMs: resetMs + 7 * 24 * 3600 * 1000
  });
  const postTurn1 = taskQuota.createEstimatedTurnQuotaObservation({
    taskId: 'sess::post-1',
    sessionId: 'sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    turnTokens: 100_000,
    turnCostUSD: 0.2,
    startedAtMs: resetMs + 1000,
    endedAtMs: resetMs + 5000,
    nowMs: resetMs + 5000
  });
  const postTurn2 = taskQuota.createEstimatedTurnQuotaObservation({
    taskId: 'sess::post-2',
    sessionId: 'sess',
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    turnTokens: 100_000,
    turnCostUSD: 0.8,
    startedAtMs: resetMs + 6000,
    endedAtMs: resetMs + 15_000,
    nowMs: resetMs + 15_000
  });
  const recPost = taskQuota.reconcileEstimatedTurnsWithRealSnapshot({
    prevRealSnap: preResetSnap,
    nextRealSnap: postResetSnap,
    estimatedTurns: [postTurn1, postTurn2],
    nowMs: t0 + 41_000
  });
  assert.equal(recPost.ok, true);
  assert.equal(recPost.turns[0].windows.weekly.apportionmentWeightBasis, 'cost_usd');
  assert.equal(recPost.turns[0].windows.weekly.deltaPp, 2);
  assert.equal(recPost.turns[1].windows.weekly.deltaPp, 8);
});

test('Task quota history serialization preserves subagentRollup, rootTaskId, and turnCostUSD without leaking secrets', () => {
  const sample = {
    schemaVersion: 1,
    taskId: 'parent-1::user_2',
    sessionId: 'parent-1',
    rootTaskId: 'parent-1::user_2',
    parentTaskId: null,
    turnCostUSD: 0.42,
    subagentRollup: {
      childCount: 2,
      childSessionIds: ['child-a', 'child-b'],
      subagentCallCount: 4,
      subagentTokens: 180_000
    },
    accountScopeKey: 'acct:hash123',
    accountMasked: 'u***@example.com',
    email: 'secret@example.com',
    windows: {
      '5h': { windowKey: '5h', status: 'observed', deltaPp: 4.5, settled: true },
      weekly: { windowKey: 'weekly', status: 'observed', deltaPp: 2.1, settled: true }
    }
  };
  const serialized = taskQuota.serializeTaskQuotaHistoryEntry(sample);
  assert.ok(serialized);
  assert.equal(serialized.email, undefined);
  assert.equal(serialized.turnCostUSD, 0.42);
  assert.equal(serialized.subagentRollup.childCount, 2);
  assert.deepEqual(serialized.subagentRollup.childSessionIds, ['child-a', 'child-b']);

  const payload = taskQuota.buildTaskQuotaHistoryPayload(new Map([['parent-1', [sample]]]));
  const parsed = taskQuota.parseTaskQuotaHistoryPayload(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.sessions[0].entries[0].subagentRollup.childCount, 2);
  assert.equal(parsed.sessions[0].entries[0].turnCostUSD, 0.42);
});

test('Renderer source and bundle preserve subagentCalls on main turns, pass turnCostUSD, and show subagent rollup in hover card', () => {
  for (const relPath of ['src/renderer/main.js', 'lib/meter-renderer.js']) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    assert.match(
      src,
      /subagentCalls:\s*tSubCalls/,
      `${relPath} must attach subagentCalls to main turn objects`
    );
    assert.match(
      src,
      /backendWaitingSubagents/,
      `${relPath} must defer renderer finishTask while backend waits for subagents`
    );
    assert.match(
      src,
      /turnCostUSD !== null \? \{ turnCostUSD \} : \{\}/,
      `${relPath} must forward turnCostUSD to estimated turns`
    );
    assert.match(
      src,
      /ag-tfh-subagent-pill/,
      `${relPath} must render subagent count pill in turn hover header`
    );
    assert.match(
      src,
      /ag-tfh-subagent-rollup/,
      `${relPath} must render subagent rollup summary row in turn hover card`
    );

    const buildFnSrc = extractFunctionSource(src, 'buildAuthoritativeMainTurns');
    const ctx = vm.createContext({
      state: {
        route: 'sess-main',
        sessionTimeline: {
          cascadeId: 'sess-main',
          turns: [
            {
              turnIndex: 1,
              stepIndex: 2,
              calls: [
                {
                  callId: 'c-main',
                  agentRole: 'main',
                  inputTokens: 10_000,
                  outputTokens: 500,
                  costUSD: 0.05
                },
                {
                  callId: 'c-sub1',
                  agentRole: 'subagent',
                  cascadeId: 'sub-1',
                  inputTokens: 80_000,
                  outputTokens: 2000,
                  costUSD: 0.45
                }
              ]
            }
          ]
        },
        sessionCalls: []
      },
      groupSessionCallsByTurns: null
    });
    vm.runInContext(`${buildFnSrc}; globalThis.__res = buildAuthoritativeMainTurns();`, ctx);
    assert.equal(ctx.__res.source, 'timeline');
    assert.equal(ctx.__res.turns.length, 1);
    assert.equal(ctx.__res.turns[0].calls.length, 1);
    assert.equal(ctx.__res.turns[0].calls[0].callId, 'c-main');
    assert.equal(ctx.__res.turns[0].subagentCalls.length, 1);
    assert.equal(ctx.__res.turns[0].subagentCalls[0].callId, 'c-sub1');
  }
});

test('Subagent rollup guards against root self-reference, multi-hop grandchild cycles, and zero-cost token turns', () => {
  const now = 1_760_200_000_000;
  const rootId = '11111111-1111-1111-1111-111111111111';
  const childId = '22222222-2222-2222-2222-222222222222';
  const grandChildId = '33333333-3333-3333-3333-333333333333';
  const cycA = '44444444-4444-4444-4444-444444444444';
  const cycB = '55555555-5555-5555-5555-555555555555';

  const trajectories = {
    [rootId]: {
      rootCascadeId: rootId,
      status: 'CASCADE_RUN_STATUS_IDLE',
      lastModifiedTime: new Date(now - 1000).toISOString()
    },
    [childId]: {
      parentCascadeId: rootId,
      status: 'CASCADE_RUN_STATUS_IDLE',
      lastModifiedTime: new Date(now - 2000).toISOString()
    },
    [grandChildId]: {
      parentCascadeId: childId,
      status: 'CASCADE_RUN_STATUS_RUNNING',
      lastModifiedTime: new Date(now - 1500).toISOString()
    },
    [cycA]: {
      parentCascadeId: cycB,
      status: 'CASCADE_RUN_STATUS_RUNNING',
      lastModifiedTime: new Date(now - 1000).toISOString()
    },
    [cycB]: {
      parentCascadeId: cycA,
      status: 'CASCADE_RUN_STATUS_RUNNING',
      lastModifiedTime: new Date(now - 1000).toISOString()
    }
  };

  const deepRes = collector.findActiveSubagentsForParent(rootId, trajectories, { nowMs: now });
  assert.deepEqual(
    deepRes.activeRunningChildren.map((c) => c.cascadeId),
    [grandChildId]
  );

  const tracker = taskQuota.createTaskQuotaTracker({ syncWindowMs: 60_000 });
  tracker.beginTask({
    taskId: `${rootId}::user_0`,
    sessionId: rootId,
    parentTaskId: `${rootId}::user_0`,
    accountScopeKey: 'acct:test-user',
    poolKey: 'shared_gemini_main',
    nowMs: now
  });
  const selfAttachObs = tracker.attachSubagentToTask(`${rootId}::user_0`, {
    childSessionId: rootId,
    isSubagent: true,
    nowMs: now + 500
  });
  assert.equal(selfAttachObs.subagentRollup, undefined);

  const wRes = taskQuota.resolveApportionmentWeights(
    [
      { turnTokens: 50_000, turnCostUSD: 0.25 },
      { turnTokens: 50_000, turnCostUSD: 0 }
    ],
    'weekly'
  );
  assert.equal(wRes.weightBasis, 'tokens');
});
