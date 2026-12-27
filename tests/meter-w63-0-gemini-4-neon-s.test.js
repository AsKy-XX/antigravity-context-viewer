'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const core = require('../lib/meter-core');
const taskQuota = require('../lib/meter-task-quota');
const quotaLedger = require('../lib/meter-quota-ledger');
const storage = require('../lib/meter-storage');
const speedCompare = require('../src/renderer/model-speed-compare');

const ROOT = path.resolve(__dirname, '..');

function extractFunctionFromFile(relPath, fnName) {
  const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const marker = `function ${fnName}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `missing ${fnName} in ${relPath}`);
  let braceStart = src.indexOf('{', start);
  let depth = 0;
  let end = -1;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.notEqual(end, -1, `unclosed ${fnName} in ${relPath}`);
  return vm.runInNewContext(`(${src.slice(start, end)})`);
}

test('gemini-4-neon-s: ID 归一化、展示名回退、请求模型解析与 1M 上下文上限', () => {
  const variants = [
    ['gemini-4-neon-s', 'Gemini 4 Neon (S)', null],
    ['models/gemini-4-neon-s', 'Gemini 4 Neon (S)', null],
    ['gemini_4_neon_s', 'Gemini 4 Neon (S)', null],
    ['gemini-4-neon-s-high', 'Gemini 4 Neon (S) (High)', 'High'],
    ['gemini-4-neon-s-medium', 'Gemini 4 Neon (S) (Medium)', 'Medium'],
    ['gemini-4-neon-s-low', 'Gemini 4 Neon (S) (Low)', 'Low'],
    ['gemini-4-neon-s-xhigh', 'Gemini 4 Neon (S) (XHigh)', 'XHigh']
  ];

  for (const [rawId, expectedLabel, expectedEffort] of variants) {
    assert.equal(core.normalizeModelId(rawId), 'gemini-4-neon');
    assert.equal(core.getModelPoolKey(rawId), 'gemini-4-neon');
    assert.equal(core.getSharedQuotaGroupKey(rawId), 'shared_gemini_main');
    assert.equal(
      core.resolveEffectiveSharedQuotaGroupKey(rawId, { hasDedicatedHeliumPool: true }),
      'shared_gemini_main'
    );
    assert.equal(core.lookupModelDisplayLabel({ modelExactId: rawId }), expectedLabel);
    assert.equal(core.lookupModelDisplayLabel({ model: rawId }), expectedLabel);
    assert.equal(core.lookupModelDisplayLabel({ responseModel: rawId }), expectedLabel);
    assert.equal(core.resolveModelMaxContextTokens(rawId), 1000000);

    const reqMeta = core.resolveRequestedModelDisplay(rawId);
    assert.equal(reqMeta.isResolved, true);
    assert.equal(reqMeta.effort, expectedEffort);
    assert.match(reqMeta.text, /^Gemini 4 Neon \(S\)/);
  }

  assert.equal(core.STATIC_MODEL_MAX_CONTEXT_TOKENS['gemini-4-neon-s'], 1000000);
  assert.equal(core.STATIC_MODEL_MAX_CONTEXT_TOKENS['gemini-4-neon-s-xhigh'], 1000000);
  assert.equal(core.normalizeModelId('Gemini 4 Neon (S)'), 'gemini-4-neon');
  assert.equal(core.normalizeModelId('Gemini 4 Neon S (XHigh)'), 'gemini-4-neon');
});

test('gemini-4-neon-s: 定价、缓存费率、Neon XHigh 路由解析与自定义费率覆盖', () => {
  const rules = core.getEffectivePricingRules('gemini-4-neon-s');
  assert.ok(Array.isArray(rules) && rules.length >= 1);
  assert.equal(rules[0].inputPerMillion, 3.0);
  assert.equal(rules[0].outputPerMillion, 15.0);
  assert.equal(rules[0].cacheReadPerMillion, 0.15);

  const directCost = core.calculateRequestApiCost({
    model: 'gemini-4-neon-s',
    inputTokens: 100000,
    cacheCreationInputTokens: 50000,
    cacheReadTokens: 200000,
    outputTokens: 10000,
    date: '2026-12-27'
  });
  assert.equal(directCost.isPriced, true);
  assert.equal(directCost.modelKey, 'gemini-4-neon');
  assert.equal(directCost.inputCostUSD, 0.3);
  assert.equal(directCost.cacheWriteCostUSD, 0.15);
  assert.equal(directCost.cacheReadCostUSD, 0.03);
  assert.equal(directCost.outputCostUSD, 0.15);
  assert.equal(directCost.costUSD, 0.63);
  assert.equal(directCost.cacheSavingsUSD, 0.57);

  const routedCall = core.parseGeneratorCall(
    {
      stepIndices: [3],
      chatModel: {
        model: 'MODEL_PLACEHOLDER_M535',
        responseModel: 'gemini-4-neon-s',
        usage: {
          inputTokens: 100000,
          cacheReadTokens: 200000,
          outputTokens: 10000,
          responseId: 'resp-neon-s-xhigh'
        }
      }
    },
    'cascade-neon-s-1',
    'desktop'
  );
  assert.ok(routedCall);
  assert.equal(routedCall.model, 'gemini-4-neon-s');
  assert.equal(routedCall.modelKey, 'gemini-4-neon');
  assert.equal(routedCall.modelExactId, 'gemini-4-neon-s');
  assert.equal(routedCall.requestedModel, 'Gemini 4 Neon XHigh');
  assert.equal(routedCall.effort, 'XHigh');
  assert.equal(routedCall.isPriced, true);
  assert.equal(routedCall.costUSD, 0.48);

  const routedBucket = core.resolveModelUsageBucket(routedCall);
  assert.equal(routedBucket.modelKey, 'gemini-4-neon');
  assert.equal(routedBucket.modelLabel, 'Gemini 4 Neon');
  assert.equal(routedBucket.variantKey, 'gemini-4-neon:s-xhigh');
  assert.equal(routedBucket.variantLabel, 'Gemini 4 Neon (S) (XHigh)');

  try {
    core.setCustomPricingCatalog({
      'gemini-4-neon-s': [
        { inputPerMillion: 4.0, outputPerMillion: 20.0, cacheReadPerMillion: 0.2 }
      ]
    });
    const customCost = core.calculateRequestApiCost({
      model: 'gemini-4-neon-s',
      inputTokens: 100000,
      cacheReadTokens: 100000,
      outputTokens: 10000,
      date: '2026-12-27'
    });
    assert.equal(customCost.isPriced, true);
    assert.equal(customCost.modelKey, 'gemini-4-neon-s');
    assert.equal(customCost.costUSD, 0.62);

    const refCost = core.calculateReferenceModelCost(
      { inputTokens: 100000, cacheTokens: 100000, outputTokens: 10000 },
      'gemini-4-neon-s',
      { pricingDate: '2026-12-27' }
    );
    assert.equal(refCost.modelKey, 'gemini-4-neon-s');
    assert.equal(refCost.modelDisplayName, 'Gemini 4 Neon (S)');
    assert.equal(refCost.totalCostUSD, 0.62);
  } finally {
    core.setCustomPricingCatalog({});
  }
});

test('gemini-4-neon-s: 共享 Gemini 主配额池映射、任务配额归一化与账本池归类', () => {
  const configs = [
    {
      modelId: 'gemini-4-neon-xhigh',
      label: 'Gemini 4 Neon (XHigh)',
      modelOrAlias: { model: 'MODEL_PLACEHOLDER_M535' },
      quotaInfo: { remainingFraction: 0.64, resetTime: '2026-12-28T05:00:00Z' }
    },
    {
      modelId: 'gemini-helium-high',
      label: 'Gemini Helium (High)',
      modelOrAlias: { model: 'MODEL_PLACEHOLDER_M556' },
      quotaInfo: { remainingFraction: 0.25, resetTime: '2026-12-28T05:00:00Z' }
    }
  ];

  const resolvedQuota = core.resolveModelQuota('gemini-4-neon-s', configs, {
    hasDedicatedHeliumPool: true
  });
  assert.ok(resolvedQuota);
  assert.equal(resolvedQuota.poolKey, 'gemini-4-neon');
  assert.equal(resolvedQuota.sharedGroupKey, 'shared_gemini_main');
  assert.equal(resolvedQuota.remainingFraction, 0.64);

  const nowMs = Date.parse('2026-12-27T01:00:00Z');
  const snap = core.buildModelQuotaSnapshot({
    nowMs,
    fetchMeta: { fetchedAtMs: nowMs },
    currentModel: 'gemini-4-neon-s',
    cascadeModelConfigs: [
      {
        modelId: 'gemini-4-neon-s',
        label: 'Gemini 4 Neon (S)',
        modelOrAlias: { model: 'gemini-4-neon-s' }
      }
    ],
    quotaSummaryRes: {
      groups: [
        {
          groupId: 'grp-main',
          displayName: 'Gemini Models',
          description: 'Gemini 4 Neon, Gemini 4 Hydrogen',
          buckets: [
            {
              bucketId: 'main-5h',
              window: '5h',
              remainingFraction: 0.82,
              resetTime: '2026-12-27T06:00:00Z'
            }
          ]
        },
        {
          groupId: 'grp-helium',
          displayName: 'Gemini Helium',
          buckets: [
            {
              bucketId: 'helium-5h',
              window: '5h',
              remainingFraction: 0.15,
              resetTime: '2026-12-27T06:00:00Z'
            }
          ]
        }
      ]
    }
  });
  const neonSBase = snap.groupedModels.baseModels.find(
    (m) => m.productLabel === 'Gemini 4 Neon (S)'
  );
  assert.ok(neonSBase);
  assert.equal(neonSBase.poolKey, 'shared_gemini_main');
  assert.equal(neonSBase.remainingFraction, 0.82);

  assert.equal(taskQuota.normalizePoolKey('gemini-4-neon-s'), 'shared_gemini_main');
  assert.equal(taskQuota.normalizePoolKey('gemini_4_neon_s'), 'shared_gemini_main');
  assert.equal(taskQuota.normalizePoolKey('Gemini 4 Neon (S)'), 'shared_gemini_main');
  assert.equal(taskQuota.normalizePoolKey('neon-s'), 'shared_gemini_main');

  assert.equal(
    quotaLedger.classifyLedgerCallQuotaPoolKey(
      { model: 'gemini-4-neon-s', modelExactId: 'gemini-4-neon-s' },
      { hasDedicatedHeliumPool: true }
    ),
    'shared_gemini_main'
  );
});

test('gemini-4-neon-s: 统计归桶家族合并与变体保留、色阶区分及页脚归属', () => {
  const bBare = core.resolveModelUsageBucket({ model: 'gemini-4-neon-s' });
  assert.deepEqual(bBare, {
    modelKey: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    variantKey: 'gemini-4-neon:s',
    variantLabel: 'Gemini 4 Neon (S)',
    isAttributed: true
  });

  const bXHigh = core.resolveModelUsageBucket({ model: 'gemini-4-neon-s-xhigh' });
  assert.deepEqual(bXHigh, {
    modelKey: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    variantKey: 'gemini-4-neon:s-xhigh',
    variantLabel: 'Gemini 4 Neon (S) (XHigh)',
    isAttributed: true
  });

  const bResp = core.resolveModelUsageBucket({
    model: 'Gemini 4 Neon (XHigh)',
    modelExactId: 'MODEL_PLACEHOLDER_M535',
    responseModel: 'gemini-4-neon-s'
  });
  assert.equal(bResp.modelKey, 'gemini-4-neon');
  assert.equal(bResp.variantKey, 'gemini-4-neon:s-xhigh');
  assert.equal(bResp.variantLabel, 'Gemini 4 Neon (S) (XHigh)');

  const bNormal = core.resolveModelUsageBucket({ model: 'gemini-4-neon-xhigh' });
  assert.equal(bNormal.modelKey, 'gemini-4-neon');
  assert.equal(bNormal.variantKey, 'gemini-4-neon:xhigh');
  assert.equal(bNormal.variantLabel, 'Gemini 4 Neon (XHigh)');

  const bNonS = core.resolveModelUsageBucket({ model: 'gemini-4-neon-standard' });
  assert.equal(bNonS.modelKey, 'gemini-4-neon');
  assert.equal(bNonS.variantKey, 'gemini-4-neon');
  assert.equal(bNonS.variantLabel, 'Gemini 4 Neon');

  const dailyMap = {
    '2026-12-27': {
      [bBare.variantKey]: { total: 1000, input: 300, cache: 500, output: 200, steps: 2 },
      [bXHigh.variantKey]: { total: 2000, input: 600, cache: 1000, output: 400, steps: 3 },
      [bNormal.variantKey]: { total: 3000, input: 900, cache: 1500, output: 600, steps: 4 }
    }
  };
  const meta = {
    [bBare.variantKey]: bBare,
    [bXHigh.variantKey]: bXHigh,
    [bNormal.variantKey]: bNormal
  };

  const modelWin = core.summarizeModelUsageWindow(dailyMap, {
    periodDays: 7,
    endDate: '2026-12-27',
    groupBy: 'model',
    metric: 'total',
    modelMetaByKey: meta
  });
  assert.equal(modelWin.legend.length, 1);
  assert.equal(modelWin.legend[0].key, 'gemini-4-neon');
  assert.equal(modelWin.legend[0].label, 'Gemini 4 Neon');
  assert.equal(modelWin.legend[0].tokens, 6000);

  const variantWin = core.summarizeModelUsageWindow(dailyMap, {
    periodDays: 7,
    endDate: '2026-12-27',
    groupBy: 'variant',
    metric: 'total',
    modelMetaByKey: meta
  });
  assert.equal(variantWin.legend.length, 3);
  const labels = variantWin.legend.map((item) => item.label);
  assert.deepEqual(labels, [
    'Gemini 4 Neon (XHigh)',
    'Gemini 4 Neon (S) (XHigh)',
    'Gemini 4 Neon (S)'
  ]);

  const darkBase = core.getModelChartColor('gemini-4-neon', 0, { theme: 'dark' });
  const darkS = core.getModelChartColor('gemini-4-neon:s', 0, { theme: 'dark' });
  const darkSXHigh = core.getModelChartColor('gemini-4-neon:s-xhigh', 0, { theme: 'dark' });
  assert.equal(darkBase, '#38bdf8');
  assert.notEqual(darkS, darkBase);
  assert.notEqual(darkSXHigh, darkS);

  const lightBase = core.getModelChartColor('gemini-4-neon', 0, { theme: 'light' });
  const lightS = core.getModelChartColor('gemini-4-neon:s', 0, { theme: 'light' });
  assert.equal(lightBase, '#0284c7');
  assert.notEqual(lightS, lightBase);

  const footerAttr = core.resolveTurnFooterModelAttribution([
    {
      model: 'gemini-4-neon-s',
      modelExactId: 'gemini-4-neon-s',
      totalTokens: 5000,
      outputTokens: 500
    }
  ]);
  assert.equal(footerAttr.label, 'Gemini 4 Neon (S)');
  assert.equal(footerAttr.source, 'fallback_label_map');
});

test('gemini-4-neon-s: meter-storage SQLite 持久化往返保留精确检查点 ID', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-neon-s-storage-'));
  try {
    const ledgerJsonPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    const ts = Date.parse('2026-12-27T01:30:00Z');
    const callObj = {
      callId: 'call-neon-s-sqlite-1',
      responseId: 'resp-neon-s-sqlite-1',
      cascadeId: 'cascade-neon-s-sqlite',
      stepIndex: 2,
      source: 'desktop',
      accountScopeKey: 'acct_neon_s',
      date: '2026-12-27',
      timestamp: ts,
      model: 'gemini-4-neon-s',
      modelKey: 'gemini-4-neon',
      modelExactId: 'gemini-4-neon-s',
      effort: 'XHigh',
      inputTokens: 10000,
      cacheReadTokens: 20000,
      outputTokens: 2000,
      costUSD: 0.063,
      isPriced: true
    };
    const cols = storage.extractSqliteCallRowColumns('call-neon-s-sqlite-1', callObj);
    assert.equal(cols[8], 'gemini-4-neon-s');

    const upsertRes = storage.upsertSqliteLedgerCallsSync(ledgerJsonPath, {
      upserts: [{ key: 'call-neon-s-sqlite-1', value: callObj }]
    });
    assert.equal(upsertRes.ok, true);
    const rows = storage.querySqliteLedgerByCascadeIdsSync(ledgerJsonPath, [
      'cascade-neon-s-sqlite'
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].modelExactId, 'gemini-4-neon-s');
    const bucket = core.resolveModelUsageBucket(rows[0]);
    assert.equal(bucket.modelKey, 'gemini-4-neon');
    assert.equal(bucket.variantKey, 'gemini-4-neon:s-xhigh');
    assert.equal(bucket.variantLabel, 'Gemini 4 Neon (S) (XHigh)');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('gemini-4-neon-s: 渲染器测速对比身份收敛与 Card05 短名双副本同步', () => {
  const cases = [
    {
      rec: { model: 'gemini-4-neon-s', modelKey: 'gemini-4-neon', effort: 'XHigh' },
      tier: 'xhigh'
    },
    { rec: { model: 'models/gemini-4-neon-s', modelKey: 'gemini-4-neon' }, tier: 'unknown' },
    { rec: { model: 'gemini_4_neon_s', effort: 'High' }, tier: 'high' },
    { rec: { model: 'gemini-4-neon-s-xhigh', modelKey: 'gemini-4-neon' }, tier: 'xhigh' },
    {
      rec: { model: 'gemini-4-neon-s', modelLabel: 'Gemini 4 Neon (S)', effort: 'XHigh' },
      tier: 'xhigh'
    },
    { rec: { model: 'gemini-4-neon-s', modelLabel: 'Gemini 4 Neon (S) (XHigh)' }, tier: 'xhigh' },
    { rec: { model: 'Gemini 4 Neon S (Medium)' }, tier: 'medium' }
  ];

  for (const { rec, tier } of cases) {
    const id = speedCompare.normalizeModelIdentity(rec);
    assert.equal(id.family, 'Gemini 4 Neon');
    assert.equal(id.familySlug, 'gemini-4-neon');
    assert.equal(id.variant, 'S');
    assert.equal(id.groupKey, 'gemini-4-neon--s');
    assert.equal(id.groupDisplay, 'Gemini 4 Neon S');
    assert.equal(id.tierKey, tier);
    assert.equal(id.id, `gemini-4-neon--s::${tier}`);
  }

  const baseNeon = speedCompare.normalizeModelIdentity({
    model: 'gemini-4-neon-xhigh',
    modelLabel: 'Gemini 4 Neon (XHigh)'
  });
  assert.equal(baseNeon.groupKey, 'gemini-4-neon');
  assert.equal(baseNeon.groupDisplay, 'Gemini 4 Neon');
  assert.equal(baseNeon.variant, '');
  assert.equal(baseNeon.tierKey, 'xhigh');

  const fspShort = extractFunctionFromFile('src/renderer/full-session-panel.js', 'c05ShortModel');
  const protoShort = extractFunctionFromFile(
    'src/renderer/fsp-proto/proto-pack-b.js',
    'c05ShortModel'
  );
  for (const shortFn of [fspShort, protoShort]) {
    assert.equal(shortFn('gemini-4-neon-s'), 'Neon (S)');
    assert.equal(shortFn('Gemini 4 Neon (S)'), 'Neon (S)');
    assert.equal(shortFn('gemini-4-neon-s-xhigh'), 'Neon S XHigh');
    assert.equal(shortFn('Gemini 4 Neon (S) (XHigh)'), 'Neon S XHigh');
    assert.equal(shortFn('Gemini 4 Neon XHigh'), 'Neon XHigh');
  }
});
