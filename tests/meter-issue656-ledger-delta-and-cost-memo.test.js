'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.resolve(__dirname, '..');
const core = require(path.join(ROOT_DIR, 'lib', 'meter-core'));
const storage = require(path.join(ROOT_DIR, 'lib', 'meter-storage'));
const collector = require(path.join(ROOT_DIR, 'lib', 'meter-collector'));
const { buildAccountScopeKey } = require(path.join(ROOT_DIR, 'lib', 'meter-accounts'));

function mkTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createTrackedWeakMap() {
  const wm = new WeakMap();
  const origGet = wm.get.bind(wm);
  const origSet = wm.set.bind(wm);
  const stats = {
    gets: 0,
    hits: 0,
    misses: 0,
    sets: 0
  };
  wm.get = (key) => {
    stats.gets += 1;
    const val = origGet(key);
    if (val !== undefined) {
      stats.hits += 1;
    } else {
      stats.misses += 1;
    }
    return val;
  };
  wm.set = (key, value) => {
    stats.sets += 1;
    return origSet(key, value);
  };
  wm.stats = stats;
  return wm;
}

function formatYmdLocal(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function writeTranscriptLine(baseDir, cascadeId, lineObj) {
  const logDir = path.join(baseDir, 'brain', cascadeId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'transcript.jsonl');
  fs.appendFileSync(logPath, `${JSON.stringify(lineObj)}\n`, 'utf8');
  return logPath;
}

function buildTranscriptEvent({
  callId,
  cascadeId,
  stepIndex,
  model,
  inputTokens,
  cacheReadTokens = 0,
  cacheCreationTokens = 0,
  outputTokens,
  tsMs
}) {
  const iso = new Date(tsMs).toISOString();
  return {
    created_at: iso,
    cascadeId,
    step_index: stepIndex,
    responseId: callId,
    model,
    chatModel: {
      responseId: callId,
      modelId: model,
      modelDisplayName: model
    },
    input_tokens: inputTokens,
    cache_read_tokens: cacheReadTokens,
    cache_creation_tokens: cacheCreationTokens,
    output_tokens: outputTokens,
    status: 'FINAL'
  };
}

function makeSeedCall({
  callId,
  cascadeId,
  stepIndex,
  source = 'desktop',
  model = 'gemini-4-neon',
  inputTokens = 2000,
  cacheCreationInputTokens = 0,
  cacheReadTokens = 1000,
  outputTokens = 400,
  tsMs,
  accountScopeKey = null
}) {
  const date = formatYmdLocal(tsMs);
  const createdAt = new Date(tsMs).toISOString();
  const totalTokens = inputTokens + cacheCreationInputTokens + cacheReadTokens + outputTokens;
  const rec = {
    callId,
    responseId: callId,
    cascadeId,
    stepIndex,
    source,
    model,
    modelExactId: model,
    inputTokens,
    ...(cacheCreationInputTokens > 0 ? { cacheCreationInputTokens } : {}),
    cacheTokens: cacheReadTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    status: 'final',
    date,
    dateSource: 'created_at',
    dateIsProvisional: false,
    created_at: createdAt,
    timestamp: tsMs
  };
  const cost = core.calculateRequestApiCost(rec);
  rec.isPriced = Boolean(cost.isPriced);
  rec.costUSD = cost.isPriced ? cost.costUSD : 0;
  if (cost.modelKey) rec.modelKey = cost.modelKey;
  if (accountScopeKey) {
    rec.accountScopeKey = accountScopeKey;
    rec.accountAttributionConfidence = 'session_window_verified';
    rec.accountAttributionEvidence = 'host_user_status_window';
    rec.attributionRepairVersion = collector.CURRENT_ATTRIBUTION_REPAIR_VERSION;
  }
  return rec;
}

function extractUsageBillingSignature(ub) {
  const labels = Array.isArray(ub?.labels) ? ub.labels : [];
  const rows = (Array.isArray(ub?.calls) ? ub.calls : []).map((row) => ({
    ts: row[0],
    account: labels[row[1]] || '',
    session: labels[row[2]] || '',
    model: labels[row[3]] || '',
    effort: labels[row[4]] || '',
    pool: labels[row[5]] || '',
    srcCode: row[6],
    cacheRead: row[7],
    inputPlusCw: row[8],
    output: row[9],
    costUSD: row[10],
    cacheWrite: row[11],
    exactModel: labels[row[12]] || '',
    feature: labels[row[15]] || ''
  }));
  rows.sort((a, b) => {
    if (a.ts !== b.ts) return a.ts - b.ts;
    if (a.session !== b.session) return a.session.localeCompare(b.session);
    if (a.model !== b.model) return a.model.localeCompare(b.model);
    if (a.output !== b.output) return a.output - b.output;
    return a.inputPlusCw - b.inputPlusCw;
  });
  return rows;
}

function assertHistoryCoreEquivalence(actual, expected, label) {
  assert.deepEqual(actual.costEstimate, expected.costEstimate, `${label}: costEstimate`);
  assert.deepEqual(
    actual.costEstimateBySource,
    expected.costEstimateBySource,
    `${label}: costEstimateBySource`
  );
  assert.deepEqual(
    actual.costEstimateCurrentMonth,
    expected.costEstimateCurrentMonth,
    `${label}: costEstimateCurrentMonth`
  );
  assert.deepEqual(
    actual.costEstimateToday,
    expected.costEstimateToday,
    `${label}: costEstimateToday`
  );
  assert.deepEqual(actual.dailyMap, expected.dailyMap, `${label}: dailyMap`);
  assert.deepEqual(actual.dailyCostMap, expected.dailyCostMap, `${label}: dailyCostMap`);
  assert.deepEqual(
    actual.dailyModelCostMap,
    expected.dailyModelCostMap,
    `${label}: dailyModelCostMap`
  );
  assert.deepEqual(actual.usageByAccount, expected.usageByAccount, `${label}: usageByAccount`);
  assert.deepEqual(
    actual.unattributedUsage,
    expected.unattributedUsage,
    `${label}: unattributedUsage`
  );
  assert.deepEqual(
    extractUsageBillingSignature(actual.usageBilling),
    extractUsageBillingSignature(expected.usageBilling),
    `${label}: usageBilling`
  );
}

test('Issue #656-1: lexical hygiene and summarizeApiCost WeakMap memoization equivalence', () => {
  const slash = String.fromCharCode(47);
  const star = String.fromCharCode(42);
  const lineCommentSeq = `${slash}${slash}`;
  const blockCommentStart = `${slash}${star}`;
  const blockCommentEnd = `${star}${slash}`;
  const ownPropNeedle = `.hasOwn${'Property'}`;

  const selfText = fs.readFileSync(__filename, 'utf8');
  assert.equal(selfText.includes(lineCommentSeq), false);
  assert.equal(selfText.includes(blockCommentStart), false);
  assert.equal(selfText.includes(blockCommentEnd), false);
  assert.equal(selfText.includes(ownPropNeedle), false);

  const coreText = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'meter-core.js'), 'utf8');
  const sumIdx = coreText.indexOf('function summarizeApiCost(');
  assert.ok(sumIdx > 0);
  const sumSlice = coreText.slice(sumIdx, sumIdx + 1200);
  assert.equal(sumSlice.includes(ownPropNeedle), false);
  assert.equal(sumSlice.includes(lineCommentSeq), false);
  assert.equal(sumSlice.includes(blockCommentStart), false);

  const nowMs = Date.now();
  const today = formatYmdLocal(nowMs);
  const monthPrefix = today.slice(0, 7);
  const models = [
    'gemini-4-neon',
    'claude-opus-5-5',
    'gemini-4-helium',
    'claude-sonnet-4-6',
    'unknown-custom-xyz',
    ''
  ];
  const calls = [];
  for (let i = 0; i < 120; i += 1) {
    const model = models[i % models.length];
    const zeroUsage = i % 19 === 0;
    const dayOffset = i % 4 === 0 ? 0 : i % 4 === 1 ? 2 : 35;
    const tsMs = nowMs - dayOffset * 86400000 - i * 1000;
    calls.push({
      callId: `memo_call_${i}`,
      source: i % 3 === 0 ? 'cli' : 'desktop',
      model,
      inputTokens: zeroUsage ? 0 : 1200 + i * 17,
      cacheCreationInputTokens: zeroUsage ? 0 : i % 2 === 0 ? 400 + i * 5 : 0,
      cacheReadTokens: zeroUsage ? 0 : 3000 + i * 29,
      cacheTokens: zeroUsage ? 0 : 3000 + i * 29,
      outputTokens: zeroUsage ? 0 : 350 + i * 11,
      date: formatYmdLocal(tsMs),
      timestamp: tsMs
    });
  }
  const callsWithNull = [...calls, null];

  const buckets = [
    {
      list: callsWithNull,
      extraCount: 2,
      extraReasons: { missingModel: 1, unsupportedModel: 1 },
      extraTokens: 500
    },
    {
      list: calls.filter((c) => c.source === 'desktop'),
      extraCount: 1,
      extraReasons: { missingModel: 1 },
      extraTokens: 200
    },
    {
      list: calls.filter((c) => c.source === 'cli'),
      extraCount: 1,
      extraReasons: { unsupportedModel: 1 },
      extraTokens: 300
    },
    {
      list: calls.filter((c) => c.date.startsWith(monthPrefix)),
      extraCount: 0,
      extraReasons: {},
      extraTokens: 0
    },
    {
      list: calls.filter((c) => c.date === today),
      extraCount: 0,
      extraReasons: {},
      extraTokens: 0
    },
    {
      list: calls.filter((_, idx) => idx % 2 === 0),
      extraCount: 0,
      extraReasons: {},
      extraTokens: 0
    },
    { list: calls, extraCount: 0, extraReasons: {}, extraTokens: 0 }
  ];

  const baselineNoArg = buckets.map((b) =>
    core.summarizeApiCost(b.list, b.extraCount, b.extraReasons, b.extraTokens)
  );
  const baselineNullOpt = buckets.map((b) =>
    core.summarizeApiCost(b.list, b.extraCount, b.extraReasons, b.extraTokens, null)
  );
  assert.deepEqual(baselineNullOpt, baselineNoArg);

  const directMemo = createTrackedWeakMap();
  const directResults = buckets.map((b) =>
    core.summarizeApiCost(b.list, b.extraCount, b.extraReasons, b.extraTokens, directMemo)
  );

  const wrappedMemo = createTrackedWeakMap();
  const wrappedOpt = { costMemo: wrappedMemo };
  const wrappedResults = buckets.map((b) =>
    core.summarizeApiCost(b.list, b.extraCount, b.extraReasons, b.extraTokens, wrappedOpt)
  );

  let totalObjectRefs = 0;
  for (let i = 0; i < buckets.length; i += 1) {
    assert.deepEqual(directResults[i], baselineNoArg[i]);
    assert.deepEqual(wrappedResults[i], baselineNoArg[i]);
    totalObjectRefs += buckets[i].list.filter((x) => x && typeof x === 'object').length;
  }

  assert.equal(directMemo.stats.sets, calls.length);
  assert.equal(directMemo.stats.hits, totalObjectRefs - calls.length);
  assert.equal(wrappedMemo.stats.sets, calls.length);
  assert.equal(wrappedMemo.stats.hits, totalObjectRefs - calls.length);

  const clonedUpdated = { ...calls[1], outputTokens: calls[1].outputTokens * 10 };
  const updatedWithSameMemo = core.summarizeApiCost([clonedUpdated], 0, {}, 0, wrappedOpt);
  const updatedFresh = core.summarizeApiCost([clonedUpdated], 0, {}, 0, new WeakMap());
  const originalSingle = core.summarizeApiCost([calls[1]], 0, {}, 0, wrappedOpt);
  assert.deepEqual(updatedWithSameMemo, updatedFresh);
  assert.ok(updatedWithSameMemo.pricedCostUSD > originalSingle.pricedCostUSD);
});

