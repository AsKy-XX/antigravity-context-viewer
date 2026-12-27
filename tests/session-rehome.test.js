'use strict';

process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const protoPatch = require('../lib/proto-patch');
const rehomeDrivers = require('../lib/rehome-drivers');
const rehomeMod = require('../lib/meter-session-rehome');
const localApi = require('../lib/local-api');
const collectorMod = require('../lib/meter-collector');
const batchMod = require('../lib/meter-session-batch');
const searchIdxMod = require('../lib/meter-session-search-index');
const bookmarksMod = require('../lib/meter-session-bookmarks');
const storageMod = require('../lib/meter-storage');
const { createIdeBridge } = require('../lib/ide-bridge');
const { createLiveRequestHandler } = require('../lib/live-host');
const autoGuardHook = require('../autoguard/auto_guard_hook');
const sessionRehomeUi = require('../src/renderer/session-rehome-ui');
const composerDraftsUi = require('../src/renderer/composer-drafts');

function makeSandbox(t, prefix = 'acv-rehome-') {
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
  const projectC = path.join(root, 'workspace-gamma');
  const projectB2 = path.join(root, 'workspace-beta-extra');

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
    projectB,
    projectC,
    projectB2
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }

  // Init lightweight .git metadata in projectB for git root probing.
  fs.mkdirSync(path.join(projectB, '.git'), { recursive: true });
  fs.writeFileSync(path.join(projectB, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  fs.writeFileSync(
    path.join(projectB, '.git', 'config'),
    '[remote "origin"]\n\turl = https://example.com/org/beta.git\n',
    'utf8'
  );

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
  const uriB2 = protoPatch.buildDualFileUrisFromCanonicalPath(
    fs.realpathSync(projectB2)
  ).folderUriEncoded;
  const uriC = protoPatch.buildDualFileUrisFromCanonicalPath(
    fs.realpathSync(projectC)
  ).folderUriEncoded;

  const writeProjectJson = (id, name, folderUris, extra = {}) => {
    const doc = {
      id,
      name,
      backendType: extra.backendType || 'local',
      projectResources: {
        resources: folderUris.map((u) => ({ folderUri: u }))
      },
      ...(extra.permissionGrants !== undefined ? { permissionGrants: extra.permissionGrants } : {}),
      ...(extra.trustLevel !== undefined ? { trustLevel: extra.trustLevel } : {})
    };
    fs.writeFileSync(
      path.join(projectsConfigDir, `${id}.json`),
      JSON.stringify(doc, null, 2),
      'utf8'
    );
    return doc;
  };

  writeProjectJson('proj-alpha', 'Alpha', [uriA]);
  writeProjectJson('proj-beta', 'Beta', [uriB]);
  writeProjectJson('proj-beta-multi', 'Beta Multi', [uriB, uriB2]);
  writeProjectJson('proj-gamma', 'Gamma', [uriC]);
  writeProjectJson('proj-virtual', 'Swarm Virtual Board', []);
  writeProjectJson('proj-high-trust', 'AutoExec High Trust', [uriC], {
    permissionGrants: { autoApprove: true }
  });

  const createConvDb = (
    cascadeId,
    {
      projectId = protoPatch.OUTSIDE_OF_PROJECT_ID,
      workspacePaths = [],
      steps = [],
      unknownField99 = null,
      environmentId = '',
      memorySnapshot = null,
      parentId = '',
      rootId = '',
      nestingDepth = 0,
      title = 'Sample Session',
      status = 'CASCADE_RUN_STATUS_IDLE'
    } = {}
  ) => {
    const dbPath = path.join(agDir, 'conversations', `${cascadeId}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE trajectory_meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
      CREATE TABLE steps (step_index INTEGER PRIMARY KEY, data BLOB);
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
      for (const w of wsTargets)
        metaChunks.push(
          protoPatch.encodeFieldBytes(1, protoPatch.encodeCortexWorkspaceMetadata(w))
        );
      for (const w of wsTargets)
        metaChunks.push(protoPatch.encodeFieldString(7, w.folderUriEncoded));
    }
    if (parentId) metaChunks.push(protoPatch.encodeFieldString(5, parentId));
    if (rootId) metaChunks.push(protoPatch.encodeFieldString(6, rootId));
    if (nestingDepth > 0) metaChunks.push(protoPatch.encodeFieldVarint(17, nestingDepth));
    metaChunks.push(protoPatch.encodeFieldString(18, projectId));
    if (environmentId) metaChunks.push(protoPatch.encodeFieldString(19, environmentId));
    if (memorySnapshot) metaChunks.push(protoPatch.encodeFieldString(26, memorySnapshot));
    if (unknownField99)
      metaChunks.push(protoPatch.encodeFieldBytes(99, Buffer.from(unknownField99, 'utf8')));

    const metaBlob = Buffer.concat(metaChunks);
    db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run(
      'main',
      metaBlob
    );

    const insertStep = db.prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)');
    steps.forEach((s, idx) => {
      insertStep.run(idx, Buffer.from(typeof s === 'string' ? s : JSON.stringify(s), 'utf8'));
    });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();

    // Insert corresponding summary row into conversation_summaries.db
    const sumChunks = [
      protoPatch.encodeFieldString(1, title),
      protoPatch.encodeFieldVarint(2, steps.length),
      protoPatch.encodeFieldBytes(3, protoPatch.encodeTimestampProto(1766000000n, 1000))
    ];
    if (projectId !== protoPatch.OUTSIDE_OF_PROJECT_ID) {
      for (const w of wsTargets)
        sumChunks.push(protoPatch.encodeFieldBytes(9, protoPatch.encodeCortexWorkspaceMetadata(w)));
    }
    sumChunks.push(protoPatch.encodeFieldString(17, projectId));
    if (unknownField99)
      sumChunks.push(protoPatch.encodeFieldBytes(99, Buffer.from(unknownField99, 'utf8')));
    const rawSummary = Buffer.concat(sumChunks);

    const sdbWrite = new DatabaseSync(summariesDbPath);
    sdbWrite
      .prepare(
        `
      INSERT OR REPLACE INTO conversation_summaries
      (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, parent_conversation_id, nesting_depth, raw_summary)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `
      )
      .run(
        cascadeId,
        title,
        'preview',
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

  // Mock LS API simulating real ConnectRPC behavior (including async summary write-through debounce).
  const createMockLsApi = (cfg = {}) => {
    const rpcCalls = [];
    const trajectoryStatusOverrides = cfg.statusOverrides || {};
    const debounceDelayMs =
      cfg.writeThroughDelayMs !== undefined ? Number(cfg.writeThroughDelayMs) : 20;
    const createdIds = [];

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
        const ov = trajectoryStatusOverrides[cid] || {};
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
      rpcCalls,
      createdIds,
      async call(method, body = {}) {
        rpcCalls.push({ kind: 'json', method, body });
        if (method === 'GetCascadeTrajectory') {
          throw new Error(
            'OBSERVATION_EFFECT_VIOLATION: GetCascadeTrajectory must never be called during preflight'
          );
        }
        if (method === 'ListProjects') {
          const files = fs.readdirSync(projectsConfigDir).filter((f) => f.endsWith('.json'));
          return { projectIds: files.map((f) => f.slice(0, -5)) };
        }
        if (method === 'ReadProject') {
          const p = path.join(projectsConfigDir, `${body.id}.json`);
          if (!fs.existsSync(p)) throw new Error('HTTP 404: not found');
          return { project: JSON.parse(fs.readFileSync(p, 'utf8')) };
        }
        if (method === 'GetProjectTrustStatus') {
          // Reproduce Stage 0 P14 finding: host returns isProjectTrusted=true even for outside-of-project!
          return { isProjectTrusted: true };
        }
        if (method === 'GetAllCascadeTrajectories') {
          return { trajectorySummaries: readAllSummariesFromDb() };
        }
        if (method === 'StartCascade') {
          assert.equal(body.source, 1, 'StartCascade must pass source: 1');
          assert.equal(body.trajectoryType, 4, 'StartCascade must pass trajectoryType: 4');
          const newId = crypto.randomUUID();
          createdIds.push(newId);
          const pid = body?.projectEnvConfig?.projectId || protoPatch.OUTSIDE_OF_PROJECT_ID;
          createConvDb(newId, { projectId: pid, steps: [], title: 'New Native Session' });
          return { cascadeId: newId };
        }
        if (method === 'DeleteCascadeTrajectory') {
          if (cfg.failDeleteStub) throw new Error('HTTP 500: simulated delete failure');
          return {};
        }
        return {};
      },
      async callBinary(method, reqBuf) {
        rpcCalls.push({ kind: 'binary', method, byteLength: reqBuf.length });
        if (cfg.failBinaryPush) {
          const err = new Error('HTTP 503: simulated LS binary down');
          err.status = 503;
          throw err;
        }
        if (method === 'JetboxWriteSummary') {
          const entries = protoPatch.parseRawTlvEntries(reqBuf);
          const cid = entries.find((e) => e.fieldNumber === 1)?.valueBytes?.toString('utf8') || '';
          const summaryBuf =
            entries.find((e) => e.fieldNumber === 2)?.valueBytes || Buffer.alloc(0);
          const parsedSum = protoPatch.inspectRawSummaryBlob(summaryBuf);

          const applyWrite = () => {
            if (cfg.ignoreSummaryWriteForHotSimulation) return;
            const s = new DatabaseSync(summariesDbPath);
            const wsUris =
              parsedSum.projectId === protoPatch.OUTSIDE_OF_PROJECT_ID
                ? ''
                : JSON.stringify(parsedSum.workspaces.map((w) => w.workspaceFolderAbsoluteUri));
            s.prepare(
              `
              INSERT OR REPLACE INTO conversation_summaries
              (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, raw_summary)
              VALUES (?, ?, 'preview', ?, ?, ?, 'CASCADE_RUN_STATUS_IDLE', 0, ?)
            `
            ).run(
              cid,
              parsedSum.title || 'Updated',
              wsUris,
              parsedSum.projectId,
              parsedSum.stepCount,
              summaryBuf
            );
            s.close();
          };

          if (debounceDelayMs > 0) {
            const tm = setTimeout(() => {
              pendingTimers.delete(tm);
              try {
                applyWrite();
              } catch {}
            }, debounceDelayMs);
            tm.unref?.();
            pendingTimers.add(tm);
          } else {
            applyWrite();
          }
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

  return {
    root,
    homeDir,
    agDir,
    projectsConfigDir,
    stateDir,
    settingsDir,
    autoGuardStateDir,
    summariesDbPath,
    projectA,
    projectB,
    projectB2,
    projectC,
    uriA,
    uriB,
    uriB2,
    uriC,
    writeProjectJson,
    createConvDb,
    createMockLsApi,
    baseOpts: {
      homeDir,
      agDir,
      projectsConfigDir,
      stateDir,
      settingsDir,
      autoGuardStateDir,
      inlineSqlite: true,
      noCanaryCache: true,
      verifyPollIntervalMs: 15,
      verifyTimeoutMs: 600,
      minFreeDiskBytes: 0
    }
  };
}

test('1. WireSafeProtoPatcher preserves unknown fields byte-for-byte, strips f19/f26, and rejects malformed wire streams', (t) => {
  const sb = makeSandbox(t, 'acv-proto-');
  const wsB = protoPatch.normalizeWorkspaceUriPair(sb.projectB, { homeDir: sb.homeDir });
  const wsB2 = protoPatch.normalizeWorkspaceUriPair(sb.projectB2, { homeDir: sb.homeDir });

  // Build original metadata blob with f1, f5(parent), f6(root), f7, f17(depth), f18, f19(env), f26(mem), and unknown f99(bytes)+f205(varint)+f206(fixed32)+f207(fixed64).
  const f206Tag = protoPatch.encodeVarint((206n << 3n) | 5n);
  const f206Raw = Buffer.concat([f206Tag, Buffer.from([0x11, 0x22, 0x33, 0x44])]);
  const f207Tag = protoPatch.encodeVarint((207n << 3n) | 1n);
  const f207Raw = Buffer.concat([f207Tag, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])]);
  const f99Raw = protoPatch.encodeFieldBytes(
    99,
    Buffer.from('unknown-future-host-payload-v99', 'utf8')
  );
  const f205Raw = protoPatch.encodeFieldVarint(205, 987654321n);

  const origBlob = Buffer.concat([
    protoPatch.encodeFieldString(5, 'parent-uuid-001'),
    protoPatch.encodeFieldString(6, 'root-uuid-001'),
    protoPatch.encodeFieldVarint(17, 2),
    protoPatch.encodeFieldString(18, 'proj-alpha'),
    protoPatch.encodeFieldString(19, 'legacy-worktree-env'),
    protoPatch.encodeFieldString(26, 'legacy-memory-snapshot-secret'),
    f99Raw,
    f205Raw,
    f206Raw,
    f207Raw
  ]);

  const patchedMulti = protoPatch.patchTrajectoryMetadataBlob(origBlob, {
    targetProjectId: 'proj-beta-multi',
    workspaceTargets: [wsB, wsB2],
    isOutsideOfProject: false
  });
  const parsedMulti = protoPatch.inspectTrajectoryMetadataBlob(patchedMulti);
  assert.equal(parsedMulti.projectId, 'proj-beta-multi');
  assert.equal(parsedMulti.environmentId, '');
  assert.equal(parsedMulti.hasMemorySnapshot, false);
  assert.equal(parsedMulti.parentConversationId, 'parent-uuid-001');
  assert.equal(parsedMulti.rootConversationId, 'root-uuid-001');
  assert.equal(parsedMulti.nestingDepth, 2);
  assert.deepEqual(parsedMulti.workspaceUris, [wsB.folderUriEncoded, wsB2.folderUriEncoded]);
  assert.equal(parsedMulti.workspaces.length, 2);

  // Unknown fields must survive byte-for-byte.
  const entries = protoPatch.parseRawTlvEntries(patchedMulti);
  assert.ok(entries.find((e) => e.fieldNumber === 99)?.rawBytes.equals(f99Raw));
  assert.ok(entries.find((e) => e.fieldNumber === 205)?.rawBytes.equals(f205Raw));
  assert.ok(entries.find((e) => e.fieldNumber === 206)?.rawBytes.equals(f206Raw));
  assert.ok(entries.find((e) => e.fieldNumber === 207)?.rawBytes.equals(f207Raw));

  // Reverse rehome to outside-of-project: f18="outside-of-project", zero f1/f7.
  const patchedOut = protoPatch.patchTrajectoryMetadataBlob(patchedMulti, {
    targetProjectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    workspaceTargets: [],
    isOutsideOfProject: true
  });
  const parsedOut = protoPatch.inspectTrajectoryMetadataBlob(patchedOut);
  assert.equal(parsedOut.projectId, protoPatch.OUTSIDE_OF_PROJECT_ID);
  assert.equal(parsedOut.workspaceUris.length, 0);
  assert.equal(parsedOut.workspaces.length, 0);
  assert.ok(
    protoPatch
      .parseRawTlvEntries(patchedOut)
      .find((e) => e.fieldNumber === 99)
      ?.rawBytes.equals(f99Raw)
  );

  // Malformed protobuf streams must throw deterministically.
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x0b])), {
    code: 'ERR_PROTO_UNSUPPORTED_WIRE_TYPE'
  }); // wireType=3
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x0c])), {
    code: 'ERR_PROTO_UNSUPPORTED_WIRE_TYPE'
  }); // wireType=4
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x0e])), {
    code: 'ERR_PROTO_UNSUPPORTED_WIRE_TYPE'
  }); // wireType=6
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x0f])), {
    code: 'ERR_PROTO_UNSUPPORTED_WIRE_TYPE'
  }); // wireType=7
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x12, 0x10, 0x41, 0x42])), {
    code: 'ERR_PROTO_TRUNCATED'
  });
  assert.throws(() => protoPatch.parseRawTlvEntries(Buffer.from([0x00, 0x01])), {
    code: 'ERR_PROTO_INVALID_FIELD_NUMBER'
  });
  assert.throws(
    () =>
      protoPatch.parseRawTlvEntries(
        Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01])
      ),
    { code: 'ERR_PROTO_VARINT_OVERFLOW' }
  );
});

test('2. Dual URI normalization, Git metadata detection, and forbidden/8.3/symlink path guards (G-13)', (t) => {
  const sb = makeSandbox(t, 'acv-uri-');
  const unicodeDir = path.join(sb.root, '中文项目 space');
  fs.mkdirSync(unicodeDir, { recursive: true });

  const pair = protoPatch.normalizeWorkspaceUriPair(unicodeDir, { homeDir: sb.homeDir });
  assert.equal(fs.realpathSync(pair.canonicalRealPath), fs.realpathSync(unicodeDir));
  assert.ok(pair.folderUriEncoded.startsWith('file:///'));
  assert.ok(pair.workspaceFolderAbsoluteUri.startsWith('file:///'));
  if (process.platform === 'win32') {
    assert.match(pair.folderUriEncoded, /^file:\/\/\/[a-z]%3A\//);
    assert.match(pair.workspaceFolderAbsoluteUri, /^file:\/\/\/[a-z]:\//);
  }

  const gitMeta = protoPatch.detectGitMetadataForDir(sb.projectB);
  assert.equal(gitMeta.isGitRepo, true);
  assert.equal(gitMeta.branch, 'main');
  assert.equal(gitMeta.originUrl, 'https://example.com/org/beta.git');

  // Forbidden paths must be rejected.
  assert.throws(
    () => protoPatch.normalizeWorkspaceUriPair('ssh://host/repo', { homeDir: sb.homeDir }),
    { code: 'ERR_REHOME_UNSUPPORTED_ENV' }
  );
  assert.throws(() => protoPatch.normalizeWorkspaceUriPair(sb.homeDir, { homeDir: sb.homeDir }), {
    code: 'ERR_REHOME_FORBIDDEN_PATH'
  });
  const sshDir = path.join(sb.homeDir, '.ssh');
  fs.mkdirSync(sshDir, { recursive: true });
  assert.throws(() => protoPatch.normalizeWorkspaceUriPair(sshDir, { homeDir: sb.homeDir }), {
    code: 'ERR_REHOME_FORBIDDEN_PATH'
  });
  assert.throws(
    () =>
      protoPatch.normalizeWorkspaceUriPair(path.join(sb.homeDir, '.gemini'), {
        homeDir: sb.homeDir
      }),
    { code: 'ERR_REHOME_FORBIDDEN_PATH' }
  );
  if (process.platform === 'win32') {
    assert.throws(
      () =>
        protoPatch.normalizeWorkspaceUriPair('C:\\', {
          homeDir: sb.homeDir,
          requireExisting: false
        }),
      { code: 'ERR_REHOME_FORBIDDEN_PATH' }
    );
    assert.throws(
      () =>
        protoPatch.normalizeWorkspaceUriPair('C:\\PROGRA~1\\foo', {
          homeDir: sb.homeDir,
          requireExisting: false
        }),
      { code: 'ERR_REHOME_FORBIDDEN_PATH' }
    );
  }
  // Symlink/junction pointing to forbidden sensitive directory must be rejected via realpath check.
  assert.throws(
    () =>
      protoPatch.normalizeWorkspaceUriPair(sb.projectA, {
        homeDir: sb.homeDir,
        realpathSync: () => sshDir
      }),
    { code: 'ERR_REHOME_FORBIDDEN_PATH' }
  );
});

test('3. local-api.js callBinary sends application/proto, parses JSON error bodies, and retries on 401/403 CSRF rotation', async (t) => {
  let activeCsrf = 'csrf-v1';
  let seenHeaders = null;
  let binaryCalls = 0;

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(
        `<script>window.__APP_CONFIG__ = ${JSON.stringify({ csrfToken: activeCsrf })};</script>`
      );
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyBuf = Buffer.concat(chunks);
      seenHeaders = req.headers;
      if (req.url.endsWith('/FailJsonError')) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'aborted', message: 'concurrent_summary_conflict' }));
        return;
      }
      binaryCalls += 1;
      if (req.headers['x-codeium-csrf-token'] !== 'csrf-v2') {
        activeCsrf = 'csrf-v2'; // rotate token on host so forced refresh picks up csrf-v2
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'unauthenticated', message: 'csrf expired' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/proto' });
      res.end(bodyBuf); // echo exact binary bytes back
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const client = await localApi.connectOrigin(origin, null, [origin], {});

  const payload = protoPatch.encodeJetboxWriteSummaryRequest(
    '11111111-1111-4111-8111-111111111111',
    protoPatch.encodeFieldBytes(99, Buffer.from('binary-f99-intact', 'utf8'))
  );
  const respBuf = await client.callBinary('JetboxWriteSummary', payload);
  assert.equal(
    binaryCalls,
    2,
    'should rotate CSRF token via refreshLocalLsCsrfToken and retry once on 401'
  );
  assert.equal(seenHeaders['content-type'], 'application/proto');
  assert.equal(seenHeaders['connect-protocol-version'], '1');
  assert.ok(Buffer.isBuffer(respBuf));
  assert.ok(respBuf.equals(payload), 'unknown binary bytes must round-trip untouched');

  await assert.rejects(
    () => client.callBinary('FailJsonError', payload),
    (err) =>
      err &&
      err.status === 409 &&
      err.connectCode === 'aborted' &&
      err.connectMessage === 'concurrent_summary_conflict'
  );
});

test('4. Three-source BFS transitive closure (parents, annotations side_question, conv.db f5/f6, cycle guard) & subagent root block', async (t) => {
  const sb = makeSandbox(t, 'acv-closure-');
  const rootId = '11111111-1111-4111-8111-111111111101';
  const child1 = '11111111-1111-4111-8111-111111111102';
  const grandChild = '11111111-1111-4111-8111-111111111103';
  const sideQ = '11111111-1111-4111-8111-111111111104';

  sb.createConvDb(rootId, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'root' } }]
  });
  sb.createConvDb(child1, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    parentId: rootId,
    rootId,
    nestingDepth: 1
  });
  sb.createConvDb(grandChild, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    parentId: child1,
    rootId,
    nestingDepth: 2
  });
  sb.createConvDb(sideQ, { projectId: 'proj-alpha', workspacePaths: [sb.projectA] });

  // Annotations side_question + deliberate cycle sideQ -> rootId to verify cycle guard.
  fs.writeFileSync(
    path.join(sb.agDir, 'annotations', `${rootId}.pbtxt`),
    `side_question_cascade_ids: "${sideQ}"\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(sb.agDir, 'annotations', `${sideQ}.pbtxt`),
    `side_question_cascade_ids: "${rootId}"\n`,
    'utf8'
  );

  const dirs = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  const closure = await rehomeMod.computeSessionClosure(rootId, dirs, sb.baseOpts);
  assert.deepEqual(new Set(closure.closureIds), new Set([rootId, child1, grandChild, sideQ]));
  assert.equal(closure.closureIds.length, 4);

  // Attempting to preflight a child subagent while parent exists must fail with ERR_REHOME_SUBAGENT_ROOT_REQUIRED.
  const lsApi = sb.createMockLsApi();
  const childPreflight = await rehomeMod.handleRehomePreflight(
    { sessionId: child1, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(childPreflight.ok, false);
  assert.equal(childPreflight.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_SUBAGENT_ROOT_REQUIRED);
});

test('5. PreToolUse former-workspace write fence (G-08): write_file, run_command Cwd, Monorepo deepest-prefix, session-scoped, and lift', async (t) => {
  const sb = makeSandbox(t, 'acv-fence-');
  const monoRoot = path.join(sb.root, 'monorepo');
  const pkgActive = path.join(monoRoot, 'packages', 'active-pkg');
  const pkgFormerSibling = path.join(monoRoot, 'packages', 'other-pkg');
  fs.mkdirSync(pkgActive, { recursive: true });
  fs.mkdirSync(pkgFormerSibling, { recursive: true });

  const cid = '22222222-2222-4222-8222-222222222201';
  const quarantinePath = path.join(sb.autoGuardStateDir, autoGuardHook.REHOME_QUARANTINE_FILENAME);
  fs.writeFileSync(
    quarantinePath,
    JSON.stringify({
      version: 1,
      entries: {
        [cid]: {
          txId: 'rh_test_fence',
          formerWorkspaceRoots: [fs.realpathSync(sb.projectA), fs.realpathSync(monoRoot)],
          activeWorkspaceRoots: [fs.realpathSync(sb.projectB), fs.realpathSync(pkgActive)],
          createdAt: new Date().toISOString(),
          liftedAt: null,
          liftedReason: null
        }
      }
    }),
    'utf8'
  );

  const hookCfg = {
    enabled: true,
    mode: 'smart',
    protectOutsideWorkspace: true,
    stateDir: sb.autoGuardStateDir
  };

  // 1) write_file into former project A is deterministically denied (even above workspace_file).
  const resWriteOld = autoGuardHook.evaluateToolCallPure(
    {
      conversationId: cid,
      workspacePaths: [sb.projectB],
      toolCall: { name: 'write_file', args: { Path: path.join(sb.projectA, 'index.js') } }
    },
    hookCfg
  );
  assert.equal(resWriteOld.decision, 'deny');
  assert.equal(resWriteOld.source, 'rehome_quarantine');

  // 2) run_command with Cwd pointing to former project A is denied even for allowlisted git status.
  const resCmdOldCwd = autoGuardHook.evaluateToolCallPure(
    {
      conversationId: cid,
      workspacePaths: [sb.projectB],
      toolCall: { name: 'run_command', args: { CommandLine: 'git status', Cwd: sb.projectA } }
    },
    hookCfg
  );
  assert.equal(resCmdOldCwd.decision, 'deny');
  assert.equal(resCmdOldCwd.source, 'rehome_quarantine');

  // 3) Monorepo deepest-prefix: active child pkgActive is allowed, sibling pkgFormerSibling is denied.
  const resMonoActive = autoGuardHook.evaluateToolCallPure(
    {
      conversationId: cid,
      workspacePaths: [pkgActive],
      toolCall: { name: 'write_file', args: { Path: path.join(pkgActive, 'mod.js') } }
    },
    hookCfg
  );
  assert.equal(resMonoActive.decision, 'auto_approve');

  const resMonoSibling = autoGuardHook.evaluateToolCallPure(
    {
      conversationId: cid,
      workspacePaths: [pkgActive],
      toolCall: { name: 'write_file', args: { Path: path.join(pkgFormerSibling, 'mod.js') } }
    },
    hookCfg
  );
  assert.equal(resMonoSibling.decision, 'deny');
  assert.equal(resMonoSibling.source, 'rehome_quarantine');

  // 4) Unrelated session or missing conversationId is NEVER falsely blocked.
  const resNoCid = autoGuardHook.evaluateToolCallPure(
    {
      workspacePaths: [sb.projectA],
      toolCall: { name: 'write_file', args: { Path: path.join(sb.projectA, 'ok.js') } }
    },
    hookCfg
  );
  assert.equal(resNoCid.decision, 'auto_approve');

  // 5) Lifting quarantine via rehome_quarantine_lift unblocks former workspace writes.
  const liftRes = await rehomeMod.handleRehomeQuarantineLift(
    { sessionId: cid, reason: 'manual_override' },
    sb.baseOpts
  );
  assert.equal(liftRes.ok, true);
  assert.equal(liftRes.existed, true);
  const resAfterLift = autoGuardHook.evaluateToolCallPure(
    {
      conversationId: cid,
      workspacePaths: [sb.projectA],
      toolCall: { name: 'write_file', args: { Path: path.join(sb.projectA, 'index.js') } }
    },
    hookCfg
  );
  assert.equal(resAfterLift.decision, 'auto_approve');
});

test('6. Preflight safety gates: P8 zero GetCascadeTrajectory, same-project, virtual project, trust escalation, Fail-Closed timeout & TOCTOU', async (t) => {
  const sb = makeSandbox(t, 'acv-gates-');
  const cid = '33333333-3333-4333-8333-333333333301';
  sb.createConvDb(cid, {
    projectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    steps: [{ userInput: { userResponse: 'Discuss architecture plan' } }]
  });
  const lsApi = sb.createMockLsApi();

  // Same project check.
  const sameRes = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: protoPatch.OUTSIDE_OF_PROJECT_ID },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(sameRes.ok, false);
  assert.equal(sameRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_SAME_PROJECT);

  // Virtual 0-folderUri project blocks Lane B.
  const virtRes = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-virtual' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(virtRes.ok, true);
  assert.equal(virtRes.blockedCode, rehomeMod.REHOME_ERRORS.ERR_REHOME_TARGET_NO_LOCAL_FOLDER);
  assert.equal(virtRes.recommendedLane, 'C1');
  assert.deepEqual(virtRes.allowedLanes, ['C1']);

  // Trust monotonicity: outside-of-project -> high autoApprove project blocks in-place despite GetProjectTrustStatus returning true!
  const escRes = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-high-trust' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(escRes.ok, true);
  assert.equal(escRes.trustCheck.allowedInPlace, false);
  assert.equal(escRes.blockedCode, rehomeMod.REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION);
  assert.equal(escRes.recommendedLane, 'C1');
  const blockedCommit = await rehomeMod.handleRehomeCommit(
    { confirmToken: escRes.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(blockedCommit.ok, false);
  assert.equal(blockedCommit.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION);

  // Large-session scan budget exceeded -> High Risk advisory + G-08 fence, while preserving Lane B (never force-stripping history to C1).
  const timeoutRes = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi, riskScanMaxBytes: 5 }
  );
  assert.equal(timeoutRes.ok, true);
  assert.equal(timeoutRes.riskReport.timedOut, true);
  assert.equal(timeoutRes.riskReport.level, 'high');
  assert.equal(timeoutRes.recommendedLane, 'B');
  assert.ok(timeoutRes.allowedLanes.includes('B'));
  assert.ok(timeoutRes.allowedLanes.includes('C1'));

  // Verify Stage 0 P8 invariant: zero GetCascadeTrajectory calls across all preflights.
  assert.equal(lsApi.rpcCalls.filter((c) => c.method === 'GetCascadeTrajectory').length, 0);

  // TOCTOU expiration & state drift.
  let fakeNow = 1000000;
  const tokRes = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi, now: () => fakeNow, tokenTtlMs: 500 }
  );
  assert.equal(tokRes.ok, true);
  fakeNow += 1000;
  const expiredRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: tokRes.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi, now: () => fakeNow }
  );
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_TOKEN_EXPIRED);

  // State drift: mutate DB between preflight and commit.
  const driftPref = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const db = new DatabaseSync(path.join(sb.agDir, 'conversations', `${cid}.db`));
  db.prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)').run(
    1,
    Buffer.from('new-turn-during-preflight', 'utf8')
  );
  db.close();
  const driftRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: driftPref.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(driftRes.ok, false);
  assert.equal(driftRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_STATE_DRIFT);
});

