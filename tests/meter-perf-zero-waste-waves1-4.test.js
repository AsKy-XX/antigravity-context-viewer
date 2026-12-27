'use strict';
process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.resolve(__dirname, '..');
const storage = require(path.join(ROOT_DIR, 'lib', 'meter-storage'));
const collector = require(path.join(ROOT_DIR, 'lib', 'meter-collector'));
const core = require(path.join(ROOT_DIR, 'lib', 'meter-core'));
const accounts = require(path.join(ROOT_DIR, 'lib', 'meter-accounts'));
const retention = require(path.join(ROOT_DIR, 'lib', 'storage-retention'));

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 1: two-tier SQL summary parity across all 8 invariants + partial indexes + locks + guard', () => {
  const tmp = makeTmp('ag-perf-w1-');
  try {
    const ledgerJson = path.join(tmp, 'pricing_ledger_v1.json');
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJson);
    const scopeA = accounts.buildAccountScopeKey('alpha@example.com');
    const scopeB = accounts.buildAccountScopeKey('beta@example.com');
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const ymd = '2026-12-20';
    const oldYmd = '2026-12-01';
    const calls = {
      direct_priced: {
        callId: 'direct_priced',
        cascadeId: 'c1',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        modelExactId: 'claude-opus-5-5',
        inputTokens: 100000,
        cacheReadTokens: 200000,
        outputTokens: 5000,
        isPriced: true,
        costUSD: 2.5,
        date: ymd,
        timestampMs: nowMs - 3600 * 1000
      },
      dynamic_unpriced_flag: {
        callId: 'dynamic_unpriced_flag',
        cascadeId: 'c1',
        source: 'desktop',
        accountScopeKey: scopeA.toUpperCase(),
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        modelExactId: 'claude-opus-5-5',
        inputTokens: 50000,
        outputTokens: 1000,
        isPriced: false,
        date: ymd,
        timestampMs: nowMs - 1800 * 1000
      },
      legacy_email_fallback: {
        callId: 'legacy_email_fallback',
        cascadeId: 'c2',
        source: 'desktop',
        accountEmail: 'BETA@example.com',
        model: 'gemini-4-hydrogen-medium',
        modelExactId: 'MODEL_PLACEHOLDER_M526',
        inputTokens: 20000,
        cacheReadTokens: 10000,
        outputTokens: 500,
        isPriced: true,
        costUSD: 0.05,
        date: oldYmd,
        timestampMs: nowMs - 19 * 86400 * 1000
      },
      unattr_skip: {
        callId: 'unattr_skip',
        cascadeId: 'c3',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'unattributed',
        model: 'claude-opus-5-5',
        inputTokens: 100000,
        outputTokens: 1000,
        isPriced: true,
        costUSD: 1.0,
        date: ymd,
        timestampMs: nowMs - 500
      },
      helium_call: {
        callId: 'helium_call',
        cascadeId: 'c4',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'gemini-helium',
        modelExactId: 'MODEL_PLACEHOLDER_M556',
        rawPlaceholderId: 'MODEL_PLACEHOLDER_M556',
        inputTokens: 10000,
        cacheReadTokens: 5000,
        outputTokens: 200,
        tps: 88,
        durationSec: 2.3,
        isPriced: true,
        costUSD: 0.02,
        date: ymd,
        timestampMs: nowMs - 120000
      },
      zero_value: {
        callId: 'zero_value',
        cascadeId: 'c5',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        inputTokens: 0,
        outputTokens: 0,
        isPriced: false,
        date: ymd,
        timestampMs: nowMs - 1000
      }
    };

    const seed = storage.writeSqliteLedgerAllSync(ledgerJson, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls
    });
    assert.equal(seed.ok, true);

    const blocked = storage.writeSqliteLedgerAllSync(ledgerJson, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls: {}
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'SQLITE_FULL_REPLACE_BLOCKED');

    const lockStart = performance.now();
    const lockRes = storage.withFileLockSync(ledgerJson, () =>
      storage.withFileLockSync(ledgerJson, () => 'ok')
    );
    assert.equal(lockRes, 'ok');
    assert.ok(performance.now() - lockStart < 500, 'reentrant withFileLockSync must not deadlock');

    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const spPlan = db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT call_key FROM calls WHERE has_speed_metrics = 1 AND LOWER(COALESCE(model_exact_id, '')) IN ('model_placeholder_m556')"
        )
        .all()
        .map((r) => r.detail)
        .join(' ');
      const unpPlan = db
        .prepare('EXPLAIN QUERY PLAN SELECT call_key FROM calls WHERE is_priced = 0')
        .all()
        .map((r) => r.detail)
        .join(' ');
      assert.match(spPlan, /idx_calls_has_speed_metrics/);
      assert.match(unpPlan, /idx_calls_unpriced/);
    } finally {
      db.close();
    }

    const acctList = [
      {
        email: 'alpha@example.com',
        accountScopeKey: scopeA,
        hasDedicatedHeliumPool: true,
        quotaSnapshot: {
          pools: [
            {
              poolKey: 'shared_gemini_helium',
              buckets: [{ windowKey: '5h', resetAtMs: nowMs + 3600 * 1000 }]
            }
          ]
        }
      },
      { email: 'beta@example.com', accountScopeKey: scopeB, quotaSnapshot: { pools: [] } }
    ];
    collector.clearIncrementalReadCachesForTest();
    const ref = collector.computeAccountApiUsageSummary(acctList, {
      agDir: tmp,
      nowMs,
      tzOffsetMinutes: 0,
      calls: Object.values(calls)
    });
    const fast = collector.computeAccountApiUsageSummary(acctList, {
      agDir: tmp,
      nowMs,
      tzOffsetMinutes: 0
    });
    assert.deepStrictEqual(fast, ref);

    const ep0 = storage.getSqliteCallsWriteEpoch(ledgerJson);
    storage.withPricingDatabaseSync(
      ledgerJson,
      false,
      (d) => {
        d.prepare(
          "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('quota_slot_noop', '1')"
        ).run();
      },
      { touchCallsEpoch: false }
    );
    assert.equal(storage.getSqliteCallsWriteEpoch(ledgerJson), ep0);

    const prevRev = core.getPricingCatalogVersion();
    core.setCustomPricingCatalog({ 'claude-opus-5-5': [{ inputPerM: 10, outputPerM: 20 }] });
    assert.notEqual(core.getPricingCatalogVersion(), prevRev);
    core.setCustomPricingCatalog({});
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 2: lazy host-settings, read-only accounts heartbeat, zero-reflow popover, and rAF RO', () => {
  const hsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'host-settings.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'main.js'), 'utf8');
  const saSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'sidebar-account.js'),
    'utf8'
  );
  const csuSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'context-settings-ui.js'),
    'utf8'
  );
  assert.match(hsSrc, /function ensureCustomPageMounted\(/);
  assert.match(hsSrc, /if \(hostSelected\) \{\s*ensureCustomPageMounted\(/);
  assert.match(mainSrc, /activePage === 'composer-glow'/);
  assert.match(mainSrc, /function refreshAccountsToolsPreview\(/);
  assert.doesNotMatch(saSrc, /function applyStaggerRevealToMenuItems\(\)[\s\S]{0,400}offsetWidth/);
  assert.match(csuSrc, /var roRafId = 0;/);

  const tmp = makeTmp('ag-perf-w2-acct-');
  try {
    const mgr = accounts.createAccountsManager({ stateDir: tmp, pluginSettingsDir: tmp });
    mgr.addAccountWithCredential({
      email: 'hb@example.com',
      name: 'HB',
      accessToken: 'a',
      refreshToken: 'r'
    });
    const stateFile = path.join(tmp, 'accounts_state_v1.json');
    const mt1 = fs.statSync(stateFile).mtimeMs;
    const origNow = Date.now;
    Date.now = () => origNow() + 120000;
    try {
      mgr.saveIfDirty?.();
    } finally {
      Date.now = origNow;
    }
    assert.equal(fs.statSync(stateFile).mtimeMs, mt1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 3: safeWriteJson zero-parse, isolated scan_cache_v1.sqlite, SHA-256 saveStore gating, and fast retention preview', async () => {
  const tmp = makeTmp('ag-perf-w3-');
  try {
    const jPath = path.join(tmp, 'check.json');
    const origParse = JSON.parse;
    let parses = 0;
    JSON.parse = function (...args) {
      parses += 1;
      return origParse.apply(this, args);
    };
    try {
      const bad = storage.safeWriteJsonSync(
        jPath,
        { ok: false },
        { validate: (d) => d.ok === true }
      );
      assert.equal(bad.ok, false);
      assert.equal(fs.existsSync(jPath), false);
      const good = storage.safeWriteJsonSync(
        jPath,
        { ok: true, rows: [1, 2, 3] },
        { indent: 0, validate: (d) => d.ok === true }
      );
      assert.equal(good.ok, true);
      const goodA = await storage.safeWriteJsonAsync(
        jPath,
        { ok: true, rows: [1, 2, 3, 4] },
        { indent: 0, validate: async (d) => d.ok === true }
      );
      assert.equal(goodA.ok, true);
      assert.ok(parses >= 2, 'small <=64KB configs must retain post-write JSON.parse readback');

      const largePath = path.join(tmp, 'large-cache.json');
      const largePayload = 'x'.repeat(70000);
      parses = 0;
      const largeSync = storage.safeWriteJsonSync(
        largePath,
        { ok: true, payload: largePayload },
        { indent: 0, validate: (d) => d.ok === true }
      );
      assert.equal(largeSync.ok, true);
      const largeAsync = await storage.safeWriteJsonAsync(
        largePath,
        { ok: true, payload: `${largePayload}y` },
        { indent: 0, validate: async (d) => d.ok === true }
      );
      assert.equal(largeAsync.ok, true);
    } finally {
      JSON.parse = origParse;
    }
    assert.equal(parses, 0, 'large >64KB safeWriteJsonSync/Async must not re-parse full JSON');

    const legacyTranscript = path.join(tmp, 'transcript_scan_cache_v1.json');
    fs.writeFileSync(
      legacyTranscript,
      JSON.stringify({
        version: 2,
        files: {
          'c:/conv/a.jsonl': { size: 100, mtimeMs: 123, ino: 1, records: [{ tot: 10 }] },
          'c:/conv/b.jsonl': { size: 200, mtimeMs: 456, ino: 2, records: [{ tot: 20 }] }
        }
      }),
      'utf8'
    );
    const mig = storage.migrateLegacyScanCacheJsonSync(tmp, legacyTranscript, 'transcript', 2, {
      removeLegacy: true
    });
    assert.equal(mig.ok, true);
    assert.equal(mig.migrated, true);
    assert.equal(mig.count, 2);
    assert.equal(fs.existsSync(legacyTranscript), false);
    const loaded = storage.readScanCacheEntriesSync(tmp, 'transcript');
    assert.equal(loaded.ok, true);
    assert.equal(Object.keys(loaded.entries).length, 2);

    const delRes = storage.applyScanCacheDeltaSync(tmp, { transcriptDeletes: ['c:/conv/a.jsonl'] });
    assert.equal(delRes.ok, true);
    assert.equal(
      Object.keys(storage.readScanCacheEntriesSync(tmp, 'transcript').entries).length,
      1
    );

    const agDir = path.join(tmp, 'ag');
    fs.mkdirSync(agDir, { recursive: true });
    const lJson = path.join(agDir, 'pricing_ledger_v1.json');
    storage.writeSqliteLedgerAllSync(lJson, {
      version: '1.0.0',
      updatedAt: new Date().toISOString(),
      calls: {}
    });
    fs.writeFileSync(lJson, '{"version":"1.0.0","calls":{}}', 'utf8');
    const fastHealth = retention.isSqliteLedgerHealthyForPreview(lJson);
    assert.equal(fastHealth.ok, true);
    assert.equal(fastHealth.previewFast, true);
    const prev = await retention.previewRetentionCleanupAsync(
      { subcategories: ['migratedLegacyLedgerJson'] },
      { agDirs: [agDir], stateDir: tmp }
    );
    assert.equal(prev.ok, true);
    const retRes = collector.retireMigratedLegacyLedgerJsonSync(lJson);
    assert.equal(retRes.ok, true);
    assert.equal(fs.existsSync(`${lJson}.retired`), true);

    const acctDir = path.join(tmp, 'accts');
    fs.mkdirSync(acctDir, { recursive: true });
    const mgr = accounts.createAccountsManager({ stateDir: acctDir, pluginSettingsDir: acctDir });
    mgr.addAccountWithCredential({
      email: 'u1@example.com',
      name: 'U1',
      accessToken: 'a',
      refreshToken: 'r'
    });
    const stFile = path.join(acctDir, 'accounts_state_v1.json');
    mgr.updateAutoSwitchConfig({ enabled: false });
    const mA = fs.statSync(stFile).mtimeMs;
    mgr.updateAutoSwitchConfig({ enabled: false });
    assert.equal(fs.statSync(stFile).mtimeMs, mA);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 4: renderer storm eliminations and shared observer bus contracts', () => {
  const sbrSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'sidebar-recent.js'),
    'utf8'
  );
  const sbsSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'sidebar-status.js'),
    'utf8'
  );
  const rehSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'session-rehome-ui.js'),
    'utf8'
  );
  const stgSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'session-storage-ui.js'),
    'utf8'
  );
  const drfSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'composer-drafts.js'),
    'utf8'
  );

  assert.match(sbsSrc, /HOST_SIDEBAR_CTX_CACHE_TTL_MS = 5000;/);
  assert.match(sbsSrc, /hostSidebarArchivedIdsCache/);
  assert.match(sbrSrc, /docRecentHostServicesCache/);
  assert.match(sbrSrc, /summariesDerivedIndexCache/);
  assert.match(sbrSrc, /function ensureSharedDomBus\(/);
  assert.match(rehSrc, /function attachMenuObserverOnDemand\(/);
  assert.match(rehSrc, /options\.enableOutsidePillAutoSync === true/);
  assert.match(stgSrc, /addEventListener\?\.\('ag-route-change', checkSessionDrift\)/);
  assert.match(stgSrc, /clearInterval\(driftTimer\)/);
  assert.match(stgSrc, /getTitleToCidMap/);
  assert.match(stgSrc, /sharedBus\.rootAttrBus\.subscribe/);
  assert.match(drfSrc, /options\.enableScopePoll === true/);
});

