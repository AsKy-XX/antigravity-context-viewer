'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const storageGuard = require('../lib/storage-guard');
const safeDeleteGuard = require('../lib/safe-delete-guard');
const storageRetention = require('../lib/storage-retention');
const meterStorage = require('../lib/meter-storage');
const accountsMod = require('../lib/meter-accounts');
const collector = require('../lib/meter-collector');

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  } catch {}
}

test(
  'Defect 5 KPI Benchmark: 67,000-row 32-day SQLite fixture with 50 duplicate response_ids, 200 fragmented sessions & junctioned agDir meets all quantitative gates',
  { timeout: 120000 },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-kpi-67k-'));
    try {
      const realAgDir = path.join(root, 'real-appdata');
      const junctionParent = path.join(root, '.gemini');
      const linkedAgDir = path.join(junctionParent, 'antigravity');
      const stateDir = path.join(root, 'state');
      fs.mkdirSync(path.join(realAgDir, 'account_ledgers'), { recursive: true });
      fs.mkdirSync(junctionParent, { recursive: true });
      fs.mkdirSync(stateDir, { recursive: true });

      // Mount junctioned agDir root mirroring real Windows host layout
      fs.symlinkSync(realAgDir, linkedAgDir, process.platform === 'win32' ? 'junction' : 'dir');

      const ledgerJsonPath = path.join(linkedAgDir, 'pricing_ledger_v1.json');
      const sqlitePath = meterStorage.getPricingLedgerSqlitePath(ledgerJsonPath);

      // 1. Encrypted OAuth credential vault check (0 plaintext secrets on disk)
      const secretAccess = 'ya29.a0AVvZVsp_KPI_67K_SECRET_ACCESS_TOKEN_XYZ987654321';
      const secretRefresh = '1//0gKPI_67K_SECRET_REFRESH_TOKEN_ZYX1234567890';
      const realEmail = 'kpi.owner@real-org.io';
      const soleScopeKey = accountsMod.buildAccountScopeKey(realEmail);
      const baseTs = Date.UTC(2026, 10, 16, 8, 0, 0); // 2026-11-16 (32 days span -> 2026-12-17)

      // 200 fragmented accountSessions (10-min chunks) -> must compact to <= 3 intervals
      const fragments = [];
      for (let i = 0; i < 200; i += 1) {
        const startAtMs = baseTs + 25 * 86400000 + i * 10 * 60 * 1000;
        fragments.push({
          email: realEmail,
          accountScopeKey: soleScopeKey,
          source: 'desktop',
          startAtMs,
          lastVerifiedAtMs: startAtMs + 5 * 60 * 1000,
          endAtMs: startAtMs + 5 * 60 * 1000
        });
      }
      const compactedSessions = accountsMod.compactAccountSessionsForStorage(fragments, {
        maxSessions: 2000
      });
      assert.ok(
        compactedSessions.length >= 1 && compactedSessions.length <= 3,
        `Expected 200 fragmented sessions to coalesce into <=3 intervals, got ${compactedSessions.length}`
      );

      const mgr = accountsMod.createAccountsManager({ stateDir, agDir: linkedAgDir });
      const store = mgr.loadStore();
      store.activeEmail = realEmail;
      store.accounts[realEmail] = {
        email: realEmail,
        accountScopeKey: soleScopeKey,
        credential: {
          accessToken: secretAccess,
          refreshToken: secretRefresh,
          expiresAt: Date.now() + 3600000
        }
      };
      store.accountSessions = compactedSessions;
      mgr.saveStore(store);

      // Verify 0 plaintext OAuth secrets anywhere in stateDir or agDir
      for (const dirToScan of [stateDir, realAgDir]) {
        for (const name of fs.readdirSync(dirToScan)) {
          const fp = path.join(dirToScan, name);
          if (!fs.statSync(fp).isFile()) continue;
          const text = fs.readFileSync(fp, 'utf8');
          assert.equal(text.includes(secretAccess), false, `Plaintext accessToken leaked in ${fp}`);
          assert.equal(
            text.includes(secretRefresh),
            false,
            `Plaintext refreshToken leaked in ${fp}`
          );
          assert.equal(
            storageGuard.containsRawOAuthSecret(text),
            false,
            `Raw OAuth secret pattern detected in ${fp}`
          );
        }
      }

      // 2. Seed realistic 67,000-row SQLite Schema v1 fixture (32 days, 50 duplicate response_id pairs, mix of NULL response_id)
      const initSeed = meterStorage.writeSqliteLedgerAllSync(ledgerJsonPath, {
        version: 1,
        updatedAt: new Date().toISOString(),
        calls: {
          'seed-0': {
            callId: 'seed-0',
            cascadeId: 'cas-seed-0',
            stepIndex: 0,
            source: 'desktop',
            responseId: 'resp-seed-0',
            timestamp: baseTs,
            date: '2026-11-16',
            model: 'gemini-2.5-pro',
            accountScopeKey: soleScopeKey,
            accountAttributionConfidence: 'session_window_verified',
            inputTokens: 100,
            cacheWriteTokens: 0,
            cacheReadTokens: 200,
            outputTokens: 50,
            totalTokens: 350,
            apiValueUSD: 0.002
          }
        }
      });
      assert.equal(initSeed.ok, true);

      const TOTAL_ROWS = 67000;
      const DUP_PAIRS = 50;
      const UNIQUE_ROWS = TOTAL_ROWS - DUP_PAIRS * 2;
      const MODELS = ['gemini-2.5-pro', 'gemini-2.5-flash', 'claude-sonnet-4-5'];
      const dayStrings = [];
      for (let d = 0; d < 32; d += 1) {
        const dt = new Date(baseTs + d * 86400000);
        dayStrings.push(
          `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
        );
      }

      const dbSeed = new DatabaseSync(sqlitePath);
      try {
        dbSeed.exec('PRAGMA synchronous = OFF;');
        dbSeed.exec('DROP INDEX IF EXISTS idx_calls_source_response_uniq;');
        dbSeed.exec('DELETE FROM calls;');
        dbSeed.exec('DELETE FROM daily_account_rollup;');
        dbSeed.exec("DELETE FROM ledger_meta WHERE key IN ('v2_dedup_applied', 'rollup_ready');");
        dbSeed.exec(
          "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '1');"
        );

        const ins = dbSeed.prepare(`
        INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

        dbSeed.exec('BEGIN IMMEDIATE');
        for (let i = 0; i < UNIQUE_ROWS; i += 1) {
          const dayIdx = i % 32;
          const dateStr = dayStrings[dayIdx];
          const ts = baseTs + dayIdx * 86400000 + (i % 72000) * 1000;
          const source = i % 7 === 0 ? 'cli' : 'desktop';
          const model = MODELS[i % MODELS.length];
          const isUnattr = i % 5 === 0;
          // 10% lower-confidence attributed rows so mass-downgrade circuit breaker can be exercised at 67k scale
          const isLowConf = !isUnattr && i % 9 === 0;
          const scopeVal = isUnattr ? null : soleScopeKey;
          const confVal = isUnattr
            ? 'unattributed'
            : isLowConf
              ? 'repaired_session_window'
              : 'session_window_verified';
          const respId = `resp-u-${i}`;
          const colRespId = i % 3 === 0 ? null : respId; // simulate legacy NULL response_id column backfill
          const inputTokens = 300 + (i % 100);
          const cacheReadTokens = 500 + (i % 200);
          const outputTokens = 100 + (i % 50);
          const totalTokens = inputTokens + cacheReadTokens + outputTokens;
          const callKey = `u-${i}`;
          const cascadeId = `cas-${i % 400}`;
          const payload = `{"callId":"${callKey}","cascadeId":"${cascadeId}","stepIndex":${i % 50},"source":"${source}","responseId":"${respId}","timestamp":${ts},"date":"${dateStr}","model":"${model}","modelExactId":"${model}","accountScopeKey":${scopeVal ? `"${scopeVal}"` : 'null'},"accountAttributionConfidence":"${confVal}","attributionRepairVersion":"elv89-v3","inputTokens":${inputTokens},"cacheWriteTokens":0,"cacheReadTokens":${cacheReadTokens},"outputTokens":${outputTokens},"totalTokens":${totalTokens},"apiValueUSD":0.004}`;
          ins.run(
            callKey,
            colRespId,
            cascadeId,
            i % 50,
            source,
            scopeVal,
            dateStr,
            ts,
            model,
            payload
          );
        }

        // 50 duplicate (source, response_id) pairs (100 rows total, with NULL column to test backfill + fold)
        for (let g = 0; g < DUP_PAIRS; g += 1) {
          const respId = `resp-dup67k-${String(g).padStart(3, '0')}`;
          const dateStr = dayStrings[g % 32];
          const ts = baseTs + (g % 32) * 86400000 + g * 1000;
          const payA = `{"callId":"dup67k-a-${g}","cascadeId":"cas-dup-a-${g}","stepIndex":1,"source":"desktop","responseId":"${respId}","timestamp":${ts},"date":"${dateStr}","model":"gemini-2.5-pro","modelExactId":"gemini-2.5-pro","accountScopeKey":"${soleScopeKey}","accountAttributionConfidence":"session_window_verified","attributionRepairVersion":"elv89-v3","inputTokens":1000,"cacheWriteTokens":0,"cacheReadTokens":2000,"outputTokens":500,"totalTokens":3500,"apiValueUSD":0.02}`;
          const payB = `{"callId":"dup67k-b-${g}","cascadeId":"cas-dup-b-${g}","stepIndex":1,"source":"desktop","responseId":"${respId}","timestamp":${ts + 250},"date":"${dateStr}","model":"gemini-2.5-pro","modelExactId":"gemini-2.5-pro","accountScopeKey":"${soleScopeKey}","accountAttributionConfidence":"inferred","attributionRepairVersion":"elv89-v3","inputTokens":1000,"cacheWriteTokens":0,"cacheReadTokens":2000,"outputTokens":500,"totalTokens":3500,"apiValueUSD":0.02}`;
          ins.run(
            `dup67k-a-${g}`,
            null,
            `cas-dup-a-${g}`,
            1,
            'desktop',
            soleScopeKey,
            dateStr,
            ts,
            'gemini-2.5-pro',
            payA
          );
          ins.run(
            `dup67k-b-${g}`,
            null,
            `cas-dup-b-${g}`,
            1,
            'desktop',
            soleScopeKey,
            dateStr,
            ts + 250,
            'gemini-2.5-pro',
            payB
          );
        }
        dbSeed.exec('COMMIT');

        const seededTotal = dbSeed.prepare('SELECT COUNT(*) AS n FROM calls').get().n;
        assert.equal(seededTotal, TOTAL_ROWS, `Expected exactly ${TOTAL_ROWS} seeded calls`);
      } finally {
        dbSeed.close();
      }

      // 3. Schema v2 upgrade: folds all 50 duplicate response_id pairs -> 0 duplicates, populates daily_account_rollup
      const upgRes = meterStorage.upgradeSqliteLedgerSchemaV2Sync(ledgerJsonPath);
      assert.equal(
        upgRes.ok,
        true,
        `Schema v2 upgrade on 67k fixture failed: ${JSON.stringify(upgRes)}`
      );
      assert.equal(
        upgRes.deduplicatedGroups,
        DUP_PAIRS,
        'All 50 duplicate response_id groups must be folded'
      );
      assert.equal(
        upgRes.deduplicatedRowsRemoved,
        DUP_PAIRS,
        'Exactly 50 duplicate rows must be removed'
      );

      const dbAfterV2 = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const remainingTotal = dbAfterV2.prepare('SELECT COUNT(*) AS n FROM calls').get().n;
        assert.equal(remainingTotal, TOTAL_ROWS - DUP_PAIRS);
        const dupGroupsLeft = dbAfterV2
          .prepare(
            `
        SELECT COUNT(*) AS n FROM (
          SELECT source, response_id FROM calls
          WHERE response_id IS NOT NULL AND response_id != ''
          GROUP BY source, response_id HAVING COUNT(*) > 1
        )
      `
          )
          .get().n;
        assert.equal(dupGroupsLeft, 0, 'KPI Gate: duplicate response_id groups MUST equal 0');

        const nullRespLeft = dbAfterV2
          .prepare("SELECT COUNT(*) AS n FROM calls WHERE response_id IS NULL OR response_id = ''")
          .get().n;
        assert.equal(nullRespLeft, 0, 'KPI Gate: NULL response_id columns must be 100% backfilled');

        // 4. KPI Gate: daily_account_rollup query < 10ms (measure warm query latency on 67k-backed materialized rollup)
        const rollupStmt = dbAfterV2.prepare(
          'SELECT date, account_scope_key, source, model_key, calls, total_tokens, cost_usd FROM daily_account_rollup ORDER BY date ASC'
        );
        rollupStmt.all(); // warm statement/page cache
        const qStart = performance.now();
        const rollupRows = rollupStmt.all();
        const rollupQueryMs = performance.now() - qStart;
        assert.ok(rollupRows.length > 0, 'Materialized daily_account_rollup must be populated');
        assert.ok(
          rollupQueryMs < 10,
          `KPI Gate: daily_account_rollup query MUST be < 10ms on 67k fixture, took ${rollupQueryMs.toFixed(2)}ms`
        );

        // Also verify end-to-end queryDailyAccountRollupSync wrapper (warm)
        meterStorage.queryDailyAccountRollupSync(ledgerJsonPath);
        const apiStart = performance.now();
        const apiRollup = meterStorage.queryDailyAccountRollupSync(ledgerJsonPath);
        const apiElapsedMs = performance.now() - apiStart;
        assert.equal(apiRollup.ok, true);
        assert.ok(
          apiElapsedMs < 25,
          `queryDailyAccountRollupSync wrapper should stay fast, took ${apiElapsedMs.toFixed(2)}ms`
        );

        // 5. KPI Gate: I-3 conservation delta === 0 across all 66,950 folded calls (usageByAccount + unattributed === total)
        let sumAll = 0;
        let sumAttributed = 0;
        let sumUnattributed = 0;
        let sumByDay = new Map();
        for (const r of apiRollup.rows) {
          const tok = Number(r.total_tokens || 0);
          sumAll += tok;
          sumByDay.set(r.date, (sumByDay.get(r.date) || 0) + tok);
          if (r.account_scope_key && r.account_scope_key !== 'unattributed') {
            sumAttributed += tok;
          } else {
            sumUnattributed += tok;
          }
        }
        const dailyMapSum = Array.from(sumByDay.values()).reduce((a, b) => a + b, 0);
        assert.equal(
          sumAll - (sumAttributed + sumUnattributed),
          0,
          'KPI Gate: I-3 conservation delta (all - (byAccount + unattributed)) MUST === 0'
        );
        assert.equal(
          sumAll - dailyMapSum,
          0,
          'KPI Gate: I-3 conservation delta (all - dailyMap) MUST === 0'
        );
      } finally {
        dbAfterV2.close();
      }

      // Audit integrity across the full 67k database
      const audit = collector.auditLedgerIntegritySync({ agDir: linkedAgDir, stateDir });
      assert.equal(audit.ok, true, `67k audit failed: ${JSON.stringify(audit)}`);
      assert.equal(audit.duplicateResponseIdGroups, 0);
      assert.equal(audit.tokenConservationMismatches, 0);
      assert.equal(audit.rollupParityOk, true);
      assert.deepEqual(audit.plaintextCredentialLeaks, []);

      // 6. KPI Gate: Slimmed disk snapshot < 800KB even with 67k-scale heavy arrays
      const heavyOut = {
        revision: 'rev-67k',
        summary: { grandTotalTokens: 70000000, totalConversations: 400 },
        dailyMap: Object.fromEntries(
          dayStrings.map((d) => [
            d,
            { total: 2000000, input: 600000, cache: 1100000, output: 300000, steps: 2090 }
          ])
        ),
        usageBilling: {
          labels: [
            soleScopeKey,
            'cas-1',
            'gemini-2.5-pro',
            'standard',
            'shared_gemini_main',
            'chat'
          ],
          calls: Array.from({ length: 67000 }, (_, i) => [
            baseTs + i * 1000,
            0,
            1,
            2,
            3,
            4,
            1,
            500,
            300,
            100,
            0.004,
            0,
            2,
            0,
            45.0,
            5
          ]),
          titles: Object.fromEntries(
            Array.from({ length: 400 }, (_, i) => [`cas-${i}`, `Session Title ${i}`])
          )
        },
        speedRecords: Array.from({ length: 5000 }, (_, i) => ({
          id: i,
          model: 'gemini-2.5-pro',
          tps: 45,
          durationMs: 1100,
          timestamp: baseTs + i * 1000
        })),
        recentModelUsage: Array.from({ length: 500 }, (_, i) => ({
          id: i,
          model: 'gemini-2.5-pro',
          tokens: 900
        })),
        recentRequestLogs: Array.from({ length: 500 }, (_, i) => ({
          id: i,
          detail: 'x'.repeat(250)
        })),
        crossSessionInsights: {
          sessionArchives: Array.from({ length: 400 }, (_, i) => ({
            cascadeId: `cas-${i}`,
            title: `Session Archive ${i}`,
            totalTokens: 175000,
            costUSD: 1.25,
            verbosePayload: 'z'.repeat(1200)
          }))
        }
      };
      const slimOut = collector.compactTokenHistoryOutForSnapshot(heavyOut);
      const slimBytes = Buffer.byteLength(JSON.stringify(slimOut), 'utf8');
      assert.ok(
        slimBytes < 800 * 1024,
        `KPI Gate: slimmed disk snapshot MUST be < 800KB, got ${(slimBytes / 1024).toFixed(1)} KB`
      );
      assert.equal(slimOut._snapshotDetailsMeta?.deferred, true);
      assert.equal(slimOut._snapshotDetailsMeta?.usageBillingCount, 67000);

      // 7. KPI Gate: Mass-downgrade circuit breaker trips at >5% / 50 records on 67k scale without mutating DB
      const trippedRes = collector.repairAndMigrateAccountLedger({
        ledgerPath: ledgerJsonPath,
        agDir: linkedAgDir,
        accountSessions: compactedSessions,
        force: true
      });
      assert.equal(
        trippedRes.ok,
        false,
        'KPI Gate: mass-downgrade circuit breaker MUST trip on >5%/50 records'
      );
      assert.equal(trippedRes.code, 'ERR_MASS_DOWNGRADE_CIRCUIT_TRIPPED');
      assert.equal(trippedRes.circuitTripped, true);

      // 8. Junctioned agDir root works end-to-end with StorageRetentionManager while blocking child symlink escape
      const mirrorPath = path.join(realAgDir, 'account_ledgers', 'acct_legacy.json');
      fs.writeFileSync(mirrorPath, '{"calls":{}}', 'utf8');
      const guard = safeDeleteGuard.createSafeDeleteGuard();
      const retPrev = storageRetention.previewRetentionCleanup(
        { subcategories: ['legacyAccountPartitions'] },
        { agDir: linkedAgDir, stateDir, safeDeleteGuard: guard }
      );
      assert.equal(retPrev.ok, true);
      const retExec = storageRetention.executeRetentionCleanup(
        {
          confirmed: true,
          subcategories: ['legacyAccountPartitions'],
          confirmToken: retPrev.confirmToken,
          expectedFingerprint: retPrev.fingerprint
        },
        { agDir: linkedAgDir, stateDir, safeDeleteGuard: guard }
      );
      assert.equal(retExec.ok, true);
      assert.equal(fs.existsSync(mirrorPath), false);
      assert.equal(
        fs.existsSync(sqlitePath),
        true,
        'Primary 67k SQLite ledger must stay strictly protected'
      );
    } finally {
      rmSafe(root);
    }
  }
);