test('7. Lane B cold in-place rehome end-to-end: zero asset loss, unknown f99 survival, f26 strip, legacy fake binding cleanup, search/WAL/memory linkage', async (t) => {
  const sb = makeSandbox(t, 'acv-lane-b-');
  const cid = '44444444-4444-4444-8444-444444444401';
  const origSteps = [
    { userInput: { userResponse: 'Help outline the feature' } },
    { assistantResponse: { text: 'Sure, here is the plan.' } }
  ];
  sb.createConvDb(cid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: origSteps,
    unknownField99: 'keep-me-through-rehome',
    memorySnapshot: 'old-project-memory-blob',
    title: 'Alpha Cold Chat'
  });

  // Populate host brain/ artifacts, legacy plugin fake workspace.json, non-plugin metadata.json, composer draft, bookmarks, search index.
  const brainDir = path.join(sb.agDir, 'brain', cid);
  fs.mkdirSync(path.join(brainDir, '.system_generated', 'logs'), { recursive: true });
  const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
  fs.writeFileSync(
    transcriptPath,
    JSON.stringify({ role: 'user', text: 'Help outline the feature' }) + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(brainDir, 'artifact.md'), '# Important Artifact\n', 'utf8');
  fs.writeFileSync(
    path.join(brainDir, 'workspace.json'),
    JSON.stringify({
      migratedAt: '2026-01-01T00:00:00.000Z',
      previousProjectUri: sb.uriA,
      projectUri: sb.uriA
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(brainDir, 'metadata.json'),
    JSON.stringify({ userOwned: true }),
    'utf8'
  );

  // Save a composer draft for cid.
  collectorMod.handleComposerDraftsAction(
    { action: 'save', scopeKey: cid, text: 'run ./scripts/deploy.sh', updatedAt: Date.now() },
    { agDir: sb.settingsDir }
  );

  // Build search index entry with old workspaceHint.
  const searchDisp = searchIdxMod.createSessionSearchDispatcher({
    stateDir: sb.stateDir,
    appDataDirs: [sb.agDir],
    autoIndex: false
  });
  await searchDisp.index.indexSession({
    cascadeId: cid,
    transcriptPath,
    projectName: 'Alpha',
    projectPath: sb.projectA
  });
  assert.equal(searchDisp.index.getSession(cid).projectName, 'Alpha');

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 40 });
  const preflight = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta-multi' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preflight.ok, true);
  assert.equal(preflight.recommendedLane, 'B');
  assert.equal(preflight.warmthHint, 'cold');

  const diskSigBefore = await collectorMod.computeTokenHistoryDiskStateAsync({
    agDir: sb.agDir,
    agCliDir: sb.agDir
  });

  const commit = await rehomeMod.handleRehomeCommit(
    { confirmToken: preflight.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi, searchDispatcher: searchDisp }
  );
  assert.equal(commit.ok, true, commit.error);
  assert.equal(commit.state, 'COMMITTED');
  assert.equal(commit.laneUsed, 'B');
  assert.equal(commit.draftQuarantined, true);
  assert.equal(commit.quarantinedDraftText, 'run ./scripts/deploy.sh');
  assert.equal(commit.cleanedLegacyBindings.length, 1);

  // Verify conv.db: project updated to proj-beta-multi (2 dirs), steps untouched, f99 intact, f26 stripped.
  const dbCheck = rehomeDrivers.runSqliteTaskSync({
    op: 'inspect_conv_db',
    dbPath: path.join(sb.agDir, 'conversations', `${cid}.db`)
  });
  assert.equal(dbCheck.stepCount, 2);
  const metaBuf = Buffer.from(dbCheck.metadataRows[0].blobHex, 'hex');
  const parsedMeta = protoPatch.inspectTrajectoryMetadataBlob(metaBuf);
  assert.equal(parsedMeta.projectId, 'proj-beta-multi');
  assert.equal(parsedMeta.workspaces.length, 2);
  assert.equal(parsedMeta.hasMemorySnapshot, false);
  assert.equal(
    protoPatch
      .parseRawTlvEntries(metaBuf)
      .find((e) => e.fieldNumber === 99)
      ?.valueBytes?.toString('utf8'),
    'keep-me-through-rehome'
  );

  // Verify host brain artifact & non-plugin metadata.json untouched; legacy fake workspace.json backed up & removed.
  assert.equal(
    fs.readFileSync(path.join(brainDir, 'artifact.md'), 'utf8'),
    '# Important Artifact\n'
  );
  assert.equal(fs.existsSync(path.join(brainDir, 'metadata.json')), true);
  assert.equal(fs.existsSync(path.join(brainDir, 'workspace.json')), false);
  assert.equal(fs.existsSync(commit.cleanedLegacyBindings[0].backupPath), true);

  // Verify search index refreshed authoritatively to Beta Multi.
  assert.equal(searchDisp.index.getSession(cid).projectName, 'Beta Multi');

  // Verify rehomeFloorBySession persisted & preserved across normal batchMeta writes.
  const metaDoc = batchMod.loadBatchMetaSync(sb.stateDir, fs, { stateDir: sb.stateDir });
  assert.ok(metaDoc.rehomeFloorBySession[cid] > 0);
  batchMod.batchSetPinned(
    { sessionIds: [cid], pinned: true },
    { stateDir: sb.stateDir, appDataDirs: [sb.agDir] }
  );
  const metaAfterPin = batchMod.loadBatchMetaSync(sb.stateDir, fs, { stateDir: sb.stateDir });
  assert.equal(metaAfterPin.rehomeFloorBySession[cid], metaDoc.rehomeFloorBySession[cid]);

  // Verify computeTokenHistoryDiskStateAsync reflects conversation_summaries.db / -wal changes.
  const diskSigAfter = await collectorMod.computeTokenHistoryDiskStateAsync({
    agDir: sb.agDir,
    agCliDir: sb.agDir
  });
  assert.notEqual(diskSigAfter.sig, diskSigBefore.sig);
});

test('8. Fault injection across all 5 breakpoints triggers atomic row-level rollback and ROLLBACK_PENDING_SUMMARY_SYNC recovery', async (t) => {
  const breakpoints = [
    'AFTER_BACKUP',
    'MID_DB_WRITE',
    'AFTER_DB_BEFORE_RPC',
    'AFTER_RPC_VERIFY_FAIL'
  ];
  for (const bp of breakpoints) {
    const sb = makeSandbox(t, `acv-fault-${bp.toLowerCase()}-`);
    const cid = '55555555-5555-4555-8555-555555555501';
    const created = sb.createConvDb(cid, {
      projectId: 'proj-alpha',
      workspacePaths: [sb.projectA],
      steps: [{ userInput: { userResponse: 'keep me safe' } }],
      unknownField99: 'byte-exact-rollback'
    });
    const preSha = crypto.createHash('sha256').update(created.metaBlob).digest('hex');
    const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });

    const pre = await rehomeMod.handleRehomePreflight(
      { sessionId: cid, targetProjectId: 'proj-beta' },
      { ...sb.baseOpts, lsApi }
    );
    const res = await rehomeMod.handleRehomeCommit(
      { confirmToken: pre.confirmToken, lane: 'B' },
      {
        ...sb.baseOpts,
        lsApi,
        faultHook: async (phase) => {
          if (phase === bp) {
            const err = new Error(`Injected fault at ${bp}`);
            err.code = 'ERR_REHOME_HOT_ROLLBACK';
            throw err;
          }
        }
      }
    );
    assert.equal(res.ok, false, `expected failure at ${bp}`);
    assert.equal(res.state, 'ROLLED_BACK', `expected ROLLED_BACK at ${bp}`);

    const after = rehomeDrivers.runSqliteTaskSync({
      op: 'inspect_conv_db',
      dbPath: created.dbPath
    });
    assert.equal(
      after.metadataRows[0].blobSha256,
      preSha,
      `byte-exact metadata restore required at ${bp}`
    );
  }

  // Breakpoint 5: ROLLBACK_LS_DOWN -> ROLLBACK_PENDING_SUMMARY_SYNC -> auto-recovered by rehome_status.
  const sb = makeSandbox(t, 'acv-fault-lsdown-');
  const cid = '55555555-5555-4555-8555-555555555502';
  sb.createConvDb(cid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'recover summary push' } }]
  });
  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const pre = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const commitRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: pre.confirmToken, lane: 'B' },
    {
      ...sb.baseOpts,
      lsApi,
      faultHook: async (phase) => {
        if (phase === 'AFTER_RPC_VERIFY_FAIL')
          throw Object.assign(new Error('verify fail'), { code: 'ERR_REHOME_HOT_ROLLBACK' });
        if (phase === 'ROLLBACK_LS_DOWN') throw new Error('LS disconnected during rollback');
      }
    }
  );
  assert.equal(commitRes.ok, false);
  assert.equal(commitRes.state, 'ROLLBACK_PENDING_SUMMARY_SYNC');

  // Next rehome_status with live LS must reconcile pending summary sync back to ROLLED_BACK.
  const statusRes = await rehomeMod.handleRehomeStatus({}, { ...sb.baseOpts, lsApi });
  assert.equal(statusRes.ok, true);
  assert.ok(
    statusRes.reconciled.some((r) => r.txId === commitRes.txId && r.nextState === 'ROLLED_BACK')
  );
  const sumRow = rehomeDrivers.runSqliteTaskSync({
    op: 'read_summary_row',
    summariesDbPath: sb.summariesDbPath,
    cascadeId: cid
  });
  assert.equal(sumRow.row.projectId, 'proj-alpha');
});

