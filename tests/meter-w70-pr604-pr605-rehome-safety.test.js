'use strict';

process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const protoPatch = require('../lib/proto-patch');
const rehomeDrivers = require('../lib/rehome-drivers');
const rehomeMod = require('../lib/meter-session-rehome');
const storageStats = require('../lib/meter-session-storage-stats');
const autoGuardHook = require('../autoguard/auto_guard_hook');
const sessionRehomeUi = require('../src/renderer/session-rehome-ui');
const composerDraftsUi = require('../src/renderer/composer-drafts');

const ROOT = path.resolve(__dirname, '..');

function makeW70Sandbox(t, prefix = 'acv-w70-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const pendingTimers = new Set();
  t.after(() => {
    for (const timer of pendingTimers) {
      try {
        clearTimeout(timer);
      } catch {}
    }
    pendingTimers.clear();
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {}
    rehomeMod.clearPreflightTokensForTest();
    rehomeMod.clearClosureParentCacheForTest();
    rehomeDrivers.clearCanaryCacheForTest();
  });

  const homeDir = path.join(root, 'home');
  const agDir = path.join(homeDir, '.gemini', 'antigravity');
  const projectsConfigDir = path.join(homeDir, '.gemini', 'config', 'projects');
  const stateDir = path.join(root, 'state');
  const settingsDir = path.join(root, 'settings');
  const autoGuardStateDir = path.join(root, 'autoguard-state');
  const projectA = path.join(root, 'workspace-alpha');
  const projectB = path.join(root, 'workspace-beta');

  for (const d of [
    homeDir,
    agDir,
    path.join(agDir, 'conversations'),
    path.join(agDir, 'brain'),
    path.join(agDir, 'annotations'),
    path.join(agDir, 'chapter_titles'),
    path.join(agDir, 'presence'),
    projectsConfigDir,
    stateDir,
    settingsDir,
    autoGuardStateDir,
    projectA,
    projectB
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const summariesDbPath = path.join(agDir, 'conversation_summaries.db');
  const sdb = new DatabaseSync(summariesDbPath);
  sdb.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT,
      preview TEXT,
      workspace_uris TEXT,
      project_id TEXT,
      step_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'CASCADE_RUN_STATUS_IDLE',
      killed INTEGER DEFAULT 0,
      parent_conversation_id TEXT DEFAULT '',
      nesting_depth INTEGER DEFAULT 0,
      last_user_input_time TEXT,
      last_modified_time TEXT,
      raw_summary BLOB
    );
    CREATE TABLE conversation_parents (
      conversation_id TEXT PRIMARY KEY,
      parent_conversation_id TEXT
    );
  `);
  sdb.close();

  const uriA = protoPatch.buildDualFileUrisFromCanonicalPath(
    fs.realpathSync(projectA)
  ).folderUriEncoded;
  const uriB = protoPatch.buildDualFileUrisFromCanonicalPath(
    fs.realpathSync(projectB)
  ).folderUriEncoded;

  const writeProjectJson = (id, name, folderUris) => {
    const doc = {
      id,
      name,
      backendType: 'local',
      projectResources: {
        resources: folderUris.map((u) => ({ folderUri: u }))
      }
    };
    fs.writeFileSync(
      path.join(projectsConfigDir, `${id}.json`),
      JSON.stringify(doc, null, 2),
      'utf8'
    );
  };
  writeProjectJson('proj-alpha', 'Alpha', [uriA]);
  writeProjectJson('proj-beta', 'Beta', [uriB]);

  const createConvDb = (
    cascadeId,
    {
      projectId = 'proj-alpha',
      workspacePaths = [projectA],
      steps = [],
      stepsTableName = 'steps',
      parentId = '',
      rootId = '',
      nestingDepth = 0,
      title = 'W70 Session',
      status = 'CASCADE_RUN_STATUS_IDLE'
    } = {}
  ) => {
    const dbPath = path.join(agDir, 'conversations', `${cascadeId}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE trajectory_meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE ${stepsTableName} (step_index INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE gen_metadata (id INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE executor_metadata (key TEXT PRIMARY KEY, value TEXT);
    `);
    db.prepare('INSERT INTO trajectory_meta (key, value) VALUES (?, ?)').run(
      'cascade_id',
      cascadeId
    );
    const wsTargets = workspacePaths.map((p) =>
      protoPatch.normalizeWorkspaceUriPair(p, { homeDir })
    );
    const metaChunks = [];
    if (projectId !== protoPatch.OUTSIDE_OF_PROJECT_ID) {
      for (const w of wsTargets) {
        metaChunks.push(
          protoPatch.encodeFieldBytes(1, protoPatch.encodeCortexWorkspaceMetadata(w))
        );
        metaChunks.push(protoPatch.encodeFieldString(7, w.folderUriEncoded));
      }
    }
    if (parentId) metaChunks.push(protoPatch.encodeFieldString(5, parentId));
    if (rootId) metaChunks.push(protoPatch.encodeFieldString(6, rootId));
    if (nestingDepth > 0) metaChunks.push(protoPatch.encodeFieldVarint(17, nestingDepth));
    metaChunks.push(protoPatch.encodeFieldString(18, projectId));
    const metaBlob = Buffer.concat(metaChunks);
    db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run(
      'main',
      metaBlob
    );

    const ins = db.prepare(`INSERT INTO ${stepsTableName} (step_index, data) VALUES (?, ?)`);
    steps.forEach((s, idx) => {
      ins.run(idx, Buffer.from(typeof s === 'string' ? s : JSON.stringify(s), 'utf8'));
    });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();

    const sumChunks = [
      protoPatch.encodeFieldString(1, title),
      protoPatch.encodeFieldVarint(2, steps.length),
      protoPatch.encodeFieldBytes(3, protoPatch.encodeTimestampProto(1766000000n, 1000))
    ];
    if (projectId !== protoPatch.OUTSIDE_OF_PROJECT_ID) {
      for (const w of wsTargets) {
        sumChunks.push(protoPatch.encodeFieldBytes(9, protoPatch.encodeCortexWorkspaceMetadata(w)));
      }
    }
    sumChunks.push(protoPatch.encodeFieldString(17, projectId));
    const rawSummary = Buffer.concat(sumChunks);

    const sdbWrite = new DatabaseSync(summariesDbPath);
    sdbWrite
      .prepare(
        `INSERT OR REPLACE INTO conversation_summaries
        (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, parent_conversation_id, nesting_depth, raw_summary)
        VALUES (?, ?, 'preview', ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
        cascadeId,
        title,
        projectId === protoPatch.OUTSIDE_OF_PROJECT_ID
          ? ''
          : JSON.stringify(wsTargets.map((w) => w.workspaceFolderAbsoluteUri)),
        projectId,
        steps.length,
        status,
        parentId,
        nestingDepth,
        rawSummary
      );
    if (parentId) {
      sdbWrite
        .prepare(
          'INSERT OR REPLACE INTO conversation_parents (conversation_id, parent_conversation_id) VALUES (?, ?)'
        )
        .run(cascadeId, parentId);
    }
    sdbWrite.close();
    return { dbPath, metaBlob, rawSummary };
  };

  const createMockLsApi = (cfg = {}) => {
    const statusOverrides = cfg.statusOverrides || {};
    const state = {
      throwOnGetAll: Boolean(cfg.throwOnGetAll),
      emptySummariesResponse: Boolean(cfg.emptySummariesResponse)
    };
    const readAllSummariesFromDb = () => {
      const s = new DatabaseSync(summariesDbPath, { readOnly: true });
      const rows = s
        .prepare(
          'SELECT conversation_id, project_id, workspace_uris, step_count, status FROM conversation_summaries'
        )
        .all();
      s.close();
      const map = {};
      for (const r of rows) {
        const cid = r.conversation_id;
        const ov = statusOverrides[cid] || {};
        map[cid] = {
          projectId: ov.projectId !== undefined ? ov.projectId : r.project_id,
          stepCount: r.step_count,
          status: ov.status || r.status || 'CASCADE_RUN_STATUS_IDLE',
          hasActiveChildren: Boolean(ov.hasActiveChildren),
          inMemory: Boolean(ov.inMemory)
        };
      }
      return map;
    };

    return {
      state,
      statusOverrides,
      async call(method, body = {}) {
        if (method === 'ListProjects') {
          const files = fs.readdirSync(projectsConfigDir).filter((f) => f.endsWith('.json'));
          return { projectIds: files.map((f) => f.slice(0, -5)) };
        }
        if (method === 'ReadProject') {
          const p = path.join(projectsConfigDir, `${body.id}.json`);
          if (!fs.existsSync(p)) throw new Error('HTTP 404');
          return { project: JSON.parse(fs.readFileSync(p, 'utf8')) };
        }
        if (method === 'GetProjectTrustStatus') {
          return { isProjectTrusted: true };
        }
        if (method === 'GetAllCascadeTrajectories') {
          if (state.throwOnGetAll) throw new Error('Simulated LS disconnect');
          if (state.emptySummariesResponse) return {};
          return { trajectorySummaries: readAllSummariesFromDb() };
        }
        if (method === 'DeleteCascadeTrajectory') {
          return {};
        }
        return {};
      },
      async callBinary(method, reqBuf) {
        if (method === 'JetboxWriteSummary') {
          const entries = protoPatch.parseRawTlvEntries(reqBuf);
          const cid = entries.find((e) => e.fieldNumber === 1)?.valueBytes?.toString('utf8') || '';
          const summaryBuf =
            entries.find((e) => e.fieldNumber === 2)?.valueBytes || Buffer.alloc(0);
          const parsedSum = protoPatch.inspectRawSummaryBlob(summaryBuf);
          const s = new DatabaseSync(summariesDbPath);
          const wsUris =
            parsedSum.projectId === protoPatch.OUTSIDE_OF_PROJECT_ID
              ? ''
              : JSON.stringify(parsedSum.workspaces.map((w) => w.workspaceFolderAbsoluteUri));
          s.prepare(
            `INSERT OR REPLACE INTO conversation_summaries
            (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, raw_summary)
            VALUES (?, ?, 'preview', ?, ?, ?, 'CASCADE_RUN_STATUS_IDLE', 0, ?)`
          ).run(
            cid,
            parsedSum.title || 'Updated',
            wsUris,
            parsedSum.projectId,
            parsedSum.stepCount,
            summaryBuf
          );
          s.close();
          return Buffer.alloc(0);
        }
        if (method === 'JetboxDeleteSummary') {
          const entries = protoPatch.parseRawTlvEntries(reqBuf);
          const cid = entries.find((e) => e.fieldNumber === 1)?.valueBytes?.toString('utf8') || '';
          const s = new DatabaseSync(summariesDbPath);
          s.prepare(
            'DELETE FROM conversation_summaries WHERE lower(conversation_id) = lower(?)'
          ).run(cid);
          s.close();
          return Buffer.alloc(0);
        }
        return Buffer.alloc(0);
      }
    };
  };

  const baseOpts = {
    homeDir,
    agDir,
    projectsConfigDir,
    stateDir,
    settingsDir,
    autoGuardStateDir,
    inlineSqlite: true,
    verifyTimeoutMs: 500,
    verifyPollMs: 15,
    minFreeDiskBytes: 0,
    noCanaryCache: true,
    autoGuardHookInstalled: true
  };

  return {
    root,
    homeDir,
    agDir,
    projectsConfigDir,
    stateDir,
    settingsDir,
    autoGuardStateDir,
    projectA,
    projectB,
    baseOpts,
    createConvDb,
    createMockLsApi
  };
}

function findHeadlessBrowserExecutable() {
  const envCandidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH
  ].filter(Boolean);
  const winCandidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
        ]
      : [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/google-chrome'
        ];
  for (const cand of [...envCandidates, ...winCandidates]) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return '';
}

