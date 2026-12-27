'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const storageGuard = require('../lib/storage-guard');
const safeDeleteGuard = require('../lib/safe-delete-guard');
const storageRetention = require('../lib/storage-retention');
const meterStorage = require('../lib/meter-storage');
const accountsMod = require('../lib/meter-accounts');
const collector = require('../lib/meter-collector');
const ledgerExport = require('../lib/meter-ledger-export');
const quotaLedger = require('../lib/meter-quota-ledger');
const nativeInstaller = require('../lib/native-plugin-installer');

function makeTempWorkspace(prefix = 'acv-hardening-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const agDir = path.join(root, '.gemini', 'antigravity');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return { root, agDir, stateDir, ledgerPath: path.join(agDir, 'pricing_ledger_v1.json') };
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  } catch {}
}

function seedSqliteLedger(ledgerJsonPath, calls = []) {
  const callsMap = {};
  for (const c of calls) {
    const ts = Number(c.timestamp || Date.parse(c.created_at || '2026-03-10T10:00:00Z'));
    const d = new Date(ts);
    const dateKey =
      c.date ||
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    callsMap[String(c.callId)] = {
      ...c,
      timestamp: ts,
      created_at: c.created_at || d.toISOString(),
      date: dateKey
    };
  }
  const writeRes = meterStorage.writeSqliteLedgerAllSync(ledgerJsonPath, {
    version: 1,
    updatedAt: new Date().toISOString(),
    calls: callsMap
  });
  assert.equal(writeRes.ok, true, `Failed to seed SQLite ledger: ${JSON.stringify(writeRes)}`);
  return meterStorage.getPricingLedgerSqlitePath(ledgerJsonPath);
}

test('Domain A: accountSessions coalescing (198 fragments -> <=3), 2000 cap, accountHistoryBounds & irreversible accountTopology', () => {
  const baseTs = Date.UTC(2026, 2, 1, 8, 0, 0);
  const scopeA = accountsMod.buildAccountScopeKey('alpha@example.com');
  const scopeB = accountsMod.buildAccountScopeKey('beta@example.com');

  const fragments = [];
  for (let i = 0; i < 198; i += 1) {
    const startAtMs = baseTs + i * 10 * 60 * 1000;
    const endAtMs = startAtMs + 5 * 60 * 1000;
    fragments.push({
      email: 'alpha@example.com',
      accountScopeKey: scopeA,
      source: 'desktop',
      startAtMs,
      lastVerifiedAtMs: endAtMs,
      endAtMs
    });
  }
  const compacted = accountsMod.compactAccountSessionsForStorage(fragments, { maxSessions: 2000 });
  assert.ok(
    compacted.length >= 1 && compacted.length <= 3,
    `Expected 198 contiguous fragments to coalesce into <=3 intervals, got ${compacted.length}`
  );
  assert.equal(compacted[0].startAtMs, baseTs);
  assert.equal(
    compacted[compacted.length - 1].endAtMs,
    baseTs + 197 * 10 * 60 * 1000 + 5 * 60 * 1000
  );

  // Verify hard 2000-entry retention cap when intervals are far apart (>12h gap)
  const sparse = [];
  for (let i = 0; i < 2350; i += 1) {
    const startAtMs = baseTs + i * 24 * 60 * 60 * 1000;
    const isA = i % 2 === 0;
    sparse.push({
      email: isA ? 'alpha@example.com' : 'beta@example.com',
      accountScopeKey: isA ? scopeA : scopeB,
      source: 'desktop',
      startAtMs,
      lastVerifiedAtMs: startAtMs + 60 * 1000,
      endAtMs: startAtMs + 60 * 1000
    });
  }
  const capped = accountsMod.compactAccountSessionsForStorage(sparse, { maxSessions: 2000 });
  assert.equal(
    capped.length,
    2000,
    'Compacted accountSessions must enforce the 2000 entry hard cap'
  );

  // Verify permanent accountHistoryBounds & irreversible accountTopology
  const store = {
    accounts: {
      'alpha@example.com': { email: 'alpha@example.com', accountScopeKey: scopeA, addedAt: baseTs },
      'beta@example.com': {
        email: 'beta@example.com',
        accountScopeKey: scopeB,
        addedAt: baseTs + 5000
      }
    },
    accountSessions: [
      {
        email: 'alpha@example.com',
        accountScopeKey: scopeA,
        source: 'desktop',
        startAtMs: baseTs - 86400000,
        lastVerifiedAtMs: baseTs,
        endAtMs: baseTs
      }
    ]
  };
  accountsMod.updateAccountHistoryBoundsAndTopology(store);
  assert.equal(store.accountTopology.everHadMultipleAccounts, true);
  assert.ok(store.accountTopology.distinctRealEmails.length >= 2);
  assert.equal(store.accountHistoryBounds[scopeA].earliestVerifiedMs, baseTs - 86400000);

  // Delete the second account and clear sessions — topology MUST stay irreversible and bounds preserved
  delete store.accounts['beta@example.com'];
  store.accountSessions = [];
  accountsMod.updateAccountHistoryBoundsAndTopology(store);
  assert.equal(
    store.accountTopology.everHadMultipleAccounts,
    true,
    'everHadMultipleAccounts must be strictly irreversible even after deleting 2nd account'
  );
  assert.equal(
    store.accountHistoryBounds[scopeA].earliestVerifiedMs,
    baseTs - 86400000,
    'accountHistoryBounds must survive session truncation'
  );

  // Single-account claim MUST be blocked because everHadMultipleAccounts is true
  const elig = collector.evaluateSingleAccountClaimEligibility({ store });
  assert.equal(elig.eligible, false);
  assert.ok(
    elig.failedChecks.some((c) => /multi|multiple|topology/i.test(String(c))),
    `Expected multi-account topology check failure, got ${JSON.stringify(elig.failedChecks)}`
  );
});

test('Domain A & E: elv89-v5 Rank>=3 monotonic protection, 5%/50-record mass-downgrade circuit breaker, Strategy A claim & gzip delta rollback', async () => {
  const ws = makeTempWorkspace('acv-domain-ae-');
  try {
    const scopeA = accountsMod.buildAccountScopeKey('solo@example.com');
    const now = Date.UTC(2026, 3, 10, 12, 0, 0);
    const calls = [];

    // 60 high-confidence Rank 3 (session_window_verified) records from older timestamps NOT covered by truncated accountSessions
    for (let i = 0; i < 60; i += 1) {
      calls.push({
        callId: `high-${i}`,
        cascadeId: `cas-high-${i}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: now - 40 * 86400000 + i * 1000,
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        accountAttributionSource: 'host_user_status_window',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 200,
        totalTokens: 1700,
        apiValueUSD: 0.01,
        attributionRepairVersion: 'elv89-v3'
      });
    }

    // 80 lower-confidence Rank 2 records that lose attribution when truncated sessions don't cover them (triggers circuit breaker!)
    for (let i = 0; i < 80; i += 1) {
      calls.push({
        callId: `low-${i}`,
        cascadeId: `cas-low-${i}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: now - 30 * 86400000 + i * 1000,
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'repaired_session_window',
        accountAttributionSource: 'session_window_repair',
        inputTokens: 400,
        cacheReadTokens: 100,
        outputTokens: 50,
        totalTokens: 550,
        apiValueUSD: 0.005,
        attributionRepairVersion: 'elv89-v3'
      });
    }

    // 15 unattributed records eligible for Strategy A single-account claim
    for (let i = 0; i < 15; i += 1) {
      calls.push({
        callId: `unattr-${i}`,
        cascadeId: `cas-unattr-${i}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: now - 20 * 86400000 + i * 1000,
        model: 'gemini-2.5-pro',
        accountScopeKey: null,
        accountAttributionConfidence: 'unattributed',
        unattributedReason: 'outside_verified_window',
        inputTokens: 500,
        cacheReadTokens: 200,
        outputTokens: 100,
        totalTokens: 800,
        apiValueUSD: 0.004
      });
    }

    const sqlitePath = seedSqliteLedger(ws.ledgerPath, calls);

    // Truncated accountSessions covering ONLY today (none of the historical calls)
    const truncatedSessions = [
      {
        email: 'solo@example.com',
        accountScopeKey: scopeA,
        source: 'desktop',
        startAtMs: now - 3600000,
        lastVerifiedAtMs: now + 3600000,
        endAtMs: now + 3600000
      }
    ];

    // Step 1: Repair with 80 low-confidence records losing attribution (>5% & >=50) MUST trip mass-downgrade circuit breaker
    const trippedRes = await collector.repairAndMigrateAccountLedgerAsync({
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      accountSessions: truncatedSessions,
      force: true
    });
    assert.equal(
      trippedRes.ok,
      false,
      `Circuit breaker must reject mass downgrade (>5% and >=50 records): ${JSON.stringify(trippedRes)}`
    );
    assert.equal(trippedRes.code, 'ERR_MASS_DOWNGRADE_CIRCUIT_TRIPPED');
    assert.equal(trippedRes.circuitTripped, true);

    // Verify 0 records were downgraded in SQLite when circuit tripped
    const dbCheck1 = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const stillAttr = dbCheck1
        .prepare('SELECT COUNT(*) AS n FROM calls WHERE account_scope_key = ?')
        .get(scopeA).n;
      assert.equal(stillAttr, 140, 'Circuit breaker trip must abort without mutating SQLite rows');
    } finally {
      dbCheck1.close();
    }

    // Step 2: Explicitly allow mass downgrade — Rank >= 3 (high-0..59) MUST STILL BE PROTECTED (I-1)!
    const repairRes = await collector.repairAndMigrateAccountLedgerAsync({
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      accountSessions: truncatedSessions,
      force: true,
      allowMassDowngrade: true
    });
    assert.equal(
      repairRes.ok,
      true,
      `Repair should succeed with allowMassDowngrade: ${JSON.stringify(repairRes)}`
    );
    assert.ok(
      repairRes.deltaRollbackPath && fs.existsSync(repairRes.deltaRollbackPath),
      'Repair must emit compressed gzip delta rollback log'
    );
    assert.ok(repairRes.deltaRollbackPath.endsWith('.jsonl.gz'));
    // Must NOT have produced bloated full JSON backup by default in SQLite mode
    const filesInAg = fs.readdirSync(ws.agDir);
    assert.equal(
      filesInAg.some((f) => f.includes('.bak-pre-elv89-')),
      false,
      'SQLite repair must not emit legacy full-JSON backup by default'
    );

    const dbCheck2 = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const preservedHigh = dbCheck2
        .prepare(
          "SELECT COUNT(*) AS n FROM calls WHERE call_key LIKE 'high-%' AND account_scope_key = ?"
        )
        .get(scopeA).n;
      assert.equal(
        preservedHigh,
        60,
        'All 60 Rank>=3 (live_active) records MUST survive truncated accountSessions without downgrade (I-1)'
      );
    } finally {
      dbCheck2.close();
    }

    // Step 3: Strategy A pure single-account claim (dry-run -> commit -> gzip delta rollback)
    const soloStore = {
      activeEmail: 'solo@example.com',
      accounts: {
        'solo@example.com': {
          email: 'solo@example.com',
          accountScopeKey: scopeA,
          addedAt: now - 10 * 86400000
        }
      },
      accountSessions: truncatedSessions,
      accountTopology: {
        everHadMultipleAccounts: false,
        distinctRealEmails: ['solo@example.com'],
        switchEventCount: 0,
        deletedScopeKeys: []
      }
    };

    const dryClaim = collector.claimSingleAccountUnattributedHistory({
      store: soloStore,
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      dryRun: true
    });
    assert.equal(dryClaim.ok, true, `Dry-run claim should succeed: ${JSON.stringify(dryClaim)}`);
    assert.equal(dryClaim.dryRun, true);
    assert.ok(
      dryClaim.totalClaimableCount >= 15,
      `Expected at least 15 eligible unattributed calls, got ${dryClaim.totalClaimableCount}`
    );

    const commitClaim = collector.claimSingleAccountUnattributedHistory({
      store: soloStore,
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      dryRun: false
    });
    assert.equal(commitClaim.ok, true);
    assert.equal(commitClaim.totalClaimableCount, dryClaim.totalClaimableCount);
    assert.ok(commitClaim.deltaRollbackPath && fs.existsSync(commitClaim.deltaRollbackPath));

    const dbCheck3 = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const inferredRows = dbCheck3
        .prepare(
          "SELECT COUNT(*) AS n FROM calls WHERE account_scope_key = ? AND payload LIKE '%single_account_inferred%'"
        )
        .get(scopeA).n;
      assert.equal(
        inferredRows,
        commitClaim.totalClaimableCount,
        'Committed Strategy A claim must label claimed rows with single_account_inferred'
      );
    } finally {
      dbCheck3.close();
    }

    // Rollback via gzip delta log — verify 100% lossless restoration to unattributed
    const rb = collector.rollbackLedgerRepairDelta(commitClaim.deltaRollbackPath, {
      ledgerPath: ws.ledgerPath
    });
    assert.equal(rb.ok, true, `Delta rollback failed: ${JSON.stringify(rb)}`);
    assert.equal(rb.restoredCount, commitClaim.totalClaimableCount);

    const dbCheck4 = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const inferredAfterRb = dbCheck4
        .prepare("SELECT COUNT(*) AS n FROM calls WHERE payload LIKE '%single_account_inferred%'")
        .get().n;
      assert.equal(
        inferredAfterRb,
        0,
        'After rollback, 0 rows should remain single_account_inferred'
      );
      const unattrAfterRb = dbCheck4
        .prepare(
          "SELECT COUNT(*) AS n FROM calls WHERE call_key LIKE 'unattr-%' AND (account_scope_key IS NULL OR account_scope_key = '')"
        )
        .get().n;
      assert.equal(
        unattrAfterRb,
        15,
        'All 15 originally unattributed rows must be restored to unattributed'
      );
    } finally {
      dbCheck4.close();
    }

    // Verify provisional timestamp recovery from authoritative transcript.jsonl first line
    const logsDir = path.join(ws.agDir, 'brain', 'cas-prov-1', '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const expectedMs = Date.UTC(2026, 1, 15, 9, 30, 0);
    fs.writeFileSync(
      path.join(logsDir, 'transcript.jsonl'),
      `${JSON.stringify({ timestamp: new Date(expectedMs).toISOString(), role: 'user', text: 'hi' })}\n`,
      'utf8'
    );
    const recoveredTs = collector.resolveAuthoritativeTimestampForCascade('cas-prov-1', {
      agDir: ws.agDir
    });
    assert.equal(
      recoveredTs,
      expectedMs,
      `Expected authoritative recovered timestamp ${expectedMs}, got ${recoveredTs}`
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Domain B & D: SQLite v2 response_id dedup folding, unique index, token conservation, daily_account_rollup parity & perf, archive_v2 monotonic guard, and I-3 audit', () => {
  const ws = makeTempWorkspace('acv-domain-bd-');
  try {
    const scopeA = accountsMod.buildAccountScopeKey('perf@example.com');
    const baseTs = Date.UTC(2026, 2, 1, 10, 0, 0);

    // Seed initial clean ledger to initialize full real schema, then simulate Schema v1 with 50 duplicate (source, response_id) groups
    const bulkCalls = [];
    for (let i = 0; i < 4000; i += 1) {
      const dayOffset = i % 20;
      bulkCalls.push({
        callId: `bulk-${i}`,
        cascadeId: `cas-bulk-${i % 100}`,
        stepIndex: i,
        source: i % 5 === 0 ? 'cli' : 'desktop',
        responseId: `resp-bulk-${i}`,
        timestamp: baseTs + dayOffset * 86400000 + (i % 3600) * 1000,
        model: 'gemini-2.5-pro',
        accountScopeKey: i % 10 === 0 ? null : scopeA,
        accountAttributionConfidence: i % 10 === 0 ? 'unattributed' : 'live_confirmed_account',
        inputTokens: 200,
        cacheReadTokens: 300,
        outputTokens: 100,
        totalTokens: 600,
        apiValueUSD: 0.003
      });
    }
    const sqlitePath = seedSqliteLedger(ws.ledgerPath, bulkCalls);

    // Downgrade to schema_version='1', drop unique index, and inject 50 duplicate (source, response_id) pairs (100 rows)
    const dbPrep = new DatabaseSync(sqlitePath);
    try {
      dbPrep.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
      dbPrep.exec("DELETE FROM ledger_meta WHERE key IN ('v2_dedup_applied', 'rollup_ready');");
      dbPrep.exec(
        "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1');"
      );
      const ins = dbPrep.prepare(`
        INSERT OR REPLACE INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      dbPrep.exec('BEGIN IMMEDIATE');
      for (let g = 0; g < 50; g += 1) {
        const respId = `resp-dup-${String(g).padStart(3, '0')}`;
        const ts = baseTs + g * 60000;
        const iso = new Date(ts).toISOString();
        const rawA = {
          callId: `dup-a-${g}`,
          cascadeId: `cas-a-${g}`,
          stepIndex: 1,
          source: 'desktop',
          responseId: respId,
          timestamp: ts,
          created_at: iso,
          date: '2026-03-01',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'live_confirmed_account',
          accountAttributionSource: 'live_active',
          inputTokens: 1000,
          cacheReadTokens: 2000,
          outputTokens: 500,
          totalTokens: 3500,
          apiValueUSD: 0.02
        };
        const rawB = {
          callId: `dup-b-${g}`,
          cascadeId: `cas-b-${g}`,
          stepIndex: 1,
          source: 'desktop',
          responseId: respId,
          timestamp: ts + 500,
          created_at: iso,
          date: '2026-03-01',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'inferred',
          inputTokens: 1000,
          cacheReadTokens: 2000,
          outputTokens: 500,
          totalTokens: 3500,
          apiValueUSD: 0.02
        };
        ins.run(
          `dup-a-${g}`,
          null,
          `cas-a-${g}`,
          1,
          'desktop',
          scopeA,
          '2026-03-01',
          ts,
          'gemini-2.5-pro',
          JSON.stringify(rawA)
        );
        ins.run(
          `dup-b-${g}`,
          null,
          `cas-b-${g}`,
          1,
          'desktop',
          scopeA,
          '2026-03-01',
          ts + 500,
          'gemini-2.5-pro',
          JSON.stringify(rawB)
        );
      }
      dbPrep.exec('COMMIT');
    } finally {
      dbPrep.close();
    }

    // Upgrade schema v1 -> v2 (must backfill response_id from payload AND fold all 50 duplicate pairs)
    const upgRes = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ws.ledgerPath);
    assert.equal(upgRes.ok, true, `Schema v2 upgrade failed: ${JSON.stringify(upgRes)}`);
    assert.equal(
      upgRes.deduplicatedGroups,
      50,
      'Must fold exactly 50 duplicate (source, response_id) groups'
    );
    assert.equal(upgRes.deduplicatedRowsRemoved, 50, 'Must remove exactly 50 duplicate rows');

    const db = new DatabaseSync(sqlitePath);
    try {
      const sv = db.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get();
      assert.equal(sv?.value, '2');

      const dupCheck = db
        .prepare(
          `
        SELECT COUNT(*) AS n FROM (
          SELECT source, response_id FROM calls
          WHERE response_id IS NOT NULL AND response_id != ''
          GROUP BY source, response_id HAVING COUNT(*) > 1
        )
      `
        )
        .get();
      assert.equal(
        dupCheck.n,
        0,
        'Zero duplicate (source, response_id) groups may remain after v2 upgrade'
      );

      const foldedRow = db
        .prepare("SELECT payload FROM calls WHERE response_id = 'resp-dup-000'")
        .get();
      const parsedFolded = JSON.parse(foldedRow.payload);
      assert.ok(
        Array.isArray(parsedFolded.aliasCascadeIds) && parsedFolded.aliasCascadeIds.length >= 1,
        'Folded duplicate must preserve aliasCascadeIds'
      );

      // Partial unique index must reject raw duplicate insert
      assert.throws(
        () => {
          db.prepare(
            `
          INSERT INTO calls (call_key, source, response_id, date, payload)
          VALUES ('illegal-dup', 'desktop', 'resp-dup-000', '2026-03-01', '{}')
        `
          ).run();
        },
        /UNIQUE/i,
        'Partial unique index idx_calls_source_response_uniq must enforce uniqueness'
      );

      // Compare materialized daily_account_rollup vs direct SQL scan
      const t0 = performance.now();
      const rollup = meterStorage.queryDailyAccountRollupSync(ws.ledgerPath);
      const elapsedMs = performance.now() - t0;
      assert.equal(rollup.ok, true);
      assert.ok(
        elapsedMs < 200,
        `Materialized rollup query should be fast, took ${elapsedMs.toFixed(1)}ms`
      );

      const rollupTotal = rollup.rows.reduce((s, r) => s + Number(r.total_tokens || 0), 0);
      const rawRows = db.prepare('SELECT payload FROM calls').all();
      let rawTotal = 0;
      for (const r of rawRows) {
        const p = JSON.parse(r.payload);
        rawTotal += Number(p.totalTokens || 0);
      }
      assert.equal(
        rollupTotal,
        rawTotal,
        'Materialized daily_account_rollup total must match raw calls table 100%'
      );
    } finally {
      db.close();
    }

    // Token conservation normalization (no double-counting reasoningTokens)
    const norm1 = meterStorage.normalizeCallTokenAccounting({
      inputTokens: 1000,
      cacheReadTokens: 2000,
      outputTokens: 400,
      reasoningTokens: 250,
      totalTokens: 100
    });
    assert.equal(
      norm1.total,
      3400,
      'total must obey input + cacheRead + output conservation without double-counting reasoningTokens'
    );

    // I-6 archive_v2 monotonic regression guard
    const existingArchive = {
      archiveRevision: 5,
      dailyMap: {
        '2026-03-01': { total: 100 },
        '2026-03-02': { total: 200 },
        '2026-03-03': { total: 300 },
        '2026-03-04': { total: 400 }
      }
    };
    assert.throws(
      () =>
        meterStorage.assertMonotonicArchiveWrite('archive_v2.json', existingArchive, {
          archiveRevision: 4,
          dailyMap: existingArchive.dailyMap
        }),
      (err) => err && err.code === 'MONOTONIC_REGRESSION_BLOCKED',
      'Lower archiveRevision must throw MONOTONIC_REGRESSION_BLOCKED'
    );
    assert.throws(
      () =>
        meterStorage.assertMonotonicArchiveWrite('archive_v2.json', existingArchive, {
          archiveRevision: 6,
          dailyMap: { '2026-03-04': { total: 400 } }
        }),
      (err) => err && err.code === 'MONOTONIC_REGRESSION_BLOCKED',
      'Catastrophic dailyMap shrink must throw MONOTONIC_REGRESSION_BLOCKED'
    );

    // Audit integrity & token conservation checks
    const audit = collector.auditLedgerIntegritySync({ agDir: ws.agDir, stateDir: ws.stateDir });
    assert.equal(audit.ok, true, `Audit should be healthy: ${JSON.stringify(audit)}`);
    assert.equal(audit.duplicateResponseIdGroups, 0);
    assert.equal(audit.tokenConservationMismatches, 0);
    assert.deepEqual(audit.plaintextCredentialLeaks, []);

    // SQLite WAL maintenance
    const maint = meterStorage.runSqliteMaintenanceSync(ws.ledgerPath);
    assert.equal(maint.ok, true);
    assert.equal(maint.quickCheckOk, true);

    // Hot snapshot slimming check (< 800KB)
    const hugeOut = {
      summary: { totalTokens: 999999 },
      recentRequestLogs: Array.from({ length: 3000 }, (_, i) => ({ id: i, text: 'x'.repeat(200) })),
      speedRecords: Array.from({ length: 3000 }, (_, i) => ({ id: i, ms: 100 })),
      crossSessionInsights: {
        sessionArchives: Array.from({ length: 500 }, (_, i) => ({ id: i, body: 'y'.repeat(400) }))
      }
    };
    const slim = collector.compactTokenHistoryOutForSnapshot(hugeOut);
    const slimBytes = Buffer.byteLength(JSON.stringify(slim), 'utf8');
    assert.ok(
      slimBytes < 800 * 1024,
      `Slim snapshot must stay under 800KB, got ${slimBytes} bytes`
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Domain C: StorageRetentionManager 5 subcategories, 7-day grace, 12-version host backup retention, and red-line core asset protection', () => {
  const ws = makeTempWorkspace('acv-domain-c-');
  try {
    const backupsDir = path.join(ws.stateDir, 'backups');
    const enhanceDir = path.join(ws.stateDir, 'enhance');
    const acctLedgersDir = path.join(ws.agDir, 'account_ledgers');
    const convDir = path.join(ws.agDir, 'conversations');
    const brainSessDir = path.join(ws.agDir, 'brain', 'sess-core-1');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.mkdirSync(enhanceDir, { recursive: true });
    fs.mkdirSync(acctLedgersDir, { recursive: true });
    fs.mkdirSync(convDir, { recursive: true });
    fs.mkdirSync(brainSessDir, { recursive: true });

    const nowMs = Date.UTC(2026, 4, 20, 12, 0, 0);
    const oldSec = Math.floor((nowMs - 12 * 86400000) / 1000);
    const freshSec = Math.floor((nowMs - 2 * 86400000) / 1000);

    // Core protected assets (MUST NEVER BE DELETED)
    const sqlitePath = seedSqliteLedger(ws.ledgerPath, [
      {
        callId: 'c1',
        cascadeId: 'cas1',
        stepIndex: 0,
        timestamp: nowMs,
        inputTokens: 10,
        cacheReadTokens: 0,
        outputTokens: 5,
        totalTokens: 15
      }
    ]);
    const vaultFile = path.join(ws.stateDir, 'credentials_v1.vault');
    const acctStateFile = path.join(ws.stateDir, 'accounts_state_v1.json');
    const activeEnhanceBak = path.join(enhanceDir, 'main.js.orig.bak');
    const coreConvFile = path.join(convDir, 'sess-core-1.pb');
    const coreBrainTask = path.join(brainSessDir, 'task.md');
    fs.writeFileSync(vaultFile, '{"v":1}', 'utf8');
    fs.writeFileSync(acctStateFile, '{"accounts":{}}', 'utf8');
    fs.writeFileSync(activeEnhanceBak, 'orig', 'utf8');
    fs.writeFileSync(coreConvFile, 'conv-data', 'utf8');
    fs.writeFileSync(coreBrainTask, '# Core Task', 'utf8');

    // Red-line attack: assertNotProtectedCoreAsset MUST throw ERR_PROTECTED_ASSET_BLOCKED on all core assets
    for (const corePath of [
      sqlitePath,
      vaultFile,
      acctStateFile,
      activeEnhanceBak,
      coreConvFile,
      coreBrainTask
    ]) {
      assert.throws(
        () => safeDeleteGuard.assertNotProtectedCoreAsset(corePath),
        (err) => err && err.code === safeDeleteGuard.ERR_PROTECTED_ASSET_BLOCKED,
        `Core asset must trigger ERR_PROTECTED_ASSET_BLOCKED: ${corePath}`
      );
    }

    // Subcategory 1: legacyAccountPartitions
    const oldAcctMirror = path.join(acctLedgersDir, 'acct_123.json');
    fs.writeFileSync(oldAcctMirror, '{"calls":{}}', 'utf8');
    fs.utimesSync(oldAcctMirror, oldSec, oldSec);

    // Subcategory 2: migratedLegacyLedgerJson
    fs.writeFileSync(ws.ledgerPath, '{"version":1,"calls":{}}', 'utf8');
    fs.utimesSync(ws.ledgerPath, oldSec, oldSec);

    // Subcategory 3: legacyRepairJsonBackups
    const legacyRepBak = path.join(ws.agDir, 'pricing_ledger_v1.json.bak-pre-elv89-old');
    fs.writeFileSync(legacyRepBak, '{}', 'utf8');
    fs.utimesSync(legacyRepBak, oldSec, oldSec);

    // Subcategory 4: 12 host backup versions + 4 preinstall snapshots
    for (let v = 30; v <= 41; v += 1) {
      const p = path.join(backupsDir, `app-v2.${v}.0-base.asar`);
      fs.writeFileSync(p, `asar-${v}`.repeat(20), 'utf8');
      const t = Math.floor((nowMs - (42 - v) * 86400000) / 1000);
      fs.utimesSync(p, t, t);
    }
    for (let k = 1; k <= 4; k += 1) {
      const p = path.join(backupsDir, `preinstall-snapshot-${k}`);
      fs.mkdirSync(p, { recursive: true });
      const sf = path.join(p, 'state.json');
      fs.writeFileSync(sf, '{}', 'utf8');
      const t = Math.floor((nowMs - (20 - k * 2) * 86400000) / 1000);
      fs.utimesSync(sf, t, t);
      fs.utimesSync(p, t, t);
    }

    // Subcategory 5: rebuildableCaches (one old, one fresh within 7-day grace)
    const oldCache = path.join(ws.agDir, 'token_history_snapshot_cache_v1.json');
    const freshCache = path.join(ws.stateDir, 'session_storage_stats_cache_v1.json');
    fs.writeFileSync(oldCache, '{"cached":true}', 'utf8');
    fs.utimesSync(oldCache, oldSec, oldSec);
    fs.writeFileSync(freshCache, '{"cached":true}', 'utf8');
    fs.utimesSync(freshCache, freshSec, freshSec);

    // Respect 7-day grace period scan
    const graceScan = storageRetention.scanRetentionCandidates({
      agDir: ws.agDir,
      stateDir: ws.stateDir,
      nowMs,
      respectGracePeriod: true,
      currentHostVersion: '2.41.0'
    });
    const graceCacheNames = graceScan.subcategories.rebuildableCaches.items.map((x) => x.name);
    assert.ok(
      graceCacheNames.includes('token_history_snapshot_cache_v1.json'),
      'Expired cache (>7d) must be eligible'
    );
    assert.equal(
      graceCacheNames.includes('session_storage_stats_cache_v1.json'),
      false,
      'Fresh cache (<7d grace) must be skipped under respectGracePeriod'
    );

    // Preview & execute all 5 subcategories with token verification
    const guard = safeDeleteGuard.createSafeDeleteGuard();
    const preview = storageRetention.previewRetentionCleanup(
      { subcategories: storageRetention.RETENTION_SUBCATEGORIES },
      {
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        nowMs,
        currentHostVersion: '2.41.0',
        safeDeleteGuard: guard
      }
    );
    assert.equal(preview.ok, true);
    assert.ok(preview.confirmToken && preview.fingerprint);
    assert.ok(preview.itemCount > 10);

    // Unconfirmed execution MUST be rejected (fail-closed)
    const unconfirmedRes = storageRetention.executeRetentionCleanup(
      {
        subcategories: storageRetention.RETENTION_SUBCATEGORIES,
        confirmToken: preview.confirmToken,
        expectedFingerprint: preview.fingerprint
      },
      {
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        nowMs,
        currentHostVersion: '2.41.0',
        safeDeleteGuard: guard
      }
    );
    assert.equal(unconfirmedRes.ok, false);
    assert.equal(unconfirmedRes.code, 'CONFIRMATION_REQUIRED');

    const execRes = storageRetention.executeRetentionCleanup(
      {
        confirmed: true,
        subcategories: storageRetention.RETENTION_SUBCATEGORIES,
        confirmToken: preview.confirmToken,
        expectedFingerprint: preview.fingerprint
      },
      {
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        nowMs,
        currentHostVersion: '2.41.0',
        safeDeleteGuard: guard
      }
    );
    assert.equal(execRes.ok, true, `Retention cleanup failed: ${JSON.stringify(execRes)}`);
    assert.ok(execRes.reclaimedBytes > 0);

    // Latest 2 host versions (2.41.0 & 2.40.0), latest 2 preinstall snapshots (3 & 4), active enhance/*.orig.bak, and ALL core assets MUST survive
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'app-v2.41.0-base.asar')),
      true,
      'Current host backup must be preserved'
    );
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'app-v2.40.0-base.asar')),
      true,
      'Previous host backup must be preserved'
    );
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'app-v2.30.0-base.asar')),
      false,
      'Expired host backup 2.30.0 must be removed'
    );
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'preinstall-snapshot-4')),
      true,
      'Latest preinstall snapshot #4 must be preserved'
    );
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'preinstall-snapshot-3')),
      true,
      'Second-latest preinstall snapshot #3 must be preserved'
    );
    assert.equal(
      fs.existsSync(path.join(backupsDir, 'preinstall-snapshot-1')),
      false,
      'Old preinstall snapshot #1 must be removed'
    );
    assert.equal(
      fs.existsSync(activeEnhanceBak),
      true,
      'Active enhance/*.orig.bak must be preserved'
    );
    assert.equal(fs.existsSync(sqlitePath), true, 'Primary SQLite ledger must be preserved');
    assert.equal(fs.existsSync(vaultFile), true, 'credentials_v1.vault must be preserved');
    assert.equal(fs.existsSync(acctStateFile), true, 'accounts_state_v1.json must be preserved');
    assert.equal(fs.existsSync(coreConvFile), true, 'conversations/* must be preserved');
    assert.equal(fs.existsSync(coreBrainTask), true, 'brain/<id>/task.md must be preserved');
  } finally {
    rmSafe(ws.root);
  }
});