test('Review regressions: schema memo guard, missing pricingSig guard, scan_cache cross-table migration + mem cache, windowAggBuckets parity, external saveStore change', async () => {
  const tmp = makeTmp('ag-perf-review-');
  try {
    const ledgerJson = path.join(tmp, 'memo_ledger.json');
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJson);
    const db1 = new DatabaseSync(sqlitePath);
    try {
      db1.exec(
        'CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT);' +
          'CREATE TABLE calls (call_key TEXT PRIMARY KEY, response_id TEXT, cascade_id_lower TEXT, step_index INTEGER, source TEXT, account_scope_key TEXT, date TEXT, timestamp INTEGER, model_exact_id TEXT, payload TEXT, input_tokens INTEGER, cache_read_tokens INTEGER, output_tokens INTEGER, cost_usd REAL, cache_saved_usd REAL, allow_stored_cost INTEGER, is_in_flight INTEGER, fast_eligible INTEGER, pricing_date TEXT);' +
          "INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '1');"
      );
      db1
        .prepare(
          "INSERT INTO calls (call_key, source, account_scope_key, date, timestamp, model_exact_id, payload, input_tokens, cache_read_tokens, output_tokens, cost_usd, cache_saved_usd, allow_stored_cost, is_in_flight, fast_eligible, pricing_date) VALUES (?, 'desktop', 'acct_a', '2026-12-20', ?, 'claude-opus-5-5', ?, 1000, 0, 100, 0.1, 0, 1, 0, 1, '2026-12-20')"
        )
        .run(
          'k1',
          Date.UTC(2026, 11, 20, 10, 0, 0),
          JSON.stringify({
            accountScopeKey: 'acct_a',
            model: 'claude-opus-5-5',
            inputTokens: 1000,
            outputTokens: 100,
            cacheCreationInputTokens: 50,
            isPriced: true,
            costUSD: 0.1,
            tps: 42,
            date: '2026-12-20',
            timestampMs: Date.UTC(2026, 11, 20, 10, 0, 0)
          })
        );
    } finally {
      db1.close();
    }
    const upgRes = storage.upgradeSqliteLedgerSchemaV2Sync(ledgerJson);
    assert.equal(upgRes.ok, true);
    const migRes = storage.ensureSqliteLedgerMigratedSync(ledgerJson);
    assert.equal(migRes.ok, true);
    const db2 = new DatabaseSync(sqlitePath);
    try {
      const row = db2
        .prepare(
          'SELECT cache_write_tokens, is_priced, has_speed_metrics FROM calls WHERE call_key = ?'
        )
        .get('k1');
      assert.equal(row.cache_write_tokens, 50);
      assert.equal(row.is_priced, 1);
      assert.equal(row.has_speed_metrics, 1);
      db2.prepare("DELETE FROM ledger_meta WHERE key = 'rollup_pricing_sig'").run();
      db2
        .prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('rollup_ready', '1')")
        .run();
      db2
        .prepare(
          "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('rollup_cost_breakdown_ready', '1')"
        )
        .run();
      db2
        .prepare(
          "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('calls_wave1_cols_ready', '1')"
        )
        .run();
      db2
        .prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '2')")
        .run();
    } finally {
      db2.close();
    }
    const probe = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
      probeOnly: true,
      pricingSig: '1:2026-12-20:100:0'
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.pricingSigMatch, false);
    assert.equal(probe.twoTierReady, false);

    const cacheDir = path.join(tmp, 'sc');
    fs.mkdirSync(cacheDir, { recursive: true });
    const speedLegacy = path.join(cacheDir, 'db_speed_meta_cache_v1.json');
    const trLegacy = path.join(cacheDir, 'transcript_scan_cache_v1.json');
    fs.writeFileSync(
      speedLegacy,
      JSON.stringify({ version: 1, files: { 's1.db': { sig: 'abc', steps: { 1: { tps: 50 } } } } }),
      'utf8'
    );
    fs.writeFileSync(
      trLegacy,
      JSON.stringify({
        version: 2,
        files: { 't1.jsonl': { size: 10, mtimeMs: 1, ino: 2, records: [] } }
      }),
      'utf8'
    );
    assert.equal(
      storage.migrateLegacyScanCacheJsonSync(cacheDir, speedLegacy, 'db_speed', 1).migrated,
      true
    );
    const beforeTr = storage.readScanCacheEntriesSync(cacheDir, 'transcript');
    assert.equal(beforeTr.ok, true);
    assert.equal(
      beforeTr.migrated,
      false,
      'unmigrated transcript table must report migrated:false'
    );
    assert.equal(
      storage.migrateLegacyScanCacheJsonSync(cacheDir, trLegacy, 'transcript', 2).migrated,
      true
    );
    const origParse = JSON.parse;
    let parseCount = 0;
    const trFirst = storage.readScanCacheEntriesSync(cacheDir, 'transcript');
    assert.equal(trFirst.ok, true);
    assert.equal(trFirst.migrated, true);
    assert.equal(trFirst.cacheHit, false);
    JSON.parse = function (...args) {
      parseCount += 1;
      return origParse.apply(this, args);
    };
    try {
      const trSecond = storage.readScanCacheEntriesSync(cacheDir, 'transcript');
      assert.equal(trSecond.ok, true);
      assert.equal(trSecond.cacheHit, true);
      assert.equal(Object.keys(trSecond.entries).length, 1);
    } finally {
      JSON.parse = origParse;
    }
    assert.equal(parseCount, 0, 'cached scan_cache read must not re-parse rows');

    const poolDir = path.join(tmp, 'pool-agg');
    fs.mkdirSync(poolDir, { recursive: true });
    const poolLedger = path.join(poolDir, 'pricing_ledger_v1.json');
    const poolSql = storage.getPricingLedgerSqlitePath(poolLedger);
    const scopeA = accounts.buildAccountScopeKey('pool@example.com');
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const poolCalls = {
      p1: {
        callId: 'p1',
        cascadeId: 'c1',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        modelExactId: 'claude-opus-5-5',
        inputTokens: 12000,
        cacheReadTokens: 80000,
        outputTokens: 1500,
        isPriced: true,
        costUSD: 0.42,
        date: '2026-12-20',
        timestampMs: nowMs - 1800 * 1000
      },
      p2_no_model_exact: {
        callId: 'p2',
        cascadeId: 'c2',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        inputTokens: 4000,
        cacheReadTokens: 10000,
        outputTokens: 500,
        isPriced: true,
        costUSD: 0.11,
        date: '2026-12-20',
        timestampMs: nowMs - 3600 * 1000
      },
      p3_unknown_placeholder: {
        callId: 'p3',
        cascadeId: 'c3',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'gemini-helium-tiered-xhigh',
        modelExactId: 'MODEL_PLACEHOLDER_M9999',
        inputTokens: 8000,
        cacheReadTokens: 60000,
        outputTokens: 900,
        isPriced: true,
        costUSD: 0.25,
        date: '2026-12-20',
        timestampMs: nowMs - 900 * 1000
      }
    };
    storage.writeSqliteLedgerAllSync(poolLedger, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls: poolCalls
    });
    const pdb = new DatabaseSync(poolSql);
    try {
      pdb.prepare('UPDATE calls SET cache_saved_usd = 0 WHERE call_key = ?').run('p1');
      pdb
        .prepare('UPDATE calls SET model_exact_id = NULL WHERE call_key = ?')
        .run('p2_no_model_exact');
    } finally {
      pdb.close();
    }
    const poolAccts = [
      {
        email: 'pool@example.com',
        accountScopeKey: scopeA,
        quotaSnapshot: {
          pools: [
            {
              poolKey: 'claude',
              buckets: [
                { windowKey: '5h', resetAtMs: nowMs + 2 * 3600 * 1000 },
                { windowKey: 'weekly', resetAtMs: nowMs + 4 * 86400 * 1000 }
              ]
            },
            {
              poolKey: 'shared_gemini_main',
              buckets: [
                { windowKey: '5h', resetAtMs: nowMs + 2 * 3600 * 1000 },
                { windowKey: 'weekly', resetAtMs: nowMs + 4 * 86400 * 1000 }
              ]
            }
          ]
        }
      }
    ];
    collector.clearIncrementalReadCachesForTest();
    const refPool = collector.computeAccountApiUsageSummary(poolAccts, {
      agDir: poolDir,
      nowMs,
      tzOffsetMinutes: 0,
      calls: Object.values(poolCalls)
    });
    const fastPool = collector.computeAccountApiUsageSummary(poolAccts, {
      agDir: poolDir,
      nowMs,
      tzOffsetMinutes: 0
    });
    assert.deepStrictEqual(fastPool, refPool);

    const acctDir = path.join(tmp, 'acct-ext');
    fs.mkdirSync(acctDir, { recursive: true });
    const mgr = accounts.createAccountsManager({ stateDir: acctDir, pluginSettingsDir: acctDir });
    mgr.addAccountWithCredential({
      email: 'ext@example.com',
      name: 'Ext',
      accessToken: 'a',
      refreshToken: 'r'
    });
    const legacyFile = path.join(acctDir, 'accounts_v1.json');
    const origObj = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
    const s = mgr.loadStore();
    fs.writeFileSync(legacyFile, '{"tampered":true}', 'utf8');
    mgr.saveStore(s);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(legacyFile, 'utf8')), origObj);
  } finally {
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 1 closure: pricingSig-gated cache_saved_usd backfill, partial index, and auto idle WAL TRUNCATE to 0 B', async () => {
  const tmp = makeTmp('ag-perf-w1-close-');
  try {
    const ledgerJson = path.join(tmp, 'pricing_ledger_v1.json');
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJson);
    const scopeA = accounts.buildAccountScopeKey('wal@example.com');
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const calls = {
      c1: {
        callId: 'c1',
        cascadeId: 'cs1',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        modelExactId: 'claude-opus-5-5',
        inputTokens: 10000,
        cacheReadTokens: 200000,
        outputTokens: 1000,
        isPriced: true,
        costUSD: 0.65,
        date: '2026-12-20',
        timestampMs: nowMs - 1800 * 1000
      }
    };
    storage.writeSqliteLedgerAllSync(ledgerJson, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls
    });

    const db = new DatabaseSync(sqlitePath);
    try {
      db.prepare('UPDATE calls SET cache_saved_usd = NULL WHERE call_key = ?').run('c1');
      db.prepare("DELETE FROM ledger_meta WHERE key = 'calls_cache_saved_pricing_sig'").run();
      db.prepare("DELETE FROM ledger_meta WHERE key = 'calls_cache_saved_backfilled'").run();
    } finally {
      db.close();
    }

    const bf = storage.backfillCallsCacheSavedUsdSync(ledgerJson);
    assert.equal(bf.ok, true);
    assert.equal(bf.complete, true);
    assert.ok(bf.savedUpdated >= 1, 'legacy NULL cache_saved_usd must be backfilled');

    const dbChk = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const row = dbChk.prepare('SELECT cache_saved_usd FROM calls WHERE call_key = ?').get('c1');
      assert.ok(row.cache_saved_usd > 0, 'backfilled cache_saved_usd must be positive');
      const sigRow = dbChk
        .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_pricing_sig'")
        .get();
      assert.equal(sigRow.value, String(core.getPricingCatalogVersion()));
      const plan = dbChk
        .prepare(
          'EXPLAIN QUERY PLAN SELECT call_key FROM calls WHERE timestamp >= 0 AND cache_read_tokens > 0 AND (cache_saved_usd IS NULL OR cache_saved_usd <= 0)'
        )
        .all()
        .map((r) => r.detail)
        .join(' ');
      assert.match(plan, /idx_calls_missing_cache_saved/);
    } finally {
      dbChk.close();
    }

    const prevVer = core.getPricingCatalogVersion();
    core.setCustomPricingCatalog({ 'claude-opus-5-5': [{ inputPerM: 30, outputPerM: 60 }] });
    try {
      const bf2 = storage.backfillCallsCacheSavedUsdSync(ledgerJson);
      assert.equal(bf2.ok, true);
      const dbChk2 = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const sigRow2 = dbChk2
          .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_pricing_sig'")
          .get();
        assert.notEqual(sigRow2.value, prevVer);
        assert.equal(sigRow2.value, String(core.getPricingCatalogVersion()));
      } finally {
        dbChk2.close();
      }
    } finally {
      core.setCustomPricingCatalog({});
    }

    const accts = [
      {
        email: 'wal@example.com',
        accountScopeKey: scopeA,
        quotaSnapshot: {
          pools: [
            {
              poolKey: 'claude',
              buckets: [
                { windowKey: '5h', resetAtMs: nowMs + 2 * 3600 * 1000 },
                { windowKey: 'weekly', resetAtMs: nowMs + 4 * 86400 * 1000 }
              ]
            }
          ]
        }
      }
    ];
    storage.backfillCallsCacheSavedUsdSync(ledgerJson);
    collector.clearIncrementalReadCachesForTest();
    const refSum = collector.computeAccountApiUsageSummary(accts, {
      agDir: tmp,
      nowMs,
      tzOffsetMinutes: 0,
      calls: Object.values(calls)
    });
    const fastSum = collector.computeAccountApiUsageSummary(accts, {
      agDir: tmp,
      nowMs,
      tzOffsetMinutes: 0
    });
    assert.deepStrictEqual(fastSum, refSum);

    const dbV12 = new DatabaseSync(sqlitePath);
    try {
      dbV12.prepare("DELETE FROM ledger_meta WHERE key = 'rollup_cost_breakdown_ready'").run();
      dbV12.prepare("DELETE FROM ledger_meta WHERE key = 'rollup_pricing_sig'").run();
    } finally {
      dbV12.close();
    }
    const upgV12 = storage.upgradeSqliteLedgerSchemaV2Sync(ledgerJson);
    assert.equal(upgV12.ok, true);
    assert.equal(upgV12.rebuiltRollupBreakdown, true);
    const probeAfterUpg = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
      probeOnly: true,
      pricingSig: String(core.getPricingCatalogVersion())
    });
    assert.equal(
      probeAfterUpg.twoTierReady,
      true,
      'existing v1.2.x DB must auto-enable twoTierReady on upgrade'
    );

    const walDbPath = path.join(tmp, 'wal_big.sqlite');
    const wdb = new DatabaseSync(walDbPath);
    try {
      wdb.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
      wdb.exec('CREATE TABLE blob (id INTEGER PRIMARY KEY, data TEXT);');
      const chunk = 'X'.repeat(65536);
      const ins = wdb.prepare('INSERT INTO blob (data) VALUES (?)');
      wdb.exec('BEGIN IMMEDIATE');
      for (let i = 0; i < 420; i += 1) ins.run(chunk);
      wdb.exec('COMMIT');
      const walBytesBefore = fs.statSync(`${walDbPath}-wal`).size;
      assert.ok(
        walBytesBefore >= storage.WAL_TRUNCATE_CHECKPOINT_BYTES,
        `expected WAL >= 24 MB, got ${walBytesBefore}`
      );
      const sched = storage.scheduleIdleSqliteWalCheckpoint(walDbPath, { idleWalDebounceMs: 60 });
      assert.equal(sched.scheduled, true);
      await new Promise((r) => setTimeout(r, 300));
      const walBytesAfter = fs.existsSync(`${walDbPath}-wal`)
        ? fs.statSync(`${walDbPath}-wal`).size
        : 0;
      assert.equal(walBytesAfter, 0, `expected WAL auto-truncated to 0 B, got ${walBytesAfter}`);
    } finally {
      wdb.close();
    }

    const directRes = storage.checkpointSqliteWalIfIdleSync(walDbPath, { force: true });
    assert.equal(fs.existsSync(`${walDbPath}.sqlite`), false);
    assert.equal(directRes.ok, true);
  } finally {
    storage.cancelIdleSqliteWalCheckpoints();
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 2 closure: 0 plugin IPC on native Settings modal open and TTL-gated popover refresh', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'main.js'), 'utf8');
  const modalIdx = mainSrc.indexOf('onHostModalVisibilityChange: (isOpen) => {');
  assert.ok(modalIdx >= 0);
  const modalBlock = mainSrc.slice(modalIdx, modalIdx + 1200);
  assert.doesNotMatch(modalBlock, /refreshHostAccentFromConfigBridge/);

  const menuIdx = mainSrc.indexOf('onMenuOpen: () => {');
  assert.ok(menuIdx >= 0);
  const menuBlock = mainSrc.slice(menuIdx, menuIdx + 700);
  assert.match(menuBlock, /settingsPageFetchedAt\.hostAccent/);
  assert.match(menuBlock, /15000/);
});

