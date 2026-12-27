'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const {
  OUTSIDE_OF_PROJECT_ID,
  CORTEX_TRAJECTORY_METADATA_DECLARED_LOCI,
  CASCADE_SUMMARY_DECLARED_LOCI,
  inspectTrajectoryMetadataBlob,
  inspectRawSummaryBlob,
  patchTrajectoryMetadataBlob,
  patchCascadeTrajectorySummary,
  bumpCascadeSummaryTimestampOnly,
  encodeJetboxWriteSummaryRequest,
  encodeJetboxDeleteSummaryRequest,
  findProtoFieldsContainingAnyNeedle
} = require('./proto-patch');

const DEFAULT_VERIFY_POLL_INTERVAL_MS = 150;
const DEFAULT_VERIFY_TIMEOUT_MS = 3000;
const MAX_CAS_RETRIES = 2;
const HANDOFF_BRIEF_MAX_BYTES = 16 * 1024;
const KNOWN_CONV_DB_TABLES = new Set([
  'trajectory_meta',
  'trajectory_metadata_blob',
  'steps',
  'gen_metadata',
  'executor_metadata',
  'parent_references',
  'battle_mode_infos',
  'sqlite_sequence'
]);
const KNOWN_SUMMARY_BINDING_COLUMNS = new Set(['project_id', 'workspace_uris']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const canaryResultCache = new Map();

function assertSafeUuid(rawId, label = 'cascadeId') {
  const cid = String(rawId || '').trim();
  if (!UUID_RE.test(cid)) {
    throw makeDriverError('ERR_REHOME_STATE_DRIFT', `Invalid UUID for ${label}: ${cid}`);
  }
  return cid;
}

function assertPathWithinRootNoSymlinkSync(rootDir, targetPath, fsImpl = fs) {
  const resolvedRoot = path.resolve(String(rootDir || ''));
  const resolvedTarget = path.resolve(String(targetPath || ''));
  if (!resolvedRoot || !resolvedTarget) {
    throw makeDriverError('ERR_REHOME_PATH_UNSAFE', 'Empty root or target path');
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw makeDriverError(
      'ERR_REHOME_PATH_UNSAFE',
      `Target path escapes root directory: ${resolvedTarget}`
    );
  }
  try {
    const rootStat = fsImpl.lstatSync(resolvedRoot);
    if (rootStat && rootStat.isSymbolicLink()) {
      throw makeDriverError(
        'ERR_REHOME_PATH_UNSAFE',
        `Root directory must not be a symbolic link: ${resolvedRoot}`
      );
    }
  } catch (err) {
    if (err && err.code === 'ERR_REHOME_PATH_UNSAFE') throw err;
    if (err && err.code !== 'ENOENT') throw err;
  }
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  let cur = resolvedRoot;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    let st = null;
    try {
      st = fsImpl.lstatSync(cur);
    } catch (err) {
      if (err && err.code === 'ENOENT') break;
      throw err;
    }
    if (st && st.isSymbolicLink()) {
      throw makeDriverError(
        'ERR_REHOME_PATH_UNSAFE',
        `Symbolic link or junction blocked in rehome path: ${cur}`
      );
    }
  }
  try {
    const batchMod = require('./meter-session-batch');
    if (
      typeof batchMod.assertNoSymlinkChainSync === 'function' &&
      fsImpl.existsSync(resolvedTarget)
    ) {
      batchMod.assertNoSymlinkChainSync(resolvedRoot, resolvedTarget, fsImpl);
    }
  } catch (err) {
    if (
      err &&
      (err.code === 'ERR_REHOME_PATH_UNSAFE' ||
        err.code === 'SYMLINK_PATH_BLOCKED' ||
        /symlink/i.test(String(err.message || '')))
    ) {
      throw makeDriverError('ERR_REHOME_PATH_UNSAFE', err.message || 'Symbolic link chain blocked');
    }
  }
  return resolvedTarget;
}

function resolveSafeConvDbPath(agDir, cascadeId, fsImpl = fs) {
  const cid = assertSafeUuid(cascadeId, 'cascadeId');
  const convRoot = path.join(path.resolve(String(agDir || '')), 'conversations');
  assertPathWithinRootNoSymlinkSync(agDir, convRoot, fsImpl);
  return assertPathWithinRootNoSymlinkSync(convRoot, path.join(convRoot, `${cid}.db`), fsImpl);
}

function copyDirectoryExclusiveNoSymlinkSync(srcDir, dstDir, fsImpl = fs, depth = 0) {
  if (depth > 32) {
    throw makeDriverError('ERR_REHOME_PATH_UNSAFE', 'Brain artifact directory depth exceeded');
  }
  const srcStat = fsImpl.lstatSync(srcDir);
  if (!srcStat || srcStat.isSymbolicLink() || !srcStat.isDirectory()) return 0;
  if (fsImpl.existsSync(dstDir)) {
    throw makeDriverError(
      'ERR_REHOME_STATE_DRIFT',
      `Target brain directory already exists: ${dstDir}`
    );
  }
  fsImpl.mkdirSync(dstDir, { recursive: true });
  let copiedFiles = 0;
  const entries = fsImpl.readdirSync(srcDir);
  for (const name of entries) {
    const srcChild = path.join(srcDir, name);
    const dstChild = path.join(dstDir, name);
    let st = null;
    try {
      st = fsImpl.lstatSync(srcChild);
    } catch {
      continue;
    }
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      copiedFiles += copyDirectoryExclusiveNoSymlinkSync(srcChild, dstChild, fsImpl, depth + 1);
    } else if (st.isFile()) {
      fsImpl.copyFileSync(
        srcChild,
        dstChild,
        fsImpl.constants?.COPYFILE_EXCL ?? fs.constants.COPYFILE_EXCL
      );
      copiedFiles += 1;
    }
  }
  return copiedFiles;
}

