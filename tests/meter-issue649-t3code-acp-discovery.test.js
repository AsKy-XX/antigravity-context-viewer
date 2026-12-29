'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const collector = require('../lib/meter-collector');
const cliMonitor = require('../lib/meter-cli-monitor');
const storageStats = require('../lib/meter-session-storage-stats');
const searchIndex = require('../lib/meter-session-search-index');
const sessionExport = require('../lib/meter-session-export');

function createTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {}
  });
  return dir;
}

function writeTranscriptLines(baseDir, cascadeId, lines) {
  const logDir = path.join(baseDir, 'brain', cascadeId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const filePath = path.join(logDir, 'transcript.jsonl');
  fs.writeFileSync(filePath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  return filePath;
}

function createWalSummariesDb(dbPath, rows = []) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        workspace_uris TEXT,
        project_id TEXT,
        step_count INTEGER,
        status TEXT,
        killed INTEGER,
        last_user_input_time TEXT,
        last_modified_time TEXT
      );
    `);
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO conversation_summaries (
        conversation_id, title, preview, workspace_uris, project_id,
        step_count, status, killed, last_user_input_time, last_modified_time
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const r of rows) {
      stmt.run(
        r.conversation_id,
        r.title || '',
        r.preview || '',
        r.workspace_uris || '',
        r.project_id || '',
        r.step_count || 1,
        r.status || 'IDLE',
        r.killed ? 1 : 0,
        r.last_user_input_time || '2026-12-29T08:00:00.000Z',
        r.last_modified_time || '2026-12-29T08:05:00.000Z'
      );
    }
  } finally {
    db.close();
  }
}

function createWalConversationDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA journal_mode=WAL;');
    db.exec('CREATE TABLE IF NOT EXISTS gen_metadata (data BLOB);');
    db.exec('CREATE TABLE IF NOT EXISTS trajectory_metadata_blob (data BLOB);');
    db.prepare('INSERT INTO gen_metadata (data) VALUES (?)').run(Buffer.from('empty-meta', 'utf8'));
  } finally {
    db.close();
  }
}

function listAllFilesRecursive(rootDir) {
  const out = [];
  if (!fs.existsSync(rootDir)) return out;
  const walk = (cur, relBase) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else {
        out.push(rel);
      }
    }
  };
  walk(rootDir, '');
  return out.sort();
}

test('Issue #649(a): discoverT3CodeAcpDirs discovers multiple account-hash antigravity-acp dirs, skips usage-home & invalid entries, and honors opt-out gates', (t) => {
  collector.resetTokenHistoryMemoryCacheForTest();
  const root = createTempDir(t, 'acv-i649-discover-');
  const userdataDir = path.join(root, '.t3', 'userdata');
  const providersRoot = path.join(userdataDir, 'providers', 'antigravity');

  const acctA = path.join(providersRoot, 'acct-hash-aaaa1111', 'antigravity-acp');
  const acctB = path.join(providersRoot, 'acct_hash.bbbb2222', 'antigravity-acp');
  const acctNoBrain = path.join(providersRoot, 'acct-no-brain', 'antigravity-acp');
  const siblingUsageHome = path.join(
    providersRoot,
    'acct-hash-aaaa1111',
    'usage-home',
    '.gemini',
    'antigravity-cli',
    'brain'
  );
  const topUsageHome = path.join(providersRoot, 'usage-home', 'antigravity-acp', 'brain');
  const invalidName = path.join(providersRoot, 'invalid hash name!', 'antigravity-acp', 'brain');

  fs.mkdirSync(path.join(acctA, 'brain'), { recursive: true });
  fs.mkdirSync(path.join(acctB, 'brain'), { recursive: true });
  fs.mkdirSync(acctNoBrain, { recursive: true });
  fs.mkdirSync(siblingUsageHome, { recursive: true });
  fs.mkdirSync(topUsageHome, { recursive: true });
  fs.mkdirSync(invalidName, { recursive: true });

  const discovered = collector.discoverT3CodeAcpDirs({ t3UserdataDir: userdataDir });
  assert.deepEqual(discovered, [path.resolve(acctA), path.resolve(acctB)]);

  const disabledOpt = collector.discoverT3CodeAcpDirs({
    t3UserdataDir: userdataDir,
    includeT3Code: false
  });
  assert.deepEqual(disabledOpt, []);

  const disabledEnvOne = collector.discoverT3CodeAcpDirs({
    t3UserdataDir: userdataDir,
    env: { AG_DISABLE_T3_SCAN: '1' }
  });
  assert.deepEqual(disabledEnvOne, []);

  const disabledEnvTrue = collector.discoverT3CodeAcpDirs({
    t3UserdataDir: userdataDir,
    env: { AG_DISABLE_T3_SCAN: 'true' }
  });
  assert.deepEqual(disabledEnvTrue, []);

  const viaHomeDir = collector.discoverT3CodeAcpDirs({
    homeDir: root,
    env: {}
  });
  assert.deepEqual(viaHomeDir, [path.resolve(acctA), path.resolve(acctB)]);

  const viaEnvUserdata = collector.discoverT3CodeAcpDirs({
    agDir: path.join(root, 'fake-ag'),
    env: { AG_T3_USERDATA_DIR: userdataDir }
  });
  assert.deepEqual(viaEnvUserdata, [path.resolve(acctA), path.resolve(acctB)]);

  const extraA = path.join(root, 'extra-cli-1');
  const extraB = path.join(root, 'extra-cli-2');
  const parsedExtra = collector.parseEnvExtraCliDirs({
    env: { AG_EXTRA_CLI_DIRS: `${extraA}${path.delimiter}${extraB}${path.delimiter}${extraA}` }
  });
  assert.deepEqual(parsedExtra, [path.resolve(extraA), path.resolve(extraB)]);

  const scopeWithT3 = collector.getEffectiveScanScopeKey({
    agDir: path.join(root, 'ag'),
    agCliDir: path.join(root, 'cli'),
    t3UserdataDir: userdataDir
  });
  const scopeWithoutT3 = collector.getEffectiveScanScopeKey({
    agDir: path.join(root, 'ag'),
    agCliDir: path.join(root, 'cli'),
    t3UserdataDir: userdataDir,
    includeT3Code: false
  });
  assert.notEqual(scopeWithT3, scopeWithoutT3);
});

test('Issue #649(b): collectTokenHistoryAsync aggregates desktop + primary CLI + 2 T3 Code antigravity-acp accounts including PLANNER_RESPONSE and CHECKPOINT steps and invalidates cache on T3 growth', async (t) => {
  collector.resetTokenHistoryMemoryCacheForTest();
  t.after(() => {
    collector.resetTokenHistoryMemoryCacheForTest();
    collector.resetHistoryWorkerForTest();
  });

  const root = createTempDir(t, 'acv-i649-e2e-');
  const agDir = path.join(root, 'ag');
  const agCliDir = path.join(root, 'cli');
  const userdataDir = path.join(root, '.t3', 'userdata');
  const t3Acct1 = path.join(
    userdataDir,
    'providers',
    'antigravity',
    '7be9b928ae8cba28',
    'antigravity-acp'
  );
  const t3Acct2 = path.join(
    userdataDir,
    'providers',
    'antigravity',
    '91cf0211de44ff01',
    'antigravity-acp'
  );
  const t3UsageProbe = path.join(
    userdataDir,
    'providers',
    'antigravity',
    '7be9b928ae8cba28',
    'usage-home',
    '.gemini',
    'antigravity-cli'
  );
  const extraEnvCli = path.join(root, 'extra-env-cli');

  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(agCliDir, { recursive: true });
  fs.mkdirSync(t3Acct1, { recursive: true });
  fs.mkdirSync(t3Acct2, { recursive: true });
  fs.mkdirSync(t3UsageProbe, { recursive: true });
  fs.mkdirSync(extraEnvCli, { recursive: true });

  const now = new Date();
  const ts1 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
  const ts2 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 5, 0).toISOString();
  const ts3 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 10, 0).toISOString();
  const ts4 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 15, 0).toISOString();
  const ts5 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 20, 0).toISOString();

  const deskCid = '11111111-1111-4111-8111-111111111111';
  const cliCid = '22222222-2222-4222-8222-222222222222';
  const t3Cid1 = '33333333-3333-4333-8333-333333333333';
  const t3Cid2 = '44444444-4444-4444-8444-444444444444';
  const probeCid = '55555555-5555-4555-8555-555555555555';
  const envExtraCid = '66666666-6666-4666-8666-666666666666';

  writeTranscriptLines(agDir, deskCid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts1,
      step_index: 1,
      responseId: 'resp_desk_1',
      model: 'gemini-4-neon-high',
      input_tokens: 1000,
      cache_read_tokens: 500,
      output_tokens: 200
    }
  ]);

  writeTranscriptLines(agCliDir, cliCid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts2,
      step_index: 1,
      responseId: 'resp_cli_1',
      model: 'claude-sonnet-4-5',
      input_tokens: 400,
      cache_read_tokens: 100,
      output_tokens: 100
    }
  ]);

  const t3Transcript1 = writeTranscriptLines(t3Acct1, t3Cid1, [
    {
      type: 'USER_INPUT',
      created_at: ts3,
      step_index: 0,
      content: 'Implement T3 Code antigravity-acp discovery'
    },
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts3,
      step_index: 1,
      responseId: 'resp_t3_acct1_step1',
      model: 'gemini-4-neon-high',
      input_tokens: 2000,
      cache_read_tokens: 8000,
      output_tokens: 500
    },
    {
      type: 'CHECKPOINT',
      created_at: ts3,
      step_index: 2,
      input_tokens: 300,
      cache_read_tokens: 100,
      output_tokens: 50
    }
  ]);

  writeTranscriptLines(t3Acct2, t3Cid2, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts4,
      step_index: 1,
      responseId: 'resp_t3_acct2_step1',
      model: 'gemini-4-carbon-high',
      input_tokens: 1200,
      cache_read_tokens: 300,
      output_tokens: 400
    }
  ]);

  writeTranscriptLines(t3UsageProbe, probeCid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts4,
      step_index: 1,
      responseId: 'resp_usage_probe_ignored',
      model: 'gemini-4-neon-high',
      input_tokens: 99999,
      cache_read_tokens: 0,
      output_tokens: 1
    }
  ]);

  writeTranscriptLines(extraEnvCli, envExtraCid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: ts4,
      step_index: 1,
      responseId: 'resp_env_extra_1',
      model: 'gemini-4-neon-high',
      input_tokens: 250,
      cache_read_tokens: 50,
      output_tokens: 100
    }
  ]);

  const expectedInitialTotal =
    1000 +
    500 +
    200 +
    (400 + 100 + 100) +
    (2000 + 8000 + 500) +
    (300 + 100 + 50) +
    (1200 + 300 + 400);

  const optsBase = {
    agDir,
    agCliDir,
    t3UserdataDir: userdataDir,
    wslRoots: [],
    includeWsl: false,
    useWorker: false
  };

  const first = await collector.collectTokenHistoryAsync({ ...optsBase, force: true });
  assert.equal(first.summary.grandTotalTokens, expectedInitialTotal);
  assert.equal(first.sources.desktop.transcriptsCount, 1);
  assert.equal(first.sources.cli.transcriptsCount, 3);
  assert.equal(first.sources.t3Code.acpDirsCount, 2);

  const workerRun = await collector.collectTokenHistoryAsync({
    ...optsBase,
    useWorker: true,
    force: true
  });
  assert.equal(workerRun.summary.grandTotalTokens, expectedInitialTotal);
  assert.equal(workerRun.sources.cli.transcriptsCount, 3);

  const sigBeforeGrow = collector.computeTokenHistoryFastDiskSig(optsBase);
  const diskStateBefore = await collector.computeTokenHistoryDiskStateAsync(optsBase);
  assert.equal(diskStateBefore.transcriptSigs.has(t3Transcript1), true);

  fs.appendFileSync(
    t3Transcript1,
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: ts5,
      step_index: 3,
      responseId: 'resp_t3_acct1_step3',
      model: 'gemini-4-neon-high',
      input_tokens: 700,
      cache_read_tokens: 200,
      output_tokens: 100
    }) + '\n',
    'utf8'
  );

  const sigAfterGrow = collector.computeTokenHistoryFastDiskSig(optsBase);
  assert.notEqual(sigAfterGrow, sigBeforeGrow);

  collector.expireTokenHistoryTtlForTest();
  const afterGrow = await collector.collectTokenHistoryAsync({ ...optsBase, force: false });
  assert.equal(afterGrow.summary.grandTotalTokens, expectedInitialTotal + 1000);

  const prevExtraEnv = process.env.AG_EXTRA_CLI_DIRS;
  process.env.AG_EXTRA_CLI_DIRS = extraEnvCli;
  try {
    const withEnvExtra = await collector.collectTokenHistoryAsync({ ...optsBase, force: true });
    assert.equal(withEnvExtra.summary.grandTotalTokens, expectedInitialTotal + 1000 + 400);
  } finally {
    if (prevExtraEnv === undefined) delete process.env.AG_EXTRA_CLI_DIRS;
    else process.env.AG_EXTRA_CLI_DIRS = prevExtraEnv;
  }

  const timeline = await collector.collectSessionTimelineAsync(t3Cid1, {
    ...optsBase,
    useWorker: false
  });
  assert.equal(timeline.cascadeId, t3Cid1);
  assert.ok(timeline.totalCalls >= 2);

  const summary = await collector.getSessionSummary(t3Cid1, optsBase);
  assert.equal(summary.cascadeId, t3Cid1);
  assert.ok(summary.totalTokens >= 11500);

  const cliDirsResolved = cliMonitor.resolveCliAppDataDirs({
    agCliDir,
    t3UserdataDir: userdataDir
  });
  assert.ok(cliDirsResolved.cliDirs.includes(path.resolve(t3Acct1)));
  assert.ok(cliDirsResolved.cliDirs.includes(path.resolve(t3Acct2)));

  const cliScan = cliMonitor.scanCliSessions({
    agDir,
    agCliDir,
    t3UserdataDir: userdataDir
  });
  const cliSessionIds = cliScan.sessions.map((s) => s.sessionId);
  assert.ok(cliSessionIds.includes(t3Cid1));
  assert.ok(cliSessionIds.includes(t3Cid2));

  const cliDetail = cliMonitor.getSessionDetail({
    sessionId: t3Cid1,
    source: 'cli',
    agDir,
    agCliDir,
    t3UserdataDir: userdataDir
  });
  assert.equal(cliDetail.ok, true);
  assert.equal(cliDetail.sessionId, t3Cid1);

  const searchRootsSync = searchIndex.resolveAppDataRoots({
    appDataDir: agDir,
    t3UserdataDir: userdataDir
  });
  assert.ok(
    searchRootsSync.some(
      (d) => path.resolve(d).toLowerCase() === path.resolve(t3Acct1).toLowerCase()
    )
  );

  const searchRootsAsync = await searchIndex.resolveAppDataRootsAsync({
    appDataDir: agDir,
    t3UserdataDir: userdataDir
  });
  assert.ok(
    searchRootsAsync.some(
      (d) => path.resolve(d).toLowerCase() === path.resolve(t3Acct2).toLowerCase()
    )
  );

  const exportHit = sessionExport.findTranscriptPath(t3Cid1, {
    appDataDir: agDir,
    t3UserdataDir: userdataDir,
    includeWsl: false
  });
  assert.ok(exportHit);
  assert.equal(path.resolve(exportHit.transcriptPath), path.resolve(t3Transcript1));
});

test('Issue #649(c): zero side-effects on antigravity-acp SQLite DBs and directories, and storage stats treats T3 Code roots as strictly read-only', async (t) => {
  collector.resetTokenHistoryMemoryCacheForTest();
  t.after(() => {
    collector.resetTokenHistoryMemoryCacheForTest();
    collector.resetHistoryWorkerForTest();
  });

  const root = createTempDir(t, 'acv-i649-zero-side-effect-');
  const agDir = path.join(root, 'ag');
  const agCliDir = path.join(root, 'cli');
  const stateDir = path.join(root, 'state');
  const userdataDir = path.join(root, '.t3', 'userdata');
  const t3AcpDir = path.join(
    userdataDir,
    'providers',
    'antigravity',
    'aabbccdd11223344',
    'antigravity-acp'
  );
  const t3Cid = '77777777-7777-4777-8777-777777777777';

  fs.mkdirSync(agDir, { recursive: true });
  fs.mkdirSync(agCliDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(t3AcpDir, { recursive: true });

  const nowIso = new Date().toISOString();
  writeTranscriptLines(t3AcpDir, t3Cid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: nowIso,
      step_index: 1,
      responseId: 'resp_zero_side_effect',
      model: 'gemini-4-neon-high',
      input_tokens: 500,
      cache_read_tokens: 200,
      output_tokens: 100
    }
  ]);

  const oldStepDir = path.join(t3AcpDir, 'brain', t3Cid, '.system_generated', 'steps', '1');
  fs.mkdirSync(oldStepDir, { recursive: true });
  const oldTempFile = path.join(oldStepDir, 'output.txt');
  fs.writeFileSync(oldTempFile, 'x'.repeat(32768), 'utf8');
  const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldTempFile, oldDate, oldDate);

  const sumDbPath = path.join(t3AcpDir, 'conversation_summaries.db');
  createWalSummariesDb(sumDbPath, [
    {
      conversation_id: t3Cid,
      title: 'T3 Code Session Title',
      preview: 'Preview from T3 summaries db',
      workspace_uris: JSON.stringify(['file:///C:/work/my-project'])
    }
  ]);

  const convDbPath = path.join(t3AcpDir, 'conversations', `${t3Cid}.db`);
  createWalConversationDb(convDbPath);

  const filesBefore = listAllFilesRecursive(t3AcpDir);
  assert.equal(
    filesBefore.some((f) => f.endsWith('-shm') || f.endsWith('-wal')),
    false
  );

  const idxMap = collector.loadConversationSummariesIndex([t3AcpDir]);
  assert.equal(idxMap.get(t3Cid)?.title, 'T3 Code Session Title');
  assert.equal(idxMap.get(t3Cid)?.workspaceTag, 'my-project');

  const convMeta = collector.loadConversationDbMeta(convDbPath, t3Cid);
  assert.equal(convMeta.readMode, 'immutable');

  const history = await collector.collectTokenHistoryAsync({
    agDir,
    agCliDir,
    t3UserdataDir: userdataDir,
    wslRoots: [],
    includeWsl: false,
    useWorker: false,
    force: true
  });
  assert.equal(history.summary.grandTotalTokens, 800);

  const filesAfterCollector = listAllFilesRecursive(t3AcpDir);
  assert.deepEqual(filesAfterCollector, filesBefore);

  const filesInCliDir = listAllFilesRecursive(agCliDir);
  assert.deepEqual(filesInCliDir, []);

  const scanner = storageStats.createSessionStorageScanner({
    appDataDir: agDir,
    stateDir,
    t3UserdataDir: userdataDir,
    includeWsl: false
  });
  const scanRes = await scanner.scanAllSessionsStorage({ forceRefresh: true });
  assert.equal(scanRes.ok, true);
  const t3Sess = scanRes.sessionById[t3Cid];
  assert.ok(t3Sess);
  assert.equal(t3Sess.readOnlyExternal, true);
  assert.equal(t3Sess.externalProvider, 't3code');
  assert.ok(t3Sess.totalBytes > 32768);
  assert.equal(t3Sess.reclaimableBytes, 0);
  assert.equal(t3Sess.reclaimableFileCount, 0);
  assert.deepEqual(t3Sess.reclaimCandidates, []);
  assert.equal(t3Sess.title, 'T3 Code Session Title');

  const reclaimRes = await scanner.reclaimSessionTempStorage({
    confirmed: true,
    conversationIds: [t3Cid]
  });
  assert.equal(reclaimRes.reclaimedBytes, 0);
  assert.equal(reclaimRes.deletedFileCount, 0);
  assert.equal(fs.existsSync(oldTempFile), true);

  const delPreview = await scanner.dispatchStorageCleanupAction({
    action: 'previewDeleteSessions',
    conversationIds: [t3Cid]
  });
  assert.equal(delPreview.ok, true);
  assert.deepEqual(delPreview.eligibleIds, []);
  assert.ok(delPreview.blockedRunningIds.includes(t3Cid));

  const delExec = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    confirmed: true,
    confirmToken: delPreview.confirmToken,
    conversationIds: [t3Cid]
  });
  assert.equal(delExec.ok, false);
  assert.equal(delExec.errorCode, 'EXTERNAL_PROVIDER_SESSION_PROTECTED');
  assert.equal(fs.existsSync(convDbPath), true);
  assert.equal(fs.existsSync(sumDbPath), true);

  const filesAfterStorage = listAllFilesRecursive(t3AcpDir);
  assert.deepEqual(filesAfterStorage, filesBefore);

  const activeWriterDb = new DatabaseSync(sumDbPath);
  try {
    activeWriterDb.exec(
      "INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, last_user_input_time, last_modified_time) VALUES ('88888888-8888-4888-8888-888888888888', 'Live WAL Row', '', '', '', 1, 'RUNNING', 0, '2026-12-29T09:00:00.000Z', '2026-12-29T09:01:00.000Z')"
    );
    const liveMap = collector.loadConversationSummariesIndex([t3AcpDir]);
    assert.equal(liveMap.get('88888888-8888-4888-8888-888888888888')?.title, 'Live WAL Row');
  } finally {
    activeWriterDb.close();
  }
  assert.equal(fs.existsSync(`${sumDbPath}-shm`), false);
  assert.equal(fs.existsSync(`${sumDbPath}-wal`), false);

  const orphanWalDir = path.join(root, 'orphan-wal-acp');
  fs.mkdirSync(orphanWalDir, { recursive: true });
  const orphanSumDb = path.join(orphanWalDir, 'conversation_summaries.db');
  createWalSummariesDb(orphanSumDb, [{ conversation_id: t3Cid, title: 'Orphan WAL Test' }]);
  fs.writeFileSync(`${orphanSumDb}-wal`, Buffer.alloc(4096, 1));
  const skippedMap = collector.loadConversationSummariesIndex([orphanWalDir]);
  assert.equal(skippedMap.has(t3Cid), false);
  assert.equal(fs.existsSync(`${orphanSumDb}-shm`), false);
});

test('Issue #649(d): test isolation prevents scanning host ~/.t3 when agDir/agCliDir are passed without t3UserdataDir or includeT3Code', async (t) => {
  collector.resetTokenHistoryMemoryCacheForTest();
  t.after(() => {
    collector.resetTokenHistoryMemoryCacheForTest();
    collector.resetHistoryWorkerForTest();
  });

  const root = createTempDir(t, 'acv-i649-isolation-');
  const tmpA = path.join(root, 'agA');
  const tmpB = path.join(root, 'cliB');
  fs.mkdirSync(tmpA, { recursive: true });
  fs.mkdirSync(tmpB, { recursive: true });

  const isolatedCid = '99999999-9999-4999-8999-999999999999';
  writeTranscriptLines(tmpA, isolatedCid, [
    {
      type: 'PLANNER_RESPONSE',
      created_at: new Date().toISOString(),
      step_index: 1,
      responseId: 'resp_isolated_only',
      model: 'gemini-4-neon-high',
      input_tokens: 123,
      cache_read_tokens: 0,
      output_tokens: 45
    }
  ]);

  assert.deepEqual(collector.discoverT3CodeAcpDirs({ agDir: tmpA, agCliDir: tmpB }), []);
  assert.deepEqual(collector.discoverT3CodeAcpDirs({}), []);

  const history = await collector.collectTokenHistoryAsync({
    agDir: tmpA,
    agCliDir: tmpB,
    wslRoots: [],
    includeWsl: false,
    useWorker: false,
    force: true
  });
  assert.equal(history.summary.grandTotalTokens, 168);
  assert.equal(history.sources.desktop.transcriptsCount, 1);
  assert.equal(history.sources.cli.transcriptsCount, 0);
  assert.equal(history.sources.t3Code.acpDirsCount, 0);

  const cliIsolated = cliMonitor.resolveCliAppDataDirs({ agCliDir: tmpB });
  assert.deepEqual(cliIsolated.cliDirs, [path.resolve(tmpB)]);

  const storageIsolated = storageStats.resolveAppDataDirs({ appDataDir: tmpA });
  assert.deepEqual(storageIsolated, [path.resolve(tmpA)]);
});