test('9. Dual-mode LIFO Undo (U1_PRISTINE, U2_COMPENSATING preserving new turns, out-of-order/duplicate guards, external drift & crash/canary drift)', async (t) => {
  const sb = makeSandbox(t, 'acv-undo-');
  const cid = '66666666-6666-4666-8666-666666666601';
  const dbPath = path.join(sb.agDir, 'conversations', `${cid}.db`);
  sb.createConvDb(cid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'initial turn' } }]
  });
  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });

  // Chain A -> B -> C to verify single-session LIFO enforcement.
  const p1 = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const c1 = await rehomeMod.handleRehomeCommit(
    { confirmToken: p1.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(c1.ok, true);

  await new Promise((r) => setTimeout(r, 10));
  const p2 = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-gamma' },
    { ...sb.baseOpts, lsApi }
  );
  const c2 = await rehomeMod.handleRehomeCommit(
    { confirmToken: p2.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(c2.ok, true);

  // Attempting to undo c1 before c2 must fail with ERR_REHOME_UNDO_NOT_LATEST.
  const outOfOrder = await rehomeMod.handleRehomeUndo({ txId: c1.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(outOfOrder.ok, false);
  assert.equal(outOfOrder.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_UNDO_NOT_LATEST);

  // Undo c2 cleanly via U1_PRISTINE (0 new turns).
  const u1 = await rehomeMod.handleRehomeUndo({ txId: c2.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(u1.ok, true, u1.error);
  assert.equal(u1.undoMode, 'U1_PRISTINE');
  assert.equal(u1.preservedNewTurns, 0);

  // Duplicate undo of c2 must fail with ERR_REHOME_ALREADY_UNDONE.
  const dupUndo = await rehomeMod.handleRehomeUndo({ txId: c2.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(dupUndo.ok, false);
  assert.equal(dupUndo.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_ALREADY_UNDONE);

  // Now simulate user sending 2 new turns while in proj-beta, then undoing c1 -> U2_COMPENSATING!
  const db = new DatabaseSync(dbPath);
  db.prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)').run(
    1,
    Buffer.from(JSON.stringify({ userInput: { userResponse: 'new turn 1' } }), 'utf8')
  );
  db.prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)').run(
    2,
    Buffer.from(JSON.stringify({ assistantResponse: { text: 'new reply 1' } }), 'utf8')
  );
  db.close();

  const u2 = await rehomeMod.handleRehomeUndo({ txId: c1.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(u2.ok, true, u2.error);
  assert.equal(u2.undoMode, 'U2_COMPENSATING');
  assert.equal(u2.preservedNewTurns, 2);

  // Confirm all 3 steps are 100% preserved and project returned to proj-alpha.
  const postU2 = rehomeDrivers.runSqliteTaskSync({ op: 'inspect_conv_db', dbPath });
  assert.equal(postU2.stepCount, 3);
  assert.equal(
    protoPatch.inspectTrajectoryMetadataBlob(Buffer.from(postU2.metadataRows[0].blobHex, 'hex'))
      .projectId,
    'proj-alpha'
  );

  // Crash recovery: leftover PREPARED with diverged steps -> NEEDS_MANUAL_RECONCILE (never overwrites).
  const dirs = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  const crashTx = 'rh_crash_diverged';
  const crashDir = path.join(dirs.vaultRoot, crashTx);
  fs.mkdirSync(crashDir, { recursive: true });
  fs.writeFileSync(
    path.join(crashDir, 'journal.json'),
    JSON.stringify({
      version: 1,
      txId: crashTx,
      state: 'PREPARED',
      lane: 'B',
      rootCascadeId: cid,
      closureIds: [cid],
      sourceProjectId: 'proj-alpha',
      targetProjectId: 'proj-beta',
      createdAt: new Date().toISOString(),
      items: [
        {
          cascadeId: cid,
          dbPath,
          pkCol: 'id',
          metadataRows: [{ pk: 'main', preBlobHex: postU2.metadataRows[0].blobHex }],
          postCommit: { maxStepIdx: 0, stepCount: 1, metadataBlobSha256: 'old' }
        }
      ]
    }),
    'utf8'
  );

  const recStatus = await rehomeMod.handleRehomeStatus({}, { ...sb.baseOpts, lsApi });
  assert.ok(
    recStatus.reconciled.some((r) => r.txId === crashTx && r.nextState === 'NEEDS_MANUAL_RECONCILE')
  );
  assert.equal(rehomeDrivers.runSqliteTaskSync({ op: 'inspect_conv_db', dbPath }).stepCount, 3);

  // Differential Locus Canary drift (G-10): inject undeclared binding column -> L1 tripped, L3 stays green!
  const driftDb = new DatabaseSync(dbPath);
  driftDb.exec('ALTER TABLE executor_metadata ADD COLUMN project_id TEXT');
  driftDb
    .prepare(
      "INSERT INTO executor_metadata (key, value, project_id) VALUES ('x', 'y', 'proj-alpha')"
    )
    .run();
  driftDb.close();
  const canaryStatus = await rehomeMod.handleRehomeStatus({}, { ...sb.baseOpts, lsApi });
  assert.equal(canaryStatus.canaryVerdict.ok, false);
  assert.equal(canaryStatus.canaryVerdict.code, rehomeMod.REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT);
  assert.equal(canaryStatus.capabilities.L1, false);
  assert.equal(
    canaryStatus.capabilities.L3,
    true,
    'Driver L3 must remain evergreen on schema drift'
  );
});

test('10. Warm & zero-turn lanes: Lane A2 respawn + stub archive fallback, Lane B2 Cold-Clone Re-Key, and Lane C1 16KB sanitized handoff', async (t) => {
  const sb = makeSandbox(t, 'acv-lanes-');

  // --- Lane A2 (0-turn respawn with plain-text draft carryover + stub archive fallback) ---
  const cidA = '77777777-7777-4777-8777-777777777701';
  sb.createConvDb(cidA, { projectId: 'proj-alpha', workspacePaths: [sb.projectA], steps: [] });
  collectorMod.handleComposerDraftsAction(
    {
      action: 'save',
      scopeKey: cidA,
      text: 'Draft question without risky paths',
      updatedAt: Date.now()
    },
    { agDir: sb.settingsDir }
  );
  const lsApiA = sb.createMockLsApi({ failDeleteStub: true, writeThroughDelayMs: 0 });
  const preA = await rehomeMod.handleRehomePreflight(
    { sessionId: cidA, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsApiA }
  );
  assert.equal(preA.recommendedLane, 'A');
  const comA = await rehomeMod.handleRehomeCommit(
    { confirmToken: preA.confirmToken, lane: 'A' },
    { ...sb.baseOpts, lsApi: lsApiA }
  );
  assert.equal(comA.ok, true);
  assert.equal(comA.laneUsed, 'A');
  assert.equal(comA.stubCleanup, 'archived_fallback');
  assert.equal(comA.draftQuarantined, false);
  assert.equal(comA.handoffDraft.text, 'Draft question without risky paths');
  assert.equal(comA.undoAvailable, false);
  const undoA = await rehomeMod.handleRehomeUndo(
    { txId: comA.txId },
    { ...sb.baseOpts, lsApi: lsApiA }
  );
  assert.equal(undoA.ok, false);
  assert.equal(undoA.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_UNDO_UNSUPPORTED_LANE);

  // --- Lane B2 (Stage 0 P2b promoted warm flat session -> zero-restart Cold-Clone Re-Key) ---
  const cidB2 = '77777777-7777-4777-8777-777777777702';
  sb.createConvDb(cidB2, {
    projectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    steps: [
      { userInput: { userResponse: 'Turn 1' } },
      { assistantResponse: { text: 'Reply 1' } },
      { userInput: { userResponse: 'Turn 2' } }
    ],
    title: 'Warm Outside Chat'
  });
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidB2}.lock`), 'warm', 'utf8');
  fs.writeFileSync(
    path.join(sb.agDir, 'annotations', `${cidB2}.pbtxt`),
    'title: "Warm Outside Chat"\n',
    'utf8'
  );
  bookmarksMod.dispatchSessionBookmarksAction(
    {
      action: 'add',
      bookmark: { cascadeId: cidB2, turnIndex: 0, stepIndex: 0, preview: 'Turn 1' }
    },
    { stateDir: sb.stateDir, homeDir: sb.homeDir }
  );

  const lsApiB2 = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const preB2 = await rehomeMod.handleRehomePreflight(
    { sessionId: cidB2, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsApiB2 }
  );
  assert.equal(preB2.warmthHint, 'warm');
  assert.equal(preB2.recommendedLane, 'B2');
  const comB2 = await rehomeMod.handleRehomeCommit(
    { confirmToken: preB2.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi: lsApiB2 }
  );
  assert.equal(comB2.ok, true, comB2.error);
  assert.equal(comB2.laneUsed, 'B2');
  assert.ok(comB2.newSessionId && comB2.newSessionId !== cidB2);
  // Cloned DB preserves all 3 steps and points to proj-beta, while source DB remains untouched.
  const clonedInspect = rehomeDrivers.runSqliteTaskSync({
    op: 'inspect_conv_db',
    dbPath: path.join(sb.agDir, 'conversations', `${comB2.newSessionId}.db`)
  });
  assert.equal(clonedInspect.stepCount, 3);
  assert.equal(
    protoPatch.inspectTrajectoryMetadataBlob(
      Buffer.from(clonedInspect.metadataRows[0].blobHex, 'hex')
    ).projectId,
    'proj-beta'
  );
  assert.equal(
    fs.existsSync(path.join(sb.agDir, 'annotations', `${comB2.newSessionId}.pbtxt`)),
    true
  );

  // --- Lane C1 (16KB sanitized handoff brief redacting secrets & former project path) ---
  const cidC1 = '77777777-7777-4777-8777-777777777703';
  sb.createConvDb(cidC1, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    environmentId: 'worktree-env-99',
    steps: [{ userInput: { userResponse: 'API_KEY=supersecret123' } }]
  });
  const c1BrainLog = path.join(sb.agDir, 'brain', cidC1, '.system_generated', 'logs');
  fs.mkdirSync(c1BrainLog, { recursive: true });
  const secretTurn = `Path: ${sb.projectA}/secret.js\nOPENAI_API_KEY=sk-1234567890abcdef123456\nBearer eyJhbGciOiJIUzI1NiJ9.abcdef\n-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----\n`;
  const transcriptLines = [JSON.stringify({ role: 'user', text: secretTurn })];
  for (let i = 0; i < 20; i += 1) {
    transcriptLines.push(
      JSON.stringify({
        role: i % 2 === 0 ? 'assistant' : 'user',
        text: `Turn ${i}: ` + 'X'.repeat(1100)
      })
    );
  }
  fs.writeFileSync(
    path.join(c1BrainLog, 'transcript.jsonl'),
    transcriptLines.join('\n') + '\n',
    'utf8'
  );

  const preC1 = await rehomeMod.handleRehomePreflight(
    { sessionId: cidC1, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsApiB2 }
  );
  assert.equal(preC1.blockedCode, rehomeMod.REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV);
  assert.equal(preC1.recommendedLane, 'C1');
  const comC1 = await rehomeMod.handleRehomeCommit(
    { confirmToken: preC1.confirmToken, lane: 'C1' },
    { ...sb.baseOpts, lsApi: lsApiB2 }
  );
  assert.equal(comC1.ok, true, comC1.error);
  assert.equal(comC1.laneUsed, 'C1');
  assert.ok(
    Buffer.byteLength(comC1.handoffDraft.text, 'utf8') <= rehomeDrivers.HANDOFF_BRIEF_MAX_BYTES
  );
  assert.equal(comC1.handoffDraft.truncated, true);
  assert.ok(comC1.handoffDraft.text.endsWith('[truncated]'));
  assert.equal(comC1.handoffDraft.text.includes('sk-1234567890abcdef123456'), false);
  assert.equal(comC1.handoffDraft.text.includes('MIIEowIBAAKCAQEA'), false);
  assert.equal(comC1.handoffDraft.text.includes(sb.projectA), false);
  assert.ok(comC1.handoffDraft.text.includes('<former-project>'));

  // Undo C1 unarchives source session.
  const undoC1 = await rehomeMod.handleRehomeUndo(
    { txId: comC1.txId },
    { ...sb.baseOpts, lsApi: lsApiB2 }
  );
  assert.equal(undoC1.ok, true);
  assert.equal(undoC1.undoMode, 'C1_UNARCHIVE');
});

test('11. Project-memory Fail-Closed floor (G-11), Collector pause lease (G-04), disk quota guard, system-node SQLite fallback (G-05), and IDE bridge ERR_DESKTOP_HUB_ONLY', async (t) => {
  const sb = makeSandbox(t, 'acv-infra-');
  const cid = '88888888-8888-4888-8888-888888888801';
  sb.createConvDb(cid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'hi' } }]
  });

  // 1) Project-memory Fail-Closed floor: drop pre-rehome and missing-timestamp turns.
  storageMod.manageProjectMemory(sb.projectB, { action: 'toggle', enabled: true });
  const floorMs = Date.now() + 10000;
  collectorMod.captureProjectPreferences(
    { kind: 'project', path: sb.projectB },
    false,
    [
      {
        metadata: { createdAt: new Date(floorMs - 5000).toISOString() },
        userInput: { userResponse: '记住：旧项目遗留偏好不应该泄露。' }
      },
      { metadata: {}, userInput: { userResponse: '记住：缺少时间戳的历史轮次也不应泄露。' } },
      {
        metadata: { createdAt: new Date(floorMs + 2000).toISOString() },
        userInput: { userResponse: '记住：迁移后的新项目偏好应当保留。' }
      }
    ],
    { stateDir: sb.stateDir, rehomeFloorBySession: { [cid]: floorMs } },
    cid
  );
  const memRead = storageMod.manageProjectMemory(sb.projectB, { action: 'read' });
  assert.equal(memRead.notes.length, 1);
  assert.ok(memRead.notes[0].text.includes('迁移后的新项目偏好应当保留'));

  // 2) Collector pause lease blocks collect() and loadConversationDbMeta() while active.
  const lease = await collectorMod.acquireCollectorPauseLease([cid], {
    ttlMs: 10000,
    drainTimeoutMs: 500
  });
  assert.equal(collectorMod.isCascadePausedByRehome(cid), true);
  const pausedCollect = await collectorMod.collect('http://127.0.0.1:45001', cid, {
    csrfToken: 't'
  });
  assert.equal(pausedCollect.pausedForRehome, true);
  const pausedDbMeta = collectorMod.loadConversationDbMeta(
    path.join(sb.agDir, 'conversations', `${cid}.db`),
    cid
  );
  assert.equal(pausedDbMeta.skippedReason, 'rehome_paused');
  lease.release();
  assert.equal(collectorMod.isCascadePausedByRehome(cid), false);

  // 3) Disk space pre-check returns ERR_REHOME_DISK_SPACE_LOW.
  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const preDisk = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const lowDiskRes = await rehomeMod.handleRehomeCommit(
    { confirmToken: preDisk.confirmToken, lane: 'B' },
    {
      ...sb.baseOpts,
      lsApi,
      minFreeDiskBytes: 512 * 1024 * 1024,
      statfsSync: () => ({ bavail: 10, bsize: 4096 })
    }
  );
  assert.equal(lowDiskRes.ok, false);
  assert.equal(lowDiskRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_DISK_SPACE_LOW);

  // 4) System Node fallback executes real VACUUM INTO via child process.
  const sysBackup = path.join(sb.root, 'sys-node-vacuum.sqlite');
  const sysRes = await rehomeDrivers.executeSqliteTask(
    {
      op: 'vacuum_backup',
      dbPath: path.join(sb.agDir, 'conversations', `${cid}.db`),
      backupPath: sysBackup
    },
    { forceSystemNodeFallback: true, systemNodeBinary: process.execPath }
  );
  assert.equal(sysRes.ok, true);
  assert.equal(fs.existsSync(sysBackup), true);

  // 5) IDE Bridge rejects rehome_* on /session-batch-action with ERR_DESKTOP_HUB_ONLY.
  const ideBridge = createIdeBridge({ homeDir: sb.homeDir });
  const ideRes = await ideBridge.dispatch('/session-batch-action', { action: 'rehome_status' });
  assert.equal(ideRes.ok, false);
  assert.equal(ideRes.code, rehomeMod.REHOME_ERRORS.ERR_DESKTOP_HUB_ONLY);
  ideBridge.dispose();
});

test('13. Worker-thread SQLite path, external cloud-sync drift on undo (ERR_REHOME_NEEDS_MANUAL_RECONCILE), and U2 reverse trust escalation block', async (t) => {
  const sb = makeSandbox(t, 'acv-edge-');

  // 1) Real worker_threads execution (useWorker: true, inlineSqlite: false).
  const cidW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
  const dbW = sb.createConvDb(cidW, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'worker thread check' } }]
  }).dbPath;
  const workerBackup = path.join(sb.root, 'worker-vacuum.sqlite');
  const workerRes = await rehomeDrivers.executeSqliteTask(
    { op: 'vacuum_backup', dbPath: dbW, backupPath: workerBackup },
    { useWorker: true, inlineSqlite: false }
  );
  assert.equal(workerRes.ok, true);
  assert.equal(fs.existsSync(workerBackup), true);

  // 2) External cloud-sync metadata drift without step growth -> ERR_REHOME_NEEDS_MANUAL_RECONCILE.
  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const preW = await rehomeMod.handleRehomePreflight(
    { sessionId: cidW, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  const comW = await rehomeMod.handleRehomeCommit(
    { confirmToken: preW.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comW.ok, true);

  // Simulate another device cloud-syncing a modified metadata blob without adding steps.
  const extDb = new DatabaseSync(dbW);
  const altBlob = protoPatch.encodeFieldString(18, 'proj-gamma');
  extDb.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(altBlob);
  extDb.close();
  const driftUndo = await rehomeMod.handleRehomeUndo(
    { txId: comW.txId },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(driftUndo.ok, false);
  assert.equal(driftUndo.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE);

  // 3) U2 compensating undo blocked by reverse trust escalation (high-trust -> outside -> new turn -> undo back to high-trust).
  const cidT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';
  const dbT = sb.createConvDb(cidT, {
    projectId: 'proj-high-trust',
    workspacePaths: [sb.projectC],
    steps: [{ userInput: { userResponse: 'started in high trust' } }]
  }).dbPath;
  // Moving high-trust -> outside-of-project is allowed (downgrade).
  const preDown = await rehomeMod.handleRehomePreflight(
    { sessionId: cidT, targetProjectId: protoPatch.OUTSIDE_OF_PROJECT_ID },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preDown.recommendedLane, 'B');
  const comDown = await rehomeMod.handleRehomeCommit(
    { confirmToken: preDown.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comDown.ok, true);
  // Add a new untrusted turn while in outside-of-project.
  const tdb = new DatabaseSync(dbT);
  tdb
    .prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)')
    .run(
      1,
      Buffer.from(
        JSON.stringify({ userInput: { userResponse: 'untrusted external input' } }),
        'utf8'
      )
    );
  tdb.close();
  // Attempting U2 compensating undo back into high-trust autoApprove project must be blocked!
  const blockedU2 = await rehomeMod.handleRehomeUndo(
    { txId: comDown.txId },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(blockedU2.ok, false);
  assert.equal(blockedU2.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION);
});

test('12. Renderer UI contract: zero color emoji, lossless ag:composer-drafts-flush (never will-reclaim), modal/undo/quarantine & Lane A1', async () => {
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'session-rehome-ui.js'),
    'utf8'
  );
  assert.equal(
    /\p{Extended_Pictographic}/u.test(uiSrc),
    false,
    'UI source must contain zero color emoji'
  );

  // Lightweight mock DOM/window for controller interaction verification.
  const eventsFired = [];
  const navigatedTo = [];
  const createMockEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      children: [],
      parentNode: null,
      style: {},
      className: '',
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      textContent: '',
      _innerHTML: '',
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(v) {
        this._innerHTML = String(v ?? '');
        if (!this._innerHTML) this.children.length = 0;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn({ target: el });
      }
    };
    return el;
  };
  const body = createMockEl('body');
  const head = createMockEl('head');
  const mockDoc = {
    body,
    head,
    createElement: createMockEl,
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || ''), parentNode: null }),
    getElementById: (id) => head.children.find((c) => c.id === id) || null
  };
  const mockWin = {
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent(ev) {
      eventsFired.push(ev);
      if (ev.type === 'ag:composer-drafts-flush' && Array.isArray(ev.detail?.flushedSnapshots)) {
        ev.detail.flushedSnapshots.push({
          scopeKey: ev.detail.scopeKeys?.[0] || '',
          text: 'unsaved draft text'
        });
      }
    }
  };

  const backendCalls = [];
  const ctrl = sessionRehomeUi.createSessionRehomeController({
    document: mockDoc,
    window: mockWin,
    getLang: () => 'zh-CN',
    getCurrentSessionId: () => '99999999-9999-4999-8999-999999999901',
    navigateTo: (to) => navigatedTo.push(to),
    invokeBatchAction: async (req) => {
      backendCalls.push(req);
      if (req.action === 'rehome_list_projects') {
        return {
          ok: true,
          projects: [
            {
              id: 'proj-beta',
              name: 'Beta',
              workspacePaths: ['D:\\beta'],
              isOutsideOfProject: false
            }
          ]
        };
      }
      if (req.action === 'rehome_preflight') {
        return {
          ok: true,
          confirmToken: 'tok-ui-1',
          recommendedLane: 'B',
          warmthHint: 'cold',
          riskReport: { level: 'low' },
          trustCheck: { allowedInPlace: true },
          closureTree: [{ cascadeId: req.sessionId, isRoot: true }]
        };
      }
      if (req.action === 'rehome_commit') {
        return {
          ok: true,
          txId: 'rh_ui_tx1',
          state: 'COMMITTED',
          laneUsed: 'B',
          migratedIds: ['99999999-9999-4999-8999-999999999901'],
          draftQuarantined: true,
          quarantinedDraftText: 'run ./danger.sh',
          undoAvailable: true
        };
      }
      if (req.action === 'rehome_undo')
        return {
          ok: true,
          undoMode: 'U1_PRISTINE',
          restoredIds: ['99999999-9999-4999-8999-999999999901']
        };
      if (req.action === 'rehome_quarantine_lift')
        return { ok: true, liftedAt: new Date().toISOString() };
      return { ok: false };
    }
  });

  ctrl.start();
  const openRes = await ctrl.openRehomeModal('99999999-9999-4999-8999-999999999901');
  assert.equal(openRes.ok, true);
  assert.equal(openRes.preflight.confirmToken, 'tok-ui-1');

  const commitRes = await ctrl.submitActiveRehome();
  assert.equal(commitRes.ok, true);

  // Must fire lossless ag:composer-drafts-flush, NEVER destructive ag:composer-drafts-will-reclaim.
  assert.ok(eventsFired.some((e) => e.type === 'ag:composer-drafts-flush'));
  assert.equal(
    eventsFired.some((e) => e.type === 'ag:composer-drafts-will-reclaim'),
    false
  );
  assert.ok(eventsFired.some((e) => e.type === 'ag:composer-drafts-quarantine-rehome'));
  assert.ok(
    eventsFired.some((e) => e.type === 'ag-sidebar-batch-mutated' && e.detail.action === 'rehome')
  );
  assert.deepEqual(navigatedTo, ['/c/_new', '/c/99999999-9999-4999-8999-999999999901']);

  // Lane A1 pure-frontend draft transfer for uninstantiated /c/_new.
  const a1Res = await ctrl.switchUninstantiatedDraftProject('proj-alpha', 'proj-beta');
  assert.equal(a1Res.ok, true);
  assert.equal(a1Res.laneUsed, 'A1');
  assert.equal(a1Res.movedText, 'unsaved draft text');

  // Outside-of-project top pill & single-session context menu item injection.
  const headerAnchor = createMockEl('header');
  body.appendChild(headerAnchor);
  const pill = ctrl.syncOutsideProjectPill({
    sessionId: '99999999-9999-4999-8999-999999999901',
    isOutsideOfProject: true,
    anchorEl: headerAnchor
  });
  assert.ok(pill);
  assert.equal(pill.getAttribute('data-testid'), 'ag-rehome-outside-pill');
  assert.equal(ctrl.getState().outsidePillMounted, true);
  ctrl.syncOutsideProjectPill({
    sessionId: '99999999-9999-4999-8999-999999999901',
    isOutsideOfProject: false
  });
  assert.equal(ctrl.getState().outsidePillMounted, false);

  const menuEl = createMockEl('div');
  menuEl.querySelector = (sel) =>
    menuEl.children.find((c) => sel.includes(c.getAttribute?.('data-testid') || '__none__')) ||
    null;
  const menuItem = ctrl.injectRehomeMenuItem(menuEl, '99999999-9999-4999-8999-999999999901');
  assert.ok(menuItem);
  assert.equal(menuItem.getAttribute('data-testid'), 'ag-rehome-menu-item');
  assert.equal(menuEl.children.length, 1);
  // Idempotent duplicate injection check.
  ctrl.injectRehomeMenuItem(menuEl, '99999999-9999-4999-8999-999999999901');
  assert.equal(menuEl.children.length, 1);

  ctrl.dispose();
});

test('14. live-host.js HTTP /session-batch-action front-routes rehome_* with Origin/CSRF guard and bypasses batch lock', async (t) => {
  const sb = makeSandbox(t, 'acv-livehost-rehome-');
  const secret = 'test-csrf-token-rehome';
  const allowedOrigin = 'http://127.0.0.1:49999';
  const handler = createLiveRequestHandler({
    secret,
    getAllowedOrigins: () => [allowedOrigin],
    api: { origin: allowedOrigin, origins: [allowedOrigin] }
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;

  const postJson = (bodyObj, headers = {}) =>
    new Promise((resolve, reject) => {
      const body = JSON.stringify(bodyObj);
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: '/session-batch-action',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
            ...headers
          }
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            let parsed = null;
            try {
              parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            } catch {}
            resolve({ status: res.statusCode, body: parsed });
          });
        }
      );
      req.on('error', reject);
      req.end(body);
    });

  // 1) Cross-origin malicious site without CSRF token must be rejected.
  const evilRes = await postJson(
    { action: 'rehome_list_projects' },
    { Origin: 'https://evil.example' }
  );
  assert.equal(evilRes.status, 403);

  // 2) Valid loopback request with X-AG-Context-Token front-routes to meter-session-rehome.
  const listRes = await postJson(
    {
      action: 'rehome_list_projects',
      homeDir: sb.homeDir,
      agDir: sb.agDir,
      projectsConfigDir: sb.projectsConfigDir,
      stateDir: sb.stateDir,
      settingsDir: sb.settingsDir,
      autoGuardStateDir: sb.autoGuardStateDir
    },
    {
      Origin: allowedOrigin,
      'X-AG-Context-Token': secret
    }
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body?.ok, true);
  assert.ok(Array.isArray(listRes.body?.projects));
  assert.ok(listRes.body.projects.some((p) => p.id === 'proj-beta'));
  assert.ok(listRes.body.projects.some((p) => p.id === protoPatch.OUTSIDE_OF_PROJECT_ID));

  const statusRes = await postJson(
    {
      action: 'rehome_status',
      homeDir: sb.homeDir,
      agDir: sb.agDir,
      projectsConfigDir: sb.projectsConfigDir,
      stateDir: sb.stateDir,
      settingsDir: sb.settingsDir,
      autoGuardStateDir: sb.autoGuardStateDir
    },
    {
      Origin: allowedOrigin,
      'X-AG-Context-Token': secret
    }
  );
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body?.ok, true);
  assert.equal(statusRes.body?.capabilities?.L3, true);
  assert.equal(statusRes.body?.hookSessionScoped, true);
});

test('15. Real Antigravity 2.0 host schema fidelity: v2Migrated permissionGrants, CLI block, 7-table canary, columnar trajectory_meta rekey, protobuf step_type risk, byte-exact rollback & Fail-Closed verify', async (t) => {
  const sb = makeSandbox(t, 'acv-host-fidelity-');

  // 1) Real Antigravity 2.0 project JSON permissionGrants shapes must evaluate as standard (level=1),
  //    while unknown non-empty grant keys stay Fail-Closed (level=3).
  sb.writeProjectJson('proj-real-v2', 'Real V2 Desktop Project', [sb.uriB], {
    permissionGrants: { v2Migrated: true }
  });
  sb.writeProjectJson('proj-real-nested', 'Real Nested Grants Project', [sb.uriC], {
    permissionGrants: { permissionGrants: {}, v2Migrated: true }
  });
  sb.writeProjectJson('proj-unknown-grant', 'Unknown Elevated Grant', [sb.uriC], {
    permissionGrants: { v2Migrated: true, customSecretAutoRun: true }
  });
  sb.writeProjectJson('default-cli-project', 'CLI Project', [sb.uriA]);

  const listRes = await rehomeMod.handleRehomeListProjects({}, sb.baseOpts);
  assert.equal(listRes.ok, true);
  assert.equal(
    listRes.projects.some((p) => p.id === 'default-cli-project'),
    false,
    'default-cli-project must be excluded from desktop targets'
  );

  // Create real 7-table Antigravity 2.0 conv.db (with columnar trajectory_meta, parent_references, battle_mode_infos, protobuf steps).
  const cidReal = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01';
  const origTrajId = '12345678-1234-4123-8123-1234567890ab';
  const dbPath = path.join(sb.agDir, 'conversations', `${cidReal}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT, trajectory_type INTEGER, source INTEGER);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, status INTEGER NOT NULL DEFAULT 0, has_subtrajectory NUMERIC NOT NULL DEFAULT 0, metadata BLOB, step_payload BLOB, step_format INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE parent_references (idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob (id TEXT DEFAULT 'main' PRIMARY KEY, data BLOB);
    CREATE TABLE battle_mode_infos (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  db.prepare(
    'INSERT INTO trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) VALUES (?, ?, 4, 1)'
  ).run(origTrajId, cidReal);
  const metaBlob = protoPatch.encodeFieldString(18, protoPatch.OUTSIDE_OF_PROJECT_ID);
  db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', metaBlob);
  db.prepare('INSERT INTO parent_references (idx, data) VALUES (0, ?)').run(
    Buffer.from('parent-uuid-ref', 'utf8')
  );
  // Insert real step_type=14 (userInput), step_type=15 (planner mentioning write_file in prose), step_type=132 (real write_file tool call).
  db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (0, 14, 3, ?)').run(
    Buffer.from('real protobuf user prompt', 'utf8')
  );
  db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (1, 15, 3, ?)').run(
    Buffer.from('I will discuss write_file and edit_file conceptually', 'utf8')
  );
  db.prepare('INSERT INTO steps (idx, step_type, status, step_payload) VALUES (2, 132, 3, ?)').run(
    Buffer.from('call_123 write_file {"Path":"x.js"}', 'utf8')
  );
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  db.close();

  // Add app_data_dir column to summaries DB and insert cidReal + a CLI session.
  const sdb = new DatabaseSync(sb.summariesDbPath);
  sdb.exec(
    "ALTER TABLE conversation_summaries ADD COLUMN app_data_dir TEXT NOT NULL DEFAULT 'antigravity'"
  );
  const origWsWithRepo = protoPatch.encodeCortexWorkspaceMetadata({
    workspaceFolderAbsoluteUri: protoPatch.normalizeWorkspaceUriPair(sb.projectA, {
      homeDir: sb.homeDir
    }).workspaceFolderAbsoluteUri,
    gitRootAbsoluteUri: protoPatch.normalizeWorkspaceUriPair(sb.projectA, { homeDir: sb.homeDir })
      .workspaceFolderAbsoluteUri,
    repositoryName: 'alpha-repo',
    originUrl: 'https://example.com/org/alpha.git',
    branch: 'main'
  });
  const sumRawReal = Buffer.concat([
    protoPatch.encodeFieldString(1, 'Real V2 Outside Session'),
    protoPatch.encodeFieldVarint(2, 3),
    protoPatch.encodeFieldBytes(3, protoPatch.encodeTimestampProto(1766000000n, 1000)),
    protoPatch.encodeFieldString(17, protoPatch.OUTSIDE_OF_PROJECT_ID)
  ]);
  sdb
    .prepare(
      `
    INSERT INTO conversation_summaries (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed, app_data_dir, raw_summary)
    VALUES (?, 'Real V2 Outside Session', 'p', '', ?, 3, 'CASCADE_RUN_STATUS_IDLE', 0, 'antigravity', ?)
  `
    )
    .run(cidReal, protoPatch.OUTSIDE_OF_PROJECT_ID, sumRawReal);
  sdb.close();

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });

  // 2) Preflight outside-of-project -> proj-real-v2 ({"v2Migrated": true}) must PASS trust gate and recommend Lane B!
  const preV2 = await rehomeMod.handleRehomePreflight(
    { sessionId: cidReal, targetProjectId: 'proj-real-v2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preV2.ok, true, preV2.error);
  assert.equal(
    preV2.trustCheck.allowedInPlace,
    true,
    'v2Migrated desktop project must not trigger false ERR_REHOME_TRUST_ESCALATION'
  );
  assert.equal(
    preV2.canaryVerdict.ok,
    true,
    '7-table real Antigravity DB with parent_references must pass canary'
  );
  assert.equal(preV2.recommendedLane, 'B');
  // Verify protobuf step_type risk scan accurately counted step_type=14 (userInputSteps=1) and only step_type=132 write tool (writeToolHits=1, ignoring step_type=15 prose).
  assert.equal(preV2.riskReport.userInputSteps, 1);
  assert.equal(preV2.riskReport.writeToolHits, 1);

  // Unknown non-empty grant key still stays Fail-Closed!
  const preUnknownGrant = await rehomeMod.handleRehomePreflight(
    { sessionId: cidReal, targetProjectId: 'proj-unknown-grant' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preUnknownGrant.ok, true);
  assert.equal(preUnknownGrant.trustCheck.allowedInPlace, false);
  assert.equal(preUnknownGrant.blockedCode, rehomeMod.REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION);

  // Target = default-cli-project is rejected with ERR_REHOME_UNSUPPORTED_ENV.
  const preCliTarget = await rehomeMod.handleRehomePreflight(
    { sessionId: cidReal, targetProjectId: 'default-cli-project' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preCliTarget.ok, false);
  assert.equal(preCliTarget.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV);

  // Source with app_data_dir='antigravity-cli' in conversation_summaries.db is blocked from in-place even when payload.appDataDir is omitted.
  const cidCli = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02';
  sb.createConvDb(cidCli, {
    projectId: 'default-cli-project',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'cli turn' } }]
  });
  const sdbCli = new DatabaseSync(sb.summariesDbPath);
  sdbCli
    .prepare(
      "UPDATE conversation_summaries SET app_data_dir = 'antigravity-cli' WHERE conversation_id = ?"
    )
    .run(cidCli);
  sdbCli.close();
  const preCliSrc = await rehomeMod.handleRehomePreflight(
    { sessionId: cidCli, targetProjectId: 'proj-real-v2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preCliSrc.ok, true);
  assert.equal(preCliSrc.blockedCode, rehomeMod.REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV);
  assert.equal(preCliSrc.recommendedLane, 'C1');

  // 3) ColdCloneRekeyDriver on real columnar trajectory_meta re-keys BOTH cascade_id & trajectory_id,
  // updates CortexTrajectoryMetadata.f6 (root_conversation_id) to newSessionId, and updates CascadeTrajectorySummary.f4 & f17.f6!
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidReal}.lock`), 'warm', 'utf8');
  const preWarm = await rehomeMod.handleRehomePreflight(
    { sessionId: cidReal, targetProjectId: 'proj-real-nested' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preWarm.recommendedLane, 'B2');
  const comWarm = await rehomeMod.handleRehomeCommit(
    { confirmToken: preWarm.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comWarm.ok, true, comWarm.error);
  assert.ok(
    comWarm.newTrajectoryId && comWarm.newTrajectoryId !== origTrajId,
    'Lane B2 must generate a fresh trajectory_id'
  );
  const clonedDb = new DatabaseSync(
    path.join(sb.agDir, 'conversations', `${comWarm.newSessionId}.db`),
    { readOnly: true }
  );
  const tmRow = clonedDb.prepare('SELECT trajectory_id, cascade_id FROM trajectory_meta').get();
  const clonedMetaRow = clonedDb.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
  clonedDb.close();
  assert.equal(
    tmRow.cascade_id,
    comWarm.newSessionId,
    'columnar trajectory_meta.cascade_id must be re-keyed'
  );
  assert.equal(
    tmRow.trajectory_id,
    comWarm.newTrajectoryId,
    'columnar trajectory_meta.trajectory_id must be re-keyed to fresh UUID'
  );
  assert.notEqual(
    tmRow.trajectory_id,
    origTrajId,
    'cloned trajectory_id must not collide with archived source trajectory_id'
  );
  const clonedMetaParsed = protoPatch.inspectTrajectoryMetadataBlob(
    Buffer.from(clonedMetaRow.data)
  );
  assert.equal(
    clonedMetaParsed.rootConversationId,
    comWarm.newSessionId,
    'CortexTrajectoryMetadata.f6 must be re-keyed to newSessionId'
  );
  assert.equal(clonedMetaParsed.projectId, 'proj-real-nested');

  const sdbCheck = new DatabaseSync(sb.summariesDbPath, { readOnly: true });
  const sumNewRow = sdbCheck
    .prepare('SELECT project_id, raw_summary FROM conversation_summaries WHERE conversation_id = ?')
    .get(comWarm.newSessionId);
  sdbCheck.close();
  const sumNewParsed = protoPatch.inspectRawSummaryBlob(Buffer.from(sumNewRow.raw_summary));
  assert.equal(
    sumNewParsed.trajectoryId,
    comWarm.newTrajectoryId,
    'CascadeTrajectorySummary.f4 must be re-keyed to newTrajectoryId'
  );
  assert.equal(
    sumNewParsed.rootConversationId,
    comWarm.newSessionId,
    'CascadeTrajectorySummary.f17.f6 must be re-keyed to newSessionId'
  );
  assert.equal(
    sumNewParsed.projectId,
    'proj-real-nested',
    'CascadeTrajectorySummary.f17.f18 must equal target projectId'
  );

  // 4) bumpCascadeSummaryTimestampOnly preserves nested f9.f3 (repository) & unknown subfields byte-for-byte on rollback!
  const origSumWithRepo = Buffer.concat([
    protoPatch.encodeFieldString(1, 'Repo Session'),
    protoPatch.encodeFieldVarint(2, 5),
    protoPatch.encodeFieldBytes(3, protoPatch.encodeTimestampProto(1766000000n, 500)),
    protoPatch.encodeFieldBytes(9, origWsWithRepo),
    protoPatch.encodeFieldString(17, 'proj-alpha')
  ]);
  const bumpedSum = protoPatch.bumpCascadeSummaryTimestampOnly(origSumWithRepo, 1766005000000);
  const bumpedF9 = protoPatch.parseRawTlvEntries(bumpedSum).find((e) => e.fieldNumber === 9);
  assert.ok(
    bumpedF9 && bumpedF9.valueBytes.equals(origWsWithRepo),
    'rollback summary bump must preserve nested repository f9 bytes verbatim'
  );

  // 5) verifyRehomeWriteThrough fails closed when GetAllCascadeTrajectories omits the session or retains stale workspaces for outside-of-project.
  const staleLsApi = {
    async call(method) {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            [cidReal]: { projectId: '', workspaces: [{ workspaceFolderAbsoluteUri: sb.uriA }] }
          }
        };
      }
      return {};
    }
  };
  const failVerify = await rehomeDrivers.verifyRehomeWriteThrough({
    lsApi: staleLsApi,
    agDir: sb.agDir,
    cascadeId: cidReal,
    targetProjectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    isOutsideOfProject: true,
    options: { inlineSqlite: true, verifyPollIntervalMs: 5, verifyTimeoutMs: 25 }
  });
  assert.equal(failVerify.ok, false);
  assert.equal(failVerify.lsMatch, false);

  // 6) Canary detects undeclared project binding column added to conversation_summaries itself.
  const driftSumDb = new DatabaseSync(sb.summariesDbPath);
  driftSumDb.exec(
    "ALTER TABLE conversation_summaries ADD COLUMN secondary_project_id TEXT DEFAULT ''"
  );
  driftSumDb.close();
  const sumDriftCanary = await rehomeDrivers.runDifferentialLocusCanary(
    { agDir: sb.agDir, noCache: true },
    { inlineSqlite: true }
  );
  assert.equal(sumDriftCanary.ok, false);
  assert.equal(sumDriftCanary.code, rehomeMod.REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT);
});

test('16. Multi-root Lane C1 redaction + meter-session-export transcript parsing + AutoGuard snake_case, spaced monorepo & relative escape defense', async (t) => {
  const sb = makeSandbox(t, 'acv-c1-guard-');
  const cid = 'cccccccc-cccc-4ccc-8ccc-cccccccccc01';
  sb.createConvDb(cid, {
    projectId: 'proj-beta-multi',
    workspacePaths: [sb.projectB, sb.projectB2],
    environmentId: 'env-remote-worktree',
    steps: [{ userInput: { userResponse: 'multi-root turn' } }]
  });

  // Write real Antigravity export-format transcript.jsonl referencing BOTH projectB and projectB2 (plus file URI).
  const logsDir = path.join(sb.agDir, 'brain', cid, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    [
      JSON.stringify({
        type: 'USER_INPUT',
        step_index: 0,
        created_at: '2026-12-26T10:00:00.000Z',
        content: `<USER_REQUEST>\nCheck ${sb.projectB}/a.js and ${sb.projectB2}/b.js and ${sb.uriB2}\n</USER_REQUEST>`
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 1,
        created_at: '2026-12-26T10:00:05.000Z',
        content: `Inspected ${sb.projectB2}\\secret-dir\\config.ts cleanly.`
      })
    ].join('\n') + '\n',
    'utf8'
  );

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const pre = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-gamma' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pre.recommendedLane, 'C1');
  const com = await rehomeMod.handleRehomeCommit(
    { confirmToken: pre.confirmToken, lane: 'C1' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(com.ok, true, com.error);
  const briefText = com.handoffDraft.text;
  // Must have extracted real USER_INPUT & PLANNER_RESPONSE via meter-session-export parser (not empty placeholder).
  assert.equal(briefText.includes('No prior user/assistant messages'), false);
  assert.ok(briefText.includes('### USER'));
  assert.ok(briefText.includes('### ASSISTANT'));
  // BOTH multi-root source paths and encoded URI must be redacted!
  assert.equal(briefText.includes(sb.projectB), false);
  assert.equal(briefText.includes(sb.projectB2), false);
  assert.equal(briefText.includes(sb.uriB2), false);
  assert.ok(briefText.includes('<former-project>'));

  // AutoGuard Hook edge cases: snake_case conversation_id, spaced monorepo child active path, and relative ../ escape.
  const spacedMono = path.join(sb.root, 'my spaced repo');
  const spacedActive = path.join(spacedMono, 'packages', 'active pkg');
  const spacedFormerSibling = path.join(spacedMono, 'packages', 'other pkg');
  fs.mkdirSync(spacedActive, { recursive: true });
  fs.mkdirSync(spacedFormerSibling, { recursive: true });

  const qPath = path.join(sb.autoGuardStateDir, autoGuardHook.REHOME_QUARANTINE_FILENAME);
  fs.writeFileSync(
    qPath,
    JSON.stringify({
      version: 1,
      entries: {
        [cid]: {
          txId: 'rh_spaced_test',
          formerWorkspaceRoots: [fs.realpathSync(spacedMono)],
          activeWorkspaceRoots: [fs.realpathSync(spacedActive)],
          createdAt: new Date().toISOString(),
          liftedAt: null,
          liftedReason: null
        }
      }
    }),
    'utf8'
  );
  const hookCfg = {
    enabled: true,
    mode: 'smart',
    protectOutsideWorkspace: true,
    stateDir: sb.autoGuardStateDir
  };

  // 1) Quoted command targeting spaced active child in monorepo must NOT be falsely blocked!
  const activeCmdRes = autoGuardHook.evaluateToolCallPure(
    {
      conversation_id: cid, // snake_case
      workspacePaths: [spacedActive],
      toolCall: {
        name: 'run_command',
        args: { CommandLine: `git status "${path.join(spacedActive, 'src')}"`, Cwd: spacedActive }
      }
    },
    hookCfg
  );
  assert.equal(
    activeCmdRes.decision,
    'auto_approve',
    'spaced active monorepo child must win via deepest-prefix'
  );

  // 2) Relative escape (../other pkg/file.js) from active Cwd into former sibling must be DENIED!
  const relEscapeRes = autoGuardHook.evaluateToolCallPure(
    {
      hookArgsCommon: { root_conversation_id: cid },
      workspacePaths: [spacedActive],
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git diff "../other pkg/a.js"', Cwd: spacedActive }
      }
    },
    hookCfg
  );
  assert.equal(relEscapeRes.decision, 'deny');
  assert.equal(relEscapeRes.source, 'rehome_quarantine');
});

test('17. Real composer-drafts.js + session-rehome-ui.js integration: lossless flush, quarantine clear, Lane A1 real transfer, CJK menu & auto outside-pill', async () => {
  const listeners = new Map();
  const storageMap = new Map();
  const remoteSaved = new Map();
  const remoteDeleted = [];

  const createDomEl = (tag) => {
    const attrs = new Map();
    const elListeners = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag || 'DIV').toUpperCase(),
      children: [],
      parentNode: null,
      parentElement: null,
      isConnected: true,
      style: {},
      className: '',
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      _innerHTML: '',
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(v) {
        this._innerHTML = String(v ?? '');
        if (!this._innerHTML) this.children.length = 0;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      appendChild(child) {
        child.parentNode = this;
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null;
        child.parentElement = null;
      },
      querySelector(sel) {
        for (const ch of this.children) {
          const tid = ch.getAttribute?.('data-testid') || '';
          if (tid && sel.includes(tid)) return ch;
          if (sel === 'header' && ch.tagName === 'HEADER') return ch;
          if (sel === '[role="menu"]' && ch.getAttribute?.('role') === 'menu') return ch;
          const nested = ch.querySelector?.(sel);
          if (nested) return nested;
        }
        return null;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.includes('textarea') && ch.tagName === 'TEXTAREA') res.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return res;
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, []);
        elListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = elListeners.get(type);
        if (!arr) return;
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      dispatchEvent(ev) {
        for (const fn of elListeners.get(ev?.type) || []) fn(ev);
        return true;
      }
    };
    return el;
  };

  const docListeners = new Map();
  const body = createDomEl('body');
  const head = createDomEl('head');
  const header = createDomEl('header');
  body.appendChild(header);
  const composerBox = createDomEl('div');
  composerBox.className = 'surface-composer';
  composerBox.setAttribute('data-testid', 'agent-input-box');
  composerBox.getBoundingClientRect = () => ({
    width: 520,
    height: 100,
    top: 390,
    bottom: 490,
    left: 90,
    right: 610
  });
  body.appendChild(composerBox);

  const textarea = createDomEl('textarea');
  textarea.setAttribute('data-testid', 'chat-input');
  textarea.getBoundingClientRect = () => ({
    width: 500,
    height: 80,
    top: 400,
    bottom: 480,
    left: 100,
    right: 600
  });
  textarea.closest = (sel) =>
    String(sel || '').includes('surface-composer') || String(sel || '').includes('agent-input-box')
      ? composerBox
      : null;
  textarea.value = 'unsaved live draft before rehome';
  composerBox.appendChild(textarea);

  let currentProjectId = 'proj-alpha';
  let currentConvId = '';
  const mockDoc = {
    body,
    head,
    activeElement: textarea,
    createElement: createDomEl,
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || ''), parentNode: null }),
    getElementById: (id) => head.children.find((c) => c.id === id) || null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    }
  };

  const observerCallbacks = [];
  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/c/_new', href: 'http://127.0.0.1/c/_new' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    MutationObserver: class MockMutationObserver {
      constructor(cb) {
        observerCallbacks.push(cb);
      }
      observe() {}
      disconnect() {}
    },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k) => {
        storageMap.delete(k);
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(listeners.get(ev?.type) || [])]) fn(ev);
      return true;
    }
  };

  // Mount REAL composer-drafts.js controller!
  const draftsCtrl = composerDraftsUi.createComposerDraftsController({
    document: mockDoc,
    window: mockWin,
    storage: mockWin.localStorage,
    enabled: true,
    enableScopePoll: false,
    debounceMs: 60000,
    getScopeKey: () => currentConvId || '',
    getProjectId: () => currentProjectId,
    saveDraftRemote: async (scopeKey, text) => {
      remoteSaved.set(scopeKey, text);
      return { ok: true };
    },
    deleteDraftRemote: async (scopeKey) => {
      remoteDeleted.push(scopeKey);
      remoteSaved.delete(scopeKey);
      return { ok: true };
    }
  });
  draftsCtrl.start();

  // Mount REAL session-rehome-ui.js controller wired to the same window/document!
  let activeCid = 'dddddddd-dddd-4ddd-8ddd-dddddddddd01';
  let activeIsOutside = true;
  const rehomeCtrl = sessionRehomeUi.createSessionRehomeController({
    document: mockDoc,
    window: mockWin,
    getLang: () => 'zh-CN',
    enableOutsidePillAutoSync: false,
    getCurrentSessionId: () => activeCid,
    resolveCurrentSessionProject: () => ({
      projectId: activeIsOutside ? 'outside-of-project' : 'proj-beta',
      isOutsideOfProject: activeIsOutside
    })
  });
  rehomeCtrl.start();

  // Simulate user typing into live editor (creates debounced pendingDraftPayload with 60s timer).
  for (const fn of docListeners.get('input') || []) fn({ target: textarea, isTrusted: true });

  // 1) Lane A1 real draft transfer via lossless flush + ag:composer-drafts-changed movedFrom!
  const a1Res = await rehomeCtrl.switchUninstantiatedDraftProject('proj-alpha', 'proj-beta');
  assert.equal(a1Res.ok, true);
  assert.equal(a1Res.movedText, 'unsaved live draft before rehome');
  assert.equal(
    remoteSaved.get('draft:new:proj-beta'),
    'unsaved live draft before rehome',
    'Lane A1 must genuinely persist draft under target project key'
  );
  assert.ok(remoteDeleted.includes('draft:new:proj-alpha'), 'Lane A1 must delete old draft key');

  // 2) Quarantine event clears live editor and renders read-only banner without losing text.
  currentConvId = activeCid;
  mockWin.location.pathname = `/c/${activeCid}`;
  textarea.value = 'dangerous ./run-old.sh';
  for (const fn of docListeners.get('input') || []) fn({ target: textarea, isTrusted: true });
  mockWin.dispatchEvent(
    new mockWin.CustomEvent('ag:composer-drafts-quarantine-rehome', {
      detail: { scopeKey: activeCid, text: 'dangerous ./run-old.sh', title: 'Quarantined' }
    })
  );
  assert.equal(textarea.value, '', 'live editor must be cleared on rehome quarantine');
  const qBanner = body.querySelector('[data-testid="ag-rehome-quarantined-draft-banner"]');
  assert.ok(qBanner, 'read-only quarantined draft banner must be mounted');

  // 3) Localized CJK session menu triggers auto-injection, while host group/sort customizer menu does NOT!
  const rowEl = createDomEl('a');
  rowEl.setAttribute('href', `/c/${activeCid}`);
  for (const fn of docListeners.get('contextmenu') || []) fn({ target: rowEl });

  const cjkSessionMenu = createDomEl('div');
  cjkSessionMenu.setAttribute('role', 'menu');
  cjkSessionMenu.textContent = '重命名 归档 删除';
  for (const cb of observerCallbacks) cb([{ addedNodes: [cjkSessionMenu] }]);
  assert.ok(
    cjkSessionMenu.querySelector('[data-testid="ag-rehome-menu-item"]'),
    'CJK localized single-session menu must receive Rehome menu item'
  );

  const customizerMenu = createDomEl('div');
  customizerMenu.setAttribute('role', 'menu');
  customizerMenu.textContent = '分组依据 排序方式 删除';
  for (const cb of observerCallbacks) cb([{ addedNodes: [customizerMenu] }]);
  assert.equal(
    customizerMenu.querySelector('[data-testid="ag-rehome-menu-item"]'),
    null,
    'Host group/sort customizer menu must NOT receive Rehome item'
  );

  // 4) Auto outside-of-project pill sync mounts on outside-of-project and unmounts once moved to project.
  rehomeCtrl.syncActiveOutsidePillFromHost();
  assert.equal(rehomeCtrl.getState().outsidePillMounted, true);
  activeIsOutside = false;
  rehomeCtrl.syncActiveOutsidePillFromHost();
  assert.equal(rehomeCtrl.getState().outsidePillMounted, false);

  rehomeCtrl.dispose();
  draftsCtrl.dispose();
});

test('18. Lane B2 draft move/quarantine + vault LRU prune, native UpdateConversation archive/unarchive, indexed closure optimization, and dock Migrate delegation', async (t) => {
  const sb = makeSandbox(t, 'acv-p0-p1-fixes-');

  // Track native ConversationService calls while ensuring source .db files stay 100% intact.
  const nativeAnnotationsByCid = new Map();
  const convServiceCalls = [];
  const baseLsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const lsApiWithConv = {
    ...baseLsApi,
    async callConversationService(method, body = {}) {
      convServiceCalls.push({ method, body });
      if (method === 'ListConversations') return { conversations: [] };
      if (method === 'GetConversation') {
        const cid = body.conversationId;
        const cur = nativeAnnotationsByCid.get(cid) || {
          title: 'Keep Existing Title',
          archived: false
        };
        return { conversation: { id: cid, annotations: cur } };
      }
      if (method === 'UpdateConversation') {
        nativeAnnotationsByCid.set(body.conversationId, { ...(body.annotations || {}) });
        return { conversation: { id: body.conversationId, annotations: body.annotations } };
      }
      return {};
    }
  };

  // Seed an expired vault backup snapshot (> 7 days old) to confirm Lane B2 invokes pruneRehomeVaultLru.
  const staleVaultDir = path.join(sb.stateDir, 'rehome_vault', 'rh_old_expired_tx');
  const staleSnapPath = path.join(staleVaultDir, 'stale.vacuum.sqlite');
  fs.mkdirSync(staleVaultDir, { recursive: true });
  fs.writeFileSync(staleSnapPath, Buffer.alloc(1024, 0x41));
  fs.writeFileSync(
    path.join(staleVaultDir, 'journal.json'),
    JSON.stringify({
      txId: 'rh_old_expired_tx',
      state: 'COMMITTED',
      createdAt: '2020-01-01T00:00:00.000Z',
      items: [{ cascadeId: 'stale-cid', backupFile: 'stale.vacuum.sqlite' }]
    }),
    'utf8'
  );

  // (a) Lane B2 outside-of-project -> proj-beta with plain-text draft:
  // non-quarantined draft moves cleanly to newSessionId, source archived natively + in plugin while .db stays intact.
  const cidPlain = 'eeee1111-1111-4111-8111-111111111101';
  sb.createConvDb(cidPlain, {
    projectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    steps: [{ userInput: { userResponse: 'Discuss system design' } }]
  });
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidPlain}.lock`), 'warm', 'utf8');
  collectorMod.handleComposerDraftsAction(
    {
      action: 'save',
      scopeKey: cidPlain,
      text: 'Continue reviewing API contract',
      updatedAt: Date.now()
    },
    { agDir: sb.settingsDir }
  );

  const prePlain = await rehomeMod.handleRehomePreflight(
    { sessionId: cidPlain, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsApiWithConv }
  );
  assert.equal(prePlain.ok, true, prePlain.error);
  assert.equal(prePlain.recommendedLane, 'B2');

  const comPlain = await rehomeMod.handleRehomeCommit(
    { confirmToken: prePlain.confirmToken, lane: 'B2', options: { archiveSource: true } },
    { ...sb.baseOpts, lsApi: lsApiWithConv }
  );
  assert.equal(comPlain.ok, true, comPlain.error);
  assert.equal(
    comPlain.draftQuarantined,
    false,
    'plain outside-of-project draft should not be quarantined in Lane B2'
  );
  assert.equal(comPlain.handoffDraft?.scopeKey, comPlain.newSessionId);
  assert.equal(comPlain.handoffDraft?.text, 'Continue reviewing API contract');
  assert.equal(
    collectorMod.handleComposerDraftsAction(
      { action: 'get', scopeKey: comPlain.newSessionId },
      { agDir: sb.settingsDir }
    )?.draft?.text,
    'Continue reviewing API contract',
    'non-quarantined draft must be persisted on newSessionId'
  );
  assert.equal(
    collectorMod.handleComposerDraftsAction(
      { action: 'get', scopeKey: cidPlain },
      { agDir: sb.settingsDir }
    )?.draft?.text || '',
    '',
    'moved draft must be cleared from C_old'
  );
  assert.equal(
    fs.existsSync(staleSnapPath),
    false,
    'Lane B2 commit must invoke pruneRehomeVaultLru to evict expired snapshots'
  );
  assert.equal(
    fs.existsSync(path.join(staleVaultDir, 'journal.json')),
    true,
    'LRU prune keeps lightweight audit journal.json'
  );
  assert.equal(comPlain.nativeSourceArchived, true);
  assert.equal(
    nativeAnnotationsByCid.get(cidPlain)?.archived,
    true,
    'native UpdateConversation must set archived=true'
  );
  assert.equal(
    nativeAnnotationsByCid.get(cidPlain)?.title,
    'Keep Existing Title',
    'native UpdateConversation must preserve existing annotations'
  );
  assert.equal(
    fs.existsSync(path.join(sb.agDir, 'conversations', `${cidPlain}.db`)),
    true,
    'source .db must stay intact for lossless Undo'
  );

  // Undo Lane B2 unarchives natively + in plugin and restores preDraftText back to C_old.
  const undoPlain = await rehomeMod.handleRehomeUndo(
    { txId: comPlain.txId },
    { ...sb.baseOpts, lsApi: lsApiWithConv }
  );
  assert.equal(undoPlain.ok, true, undoPlain.error);
  assert.equal(undoPlain.nativeSourceUnarchived, true);
  assert.equal(
    nativeAnnotationsByCid.get(cidPlain)?.archived,
    false,
    'Undo must unarchive source via native UpdateConversation'
  );
  assert.equal(
    collectorMod.handleComposerDraftsAction(
      { action: 'get', scopeKey: cidPlain },
      { agDir: sb.settingsDir }
    )?.draft?.text,
    'Continue reviewing API contract',
    'Undo must restore pre-rehome draft back to C_old'
  );

  // (b) Lane B2 from real project A -> project B with risky draft:
  // draft is quarantined, cleared from C_old, and returned as quarantinedDraftText for C_new.
  const cidRisky = 'eeee2222-2222-4222-8222-222222222202';
  sb.createConvDb(cidRisky, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'Light discussion' } }]
  });
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidRisky}.lock`), 'warm', 'utf8');
  collectorMod.handleComposerDraftsAction(
    {
      action: 'save',
      scopeKey: cidRisky,
      text: 'run ./scripts/reset-db.sh',
      updatedAt: Date.now()
    },
    { agDir: sb.settingsDir }
  );
  const preRisky = await rehomeMod.handleRehomePreflight(
    { sessionId: cidRisky, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsApiWithConv }
  );
  assert.equal(preRisky.recommendedLane, 'B2');
  const comRisky = await rehomeMod.handleRehomeCommit(
    { confirmToken: preRisky.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi: lsApiWithConv }
  );
  assert.equal(comRisky.ok, true, comRisky.error);
  assert.equal(comRisky.draftQuarantined, true);
  assert.equal(comRisky.quarantinedDraftText, 'run ./scripts/reset-db.sh');
  assert.equal(
    collectorMod.handleComposerDraftsAction(
      { action: 'get', scopeKey: cidRisky },
      { agDir: sb.settingsDir }
    )?.draft?.text || '',
    '',
    'quarantined draft must be cleared from C_old'
  );

  // (c) Fast indexed closure scan: indexed DBs with nested raw_summary f17 are NOT re-opened,
  // while unindexed DBs missing from conversation_summaries.db ARE still scanned and discovered.
  const rootFast = 'eeee3333-3333-4333-8333-333333333301';
  const unindexedChild = 'eeee3333-3333-4333-8333-333333333302';
  const indexedUnrelated = 'eeee3333-3333-4333-8333-333333333303';
  sb.createConvDb(rootFast, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'root' } }]
  });
  sb.createConvDb(unindexedChild, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    parentId: rootFast,
    rootId: rootFast,
    nestingDepth: 1
  });
  sb.createConvDb(indexedUnrelated, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'unrelated' } }]
  });
  // Remove unindexedChild from conversation_summaries.db and replace indexedUnrelated raw_summary with real nested f17 metadata.
  const sdbFast = new DatabaseSync(sb.summariesDbPath);
  sdbFast
    .prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?')
    .run(unindexedChild);
  sdbFast.prepare('DELETE FROM conversation_parents WHERE conversation_id = ?').run(unindexedChild);
  const realNestedSum = protoPatch.patchCascadeTrajectorySummary(Buffer.alloc(0), {
    targetProjectId: 'proj-alpha',
    workspaceTargets: [protoPatch.normalizeWorkspaceUriPair(sb.projectA, { homeDir: sb.homeDir })],
    rootConversationId: indexedUnrelated
  });
  sdbFast
    .prepare('UPDATE conversation_summaries SET raw_summary = ? WHERE conversation_id = ?')
    .run(realNestedSum, indexedUnrelated);
  sdbFast.close();

  rehomeMod.clearClosureParentCacheForTest();
  const dirsFast = rehomeMod.resolveRehomeDirs(sb.baseOpts);
  const fastClosure = await rehomeMod.computeSessionClosure(rootFast, dirsFast, {
    ...sb.baseOpts,
    noClosureCache: true
  });
  assert.deepEqual(
    new Set(fastClosure.closureIds),
    new Set([rootFast, unindexedChild]),
    'unindexed child DB must still be discovered'
  );

  // (d) Legacy migrate_project is rejected by dispatchRehomeAction with ERR_REHOME_LEGACY_MIGRATE_DEPRECATED.
  assert.equal(rehomeMod.isLegacyMigrateActionName('migrate_project'), true);
  const depRes = await rehomeMod.dispatchRehomeAction(
    { action: 'migrate_project', sessionIds: [cidPlain], targetProject: sb.projectB },
    sb.baseOpts
  );
  assert.equal(depRes.ok, false);
  assert.equal(depRes.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_LEGACY_MIGRATE_DEPRECATED);

  // (e) Batch dock Migrate button delegates to real session-rehome-ui (single & multi-selection sequential queue), never legacy migrate_project.
  const batchUi = require('../src/renderer/session-batch-manager');
  const delegatedCalls = [];
  const sentBackendActions = [];
  const makeMiniEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      hidden: false,
      disabled: false,
      className: '',
      textContent: '',
      innerHTML: '',
      style: {},
      children,
      parentNode: null,
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(c) {
        c.parentNode = el;
        children.push(c);
        return c;
      },
      removeChild(c) {
        const i = children.indexOf(c);
        if (i >= 0) children.splice(i, 1);
        c.parentNode = null;
        return c;
      },
      addEventListener(t, fn) {
        if (!listeners.has(t)) listeners.set(t, []);
        listeners.get(t).push(fn);
      },
      removeEventListener(t, fn) {
        const arr = listeners.get(t) || [];
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      },
      click() {
        for (const fn of [...(listeners.get('click') || [])])
          fn({ target: el, preventDefault() {}, stopPropagation() {} });
      },
      focus() {},
      querySelector(sel) {
        const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const walk = (n) => {
          if (n.getAttribute?.(m[1]) === m[2]) return n;
          for (const ch of n.children || []) {
            const r = walk(ch);
            if (r) return r;
          }
          return null;
        };
        return walk(el);
      },
      querySelectorAll() {
        return [];
      }
    };
    return el;
  };
  const bodyEl = makeMiniEl('body');
  const headEl = makeMiniEl('head');
  const miniDoc = {
    body: bodyEl,
    head: headEl,
    documentElement: makeMiniEl('html'),
    createElement: makeMiniEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: () => null,
    querySelector: (s) => bodyEl.querySelector(s),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const miniWin = {
    document: miniDoc,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    }
  };
  const batchCtrl = batchUi.createSessionBatchController({
    document: miniDoc,
    window: miniWin,
    getLang: () => 'zh-CN',
    onRequestSessionRehome: async (ids, opts) => {
      delegatedCalls.push(ids);
      opts?.onSessionRehomed?.([ids[0]]);
      return { ok: true, delegatedIds: ids };
    },
    invokeBatchAction: async (payload) => {
      sentBackendActions.push(payload.action);
      return { ok: true };
    }
  });
  batchCtrl.start();
  batchCtrl.enterSelectionMode();
  batchCtrl.selectSession('11111111-1111-4111-8111-111111111191');
  batchCtrl.selectSession('11111111-1111-4111-8111-111111111192');
  const dockRes = await batchCtrl.triggerDockMigrate();
  assert.equal(dockRes.ok, true);
  assert.deepEqual(delegatedCalls, [
    ['11111111-1111-4111-8111-111111111191', '11111111-1111-4111-8111-111111111192']
  ]);
  assert.deepEqual(
    batchCtrl.getSelectedIds(),
    ['11111111-1111-4111-8111-111111111192'],
    'migrated session must be deselected while remaining queued session stays selected'
  );
  assert.equal(
    sentBackendActions.includes('migrate_project'),
    false,
    'dock migrate must NEVER call legacy migrate_project'
  );
  batchCtrl.dispose();

  // (f) verifyRehomeWriteThrough verifies cold sessions outside GetAllCascadeTrajectories top-N via GetConversation (and fails closed on mismatch).
  const coldCid = 'eeee4444-4444-4444-8444-444444444401';
  sb.createConvDb(coldCid, {
    projectId: 'proj-beta',
    workspacePaths: [sb.projectB],
    rootId: coldCid,
    steps: [{ userInput: { userResponse: 'cold' } }]
  });
  const coldLsOk = {
    async call(method) {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      return {};
    },
    async callConversationService(method, body) {
      if (method === 'GetConversation' && body.conversationId === coldCid) {
        return { id: coldCid, metadata: { projectId: 'proj-beta', rootConversationId: coldCid } };
      }
      return {};
    }
  };
  const coldOkRes = await rehomeDrivers.verifyRehomeWriteThrough({
    lsApi: coldLsOk,
    agDir: sb.agDir,
    cascadeId: coldCid,
    targetProjectId: 'proj-beta',
    isOutsideOfProject: false,
    expectedRootConversationId: coldCid,
    options: { inlineSqlite: true, verifyPollIntervalMs: 5, verifyTimeoutMs: 40 }
  });
  assert.equal(
    coldOkRes.ok,
    true,
    'cold session outside GetAllCascadeTrajectories window must verify via GetConversation'
  );
  assert.equal(coldOkRes.lsProjectId, 'proj-beta');

  const coldLsMismatch = {
    async call(method) {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      return {};
    },
    async callConversationService(method) {
      if (method === 'GetConversation')
        return { id: coldCid, metadata: { projectId: 'proj-alpha', rootConversationId: coldCid } };
      return {};
    }
  };
  const coldFailRes = await rehomeDrivers.verifyRehomeWriteThrough({
    lsApi: coldLsMismatch,
    agDir: sb.agDir,
    cascadeId: coldCid,
    targetProjectId: 'proj-beta',
    isOutsideOfProject: false,
    expectedRootConversationId: coldCid,
    options: { inlineSqlite: true, verifyPollIntervalMs: 5, verifyTimeoutMs: 30 }
  });
  assert.equal(coldFailRes.ok, false, 'GetConversation projectId mismatch must fail closed');
  assert.equal(coldFailRes.lsMatch, false);
});

test('19. Adversarial review regressions: U1 write-through convergence & warm guard, rollback timestamp monotonicity, corrupt/missing summary fallback, B2 Undo new-turn preservation, and UI quarantine/race/queue fixes', async (t) => {
  const sb = makeSandbox(t, 'acv-adv-regressions-');

  // (a) U1_PRISTINE waits for LS async write-through debounce (~45ms simulated) before returning,
  // preventing stale summaryHash / ERR_REHOME_STATE_DRIFT on immediate follow-up preflight+commit.
  const cidRace = 'ffff1111-1111-4111-8111-111111111101';
  sb.createConvDb(cidRace, {
    projectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    steps: [{ userInput: { userResponse: 'u1 race check' } }]
  });
  const delayedLsApi = sb.createMockLsApi({ writeThroughDelayMs: 45 });
  const preRace1 = await rehomeMod.handleRehomePreflight(
    { sessionId: cidRace, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(preRace1.ok, true, preRace1.error);
  const comRace1 = await rehomeMod.handleRehomeCommit(
    { confirmToken: preRace1.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(comRace1.ok, true, comRace1.error);

  const undoRace1 = await rehomeMod.handleRehomeUndo(
    { txId: comRace1.txId },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(undoRace1.ok, true, undoRace1.error);
  assert.equal(undoRace1.undoMode, 'U1_PRISTINE');
  const sumImmediatelyAfterUndo = rehomeDrivers.runSqliteTaskSync({
    op: 'read_summary_row',
    summariesDbPath: sb.summariesDbPath,
    cascadeId: cidRace
  });
  assert.equal(
    sumImmediatelyAfterUndo.row?.projectId,
    protoPatch.OUTSIDE_OF_PROJECT_ID,
    'U1_PRISTINE must wait until conversation_summaries.db reflects restored projectId before returning'
  );
  // Immediate follow-up preflight + commit must NOT fail with ERR_REHOME_STATE_DRIFT!
  const preRace2 = await rehomeMod.handleRehomePreflight(
    { sessionId: cidRace, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(preRace2.ok, true, preRace2.error);
  const comRace2 = await rehomeMod.handleRehomeCommit(
    { confirmToken: preRace2.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(
    comRace2.ok,
    true,
    `follow-up commit after U1 undo must succeed without drift: ${comRace2.error}`
  );

  // (b) U1_PRISTINE refuses to mutate disk when session is warm (presence lock present), preventing hot split-brain.
  const lockWarm = path.join(sb.agDir, 'presence', `${cidRace}.lock`);
  fs.writeFileSync(lockWarm, 'warm', 'utf8');
  const warmU1 = await rehomeMod.handleRehomeUndo(
    { txId: comRace2.txId },
    { ...sb.baseOpts, lsApi: delayedLsApi }
  );
  assert.equal(warmU1.ok, false, 'U1_PRISTINE must block when session is warm in LS memory');
  assert.equal(warmU1.code, rehomeMod.REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK);
  fs.unlinkSync(lockWarm);

  // (c) bumpCascadeSummaryTimestampOnly strictly exceeds current summary timestamp even when future-skewed.
  const futureSec = 2500000000n;
  const origSumFuture = Buffer.concat([
    protoPatch.encodeFieldString(1, 'Future Ts'),
    protoPatch.encodeFieldBytes(3, protoPatch.encodeTimestampProto(futureSec, 500)),
    protoPatch.encodeFieldString(17, 'proj-alpha')
  ]);
  const bumpedPastCurrent = protoPatch.bumpCascadeSummaryTimestampOnly(
    origSumFuture,
    Date.now(),
    futureSec + 5n
  );
  const bumpedParsed = protoPatch.inspectRawSummaryBlob(bumpedPastCurrent);
  assert.ok(
    bumpedParsed.lastModified.seconds > futureSec + 5n,
    'rollback timestamp must strictly exceed current DB timestamp'
  );

  // (d) patchCascadeTrajectorySummary recovers from corrupt raw_summary bytes when metadataBlobBuf is provided,
  // and ColdCloneRekeyDriver preserves stepCount + valid protocol defaults when source raw_summary is missing/corrupt.
  const metaFallback = protoPatch.patchTrajectoryMetadataBlob(Buffer.alloc(0), {
    targetProjectId: 'proj-beta',
    workspaceTargets: [protoPatch.normalizeWorkspaceUriPair(sb.projectB, { homeDir: sb.homeDir })],
    rootConversationId: 'ffff2222-2222-4222-8222-222222222201'
  });
  const recoveredSum = protoPatch.patchCascadeTrajectorySummary(
    Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]),
    {
      targetProjectId: 'proj-beta',
      workspaceTargets: [
        protoPatch.normalizeWorkspaceUriPair(sb.projectB, { homeDir: sb.homeDir })
      ],
      rootConversationId: 'ffff2222-2222-4222-8222-222222222201',
      trajectoryId: 'ffff2222-2222-4222-8222-222222222299',
      metadataBlobBuf: metaFallback,
      fallbackTitle: 'Recovered Title',
      fallbackStepCount: 4
    }
  );
  const parsedRecovered = protoPatch.inspectRawSummaryBlob(recoveredSum);
  assert.equal(parsedRecovered.title, 'Recovered Title');
  assert.equal(parsedRecovered.stepCount, 4);
  assert.equal(parsedRecovered.projectId, 'proj-beta');
  assert.equal(parsedRecovered.rootConversationId, 'ffff2222-2222-4222-8222-222222222201');
  assert.equal(parsedRecovered.trajectoryId, 'ffff2222-2222-4222-8222-222222222299');
  assert.ok(
    parsedRecovered.fieldNumbers.includes(5) &&
      parsedRecovered.fieldNumbers.includes(7) &&
      parsedRecovered.fieldNumbers.includes(22)
  );

  const cidNoSum = 'ffff3333-3333-4333-8333-333333333301';
  sb.createConvDb(cidNoSum, {
    projectId: protoPatch.OUTSIDE_OF_PROJECT_ID,
    steps: [
      { userInput: { userResponse: 's1' } },
      { assistantResponse: { text: 'a1' } },
      { userInput: { userResponse: 's2' } }
    ]
  });
  // Delete source summary row so ColdCloneRekeyDriver must synthesize from DB + metadataBlobBuf.
  const sdbDel = new DatabaseSync(sb.summariesDbPath);
  sdbDel.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(cidNoSum);
  sdbDel.close();
  const fastLsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const cloneNoSum = await rehomeDrivers.ColdCloneRekeyDriver.execute({
    rootCascadeId: cidNoSum,
    targetProjectId: 'proj-beta',
    workspaceTargets: [protoPatch.normalizeWorkspaceUriPair(sb.projectB, { homeDir: sb.homeDir })],
    isOutsideOfProject: false,
    agDir: sb.agDir,
    lsApi: fastLsApi,
    options: sb.baseOpts
  });
  assert.equal(cloneNoSum.ok, true, cloneNoSum.error);
  const noSumAfter = rehomeDrivers.runSqliteTaskSync({
    op: 'read_summary_row',
    summariesDbPath: sb.summariesDbPath,
    cascadeId: cloneNoSum.newSessionId
  });
  assert.equal(noSumAfter.found, true);
  assert.equal(
    protoPatch.inspectRawSummaryBlob(Buffer.from(noSumAfter.row.rawSummaryHex, 'hex')).stepCount,
    3
  );

  // (e) Lane B2 Undo preserves C_new unarchived when C_new gained new user turns,
  // and cleans unmodified moved draft from C_new when C_new had zero new turns.
  const nativeArchMap = new Map();
  const lsWithArch = {
    ...fastLsApi,
    async callConversationService(method, body = {}) {
      if (method === 'GetConversation')
        return {
          id: body.conversationId,
          annotations: nativeArchMap.get(body.conversationId) || { archived: false }
        };
      if (method === 'UpdateConversation') {
        nativeArchMap.set(body.conversationId, { ...(body.annotations || {}) });
        return { ok: true };
      }
      return {};
    }
  };
  const cidB2Turns = 'ffff4444-4444-4444-8444-444444444401';
  sb.createConvDb(cidB2Turns, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ userInput: { userResponse: 'orig turn' } }]
  });
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidB2Turns}.lock`), 'warm', 'utf8');
  const preB2T = await rehomeMod.handleRehomePreflight(
    { sessionId: cidB2Turns, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi: lsWithArch }
  );
  const comB2T = await rehomeMod.handleRehomeCommit(
    { confirmToken: preB2T.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi: lsWithArch }
  );
  assert.equal(comB2T.ok, true, comB2T.error);
  // Add a brand-new turn to C_new before undoing.
  const b2NewDb = new DatabaseSync(
    path.join(sb.agDir, 'conversations', `${comB2T.newSessionId}.db`)
  );
  b2NewDb
    .prepare('INSERT INTO steps (step_index, data) VALUES (?, ?)')
    .run(
      1,
      Buffer.from(JSON.stringify({ userInput: { userResponse: 'new turn in clone' } }), 'utf8')
    );
  b2NewDb.close();
  const undoB2T = await rehomeMod.handleRehomeUndo(
    { txId: comB2T.txId },
    { ...sb.baseOpts, lsApi: lsWithArch }
  );
  assert.equal(undoB2T.ok, true, undoB2T.error);
  assert.equal(undoB2T.preservedNewTurns, 1);
  assert.equal(undoB2T.keptNewSessionVisible, true);
  assert.notEqual(
    nativeArchMap.get(comB2T.newSessionId)?.archived,
    true,
    'C_new with new turns must NOT be archived on B2 Undo'
  );
  assert.equal(
    nativeArchMap.get(cidB2Turns)?.archived,
    false,
    'C_old must still be unarchived on B2 Undo'
  );

  // (f) UI regressions: Lane C1 quarantine clears source sessionId (NOT newSessionId),
  // preflightSeq prevents stale dropdown responses from overwriting newer selection,
  // and sequential queue forwards chosen targetProjectId to the next session.
  const uiEvents = [];
  const createEl = (tag) => {
    const attrs = new Map();
    const elListeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      parentNode: null,
      style: {},
      className: '',
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      textContent: '',
      _innerHTML: '',
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(v) {
        this._innerHTML = String(v ?? '');
        if (!this._innerHTML) this.children.length = 0;
      },
      get firstChild() {
        return this.children[0] || null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      appendChild(c) {
        c.parentNode = el;
        el.children.push(c);
        return c;
      },
      removeChild(c) {
        const i = el.children.indexOf(c);
        if (i >= 0) el.children.splice(i, 1);
        c.parentNode = null;
      },
      addEventListener(t, fn) {
        if (!elListeners.has(t)) elListeners.set(t, []);
        elListeners.get(t).push(fn);
      },
      dispatchChange(val) {
        el.value = val;
        for (const fn of elListeners.get('change') || []) fn({ target: el });
      },
      querySelector(sel) {
        const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
        if (!m) return null;
        const walk = (n) => {
          if (n.getAttribute?.(m[1]) === m[2]) return n;
          for (const ch of n.children || []) {
            const r = walk(ch);
            if (r) return r;
          }
          return null;
        };
        return walk(el);
      }
    };
    return el;
  };
  const body = createEl('body');
  const head = createEl('head');
  const mockDoc = {
    body,
    head,
    createElement: createEl,
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || ''), parentNode: null }),
    getElementById: (id) => head.children.find((c) => c.id === id) || null,
    querySelector: (s) => body.querySelector(s)
  };
  const mockWin = {
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    dispatchEvent(ev) {
      uiEvents.push(ev);
      return true;
    }
  };

  let resolveSlowPreflight = null;
  const seenPreflightTargets = [];
  const committedTokens = [];
  const uiCtrl = sessionRehomeUi.createSessionRehomeController({
    document: mockDoc,
    window: mockWin,
    getLang: () => 'en',
    enableOutsidePillAutoSync: false,
    invokeBatchAction: async (req) => {
      if (req.action === 'rehome_list_projects') {
        return {
          ok: true,
          projects: [
            {
              id: 'proj-alpha',
              name: 'Alpha',
              workspacePaths: ['D:\\a'],
              isOutsideOfProject: false
            },
            { id: 'proj-beta', name: 'Beta', workspacePaths: ['D:\\b'], isOutsideOfProject: false }
          ]
        };
      }
      if (req.action === 'rehome_preflight') {
        seenPreflightTargets.push({
          sessionId: req.sessionId,
          targetProjectId: req.targetProjectId
        });
        if (
          req.sessionId === '11111111-1111-4111-8111-1111111111a1' &&
          req.targetProjectId === 'proj-alpha'
        ) {
          return await new Promise((resolve) => {
            resolveSlowPreflight = () =>
              resolve({
                ok: true,
                confirmToken: 'tok-stale-alpha',
                recommendedLane: 'C1',
                warmthHint: 'cold',
                riskReport: { level: 'high' },
                trustCheck: { allowedInPlace: false },
                closureTree: [{ cascadeId: req.sessionId, isRoot: true }]
              });
          });
        }
        return {
          ok: true,
          confirmToken: `tok-${req.sessionId.slice(-2)}-${req.targetProjectId}`,
          recommendedLane: 'C1',
          warmthHint: 'cold',
          riskReport: { level: 'high' },
          trustCheck: { allowedInPlace: false },
          closureTree: [{ cascadeId: req.sessionId, isRoot: true }]
        };
      }
      if (req.action === 'rehome_commit') {
        committedTokens.push(req.confirmToken);
        return {
          ok: true,
          txId: 'rh_c1_ui',
          state: 'COMMITTED',
          laneUsed: 'C1',
          migratedIds: ['11111111-1111-4111-8111-1111111111a1'],
          newSessionId: '22222222-2222-4222-8222-2222222222b1',
          handoffDraft: {
            scopeKey: '22222222-2222-4222-8222-2222222222b1',
            text: '# Handoff Brief'
          },
          draftQuarantined: true,
          quarantinedDraftText: 'stale draft from C_old',
          undoAvailable: true
        };
      }
      return { ok: false };
    }
  });
  uiCtrl.start();

  // Open sequential queue of 2 sessions; initial preflight for proj-alpha hangs while user switches to proj-beta.
  const openPromise = uiCtrl.openRehomeForSelection([
    '11111111-1111-4111-8111-1111111111a1',
    '11111111-1111-4111-8111-1111111111a2'
  ]);
  // Wait microtasks until list_projects settles and slow preflight for proj-alpha is in-flight.
  await new Promise((r) => setTimeout(r, 15));
  const selectEl = body.querySelector('[data-testid="ag-rehome-project-select"]');
  assert.ok(selectEl, 'project select must be rendered');
  selectEl.dispatchChange('proj-beta');
  await new Promise((r) => setTimeout(r, 15));
  // Now resolve the slow proj-alpha preflight AFTER proj-beta has already settled!
  resolveSlowPreflight?.();
  await openPromise;
  await new Promise((r) => setTimeout(r, 10));

  const uiCommit = await uiCtrl.submitActiveRehome();
  assert.equal(uiCommit.ok, true);
  assert.deepEqual(
    committedTokens,
    ['tok-a1-proj-beta'],
    'stale slow preflight for proj-alpha must NOT overwrite newer proj-beta token'
  );

  const qEv = uiEvents.find((e) => e.type === 'ag:composer-drafts-quarantine-rehome');
  assert.ok(qEv, 'quarantine event must be dispatched');
  assert.equal(
    qEv.detail.scopeKey,
    '11111111-1111-4111-8111-1111111111a1',
    'quarantine event must clear source sessionId (C_old), NEVER newSessionId holding Lane C1 handoffDraft'
  );

  // Wait for queued session #2 to open and confirm it preserved chosen targetProjectId = 'proj-beta'!
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    seenPreflightTargets.some(
      (p) =>
        p.sessionId === '11111111-1111-4111-8111-1111111111a2' && p.targetProjectId === 'proj-beta'
    ),
    'sequential queue must forward previously chosen targetProjectId to next session'
  );

  // Verify quarantined draft banner CSS in composer-drafts.js does not collide with bottom:18px undo bar.
  const draftsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'composer-drafts.js'),
    'utf8'
  );
  assert.ok(
    draftsSrc.includes('bottom:76px;z-index:2147483000'),
    'quarantined draft banner must sit above bottom:18px undo bar'
  );

  uiCtrl.dispose();
});