test('Domain F: encrypted credential vault, zero plaintext on disk, fail-closed without encryption backend, legacy .bak wipe, export sanitization & prod write guard', () => {
  const ws = makeTempWorkspace('acv-domain-f-');
  try {
    const secretAccess = 'ya29.a0AVvZVsp_SUPER_SECRET_ACCESS_TOKEN_1234567890';
    const secretRefresh = '1//0gSUPER_SECRET_REFRESH_TOKEN_ABCDEFGHIJKLMNOP';
    const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature_abcdef123456';

    // Plant a legacy plaintext backup file to verify zero-wipe on save
    const legacyBak = path.join(ws.stateDir, 'accounts_v1.bak.json');
    fs.writeFileSync(
      legacyBak,
      JSON.stringify({
        accounts: { 'sec@example.com': { credential: { accessToken: secretAccess } } }
      }),
      'utf8'
    );

    const mgr = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir
    });
    const store = mgr.loadStore();
    store.accounts['sec@example.com'] = {
      email: 'sec@example.com',
      accountScopeKey: accountsMod.buildAccountScopeKey('sec@example.com'),
      credential: {
        accessToken: secretAccess,
        refreshToken: secretRefresh,
        idToken: fakeJwt,
        expiresAt: Date.now() + 3600000
      }
    };
    store.activeEmail = 'sec@example.com';
    mgr.saveStore(store);

    // Verify encrypted vault exists and ZERO plaintext tokens exist in ANY disk file under stateDir
    const vaultPath = path.join(ws.stateDir, 'credentials_v1.vault');
    const stateJsonPath = path.join(ws.stateDir, 'accounts_state_v1.json');
    assert.equal(fs.existsSync(vaultPath), true, 'credentials_v1.vault must be written');
    assert.equal(fs.existsSync(stateJsonPath), true, 'accounts_state_v1.json must be written');
    assert.equal(
      fs.existsSync(legacyBak),
      false,
      'Legacy plaintext accounts_v1.bak.json must be securely wiped'
    );

    for (const fileName of fs.readdirSync(ws.stateDir)) {
      const full = path.join(ws.stateDir, fileName);
      if (!fs.statSync(full).isFile()) continue;
      const raw = fs.readFileSync(full, 'utf8');
      assert.equal(
        raw.includes(secretAccess),
        false,
        `Plaintext accessToken leaked in ${fileName}`
      );
      assert.equal(
        raw.includes(secretRefresh),
        false,
        `Plaintext refreshToken leaked in ${fileName}`
      );
      assert.equal(raw.includes(fakeJwt), false, `Plaintext JWT leaked in ${fileName}`);
    }

    // Re-open with fresh manager instance and verify lossless credential decryption
    const mgr2 = accountsMod.createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir });
    const reloaded = mgr2.loadStore();
    assert.equal(reloaded.accounts['sec@example.com'].credential.accessToken, secretAccess);
    assert.equal(reloaded.accounts['sec@example.com'].credential.refreshToken, secretRefresh);

    // Fail-closed when OS/Electron encryption is unavailable (no silent plaintext fallback!)
    const wsNoEnc = makeTempWorkspace('acv-no-enc-');
    try {
      const mgrStrict = accountsMod.createAccountsManager({
        stateDir: wsNoEnc.stateDir,
        agDir: wsNoEnc.agDir,
        disableSystemEncryption: true
      });
      const st = mgrStrict.loadStore();
      st.accounts['strict@example.com'] = {
        email: 'strict@example.com',
        credential: { accessToken: secretAccess, refreshToken: secretRefresh }
      };
      assert.throws(
        () => mgrStrict.saveStore(st),
        (err) => err && err.code === accountsMod.ERR_CREDENTIAL_ENCRYPTION_UNAVAILABLE,
        'Must throw ERR_CREDENTIAL_ENCRYPTION_UNAVAILABLE instead of silently downgrading to plaintext'
      );

      // Explicit allowPlaintextFallback opts in intentionally
      const mgrOptIn = accountsMod.createAccountsManager({
        stateDir: wsNoEnc.stateDir,
        agDir: wsNoEnc.agDir,
        disableSystemEncryption: true,
        allowPlaintextFallback: true
      });
      assert.doesNotThrow(() => mgrOptIn.saveStore(st));
    } finally {
      rmSafe(wsNoEnc.root);
    }

    // assertSafeWriteTarget MUST block test writes targeting real user ~/.gemini or %LOCALAPPDATA%\AntigravityContextMeter
    const realHome = os.homedir();
    const prodGeminiTarget = path.join(
      realHome,
      '.gemini',
      'antigravity',
      'pricing_ledger_v1.json'
    );
    assert.throws(
      () => storageGuard.assertSafeWriteTarget(prodGeminiTarget, { isTestRuntime: true }),
      (err) => err && err.code === storageGuard.ERR_TEST_PROD_LEAK_BLOCKED,
      'assertSafeWriteTarget must throw ERR_TEST_PROD_LEAK_BLOCKED on real ~/.gemini path'
    );
    const prodMeterDir =
      process.platform === 'win32'
        ? path.join(
            process.env.LOCALAPPDATA || path.join(realHome, 'AppData', 'Local'),
            'AntigravityContextMeter',
            'accounts_v1.json'
          )
        : path.join(realHome, '.config', 'AntigravityContextMeter', 'accounts_v1.json');
    assert.throws(
      () => storageGuard.assertSafeWriteTarget(prodMeterDir, { isTestRuntime: true }),
      (err) => err && err.code === storageGuard.ERR_TEST_PROD_LEAK_BLOCKED,
      'assertSafeWriteTarget must throw ERR_TEST_PROD_LEAK_BLOCKED on real AntigravityContextMeter dir'
    );

    // sanitizeSensitivePayload preserves accounting counters & confirmToken while scrubbing secrets
    const sanitized = storageGuard.sanitizeSensitivePayload({
      totalTokens: 12345,
      confirmToken: 'acv_del_safe_token',
      accessToken: secretAccess,
      note: `Bearer ${secretAccess} and ${secretRefresh} and ${fakeJwt}`,
      credential: { accessToken: secretAccess, refreshToken: secretRefresh }
    });
    assert.equal(sanitized.totalTokens, 12345);
    assert.equal(sanitized.confirmToken, 'acv_del_safe_token');
    assert.equal(sanitized.accessToken, '[REDACTED]');
    assert.equal(sanitized.note.includes(secretAccess), false);
    assert.equal(sanitized.note.includes(secretRefresh), false);
    assert.equal(sanitized.note.includes(fakeJwt), false);
    assert.equal(sanitized.credential.redacted, true);

    // Ledger export redaction
    const jsonOut = ledgerExport.formatLedgerJson({
      ledger: { calls: { c1: { callId: 'c1', note: secretAccess, totalTokens: 100 } } }
    });
    assert.equal(
      jsonOut.includes(secretAccess),
      false,
      'formatLedgerJson must redact raw OAuth tokens'
    );

    // Quota ledger path isolation respects explicit agDir
    const qRes = quotaLedger.exportQuotaLedgerJson({
      agDir: ws.agDir,
      stateDir: ws.stateDir,
      accountScopeKey: accountsMod.buildAccountScopeKey('sec@example.com')
    });
    assert.equal(typeof qRes, 'string');
    const qParsed = JSON.parse(qRes);
    assert.equal(qParsed.accountScopeKey, accountsMod.buildAccountScopeKey('sec@example.com'));

    // Native plugin installer multi-worktree isolation guard
    if (typeof nativeInstaller.assertSafePluginManifestTarget === 'function') {
      assert.throws(
        () =>
          nativeInstaller.assertSafePluginManifestTarget(
            path.join(realHome, '.gemini', 'config', 'plugins', 'context-viewer', 'plugin.json'),
            { isTestRuntime: true }
          ),
        (err) =>
          err &&
          (err.code === storageGuard.ERR_TEST_PROD_LEAK_BLOCKED ||
            /isolated|prod|worktree/i.test(String(err.message)))
      );
    }
  } finally {
    rmSafe(ws.root);
  }
});