test('W70-PR604: navSettleState tracks topPx, overview card observer marks dirty, and nav root owns meter attr', () => {
  const navSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'command-palette-and-nav.js'),
    'utf8'
  );
  assert.equal(navSrc.includes('\'[data-testid="overview-panel-overview-card"]\''), true);
  assert.equal(
    navSrc.includes('LAYOUT_DIRECT_CHILD_HOST_SEL = \'[data-testid="overview-panel"]'),
    true
  );
  assert.equal(navSrc.includes('curTopPx === chain.prevTopPx'), true);
  assert.equal(navSrc.includes('topPx: dom.lastNavTopPx'), true);
  assert.equal(navSrc.includes('verticalAvoided: Boolean(dom.lastNavVerticalAvoided)'), true);
  assert.equal(
    navSrc.includes(
      "id: 'ag-cmdk-nav-root', 'data-ag-ws-owned': 'true', 'data-ag-meter-ui': 'true'"
    ),
    true
  );
});

test('W70-P0-1: closure UUID filtering, txId validation, journal path fencing, and symlink blocking', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p01-');
  const rootId = '70000001-1111-4111-8111-111111111111';
  const validSubId = '70000002-1111-4111-8111-111111111111';
  sb.createConvDb(rootId, { steps: [{ userInput: { userResponse: 'hello' } }] });
  sb.createConvDb(validSubId, {
    parentId: rootId,
    rootId,
    nestingDepth: 1,
    steps: [{ userInput: { userResponse: 'sub' } }]
  });

  fs.writeFileSync(
    path.join(sb.agDir, 'annotations', `${rootId}.pbtxt`),
    `side_question_cascade_ids: "../../evil-escape"\nside_question_cascade_ids: "${validSubId}"\n`,
    'utf8'
  );
  const dirs = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  const closure = await rehomeMod.computeSessionClosure(rootId, dirs, sb.baseOpts);
  assert.deepEqual(
    closure.closureIds.map((x) => x.toLowerCase()).sort(),
    [rootId, validSubId].sort()
  );

  const badUndo = await rehomeMod.handleRehomeUndo({ txId: '../evil' }, sb.baseOpts);
  assert.equal(badUndo.ok, false);

  const badLift = await rehomeMod.handleRehomeQuarantineLift(
    { sessionId: '../../evil' },
    sb.baseOpts
  );
  assert.equal(badLift.ok, false);

  const victimPath = path.join(sb.root, 'outside-victim.txt');
  fs.writeFileSync(victimPath, 'KEEP_ME_SAFE', 'utf8');
  const fakeTxId = 'rh_9999999999_abcdef01';
  const fakeTxDir = path.join(dirs.vaultRoot, fakeTxId);
  fs.mkdirSync(fakeTxDir, { recursive: true });
  fs.writeFileSync(
    path.join(fakeTxDir, 'journal.json'),
    JSON.stringify({
      txId: '../..',
      state: 'ROLLED_BACK',
      createdAt: '2020-01-01T00:00:00.000Z',
      items: [
        {
          cascadeId: rootId,
          backupFile: '../../outside-victim.txt',
          dbPath: victimPath
        }
      ]
    }),
    'utf8'
  );
  rehomeMod.pruneRehomeVaultLru(dirs.vaultRoot, dirs, {
    ...sb.baseOpts,
    vaultMaxBytes: 0,
    vaultMaxAgeMs: 0
  });
  assert.equal(fs.existsSync(victimPath), true);
  assert.equal(fs.readFileSync(victimPath, 'utf8'), 'KEEP_ME_SAFE');

  const tamperedTxId = 'rh_9999999999_abcdef02';
  const tamperedTxDir = path.join(dirs.vaultRoot, tamperedTxId);
  fs.mkdirSync(tamperedTxDir, { recursive: true });
  fs.writeFileSync(
    path.join(tamperedTxDir, 'journal.json'),
    JSON.stringify({
      txId: tamperedTxId,
      state: 'PREPARED',
      lane: 'B',
      rootCascadeId: rootId,
      createdAt: '2020-01-01T00:00:00.000Z',
      items: [
        {
          cascadeId: rootId,
          dbPath: victimPath,
          pkCol: 'id',
          blobCol: 'data',
          metadataRows: []
        }
      ]
    }),
    'utf8'
  );
  const rec = await rehomeMod.reconcilePendingRehomeJournals({
    lsApi: sb.createMockLsApi(),
    dirs,
    canaryVerdict: { ok: true },
    options: sb.baseOpts
  });
  assert.equal(
    rec.some((r) => r.txId === tamperedTxId && r.nextState === 'NEEDS_MANUAL_RECONCILE'),
    true
  );
  assert.equal(fs.readFileSync(victimPath, 'utf8'), 'KEEP_ME_SAFE');

  assert.throws(
    () => rehomeDrivers.assertPathWithinRootNoSymlinkSync(dirs.agDir, victimPath),
    (err) => err && err.code === 'ERR_REHOME_PATH_UNSAFE'
  );
});