test('Issue #656-2: incremental +1 delta merge equals full reload in SQLite (with cold archive) and JSON modes', async () => {
  const nowMs = Date.now() - 30_000;
  const oldMs = nowMs - 45 * 86400000;
  const scopeA = buildAccountScopeKey('alpha-656@example.com');
  const scopeB = buildAccountScopeKey('beta-656@example.com');

  const sqlRoot = mkTmpDir('acv-i656-sql-eq-');
  const sqlAgDir = path.join(sqlRoot, 'ag');
  const sqlCliDir = path.join(sqlRoot, 'ag-cli');
  const sqlStateDir = path.join(sqlRoot, 'state');
  fs.mkdirSync(sqlAgDir, { recursive: true });
  fs.mkdirSync(sqlCliDir, { recursive: true });
  fs.mkdirSync(sqlStateDir, { recursive: true });

  try {
    const ledgerPath = path.join(sqlAgDir, 'pricing_ledger_v1.json');
    const hotCalls = {};
    for (let i = 0; i < 40; i += 1) {
      const tsMs = nowMs - (i % 5) * 86400000 - i * 2000;
      const key = `resp_sql_seed_${i}`;
      hotCalls[key] = makeSeedCall({
        callId: key,
        cascadeId: `11111111-2222-4333-8444-55555500${String(i).padStart(4, '0')}`,
        stepIndex: 1,
        source: i % 4 === 0 ? 'cli' : 'desktop',
        model: i % 2 === 0 ? 'gemini-4-neon' : 'claude-opus-5-5',
        inputTokens: 1500 + i * 30,
        cacheCreationInputTokens: i % 3 === 0 ? 500 : 0,
        cacheReadTokens: 2000 + i * 50,
        outputTokens: 300 + i * 10,
        tsMs,
        accountScopeKey: i % 3 === 0 ? scopeA : i % 3 === 1 ? scopeB : null
      });
    }

    const enrichCid = '22222222-3333-4444-8555-666666660001';
    const enrichCallId = 'resp_sql_enrich_01';
    hotCalls[enrichCallId] = makeSeedCall({
      callId: enrichCallId,
      cascadeId: enrichCid,
      stepIndex: 1,
      source: 'desktop',
      model: 'gemini-4-neon',
      inputTokens: 1000,
      cacheReadTokens: 500,
      outputTokens: 100,
      tsMs: nowMs - 10_000,
      accountScopeKey: scopeA
    });

    const shadowKey = 'resp_sql_shadow_hot_wins';
    hotCalls[shadowKey] = makeSeedCall({
      callId: shadowKey,
      cascadeId: '33333333-4444-4555-8666-777777770001',
      stepIndex: 1,
      source: 'desktop',
      model: 'claude-opus-5-5',
      inputTokens: 9000,
      cacheReadTokens: 3000,
      outputTokens: 1200,
      tsMs: oldMs + 5000,
      accountScopeKey: scopeA
    });

    assert.equal(
      storage.writeSqliteLedgerAllSync(ledgerPath, {
        version: '1.0.0',
        updatedAt: new Date(nowMs).toISOString(),
        calls: hotCalls
      }).ok,
      true
    );

    const coldPath = storage.getPricingLedgerColdArchivePath(ledgerPath);
    const coldOnlyKey = 'resp_cold_only_01';
    const coldCalls = {
      [coldOnlyKey]: makeSeedCall({
        callId: coldOnlyKey,
        cascadeId: '44444444-5555-4666-8777-888888880001',
        stepIndex: 1,
        source: 'desktop',
        model: 'gemini-4-helium',
        inputTokens: 6000,
        cacheReadTokens: 2000,
        outputTokens: 800,
        tsMs: oldMs,
        accountScopeKey: scopeB
      }),
      [shadowKey]: makeSeedCall({
        callId: shadowKey,
        cascadeId: '33333333-4444-4555-8666-777777770001',
        stepIndex: 1,
        source: 'desktop',
        model: 'claude-opus-5-5',
        inputTokens: 100,
        cacheReadTokens: 100,
        outputTokens: 50,
        tsMs: oldMs + 5000,
        accountScopeKey: scopeA
      })
    };
    assert.equal(
      storage.writeSqliteLedgerAllSync(
        '',
        {
          version: '1.0.0',
          updatedAt: new Date(oldMs).toISOString(),
          calls: coldCalls
        },
        { sqlitePath: coldPath }
      ).ok,
      true
    );

    writeTranscriptLine(
      sqlAgDir,
      enrichCid,
      buildTranscriptEvent({
        callId: enrichCallId,
        cascadeId: enrichCid,
        stepIndex: 1,
        model: 'gemini-4-neon',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 700,
        tsMs: nowMs - 10_000
      })
    );
    writeTranscriptLine(
      sqlAgDir,
      enrichCid,
      buildTranscriptEvent({
        callId: 'resp_sql_brand_new_01',
        cascadeId: enrichCid,
        stepIndex: 2,
        model: 'claude-opus-5-5',
        inputTokens: 4200,
        cacheCreationTokens: 800,
        cacheReadTokens: 1600,
        outputTokens: 550,
        tsMs: nowMs - 2000
      })
    );

    collector.clearIncrementalReadCachesForTest();
    const deltaHistory = await collector.collectTokenHistoryAsync({
      agDir: sqlAgDir,
      agCliDir: sqlCliDir,
      stateDir: sqlStateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      skipAutoRepair: true
    });
    const sqlStats = collector.getIncrementalReadStatsForTest();
    assert.equal(sqlStats.ledgerFullReads, 1);
    assert.equal(sqlStats.historyLedgerDeltaMerges, 1);
    assert.equal(sqlStats.historyLedgerFullReloadFallbacks, 0);

    collector.clearIncrementalReadCachesForTest();
    const refHistory = await collector.collectTokenHistoryAsync({
      agDir: sqlAgDir,
      agCliDir: sqlCliDir,
      stateDir: sqlStateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      readOnly: true,
      skipAutoRepair: true
    });
    assertHistoryCoreEquivalence(deltaHistory, refHistory, 'sqlite+cold');

    const oldDateKey = formatYmdLocal(oldMs);
    const expectedOldDayTokens = 6000 + 2000 + 800 + (9000 + 3000 + 1200);
    assert.equal(deltaHistory.dailyMap[oldDateKey]?.total, expectedOldDayTokens);

    const coldFallbackCid = '55555555-6666-4777-8888-999999990001';
    const coldFallbackKey = `${coldFallbackCid}#3`;
    const coldFallbackRec = makeSeedCall({
      callId: coldFallbackKey,
      cascadeId: coldFallbackCid,
      stepIndex: 3,
      source: 'desktop',
      model: 'gemini-4-neon',
      inputTokens: 3100,
      cacheReadTokens: 900,
      outputTokens: 250,
      tsMs: nowMs - 15_000
    });
    assert.equal(
      storage.upsertSqliteColdArchiveCallsSync(ledgerPath, {
        upserts: [{ key: coldFallbackKey, value: coldFallbackRec }],
        updatedAt: new Date(nowMs).toISOString()
      }).ok,
      true
    );
    assert.equal(
      storage.upsertSqliteLedgerCallsSync(ledgerPath, {
        upserts: [
          {
            key: coldFallbackKey,
            value: { ...coldFallbackRec, outputTokens: 260, totalTokens: 4260 }
          }
        ],
        deletes: [],
        version: '1.0.0',
        updatedAt: new Date(nowMs).toISOString()
      }).ok,
      true
    );
    writeTranscriptLine(
      sqlAgDir,
      coldFallbackCid,
      buildTranscriptEvent({
        callId: 'resp_sql_promoted_from_fb_03',
        cascadeId: coldFallbackCid,
        stepIndex: 3,
        model: 'gemini-4-neon',
        inputTokens: 3100,
        cacheReadTokens: 900,
        outputTokens: 400,
        tsMs: nowMs - 15_000
      })
    );
    collector.clearIncrementalReadCachesForTest();
    const promotedHistory = await collector.collectTokenHistoryAsync({
      agDir: sqlAgDir,
      agCliDir: sqlCliDir,
      stateDir: sqlStateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      skipAutoRepair: true
    });
    collector.clearIncrementalReadCachesForTest();
    const promotedRef = await collector.collectTokenHistoryAsync({
      agDir: sqlAgDir,
      agCliDir: sqlCliDir,
      stateDir: sqlStateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      readOnly: true,
      skipAutoRepair: true
    });
    assertHistoryCoreEquivalence(promotedHistory, promotedRef, 'sqlite+cold+reconcile');
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(sqlRoot, { recursive: true, force: true });
  }

  const jsonRoot = mkTmpDir('acv-i656-json-eq-');
  const jsonAgDir = path.join(jsonRoot, 'ag');
  const jsonCliDir = path.join(jsonRoot, 'ag-cli');
  const jsonStateDir = path.join(jsonRoot, 'state');
  fs.mkdirSync(jsonAgDir, { recursive: true });
  fs.mkdirSync(jsonCliDir, { recursive: true });
  fs.mkdirSync(jsonStateDir, { recursive: true });

  try {
    const jsonLedgerPath = path.join(jsonAgDir, 'pricing_ledger_v1.json');
    const jsonCalls = {};
    for (let i = 0; i < 25; i += 1) {
      const tsMs = nowMs - (i % 4) * 86400000 - i * 1500;
      const key = `resp_json_seed_${i}`;
      jsonCalls[key] = makeSeedCall({
        callId: key,
        cascadeId: `66666666-7777-4888-8999-00000000${String(i).padStart(4, '0')}`,
        stepIndex: 1,
        source: i % 3 === 0 ? 'cli' : 'desktop',
        model: i % 2 === 0 ? 'gemini-4-neon' : 'claude-sonnet-4-6',
        inputTokens: 1800 + i * 25,
        cacheReadTokens: 1200 + i * 40,
        outputTokens: 250 + i * 8,
        tsMs,
        accountScopeKey: i % 2 === 0 ? scopeA : null
      });
    }
    const jsonCid = '77777777-8888-4999-8aaa-bbbbbbbb0001';
    const jsonEnrichId = 'resp_json_enrich_01';
    jsonCalls[jsonEnrichId] = makeSeedCall({
      callId: jsonEnrichId,
      cascadeId: jsonCid,
      stepIndex: 1,
      source: 'desktop',
      model: 'gemini-4-neon',
      inputTokens: 1200,
      cacheReadTokens: 400,
      outputTokens: 120,
      tsMs: nowMs - 8000,
      accountScopeKey: scopeA
    });

    fs.writeFileSync(
      jsonLedgerPath,
      JSON.stringify({
        version: '1.0.0',
        updatedAt: new Date(nowMs).toISOString(),
        calls: jsonCalls
      }),
      'utf8'
    );

    writeTranscriptLine(
      jsonAgDir,
      jsonCid,
      buildTranscriptEvent({
        callId: jsonEnrichId,
        cascadeId: jsonCid,
        stepIndex: 1,
        model: 'gemini-4-neon',
        inputTokens: 1200,
        cacheReadTokens: 400,
        outputTokens: 520,
        tsMs: nowMs - 8000
      })
    );
    writeTranscriptLine(
      jsonAgDir,
      jsonCid,
      buildTranscriptEvent({
        callId: 'resp_json_brand_new_01',
        cascadeId: jsonCid,
        stepIndex: 2,
        model: 'claude-opus-5-5',
        inputTokens: 3200,
        cacheReadTokens: 1400,
        outputTokens: 450,
        tsMs: nowMs - 1000
      })
    );

    collector.clearIncrementalReadCachesForTest();
    const jsonDeltaHistory = await collector.collectTokenHistoryAsync({
      agDir: jsonAgDir,
      agCliDir: jsonCliDir,
      stateDir: jsonStateDir,
      disableSqlite: true,
      includeWsl: false,
      useWorker: false,
      force: true,
      skipAutoRepair: true
    });
    const jsonStats = collector.getIncrementalReadStatsForTest();
    assert.equal(jsonStats.ledgerFullReads, 1);
    assert.equal(jsonStats.historyLedgerDeltaMerges, 1);
    assert.equal(jsonStats.historyLedgerFullReloadFallbacks, 0);

    collector.clearIncrementalReadCachesForTest();
    const jsonRefHistory = await collector.collectTokenHistoryAsync({
      agDir: jsonAgDir,
      agCliDir: jsonCliDir,
      stateDir: jsonStateDir,
      disableSqlite: true,
      includeWsl: false,
      useWorker: false,
      force: true,
      readOnly: true,
      skipAutoRepair: true
    });
    assertHistoryCoreEquivalence(jsonDeltaHistory, jsonRefHistory, 'json');
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(jsonRoot, { recursive: true, force: true });
  }
});