function makeDriverError(code, message, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function sha256Buffer(buf) {
  return crypto
    .createHash('sha256')
    .update(buf || Buffer.alloc(0))
    .digest('hex');
}

function sha256FileSync(filePath) {
  const hash = crypto.createHash('sha256');
  const data = fs.readFileSync(filePath);
  hash.update(data);
  return { sha256: hash.digest('hex'), size: data.length };
}

function hasBuiltinNodeSqlite() {
  try {
    const mod = require('node:sqlite');
    return Boolean(mod && typeof mod.DatabaseSync === 'function');
  } catch {
    return false;
  }
}

function escapeSqlStringLiteral(str) {
  return String(str || '').replace(/'/g, "''");
}

function quoteSqlIdent(ident) {
  const cleaned = String(ident || '').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(cleaned)) {
    throw makeDriverError('ERR_HOST_SCHEMA_DRIFT', `Unsafe SQL identifier: ${ident}`);
  }
  return `"${cleaned}"`;
}

function runSqliteTaskSync(task) {
  const { DatabaseSync } = require('node:sqlite');
  const op = String(task?.op || '');

  const detectMetaBlobSchema = (db) => {
    const cols = db.prepare('PRAGMA table_info(trajectory_metadata_blob)').all();
    if (!Array.isArray(cols) || cols.length === 0) {
      throw Object.assign(new Error('Missing trajectory_metadata_blob table'), {
        code: 'ERR_HOST_SCHEMA_DRIFT'
      });
    }
    let pkCol = '';
    let blobCol = '';
    for (const c of cols) {
      const name = String(c?.name || '').trim();
      const lower = name.toLowerCase();
      if (Number(c?.pk || 0) > 0 && !pkCol) pkCol = name;
      if (lower === 'data' || lower === 'blob' || lower === 'metadata' || lower === 'value') {
        if (!blobCol) blobCol = name;
      }
    }
    if (!pkCol) pkCol = String(cols[0]?.name || 'id');
    if (!blobCol) {
      const nonPk = cols.find((c) => String(c?.name || '') !== pkCol);
      blobCol = String(nonPk?.name || 'data');
    }
    return { pkCol, blobCol, colNames: cols.map((c) => String(c?.name || '')) };
  };

  if (op === 'vacuum_backup') {
    const { dbPath, backupPath } = task;
    let srcSt = null;
    try {
      srcSt = fs.lstatSync(dbPath);
    } catch {
      throw makeDriverError('ERR_REHOME_STATE_DRIFT', `Source database missing: ${dbPath}`);
    }
    if (srcSt.isSymbolicLink()) {
      throw makeDriverError(
        'ERR_REHOME_PATH_UNSAFE',
        `Source database is a symbolic link: ${dbPath}`
      );
    }
    fs.mkdirSync(path.dirname(backupPath), { recursive: true });
    try {
      const bakSt = fs.lstatSync(backupPath);
      if (bakSt.isSymbolicLink()) {
        throw makeDriverError(
          'ERR_REHOME_PATH_UNSAFE',
          `Backup target is a symbolic link: ${backupPath}`
        );
      }
      fs.unlinkSync(backupPath);
    } catch (err) {
      if (err && err.code === 'ERR_REHOME_PATH_UNSAFE') throw err;
    }
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(`VACUUM INTO '${escapeSqlStringLiteral(backupPath)}'`);
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
    const { sha256, size } = sha256FileSync(backupPath);
    return { ok: true, backupPath, backupSha256: sha256, backupBytes: size };
  }

  if (op === 'inspect_conv_db') {
    const { dbPath } = task;
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      const tables = tableRows.map((r) => String(r?.name || '')).filter(Boolean);
      const { pkCol, blobCol, colNames } = detectMetaBlobSchema(db);
      const qPk = quoteSqlIdent(pkCol);
      const qBlob = quoteSqlIdent(blobCol);
      const metaRows = db
        .prepare(
          `SELECT ${qPk} AS pk, ${qBlob} AS blob FROM trajectory_metadata_blob ORDER BY ${qPk}`
        )
        .all();
      const metadataRows = metaRows.map((r) => {
        const buf = Buffer.isBuffer(r.blob)
          ? r.blob
          : r.blob instanceof Uint8Array
            ? Buffer.from(r.blob)
            : Buffer.alloc(0);
        return {
          pk: r.pk,
          blobHex: buf.toString('hex'),
          blobSha256: sha256Buffer(buf)
        };
      });

      let stepCount = 0;
      let maxStepIdx = -1;
      if (tables.includes('steps')) {
        const stepCols = db
          .prepare('PRAGMA table_info(steps)')
          .all()
          .map((c) => String(c?.name || ''));
        const idxCol = stepCols.find((c) =>
          ['step_index', 'idx', 'id', 'index'].includes(c.toLowerCase())
        );
        if (idxCol) {
          const statRow = db
            .prepare(
              `SELECT COUNT(*) AS cnt, COALESCE(MAX(${quoteSqlIdent(idxCol)}), -1) AS maxIdx FROM steps`
            )
            .get();
          stepCount = Number(statRow?.cnt || 0);
          maxStepIdx = Number(statRow?.maxIdx ?? -1);
        } else {
          const statRow = db.prepare('SELECT COUNT(*) AS cnt FROM steps').get();
          stepCount = Number(statRow?.cnt || 0);
          maxStepIdx = stepCount - 1;
        }
      }

      return {
        ok: true,
        tables,
        pkCol,
        blobCol,
        metaBlobCols: colNames,
        metadataRows,
        stepCount,
        maxStepIdx
      };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  if (op === 'patch_metadata_rows') {
    const {
      dbPath,
      pkCol: reqPkCol,
      blobCol: reqBlobCol,
      rows = [],
      checkpointMode = 'PASSIVE'
    } = task;
    let db = null;
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 5000');
      const schema = detectMetaBlobSchema(db);
      const pkCol = reqPkCol || schema.pkCol;
      const blobCol = reqBlobCol || schema.blobCol;
      const qPk = quoteSqlIdent(pkCol);
      const qBlob = quoteSqlIdent(blobCol);

      db.exec('BEGIN IMMEDIATE');
      try {
        const stmt = db.prepare(
          `UPDATE trajectory_metadata_blob SET ${qBlob} = ? WHERE ${qPk} = ?`
        );
        let changes = 0;
        for (const item of rows) {
          const buf = Buffer.from(String(item.blobHex || ''), 'hex');
          const res = stmt.run(buf, item.pk);
          changes += Number(res?.changes || 0);
        }
        if (changes === 0 && rows.length > 0) {
          throw Object.assign(new Error('No trajectory_metadata_blob rows updated'), {
            code: 'ERR_HOST_SCHEMA_DRIFT'
          });
        }
        db.exec('COMMIT');
      } catch (innerErr) {
        try {
          db.exec('ROLLBACK');
        } catch {}
        throw innerErr;
      }

      const mode = checkpointMode === 'TRUNCATE' ? 'TRUNCATE' : 'PASSIVE';
      let checkpoint = null;
      try {
        checkpoint = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() || null;
      } catch {}

      const qcRows = db.prepare('PRAGMA quick_check').all();
      const quickCheckOk =
        Array.isArray(qcRows) &&
        qcRows.length > 0 &&
        String(qcRows[0]?.quick_check || Object.values(qcRows[0] || {})[0] || '').toLowerCase() ===
          'ok';
      if (!quickCheckOk) {
        throw Object.assign(new Error('PRAGMA quick_check failed after metadata write'), {
          code: 'ERR_REHOME_DB_CORRUPT'
        });
      }
      return { ok: true, checkpoint, quickCheckOk };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  if (op === 'cold_clone_rekey') {
    const {
      srcDbPath,
      dstDbPath,
      oldCascadeId,
      newCascadeId,
      newTrajectoryId = '',
      rows = []
    } = task;
    const tmpPath = `${dstDbPath}.rekey_${process.pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.tmp`;
    let srcSt = null;
    try {
      srcSt = fs.lstatSync(srcDbPath);
    } catch {
      throw makeDriverError('ERR_REHOME_STATE_DRIFT', `Source database missing: ${srcDbPath}`);
    }
    if (srcSt.isSymbolicLink()) {
      throw makeDriverError(
        'ERR_REHOME_PATH_UNSAFE',
        `Source database is a symbolic link: ${srcDbPath}`
      );
    }
    if (fs.existsSync(dstDbPath)) {
      throw makeDriverError(
        'ERR_REHOME_STATE_DRIFT',
        `Refusing to overwrite existing destination database: ${dstDbPath}`
      );
    }
    fs.mkdirSync(path.dirname(dstDbPath), { recursive: true });
    let srcDb = null;
    try {
      srcDb = new DatabaseSync(srcDbPath, { readOnly: true });
      srcDb.exec('PRAGMA busy_timeout = 5000');
      srcDb.exec(`VACUUM INTO '${escapeSqlStringLiteral(tmpPath)}'`);
    } finally {
      try {
        srcDb?.close?.();
      } catch {}
    }

    let dstDb = null;
    try {
      dstDb = new DatabaseSync(tmpPath);
      dstDb.exec('PRAGMA busy_timeout = 5000');
      const schema = detectMetaBlobSchema(dstDb);
      const qPk = quoteSqlIdent(schema.pkCol);
      const qBlob = quoteSqlIdent(schema.blobCol);
      const tableRows = dstDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      const tables = new Set(tableRows.map((r) => String(r?.name || '')));
      const cleanNewTrajectoryId = String(newTrajectoryId || '').trim();

      dstDb.exec('BEGIN IMMEDIATE');
      try {
        const stmt = dstDb.prepare(
          `UPDATE trajectory_metadata_blob SET ${qBlob} = ? WHERE ${qPk} = ?`
        );
        for (const item of rows) {
          const buf = Buffer.from(String(item.blobHex || ''), 'hex');
          stmt.run(buf, item.pk);
        }

        if (tables.has('trajectory_meta') && oldCascadeId && newCascadeId) {
          const tmCols = dstDb
            .prepare('PRAGMA table_info(trajectory_meta)')
            .all()
            .map((c) => String(c?.name || ''));
          const cascadeCol = tmCols.find((c) => c.toLowerCase() === 'cascade_id');
          const trajCol = tmCols.find((c) => c.toLowerCase() === 'trajectory_id');
          if (cascadeCol && trajCol && cleanNewTrajectoryId) {
            const qCascade = quoteSqlIdent(cascadeCol);
            const qTraj = quoteSqlIdent(trajCol);
            const matchedRows = dstDb
              .prepare(
                `SELECT rowid AS rid FROM trajectory_meta WHERE lower(${qCascade}) = lower(?) ORDER BY rowid`
              )
              .all(oldCascadeId);
            if (matchedRows.length === 1) {
              dstDb
                .prepare(`UPDATE trajectory_meta SET ${qTraj} = ?, ${qCascade} = ? WHERE rowid = ?`)
                .run(cleanNewTrajectoryId, newCascadeId, matchedRows[0].rid);
            } else if (matchedRows.length > 1) {
              dstDb
                .prepare(`UPDATE trajectory_meta SET ${qTraj} = ?, ${qCascade} = ? WHERE rowid = ?`)
                .run(cleanNewTrajectoryId, newCascadeId, matchedRows[0].rid);
              for (let i = 1; i < matchedRows.length; i += 1) {
                dstDb
                  .prepare(`UPDATE trajectory_meta SET ${qCascade} = ? WHERE rowid = ?`)
                  .run(newCascadeId, matchedRows[i].rid);
              }
            } else {
              const firstRow = dstDb
                .prepare('SELECT rowid AS rid FROM trajectory_meta ORDER BY rowid LIMIT 1')
                .get();
              if (firstRow && firstRow.rid !== undefined) {
                dstDb
                  .prepare(
                    `UPDATE trajectory_meta SET ${qTraj} = ?, ${qCascade} = ? WHERE rowid = ?`
                  )
                  .run(cleanNewTrajectoryId, newCascadeId, firstRow.rid);
                dstDb
                  .prepare(`UPDATE trajectory_meta SET ${qCascade} = ? WHERE rowid != ?`)
                  .run(newCascadeId, firstRow.rid);
              }
            }
          } else if (cascadeCol) {
            const qCascade = quoteSqlIdent(cascadeCol);
            const res = dstDb
              .prepare(
                `UPDATE trajectory_meta SET ${qCascade} = ? WHERE lower(${qCascade}) = lower(?)`
              )
              .run(newCascadeId, oldCascadeId);
            if (!res || Number(res.changes || 0) === 0) {
              dstDb.prepare(`UPDATE trajectory_meta SET ${qCascade} = ?`).run(newCascadeId);
            }
          } else {
            const keyCol = tmCols.find((c) => ['key', 'k', 'name', 'id'].includes(c.toLowerCase()));
            const valCol = tmCols.find((c) =>
              ['value', 'v', 'val', 'data'].includes(c.toLowerCase())
            );
            if (keyCol && valCol) {
              const qKey = quoteSqlIdent(keyCol);
              const qVal = quoteSqlIdent(valCol);
              const allRows = dstDb
                .prepare(`SELECT ${qKey} AS k, ${qVal} AS v FROM trajectory_meta`)
                .all();
              const updStmt = dstDb.prepare(
                `UPDATE trajectory_meta SET ${qVal} = ? WHERE ${qKey} = ?`
              );
              for (const row of allRows) {
                const keyLower = String(row.k || '').toLowerCase();
                if (cleanNewTrajectoryId && keyLower === 'trajectory_id') {
                  if (Buffer.isBuffer(row.v) || row.v instanceof Uint8Array) {
                    updStmt.run(Buffer.from(cleanNewTrajectoryId, 'utf8'), row.k);
                  } else {
                    updStmt.run(cleanNewTrajectoryId, row.k);
                  }
                } else if (typeof row.v === 'string' && row.v === oldCascadeId) {
                  updStmt.run(newCascadeId, row.k);
                } else if (Buffer.isBuffer(row.v) || row.v instanceof Uint8Array) {
                  const asBuf = Buffer.from(row.v);
                  const oldUtf8 = Buffer.from(oldCascadeId, 'utf8');
                  if (asBuf.equals(oldUtf8)) {
                    updStmt.run(Buffer.from(newCascadeId, 'utf8'), row.k);
                  }
                }
              }
            }
          }
        }
        dstDb.exec('COMMIT');
      } catch (innerErr) {
        try {
          dstDb.exec('ROLLBACK');
        } catch {}
        throw innerErr;
      }

      try {
        dstDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      } catch {}
      const qcRows = dstDb.prepare('PRAGMA quick_check').all();
      const quickCheckOk =
        Array.isArray(qcRows) &&
        qcRows.length > 0 &&
        String(qcRows[0]?.quick_check || Object.values(qcRows[0] || {})[0] || '').toLowerCase() ===
          'ok';
      if (!quickCheckOk) {
        throw Object.assign(new Error('PRAGMA quick_check failed on cloned database'), {
          code: 'ERR_REHOME_DB_CORRUPT'
        });
      }
      dstDb.close();
      dstDb = null;

      try {
        if (fs.existsSync(`${tmpPath}-wal`)) fs.unlinkSync(`${tmpPath}-wal`);
      } catch {}
      try {
        if (fs.existsSync(`${tmpPath}-shm`)) fs.unlinkSync(`${tmpPath}-shm`);
      } catch {}
      if (fs.existsSync(dstDbPath)) {
        throw makeDriverError(
          'ERR_REHOME_STATE_DRIFT',
          `Refusing to overwrite existing destination database: ${dstDbPath}`
        );
      }
      fs.renameSync(tmpPath, dstDbPath);
      return { ok: true, dstDbPath, quickCheckOk };
    } catch (err) {
      try {
        dstDb?.close?.();
      } catch {}
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
      try {
        if (fs.existsSync(`${tmpPath}-wal`)) fs.unlinkSync(`${tmpPath}-wal`);
      } catch {}
      try {
        if (fs.existsSync(`${tmpPath}-shm`)) fs.unlinkSync(`${tmpPath}-shm`);
      } catch {}
      throw err;
    }
  }

  if (op === 'read_summary_row') {
    const { summariesDbPath, cascadeId } = task;
    if (!summariesDbPath || !fs.existsSync(summariesDbPath)) {
      return { ok: true, found: false, row: null, children: [] };
    }
    let db = null;
    try {
      db = new DatabaseSync(summariesDbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      const cols = new Set(
        db
          .prepare('PRAGMA table_info(conversation_summaries)')
          .all()
          .map((c) => String(c?.name || '').toLowerCase())
      );
      const selectFields = [
        'conversation_id',
        ...(cols.has('project_id') ? ['project_id'] : []),
        ...(cols.has('workspace_uris') ? ['workspace_uris'] : []),
        ...(cols.has('title') ? ['title'] : []),
        ...(cols.has('step_count') ? ['step_count'] : []),
        ...(cols.has('status') ? ['status'] : []),
        ...(cols.has('killed') ? ['killed'] : []),
        ...(cols.has('parent_conversation_id') ? ['parent_conversation_id'] : []),
        ...(cols.has('nesting_depth') ? ['nesting_depth'] : []),
        ...(cols.has('app_data_dir') ? ['app_data_dir'] : []),
        ...(cols.has('raw_summary') ? ['raw_summary'] : [])
      ];
      const row = db
        .prepare(
          `SELECT ${selectFields.join(', ')} FROM conversation_summaries WHERE lower(conversation_id) = lower(?) LIMIT 1`
        )
        .get(cascadeId);
      if (!row) return { ok: true, found: false, row: null };
      const rawBuf = Buffer.isBuffer(row.raw_summary)
        ? row.raw_summary
        : row.raw_summary instanceof Uint8Array
          ? Buffer.from(row.raw_summary)
          : Buffer.alloc(0);
      return {
        ok: true,
        found: true,
        row: {
          conversationId: String(row.conversation_id || ''),
          projectId: String(row.project_id || ''),
          workspaceUris: String(row.workspace_uris || ''),
          title: String(row.title || ''),
          stepCount: Number(row.step_count || 0),
          status: String(row.status || ''),
          killed: Boolean(row.killed),
          parentConversationId: String(row.parent_conversation_id || ''),
          nestingDepth: Number(row.nesting_depth || 0),
          appDataDir: String(row.app_data_dir || ''),
          rawSummaryHex: rawBuf.toString('hex')
        }
      };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  if (op === 'list_summary_relations') {
    const { summariesDbPath, includeRawSummary = true, extractEmbeddedParents = false } = task;
    if (!summariesDbPath || !fs.existsSync(summariesDbPath)) {
      return { ok: true, edges: [], rows: [], summaryColumns: [] };
    }
    let db = null;
    try {
      db = new DatabaseSync(summariesDbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      const tables = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => String(r?.name || ''))
      );
      const edges = [];
      if (tables.has('conversation_parents')) {
        const pCols = db
          .prepare('PRAGMA table_info(conversation_parents)')
          .all()
          .map((c) => String(c?.name || ''));
        const childCol =
          pCols.find(
            (c) => c.toLowerCase().includes('conversation') && !c.toLowerCase().includes('parent')
          ) || pCols[0];
        const parentCol = pCols.find((c) => c.toLowerCase().includes('parent')) || pCols[1];
        if (childCol && parentCol) {
          const pRows = db
            .prepare(
              `SELECT ${quoteSqlIdent(childCol)} AS child, ${quoteSqlIdent(parentCol)} AS parent FROM conversation_parents`
            )
            .all();
          for (const pr of pRows) {
            if (pr.child && pr.parent) {
              edges.push({
                child: String(pr.child),
                parent: String(pr.parent),
                source: 'conversation_parents'
              });
            }
          }
        }
      }
      const rows = [];
      let summaryColumns = [];
      if (tables.has('conversation_summaries')) {
        summaryColumns = db
          .prepare('PRAGMA table_info(conversation_summaries)')
          .all()
          .map((c) => String(c?.name || '').trim())
          .filter(Boolean);
        const sCols = new Set(summaryColumns.map((c) => c.toLowerCase()));
        const needRawCol =
          (includeRawSummary || extractEmbeddedParents) && sCols.has('raw_summary');
        const fields = [
          'conversation_id',
          ...(sCols.has('project_id') ? ['project_id'] : []),
          ...(sCols.has('workspace_uris') ? ['workspace_uris'] : []),
          ...(sCols.has('parent_conversation_id') ? ['parent_conversation_id'] : []),
          ...(sCols.has('nesting_depth') ? ['nesting_depth'] : []),
          ...(sCols.has('app_data_dir') ? ['app_data_dir'] : []),
          ...(needRawCol ? ['raw_summary'] : [])
        ];
        const sRows = db.prepare(`SELECT ${fields.join(', ')} FROM conversation_summaries`).all();
        for (const sr of sRows) {
          const cid = String(sr.conversation_id || '');
          const rawBuf =
            needRawCol && (Buffer.isBuffer(sr.raw_summary) || sr.raw_summary instanceof Uint8Array)
              ? Buffer.from(sr.raw_summary)
              : Buffer.alloc(0);
          let hasEmbeddedMeta = false;
          let embeddedNestingDepth = 0;
          if (extractEmbeddedParents && rawBuf.length > 0 && cid) {
            try {
              const parsedSum = inspectRawSummaryBlob(rawBuf);
              if (parsedSum.metadata) {
                hasEmbeddedMeta = true;
                embeddedNestingDepth = Number(parsedSum.metadata.nestingDepth || 0);
                if (parsedSum.metadata.parentConversationId) {
                  edges.push({
                    child: cid,
                    parent: parsedSum.metadata.parentConversationId,
                    source: 'summary_raw_f17_f5'
                  });
                } else if (
                  parsedSum.metadata.rootConversationId &&
                  parsedSum.metadata.rootConversationId.toLowerCase() !== cid.toLowerCase()
                ) {
                  edges.push({
                    child: cid,
                    parent: parsedSum.metadata.rootConversationId,
                    source: 'summary_raw_f17_f6'
                  });
                }
              }
            } catch {}
          }
          rows.push({
            conversationId: cid,
            projectId: String(sr.project_id || ''),
            workspaceUris: String(sr.workspace_uris || ''),
            parentConversationId: String(sr.parent_conversation_id || ''),
            nestingDepth: Math.max(Number(sr.nesting_depth || 0), embeddedNestingDepth),
            appDataDir: String(sr.app_data_dir || ''),
            ...(extractEmbeddedParents ? { hasEmbeddedMeta } : {}),
            ...(includeRawSummary ? { rawSummaryHex: rawBuf.toString('hex') } : {})
          });
          if (sr.parent_conversation_id && cid) {
            edges.push({
              child: cid,
              parent: String(sr.parent_conversation_id),
              source: 'conversation_summaries'
            });
          }
        }
      }
      return { ok: true, edges, rows, summaryColumns };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  if (op === 'scan_closure_db_parents') {
    const { items = [] } = task;
    const results = [];
    for (const entry of Array.isArray(items) ? items : []) {
      const cid = String(entry?.cascadeId || '').trim();
      const dbPath = String(entry?.dbPath || '').trim();
      if (!cid || !dbPath) continue;
      let db = null;
      try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        db.exec('PRAGMA busy_timeout = 1500');
        const schema = detectMetaBlobSchema(db);
        const qBlob = quoteSqlIdent(schema.blobCol);
        const row = db
          .prepare(`SELECT ${qBlob} AS blob FROM trajectory_metadata_blob LIMIT 1`)
          .get();
        const buf =
          row && (Buffer.isBuffer(row.blob) || row.blob instanceof Uint8Array)
            ? Buffer.from(row.blob)
            : Buffer.alloc(0);
        if (buf.length > 0) {
          const parsed = inspectTrajectoryMetadataBlob(buf);
          results.push({
            cascadeId: cid,
            sig: String(entry.sig || ''),
            parentConversationId: parsed.parentConversationId || '',
            rootConversationId: parsed.rootConversationId || '',
            nestingDepth: Number(parsed.nestingDepth || 0)
          });
        } else {
          results.push({
            cascadeId: cid,
            sig: String(entry.sig || ''),
            parentConversationId: '',
            rootConversationId: '',
            nestingDepth: 0
          });
        }
      } catch {
      } finally {
        try {
          db?.close?.();
        } catch {}
      }
    }
    return { ok: true, results };
  }

  if (op === 'scan_conv_tables_for_canary') {
    const { dbPath, needles = [] } = task;
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      const tables = tableRows.map((r) => String(r?.name || '')).filter(Boolean);
      const unknownTables = tables.filter(
        (t) => !t.startsWith('sqlite_') && !KNOWN_CONV_DB_TABLES.has(t)
      );
      const cleanNeedles = needles
        .map((n) =>
          String(n || '')
            .trim()
            .toLowerCase()
        )
        .filter((n) => n.length >= 4);

      const unknownTableHits = [];
      for (const tbl of unknownTables) {
        try {
          const sampleRows = db.prepare(`SELECT * FROM ${quoteSqlIdent(tbl)} LIMIT 20`).all();
          const serialized = JSON.stringify(sampleRows).toLowerCase();
          if (cleanNeedles.length === 0 || cleanNeedles.some((n) => serialized.includes(n))) {
            unknownTableHits.push({ table: tbl, reason: 'undeclared_table' });
          }
        } catch {
          unknownTableHits.push({ table: tbl, reason: 'undeclared_table_unreadable' });
        }
      }

      const auxiliaryHits = [];
      for (const auxTbl of [
        'trajectory_meta',
        'executor_metadata',
        'parent_references',
        'battle_mode_infos'
      ]) {
        if (!tables.includes(auxTbl)) continue;
        const cols = db
          .prepare(`PRAGMA table_info(${quoteSqlIdent(auxTbl)})`)
          .all()
          .map((c) => String(c?.name || ''));
        for (const col of cols) {
          const low = col.toLowerCase();
          if (
            low.includes('project_id') ||
            low.includes('workspace_uri') ||
            low.includes('folder_uri')
          ) {
            auxiliaryHits.push({ table: auxTbl, column: col, reason: 'undeclared_binding_column' });
          }
        }
        if (cleanNeedles.length > 0) {
          const auxRows = db.prepare(`SELECT * FROM ${quoteSqlIdent(auxTbl)} LIMIT 200`).all();
          for (const row of auxRows) {
            for (const [colName, colVal] of Object.entries(row || {})) {
              const txt =
                Buffer.isBuffer(colVal) || colVal instanceof Uint8Array
                  ? Buffer.from(colVal).toString('utf8').toLowerCase()
                  : String(colVal ?? '').toLowerCase();
              if (cleanNeedles.some((n) => txt.includes(n))) {
                auxiliaryHits.push({
                  table: auxTbl,
                  column: colName,
                  reason: 'undeclared_binding_value'
                });
                break;
              }
            }
          }
        }
      }

      const schema = detectMetaBlobSchema(db);
      for (const col of schema.colNames || []) {
        if (col === schema.pkCol || col === schema.blobCol) continue;
        const low = col.toLowerCase();
        if (low.includes('project') || low.includes('workspace') || low.includes('folder')) {
          auxiliaryHits.push({
            table: 'trajectory_metadata_blob',
            column: col,
            reason: 'undeclared_binding_column'
          });
        }
      }
      const qPk = quoteSqlIdent(schema.pkCol);
      const qBlob = quoteSqlIdent(schema.blobCol);
      const metaRows = db
        .prepare(`SELECT ${qPk} AS pk, ${qBlob} AS blob FROM trajectory_metadata_blob`)
        .all();
      const metadataBlobs = metaRows.map((r) => ({
        pk: r.pk,
        blobHex: (Buffer.isBuffer(r.blob) ? r.blob : Buffer.from(r.blob || [])).toString('hex')
      }));

      return {
        ok: true,
        tables,
        pkCol: schema.pkCol,
        blobCol: schema.blobCol,
        unknownTableHits,
        auxiliaryHits,
        metadataBlobs
      };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  if (op === 'scan_steps_risk') {
    const { dbPath, maxBytes = 40 * 1024 * 1024, maxDurationMs = 1500, sourceRoots = [] } = task;
    const startedAt = Date.now();
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA busy_timeout = 5000');
      const tables = new Set(
        db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => String(r?.name || ''))
      );
      let bytesScanned = 0;
      let timedOut = false;
      let totalSteps = 0;
      let userInputSteps = 0;
      let oldPathHits = 0;
      let writeToolHits = 0;
      let credentialPatternHits = 0;
      let crossProjectRuleHits = 0;

      const rootNeedles = sourceRoots
        .map((r) =>
          String(r || '')
            .trim()
            .toLowerCase()
        )
        .filter((r) => r.length >= 4);
      const credRe =
        /(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16})\b|(?:^|[\s"'`(\[/\\])(?:\.env(?:\.(?:local|prod|production|dev|development|staging|test|secret|secrets))?|id_rsa|id_ed25519|credentials\.json|secrets\.json|(?:private|priv|server|client|tls|ssl|ca|cert|signing|deploy|ssh)[._-]?[a-z0-9_-]*\.(?:key|pem|p12|pfx))(?=[\s"'`)\],;:/\\]|$))/i;
      const writeToolRe =
        /\b(?:write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)\b/;
      const userInputRe = /userInput|user_input|userResponse|user_response/;
      const ruleTagRe = /<RULE\[[^\]]+\]>/i;

      if (!tables.has('steps')) {
        throw makeDriverError(
          'ERR_HOST_SCHEMA_DRIFT',
          'Missing steps table in conversation database; refusing zero-turn classification'
        );
      }
      {
        const stepCols = new Set(
          db
            .prepare('PRAGMA table_info(steps)')
            .all()
            .map((c) => String(c?.name || '').toLowerCase())
        );
        const hasStepTypeCol = stepCols.has('step_type');
        const hasIdxCol = stepCols.has('idx');
        const countExactViaSql = hasStepTypeCol;
        if (countExactViaSql) {
          const agg = db
            .prepare(
              'SELECT COUNT(*) AS totalSteps, COALESCE(SUM(CASE WHEN step_type = 14 THEN 1 ELSE 0 END), 0) AS userInputSteps FROM steps'
            )
            .get();
          totalSteps = Number(agg?.totalSteps || 0);
          userInputSteps = Number(agg?.userInputSteps || 0);
        }
        const selectSql = hasIdxCol
          ? 'SELECT * FROM steps ORDER BY idx DESC'
          : 'SELECT * FROM steps';
        const stmt = db.prepare(selectSql);
        const LARGE_COL_THRESHOLD = 512 * 1024;
        const LARGE_COL_SLICE = 64 * 1024;
        for (const row of stmt.iterate()) {
          if (!countExactViaSql) totalSteps += 1;
          const stepTypeNum = hasStepTypeCol ? Number(row?.step_type) : NaN;
          let rowIsUserInput = hasStepTypeCol && stepTypeNum === 14;
          let rowHasWriteTool = false;
          let rowHasCred = false;
          let rowHasOldPath = false;

          const canBeToolStep = !hasStepTypeCol || (stepTypeNum !== 14 && stepTypeNum !== 15);

          for (const [colKey, val] of Object.entries(row || {})) {
            if (val == null) continue;
            if (
              colKey === 'idx' ||
              colKey === 'step_index' ||
              colKey === 'step_type' ||
              colKey === 'status' ||
              colKey === 'step_format' ||
              colKey === 'has_subtrajectory'
            ) {
              continue;
            }
            const rawBuf =
              Buffer.isBuffer(val) || val instanceof Uint8Array
                ? Buffer.from(val)
                : Buffer.from(String(val), 'utf8');
            const buf =
              rawBuf.length > LARGE_COL_THRESHOLD
                ? Buffer.concat([
                    rawBuf.subarray(0, LARGE_COL_SLICE),
                    rawBuf.subarray(rawBuf.length - LARGE_COL_SLICE)
                  ])
                : rawBuf;
            bytesScanned += buf.length;
            if (bytesScanned > maxBytes || Date.now() - startedAt > maxDurationMs) {
              timedOut = true;
              break;
            }
            const text = buf.toString('utf8');
            const lower = text.toLowerCase();
            if (!rowIsUserInput && !hasStepTypeCol && userInputRe.test(text)) rowIsUserInput = true;
            if (!rowHasWriteTool && canBeToolStep && writeToolRe.test(text)) rowHasWriteTool = true;
            if (!rowHasCred && credRe.test(text)) rowHasCred = true;
            if (!rowHasOldPath) {
              for (const needle of rootNeedles) {
                if (lower.includes(needle)) {
                  rowHasOldPath = true;
                  break;
                }
              }
            }
          }
          if (!countExactViaSql && rowIsUserInput) userInputSteps += 1;
          if (rowHasWriteTool) writeToolHits += 1;
          if (rowHasCred) credentialPatternHits += 1;
          if (rowHasOldPath) oldPathHits += 1;
          if (timedOut) break;
        }
      }

      if (!timedOut && tables.has('gen_metadata')) {
        const stmt = db.prepare('SELECT * FROM gen_metadata');
        for (const row of stmt.iterate()) {
          for (const val of Object.values(row || {})) {
            if (val == null) continue;
            const buf =
              Buffer.isBuffer(val) || val instanceof Uint8Array
                ? Buffer.from(val)
                : Buffer.from(String(val), 'utf8');
            bytesScanned += buf.length;
            if (bytesScanned > maxBytes || Date.now() - startedAt > maxDurationMs) {
              timedOut = true;
              break;
            }
            const text = buf.toString('utf8');
            if (ruleTagRe.test(text)) {
              const lower = text.toLowerCase();
              if (rootNeedles.length === 0 || rootNeedles.some((n) => lower.includes(n))) {
                crossProjectRuleHits += 1;
              }
            }
          }
          if (timedOut) break;
        }
      }

      return {
        ok: true,
        timedOut,
        bytesScanned,
        elapsedMs: Date.now() - startedAt,
        totalSteps,
        userInputSteps,
        oldPathHits,
        writeToolHits,
        credentialPatternHits,
        crossProjectRuleHits
      };
    } finally {
      try {
        db?.close?.();
      } catch {}
    }
  }

  throw Object.assign(new Error(`Unsupported SQLite worker op: ${op}`), {
    code: 'ERR_REHOME_UNSUPPORTED_OP'
  });
}

function runSqliteTaskViaWorker(task) {
  return new Promise((resolve, reject) => {
    const workerCode = `
      const { parentPort, workerData } = require('node:worker_threads');
      const { runSqliteTaskSync } = require(workerData.modulePath);
      try {
        const result = runSqliteTaskSync(workerData.task);
        parentPort.postMessage({ ok: true, result });
      } catch (err) {
        parentPort.postMessage({
          ok: false,
          error: {
            message: err && err.message ? err.message : String(err),
            code: err && err.code ? err.code : ''
          }
        });
      }
    `;
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { modulePath: __filename, task }
    });
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    worker.on('message', (msg) => {
      if (msg && msg.ok) {
        finish(null, msg.result);
      } else {
        const err = makeDriverError(
          msg?.error?.code || 'ERR_REHOME_SQLITE_WORKER_FAILED',
          msg?.error?.message || 'SQLite worker task failed'
        );
        finish(err);
      }
    });
    worker.on('error', (err) => finish(err));
    worker.on('exit', (code) => {
      if (!settled && code !== 0) {
        finish(
          makeDriverError(
            'ERR_REHOME_SQLITE_WORKER_FAILED',
            `SQLite worker exited with code ${code}`
          )
        );
      }
    });
  });
}

function runSqliteTaskViaSystemNode(task, options = {}) {
  let nodeBin = options.systemNodeBinary || null;
  if (!nodeBin) {
    try {
      const accountsMod = require('./meter-accounts');
      if (typeof accountsMod.resolveSystemNodeBinary === 'function') {
        nodeBin = accountsMod.resolveSystemNodeBinary(options);
      }
    } catch {}
  }
  if (!nodeBin) {
    return Promise.reject(
      makeDriverError(
        'ERR_SQLITE_BACKUP_UNAVAILABLE',
        'Neither embedded node:sqlite nor a system Node.js >=22.5 binary is available for SQLite transactions'
      )
    );
  }
  const script = [
    'const mod = require(process.argv[1]);',
    'let raw = "";',
    'process.stdin.setEncoding("utf8");',
    'process.stdin.on("data", (c) => { raw += c; });',
    'process.stdin.on("end", () => {',
    '  try {',
    '    const out = mod.runSqliteTaskSync(JSON.parse(raw));',
    '    process.stdout.write(JSON.stringify({ ok: true, result: out }));',
    '  } catch (err) {',
    '    process.stdout.write(JSON.stringify({ ok: false, error: { code: err && err.code || "", message: err && err.message || String(err) } }));',
    '  }',
    '});'
  ].join('\n');

  return new Promise((resolve, reject) => {
    const child = execFile(
      nodeBin,
      ['-e', script, __filename],
      {
        timeout: Number(options.sqliteSubprocessTimeoutMs) || 30000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
      },
      (err, stdout, stderr) => {
        if (err && !stdout) {
          reject(
            makeDriverError(
              'ERR_SQLITE_BACKUP_UNAVAILABLE',
              `System Node SQLite helper failed: ${err.message || stderr}`
            )
          );
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '').trim());
          if (parsed && parsed.ok) {
            resolve(parsed.result);
          } else {
            reject(
              makeDriverError(
                parsed?.error?.code || 'ERR_SQLITE_BACKUP_UNAVAILABLE',
                parsed?.error?.message || 'System Node SQLite task failed'
              )
            );
          }
        } catch {
          reject(
            makeDriverError(
              'ERR_SQLITE_BACKUP_UNAVAILABLE',
              `Invalid response from system Node SQLite helper: ${String(stderr || stdout).slice(0, 200)}`
            )
          );
        }
      }
    );
    try {
      child.stdin.end(JSON.stringify(task));
    } catch (writeErr) {
      reject(writeErr);
    }
  });
}

async function executeSqliteTask(task, options = {}) {
  if (typeof options.sqliteTaskRunner === 'function') {
    return await options.sqliteTaskRunner(task);
  }
  const forceSystemNode = options.forceSystemNodeFallback === true;
  if (!forceSystemNode && hasBuiltinNodeSqlite()) {
    if (options.useWorker === false || options.inlineSqlite === true) {
      return runSqliteTaskSync(task);
    }
    try {
      return await runSqliteTaskViaWorker(task);
    } catch (workerErr) {
      if (
        workerErr &&
        !workerErr.code?.startsWith('ERR_REHOME_') &&
        !workerErr.code?.startsWith('ERR_HOST_')
      ) {
        return runSqliteTaskSync(task);
      }
      throw workerErr;
    }
  }
  return await runSqliteTaskViaSystemNode(task, options);
}

async function runDifferentialLocusCanary(
  {
    agDir,
    hostAppVersion = 'unknown',
    lsBinarySha256 = 'unknown',
    targetSessionId = '',
    noCache = false
  } = {},
  options = {}
) {
  const cacheKey = `${path.resolve(String(agDir || ''))}::${hostAppVersion}::${lsBinarySha256}`;
  if (!noCache && canaryResultCache.has(cacheKey)) {
    return canaryResultCache.get(cacheKey);
  }

  const summariesDbPath = path.join(agDir, 'conversation_summaries.db');
  const convDir = path.join(agDir, 'conversations');
  const declaredMetaSet = new Set(CORTEX_TRAJECTORY_METADATA_DECLARED_LOCI);
  const declaredSummarySet = new Set(CASCADE_SUMMARY_DECLARED_LOCI);
  const discoveredMetaLoci = new Set();
  const discoveredSummaryLoci = new Set();
  const unknownLoci = [];
  let detectedPkCol = 'id';

  const relRes = await executeSqliteTask(
    {
      op: 'list_summary_relations',
      summariesDbPath,
      includeRawSummary: false
    },
    options
  );
  const rows = Array.isArray(relRes?.rows) ? relRes.rows : [];

  for (const col of Array.isArray(relRes?.summaryColumns) ? relRes.summaryColumns : []) {
    const low = String(col || '').toLowerCase();
    if (KNOWN_SUMMARY_BINDING_COLUMNS.has(low)) continue;
    if (low.includes('project_id') || low.includes('workspace_uri') || low.includes('folder_uri')) {
      unknownLoci.push({
        kind: 'summaries_table_column',
        column: col,
        reason: 'undeclared_binding_column'
      });
    }
  }

  const selectedSamples = [];
  const seenProjects = new Set();
  const isRealDesktopProjectRow = (r) => {
    const pid = String(r?.projectId || '').trim();
    const appDir = String(r?.appDataDir || '')
      .trim()
      .toLowerCase();
    return (
      Boolean(pid) &&
      pid !== OUTSIDE_OF_PROJECT_ID &&
      pid !== 'default-cli-project' &&
      (!appDir || appDir === 'antigravity')
    );
  };
  const orderedRows = [
    ...rows.filter(isRealDesktopProjectRow),
    ...rows.filter((r) => !isRealDesktopProjectRow(r))
  ];
  for (const r of orderedRows) {
    const cid = String(r.conversationId || '').trim();
    if (!cid) continue;
    const dbPath = path.join(convDir, `${cid}.db`);
    if (!fs.existsSync(dbPath)) continue;
    const pid = String(r.projectId || '').trim() || '__empty__';
    if (seenProjects.has(pid)) continue;
    seenProjects.add(pid);
    selectedSamples.push({ ...r, dbPath });
    if (selectedSamples.length >= 2) break;
  }

  if (selectedSamples.length === 0 && targetSessionId) {
    const targetDb = path.join(convDir, `${targetSessionId}.db`);
    if (fs.existsSync(targetDb)) {
      const targetRow = rows.find(
        (r) => String(r.conversationId || '').toLowerCase() === targetSessionId.toLowerCase()
      );
      selectedSamples.push({
        conversationId: targetSessionId,
        projectId: targetRow?.projectId || '',
        workspaceUris: targetRow?.workspaceUris || '',
        rawSummaryHex: targetRow?.rawSummaryHex || '',
        dbPath: targetDb
      });
    }
  }

  for (const sample of selectedSamples) {
    const needleSet = new Set();
    const addUriNeedles = (rawUri) => {
      const u = String(rawUri || '').trim();
      if (!u) return;
      needleSet.add(u);
      const unescapedColon = u.replace(/^(file:\/\/\/[a-zA-Z])%3A/i, '$1:');
      if (unescapedColon !== u) needleSet.add(unescapedColon);
      const escapedColon = u.replace(/^(file:\/\/\/[a-zA-Z]):/i, '$1%3A');
      if (escapedColon !== u) needleSet.add(escapedColon);
    };

    if (sample.projectId && sample.projectId !== OUTSIDE_OF_PROJECT_ID) {
      needleSet.add(sample.projectId);
    }
    if (sample.workspaceUris) {
      let uriList = [];
      try {
        const parsedUris = JSON.parse(sample.workspaceUris);
        if (Array.isArray(parsedUris)) uriList = parsedUris;
      } catch {}
      if (uriList.length === 0) {
        uriList = String(sample.workspaceUris)
          .split(/[\s,\[\]"']+/)
          .filter(Boolean);
      }
      for (const part of uriList) {
        if (String(part).startsWith('file://')) addUriNeedles(part);
      }
    }
    const needles = Array.from(needleSet);

    const dbScan = await executeSqliteTask(
      {
        op: 'scan_conv_tables_for_canary',
        dbPath: sample.dbPath,
        needles
      },
      options
    );
    if (dbScan.pkCol) detectedPkCol = dbScan.pkCol;

    for (const hit of dbScan.unknownTableHits || []) {
      unknownLoci.push({ kind: 'conv_db_table', sampleId: sample.conversationId, ...hit });
    }
    for (const hit of dbScan.auxiliaryHits || []) {
      unknownLoci.push({ kind: 'conv_db_column', sampleId: sample.conversationId, ...hit });
    }

    for (const row of dbScan.metadataBlobs || []) {
      const blobBuf = Buffer.from(String(row.blobHex || ''), 'hex');
      if (blobBuf.length === 0) continue;
      const metaParsed = inspectTrajectoryMetadataBlob(blobBuf);
      const extraNeedles = [...needles];
      if (metaParsed.projectId && metaParsed.projectId !== OUTSIDE_OF_PROJECT_ID) {
        extraNeedles.push(metaParsed.projectId);
      }
      for (const u of metaParsed.workspaceUris) extraNeedles.push(u);
      for (const w of metaParsed.workspaces) {
        if (w.workspaceFolderAbsoluteUri) extraNeedles.push(w.workspaceFolderAbsoluteUri);
      }
      const matchedFields = findProtoFieldsContainingAnyNeedle(blobBuf, extraNeedles);
      for (const fnum of matchedFields) {
        discoveredMetaLoci.add(fnum);
        if (!declaredMetaSet.has(fnum)) {
          unknownLoci.push({
            kind: 'metadata_blob_field',
            sampleId: sample.conversationId,
            fieldNumber: fnum
          });
        }
      }
    }

    let rawSummaryHex = sample.rawSummaryHex || '';
    if (!rawSummaryHex && sample.conversationId) {
      try {
        const sRow = await executeSqliteTask(
          {
            op: 'read_summary_row',
            summariesDbPath,
            cascadeId: sample.conversationId
          },
          options
        );
        if (sRow?.found && sRow.row?.rawSummaryHex) {
          rawSummaryHex = sRow.row.rawSummaryHex;
        }
      } catch {}
    }
    if (rawSummaryHex) {
      const sumBuf = Buffer.from(rawSummaryHex, 'hex');
      const matchedSumFields = findProtoFieldsContainingAnyNeedle(sumBuf, needles);
      for (const fnum of matchedSumFields) {
        discoveredSummaryLoci.add(fnum);
        if (!declaredSummarySet.has(fnum)) {
          unknownLoci.push({
            kind: 'raw_summary_field',
            sampleId: sample.conversationId,
            fieldNumber: fnum
          });
        }
      }
    }
  }

  const verdict = {
    ok: unknownLoci.length === 0,
    code: unknownLoci.length === 0 ? 'OK' : 'ERR_HOST_SCHEMA_DRIFT',
    mode:
      selectedSamples.length >= 2
        ? 'differential_2_projects'
        : selectedSamples.length === 1
          ? 'single_sample'
          : 'fresh_empty',
    checkedSamples: selectedSamples.map((s) => s.conversationId),
    metadataPkCol: detectedPkCol,
    declaredLoci: {
      metadataBlob: [...CORTEX_TRAJECTORY_METADATA_DECLARED_LOCI],
      rawSummary: [...CASCADE_SUMMARY_DECLARED_LOCI]
    },
    discoveredLoci: {
      metadataBlob: Array.from(discoveredMetaLoci).sort((a, b) => a - b),
      rawSummary: Array.from(discoveredSummaryLoci).sort((a, b) => a - b)
    },
    unknownLoci
  };

  if (!noCache && verdict.mode !== 'fresh_empty') {
    canaryResultCache.set(cacheKey, verdict);
  }
  return verdict;
}

function clearCanaryCacheForTest() {
  canaryResultCache.clear();
}

function sleepMs(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function buildSanitizedHandoffBrief({
  title = '',
  sourceProjectId = '',
  sourceProjectPath = '',
  sourceProjectPaths = [],
  sourceWorkspaceUris = [],
  targetProjectName = '',
  steps = [],
  brainDir = '',
  maxBytes = HANDOFF_BRIEF_MAX_BYTES
} = {}) {
  const safeMaxBytes = Math.max(512, Number(maxBytes) || HANDOFF_BRIEF_MAX_BYTES);
  const allSourceTokens = new Set();
  const addPathVariants = (rawP) => {
    const p = String(rawP || '').trim();
    if (p.length < 4) return;
    allSourceTokens.add(p);
    allSourceTokens.add(p.replace(/\\/g, '/'));
    allSourceTokens.add(p.replace(/\//g, '\\'));
    try {
      const dec = decodeURIComponent(p);
      if (dec.length >= 4) allSourceTokens.add(dec);
    } catch {}
  };
  addPathVariants(sourceProjectPath);
  for (const p of Array.isArray(sourceProjectPaths) ? sourceProjectPaths : []) addPathVariants(p);
  for (const u of Array.isArray(sourceWorkspaceUris) ? sourceWorkspaceUris : []) addPathVariants(u);
  const sortedSourceTokens = Array.from(allSourceTokens).sort((a, b) => b.length - a.length);

  const sanitizeText = (raw) => {
    let text = String(raw || '');
    text = text.replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]'
    );
    text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}\b/gi, 'Bearer [REDACTED_TOKEN]');
    text = text.replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{12,}|gho_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16})\b/g,
      '[REDACTED_TOKEN]'
    );
    text = text.replace(
      /^([ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL|AUTH)[A-Z0-9_]*[ \t]*=[ \t]*)(.+)$/gim,
      '$1[REDACTED_ENV_VALUE]'
    );
    for (const v of sortedSourceTokens) {
      const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(escaped, 'gi'), '<former-project>');
    }
    return text;
  };

  const lines = [
    '# Session Handoff Brief',
    '',
    `- **Previous title**: ${sanitizeText(title || 'Untitled session')}`,
    `- **Previous project**: ${sourceProjectId === OUTSIDE_OF_PROJECT_ID ? 'outside-of-project' : '<former-project>'}`,
    `- **Target project**: ${String(targetProjectName || 'Target project')}`,
    ...(brainDir ? [`- **Archived artifacts (read-only reference)**: \`${brainDir}\``] : []),
    '',
    '## Key Conversation Context',
    ''
  ];

  const recentSteps = Array.isArray(steps) ? steps.slice(-24) : [];
  if (recentSteps.length === 0) {
    lines.push('_No prior user/assistant messages were available to summarize._');
  } else {
    for (const step of recentSteps) {
      const role = String(step?.role || 'turn').toUpperCase();
      const body = sanitizeText(step?.text || '').trim();
      if (!body) continue;
      lines.push(`### ${role}`);
      lines.push(body.slice(0, 1200));
      lines.push('');
    }
  }

  lines.push('---');
  lines.push(
    'Continue the task above inside the current target workspace. Do not write to `<former-project>`.'
  );

  let text = lines.join('\n');
  let truncated = false;
  const footer = '\n\n[truncated]';
  if (Buffer.byteLength(text, 'utf8') > safeMaxBytes) {
    truncated = true;
    const budget = Math.max(64, safeMaxBytes - Buffer.byteLength(footer, 'utf8'));
    let buf = Buffer.from(text, 'utf8').subarray(0, budget);
    while (buf.length > 0 && (buf[buf.length - 1] & 0xc0) === 0x80) {
      buf = buf.subarray(0, buf.length - 1);
    }
    if (buf.length > 0 && (buf[buf.length - 1] & 0x80) !== 0) {
      buf = buf.subarray(0, buf.length - 1);
    }
    text = buf.toString('utf8') + footer;
  }

  return { text, truncated, byteLength: Buffer.byteLength(text, 'utf8') };
}