test('20. Ecosystem analytics & index parity: Lane B -> Project B and -> outside-of-project sync topProjects, sessionArchives, storage-stats & cold search index without stale fallback', async (t) => {
  const sb = makeSandbox(t, 'acv-eco-laneb-');
  const collector = require('../lib/meter-collector');
  const storageStats = require('../lib/meter-session-storage-stats');
  const searchIndexMod = require('../lib/meter-session-search-index');

  const cid = '20202020-2020-4202-8202-202020202001';
  sb.createConvDb(cid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    title: 'Analytics Rehome Session',
    steps: [{ userInput: { userResponse: 'run analytics audit' } }]
  });

  // Transcript permanently carries legacy workspacePath pointing to projectA.
  const logsDir = path.join(sb.agDir, 'brain', cid, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    [
      JSON.stringify({
        type: 'USER_INPUT',
        step_index: 0,
        created_at: '2026-12-25T10:00:00.000Z',
        workspacePath: sb.projectA,
        content: 'Audit token charts for alpha'
      })
    ].join('\n') + '\n',
    'utf8'
  );

  const nameA = path.basename(sb.projectA);
  const nameC = path.basename(sb.projectC);

  // Ledger call also carries stale legacy workspaceTag = nameA.
  const ledgerPath = path.join(sb.agDir, 'pricing_ledger_v1.json');
  fs.writeFileSync(
    ledgerPath,
    JSON.stringify(
      {
        version: '1.0.0',
        updatedAt: '2026-12-25T10:01:00.000Z',
        calls: {
          'resp-eco-1': {
            callId: 'resp-eco-1',
            responseId: 'resp-eco-1',
            cascadeId: cid,
            stepIndex: 1,
            source: 'desktop',
            model: 'gemini-2.5-pro',
            inputTokens: 1000,
            cacheReadTokens: 2000,
            outputTokens: 500,
            totalTokens: 3500,
            costUSD: 0.0125,
            isPriced: true,
            status: 'final',
            workspaceTag: nameA,
            date: '2026-12-25',
            created_at: '2026-12-25T10:01:00.000Z',
            timestamp: Date.parse('2026-12-25T10:01:00.000Z')
          }
        }
      },
      null,
      2
    ),
    'utf8'
  );

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const histOpts = {
    agDir: sb.agDir,
    stateDir: sb.stateDir,
    force: true,
    readOnly: true,
    skipAutoRepair: true
  };

  // Baseline: attributed to nameA across analytics, storage-stats, and cold search index.
  collector.invalidateRehomeCaches([cid], { agDir: sb.agDir, stateDir: sb.stateDir });
  const beforeHist = await collector.collectTokenHistoryAsync(histOpts);
  assert.equal(beforeHist.summary.grandTotalTokens, 3500);
  const beforeArch = beforeHist.crossSessionInsights.sessionArchives.find(
    (s) => s.cascadeId === cid
  );
  assert.equal(beforeArch?.workspaceTag, nameA);
  assert.equal(
    beforeHist.crossSessionInsights.topProjects.find((p) => p.name === nameA)?.tokens,
    3500
  );

  // 1) Rehome Lane B: proj-alpha -> proj-gamma (nameC).
  const preB = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: 'proj-gamma' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preB.ok, true, preB.error);
  assert.equal(preB.recommendedLane, 'B');
  const comB = await rehomeMod.handleRehomeCommit(
    { confirmToken: preB.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comB.ok, true, comB.error);

  const afterBHist = await collector.collectTokenHistoryAsync(histOpts);
  assert.equal(
    afterBHist.summary.grandTotalTokens,
    3500,
    'Total tokens must be strictly conserved after Lane B'
  );
  const afterBArch = afterBHist.crossSessionInsights.sessionArchives.find(
    (s) => s.cascadeId === cid
  );
  assert.equal(afterBArch?.workspaceTag, nameC, 'sessionArchives must reflect new project');
  assert.equal(
    afterBHist.crossSessionInsights.topProjects.find((p) => p.name === nameC)?.tokens,
    3500
  );
  assert.equal(
    afterBHist.crossSessionInsights.topProjects.find((p) => p.name === nameA),
    undefined
  );

  // Storage center must overwrite stale workspaceLabel with authoritative nameC.
  const stScanner = storageStats.createSessionStorageScanner({
    appDataDirs: [sb.agDir],
    homeDir: sb.homeDir,
    stateDir: sb.stateDir
  });
  const stAfterB = await stScanner.scanAllSessionsStorage({
    appDataDirs: [sb.agDir],
    forceRefresh: true
  });
  const stSessB = stAfterB.sessions.find((s) => s.conversationId === cid);
  assert.equal(
    stSessB?.workspaceLabel,
    nameC,
    'storage-stats workspaceLabel must update to new project'
  );

  // Cold-boot search index (simulating app restart) must read authoritative nameC from conversation_summaries.db.
  const coldSearchB = searchIndexMod.createSessionSearchIndex({
    appDataDirs: [sb.agDir],
    autoDetect: false,
    stateDir: sb.stateDir
  });
  await coldSearchB.indexAll({ force: true });
  const hitC = coldSearchB.searchSessions({ keyword: `project:${nameC} analytics` });
  const hitOldA = coldSearchB.searchSessions({ keyword: `project:${nameA} analytics` });
  assert.equal(
    hitC.results.some((r) => r.cascadeId === cid),
    true,
    'cold search index must match new project'
  );
  assert.equal(
    hitOldA.results.some((r) => r.cascadeId === cid),
    false,
    'cold search index must not match old project'
  );

  // 2) Reverse Rehome Lane B: proj-gamma -> outside-of-project.
  const preOut = await rehomeMod.handleRehomePreflight(
    { sessionId: cid, targetProjectId: protoPatch.OUTSIDE_OF_PROJECT_ID },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preOut.ok, true, preOut.error);
  const comOut = await rehomeMod.handleRehomeCommit(
    { confirmToken: preOut.confirmToken, lane: 'B' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comOut.ok, true, comOut.error);

  const afterOutHist = await collector.collectTokenHistoryAsync(histOpts);
  assert.equal(afterOutHist.summary.grandTotalTokens, 3500);
  const afterOutArch = afterOutHist.crossSessionInsights.sessionArchives.find(
    (s) => s.cascadeId === cid
  );
  assert.equal(
    afterOutArch?.workspaceTag,
    '',
    'outside-of-project must NOT fall back to stale transcript/ledger projectA'
  );
  assert.equal(afterOutArch?.projectId, protoPatch.OUTSIDE_OF_PROJECT_ID);
  assert.equal(
    afterOutHist.crossSessionInsights.topProjects.length,
    0,
    'outside-of-project session must not inflate old projectA/projectC'
  );

  const stAfterOut = await stScanner.scanAllSessionsStorage({
    appDataDirs: [sb.agDir],
    forceRefresh: true
  });
  const stSessOut = stAfterOut.sessions.find((s) => s.conversationId === cid);
  assert.equal(
    stSessOut?.workspaceLabel,
    '',
    'storage-stats must clear stale workspaceLabel for outside-of-project'
  );

  const coldSearchOut = searchIndexMod.createSessionSearchIndex({
    appDataDirs: [sb.agDir],
    autoDetect: false,
    stateDir: sb.stateDir
  });
  await coldSearchOut.indexAll({ force: true });
  const sessOutEntry = coldSearchOut.getSession(cid);
  assert.equal(
    sessOutEntry?.projectName,
    '',
    'cold search index must clear projectName for outside-of-project'
  );
  assert.equal(
    sessOutEntry?.workspacePath,
    '',
    'cold search index must clear workspacePath for outside-of-project'
  );
});