test('W70-P0-2: missing steps table fails closed as ERR_HOST_SCHEMA_DRIFT ahead of Lane A zero-turn stub', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p02-');
  const cid = '70000003-1111-4111-8111-111111111111';
  const { dbPath } = sb.createConvDb(cid, {
    stepsTableName: 'steps_v2',
    steps: [{ userInput: { userResponse: 'real long session turn 1' } }]
  });
  const lsApi = sb.createMockLsApi();
  const pf = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pf.ok, true);
  assert.equal(pf.blockedCode, rehomeMod.REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT);
  assert.equal(pf.recommendedLane, 'C1');
  assert.equal(pf.allowedLanes.includes('A'), false);
  assert.equal(pf.allowedLanes.includes('B'), false);
  assert.equal(pf.riskReport.unknownSchema, true);
  assert.equal(pf.canaryVerdict.ok, false);

  const forcedLaneA = await rehomeMod.handleRehomeCommit(
    { confirmToken: pf.confirmToken, lane: 'A' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(forcedLaneA.ok, false);
  assert.equal(fs.existsSync(dbPath), true);
});

test('W70-P0-3: concurrent reconcilePendingRehomeJournals skips locked in-flight PREPARED tx and startup timer passes canary', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p03-');
  const cid = '70000004-1111-4111-8111-111111111111';
  sb.createConvDb(cid, {
    steps: [{ userInput: { userResponse: 'in-flight safety test' } }]
  });
  const lsApi = sb.createMockLsApi();
  const pf = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pf.ok, true);
  assert.equal(pf.recommendedLane, 'B');

  let concurrentReconciled = null;
  const commitRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: pf.confirmToken, lane: 'B' },
    {
      ...sb.baseOpts,
      lsApi,
      faultHook: async (stage) => {
        if (stage === 'AFTER_DB_BEFORE_RPC') {
          const stRes = await rehomeMod.handleRehomeStatus({}, { ...sb.baseOpts, lsApi });
          concurrentReconciled = stRes.reconciled;
        }
      }
    }
  );
  assert.equal(commitRes.ok, true);
  assert.equal(commitRes.state, 'COMMITTED');
  assert.deepEqual(concurrentReconciled, []);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'lib', 'meter-main.js'), 'utf8');
  assert.equal(mainSrc.includes('runDifferentialLocusCanary'), true);
  assert.equal(
    mainSrc.includes('reconcilePendingRehomeJournals({ lsApi, dirs, canaryVerdict })'),
    true
  );
});

