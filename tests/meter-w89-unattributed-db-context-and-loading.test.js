'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const collector = require('../lib/meter-collector');
const compact = require('../src/renderer/compact-right-pane');

function encodeVarint(value) {
  let v = BigInt(value);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v & 0x7fn));
  return Buffer.from(bytes);
}

function encodeVarintField(fieldNum, value) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function encodeLenField(fieldNum, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

function encodeBreakdownGroups(groups) {
  const parts = [];
  for (const g of groups) {
    const gParts = [encodeLenField(1, g.label), encodeVarintField(4, g.tokens)];
    for (const ch of Array.isArray(g.children) ? g.children : []) {
      const chBuf = Buffer.concat([encodeLenField(1, ch.label), encodeVarintField(3, ch.tokens)]);
      gParts.push(encodeLenField(5, chBuf));
    }
    parts.push(encodeLenField(1, Buffer.concat(gParts)));
  }
  return Buffer.concat(parts);
}

function buildGenMetadataBlob({
  steps = [],
  innerStepHint = null,
  model = '',
  usedTokens = null,
  maxTokens = null,
  groups = null,
  padBytes = 0
} = {}) {
  const innerParts = [];
  if (Number.isInteger(innerStepHint) && innerStepHint >= 0) {
    innerParts.push(encodeVarintField(3, innerStepHint));
  }
  if (usedTokens !== null || maxTokens !== null || (Array.isArray(groups) && groups.length > 0)) {
    const ctxParts = [];
    if (usedTokens !== null) ctxParts.push(encodeVarintField(1, usedTokens));
    if (maxTokens !== null) ctxParts.push(encodeVarintField(4, maxTokens));
    if (Array.isArray(groups) && groups.length > 0) {
      ctxParts.push(encodeLenField(3, encodeBreakdownGroups(groups)));
    }
    const field9 = encodeLenField(10, Buffer.concat(ctxParts));
    innerParts.push(encodeLenField(9, field9));
  }
  if (model) {
    innerParts.push(encodeLenField(21, model));
  }
  if (padBytes > 0) {
    innerParts.push(encodeLenField(29, 'x'.repeat(padBytes)));
  }
  const topParts = [encodeLenField(1, Buffer.concat(innerParts))];
  for (const st of steps) {
    topParts.push(encodeVarintField(2, st));
  }
  return Buffer.concat(topParts);
}

const SAMPLE_EIGHT_GROUPS = [
  {
    label: 'Chat Messages',
    tokens: 150000,
    children: [
      { label: 'user', tokens: 30000 },
      { label: 'assistant', tokens: 80000 },
      { label: 'tool_result', tokens: 40000 }
    ]
  },
  { label: 'System Prompt', tokens: 12000, children: [{ label: 'base_prompt', tokens: 12000 }] },
  { label: 'Skills', tokens: 18000, children: [{ label: 'skill_a', tokens: 18000 }] },
  { label: 'Rules', tokens: 9000, children: [{ label: 'AGENTS.md', tokens: 9000 }] },
  { label: 'Tools', tokens: 16000, children: [{ label: 'read_file', tokens: 16000 }] },
  { label: 'Mcp Tools', tokens: 8000, children: [{ label: 'mcp_search', tokens: 8000 }] },
  { label: 'Plugins', tokens: 4000, children: [] },
  { label: 'Subagents', tokens: 3000, children: [] }
];

function createTempConversationDb(t, cascadeId, blobs) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w89-db-'));
  t.after(() => {
    fs.rmSync(rootDir, { recursive: true, force: true });
  });
  const agDir = path.join(rootDir, 'antigravity');
  const convDir = path.join(agDir, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const dbPath = path.join(convDir, `${cascadeId}.db`);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE gen_metadata (data BLOB)');
    const ins = db.prepare('INSERT INTO gen_metadata (data) VALUES (?)');
    for (const blob of blobs) {
      ins.run(blob);
    }
  } finally {
    db.close();
  }
  return { rootDir, agDir, dbPath };
}