test('21. Lane B2 cold-clone zero double-counting, project re-attribution, .pbtxt archived sanitization, and lossless Undo restoration', async (t) => {
  const sb = makeSandbox(t, 'acv-eco-laneb2-');
  const collector = require('../lib/meter-collector');

  const cidOld = '21212121-2121-4212-8212-212121212101';
  sb.createConvDb(cidOld, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    title: 'Warm Clone Analytics Session',
    steps: [
      { userInput: { userResponse: 'turn 1' } },
      { plannerResponse: { response: 'reply 1' } },
      { userInput: { userResponse: 'turn 2' } }
    ]
  });
  // Source annotation previously had archived: true + pinned: true (flat single-session closure).
  const nameA = path.basename(sb.projectA);
  const nameC = path.basename(sb.projectC);
  const annDir = path.join(sb.agDir, 'annotations');
  fs.mkdirSync(annDir, { recursive: true });
  fs.writeFileSync(
    path.join(annDir, `${cidOld}.pbtxt`),
    'title: "Pinned Important Session"\npinned: true\narchived: true\n',
    'utf8'
  );
  // Make session warm so preflight recommends Lane B2.
  fs.writeFileSync(path.join(sb.agDir, 'presence', `${cidOld}.lock`), 'warm', 'utf8');

  // Seed pricing ledger with 1 real responseId call + 1 step-fallback call (missing responseId).
  const ledgerPath = path.join(sb.agDir, 'pricing_ledger_v1.json');
  const baseCalls = {
    'resp-b2-hist-1': {
      callId: 'resp-b2-hist-1',
      responseId: 'resp-b2-hist-1',
      cascadeId: cidOld,
      stepIndex: 1,
      source: 'desktop',
      model: 'gemini-2.5-pro',
      inputTokens: 1000,
      cacheReadTokens: 1000,
      outputTokens: 200,
      totalTokens: 2200,
      costUSD: 0.01,
      isPriced: true,
      status: 'final',
      date: '2026-12-25',
      created_at: '2026-12-25T09:00:00.000Z',
      timestamp: Date.parse('2026-12-25T09:00:00.000Z')
    },
    [`${cidOld}#2`]: {
      callId: `${cidOld}#2`,
      cascadeId: cidOld,
      stepIndex: 2,
      source: 'desktop',
      model: 'gemini-2.5-pro',
      inputTokens: 800,
      cacheReadTokens: 200,
      outputTokens: 300,
      totalTokens: 1300,
      costUSD: 0.005,
      isPriced: true,
      status: 'final',
      date: '2026-12-25',
      created_at: '2026-12-25T09:05:00.000Z',
      timestamp: Date.parse('2026-12-25T09:05:00.000Z')
    }
  };
  fs.writeFileSync(
    ledgerPath,
    JSON.stringify(
      { version: '1.0.0', updatedAt: '2026-12-25T09:06:00.000Z', calls: baseCalls },
      null,
      2
    ),
    'utf8'
  );

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });
  const pre = await rehomeMod.handleRehomePreflight(
    { sessionId: cidOld, targetProjectId: 'proj-gamma' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(pre.ok, true, pre.error);
  assert.equal(pre.recommendedLane, 'B2');

  const com = await rehomeMod.handleRehomeCommit(
    { confirmToken: pre.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(com.ok, true, com.error);
  const cidNew = com.newSessionId;
  assert.ok(cidNew);

  // Verify cloned .pbtxt stripped archived & side_question_cascade_ids while preserving pinned & title.
  const clonedPbtxt = fs.readFileSync(path.join(annDir, `${cidNew}.pbtxt`), 'utf8');
  assert.equal(
    /archived\s*:/i.test(clonedPbtxt),
    false,
    'cloned .pbtxt must strip stale archived: true'
  );
  assert.equal(
    /side_question_cascade_ids/i.test(clonedPbtxt),
    false,
    'cloned .pbtxt must strip stale side_question_cascade_ids'
  );
  assert.equal(
    /pinned:\s*true/i.test(clonedPbtxt),
    true,
    'cloned .pbtxt must preserve user pinned preference'
  );

  // Simulate live collector re-scanning cloned step #2 under cidNew (fallback key collision!) + 1 genuine new turn #5.
  const afterCloneCalls = {
    ...baseCalls,
    [`${cidNew}#2`]: {
      callId: `${cidNew}#2`,
      cascadeId: cidNew,
      stepIndex: 2,
      source: 'desktop',
      model: 'gemini-2.5-pro',
      inputTokens: 800,
      cacheReadTokens: 200,
      outputTokens: 300,
      totalTokens: 1300,
      costUSD: 0.005,
      isPriced: true,
      status: 'final',
      date: '2026-12-25',
      created_at: '2026-12-25T09:05:00.000Z',
      timestamp: Date.parse('2026-12-25T09:05:00.000Z')
    },
    'resp-b2-new-5': {
      callId: 'resp-b2-new-5',
      responseId: 'resp-b2-new-5',
      cascadeId: cidNew,
      stepIndex: 5,
      source: 'desktop',
      model: 'gemini-2.5-pro',
      inputTokens: 500,
      cacheReadTokens: 500,
      outputTokens: 100,
      totalTokens: 1100,
      costUSD: 0.004,
      isPriced: true,
      status: 'final',
      date: '2026-12-26',
      created_at: '2026-12-26T10:00:00.000Z',
      timestamp: Date.parse('2026-12-26T10:00:00.000Z')
    }
  };
  fs.writeFileSync(
    ledgerPath,
    JSON.stringify(
      { version: '1.0.0', updatedAt: '2026-12-26T10:01:00.000Z', calls: afterCloneCalls },
      null,
      2
    ),
    'utf8'
  );

  const histOpts = {
    agDir: sb.agDir,
    stateDir: sb.stateDir,
    force: true,
    readOnly: true,
    skipAutoRepair: true
  };
  const histB2 = await collector.collectTokenHistoryAsync(histOpts);
  // Exact sum = 2200 + 1300 + 1100 = 4600 (NEVER 5900!).
  assert.equal(
    histB2.summary.grandTotalTokens,
    4600,
    'Lane B2 cloned step-fallback must NOT double-count tokens'
  );
  assert.equal(
    histB2.dailyMap['2026-12-25']?.total,
    3500,
    'Historical day heatmap total must stay 3500 (not 4800)'
  );
  assert.equal(histB2.dailyMap['2026-12-26']?.total, 1100, 'New day heatmap total must be 1100');
  assert.equal(
    histB2.crossSessionInsights.dailyInsights['2026-12-25']?.sessions,
    1,
    'Same-day session count must not double to 2'
  );

  // All merged history + new turn attributed cleanly to nameC under cidNew; nameA has 0.
  assert.equal(
    histB2.crossSessionInsights.sessionArchives.length,
    1,
    'Merged B2 session must appear once in sessionArchives'
  );
  assert.equal(histB2.crossSessionInsights.sessionArchives[0].cascadeId, cidNew);
  assert.equal(histB2.crossSessionInsights.sessionArchives[0].workspaceTag, nameC);
  assert.equal(histB2.crossSessionInsights.sessionArchives[0].totalTokens, 4600);
  assert.equal(histB2.crossSessionInsights.topProjects.find((p) => p.name === nameC)?.tokens, 4600);
  assert.equal(
    histB2.crossSessionInsights.topProjects.find((p) => p.name === nameA),
    undefined
  );

  // Undo Lane B2 -> rehomeLinks cleared, original ledger untouched -> cidOld returns cleanly to nameA!
  fs.writeFileSync(
    ledgerPath,
    JSON.stringify(
      { version: '1.0.0', updatedAt: '2026-12-26T10:02:00.000Z', calls: baseCalls },
      null,
      2
    ),
    'utf8'
  );
  const undoRes = await rehomeMod.handleRehomeUndo({ txId: com.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(undoRes.ok, true, undoRes.error);

  const histAfterUndo = await collector.collectTokenHistoryAsync(histOpts);
  assert.equal(histAfterUndo.summary.grandTotalTokens, 3500);
  assert.equal(
    histAfterUndo.crossSessionInsights.topProjects.find((p) => p.name === nameA)?.tokens,
    3500,
    'Undo must restore historical tokens back to projectA'
  );
  assert.equal(
    histAfterUndo.crossSessionInsights.sessionArchives.find((s) => s.cascadeId === cidOld)
      ?.workspaceTag,
    nameA
  );
});

test('22. Frontend chart/view refresh event contract on rehome commit & undo', async () => {
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'session-rehome-ui.js'),
    'utf8'
  );
  const insightsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'insights-and-views.js'),
    'utf8'
  );
  const billingSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'usage-billing-center.js'),
    'utf8'
  );
  const storageSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'session-storage-ui.js'),
    'utf8'
  );

  assert.ok(
    uiSrc.includes("dispatchCustom('ag:session-bookmarks-changed'"),
    'session-rehome-ui must notify bookmark consumers'
  );
  assert.ok(
    uiSrc.includes("dispatchCustom('ag-session-status-changed'"),
    'session-rehome-ui must notify status badge consumers'
  );
  assert.ok(
    insightsSrc.includes(
      "win?.addEventListener?.('ag-sidebar-batch-mutated', onRehomeMutatedEvent)"
    ),
    'insights-and-views must subscribe to rehome mutations'
  );
  assert.ok(
    insightsSrc.includes(
      "win?.removeEventListener?.('ag-sidebar-batch-mutated', onRehomeMutatedEvent)"
    ),
    'insights-and-views must unsubscribe cleanly on destroy'
  );
  assert.ok(
    billingSrc.includes("winRef?.addEventListener?.('ag-sidebar-batch-mutated', onRehomeMutated)"),
    'usage-billing-center must subscribe to rehome mutations'
  );
  assert.ok(
    billingSrc.includes(
      "winRef?.removeEventListener?.('ag-sidebar-batch-mutated', onRehomeMutated)"
    ),
    'usage-billing-center must unsubscribe cleanly on destroy'
  );
  assert.ok(
    storageSrc.includes(
      "win.addEventListener('ag-sidebar-batch-mutated', externalRehomeSyncHandler)"
    ),
    'session-storage-ui must subscribe to rehome mutations'
  );
  assert.ok(
    storageSrc.includes(
      "win.removeEventListener('ag-sidebar-batch-mutated', externalRehomeSyncHandler)"
    ),
    'session-storage-ui must unsubscribe cleanly on detach'
  );
});