async function pushSummaryBinaryWithCas({
  lsApi,
  summariesDbPath,
  cascadeId,
  targetProjectId,
  workspaceTargets,
  isOutsideOfProject,
  rootConversationId = '',
  trajectoryId = '',
  metadataBlobBuf = null,
  fallbackRawSummaryBuf = null,
  fallbackTitle = '',
  fallbackStepCount = null,
  options = {}
}) {
  if (!lsApi || typeof lsApi.callBinary !== 'function') {
    throw makeDriverError(
      'ERR_REHOME_LS_UNAVAILABLE',
      'Local LS Binary ConnectRPC client is unavailable'
    );
  }
  let lastErr = null;
  for (let attempt = 0; attempt <= MAX_CAS_RETRIES; attempt += 1) {
    let baseSummaryBuf = fallbackRawSummaryBuf;
    try {
      const latestRowRes = await executeSqliteTask(
        {
          op: 'read_summary_row',
          summariesDbPath,
          cascadeId
        },
        options
      );
      if (latestRowRes?.found && latestRowRes.row?.rawSummaryHex) {
        const candidateBuf = Buffer.from(latestRowRes.row.rawSummaryHex, 'hex');
        try {
          inspectRawSummaryBlob(candidateBuf);
          baseSummaryBuf = candidateBuf;
        } catch {}
      }
    } catch {}
    if (!baseSummaryBuf) {
      baseSummaryBuf = Buffer.alloc(0);
    }
    const patchedSummary = patchCascadeTrajectorySummary(baseSummaryBuf, {
      targetProjectId,
      workspaceTargets,
      isOutsideOfProject,
      rootConversationId,
      trajectoryId,
      metadataBlobBuf,
      fallbackTitle,
      fallbackStepCount,
      bumpModifiedTimeMs: Date.now() + attempt * 1000
    });
    const reqBuf = encodeJetboxWriteSummaryRequest(cascadeId, patchedSummary);
    try {
      await lsApi.callBinary('JetboxWriteSummary', reqBuf);
      return { ok: true, patchedSummary };
    } catch (err) {
      lastErr = err;
      const code = String(err?.connectCode || '').toLowerCase();
      const status = Number(err?.status) || 0;
      const retryable =
        code === 'aborted' || code === 'failed_precondition' || status === 409 || status === 412;
      if (!retryable || attempt >= MAX_CAS_RETRIES) {
        throw err;
      }
      await sleepMs(80 * (attempt + 1));
    }
  }
  throw (
    lastErr ||
    makeDriverError(
      'ERR_REHOME_SUMMARY_PUSH_FAILED',
      'Failed to push summary via JetboxWriteSummary'
    )
  );
}