test('Issue #656-3: concurrent external write race forces full reload and never drops or hides external calls', async () => {
  const nowMs = Date.now() - 20_000;
  const todayKey = formatYmdLocal(nowMs);

  for (const mode of ['sqlite', 'json']) {
    const root = mkTmpDir(`acv-i656-race-${mode}-`);
    const agDir = path.join(root, 'ag');
    const agCliDir = path.join(root, 'ag-cli');
    const stateDir = path.join(root, 'state');
    fs.mkdirSync(agDir, { recursive: true });
    fs.mkdirSync(agCliDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    const disableSqlite = mode === 'json';

    try {
      const ledgerPath = path.join(agDir, 'pricing_ledger_v1.json');
      const seedRec = makeSeedCall({
        callId: `resp_race_seed_${mode}`,
        cascadeId: '88888888-1111-4222-8333-444444440001',
        stepIndex: 1,
        model: 'gemini-4-neon',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 200,
        tsMs: nowMs - 10_000
      });
      if (mode === 'sqlite') {
        assert.equal(
          storage.writeSqliteLedgerAllSync(ledgerPath, {
            version: '1.0.0',
            updatedAt: new Date(nowMs).toISOString(),
            calls: { [seedRec.callId]: seedRec }
          }).ok,
          true
        );
      } else {
        fs.writeFileSync(
          ledgerPath,
          JSON.stringify({
            version: '1.0.0',
            updatedAt: new Date(nowMs).toISOString(),
            calls: { [seedRec.callId]: seedRec }
          }),
          'utf8'
        );
      }

      collector.clearIncrementalReadCachesForTest();
      const loadedInitial = collector.loadPricingLedger(
        agDir,
        disableSqlite ? { disableSqlite: true } : undefined
      );
      const staleToken = loadedInitial.__ledgerStateToken;
      assert.ok(staleToken && staleToken.mode === mode);

      const extDirectCall = makeSeedCall({
        callId: `resp_race_ext_direct_${mode}`,
        cascadeId: '88888888-1111-4222-8333-444444440002',
        stepIndex: 1,
        model: 'claude-opus-5-5',
        inputTokens: 7000,
        cacheReadTokens: 1000,
        outputTokens: 900,
        tsMs: nowMs - 6000
      });
      const extDirectRes = await collector.recordModelCallsLockedAsync([extDirectCall], {
        agDir,
        ...(disableSqlite ? { disableSqlite: true } : {})
      });
      assert.equal(extDirectRes.ok, true);

      const ownDirectCall = makeSeedCall({
        callId: `resp_race_own_direct_${mode}`,
        cascadeId: '88888888-1111-4222-8333-444444440003',
        stepIndex: 1,
        model: 'gemini-4-neon',
        inputTokens: 2000,
        cacheReadTokens: 0,
        outputTokens: 300,
        tsMs: nowMs - 5000
      });
      const staleWriteRes = await collector.recordModelCallsLockedAsync([ownDirectCall], {
        agDir,
        ...(disableSqlite ? { disableSqlite: true } : {}),
        expectedPreWriteToken: staleToken,
        returnDelta: true
      });
      assert.equal(staleWriteRes.ok, true);
      assert.equal(staleWriteRes.requiresFullReload, true);
      assert.equal(staleWriteRes.deltaUpserts.length, 0);

      const txCid = '88888888-1111-4222-8333-444444440004';
      writeTranscriptLine(
        agDir,
        txCid,
        buildTranscriptEvent({
          callId: `resp_race_tx_${mode}`,
          cascadeId: txCid,
          stepIndex: 1,
          model: 'gemini-4-neon',
          inputTokens: 3000,
          cacheReadTokens: 500,
          outputTokens: 400,
          tsMs: nowMs - 2000
        })
      );

      const externalInterleavedX = makeSeedCall({
        callId: `resp_race_interleaved_x_${mode}`,
        cascadeId: '88888888-1111-4222-8333-444444440005',
        stepIndex: 1,
        model: 'claude-opus-5-5',
        inputTokens: 50_000,
        cacheReadTokens: 10_000,
        outputTokens: 5000,
        tsMs: nowMs - 1000
      });

      collector.clearIncrementalReadCachesForTest();
      let hookFired = 0;
      const e2eHistory = await collector.collectTokenHistoryAsync({
        agDir,
        agCliDir,
        stateDir,
        ...(disableSqlite ? { disableSqlite: true } : {}),
        includeWsl: false,
        useWorker: false,
        force: true,
        skipAutoRepair: true,
        _beforeLedgerWriteHook: async () => {
          hookFired += 1;
          const r = await collector.recordModelCallsLockedAsync([externalInterleavedX], {
            agDir,
            ...(disableSqlite ? { disableSqlite: true } : {})
          });
          assert.equal(r.ok, true);
        }
      });

      assert.equal(hookFired, 1);
      const statsAfterRace = collector.getIncrementalReadStatsForTest();
      assert.ok(statsAfterRace.historyLedgerFullReloadFallbacks >= 1);

      const expectedTotalToday = 1700 + 8900 + 2300 + 3900 + 65_000;
      assert.equal(e2eHistory.dailyMap[todayKey]?.total, expectedTotalToday);
      const ubSessions = new Set(
        extractUsageBillingSignature(e2eHistory.usageBilling).map((r) => r.session)
      );
      assert.equal(ubSessions.has(externalInterleavedX.cascadeId), true);
      assert.equal(ubSessions.has(txCid), true);
      assert.ok(e2eHistory.costEstimate.pricedCostUSD > 0);

      const cachedFollowup = await collector.collectTokenHistoryAsync({
        agDir,
        agCliDir,
        stateDir,
        ...(disableSqlite ? { disableSqlite: true } : {}),
        includeWsl: false,
        useWorker: false,
        skipAutoRepair: true
      });
      assert.equal(cachedFollowup.dailyMap[todayKey]?.total, expectedTotalToday);
      assert.equal(
        cachedFollowup.costEstimate.pricedCostUSD,
        e2eHistory.costEstimate.pricedCostUSD
      );
      const followupSessions = new Set(
        extractUsageBillingSignature(cachedFollowup.usageBilling).map((r) => r.session)
      );
      assert.equal(followupSessions.has(externalInterleavedX.cascadeId), true);
    } finally {
      collector.clearIncrementalReadCachesForTest();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('Issue #656-4: JSON->SQLite auto-migration guard, alreadyReady WAL creation non-eviction, and mutation isolation', async () => {
  const root = mkTmpDir('acv-i656-mig-wal-');
  const agDir = path.join(root, 'ag');
  fs.mkdirSync(agDir, { recursive: true });
  const nowMs = Date.now() - 10_000;

  try {
    const ledgerPath = path.join(agDir, 'pricing_ledger_v1.json');
    const padStr = 'p'.repeat(1600);
    const seedCalls = {};
    const targetCount = Math.ceil(collector.SQLITE_LEDGER_AUTO_MIGRATE_BYTES / 1800) + 120;
    for (let i = 0; i < targetCount; i += 1) {
      const key = `resp_mig_seed_${i}`;
      seedCalls[key] = {
        ...makeSeedCall({
          callId: key,
          cascadeId: `99999999-1111-4222-8333-${String(i).padStart(12, '0')}`,
          stepIndex: 1,
          model: 'gemini-4-neon',
          inputTokens: 1000 + i,
          cacheReadTokens: 500,
          outputTokens: 200,
          tsMs: nowMs - i * 1000
        }),
        sessionTitle: padStr
      };
    }
    fs.writeFileSync(
      ledgerPath,
      JSON.stringify({
        version: '1.0.0',
        updatedAt: new Date(nowMs).toISOString(),
        calls: seedCalls
      }),
      'utf8'
    );
    assert.ok(fs.statSync(ledgerPath).size >= collector.SQLITE_LEDGER_AUTO_MIGRATE_BYTES);

    collector.clearIncrementalReadCachesForTest();
    const roLedger = collector.loadPricingLedger(agDir, { readOnly: true });
    assert.equal(roLedger.__ledgerStateToken?.mode, 'json');
    assert.equal(Object.keys(roLedger.calls).length, targetCount);

    const callAfterMig = makeSeedCall({
      callId: 'resp_mig_trigger_01',
      cascadeId: '99999999-2222-4333-8444-555555550001',
      stepIndex: 1,
      model: 'claude-opus-5-5',
      inputTokens: 4000,
      cacheReadTokens: 1000,
      outputTokens: 500,
      tsMs: nowMs + 1000
    });
    const migWriteRes = await collector.recordModelCallsLockedAsync([callAfterMig], {
      agDir,
      expectedPreWriteToken: roLedger.__ledgerStateToken,
      returnDelta: true
    });
    assert.equal(migWriteRes.ok, true);
    assert.equal(migWriteRes.changed, true);
    assert.equal(migWriteRes.requiresFullReload, true);

    const sqlPath = storage.getPricingLedgerSqlitePath(ledgerPath);
    assert.equal(fs.existsSync(sqlPath), true);

    const walPath = `${sqlPath}-wal`;
    const shmPath = `${sqlPath}-shm`;
    const ckDb = new DatabaseSync(sqlPath);
    try {
      ckDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } finally {
      ckDb.close();
    }
    try {
      fs.rmSync(walPath, { force: true });
    } catch {}
    try {
      fs.rmSync(shmPath, { force: true });
    } catch {}
    assert.equal(fs.existsSync(walPath), false);

    collector.clearIncrementalReadCachesForTest();
    const warmSqlLedger = collector.loadPricingLedger(agDir);
    assert.equal(warmSqlLedger.__fromSqlite, true);
    assert.equal(warmSqlLedger.__ledgerStateToken?.mode, 'sqlite');
    assert.equal(Object.keys(warmSqlLedger.calls).length, targetCount + 1);
    assert.ok(Object.hasOwn(warmSqlLedger.calls, callAfterMig.callId));

    const tokenBeforeWalWrite = warmSqlLedger.__ledgerStateToken;
    const statsBeforeWalWrite = collector.getIncrementalReadStatsForTest();

    const callAfterWalDelete = makeSeedCall({
      callId: 'resp_wal_absent_write_01',
      cascadeId: '99999999-2222-4333-8444-555555550002',
      stepIndex: 1,
      model: 'gemini-4-helium',
      inputTokens: 2500,
      cacheReadTokens: 1200,
      outputTokens: 350,
      tsMs: nowMs + 2000
    });
    const walWriteRes = await collector.recordModelCallsLockedAsync([callAfterWalDelete], {
      agDir,
      expectedPreWriteToken: tokenBeforeWalWrite,
      returnDelta: true
    });

    assert.equal(walWriteRes.ok, true);
    assert.equal(walWriteRes.changed, true);
    assert.equal(walWriteRes.requiresFullReload, false);
    assert.equal(walWriteRes.deltaUpserts.length, 1);
    assert.equal(walWriteRes.deltaUpserts[0].key, callAfterWalDelete.callId);

    const statsAfterWalWrite = collector.getIncrementalReadStatsForTest();
    assert.equal(
      statsAfterWalWrite.ledgerCacheInPlacePatches,
      statsBeforeWalWrite.ledgerCacheInPlacePatches + 1
    );

    walWriteRes.deltaUpserts[0].value.model = 'MUTATED_EXTERNAL_MODEL';
    walWriteRes.deltaUpserts[0].value.outputTokens = 9_999_999;

    const reloadedWarm = collector.loadPricingLedger(agDir);
    const statsAfterCacheRead = collector.getIncrementalReadStatsForTest();
    assert.equal(statsAfterCacheRead.ledgerFullReads, statsBeforeWalWrite.ledgerFullReads);
    assert.equal(reloadedWarm.calls[callAfterWalDelete.callId].model, callAfterWalDelete.model);
    assert.equal(
      reloadedWarm.calls[callAfterWalDelete.callId].outputTokens,
      callAfterWalDelete.outputTokens
    );
    assert.ok(reloadedWarm.__ledgerStateToken.callsWriteRev > tokenBeforeWalWrite.callsWriteRev);
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Issue #656-5: 40,000-call realistic benchmark comparing baseline vs delta merge and WeakMap cost memo', async () => {
  const TOTAL_CALLS = 40_000;
  const root = mkTmpDir('acv-i656-bench40k-');
  const agDir = path.join(root, 'ag');
  const agCliDir = path.join(root, 'ag-cli');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(agCliDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  try {
    const ledgerPath = path.join(agDir, 'pricing_ledger_v1.json');
    const nowMs = Date.now() - 60_000;
    const todayKey = formatYmdLocal(nowMs);
    const monthPrefix = todayKey.slice(0, 7);
    const scopeA = buildAccountScopeKey('bench-alpha@example.com');
    const scopeB = buildAccountScopeKey('bench-beta@example.com');
    const models = ['gemini-4-neon', 'gemini-4-helium', 'claude-opus-5-5', 'gemini-3.8-flash'];
    const calls = Object.create(null);
    const dayCache = new Map();
    const getDayInfo = (dayBack) => {
      let info = dayCache.get(dayBack);
      if (!info) {
        const tsBase = nowMs - dayBack * 86400000;
        info = {
          tsBase,
          date: formatYmdLocal(tsBase),
          createdAt: new Date(tsBase).toISOString()
        };
        dayCache.set(dayBack, info);
      }
      return info;
    };

    const samplePriceByModel = new Map();
    for (const m of models) {
      samplePriceByModel.set(
        m,
        core.calculateRequestApiCost({
          model: m,
          inputTokens: 2000,
          cacheCreationInputTokens: 400,
          cacheReadTokens: 4000,
          outputTokens: 500,
          date: todayKey
        })
      );
    }

    for (let i = 0; i < TOTAL_CALLS; i += 1) {
      const mIdx = i & 3;
      const model = models[mIdx];
      const dayBack = i < 4000 ? 0 : i < 16_000 ? 1 + (i % 12) : 35 + (i % 40);
      const dInfo = getDayInfo(dayBack);
      const tsMs = dInfo.tsBase - (i % 3600) * 100;
      const isCli = i % 7 === 0;
      const scope = i % 5 === 0 ? null : i % 2 === 0 ? scopeA : scopeB;
      const key = `resp_b40k_${i}`;
      const baseP = samplePriceByModel.get(model);
      const sessionIdx = Math.floor(i / 200);
      const rec = {
        callId: key,
        responseId: key,
        cascadeId: `aaaaaaaa-bbbb-4ccc-8ddd-${String(sessionIdx).padStart(12, '0')}`,
        stepIndex: (i % 200) + 1,
        source: isCli ? 'cli' : 'desktop',
        model,
        modelExactId: model,
        inputTokens: 2000,
        cacheCreationInputTokens: 400,
        cacheTokens: 4000,
        cacheReadTokens: 4000,
        outputTokens: 500,
        totalTokens: 6900,
        ...(i < 400
          ? { ttftSec: 0.4, streamingSec: 1.6, durationSec: 2.0, tps: 250, streamingTps: 312.5 }
          : {
              speedArchive: {
                ttftSec: 0.4,
                streamingSec: 1.6,
                durationSec: 2.0,
                tps: 250,
                streamingTps: 312.5
              }
            }),
        isPriced: Boolean(baseP?.isPriced),
        costUSD: baseP?.isPriced ? baseP.costUSD : 0,
        modelKey: baseP?.modelKey || model,
        status: 'final',
        date: dInfo.date,
        dateSource: 'created_at',
        dateIsProvisional: false,
        created_at: dInfo.createdAt,
        timestamp: tsMs
      };
      if (scope) {
        rec.accountScopeKey = scope;
        rec.accountAttributionConfidence = 'session_window_verified';
        rec.attributionRepairVersion = collector.CURRENT_ATTRIBUTION_REPAIR_VERSION;
      }
      calls[key] = rec;
    }

    const writeAllRes = storage.writeSqliteLedgerAllSync(ledgerPath, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls
    });
    assert.equal(writeAllRes.ok, true);

    const liveCid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffff0001';
    writeTranscriptLine(
      agDir,
      liveCid,
      buildTranscriptEvent({
        callId: 'resp_b40k_live_1',
        cascadeId: liveCid,
        stepIndex: 1,
        model: 'claude-opus-5-5',
        inputTokens: 3500,
        cacheCreationTokens: 600,
        cacheReadTokens: 5000,
        outputTokens: 700,
        tsMs: nowMs + 1000
      })
    );

    collector.clearIncrementalReadCachesForTest();
    const coldMemo = createTrackedWeakMap();
    const tColdStart = performance.now();
    const coldHistory = await collector.collectTokenHistoryAsync({
      agDir,
      agCliDir,
      stateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      skipAutoRepair: true,
      _costMemo: coldMemo
    });
    const coldOptimizedMs = performance.now() - tColdStart;
    const coldStats = collector.getIncrementalReadStatsForTest();

    assert.equal(coldStats.ledgerFullReads, 1);
    assert.equal(coldStats.historyLedgerDeltaMerges, 1);
    assert.equal(coldStats.historyLedgerFullReloadFallbacks, 0);
    assert.ok(coldMemo.stats.sets <= TOTAL_CALLS + 1);
    assert.ok(coldMemo.stats.hits >= TOTAL_CALLS * 4);
    assert.ok(coldHistory.costEstimate.pricedRequestsCount >= TOTAL_CALLS + 1);

    writeTranscriptLine(
      agDir,
      liveCid,
      buildTranscriptEvent({
        callId: 'resp_b40k_live_2',
        cascadeId: liveCid,
        stepIndex: 2,
        model: 'gemini-4-neon',
        inputTokens: 2800,
        cacheCreationTokens: 300,
        cacheReadTokens: 4500,
        outputTokens: 650,
        tsMs: nowMs + 2000
      })
    );

    const beforeWarmStats = collector.getIncrementalReadStatsForTest();
    const warmMemo = createTrackedWeakMap();
    const tWarmStart = performance.now();
    const warmHistory = await collector.collectTokenHistoryAsync({
      agDir,
      agCliDir,
      stateDir,
      includeWsl: false,
      useWorker: false,
      force: true,
      skipAutoRepair: true,
      _costMemo: warmMemo
    });
    const warmOptimizedMs = performance.now() - tWarmStart;
    const afterWarmStats = collector.getIncrementalReadStatsForTest();

    const warmFullReadsDelta = afterWarmStats.ledgerFullReads - beforeWarmStats.ledgerFullReads;
    const warmCacheHitsDelta =
      afterWarmStats.sqliteLedgerCacheHits - beforeWarmStats.sqliteLedgerCacheHits;
    const warmDeltaMergesDelta =
      afterWarmStats.historyLedgerDeltaMerges - beforeWarmStats.historyLedgerDeltaMerges;

    assert.equal(warmFullReadsDelta, 0);
    assert.ok(warmCacheHitsDelta >= 1);
    assert.equal(warmDeltaMergesDelta, 1);
    assert.equal(afterWarmStats.historyLedgerFullReloadFallbacks, 0);
    assert.ok(warmMemo.stats.sets <= TOTAL_CALLS + 2);
    assert.ok(warmMemo.stats.hits >= TOTAL_CALLS * 4);
    assert.equal(
      warmHistory.costEstimate.pricedRequestsCount,
      coldHistory.costEstimate.pricedRequestsCount + 1
    );

    collector.clearIncrementalReadCachesForTest();
    const tLoad1Start = performance.now();
    const loadedBaseline1 = collector.loadPricingLedger(agDir, { readOnly: true });
    const singleFullSqliteLoadMs = performance.now() - tLoad1Start;

    collector.clearIncrementalReadCachesForTest();
    const tLoad2Start = performance.now();
    const loadedBaseline2 = collector.loadPricingLedger(agDir, { readOnly: true });
    const secondFullSqliteLoadMs = performance.now() - tLoad2Start;

    const allCallsArr = Object.values(loadedBaseline2.calls);
    const deskArr = allCallsArr.filter(
      (c) => String(c.source || 'desktop').toLowerCase() !== 'cli'
    );
    const cliArr = allCallsArr.filter((c) => String(c.source || 'desktop').toLowerCase() === 'cli');
    const monthArr = allCallsArr.filter((c) => String(c.date || '').startsWith(monthPrefix));
    const todayArr = allCallsArr.filter((c) => c.date === todayKey);
    const acctAArr = allCallsArr.filter((c) => c.accountScopeKey === scopeA);
    const acctBArr = allCallsArr.filter((c) => c.accountScopeKey === scopeB);
    const unattrArr = allCallsArr.filter((c) => !c.accountScopeKey);

    const benchBuckets = [
      allCallsArr,
      deskArr,
      cliArr,
      monthArr,
      todayArr,
      allCallsArr,
      acctAArr,
      acctBArr,
      unattrArr,
      acctAArr.filter((c) => String(c.date || '').startsWith(monthPrefix)),
      acctBArr.filter((c) => String(c.date || '').startsWith(monthPrefix)),
      unattrArr.filter((c) => String(c.date || '').startsWith(monthPrefix)),
      acctAArr.filter((c) => String(c.source || 'desktop').toLowerCase() !== 'cli'),
      acctAArr.filter((c) => String(c.source || 'desktop').toLowerCase() === 'cli'),
      acctBArr.filter((c) => String(c.source || 'desktop').toLowerCase() !== 'cli'),
      acctBArr.filter((c) => String(c.source || 'desktop').toLowerCase() === 'cli'),
      unattrArr.filter((c) => String(c.source || 'desktop').toLowerCase() !== 'cli'),
      unattrArr.filter((c) => String(c.source || 'desktop').toLowerCase() === 'cli'),
      acctAArr,
      acctBArr,
      unattrArr
    ];

    let unmemoizedCostEvals = 0;
    const tUnmemoStart = performance.now();
    for (let i = 0; i < benchBuckets.length; i += 1) {
      unmemoizedCostEvals += benchBuckets[i].length;
      core.summarizeApiCost(benchBuckets[i], 0, {}, 0);
    }
    const unmemoizedCostMs = performance.now() - tUnmemoStart;

    const isoMemo = createTrackedWeakMap();
    const isoOpt = { costMemo: isoMemo };
    const tMemoStart = performance.now();
    for (let i = 0; i < benchBuckets.length; i += 1) {
      core.summarizeApiCost(benchBuckets[i], 0, {}, 0, isoOpt);
    }
    const memoizedCostMs = performance.now() - tMemoStart;

    assert.equal(Object.keys(loadedBaseline1.calls).length, TOTAL_CALLS + 2);
    assert.equal(isoMemo.stats.sets, allCallsArr.length);
    assert.equal(isoMemo.stats.hits, unmemoizedCostEvals - allCallsArr.length);
    assert.ok(memoizedCostMs < unmemoizedCostMs);

    const baselineTotalHotPathMs =
      singleFullSqliteLoadMs + secondFullSqliteLoadMs + unmemoizedCostMs;
    const optimizedColdHotPathMs = singleFullSqliteLoadMs + memoizedCostMs;
    const optimizedWarmHotPathMs = memoizedCostMs;
    const estimatedBaselineColdE2eMs =
      coldOptimizedMs + secondFullSqliteLoadMs + Math.max(0, unmemoizedCostMs - memoizedCostMs);

    console.log(
      JSON.stringify({
        benchmark: 'issue656_40k_calls',
        totalCalls: allCallsArr.length,
        coldE2eMs: Number(coldOptimizedMs.toFixed(1)),
        warmE2eMs: Number(warmOptimizedMs.toFixed(1)),
        estimatedBaselineColdE2eMs: Number(estimatedBaselineColdE2eMs.toFixed(1)),
        singleFullSqliteLoadMs: Number(singleFullSqliteLoadMs.toFixed(1)),
        secondFullSqliteLoadMs: Number(secondFullSqliteLoadMs.toFixed(1)),
        unmemoizedCostMs: Number(unmemoizedCostMs.toFixed(1)),
        memoizedCostMs: Number(memoizedCostMs.toFixed(1)),
        baselineHotPathMs: Number(baselineTotalHotPathMs.toFixed(1)),
        optimizedColdHotPathMs: Number(optimizedColdHotPathMs.toFixed(1)),
        optimizedWarmHotPathMs: Number(optimizedWarmHotPathMs.toFixed(1)),
        coldLedgerFullReads: coldStats.ledgerFullReads,
        warmLedgerFullReads: warmFullReadsDelta,
        coldMemoSets: coldMemo.stats.sets,
        coldMemoHits: coldMemo.stats.hits,
        coldMemoTotalGets: coldMemo.stats.gets,
        warmMemoSets: warmMemo.stats.sets,
        warmMemoHits: warmMemo.stats.hits,
        warmMemoTotalGets: warmMemo.stats.gets,
        isolatedBaselineCostEvals: unmemoizedCostEvals,
        isolatedMemoSets: isoMemo.stats.sets,
        isolatedMemoHits: isoMemo.stats.hits
      })
    );
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