test('Wave 3 closure: async retention/lifecycle/batch paths, coalesced hot JSON writes with quit flush, and async CredMan dedup', async () => {
  const tmp = makeTmp('ag-perf-w3-close-');
  try {
    const batchMod = require(path.join(ROOT_DIR, 'lib', 'meter-session-batch'));
    const fSrc = path.join(tmp, 'r_src.txt');
    const fDst = path.join(tmp, 'r_dst.txt');
    fs.writeFileSync(fSrc, 'hello', 'utf8');
    let attempts = 0;
    const mockSyncOnlyFs = {
      renameSync(a, b) {
        attempts += 1;
        if (attempts < 2) {
          const err = new Error('busy');
          err.code = 'EBUSY';
          throw err;
        }
        fs.renameSync(a, b);
      }
    };
    await batchMod.renameWithRetryAsync(mockSyncOnlyFs, fSrc, fDst, 3);
    assert.equal(attempts, 2);
    assert.equal(fs.readFileSync(fDst, 'utf8'), 'hello');

    const agDir = path.join(tmp, 'ag-ret');
    fs.mkdirSync(agDir, { recursive: true });
    const lJson = path.join(agDir, 'pricing_ledger_v1.json');
    storage.writeSqliteLedgerAllSync(lJson, {
      version: '1.0.0',
      updatedAt: new Date().toISOString(),
      calls: {}
    });
    const staleTmp = path.join(agDir, '.stale.123.tmp');
    fs.writeFileSync(staleTmp, 'tmpdata', 'utf8');
    const oldTime = new Date(Date.now() - 2 * 3600 * 1000);
    fs.utimesSync(staleTmp, oldTime, oldTime);
    const unconf = await retention.executeRetentionCleanupAsync(
      { subcategories: ['rebuildableCaches'] },
      { agDirs: [agDir], stateDir: tmp }
    );
    assert.equal(unconf.ok, false);
    assert.equal(unconf.code, 'CONFIRMATION_REQUIRED');
    const statsSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'lib', 'meter-session-storage-stats.js'),
      'utf8'
    );
    assert.match(statsSrc, /await previewRetentionCleanupAsync\(/);
    assert.match(statsSrc, /await executeRetentionCleanupAsync\(/);
    assert.doesNotMatch(
      statsSrc.slice(
        statsSrc.indexOf('committedManifestPayload'),
        statsSrc.indexOf('invalidateVaultBytesCache(vaultRoot)')
      ),
      /fs\.writeFileSync\(|fs\.renameSync\(|fs\.readdirSync\(/
    );

    const dcDir = path.join(tmp, 'dc');
    fs.mkdirSync(dcDir, { recursive: true });
    const dcRes = collector.syncDailyUsageCompareState(
      {
        state: {
          schemaVersion: 1,
          accounts: {
            acct_a: { days: { '2026-12-20': { quota: {} } } }
          }
        }
      },
      { stateDir: dcDir, coalesce: true, coalesceMs: 5000 }
    );
    assert.equal(dcRes.ok, true);
    assert.equal(dcRes.coalesced, true);
    collector.syncDailyUsageCompareState(
      {
        state: {
          schemaVersion: 1,
          accounts: {
            acct_b: { days: { '2026-12-20': { quota: {} } } }
          }
        }
      },
      { stateDir: dcDir, coalesce: true, coalesceMs: 5000 }
    );
    const dcPath = path.join(dcDir, collector.DAILY_USAGE_COMPARE_FILE);
    assert.equal(fs.existsSync(dcPath), false);

    const tqMod = require(path.join(ROOT_DIR, 'lib', 'meter-task-quota'));
    const tqPath = path.join(dcDir, tqMod.TASK_QUOTA_HISTORY_FILE);
    const tqGuard = tqMod.createTaskQuotaHistoryPersistenceGuard();
    const tqRes = tqGuard.persistIfChanged(
      tqPath,
      {
        schemaVersion: 1,
        totalEntries: 1,
        sessions: [{ sessionId: 's1', entries: [{ taskId: 't1', tokens: 100 }] }]
      },
      { coalesce: true, coalesceMs: 5000 }
    );
    assert.equal(tqRes.ok, true);
    assert.equal(tqRes.coalesced, true);
    assert.equal(fs.existsSync(tqPath), false);

    const decorMod = require(path.join(ROOT_DIR, 'lib', 'meter-sidebar-decorations'));
    const decorPath = path.join(dcDir, decorMod.SIDEBAR_DECORATIONS_FILENAME);
    const decorRes = decorMod.writeSidebarDecorationsStoreSync(
      {
        version: 1,
        updatedAt: Date.now(),
        clearedAt: 0,
        scopes: {
          s1: {
            updatedAt: Date.now(),
            entries: {
              '11111111-1111-1111-1111-111111111111': {
                cascadeId: '11111111-1111-1111-1111-111111111111',
                observedAt: Date.now(),
                updatedAt: Date.now(),
                spec: { kind: 'pill', text: 'OK' }
              }
            },
            tombstones: {}
          }
        }
      },
      { filePath: decorPath, coalesce: true, coalesceMs: 5000 }
    );
    assert.equal(decorRes.ok, true);
    assert.equal(decorRes.coalesced, true);
    assert.equal(fs.existsSync(decorPath), false);

    storage.flushAllPendingHotWritesSync();
    for (const fp of [dcPath, tqPath, decorPath]) {
      assert.equal(fs.existsSync(fp), true, `expected flushed file ${fp}`);
      const raw = fs.readFileSync(fp, 'utf8').trim();
      assert.equal(raw.includes('\n'), false, `expected compact indent:0 JSON for ${fp}`);
    }
    const dcFlushed = JSON.parse(fs.readFileSync(dcPath, 'utf8'));
    assert.ok(
      dcFlushed.accounts.acct_a && dcFlushed.accounts.acct_b,
      'consecutive coalesced writes must preserve both acct_a and acct_b'
    );

    decorMod.writeSidebarDecorationsStoreSync(
      {
        version: 1,
        updatedAt: Date.now(),
        clearedAt: 0,
        scopes: {
          s1: {
            updatedAt: Date.now(),
            entries: {
              '22222222-2222-2222-2222-222222222222': {
                cascadeId: '22222222-2222-2222-2222-222222222222',
                observedAt: Date.now(),
                updatedAt: Date.now(),
                spec: { kind: 'pill', text: 'X' }
              }
            },
            tombstones: {}
          }
        }
      },
      { filePath: decorPath, coalesce: true, coalesceMs: 40 }
    );
    decorMod.writeSidebarDecorationsStoreSync(
      { version: 1, updatedAt: Date.now(), clearedAt: 0, scopes: {} },
      { filePath: decorPath, removeFileWhenEmpty: true, forceRemoveFile: true }
    );
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(fs.existsSync(decorPath), false, 'stale coalesced write must not resurrect file');

    const { EventEmitter } = require('node:events');
    let spawnCount = 0;
    const mockSpawn = () => {
      spawnCount += 1;
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { write() {}, end() {} };
      child.stdout.setEncoding = () => {};
      child.stderr.setEncoding = () => {};
      child.kill = () => {};
      setTimeout(() => {
        child.stdout.emit('data', JSON.stringify({ id_token_email: 'async@example.com' }));
        child.emit('close', 0);
      }, 25);
      return child;
    };
    const credStore = accounts.createDefaultSystemCredentialStore({
      platform: 'win32',
      spawn: mockSpawn
    });
    const [cr1, cr2] = await Promise.all([
      credStore.readWindowsSystemCredentialAsync('antigravity'),
      credStore.readWindowsSystemCredentialAsync('antigravity')
    ]);
    assert.equal(spawnCount, 1, 'concurrent async CredMan reads must dedup to 1 spawn');
    assert.equal(cr1.id_token_email, 'async@example.com');
    assert.deepStrictEqual(cr1, cr2);
    assert.equal(typeof accounts.readClientVersionFromLanguageServerArgsAsync, 'function');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Wave 4 closure: rootAttrBus multi-subscriber consolidation and O(1) pinned count via summariesDerivedIndexCache', () => {
  const sbrSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'sidebar-recent.js'),
    'utf8'
  );
  const saSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'sidebar-account.js'),
    'utf8'
  );
  const hsSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'host-settings.js'), 'utf8');
  const spSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'status-pill.js'), 'utf8');
  const csuSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'context-settings-ui.js'),
    'utf8'
  );

  assert.match(sbrSrc, /\(\) => \[doc\.documentElement, doc\.body\]/);
  assert.match(sbrSrc, /'data-agy-theme'/);
  assert.match(sbrSrc, /getOrBuildSummariesDerivedIndex\(summaries\)/);
  assert.match(saSrc, /sharedBus\.rootAttrBus\.subscribe/);
  assert.match(hsSrc, /sharedBus\.rootAttrBus\.subscribe/);
  assert.match(spSrc, /sharedBus\.rootAttrBus\.subscribe/);
  assert.match(csuSrc, /sharedBusForTheme\.rootAttrBus\.subscribe/);
  assert.match(sbrSrc, /busVersion:\s*SHARED_DOM_BUS_VERSION/);
  assert.match(
    hsSrc,
    /function focusAndScrollTarget\(opts = \{\}\) \{\s*const pageName = opts\.page \|\| activeCustomPage \|\| 'settings';\s*if \(activeContentPane\) ensureCustomPageMounted\(pageName, activeContentPane\);/
  );
});