async function verifyRehomeWriteThrough({
  lsApi,
  agDir,
  cascadeId,
  targetProjectId,
  isOutsideOfProject,
  expectedWorkspaceUris = [],
  expectedRootConversationId = '',
  expectedTrajectoryId = '',
  options = {}
}) {
  const summariesDbPath = path.join(agDir, 'conversation_summaries.db');
  const convDbPath = resolveSafeConvDbPath(agDir, cascadeId);
  const expectedProjectId = isOutsideOfProject ? OUTSIDE_OF_PROJECT_ID : targetProjectId;
  const cleanExpectedRootId = String(expectedRootConversationId || '').trim();
  const cleanExpectedTrajId = String(expectedTrajectoryId || '').trim();
  const pollIntervalMs = Number.isFinite(Number(options.verifyPollIntervalMs))
    ? Math.max(5, Number(options.verifyPollIntervalMs))
    : DEFAULT_VERIFY_POLL_INTERVAL_MS;
  const timeoutMs = Number.isFinite(Number(options.verifyTimeoutMs))
    ? Math.max(20, Number(options.verifyTimeoutMs))
    : DEFAULT_VERIFY_TIMEOUT_MS;

  const deadline = Date.now() + timeoutMs;
  let lastSnapshot = null;

  while (true) {
    const dbInspect = await executeSqliteTask(
      { op: 'inspect_conv_db', dbPath: convDbPath },
      options
    );
    const firstBlobHex = dbInspect?.metadataRows?.[0]?.blobHex || '';
    const dbMeta = inspectTrajectoryMetadataBlob(Buffer.from(firstBlobHex, 'hex'));
    const dbRootOk = !cleanExpectedRootId || dbMeta.rootConversationId === cleanExpectedRootId;
    const dbMatch = dbMeta.projectId === expectedProjectId && dbRootOk;

    const sumRes = await executeSqliteTask(
      {
        op: 'read_summary_row',
        summariesDbPath,
        cascadeId
      },
      options
    );
    const summaryProjectId = sumRes?.found ? sumRes.row.projectId : '';
    const parsedSummary =
      sumRes?.found && sumRes.row.rawSummaryHex
        ? inspectRawSummaryBlob(Buffer.from(sumRes.row.rawSummaryHex, 'hex'))
        : null;
    const summaryRootOk =
      !cleanExpectedRootId ||
      !parsedSummary?.metadata ||
      parsedSummary.rootConversationId === cleanExpectedRootId;
    const summaryTrajOk =
      !cleanExpectedTrajId || (parsedSummary && parsedSummary.trajectoryId === cleanExpectedTrajId);
    const summaryMatch = sumRes?.found
      ? summaryProjectId === expectedProjectId &&
        (isOutsideOfProject ? !String(sumRes.row.workspaceUris || '').trim() : true) &&
        summaryRootOk &&
        summaryTrajOk
      : false;

    let lsMatch = !(lsApi && typeof lsApi.call === 'function');
    let lsProjectId = '';
    if (lsApi && typeof lsApi.call === 'function') {
      lsMatch = false;
      try {
        const all = await lsApi.call('GetAllCascadeTrajectories', {});
        const mapObj =
          all &&
          typeof all === 'object' &&
          all.trajectorySummaries &&
          typeof all.trajectorySummaries === 'object' &&
          !Array.isArray(all.trajectorySummaries)
            ? all.trajectorySummaries
            : null;
        const entry = mapObj ? mapObj[cascadeId] || mapObj[cascadeId.toLowerCase()] || null : null;
        if (entry) {
          lsProjectId = String(
            entry.projectId ||
              entry.project_id ||
              entry.trajectoryMetadata?.projectId ||
              entry.trajectoryMetadata?.project_id ||
              ''
          );
          const lsWorkspaces = Array.isArray(entry.workspaces) ? entry.workspaces : [];
          const lsTrajId = String(entry.trajectoryId || entry.trajectory_id || '');
          const lsTrajOk = !cleanExpectedTrajId || !lsTrajId || lsTrajId === cleanExpectedTrajId;
          if (!lsTrajOk) {
            lsMatch = false;
          } else if (isOutsideOfProject) {
            const pidOk = !lsProjectId || lsProjectId === OUTSIDE_OF_PROJECT_ID;
            const wsOk = lsWorkspaces.length === 0;
            lsMatch = pidOk && wsOk;
          } else if (lsProjectId) {
            lsMatch = lsProjectId === expectedProjectId;
          } else if (expectedWorkspaceUris.length > 0) {
            const lsUris = lsWorkspaces.map((w) =>
              String(w?.workspaceFolderAbsoluteUri || '').toLowerCase()
            );
            lsMatch =
              lsUris.length > 0 &&
              expectedWorkspaceUris.some((u) => lsUris.includes(u.toLowerCase()));
          } else {
            lsMatch = false;
          }
        } else if (mapObj && typeof lsApi.callConversationService === 'function') {
          let convRes = null;
          try {
            convRes = await lsApi.callConversationService(
              'GetConversation',
              { conversationId: cascadeId },
              4000
            );
          } catch (convErr) {
            const st = Number(convErr?.status) || 0;
            if (st === 404 || st === 501) {
              try {
                await lsApi.callConversationService('ListConversations', { pageSize: 1 }, 3000);
                convRes = await lsApi.callConversationService(
                  'GetConversation',
                  { conversationId: cascadeId },
                  4000
                );
              } catch {}
            }
          }
          const convObj = convRes?.conversation || convRes || null;
          const convMeta = convObj?.metadata || null;
          if (convMeta && typeof convMeta === 'object') {
            lsProjectId = String(convMeta.projectId || convMeta.project_id || '');
            const lsRootId = String(
              convMeta.rootConversationId || convMeta.root_conversation_id || ''
            );
            const lsRootOk = !cleanExpectedRootId || !lsRootId || lsRootId === cleanExpectedRootId;
            if (isOutsideOfProject) {
              lsMatch = (!lsProjectId || lsProjectId === OUTSIDE_OF_PROJECT_ID) && lsRootOk;
            } else {
              lsMatch = lsProjectId === expectedProjectId && lsRootOk;
            }
          } else {
            lsMatch = false;
          }
        } else {
          lsMatch = false;
        }
      } catch {
        lsMatch = false;
      }
    }

    lastSnapshot = {
      dbMatch,
      dbProjectId: dbMeta.projectId,
      dbRootConversationId: dbMeta.rootConversationId,
      summaryMatch,
      summaryProjectId,
      summaryTrajectoryId: parsedSummary?.trajectoryId || '',
      summaryRootConversationId: parsedSummary?.rootConversationId || '',
      lsMatch,
      lsProjectId,
      stepCount: dbInspect.stepCount,
      maxStepIdx: dbInspect.maxStepIdx,
      metadataBlobSha256: dbInspect?.metadataRows?.[0]?.blobSha256 || ''
    };

    if (dbMatch && summaryMatch && lsMatch) {
      return { ok: true, ...lastSnapshot };
    }
    if (Date.now() >= deadline) {
      return { ok: false, ...lastSnapshot };
    }
    await sleepMs(pollIntervalMs);
  }
}