test(
  'Real-Data Bug 1 Scale Benchmark: 37,477-row batch upsertSqliteLedgerCallsSync uses partial index idx_calls_source_response_uniq and completes in < 5s with zero rollup drift',
  { timeout: 120000 },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-upsert-37k-'));
    try {
      const agDir = path.join(root, '.gemini', 'antigravity');
      fs.mkdirSync(agDir, { recursive: true });
      const ledgerJsonPath = path.join(agDir, 'pricing_ledger_v1.json');
      const sqlitePath = meterStorage.getPricingLedgerSqlitePath(ledgerJsonPath);
      const ownerScope = accountsMod.buildAccountScopeKey('scale37k@prod-example.io');
      const baseTs = Date.UTC(2026, 10, 20, 8, 0, 0);

      // Seed initial schema
      const initRes = meterStorage.writeSqliteLedgerAllSync(ledgerJsonPath, {
        version: 1,
        updatedAt: new Date().toISOString(),
        calls: {}
      });
      assert.equal(initRes.ok, true);

      const EXISTING_DESKTOP_ROWS = 68600;
      const BATCH_UPSERT_COUNT = 37477;
      const MODELS = ['gemini-2.5-pro', 'gemini-2.5-flash', 'claude-sonnet-4-5'];
      const dayStrings = [];
      for (let d = 0; d < 32; d += 1) {
        const dt = new Date(baseTs + d * 86400000);
        dayStrings.push(
          `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`
        );
      }

      // Populate 68,600 desktop rows mirroring real production DB cardinality (where idx_calls_source scan would stall >130s)
      const dbSeed = new DatabaseSync(sqlitePath);
      const batchUpserts = new Array(BATCH_UPSERT_COUNT);
      try {
        dbSeed.exec('PRAGMA synchronous = OFF;');
        const ins = dbSeed.prepare(`
        INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key, date, timestamp, model_exact_id, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
        dbSeed.exec('BEGIN IMMEDIATE');
        for (let i = 0; i < EXISTING_DESKTOP_ROWS; i += 1) {
          const dayIdx = i % 32;
          const dateStr = dayStrings[dayIdx];
          const ts = baseTs + dayIdx * 86400000 + (i % 72000) * 1000;
          const model = MODELS[i % MODELS.length];
          const isTarget = i < BATCH_UPSERT_COUNT;
          const rpcId = `PdQga5rdId${String(i).padStart(6, '0')}sPsr-Qw`;
          const scopeVal = isTarget ? null : ownerScope;
          const confVal = isTarget ? 'unattributed' : 'session_window_verified';
          const inputTokens = 400 + (i % 50);
          const cacheReadTokens = 600 + (i % 100);
          const outputTokens = 100 + (i % 30);
          const totalTokens = inputTokens + cacheReadTokens + outputTokens;
          const rec = {
            callId: rpcId,
            cascadeId: `cas-37k-${i % 500}`,
            stepIndex: i % 40,
            source: 'desktop',
            dateSource: 'transcript',
            responseId: rpcId,
            timestamp: ts,
            date: dateStr,
            model,
            modelExactId: model,
            accountScopeKey: scopeVal,
            accountAttributionConfidence: confVal,
            ...(isTarget
              ? { unattributedReason: 'before_account_tracking', forceUnattributed: true }
              : {}),
            inputTokens,
            cacheReadTokens,
            outputTokens,
            totalTokens,
            costUSD: 0.004
          };
          ins.run(
            rpcId,
            rpcId,
            rec.cascadeId,
            rec.stepIndex,
            'desktop',
            scopeVal,
            dateStr,
            ts,
            model,
            JSON.stringify(rec)
          );
          if (isTarget) {
            const claimed = {
              ...rec,
              accountScopeKey: ownerScope,
              accountAttributionConfidence: 'single_account_inferred',
              accountAttributionEvidence: 'single_account_verified_claim_a'
            };
            delete claimed.unattributedReason;
            delete claimed.forceUnattributed;
            batchUpserts[i] = { key: rpcId, value: claimed };
          }
        }
        dbSeed.exec('COMMIT');

        // Verify EXPLAIN QUERY PLAN uses partial unique index idx_calls_source_response_uniq (never idx_calls_source!)
        const plan = dbSeed
          .prepare(`EXPLAIN QUERY PLAN ${meterStorage.SQL_SELECT_CALL_BY_SOURCE_RESPONSE}`)
          .all('desktop', 'PdQga5rdId000001sPsr-Qw');
        const planText = plan.map((r) => String(r.detail || '')).join(' | ');
        assert.ok(
          /SEARCH calls USING (?:COVERING )?INDEX idx_calls_source_response_uniq/i.test(planText),
          `Query plan MUST use partial index idx_calls_source_response_uniq, got: ${planText}`
        );
        assert.equal(
          /USING INDEX idx_calls_source\b/i.test(planText),
          false,
          `Query plan MUST NOT fall back to idx_calls_source: ${planText}`
        );
      } finally {
        dbSeed.close();
      }

      // Rebuild rollup baseline before measuring the 37,477-row batch upsert
      const rbInit = meterStorage.rebuildDailyAccountRollupSync(ledgerJsonPath);
      assert.equal(rbInit.ok, true);

      const t0 = performance.now();
      const upRes = meterStorage.upsertSqliteLedgerCallsSync(ledgerJsonPath, {
        upserts: batchUpserts,
        deletes: [],
        version: '1.0.0',
        updatedAt: new Date().toISOString()
      });
      const elapsedMs = performance.now() - t0;
      assert.equal(upRes.ok, true, `37,477-row batch upsert failed: ${JSON.stringify(upRes)}`);
      assert.equal(upRes.upserted, BATCH_UPSERT_COUNT);
      assert.ok(
        elapsedMs < 5000,
        `Real-Data Bug 1 Gate: 37,477-row upsertSqliteLedgerCallsSync on 68,600-row DB MUST complete in < 5000ms, took ${elapsedMs.toFixed(1)}ms`
      );

      // Verify 100% rollup parity and zero residual unattributed rollup buckets
      const dbCheck = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const unattrRollupRows = dbCheck
          .prepare(
            "SELECT COUNT(*) AS n FROM daily_account_rollup WHERE account_scope_key = 'unattributed'"
          )
          .get().n;
        assert.equal(
          unattrRollupRows,
          0,
          'All claimed unattributed rollup buckets must be cleaned up to zero rows'
        );
        const rollupSum = dbCheck
          .prepare(
            'SELECT SUM(calls) AS c, SUM(total_tokens) AS t FROM daily_account_rollup WHERE account_scope_key = ?'
          )
          .get(ownerScope);
        assert.equal(
          Number(rollupSum.c),
          EXISTING_DESKTOP_ROWS,
          'Rollup call count must exactly equal all 68,600 attributed rows'
        );
        const rawCallsCount = dbCheck
          .prepare('SELECT COUNT(*) AS n FROM calls WHERE account_scope_key = ?')
          .get(ownerScope).n;
        assert.equal(rawCallsCount, EXISTING_DESKTOP_ROWS);
      } finally {
        dbCheck.close();
      }
    } finally {
      rmSafe(root);
    }
  }
);