test('W89 Fix 1: extractStepMetaFromGenMetadataBlob retains stepless gen_metadata rows with inner step hint and full groups', () => {
  const steplessBlob = buildGenMetadataBlob({
    steps: [],
    innerStepHint: 1318,
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS
  });
  const entries = collector.extractStepMetaFromGenMetadataBlob(steplessBlob);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].stepIndex, 1318);
  assert.equal(entries[0].isSteplessContextRow, true);
  assert.equal(entries[0].context.usedTokens, 220000);
  assert.equal(entries[0].context.maxTokens, 1000000);
  assert.equal(entries[0].context.groups.length, 8);
  assert.equal(entries[0].context.groupTokens, 220000);

  const steplessNoHintBlob = buildGenMetadataBlob({
    steps: [],
    innerStepHint: null,
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS
  });
  const noHintEntries = collector.extractStepMetaFromGenMetadataBlob(steplessNoHintBlob);
  assert.equal(noHintEntries.length, 1);
  assert.equal(noHintEntries[0].stepIndex, 0);
  assert.equal(noHintEntries[0].isSteplessContextRow, true);
  assert.equal(noHintEntries[0].context.groups.length, 8);

  const steplessNoContextBlob = buildGenMetadataBlob({
    steps: [],
    innerStepHint: 5,
    model: 'Claude Opus 4.6'
  });
  assert.deepEqual(collector.extractStepMetaFromGenMetadataBlob(steplessNoContextBlob), []);

  const steppedBlob = buildGenMetadataBlob({
    steps: [42],
    model: 'Claude Opus 4.6',
    usedTokens: 50000,
    maxTokens: 200000
  });
  const steppedEntries = collector.extractStepMetaFromGenMetadataBlob(steppedBlob);
  assert.equal(steppedEntries.length, 1);
  assert.equal(steppedEntries[0].stepIndex, 42);
  assert.equal(steppedEntries[0].isSteplessContextRow, false);
});

test('W89 Fix 1: SQLite stepless gen_metadata DB yields all 8 groups in both readLatestDbContextForConversation and loadConversationDbMeta without clobbering existing model map', (t) => {
  collector.clearIncrementalReadCachesForTest();
  const cid = '3f9aecab-1111-4222-8333-444455556666';
  const steppedModelRow = buildGenMetadataBlob({
    steps: [1318],
    model: 'Claude Opus 4.6',
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: null
  });
  const steplessRichRow = buildGenMetadataBlob({
    steps: [],
    innerStepHint: 1318,
    model: '',
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS
  });
  const { rootDir, agDir, dbPath } = createTempConversationDb(t, cid, [
    steppedModelRow,
    steplessRichRow
  ]);

  const tailCtx = collector.readLatestDbContextForConversation(cid, {
    agDir,
    geminiRoot: rootDir
  });
  assert.ok(tailCtx);
  assert.equal(tailCtx.stepIndex, 1318);
  assert.equal(tailCtx.usedTokens, 220000);
  assert.equal(tailCtx.maxTokens, 1000000);
  assert.equal(tailCtx.groups.length, 8);
  assert.equal(tailCtx.groups[0].label, 'Chat Messages');

  const meta = collector.loadConversationDbMeta(dbPath, cid, { geminiRoot: rootDir });
  assert.equal(meta.stepToModel.get(1318), 'Claude Opus 4.6');
  assert.equal(meta.stepMetaMap.get(1318).model, 'Claude Opus 4.6');
  assert.ok(meta.latestContext);
  assert.equal(meta.latestContext.stepIndex, 1318);
  assert.equal(meta.latestContext.groups.length, 8);
  assert.equal(meta.latestContext.groupTokens, 220000);
});