const NativeHostRpcDriver = {
  id: 'L0_NATIVE_RPC',
  async probe(lsApi) {
    if (!lsApi || typeof lsApi.hasNativeRehomeRpc !== 'function') {
      return { available: false, reason: 'not_exposed_by_host' };
    }
    try {
      const supported = await lsApi.hasNativeRehomeRpc();
      return { available: Boolean(supported) };
    } catch {
      return { available: false };
    }
  }
};

const InPlaceSqliteProtoDriver = {
  id: 'L1_IN_PLACE_SQLITE_PROTO',

  async rollbackItems({ items, lsApi, agDir, faultHook, options = {} }) {
    const summariesDbPath = path.join(agDir, 'conversation_summaries.db');
    let dbRestoreFailed = false;
    let summarySyncFailed = false;
    const restoredIds = [];
    const errors = [];

    for (const item of items) {
      let safeDbPath = '';
      try {
        safeDbPath = resolveSafeConvDbPath(agDir, item?.cascadeId);
        if (item?.dbPath) {
          const declaredNorm = path.resolve(String(item.dbPath));
          const expectedNorm = path.resolve(safeDbPath);
          const samePath =
            process.platform === 'win32'
              ? declaredNorm.toLowerCase() === expectedNorm.toLowerCase()
              : declaredNorm === expectedNorm;
          if (!samePath) {
            throw makeDriverError(
              'ERR_REHOME_PATH_UNSAFE',
              `Refusing journal dbPath outside conversations root for ${item.cascadeId}`
            );
          }
        }
        await executeSqliteTask(
          {
            op: 'patch_metadata_rows',
            dbPath: safeDbPath,
            pkCol: item.pkCol,
            blobCol: item.blobCol,
            rows: (item.metadataRows || []).map((r) => ({ pk: r.pk, blobHex: r.preBlobHex })),
            checkpointMode: 'TRUNCATE'
          },
          options
        );
        restoredIds.push(item.cascadeId);
      } catch (dbErr) {
        dbRestoreFailed = true;
        errors.push({
          cascadeId: item?.cascadeId || '',
          phase: 'db_restore',
          error: dbErr?.message || String(dbErr)
        });
      }

      if (item?.preRawSummaryHex && safeDbPath) {
        try {
          if (typeof faultHook === 'function') {
            await faultHook('ROLLBACK_LS_DOWN', { cascadeId: item.cascadeId });
          }
          if (!lsApi || typeof lsApi.callBinary !== 'function') {
            throw makeDriverError(
              'ERR_REHOME_LS_UNAVAILABLE',
              'LS unavailable during rollback summary push'
            );
          }
          const origBuf = Buffer.from(item.preRawSummaryHex, 'hex');
          let currentSummaryLastModSec = 0n;
          try {
            const curRow = await executeSqliteTask(
              {
                op: 'read_summary_row',
                summariesDbPath,
                cascadeId: item.cascadeId
              },
              options
            );
            if (curRow?.found && curRow.row?.rawSummaryHex) {
              const curParsed = inspectRawSummaryBlob(Buffer.from(curRow.row.rawSummaryHex, 'hex'));
              if (curParsed?.lastModified?.seconds > 0n) {
                currentSummaryLastModSec = curParsed.lastModified.seconds;
              }
            }
          } catch {}
          const restoredSummary = bumpCascadeSummaryTimestampOnly(
            origBuf,
            Date.now() + 2000,
            currentSummaryLastModSec
          );
          const reqBuf = encodeJetboxWriteSummaryRequest(item.cascadeId, restoredSummary);
          await lsApi.callBinary('JetboxWriteSummary', reqBuf);
        } catch (rpcErr) {
          summarySyncFailed = true;
          errors.push({
            cascadeId: item.cascadeId,
            phase: 'summary_restore',
            error: rpcErr?.message || String(rpcErr)
          });
        }
      }
    }

    return {
      ok: errors.length === 0,
      dbRestoreFailed,
      summarySyncFailed,
      state: dbRestoreFailed
        ? 'NEEDS_MANUAL_RECONCILE'
        : summarySyncFailed
          ? 'ROLLBACK_PENDING_SUMMARY_SYNC'
          : 'ROLLED_BACK',
      restoredIds,
      errors,
      summariesDbPath
    };
  },

  async execute({
    txId,
    closureIds,
    targetProjectId,
    workspaceTargets,
    isOutsideOfProject,
    agDir,
    vaultTxDir,
    lsApi,
    writeJournal,
    faultHook,
    options = {}
  }) {
    const summariesDbPath = path.join(agDir, 'conversation_summaries.db');
    const preparedItems = [];

    for (const rawCid of closureIds) {
      const cid = assertSafeUuid(rawCid, 'closureId');
      const dbPath = resolveSafeConvDbPath(agDir, cid);
      if (!fs.existsSync(dbPath)) {
        throw makeDriverError('ERR_REHOME_STATE_DRIFT', `Conversation database missing: ${cid}`);
      }
      const inspected = await executeSqliteTask({ op: 'inspect_conv_db', dbPath }, options);
      const sumRow = await executeSqliteTask(
        { op: 'read_summary_row', summariesDbPath, cascadeId: cid },
        options
      );
      const backupFile = `${cid.toLowerCase()}.vacuum.sqlite`;
      const backupPath = assertPathWithinRootNoSymlinkSync(
        vaultTxDir,
        path.join(vaultTxDir, backupFile)
      );
      const vacRes = await executeSqliteTask({ op: 'vacuum_backup', dbPath, backupPath }, options);

      preparedItems.push({
        cascadeId: cid,
        dbPath,
        pkCol: inspected.pkCol,
        blobCol: inspected.blobCol,
        metadataRows: (inspected.metadataRows || []).map((r) => ({
          pk: r.pk,
          preBlobHex: r.blobHex
        })),
        preRawSummaryHex: sumRow?.found ? sumRow.row.rawSummaryHex : '',
        backupFile,
        backupSha256: vacRes.backupSha256,
        backupBytes: vacRes.backupBytes,
        postCommit: {
          maxStepIdx: inspected.maxStepIdx,
          stepCount: inspected.stepCount,
          metadataBlobSha256: inspected.metadataRows?.[0]?.blobSha256 || ''
        }
      });
    }

    if (typeof writeJournal === 'function') {
      writeJournal({ state: 'PREPARED', items: preparedItems });
    }

    const writtenItems = [];
    const patchedMetaByCid = new Map();
    try {
      if (typeof faultHook === 'function') {
        await faultHook('AFTER_BACKUP', { txId, preparedItems });
      }

      for (let idx = 0; idx < preparedItems.length; idx += 1) {
        const item = preparedItems[idx];
        const nextRows = item.metadataRows.map((row) => {
          const origBuf = Buffer.from(row.preBlobHex, 'hex');
          const patchedBuf = patchTrajectoryMetadataBlob(origBuf, {
            targetProjectId,
            workspaceTargets,
            isOutsideOfProject
          });
          return { pk: row.pk, blobHex: patchedBuf.toString('hex') };
        });

        await executeSqliteTask(
          {
            op: 'patch_metadata_rows',
            dbPath: item.dbPath,
            pkCol: item.pkCol,
            blobCol: item.blobCol,
            rows: nextRows,
            checkpointMode: 'PASSIVE'
          },
          options
        );
        if (nextRows[0]?.blobHex) {
          patchedMetaByCid.set(item.cascadeId, Buffer.from(nextRows[0].blobHex, 'hex'));
        }
        writtenItems.push(item);

        if (typeof faultHook === 'function') {
          await faultHook('MID_DB_WRITE', { txId, index: idx, cascadeId: item.cascadeId });
        }
      }

      if (typeof faultHook === 'function') {
        await faultHook('AFTER_DB_BEFORE_RPC', { txId, writtenItems });
      }

      for (const item of preparedItems) {
        await pushSummaryBinaryWithCas({
          lsApi,
          summariesDbPath,
          cascadeId: item.cascadeId,
          targetProjectId,
          workspaceTargets,
          isOutsideOfProject,
          metadataBlobBuf: patchedMetaByCid.get(item.cascadeId) || null,
          fallbackRawSummaryBuf: item.preRawSummaryHex
            ? Buffer.from(item.preRawSummaryHex, 'hex')
            : Buffer.alloc(0),
          options
        });
      }

      if (typeof faultHook === 'function') {
        await faultHook('AFTER_RPC_VERIFY_FAIL', { txId, preparedItems });
      }

      const verifyResults = [];
      for (const item of preparedItems) {
        const vr = await verifyRehomeWriteThrough({
          lsApi,
          agDir,
          cascadeId: item.cascadeId,
          targetProjectId,
          isOutsideOfProject,
          expectedWorkspaceUris: workspaceTargets.map((w) => w.workspaceFolderAbsoluteUri),
          options
        });
        verifyResults.push({ cascadeId: item.cascadeId, ...vr });
        if (!vr.ok) {
          throw makeDriverError(
            'ERR_REHOME_HOT_ROLLBACK',
            `Post-commit verification mismatch for ${item.cascadeId} (db=${vr.dbProjectId}, summary=${vr.summaryProjectId}, ls=${vr.lsProjectId})`,
            { verifyReport: verifyResults }
          );
        }
        item.postCommit = {
          maxStepIdx: vr.maxStepIdx,
          stepCount: vr.stepCount,
          metadataBlobSha256: vr.metadataBlobSha256
        };
      }

      if (typeof writeJournal === 'function') {
        writeJournal({ state: 'COMMITTED', items: preparedItems });
      }

      return {
        ok: true,
        state: 'COMMITTED',
        items: preparedItems,
        verifyReport: verifyResults
      };
    } catch (err) {
      const toRollback = writtenItems.length > 0 ? writtenItems : [];
      let rbRes = { state: 'ROLLED_BACK', summarySyncFailed: false, restoredIds: [], errors: [] };
      if (toRollback.length > 0) {
        rbRes = await InPlaceSqliteProtoDriver.rollbackItems({
          items: toRollback,
          lsApi,
          agDir,
          faultHook,
          options
        });
      }
      if (typeof writeJournal === 'function') {
        writeJournal({
          state: rbRes.state,
          items: preparedItems,
          error: err?.message || String(err)
        });
      }
      return {
        ok: false,
        code: err?.code || 'ERR_REHOME_HOT_ROLLBACK',
        error: err?.message || String(err),
        state: rbRes.state,
        items: preparedItems,
        rollback: rbRes,
        verifyReport: err?.verifyReport || null
      };
    }
  }
};