test('Audit hardening: pricingSig invalidates schemaInitMemoByPath, sidecar/live-host exit flush hooks, and scan_cache retention', async () => {
  const tmp = makeTmp('ag-perf-audit-hardening-');
  try {
    const ledgerJson = path.join(tmp, 'pricing_ledger_v1.json');
    const scopeA = accounts.buildAccountScopeKey('memo-pricing@example.com');
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
    const seedRes = storage.writeSqliteLedgerAllSync(ledgerJson, {
      version: '1.0.0',
      updatedAt: new Date(nowMs).toISOString(),
      calls: {
        c1: {
          callId: 'c1',
          cascadeId: 'cs-memo',
          source: 'desktop',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'verified_session_window',
          model: 'claude-opus-5-5',
          modelExactId: 'claude-opus-5-5',
          inputTokens: 10000,
          cacheReadTokens: 100000,
          outputTokens: 1000,
          isPriced: true,
          costUSD: 0.45,
          date: '2026-12-20',
          timestampMs: nowMs - 1800 * 1000
        }
      }
    });
    assert.equal(seedRes.ok, true);

    const warmUpsert = storage.upsertSqliteLedgerCallsSync(ledgerJson, [
      {
        callKey: 'c2',
        callId: 'c2',
        cascadeId: 'cs-memo',
        source: 'desktop',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'verified_session_window',
        model: 'claude-opus-5-5',
        modelExactId: 'claude-opus-5-5',
        inputTokens: 5000,
        cacheReadTokens: 20000,
        outputTokens: 500,
        isPriced: true,
        costUSD: 0.15,
        date: '2026-12-20',
        timestampMs: nowMs - 900 * 1000
      }
    ]);
    assert.equal(warmUpsert.ok, true);

    const beforeSig = String(core.getPricingCatalogVersion());
    const probeBefore = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
      probeOnly: true,
      pricingSig: beforeSig
    });
    assert.equal(probeBefore.twoTierReady, true);

    core.setCustomPricingCatalog({ 'claude-opus-5-5': [{ inputPerM: 25, outputPerM: 50 }] });
    try {
      const updatedSig = String(core.getPricingCatalogVersion());
      assert.notEqual(updatedSig, beforeSig);
      const probeStale = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
        probeOnly: true,
        pricingSig: updatedSig
      });
      assert.equal(probeStale.twoTierReady, false);

      const postChangeUpsert = storage.upsertSqliteLedgerCallsSync(ledgerJson, [
        {
          callKey: 'c3',
          callId: 'c3',
          cascadeId: 'cs-memo',
          source: 'desktop',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'verified_session_window',
          model: 'claude-opus-5-5',
          modelExactId: 'claude-opus-5-5',
          inputTokens: 6000,
          cacheReadTokens: 30000,
          outputTokens: 600,
          isPriced: true,
          costUSD: 0.2,
          date: '2026-12-20',
          timestampMs: nowMs - 300 * 1000
        }
      ]);
      assert.equal(postChangeUpsert.ok, true);

      const probeRecovered = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
        probeOnly: true,
        pricingSig: updatedSig
      });
      assert.equal(
        probeRecovered.twoTierReady,
        true,
        'regular upsert after pricing catalog change must penetrate schemaInitMemoByPath and restore twoTierReady'
      );
    } finally {
      core.setCustomPricingCatalog({});
    }

    const storageSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'meter-storage.js'), 'utf8');
    const sidecarMainSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'sidecars', 'panel', 'main.mjs'),
      'utf8'
    );
    const mcpEntrySrc = fs.readFileSync(
      path.join(ROOT_DIR, 'sidecars', 'panel', 'mcp-entry.mjs'),
      'utf8'
    );
    const liveHostSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'live-host.js'), 'utf8');
    assert.match(storageSrc, /process\.once\('exit',\s*\(\)\s*=>/);
    assert.match(sidecarMainSrc, /storageMod\.flushAllPendingHotWritesSync\?\.\(\)/);
    assert.match(
      sidecarMainSrc,
      /storageMod\.flushIdleSqliteWalCheckpointsSync\?\.\(\{ busyTimeoutMs: 200 \}\)/
    );
    assert.match(mcpEntrySrc, /storageMod\.flushAllPendingHotWritesSync\?\.\(\)/);
    assert.match(
      mcpEntrySrc,
      /storageMod\.flushIdleSqliteWalCheckpointsSync\?\.\(\{ busyTimeoutMs: 200 \}\)/
    );
    assert.match(liveHostSrc, /storageMod\.flushAllPendingHotWritesSync\?\.\(\)/);
    assert.match(
      liveHostSrc,
      /storageMod\.flushIdleSqliteWalCheckpointsSync\?\.\(\{ busyTimeoutMs: 200 \}\)/
    );
    assert.match(
      liveHostSrc,
      /syncDailyUsageCompareState\([\s\S]{0,200}\{\s*coalesce:\s*true\s*\}/
    );

    const flushDir = path.join(tmp, 'exit-flush');
    fs.mkdirSync(flushDir, { recursive: true });
    collector.syncDailyUsageCompareState(
      {
        state: {
          schemaVersion: 1,
          accounts: {
            exit_acct: { days: { '2026-12-20': { quota: {} } } }
          }
        }
      },
      { stateDir: flushDir, coalesce: true, coalesceMs: 10000 }
    );
    const exitComparePath = path.join(flushDir, collector.DAILY_USAGE_COMPARE_FILE);
    assert.equal(fs.existsSync(exitComparePath), false);
    const mcpEntryMod = await import(
      require('node:url').pathToFileURL(path.join(ROOT_DIR, 'sidecars', 'panel', 'mcp-entry.mjs'))
        .href
    );
    let exitedCode = null;
    const lifecycle = mcpEntryMod.bindMcpEntryLifecycle({
      proc: { once() {}, off() {} },
      input: { on() {}, off() {} },
      output: { on() {}, off() {} },
      transport: { destroy() {} },
      exit: (code) => {
        exitedCode = code;
      }
    });
    lifecycle.finishExit();
    assert.equal(exitedCode, 0);
    assert.equal(fs.existsSync(exitComparePath), true);
    const exitData = JSON.parse(fs.readFileSync(exitComparePath, 'utf8'));
    assert.equal(Object.hasOwn(exitData.accounts, 'exit_acct'), true);

    const retDir = path.join(tmp, 'ret-scan');
    fs.mkdirSync(retDir, { recursive: true });
    const legacyTr = path.join(retDir, 'transcript_scan_cache_v1.json');
    const legacySp = path.join(retDir, 'db_speed_meta_cache_v1.json');
    fs.writeFileSync(
      legacyTr,
      JSON.stringify({ version: 2, files: { a: { size: 1, mtimeMs: 1, ino: 1, records: [] } } }),
      'utf8'
    );
    fs.writeFileSync(
      legacySp,
      JSON.stringify({ version: 1, files: { b: { sig: 's', steps: {} } } }),
      'utf8'
    );
    const migTr = storage.migrateLegacyScanCacheJsonSync(retDir, legacyTr, 'transcript', 2, {
      removeLegacy: false
    });
    assert.equal(migTr.ok, true);
    assert.equal(fs.existsSync(storage.getScanCacheSqlitePath(retDir)), true);

    const preview = await retention.previewRetentionCleanupAsync(
      { subcategories: ['rebuildableCaches'] },
      { agDirs: [retDir], stateDir: tmp }
    );
    assert.equal(preview.ok, true);
    const candidateNames = (preview.affectedArtifacts || []).map((it) => it.name);
    assert.equal(candidateNames.includes('transcript_scan_cache_v1.json'), true);
    assert.equal(candidateNames.includes('db_speed_meta_cache_v1.json'), true);
    assert.equal(candidateNames.includes('scan_cache_v1.sqlite'), false);

    const execRes = await retention.executeRetentionCleanupAsync(
      {
        subcategories: ['rebuildableCaches'],
        confirmed: true,
        confirmToken: preview.confirmToken,
        expectedFingerprint: preview.fingerprint || preview.impactFingerprint
      },
      { agDirs: [retDir], stateDir: tmp }
    );
    assert.equal(execRes.ok, true);
    assert.equal(fs.existsSync(legacyTr), false);
    assert.equal(fs.existsSync(legacySp), false);
    const scanSqlPath = storage.getScanCacheSqlitePath(retDir);
    assert.equal(fs.existsSync(scanSqlPath), true);
    const scanWalBytes = fs.existsSync(`${scanSqlPath}-wal`)
      ? fs.statSync(`${scanSqlPath}-wal`).size
      : 0;
    assert.equal(scanWalBytes, 0);
  } finally {
    storage.cancelIdleSqliteWalCheckpoints();
    collector.clearIncrementalReadCachesForTest();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