test('CLI integration: cli.js ledger audit/repair/claim-single-account & storage gc run cleanly in isolated sandbox', () => {
  const ws = makeTempWorkspace('acv-cli-maint-');
  try {
    seedSqliteLedger(ws.ledgerPath, [
      {
        callId: 'cli-c1',
        cascadeId: 'cas-cli-1',
        stepIndex: 0,
        source: 'desktop',
        timestamp: Date.UTC(2026, 3, 1, 10, 0, 0),
        model: 'gemini-2.5-pro',
        inputTokens: 300,
        cacheReadTokens: 200,
        outputTokens: 100,
        totalTokens: 600,
        apiValueUSD: 0.01
      }
    ]);

    const cliPath = path.join(__dirname, '..', 'cli.js');
    const runCli = (args) =>
      spawnSync(process.execPath, [cliPath, ...args], {
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          ACV_TEST_SANDBOX_ROOT: ws.root,
          ACV_BLOCK_PROD_WRITES: '1',
          AG_METER_STATE_DIR: ws.stateDir
        }
      });

    const auditRun = runCli([
      'ledger',
      'audit',
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      auditRun.status,
      0,
      `ledger audit failed: stdout=${auditRun.stdout} stderr=${auditRun.stderr}`
    );
    const auditJson = JSON.parse(auditRun.stdout);
    assert.equal(auditJson.ok, true);
    assert.equal(auditJson.sqliteQuickCheckOk, true);
    assert.equal(auditJson.duplicateResponseIdGroups, 0);
    assert.equal(auditJson.tokenConservationMismatches, 0);

    const repairDry = runCli([
      'ledger',
      'repair',
      '--dry-run',
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      repairDry.status,
      0,
      `ledger repair --dry-run failed: stdout=${repairDry.stdout} stderr=${repairDry.stderr}`
    );
    const repairJson = JSON.parse(repairDry.stdout);
    assert.equal(repairJson.dryRun, true);

    const gcDry = runCli([
      'storage',
      'gc',
      '--dry-run',
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      gcDry.status,
      0,
      `storage gc --dry-run failed: stdout=${gcDry.stdout} stderr=${gcDry.stderr}`
    );
    const gcJson = JSON.parse(gcDry.stdout);
    assert.equal(gcJson.ok, true);
    assert.equal(gcJson.dryRun, true);
  } finally {
    rmSafe(ws.root);
  }
});

test('Adversarial hardening fixes: symlink sandbox escape, vault decrypt-failure preservation, account monotonic guard, token parity & rollup drift audit', () => {
  const ws = makeTempWorkspace('acv-adv-fixes-');
  try {
    // 1. Symlink inside os.tmpdir() pointing into real ~/.gemini MUST still throw ERR_TEST_PROD_LEAK_BLOCKED
    const realHome = os.homedir();
    const escapedTarget = path.join(ws.root, 'temp-symlink-escape.sqlite');
    const prodRealTarget = path.join(
      realHome,
      '.gemini',
      'antigravity',
      'pricing_ledger_v1.sqlite'
    );
    assert.throws(
      () =>
        storageGuard.assertSafeWriteTarget(escapedTarget, {
          isTestRuntime: true,
          fs: { realpathSync: () => prodRealTarget }
        }),
      (err) => err && err.code === storageGuard.ERR_TEST_PROD_LEAK_BLOCKED,
      'Symlink inside sandbox pointing to real ~/.gemini MUST be blocked'
    );

    // 2. Vault decryption failure on loadStore MUST NEVER cause subsequent saveStore to wipe credentials_v1.vault;
    //    AND fresh manager loading valid vault without credential changes must NOT re-encrypt vault on metadata save.
    let wrapCalls = 0;
    let shouldFailUnwrap = false;
    const mockVaultCrypto = {
      backend: 'mock-aes-test',
      wrapMasterKey(keyBuf) {
        wrapCalls += 1;
        return Buffer.from(keyBuf).toString('base64');
      },
      unwrapMasterKey(wrappedB64) {
        if (shouldFailUnwrap) throw new Error('Simulated temporary OS keychain lock');
        return Buffer.from(wrappedB64, 'base64');
      }
    };
    const secretA = 'ya29.a0AVvZVsp_PRESERVE_ME_SECRET_9999999999';
    const mgrInit = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir,
      vaultCrypto: mockVaultCrypto
    });
    const st0 = mgrInit.loadStore();
    st0.accounts['a@example.com'] = {
      email: 'a@example.com',
      accountScopeKey: accountsMod.buildAccountScopeKey('a@example.com'),
      credential: { accessToken: secretA, refreshToken: '1//0gREFRESH_PRESERVE_1234567890' }
    };
    st0.accounts['b@example.com'] = {
      email: 'b@example.com',
      accountScopeKey: accountsMod.buildAccountScopeKey('b@example.com'),
      credential: {
        accessToken: 'ya29.a0AVvZVsp_SECOND_SECRET_8888888888',
        refreshToken: '1//0gREFRESH_SECOND_0987654321'
      }
    };
    mgrInit.saveStore(st0);
    assert.equal(wrapCalls, 1, 'Initial save must encrypt vault once');

    // Fresh manager loading valid vault and saving metadata-only update must NOT re-wrap/re-encrypt vault
    const mgrWarm = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir,
      vaultCrypto: mockVaultCrypto
    });
    const stWarm = mgrWarm.loadStore();
    assert.equal(stWarm.accounts['a@example.com'].credential.accessToken, secretA);
    stWarm.activeEmail = 'a@example.com';
    mgrWarm.saveStore(stWarm);
    assert.equal(
      wrapCalls,
      1,
      'Metadata-only save after clean loadStore must NOT re-encrypt unchanged credentials'
    );

    // Simulate OS keychain/DPAPI temporarily unavailable during loadStore -> subsequent saveStore MUST preserve vault!
    shouldFailUnwrap = true;
    const mgrLocked = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir,
      vaultCrypto: mockVaultCrypto
    });
    const stLocked = mgrLocked.loadStore();
    assert.equal(stLocked._vaultDecryptFailed, true);
    assert.equal(stLocked.accounts['a@example.com'].credential.accessToken, '');
    stLocked.activeEmail = 'b@example.com';
    mgrLocked.saveStore(stLocked);

    // Re-enable decryption -> original secrets MUST still be 100% intact!
    shouldFailUnwrap = false;
    const mgrRecovered = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir,
      vaultCrypto: mockVaultCrypto
    });
    const stRecovered = mgrRecovered.loadStore();
    assert.equal(
      stRecovered.accounts['a@example.com'].credential.accessToken,
      secretA,
      'Vault MUST NOT be wiped when prior load failed decryption'
    );

    // 3. Monotonic regression guard on accounts_state: wiping >=2 accounts to {} without deletedAccounts tombstones throws MONOTONIC_REGRESSION_BLOCKED
    assert.throws(
      () => mgrRecovered.saveStore({ ...stRecovered, accounts: {}, deletedAccounts: {} }),
      (err) => err && err.code === 'MONOTONIC_REGRESSION_BLOCKED',
      'Accidental full wipe of multi-account store without tombstones must be blocked'
    );

    // 4. Token accounting parity between meter-storage.normalizeCallTokenAccounting and meter-quota-ledger.getCallTokenBreakdown
    const sampleCalls = [
      { uncachedInput: 1200, cacheCreationTokens: 200, cached: 500, output: 150 },
      { input: 300, cacheWriteInputTokens: 100, cache_read_tokens: 400, output_tokens: 80 },
      { inputTokens: 0, cacheTokens: 900, cacheReadTokens: 100, outputTokens: 50, cacheWrite: 25 }
    ];
    for (const rec of sampleCalls) {
      const a = meterStorage.normalizeCallTokenAccounting(rec);
      const b = quotaLedger.getCallTokenBreakdown(rec);
      assert.equal(a.input, b.inp);
      assert.equal(a.cacheWrite, b.cacheWrite);
      assert.equal(a.cacheRead, b.cap);
      assert.equal(a.output, b.out);
      assert.equal(a.total, b.tot);
    }

    // 5. auditLedgerIntegritySync detects daily_account_rollup drift vs calls table
    const sqPath = seedSqliteLedger(ws.ledgerPath, [
      {
        callId: 'roll-1',
        cascadeId: 'cas-roll-1',
        stepIndex: 0,
        source: 'desktop',
        date: '2026-04-10',
        timestamp: Date.UTC(2026, 3, 10, 8, 0, 0),
        model: 'gemini-2.5-pro',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 200,
        totalTokens: 1700
      }
    ]);
    const cleanAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(cleanAudit.ok, true);
    assert.equal(cleanAudit.rollupParityOk, true);
    assert.equal(cleanAudit.rollupTotalTokens, 1700);

    // Corrupt rollup table artificially and confirm audit detects drift
    const DatabaseSync = meterStorage.resolveSqliteDatabaseSync();
    const db = new DatabaseSync(sqPath);
    try {
      db.exec('UPDATE daily_account_rollup SET total_tokens = total_tokens + 999');
    } finally {
      db.close();
    }
    const driftedAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(driftedAudit.ok, false);
    assert.equal(driftedAudit.rollupParityOk, false);
    assert.ok(driftedAudit.issues.some((i) => i.startsWith('rollup_parity_mismatch:')));

    // 6. Custom backupsDir wholesale deletion must be rejected by assertNotProtectedCoreAsset
    const customBackupsDir = path.join(ws.root, 'custom-backups-root');
    assert.throws(
      () =>
        safeDeleteGuard.assertNotProtectedCoreAsset(customBackupsDir, {
          backupsDir: customBackupsDir
        }),
      (err) => err && err.code === safeDeleteGuard.ERR_PROTECTED_ASSET_BLOCKED
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Defect 1: junction/symlink managed root is allowed while any descendant symlink escape under realRoot is strictly blocked', async () => {
  const storageStats = require('../lib/meter-session-storage-stats');
  const ws = makeTempWorkspace('acv-defect1-junc-');
  try {
    const realAgDir = path.join(ws.root, 'real-appdata');
    const junctionParent = path.join(ws.root, 'home', '.gemini');
    const linkedAgDir = path.join(junctionParent, 'antigravity');
    const outsideDir = path.join(ws.root, 'outside-secret');
    fs.mkdirSync(path.join(realAgDir, 'account_ledgers'), { recursive: true });
    fs.mkdirSync(path.join(realAgDir, 'conversations'), { recursive: true });
    fs.mkdirSync(path.join(realAgDir, 'brain', 'sess-j1', '.system_generated', 'logs'), {
      recursive: true
    });
    fs.mkdirSync(junctionParent, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const outsideSecret = path.join(outsideDir, 'precious.txt');
    fs.writeFileSync(outsideSecret, 'DO_NOT_DELETE', 'utf8');

    // Mount linkedAgDir -> realAgDir as an NTFS junction (Windows) or dir symlink (POSIX)
    fs.symlinkSync(realAgDir, linkedAgDir, process.platform === 'win32' ? 'junction' : 'dir');

    // Plant a legitimate file and an escaping child symlink/junction inside realAgDir
    const legitMirror = path.join(realAgDir, 'account_ledgers', 'acct_old.json');
    fs.writeFileSync(legitMirror, '{"calls":{}}', 'utf8');
    const evilChildLink = path.join(realAgDir, 'evil-escape');
    fs.symlinkSync(outsideDir, evilChildLink, process.platform === 'win32' ? 'junction' : 'dir');

    // (a) Legitimate target under symlinked/junctioned managed root MUST pass sync & async checks
    const okSync = safeDeleteGuard.verifyPathChainNoSymlinkSync(
      linkedAgDir,
      path.join(linkedAgDir, 'account_ledgers', 'acct_old.json'),
      { requireRootExist: true }
    );
    assert.equal(
      okSync.ok,
      true,
      `Expected junctioned root sync check to pass: ${JSON.stringify(okSync)}`
    );

    const okAsync = await safeDeleteGuard.verifyPathChainNoSymlinkAsync(
      fs.promises,
      linkedAgDir,
      path.join(linkedAgDir, 'account_ledgers', 'acct_old.json'),
      { requireRootExist: true }
    );
    assert.equal(
      okAsync.ok,
      true,
      `Expected junctioned root async check to pass: ${JSON.stringify(okAsync)}`
    );

    // Canonical real target path under logical junctioned root must also pass
    const okCanonical = safeDeleteGuard.verifyPathChainNoSymlinkSync(linkedAgDir, legitMirror, {
      requireRootExist: true
    });
    assert.equal(
      okCanonical.ok,
      true,
      `Canonical target under junction root should pass: ${JSON.stringify(okCanonical)}`
    );

    // (b) Child symlink/junction escaping outside realRoot MUST be strictly blocked (sync & async)
    const badSync = safeDeleteGuard.verifyPathChainNoSymlinkSync(
      linkedAgDir,
      path.join(linkedAgDir, 'evil-escape', 'precious.txt'),
      { requireRootExist: true }
    );
    assert.equal(badSync.ok, false);
    assert.equal(badSync.code, safeDeleteGuard.ERR_SYMLINK_BLOCKED);

    const badAsync = await safeDeleteGuard.verifyPathChainNoSymlinkAsync(
      fs.promises,
      linkedAgDir,
      path.join(linkedAgDir, 'evil-escape', 'precious.txt'),
      { requireRootExist: true }
    );
    assert.equal(badAsync.ok, false);
    assert.equal(badAsync.code, safeDeleteGuard.ERR_SYMLINK_BLOCKED);

    // (c) End-to-end StorageRetentionManager cleanup under junctioned agDir root
    const linkedLedgerJson = path.join(linkedAgDir, 'pricing_ledger_v1.json');
    seedSqliteLedger(linkedLedgerJson, [
      {
        callId: 'j1',
        cascadeId: 'sess-j1',
        stepIndex: 0,
        timestamp: Date.now(),
        inputTokens: 10,
        cacheReadTokens: 0,
        outputTokens: 5,
        totalTokens: 15
      }
    ]);
    const guard = safeDeleteGuard.createSafeDeleteGuard();
    const prev = storageRetention.previewRetentionCleanup(
      { subcategories: ['legacyAccountPartitions'] },
      { agDir: linkedAgDir, stateDir: ws.stateDir, safeDeleteGuard: guard }
    );
    assert.equal(prev.ok, true);
    assert.equal(prev.itemCount, 1);
    const execRes = storageRetention.executeRetentionCleanup(
      {
        confirmed: true,
        subcategories: ['legacyAccountPartitions'],
        confirmToken: prev.confirmToken,
        expectedFingerprint: prev.fingerprint
      },
      { agDir: linkedAgDir, stateDir: ws.stateDir, safeDeleteGuard: guard }
    );
    assert.equal(
      execRes.ok,
      true,
      `Retention cleanup under junctioned agDir failed: ${JSON.stringify(execRes)}`
    );
    assert.equal(execRes.deletedCount, 1);
    assert.equal(fs.existsSync(legitMirror), false);
    assert.equal(
      fs.existsSync(outsideSecret),
      true,
      'Outside file behind child symlink must never be touched'
    );

    // (d) End-to-end Vault status reclaim & restore when session_status_v1.json sits directly under junctioned agDir
    fs.writeFileSync(path.join(realAgDir, 'conversations', 'sess-j1.pb'), 'conv-data', 'utf8');
    const statusFile = path.join(linkedAgDir, 'session_status_v1.json');
    fs.writeFileSync(
      statusFile,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        entries: {
          'sess-j1': { status: 'completed', source: 'manual', updatedAt: new Date().toISOString() }
        }
      }),
      'utf8'
    );
    const scanner = storageStats.createSessionStorageScanner({
      appDataDir: linkedAgDir,
      stateDir: ws.stateDir,
      statusStoreDir: linkedAgDir,
      syncStatusStore: true,
      persistThrottleMs: 0,
      safeDeleteGuard: guard
    });
    const stPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'sessions',
      sessionIds: ['sess-j1'],
      activeSessionId: 'sess-j1'
    });
    assert.equal(stPrev.ok, true);
    const stReclaim = await scanner.reclaimSessionStatuses({
      mode: 'sessions',
      sessionIds: ['sess-j1'],
      confirmed: true,
      confirmToken: stPrev.confirmToken,
      expectedFingerprint: stPrev.fingerprint,
      expectedActiveSessionId: 'sess-j1',
      currentActiveSessionId: 'sess-j1'
    });
    assert.equal(
      stReclaim.ok,
      true,
      `Status reclaim under junctioned agDir failed: ${JSON.stringify(stReclaim)}`
    );
    assert.equal(stReclaim.removedCount, 1);
    const stRestore = await scanner.restoreReclaimedStorage(stReclaim.txId);
    assert.equal(
      stRestore.ok,
      true,
      `Status restore under junctioned agDir failed: ${JSON.stringify(stRestore)}`
    );
    assert.equal(
      JSON.parse(fs.readFileSync(statusFile, 'utf8')).entries['sess-j1']?.status,
      'completed'
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Defect 2: StorageRetentionManager handles real backup layout (backups/snapshots/, backups/context-unlock/enhance/*.orig.bak, stateDir/enhance/*.orig.bak, stale private-before-*)', () => {
  const ws = makeTempWorkspace('acv-defect2-layout-');
  try {
    const backupsDir = path.join(ws.stateDir, 'backups');
    const snapshotsDir = path.join(backupsDir, 'snapshots');
    const unlockEnhanceDir = path.join(backupsDir, 'context-unlock', 'enhance');
    const stateEnhanceDir = path.join(ws.stateDir, 'enhance');
    fs.mkdirSync(snapshotsDir, { recursive: true });
    fs.mkdirSync(unlockEnhanceDir, { recursive: true });
    fs.mkdirSync(stateEnhanceDir, { recursive: true });

    const nowMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const setAgeDays = (p, days) => {
      const sec = Math.floor((nowMs - days * 86400000) / 1000);
      fs.utimesSync(p, sec, sec);
    };

    // 1. Real preinstall snapshots inside backups/snapshots/ (4 files -> keep latest 2, expire oldest 2)
    const snapFiles = [
      { name: 'app-2.38.0-preinstall-2026-12-01-aaaa1111.asar', ageDays: 25 },
      { name: 'app-2.39.0-preinstall-2026-12-08-bbbb2222.asar', ageDays: 18 },
      { name: 'app-2.40.0-preinstall-2026-12-18-cccc3333.asar', ageDays: 8 },
      { name: 'app-2.41.0-preinstall-2026-12-25-dddd4444.asar', ageDays: 1 }
    ];
    for (const s of snapFiles) {
      const fp = path.join(snapshotsDir, s.name);
      fs.writeFileSync(fp, 'S'.repeat(4096), 'utf8');
      setAgeDays(fp, s.ageDays);
    }

    // 2. Active *.orig.bak in BOTH backups/context-unlock/enhance AND stateDir/enhance (MUST NEVER BE DELETED)
    const unlockOrigBak = path.join(unlockEnhanceDir, 'antigravity.exe.orig.bak');
    const unlockSupersededTmp = path.join(unlockEnhanceDir, 'antigravity.exe.orig.bak.tmp');
    const stateOrigBak = path.join(stateEnhanceDir, 'main.js.orig.bak');
    fs.writeFileSync(unlockOrigBak, 'ACTIVE_UNLOCK_BACKUP', 'utf8');
    fs.writeFileSync(unlockSupersededTmp, 'STALE_TEMP_BACKUP', 'utf8');
    fs.writeFileSync(stateOrigBak, 'ACTIVE_STATE_BACKUP', 'utf8');
    setAgeDays(unlockOrigBak, 30);
    setAgeDays(unlockSupersededTmp, 30);
    setAgeDays(stateOrigBak, 30);

    // 3. Stale backups/private-before-* (>14d -> expired) vs recent backups/private-before-* (<=14d -> protected)
    const stalePrivateDir = path.join(backupsDir, 'private-before-20261201');
    const freshPrivateDir = path.join(backupsDir, 'private-before-20261222');
    fs.mkdirSync(stalePrivateDir, { recursive: true });
    fs.mkdirSync(freshPrivateDir, { recursive: true });
    const staleInner = path.join(stalePrivateDir, 'state.json');
    const freshInner = path.join(freshPrivateDir, 'state.json');
    fs.writeFileSync(staleInner, '{"old":true}', 'utf8');
    fs.writeFileSync(freshInner, '{"fresh":true}', 'utf8');
    setAgeDays(staleInner, 25);
    setAgeDays(stalePrivateDir, 25);
    setAgeDays(freshInner, 4);
    setAgeDays(freshPrivateDir, 4);

    // Scan and verify roots + classification
    const scan = storageRetention.scanRetentionCandidates({
      agDir: ws.agDir,
      stateDir: ws.stateDir,
      nowMs
    });
    assert.equal(scan.ok, true);
    assert.ok(
      scan.roots.enhanceDirs.includes(path.resolve(unlockEnhanceDir)),
      'roots.enhanceDirs must include backups/context-unlock/enhance'
    );
    assert.ok(
      scan.roots.enhanceDirs.includes(path.resolve(stateEnhanceDir)),
      'roots.enhanceDirs must include stateDir/enhance'
    );

    const expPaths = new Set(
      scan.subcategories.expiredHostBackups.items.map((it) => path.resolve(it.path))
    );
    assert.equal(
      expPaths.has(path.resolve(snapshotsDir, snapFiles[0].name)),
      true,
      'Oldest snapshot #1 must be marked expired'
    );
    assert.equal(
      expPaths.has(path.resolve(snapshotsDir, snapFiles[1].name)),
      true,
      'Second-oldest snapshot #2 must be marked expired'
    );
    assert.equal(
      expPaths.has(path.resolve(snapshotsDir, snapFiles[2].name)),
      false,
      'Latest-2 snapshot #3 must be protected'
    );
    assert.equal(
      expPaths.has(path.resolve(snapshotsDir, snapFiles[3].name)),
      false,
      'Latest snapshot #4 must be protected'
    );
    assert.equal(
      expPaths.has(path.resolve(unlockOrigBak)),
      false,
      'Active backups/context-unlock/enhance/*.orig.bak must NEVER be marked expired'
    );
    assert.equal(
      expPaths.has(path.resolve(stateOrigBak)),
      false,
      'Active stateDir/enhance/*.orig.bak must NEVER be marked expired'
    );
    assert.equal(
      expPaths.has(path.resolve(unlockSupersededTmp)),
      true,
      'Superseded *.orig.bak.tmp artifact should be eligible'
    );
    assert.equal(
      expPaths.has(path.resolve(stalePrivateDir)),
      true,
      'private-before-* older than 14 days must be marked expired'
    );
    assert.equal(
      expPaths.has(path.resolve(freshPrivateDir)),
      false,
      'private-before-* within 14 days must remain protected'
    );

    // Active *.orig.bak in both enhance locations MUST appear as locked protected core assets
    const protectedSet = new Set(scan.protectedPaths.map((p) => path.resolve(p)));
    assert.equal(protectedSet.has(path.resolve(unlockOrigBak)), true);
    assert.equal(protectedSet.has(path.resolve(stateOrigBak)), true);
    assert.throws(
      () =>
        safeDeleteGuard.assertNotProtectedCoreAsset(unlockOrigBak, {
          protectedPaths: scan.protectedPaths
        }),
      (err) => err && err.code === safeDeleteGuard.ERR_PROTECTED_ASSET_BLOCKED
    );

    // Execute preview -> commit and verify disk end-state
    const guard = safeDeleteGuard.createSafeDeleteGuard();
    const prev = storageRetention.previewRetentionCleanup(
      { subcategories: ['expiredHostBackups'] },
      { agDir: ws.agDir, stateDir: ws.stateDir, nowMs, safeDeleteGuard: guard }
    );
    assert.equal(prev.ok, true);
    const execRes = storageRetention.executeRetentionCleanup(
      {
        confirmed: true,
        subcategories: ['expiredHostBackups'],
        confirmToken: prev.confirmToken,
        expectedFingerprint: prev.fingerprint
      },
      { agDir: ws.agDir, stateDir: ws.stateDir, nowMs, safeDeleteGuard: guard }
    );
    assert.equal(execRes.ok, true, `Real backup layout cleanup failed: ${JSON.stringify(execRes)}`);

    assert.equal(fs.existsSync(path.join(snapshotsDir, snapFiles[0].name)), false);
    assert.equal(fs.existsSync(path.join(snapshotsDir, snapFiles[1].name)), false);
    assert.equal(fs.existsSync(path.join(snapshotsDir, snapFiles[2].name)), true);
    assert.equal(fs.existsSync(path.join(snapshotsDir, snapFiles[3].name)), true);
    assert.equal(
      fs.existsSync(unlockOrigBak),
      true,
      'Active backups/context-unlock/enhance/*.orig.bak must survive cleanup'
    );
    assert.equal(
      fs.existsSync(stateOrigBak),
      true,
      'Active stateDir/enhance/*.orig.bak must survive cleanup'
    );
    assert.equal(fs.existsSync(unlockSupersededTmp), false);
    assert.equal(
      fs.existsSync(stalePrivateDir),
      false,
      'Stale private-before-* (>14d) must be removed'
    );
    assert.equal(
      fs.existsSync(freshPrivateDir),
      true,
      'Fresh private-before-* (<=14d) must survive cleanup'
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Defect 3: ledger prune-test-pollution (dry-run default, protects real accounts/calls, gzip rollback, unblocks I-2) & Strategy A --reference-backup fidelity', () => {
  const ws = makeTempWorkspace('acv-defect3-recovery-');
  try {
    const realEmail = 'real.owner@real-company.io';
    const realScope = accountsMod.buildAccountScopeKey(realEmail);
    const synAliceScope = accountsMod.buildAccountScopeKey('alice@example.com');
    const synBobScope = accountsMod.buildAccountScopeKey('bob@example.com');
    const customSyntheticScope = 'acct_synthetic_custom99';
    const otherForeignScope = accountsMod.buildAccountScopeKey('other.foreign@not-real.invalid');
    const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);

    // Write single real account state store
    const accountsState = {
      version: 2,
      activeEmail: realEmail,
      accounts: {
        [realEmail]: { email: realEmail, accountScopeKey: realScope, addedAt: nowMs - 5 * 86400000 }
      },
      accountSessions: [
        {
          email: realEmail,
          accountScopeKey: realScope,
          source: 'desktop',
          startAtMs: nowMs - 2 * 86400000,
          lastVerifiedAtMs: nowMs,
          endAtMs: nowMs
        }
      ],
      deletedAccounts: {},
      accountTopology: {
        everHadMultipleAccounts: false,
        distinctRealEmails: [realEmail],
        switchEventCount: 0,
        deletedScopeKeys: []
      }
    };
    fs.writeFileSync(
      path.join(ws.stateDir, 'accounts_state_v1.json'),
      JSON.stringify(accountsState, null, 2),
      'utf8'
    );

    // Seed SQLite ledger: 2 already-attributed recent calls + 10 historical unattributed (present as session_window_verified in bak-pre-elv89) + 6 older unattributed
    const calls = [];
    const bakCalls = {};
    for (let i = 0; i < 2; i += 1) {
      calls.push({
        callId: `recent-${i}`,
        cascadeId: `cas-recent-${i}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: nowMs - 3600000 + i * 1000,
        model: 'gemini-2.5-pro',
        accountScopeKey: realScope,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 500,
        cacheReadTokens: 200,
        outputTokens: 100,
        totalTokens: 800,
        apiValueUSD: 0.005
      });
    }
    for (let i = 0; i < 10; i += 1) {
      const cid = `ref-verified-${i}`;
      const ts = nowMs - 25 * 86400000 + i * 60000;
      calls.push({
        callId: cid,
        cascadeId: `cas-ref-${i}`,
        stepIndex: i,
        source: 'desktop',
        responseId: `resp-ref-${i}`,
        timestamp: ts,
        model: 'gemini-2.5-pro',
        accountScopeKey: null,
        accountAttributionConfidence: 'unattributed',
        unattributedReason: 'outside_verified_window',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 200,
        totalTokens: 1700,
        apiValueUSD: 0.01
      });
      bakCalls[cid] = {
        callId: cid,
        source: 'desktop',
        responseId: `resp-ref-${i}`,
        accountScopeKey: realScope,
        accountAttributionConfidence: 'session_window_verified',
        accountAttributionEvidence: 'host_user_status_window'
      };
    }
    // Include one backup record belonging to a DIFFERENT scope — must NOT be trusted as verified for realScope
    bakCalls['older-0'] = {
      callId: 'older-0',
      source: 'desktop',
      accountScopeKey: synAliceScope,
      accountAttributionConfidence: 'session_window_verified'
    };
    for (let i = 0; i < 6; i += 1) {
      const cid = `older-${i}`;
      const ts = nowMs - 35 * 86400000 + i * 60000;
      calls.push({
        callId: cid,
        cascadeId: `cas-old-${i}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: ts,
        model: 'gemini-2.5-pro',
        accountScopeKey: null,
        accountAttributionConfidence: 'unattributed',
        unattributedReason: 'before_account_tracking',
        inputTokens: 400,
        cacheReadTokens: 100,
        outputTokens: 50,
        totalTokens: 550,
        apiValueUSD: 0.003
      });
    }
    const sqlitePath = seedSqliteLedger(ws.ledgerPath, calls);

    // Write pre-migration reference backup (bak-pre-elv89)
    const refBackupPath = path.join(ws.agDir, 'pricing_ledger_v1.json.bak-pre-elv89-v4');
    fs.writeFileSync(refBackupPath, JSON.stringify({ version: '1.0.0', calls: bakCalls }), 'utf8');

    // Inject quota table rows for real account + known synthetic test scopes + custom scope
    const db = new DatabaseSync(sqlitePath);
    try {
      const insSlot = db.prepare(`
        INSERT INTO quota_slot_ledger (
          account_scope_key, pool_key, window_key, day_ymd, slot_idx,
          sample_count, consumed_pp, reset_crossed, updated_at_ms
        ) VALUES (?, 'shared_gemini_main', '5h', '2026-12-19', 1, 2, 10.5, 0, ?)
      `);
      const insSnap = db.prepare(`
        INSERT INTO quota_boundary_snapshots (
          account_scope_key, pool_key, window_key, day_ymd, slot_idx,
          trigger_kind, sampled_at_ms, remaining_fraction, source
        ) VALUES (?, 'shared_gemini_main', '5h', '2026-12-19', 1, 'poll', ?, 0.9, 'live')
      `);
      const insCur = db.prepare(`
        INSERT INTO quota_ledger_cursors (
          account_scope_key, pool_key, window_key, last_ts_ms, last_fraction
        ) VALUES (?, 'shared_gemini_main', '5h', ?, 0.9)
      `);
      for (const sk of [realScope, synAliceScope, synBobScope, customSyntheticScope]) {
        insSlot.run(sk, nowMs);
        insSnap.run(sk, nowMs);
        insCur.run(sk, nowMs);
      }
      // Also test that an unattributed/unknown scope that has NO calls isn't auto-pruned unless explicitly requested
      insSlot.run(otherForeignScope, nowMs);
    } finally {
      db.close();
    }

    // 1. Before pruning, I-2 MUST block single-account claim
    const blockedBefore = collector.evaluateSingleAccountClaimEligibility({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(blockedBefore.eligible, false);
    assert.ok(
      blockedBefore.failedChecks.some((c) =>
        c.includes('quota_slot_ledger_contains_other_accounts')
      )
    );

    // 2. Attempting to prune real account scope key MUST fail-closed with ERR_REAL_ACCOUNT_PRUNE_BLOCKED
    const blockedRealPrune = collector.pruneQuotaLedgerTestPollution({
      agDir: ws.agDir,
      stateDir: ws.stateDir,
      scopeKeys: [realScope],
      dryRun: false
    });
    assert.equal(blockedRealPrune.ok, false);
    assert.equal(blockedRealPrune.code, 'ERR_REAL_ACCOUNT_PRUNE_BLOCKED');

    // 3. Dry-run by default: identifies known @example.com test scopes, leaves unknown foreign scopes untouched, mutates 0 rows
    const dryPrune = collector.pruneQuotaLedgerTestPollution({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(dryPrune.ok, true);
    assert.equal(dryPrune.dryRun, true);
    assert.deepEqual(dryPrune.prunedScopeKeys.sort(), [synAliceScope, synBobScope].sort());
    assert.equal(dryPrune.rowCounts.quota_slot_ledger, 2);
    assert.equal(dryPrune.rowCounts.quota_boundary_snapshots, 2);
    assert.equal(dryPrune.rowCounts.quota_ledger_cursors, 2);
    assert.ok(dryPrune.preservedRealScopeKeys.includes(realScope));
    assert.ok(dryPrune.unmatchedForeignScopeKeys.includes(customSyntheticScope));
    assert.equal(dryPrune.deltaRollbackPath, null);

    // 4. Execute via CLI: first prune known @example.com scopes, verify gzip rollback backup & lossless restore
    const cliPath = path.join(__dirname, '..', 'cli.js');
    const runCli = (args) =>
      spawnSync(process.execPath, [cliPath, ...args], {
        encoding: 'utf8',
        timeout: 15000,
        env: {
          ...process.env,
          ACV_TEST_SANDBOX_ROOT: ws.root,
          ACV_BLOCK_PROD_WRITES: '1',
          AG_METER_STATE_DIR: ws.stateDir
        }
      });

    const cliPruneKnown = runCli([
      'ledger',
      'prune-test-pollution',
      '--confirm',
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      cliPruneKnown.status,
      0,
      `prune-test-pollution failed: ${cliPruneKnown.stdout} ${cliPruneKnown.stderr}`
    );
    const pruneKnownJson = JSON.parse(cliPruneKnown.stdout);
    assert.equal(pruneKnownJson.ok, true);
    assert.equal(pruneKnownJson.dryRun, false);
    assert.equal(pruneKnownJson.rowCounts.total, 6);
    assert.ok(pruneKnownJson.deltaRollbackPath && fs.existsSync(pruneKnownJson.deltaRollbackPath));

    // Rollback the pruned quota pollution rows via ledger rollback and confirm full restoration
    const cliRollbackQuota = runCli([
      'ledger',
      'rollback',
      pruneKnownJson.deltaRollbackPath,
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      cliRollbackQuota.status,
      0,
      `quota rollback failed: ${cliRollbackQuota.stdout} ${cliRollbackQuota.stderr}`
    );
    const rbQuotaJson = JSON.parse(cliRollbackQuota.stdout);
    assert.equal(rbQuotaJson.ok, true);
    assert.equal(rbQuotaJson.restoredCount, 6);

    // Now prune all synthetic scopes (both known @example.com and caller-verified foreign hashes) cleanly
    const cliPruneAll = runCli([
      'ledger',
      'prune-test-pollution',
      '--confirm',
      '--scope-keys',
      [synAliceScope, synBobScope, customSyntheticScope, otherForeignScope].join(','),
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      cliPruneAll.status,
      0,
      `prune explicit scopes failed: ${cliPruneAll.stdout} ${cliPruneAll.stderr}`
    );
    const pruneAllJson = JSON.parse(cliPruneAll.stdout);
    assert.equal(pruneAllJson.ok, true);
    assert.equal(pruneAllJson.rowCounts.total, 10);

    // Real account rows MUST remain 100% intact across all 3 quota tables
    const dbVerifyReal = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      for (const tbl of ['quota_slot_ledger', 'quota_boundary_snapshots', 'quota_ledger_cursors']) {
        const rows = dbVerifyReal.prepare(`SELECT account_scope_key FROM ${tbl}`).all();
        assert.deepEqual(
          rows.map((r) => r.account_scope_key),
          [realScope],
          `Only real account row should remain in ${tbl}`
        );
      }
    } finally {
      dbVerifyReal.close();
    }

    // 5. Strategy A recovery via CLI with --reference-backup: 10 restored as session_window_verified, 6 as single_account_inferred
    const cliClaimDry = runCli([
      'ledger',
      'claim-single-account',
      '--dry-run',
      '--reference-backup',
      refBackupPath,
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      cliClaimDry.status,
      0,
      `claim dry-run failed: ${cliClaimDry.stdout} ${cliClaimDry.stderr}`
    );
    const claimDryJson = JSON.parse(cliClaimDry.stdout);
    assert.equal(claimDryJson.ok, true);
    assert.equal(claimDryJson.dryRun, true);
    assert.equal(claimDryJson.restoredFromReferenceBackupCount, 10);
    assert.equal(claimDryJson.verifiedWindowRecoverableCount, 10);
    assert.equal(claimDryJson.singleAccountInferredCount, 6);
    assert.equal(claimDryJson.totalClaimableCount, 16);

    const cliClaimCommit = runCli([
      'ledger',
      'claim-single-account',
      '--confirm',
      '--reference-backup',
      refBackupPath,
      '--ag-dir',
      ws.agDir,
      '--state-dir',
      ws.stateDir,
      '--json'
    ]);
    assert.equal(
      cliClaimCommit.status,
      0,
      `claim commit failed: ${cliClaimCommit.stdout} ${cliClaimCommit.stderr}`
    );
    const claimCommitJson = JSON.parse(cliClaimCommit.stdout);
    assert.equal(claimCommitJson.ok, true);
    assert.equal(claimCommitJson.dryRun, false);
    assert.equal(claimCommitJson.restoredFromReferenceBackupCount, 10);
    assert.equal(claimCommitJson.singleAccountInferredCount, 6);
    assert.ok(
      claimCommitJson.deltaRollbackPath && fs.existsSync(claimCommitJson.deltaRollbackPath)
    );

    const dbCheckClaim = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const refVerifiedCount = dbCheckClaim
        .prepare(
          "SELECT COUNT(*) AS n FROM calls WHERE call_key LIKE 'ref-verified-%' AND account_scope_key = ? AND payload LIKE '%\"session_window_verified\"%'"
        )
        .get(realScope).n;
      const olderInferredCount = dbCheckClaim
        .prepare(
          "SELECT COUNT(*) AS n FROM calls WHERE call_key LIKE 'older-%' AND account_scope_key = ? AND payload LIKE '%\"single_account_inferred\"%'"
        )
        .get(realScope).n;
      assert.equal(
        refVerifiedCount,
        10,
        'All 10 reference-backed records must be restored with session_window_verified'
      );
      assert.equal(
        olderInferredCount,
        6,
        'All 6 remaining records (including older-0 whose backup belonged to a foreign scope) must be marked single_account_inferred'
      );
    } finally {
      dbCheckClaim.close();
    }

    // Rollback Strategy A claim losslessly
    const rbClaim = collector.rollbackLedgerRepairDelta(claimCommitJson.deltaRollbackPath, {
      ledgerPath: ws.ledgerPath
    });
    assert.equal(rbClaim.ok, true);
    assert.equal(rbClaim.restoredCount, 16);
  } finally {
    rmSafe(ws.root);
  }
});

test('Review hardening: junctioned agDir orphan discovery & batch discovery, canonical protected-path bypass defense, empty stale private-before dir, selective test-email pruning, I-2 bounds/calls/snapshots checks, and zero-write claim dry-run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-review-hardening-'));
  try {
    // 1. Junctioned agDir orphan discovery + orphan cleanup + child brain/ symlink defense + batch discovery
    const realAgDir = path.join(root, 'real-appdata');
    const homeDir = path.join(root, 'home');
    const geminiDir = path.join(homeDir, '.gemini');
    const linkedAgDir = path.join(geminiDir, 'antigravity');
    const stateDir = path.join(root, 'state');
    const liveCid = '11111111-1111-4111-8111-111111111111';
    const orphanCid = '22222222-2222-4222-8222-222222222222';
    fs.mkdirSync(path.join(realAgDir, 'brain', liveCid, '.system_generated', 'logs'), {
      recursive: true
    });
    fs.mkdirSync(path.join(realAgDir, 'conversations'), { recursive: true });
    fs.mkdirSync(geminiDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(realAgDir, 'brain', liveCid, '.system_generated', 'logs', 'step.log'),
      'temp',
      'utf8'
    );
    fs.symlinkSync(realAgDir, linkedAgDir, process.platform === 'win32' ? 'junction' : 'dir');

    // Seed live + orphan session statuses under junctioned agDir
    fs.writeFileSync(
      path.join(realAgDir, 'session_status_v1.json'),
      JSON.stringify({
        version: 1,
        entries: {
          [liveCid]: { status: 'in_progress', source: 'manual', updatedAt: Date.now() },
          [orphanCid]: { status: 'completed', source: 'manual', updatedAt: Date.now() }
        }
      }),
      'utf8'
    );

    const storageStats = require('../lib/meter-session-storage-stats');
    const guard = safeDeleteGuard.createSafeDeleteGuard();
    const scanner = storageStats.createSessionStorageScanner({
      appDataDir: linkedAgDir,
      stateDir,
      safeDeleteGuard: guard,
      persistThrottleMs: 0
    });

    // Orphan preview on junctioned agDir MUST succeed reliably (not fail with SYMLINK_APP_ROOT)
    const orphanPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'orphans'
    });
    assert.equal(
      orphanPrev.ok,
      true,
      `Junctioned agDir orphan preview must succeed: ${JSON.stringify(orphanPrev)}`
    );
    assert.equal(orphanPrev.itemCount, 1);
    assert.equal(orphanPrev.affectedSessions[0].id, orphanCid);

    const orphanReclaim = await scanner.reclaimSessionStatuses({
      mode: 'orphans',
      confirmed: true,
      requireConfirmToken: true,
      confirmToken: orphanPrev.confirmToken,
      expectedFingerprint: orphanPrev.fingerprint
    });
    assert.equal(orphanReclaim.ok, true);
    assert.equal(orphanReclaim.removedCount, 1);
    const remainingStatuses = JSON.parse(
      fs.readFileSync(path.join(realAgDir, 'session_status_v1.json'), 'utf8')
    );
    assert.ok(remainingStatuses.entries[liveCid], 'Live session status must be preserved');
    assert.equal(
      remainingStatuses.entries[orphanCid],
      undefined,
      'Orphan session status must be removed'
    );

    // Child symlink under junctioned agDir (e.g. brain/ -> outside) MUST still fail closed
    const realAgDirBadBrain = path.join(root, 'real-appdata-bad-brain');
    const linkedBadAgDir = path.join(root, 'linked-bad-ag');
    const outsideDir = path.join(root, 'outside-evil');
    fs.mkdirSync(realAgDirBadBrain, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(
      outsideDir,
      path.join(realAgDirBadBrain, 'brain'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    fs.symlinkSync(
      realAgDirBadBrain,
      linkedBadAgDir,
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const badBrainScanner = storageStats.createSessionStorageScanner({
      appDataDir: linkedBadAgDir,
      stateDir: path.join(root, 'state-bad'),
      safeDeleteGuard: guard,
      persistThrottleMs: 0
    });
    const badBrainPrev = await badBrainScanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'orphans'
    });
    assert.equal(
      badBrainPrev.ok,
      false,
      'Child brain/ symlink under junctioned agDir MUST be blocked'
    );

    // Batch discovery recognizes junctioned ~/.gemini/antigravity root
    const sessionBatch = require('../lib/meter-session-batch');
    const discoveredBatchDirs = sessionBatch.resolveBatchAppDataDirs({
      wslHomes: [homeDir],
      includeWsl: true,
      appDataDirs: []
    });
    assert.ok(
      discoveredBatchDirs.some(
        (d) => path.resolve(d).toLowerCase() === path.resolve(linkedAgDir).toLowerCase()
      ),
      `Batch auto-discovery must include junctioned agDir root, got ${JSON.stringify(discoveredBatchDirs)}`
    );

    // 2. Canonical protected-path bypass defense across junctioned backupsDir + empty stale private-before-* dir + junctioned enhanceDir
    const realBackupsDir = path.join(root, 'real-backups');
    const linkedBackupsDir = path.join(root, 'linked-backups');
    const realEnhDir = path.join(root, 'real-enhance-target');
    const linkedEnhDir = path.join(root, 'linked-enhance');
    fs.mkdirSync(path.join(realBackupsDir, 'snapshots'), { recursive: true });
    fs.mkdirSync(realEnhDir, { recursive: true });
    fs.symlinkSync(
      realBackupsDir,
      linkedBackupsDir,
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    fs.symlinkSync(realEnhDir, linkedEnhDir, process.platform === 'win32' ? 'junction' : 'dir');

    const nowMs = Date.UTC(2026, 11, 26, 12, 0, 0);
    const keepSnapReal = path.join(realBackupsDir, 'snapshots', 'app-1.1.87-preinstall-100.asar');
    fs.writeFileSync(keepSnapReal, 'protected-snap', 'utf8');
    const emptyStaleDir = path.join(realBackupsDir, 'private-before-20261101-empty');
    fs.mkdirSync(emptyStaleDir, { recursive: true });
    const oldDt = new Date(nowMs - 20 * 86400000);
    fs.utimesSync(emptyStaleDir, oldDt, oldDt);

    const activeEnhReal = path.join(realEnhDir, 'main.js.orig.bak');
    fs.writeFileSync(activeEnhReal, 'active-enhance', 'utf8');

    const scan = storageRetention.scanRetentionCandidates({
      agDir: linkedAgDir,
      stateDir,
      backupsDir: linkedBackupsDir,
      enhanceDir: linkedEnhDir,
      nowMs
    });
    // Canonical path of kept snapshot MUST be rejected even though scan ran against linkedBackupsDir
    assert.throws(
      () =>
        safeDeleteGuard.assertNotProtectedCoreAsset(keepSnapReal, {
          protectedPaths: scan.protectedPaths,
          backupsDir: linkedBackupsDir
        }),
      (err) => err && err.code === safeDeleteGuard.ERR_PROTECTED_ASSET_BLOCKED,
      'Canonical realpath of protected host backup under junctioned backupsDir must be blocked'
    );
    // Active enhance/*.orig.bak inside junctioned enhanceDir MUST be protected
    assert.ok(
      scan.protectedPaths.some(
        (p) => path.resolve(p).toLowerCase() === path.resolve(activeEnhReal).toLowerCase()
      ),
      'Active *.orig.bak under junctioned enhanceDir must remain protected'
    );
    // Empty stale private-before-* dir (>14d) MUST count as >= 1 item and be cleanly deleted
    const emptyPrev = storageRetention.previewRetentionCleanup(
      { subcategories: ['expiredHostBackups'], nowMs },
      {
        agDir: linkedAgDir,
        stateDir,
        backupsDir: linkedBackupsDir,
        enhanceDir: linkedEnhDir,
        safeDeleteGuard: guard,
        nowMs
      }
    );
    assert.equal(emptyPrev.ok, true);
    assert.ok(
      emptyPrev.itemCount >= 1,
      `Empty stale private-before dir must have itemCount >= 1, got ${emptyPrev.itemCount}`
    );
    const emptyExec = storageRetention.executeRetentionCleanup(
      {
        confirmed: true,
        subcategories: ['expiredHostBackups'],
        confirmToken: emptyPrev.confirmToken,
        expectedFingerprint: emptyPrev.fingerprint,
        nowMs
      },
      {
        agDir: linkedAgDir,
        stateDir,
        backupsDir: linkedBackupsDir,
        enhanceDir: linkedEnhDir,
        safeDeleteGuard: guard,
        nowMs
      }
    );
    assert.equal(emptyExec.ok, true);
    assert.equal(
      fs.existsSync(emptyStaleDir),
      false,
      'Empty stale private-before dir should be removed'
    );
    assert.equal(fs.existsSync(keepSnapReal), true);
    assert.equal(fs.existsSync(activeEnhReal), true);

    // 3. Collector Defect 3 hardening:
    //    (a) pruneQuotaLedgerTestPollution with explicit scopeKeys + testEmails MUST NOT widen to unrelated built-in emails
    //    (b) evaluateSingleAccountClaimEligibility blocks on foreign accountHistoryBounds, quota_boundary_snapshots, and calls
    //    (c) claimSingleAccountUnattributedHistory({ dryRun: true }) writes ZERO .lock file
    const ws = makeTempWorkspace('acv-review-d3-');
    try {
      const realEmail = 'sole.owner@corp.example.org';
      const realScope = accountsMod.buildAccountScopeKey(realEmail);
      const aliceScope = accountsMod.buildAccountScopeKey('alice@example.com'); // built-in synthetic
      const customEmail = 'custom.one@example.test';
      const customEmailScope = accountsMod.buildAccountScopeKey(customEmail);
      const customExplicitScope = 'acct_deadbeef00001111';

      const mgr = accountsMod.createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir });
      const st = mgr.loadStore();
      st.activeEmail = realEmail;
      st.accounts[realEmail] = { email: realEmail, accountScopeKey: realScope };
      st.accountSessions = [
        {
          email: realEmail,
          accountScopeKey: realScope,
          source: 'desktop',
          startAtMs: nowMs - 86400000,
          lastVerifiedAtMs: nowMs,
          endAtMs: nowMs
        }
      ];
      mgr.saveStore(st);

      const sqlitePath = seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'unattr-1',
          cascadeId: 'cas-1',
          stepIndex: 0,
          source: 'desktop',
          timestamp: nowMs - 10 * 86400000,
          model: 'gemini-2.5-pro',
          accountScopeKey: null,
          accountAttributionConfidence: 'unattributed',
          unattributedReason: 'before_account_tracking',
          inputTokens: 100,
          cacheReadTokens: 0,
          outputTokens: 50,
          totalTokens: 150,
          apiValueUSD: 0.001
        }
      ]);

      const db = new DatabaseSync(sqlitePath);
      try {
        const insSlot = db.prepare(`
          INSERT INTO quota_slot_ledger (
            account_scope_key, pool_key, window_key, day_ymd, slot_idx,
            sample_count, consumed_pp, reset_crossed, updated_at_ms
          ) VALUES (?, 'shared_gemini_main', '5h', '2026-12-20', 1, 1, 5.0, 0, ?)
        `);
        const insSnap = db.prepare(`
          INSERT INTO quota_boundary_snapshots (
            account_scope_key, pool_key, window_key, day_ymd, slot_idx,
            trigger_kind, sampled_at_ms, remaining_fraction, source
          ) VALUES (?, 'shared_gemini_main', '5h', '2026-12-20', 1, 'poll', ?, 0.9, 'live')
        `);
        for (const sk of [realScope, aliceScope, customEmailScope, customExplicitScope]) {
          insSlot.run(sk, nowMs);
          insSnap.run(sk, nowMs);
        }
      } finally {
        db.close();
      }

      // (a) Passing BOTH scopeKeys and testEmails must prune ONLY those two, NOT unrelated built-in alice@example.com
      const selectiveDry = collector.pruneQuotaLedgerTestPollution({
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        scopeKeys: [customExplicitScope],
        testEmails: [customEmail],
        dryRun: true
      });
      assert.equal(selectiveDry.ok, true);
      assert.deepEqual(
        selectiveDry.prunedScopeKeys.sort(),
        [customEmailScope, customExplicitScope].sort(),
        'Explicit scopeKeys + testEmails MUST NOT widen pruning to unrelated built-in test emails'
      );
      assert.ok(selectiveDry.unmatchedForeignScopeKeys.includes(aliceScope));

      // Clear all synthetic rows so we can test I-2 checks & zero-write dryRun
      const cleanAll = collector.pruneQuotaLedgerTestPollution({
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        scopeKeys: [aliceScope, customEmailScope, customExplicitScope],
        dryRun: false
      });
      assert.equal(cleanAll.ok, true);

      // (c) claimSingleAccountUnattributedHistory({ dryRun: true }) MUST NOT create a .lock file on disk
      const lockPath = `${ws.ledgerPath}.lock`;
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
      const dryClaim = collector.claimSingleAccountUnattributedHistory({
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        dryRun: true
      });
      assert.equal(dryClaim.ok, true);
      assert.equal(dryClaim.totalClaimableCount, 1);
      assert.equal(
        fs.existsSync(lockPath),
        false,
        'claimSingleAccountUnattributedHistory dry-run must not write .lock file'
      );

      // (b1) I-2 blocks when accountHistoryBounds contains a foreign account
      const boundsBlocked = collector.evaluateSingleAccountClaimEligibility({
        agDir: ws.agDir,
        stateDir: ws.stateDir,
        store: {
          accounts: { [realEmail]: { email: realEmail, accountScopeKey: realScope } },
          deletedAccounts: {},
          accountSessions: st.accountSessions,
          accountHistoryBounds: {
            [realScope]: { email: realEmail },
            acct_9999888877776666: { email: 'former@other.org' }
          }
        }
      });
      assert.equal(boundsBlocked.eligible, false);
      assert.ok(
        boundsBlocked.failedChecks.some((c) =>
          c.includes('account_history_bounds_contains_other_account')
        )
      );

      // (b2) I-2 blocks when quota_boundary_snapshots alone contains a foreign account
      const dbSnap = new DatabaseSync(sqlitePath);
      try {
        dbSnap
          .prepare(
            `
          INSERT INTO quota_boundary_snapshots (
            account_scope_key, pool_key, window_key, day_ymd, slot_idx,
            trigger_kind, sampled_at_ms, remaining_fraction, source
          ) VALUES ('acct_foreignsnap1234', 'shared_gemini_main', '5h', '2026-12-20', 2, 'poll', ?, 0.8, 'live')
        `
          )
          .run(nowMs);
      } finally {
        dbSnap.close();
      }
      const snapBlocked = collector.evaluateSingleAccountClaimEligibility({
        agDir: ws.agDir,
        stateDir: ws.stateDir
      });
      assert.equal(snapBlocked.eligible, false);
      assert.ok(
        snapBlocked.failedChecks.some((c) =>
          c.includes('quota_boundary_snapshots_contains_other_accounts')
        )
      );

      // Remove foreign snapshot and test (b3) calls table containing foreign attributed account
      const dbCalls = new DatabaseSync(sqlitePath);
      try {
        dbCalls
          .prepare(
            "DELETE FROM quota_boundary_snapshots WHERE account_scope_key = 'acct_foreignsnap1234'"
          )
          .run();
        dbCalls
          .prepare(
            `
          INSERT INTO calls (call_key, source, account_scope_key, date, timestamp, model_exact_id, payload)
          VALUES ('foreign-call-1', 'desktop', 'acct_foreigncall5678', '2026-12-20', ?, 'gemini-2.5-pro', '{}')
        `
          )
          .run(nowMs);
      } finally {
        dbCalls.close();
      }
      const callBlocked = collector.evaluateSingleAccountClaimEligibility({
        agDir: ws.agDir,
        stateDir: ws.stateDir
      });
      assert.equal(callBlocked.eligible, false);
      assert.ok(
        callBlocked.failedChecks.some((c) => c.includes('calls_table_contains_other_accounts'))
      );
    } finally {
      rmSafe(ws.root);
    }
  } finally {
    rmSafe(root);
  }
});

test('Real-Data Bugs 1-4: partial index EXPLAIN QUERY PLAN, Base64URL Google RPC response_id extraction, legacy v1.1.82 self-heal, forceUnattributed before_account_tracking claim & slimmed accounts_state_v1.json', () => {
  // --- Real-Data Bug 2: extractCanonicalResponseId recognizes bare Base64URL Google RPC IDs & rejects synthetic/UUID/hex/step keys ---
  const realRpcIds = [
    'PdQga5rdId31z7sPsr-QwAY',
    'UNQga-DYOcuy694PqKq10AQ',
    'Y9Qga4G5LpnJ4t4P_pGZ4Qs',
    'quwBa7eRLpW6odAPxqKKsAM',
    'wTECa8iUMJaA6tkPqLCn4Qk',
    'AbCdEfGhIjKlMnOpQrStUvW'
  ];
  for (const rpcId of realRpcIds) {
    assert.equal(
      meterStorage.extractCanonicalResponseId(rpcId, {
        callId: rpcId,
        dateSource: 'transcript',
        responseId: undefined
      }),
      rpcId,
      `Expected real Base64URL RPC ID ${rpcId} to be extracted`
    );
    assert.equal(
      meterStorage.extractCanonicalResponseId(rpcId, {}),
      rpcId,
      `Expected bare Base64URL RPC ID ${rpcId} to be extracted even without metadata`
    );
  }
  // Explicit legacy prefixed formats continue to work
  assert.equal(meterStorage.extractCanonicalResponseId('desktop:resp:abc123', {}), 'abc123');
  assert.equal(meterStorage.extractCanonicalResponseId('resp_abc123456', {}), 'resp_abc123456');
  assert.equal(meterStorage.extractCanonicalResponseId('msg_01XYZ98765', {}), 'msg_01XYZ98765');
  assert.equal(
    meterStorage.extractCanonicalResponseId('chatcmpl-987654321', {}),
    'chatcmpl-987654321'
  );
  assert.equal(
    meterStorage.extractCanonicalResponseId('step#0', { responseId: 'explicit-resp-1' }),
    'explicit-resp-1'
  );

  // Negative cases MUST return null
  const nonRpcKeys = [
    ['550e8400-e29b-41d4-a716-446655440000', {}], // UUID
    ['1234567890123456789012', {}], // pure digits
    ['0123456789abcdef01234567', {}], // pure lowercase hex
    ['A1b2C3d4E5f6A1b2C3d4E5f6', {}], // mixed-case pure hex
    ['PdQga5rdId31z7sPsr-QwAY#0', { callId: 'PdQga5rdId31z7sPsr-QwAY#0' }], // step suffix
    ['cas-1234567890abcdef#1@2', { callId: 'cas-1234567890abcdef#1@2' }], // step + occ suffix
    ['cli:session:PdQga5rdId31z7sPsr-QwAY', {}], // colon-delimited synthetic
    ['pipe|PdQga5rdId31z7sPsr-QwAY', {}], // pipe-delimited synthetic
    ['test_real_desktop_response_001', {}], // lowercase synthetic
    ['ALL_UPPERCASE_SYNTHETIC_123', {}], // uppercase synthetic
    ['call_AbCdEfGh1234567890', {}], // synthetic prefix
    ['shortAb12', {}], // < 18 chars
    ['PdQga5rdId31z7sPsr-QwAY', { cascadeId: 'PdQga5rdId31z7sPsr-QwAY' }] // equals cascadeId
  ];
  for (const [k, obj] of nonRpcKeys) {
    assert.equal(
      meterStorage.extractCanonicalResponseId(k, obj),
      null,
      `Non-RPC key ${k} must NOT be misclassified as response_id`
    );
  }

  const ws = makeTempWorkspace('acv-realdata-bugs-');
  try {
    const ownerEmail = 'real.owner@prod-example.io';
    const ownerScope = accountsMod.buildAccountScopeKey(ownerEmail);
    const baseTs = Date.UTC(2026, 11, 10, 8, 0, 0);

    // Seed initial v2 DB
    const sqlitePath = seedSqliteLedger(ws.ledgerPath, [
      {
        callId: 'PdQga5rdId31z7sPsr-QwAY',
        cascadeId: 'cas-real-1',
        stepIndex: 1,
        source: 'desktop',
        dateSource: 'transcript',
        timestamp: baseTs,
        date: '2026-12-10',
        model: 'gemini-2.5-pro',
        accountScopeKey: ownerScope,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 1000,
        cacheReadTokens: 500,
        outputTokens: 200,
        totalTokens: 1700,
        costUSD: 0.01
      }
    ]);

    // --- Real-Data Bug 1: EXPLAIN QUERY PLAN must use idx_calls_source_response_uniq ---
    const dbPlan = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const plan1 = dbPlan
        .prepare(`EXPLAIN QUERY PLAN ${meterStorage.SQL_SELECT_CALL_BY_SOURCE_RESPONSE}`)
        .all('desktop', 'PdQga5rdId31z7sPsr-QwAY');
      const planText1 = plan1.map((r) => String(r.detail || '')).join(' | ');
      assert.ok(
        /SEARCH calls USING (?:COVERING )?INDEX idx_calls_source_response_uniq/i.test(planText1),
        `Expected partial index idx_calls_source_response_uniq in query plan, got: ${planText1}`
      );
      const plan2 = dbPlan
        .prepare(
          "EXPLAIN QUERY PLAN SELECT call_key, payload FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''"
        )
        .all('desktop', 'PdQga5rdId31z7sPsr-QwAY');
      const planText2 = plan2.map((r) => String(r.detail || '')).join(' | ');
      assert.ok(
        /SEARCH calls USING INDEX idx_calls_source_response_uniq/i.test(planText2),
        `Expected partial index idx_calls_source_response_uniq for payload query, got: ${planText2}`
      );
    } finally {
      dbPlan.close();
    }

    // --- Real-Data Bug 3: legacy v1.1.82 overwrites schema_version='1' & inserts 336 rows without updating rollup or response_id ---
    const dbLegacy = new DatabaseSync(sqlitePath);
    try {
      const insRaw = dbLegacy.prepare(`
        INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      dbLegacy.exec('BEGIN IMMEDIATE');
      // 334 unique Base64URL RPC rows with NULL response_id
      for (let i = 0; i < 334; i += 1) {
        const suffix = String(i).padStart(4, '0');
        const rpcKey = `UNQga-DYOcuy694PqK${suffix}Q`;
        const ts = baseTs + (i + 1) * 1000;
        const pay = JSON.stringify({
          callId: rpcKey,
          cascadeId: `cas-leg-${i}`,
          stepIndex: 1,
          source: 'desktop',
          dateSource: 'transcript',
          timestamp: ts,
          date: '2026-12-10',
          model: 'gemini-2.5-pro',
          accountScopeKey: ownerScope,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 100,
          cacheReadTokens: 200,
          outputTokens: 50,
          totalTokens: 350,
          costUSD: 0.002
        });
        insRaw.run(
          rpcKey,
          null,
          `cas-leg-${i}`,
          1,
          'desktop',
          ownerScope,
          '2026-12-10',
          ts,
          'gemini-2.5-pro',
          pay
        );
      }
      // 2 duplicate rows whose NULL response_id resolves to the same Base64URL RPC ID (tests DROP INDEX before re-backfill!)
      const dupRpcId = 'Y9Qga4G5LpnJ4t4P_pGZ4Qs';
      insRaw.run(
        dupRpcId,
        null,
        'cas-dup-a',
        1,
        'desktop',
        ownerScope,
        '2026-12-10',
        baseTs + 500000,
        'gemini-2.5-pro',
        JSON.stringify({
          callId: dupRpcId,
          cascadeId: 'cas-dup-a',
          stepIndex: 1,
          source: 'desktop',
          dateSource: 'transcript',
          timestamp: baseTs + 500000,
          date: '2026-12-10',
          model: 'gemini-2.5-pro',
          accountScopeKey: ownerScope,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 100,
          cacheReadTokens: 200,
          outputTokens: 50,
          totalTokens: 350,
          costUSD: 0.002
        })
      );
      insRaw.run(
        'cas-dup-b#1',
        null,
        'cas-dup-b',
        1,
        'desktop',
        ownerScope,
        '2026-12-10',
        baseTs + 500100,
        'gemini-2.5-pro',
        JSON.stringify({
          callId: dupRpcId,
          cascadeId: 'cas-dup-b',
          stepIndex: 1,
          source: 'desktop',
          dateSource: 'transcript',
          timestamp: baseTs + 500100,
          date: '2026-12-10',
          model: 'gemini-2.5-pro',
          accountScopeKey: ownerScope,
          accountAttributionConfidence: 'inferred',
          inputTokens: 100,
          cacheReadTokens: 200,
          outputTokens: 50,
          totalTokens: 350,
          costUSD: 0.002
        })
      );
      // Simulate legacy v1.1.82 overwriting schema_version back to '1' while leaving v2_dedup_applied='1' & rollup_ready='1'
      dbLegacy
        .prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1')")
        .run();
      dbLegacy.exec('COMMIT');
    } finally {
      dbLegacy.close();
    }

    const brokenAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(
      brokenAudit.rollupParityOk,
      false,
      'Before self-heal, legacy v1.1.82 writes must surface rollup_parity_mismatch'
    );

    // Upgrade must self-heal schema_version='1' -> '2', backfill all 336 Base64URL response_ids, fold the duplicate pair, and rebuild rollup
    const healRes = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ws.ledgerPath);
    assert.equal(healRes.ok, true, `Self-heal upgrade failed: ${JSON.stringify(healRes)}`);
    assert.equal(
      healRes.migrated,
      true,
      'Must NOT skip migration when legacy client overwrote schema_version back to 1'
    );
    assert.equal(healRes.backfilledResponseIds, 336);
    assert.equal(healRes.deduplicatedGroups, 1);
    assert.equal(healRes.deduplicatedRowsRemoved, 1);

    const healedAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(
      healedAudit.ok,
      true,
      `After self-heal, audit must be clean: ${JSON.stringify(healedAudit)}`
    );
    assert.equal(healedAudit.schemaVersion, '2');
    assert.equal(healedAudit.rollupParityOk, true);
    assert.equal(healedAudit.duplicateResponseIdGroups, 0);
    assert.equal(healedAudit.nullResponseIdCount, 0);

    // Also test existing v2 DB missing v2_response_id_backfill_ver marker triggers backfill even if schema_version === '2'
    const dbMissingMarker = new DatabaseSync(sqlitePath);
    try {
      dbMissingMarker
        .prepare("DELETE FROM ledger_meta WHERE key = 'v2_response_id_backfill_ver'")
        .run();
      dbMissingMarker
        .prepare(
          `
        INSERT INTO calls (call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload)
        VALUES ('ZdQga9xyAb31z7sPsr-QwAY', NULL, 'cas-oldv2', 1, 'desktop', ?, '2026-12-10', ?, 'gemini-2.5-pro', ?)
      `
        )
        .run(
          ownerScope,
          baseTs + 600000,
          JSON.stringify({
            callId: 'ZdQga9xyAb31z7sPsr-QwAY',
            cascadeId: 'cas-oldv2',
            stepIndex: 1,
            source: 'desktop',
            dateSource: 'transcript',
            timestamp: baseTs + 600000,
            date: '2026-12-10',
            model: 'gemini-2.5-pro',
            accountScopeKey: ownerScope,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 100,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          })
        );
    } finally {
      dbMissingMarker.close();
    }
    const markerHeal = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ws.ledgerPath);
    assert.equal(markerHeal.ok, true);
    assert.equal(
      markerHeal.migrated,
      true,
      'Missing v2_response_id_backfill_ver must trigger backfill + rollup rebuild'
    );
    assert.equal(markerHeal.backfilledResponseIds, 1);

    // Subsequent call must be idempotent no-op
    const noopRes = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ws.ledgerPath);
    assert.equal(noopRes.ok, true);
    assert.equal(noopRes.migrated, false);

    // --- Real-Data Bug 4A: claimSingleAccountUnattributedHistory claims legacy forceUnattributed=true for auto-unattributed reasons ---
    const claimUpsert = meterStorage.upsertSqliteLedgerCallsSync(ws.ledgerPath, {
      upserts: [
        {
          key: 'legacy-before-track-desktop',
          value: {
            callId: 'legacy-before-track-desktop',
            cascadeId: 'cas-bt-1',
            stepIndex: 1,
            source: 'desktop',
            timestamp: baseTs - 15 * 86400000,
            date: '2026-11-25',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'before_account_tracking',
            forceUnattributed: true,
            inputTokens: 500,
            cacheReadTokens: 100,
            outputTokens: 50,
            totalTokens: 650,
            costUSD: 0.003
          }
        },
        {
          key: 'legacy-before-track-cli',
          value: {
            callId: 'legacy-before-track-cli',
            cascadeId: 'cas-bt-2',
            stepIndex: 1,
            source: 'cli',
            timestamp: baseTs - 14 * 86400000,
            date: '2026-11-26',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'before_account_tracking',
            forceUnattributed: true,
            inputTokens: 400,
            cacheReadTokens: 100,
            outputTokens: 50,
            totalTokens: 550,
            costUSD: 0.002
          }
        },
        {
          key: 'legacy-outside-win',
          value: {
            callId: 'legacy-outside-win',
            cascadeId: 'cas-ow-1',
            stepIndex: 1,
            source: 'desktop',
            timestamp: baseTs - 13 * 86400000,
            date: '2026-11-27',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'outside_verified_window',
            forceUnattributed: true,
            inputTokens: 300,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 350,
            costUSD: 0.001
          }
        },
        {
          key: 'legacy-missing-ts',
          value: {
            callId: 'legacy-missing-ts',
            cascadeId: 'cas-mt-1',
            stepIndex: 1,
            source: 'desktop',
            date: '2026-11-28',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'missing_request_timestamp',
            forceUnattributed: true,
            inputTokens: 200,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 250,
            costUSD: 0.001
          }
        },
        {
          key: 'legacy-pending-ts',
          value: {
            callId: 'legacy-pending-ts',
            cascadeId: 'cas-pt-1',
            stepIndex: 1,
            source: 'desktop',
            date: '2026-11-29',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'pending_authoritative_timestamp',
            forceUnattributed: true,
            inputTokens: 200,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 250,
            costUSD: 0.001
          }
        },
        // Must STILL be skipped:
        {
          key: 'skip-explicit-unattr',
          value: {
            callId: 'skip-explicit-unattr',
            cascadeId: 'cas-ex-1',
            stepIndex: 1,
            source: 'desktop',
            timestamp: baseTs - 10 * 86400000,
            date: '2026-11-30',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'explicit_unattributed',
            forceUnattributed: true,
            inputTokens: 100,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          }
        },
        {
          key: 'skip-force-no-reason',
          value: {
            callId: 'skip-force-no-reason',
            cascadeId: 'cas-fn-1',
            stepIndex: 1,
            source: 'desktop',
            timestamp: baseTs - 10 * 86400000,
            date: '2026-11-30',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            forceUnattributed: true,
            inputTokens: 100,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          }
        },
        {
          key: 'skip-force-cross-switch',
          value: {
            callId: 'skip-force-cross-switch',
            cascadeId: 'cas-cs-1',
            stepIndex: 1,
            source: 'desktop',
            timestamp: baseTs - 10 * 86400000,
            date: '2026-11-30',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'cross_switch_boundary',
            forceUnattributed: true,
            inputTokens: 100,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          }
        },
        {
          key: 'skip-ide-source',
          value: {
            callId: 'skip-ide-source',
            cascadeId: 'cas-ide-1',
            stepIndex: 1,
            source: 'ide',
            timestamp: baseTs - 10 * 86400000,
            date: '2026-11-30',
            model: 'gemini-2.5-pro',
            accountScopeKey: null,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'before_account_tracking',
            forceUnattributed: true,
            inputTokens: 100,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          }
        }
      ],
      deletes: []
    });
    assert.equal(claimUpsert.ok, true);

    const soloStore = {
      activeAccountEmail: ownerEmail,
      accounts: {
        [ownerEmail]: { email: ownerEmail, accountScopeKey: ownerScope, addedAtMs: baseTs }
      },
      deletedAccounts: {},
      accountSessions: [
        {
          email: ownerEmail,
          accountScopeKey: ownerScope,
          source: 'desktop',
          startAtMs: baseTs - 3600000,
          lastVerifiedAtMs: baseTs + 3600000,
          endAtMs: baseTs + 3600000
        }
      ],
      accountTopology: {
        everHadMultipleAccounts: false,
        distinctRealEmails: [ownerEmail],
        switchEventCount: 0,
        deletedScopeKeys: []
      }
    };

    const claimRes = collector.claimSingleAccountUnattributedHistory({
      store: soloStore,
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      dryRun: false
    });
    assert.equal(claimRes.ok, true, `Claim failed: ${JSON.stringify(claimRes)}`);
    assert.equal(
      claimRes.totalClaimableCount,
      5,
      'All 5 legacy auto-unattributed forceUnattributed rows (desktop + cli) must be claimed'
    );
    assert.equal(
      claimRes.skippedExplicitCount,
      3,
      'explicit_unattributed, blank-reason forceUnattributed, and cross_switch_boundary must stay skipped'
    );
    assert.equal(claimRes.skippedIdeCount, 1, 'IDE source row must stay skipped');

    // Verify claimed rows cleared forceUnattributed and rollup parity remains 100% clean
    const afterClaimAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(
      afterClaimAudit.ok,
      true,
      `Audit after claim must pass: ${JSON.stringify(afterClaimAudit)}`
    );
    assert.equal(afterClaimAudit.rollupParityOk, true);

    // Verify lossless rollback restores original forceUnattributed=true and unattributedReason
    const rbRes = collector.rollbackLedgerRepairDelta(claimRes.deltaRollbackPath, {
      ledgerPath: ws.ledgerPath
    });
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.restoredCount, 5);
    const dbRb = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const rowBt = dbRb
        .prepare(
          "SELECT account_scope_key, payload FROM calls WHERE call_key = 'legacy-before-track-desktop'"
        )
        .get();
      assert.equal(rowBt.account_scope_key, null);
      const parsedBt = JSON.parse(rowBt.payload);
      assert.equal(parsedBt.forceUnattributed, true);
      assert.equal(parsedBt.unattributedReason, 'before_account_tracking');
    } finally {
      dbRb.close();
    }

    // --- Real-Data Bug 4B: slimmed accounts_state_v1.json (< 30 KB), quota_intervals_v1.json side file & backward-compatible loadStore ---
    const heavyIntervals = [];
    for (let i = 0; i < 60; i += 1) {
      const sMs = baseTs + i * 30 * 60 * 1000;
      heavyIntervals.push({
        id: `qi_${ownerScope}_shared_gemini_main_${sMs}`,
        email: ownerEmail,
        accountScopeKey: ownerScope,
        poolKey: 'shared_gemini_main',
        poolTitle: 'Gemini 2.5 Pro / Flash Shared Pool',
        windowKey: '5h',
        windowShort: '5h',
        startAtMs: sMs,
        endAtMs: sMs + 25 * 60 * 1000,
        startRemainingPct: 100 - (i % 50),
        endRemainingPct: 98 - (i % 50),
        deltaPp: -2,
        bucketDeltas: {
          '5h': {
            windowKey: '5h',
            startRemainingFraction: 0.8,
            endRemainingFraction: 0.78,
            deltaPp: -2,
            resetTimeIso: '2026-12-11T00:00:00.000Z'
          },
          weekly: {
            windowKey: 'weekly',
            startRemainingFraction: 0.9,
            endRemainingFraction: 0.89,
            deltaPp: -1,
            resetTimeIso: '2026-12-17T00:00:00.000Z'
          }
        },
        requestCount: 15,
        uncachedInputTokens: 120000,
        cacheCreationTokens: 40000,
        cacheReadTokens: 800000,
        outputTokens: 30000,
        totalTokens: 990000,
        costUsd: 1.25,
        keepaliveRequests: 0,
        keepaliveTokens: 0,
        hasSamplingGap: false,
        splitReason: null,
        isReliableContinuous: true,
        updatedAtMs: sMs + 25 * 60 * 1000,
        disclaimer:
          '同一账号其余设备并发使用、平台按比例取整、滚动恢复及采样延迟均会导致账面百分比变化与本机 Token 消耗不成严格线性关系。'
      });
    }
    // Seed a realistic >100 KB legacy inline accounts_v1.json (60 quotaIntervals + full multi-pool buildModelQuotaSnapshot + 20 diagnostics)
    const meterCore = require('../lib/meter-core');
    const realisticModels = [
      'gemini-2.5-pro',
      'gemini-2.5-flash',
      'gemini-3-pro-high',
      'gemini-3-pro-low',
      'gemini-3-flash',
      'gemini-4-hydrogen-high',
      'gemini-4-neon-high',
      'gemini-4-carbon-high',
      'gemini-4-argon-high',
      'gemini-4-helium-high',
      'claude-sonnet-4-5',
      'claude-opus-4-6',
      'gpt-oss-120b'
    ];
    const realisticSnap = meterCore.buildModelQuotaSnapshot({
      cascadeModelConfigs: realisticModels.map((m) => ({
        label: m,
        modelOrAlias: { model: m },
        quotaInfo: { remainingFraction: 0.8, resetTime: '2026-12-30T00:00:00Z' }
      })),
      quotaSummaryRes: {
        groups: [
          {
            groupId: 'g1',
            displayName: 'Gemini Main',
            modelIds: realisticModels.slice(0, 7),
            buckets: [
              {
                bucketId: '5h',
                window: '5h',
                remainingFraction: 0.75,
                resetTime: '2026-12-27T05:00:00Z'
              },
              {
                bucketId: 'weekly',
                window: 'weekly',
                remainingFraction: 0.88,
                resetTime: '2026-12-30T00:00:00Z'
              }
            ]
          },
          {
            groupId: 'g2',
            displayName: 'Gemini Carbon',
            modelIds: ['gemini-4-carbon-high'],
            buckets: [
              {
                bucketId: 'weekly',
                window: 'weekly',
                remainingFraction: 0.9,
                resetTime: '2026-12-30T00:00:00Z'
              }
            ]
          },
          {
            groupId: 'g3',
            displayName: 'Gemini Argon',
            modelIds: ['gemini-4-argon-high'],
            buckets: [
              {
                bucketId: 'weekly',
                window: 'weekly',
                remainingFraction: 0.95,
                resetTime: '2026-12-30T00:00:00Z'
              }
            ]
          },
          {
            groupId: 'g4',
            displayName: 'Gemini Helium',
            modelIds: ['gemini-4-helium-high'],
            buckets: [
              {
                bucketId: '5h',
                window: '5h',
                remainingFraction: 0.85,
                resetTime: '2026-12-27T05:00:00Z'
              }
            ]
          },
          {
            groupId: 'g5',
            displayName: '3P Claude/GPT',
            modelIds: realisticModels.slice(10),
            buckets: [
              {
                bucketId: '5h',
                window: '5h',
                remainingFraction: 0.6,
                resetTime: '2026-12-27T05:00:00Z'
              },
              {
                bucketId: 'weekly',
                window: 'weekly',
                remainingFraction: 0.7,
                resetTime: '2026-12-30T00:00:00Z'
              }
            ]
          }
        ]
      },
      fetchMeta: { fetchedAtMs: baseTs }
    });
    const legacyStateSeed = {
      version: 1,
      activeAccountEmail: ownerEmail,
      accounts: {
        [ownerEmail]: {
          email: ownerEmail,
          accountScopeKey: ownerScope,
          name: 'Real Owner',
          credential: { accessToken: '', refreshToken: '', expiresAt: null, idToken: '' },
          quotaSnapshot: realisticSnap
        }
      },
      quotaIntervals: heavyIntervals,
      accountSessions: soloStore.accountSessions,
      lastDiagnostics: Array.from({ length: 20 }, (_, i) => ({
        at: new Date(baseTs + i * 1000).toISOString(),
        action: 'quota_poll',
        ok: true,
        message: `diag-${i}-` + 'x'.repeat(80)
      }))
    };
    const legacyPath = path.join(ws.stateDir, 'accounts_v1.json');
    fs.writeFileSync(legacyPath, JSON.stringify(legacyStateSeed, null, 2), 'utf8');
    assert.ok(
      fs.statSync(legacyPath).size > 100 * 1024,
      'Realistic legacy inline fixture must exceed 100 KB before slimming'
    );

    const mgr1 = accountsMod.createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir });
    const loadedLegacy = mgr1.loadStore();
    assert.equal(
      loadedLegacy.quotaIntervals.length,
      60,
      'loadStore() must backward-compatibly load inline quotaIntervals when side file does not exist yet'
    );
    assert.equal(
      loadedLegacy.accounts[ownerEmail].quotaSnapshot.pools.length,
      5,
      'loadStore() must load inline quotaSnapshot'
    );

    mgr1.saveStore(loadedLegacy);

    const stateFile = path.join(ws.stateDir, accountsMod.ACCOUNTS_STATE_FILENAME);
    const sideFile = path.join(ws.stateDir, accountsMod.QUOTA_INTERVALS_FILENAME);
    assert.equal(fs.existsSync(stateFile), true);
    assert.equal(
      fs.existsSync(sideFile),
      true,
      'saveStore() must write dedicated quota_intervals_v1.json side file'
    );

    const stateRawText = fs.readFileSync(stateFile, 'utf8');
    const stateBytes = Buffer.byteLength(stateRawText, 'utf8');
    assert.ok(
      stateBytes < 30 * 1024,
      `accounts_state_v1.json MUST be < 30 KB after slimming, got ${(stateBytes / 1024).toFixed(1)} KB`
    );
    const parsedState = JSON.parse(stateRawText);
    assert.equal(
      Object.prototype.hasOwnProperty.call(parsedState, 'quotaIntervals'),
      false,
      'accounts_state_v1.json must omit quotaIntervals'
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(parsedState.accounts[ownerEmail], 'quotaSnapshot'),
      false,
      'accounts_state_v1.json must offload bulky quotaSnapshot to side file'
    );
    assert.ok(
      parsedState.lastDiagnostics.length <= 10,
      'accounts_state_v1.json must cap persisted lastDiagnostics to <= 10'
    );

    // Fresh manager must reload all 60 intervals AND full 5-pool quotaSnapshot losslessly from quota_intervals_v1.json
    const mgr2 = accountsMod.createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir });
    const reloaded = mgr2.loadStore();
    assert.equal(
      reloaded.quotaIntervals.length,
      60,
      'Fresh manager must reload all 60 quotaIntervals from quota_intervals_v1.json'
    );
    assert.equal(reloaded.quotaIntervals[59].id, heavyIntervals[59].id);
    assert.equal(
      reloaded.accounts[ownerEmail].quotaSnapshot.pools.length,
      5,
      'Fresh manager must losslessly hydrate 5-pool quotaSnapshot from quota_intervals_v1.json'
    );
    assert.ok(
      reloaded.accounts[ownerEmail].quotaSnapshot.groupedModels,
      'Hydrated quotaSnapshot must preserve groupedModels'
    );

    // Protect quota_intervals_v1.json under SafeDeleteGuard red-line rules
    assert.throws(
      () => safeDeleteGuard.assertNotProtectedCoreAsset(sideFile),
      (err) => err && err.code === safeDeleteGuard.ERR_PROTECTED_ASSET_BLOCKED
    );
  } finally {
    rmSafe(ws.root);
  }
});

test('Review hardening (Real-Data Bugs 1-4): auto self-heal on ensureSqliteLedgerMigratedSync, stale v1 rollup guard, NULL-source dedup, RPC ID edge cases, Strategy A claim persistence on re-ingestion & quota_intervals_v1.json recovery/merge/cache safety', () => {
  // 1. extractCanonicalResponseId edge cases (transcript 3-letter/leading-punct/single-case vs delimited human synthetic keys)
  assert.equal(
    meterStorage.extractCanonicalResponseId('cli-a5rdId31z7sPsr-QwAY', {
      callId: 'cli-a5rdId31z7sPsr-QwAY',
      dateSource: 'transcript'
    }),
    'cli-a5rdId31z7sPsr-QwAY'
  );
  assert.equal(
    meterStorage.extractCanonicalResponseId('CaS_a5rdId31z7sPsr-QwAY', {
      callId: 'CaS_a5rdId31z7sPsr-QwAY',
      dateSource: 'transcript'
    }),
    'CaS_a5rdId31z7sPsr-QwAY'
  );
  assert.equal(
    meterStorage.extractCanonicalResponseId('-PdQga5rdId31z7sPsrQwAY', {
      callId: '-PdQga5rdId31z7sPsrQwAY',
      dateSource: 'transcript'
    }),
    '-PdQga5rdId31z7sPsrQwAY'
  );
  assert.equal(
    meterStorage.extractCanonicalResponseId('ab12-cd34_ef56gh78ij90k', {
      callId: 'ab12-cd34_ef56gh78ij90k',
      dateSource: 'transcript'
    }),
    'ab12-cd34_ef56gh78ij90k'
  );
  for (const humanKey of [
    'legacy_Test_Call_0001',
    'MyCustomCallKey_2026_01',
    'Gemini-2-5-Pro-Step-001',
    'win_Out_000000000000001'
  ]) {
    assert.equal(
      meterStorage.extractCanonicalResponseId(humanKey, {}),
      null,
      `Human synthetic key ${humanKey} must return null`
    );
  }

  const ws = makeTempWorkspace('acv-review-rd-');
  try {
    const emailA = 'solo.review@real-org.io';
    const scopeA = accountsMod.buildAccountScopeKey(emailA);
    const emailB = 'other.review@real-org.io';
    const scopeB = accountsMod.buildAccountScopeKey(emailB);
    const sessStart = Date.UTC(2026, 11, 16, 0, 0, 0);
    const oldCallTs = Date.UTC(2026, 10, 25, 12, 0, 0);

    // 2. ensureSqliteLedgerMigratedSync self-heals legacy v1.1.82-downgraded DB + NULL-source dedup + stale v1 rollup guard
    const sqlitePath = seedSqliteLedger(ws.ledgerPath, [
      {
        callId: 'PdQga5rdId31z7sPsr-QwAY',
        cascadeId: 'cas-1',
        stepIndex: 1,
        source: 'desktop',
        dateSource: 'transcript',
        timestamp: oldCallTs,
        created_at: new Date(oldCallTs).toISOString(),
        date: '2026-11-25',
        model: 'gemini-2.5-pro',
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        costUSD: 0.001,
        accountAttributionConfidence: 'unattributed',
        unattributedReason: 'before_account_tracking',
        forceUnattributed: true
      }
    ]);
    const dbDowngrade = new DatabaseSync(sqlitePath);
    try {
      dbDowngrade.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
      dbDowngrade
        .prepare(
          'INSERT INTO calls (call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload) VALUES (?, NULL, ?, 1, NULL, NULL, ?, ?, ?, ?)'
        )
        .run(
          'UNQga-DYOcuy694PqKq10AQ',
          'cas-null-1',
          '2026-11-25',
          oldCallTs + 1000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'UNQga-DYOcuy694PqKq10AQ',
            cascadeId: 'cas-null-1',
            date: '2026-11-25',
            timestamp: oldCallTs + 1000,
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          })
        );
      dbDowngrade
        .prepare(
          'INSERT INTO calls (call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload) VALUES (?, NULL, ?, 1, NULL, NULL, ?, ?, ?, ?)'
        )
        .run(
          'cas-null-2#1',
          'cas-null-2',
          '2026-11-25',
          oldCallTs + 2000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'UNQga-DYOcuy694PqKq10AQ',
            cascadeId: 'cas-null-2',
            date: '2026-11-25',
            timestamp: oldCallTs + 2000,
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            costUSD: 0.001
          })
        );
      dbDowngrade
        .prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1')")
        .run();
    } finally {
      dbDowngrade.close();
    }

    assert.equal(
      meterStorage.queryDailyAccountRollupSync(ws.ledgerPath),
      null,
      'Read-only rollup query must refuse stale schema_version=1 data'
    );
    const preAudit = collector.auditLedgerIntegritySync({ agDir: ws.agDir, stateDir: ws.stateDir });
    assert.equal(preAudit.rollupParityOk, false);
    assert.ok(preAudit.issues.some((x) => x.startsWith('legacy_schema_version:')));

    const autoHeal = meterStorage.ensureSqliteLedgerMigratedSync(ws.ledgerPath, {
      readOnly: false
    });
    assert.equal(autoHeal.ok, true);
    assert.equal(autoHeal.migrated, true);
    assert.equal(autoHeal.v2SelfHealed, true);
    assert.equal(
      autoHeal.deduplicatedGroups,
      1,
      'NULL-source duplicate response_id pair must be normalized and folded'
    );

    const postAudit = collector.auditLedgerIntegritySync({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.equal(postAudit.ok, true, `Post-heal audit must pass: ${JSON.stringify(postAudit)}`);
    assert.equal(postAudit.totalCalls, 2);
    assert.equal(postAudit.nullResponseIdCount, 0);

    // 3. No ghost calls=0 negative rollup row when updating a row whose rollup bucket was absent
    const dbClearRollup = new DatabaseSync(sqlitePath);
    try {
      dbClearRollup.exec('DELETE FROM daily_account_rollup');
    } finally {
      dbClearRollup.close();
    }
    meterStorage.upsertSqliteLedgerCallsSync(ws.ledgerPath, {
      upserts: [
        {
          key: 'PdQga5rdId31z7sPsr-QwAY',
          value: {
            callId: 'PdQga5rdId31z7sPsr-QwAY',
            cascadeId: 'cas-1',
            stepIndex: 1,
            source: 'desktop',
            dateSource: 'transcript',
            timestamp: oldCallTs,
            created_at: new Date(oldCallTs).toISOString(),
            date: '2026-11-25',
            model: 'gemini-2.5-pro',
            inputTokens: 80,
            outputTokens: 50,
            totalTokens: 130,
            costUSD: 0.001,
            accountAttributionConfidence: 'unattributed',
            unattributedReason: 'before_account_tracking',
            forceUnattributed: true
          }
        }
      ]
    });
    const dbCheckGhost = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const ghostRows = dbCheckGhost
        .prepare('SELECT calls, input_tokens FROM daily_account_rollup WHERE calls <= 0')
        .all();
      assert.equal(
        ghostRows.length,
        0,
        'flushRollupDeltaMapInDb must never leave ghost calls<=0 rollup rows'
      );
    } finally {
      dbCheckGhost.close();
    }
    meterStorage.rebuildDailyAccountRollupSync(ws.ledgerPath);

    // 4. Strategy A claimed single_account_inferred survives subsequent recordModelCalls transcript enrichment, but still clears on cross_switch_boundary
    const soloStore = {
      activeAccountEmail: emailA,
      accounts: { [emailA]: { email: emailA, accountScopeKey: scopeA } },
      deletedAccounts: {},
      accountSessions: [
        {
          email: emailA,
          accountScopeKey: scopeA,
          source: 'desktop',
          startAtMs: sessStart,
          lastVerifiedAtMs: sessStart + 3600000,
          endAtMs: sessStart + 3600000
        }
      ],
      accountTopology: { distinctRealEmails: [emailA], deletedScopeKeys: [], switchEventCount: 0 }
    };
    const claimRes = collector.claimSingleAccountUnattributedHistory({
      store: soloStore,
      ledgerPath: ws.ledgerPath,
      agDir: ws.agDir,
      dryRun: false
    });
    assert.equal(claimRes.ok, true);
    assert.equal(claimRes.totalClaimableCount, 2);

    collector.recordModelCalls(
      [
        {
          callId: 'PdQga5rdId31z7sPsr-QwAY',
          cascadeId: 'cas-1',
          stepIndex: 1,
          source: 'desktop',
          dateSource: 'transcript',
          timestamp: oldCallTs,
          created_at: new Date(oldCallTs).toISOString(),
          date: '2026-11-25',
          model: 'gemini-2.5-pro',
          modelExactId: 'gemini-2.5-pro-exp',
          status: 'final',
          inputTokens: 80,
          outputTokens: 50,
          totalTokens: 130,
          fromTranscriptScan: true
        }
      ],
      {
        ledgerPath: ws.ledgerPath,
        trustTranscriptDate: true,
        accountSessions: soloStore.accountSessions
      }
    );
    const afterEnrich = meterStorage.readSqliteLedgerAllSync(ws.ledgerPath).calls[
      'PdQga5rdId31z7sPsr-QwAY'
    ];
    assert.equal(
      afterEnrich.accountScopeKey,
      scopeA,
      'Transcript enrichment must not wipe Strategy A single_account_inferred claim'
    );
    assert.equal(afterEnrich.accountAttributionConfidence, 'single_account_inferred');
    assert.equal(afterEnrich.modelExactId, 'gemini-2.5-pro-exp');

    collector.recordModelCalls(
      [
        {
          callId: 'PdQga5rdId31z7sPsr-QwAY',
          cascadeId: 'cas-1',
          stepIndex: 1,
          source: 'desktop',
          requestStartMs: oldCallTs - 1000,
          requestEndMs: oldCallTs + 1000,
          date: '2026-11-25',
          model: 'gemini-2.5-pro',
          inputTokens: 80,
          outputTokens: 50,
          totalTokens: 130
        }
      ],
      {
        ledgerPath: ws.ledgerPath,
        accountSessions: [
          {
            email: emailA,
            accountScopeKey: scopeA,
            source: 'desktop',
            startAtMs: oldCallTs - 60000,
            lastVerifiedAtMs: oldCallTs - 200,
            endAtMs: oldCallTs - 200
          },
          {
            email: emailB,
            accountScopeKey: scopeB,
            source: 'desktop',
            startAtMs: oldCallTs + 200,
            lastVerifiedAtMs: oldCallTs + 60000,
            endAtMs: oldCallTs + 60000
          }
        ]
      }
    );
    const afterConflict = meterStorage.readSqliteLedgerAllSync(ws.ledgerPath).calls[
      'PdQga5rdId31z7sPsr-QwAY'
    ];
    assert.equal(
      afterConflict.accountScopeKey,
      undefined,
      'Real cross_switch_boundary conflict must still clear attribution'
    );
    assert.equal(afterConflict.unattributedReason, 'cross_switch_boundary');

    // 5. quota_intervals_v1.json: corrupt backup recovery, on-disk hash diff, legacy 60->40 non-truncation, overview cache invalidation, retention protection & leak audit
    const mgrA = accountsMod.createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir });
    const stA = mgrA.loadStore();
    stA.activeAccountEmail = emailA;
    stA.accounts[emailA] = {
      email: emailA,
      accountScopeKey: scopeA,
      quotaSnapshot: {
        pools: [{ poolKey: 'shared_gemini_main', remainingFraction: 0.8 }],
        fetchedAtMs: sessStart
      }
    };
    stA.quotaIntervals = Array.from({ length: 60 }, (_, i) => ({
      id: `rev-qi-${i}`,
      email: emailA,
      startAtMs: sessStart + i * 1000,
      endAtMs: sessStart + i * 1000 + 500
    }));
    mgrA.saveStore(stA);
    mgrA.saveStore(stA); // ensure .bak.json exists

    // 5a. Overview cache invalidates when quota_intervals_v1.json changes externally
    const ovBefore = mgrA.getOverviewState();
    assert.equal(ovBefore.accounts[0].quotaSnapshot.pools[0].remainingFraction, 0.8);
    const sidePath = path.join(ws.stateDir, accountsMod.QUOTA_INTERVALS_FILENAME);
    const wait1 = Date.now() + 30;
    while (Date.now() < wait1) {}
    const sideObj = JSON.parse(fs.readFileSync(sidePath, 'utf8'));
    sideObj.quotaSnapshotsByEmail[emailA].pools[0].remainingFraction = 0.42;
    fs.writeFileSync(sidePath, JSON.stringify(sideObj), 'utf8');
    const ovAfter = mgrA.getOverviewState();
    assert.equal(
      ovAfter.accounts[0].quotaSnapshot.pools[0].remainingFraction,
      0.42,
      'getOverviewState must invalidate when quota_intervals_v1.json updates'
    );

    // 5b. Legacy accounts_v1.json update adopts newer snapshot without truncating 60 intervals to 40
    const legPath = path.join(ws.stateDir, 'accounts_v1.json');
    const wait2 = Date.now() + 30;
    while (Date.now() < wait2) {}
    const legObj = JSON.parse(fs.readFileSync(legPath, 'utf8'));
    legObj.accounts[emailA].quotaSnapshot = {
      pools: [{ poolKey: 'shared_gemini_main', remainingFraction: 0.65 }],
      fetchedAtMs: sessStart + 5000
    };
    fs.writeFileSync(legPath, JSON.stringify(legObj), 'utf8');
    const loadedMerged = accountsMod
      .createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir })
      .loadStore();
    assert.equal(
      loadedMerged.quotaIntervals.length,
      60,
      'Newer legacy accounts_v1.json must merge with side file instead of truncating 60->40 intervals'
    );
    assert.equal(loadedMerged.accounts[emailA].quotaSnapshot.pools[0].remainingFraction, 0.65);

    // 5c. Corrupt accounts_state_v1.json backup recovery preserves quotaSnapshot across reloads
    const mgrSaveBack = accountsMod.createAccountsManager({
      stateDir: ws.stateDir,
      agDir: ws.agDir
    });
    mgrSaveBack.saveStore(loadedMerged);
    mgrSaveBack.saveStore(loadedMerged);
    const wait3 = Date.now() + 30;
    while (Date.now() < wait3) {}
    fs.unlinkSync(legPath);
    fs.writeFileSync(
      path.join(ws.stateDir, accountsMod.ACCOUNTS_STATE_FILENAME),
      '{CORRUPT',
      'utf8'
    );
    const recPass1 = accountsMod
      .createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir })
      .loadStore();
    const recPass2 = accountsMod
      .createAccountsManager({ stateDir: ws.stateDir, agDir: ws.agDir })
      .loadStore();
    assert.equal(recPass1.accounts[emailA].quotaSnapshot.pools[0].remainingFraction, 0.65);
    assert.equal(
      recPass2.accounts[emailA].quotaSnapshot.pools[0].remainingFraction,
      0.65,
      'Second reload after corrupt recovery must still hydrate quotaSnapshot'
    );

    // 5d. On-disk hash diff persists inline quotaSnapshot when side file had empty quotaSnapshotsByEmail
    const stDirHash = path.join(ws.root, 'hash-diff-state');
    fs.mkdirSync(stDirHash, { recursive: true });
    fs.writeFileSync(
      path.join(stDirHash, accountsMod.ACCOUNTS_STATE_FILENAME),
      JSON.stringify({
        version: 1,
        activeAccountEmail: emailA,
        accounts: {
          [emailA]: {
            email: emailA,
            accountScopeKey: scopeA,
            quotaSnapshot: {
              pools: [{ poolKey: 'main', remainingFraction: 0.77 }],
              fetchedAtMs: sessStart
            }
          }
        }
      })
    );
    fs.writeFileSync(
      path.join(stDirHash, accountsMod.QUOTA_INTERVALS_FILENAME),
      JSON.stringify({ version: 1, quotaIntervals: [{ id: 'h1' }], quotaSnapshotsByEmail: {} })
    );
    const mgrHash = accountsMod.createAccountsManager({ stateDir: stDirHash, agDir: ws.agDir });
    mgrHash.saveStore(mgrHash.loadStore());
    const hashReload = accountsMod
      .createAccountsManager({ stateDir: stDirHash, agDir: ws.agDir })
      .loadStore();
    assert.equal(
      hashReload.accounts[emailA].quotaSnapshot.pools[0].remainingFraction,
      0.77,
      'Inline snapshot must be persisted into side file even when side file existed with empty snapshots'
    );

    // 5e. StorageRetentionManager protectedCoreAssets & auditLedgerIntegritySync OAuth leak scan include quota_intervals_v1.json
    const retScan = storageRetention.scanRetentionCandidates({
      agDir: ws.agDir,
      stateDir: ws.stateDir
    });
    assert.ok(
      (retScan.protectedCoreAssets || []).some(
        (a) => path.basename(a.path) === accountsMod.QUOTA_INTERVALS_FILENAME
      ),
      'storage-retention protectedCoreAssets must include quota_intervals_v1.json'
    );
    fs.writeFileSync(
      path.join(stDirHash, accountsMod.QUOTA_INTERVALS_FILENAME),
      JSON.stringify({ leak: 'ya29.a0AVvZVsp_SIDE_LEAK_TOKEN_987654321' }),
      'utf8'
    );
    const leakAudit = collector.auditLedgerIntegritySync({ agDir: ws.agDir, stateDir: stDirHash });
    assert.equal(
      leakAudit.plaintextCredentialLeaks.length,
      1,
      'auditLedgerIntegritySync must detect OAuth leaks inside quota_intervals_v1.json'
    );
  } finally {
    rmSafe(ws.root);
  }
});

test(
  'Round 4 Real-Data Dedup Hardening: temporary index eliminates O(N^2) migration stall across 10,000+ rows / 1,600 dup groups, EXPLAIN QUERY PLAN verifies idx_calls_source_response_tmp, and authoritative transcript winner & streaming-vs-final conservation hold',
  { timeout: 60000 },
  () => {
    const ws = makeTempWorkspace('acv-round4-dedup-');
    try {
      const scopeA = accountsMod.buildAccountScopeKey('round4.owner@example.io');
      const tsNov25 = Date.UTC(2026, 10, 25, 14, 0, 0);
      const tsNov26 = Date.UTC(2026, 10, 26, 9, 0, 0);

      // 1. Unit checks for scoreCallRecordCompleteness and mergeDuplicateResponseIdCallRecords
      const authTranscriptRec = {
        callId: 'e0cd1eb1-1111-4111-8111-111111111111#1136',
        cascadeId: 'e0cd1eb1-1111-4111-8111-111111111111',
        stepIndex: 1136,
        source: 'desktop',
        responseId: '2SkGa5bBLr6ug8UPg4HwqQ4',
        date: '2026-11-25',
        dateSource: 'transcript',
        timestamp: tsNov25,
        status: 'final',
        model: 'gemini-2.5-pro',
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 300,
        totalTokens: 3300,
        costUSD: 0.02
      };
      const provDupRec = {
        callId: '2SkGa5bBLr6ug8UPg4HwqQ4',
        cascadeId: 'prov-cas-001',
        stepIndex: 0,
        source: 'desktop',
        responseId: '2SkGa5bBLr6ug8UPg4HwqQ4',
        date: '2026-11-26',
        dateSource: 'provisional',
        dateIsProvisional: true,
        provisional: true,
        timestamp: tsNov26,
        created_at: '2026-11-26T09:00:00.000Z',
        status: 'final',
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 350,
        totalTokens: 3350,
        costUSD: 0.025
      };
      assert.ok(
        meterStorage.scoreCallRecordCompleteness(authTranscriptRec) >
          meterStorage.scoreCallRecordCompleteness(provDupRec),
        'Authoritative transcript record must outscore provisional record even when provisional carries attribution'
      );

      // Merging provisional dup (later timestamp, provisional: true, higher tokens, attribution) into authoritative transcript primary
      const mergedAuthFirst = meterStorage.mergeDuplicateResponseIdCallRecords(
        authTranscriptRec,
        provDupRec
      );
      assert.equal(
        mergedAuthFirst.date,
        '2026-11-25',
        'Provisional duplicate must NEVER overwrite authoritative transcript date'
      );
      assert.equal(
        mergedAuthFirst.dateSource,
        'transcript',
        'Provisional duplicate must NEVER overwrite authoritative dateSource'
      );
      assert.equal(
        mergedAuthFirst.timestamp,
        tsNov25,
        'Provisional duplicate must NEVER overwrite authoritative timestamp'
      );
      assert.equal(
        mergedAuthFirst.provisional,
        undefined,
        'Provisional flag must not leak onto authoritative primary'
      );
      assert.equal(
        mergedAuthFirst.dateIsProvisional,
        undefined,
        'dateIsProvisional must not leak onto authoritative primary'
      );
      assert.equal(
        mergedAuthFirst.created_at,
        undefined,
        'Provisional created_at must not leak onto authoritative primary'
      );
      assert.equal(
        mergedAuthFirst.accountScopeKey,
        scopeA,
        'Empty attribution must still be filled from duplicate'
      );
      assert.equal(
        mergedAuthFirst.outputTokens,
        350,
        'Non-shrinking token update must be preserved'
      );
      assert.equal(mergedAuthFirst.totalTokens, 3350);
      assert.equal(mergedAuthFirst.costUSD, 0.025);
      assert.deepEqual(mergedAuthFirst.aliasCascadeIds, ['prov-cas-001']);

      // Even when transcript primary omits status and provisional dup has provisional: true (getCallCompletenessRank 0 vs 1 trap)
      const noStatusTranscript = { ...authTranscriptRec };
      delete noStatusTranscript.status;
      const mergedNoStatus = meterStorage.mergeDuplicateResponseIdCallRecords(
        noStatusTranscript,
        provDupRec
      );
      assert.equal(mergedNoStatus.date, '2026-11-25');
      assert.equal(mergedNoStatus.dateSource, 'transcript');
      assert.equal(mergedNoStatus.timestamp, tsNov25);
      assert.equal(mergedNoStatus.provisional, undefined);

      // Reverse merge (e.g., live provisional arrived before transcript upsert): authoritative transcript upgrades provisional date
      const mergedProvFirst = meterStorage.mergeDuplicateResponseIdCallRecords(
        provDupRec,
        authTranscriptRec
      );
      assert.equal(mergedProvFirst.date, '2026-11-25');
      assert.equal(mergedProvFirst.dateSource, 'transcript');
      assert.equal(mergedProvFirst.dateIsProvisional, false);
      assert.equal(mergedProvFirst.provisional, undefined);
      assert.equal(mergedProvFirst.timestamp, tsNov25);
      assert.deepEqual(mergedProvFirst.aliasCascadeIds, ['e0cd1eb1-1111-4111-8111-111111111111']);

      // Stale streaming duplicate must NOT overwrite final record tokens
      const staleStreamMerged = meterStorage.mergeDuplicateResponseIdCallRecords(
        authTranscriptRec,
        {
          ...authTranscriptRec,
          cascadeId: 'stale-stream-cas',
          status: 'streaming',
          outputTokens: 999999,
          totalTokens: 1002999
        }
      );
      assert.equal(staleStreamMerged.outputTokens, 300);
      assert.equal(staleStreamMerged.totalTokens, 3300);
      assert.deepEqual(staleStreamMerged.aliasCascadeIds, ['stale-stream-cas']);

      // Malformed transcript record with empty date must not erase fallback date from duplicate
      const emptyDateMerged = meterStorage.mergeDuplicateResponseIdCallRecords(
        { ...authTranscriptRec, date: '' },
        provDupRec
      );
      assert.equal(emptyDateMerged.date, '2026-11-26');

      // Review-hardening regressions: provisional record WITHOUT provisional:true (only dateSource:'provisional') vs legacy no-status transcript
      const provDateSourceOnly = {
        callId: '2SkGa5bBLr6ug8UPg4HwqQ4',
        cascadeId: 'prov-ds-only',
        stepIndex: 0,
        source: 'desktop',
        responseId: '2SkGa5bBLr6ug8UPg4HwqQ4',
        date: '2026-11-26',
        dateSource: 'provisional',
        dateIsProvisional: true,
        timestamp: tsNov26,
        status: 'final',
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 500,
        cacheReadTokens: 400,
        outputTokens: 100,
        totalTokens: 1000,
        costUSD: 0.01
      };
      const highTokNoStatusTranscript = {
        ...noStatusTranscript,
        inputTokens: 83487,
        cacheReadTokens: 200000,
        outputTokens: 2522,
        totalTokens: 286009,
        costUSD: 0.48
      };
      assert.ok(
        meterStorage.scoreCallRecordCompleteness(highTokNoStatusTranscript) >
          meterStorage.scoreCallRecordCompleteness(provDateSourceOnly),
        'Legacy no-status transcript record must still outscore provisional final record even when provisional omits provisional:true and carries attribution'
      );
      const mergedNoStatusHighTok = meterStorage.mergeDuplicateResponseIdCallRecords(
        highTokNoStatusTranscript,
        provDateSourceOnly
      );
      assert.equal(
        mergedNoStatusHighTok.totalTokens,
        286009,
        'Provisional final duplicate must NEVER wipe out legacy no-status transcript tokens'
      );
      assert.equal(mergedNoStatusHighTok.outputTokens, 2522);
      assert.equal(mergedNoStatusHighTok.costUSD, 0.48);
      assert.equal(mergedNoStatusHighTok.date, '2026-11-25');
      assert.equal(mergedNoStatusHighTok.dateSource, 'transcript');

      // Different component split with later provisional timestamp must NEVER create phantom tokens or break conservation
      const provDiffSplit = {
        ...provDateSourceOnly,
        inputTokens: 90000,
        cacheReadTokens: 190000,
        outputTokens: 2522,
        totalTokens: 282522,
        costUSD: 0.47
      };
      const mergedNoPhantom = meterStorage.mergeDuplicateResponseIdCallRecords(
        { ...highTokNoStatusTranscript, status: 'final' },
        provDiffSplit
      );
      assert.equal(mergedNoPhantom.inputTokens, 83487);
      assert.equal(mergedNoPhantom.cacheReadTokens, 200000);
      assert.equal(mergedNoPhantom.outputTokens, 2522);
      assert.equal(mergedNoPhantom.totalTokens, 286009);
      const accNoPhantom = meterStorage.normalizeCallTokenAccounting(mergedNoPhantom);
      assert.equal(
        accNoPhantom.input + accNoPhantom.cacheWrite + accNoPhantom.cacheRead + accNoPhantom.output,
        mergedNoPhantom.totalTokens
      );

      // Asymmetric cacheWrite vs fuller cacheRead snapshot must purge stale cacheCreationInputTokens and preserve conservation
      const mergedAsymCache = meterStorage.mergeDuplicateResponseIdCallRecords(
        {
          callId: 'asym#1',
          cascadeId: 'asym',
          stepIndex: 1,
          source: 'desktop',
          responseId: 'R_ASYM',
          date: '2026-11-25',
          dateSource: 'transcript',
          timestamp: tsNov25,
          status: 'final',
          inputTokens: 1000,
          cacheCreationInputTokens: 5000,
          cacheReadTokens: 0,
          outputTokens: 100,
          totalTokens: 6100,
          costUSD: 0.05
        },
        {
          callId: 'asym#1b',
          cascadeId: 'asym',
          stepIndex: 1,
          source: 'desktop',
          responseId: 'R_ASYM',
          date: '2026-11-25',
          dateSource: 'transcript',
          timestamp: tsNov25,
          status: 'final',
          inputTokens: 1000,
          cacheReadTokens: 10000,
          outputTokens: 200,
          totalTokens: 11200,
          costUSD: 0.08
        }
      );
      assert.equal(
        mergedAsymCache.cacheCreationInputTokens,
        undefined,
        'Stale cacheCreationInputTokens must be cleared when fuller snapshot omits cacheWrite'
      );
      assert.equal(mergedAsymCache.cacheReadTokens, 10000);
      assert.equal(mergedAsymCache.outputTokens, 200);
      assert.equal(mergedAsymCache.totalTokens, 11200);
      assert.equal(mergedAsymCache.costUSD, 0.08);
      const accAsym = meterStorage.normalizeCallTokenAccounting(mergedAsymCache);
      assert.equal(
        accAsym.input + accAsym.cacheWrite + accAsym.cacheRead + accAsym.output,
        mergedAsymCache.totalTokens
      );

      // Equal-timestamp partial vs fuller snapshot with differing input/cache split must adopt fuller snapshot atomically
      const mergedEqTsDiffSplit = meterStorage.mergeDuplicateResponseIdCallRecords(
        {
          callId: 'eqa#42',
          cascadeId: 'eqa',
          stepIndex: 42,
          source: 'desktop',
          responseId: 'R_EQTS',
          date: '2026-11-25',
          dateSource: 'transcript',
          timestamp: tsNov25,
          status: 'final',
          inputTokens: 90000,
          cacheReadTokens: 190000,
          outputTokens: 173,
          totalTokens: 280173,
          costUSD: 0.45
        },
        {
          callId: 'eqz#42',
          cascadeId: 'eqz',
          stepIndex: 42,
          source: 'desktop',
          responseId: 'R_EQTS',
          date: '2026-11-25',
          dateSource: 'transcript',
          timestamp: tsNov25,
          status: 'final',
          inputTokens: 83487,
          cacheReadTokens: 200000,
          outputTokens: 2522,
          totalTokens: 286009,
          costUSD: 0.48
        }
      );
      assert.equal(mergedEqTsDiffSplit.inputTokens, 83487);
      assert.equal(mergedEqTsDiffSplit.cacheReadTokens, 200000);
      assert.equal(mergedEqTsDiffSplit.outputTokens, 2522);
      assert.equal(mergedEqTsDiffSplit.totalTokens, 286009);
      assert.equal(mergedEqTsDiffSplit.costUSD, 0.48);

      // Reverse merge: provisional primary with stale timestamp/updatedAt/createdAt/timestampMs vs transcript with created_at only
      const mergedRevPurge = meterStorage.mergeDuplicateResponseIdCallRecords(
        {
          ...provDateSourceOnly,
          updatedAt: tsNov26,
          createdAt: '2026-11-26T09:00:00.000Z',
          sourceUpdatedAt: tsNov26,
          timestampMs: tsNov26
        },
        {
          callId: 'e0cd1eb1-1111-4111-8111-111111111111#1136',
          cascadeId: 'e0cd1eb1-1111-4111-8111-111111111111',
          stepIndex: 1136,
          source: 'desktop',
          responseId: '2SkGa5bBLr6ug8UPg4HwqQ4',
          date: '2026-11-25',
          dateSource: 'transcript',
          created_at: '2026-11-25T14:00:00.000Z',
          status: 'final',
          inputTokens: 83487,
          cacheReadTokens: 200000,
          outputTokens: 2522,
          totalTokens: 286009,
          costUSD: 0.48
        }
      );
      assert.equal(mergedRevPurge.date, '2026-11-25');
      assert.equal(mergedRevPurge.dateSource, 'transcript');
      assert.equal(mergedRevPurge.created_at, '2026-11-25T14:00:00.000Z');
      assert.equal(
        mergedRevPurge.timestamp,
        undefined,
        'Stale provisional numeric timestamp must be purged when authoritative transcript uses created_at'
      );
      assert.equal(
        mergedRevPurge.updatedAt,
        undefined,
        'Stale provisional updatedAt must be purged'
      );
      assert.equal(
        mergedRevPurge.createdAt,
        undefined,
        'Stale provisional createdAt must be purged'
      );
      assert.equal(
        mergedRevPurge.sourceUpdatedAt,
        undefined,
        'Stale provisional sourceUpdatedAt must be purged'
      );
      assert.equal(
        mergedRevPurge.timestampMs,
        undefined,
        'Stale provisional timestampMs must be purged'
      );
      assert.equal(mergedRevPurge.dateIsProvisional, false);
      assert.equal(mergedRevPurge.stepIndex, 1136);

      // 2. Seed SQLite DB with exact real-data edge cases + 1,600 duplicate groups across 11,600+ rows
      const sqlitePath = seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'seed-init-0',
          cascadeId: 'cas-seed-init',
          stepIndex: 0,
          source: 'desktop',
          dateSource: 'transcript',
          timestamp: tsNov25,
          date: '2026-11-25',
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 100,
          cacheReadTokens: 0,
          outputTokens: 50,
          totalTokens: 150,
          costUSD: 0.001
        }
      ]);

      const TOTAL_UNIQUE_BULK = 10000;
      const DUP_GROUPS_BULK = 1600;

      const dbSeed = new DatabaseSync(sqlitePath);
      try {
        dbSeed.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
        dbSeed.exec('DELETE FROM calls;');
        dbSeed.exec('DELETE FROM daily_account_rollup;');
        dbSeed.exec(
          "DELETE FROM ledger_meta WHERE key IN ('v2_dedup_applied', 'rollup_ready', 'v2_response_id_backfill_ver');"
        );
        dbSeed.exec(
          "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1');"
        );

        // Verify EXPLAIN QUERY PLAN uses idx_calls_source_response_tmp when idx_calls_source_response_uniq is absent
        dbSeed.exec(`
        CREATE INDEX IF NOT EXISTS idx_calls_source_response_tmp
          ON calls(source, response_id)
          WHERE response_id IS NOT NULL AND response_id != '';
      `);
        const tmpPlan = dbSeed
          .prepare(
            "EXPLAIN QUERY PLAN SELECT call_key, payload FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''"
          )
          .all('desktop', '2SkGa5bBLr6ug8UPg4HwqQ4');
        const tmpPlanText = tmpPlan.map((r) => String(r.detail || '')).join(' | ');
        assert.ok(
          /SEARCH calls USING INDEX idx_calls_source_response_tmp/i.test(tmpPlanText),
          `Expected selGroup to use temporary partial index idx_calls_source_response_tmp, got: ${tmpPlanText}`
        );
        dbSeed.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;');

        const ins = dbSeed.prepare(`
        INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

        dbSeed.exec('BEGIN IMMEDIATE');
        // 2a. Exact real-data transcript vs provisional pair (bare key '2SkGa...' sorts BEFORE 'e0cd...#1136'!)
        const realRespId = '2SkGa5bBLr6ug8UPg4HwqQ4';
        const realAuthKey = 'e0cd1eb1-1111-4111-8111-111111111111#1136';
        ins.run(
          realAuthKey,
          realRespId,
          'e0cd1eb1-1111-4111-8111-111111111111',
          1136,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: realAuthKey,
            cascadeId: 'e0cd1eb1-1111-4111-8111-111111111111',
            stepIndex: 1136,
            source: 'desktop',
            responseId: realRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            dateIsProvisional: false,
            timestamp: tsNov25,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 10000,
            cacheReadTokens: 200000,
            outputTokens: 1200,
            totalTokens: 211200,
            costUSD: 0.25
          })
        );
        // Provisional bare RPC row with NULL response_id (must be backfilled then folded under transcript row)
        ins.run(
          realRespId,
          null,
          'prov-other-cascade-88',
          0,
          'desktop',
          scopeA,
          '2026-11-26',
          tsNov26,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: realRespId,
            cascadeId: 'prov-other-cascade-88',
            stepIndex: 0,
            source: 'desktop',
            date: '2026-11-26',
            dateSource: 'provisional',
            dateIsProvisional: true,
            timestamp: tsNov26,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 10000,
            cacheReadTokens: 200000,
            outputTokens: 1200,
            totalTokens: 211200,
            costUSD: 0.25
          })
        );

        // 2b. Streaming-partial vs complete same-response_id transcript pair (same date, same stepIndex, same timestamp; partial key sorts lexicographically FIRST)
        const streamPairRespId = 'sikGa5co97SDxQ_3_aTICg';
        ins.run(
          'a0000000-0000-4000-8000-000000000001#42',
          streamPairRespId,
          'a0000000-0000-4000-8000-000000000001',
          42,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 1000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'a0000000-0000-4000-8000-000000000001#42',
            cascadeId: 'a0000000-0000-4000-8000-000000000001',
            stepIndex: 42,
            source: 'desktop',
            responseId: streamPairRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            dateIsProvisional: false,
            timestamp: tsNov25 + 1000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 83471,
            cacheReadTokens: 200000,
            outputTokens: 173,
            totalTokens: 283644,
            costUSD: 0.45
          })
        );
        ins.run(
          'z9999999-9999-4999-8999-999999999999#42',
          streamPairRespId,
          'z9999999-9999-4999-8999-999999999999',
          42,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 1000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'z9999999-9999-4999-8999-999999999999#42',
            cascadeId: 'z9999999-9999-4999-8999-999999999999',
            stepIndex: 42,
            source: 'desktop',
            responseId: streamPairRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            dateIsProvisional: false,
            timestamp: tsNov25 + 1000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 83487,
            cacheReadTokens: 200000,
            outputTokens: 2522,
            totalTokens: 286009,
            costUSD: 0.48
          })
        );

        // 2c. Streaming-partial structured key vs complete bare key (both transcript, same timestamp) -> complete snapshot must win without shrinking
        const streamBareRespId = '7kQga5co97SDxQ_3_bTICg';
        ins.run(
          'e1111111-1111-4111-8111-111111111111#99',
          streamBareRespId,
          'e1111111-1111-4111-8111-111111111111',
          99,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 2000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'e1111111-1111-4111-8111-111111111111#99',
            cascadeId: 'e1111111-1111-4111-8111-111111111111',
            stepIndex: 99,
            source: 'desktop',
            responseId: streamBareRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 2000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 83471,
            cacheReadTokens: 200000,
            outputTokens: 173,
            totalTokens: 283644,
            costUSD: 0.45
          })
        );
        ins.run(
          streamBareRespId,
          null,
          'e1111111-1111-4111-8111-111111111111',
          99,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 2000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: streamBareRespId,
            cascadeId: 'e1111111-1111-4111-8111-111111111111',
            stepIndex: 99,
            source: 'desktop',
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 2000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 83487,
            cacheReadTokens: 200000,
            outputTokens: 2522,
            totalTokens: 286009,
            costUSD: 0.48
          })
        );

        // 2d. Equal-score & equal-tokens transcript tie-break: structured key 'f222...#77' must beat lexicographically earlier bare key '1AbC...'
        const tieRespId = '1AbCdEfGhIjKlMnOpQrStU';
        const tieStructKey = 'f2222222-2222-4222-8222-222222222222#77';
        ins.run(
          tieStructKey,
          tieRespId,
          'f2222222-2222-4222-8222-222222222222',
          77,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 3000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: tieStructKey,
            cascadeId: 'f2222222-2222-4222-8222-222222222222',
            stepIndex: 77,
            source: 'desktop',
            responseId: tieRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 3000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 500,
            cacheReadTokens: 1000,
            outputTokens: 200,
            totalTokens: 1700,
            costUSD: 0.01
          })
        );
        ins.run(
          tieRespId,
          null,
          'bare-tie-cas',
          0,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 3000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: tieRespId,
            cascadeId: 'bare-tie-cas',
            stepIndex: 0,
            source: 'desktop',
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 3000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 500,
            cacheReadTokens: 1000,
            outputTokens: 200,
            totalTokens: 1700,
            costUSD: 0.01
          })
        );

        // 2e. 3-row duplicate group mixing streaming transcript + final transcript + attributed provisional bare row
        const triRespId = '3TrIgA5co97SDxQ_3_cTICg';
        ins.run(
          'a3333333-3333-4333-8333-333333333333#55',
          triRespId,
          'a3333333-3333-4333-8333-333333333333',
          55,
          'desktop',
          null,
          '2026-11-25',
          tsNov25 + 4000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'a3333333-3333-4333-8333-333333333333#55',
            cascadeId: 'a3333333-3333-4333-8333-333333333333',
            stepIndex: 55,
            source: 'desktop',
            responseId: triRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 4000,
            status: 'streaming',
            model: 'gemini-2.5-pro',
            inputTokens: 90000,
            cacheReadTokens: 190000,
            outputTokens: 173,
            totalTokens: 280173,
            costUSD: 0.45
          })
        );
        ins.run(
          'e3333333-3333-4333-8333-333333333333#55',
          triRespId,
          'e3333333-3333-4333-8333-333333333333',
          55,
          'desktop',
          null,
          '2026-11-25',
          tsNov25 + 4000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'e3333333-3333-4333-8333-333333333333#55',
            cascadeId: 'e3333333-3333-4333-8333-333333333333',
            stepIndex: 55,
            source: 'desktop',
            responseId: triRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 4000,
            status: 'final',
            model: 'gemini-2.5-pro',
            inputTokens: 83487,
            cacheReadTokens: 200000,
            outputTokens: 2522,
            totalTokens: 286009,
            costUSD: 0.48
          })
        );
        ins.run(
          triRespId,
          null,
          'tri-prov-cas',
          0,
          'desktop',
          scopeA,
          '2026-11-26',
          tsNov26 + 4000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: triRespId,
            cascadeId: 'tri-prov-cas',
            stepIndex: 0,
            source: 'desktop',
            date: '2026-11-26',
            dateSource: 'provisional',
            dateIsProvisional: true,
            timestamp: tsNov26 + 4000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 95000,
            cacheReadTokens: 185000,
            outputTokens: 2522,
            totalTokens: 282522,
            costUSD: 0.47
          })
        );

        // 2f. Duplicate 'ide' pair sharing response_id with a 'desktop' row must keep source='ide' intact without UNIQUE crash
        const ideSharedRespId = '4IdEsHaReD97SDxQ_3_dTI';
        ins.run(
          'ide-dup-a#1',
          ideSharedRespId,
          'cas-ide-a',
          1,
          'ide',
          scopeA,
          '2026-11-25',
          tsNov25 + 5000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'ide-dup-a#1',
            cascadeId: 'cas-ide-a',
            stepIndex: 1,
            source: 'ide',
            responseId: ideSharedRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 5000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 400,
            cacheReadTokens: 600,
            outputTokens: 100,
            totalTokens: 1100,
            costUSD: 0.005
          })
        );
        ins.run(
          'ide-dup-b#1',
          ideSharedRespId,
          'cas-ide-b',
          1,
          'ide',
          scopeA,
          '2026-11-25',
          tsNov25 + 5000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'ide-dup-b#1',
            cascadeId: 'cas-ide-b',
            stepIndex: 1,
            source: 'ide',
            responseId: ideSharedRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 5000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 400,
            cacheReadTokens: 600,
            outputTokens: 150,
            totalTokens: 1150,
            costUSD: 0.006
          })
        );
        ins.run(
          'desk-same-resp#1',
          ideSharedRespId,
          'cas-desk-same',
          1,
          'desktop',
          scopeA,
          '2026-11-25',
          tsNov25 + 5000,
          'gemini-2.5-pro',
          JSON.stringify({
            callId: 'desk-same-resp#1',
            cascadeId: 'cas-desk-same',
            stepIndex: 1,
            source: 'desktop',
            responseId: ideSharedRespId,
            date: '2026-11-25',
            dateSource: 'transcript',
            timestamp: tsNov25 + 5000,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 400,
            cacheReadTokens: 600,
            outputTokens: 100,
            totalTokens: 1100,
            costUSD: 0.005
          })
        );

        // 2g. Scale stress: 10,000 bulk unique rows + 1,600 duplicate bare RPC provisional rows (11,600+ rows total)
        for (let i = 0; i < TOTAL_UNIQUE_BULK; i += 1) {
          const idxStr = String(i).padStart(5, '0');
          const rpcId = `2BkGa5xYzAbCdEf${idxStr}Q`;
          const structKey = `e0cd1eb1-0000-4000-8000-${String(i).padStart(12, '0')}#${i}`;
          const ts = tsNov25 + (i + 10) * 100;
          const pay = JSON.stringify({
            callId: structKey,
            cascadeId: `e0cd1eb1-0000-4000-8000-${String(i).padStart(12, '0')}`,
            stepIndex: i,
            source: 'desktop',
            responseId: rpcId,
            date: '2026-11-25',
            dateSource: 'transcript',
            dateIsProvisional: false,
            timestamp: ts,
            status: 'final',
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 100,
            cacheReadTokens: 200,
            outputTokens: 50,
            totalTokens: 350,
            costUSD: 0.002
          });
          ins.run(
            structKey,
            rpcId,
            `e0cd1eb1-0000-4000-8000-${String(i).padStart(12, '0')}`,
            i,
            'desktop',
            scopeA,
            '2026-11-25',
            ts,
            'gemini-2.5-pro',
            pay
          );

          if (i < DUP_GROUPS_BULK) {
            const provPay = JSON.stringify({
              callId: rpcId,
              cascadeId: `prov-bulk-cas-${idxStr}`,
              stepIndex: 0,
              source: 'desktop',
              date: '2026-11-26',
              dateSource: 'provisional',
              dateIsProvisional: true,
              timestamp: tsNov26 + i * 100,
              status: 'final',
              model: 'gemini-2.5-pro',
              accountScopeKey: scopeA,
              accountAttributionConfidence: 'session_window_verified',
              inputTokens: 100,
              cacheReadTokens: 200,
              outputTokens: 50,
              totalTokens: 350,
              costUSD: 0.002
            });
            ins.run(
              rpcId,
              null,
              `prov-bulk-cas-${idxStr}`,
              0,
              'desktop',
              scopeA,
              '2026-11-26',
              tsNov26 + i * 100,
              'gemini-2.5-pro',
              provPay
            );
          }
        }
        dbSeed.exec('COMMIT');

        // Re-verify EXPLAIN QUERY PLAN on the POPULATED 11,600+ row table BOTH before and after ANALYZE (sqlite_stat1)
        dbSeed.exec(`
        CREATE INDEX IF NOT EXISTS idx_calls_source_response_tmp
          ON calls(source, response_id)
          WHERE response_id IS NOT NULL AND response_id != '';
      `);
        const popPlanBefore = dbSeed
          .prepare(
            "EXPLAIN QUERY PLAN SELECT call_key, payload FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''"
          )
          .all('desktop', '2SkGa5bBLr6ug8UPg4HwqQ4')
          .map((r) => String(r.detail || ''))
          .join(' | ');
        assert.ok(
          /SEARCH calls USING INDEX idx_calls_source_response_tmp/i.test(popPlanBefore),
          `Expected populated-table selGroup to use idx_calls_source_response_tmp, got: ${popPlanBefore}`
        );
        dbSeed.exec('ANALYZE;');
        const popPlanAfter = dbSeed
          .prepare(
            "EXPLAIN QUERY PLAN SELECT call_key, payload FROM calls WHERE source = ? AND response_id = ? AND response_id IS NOT NULL AND response_id != ''"
          )
          .all('desktop', '2SkGa5bBLr6ug8UPg4HwqQ4')
          .map((r) => String(r.detail || ''))
          .join(' | ');
        assert.ok(
          /SEARCH calls USING INDEX idx_calls_source_response_tmp/i.test(popPlanAfter),
          `Expected post-ANALYZE selGroup to use idx_calls_source_response_tmp, got: ${popPlanAfter}`
        );
        dbSeed.exec('DROP INDEX IF EXISTS idx_calls_source_response_tmp;');
      } finally {
        dbSeed.close();
      }

      // Run upgradeSqliteLedgerSchemaV2Sync and measure wall time (< 2000ms for 1,606 duplicate groups across 11,614 rows)
      const t0 = performance.now();
      const upgRes = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ws.ledgerPath);
      const elapsedMs = performance.now() - t0;

      assert.equal(upgRes.ok, true, `Round 4 scale upgrade failed: ${JSON.stringify(upgRes)}`);
      assert.equal(upgRes.migrated, true);
      assert.equal(
        upgRes.deduplicatedGroups,
        DUP_GROUPS_BULK + 6,
        'Must fold all 1,600 bulk + 6 targeted duplicate groups'
      );
      assert.equal(
        upgRes.deduplicatedRowsRemoved,
        DUP_GROUPS_BULK + 7,
        'Must remove exactly 1,607 duplicate rows (including 2 from 3-row group)'
      );
      assert.ok(
        elapsedMs < 2000,
        `upgradeSqliteLedgerSchemaV2Sync across 11,614 rows / 1,606 dup groups must finish in < 2000ms, took ${elapsedMs.toFixed(1)}ms`
      );

      const dbCheck = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        // Zero temporary index left behind; partial unique index present
        const tmpIdx = dbCheck
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_source_response_tmp'"
          )
          .get();
        assert.equal(
          tmpIdx,
          undefined,
          'Temporary index idx_calls_source_response_tmp MUST be dropped after migration'
        );
        const uniqIdx = dbCheck
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_source_response_uniq'"
          )
          .get();
        assert.equal(
          uniqIdx?.name,
          'idx_calls_source_response_uniq',
          'Partial unique index idx_calls_source_response_uniq must exist'
        );

        // Exact real-data transcript vs provisional pair assertions
        const realRow = dbCheck
          .prepare(
            "SELECT call_key, date, timestamp, payload FROM calls WHERE response_id = '2SkGa5bBLr6ug8UPg4HwqQ4'"
          )
          .get();
        assert.equal(
          realRow?.call_key,
          'e0cd1eb1-1111-4111-8111-111111111111#1136',
          'Transcript structured row must win over lexicographically earlier provisional bare key'
        );
        assert.equal(
          realRow.date,
          '2026-11-25',
          'SQL date column must preserve authoritative 2026-11-25'
        );
        assert.equal(
          realRow.timestamp,
          tsNov25,
          'SQL timestamp column must preserve authoritative transcript timestamp'
        );
        const realPayload = JSON.parse(realRow.payload);
        assert.equal(realPayload.date, '2026-11-25');
        assert.equal(realPayload.dateSource, 'transcript');
        assert.equal(realPayload.dateIsProvisional, false);
        assert.deepEqual(
          realPayload.aliasCascadeIds,
          ['prov-other-cascade-88'],
          'Other cascadeId must be recorded in aliasCascadeIds'
        );
        const bareRemoved = dbCheck
          .prepare("SELECT 1 FROM calls WHERE call_key = '2SkGa5bBLr6ug8UPg4HwqQ4'")
          .get();
        assert.equal(bareRemoved, undefined, 'Duplicate provisional bare row must be deleted');

        // Streaming-partial vs complete same-response_id transcript pairs
        for (const respId of ['sikGa5co97SDxQ_3_aTICg', '7kQga5co97SDxQ_3_bTICg']) {
          const sRows = dbCheck
            .prepare('SELECT call_key, payload FROM calls WHERE response_id = ?')
            .all(respId);
          assert.equal(sRows.length, 1, `Expected single deduplicated row for ${respId}`);
          const sPayload = JSON.parse(sRows[0].payload);
          assert.equal(sPayload.outputTokens, 2522, `${respId} must keep fuller outputTokens=2522`);
          assert.equal(
            sPayload.totalTokens,
            286009,
            `${respId} must keep fuller totalTokens=286009 without double-counting`
          );
          assert.equal(sPayload.costUSD, 0.48, `${respId} must keep fuller costUSD=0.48`);
          assert.equal(sPayload.date, '2026-11-25');
          assert.equal(sPayload.dateSource, 'transcript');
        }

        // Equal-score & equal-tokens structured key tie-break assertion
        const tieRow = dbCheck
          .prepare(
            "SELECT call_key, payload FROM calls WHERE response_id = '1AbCdEfGhIjKlMnOpQrStU'"
          )
          .get();
        assert.equal(
          tieRow?.call_key,
          'f2222222-2222-4222-8222-222222222222#77',
          'Structured cascadeId#stepIndex key must beat bare key when score and tokens tie'
        );
        assert.deepEqual(JSON.parse(tieRow.payload).aliasCascadeIds, ['bare-tie-cas']);

        // 3-row group assertions (streaming transcript + final transcript + attributed provisional)
        const triRow = dbCheck
          .prepare(
            "SELECT call_key, date, account_scope_key, payload FROM calls WHERE response_id = '3TrIgA5co97SDxQ_3_cTICg'"
          )
          .get();
        assert.equal(
          triRow?.call_key,
          'e3333333-3333-4333-8333-333333333333#55',
          'Final transcript structured row must win 3-row group'
        );
        assert.equal(triRow.date, '2026-11-25');
        assert.equal(
          triRow.account_scope_key,
          scopeA,
          'Attribution must be filled from provisional duplicate in 3-row group'
        );
        const triPayload = JSON.parse(triRow.payload);
        assert.equal(triPayload.inputTokens, 83487);
        assert.equal(triPayload.cacheReadTokens, 200000);
        assert.equal(triPayload.outputTokens, 2522);
        assert.equal(triPayload.totalTokens, 286009);
        assert.equal(triPayload.dateSource, 'transcript');
        assert.deepEqual(triPayload.aliasCascadeIds, [
          'a3333333-3333-4333-8333-333333333333',
          'tri-prov-cas'
        ]);

        // Shared response_id across 'ide' and 'desktop' assertions
        const ideRows = dbCheck
          .prepare(
            "SELECT call_key, source, payload FROM calls WHERE response_id = '4IdEsHaReD97SDxQ_3_dTI' ORDER BY source ASC"
          )
          .all();
        assert.equal(
          ideRows.length,
          2,
          'Distinct desktop and ide sources sharing response_id must both survive'
        );
        assert.equal(ideRows[0].source, 'desktop');
        assert.equal(ideRows[1].source, 'ide');
        assert.equal(
          ideRows[1].call_key,
          'ide-dup-b#1',
          'Fuller ide duplicate must win within ide source'
        );
        assert.equal(JSON.parse(ideRows[1].payload).totalTokens, 1150);

        // Zero provisional 2026-11-26 rows survive anywhere in calls or daily_account_rollup
        const nov26Calls = dbCheck
          .prepare("SELECT COUNT(*) AS n FROM calls WHERE date = '2026-11-26'")
          .get().n;
        assert.equal(
          nov26Calls,
          0,
          'Zero provisional 2026-11-26 duplicate rows may overwrite authoritative 2026-11-25 rows'
        );
        const nov26Rollup = dbCheck
          .prepare("SELECT COUNT(*) AS n FROM daily_account_rollup WHERE date = '2026-11-26'")
          .get().n;
        assert.equal(
          nov26Rollup,
          0,
          'daily_account_rollup must have zero ghost rows on 2026-11-26'
        );

        const totalSurviving = dbCheck.prepare('SELECT COUNT(*) AS n FROM calls').get().n;
        assert.equal(totalSurviving, TOTAL_UNIQUE_BULK + 7);
      } finally {
        dbCheck.close();
      }

      const audit = collector.auditLedgerIntegritySync({ agDir: ws.agDir, stateDir: ws.stateDir });
      assert.equal(
        audit.ok,
        true,
        `Post-Round-4 audit must be 100% clean: ${JSON.stringify(audit)}`
      );
      assert.equal(audit.duplicateResponseIdGroups, 0);
      assert.equal(audit.rollupParityOk, true);
      assert.equal(audit.tokenConservationMismatches, 0);

      // 3. writeSqliteLedgerAllSync canonical winner parity when provisional bare key iterates BEFORE transcript structured key
      const wsWrite = makeTempWorkspace('acv-round4-write-all-');
      try {
        const writeRes = meterStorage.writeSqliteLedgerAllSync(wsWrite.ledgerPath, {
          version: 1,
          calls: {
            '2SkGa5bBLr6ug8UPg4HwqQ4': provDateSourceOnly,
            'e0cd1eb1-1111-4111-8111-111111111111#1136': {
              ...highTokNoStatusTranscript,
              status: 'final'
            }
          }
        });
        assert.equal(writeRes.ok, true);
        const readBack = meterStorage.readSqliteLedgerAllSync(wsWrite.ledgerPath);
        const keys = Object.keys(readBack.calls);
        assert.deepEqual(
          keys,
          ['e0cd1eb1-1111-4111-8111-111111111111#1136'],
          'writeSqliteLedgerAllSync must promote authoritative transcript structured key over earlier-iterated provisional bare key'
        );
        const kept = readBack.calls['e0cd1eb1-1111-4111-8111-111111111111#1136'];
        assert.equal(kept.date, '2026-11-25');
        assert.equal(kept.dateSource, 'transcript');
        assert.equal(kept.totalTokens, 286009);
        assert.equal(kept.accountScopeKey, scopeA);
        assert.deepEqual(kept.aliasCascadeIds, ['prov-ds-only']);
      } finally {
        rmSafe(wsWrite.root);
      }

      // 4. Failure-injection under outer transaction: idx_calls_source_response_tmp MUST be cleaned up by finally even on mid-loop abort
      const wsFail = makeTempWorkspace('acv-round4-fail-inj-');
      try {
        const failSqlitePath = seedSqliteLedger(wsFail.ledgerPath, [authTranscriptRec]);
        const dbFail = new DatabaseSync(failSqlitePath);
        try {
          dbFail.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
          dbFail.exec(
            "DELETE FROM ledger_meta WHERE key IN ('v2_dedup_applied', 'rollup_ready', 'v2_response_id_backfill_ver');"
          );
          dbFail.exec(
            "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1');"
          );
          dbFail
            .prepare(
              'INSERT INTO calls (call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )
            .run(
              '2SkGa5bBLr6ug8UPg4HwqQ4',
              '2SkGa5bBLr6ug8UPg4HwqQ4',
              'prov-fail-cas',
              0,
              'desktop',
              scopeA,
              '2026-11-26',
              tsNov26,
              'gemini-2.5-pro',
              JSON.stringify(provDateSourceOnly)
            );
          // Inject a mid-loop failure during DELETE inside an outer caller transaction
          dbFail.exec(`
          CREATE TEMP TRIGGER trg_inject_dedup_abort
          BEFORE DELETE ON calls
          BEGIN
            SELECT RAISE(ABORT, 'injected_mid_loop_failure');
          END;
        `);
          dbFail.exec('BEGIN IMMEDIATE');
          assert.throws(() => {
            meterStorage.ensureSqliteV2MigrationInDb(dbFail);
          }, /injected_mid_loop_failure/);
          dbFail.exec('DROP TRIGGER IF EXISTS temp.trg_inject_dedup_abort;');
          dbFail.exec('COMMIT');
          const leakedTmpIdx = dbFail
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_calls_source_response_tmp'"
            )
            .get();
          assert.equal(
            leakedTmpIdx,
            undefined,
            'idx_calls_source_response_tmp MUST NOT leak even when migration aborts mid-loop inside an outer transaction'
          );
        } finally {
          dbFail.close();
        }
      } finally {
        rmSafe(wsFail.root);
      }
    } finally {
      rmSafe(ws.root);
    }
  }
);

test('Round 5 regression: read-path filters persisted (cascadeId, date) and aliasCascadeIds out of archive_v2 unpersistedBySource without double-counting or breaking monotonic archive write-back', async () => {
  const ws = makeTempWorkspace('acv-round5-unpersisted-read-');
  const cliDir = path.join(ws.root, '.gemini', 'cli');
  fs.mkdirSync(cliDir, { recursive: true });
  try {
    const scopeA = accountsMod.buildAccountScopeKey('round5-read@example.com');
    const cidA = 'cas-round5-persisted-a';
    const cidB = 'cas-round5-dedup-primary-b';
    const cidAlias = 'cas-round5-dedup-alias-b';
    const cidAliasMixed = 'Cas-Round5-Dedup-Alias-Mixed';
    const cidMultiDay = 'cas-round5-multiday';
    const cidCli = 'cas-round5-persisted-cli';
    const cidOnlyArchive = 'cas-round5-only-archive';
    const cidCrossSource = 'cas-round5-cross-source';

    seedSqliteLedger(ws.ledgerPath, [
      {
        callId: `${cidA}#1`,
        cascadeId: cidA,
        stepIndex: 1,
        source: 'desktop',
        date: '2026-12-10',
        dateSource: 'transcript',
        timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 500,
        totalTokens: 3500,
        costUSD: 0.02
      },
      {
        callId: `${cidB}#1`,
        cascadeId: cidB,
        aliasCascadeIds: [cidAlias, `  ${cidAliasMixed}  `],
        stepIndex: 1,
        source: 'desktop',
        date: '2026-12-11',
        dateSource: 'transcript',
        timestamp: Date.UTC(2026, 11, 11, 10, 0, 0),
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 2000,
        cacheReadTokens: 3000,
        outputTokens: 1000,
        totalTokens: 6000,
        costUSD: 0.04
      },
      {
        callId: `${cidMultiDay}#1`,
        cascadeId: cidMultiDay,
        stepIndex: 1,
        source: 'desktop',
        date: '2026-12-10',
        dateSource: 'transcript',
        timestamp: Date.UTC(2026, 11, 10, 11, 0, 0),
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 300,
        cacheReadTokens: 400,
        outputTokens: 100,
        totalTokens: 800,
        costUSD: 0.005
      },
      {
        callId: `${cidCrossSource}#1`,
        cascadeId: cidCrossSource,
        stepIndex: 1,
        source: 'desktop',
        date: '2026-12-10',
        dateSource: 'transcript',
        timestamp: Date.UTC(2026, 11, 10, 12, 0, 0),
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 200,
        cacheReadTokens: 200,
        outputTokens: 100,
        totalTokens: 500,
        costUSD: 0.003
      },
      {
        callId: `${cidCli}#1`,
        cascadeId: cidCli,
        stepIndex: 1,
        source: 'cli',
        date: '2026-12-10',
        dateSource: 'transcript',
        timestamp: Date.UTC(2026, 11, 10, 13, 0, 0),
        model: 'gemini-2.5-pro',
        accountScopeKey: scopeA,
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 400,
        cacheReadTokens: 500,
        outputTokens: 100,
        totalTokens: 1000,
        costUSD: 0.006
      }
    ]);

    const persistedTotal = 3500 + 6000 + 800 + 500 + 1000; // 11800
    const genuineOnlyArchiveTok = 2200;
    const genuineMultiDayExtraTok = 900;
    const genuineCrossSourceCliTok = 700;
    const expectedGenuineUnpersistedTok =
      genuineOnlyArchiveTok + genuineMultiDayExtraTok + genuineCrossSourceCliTok; // 3800
    const expectedGenuineUnpersistedSteps = 2 + 1 + 1; // 4

    // Pre-seed token_usage_archive_v2.json with stale persisted unpersistedBySource entries + inflated dailyMapBySource (>=4 days to exercise assertMonotonicArchiveWrite)
    const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
    fs.writeFileSync(
      archivePathV2,
      JSON.stringify(
        {
          version: '2.0.0',
          archiveRevision: 7,
          legacyBaselineMigrated: true,
          firstUseDate: '2026-12-09',
          frozenLegacyBySource: {
            desktop: {},
            cli: {},
            legacyUnallocated: {}
          },
          unpersistedBySource: {
            desktop: {
              [`  ${cidA.toUpperCase()}  `]: {
                '2026-12-10': { total: 3500, input: 1000, cache: 2000, output: 500, steps: 1 }
              },
              [cidAlias]: {
                '2026-12-11': { total: 6000, input: 2000, cache: 3000, output: 1000, steps: 1 }
              },
              [cidAliasMixed.toLowerCase()]: {
                '2026-12-11': { total: 6000, input: 2000, cache: 3000, output: 1000, steps: 1 }
              },
              [cidMultiDay]: {
                '2026-12-10': { total: 800, input: 300, cache: 400, output: 100, steps: 1 },
                '2026-12-13': {
                  total: genuineMultiDayExtraTok,
                  input: 300,
                  cache: 400,
                  output: 200,
                  steps: 1
                }
              },
              [cidOnlyArchive]: {
                '2026-12-12': {
                  total: genuineOnlyArchiveTok,
                  input: 800,
                  cache: 1000,
                  output: 400,
                  steps: 2
                }
              }
            },
            cli: {
              [cidCli]: {
                '2026-12-10': { total: 1000, input: 400, cache: 500, output: 100, steps: 1 }
              },
              [cidCrossSource]: {
                '2026-12-10': {
                  total: genuineCrossSourceCliTok,
                  input: 250,
                  cache: 350,
                  output: 100,
                  steps: 1
                }
              }
            }
          },
          dailyMapBySource: {
            all: {
              '2026-12-09': { total: 100, input: 100, cache: 0, output: 0, steps: 1 },
              '2026-12-10': { total: 11800, input: 3850, cache: 6350, output: 1600, steps: 8 },
              '2026-12-11': { total: 18000, input: 6000, cache: 9000, output: 3000, steps: 3 },
              '2026-12-12': {
                total: genuineOnlyArchiveTok,
                input: 800,
                cache: 1000,
                output: 400,
                steps: 2
              },
              '2026-12-13': {
                total: genuineMultiDayExtraTok,
                input: 300,
                cache: 400,
                output: 200,
                steps: 1
              }
            },
            desktop: {
              '2026-12-10': { total: 9100, input: 2800, cache: 5000, output: 1300, steps: 5 },
              '2026-12-11': { total: 18000, input: 6000, cache: 9000, output: 3000, steps: 3 },
              '2026-12-12': {
                total: genuineOnlyArchiveTok,
                input: 800,
                cache: 1000,
                output: 400,
                steps: 2
              },
              '2026-12-13': {
                total: genuineMultiDayExtraTok,
                input: 300,
                cache: 400,
                output: 200,
                steps: 1
              }
            },
            cli: {
              '2026-12-10': { total: 2700, input: 1050, cache: 1350, output: 300, steps: 3 }
            },
            legacyUnallocated: {}
          }
        },
        null,
        2
      ),
      'utf8'
    );

    const collectOpts = {
      agDir: ws.agDir,
      agCliDir: cliDir,
      stateDir: ws.stateDir,
      wslRoots: [],
      userStatus: null,
      force: true,
      forceRefresh: true,
      skipHostFetch: true,
      includeWsl: false
    };

    // FIRST call MUST return zero double-counting for cidA, cidAlias, cidAliasMixed, cidMultiDay@2026-12-10, and cidCli
    const hist1 = await collector.collectTokenHistoryAsync(collectOpts);
    assert.equal(
      hist1.accountingInvariants?.ok,
      true,
      `accountingInvariants must pass: ${JSON.stringify(hist1.accountingInvariants)}`
    );
    assert.equal(hist1.accountingInvariants.accountDelta, 0);
    assert.equal(hist1.accountingInvariants.dailyDelta, 0);
    assert.equal(hist1.usageByAccount[scopeA]?.totalTokens, persistedTotal);
    assert.equal(
      hist1.unattributedUsage?.totalTokens,
      expectedGenuineUnpersistedTok,
      'Only genuinely unpersisted archive entries may remain in unattributedUsage'
    );
    assert.equal(hist1.unattributedUsage?.callCount, expectedGenuineUnpersistedSteps);
    assert.equal(hist1.summary.grandTotalTokens, persistedTotal + expectedGenuineUnpersistedTok);
    assert.equal(hist1.usageOverviewReconciliation?.tokens?.grandTotal, persistedTotal);
    assert.equal(
      hist1.dailyMap['2026-12-10']?.total,
      3500 + 800 + 500 + 1000 + genuineCrossSourceCliTok
    );
    assert.equal(
      hist1.dailyMap['2026-12-11']?.total,
      6000,
      'Alias cascade duplicates must not inflate 2026-12-11'
    );
    assert.equal(hist1.dailyMap['2026-12-12']?.total, genuineOnlyArchiveTok);
    assert.equal(hist1.dailyMap['2026-12-13']?.total, genuineMultiDayExtraTok);

    // Verify archive_v2.json write-back succeeded cleanly past assertMonotonicArchiveWrite and pruned stale entries on disk
    const diskV2 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
    assert.equal(
      diskV2.archiveRevision,
      8,
      'archiveRevision must increment cleanly after monotonic write-back'
    );
    assert.equal(
      diskV2.unpersistedBySource?.desktop?.[cidA],
      undefined,
      'Persisted cidA must be removed from unpersistedBySource.desktop'
    );
    assert.equal(
      diskV2.unpersistedBySource?.desktop?.[`  ${cidA.toUpperCase()}  `],
      undefined,
      'Raw mixed-case cidA key must be removed'
    );
    assert.equal(
      diskV2.unpersistedBySource?.desktop?.[cidAlias],
      undefined,
      'Persisted aliasCascadeId must be removed from unpersistedBySource.desktop'
    );
    assert.equal(
      diskV2.unpersistedBySource?.desktop?.[cidAliasMixed.toLowerCase()],
      undefined,
      'Persisted mixed-case aliasCascadeId must be removed'
    );
    assert.deepEqual(
      Object.keys(diskV2.unpersistedBySource?.desktop?.[cidMultiDay] || {}),
      ['2026-12-13'],
      'Only unpersisted day of multi-day session may remain'
    );
    assert.equal(
      diskV2.unpersistedBySource?.desktop?.[cidOnlyArchive]?.['2026-12-12']?.total,
      genuineOnlyArchiveTok,
      'Genuinely unpersisted cidOnlyArchive must be preserved'
    );
    assert.equal(
      diskV2.unpersistedBySource?.cli?.[cidCli],
      undefined,
      'Persisted CLI session must be removed from unpersistedBySource.cli'
    );
    assert.equal(
      diskV2.unpersistedBySource?.cli?.[cidCrossSource]?.['2026-12-10']?.total,
      genuineCrossSourceCliTok,
      'Distinct-source CLI entry must not be pruned by desktop persisted row'
    );
    assert.ok(
      Object.keys(diskV2.dailyMapBySource?.all || {}).length >= 5,
      'Monotonic dailyMapBySource.all must preserve previous days without regression'
    );

    // SECOND call MUST remain strictly idempotent (higher dailyMapBySource.all on disk must NOT reinflate totals)
    const hist2 = await collector.collectTokenHistoryAsync(collectOpts);
    assert.equal(hist2.accountingInvariants?.ok, true);
    assert.equal(hist2.summary.grandTotalTokens, persistedTotal + expectedGenuineUnpersistedTok);
    assert.equal(hist2.usageByAccount[scopeA]?.totalTokens, persistedTotal);
    assert.equal(hist2.unattributedUsage?.totalTokens, expectedGenuineUnpersistedTok);

    // 100%-persisted sandbox parity check: when every archive unpersisted entry is already in SQLite, unattributedUsage drops to 0 on FIRST call
    const wsClean = makeTempWorkspace('acv-round5-zero-unattr-');
    const cliClean = path.join(wsClean.root, '.gemini', 'cli');
    fs.mkdirSync(cliClean, { recursive: true });
    try {
      seedSqliteLedger(wsClean.ledgerPath, [
        {
          callId: 'solo-persisted#1',
          cascadeId: 'cas-solo-persisted',
          aliasCascadeIds: ['cas-solo-alias'],
          stepIndex: 1,
          source: 'desktop',
          date: '2026-12-10',
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 9, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 10000,
          cacheReadTokens: 20000,
          outputTokens: 5000,
          totalTokens: 35000,
          costUSD: 0.2
        }
      ]);
      const cleanArchivePath = path.join(wsClean.agDir, 'token_usage_archive_v2.json');
      fs.writeFileSync(
        cleanArchivePath,
        JSON.stringify(
          {
            version: '2.0.0',
            archiveRevision: 3,
            legacyBaselineMigrated: true,
            firstUseDate: '2026-12-10',
            frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
            unpersistedBySource: {
              desktop: {
                'cas-solo-persisted': {
                  '2026-12-10': { total: 35000, input: 10000, cache: 20000, output: 5000, steps: 1 }
                },
                'cas-solo-alias': {
                  '2026-12-10': { total: 35000, input: 10000, cache: 20000, output: 5000, steps: 1 }
                }
              },
              cli: {}
            },
            dailyMapBySource: {
              all: {
                '2026-12-10': { total: 105000, input: 30000, cache: 60000, output: 15000, steps: 3 }
              },
              desktop: {
                '2026-12-10': { total: 105000, input: 30000, cache: 60000, output: 15000, steps: 3 }
              },
              cli: {},
              legacyUnallocated: {}
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const histZero = await collector.collectTokenHistoryAsync({
        agDir: wsClean.agDir,
        agCliDir: cliClean,
        stateDir: wsClean.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      });
      assert.equal(histZero.accountingInvariants?.ok, true);
      assert.equal(histZero.unattributedUsage?.totalTokens || 0, 0);
      assert.equal(histZero.unattributedUsage?.callCount || 0, 0);
      assert.equal(histZero.summary.grandTotalTokens, 35000);
      assert.equal(histZero.usageOverviewReconciliation?.tokens?.grandTotal, 35000);
      const cleanDiskV2 = JSON.parse(fs.readFileSync(cleanArchivePath, 'utf8'));
      assert.equal(cleanDiskV2.archiveRevision, 4);
      assert.deepEqual(cleanDiskV2.unpersistedBySource?.desktop, {});
    } finally {
      rmSafe(wsClean.root);
    }
  } finally {
    rmSafe(ws.root);
  }
});

test('Round 5 hardening: dedupes mixed-case/zero-token/prototype archive unpersisted keys, avoids legacyBaselineMigrated double-counting, prevents readOnly archiveSig poisoning, and preserves aliasCascadeIds across call merges', async () => {
  const scopeA = accountsMod.buildAccountScopeKey('round5-edge@example.com');

  // 1. Mixed-case duplicate keys + 0-token & prototype garbage keys in archive_v2 unpersistedBySource must take max (not sum) and prune cleanly
  {
    const ws = makeTempWorkspace('acv-round5-dedup-keys-');
    const cliDir = path.join(ws.root, '.gemini', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    try {
      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'p-dedup#1',
          cascadeId: 'cas-p-dedup',
          stepIndex: 1,
          source: 'desktop',
          date: '2026-12-10',
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 500,
          cacheReadTokens: 0,
          outputTokens: 500,
          totalTokens: 1000,
          costUSD: 0.01
        }
      ]);
      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      // Inject a literal "__proto__" key alongside "constructor" in the serialized JSON on disk
      const rawV2Json = JSON.stringify(
        {
          version: '2.0.0',
          archiveRevision: 5,
          legacyBaselineMigrated: true,
          firstUseDate: '2026-12-10',
          frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
          unpersistedBySource: {
            desktop: {
              'Cas-Dup': {
                '2026-12-12': { total: 1000, input: 400, cache: 400, output: 200, steps: 1 }
              },
              '  cas-dup  ': {
                '2026-12-12': { total: 1200, input: 500, cache: 400, output: 300, steps: 2 },
                '2026-12-13': { total: 600, input: 200, cache: 300, output: 100, steps: 1 }
              },
              'cas-zero-garbage': {
                '2026-12-14': { total: 0, input: 0, cache: 0, output: 0, steps: 0 }
              },
              'cas-empty-days': {},
              constructor: {
                '2026-12-12': { total: 9999, input: 9999, cache: 0, output: 0, steps: 1 }
              }
            },
            cli: {}
          },
          dailyMapBySource: {
            all: {
              '2026-12-10': { total: 1000, input: 500, cache: 0, output: 500, steps: 1 },
              '2026-12-12': { total: 1200, input: 500, cache: 400, output: 300, steps: 2 },
              '2026-12-13': { total: 600, input: 200, cache: 300, output: 100, steps: 1 }
            },
            desktop: {},
            cli: {},
            legacyUnallocated: {}
          }
        },
        null,
        2
      ).replace(
        '"constructor": {',
        '"__proto__": { "2026-12-12": { "total": 8888, "input": 8888, "cache": 0, "output": 0, "steps": 1 } },\n      "constructor": {'
      );
      fs.writeFileSync(archivePathV2, rawV2Json, 'utf8');

      const h1 = await collector.collectTokenHistoryAsync({
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      });
      assert.equal(h1.accountingInvariants?.ok, true);
      assert.equal(
        h1.unattributedUsage?.totalTokens,
        1800,
        'Mixed-case duplicates must deduplicate via max (1200 + 600), not sum (2200 + 600)'
      );
      assert.equal(h1.summary.grandTotalTokens, 2800);
      assert.equal(h1.dailyMap['2026-12-12']?.total, 1200);
      assert.equal(h1.dailyMap['2026-12-13']?.total, 600);

      const diskV2 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.deepEqual(
        Object.keys(diskV2.unpersistedBySource?.desktop || {}),
        ['cas-dup'],
        'Only canonical cas-dup key may remain on disk'
      );
      assert.equal(diskV2.unpersistedBySource.desktop['cas-dup']['2026-12-12']?.total, 1200);
      assert.equal(diskV2.unpersistedBySource.desktop['cas-dup']['2026-12-13']?.total, 600);
      assert.equal(
        Object.prototype.hasOwnProperty.call(diskV2.unpersistedBySource.desktop, 'constructor'),
        false
      );
    } finally {
      rmSafe(ws.root);
    }
  }

  // 2. legacyBaselineMigrated !== true combined with unpersistedBySource + legacy v1 archive must not double-freeze preservedUnpersistedDaily
  {
    const ws = makeTempWorkspace('acv-round5-legacy-mig-');
    const cliDir = path.join(ws.root, '.gemini', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    try {
      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'p-leg#1',
          cascadeId: 'cas-p-leg',
          stepIndex: 1,
          source: 'desktop',
          date: '2026-12-10',
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 1000,
          cacheReadTokens: 0,
          outputTokens: 500,
          totalTokens: 1500,
          costUSD: 0.01
        }
      ]);
      fs.writeFileSync(
        path.join(ws.agDir, 'token_usage_archive_v1.json'),
        JSON.stringify(
          {
            firstUseDate: '2026-12-10',
            maxConversations: 2,
            dailyMap: {
              '2026-12-12': { total: 3000, input: 1200, cache: 1200, output: 600, steps: 3 }
            }
          },
          null,
          2
        ),
        'utf8'
      );
      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      fs.writeFileSync(
        archivePathV2,
        JSON.stringify(
          {
            version: '2.0.0',
            archiveRevision: 5,
            legacyBaselineMigrated: false,
            firstUseDate: '2026-12-10',
            unpersistedBySource: {
              desktop: {
                'cas-only-leg': {
                  '2026-12-12': { total: 2200, input: 800, cache: 1000, output: 400, steps: 2 }
                }
              },
              cli: {}
            },
            dailyMapBySource: {
              all: {
                '2026-12-10': { total: 1500, input: 1000, cache: 0, output: 500, steps: 1 },
                '2026-12-12': { total: 2200, input: 800, cache: 1000, output: 400, steps: 2 }
              },
              desktop: {
                '2026-12-10': { total: 1500, input: 1000, cache: 0, output: 500, steps: 1 },
                '2026-12-12': { total: 2200, input: 800, cache: 1000, output: 400, steps: 2 }
              },
              cli: {},
              legacyUnallocated: {}
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const h1 = await collector.collectTokenHistoryAsync({
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      });
      assert.equal(h1.accountingInvariants?.ok, true);
      assert.equal(
        h1.dailyMap['2026-12-12']?.total,
        3000,
        '2026-12-12 must equal 2200 unpersisted + 800 legacyUnallocated (3000 total), not 5200'
      );
      assert.equal(h1.summary.grandTotalTokens, 4500);
      const diskV2 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.equal(diskV2.legacyBaselineMigrated, true);
      assert.equal(
        diskV2.frozenLegacyBySource?.desktop?.['2026-12-12'],
        undefined,
        'Unpersisted entry must not be frozen into frozenLegacyBySource.desktop'
      );
      assert.equal(diskV2.frozenLegacyBySource?.legacyUnallocated?.['2026-12-12']?.total, 800);

      const h2 = await collector.collectTokenHistoryAsync({
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      });
      assert.equal(h2.summary.grandTotalTokens, 4500);
    } finally {
      rmSafe(ws.root);
    }
  }

  // 3. readOnly=true must not mutate disk or poison _lastArchiveSig; subsequent production-style write (without options.agDir) must clean stale liveSet & non-canonical entries once and stay idempotent
  {
    const ws = makeTempWorkspace('acv-round5-readonly-');
    const cliDir = path.join(ws.root, '.gemini', 'antigravity-cli');
    fs.mkdirSync(cliDir, { recursive: true });
    const origUserProfile = process.env.USERPROFILE;
    const origAgDirEnv = process.env.AG_DIR;
    try {
      process.env.USERPROFILE = ws.root;
      delete process.env.AG_DIR;
      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'p-ro#1',
          cascadeId: 'cas-ro-live',
          stepIndex: 1,
          source: 'desktop',
          date: '2026-12-10',
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 1000,
          cacheReadTokens: 0,
          outputTokens: 500,
          totalTokens: 1500,
          costUSD: 0.01
        }
      ]);
      const tDir = path.join(ws.agDir, 'brain', 'cas-ro-live');
      fs.mkdirSync(tDir, { recursive: true });
      fs.writeFileSync(path.join(tDir, 'transcript.jsonl'), '', 'utf8');
      fs.writeFileSync(
        path.join(ws.agDir, 'token_usage_archive_v1.json'),
        JSON.stringify(
          {
            firstUseDate: '2026-12-10',
            maxConversations: 1,
            dailyMap: {}
          },
          null,
          2
        ),
        'utf8'
      );
      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      const initialV2Raw = JSON.stringify(
        {
          version: '2.0.0',
          archiveRevision: 9,
          legacyBaselineMigrated: true,
          firstUseDate: '2026-12-10',
          frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
          unpersistedBySource: {
            desktop: {
              'cas-ro-live': {
                '2026-12-10': { total: 1500, input: 1000, cache: 0, output: 500, steps: 1 }
              },
              '  CAS-RO-KEEP  ': {
                '2026-12-12': { total: 500, input: 200, cache: 200, output: 100, steps: 1 }
              }
            },
            cli: {}
          },
          dailyMapBySource: {
            all: {
              '2026-12-10': { total: 1500, input: 1000, cache: 0, output: 500, steps: 1 },
              '2026-12-12': { total: 500, input: 200, cache: 200, output: 100, steps: 1 }
            },
            desktop: {},
            cli: {},
            legacyUnallocated: {}
          }
        },
        null,
        2
      );
      fs.writeFileSync(archivePathV2, initialV2Raw, 'utf8');

      const prodOpts = {
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false,
        disableWorker: true
      };

      const hRo = await collector.collectTokenHistoryAsync({ ...prodOpts, readOnly: true });
      assert.equal(hRo.accountingInvariants?.ok, true);
      assert.equal(hRo.summary.grandTotalTokens, 2000);
      assert.equal(hRo.unattributedUsage?.totalTokens, 500);
      assert.equal(
        fs.readFileSync(archivePathV2, 'utf8'),
        initialV2Raw,
        'readOnly=true must leave archive_v2.json untouched on disk'
      );

      const hRw1 = await collector.collectTokenHistoryAsync({ ...prodOpts, readOnly: false });
      assert.equal(hRw1.summary.grandTotalTokens, 2000);
      const diskRw1 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.equal(
        diskRw1.archiveRevision,
        10,
        'First readOnly=false call after readOnly=true must persist cleaned archive'
      );
      assert.deepEqual(Object.keys(diskRw1.unpersistedBySource?.desktop || {}), ['cas-ro-keep']);

      const hRw2 = await collector.collectTokenHistoryAsync({ ...prodOpts, readOnly: false });
      assert.equal(hRw2.summary.grandTotalTokens, 2000);
      const diskRw2 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.equal(
        diskRw2.archiveRevision,
        10,
        'Subsequent clean run must not spuriously rewrite archive_v2.json'
      );
    } finally {
      if (origUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = origUserProfile;
      if (origAgDirEnv === undefined) delete process.env.AG_DIR;
      else process.env.AG_DIR = origAgDirEnv;
      rmSafe(ws.root);
    }
  }

  // 4. recordModelCallsLockedAsync / mergeSameCallRecords must preserve & union aliasCascadeIds regardless of whether incoming or base wins token usage
  {
    const ws = makeTempWorkspace('acv-round5-merge-alias-');
    const cliDir = path.join(ws.root, '.gemini', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    try {
      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'resp_alias_merge_1',
          responseId: 'resp_alias_merge_1',
          cascadeId: 'cas-merge-primary',
          aliasCascadeIds: ['cas-merge-alias-a'],
          stepIndex: 1,
          source: 'desktop',
          date: '2026-12-10',
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
          model: 'gemini-2.5-pro',
          status: 'final',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 1000,
          cacheReadTokens: 0,
          outputTokens: 500,
          totalTokens: 1500,
          costUSD: 0.01
        }
      ]);
      // Merge incoming with LOWER tokens (takeIncUsage=false) carrying a second aliasCascadeId
      await collector.recordModelCallsLockedAsync(
        [
          {
            callId: 'resp_alias_merge_1',
            responseId: 'resp_alias_merge_1',
            cascadeId: 'cas-merge-primary',
            aliasCascadeIds: ['cas-merge-alias-b'],
            stepIndex: 1,
            source: 'desktop',
            date: '2026-12-10',
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
            model: 'gemini-2.5-pro',
            inputTokens: 500,
            cacheReadTokens: 0,
            outputTokens: 100,
            totalTokens: 600
          }
        ],
        { agDir: ws.agDir, stateDir: ws.stateDir }
      );

      // Merge incoming with HIGHER tokens (takeIncUsage=true) without aliasCascadeIds
      await collector.recordModelCallsLockedAsync(
        [
          {
            callId: 'resp_alias_merge_1',
            responseId: 'resp_alias_merge_1',
            cascadeId: 'cas-merge-primary',
            stepIndex: 1,
            source: 'desktop',
            date: '2026-12-10',
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
            model: 'gemini-2.5-pro',
            inputTokens: 1500,
            cacheReadTokens: 0,
            outputTokens: 600,
            totalTokens: 2100
          }
        ],
        { agDir: ws.agDir, stateDir: ws.stateDir }
      );

      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      fs.writeFileSync(
        archivePathV2,
        JSON.stringify(
          {
            version: '2.0.0',
            archiveRevision: 2,
            legacyBaselineMigrated: true,
            firstUseDate: '2026-12-10',
            frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
            unpersistedBySource: {
              desktop: {
                'cas-merge-alias-a': {
                  '2026-12-10': { total: 1500, input: 1000, cache: 0, output: 500, steps: 1 }
                },
                'cas-merge-alias-b': {
                  '2026-12-10': { total: 600, input: 500, cache: 0, output: 100, steps: 1 }
                }
              },
              cli: {}
            },
            dailyMapBySource: {
              all: { '2026-12-10': { total: 4200, input: 3000, cache: 0, output: 1200, steps: 3 } },
              desktop: {},
              cli: {},
              legacyUnallocated: {}
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const hMerged = await collector.collectTokenHistoryAsync({
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      });
      assert.equal(hMerged.accountingInvariants?.ok, true);
      assert.equal(hMerged.summary.grandTotalTokens, 2100);
      assert.equal(
        hMerged.unattributedUsage?.totalTokens || 0,
        0,
        'Both merged aliasCascadeIds must suppress stale unpersisted archive entries'
      );
      const diskMerged = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.deepEqual(diskMerged.unpersistedBySource?.desktop, {});
    } finally {
      rmSafe(ws.root);
    }
  }

  // 5. Fine-grained unpersistedStepKeys preserves unpersisted step 2 alongside persisted steps 0 & 1, and prunes cleanly once step 2 is persisted
  {
    const ws = makeTempWorkspace('acv-round6-fine-grained-steps-');
    const cliDir = path.join(ws.root, '.gemini', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    try {
      const cidFg = 'cas-round6-fine-grained';
      const dateStr = '2026-12-10';
      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'fg-step-0',
          cascadeId: cidFg,
          stepIndex: 0,
          source: 'desktop',
          date: dateStr,
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 700,
          cacheReadTokens: 200,
          outputTokens: 100,
          totalTokens: 1000,
          costUSD: 0.01
        },
        {
          callId: `${cidFg}#1`,
          cascadeId: cidFg,
          stepIndex: 1,
          source: 'desktop',
          date: dateStr,
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 10, 1, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 400,
          cacheReadTokens: 0,
          outputTokens: 100,
          totalTokens: 500,
          costUSD: 0.005
        }
      ]);
      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      fs.writeFileSync(
        archivePathV2,
        JSON.stringify(
          {
            version: '2.0.0',
            archiveRevision: 4,
            legacyBaselineMigrated: true,
            firstUseDate: dateStr,
            frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
            unpersistedBySource: {
              desktop: {
                [cidFg]: {
                  [dateStr]: {
                    total: 300,
                    input: 250,
                    cache: 0,
                    output: 50,
                    steps: 1,
                    unpersistedStepKeys: ['s:2']
                  }
                }
              },
              cli: {}
            },
            dailyMapBySource: {
              all: { [dateStr]: { total: 1800, input: 1350, cache: 200, output: 250, steps: 3 } },
              desktop: {
                [dateStr]: { total: 1800, input: 1350, cache: 200, output: 250, steps: 3 }
              },
              cli: {},
              legacyUnallocated: {}
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const fgOpts = {
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      };

      const hKeep = await collector.collectTokenHistoryAsync(fgOpts);
      assert.equal(hKeep.accountingInvariants?.ok, true);
      assert.equal(
        hKeep.summary.grandTotalTokens,
        1800,
        'Fine-grained unpersistedStepKeys must preserve unpersisted step 2 alongside persisted steps 0 & 1'
      );
      assert.equal(hKeep.unattributedUsage?.totalTokens, 300);
      assert.equal(hKeep.dailyMap[dateStr]?.total, 1800);
      const diskKeep = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.equal(diskKeep.unpersistedBySource?.desktop?.[cidFg]?.[dateStr]?.total, 300);
      assert.deepEqual(
        diskKeep.unpersistedBySource?.desktop?.[cidFg]?.[dateStr]?.unpersistedStepKeys,
        ['s:2']
      );

      // Persist step 2 into SQLite -> fine-grained unpersisted entry must now prune cleanly with 0 double-counting
      await collector.recordModelCallsLockedAsync(
        [
          {
            callId: 'fg-step-2-persisted',
            cascadeId: cidFg,
            stepIndex: 2,
            source: 'desktop',
            date: dateStr,
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 10, 2, 0),
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 250,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 300,
            costUSD: 0.003
          }
        ],
        { agDir: ws.agDir, stateDir: ws.stateDir }
      );

      const hPruned = await collector.collectTokenHistoryAsync(fgOpts);
      assert.equal(hPruned.accountingInvariants?.ok, true);
      assert.equal(
        hPruned.summary.grandTotalTokens,
        1800,
        'Once step 2 is persisted to SQLite, fine-grained entry must prune without double-counting'
      );
      assert.equal(hPruned.unattributedUsage?.totalTokens || 0, 0);
      assert.equal(hPruned.dailyMap[dateStr]?.total, 1800);
      const diskPruned = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.deepEqual(diskPruned.unpersistedBySource?.desktop, {});
    } finally {
      rmSafe(ws.root);
    }
  }

  // 6. Edge-case hardening: legacy + fine-grained mixed-case merge must not mislabel legacy totals, whitespace/boolean stepIndex must not coerce to s:0, and k:<callId> + aliasCascadeIds fine-grained keys prune cleanly
  {
    const ws = makeTempWorkspace('acv-round6-edge-cases-');
    const cliDir = path.join(ws.root, '.gemini', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    try {
      const dateStr = '2026-12-10';
      const cidMix = 'cas-round6-mix-legacy-fg';
      const cidBadStep = 'cas-round6-whitespace-step';
      const cidCallIdKey = 'cas-round6-callid-key';
      const cidAliasPri = 'cas-round6-alias-pri';
      const cidAliasSec = 'cas-round6-alias-sec';

      seedSqliteLedger(ws.ledgerPath, [
        {
          callId: 'bad-ws-step',
          cascadeId: cidBadStep,
          stepIndex: '   ',
          source: 'desktop',
          date: dateStr,
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 9, 0, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 500,
          cacheReadTokens: 0,
          outputTokens: 100,
          totalTokens: 600,
          costUSD: 0.006
        },
        {
          callId: 'callid-persisted-0',
          cascadeId: cidCallIdKey,
          stepIndex: 0,
          source: 'desktop',
          date: dateStr,
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 9, 1, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 800,
          cacheReadTokens: 0,
          outputTokens: 200,
          totalTokens: 1000,
          costUSD: 0.01
        },
        {
          callId: 'alias-s0',
          cascadeId: cidAliasPri,
          aliasCascadeIds: [cidAliasSec],
          stepIndex: 0,
          source: 'desktop',
          date: dateStr,
          dateSource: 'transcript',
          timestamp: Date.UTC(2026, 11, 10, 9, 2, 0),
          model: 'gemini-2.5-pro',
          accountScopeKey: scopeA,
          accountAttributionConfidence: 'session_window_verified',
          inputTokens: 700,
          cacheReadTokens: 0,
          outputTokens: 200,
          totalTokens: 900,
          costUSD: 0.009
        }
      ]);

      const archivePathV2 = path.join(ws.agDir, 'token_usage_archive_v2.json');
      fs.writeFileSync(
        archivePathV2,
        JSON.stringify(
          {
            version: '2.0.0',
            archiveRevision: 4,
            legacyBaselineMigrated: true,
            firstUseDate: dateStr,
            frozenLegacyBySource: { desktop: {}, cli: {}, legacyUnallocated: {} },
            unpersistedBySource: {
              desktop: {
                [cidMix.toUpperCase()]: {
                  [dateStr]: { total: 1000, input: 800, cache: 0, output: 200, steps: 2 }
                },
                [cidMix]: {
                  [dateStr]: {
                    total: 300,
                    input: 250,
                    cache: 0,
                    output: 50,
                    steps: 1,
                    unpersistedStepKeys: ['s:2']
                  }
                },
                [cidBadStep]: {
                  [dateStr]: {
                    total: 250,
                    input: 200,
                    cache: 0,
                    output: 50,
                    steps: 1,
                    unpersistedStepKeys: ['s:0']
                  }
                },
                [cidCallIdKey]: {
                  [dateStr]: {
                    total: 400,
                    input: 300,
                    cache: 0,
                    output: 100,
                    steps: 1,
                    unpersistedStepKeys: ['k:callid-unp-2']
                  }
                },
                [cidAliasSec]: {
                  [dateStr]: {
                    total: 350,
                    input: 300,
                    cache: 0,
                    output: 50,
                    steps: 1,
                    unpersistedStepKeys: ['s:2']
                  }
                }
              },
              cli: {}
            },
            dailyMapBySource: {
              all: { [dateStr]: { total: 4500, input: 3600, cache: 0, output: 900, steps: 8 } },
              desktop: { [dateStr]: { total: 4500, input: 3600, cache: 0, output: 900, steps: 8 } },
              cli: {},
              legacyUnallocated: {}
            }
          },
          null,
          2
        ),
        'utf8'
      );

      const edgeOpts = {
        agDir: ws.agDir,
        agCliDir: cliDir,
        stateDir: ws.stateDir,
        wslRoots: [],
        userStatus: null,
        force: true,
        forceRefresh: true,
        skipHostFetch: true,
        includeWsl: false
      };

      const h1 = await collector.collectTokenHistoryAsync(edgeOpts);
      assert.equal(h1.accountingInvariants?.ok, true);
      // Persisted: 600 + 1000 + 900 = 2500; Unpersisted: 1000 (legacy mix) + 250 (s:0) + 400 (k:callid-unp-2) + 350 (alias s:2) = 2000; Grand = 4500
      assert.equal(
        h1.summary.grandTotalTokens,
        4500,
        'Whitespace stepIndex must not coerce to s:0 and all genuine unpersisted steps must be preserved'
      );
      assert.equal(h1.unattributedUsage?.totalTokens, 2000);
      const disk1 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.equal(
        disk1.unpersistedBySource?.desktop?.[cidMix]?.[dateStr]?.unpersistedStepKeys,
        undefined,
        'Strictly larger legacy record must not inherit unpersistedStepKeys from a smaller duplicate'
      );
      assert.deepEqual(
        disk1.unpersistedBySource?.desktop?.[cidBadStep]?.[dateStr]?.unpersistedStepKeys,
        ['s:0']
      );
      assert.deepEqual(
        disk1.unpersistedBySource?.desktop?.[cidCallIdKey]?.[dateStr]?.unpersistedStepKeys,
        ['k:callid-unp-2']
      );
      assert.deepEqual(
        disk1.unpersistedBySource?.desktop?.[cidAliasSec]?.[dateStr]?.unpersistedStepKeys,
        ['s:2']
      );

      // Persist legacy cidMix step 0, callid-unp-2 (without stepIndex), and alias step 2 -> all three must prune cleanly with 0 double-counting while cidBadStep s:0 stays preserved
      await collector.recordModelCallsLockedAsync(
        [
          {
            callId: 'mix-s0',
            cascadeId: cidMix,
            stepIndex: 0,
            source: 'desktop',
            date: dateStr,
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 9, 3, 0),
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 800,
            cacheReadTokens: 0,
            outputTokens: 200,
            totalTokens: 1000,
            costUSD: 0.01
          },
          {
            callId: 'callid-unp-2',
            cascadeId: cidCallIdKey,
            source: 'desktop',
            date: dateStr,
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 9, 4, 0),
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 300,
            cacheReadTokens: 0,
            outputTokens: 100,
            totalTokens: 400,
            costUSD: 0.004
          },
          {
            callId: 'alias-s2',
            cascadeId: cidAliasPri,
            aliasCascadeIds: [cidAliasSec],
            stepIndex: 2,
            source: 'desktop',
            date: dateStr,
            dateSource: 'transcript',
            timestamp: Date.UTC(2026, 11, 10, 9, 5, 0),
            model: 'gemini-2.5-pro',
            accountScopeKey: scopeA,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 300,
            cacheReadTokens: 0,
            outputTokens: 50,
            totalTokens: 350,
            costUSD: 0.0035
          }
        ],
        { agDir: ws.agDir, stateDir: ws.stateDir }
      );

      const h2 = await collector.collectTokenHistoryAsync(edgeOpts);
      assert.equal(h2.accountingInvariants?.ok, true);
      assert.equal(
        h2.summary.grandTotalTokens,
        4500,
        'Persisting legacy mix, k:<callId>, and alias s:2 must prune cleanly with zero double-counting'
      );
      assert.equal(
        h2.unattributedUsage?.totalTokens,
        250,
        'Only genuine unpersisted s:0 on cidBadStep should remain unattributed'
      );
      const disk2 = JSON.parse(fs.readFileSync(archivePathV2, 'utf8'));
      assert.deepEqual(Object.keys(disk2.unpersistedBySource?.desktop || {}), [cidBadStep]);
    } finally {
      rmSafe(ws.root);
    }
  }
});