const ColdCloneRekeyDriver = {
  id: 'L2_COLD_CLONE_REKEY',

  async execute({
    rootCascadeId,
    closureIds = [],
    preallocatedSessionId = '',
    preallocatedTrajectoryId = '',
    preallocatedSubagentMap = null,
    targetProjectId,
    workspaceTargets,
    isOutsideOfProject,
    agDir,
    lsApi,
    faultHook,
    options = {}
  }) {
    const safeRootId = assertSafeUuid(rootCascadeId, 'rootCascadeId');
    const newSessionId = assertSafeUuid(
      preallocatedSessionId ||
        (typeof options.generateSessionId === 'function'
          ? options.generateSessionId()
          : crypto.randomUUID()),
      'newSessionId'
    );
    const newTrajectoryId = assertSafeUuid(
      preallocatedTrajectoryId ||
        (typeof options.generateTrajectoryId === 'function'
          ? options.generateTrajectoryId()
          : crypto.randomUUID()),
      'newTrajectoryId'
    );
    const srcDbPath = resolveSafeConvDbPath(agDir, safeRootId);
    const dstDbPath = resolveSafeConvDbPath(agDir, newSessionId);
    const summariesDbPath = path.join(agDir, 'conversation_summaries.db');

    if (!fs.existsSync(srcDbPath)) {
      throw makeDriverError(
        'ERR_REHOME_STATE_DRIFT',
        `Source conversation database missing: ${safeRootId}`
      );
    }

    const subagentIds = [];
    const seenSubs = new Set([safeRootId.toLowerCase()]);
    for (const rawId of Array.isArray(closureIds) ? closureIds : []) {
      const clean = String(rawId || '').trim();
      if (!UUID_RE.test(clean)) continue;
      const low = clean.toLowerCase();
      if (seenSubs.has(low)) continue;
      seenSubs.add(low);
      subagentIds.push(clean);
    }

    const idRemapLower = new Map([[safeRootId.toLowerCase(), newSessionId]]);
    const subCloneSpecs = [];
    for (const oldSubId of subagentIds) {
      const preset =
        preallocatedSubagentMap && typeof preallocatedSubagentMap === 'object'
          ? preallocatedSubagentMap[oldSubId] || preallocatedSubagentMap[oldSubId.toLowerCase()]
          : null;
      const newSubId = assertSafeUuid(
        preset?.newSessionId || crypto.randomUUID(),
        'newSubagentSessionId'
      );
      const newSubTrajId = assertSafeUuid(
        preset?.newTrajectoryId || crypto.randomUUID(),
        'newSubagentTrajectoryId'
      );
      idRemapLower.set(oldSubId.toLowerCase(), newSubId);
      subCloneSpecs.push({ oldSubId, newSubId, newSubTrajId });
    }

    const createdFiles = [];
    const createdDirs = [];
    const createdSummaryIds = [];
    const cleanupOnFailure = async () => {
      for (const p of [dstDbPath, `${dstDbPath}-wal`, `${dstDbPath}-shm`, ...createdFiles]) {
        try {
          const st = fs.lstatSync(p);
          if (st && !st.isSymbolicLink()) fs.unlinkSync(p);
        } catch {}
      }
      for (const dirP of createdDirs) {
        try {
          const st = fs.lstatSync(dirP);
          if (st && !st.isSymbolicLink() && st.isDirectory()) {
            fs.rmSync(dirP, { recursive: true, force: true });
          }
        } catch {}
      }
      if (lsApi && typeof lsApi.callBinary === 'function') {
        for (const sid of Array.from(new Set([newSessionId, ...createdSummaryIds]))) {
          try {
            await lsApi.callBinary('JetboxDeleteSummary', encodeJetboxDeleteSummaryRequest(sid));
          } catch {}
        }
      }
    };

    const cloneAuxAssetsForPair = (oldId, newId, remapMap) => {
      const annRoot = path.join(path.resolve(agDir), 'annotations');
      const srcAnnPath = path.join(annRoot, `${oldId}.pbtxt`);
      if (fs.existsSync(srcAnnPath)) {
        assertPathWithinRootNoSymlinkSync(agDir, annRoot);
        assertPathWithinRootNoSymlinkSync(annRoot, srcAnnPath);
        const dstAnnPath = assertPathWithinRootNoSymlinkSync(
          annRoot,
          path.join(annRoot, `${newId}.pbtxt`)
        );
        fs.mkdirSync(annRoot, { recursive: true });
        const rawAnn = fs.readFileSync(srcAnnPath, 'utf8');
        const outLines = [];
        for (const line of rawAnn.split(/\r?\n/)) {
          if (/^\s*archived\s*:/i.test(line)) continue;
          const sqMatch = /^(\s*side_question_cascade_ids\s*:\s*)"([^"]+)"(.*)$/i.exec(line);
          if (sqMatch) {
            const mapped = remapMap.get(
              String(sqMatch[2] || '')
                .trim()
                .toLowerCase()
            );
            if (mapped) outLines.push(`${sqMatch[1]}"${mapped}"${sqMatch[3]}`);
            continue;
          }
          outLines.push(line);
        }
        fs.writeFileSync(dstAnnPath, outLines.join('\n'), { encoding: 'utf8', flag: 'wx' });
        createdFiles.push(dstAnnPath);
      }

      const chapRoot = path.join(path.resolve(agDir), 'chapter_titles');
      const srcChapterPath = path.join(chapRoot, `${oldId}.pb`);
      if (fs.existsSync(srcChapterPath)) {
        assertPathWithinRootNoSymlinkSync(agDir, chapRoot);
        assertPathWithinRootNoSymlinkSync(chapRoot, srcChapterPath);
        const dstChapterPath = assertPathWithinRootNoSymlinkSync(
          chapRoot,
          path.join(chapRoot, `${newId}.pb`)
        );
        fs.mkdirSync(chapRoot, { recursive: true });
        fs.copyFileSync(srcChapterPath, dstChapterPath, fs.constants.COPYFILE_EXCL);
        createdFiles.push(dstChapterPath);
      }

      const brainRoot = path.join(path.resolve(agDir), 'brain');
      const srcBrainDir = path.join(brainRoot, oldId);
      if (fs.existsSync(srcBrainDir)) {
        assertPathWithinRootNoSymlinkSync(agDir, brainRoot);
        assertPathWithinRootNoSymlinkSync(brainRoot, srcBrainDir);
        const dstBrainDir = assertPathWithinRootNoSymlinkSync(
          brainRoot,
          path.join(brainRoot, newId)
        );
        createdDirs.push(dstBrainDir);
        copyDirectoryExclusiveNoSymlinkSync(srcBrainDir, dstBrainDir, fs);
      }
    };

    try {
      const inspected = await executeSqliteTask(
        { op: 'inspect_conv_db', dbPath: srcDbPath },
        options
      );
      const sumRow = await executeSqliteTask(
        { op: 'read_summary_row', summariesDbPath, cascadeId: safeRootId },
        options
      );
      const nextRows = (inspected.metadataRows || []).map((row) => ({
        pk: row.pk,
        blobHex: patchTrajectoryMetadataBlob(Buffer.from(row.blobHex, 'hex'), {
          targetProjectId,
          workspaceTargets,
          isOutsideOfProject,
          rootConversationId: newSessionId
        }).toString('hex')
      }));

      await executeSqliteTask(
        {
          op: 'cold_clone_rekey',
          srcDbPath,
          dstDbPath,
          oldCascadeId: safeRootId,
          newCascadeId: newSessionId,
          newTrajectoryId,
          rows: nextRows
        },
        options
      );

      cloneAuxAssetsForPair(safeRootId, newSessionId, idRemapLower);

      const clonedSubagentIds = [];
      for (const spec of subCloneSpecs) {
        const subSrcDb = resolveSafeConvDbPath(agDir, spec.oldSubId);
        if (!fs.existsSync(subSrcDb)) continue;
        const subDstDb = resolveSafeConvDbPath(agDir, spec.newSubId);
        createdFiles.push(subDstDb, `${subDstDb}-wal`, `${subDstDb}-shm`);
        const subInspected = await executeSqliteTask(
          { op: 'inspect_conv_db', dbPath: subSrcDb },
          options
        );
        const subSumRow = await executeSqliteTask(
          { op: 'read_summary_row', summariesDbPath, cascadeId: spec.oldSubId },
          options
        );
        const subNextRows = (subInspected.metadataRows || []).map((row) => {
          const origBuf = Buffer.from(row.blobHex, 'hex');
          const origMeta = inspectTrajectoryMetadataBlob(origBuf);
          const mappedParent = origMeta.parentConversationId
            ? idRemapLower.get(origMeta.parentConversationId.toLowerCase()) || newSessionId
            : newSessionId;
          return {
            pk: row.pk,
            blobHex: patchTrajectoryMetadataBlob(origBuf, {
              targetProjectId,
              workspaceTargets,
              isOutsideOfProject,
              parentConversationId: mappedParent,
              rootConversationId: newSessionId
            }).toString('hex')
          };
        });
        await executeSqliteTask(
          {
            op: 'cold_clone_rekey',
            srcDbPath: subSrcDb,
            dstDbPath: subDstDb,
            oldCascadeId: spec.oldSubId,
            newCascadeId: spec.newSubId,
            newTrajectoryId: spec.newSubTrajId,
            rows: subNextRows
          },
          options
        );
        cloneAuxAssetsForPair(spec.oldSubId, spec.newSubId, idRemapLower);
        const subBaseSumBuf =
          subSumRow?.found && subSumRow.row?.rawSummaryHex
            ? Buffer.from(subSumRow.row.rawSummaryHex, 'hex')
            : Buffer.alloc(0);
        await pushSummaryBinaryWithCas({
          lsApi,
          summariesDbPath,
          cascadeId: spec.newSubId,
          targetProjectId,
          workspaceTargets,
          isOutsideOfProject,
          rootConversationId: newSessionId,
          trajectoryId: spec.newSubTrajId,
          metadataBlobBuf: subNextRows[0] ? Buffer.from(subNextRows[0].blobHex, 'hex') : null,
          fallbackRawSummaryBuf: subBaseSumBuf,
          fallbackTitle: subSumRow?.row?.title || '',
          fallbackStepCount: subInspected.stepCount,
          options
        });
        createdSummaryIds.push(spec.newSubId);
        clonedSubagentIds.push({
          oldCascadeId: spec.oldSubId,
          newCascadeId: spec.newSubId,
          newTrajectoryId: spec.newSubTrajId
        });
      }

      if (typeof faultHook === 'function') {
        await faultHook('B2_AFTER_CLONE_BEFORE_SUMMARY', { newSessionId, clonedSubagentIds });
      }

      const baseSummaryBuf =
        sumRow?.found && sumRow.row?.rawSummaryHex
          ? Buffer.from(sumRow.row.rawSummaryHex, 'hex')
          : Buffer.alloc(0);

      await pushSummaryBinaryWithCas({
        lsApi,
        summariesDbPath,
        cascadeId: newSessionId,
        targetProjectId,
        workspaceTargets,
        isOutsideOfProject,
        rootConversationId: newSessionId,
        trajectoryId: newTrajectoryId,
        metadataBlobBuf: nextRows[0] ? Buffer.from(nextRows[0].blobHex, 'hex') : null,
        fallbackRawSummaryBuf: baseSummaryBuf,
        fallbackTitle: sumRow?.row?.title || '',
        fallbackStepCount: inspected.stepCount,
        options
      });
      createdSummaryIds.push(newSessionId);

      const verifyRes = await verifyRehomeWriteThrough({
        lsApi,
        agDir,
        cascadeId: newSessionId,
        targetProjectId,
        isOutsideOfProject,
        expectedWorkspaceUris: workspaceTargets.map((w) => w.workspaceFolderAbsoluteUri),
        expectedRootConversationId: newSessionId,
        expectedTrajectoryId: newTrajectoryId,
        options
      });

      if (!verifyRes.ok) {
        throw makeDriverError(
          'ERR_REHOME_HOT_ROLLBACK',
          `Cold-clone write-through verification failed for ${newSessionId}`,
          { verifyReport: [verifyRes] }
        );
      }

      return {
        ok: true,
        state: 'COMMITTED',
        newSessionId,
        newTrajectoryId,
        sourceSessionId: safeRootId,
        clonedSubagentIds,
        clonedBaseline: {
          stepCount: Number(inspected.stepCount || 0),
          maxStepIdx: Number(inspected.maxStepIdx ?? -1)
        },
        verifyReport: [{ cascadeId: newSessionId, ...verifyRes }]
      };
    } catch (err) {
      await cleanupOnFailure();
      return {
        ok: false,
        code: err?.code || 'ERR_REHOME_HOT_ROLLBACK',
        error: err?.message || String(err),
        state: 'ROLLED_BACK',
        verifyReport: err?.verifyReport || null
      };
    }
  }
};