test('23. sidebarContextMenuMode 4-segment persistence (enhanced / enhanced_compact / compat / native) & info popover wiring', (t) => {
  const { getPluginSettings, savePluginSettings } = require('../lib/meter-collector');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-ctx-mode-4seg-'));
  t.after(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  const initial = getPluginSettings({ agDir: tmpDir });
  assert.equal(
    initial.sidebarContextMenuMode,
    'enhanced',
    'sidebarContextMenuMode should default to enhanced'
  );

  assert.equal(
    savePluginSettings({ sidebarContextMenuMode: 'enhanced_compact' }, { agDir: tmpDir }).ok,
    true
  );
  assert.equal(getPluginSettings({ agDir: tmpDir }).sidebarContextMenuMode, 'enhanced_compact');

  assert.equal(
    savePluginSettings({ uiPreferences: { sidebarContextMenuMode: 'enhanced' } }, { agDir: tmpDir })
      .ok,
    true
  );
  assert.equal(getPluginSettings({ agDir: tmpDir }).sidebarContextMenuMode, 'enhanced');

  const settingsUiSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'context-settings-ui.js'),
    'utf8'
  );
  assert.match(settingsUiSrc, /id="ag-ns-btn-sidebar-ctx-enhanced"/);
  assert.match(settingsUiSrc, /id="ag-ns-btn-sidebar-ctx-enhanced-compact"/);
  assert.match(settingsUiSrc, /id="ag-ns-btn-sidebar-ctx-compat"/);
  assert.match(settingsUiSrc, /id="ag-ns-btn-sidebar-ctx-native"/);
  assert.match(settingsUiSrc, /id="ag-ns-btn-sidebar-ctx-info"/);
  assert.match(settingsUiSrc, /id="ag-ns-sidebar-ctx-info"/);
  assert.doesNotMatch(settingsUiSrc, /id="ag-ns-row-sidebar-context-menu-expand-all"/);
});