test('W70-P0-4: commit lock re-checks warmth/idle TOCTOU and LS probe / write-through fail closed', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p04-');
  const cid1 = '70000005-1111-4111-8111-111111111111';
  const cid2 = '70000006-1111-4111-8111-111111111111';
  sb.createConvDb(cid1, { steps: [{ userInput: { userResponse: 'turn 1' } }] });
  sb.createConvDb(cid2, { steps: [{ userInput: { userResponse: 'turn 2' } }] });

  const lsApi = sb.createMockLsApi();
  const pf1 = await rehomeMod.handleRehomePreflight(
    { sessionId: cid1, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pf1.ok, true);
  assert.equal(pf1.recommendedLane, 'B');

  lsApi.statusOverrides[cid1] = { status: 'CASCADE_RUN_STATUS_GENERATING' };
  const activeCommit = await rehomeMod.handleRehomeCommit(
    { confirmToken: pf1.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(activeCommit.ok, false);
  assert.equal(activeCommit.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_NOT_IDLE);

  const pf2 = await rehomeMod.handleRehomePreflight(
    { sessionId: cid2, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pf2.ok, true);
  const warmCommit = await rehomeMod.handleRehomeCommit(
    { confirmToken: pf2.confirmToken, lane: 'B', isActiveInRenderer: true },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(warmCommit.ok, false);
  assert.equal(warmCommit.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK);

  const dirs = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  lsApi.state.throwOnGetAll = true;
  const errProbe = await rehomeMod.probeSessionWarmthAndIdle([cid2], lsApi, dirs, sb.baseOpts);
  assert.equal(errProbe.allIdle, false);
  assert.equal(errProbe.lsProbeFailed, true);

  lsApi.state.throwOnGetAll = false;
  lsApi.state.emptySummariesResponse = true;
  const emptyVerify = await rehomeDrivers.verifyRehomeWriteThrough({
    lsApi,
    agDir: sb.agDir,
    cascadeId: cid2,
    targetProjectId: 'proj-alpha',
    isOutsideOfProject: false,
    expectedWorkspaceUris: [],
    options: sb.baseOpts
  });
  assert.equal(emptyVerify.ok, false);
  assert.equal(emptyVerify.lsMatch, false);
});

test('W70-P1-1: Lane B2 PREPARED WAL crash cleanup, brain copy, dual-volume space check, subagent clone & U1 legacy binding restore', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p11-');
  const rootId = '70000007-1111-4111-8111-111111111111';
  const subId = '70000008-1111-4111-8111-111111111111';
  sb.createConvDb(rootId, { steps: [{ userInput: { userResponse: 'parent turn' } }] });
  sb.createConvDb(subId, {
    parentId: rootId,
    rootId,
    nestingDepth: 1,
    steps: [{ userInput: { userResponse: 'child turn' } }]
  });

  const brainLogsDir = path.join(sb.agDir, 'brain', rootId, '.system_generated', 'logs');
  fs.mkdirSync(brainLogsDir, { recursive: true });
  fs.writeFileSync(path.join(brainLogsDir, 'transcript.jsonl'), '{"step":1}\n', 'utf8');
  fs.writeFileSync(path.join(sb.agDir, 'brain', rootId, 'artifact.md'), '# Artifact\n', 'utf8');

  const lsApi = sb.createMockLsApi();
  const pfLow = await rehomeMod.handleRehomePreflight(
    { sessionId: rootId, targetProjectId: 'proj-beta', isActiveInRenderer: true },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pfLow.ok, true);
  assert.equal(pfLow.recommendedLane, 'B2');

  const checkedStatPaths = [];
  const lowSpaceRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: pfLow.confirmToken, lane: 'B2' },
    {
      ...sb.baseOpts,
      minFreeDiskBytes: 64 * 1024,
      lsApi,
      statfsSync: (p) => {
        checkedStatPaths.push(p);
        const normP = path.resolve(p).toLowerCase();
        const normAg = path.resolve(sb.agDir).toLowerCase();
        if (normP === normAg || normP.startsWith(normAg)) {
          return { bavail: 1, bsize: 4096 };
        }
        return { bavail: 10000000, bsize: 4096 };
      }
    }
  );
  assert.equal(lowSpaceRes.ok, false);
  assert.equal(lowSpaceRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_DISK_SPACE_LOW);
  assert.ok(checkedStatPaths.length >= 2);

  const pfOk = await rehomeMod.handleRehomePreflight(
    { sessionId: rootId, targetProjectId: 'proj-beta', isActiveInRenderer: true },
    { ...sb.baseOpts, lsApi }
  );
  const b2Res = await rehomeMod.handleRehomeCommit(
    { confirmToken: pfOk.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(b2Res.ok, true);
  assert.equal(b2Res.laneUsed, 'B2');
  assert.ok(b2Res.newSessionId);
  assert.equal(
    Array.isArray(b2Res.clonedSubagentIds) && b2Res.clonedSubagentIds.length === 1,
    true
  );
  assert.equal(
    fs.readFileSync(
      path.join(
        sb.agDir,
        'brain',
        b2Res.newSessionId,
        '.system_generated',
        'logs',
        'transcript.jsonl'
      ),
      'utf8'
    ),
    '{"step":1}\n'
  );
  assert.equal(
    fs.readFileSync(path.join(sb.agDir, 'brain', b2Res.newSessionId, 'artifact.md'), 'utf8'),
    '# Artifact\n'
  );
  assert.equal(fs.existsSync(path.join(sb.agDir, 'brain', rootId, 'artifact.md')), true);

  const orphanNewId = '70000009-1111-4111-8111-111111111111';
  const dirs = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  const crashTxId = 'rh_8888888888_deadbeef';
  fs.mkdirSync(path.join(sb.agDir, 'brain', orphanNewId), { recursive: true });
  fs.writeFileSync(path.join(sb.agDir, 'brain', orphanNewId, 'orphan.txt'), 'orphan', 'utf8');
  fs.writeFileSync(path.join(sb.agDir, 'conversations', `${orphanNewId}.db`), 'orphan', 'utf8');
  fs.mkdirSync(path.join(dirs.vaultRoot, crashTxId), { recursive: true });
  fs.writeFileSync(
    path.join(dirs.vaultRoot, crashTxId, 'journal.json'),
    JSON.stringify({
      txId: crashTxId,
      state: 'PREPARED',
      lane: 'B2',
      rootCascadeId: rootId,
      newSessionId: orphanNewId,
      createdAt: new Date().toISOString()
    }),
    'utf8'
  );
  const recB2 = await rehomeMod.reconcilePendingRehomeJournals({
    lsApi,
    dirs,
    canaryVerdict: { ok: true },
    options: sb.baseOpts
  });
  assert.equal(
    recB2.some((r) => r.txId === crashTxId && r.nextState === 'ROLLED_BACK'),
    true
  );
  assert.equal(fs.existsSync(path.join(sb.agDir, 'brain', orphanNewId)), false);
  assert.equal(fs.existsSync(path.join(sb.agDir, 'conversations', `${orphanNewId}.db`)), false);

  const cidLegacy = '70000010-1111-4111-8111-111111111111';
  sb.createConvDb(cidLegacy, { steps: [{ userInput: { userResponse: 'legacy bind' } }] });
  const legacyBrain = path.join(sb.agDir, 'brain', cidLegacy);
  fs.mkdirSync(legacyBrain, { recursive: true });
  const legacyBindingPath = path.join(legacyBrain, 'workspace.json');
  const legacyPayload = JSON.stringify({
    migratedAt: '2026-01-01T00:00:00Z',
    previousProjectUri: 'file:///old'
  });
  fs.writeFileSync(legacyBindingPath, legacyPayload, 'utf8');

  const pfLeg = await rehomeMod.handleRehomePreflight(
    { sessionId: cidLegacy, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const comLeg = await rehomeMod.handleRehomeCommit(
    { confirmToken: pfLeg.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comLeg.ok, true);
  assert.equal(fs.existsSync(legacyBindingPath), false);

  const undoLeg = await rehomeMod.handleRehomeUndo(
    { txId: comLeg.txId },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(undoLeg.ok, true);
  assert.equal(undoLeg.undoMode, 'U1_PRISTINE');
  assert.equal(fs.existsSync(legacyBindingPath), true);
  assert.equal(fs.readFileSync(legacyBindingPath, 'utf8'), legacyPayload);
});

test('W70-P1-3 & P1-4 & P1-5: darwin forbidden paths, MCP write fence, shared vault lock & quarantine block', async (t) => {
  const sb = makeW70Sandbox(t, 'acv-w70-p1345-');

  for (const p of [
    '/System/Library',
    '/Library/Preferences',
    '/private/etc',
    '/private/var',
    '/Users/alice/Library'
  ]) {
    const res = protoPatch.isForbiddenWorkspacePath(p, {
      platform: 'darwin',
      homeDir: '/Users/alice'
    });
    assert.equal(res.forbidden, true, `expected darwin forbidden path: ${p}`);
  }

  const cid = '70000011-1111-4111-8111-111111111111';
  const qPath = path.join(sb.autoGuardStateDir, rehomeMod.REHOME_QUARANTINE_FILENAME);
  fs.writeFileSync(
    qPath,
    JSON.stringify({
      version: 1,
      entries: {
        [cid]: {
          txId: 'rh_123_abcdef',
          formerWorkspaceRoots: [fs.realpathSync(sb.projectA)],
          activeWorkspaceRoots: [fs.realpathSync(sb.projectB)],
          createdAt: new Date().toISOString(),
          liftedAt: null
        }
      }
    }),
    'utf8'
  );
  const relEscapeToA = path.relative(sb.projectB, path.join(sb.projectA, 'secret.js'));
  const mcpApply = autoGuardHook.evaluateToolCallPure(
    {
      cascadeId: cid,
      cwd: sb.projectB,
      toolCall: {
        name: 'mcp_agy-fast_fast_apply_edits',
        args: {
          cwd: sb.projectB,
          edits: [{ path: relEscapeToA, find: 'a', replace: 'b' }]
        }
      }
    },
    { stateDir: sb.autoGuardStateDir, rules: [] }
  );
  assert.equal(mcpApply.decision, 'deny');
  assert.equal(mcpApply.source, 'rehome_quarantine');

  const mcpChecks = autoGuardHook.evaluateToolCallPure(
    {
      cascadeId: cid,
      cwd: sb.projectB,
      toolCall: {
        name: 'mcp_agy-fast_fast_run_checks',
        args: {
          commands: [{ cwd: sb.projectA, command: 'npm test' }]
        }
      }
    },
    { stateDir: sb.autoGuardStateDir, rules: [] }
  );
  assert.equal(mcpChecks.decision, 'deny');
  assert.equal(mcpChecks.source, 'rehome_quarantine');

  sb.createConvDb(cid, { steps: [{ userInput: { userResponse: 'quarantined check' } }] });
  const qFile = path.join(sb.stateDir, 'session_quarantine_v1.json');
  fs.writeFileSync(
    qFile,
    JSON.stringify({
      [cid]: { sessionId: cid, deletedAt: new Date().toISOString() }
    }),
    'utf8'
  );
  const lsApi = sb.createMockLsApi();
  const qPf = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(qPf.ok, false);
  assert.equal(qPf.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_STATE_DRIFT);
  fs.unlinkSync(qFile);

  const pfLock = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pfLock.ok, true);
  const sharedVaultRoot = storageStats.resolveVaultRootDir(
    { stateDir: sb.stateDir, homeDir: sb.homeDir, appDataDirs: [sb.agDir] },
    sb.agDir
  );
  const heldLock = await storageStats.acquireVaultOperationLock(
    fs.promises,
    sharedVaultRoot,
    { op: 'reclaim', txId: 'hold-test' },
    { createVaultDir: true }
  );
  assert.equal(heldLock.acquired, true);
  try {
    const busyCommit = await rehomeMod.handleRehomeCommit(
      { confirmToken: pfLock.confirmToken, lane: 'B' },
      { ...sb.baseOpts, lsApi }
    );
    assert.equal(busyCommit.ok, false);
    assert.equal(busyCommit.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_LOCK_BUSY);
  } finally {
    await heldLock.release();
  }
});

test('W70-P1-6 & P2-1~P2-4: failure route recovery, honest hook hint, themed dropdown, ownership attrs, Escape & 4-polarity contrast >= 4.5:1', async (t) => {
  const browserExe = findHeadlessBrowserExecutable();
  assert.ok(
    browserExe,
    'Headless Chrome/Edge executable is required for 4-polarity UI verification'
  );

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-w70-ui-'));
  t.after(() => {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {}
  });

  const rehomeUiCode = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'session-rehome-ui.js'),
    'utf8'
  );
  const draftsUiCode = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'composer-drafts.js'),
    'utf8'
  );
  const html = `<!doctype html><html><head><meta charset="utf-8"><script src="/rehome.js"></script><script src="/drafts.js"></script></head><body><button id="opener-btn" type="button">Open</button><a id="sidebar-row" href="/c/70000012-1111-4111-8111-111111111111"><span>Row</span></a></body></html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/rehome.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(rehomeUiCode);
      return;
    }
    if (req.url === '/drafts.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(draftsUiCode);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  let proc = null;
  let ws = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('CDP startup timeout')), 15000);
      const onData = (chunk) => {
        buf += String(chunk);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
    });
    const listUrl = wsUrl
      .replace(/^ws:\/\//, 'http://')
      .replace(/\/devtools\/browser\/.*$/, '/json/list');
    const targets = await new Promise((resolve, reject) => {
      http
        .get(listUrl, (r) => {
          let data = '';
          r.on('data', (c) => {
            data += c;
          });
          r.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          });
        })
        .on('error', reject);
    });
    const pageTarget =
      targets.find((x) => x.type === 'page' && x.webSocketDebuggerUrl) || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp('Runtime.enable');
    const evalRes = await sendCdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        for (let w = 0; w < 100 && (!window.__AGSessionRehome || !window.AGComposerDrafts); w += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const sid = '70000012-1111-4111-8111-111111111111';
        const routes = [];
        let failCommitOnce = true;
        const opener = document.getElementById('opener-btn');
        opener.focus();

        const draftsCtrl = window.AGComposerDrafts.createComposerDraftsController({
          document,
          window,
          enabled: true,
          getTheme: () => document.documentElement.getAttribute('data-ag-popover-tone') || 'dark'
        });
        draftsCtrl.start();

        const ctrl = window.__AGSessionRehome.createSessionRehomeController({
          document,
          window,
          getLang: () => 'zh-CN',
          getTheme: () => document.documentElement.getAttribute('data-ag-popover-tone') || 'dark',
          getCurrentSessionId: () => sid,
          navigateTo: (to) => { routes.push(to); },
          enableOutsidePillAutoSync: false,
          invokeBatchAction: async (req) => {
            if (req.action === 'rehome_list_projects') {
              return {
                ok: true,
                projects: [
                  { id: 'proj-alpha', name: 'Alpha', workspacePaths: ['/alpha'] },
                  { id: 'proj-beta', name: 'Beta', workspacePaths: ['/beta'] }
                ]
              };
            }
            if (req.action === 'rehome_preflight') {
              return {
                ok: true,
                confirmToken: 'tok_w70_ui',
                recommendedLane: 'B',
                allowedLanes: ['B', 'C1'],
                warmthHint: 'cold',
                autoGuardHookInstalled: false,
                sourceProject: { id: 'proj-alpha', name: 'Alpha', isOutsideOfProject: false },
                riskReport: { level: 'low' },
                trustCheck: { allowedInPlace: true },
                closureTree: [{ cascadeId: sid, isRoot: true }]
              };
            }
            if (req.action === 'rehome_commit') {
              if (failCommitOnce) {
                failCommitOnce = false;
                return { ok: false, code: 'ERR_REHOME_LOCK_BUSY', error: 'Lock busy error message' };
              }
              return {
                ok: true,
                txId: 'rh_w70_ok',
                laneUsed: 'B',
                migratedIds: [sid],
                autoGuardHookInstalled: false,
                undoAvailable: true
              };
            }
            return { ok: false };
          }
        });
        ctrl.start();

        const row = document.getElementById('sidebar-row');
        row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
        const nonSidebarMenu = document.createElement('div');
        nonSidebarMenu.setAttribute('role', 'menu');
        nonSidebarMenu.textContent = 'Rename Delete';
        document.body.appendChild(nonSidebarMenu);
        await new Promise((r) => setTimeout(r, 20));
        const leakedIntoNonSidebarMenu = Boolean(nonSidebarMenu.querySelector('[data-testid="ag-rehome-menu-item"]'));
        nonSidebarMenu.remove();

        await ctrl.openRehomeModal(sid);
        const modal = document.querySelector('[data-testid="ag-session-rehome-modal"]');
        const modalOwned = modal.getAttribute('data-ag-ws-owned') === 'true'
          && modal.getAttribute('data-ag-meter-ui') === 'true'
          && modal.getAttribute('data-ag-plugin-i18n') === 'true';
        const trigger = modal.querySelector('[data-testid="ag-rehome-project-trigger"]');
        const focusInsideOnOpen = modal.contains(document.activeElement);
        const hookInactiveVisible = Boolean(modal.querySelector('[data-testid="ag-rehome-fence-inactive-hint"]'));

        trigger.click();
        const menuVisibleAfterClick = !modal.querySelector('[data-testid="ag-rehome-project-menu"]').hidden;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const modalStillOpenAfterMenuEsc = ctrl.getState().modalOpen;
        const menuClosedAfterEsc = modal.querySelector('[data-testid="ag-rehome-project-menu"]').hidden;

        await ctrl.submitActiveRehome();
        const failedRoutes = routes.slice();

        window.dispatchEvent(new CustomEvent('ag:composer-drafts-quarantine-rehome', {
          detail: { scopeKey: sid, text: 'Quarantined draft sample', title: 'Draft', copyLabel: 'Copy', dismissLabel: 'Dismiss' }
        }));
        const qStrip = document.querySelector('[data-testid="ag-rehome-quarantined-draft-banner"]');
        const qStripOwned = qStrip.getAttribute('data-ag-ws-owned') === 'true'
          && qStrip.getAttribute('data-ag-meter-ui') === 'true';

        const palettes = [
          {
            name: 'stock-dark',
            tone: 'dark',
            vars: {
              '--ag-panel-popover-bg': '#1d1e23',
              '--ag-panel-popover-fg': '#f4f4f6',
              '--ag-panel-inset': '#14171d',
              '--ag-host-accent': '#38bdf8',
              '--ag-host-accent-text': '#09111f'
            }
          },
          {
            name: 'nord-warm-dark',
            tone: 'dark',
            vars: {
              '--ag-panel-popover-bg': '#2e3440',
              '--ag-panel-popover-fg': '#eceff4',
              '--ag-panel-inset': '#262b34',
              '--ag-host-accent': '#88c0d0',
              '--ag-host-accent-text': '#1d2430'
            }
          },
          {
            name: 'stock-light',
            tone: 'light',
            vars: {
              '--ag-panel-popover-bg': '#ffffff',
              '--ag-panel-popover-fg': '#0f172a',
              '--ag-panel-inset': '#f1f5f9',
              '--ag-host-accent': '#facc15',
              '--ag-host-accent-text': '#111827'
            }
          },
          {
            name: 'solarized-warm-light',
            tone: 'light',
            vars: {
              '--ag-panel-popover-bg': '#fdf6e3',
              '--ag-panel-popover-fg': '#2e3c43',
              '--ag-panel-inset': '#eee8d5',
              '--ag-host-accent': '#1a6ba6',
              '--ag-host-accent-text': '#ffffff'
            }
          }
        ];

        const parseRgb = (str) => {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
          if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
          return null;
        };
        const relLum = ([r, g, b]) => {
          const f = (x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrast = (c1, c2) => {
          const a = parseRgb(c1), b = parseRgb(c2);
          if (!a || !b) return 0;
          const l1 = relLum(a), l2 = relLum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };

        document.body.setAttribute('data-ag-lite-mode', 'true');
        const polarityChecks = [];
        for (const p of palettes) {
          document.documentElement.setAttribute('data-ag-popover-tone', p.tone);
          for (const [k, v] of Object.entries(p.vars)) {
            document.documentElement.style.setProperty(k, v);
          }
          window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change', { detail: { tone: p.tone } }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const dialogEl = modal.querySelector('.ag-rehome-dialog');
          const errEl = modal.querySelector('.ag-rehome-error');
          const primBtn = modal.querySelector('.ag-rehome-btn.is-primary');
          const dialogBg = getComputedStyle(dialogEl).backgroundColor;
          const errFg = getComputedStyle(errEl).color;
          const primBg = getComputedStyle(primBtn).backgroundColor;
          const primFg = getComputedStyle(primBtn).color;
          const primTransition = getComputedStyle(primBtn).transitionDuration;
          const qBg = getComputedStyle(qStrip).backgroundColor;
          const qFg = getComputedStyle(qStrip).color;
          polarityChecks.push({
            name: p.name,
            errRatio: contrast(errFg, dialogBg),
            primRatio: contrast(primFg, primBg),
            qStripRatio: contrast(qFg, qBg),
            primTransition
          });
        }
        document.body.removeAttribute('data-ag-lite-mode');

        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        const closedOnEsc = !ctrl.getState().modalOpen;
        const focusRestoredToOpener = document.activeElement === opener;

        await ctrl.openRehomeModal(sid);
        await ctrl.submitActiveRehome();
        const undoBar = document.querySelector('[data-testid="ag-session-rehome-undo-bar"]');
        const undoBarOwned = undoBar.getAttribute('data-ag-ws-owned') === 'true'
          && undoBar.getAttribute('data-ag-meter-ui') === 'true';
        const liftFenceHiddenWhenNotInstalled = !undoBar.querySelector('[data-testid="ag-rehome-lift-fence-btn"]');

        const pill = ctrl.syncOutsideProjectPill({ sessionId: sid, isOutsideOfProject: true });
        const pillOwned = pill.getAttribute('data-ag-ws-owned') === 'true'
          && pill.getAttribute('data-ag-meter-ui') === 'true';

        ctrl.dispose();
        draftsCtrl.dispose();
        return {
          leakedIntoNonSidebarMenu,
          modalOwned,
          focusInsideOnOpen,
          hookInactiveVisible,
          menuVisibleAfterClick,
          modalStillOpenAfterMenuEsc,
          menuClosedAfterEsc,
          failedRoutes,
          qStripOwned,
          polarityChecks,
          closedOnEsc,
          focusRestoredToOpener,
          undoBarOwned,
          liftFenceHiddenWhenNotInstalled,
          pillOwned
        };
      })()`
    });

    const out = evalRes?.result?.value;
    assert.ok(out, 'CDP evaluation must return result object');
    assert.equal(out.leakedIntoNonSidebarMenu, false);
    assert.equal(out.modalOwned, true);
    assert.equal(out.focusInsideOnOpen, true);
    assert.equal(out.hookInactiveVisible, true);
    assert.equal(out.menuVisibleAfterClick, true);
    assert.equal(out.modalStillOpenAfterMenuEsc, true);
    assert.equal(out.menuClosedAfterEsc, true);
    assert.deepEqual(out.failedRoutes, ['/c/_new', '/c/70000012-1111-4111-8111-111111111111']);
    assert.equal(out.qStripOwned, true);
    assert.equal(out.closedOnEsc, true);
    assert.equal(out.focusRestoredToOpener, true);
    assert.equal(out.undoBarOwned, true);
    assert.equal(out.liftFenceHiddenWhenNotInstalled, true);
    assert.equal(out.pillOwned, true);
    assert.equal(out.polarityChecks.length, 4);
    for (const p of out.polarityChecks) {
      assert.ok(
        p.errRatio >= 4.5,
        `${p.name} error contrast must be >= 4.5:1 (got ${p.errRatio.toFixed(2)})`
      );
      assert.ok(
        p.primRatio >= 4.5,
        `${p.name} primary btn contrast must be >= 4.5:1 (got ${p.primRatio.toFixed(2)})`
      );
      assert.ok(
        p.qStripRatio >= 4.5,
        `${p.name} quarantine banner contrast must be >= 4.5:1 (got ${p.qStripRatio.toFixed(2)})`
      );
      assert.equal(p.primTransition, '0s', `${p.name} liteMode must disable button transitions`);
    }
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      proc?.kill('SIGKILL');
    } catch {}
    try {
      server.close();
    } catch {}
  }

  assert.equal(
    sessionRehomeUi
      .buildSessionRehomeCss()
      .includes('-webkit-app-region:no-drag;app-region:no-drag;'),
    true
  );
  assert.equal(typeof composerDraftsUi.createComposerDraftsController, 'function');
});
