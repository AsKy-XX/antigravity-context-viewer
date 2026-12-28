'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const core = require('../lib/meter-core');
const storage = require('../lib/meter-storage');
const collector = require('../lib/meter-collector');
const accountsMod = require('../lib/meter-accounts');
const storageStats = require('../lib/meter-session-storage-stats');
const retentionMod = require('../lib/storage-retention');
const bookmarksMod = require('../lib/meter-session-bookmarks');
const searchIndexMod = require('../lib/meter-session-search-index');
const uiFeedback = require('../src/renderer/ui-feedback');
const chartPalette = require('../src/renderer/chart-palette');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMockCredStore() {
  return {
    saveCredential: () => ({ ok: true }),
    loadCredential: () => null,
    deleteCredential: () => ({ ok: true }),
    hasCredential: () => false,
    restoreAccount: () => ({ ok: true }),
    getRestoreCount: () => 0
  };
}

test('SQLiteSchema: SQLite auto_vacuum=INCREMENTAL, redundant index drop, expression speed index, and migration', () => {
  const dir = makeTmpDir('perf-p1-sql-');
  try {
    const ledgerJsonPath = path.join(dir, 'pricing_ledger_v1.json');
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJsonPath);
    const now = Date.now();
    const calls = [
      {
        key: 'c1',
        value: {
          callId: 'c1',
          cascadeId: 'sess-1',
          accountKey: 'acct-a',
          model: 'claude-sonnet-4-5',
          modelExactId: 'Claude-Sonnet-4-5',
          inputTokens: 1000,
          outputTokens: 200,
          totalTokens: 1200,
          tps: 62.5,
          streamingTps: 62.5,
          ttftSec: 0.42,
          timestamp: now,
          date: new Date(now).toISOString().slice(0, 10)
        }
      }
    ];
    const up = storage.upsertSqliteLedgerCallsSync(ledgerJsonPath, { upserts: calls });
    assert.equal(up.ok, true);

    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const av = db.prepare('PRAGMA auto_vacuum').get();
      assert.equal(Number(av.auto_vacuum), 2);
      const idxs = db
        .prepare(
          "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name IN ('calls', 'daily_account_rollup')"
        )
        .all();
      const idxNames = new Set(idxs.map((r) => r.name));
      assert.equal(idxNames.has('idx_calls_cascade'), false);
      assert.equal(idxNames.has('idx_calls_account'), false);
      assert.equal(idxNames.has('idx_dar_date'), false);
      assert.equal(idxNames.has('idx_calls_has_speed_metrics'), true);
      const speedIdx = idxs.find((r) => r.name === 'idx_calls_has_speed_metrics');
      assert.match(String(speedIdx.sql || ''), /LOWER\(COALESCE\(model_exact_id/i);
    } finally {
      db.close();
    }

    const speedRes = storage.countSqliteSpeedSamplesByModelsSync(ledgerJsonPath, [
      'claude-sonnet-4-5'
    ]);
    assert.equal(speedRes.ok, true);
    assert.equal(speedRes.counts['claude-sonnet-4-5'], 1);

    const legacyJsonPath = path.join(dir, 'legacy_none_av.json');
    const legacyDbPath = storage.getPricingLedgerSqlitePath(legacyJsonPath);
    const legacyDb = new DatabaseSync(legacyDbPath);
    try {
      legacyDb.exec(
        'PRAGMA auto_vacuum = NONE; CREATE TABLE t (id INTEGER PRIMARY KEY, pad TEXT);'
      );
      const ins = legacyDb.prepare('INSERT INTO t(pad) VALUES (?)');
      for (let i = 0; i < 80; i += 1) ins.run('x'.repeat(2048));
      legacyDb.exec('DELETE FROM t WHERE id <= 60;');
    } finally {
      legacyDb.close();
    }
    const maint = storage.runSqliteMaintenanceSync(legacyJsonPath, { incrementalVacuumPages: 32 });
    assert.equal(maint.ok, true);
    assert.equal(maint.autoVacuumMode, 2);
    assert.equal(maint.migratedAutoVacuum, true);
    assert.equal(maint.freelistAfter, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ScanCachePatch: scan_cache_v1 in-place RAM patch avoids write-1-evict-all and supports keyed read & orphan prune', () => {
  const dir = makeTmpDir('perf-p1-sc-');
  try {
    const w1 = storage.applyScanCacheDeltaSync(dir, {
      dbSpeedUpserts: [
        { pathKey: 'conv-keep', entry: { sig: 's1', steps: { 1: { tps: 55 } } } },
        { pathKey: 'conv-orphan', entry: { sig: 's2', steps: { 1: { tps: 42 } } } }
      ]
    });
    assert.equal(w1.ok, true);

    const first = storage.readScanCacheEntriesSync(dir, 'db_speed');
    assert.equal(first.ok, true);
    assert.equal(first.entries['conv-keep'].steps['1'].tps, 55);

    const w2 = storage.applyScanCacheDeltaSync(dir, {
      dbSpeedUpserts: [{ pathKey: 'conv-new', entry: { sig: 's3', steps: { 1: { tps: 71 } } } }]
    });
    assert.equal(w2.ok, true);

    const second = storage.readScanCacheEntriesSync(dir, 'db_speed');
    assert.equal(second.ok, true);
    assert.equal(second.cacheHit, true);
    assert.equal(second.entries['conv-new'].steps['1'].tps, 71);

    const single = storage.readScanCacheEntryByKeySync(dir, 'db_speed', 'conv-new');
    assert.equal(single.ok, true);
    assert.equal(single.found, true);
    assert.equal(single.entry.steps['1'].tps, 71);

    const pruned = storage.pruneScanCacheOrphansSync(dir, {
      activeDbSpeedKeys: new Set(['conv-keep', 'conv-new'])
    });
    assert.equal(pruned.ok, true);
    assert.equal(pruned.prunedDbSpeed, 1);

    const afterPrune = storage.readScanCacheEntryByKeySync(dir, 'db_speed', 'conv-orphan');
    assert.equal(afterPrune.found, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ColdArchiveMerge: cold archive incremental rollup & twoTierReady hot+cold merge', () => {
  const dir = makeTmpDir('perf-p1-arch-');
  try {
    const ledgerJsonPath = path.join(dir, 'pricing_ledger_v1.json');
    const now = Date.now();
    const oldTs = now - 220 * 86400 * 1000;
    const oldDate = new Date(oldTs).toISOString().slice(0, 10);
    const todayDate = new Date(now).toISOString().slice(0, 10);
    const rows = [];
    for (let i = 0; i < 60; i += 1) {
      rows.push({
        key: `old-${i}`,
        value: {
          callId: `old-${i}`,
          cascadeId: `sess-old-${i % 4}`,
          accountKey: 'acct-merge',
          model: 'claude-sonnet-4-5',
          modelExactId: 'claude-sonnet-4-5',
          inputTokens: 500,
          outputTokens: 100,
          totalTokens: 600,
          costUSD: 0.01,
          timestamp: oldTs + i * 1000,
          date: oldDate
        }
      });
    }
    rows.push({
      key: 'hot-1',
      value: {
        callId: 'hot-1',
        cascadeId: 'sess-hot-1',
        accountKey: 'acct-merge',
        model: 'claude-sonnet-4-5',
        modelExactId: 'claude-sonnet-4-5',
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        costUSD: 0.02,
        timestamp: now,
        date: todayDate
      }
    });
    assert.equal(storage.upsertSqliteLedgerCallsSync(ledgerJsonPath, { upserts: rows }).ok, true);

    const arch = storage.archiveOldSqliteLedgerCallsSync(ledgerJsonPath, {
      retentionDays: 180,
      nowMs: now,
      batchSize: 20
    });
    assert.equal(arch.ok, true);
    assert.equal(arch.archivedCount, 60);

    const twoTier = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJsonPath, {
      includeColdArchive: true
    });
    assert.equal(twoTier.ok, true);
    assert.equal(twoTier.twoTierReady, true);
    const totalCalls = twoTier.rollupRows.reduce((acc, r) => acc + Number(r.calls || 0), 0);
    assert.equal(totalCalls, 61);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AccountsStoreWrite: accounts saveStore skips volatile timestamp jitter while preserving _legacySync integrity', () => {
  const dir = makeTmpDir('perf-p1-acc-');
  try {
    const mgr = accountsMod.createAccountsManager({
      stateDir: dir,
      credentialStore: makeMockCredStore()
    });
    const store = mgr.loadStore();
    store.activeAccountEmail = 'egm@example.com';
    store.accounts['egm@example.com'] = {
      email: 'egm@example.com',
      quota: { fetchedAtMs: 1000, models: [{ id: 'm1', remainingFraction: 0.8 }] },
      quotaSnapshot: null,
      lastQuotaUpdatedAtMs: 1000,
      lastUsedAtMs: 1000
    };
    mgr.saveStore(store);

    const accFile = path.join(dir, 'accounts_v1.json');
    const stateFile = path.join(dir, 'accounts_state_v1.json');
    assert.equal(fs.existsSync(accFile), true);
    assert.equal(fs.existsSync(stateFile), true);
    const m1 = fs.statSync(accFile).mtimeMs;
    const s1 = fs.statSync(stateFile).mtimeMs;

    const jitterStore = JSON.parse(JSON.stringify(mgr.loadStore()));
    jitterStore.accounts['egm@example.com'].quota.fetchedAtMs = 5000;
    jitterStore.accounts['egm@example.com'].lastQuotaUpdatedAtMs = 5000;
    jitterStore.accounts['egm@example.com'].lastUsedAtMs = 5000;
    mgr.saveStore(jitterStore);
    assert.equal(fs.statSync(accFile).mtimeMs, m1);
    assert.equal(fs.statSync(stateFile).mtimeMs, s1);

    jitterStore.accounts['egm@example.com'].quota.models[0].remainingFraction = 0.6;
    mgr.saveStore(jitterStore);
    const savedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const rawAccSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(accFile, 'utf8'))
      .digest('hex');
    assert.equal(savedState._legacySync?.sha256, rawAccSha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SearchIndexLRU: session search index enforces bounded RAM LRU and persistent SQLite FTS5 sync', async () => {
  const dir = makeTmpDir('perf-p1-fts-');
  try {
    const stateDir = path.join(dir, 'state');
    const nowIso = new Date().toISOString();
    for (let i = 1; i <= 6; i += 1) {
      const logDir = path.join(dir, 'brain', `conv-${i}`, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const step = {
        stepIndex: 0,
        type: 'CORTEX_STEP_TYPE_USER_INPUT',
        userInput: { items: [{ text: `egmUniqueKeyword${i} alpha beta` }] },
        metadata: { createdAt: nowIso }
      };
      fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), JSON.stringify(step) + '\n', 'utf8');
    }

    const idx = searchIndexMod.createSessionSearchIndex({
      appDataDirs: [dir],
      stateDir,
      maxMemorySessions: 4
    });
    const summary = await idx.indexAll();
    assert.equal(summary.totalJobs, 6);
    const stats = idx.getStats();
    assert.ok(
      stats.inMemorySessionCount <= 4,
      `inMemorySessionCount ${stats.inMemorySessionCount} exceeded bound 4`
    );
    assert.equal(stats.sessionCount, 6);
    assert.equal(stats.sqliteFtsEnabled, true);
    assert.equal(fs.existsSync(path.join(stateDir, 'session_search_index_v1.sqlite')), true);

    const idx2 = searchIndexMod.createSessionSearchIndex({
      appDataDirs: [dir],
      stateDir,
      maxMemorySessions: 4
    });
    const res = idx2.searchSessions({ keyword: 'egmUniqueKeyword1' });
    assert.equal(res.ok, true);
    assert.ok(res.results.some((r) => r.cascadeId === 'conv-1'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ConversationMetaDelta: loadConversationDbMeta incremental rowid delta read & shrink fallback', () => {
  const dir = makeTmpDir('perf-p1-convdb-');
  try {
    const dbPath = path.join(dir, 'sess-inc.db');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('CREATE TABLE gen_metadata (data BLOB);');
      const ins = db.prepare('INSERT INTO gen_metadata(data) VALUES (?)');
      for (let i = 0; i < 5; i += 1) ins.run(Buffer.alloc(256, 0x20 + i));
    } finally {
      db.close();
    }
    const beforeStats = collector.getIncrementalReadStats();
    const first = collector.loadConversationDbMeta(dbPath, 'sess-inc');
    assert.ok(first && first.stepMetaMap instanceof Map);
    const afterFirst = collector.getIncrementalReadStats();
    assert.equal(afterFirst.dbMetaStreamingReads, beforeStats.dbMetaStreamingReads + 1);

    const db2 = new DatabaseSync(dbPath);
    try {
      db2.prepare('INSERT INTO gen_metadata(data) VALUES (?)').run(Buffer.alloc(256, 0x30));
    } finally {
      db2.close();
    }
    const second = collector.loadConversationDbMeta(dbPath, 'sess-inc');
    assert.ok(second && second.stepMetaMap instanceof Map);
    const afterSecond = collector.getIncrementalReadStats();
    assert.equal(afterSecond.dbMetaIncrementalReads, afterFirst.dbMetaIncrementalReads + 1);

    const db3 = new DatabaseSync(dbPath);
    try {
      db3.exec('DELETE FROM gen_metadata WHERE rowid > 2; VACUUM;');
    } finally {
      db3.close();
    }
    const third = collector.loadConversationDbMeta(dbPath, 'sess-inc');
    assert.ok(third && third.stepMetaMap instanceof Map);
    const afterThird = collector.getIncrementalReadStats();
    assert.equal(afterThird.dbMetaStreamingReads, afterSecond.dbMetaStreamingReads + 1);

    const collectorSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-collector.js'), 'utf8');
    assert.match(collectorSrc, /WHERE rowid > \?/);
    assert.match(collectorSrc, /ORDER BY rowid DESC LIMIT 4/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AsyncRetentionAndIdle: async retention preview, async bookmarks dispatch, storage-stats LRU fix & meter-main idle wiring', async () => {
  assert.equal(typeof retentionMod.scanRetentionCandidatesAsync, 'function');
  assert.equal(typeof bookmarksMod.dispatchSessionBookmarksActionAsync, 'function');
  assert.equal(typeof storageStats.inspectPluginStorageAsync, 'function');

  const dir = makeTmpDir('perf-p1-async-');
  try {
    const res = await bookmarksMod.dispatchSessionBookmarksActionAsync({
      action: 'list',
      bookmarksPath: path.join(dir, 'bookmarks.json')
    });
    assert.equal(res.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const meterMainSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-main.js'), 'utf8');
  assert.match(meterMainSrc, /trimCollectorIdleMemory\s*\(/);
  assert.match(meterMainSrc, /archiveColdPricingLedger\s*\(/);
  assert.match(meterMainSrc, /context-meter:get-panel-locale/);
  assert.match(meterMainSrc, /wc\.send\('context-meter:host-theme-config-updated'/);

  const statsSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-session-storage-stats.js'), 'utf8');
  assert.match(statsSrc, /updatedAtMs\s*\|\|\s*a\[1\]\?\.updatedAt|updatedAtMs\s*\|\|/);

  const quotaSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-quota-ledger.js'), 'utf8');
  assert.match(quotaSrc, /MAX_REPLAY_SNAPSHOT_ROWS/);
  assert.match(quotaSrc, /pruneOldBoundarySnapshotsIfDue/);
});

test('RendererBundleBudget: bundle size budget (<24 MiB), externalized locales, and Light DOM feedback CSS budget (<100 KB)', () => {
  const bundlePath = path.join(ROOT, 'lib/meter-renderer.js');
  const bundleStat = fs.statSync(bundlePath);
  assert.ok(
    bundleStat.size < 24 * 1024 * 1024,
    `meter-renderer.js size ${bundleStat.size} exceeds 24 MiB budget`
  );

  const packedLocalesPath = path.join(ROOT, 'i18n/panel-locales-packed.json');
  assert.equal(fs.existsSync(packedLocalesPath), true);
  const packedJson = JSON.parse(fs.readFileSync(packedLocalesPath, 'utf8'));
  assert.equal(packedJson.__agPackedLocalesV1__, 1);
  assert.ok(Object.keys(packedJson.payloads || {}).length >= 25);

  const bundleSrc = fs.readFileSync(bundlePath, 'utf8');
  assert.ok(bundleSrc.includes('"__agPackedLocalesV1__":1'));
  assert.ok(bundleSrc.includes('__AG_FSP_PROTO_CSS__'));

  const fbSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/ui-feedback.js'), 'utf8');
  assert.equal(
    /baseStyle\.textContent\s*\+=\s*['"]\\n['"]\s*\+\s*AG_UI_FEEDBACK_CSS/.test(fbSrc),
    false
  );
  assert.equal(/'svg rect:not/.test(fbSrc), false);
  assert.equal(/'svg circle'/.test(fbSrc), false);
  assert.equal(typeof uiFeedback.adoptSharedShadowCss, 'function');
  assert.equal(typeof uiFeedback.adoptSharedShadowCssLayers, 'function');

  let injectedLightCss = '';
  const fakeDoc = {
    nodeType: 9,
    hidden: false,
    documentElement: {
      getAttribute: () => null,
      setAttribute: () => {},
      classList: { toggle: () => {} }
    },
    head: {
      appendChild: (node) => {
        injectedLightCss = node.textContent || '';
      }
    },
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: () => ({ id: '', textContent: '' })
  };
  uiFeedback.ensureUiFeedbackStyles(fakeDoc);
  const lightBytes = Buffer.byteLength(injectedLightCss, 'utf8');
  assert.ok(
    lightBytes > 4000 && lightBytes < 100 * 1024,
    `Light DOM feedback CSS size ${lightBytes} B must be < 100 KB`
  );
});

test('ObserverHardening: zero document/body/head characterData:true observers & HostDomMutationBus hard disconnect when hidden', () => {
  const checkedFiles = [
    'lib/model-icons.js',
    'src/renderer/kernel-xray.js',
    'src/renderer/colors.js',
    'src/renderer/media-lightbox.js',
    'src/renderer/main.js'
  ];
  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const bad =
      src.match(
        /\.observe\s*\(\s*(?:document|doc)(?:\.(?:body|head|documentElement))?\s*,\s*\{[^}]*characterData\s*:\s*true/g
      ) || [];
    assert.equal(bad.length, 0, `${rel} must not attach characterData:true on document/body/head`);
  }

  const sbrSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/sidebar-recent.js'), 'utf8');
  assert.match(sbrSrc, /__AGHostDomMutationBus/);
  assert.match(sbrSrc, /pauseWhenHidden\s*:\s*true/);
  assert.match(sbrSrc, /ch\.suspend\(\)/);
});

test('MainReflowAndThemeTokens: main.js reflow/poll elimination, fsp-proto 7 RO guards, theme FSL & listener dedup, component tokens', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  assert.equal(mainSrc.includes('div.items-end > div[class*="rounded"]'), false);
  assert.match(mainSrc, /function stopTickLoop\(/);
  assert.match(mainSrc, /adoptMainShadowStylesInto/);
  assert.equal(
    /,\s*800\s*\)\s*;\s*\r?\n\s*\}\s*catch\s*\(err\)\s*\{\s*\}\s*\r?\n\s*\}\s*\r?\n\s*\r?\n\s*function tryMountNativeSwarmView/.test(
      mainSrc
    ),
    false
  );

  const packA = fs.readFileSync(path.join(ROOT, 'src/renderer/fsp-proto/proto-pack-a.js'), 'utf8');
  const packC = fs.readFileSync(path.join(ROOT, 'src/renderer/fsp-proto/proto-pack-c.js'), 'utf8');
  assert.equal((packA.match(/new ResizeObserver\(\(\)\s*=>\s*render\(\)\)/g) || []).length, 0);
  assert.equal((packC.match(/new ResizeObserver\(\(\)\s*=>\s*render\(\)\)/g) || []).length, 0);
  assert.match(packA, /createGuardedProtoResizeObserverA/);
  assert.match(packC, /createGuardedProtoResizeObserverC/);

  const colorsSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/colors.js'), 'utf8');
  assert.match(colorsSrc, /scheduleSyncNativeOverlayTheme/);
  assert.match(colorsSrc, /skipFanout:\s*true/);
  assert.match(colorsSrc, /__AGWithInternalRootStyleWrite/);

  const dedupedDocs = [
    'src/renderer/host-settings.js',
    'src/renderer/agent-collab-hub.js',
    'src/renderer/composer-drafts.js',
    'src/renderer/execution-trace.js',
    'src/renderer/request-replay-drawer.js',
    'src/renderer/requests-table.js',
    'src/renderer/sidebar-account.js'
  ];
  for (const rel of dedupedDocs) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(
      /(?:doc|document)\.?\[?[^;\n]*addEventListener[^\n]*ag-host-theme-palette-change/.test(src),
      false,
      `${rel} must not register duplicate document listener for ag-host-theme-palette-change`
    );
  }

  const rehomeSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/session-rehome-ui.js'), 'utf8');
  assert.match(rehomeSrc, /\.ag-rehome-btn\.is-primary\{[^}]*color:var\(--ag-host-accent-fg/);
  assert.match(rehomeSrc, /font-family:var\(--ag-host-font-family/);
  assert.equal(/font-weight:\s*600/.test(rehomeSrc), false);

  const ctxSettingsSrc = fs.readFileSync(
    path.join(ROOT, 'src/renderer/context-settings-ui.js'),
    'utf8'
  );
  assert.match(ctxSettingsSrc, /--ag-ns-bg-modal:\s*var\(--ag-panel-popover-bg/);
  assert.match(ctxSettingsSrc, /--ag-ns-dd-menu-bg:\s*var\(--ag-panel-popover-bg/);

  const loungeSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/community-lounge.js'), 'utf8');
  assert.match(loungeSrc, /\.ag-cl-seg\s*\{[^}]*border-radius:\s*999px/);

  assert.equal(typeof chartPalette.getVizSeriesColor, 'function');
  assert.equal(typeof chartPalette.getAdaptiveSurfacePalette, 'function');
  assert.ok(chartPalette.getVizSeriesColor(0, false).startsWith('#'));
  assert.ok(chartPalette.getAdaptiveSurfacePalette(true).canvas);
});

test('SearchFTS5Trigram: session search SQLite FTS5 trigram supports substring/CJK, cold restart, memory+disk merge, special chars, and corrupt DB self-heal', async () => {
  const { createSessionSearchIndex } = require('../lib/meter-session-search-index');
  const tmpDir = makeTmpDir('perf-p3-search-');
  try {
    const txDir = path.join(tmpDir, 'tx');
    const stDir = path.join(tmpDir, 'state');
    fs.mkdirSync(txDir, { recursive: true });
    fs.mkdirSync(stDir, { recursive: true });
    const mkTx = (id, text) => {
      const p = path.join(txDir, `${id}.jsonl`);
      fs.writeFileSync(
        p,
        JSON.stringify({ role: 'user', content: text, timestamp: '2026-01-01T00:00:00Z' }) + '\n',
        'utf8'
      );
      return { cascadeId: id, transcriptPath: p, title: id };
    };
    const idx = createSessionSearchIndex({ stateDir: stDir, maxMemorySessions: 4 });
    await idx.indexSession(mkTx('s1', 'authentication middleware oauth2 pipeline'));
    await idx.indexSession(mkTx('s2', 'exact auth token check'));
    await idx.indexSession(mkTx('s3', '321数据库课程作业索引优化'));
    await idx.indexSession(mkTx('s4', 'alpha bravo charlie'));
    await idx.indexSession(mkTx('s5', 'delta echo foxtrot')); // evicts s1
    await idx.indexSession(mkTx('s6', 'fresh in-memory authentication handler')); // evicts s2
    await idx.indexSession(mkTx('s7', 'golf hotel india')); // evicts s3

    // Exact word across evicted + in-memory sessions
    const exactAuthIds = idx
      .searchSessions('authentication')
      .results.map((r) => r.cascadeId)
      .sort();
    assert.deepEqual(exactAuthIds, ['s1', 's6']);

    // Quoted phrase substring across evicted + in-memory sessions via FTS5 trigram
    const phraseAuthIds = idx
      .searchSessions('"auth"')
      .results.map((r) => r.cascadeId)
      .sort();
    assert.deepEqual(phraseAuthIds, ['s1', 's2', 's6']);

    const oauthIds = idx.searchSessions('"oauth"').results.map((r) => r.cascadeId);
    assert.deepEqual(oauthIds, ['s1']);

    const cjkIds = idx.searchSessions('数据库').results.map((r) => r.cascadeId);
    assert.deepEqual(cjkIds, ['s3']);

    // 2-char CJK (< trigram length 3) must also recall evicted sessions accurately
    const cjk2Ids = idx.searchSessions('数据').results.map((r) => r.cascadeId);
    assert.deepEqual(cjk2Ids, ['s3']);

    // Special FTS5 syntax characters must never throw
    assert.doesNotThrow(() => idx.searchSessions('"foo:bar" OR (baz*) -qux'));

    // Cold restart + indexing 1 new session must still recall persisted sessions from SQLite
    const idxCold = createSessionSearchIndex({ stateDir: stDir, maxMemorySessions: 128 });
    await idxCold.indexSession(mkTx('s8', 'unrelated cold startup session'));
    const coldAuthIds = idxCold
      .searchSessions('"auth"')
      .results.map((r) => r.cascadeId)
      .sort();
    assert.deepEqual(coldAuthIds, ['s1', 's2', 's6']);
    assert.ok(idxCold.getStats().sessionCount >= 8);

    // Corrupt sqlite recovery: must purge corrupt file and rebuild cleanly
    const dbPath = path.join(stDir, 'session_search_index_v1.sqlite');
    fs.writeFileSync(dbPath, 'CORRUPTED_NOT_A_SQLITE_FILE', 'utf8');
    const idxHeal = createSessionSearchIndex({ stateDir: stDir, maxMemorySessions: 4 });
    await idxHeal.indexSession(mkTx('h1', 'recovered authentication record'));
    await idxHeal.indexSession(mkTx('h2', 'padding two'));
    await idxHeal.indexSession(mkTx('h3', 'padding three'));
    await idxHeal.indexSession(mkTx('h4', 'padding four'));
    await idxHeal.indexSession(mkTx('h5', 'padding five')); // evicts h1 into rebuilt DB
    const healedIds = idxHeal.searchSessions('"auth"').results.map((r) => r.cascadeId);
    assert.deepEqual(healedIds, ['h1']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CrossProcessCacheInvalidation: concurrent external SQLite writes invalidate stale RAM caches & loadConversationDbMeta catches in-place UPDATE', () => {
  const { DatabaseSync } = require('node:sqlite');
  const tmpDir = makeTmpDir('perf-p3-concurrency-');
  try {
    const agDir = path.join(tmpDir, 'ag');
    fs.mkdirSync(agDir, { recursive: true });

    // 1. scan_cache_v1 concurrent external process write
    storage.applyScanCacheDeltaSync(
      agDir,
      {
        transcriptUpserts: [{ pathKey: 'k1', entry: { v: 1 } }],
        meta: { transcript_version: '1', migrated_transcript: '1' }
      },
      { ensureCreated: true }
    );
    const r0 = storage.readScanCacheEntriesSync(agDir, 'transcript');
    assert.deepEqual(Object.keys(r0.entries), ['k1']);

    const scPath = storage.getScanCacheSqlitePath(agDir);
    const extSc = new DatabaseSync(scPath);
    extSc
      .prepare(
        'INSERT OR REPLACE INTO transcript_entries (path_key, payload, updated_at) VALUES (?, ?, ?)'
      )
      .run('k2', JSON.stringify({ v: 2 }), Date.now());
    extSc.close();

    storage.applyScanCacheDeltaSync(agDir, {
      transcriptUpserts: [{ pathKey: 'k3', entry: { v: 3 } }]
    });
    const r1 = storage.readScanCacheEntriesSync(agDir, 'transcript');
    assert.deepEqual(Object.keys(r1.entries).sort(), ['k1', 'k2', 'k3']);

    // 2. pricing_ledger_v1 concurrent external process write
    const ledgerPath = path.join(agDir, 'pricing_ledger_v1.json');
    const baseCall = {
      cascadeId: '22222222-2222-4222-8222-222222222222',
      timestamp: Date.now(),
      date: '2026-01-01',
      model: 'claude-3-7-sonnet',
      modelExactId: 'claude-3-7-sonnet',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      costUSD: 0.001,
      source: 'desktop'
    };
    collector.recordModelCalls([{ ...baseCall, callId: 'c1', stepIndex: 1 }], {
      ledgerPath,
      useSqlite: true
    });
    const l0 = collector.loadPricingLedger(ledgerPath, { useSqlite: true });
    assert.deepEqual(Object.keys(l0.calls), ['c1']);

    storage.upsertSqliteLedgerCallsSync(ledgerPath, {
      upserts: [{ key: 'c2', value: { ...baseCall, callId: 'c2', stepIndex: 2 } }]
    });
    const sqlLedgerPath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const extLdb = new DatabaseSync(sqlLedgerPath);
    extLdb
      .prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('ext_proc_marker', '1')")
      .run();
    extLdb.close();

    collector.recordModelCalls([{ ...baseCall, callId: 'c3', stepIndex: 3 }], {
      ledgerPath,
      useSqlite: true
    });
    const l1 = collector.loadPricingLedger(ledgerPath, { useSqlite: true });
    assert.deepEqual(Object.keys(l1.calls).sort(), ['c1', 'c2', 'c3']);

    // 3. loadConversationDbMeta must NOT skip reading when an existing row is updated in-place
    const convDir = path.join(agDir, 'conversations');
    fs.mkdirSync(convDir, { recursive: true });
    const convDbPath = path.join(convDir, '22222222-2222-4222-8222-222222222222.db');
    const cdb = new DatabaseSync(convDbPath);
    cdb.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (data BLOB);');
    cdb.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run(Buffer.from([0x08, 0x01]));
    cdb.close();
    collector.clearIncrementalReadCachesForTest();
    collector.loadConversationDbMeta(convDbPath, '22222222-2222-4222-8222-222222222222');
    const beforeStats = { ...collector.getIncrementalReadStats() };

    const cdbUpd = new DatabaseSync(convDbPath);
    cdbUpd
      .prepare('UPDATE gen_metadata SET data = ? WHERE rowid = 1')
      .run(Buffer.from([0x08, 0x02, 0x10, 0x20, 0x30]));
    cdbUpd.close();
    collector.loadConversationDbMeta(convDbPath, '22222222-2222-4222-8222-222222222222');
    const afterStats = collector.getIncrementalReadStats();
    assert.equal(
      afterStats.dbMetaStreamingReads - beforeStats.dbMetaStreamingReads,
      1,
      'in-place UPDATE on existing rowid must trigger full re-read instead of incremental no-op'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ExternalLocaleRoute: external panel locale route works end-to-end on live-host (GET + token auth + cache) & i18n/main wiring uses real APIs', async () => {
  const { createLiveRequestHandler, ALLOWED_ROUTES } = require('../lib/live-host');
  assert.ok(ALLOWED_ROUTES.includes('/panel-locale'), '/panel-locale must be in ALLOWED_ROUTES');

  const secret = 'egm-test-token-1234';
  const allowedOrigin = 'http://127.0.0.1:18999';
  const handler = createLiveRequestHandler({
    secret,
    getAllowedOrigins: () => [allowedOrigin]
  });
  const callRoute = (method, urlPath, tokenHeader) =>
    new Promise((resolve) => {
      const req = {
        method,
        url: urlPath,
        headers: {
          host: '127.0.0.1:18999',
          origin: allowedOrigin,
          ...(tokenHeader ? { 'x-ag-context-token': tokenHeader } : {})
        },
        on: () => {},
        off: () => {}
      };
      let statusCode = 200;
      const chunks = [];
      const res = {
        writableEnded: false,
        destroyed: false,
        setHeader: () => {},
        writeHead: (code) => {
          statusCode = code;
        },
        end: (body) => {
          res.writableEnded = true;
          if (body) chunks.push(String(body));
          resolve({ statusCode, body: chunks.join('') });
        },
        on: () => {},
        off: () => {}
      };
      Promise.resolve(handler(req, res)).catch((err) =>
        resolve({ statusCode: 500, body: err.message })
      );
    });

  const denied = await callRoute('GET', '/panel-locale?lang=ja', '');
  assert.equal(denied.statusCode, 403);

  const okResp = await callRoute('GET', '/panel-locale?lang=ja', secret);
  assert.equal(okResp.statusCode, 200);
  const parsed = JSON.parse(okResp.body);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.lang, 'ja');
  assert.ok(typeof parsed.keysJson === 'string' && parsed.keysJson.length > 100);
  assert.ok(typeof parsed.payload === 'string' && parsed.payload.length > 100);

  const missing = await callRoute('GET', '/panel-locale?lang=xx-NOPE', secret);
  assert.equal(missing.statusCode, 404);

  const i18nSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/i18n.js'), 'utf8');
  assert.match(i18nSrc, /contextMeterAPI\?\.getPanelLocale/);
  assert.match(i18nSrc, /__AGContextMeterLive/);
  assert.match(i18nSrc, /X-AG-Context-Token/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  assert.match(mainSrc, /requestExternalLocaleLoad\(nextLang\)/);
  assert.match(mainSrc, /ag-panel-locale-hydrated/);
});

test('AdoptedStyleSheets: ui-feedback adoptedStyleSheets replaces stale sheets on update & styles.css preserves dynamic state rules', () => {
  const sheets = [];
  class FakeSheet {
    replaceSync(css) {
      this.css = css;
    }
  }
  const fakeWin = { CSSStyleSheet: FakeSheet };
  const fakeDoc = { defaultView: fakeWin };
  const fakeShadow = { ownerDocument: fakeDoc, adoptedStyleSheets: sheets };

  assert.equal(uiFeedback.adoptSharedShadowCss(fakeShadow, 'k-dyn', '.a{color:red}'), true);
  assert.equal(fakeShadow.adoptedStyleSheets.length, 1);
  assert.equal(fakeShadow.adoptedStyleSheets[0].css, '.a{color:red}');

  assert.equal(uiFeedback.adoptSharedShadowCss(fakeShadow, 'k-dyn', '.a{color:blue}'), true);
  assert.equal(
    fakeShadow.adoptedStyleSheets.length,
    1,
    'updating same key must replace stale sheet rather than accumulating'
  );
  assert.equal(fakeShadow.adoptedStyleSheets[0].css, '.a{color:blue}');

  const stylesSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/styles.css'), 'utf8');
  for (const sel of [
    '.ctx-metric-diagnosis-val.is-confirmed',
    '.timeline-event-badge.is-inject',
    '.timeline-event-badge.is-unknown_drop',
    '.ag-ghost-surface.is-popping',
    '.ag-rp-source-badge.is-estimated',
    '.fsp-lazy-ph-bar.is-short',
    '.fsp-dimbar.has-solo',
    '.fsp-astro-svg.st-waiting'
  ]) {
    assert.ok(stylesSrc.includes(sel), `styles.css must preserve dynamic rule ${sel}`);
  }
});

test('ColdHotOverlapAndWorkerMaint: hot+cold overlap prevents twoTier double-counting, meter-main offloads maintenance to async worker, & command-palette has no broken bus callback', () => {
  const tmpDir = makeTmpDir('perf-p3-overlap-');
  try {
    const ledgerPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    const oldTs = Date.now() - 120 * 86400000;
    const oldCall = {
      callId: 'overlap-1',
      cascadeId: '33333333-3333-4333-8333-333333333333',
      stepIndex: 1,
      timestamp: oldTs,
      date: new Date(oldTs).toISOString().slice(0, 10),
      accountScopeKey: 'acct_1234567890abcdef',
      model: 'claude-3-7-sonnet',
      modelExactId: 'claude-3-7-sonnet',
      inputTokens: 500,
      outputTokens: 200,
      totalTokens: 700,
      costUSD: 0.01,
      isPriced: true,
      allowStoredCost: true,
      source: 'desktop'
    };
    storage.upsertSqliteLedgerCallsSync(ledgerPath, {
      upserts: [{ key: 'overlap-1', value: oldCall }]
    });
    storage.rebuildDailyAccountRollupSync(ledgerPath);
    // Archive with _archiveHooks that aborts before hot delete to simulate crash overlap
    storage.archiveOldSqliteLedgerCallsSync(ledgerPath, {
      retentionDays: 90,
      batchSize: 10,
      _archiveHooks: {
        onAfterColdCommitBeforeHotDelete: () => {
          throw new Error('simulated_crash_before_hot_delete');
        }
      }
    });
    const twoTier = storage.querySqliteAccountUsageTwoTierDataSync(ledgerPath, {
      probeOnly: false
    });
    assert.equal(
      twoTier.twoTierReady,
      false,
      'overlapping hot+cold call_key must fail-safe to twoTierReady:false instead of double-counting'
    );
    assert.equal(twoTier.hotColdOverlapDetected, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const mainBootSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-main.js'), 'utf8');
  assert.match(mainBootSrc, /runScheduledMaintenanceAsync/);

  const cmdNavSrc = fs.readFileSync(
    path.join(ROOT, 'src/renderer/command-palette-and-nav.js'),
    'utf8'
  );
  assert.equal(cmdNavSrc.includes('onBusChatMuts'), false);
  assert.equal(cmdNavSrc.includes('hasTrackedBlocks'), false);
  assert.match(cmdNavSrc, /handleChatDomMutations/);
});

test('AtomicRecordModelCalls: multi-process concurrent same-call_key recordModelCalls preserves all merged fields atomically with zero .json.lock files and zero rollup drift', async () => {
  const tmpDir = makeTmpDir('perf-p3-mp-race-');
  try {
    const ledgerPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    const lockPath = `${ledgerPath}.lock`;
    const baseCall = {
      cascadeId: '11111111-1111-4111-8111-111111111111',
      stepIndex: 1,
      status: 'final',
      timestamp: Date.now(),
      date: '2026-12-28',
      model: 'claude-sonnet-4-5',
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      costUSD: 0.01,
      isPriced: true,
      allowStoredCost: true,
      source: 'desktop'
    };

    // Seed SQLite ledger so canSkipLegacyLedgerFileLock is active for all subsequent calls
    const seedRes = collector.recordModelCalls([{ ...baseCall, callId: 'seed-0' }], {
      ledgerPath,
      useSqlite: true
    });
    assert.equal(seedRes.ok, true);
    if (fs.existsSync(lockPath)) fs.rmSync(lockPath, { force: true });

    const collectorPath = path.join(ROOT, 'lib', 'meter-collector.js');
    const workerCode = `
      const fs = require('node:fs');
      const collector = require(${JSON.stringify(collectorPath)});
      const args = JSON.parse(process.argv[1]);
      while (Date.now() < args.goAt) {}
      const beforeSkipped = collector.getIncrementalReadStats().legacyLockSkipped || 0;
      const res = collector.recordModelCalls([args.call], { ledgerPath: args.ledgerPath, useSqlite: true });
      const afterSkipped = collector.getIncrementalReadStats().legacyLockSkipped || 0;
      const lockExists = fs.existsSync(args.ledgerPath + '.lock');
      process.stdout.write(JSON.stringify({ res, skippedDelta: afterSkipped - beforeSkipped, lockExists }));
    `;

    const runChild = (payload) =>
      new Promise((resolve, reject) => {
        const cp = spawn(process.execPath, ['-e', workerCode, JSON.stringify(payload)], {
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let out = '';
        let err = '';
        cp.stdout.on('data', (d) => {
          out += d;
        });
        cp.stderr.on('data', (d) => {
          err += d;
        });
        cp.on('close', (code) => resolve({ code, out, err }));
        cp.on('error', reject);
      });

    const extraA = {
      tps: 88.5,
      durationSec: 2.26,
      ttftSec: 0.42,
      streamingSec: 1.84,
      aliasCascadeIds: ['aaaa1111-1111-4111-8111-111111111111']
    };
    const extraB = {
      cacheReadTokens: 200,
      outputTokens: 250,
      totalTokens: 1450,
      modelExactId: 'claude-sonnet-4-5-20250929',
      aliasCascadeIds: ['bbbb2222-2222-4222-8222-222222222222']
    };
    const extraC = {
      aliasCascadeIds: ['cccc3333-3333-4333-8333-333333333333']
    };

    const rounds = 12;
    let lostFieldMerges = 0;
    let totalSkipped = 0;
    for (let i = 0; i < rounds; i += 1) {
      const callId = `mp-race-${i}`;
      const stepIndex = 100 + i;
      const initRes = collector.recordModelCalls([{ ...baseCall, callId, stepIndex }], {
        ledgerPath,
        useSqlite: true
      });
      assert.equal(initRes.ok, true);

      const goAt = Date.now() + 180;
      const jobs = [
        runChild({ ledgerPath, goAt, call: { ...baseCall, callId, stepIndex, ...extraA } }),
        runChild({ ledgerPath, goAt, call: { ...baseCall, callId, stepIndex, ...extraB } })
      ];
      if (i >= 10) {
        jobs.push(
          runChild({ ledgerPath, goAt, call: { ...baseCall, callId, stepIndex, ...extraC } })
        );
      }
      const results = await Promise.all(jobs);
      for (const r of results) {
        assert.equal(r.code, 0, `child process exited with ${r.code}: ${r.err}`);
        const parsed = JSON.parse(r.out);
        assert.equal(parsed.res.ok, true, `recordModelCalls failed: ${r.out}`);
        assert.equal(parsed.lockExists, false, 'legacy .json.lock must not be created');
        totalSkipped += parsed.skippedDelta;
      }

      const rec = storage.lookupSqliteLedgerCallsSync(ledgerPath, { keys: [callId] })?.calls?.[
        callId
      ];
      const aliases = Array.isArray(rec?.aliasCascadeIds) ? rec.aliasCascadeIds : [];
      const hasA =
        Boolean(rec) &&
        Number(rec.tps) === 88.5 &&
        Number(rec.ttftSec) === 0.42 &&
        Number(rec.durationSec) === 2.26 &&
        aliases.includes('aaaa1111-1111-4111-8111-111111111111');
      const hasB =
        Boolean(rec) &&
        Number(rec.cacheReadTokens) === 200 &&
        Number(rec.outputTokens) === 250 &&
        rec.modelExactId === 'claude-sonnet-4-5-20250929' &&
        aliases.includes('bbbb2222-2222-4222-8222-222222222222');
      const hasC = i < 10 ? true : aliases.includes('cccc3333-3333-4333-8333-333333333333');
      if (!hasA || !hasB || !hasC) {
        lostFieldMerges += 1;
      }
    }

    assert.equal(
      lostFieldMerges,
      0,
      `expected 0 lost field merges across ${rounds} concurrent rounds, got ${lostFieldMerges}`
    );
    assert.equal(totalSkipped, 10 * 2 + 2 * 3);
    assert.equal(fs.existsSync(lockPath), false);

    // No-op repeat write of an already-normalized record must cleanly rollback without advancing SQLite write epoch
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const storedSeed = storage.lookupSqliteLedgerCallsSync(ledgerPath, { keys: ['seed-0'] })
      ?.calls?.['seed-0'];
    assert.ok(storedSeed, 'seed-0 must exist in SQLite ledger');
    // Normalize pricing once if needed, then verify subsequent identical repeat is a pure no-op rollback
    collector.recordModelCalls([storedSeed], { ledgerPath, useSqlite: true });
    const normalizedSeed = storage.lookupSqliteLedgerCallsSync(ledgerPath, { keys: ['seed-0'] })
      ?.calls?.['seed-0'];
    const epochBeforeNoop = storage.getSqliteWriteEpoch(sqlitePath);
    const noopRes = collector.recordModelCalls([normalizedSeed], {
      ledgerPath,
      useSqlite: true
    });
    assert.equal(noopRes.ok, true);
    assert.equal(noopRes.changed, false);
    assert.equal(storage.getSqliteWriteEpoch(sqlitePath), epochBeforeNoop);

    // Speed sample pruning inside single-connection BEGIN IMMEDIATE transaction
    const speedRes = collector.recordModelCalls(
      [
        {
          ...baseCall,
          callId: 'speed-prune-new',
          stepIndex: 999,
          modelExactId: 'claude-sonnet-4-5-20250929',
          tps: 92,
          durationSec: 2.17,
          ttftSec: 0.35,
          streamingSec: 1.82,
          timestamp: Date.now() + 5000
        }
      ],
      { ledgerPath, useSqlite: true, maxSpeedSamplesPerModel: 2 }
    );
    assert.equal(speedRes.ok, true);
    assert.equal(speedRes.changed, true);

    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const speedCnt = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM calls WHERE has_speed_metrics = 1 AND LOWER(COALESCE(model_exact_id, '')) = 'claude-sonnet-4-5-20250929'"
        )
        .get();
      assert.equal(Number(speedCnt.cnt), 2, 'in-tx speed prune must cap model speed samples at 2');

      const callsAgg = db
        .prepare(
          'SELECT COUNT(*) AS cnt, SUM(output_tokens) AS outSum, SUM(cache_read_tokens) AS crSum FROM calls'
        )
        .get();
      const rollupAgg = db
        .prepare(
          'SELECT SUM(calls) AS cnt, SUM(output_tokens) AS outSum, SUM(cache_read_tokens) AS crSum FROM daily_account_rollup'
        )
        .get();
      assert.equal(callsAgg.cnt, rollupAgg.cnt, 'daily_account_rollup call count must match calls');
      assert.equal(
        callsAgg.outSum,
        rollupAgg.outSum,
        'daily_account_rollup output_tokens must match calls'
      );
      assert.equal(
        callsAgg.crSum,
        rollupAgg.crSum,
        'daily_account_rollup cache_read_tokens must match calls'
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DedupParityAndLockEscalation: response_id dedup cache parity, corrupt-sqlite JSON lock escalation, maintenance VACUUM busy retry, null stepIndex fallback, & mixed async/file-lock race', async () => {
  const collectorPath = path.join(ROOT, 'lib', 'meter-collector.js');
  const runChildScript = (script, payload) =>
    new Promise((resolve, reject) => {
      const cp = spawn(process.execPath, ['-e', script, JSON.stringify(payload)], {
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let out = '';
      let err = '';
      cp.stdout.on('data', (d) => {
        out += d;
      });
      cp.stderr.on('data', (d) => {
        err += d;
      });
      cp.on('close', (code) => resolve({ code, out, err }));
      cp.on('error', reject);
    });

  // 1. response_id cross-call_key dedup must patch ledgerCacheByPath cleanly with zero ghost duplicate keys
  const dir1 = makeTmpDir('perf-p3-7-dedup-');
  try {
    const lp = path.join(dir1, 'pricing_ledger_v1.json');
    const base = {
      cascadeId: '11111111-1111-4111-8111-111111111111',
      responseId: 'resp-dedup-cache-1',
      status: 'final',
      timestamp: Date.now(),
      date: '2026-12-28',
      model: 'claude-sonnet-4-5',
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      costUSD: 0.01,
      isPriced: true,
      allowStoredCost: true,
      source: 'desktop'
    };
    collector.recordModelCalls([{ ...base, callId: 'key-old', stepIndex: 1 }], {
      ledgerPath: lp,
      useSqlite: true
    });
    collector.loadPricingLedger(dir1, { useSqlite: true });
    const patchBefore = collector.getIncrementalReadStats().ledgerCacheInPlacePatches || 0;
    const r2 = collector.recordModelCalls(
      [
        {
          ...base,
          callId: 'key-new',
          stepIndex: 99,
          outputTokens: 350,
          cacheReadTokens: 500,
          totalTokens: 1850
        }
      ],
      { ledgerPath: lp, useSqlite: true }
    );
    assert.equal(r2.ok, true);
    const patchAfter = collector.getIncrementalReadStats().ledgerCacheInPlacePatches || 0;
    assert.equal(patchAfter - patchBefore, 1);
    const cachedLedger = collector.loadPricingLedger(dir1, { useSqlite: true });
    const diskLedger = storage.readSqliteLedgerAllSync(lp);
    assert.deepEqual(Object.keys(cachedLedger.calls), ['key-old']);
    assert.deepEqual(Object.keys(diskLedger.calls), ['key-old']);
    assert.equal(cachedLedger.calls['key-old'].outputTokens, 350);
    assert.equal(cachedLedger.calls['key-old'].cacheReadTokens, 500);
    assert.equal(cachedLedger.calls['key-new'], undefined);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
  }

  // 2. Corrupt SQLite fallback to legacy JSON must escalate to .json.lock (zero lost concurrent writes)
  const dir2 = makeTmpDir('perf-p3-7-corrupt-lock-');
  try {
    const lp = path.join(dir2, 'pricing_ledger_v1.json');
    const sp = storage.getPricingLedgerSqlitePath(lp);
    const seedCalls = {};
    for (let k = 0; k < 1500; k += 1) {
      seedCalls[`seed-${k}`] = {
        callId: `seed-${k}`,
        cascadeId: '33333333-3333-4333-8333-333333333333',
        stepIndex: k,
        status: 'final',
        timestamp: 1700000000000 + k * 1000,
        date: '2026-12-28',
        model: 'claude-sonnet-4-5',
        inputTokens: 1000,
        outputTokens: 200,
        totalTokens: 1200,
        costUSD: 0.01,
        isPriced: true,
        source: 'desktop'
      };
    }
    fs.writeFileSync(lp, JSON.stringify({ version: '1.0.0', updatedAt: '', calls: seedCalls }));
    fs.writeFileSync(sp, 'CORRUPTED_NOT_A_SQLITE_DB_FILE_0123456789');
    const childCode = `
      const collector = require(${JSON.stringify(collectorPath)});
      const args = JSON.parse(process.argv[1]);
      while (Date.now() < args.goAt) {}
      const before = collector.getIncrementalReadStats().legacyLockSkipped || 0;
      const res = collector.recordModelCalls([args.call], { ledgerPath: args.lp });
      const after = collector.getIncrementalReadStats().legacyLockSkipped || 0;
      process.stdout.write(JSON.stringify({ res, skipped: after - before }));
    `;
    const base = {
      cascadeId: '33333333-3333-4333-8333-333333333333',
      status: 'final',
      timestamp: Date.now(),
      date: '2026-12-28',
      model: 'claude-sonnet-4-5',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      costUSD: 0.001,
      isPriced: true,
      source: 'desktop'
    };
    let lostWrites = 0;
    let skippedCount = 0;
    for (let i = 0; i < 6; i += 1) {
      const goAt = Date.now() + 180;
      const [ra, rb] = await Promise.all([
        runChildScript(childCode, {
          lp,
          goAt,
          call: { ...base, callId: `corrupt-A-${i}`, stepIndex: 10000 + i * 2 }
        }),
        runChildScript(childCode, {
          lp,
          goAt,
          call: { ...base, callId: `corrupt-B-${i}`, stepIndex: 10000 + i * 2 + 1 }
        })
      ]);
      assert.equal(ra.code, 0, ra.err);
      assert.equal(rb.code, 0, rb.err);
      const pa = JSON.parse(ra.out);
      const pb = JSON.parse(rb.out);
      assert.equal(pa.res.ok, true);
      assert.equal(pb.res.ok, true);
      skippedCount += pa.skipped + pb.skipped;
      const persisted = JSON.parse(fs.readFileSync(lp, 'utf8'));
      if (!persisted.calls[`corrupt-A-${i}`] || !persisted.calls[`corrupt-B-${i}`]) {
        lostWrites += 1;
      }
    }
    assert.equal(skippedCount, 0, 'fallback JSON writes must acquire .json.lock');
    assert.equal(lostWrites, 0, 'corrupt SQLite fallback JSON must lose 0 concurrent writes');
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  // 3. runSqliteMaintenanceSync VACUUM must retry on transient SQLITE_BUSY and report vacuumBusySkipped when permanently locked
  const dir3 = makeTmpDir('perf-p3-7-maint-busy-');
  try {
    const lp = path.join(dir3, 'pricing_ledger_v1.json');
    const sp = storage.getPricingLedgerSqlitePath(lp);
    const db0 = new DatabaseSync(sp);
    db0.exec('PRAGMA auto_vacuum = NONE; CREATE TABLE t(id INT); INSERT INTO t VALUES (1);');
    db0.close();
    storage.upsertSqliteLedgerCallsSync(lp, {
      upserts: [
        {
          key: 'maint-1',
          value: {
            callId: 'maint-1',
            cascadeId: '44444444-4444-4444-8444-444444444444',
            stepIndex: 1,
            timestamp: Date.now(),
            date: '2026-12-28',
            model: 'claude-sonnet-4-5',
            inputTokens: 100,
            outputTokens: 50,
            source: 'desktop'
          }
        }
      ]
    });
    const locker = new DatabaseSync(sp);
    locker.exec(
      "BEGIN IMMEDIATE; UPDATE ledger_meta SET value = value WHERE key = 'schema_version';"
    );
    let lockedRes;
    try {
      lockedRes = storage.runSqliteMaintenanceSync(lp, {
        busyTimeoutMs: 20,
        maxBusyAttempts: 3,
        busyRetryBaseDelayMs: 10,
        migrateAutoVacuum: true,
        incrementalVacuumPages: 50
      });
    } finally {
      try {
        locker.exec('ROLLBACK');
      } catch {}
      locker.close();
    }
    assert.equal(lockedRes.ok, true);
    assert.equal(lockedRes.migratedAutoVacuum, false);
    assert.equal(lockedRes.vacuumBusySkipped, true);

    const transientLocker = spawn(
      process.execPath,
      [
        '-e',
        `
          const { DatabaseSync } = require('node:sqlite');
          const db = new DatabaseSync(process.argv[1]);
          db.exec("BEGIN IMMEDIATE; UPDATE ledger_meta SET value = value WHERE key = 'schema_version';");
          process.stdout.write('LOCKED');
          const until = Date.now() + 70;
          while (Date.now() < until) {}
          db.exec('ROLLBACK;');
          db.close();
        `,
        sp
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    await new Promise((resolve) => transientLocker.stdout.once('data', resolve));
    const retryRes = storage.runSqliteMaintenanceSync(lp, {
      busyTimeoutMs: 15,
      maxBusyAttempts: 6,
      busyRetryBaseDelayMs: 20,
      migrateAutoVacuum: true,
      incrementalVacuumPages: 50
    });
    await new Promise((resolve) => transientLocker.on('close', resolve));
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.autoVacuumMode, 2);
    assert.equal(retryRes.migratedAutoVacuum, true);
    assert.equal(Boolean(retryRes.vacuumBusySkipped), false);
  } finally {
    fs.rmSync(dir3, { recursive: true, force: true });
  }

  // 4. stepIndex: null with cid#step fallback key must resolve step from key (not Number(null) === 0)
  const dir4 = makeTmpDir('perf-p3-7-stepnull-');
  try {
    const lp = path.join(dir4, 'pricing_ledger_v1.json');
    const cid = '77777777-7777-4777-8777-777777777777';
    const ts = Date.now();
    const base = {
      cascadeId: cid,
      status: 'final',
      timestamp: ts,
      date: '2026-12-28',
      model: 'claude-sonnet-4-5',
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      costUSD: 0.01,
      isPriced: true,
      source: 'desktop'
    };
    collector.recordModelCalls([{ ...base, callId: 'resp-real-step5', stepIndex: 5 }], {
      ledgerPath: lp,
      useSqlite: true
    });
    collector.recordModelCalls([{ ...base, callId: `${cid}#5`, stepIndex: null }], {
      ledgerPath: lp,
      useSqlite: true
    });
    const all = storage.readSqliteLedgerAllSync(lp);
    assert.deepEqual(Object.keys(all.calls), ['resp-real-step5']);
  } finally {
    fs.rmSync(dir4, { recursive: true, force: true });
  }

  // 5. Mixed recordModelCallsLockedAsync + useFileLock:true + lock-skipped same-responseId concurrent race
  const dir5 = makeTmpDir('perf-p3-7-mixed-race-');
  try {
    const lp = path.join(dir5, 'pricing_ledger_v1.json');
    const base = {
      cascadeId: '88888888-8888-4888-8888-888888888888',
      status: 'final',
      timestamp: Date.now(),
      date: '2026-12-28',
      model: 'claude-sonnet-4-5',
      inputTokens: 1000,
      outputTokens: 200,
      totalTokens: 1200,
      costUSD: 0.01,
      isPriced: true,
      allowStoredCost: true,
      source: 'desktop'
    };
    collector.recordModelCalls([{ ...base, callId: 'seed-mix', stepIndex: 0 }], {
      ledgerPath: lp,
      useSqlite: true
    });
    const asyncChildCode = `
      const collector = require(${JSON.stringify(collectorPath)});
      const args = JSON.parse(process.argv[1]);
      (async () => {
        while (Date.now() < args.goAt) {}
        const res = args.useAsync
          ? await collector.recordModelCallsLockedAsync([args.call], {
              ledgerPath: args.lp,
              useSqlite: true,
              useFileLock: args.useFileLock
            })
          : collector.recordModelCalls([args.call], {
              ledgerPath: args.lp,
              useSqlite: true,
              useFileLock: args.useFileLock
            });
        process.stdout.write(JSON.stringify(res));
      })().catch((e) => { console.error(e); process.exit(1); });
    `;
    for (let i = 0; i < 6; i += 1) {
      const callId = `mix-same-${i}`;
      const stepIndex = 200 + i;
      collector.recordModelCalls([{ ...base, callId, stepIndex }], {
        ledgerPath: lp,
        useSqlite: true
      });
      const goAt = Date.now() + 160;
      const [ra, rb] = await Promise.all([
        runChildScript(asyncChildCode, {
          lp,
          goAt,
          useAsync: true,
          useFileLock: false,
          call: {
            ...base,
            callId,
            stepIndex,
            tps: 91.2,
            durationSec: 2.19,
            ttftSec: 0.38,
            streamingSec: 1.81,
            aliasCascadeIds: ['aaaa1111-1111-4111-8111-111111111111']
          }
        }),
        runChildScript(asyncChildCode, {
          lp,
          goAt,
          useAsync: false,
          useFileLock: true,
          call: {
            ...base,
            callId,
            stepIndex,
            cacheReadTokens: 300,
            outputTokens: 280,
            totalTokens: 1580,
            modelExactId: 'claude-sonnet-4-5-20250929',
            aliasCascadeIds: ['bbbb2222-2222-4222-8222-222222222222']
          }
        })
      ]);
      assert.equal(ra.code, 0, ra.err);
      assert.equal(rb.code, 0, rb.err);
      assert.equal(JSON.parse(ra.out).ok, true);
      assert.equal(JSON.parse(rb.out).ok, true);
      const rec = storage.lookupSqliteLedgerCallsSync(lp, { keys: [callId] })?.calls?.[callId];
      const aliases = Array.isArray(rec?.aliasCascadeIds) ? rec.aliasCascadeIds : [];
      assert.equal(Number(rec.tps), 91.2);
      assert.equal(Number(rec.cacheReadTokens), 300);
      assert.equal(Number(rec.outputTokens), 280);
      assert.equal(rec.modelExactId, 'claude-sonnet-4-5-20250929');
      assert.ok(aliases.includes('aaaa1111-1111-4111-8111-111111111111'));
      assert.ok(aliases.includes('bbbb2222-2222-4222-8222-222222222222'));
    }
    const db = new DatabaseSync(storage.getPricingLedgerSqlitePath(lp), { readOnly: true });
    try {
      const cAgg = db
        .prepare(
          'SELECT COUNT(*) AS cnt, SUM(output_tokens) AS o, SUM(cache_read_tokens) AS cr FROM calls'
        )
        .get();
      const rAgg = db
        .prepare(
          'SELECT SUM(calls) AS cnt, SUM(output_tokens) AS o, SUM(cache_read_tokens) AS cr FROM daily_account_rollup'
        )
        .get();
      assert.equal(cAgg.cnt, rAgg.cnt);
      assert.equal(cAgg.o, rAgg.o);
      assert.equal(cAgg.cr, rAgg.cr);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir5, { recursive: true, force: true });
  }
});

test('DomBusConsolidation: zero baseStyleEl.textContent += double parse, bodyDomBus/bodyAttrDomBus consolidation, head & characterData observer hardening', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  assert.equal(
    /baseStyleEl\.textContent\s*\+=/.test(mainSrc),
    false,
    'main.js must never mutate baseStyleEl.textContent += (causes double 628 KB CSS parse)'
  );
  assert.match(
    mainSrc,
    /adoptSharedShadowCss\(\s*shadow\s*,\s*['"]ag-ui-feedback['"]\s*,\s*AG_UI_FEEDBACK_CSS/
  );
  assert.match(mainSrc, /id\s*=\s*['"]ag-ui-feedback-style['"]/);

  const sbrSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/sidebar-recent.js'), 'utf8');
  assert.match(sbrSrc, /bodyAttrDomBus/);
  assert.match(sbrSrc, /bodyDomBus/);

  const busMigrated = [
    ['src/renderer/composer-glow.js', 'bodyDomBus'],
    ['src/renderer/session-rehome-ui.js', 'bodyDomBus'],
    ['src/renderer/community-lounge.js', 'bodyDomBus'],
    ['src/renderer/session-batch-manager.js', 'bodyDomBus'],
    ['src/renderer/kernel-xray.js', 'bodyDomBus'],
    ['src/renderer/sidebar-status.js', 'bodyDomBus'],
    ['src/renderer/aux-file-tabs.js', 'bodyAttrDomBus'],
    ['src/renderer/context-menu-hub.js', 'bodyAttrDomBus'],
    ['src/renderer/project-memory.js', 'bodyAttrDomBus'],
    ['src/renderer/session-storage-ui.js', 'bodyAttrDomBus'],
    ['src/renderer/sidebar-quick-pin.js', 'bodyAttrDomBus'],
    ['src/renderer/command-palette-and-nav.js', 'bodyAttrDomBus'],
    ['src/renderer/insights-and-views.js', 'bodyDomBus']
  ];
  for (const [rel, busProp] of busMigrated) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(
      src.includes('__AGHostDomMutationBus') && src.includes(busProp),
      `${rel} must route body observation through __AGHostDomMutationBus.${busProp}`
    );
  }

  const lightboxSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/media-lightbox.js'), 'utf8');
  assert.equal(
    /headStyleObserver/.test(lightboxSrc),
    false,
    'media-lightbox.js must not keep redundant document.head MutationObserver'
  );
  assert.equal(
    /\.observe\s*\(\s*(?:doc|document)\.head\b/.test(lightboxSrc),
    false,
    'media-lightbox.js must not observe document.head'
  );

  const colorsSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/colors.js'), 'utf8');
  const headObsColors =
    colorsSrc.match(/\.observe\s*\(\s*(?:doc|document)\.head\s*,\s*\{[^}]*\}/g) || [];
  for (const call of headObsColors) {
    assert.equal(
      /subtree\s*:\s*true|characterData\s*:\s*true/.test(call),
      false,
      `colors.js document.head observer must not enable subtree/characterData: ${call}`
    );
  }
  const headObsMain =
    mainSrc.match(/\.observe\s*\(\s*(?:doc|document)\.head\s*,\s*\{[^}]*\}/g) || [];
  for (const call of headObsMain) {
    assert.equal(
      /subtree\s*:\s*true|characterData\s*:\s*true/.test(call),
      false,
      `main.js document.head observer must not enable subtree/characterData: ${call}`
    );
  }

  assert.equal(
    /saveObserver\.observe\s*\([^)]*characterData\s*:\s*true/.test(mainSrc),
    false,
    'main.js saveObserver must not enable characterData:true'
  );

  const collapseSrc = fs.readFileSync(
    path.join(ROOT, 'src/renderer/code-block-collapse.js'),
    'utf8'
  );
  assert.match(collapseSrc, /if\s*\(\s*isPageHidden\(\)\s*\)\s*\{[\s\S]*?observer\.disconnect\(\)/);
});

test('WillChangeAndWebGlBudget: styles.css resting will-change reduction, dynamic-bg WebGL-under-blur GPU mitigation, and shared Shadow adoptedStyleSheets', () => {
  const stylesSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/styles.css'), 'utf8');
  const allWillChange = stylesSrc.match(/will-change\s*:\s*[^;}\n]+/g) || [];
  const nonAutoWillChange = allWillChange.filter((m) => !/:\s*auto\b/i.test(m));
  const filterWillChange = allWillChange.filter((m) => /filter/i.test(m));
  assert.ok(
    nonAutoWillChange.length <= 16,
    `styles.css non-auto will-change count ${nonAutoWillChange.length} must be <= 16 (was 40+)`
  );
  assert.equal(
    filterWillChange.length,
    0,
    'styles.css must have zero permanent will-change: filter declarations'
  );

  const dynBgSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/dynamic-bg.js'), 'utf8');
  assert.match(dynBgSrc, /ag-dynbg-webgl-live/);
  assert.match(dynBgSrc, /ag-dynbg-webgl-live[^}]*backdrop-filter\s*:\s*none\s*!important/);
  assert.match(dynBgSrc, /classList\?\.remove\?\.\(['"]ag-dynbg-webgl-live['"]\)/);

  // Runtime verification that ag-dynbg-webgl-live actually activates during live thinking RAF and clears on lite-mode/hidden
  const dynMod = require('../src/renderer/dynamic-bg.js');
  const mkDynEl = (tag, ownerDoc) => {
    const attrs = new Map();
    const classSet = new Set();
    const styleProps = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      parentElement: null,
      children,
      width: 0,
      height: 0,
      style: new Proxy(
        {},
        {
          get: (_, p) =>
            p === 'setProperty'
              ? (k, v) => styleProps.set(k, String(v))
              : p === 'removeProperty'
                ? (k) => styleProps.delete(k)
                : p === 'getPropertyValue'
                  ? (k) => styleProps.get(k) || ''
                  : styleProps.get(String(p)) || '',
          set: (_, p, v) => {
            styleProps.set(String(p), String(v));
            return true;
          }
        }
      ),
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === ownerDoc.documentElement || cur === ownerDoc.body || cur === ownerDoc.head)
            return true;
          cur = cur.parentElement;
        }
        return false;
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classSet.add(c)),
        remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
        toggle: (c, f) => {
          const on = f !== undefined ? Boolean(f) : !classSet.has(c);
          if (on) classSet.add(c);
          else classSet.delete(c);
          return on;
        },
        contains: (c) => classSet.has(c)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => {
        c.parentElement = el;
        children.push(c);
        return c;
      },
      remove: () => {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((x) => x !== el);
        }
        el.parentElement = null;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
        right: 1200,
        bottom: 800
      }),
      getContext: (kind) =>
        kind === '2d'
          ? {
              clearRect() {},
              fillRect() {},
              createLinearGradient: () => ({ addColorStop() {} }),
              createRadialGradient: () => ({ addColorStop() {} }),
              save() {},
              restore() {},
              translate() {},
              scale() {},
              beginPath() {},
              arc() {},
              fill() {},
              setTransform() {}
            }
          : null
    };
    return el;
  };
  const dDoc = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null
  };
  dDoc.documentElement = mkDynEl('html', dDoc);
  dDoc.head = mkDynEl('head', dDoc);
  dDoc.body = mkDynEl('body', dDoc);
  dDoc.documentElement.appendChild(dDoc.head);
  dDoc.documentElement.appendChild(dDoc.body);
  const dStage = mkDynEl('div', dDoc);
  dDoc.body.appendChild(dStage);
  dDoc.createElement = (t) => mkDynEl(t, dDoc);
  let dNow = 1000;
  let dNextRaf = 1;
  const dRafQ = new Map();
  const dWin = {
    document: dDoc,
    devicePixelRatio: 1,
    innerWidth: 1200,
    innerHeight: 800,
    requestAnimationFrame: (cb) => {
      const id = dNextRaf++;
      dRafQ.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => dRafQ.delete(id),
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({
      backgroundColor: 'rgb(20,20,24)',
      color: 'rgb(240,240,245)',
      getPropertyValue: () => ''
    }),
    CustomEvent: class CustomEvent {
      constructor(t, o) {
        this.type = t;
        this.detail = o?.detail;
      }
    },
    dispatchEvent() {},
    performance: { now: () => dNow }
  };
  const dynSig = { phase: 'waiting', isGenerating: true, isThinking: true, route: 'r3-conv' };
  const dynCtrl = dynMod.createDynamicBgController({
    window: dWin,
    document: dDoc,
    getMainStageEl: () => dStage,
    getLiveHostSignal: () => dynSig,
    nowMs: () => dNow
  });
  dynCtrl.start();
  dynCtrl.setConfig({
    dynamicBgEnabled: true,
    dynamicBgScope: 'full',
    dynamicBgThinkingEnabled: true
  });
  dynCtrl.updateHostSignal(dynSig);
  assert.equal(
    dDoc.documentElement.classList.contains('ag-dynbg-webgl-live'),
    true,
    'ag-dynbg-webgl-live must be active while thinking WebGL RAF is scheduled'
  );
  assert.equal(dRafQ.size, 1);
  dNow += 80;
  for (const [, cb] of Array.from(dRafQ.entries())) {
    dRafQ.clear();
    cb(dNow);
  }
  assert.equal(
    dDoc.documentElement.classList.contains('ag-dynbg-webgl-live'),
    true,
    'ag-dynbg-webgl-live must remain active across live thinking RAF frames'
  );
  dynCtrl.setLiteModeSuspended(true);
  assert.equal(
    dDoc.documentElement.classList.contains('ag-dynbg-webgl-live'),
    false,
    'lite mode must immediately clear ag-dynbg-webgl-live'
  );
  assert.equal(dRafQ.size, 0, 'lite mode must immediately stop WebGL RAF');
  dynCtrl.dispose();

  const shadowAdopters = [
    ['src/renderer/plan-page-redesign.js', '__AGAdoptSharedShadowCss'],
    ['src/renderer/aux-file-tabs.js', '__AGAdoptSharedShadowCss'],
    ['src/renderer/context-menu-hub.js', '__AGAdoptSharedShadowCss'],
    ['src/renderer/main.js', 'ag-account-switch-overlay-v1'],
    ['src/renderer/main.js', 'ag-classic-topbar-strip-v1']
  ];
  for (const [rel, marker] of shadowAdopters) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes(marker), `${rel} must adopt shared Shadow CSS (${marker})`);
  }
});

test('TokenHistoryIncrementalPatch: token-history incremental in-place hot-path patch parity, external-process drift invalidation, slim IPC payload & SQLite direct pagination', async () => {
  const dir = makeTmpDir('perf-r3-tokhist-');
  try {
    const agDir = path.join(dir, 'ag');
    const stateDir = path.join(dir, 'state');
    fs.mkdirSync(agDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    const ledgerPath = path.join(agDir, 'pricing_ledger_v1.json');
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const yesterday = new Date(now - 86400000).toISOString().slice(0, 10);

    const seedCalls = [];
    for (let i = 0; i < 260; i += 1) {
      const isToday = i % 2 === 0;
      const acct = i % 3 === 0 ? 'acct_1111111111111111' : 'acct_2222222222222222';
      seedCalls.push({
        callId: `r3-seed-${i}`,
        cascadeId: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
        stepIndex: i + 1,
        status: 'final',
        timestamp: now - (260 - i) * 1000,
        date: isToday ? today : yesterday,
        accountScopeKey: acct,
        accountAttributionConfidence: 'exact',
        model: 'claude-sonnet-4-5',
        modelExactId: 'claude-sonnet-4-5',
        inputTokens: 1000 + i,
        outputTokens: 200 + (i % 50),
        cacheReadTokens: 300,
        totalTokens: 1500 + i + (i % 50),
        costUSD: 0.015,
        isPriced: true,
        allowStoredCost: true,
        tps: 60 + (i % 25),
        streamingTps: 60 + (i % 25),
        durationSec: 3.1,
        ttftSec: 0.4,
        source: 'desktop'
      });
    }
    const seedRes = collector.recordModelCalls(seedCalls, { ledgerPath, useSqlite: true });
    assert.equal(seedRes.ok, true);

    const baseOpts = { agDir, stateDir, ledgerPath, useSqlite: true, includeWsl: false };
    const h1 = await collector.collectTokenHistoryAsync({ ...baseOpts, force: true });
    assert.equal(h1.summary.totalSteps, 260);
    const patchesBefore = collector.getIncrementalReadStats().tokenHistoryInPlacePatches || 0;

    // Append 1 new call + update 1 existing call -> must patch cachedTokenHistory in-place
    const deltaRes = collector.recordModelCalls(
      [
        {
          callId: 'r3-delta-new',
          cascadeId: '22222222-2222-4222-8222-222222222222',
          stepIndex: 1,
          status: 'final',
          timestamp: now + 5000,
          date: today,
          accountScopeKey: 'acct_1111111111111111',
          accountAttributionConfidence: 'exact',
          model: 'claude-sonnet-4-5',
          modelExactId: 'claude-sonnet-4-5',
          inputTokens: 2000,
          outputTokens: 500,
          cacheReadTokens: 1000,
          totalTokens: 3500,
          costUSD: 0.04,
          isPriced: true,
          allowStoredCost: true,
          tps: 95.5,
          streamingTps: 95.5,
          durationSec: 5.2,
          ttftSec: 0.35,
          source: 'desktop'
        },
        {
          ...seedCalls[259],
          outputTokens: seedCalls[259].outputTokens + 100,
          totalTokens: seedCalls[259].totalTokens + 100,
          costUSD: 0.025
        }
      ],
      { ledgerPath, useSqlite: true }
    );
    assert.equal(deltaRes.ok, true);
    assert.equal(deltaRes.changed, true);

    const patchesAfter = collector.getIncrementalReadStats().tokenHistoryInPlacePatches || 0;
    assert.ok(
      patchesAfter > patchesBefore,
      `expected tokenHistoryInPlacePatches to increment (${patchesBefore} -> ${patchesAfter})`
    );

    const h2 = await collector.collectTokenHistoryAsync({ ...baseOpts, force: false });
    const hFull = await collector.collectTokenHistoryAsync({ ...baseOpts, force: true });

    assert.ok(
      String(h2.revision) !== String(h1.revision),
      'incremental patch must advance revision monotonically'
    );
    assert.equal(h2.summary.totalSteps, 261);
    assert.equal(h2.summary.grandTotalTokens, hFull.summary.grandTotalTokens);
    assert.equal(h2.summary.totalSteps, hFull.summary.totalSteps);
    assert.equal(h2.summary.todayTokens, hFull.summary.todayTokens);
    assert.equal(h2.summary.monthTokens, hFull.summary.monthTokens);
    assert.ok(
      Math.abs(Number(h2.costEstimate?.totalUSD || 0) - Number(hFull.costEstimate?.totalUSD || 0)) <
        1e-6,
      'costEstimate.totalUSD must match full recompute'
    );
    assert.deepEqual(h2.dailyMap[today], hFull.dailyMap[today]);
    assert.deepEqual(h2.dailyMap[yesterday], hFull.dailyMap[yesterday]);
    assert.deepEqual(h2.dailyCostMap[today], hFull.dailyCostMap[today]);
    assert.deepEqual(h2.dailyModelCostMap[today], hFull.dailyModelCostMap[today]);
    assert.deepEqual(h2.costEstimate, hFull.costEstimate);
    assert.deepEqual(h2.summary.cacheReadStats, hFull.summary.cacheReadStats);
    assert.deepEqual(h2.cacheReadStatsBySource, hFull.cacheReadStatsBySource);
    assert.deepEqual(h2.referenceCost, hFull.referenceCost);
    assert.deepEqual(h2.summary.referenceCost, hFull.summary.referenceCost);
    assert.equal(
      h2.usageByAccount['acct_1111111111111111']?.totalConversations,
      hFull.usageByAccount['acct_1111111111111111']?.totalConversations
    );
    assert.deepEqual(
      h2.usageByAccount['acct_1111111111111111']?.cacheReadStats,
      hFull.usageByAccount['acct_1111111111111111']?.cacheReadStats
    );
    assert.deepEqual(
      h2.usageByAccount['acct_1111111111111111']?.intradayBackfill?.todayTokenBuckets1m,
      hFull.usageByAccount['acct_1111111111111111']?.intradayBackfill?.todayTokenBuckets1m
    );
    assert.deepEqual(
      h2.crossSessionInsights?.dailyByAccount?.['acct_1111111111111111']?.[today],
      hFull.crossSessionInsights?.dailyByAccount?.['acct_1111111111111111']?.[today]
    );
    assert.deepEqual(
      h2.crossSessionInsights?.dailyInsights?.[today],
      hFull.crossSessionInsights?.dailyInsights?.[today]
    );
    assert.equal(
      h2.usageBilling.calls.reduce((acc, r) => acc + r[7] + r[8] + r[9], 0),
      hFull.usageBilling.calls.reduce((acc, r) => acc + r[7] + r[8] + r[9], 0),
      'in-place update of existing call must also update usageBilling.calls totals'
    );
    assert.equal(
      h2.billingRows.reduce((acc, r) => acc + r.total, 0),
      hFull.billingRows.reduce((acc, r) => acc + r.total, 0),
      'in-place patch must keep billingRows totals in sync'
    );
    assert.equal(
      h2.usageOverviewReconciliation?.requests?.total,
      hFull.usageOverviewReconciliation?.requests?.total
    );
    assert.equal(
      h2.usageOverviewReconciliation?.tokens?.grandTotal,
      hFull.usageOverviewReconciliation?.tokens?.grandTotal
    );
    assert.deepEqual(
      h2.recentRequestLogs.slice(0, 10).map((r) => r.callId),
      hFull.recentRequestLogs.slice(0, 10).map((r) => r.callId),
      'recentRequestLogs descending order must match full recompute'
    );
    assert.equal(h2.accountingInvariants?.ok, true);
    assert.equal(h2.accountingInvariants?.ok, hFull.accountingInvariants?.ok);

    // Backfill an older timestamp call -> recentRequestLogs must stay strictly timestamp-sorted
    const oldBackfillRes = collector.recordModelCalls(
      [
        {
          callId: 'r3-older-backfill',
          cascadeId: '22222222-2222-4222-8222-222222222299',
          stepIndex: 1,
          status: 'final',
          timestamp: now - 3600000,
          date: today,
          accountScopeKey: 'acct_1111111111111111',
          accountAttributionConfidence: 'exact',
          model: 'claude-sonnet-4-5',
          modelExactId: 'claude-sonnet-4-5',
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 0,
          totalTokens: 150,
          costUSD: 0.001,
          isPriced: true,
          allowStoredCost: true,
          source: 'desktop'
        },
        {
          callId: 'r3-external-model-1',
          cascadeId: '22222222-2222-4222-8222-222222222288',
          stepIndex: 1,
          status: 'final',
          timestamp: now + 6000,
          date: today,
          accountScopeKey: 'acct_1111111111111111',
          externalModel: true,
          model: 'gpt-4o',
          modelExactId: 'gpt-4o',
          inputTokens: 300,
          outputTokens: 100,
          cacheReadTokens: 0,
          totalTokens: 400,
          costUSD: 0.003,
          isPriced: true,
          allowStoredCost: true,
          source: 'desktop'
        },
        {
          callId: 'r3-unattr-with-scope-1',
          cascadeId: '22222222-2222-4222-8222-222222222277',
          stepIndex: 1,
          status: 'final',
          timestamp: now + 7000,
          date: today,
          accountScopeKey: 'acct_1111111111111111',
          accountAttributionConfidence: 'unattributed',
          model: 'claude-sonnet-4-5',
          modelExactId: 'claude-sonnet-4-5',
          inputTokens: 200,
          outputTokens: 50,
          cacheReadTokens: 0,
          totalTokens: 250,
          costUSD: 0.002,
          isPriced: true,
          allowStoredCost: true,
          source: 'desktop'
        }
      ],
      { ledgerPath, useSqlite: true }
    );
    assert.equal(oldBackfillRes.ok, true);
    const h3 = await collector.collectTokenHistoryAsync({ ...baseOpts, force: false });
    const h3Full = await collector.collectTokenHistoryAsync({ ...baseOpts, force: true });
    assert.equal(
      h3.recentRequestLogs[0]?.callId,
      h3Full.recentRequestLogs[0]?.callId,
      'older backfill must not jump ahead of newer calls in recentRequestLogs'
    );

    // Verify SQLite direct pagination filter parity across external / unattributed / account scopes
    for (const filterScope of ['all', 'external', 'unattributed', 'acct_1111111111111111']) {
      const dirSc = await collector.queryLedgerDetailsPage({
        ...baseOpts,
        kind: 'usageBilling',
        accountScopeKey: filterScope,
        page: 1,
        pageSize: 500
      });
      const memSc = await collector.queryLedgerDetailsPage({
        ...baseOpts,
        kind: 'usageBilling',
        accountScopeKey: filterScope,
        page: 1,
        pageSize: 500,
        forceFullMemoryScan: true
      });
      assert.equal(dirSc.ok, true);
      assert.equal(dirSc.source, 'sqlite_direct');
      assert.equal(
        dirSc.total,
        memSc.total,
        `SQLite direct pagination total for scope=${filterScope} (${dirSc.total}) must match memory path (${memSc.total})`
      );
      assert.equal(dirSc.items.length, memSc.items.length);
    }

    // Slim IPC response vs full details
    const slimResp = await collector.getTokenHistoryResponse({
      ...baseOpts,
      force: false,
      slimDetails: true
    });
    const fullResp = await collector.getTokenHistoryResponse({
      ...baseOpts,
      force: false,
      includeFullDetails: true
    });
    assert.equal(slimResp.ok, true);
    assert.equal(fullResp.ok, true);
    const slimBytes = Buffer.byteLength(JSON.stringify(slimResp.data), 'utf8');
    const fullBytes = Buffer.byteLength(JSON.stringify(fullResp.data), 'utf8');
    assert.ok(
      slimBytes < fullBytes,
      `slim IPC bytes (${slimBytes}) must be strictly smaller than full bytes (${fullBytes})`
    );
    assert.equal(slimResp.data._snapshotDetailsMeta?.ipcSlimmed, true);
    assert.equal(slimResp.data._snapshotDetailsMeta?.usageBillingTruncated, true);
    assert.ok((slimResp.data.usageBilling?.calls?.length || 0) <= 200);
    assert.ok((slimResp.data.speedRecords?.length || 0) <= 200);
    assert.equal(slimResp.data.summary.grandTotalTokens, fullResp.data.summary.grandTotalTokens);
    assert.equal(fullResp.data.usageBilling?.calls?.length, 264);

    // Direct SQLite pagination without full rescan
    const ubPage = await collector.queryLedgerDetailsPage({
      ...baseOpts,
      kind: 'usageBilling',
      page: 1,
      pageSize: 25
    });
    assert.equal(ubPage.ok, true);
    assert.equal(ubPage.source, 'sqlite_direct');
    assert.equal(ubPage.total, 264);
    assert.equal(ubPage.items.length, 25);
    assert.equal(ubPage.usageBillingPage.calls.length, 25);

    const spPage = await collector.queryLedgerDetailsPage({
      ...baseOpts,
      kind: 'speedRecords',
      page: 1,
      pageSize: 30
    });
    assert.equal(spPage.ok, true);
    assert.equal(spPage.source, 'sqlite_direct');
    assert.ok(spPage.total >= 200, `expected >= 200 speed records, got ${spPage.total}`);
    assert.equal(spPage.items.length, 30);

    // External process direct SQLite write must invalidate cachedTokenHistory via SQLite file sig
    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const extCall = {
      callId: 'r3-external-proc',
      cascadeId: '33333333-3333-4333-8333-333333333333',
      stepIndex: 7,
      status: 'final',
      timestamp: now + 9000,
      date: today,
      accountScopeKey: 'acct_1111111111111111',
      accountAttributionConfidence: 'exact',
      model: 'claude-sonnet-4-5',
      modelExactId: 'claude-sonnet-4-5',
      inputTokens: 4000,
      outputTokens: 600,
      cacheReadTokens: 0,
      totalTokens: 4600,
      costUSD: 0.05,
      isPriced: true,
      allowStoredCost: true,
      source: 'desktop'
    };
    const extDb = new DatabaseSync(sqlitePath);
    try {
      extDb
        .prepare(
          `INSERT INTO calls (
            call_key, response_id, cascade_id_lower, step_index, source, account_scope_key,
            date, timestamp, model_exact_id, payload, input_tokens, cache_read_tokens,
            output_tokens, cost_usd, cache_saved_usd, allow_stored_cost, is_in_flight,
            fast_eligible, pricing_date, cache_write_tokens, is_priced, is_unattributed,
            has_speed_metrics
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          extCall.callId,
          null,
          extCall.cascadeId.toLowerCase(),
          extCall.stepIndex,
          extCall.source,
          extCall.accountScopeKey,
          extCall.date,
          extCall.timestamp,
          extCall.modelExactId,
          JSON.stringify(extCall),
          extCall.inputTokens,
          0,
          extCall.outputTokens,
          extCall.costUSD,
          0,
          1,
          0,
          0,
          extCall.date,
          0,
          1,
          0,
          0
        );
    } finally {
      extDb.close();
    }
    const hAfterExt = await collector.collectTokenHistoryAsync({ ...baseOpts, force: false });
    assert.equal(
      hAfterExt.summary.totalSteps,
      265,
      'external SQLite write must invalidate cachedTokenHistory and reflect new row'
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SqlitePayloadCompaction: calls.payload lossless column compaction, byte savings, transparent hydration, and legacy full-JSON compatibility', () => {
  const dir = makeTmpDir('perf-r3-payload-');
  try {
    const ledgerPath = path.join(dir, 'pricing_ledger_v1.json');
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const richCall = {
      callId: 'compact-roundtrip-1',
      cascadeId: '44444444-4444-4444-8444-444444444444',
      responseId: 'resp-compact-1',
      stepIndex: 12,
      status: 'final',
      timestamp: now,
      date: today,
      accountScopeKey: 'acct_abcdef1234567890',
      accountAttributionConfidence: 'exact',
      model: 'claude-sonnet-4-5',
      modelExactId: 'claude-sonnet-4-5-20250929',
      source: 'desktop',
      inputTokens: 12000,
      outputTokens: 1500,
      cacheReadTokens: 8000,
      cacheWriteTokens: 500,
      totalTokens: 22000,
      costUSD: 0.0875,
      cacheSavedUSD: 0.021,
      isPriced: true,
      allowStoredCost: true,
      tps: 78.4,
      ttftSec: 0.45,
      aliasCascadeIds: ['55555555-5555-4555-8555-555555555555'],
      customExtraTag: 'preserve-me'
    };

    const up = storage.upsertSqliteLedgerCallsSync(ledgerPath, {
      upserts: [{ key: richCall.callId, value: richCall }]
    });
    assert.equal(up.ok, true);

    const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const db = new DatabaseSync(sqlitePath);
    try {
      const rawRow = db
        .prepare('SELECT payload FROM calls WHERE call_key = ?')
        .get(richCall.callId);
      assert.ok(rawRow && typeof rawRow.payload === 'string');
      const fullBytes = Buffer.byteLength(JSON.stringify(richCall), 'utf8');
      const compactBytes = Buffer.byteLength(rawRow.payload, 'utf8');
      assert.ok(
        compactBytes < fullBytes * 0.72,
        `compacted payload (${compactBytes} B) should be <72% of full JSON (${fullBytes} B)`
      );
      const rawParsed = JSON.parse(rawRow.payload);
      assert.equal(typeof rawParsed._c, 'number');
      // Raw-SQL compatibility fields remain present in JSON
      assert.equal(rawParsed.totalTokens, richCall.totalTokens);
      assert.equal(rawParsed.inputTokens, richCall.inputTokens);
      assert.equal(rawParsed.outputTokens, richCall.outputTokens);
      assert.equal(rawParsed.date, richCall.date);
      assert.equal(rawParsed.costUSD, richCall.costUSD);
      assert.equal(rawParsed.cacheReadTokens, richCall.cacheReadTokens);
      assert.equal(rawParsed.model, richCall.model);
      // Redundant SQL columns are omitted from JSON
      assert.equal(Object.hasOwn(rawParsed, 'cascadeId'), false);
      assert.equal(Object.hasOwn(rawParsed, 'accountScopeKey'), false);
      assert.equal(Object.hasOwn(rawParsed, 'timestamp'), false);

      // Insert a legacy full-JSON row without _c marker
      const legacyCall = {
        ...richCall,
        callId: 'legacy-full-1',
        responseId: 'resp-legacy-1',
        stepIndex: 13
      };
      db.prepare(
        `INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key,
          date, timestamp, model_exact_id, payload, input_tokens, cache_read_tokens,
          output_tokens, cost_usd, cache_saved_usd, allow_stored_cost, is_in_flight,
          fast_eligible, pricing_date, cache_write_tokens, is_priced, is_unattributed,
          has_speed_metrics
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        legacyCall.callId,
        legacyCall.responseId,
        legacyCall.cascadeId.toLowerCase(),
        legacyCall.stepIndex,
        legacyCall.source,
        legacyCall.accountScopeKey,
        legacyCall.date,
        legacyCall.timestamp,
        legacyCall.modelExactId,
        JSON.stringify(legacyCall),
        legacyCall.inputTokens,
        legacyCall.cacheReadTokens,
        legacyCall.outputTokens,
        legacyCall.costUSD,
        legacyCall.cacheSavedUSD,
        1,
        0,
        0,
        legacyCall.date,
        legacyCall.cacheWriteTokens,
        1,
        0,
        1
      );
    } finally {
      db.close();
    }

    // Transparent lossless re-hydration across both compacted and legacy rows
    const all = storage.readSqliteLedgerAllSync(ledgerPath);
    assert.ok(all && all.calls, 'readSqliteLedgerAllSync must return hydrated ledger object');
    const hydrated = all.calls['compact-roundtrip-1'];
    assert.ok(hydrated);
    assert.equal(Object.hasOwn(hydrated, '_c'), false, 'hydrated object must not expose _c marker');
    assert.equal(hydrated.cascadeId, richCall.cascadeId);
    assert.equal(hydrated.responseId, richCall.responseId);
    assert.equal(hydrated.accountScopeKey, richCall.accountScopeKey);
    assert.equal(hydrated.accountAttributionConfidence, richCall.accountAttributionConfidence);
    assert.equal(hydrated.modelExactId, richCall.modelExactId);
    assert.equal(hydrated.timestamp, richCall.timestamp);
    assert.equal(hydrated.stepIndex, richCall.stepIndex);
    assert.equal(hydrated.status, richCall.status);
    assert.equal(hydrated.cacheWriteTokens, richCall.cacheWriteTokens);
    assert.equal(hydrated.cacheSavedUSD, richCall.cacheSavedUSD);
    assert.equal(hydrated.isPriced, true);
    assert.equal(hydrated.allowStoredCost, true);
    assert.equal(hydrated.customExtraTag, 'preserve-me');
    assert.deepEqual(hydrated.aliasCascadeIds, richCall.aliasCascadeIds);

    const legacyHydrated = all.calls['legacy-full-1'];
    assert.ok(legacyHydrated);
    assert.equal(legacyHydrated.cascadeId, richCall.cascadeId);
    assert.equal(legacyHydrated.responseId, 'resp-legacy-1');
    assert.equal(legacyHydrated.customExtraTag, 'preserve-me');

    const looked = storage.lookupSqliteLedgerCallsSync(ledgerPath, {
      keys: ['compact-roundtrip-1', 'legacy-full-1']
    });
    assert.equal(looked.ok, true);
    assert.equal(looked.calls['compact-roundtrip-1'].accountScopeKey, richCall.accountScopeKey);
    assert.equal(looked.calls['legacy-full-1'].stepIndex, 13);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HeatmapInPlacePatch: renderProfileHeatmapInto patches mutated day buttons in-place without DOM rebuild and defers scrollWidth to rAF', () => {
  const fullSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/heatmap.js'), 'utf8');
  const colorsSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/colors.js'), 'utf8');
  const restoreFn = colorsSrc.slice(
    colorsSrc.indexOf('function restoreAppearancePreferences('),
    colorsSrc.indexOf('function clampNum(')
  );
  const rafQueue = [];
  let scrollWidthReads = 0;

  function mkEl(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const styleMap = new Map();
    let _text = '';
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      isConnected: true,
      children: [],
      parentElement: null,
      hidden: false,
      disabled: false,
      title: '',
      value: '',
      type: '',
      scrollLeft: 0,
      clientWidth: 640,
      get scrollWidth() {
        scrollWidthReads += 1;
        return 1280;
      },
      style: new Proxy(
        {},
        {
          set(t, k, v) {
            t[k] = String(v);
            styleMap.set(k, String(v));
            return true;
          },
          get(t, k) {
            if (k === 'setProperty')
              return (p, v) => {
                t[p] = String(v);
                styleMap.set(p, String(v));
              };
            if (k === 'removeProperty')
              return (p) => {
                delete t[p];
                styleMap.delete(p);
              };
            if (k === 'getPropertyValue') return (p) => styleMap.get(p) || t[p] || '';
            return t[k] || '';
          }
        }
      ),
      get id() {
        return attrs.get('id') || '';
      },
      set id(v) {
        attrs.set('id', String(v || ''));
      },
      get className() {
        return attrs.get('class') || '';
      },
      set className(v) {
        attrs.set('class', String(v || ''));
      },
      get textContent() {
        if (el.children.length > 0) return el.children.map((c) => c.textContent).join('');
        return _text;
      },
      set textContent(v) {
        el.children = [];
        _text = String(v ?? '');
      },
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      getBoundingClientRect() {
        return { width: 720, height: 140, top: 0, left: 0, right: 720, bottom: 140 };
      },
      contains(target) {
        if (!target) return false;
        if (target === el) return true;
        return el.children.some((c) => c === target || (c.contains && c.contains(target)));
      },
      appendChild(ch) {
        if (!ch) return ch;
        if (ch._isFrag) {
          const moved = ch.children.slice();
          ch.children = [];
          for (const c of moved) el.appendChild(c);
          return ch;
        }
        ch.parentElement = el;
        el.children.push(ch);
        return ch;
      },
      replaceChildren(...nodes) {
        el.children = [];
        for (const n of nodes) el.appendChild(n);
      },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        return true;
      },
      matches(sel) {
        return String(sel)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .some((part) => {
            const segs = part.split(/\s+/).filter(Boolean);
            const leaf = segs[segs.length - 1];
            const attrRe = /\[([^\]=*^]+)(?:="([^"]*)")?\]/g;
            let m;
            let matchedAny = false;
            while ((m = attrRe.exec(leaf)) !== null) {
              matchedAny = true;
              const actual = el.getAttribute(m[1]);
              if (actual === null) return false;
              if (m[2] !== undefined && actual !== m[2]) return false;
            }
            const classMatches = [...leaf.matchAll(/\.([\w-]+)/g)];
            for (const cm of classMatches) {
              matchedAny = true;
              if (!el.className.split(/\s+/).includes(cm[1])) return false;
            }
            return matchedAny;
          });
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (ch.matches && ch.matches(sel)) res.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return res;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      }
    };
    return el;
  }

  const head = mkEl('head');
  const body = mkEl('body');
  const docEl = mkEl('html');
  docEl.appendChild(head);
  docEl.appendChild(body);
  const doc = {
    documentElement: docEl,
    head,
    body,
    createElement: (tag) => mkEl(tag),
    createElementNS: (_ns, tag) => mkEl(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || ''), children: [] }),
    createDocumentFragment: () => {
      const f = mkEl('fragment');
      f._isFrag = true;
      return f;
    },
    getElementById: (id) => docEl.querySelector(`[id="${id}"]`)
  };
  const win = {
    document: doc,
    requestAnimationFrame(cb) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    __AGContextMeterSettings: { uiPreferences: {} }
  };
  const sb = {
    computeTimelineWindow() {},
    syncTokenHistoryFromHost() {},
    window: win,
    document: doc,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    globalThis: { __AGContextMeterCore: core },
    console,
    Math,
    Date,
    Map,
    Set,
    Number,
    String,
    Array,
    Object,
    Boolean,
    RegExp,
    JSON,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }
  };
  vm.createContext(sb);
  vm.runInContext(fullSrc + '\nconst customColorsUserEditSeq = 0;\n' + restoreFn, sb);

  const mount = doc.createElement('div');
  doc.body.appendChild(mount);
  const dates = { firstUseDate: '2026-12-01', todayStr: '2026-12-10' };
  const dailyMap1 = {
    '2026-12-01': { total: 100000, input: 80000, output: 20000, costUSD: 0.1 },
    '2026-12-05': { total: 500000, input: 400000, output: 100000, costUSD: 0.5 },
    '2026-12-10': { total: 200000, input: 160000, output: 40000, costUSD: 0.2 }
  };
  const ctrl = win.renderProfileHeatmapInto(
    mount,
    { ...dates, dailyMap: dailyMap1 },
    { ...dates, lang: 'en' }
  );

  const stageBefore = mount.querySelector('[data-om-v-classic-scroll]');
  assert.ok(stageBefore, 'classic heatmap stage must render');
  assert.equal(
    stageBefore.getAttribute('data-om-scroll-pending'),
    'true',
    'initial scrollWidth read must be deferred via data-om-scroll-pending'
  );
  assert.equal(scrollWidthReads, 0, 'scrollWidth must not be read synchronously before rAF');
  while (rafQueue.length > 0) rafQueue.shift()();
  assert.ok(scrollWidthReads >= 1, 'rAF callback must read scrollWidth once deferred');
  assert.equal(stageBefore.hasAttribute('data-om-scroll-pending'), false);

  const beforeCells = new Map();
  for (const btn of mount.querySelectorAll('[data-om-hm-cell]')) {
    beforeCells.set(btn.getAttribute('data-date'), btn);
  }
  assert.ok(beforeCells.size >= 364, `expected >= 364 day buttons, got ${beforeCells.size}`);

  // Mutate 2 days without changing date window -> must patch in-place
  const dailyMap2 = {
    ...dailyMap1,
    '2026-12-05': { total: 4500000, input: 3500000, output: 1000000, costUSD: 4.5 },
    '2026-12-10': { total: 1200000, input: 900000, output: 300000, costUSD: 1.2 }
  };
  ctrl.update({ ...dates, dailyMap: dailyMap2 });

  const wrapEl = mount.querySelector('.om-hm-wrap');
  assert.equal(wrapEl.getAttribute('data-om-hm-inplace-patches'), '1');
  assert.equal(
    mount.querySelector('[data-om-v-classic-scroll]'),
    stageBefore,
    'in-place update must reuse the exact same stage element'
  );
  const afterCells = mount.querySelectorAll('[data-om-hm-cell]');
  assert.equal(afterCells.length, beforeCells.size);
  for (const btn of afterCells) {
    const dk = btn.getAttribute('data-date');
    assert.equal(
      btn,
      beforeCells.get(dk),
      `day cell ${dk} must keep the exact same DOM button reference`
    );
  }
  assert.equal(beforeCells.get('2026-12-05').getAttribute('data-tokens'), '4500000');
  assert.equal(beforeCells.get('2026-12-10').getAttribute('data-tokens'), '1200000');
  assert.match(beforeCells.get('2026-12-05').title, /4\.5M Tokens/);
  const sumBar = mount.querySelector('[data-om-hm-summary]');
  assert.equal(sumBar.getAttribute('data-summary-tokens'), String(100000 + 4500000 + 1200000));

  // Select a date and update again -> must STILL patch in-place (zero DOM rebuild) and refresh day detail card!
  const cell05 = beforeCells.get('2026-12-05');
  const gridEl = mount.querySelector('[data-om-hm-grid]');
  gridEl.dispatchEvent({ type: 'click', target: cell05 });
  assert.equal(cell05.getAttribute('data-selected'), 'true');
  const detailBefore = mount.querySelector('[data-om-hm-day-detail]');
  assert.ok(detailBefore, 'selecting a day must render detail card');
  assert.match(detailBefore.textContent, /4\.5M/);

  const dailyMap3 = {
    ...dailyMap2,
    '2026-12-05': { total: 6800000, input: 5200000, output: 1600000, costUSD: 6.8 }
  };
  ctrl.update({ ...dates, dailyMap: dailyMap3 });
  assert.equal(wrapEl.getAttribute('data-om-hm-inplace-patches'), '2');
  assert.equal(
    mount.querySelector('[data-om-v-classic-scroll]'),
    stageBefore,
    'update while a date is selected must still reuse stageEl in-place'
  );
  assert.equal(
    mount
      .querySelectorAll('[data-om-hm-cell]')
      .find((b) => b.getAttribute('data-date') === '2026-12-05'),
    cell05,
    'selected date cell must retain exact DOM button reference across update'
  );
  assert.equal(cell05.getAttribute('data-tokens'), '6800000');
  const detailAfter = mount.querySelector('[data-om-hm-day-detail]');
  assert.ok(
    detailAfter && /6\.8M/.test(detailAfter.textContent),
    'selected day detail card must refresh in-place with latest tokens'
  );

  if (typeof ctrl.destroy === 'function') ctrl.destroy();
  else if (typeof ctrl.dispose === 'function') ctrl.dispose();
});

test('IdeBridgeAndPushIpc: ide-bridge coalesce, O(C) checkpoint merge, pluginToggleGate push IPC, single .ag-ci-btn, .ag-sw-icon tokens, and auto-switch push IPC', () => {
  const ideBridgeSrc = fs.readFileSync(path.join(ROOT, 'lib/ide-bridge.js'), 'utf8');
  assert.match(
    ideBridgeSrc,
    /syncDaily\(dailyPayload,\s*buildBridgeStorageOptions\(\{\s*coalesce:\s*true\s*\}\)\)/
  );
  assert.match(ideBridgeSrc, /syncDaily\(dailyPayload,\s*\{\s*coalesce:\s*true\s*\}\)/);

  const collectorSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-collector.js'), 'utf8');
  const mergeIdx = collectorSrc.indexOf('const mergeCheckpointsWithQuotaPref =');
  assert.ok(mergeIdx > 0);
  const mergeSnippet = collectorSrc.slice(mergeIdx, mergeIdx + 900);
  assert.match(
    mergeSnippet,
    /let pIdx = 0;/,
    'mergeCheckpointsWithQuotaPref must use O(C) two-pointer scan'
  );
  assert.equal(
    /\.some\(/.test(mergeSnippet),
    false,
    'mergeCheckpointsWithQuotaPref must not use O(C^2) nested .some() scan'
  );

  const meterMainSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-main.js'), 'utf8');
  assert.match(meterMainSrc, /broadcastPluginToggleStateToOpenWindows/);
  assert.match(meterMainSrc, /context-meter:plugin-toggle-changed/);
  assert.match(meterMainSrc, /context-meter:auto-switch-notice/);
  assert.match(meterMainSrc, /event\.sender\.send\(['"]context-meter:auto-switch-notice['"]/);

  // Runtime push IPC check on exported broadcastPluginToggleStateToOpenWindows
  const meterMainMod = require('../lib/meter-main');
  const pushedEvents = [];
  const mockWc = {
    isDestroyed: () => false,
    getURL: () => 'http://127.0.0.1:41234/',
    send: (ch, payload) => pushedEvents.push({ ch, payload })
  };
  const pushedCount = meterMainMod.broadcastPluginToggleStateToOpenWindows(
    { enabled: false, reason: 'test_toggle' },
    [mockWc]
  );
  assert.equal(pushedCount, 1);
  assert.equal(pushedEvents.length, 1);
  assert.equal(pushedEvents[0].ch, 'context-meter:plugin-toggle-changed');
  assert.equal(pushedEvents[0].payload.enabled, false);

  const installerSrc = fs.readFileSync(path.join(ROOT, 'lib/modular-installer.js'), 'utf8');
  assert.match(installerSrc, /onPluginStateChange\s*:/);
  assert.match(installerSrc, /onAutoSwitchNotice\s*:/);
  assert.match(installerSrc, /context-meter:plugin-toggle-changed/);
  assert.match(installerSrc, /context-meter:auto-switch-notice/);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  assert.match(mainSrc, /onAutoSwitchNotice\(/);
  assert.match(mainSrc, /intervalMs:\s*hasPushPluginState\s*\?\s*300000\s*:\s*60000/);
  assert.match(mainSrc, /\.ag-sw-icon\{[^}]*var\(--ag-host-accent-fg/);
  assert.match(mainSrc, /var\(--ag-viz-status-danger/);
  assert.match(mainSrc, /var\(--ag-viz-status-warn/);
  assert.match(mainSrc, /var\(--ag-viz-status-ok/);

  const insightsSrc = fs.readFileSync(
    path.join(ROOT, 'src/renderer/insights-and-views.js'),
    'utf8'
  );
  const ciBtnDefs = insightsSrc.match(/\.ag-ci-btn\s*\{/g) || [];
  assert.equal(
    ciBtnDefs.length,
    1,
    `insights-and-views.js must define .ag-ci-btn { exactly once, found ${ciBtnDefs.length}`
  );
});

test('ColdArchiveSelfHeal: cold archive avoids creating empty poison DB, self-heals legacy empty unstamped cold DB, and preserves fail-closed on real corruption/mismatch', () => {
  const { DatabaseSync } = require('node:sqlite');
  const storage = require('../lib/meter-storage');
  const collector = require('../lib/meter-collector');
  const tmpDir = makeTmpDir('ag-perf-r4-1-');
  try {
    const ledgerPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    const hotPath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const coldPath = storage.getPricingLedgerColdArchivePath(ledgerPath);
    const nowMs = Date.now();
    const todayStr = new Date(nowMs).toISOString().slice(0, 10);

    const wRes = collector.recordModelCalls([
      {
        callId: 'r4-recent-1',
        responseId: 'resp-r4-recent-1',
        cascadeId: '11111111-1111-1111-1111-111111111111',
        stepIndex: 1,
        source: 'desktop',
        accountScopeKey: 'acct_1111222233334444',
        date: todayStr,
        timestamp: nowMs - 1000,
        model: 'claude-sonnet-4-6',
        modelExactId: 'claude-sonnet-4-6',
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 300,
        costUsd: 0.012,
        status: 'final'
      }
    ], { agDir: tmpDir, useSqlite: true, useWorker: false });
    assert.equal(wRes.ok, true);
    assert.equal(fs.existsSync(hotPath), true);

    // 1. No calls older than 90d -> must NOT create empty cold-archive.sqlite on disk
    const noOpArch = collector.archiveColdPricingLedger(tmpDir, { retentionDays: 90, nowMs });
    assert.equal(noOpArch.ok, true);
    assert.equal(noOpArch.archivedCount, 0);
    assert.equal(fs.existsSync(coldPath), false, 'no-op archive must not create an empty cold-archive.sqlite file');

    // 2. Simulate the legacy bug: an existing 0-row cold-archive.sqlite missing schema_version
    const poisonDb = new DatabaseSync(coldPath);
    try {
      storage.ensureSqliteLedgerMigratedSync(ledgerPath);
      // Copy exact schema by initializing coldDb via archive schema helper semantics (manual minimal tables)
      poisonDb.exec(`
        CREATE TABLE IF NOT EXISTS calls (
          call_key TEXT PRIMARY KEY,
          response_id TEXT,
          cascade_id_lower TEXT,
          step_index INTEGER,
          source TEXT,
          account_scope_key TEXT,
          date TEXT,
          timestamp INTEGER,
          model_exact_id TEXT,
          payload TEXT,
          input_tokens INTEGER,
          cache_read_tokens INTEGER,
          output_tokens INTEGER,
          cost_usd REAL,
          cache_saved_usd REAL,
          allow_stored_cost INTEGER,
          is_in_flight INTEGER,
          fast_eligible INTEGER,
          pricing_date TEXT,
          cache_write_tokens INTEGER,
          is_priced INTEGER,
          is_unattributed INTEGER,
          has_speed_metrics INTEGER
        );
        CREATE TABLE IF NOT EXISTS ledger_meta (key TEXT PRIMARY KEY, value TEXT);
      `);
      const mStmt = poisonDb.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
      mStmt.run('rollup_ready', '1');
      mStmt.run('v2_dedup_applied', '1');
      mStmt.run('calls_wave1_cols_ready', '1');
      mStmt.run('rollup_cost_breakdown_ready', '1');
    } finally {
      poisonDb.close();
    }

    // 2a. Read paths must treat legacy empty unstamped cold DB as clean empty (0 errors, twoTierReady=true)
    let readErr = null;
    const coldAll = storage.readSqliteColdArchiveAllSync(ledgerPath, { onError: (e) => { readErr = e; } });
    assert.equal(readErr, null);
    assert.deepEqual(coldAll?.calls, {});

    let winCount = 0;
    const winRes = storage.forEachSqliteLedgerCallsInWindowSync(ledgerPath, {
      startMs: nowMs - 86400000,
      endMs: nowMs + 60000,
      includeColdArchive: true,
      requireHot: true
    }, () => { winCount += 1; });
    assert.equal(winRes.ok, true);
    assert.equal(winRes.coldArchiveFailed, false);
    assert.equal(winRes.coldError, null);
    assert.equal(winCount, 1);

    const twoTier = storage.querySqliteAccountUsageTwoTierDataSync(ledgerPath, {
      probeOnly: true,
      includeColdArchive: true
    });
    assert.equal(twoTier.ok, true);
    assert.equal(twoTier.coldArchiveFailed, false);
    assert.equal(twoTier.coldTwoTierReady, true);
    assert.equal(twoTier.twoTierReady, true);

    // 2b. Running archiveColdPricingLedger self-heals schema_version='2' on disk
    const healArch = collector.archiveColdPricingLedger(tmpDir, { retentionDays: 90, nowMs });
    assert.equal(healArch.ok, true);
    assert.equal(healArch.healedEmptyColdArchive, true);
    const verifyColdDb = new DatabaseSync(coldPath, { readOnly: true });
    try {
      const sv = verifyColdDb.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get();
      assert.equal(sv?.value, '2');
    } finally {
      verifyColdDb.close();
    }

    // 3. Fail-closed boundary: explicit incompatible schema_version='99' MUST still fail
    const badVerDb = new DatabaseSync(coldPath);
    try {
      badVerDb.prepare("INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('schema_version', '99')").run();
    } finally {
      badVerDb.close();
    }
    const badVerWin = storage.forEachSqliteLedgerCallsInWindowSync(ledgerPath, {
      startMs: nowMs - 86400000,
      endMs: nowMs + 60000,
      includeColdArchive: true,
      requireHot: true
    }, () => {});
    assert.equal(badVerWin.coldArchiveFailed, true);
    assert.equal(badVerWin.coldError, 'sqlite_schema_version_mismatch');

    // 4. Fail-closed boundary: non-empty cold DB missing schema_version MUST still fail
    const nonEmptyMissingDb = new DatabaseSync(coldPath);
    try {
      nonEmptyMissingDb.prepare("DELETE FROM ledger_meta WHERE key = 'schema_version'").run();
      nonEmptyMissingDb.prepare("INSERT OR REPLACE INTO calls (call_key, payload) VALUES ('old-1', '{\"callId\":\"old-1\"}')").run();
    } finally {
      nonEmptyMissingDb.close();
    }
    const nonEmptyWin = storage.forEachSqliteLedgerCallsInWindowSync(ledgerPath, {
      startMs: nowMs - 86400000,
      endMs: nowMs + 60000,
      includeColdArchive: true,
      requireHot: true
    }, () => {});
    assert.equal(nonEmptyWin.coldArchiveFailed, true);
    assert.equal(nonEmptyWin.coldError, 'sqlite_schema_version_mismatch');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('PricingSigStability: unloaded placeholder pricingSig (0::0:0) never clobbers real catalog signature or triggers full-table rebuild ping-pong', () => {
  const { DatabaseSync } = require('node:sqlite');
  const storage = require('../lib/meter-storage');
  const collector = require('../lib/meter-collector');
  const tmpDir = makeTmpDir('ag-perf-r4-2-');
  try {
    const ledgerPath = path.join(tmpDir, 'pricing_ledger_v1.json');
    const hotPath = storage.getPricingLedgerSqlitePath(ledgerPath);
    const nowMs = Date.now();
    const todayStr = new Date(nowMs).toISOString().slice(0, 10);

    const wRes = collector.recordModelCalls([
      {
        callId: 'r4-sig-1',
        responseId: 'resp-r4-sig-1',
        cascadeId: '22222222-2222-2222-2222-222222222222',
        stepIndex: 1,
        source: 'desktop',
        accountScopeKey: 'acct_5555666677778888',
        date: todayStr,
        timestamp: nowMs - 2000,
        model: 'claude-sonnet-4-6',
        modelExactId: 'claude-sonnet-4-6',
        inputTokens: 1000,
        cacheReadTokens: 4000,
        outputTokens: 200,
        costUsd: 0.015,
        status: 'final'
      }
    ], { agDir: tmpDir, useSqlite: true, useWorker: false });
    assert.equal(wRes.ok, true);

    const realSig = '2:2026-12-28T07:34:15.179Z:479:0';
    const nextRealSig = '2:2026-12-29T00:00:00.000Z:480:0';
    const db = new DatabaseSync(hotPath);
    try {
      const m = db.prepare('INSERT OR REPLACE INTO ledger_meta (key, value) VALUES (?, ?)');
      m.run('rollup_pricing_sig', realSig);
      m.run('calls_cache_saved_pricing_sig', realSig);
      m.run('rollup_cost_breakdown_ready', '1');
      m.run('calls_cache_saved_backfilled', '1');
    } finally {
      db.close();
    }

    // 1. Querying with placeholder '0::0:0' must still trust persisted real-catalog rollup (twoTierReady=true)
    const placeholderProbe = storage.querySqliteAccountUsageTwoTierDataSync(ledgerPath, {
      probeOnly: true,
      includeColdArchive: true,
      pricingSig: '0::0:0'
    });
    assert.equal(placeholderProbe.ok, true);
    assert.equal(placeholderProbe.pricingSigMatch, true);
    assert.equal(placeholderProbe.callsCacheSavedReady, true);
    assert.equal(placeholderProbe.twoTierReady, true);

    // 2. Writing another call while current thread has placeholder '0::0:0' must NOT clobber persisted realSig
    const wRes2 = collector.recordModelCalls([
      {
        callId: 'r4-sig-2',
        responseId: 'resp-r4-sig-2',
        cascadeId: '22222222-2222-2222-2222-222222222222',
        stepIndex: 2,
        source: 'desktop',
        accountScopeKey: 'acct_5555666677778888',
        date: todayStr,
        timestamp: nowMs - 500,
        model: 'claude-sonnet-4-6',
        modelExactId: 'claude-sonnet-4-6',
        inputTokens: 500,
        cacheReadTokens: 1000,
        outputTokens: 100,
        costUsd: 0.008,
        status: 'final'
      }
    ], { agDir: tmpDir, useSqlite: true, useWorker: false });
    assert.equal(wRes2.ok, true);

    const dbCheck = new DatabaseSync(hotPath, { readOnly: true });
    try {
      const rSig = dbCheck.prepare("SELECT value FROM ledger_meta WHERE key = 'rollup_pricing_sig'").get()?.value;
      const cSig = dbCheck.prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_pricing_sig'").get()?.value;
      assert.equal(rSig, realSig, 'placeholder 0::0:0 must not overwrite persisted real rollup_pricing_sig');
      assert.equal(cSig, realSig, 'placeholder 0::0:0 must not overwrite persisted real calls_cache_saved_pricing_sig');
    } finally {
      dbCheck.close();
    }

    // 3. Real catalog version upgrade MUST still trigger pricingSigMatch=false
    const upgradeProbe = storage.querySqliteAccountUsageTwoTierDataSync(ledgerPath, {
      probeOnly: true,
      includeColdArchive: true,
      pricingSig: nextRealSig
    });
    assert.equal(upgradeProbe.pricingSigMatch, false);
    assert.equal(upgradeProbe.twoTierReady, false);

    // 4. Worker entry points in meter-collector.js must call ensurePersistedPricingCatalogLoadedForStorage
    const collectorSrc = fs.readFileSync(path.join(ROOT, 'lib/meter-collector.js'), 'utf8');
    assert.match(collectorSrc, /function ensurePersistedPricingCatalogLoadedForStorage\(/);
    assert.match(collectorSrc, /cmd === 'recordModelCalls'[\s\S]{0,160}ensurePersistedPricingCatalogLoadedForStorage/);
    assert.match(collectorSrc, /function runScheduledMaintenanceTaskSync[\s\S]{0,160}ensurePersistedPricingCatalogLoadedForStorage/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ImeCompositionLatency: IME composition coalesces to rAF, extends global typing guard, short-circuits drafts, and bodyDomBus filters pure editor edits', () => {
  // 1. Source-level contract checks on IME & typing paths
  const fxSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/typing-prediction-fx.js'), 'utf8');
  assert.match(
    fxSrc,
    /const onCompositionUpdate = \(\) => \{\s*isComposing = true;[\s\S]{0,120}scheduleCaretSync\(/,
    'onCompositionUpdate must coalesce caret sync via rAF instead of synchronous measureAndSyncCaret'
  );
  assert.match(
    fxSrc,
    /const onCompositionEnd = \(\) => \{[\s\S]{0,220}scheduleCaretSync\(/,
    'onCompositionEnd must coalesce frame sync via rAF instead of synchronous syncEditorFrameState'
  );

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/main.js'), 'utf8');
  assert.match(mainSrc, /__AG_METER_IME_COMPOSING__/);
  assert.match(mainSrc, /document\.addEventListener\('compositionupdate', onGlobalTypingActivity/);

  const wstSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/work-steps-translator.js'), 'utf8');
  assert.match(wstSrc, /__AG_METER_IME_COMPOSING__/);

  const draftsSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/composer-drafts.js'), 'utf8');
  const onInputIdx = draftsSrc.indexOf('function onInput(ev)');
  const onInputSlice = draftsSrc.slice(onInputIdx, onInputIdx + 420);
  assert.ok(
    onInputSlice.indexOf('if (isComposing || ev?.isComposing) return;') < onInputSlice.indexOf('syncScope({ editorEl })'),
    'composer-drafts onInput must exit on isComposing before calling syncScope'
  );

  // 2. Runtime verification of bodyDomBus pure-editor-edit filter in sidebar-recent.js
  const srMod = require('../src/renderer/sidebar-recent');
  const moInstances = [];
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.observed = []; moInstances.push(this); }
    observe(target, opts) { this.observed.push({ target, opts }); }
    disconnect() { this.disconnected = true; }
  }
  const fakeEditor = {
    nodeType: 1,
    tagName: 'DIV',
    isContentEditable: true,
    getAttribute: (k) => (k === 'contenteditable' ? 'true' : null),
    closest: (sel) => (sel === '[contenteditable="true"]' ? fakeEditor : null)
  };
  const fakeBody = {
    nodeType: 1,
    tagName: 'BODY',
    isContentEditable: false,
    getAttribute: () => null,
    closest: () => null
  };
  const fakeDoc = {
    hidden: false,
    body: fakeBody,
    documentElement: fakeBody,
    addEventListener() {},
    querySelector: () => null
  };
  const fakeWin = { MutationObserver: FakeMutationObserver };
  const bus = srMod.ensureSharedDomBus(fakeDoc, fakeWin);
  assert.ok(bus && bus.bodyDomBus);

  const received = [];
  const unsub = bus.bodyDomBus.subscribe((muts) => received.push(muts));
  const bodyMo = moInstances[moInstances.length - 1];

  // 2a. Pure text/span edit inside contenteditable -> MUST be filtered (0 wakeups)
  bodyMo.cb([
    {
      type: 'childList',
      target: fakeEditor,
      addedNodes: [{ nodeType: 3, nodeValue: '你好' }, { nodeType: 1, tagName: 'SPAN', getAttribute: () => null, childElementCount: 0 }],
      removedNodes: [{ nodeType: 3, nodeValue: 'ni' }]
    }
  ]);
  assert.equal(received.length, 0, 'pure text/inline edits inside contenteditable must not wake bodyDomBus subscribers');

  // 2b. Pasting an image or attachment chip inside contenteditable -> MUST pass through
  bodyMo.cb([
    {
      type: 'childList',
      target: fakeEditor,
      addedNodes: [{ nodeType: 1, tagName: 'IMG', getAttribute: () => null, childElementCount: 0 }],
      removedNodes: []
    }
  ]);
  assert.equal(received.length, 1, 'non-inline nodes like <img> inside editor must still notify bodyDomBus');

  // 2c. Mutation outside editor -> MUST pass through
  bodyMo.cb([
    {
      type: 'childList',
      target: fakeBody,
      addedNodes: [{ nodeType: 1, tagName: 'DIV', getAttribute: () => null, childElementCount: 0 }],
      removedNodes: []
    }
  ]);
  assert.equal(received.length, 2, 'mutations outside contenteditable must still notify bodyDomBus');
  unsub();
});
