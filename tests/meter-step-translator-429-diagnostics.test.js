'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const stepTranslator = require('../lib/meter-step-translator');

test('PR: GTX_TIMEOUT_MS / L2_CACHE_LIMIT / GTX_SPLIT_FALLBACK_CONCURRENCY defaults protect cross-border proxies', () => {
  assert.equal(stepTranslator.GTX_TIMEOUT_MS, 5000);
  assert.equal(stepTranslator.L2_CACHE_LIMIT, 3000);
  assert.equal(stepTranslator.GTX_SPLIT_FALLBACK_CONCURRENCY, 2);
});

test('PR: GTX split fallback caps single-item concurrency at 2 instead of bursting 6 requests', async (t) => {
  stepTranslator.clearWorkStepsTranslationCacheForTest();
  t.after(() => stepTranslator.clearWorkStepsTranslationCacheForTest());

  let inFlight = 0;
  let maxInFlight = 0;
  const singleHits = [];
  const texts = Array.from(
    { length: 8 },
    (_, idx) => `Inspect unique step item ${idx + 1} for safe concurrency`
  );

  const mockFetch = async (url) => {
    const u = new URL(url);
    const q = u.searchParams.get('q') || '';
    if (q.includes('[[ACVSEP]]')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([[['broken separator output']]]),
        json: async () => [[['broken separator output']]]
      };
    }
    singleHits.push(q);
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    await new Promise((r) => setTimeout(r, 15));
    inFlight -= 1;
    const translated = `中文:${q}`;
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify([[[translated]]]),
      json: async () => [[[translated]]]
    };
  };

  const res = await stepTranslator.translateWorkStepsBatchAsync(
    { texts, targetLang: 'zh-CN' },
    { fetch: mockFetch, disableAtChannel: true, disableDiskCache: true }
  );

  assert.equal(res.ok, true);
  assert.equal(res.translatedCount, texts.length);
  assert.equal(singleHits.length, texts.length);
  assert.ok(
    maxInFlight <= 2,
    `Expected peak GTX split fallback concurrency <= 2, got ${maxInFlight}`
  );
});

test('PR: aborts remaining GTX split slices immediately once all Google hosts enter 429 cooldown', async (t) => {
  stepTranslator.clearWorkStepsTranslationCacheForTest();
  t.after(() => stepTranslator.clearWorkStepsTranslationCacheForTest());

  let fakeNow = Date.now();
  let singleCalls = 0;
  const texts = Array.from(
    { length: 8 },
    (_, idx) => `Check cooldown abort step ${idx + 1} promptly`
  );

  const mockFetch = async (url) => {
    const u = new URL(url);
    const q = u.searchParams.get('q') || '';
    if (q.includes('[[ACVSEP]]')) {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify([[['unsplit']]]),
        json: async () => [[['unsplit']]]
      };
    }
    singleCalls += 1;
    return {
      ok: false,
      status: 429,
      headers: { get: () => 'text/html' },
      text: async () => '<html>Too Many Requests</html>'
    };
  };

  const res = await stepTranslator.translateWorkStepsBatchAsync(
    { texts, targetLang: 'zh-CN' },
    {
      fetch: mockFetch,
      disableAtChannel: true,
      disableDiskCache: true,
      now: () => fakeNow,
      allowCloudCode: false
    }
  );

  assert.equal(res.ok, false);
  assert.equal(res.source, 'unavailable');
  assert.ok(
    singleCalls <= 4,
    `Expected early abort after 429 cooldown, got ${singleCalls} single calls`
  );
  assert.ok(res.diagnostics && typeof res.diagnostics === 'object');
  assert.equal(res.diagnostics.lastFailureKind, 'throttle');
  assert.ok(Array.isArray(res.diagnostics.channelErrors));
  assert.ok(
    res.diagnostics.channelErrors.some(
      (e) => e.channel === 'gtx' && e.kind === 'throttle' && e.httpStatus === 429
    )
  );
  assert.ok(
    res.diagnostics.channelErrors.some(
      (e) => e.channel === 'cloudcode' && e.kind === 'cloudcode_disabled'
    )
  );
  assert.equal(res.diagnostics.googleCooldowns['translate.google.com'].active, true);
  assert.equal(res.diagnostics.googleCooldowns['translate.googleapis.com'].active, true);
});

test('PR: diagnostics omit secrets and report skipped_after_cooldown cleanly', async (t) => {
  stepTranslator.clearWorkStepsTranslationCacheForTest();
  t.after(() => stepTranslator.clearWorkStepsTranslationCacheForTest());

  const fakeNow = Date.now();
  const secretToken = 'sk-super-secret-value-1234567890';
  const mockFetch = async () => ({
    ok: false,
    status: 429,
    headers: { get: () => 'text/html' },
    text: async () => `<html>Sorry automated queries ${secretToken}</html>`
  });

  const res = await stepTranslator.translateWorkStepsBatchAsync(
    { texts: [`Verify sanitized diagnostics ${secretToken}`], targetLang: 'zh-CN' },
    { fetch: mockFetch, disableDiskCache: true, now: () => fakeNow, allowCloudCode: false }
  );

  assert.equal(res.ok, false);
  const serialized = JSON.stringify(res.diagnostics);
  assert.equal(serialized.includes(secretToken), false);
  assert.equal(res.diagnostics.lastFailureKind, 'throttle');
  assert.ok(
    res.diagnostics.channelErrors.some(
      (e) => e.channel === 'at' && e.kind === 'throttle' && e.httpStatus === 429
    )
  );
  assert.ok(
    res.diagnostics.channelErrors.some(
      (e) => e.channel === 'gtx' && e.kind === 'skipped_after_cooldown'
    )
  );
});

test('PR: l2CacheLimit option overrides default persisted cap cleanly', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-l2-cap-'));
  const cachePath = path.join(tmpDir, 'work-steps-i18n-cache.json');
  stepTranslator.clearWorkStepsTranslationCacheForTest();
  t.after(() => {
    stepTranslator.clearWorkStepsTranslationCacheForTest();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const seed = {};
  for (let i = 0; i < 120; i++) {
    seed[`zh-CN|seed_${i}`] = `缓存条目${i}`;
  }
  fs.writeFileSync(
    cachePath,
    JSON.stringify({ version: 2, updatedAt: Date.now(), entries: seed, templates: {} }),
    'utf8'
  );

  const res = await stepTranslator.translateWorkStepsBatchAsync(
    { texts: ['Trigger disk cache merge with custom cap'], targetLang: 'zh-CN' },
    {
      cacheFilePath: cachePath,
      l2CacheLimit: 100,
      diskFlushDebounceMs: 5,
      transportFn: async ({ maskedTexts }) => ({
        ok: true,
        translations: maskedTexts.map(() => '自定义上限写入成功')
      })
    }
  );
  assert.equal(res.ok, true);
  await new Promise((r) => setTimeout(r, 30));
  const persisted = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  assert.equal(Object.keys(persisted.entries).length, 100);
});