test('W89 Fix 2: lightweight tail rows preserve earlier 8 groups in both readLatestDbContextForConversation and loadConversationDbMeta', (t) => {
  collector.clearIncrementalReadCachesForTest();
  const cid = '9b9ea20e-1111-4222-8333-444455556666';
  const richRow = buildGenMetadataBlob({
    steps: [274],
    model: 'Claude Opus 4.6',
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS
  });
  const lightRows = [];
  for (let s = 275; s <= 280; s += 1) {
    lightRows.push(
      buildGenMetadataBlob({
        steps: [s],
        model: 'Claude Opus 4.6',
        usedTokens: 220000 + (s - 274) * 1087 + 2,
        maxTokens: 1000000,
        groups: null
      })
    );
  }
  const { rootDir, agDir, dbPath } = createTempConversationDb(t, cid, [richRow, ...lightRows]);

  const expectedUsed = 220000 + 6 * 1087 + 2;
  const tailCtx = collector.readLatestDbContextForConversation(cid, {
    agDir,
    geminiRoot: rootDir
  });
  assert.ok(tailCtx);
  assert.equal(tailCtx.stepIndex, 280);
  assert.equal(tailCtx.usedTokens, expectedUsed);
  assert.equal(tailCtx.groupTokens, 220000);
  assert.equal(tailCtx.groups.length, 8);

  const meta = collector.loadConversationDbMeta(dbPath, cid, { geminiRoot: rootDir });
  assert.ok(meta.latestContext);
  assert.equal(meta.latestContext.stepIndex, 280);
  assert.equal(meta.latestContext.usedTokens, expectedUsed);
  assert.equal(meta.latestContext.groupTokens, 220000);
  assert.equal(meta.latestContext.groups.length, 8);
});

test('W89 Fix 2: fallback query locates rich row beyond LIMIT 16 and incremental append retains groups unless compacted', (t) => {
  collector.clearIncrementalReadCachesForTest();
  const cidFar = '9b9ea20e-aaaa-4222-8333-444455556666';
  const richLargeRow = buildGenMetadataBlob({
    steps: [10],
    model: 'Claude Opus 4.6',
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS,
    padBytes: 3000
  });
  const twentyLightRows = [];
  for (let s = 11; s <= 30; s += 1) {
    twentyLightRows.push(
      buildGenMetadataBlob({
        steps: [s],
        model: 'Claude Opus 4.6',
        usedTokens: 226524,
        maxTokens: 1000000,
        groups: null
      })
    );
  }
  const farDb = createTempConversationDb(t, cidFar, [richLargeRow, ...twentyLightRows]);
  const farTailCtx = collector.readLatestDbContextForConversation(cidFar, {
    agDir: farDb.agDir,
    geminiRoot: farDb.rootDir
  });
  assert.ok(farTailCtx);
  assert.equal(farTailCtx.stepIndex, 30);
  assert.equal(farTailCtx.usedTokens, 226524);
  assert.equal(farTailCtx.groups.length, 8);
  assert.equal(farTailCtx.groupTokens, 220000);

  const cidCompact = '9b9ea20e-bbbb-4222-8333-444455556666';
  const compactDb = createTempConversationDb(t, cidCompact, [richLargeRow]);
  const initialMeta = collector.loadConversationDbMeta(compactDb.dbPath, cidCompact, {
    geminiRoot: compactDb.rootDir
  });
  assert.equal(initialMeta.latestContext.groups.length, 8);

  const dbHandle = new DatabaseSync(compactDb.dbPath);
  try {
    dbHandle.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run(
      buildGenMetadataBlob({
        steps: [11],
        model: 'Claude Opus 4.6',
        usedTokens: 226524,
        maxTokens: 1000000,
        groups: null
      })
    );
  } finally {
    dbHandle.close();
  }
  const afterLightMeta = collector.loadConversationDbMeta(compactDb.dbPath, cidCompact, {
    geminiRoot: compactDb.rootDir
  });
  assert.equal(afterLightMeta.latestContext.stepIndex, 11);
  assert.equal(afterLightMeta.latestContext.usedTokens, 226524);
  assert.equal(afterLightMeta.latestContext.groups.length, 8);

  const dbHandle2 = new DatabaseSync(compactDb.dbPath);
  try {
    dbHandle2.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run(
      buildGenMetadataBlob({
        steps: [12],
        model: 'Claude Opus 4.6',
        usedTokens: 50000,
        maxTokens: 1000000,
        groups: null
      })
    );
  } finally {
    dbHandle2.close();
  }
  const afterCompactMeta = collector.loadConversationDbMeta(compactDb.dbPath, cidCompact, {
    geminiRoot: compactDb.rootDir
  });
  assert.equal(afterCompactMeta.latestContext.stepIndex, 12);
  assert.equal(afterCompactMeta.latestContext.usedTokens, 50000);
  assert.equal(afterCompactMeta.latestContext.groups, null);

  const afterCompactTail = collector.readLatestDbContextForConversation(cidCompact, {
    agDir: compactDb.agDir,
    geminiRoot: compactDb.rootDir
  });
  assert.equal(afterCompactTail.usedTokens, 50000);
  assert.equal(afterCompactTail.groups, null);
});