test('24. ContextMenuHub sidebar right-click enhanced (full) vs enhanced_compact (two-step) & rehome action', () => {
  const AGContextMenuHub = require('../src/renderer/context-menu-hub');
  const createNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classSet = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      children: [],
      parentElement: null,
      parentNode: null,
      style: {},
      textContent: '',
      _innerHTML: '',
      isConnected: true,
      get className() {
        return Array.from(classSet).join(' ');
      },
      set className(v) {
        classSet.clear();
        for (const t of String(v || '')
          .split(/\s+/)
          .filter(Boolean))
          classSet.add(t);
      },
      classList: {
        add: (...cls) => cls.forEach((c) => classSet.add(c)),
        remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
        contains: (c) => classSet.has(c)
      },
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        if (this._innerHTML.includes('ag-cm-item-label')) {
          const lbl = createNode('span');
          lbl.className = 'ag-cm-item-label';
          this.children = [lbl];
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        child.ownerDocument = this.ownerDocument || null;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        child.parentElement = null;
        child.parentNode = null;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
        this.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners.has(type)) return;
        listeners.set(
          type,
          listeners.get(type).filter((f) => f !== fn)
        );
      },
      dispatchEvent(ev) {
        const list = listeners.get(ev?.type) || [];
        for (const fn of [...list]) fn(ev);
      },
      click() {
        this.dispatchEvent({ type: 'click', stopPropagation() {}, preventDefault() {} });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      matches(sel) {
        return String(sel || '')
          .split(',')
          .map((s) => s.trim())
          .some((part) => {
            const mAttr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
            if (mAttr)
              return mAttr[2] === undefined
                ? attrs.has(mAttr[1])
                : attrs.get(mAttr[1]) === mAttr[2];
            if (part.startsWith('.')) return classSet.has(part.slice(1));
            const mTagAttr = /^([a-z]+)\[([^=\]]+)="([^"]*)"\]$/i.exec(part);
            if (mTagAttr)
              return (
                this.tagName === mTagAttr[1].toUpperCase() && attrs.get(mTagAttr[2]) === mTagAttr[3]
              );
            return false;
          });
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches && c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      attachShadow() {
        this.shadowRoot = createNode('shadow-root');
        this.shadowRoot.host = this;
        return this.shadowRoot;
      }
    };
    return node;
  };

  const head = createNode('head');
  const body = createNode('body');
  const docListeners = new Map();
  const doc = {
    head,
    body,
    documentElement: createNode('html'),
    createElement: (tag) => {
      const el = createNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById: (id) => body.children.find((c) => c.getAttribute('id') === id) || null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(
        type,
        docListeners.get(type).filter((f) => f !== fn)
      );
    },
    fireContextMenu(target, clientX = 120, clientY = 140) {
      const ev = {
        type: 'contextmenu',
        target,
        clientX,
        clientY,
        prevented: false,
        stopped: false,
        preventDefault() {
          this.prevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        }
      };
      for (const fn of [...(docListeners.get('contextmenu') || [])]) fn(ev);
      return ev;
    }
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    document: doc,
    navigator: { platform: 'Win32' },
    addEventListener() {},
    removeEventListener() {}
  };
  doc.defaultView = win;

  const row = doc.createElement('div');
  row.setAttribute('data-testid', 'conversation-row-sidebar');
  row.setAttribute('data-cascade-id', '77777777-7777-4777-8777-777777777701');
  const titleSpan = doc.createElement('span');
  titleSpan.setAttribute('data-testid', 'conversation-title');
  titleSpan.textContent = 'Rehome Menu Test';
  const kebab = doc.createElement('button');
  kebab.setAttribute('data-testid', 'conversation-kebab');
  row.appendChild(titleSpan);
  row.appendChild(kebab);
  body.appendChild(row);

  const recentRow = doc.createElement('div');
  recentRow.setAttribute('data-ag-recent-row', 'true');
  recentRow.setAttribute('data-cascade-id', '77777777-7777-4777-8777-777777777701');
  const recentTitle = doc.createElement('span');
  recentTitle.setAttribute('data-testid', 'conversation-title');
  recentTitle.textContent = 'Rehome Menu Test';
  recentRow.appendChild(recentTitle);
  body.appendChild(recentRow);

  const collectMenuTestIds = (shadowRoot) =>
    shadowRoot.querySelectorAll('.ag-cm-item').map((el) => el.getAttribute('data-testid'));

  const rehomed = [];
  const hub = AGContextMenuHub.createContextMenuHub({
    document: doc,
    window: win,
    lang: 'zh-CN',
    sidebarContextMenuMode: 'enhanced',
    expandEnhancedMenu: true,
    onRehomeSession: (info) => rehomed.push(info)
  });
  hub.start();

  // 1) enhanced (Full): normal row & recent row produce identical unified menu with Move to project and NO redundant More native options.
  doc.fireContextMenu(titleSpan);
  assert.equal(hub.isMenuOpen(), true);
  assert.equal(hub.getSidebarContextMenuMode(), 'enhanced');
  let sr = hub.getMenuHost().shadowRoot;
  const normalFullIds = collectMenuTestIds(sr);
  assert.ok(
    sr.querySelector('[data-testid="ag-cm-recent-rename"]'),
    'Full enhanced menu must include native rename'
  );
  assert.ok(
    sr.querySelector('[data-testid="ag-cm-recent-archive"]'),
    'Full enhanced menu must include native archive'
  );
  assert.ok(
    sr.querySelector('[data-testid="ag-cm-recent-delete"]'),
    'Full enhanced menu must include native delete'
  );
  assert.ok(
    sr.querySelector('[data-testid="ag-cm-set-status-trigger"]'),
    'Full enhanced menu must include plugin status trigger'
  );
  assert.ok(
    sr.querySelector('[data-testid="ag-cm-export-session"]'),
    'Full enhanced menu must include plugin export'
  );
  const rehomeBtnExpand = sr.querySelector('[data-testid="ag-cm-rehome-session"]');
  assert.ok(rehomeBtnExpand, 'Full enhanced menu must include Move to project item');
  assert.equal(
    sr.querySelector('[data-testid="ag-cm-native-more"]'),
    null,
    'Full enhanced mode on normal sidebar row must NOT show redundant More native options'
  );
  rehomeBtnExpand.click();
  assert.equal(rehomed.length, 1);
  assert.equal(rehomed[0].sessionId, '77777777-7777-4777-8777-777777777701');

  doc.fireContextMenu(recentTitle);
  assert.equal(hub.isMenuOpen(), true);
  sr = hub.getMenuHost().shadowRoot;
  const recentFullIds = collectMenuTestIds(sr);
  assert.deepEqual(
    recentFullIds,
    normalFullIds,
    'Recent-session right-click menu must match normal sidebar row menu 1:1 in Full enhanced mode'
  );
  sr.querySelector('[data-testid="ag-cm-rehome-session"]').click();
  assert.equal(
    rehomed.length,
    2,
    'Clicking Move to project on recent-session menu must invoke onRehomeSession'
  );

  // 2) enhanced_compact (Compact two-step): normal row & recent row both render compact plugin menu with rehome + More native options.
  hub.setConfig({ sidebarContextMenuMode: 'enhanced_compact' });
  assert.equal(hub.getSidebarContextMenuMode(), 'enhanced_compact');
  doc.fireContextMenu(titleSpan);
  assert.equal(hub.isMenuOpen(), true);
  sr = hub.getMenuHost().shadowRoot;
  const normalCompactIds = collectMenuTestIds(sr);
  assert.equal(
    sr.querySelector('[data-testid="ag-cm-recent-rename"]'),
    null,
    'Compact enhanced mode should defer native actions to More native options'
  );
  assert.ok(sr.querySelector('[data-testid="ag-cm-set-status-trigger"]'));
  assert.ok(sr.querySelector('[data-testid="ag-cm-export-session"]'));
  assert.ok(sr.querySelector('[data-testid="ag-cm-rehome-session"]'));
  assert.ok(sr.querySelector('[data-testid="ag-cm-native-more"]'));
  hub.closeMenu();

  doc.fireContextMenu(recentTitle);
  assert.equal(hub.isMenuOpen(), true);
  sr = hub.getMenuHost().shadowRoot;
  assert.deepEqual(
    collectMenuTestIds(sr),
    normalCompactIds,
    'Recent-session right-click menu must match normal sidebar row menu 1:1 in Compact enhanced mode'
  );

  hub.dispose();
});