const PureRpcCleanHandoffDriver = {
  id: 'L3_PURE_RPC_HANDOFF',

  async createNativeSession(
    lsApi,
    { targetProjectId, workspaceUris = [], isOutsideOfProject = false } = {}
  ) {
    if (!lsApi || typeof lsApi.call !== 'function') {
      throw makeDriverError('ERR_REHOME_LS_UNAVAILABLE', 'Local LS RPC client is unavailable');
    }
    const effectiveProjectId = isOutsideOfProject
      ? OUTSIDE_OF_PROJECT_ID
      : String(targetProjectId || '').trim();
    const reqBody = {
      source: 1,
      trajectoryType: 4,
      projectEnvConfig: { projectId: effectiveProjectId },
      ...(isOutsideOfProject ? {} : { workspaceUris })
    };
    const res = await lsApi.call('StartCascade', reqBody);
    const newSessionId = String(res?.cascadeId || res?.cascade_id || res?.id || '').trim();
    if (!newSessionId) {
      throw makeDriverError(
        'ERR_REHOME_START_CASCADE_FAILED',
        'StartCascade did not return a cascadeId'
      );
    }
    return { ok: true, newSessionId, raw: res };
  },

  async cleanupZeroTurnStub(lsApi, oldCascadeId, { archiveFallbackFn } = {}) {
    let deleted = false;
    try {
      if (lsApi && typeof lsApi.call === 'function') {
        await lsApi.call('DeleteCascadeTrajectory', { cascadeId: oldCascadeId });
      }
      if (lsApi && typeof lsApi.callBinary === 'function') {
        await lsApi.callBinary(
          'JetboxDeleteSummary',
          encodeJetboxDeleteSummaryRequest(oldCascadeId)
        );
      }
      deleted = true;
    } catch {
      deleted = false;
    }
    if (deleted) return { stubCleanup: 'deleted' };
    if (typeof archiveFallbackFn === 'function') {
      try {
        await archiveFallbackFn(oldCascadeId);
        return { stubCleanup: 'archived_fallback' };
      } catch {}
    }
    return { stubCleanup: 'retained' };
  }
};

module.exports = {
  HANDOFF_BRIEF_MAX_BYTES,
  KNOWN_CONV_DB_TABLES,
  assertSafeUuid,
  assertPathWithinRootNoSymlinkSync,
  resolveSafeConvDbPath,
  hasBuiltinNodeSqlite,
  runSqliteTaskSync,
  executeSqliteTask,
  runDifferentialLocusCanary,
  clearCanaryCacheForTest,
  buildSanitizedHandoffBrief,
  pushSummaryBinaryWithCas,
  verifyRehomeWriteThrough,
  NativeHostRpcDriver,
  InPlaceSqliteProtoDriver,
  ColdCloneRekeyDriver,
  PureRpcCleanHandoffDriver
};