test('W89 Fix 3: collectTurnState attaches fast contextFromDb directly on turnState response', async (t) => {
  collector.clearIncrementalReadCachesForTest();
  const cid = '3f9aecab-2222-4333-8444-555566667777';
  const steplessRichRow = buildGenMetadataBlob({
    steps: [],
    innerStepHint: 12,
    usedTokens: 220000,
    maxTokens: 1000000,
    groups: SAMPLE_EIGHT_GROUPS
  });
  const { rootDir, agDir } = createTempConversationDb(t, cid, [steplessRichRow]);

  const sessionFetch = async (url) => {
    const u = String(url);
    let payload = {};
    if (u.includes('GetAllCascadeTrajectories')) {
      payload = {
        trajectorySummaries: {
          [cid]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 13,
            lastUserInputStepIndex: 10
          }
        }
      };
    } else if (u.includes('GetCascadeTrajectorySteps')) {
      payload = {
        steps: [
          { type: 'CORTEX_STEP_TYPE_USER_INPUT', userInput: { items: [{ text: 'hi' }] } },
          { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', plannerResponse: { response: 'ok' } }
        ]
      };
    } else if (u.includes('GetCascadeTrajectoryGeneratorMetadata')) {
      payload = { generatorMetadata: [] };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload
    };
  };

  const turnState = await collector.collectTurnState('https://127.0.0.1:42100', cid, {
    csrfToken: 'test-csrf',
    sessionFetch,
    agDir,
    geminiRoot: rootDir,
    force: true
  });
  assert.ok(turnState.contextFromDb);
  assert.equal(turnState.contextFromDb.usedTokens, 220000);
  assert.equal(turnState.contextFromDb.maxTokens, 1000000);
  assert.equal(turnState.contextFromDb.groups.length, 8);
});

test('W89 Fix 4: resolveUnifiedSessionContext resolves turnStateDbContext and latest.contextFromDb and retains per-session rich dbContext across group-less polls', () => {
  compact.clearCompactDbContextCacheForTest();
  const richDb = {
    stepIndex: 274,
    usedTokens: 220000,
    maxTokens: 1000000,
    groupTokens: 220000,
    groups: SAMPLE_EIGHT_GROUPS
  };

  const fromTurnState = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-turnstate',
    turnStateDbContext: richDb
  });
  assert.equal(fromTurnState.dbContext, richDb);
  assert.equal(fromTurnState.usedTokens, 220000);

  const fromLatest = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-latest',
    latest: { actual: 220000, budget: 1000000, contextFromDb: richDb }
  });
  assert.equal(fromLatest.dbContext, richDb);

  const fromRpDetail = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-rpdetail',
    rpDetail: { sessionId: 'sess-w89-rpdetail', usedTokens: 220000, contextFromDb: richDb }
  });
  assert.equal(fromRpDetail.dbContext, richDb);

  const retained = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-turnstate',
    latest: { actual: 226524, budget: 1000000 },
    dbContext: { usedTokens: 226524, maxTokens: 1000000, groups: null }
  });
  assert.equal(retained.usedTokens, 226524);
  assert.equal(retained.dbContext.usedTokens, 226524);
  assert.equal(retained.dbContext.groups.length, 8);

  const afterCompactionDrop = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-turnstate',
    latest: { actual: 50000, budget: 1000000 },
    dbContext: { usedTokens: 50000, maxTokens: 1000000, groups: null }
  });
  assert.equal(afterCompactionDrop.dbContext.groups, null);

  const isolatedOtherSession = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-other',
    latest: { actual: 226524, budget: 1000000 }
  });
  assert.equal(isolatedOtherSession.dbContext, null);

  compact.clearCompactDbContextCacheForTest();
  for (let i = 0; i < 52; i += 1) {
    compact.resolveUnifiedSessionContext({
      sessionId: `sess-w89-evict-${i}`,
      dbContext: richDb
    });
  }
  const evictedOldest = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-evict-0',
    latest: { actual: 220000, budget: 1000000 }
  });
  assert.equal(evictedOldest.dbContext, null);
  const keptNewest = compact.resolveUnifiedSessionContext({
    sessionId: 'sess-w89-evict-51',
    latest: { actual: 220000, budget: 1000000 }
  });
  assert.equal(keptNewest.dbContext.groups.length, 8);
});