test('25. session-rehome-ui native menu button matches sibling computed style, icon, separator, highlight, and theme tokens', () => {
  const css = sessionRehomeUi.buildSessionRehomeCss();
  assert.ok(
    css.includes('--ag-panel-popover-bg'),
    'Rehome dialog/undo bar must use --ag-panel-popover-bg'
  );
  assert.ok(
    css.includes('--ag-panel-popover-fg'),
    'Rehome surfaces must use --ag-panel-popover-fg'
  );
  assert.ok(css.includes('--ag-panel-row-bg'), 'Rehome menu hover/card must use --ag-panel-row-bg');
  assert.ok(
    css.includes('--ag-host-control-border'),
    'Rehome borders must use --ag-host-control-border'
  );
  assert.ok(!css.includes('background:#111827'), 'Must not hardcode #111827 overlay background');

  const createMockNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classSet = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      children: [],
      parentNode: null,
      style: {},
      textContent: '',
      _innerHTML: '',
      get className() {
        return Array.from(classSet).join(' ');
      },
      set className(v) {
        classSet.clear();
        for (const t of String(v || '')
          .split(/\s+/)
          .filter(Boolean))
          classSet.add(t);
      },
      classList: {
        add: (...cls) => cls.forEach((c) => classSet.add(c)),
        remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
        contains: (c) => classSet.has(c)
      },
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(html) {
        this._innerHTML = String(html || '');
        if (this._innerHTML.includes('ag-rehome-menu-item-icon')) {
          const ico = createMockNode('span');
          ico.className = 'ag-rehome-menu-item-icon';
          const svg = createMockNode('svg');
          ico.appendChild(svg);
          const lbl = createMockNode('span');
          lbl.className = 'ag-rehome-menu-item-label';
          this.children = [ico, lbl];
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      cloneNode() {
        const clone = createMockNode(this.tagName);
        clone.className = this.className;
        for (const [k, v] of attrs.entries()) clone.setAttribute(k, v);
        return clone;
      },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        child.parentNode = null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners.has(type)) return;
        listeners.set(
          type,
          listeners.get(type).filter((f) => f !== fn)
        );
      },
      dispatchEvent(ev) {
        for (const fn of [...(listeners.get(ev?.type) || [])]) fn(ev);
      },
      querySelectorAll(sel) {
        const out = [];
        const match = (n) => {
          if (sel === '[role="menuitem"]') return n.getAttribute('role') === 'menuitem';
          if (sel === '[role="separator"]') return n.getAttribute('role') === 'separator';
          if (sel === 'svg') return n.tagName === 'SVG';
          if (sel.startsWith('.')) return n.classList.contains(sel.slice(1));
          const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
          if (m) return n.getAttribute('data-testid') === m[1];
          return false;
        };
        const walk = (n) => {
          for (const c of n.children || []) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      }
    };
    return node;
  };

  const head = createMockNode('head');
  const body = createMockNode('body');
  const doc = {
    head,
    body,
    documentElement: createMockNode('html'),
    createElement: createMockNode,
    getElementById: (id) => head.children.find((c) => c.getAttribute('id') === id) || null,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {}
  };

  const menuEl = createMockNode('div');
  menuEl.setAttribute('role', 'menu');
  let escDispatched = false;
  menuEl.addEventListener('keydown', (ev) => {
    if (ev?.key === 'Escape') escDispatched = true;
  });

  const nativeArchive = createMockNode('div');
  nativeArchive.setAttribute('role', 'menuitem');
  nativeArchive.setAttribute('data-highlighted', '');
  nativeArchive.className = 'flex items-center gap-2.5 px-2.5 py-1.5 text-sm rounded-md bg-accent';
  const nativeSvg = createMockNode('svg');
  nativeSvg.setAttribute('width', '16');
  nativeSvg.setAttribute('height', '16');
  nativeSvg.setAttribute('stroke-width', '1.6');
  nativeArchive.appendChild(nativeSvg);

  const nativeSep = createMockNode('div');
  nativeSep.setAttribute('role', 'separator');
  nativeSep.className = 'my-1 h-px bg-border';

  const nativeDelete = createMockNode('div');
  nativeDelete.setAttribute('role', 'menuitem');
  nativeDelete.className = 'flex items-center gap-2.5 px-2.5 py-1.5 text-sm text-destructive';

  menuEl.appendChild(nativeArchive);
  menuEl.appendChild(nativeSep);
  menuEl.appendChild(nativeDelete);

  const winListeners = new Map();
  const win = {
    KeyboardEvent: function KeyboardEvent(type, init) {
      return { type, ...(init || {}) };
    },
    getComputedStyle: (el) => {
      if (el === nativeArchive) {
        return {
          fontFamily: 'Inter, sans-serif',
          fontSize: '13.5px',
          fontWeight: '400',
          lineHeight: '20px',
          letterSpacing: 'normal',
          paddingTop: '6px',
          paddingRight: '10px',
          paddingBottom: '6px',
          paddingLeft: '8px',
          marginLeft: '0px',
          marginRight: '0px',
          borderRadius: '6px',
          minHeight: '32px',
          height: '32px',
          gap: '10px',
          columnGap: '10px',
          cursor: 'pointer',
          color: 'rgb(203, 213, 225)'
        };
      }
      if (el === nativeSvg) {
        return {
          width: '16px',
          height: '16px',
          strokeWidth: '1.6',
          color: 'rgb(148, 163, 184)',
          opacity: '0.9',
          marginRight: '0px'
        };
      }
      return {};
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(
        type,
        winListeners.get(type).filter((f) => f !== fn)
      );
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev?.type) || [])]) fn(ev);
    }
  };

  let syncThemeCalls = 0;
  const ctrl = sessionRehomeUi.createSessionRehomeController({
    document: doc,
    window: win,
    getTheme: () => 'dark',
    getLang: () => 'zh-CN',
    syncThemeTarget: () => {
      syncThemeCalls += 1;
    },
    invokeBatchAction: async () => ({ ok: true, projects: [] }),
    enableOutsidePillAutoSync: false
  });
  ctrl.start();

  const item = ctrl.injectRehomeMenuItem(menuEl, '88888888-8888-4888-8888-888888888801');
  assert.ok(item);
  // Cloned native separator should be inserted before our item.
  const injectedSep = menuEl.querySelector('[data-testid="ag-rehome-menu-sep"]');
  assert.ok(injectedSep, 'Should insert cloned native separator before injected item');
  assert.equal(injectedSep.className, 'my-1 h-px bg-border');
  // Safe classes copied (bg-accent & danger classes stripped).
  assert.ok(item.classList.contains('flex'));
  assert.ok(item.classList.contains('ag-rehome-menu-item'));
  assert.equal(item.classList.contains('bg-accent'), false);
  // Computed typography/padding/color/icon metrics copied from non-danger native sibling.
  assert.equal(item.style.fontSize, '13.5px');
  assert.equal(item.style.paddingLeft, '8px');
  assert.equal(item.style.color, 'rgb(203, 213, 225)');
  assert.equal(item.style.gap, '10px');
  const ourSvg = item.querySelector('svg');
  assert.equal(ourSvg.getAttribute('width'), '16');
  assert.equal(ourSvg.getAttribute('stroke-width'), '1.6');
  assert.equal(item.querySelector('.ag-rehome-menu-item-icon').style.color, 'rgb(148, 163, 184)');

  // Hover highlight sync clears sibling data-highlighted and sets own highlight.
  item.dispatchEvent({ type: 'pointerenter' });
  assert.equal(nativeArchive.getAttribute('data-highlighted'), null);
  assert.equal(item.getAttribute('data-highlighted'), '');
  assert.equal(item.classList.contains('is-highlighted'), true);
  item.dispatchEvent({ type: 'pointerleave' });
  assert.equal(item.getAttribute('data-highlighted'), null);

  // Clicking item dispatches Escape to dismiss native menu and opens modal + syncs theme.
  item.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(
    escDispatched,
    true,
    'Clicking injected menu item must dismiss native menu via Escape'
  );
  assert.ok(syncThemeCalls >= 1, 'Opening modal must sync theme tokens');

  // Theme palette change event re-syncs mounted nodes.
  const beforePaletteCalls = syncThemeCalls;
  win.dispatchEvent({ type: 'ag-host-theme-palette-change' });
  assert.ok(
    syncThemeCalls > beforePaletteCalls,
    'ag-host-theme-palette-change must re-sync rehome theme nodes'
  );

  ctrl.dispose();
});

test('26. Real-world active/long session rehome regression: stale 0-byte presence lock, JS .env/.key false positives, warm multi-subagent Lane B2, Lane B return navigation, and honest C1 warning UX', async (t) => {
  const sb = makeSandbox(t, 'acv-rehome-c1-fix-');
  const rootCid = 'abababab-1111-4111-8111-111111111101';
  const subCid = 'abababab-1111-4111-8111-111111111102';

  // Build a realistic coding session with >=6 write tool steps, JS code mentioning process.env / ev.key,
  // and a completed historical subagent child.
  const codingSteps = [
    { step_type: 14, userInput: { userResponse: 'Fix storage center layout and key handling' } }
  ];
  for (let i = 0; i < 6; i += 1) {
    codingSteps.push({
      step_type: 132,
      tool: 'edit_file',
      content: `const cfg = process.env.AG_TEST; if (ev.key === 'Enter') { options.env.MODE = 'ok'; } // write_file #${i}`
    });
  }
  sb.createConvDb(rootCid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    title: 'Real Coding Session With Subagents',
    steps: codingSteps
  });
  sb.createConvDb(subCid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    parentId: rootCid,
    rootId: rootCid,
    nestingDepth: 1,
    steps: [{ step_type: 14, userInput: { userResponse: 'Subagent task done' } }]
  });
  // Write a stale 0-byte presence/<cid>.lock stub (exactly how Antigravity leaves historical locks on disk).
  const staleLockPath = path.join(sb.agDir, 'presence', `${rootCid}.lock`);
  fs.writeFileSync(staleLockPath, Buffer.alloc(0));

  const lsApi = sb.createMockLsApi({ writeThroughDelayMs: 0 });

  // (a) Stale 0-byte unlocked presence stub must NOT trigger warm; JS process.env/ev.key must NOT trigger credentialPatternHits;
  // writeToolHits >= 5 must NOT force-downgrade to blank C1!
  const lockProbe = rehomeMod.probePresenceLockState(staleLockPath);
  assert.equal(lockProbe.exists, true);
  assert.equal(lockProbe.active, false);

  const preCold = await rehomeMod.handleRehomePreflight(
    { sessionId: rootCid, targetProjectId: 'proj-beta', isActiveInRenderer: false },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preCold.ok, true, preCold.error);
  assert.equal(preCold.warmthHint, 'cold', 'Stale 0-byte unlocked presence stub must stay cold');
  assert.equal(
    preCold.riskReport.credentialPatternHits,
    0,
    'JS process.env and ev.key must not false-positive as credentials'
  );
  assert.ok(preCold.riskReport.writeToolHits >= 6, 'Write tools still accurately counted');
  assert.equal(
    preCold.recommendedLane,
    'B',
    'Cold coding session with >=5 write tools must stay on Lane B, never forced to C1'
  );
  assert.deepEqual(preCold.allowedLanes, ['B', 'B2', 'C1']);

  // (b) When migrating the CURRENT active session (isActiveInRenderer=true) that also has historical subagents
  // (closureTree.length === 2), preflight MUST recommend Lane B2 (full-history zero-restart clone), NEVER blank C1!
  const preWarmActive = await rehomeMod.handleRehomePreflight(
    { sessionId: rootCid, targetProjectId: 'proj-beta', isActiveInRenderer: true },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(preWarmActive.ok, true, preWarmActive.error);
  assert.equal(preWarmActive.warmthHint, 'warm');
  assert.ok(preWarmActive.warmthSignals.some((s) => s.signal === 'renderer_active_session'));
  assert.equal(preWarmActive.closureTree.length, 2);
  assert.equal(
    preWarmActive.recommendedLane,
    'B2',
    'Active warm session with completed subagents must use Lane B2, never blank C1'
  );
  assert.deepEqual(preWarmActive.allowedLanes, ['B2', 'C1']);

  const comB2 = await rehomeMod.handleRehomeCommit(
    { confirmToken: preWarmActive.confirmToken, lane: 'B2' },
    { ...sb.baseOpts, lsApi }
  );
  assert.equal(comB2.ok, true, comB2.error);
  assert.equal(comB2.laneUsed, 'B2');
  assert.ok(comB2.newSessionId && comB2.newSessionId !== rootCid);
  assert.equal(
    comB2.handoffDraft,
    undefined,
    'Lane B2 without user draft must NOT inject any C1 handoff text into composer'
  );
  const clonedInfo = rehomeDrivers.runSqliteTaskSync({
    op: 'inspect_conv_db',
    dbPath: path.join(sb.agDir, 'conversations', `${comB2.newSessionId}.db`)
  });
  assert.equal(
    clonedInfo.stepCount,
    codingSteps.length,
    'Lane B2 clone must preserve 100% of conversation steps'
  );
  assert.equal(
    fs.existsSync(path.join(sb.agDir, 'conversations', `${subCid}.db`)),
    true,
    'Historical subagent DB stays intact and readable'
  );

  // Undo B2 restores original source cleanly.
  const undoB2 = await rehomeMod.handleRehomeUndo({ txId: comB2.txId }, { ...sb.baseOpts, lsApi });
  assert.equal(undoB2.ok, true, undoB2.error);

  // (c) Real secret files (.env / private key block) MUST still be detected by credential scan.
  const secretCid = 'abababab-1111-4111-8111-111111111103';
  sb.createConvDb(secretCid, {
    projectId: 'proj-alpha',
    workspacePaths: [sb.projectA],
    steps: [{ step_type: 132, content: 'Read /app/.env.local and -----BEGIN RSA PRIVATE KEY-----' }]
  });
  const preSecret = await rehomeMod.handleRehomePreflight(
    { sessionId: secretCid, targetProjectId: 'proj-beta' },
    { ...sb.baseOpts, lsApi }
  );
  assert.ok(
    preSecret.riskReport.credentialPatternHits >= 1,
    'Real .env file / PEM header must still trigger credentialPatternHits'
  );

  // (d) Frontend UI regressions: passes isActiveInRenderer, navigates back to /c/<sessionId> after Lane B,
  // and displays explicit non-misleading C1 warning + button + toast when C1 is forced.
  const makeMiniDom = () => {
    const createEl = (tag) => {
      const attrs = new Map();
      const listeners = new Map();
      const el = {
        tagName: String(tag || 'DIV').toUpperCase(),
        children: [],
        parentNode: null,
        style: {},
        className: '',
        hidden: false,
        disabled: false,
        checked: false,
        value: '',
        textContent: '',
        _innerHTML: '',
        get innerHTML() {
          return this._innerHTML;
        },
        set innerHTML(v) {
          this._innerHTML = String(v ?? '');
          if (!this._innerHTML) this.children.length = 0;
        },
        get firstChild() {
          return this.children[0] || null;
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.has(k) ? attrs.get(k) : null;
        },
        appendChild(child) {
          child.parentNode = this;
          this.children.push(child);
          return child;
        },
        removeChild(child) {
          const i = this.children.indexOf(child);
          if (i >= 0) this.children.splice(i, 1);
          child.parentNode = null;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        querySelector(sel) {
          const m = String(sel || '').match(/^\[data-testid="([^"]+)"\]$/);
          if (!m) return null;
          const targetTid = m[1];
          const stack = [...this.children];
          while (stack.length > 0) {
            const cur = stack.shift();
            if (cur?.getAttribute?.('data-testid') === targetTid) return cur;
            if (Array.isArray(cur?.children)) stack.push(...cur.children);
          }
          return null;
        }
      };
      return el;
    };
    const body = createEl('body');
    const head = createEl('head');
    const doc = {
      body,
      head,
      createElement: createEl,
      createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt || ''), parentNode: null }),
      getElementById: (id) => head.children.find((c) => c.id === id) || null,
      querySelector: (sel) => body.querySelector(sel)
    };
    const win = {
      CustomEvent: class CustomEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.detail = init.detail;
        }
      },
      dispatchEvent() {}
    };
    return { doc, win };
  };
  const dom = makeMiniDom();
  const navHistory = [];
  const preflightCalls = [];
  let mode = 'laneB';
  const ctrl = sessionRehomeUi.createSessionRehomeController({
    document: dom.doc,
    window: dom.win,
    getLang: () => 'zh-CN',
    getTheme: () => 'dark',
    getCurrentSessionId: () => rootCid,
    navigateTo: (to) => {
      navHistory.push(to);
    },
    invokeBatchAction: async (payload) => {
      if (payload.action === 'rehome_list_projects') {
        return {
          ok: true,
          projects: [
            { id: 'proj-beta', name: 'Beta', workspacePaths: ['/beta'], isOutsideOfProject: false }
          ]
        };
      }
      if (payload.action === 'rehome_preflight') {
        preflightCalls.push(payload);
        if (mode === 'laneB') {
          return {
            ok: true,
            confirmToken: 'tok-b',
            recommendedLane: 'B',
            allowedLanes: ['B', 'B2', 'C1'],
            warmthHint: 'cold',
            closureTree: [{ cascadeId: rootCid, isRoot: true }],
            sourceProject: { id: 'proj-alpha', isOutsideOfProject: false },
            riskReport: { level: 'medium', signals: ['prior_file_write_tools'] },
            trustCheck: { allowedInPlace: true }
          };
        }
        return {
          ok: true,
          confirmToken: 'tok-c1',
          recommendedLane: 'C1',
          allowedLanes: ['C1'],
          blockedCode: 'ERR_REHOME_TRUST_ESCALATION',
          warmthHint: 'cold',
          closureTree: [{ cascadeId: rootCid, isRoot: true }],
          sourceProject: { id: 'proj-alpha', isOutsideOfProject: false },
          riskReport: { level: 'high', signals: ['trust_escalation'] },
          trustCheck: { allowedInPlace: false }
        };
      }
      if (payload.action === 'rehome_commit') {
        if (payload.lane === 'C1') {
          return {
            ok: true,
            txId: 'tx-c1',
            laneUsed: 'C1',
            migratedIds: [rootCid],
            newSessionId: 'new-c1-sid',
            undoAvailable: true
          };
        }
        return {
          ok: true,
          txId: 'tx-b',
          laneUsed: 'B',
          migratedIds: [rootCid],
          undoAvailable: true
        };
      }
      return { ok: true };
    },
    enableOutsidePillAutoSync: false
  });

  await ctrl.openRehomeModal(rootCid, { targetProjectId: 'proj-beta' });
  assert.equal(
    preflightCalls[0]?.isActiveInRenderer,
    true,
    'Renderer must inform preflight when migrating the currently open session'
  );
  const commitBRes = await ctrl.submitActiveRehome();
  assert.equal(commitBRes.ok, true);
  assert.deepEqual(
    navHistory,
    ['/c/_new', `/c/${rootCid}`],
    'Lane B on active session must navigate back from /c/_new to /c/<sessionId>'
  );

  mode = 'laneC1';
  navHistory.length = 0;
  await ctrl.openRehomeModal(rootCid, { targetProjectId: 'proj-beta' });
  const c1Warn = dom.doc.querySelector('[data-testid="ag-rehome-c1-warning"]');
  assert.ok(c1Warn, 'Forced C1 modal must render explicit blank-session warning');
  assert.ok(c1Warn.textContent.includes('不会迁移原对话记录'));
  const confirmBtn = dom.doc.querySelector('[data-testid="ag-rehome-confirm-btn"]');
  assert.equal(confirmBtn.textContent, '新建空白交接会话');
  await ctrl.submitActiveRehome();
  const undoBar = dom.doc.querySelector('[data-testid="ag-session-rehome-undo-bar"]');
  const undoBarTitleText = undoBar?.children?.[0]?.textContent || '';
  assert.ok(
    undoBar && undoBarTitleText.includes('交接简报已填入输入框'),
    'C1 toast must honestly describe handoff brief instead of claiming project updated'
  );

  ctrl.dispose();
});