test('W89 Fix 4: buildCompactContextModel falls back to compositionFromSteps.groups and guards breakdownPending without regressing residual calculation', () => {
  compact.clearCompactDbContextCacheForTest();
  const compModel = compact.buildCompactContextModel({
    lang: 'zh-CN',
    theme: 'dark',
    sessionId: 'sess-w89-comp',
    latest: { actual: 100000, budget: 1000000, model: 'Claude Opus 4.6' },
    breakdown: { items: [] },
    sessionTimeline: {
      cascadeId: 'sess-w89-comp',
      compositionFromSteps: {
        groups: {
          user: { low: 8000, high: 12000 },
          assistant: { low: 20000, high: 24000 },
          thinking: { low: 6000, high: 10000 },
          tools: { low: 28000, high: 32000 },
          summaries: { low: 4000, high: 6000 }
        }
      }
    }
  });
  assert.equal(compModel.breakdownSourceKind, 'estimated');
  assert.equal(compModel.breakdownPending, false);
  const byKey = new Map(compModel.rows.map((r) => [r.key, r]));
  assert.equal(byKey.get('messages').rawTokens, 40000);
  assert.equal(byKey.get('toolResults').rawTokens, 30000);
  assert.equal(byKey.get('injection').rawTokens, 5000);
  assert.equal(byKey.get('unaccounted').rawTokens, 25000);

  const pendingModel = compact.buildCompactContextModel({
    lang: 'zh-CN',
    theme: 'dark',
    sessionId: 'sess-w89-pending',
    latest: { actual: 220000, budget: 1000000, model: 'Claude Opus 4.6' },
    breakdownPending: true
  });
  assert.equal(pendingModel.breakdownPending, true);
  assert.equal(pendingModel.unaccountedTokens, 0);
  assert.equal(pendingModel.rows.length, 0);

  const nonPendingModel = compact.buildCompactContextModel({
    lang: 'zh-CN',
    theme: 'dark',
    sessionId: 'sess-w89-nonpending',
    latest: { actual: 220000, budget: 1000000, model: 'Claude Opus 4.6' }
  });
  assert.equal(nonPendingModel.breakdownPending, false);
  assert.equal(nonPendingModel.unaccountedTokens, 220000);
  assert.equal(nonPendingModel.rows.length, 1);
  assert.equal(nonPendingModel.rows[0].key, 'unaccounted');

  const pendingWithTurnStateDb = compact.buildCompactContextModel({
    lang: 'zh-CN',
    theme: 'dark',
    sessionId: 'sess-w89-pending-resolved',
    latest: { actual: 226524, budget: 1000000, model: 'Claude Opus 4.6' },
    turnStateDbContext: {
      stepIndex: 274,
      usedTokens: 220000,
      maxTokens: 1000000,
      groupTokens: 220000,
      groups: SAMPLE_EIGHT_GROUPS
    },
    breakdownPending: true
  });
  assert.equal(pendingWithTurnStateDb.breakdownPending, false);
  assert.equal(pendingWithTurnStateDb.breakdownSourceKind, 'host_db');
  assert.equal(pendingWithTurnStateDb.unaccountedTokens, 6524);
  assert.ok(pendingWithTurnStateDb.rows.some((r) => r.key === 'messages'));
  assert.ok(pendingWithTurnStateDb.rows.some((r) => r.key === 'skills'));
});
