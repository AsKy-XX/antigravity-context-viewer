'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  OUTSIDE_OF_PROJECT_ID,
  normalizeWorkspaceUriPair,
  detectGitMetadataForDir,
  inspectTrajectoryMetadataBlob,
  inspectRawSummaryBlob,
  normalizePathSlashesForCompare
} = require('./proto-patch');
const {
  HANDOFF_BRIEF_MAX_BYTES,
  executeSqliteTask,
  runDifferentialLocusCanary,
  buildSanitizedHandoffBrief,
  pushSummaryBinaryWithCas,
  verifyRehomeWriteThrough,
  NativeHostRpcDriver,
  InPlaceSqliteProtoDriver,
  ColdCloneRekeyDriver,
  PureRpcCleanHandoffDriver
} = require('./rehome-drivers');
const { safeWriteJsonSync, withFileLockSync } = require('./meter-storage');

const REHOME_ERRORS = Object.freeze({
  ERR_DESKTOP_HUB_ONLY: 'ERR_DESKTOP_HUB_ONLY',
  ERR_HOST_SCHEMA_DRIFT: 'ERR_HOST_SCHEMA_DRIFT',
  ERR_SQLITE_BACKUP_UNAVAILABLE: 'ERR_SQLITE_BACKUP_UNAVAILABLE',
  ERR_REHOME_SAME_PROJECT: 'ERR_REHOME_SAME_PROJECT',
  ERR_REHOME_TARGET_NOT_FOUND: 'ERR_REHOME_TARGET_NOT_FOUND',
  ERR_REHOME_TARGET_NO_LOCAL_FOLDER: 'ERR_REHOME_TARGET_NO_LOCAL_FOLDER',
  ERR_REHOME_UNSUPPORTED_ENV: 'ERR_REHOME_UNSUPPORTED_ENV',
  ERR_REHOME_TRUST_ESCALATION: 'ERR_REHOME_TRUST_ESCALATION',
  ERR_REHOME_NOT_IDLE: 'ERR_REHOME_NOT_IDLE',
  ERR_REHOME_SUBAGENT_ROOT_REQUIRED: 'ERR_REHOME_SUBAGENT_ROOT_REQUIRED',
  ERR_REHOME_TOKEN_EXPIRED: 'ERR_REHOME_TOKEN_EXPIRED',
  ERR_REHOME_STATE_DRIFT: 'ERR_REHOME_STATE_DRIFT',
  ERR_REHOME_DISK_SPACE_LOW: 'ERR_REHOME_DISK_SPACE_LOW',
  ERR_REHOME_LOCK_BUSY: 'ERR_REHOME_LOCK_BUSY',
  ERR_REHOME_HOT_ROLLBACK: 'ERR_REHOME_HOT_ROLLBACK',
  ERR_REHOME_NEEDS_MANUAL_RECONCILE: 'ERR_REHOME_NEEDS_MANUAL_RECONCILE',
  ERR_REHOME_UNDO_NOT_LATEST: 'ERR_REHOME_UNDO_NOT_LATEST',
  ERR_REHOME_ALREADY_UNDONE: 'ERR_REHOME_ALREADY_UNDONE',
  ERR_REHOME_UNDO_UNSUPPORTED_LANE: 'ERR_REHOME_UNDO_UNSUPPORTED_LANE',
  ERR_REHOME_LEGACY_MIGRATE_DEPRECATED: 'ERR_REHOME_LEGACY_MIGRATE_DEPRECATED'
});

const TOKEN_TTL_MS = 60 * 1000;
const MAX_STORED_TOKENS = 64;
const DEFAULT_DISK_RESERVE_BYTES = 512 * 1024 * 1024;
const VAULT_MAX_BYTES = 500 * 1024 * 1024;
const VAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REHOME_QUARANTINE_FILENAME = 'rehome_quarantine_v1.json';
const LEGACY_PLUGIN_FAKE_BINDING_FILES = Object.freeze([
  'workspace.json',
  '.ag_workspace_binding.json'
]);
const DEFAULT_CLI_PROJECT_ID = 'default-cli-project';
const REMOTE_BACKEND_RE = /(?:remote|cloud|ssh|citc|rift)/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RELATIVE_CMD_PATH_RE = /(?:^|[\s"'`(=])(?:\.\.?[\\/])/;
const MAX_CLOSURE_PARENT_CACHE_ENTRIES = 4096;

const preflightTokenStore = new Map();
const convParentMetaCache = new Map();
let cachedLsBinaryFingerprint = null;

function makeRehomeFail(code, error, extra = {}) {
  return { ok: false, code, error, ...extra };
}

function sha256Text(text) {
  return crypto
    .createHash('sha256')
    .update(String(text || ''), 'utf8')
    .digest('hex');
}

function generateTxId() {
  return `rh_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function resolveRehomeDirs(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const agDir = options.agDir
    ? path.resolve(options.agDir)
    : process.env.AG_DIR
      ? path.resolve(process.env.AG_DIR)
      : path.join(homeDir, '.gemini', 'antigravity');
  const projectsConfigDir = options.projectsConfigDir
    ? path.resolve(options.projectsConfigDir)
    : path.join(homeDir, '.gemini', 'config', 'projects');

  let stateDir = options.stateDir ? path.resolve(options.stateDir) : '';
  if (!stateDir) {
    try {
      const batchMod = require('./meter-session-batch');
      stateDir = batchMod.resolveBatchStateDir(options);
    } catch {
      stateDir = path.join(homeDir, '.gemini', 'antigravity-context-viewer');
    }
  }
  const settingsDir = options.settingsDir ? path.resolve(options.settingsDir) : agDir;

  let autoGuardStateDir = options.autoGuardStateDir ? path.resolve(options.autoGuardStateDir) : '';
  if (!autoGuardStateDir) {
    try {
      const agMod = require('./meter-autoguard');
      autoGuardStateDir = agMod.resolveAutoGuardStateDir({ homeDir });
    } catch {
      autoGuardStateDir = stateDir;
    }
  }

  return {
    homeDir,
    agDir,
    projectsConfigDir,
    stateDir,
    settingsDir,
    autoGuardStateDir,
    vaultRoot: path.join(stateDir, 'rehome_vault')
  };
}

function readJsonFileSafe(filePath, fsImpl = fs) {
  try {
    if (!fsImpl.existsSync(filePath)) return null;
    const raw = fsImpl.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseProjectConfigRecord(rawObj, sourceHash, options = {}) {
  if (!rawObj || typeof rawObj !== 'object') return null;
  const id = String(rawObj.id || rawObj.projectId || '').trim();
  if (!id) return null;
  const name = String(rawObj.name || rawObj.displayName || id).trim();
  const backendType = String(rawObj.backendType || rawObj.backend_type || 'local').trim();
  const isRemote =
    REMOTE_BACKEND_RE.test(backendType) || rawObj.isRemote === true || rawObj.cloud === true;
  const resources = Array.isArray(rawObj?.projectResources?.resources)
    ? rawObj.projectResources.resources
    : Array.isArray(rawObj.resources)
      ? rawObj.resources
      : [];

  const workspaceTargets = [];
  const invalidResources = [];
  for (const res of resources) {
    const rawUri = String(res?.folderUri || res?.gitFolder?.folderUri || res?.uri || '').trim();
    if (!rawUri) continue;
    try {
      const pair = normalizeWorkspaceUriPair(rawUri, {
        platform: options.platform || process.platform,
        homeDir: options.homeDir,
        env: options.env,
        fs: options.fs,
        realpathSync: options.realpathSync,
        requireExisting: options.requireExistingWorkspaceDirs !== false
      });
      const gitMeta = detectGitMetadataForDir(pair.canonicalRealPath, {
        platform: options.platform || process.platform,
        fs: options.fs
      });
      workspaceTargets.push({
        ...pair,
        gitRootAbsoluteUri: gitMeta.gitRootAbsoluteUri,
        originUrl: gitMeta.originUrl,
        branch: gitMeta.branch
      });
    } catch (err) {
      invalidResources.push({
        rawUri,
        code: err?.code || 'INVALID_URI',
        message: err?.message || String(err)
      });
    }
  }

  return {
    id,
    name,
    backendType,
    isRemote,
    isCliProject: id === DEFAULT_CLI_PROJECT_ID,
    isOutsideOfProject: id === OUTSIDE_OF_PROJECT_ID,
    hasLocalFolders: workspaceTargets.length > 0,
    workspaceTargets,
    workspaceUris: workspaceTargets.map((w) => w.folderUriEncoded),
    invalidResources,
    permissionGrants: rawObj.permissionGrants !== undefined ? rawObj.permissionGrants : null,
    trustLevel: rawObj.trustLevel !== undefined ? rawObj.trustLevel : null,
    projectJsonHash: sourceHash || sha256Text(JSON.stringify(rawObj))
  };
}

async function listRegisteredProjects(lsApi, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  const projectsById = new Map();

  // Always include outside-of-project sentinel for US-05 reverse rehome.
  projectsById.set(OUTSIDE_OF_PROJECT_ID, {
    id: OUTSIDE_OF_PROJECT_ID,
    name: 'Outside of project',
    backendType: 'local',
    isRemote: false,
    isOutsideOfProject: true,
    hasLocalFolders: false,
    workspaceTargets: [],
    workspaceUris: [],
    invalidResources: [],
    permissionGrants: null,
    trustLevel: 'low',
    projectJsonHash: sha256Text(OUTSIDE_OF_PROJECT_ID)
  });

  // Read local ~/.gemini/config/projects/*.json first (contains permissionGrants & canonical config).
  const diskProjectsById = new Map();
  if (dirs.projectsConfigDir && fsImpl.existsSync(dirs.projectsConfigDir)) {
    let entries = [];
    try {
      entries = fsImpl.readdirSync(dirs.projectsConfigDir);
    } catch {
      entries = [];
    }
    for (const fileName of entries) {
      if (!fileName.endsWith('.json')) continue;
      const fullPath = path.join(dirs.projectsConfigDir, fileName);
      const rawText = (() => {
        try {
          return fsImpl.readFileSync(fullPath, 'utf8');
        } catch {
          return '';
        }
      })();
      if (!rawText) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
      } catch {
        continue;
      }
      const hash = sha256Text(rawText);
      const rec = parseProjectConfigRecord(parsed, hash, { ...options, homeDir: dirs.homeDir });
      if (rec) {
        diskProjectsById.set(rec.id, rec);
        projectsById.set(rec.id, rec);
      }
    }
  }

  // Cross-verify with official ListProjects + ReadProject RPCs when LS API is connected.
  if (lsApi && typeof lsApi.call === 'function') {
    try {
      const listRes = await lsApi.call('ListProjects', {});
      const ids = Array.isArray(listRes?.projectIds)
        ? listRes.projectIds
        : Array.isArray(listRes?.projects)
          ? listRes.projects.map((p) => p?.id).filter(Boolean)
          : [];
      for (const pid of ids) {
        const cleanPid = String(pid || '').trim();
        if (!cleanPid || cleanPid === OUTSIDE_OF_PROJECT_ID) continue;
        try {
          const readRes = await lsApi.call('ReadProject', { id: cleanPid });
          const projObj = readRes?.project || readRes;
          const diskRec = diskProjectsById.get(cleanPid);
          const mergedObj = {
            ...(projObj && typeof projObj === 'object' ? projObj : {}),
            ...(diskRec &&
            diskRec.permissionGrants !== null &&
            projObj?.permissionGrants === undefined
              ? { permissionGrants: diskRec.permissionGrants }
              : {}),
            ...(diskRec && diskRec.trustLevel !== null && projObj?.trustLevel === undefined
              ? { trustLevel: diskRec.trustLevel }
              : {})
          };
          const rec = parseProjectConfigRecord(
            mergedObj,
            diskRec?.projectJsonHash || sha256Text(JSON.stringify(mergedObj)),
            { ...options, homeDir: dirs.homeDir }
          );
          if (rec) projectsById.set(rec.id, rec);
        } catch {}
      }
    } catch {}
  }

  return Array.from(projectsById.values());
}

function computePermissionGrantTrustLevel(project) {
  if (!project || project.isOutsideOfProject || project.id === OUTSIDE_OF_PROJECT_ID) {
    return { level: 0, label: 'low_unscoped', unknownStructure: false };
  }
  const grants = project.permissionGrants;
  const explicitTrust = String(project.trustLevel || '')
    .trim()
    .toLowerCase();

  // Fail-Closed on unknown non-object/non-array permissionGrants payloads.
  if (grants !== null && grants !== undefined && typeof grants !== 'object') {
    return { level: 3, label: 'unknown_fail_closed_high', unknownStructure: true };
  }

  let level = 1; // standard local project (prompted execution)
  if (explicitTrust === 'untrusted' || explicitTrust === 'low') {
    level = 0;
  } else if (explicitTrust === 'high' || explicitTrust === 'auto' || explicitTrust === 'full') {
    level = 3;
  }

  const METADATA_ONLY_GRANT_KEYS = new Set([
    'v2Migrated',
    'v1Migrated',
    'version',
    'schemaVersion',
    'updatedAt',
    'lastUpdated'
  ]);
  const KNOWN_ELEVATED_GRANT_KEYS = new Set([
    'autoApprove',
    'autoExecute',
    'autoRun',
    'allowAllCommands',
    'allowWriteWithoutPrompt',
    'trustedCommands',
    'allowedTools',
    'shellAutoApprove',
    'fileWriteAutoApprove',
    'mode'
  ]);

  const inspectGrantObject = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object') return null;
    if (depth > 4) {
      return { level: 3, label: 'unknown_grant_fail_closed', unknownStructure: true };
    }
    if (Array.isArray(obj)) {
      if (obj.length > 0) {
        const hasHighRiskGrant = obj.some((g) => {
          const txt = typeof g === 'string' ? g : JSON.stringify(g || {});
          return /(?:auto|all|shell|command|execute|write|unrestricted|allow_all|bypass)/i.test(
            txt
          );
        });
        level = Math.max(level, hasHighRiskGrant ? 3 : 2);
      }
      return null;
    }

    for (const [k, v] of Object.entries(obj)) {
      if (METADATA_ONLY_GRANT_KEYS.has(k)) {
        // Real Antigravity 2.0 projects store {"v2Migrated": true}; metadata marker is not a permission grant.
        continue;
      }
      if (k === 'permissionGrants' && v && typeof v === 'object') {
        // Real Antigravity 2.0 nested container: {"permissionGrants": {}, "v2Migrated": true}.
        const nestedFail = inspectGrantObject(v, depth + 1);
        if (nestedFail) return nestedFail;
        continue;
      }
      if (!KNOWN_ELEVATED_GRANT_KEYS.has(k)) {
        // Unknown non-empty permission grant field: Fail-Closed assume elevated/auto-exec capability.
        const isEmptyObj =
          v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
        if (
          v !== false &&
          v !== null &&
          v !== '' &&
          !isEmptyObj &&
          !(Array.isArray(v) && v.length === 0)
        ) {
          return { level: 3, label: 'unknown_grant_fail_closed', unknownStructure: true };
        }
        continue;
      }
      if (v === true) {
        level = 3;
      } else if (typeof v === 'string' && /(?:auto|all|full|unrestricted|always)/i.test(v)) {
        level = 3;
      } else if (Array.isArray(v) && v.length > 0) {
        level = Math.max(level, 2);
      }
    }
    return null;
  };

  if (grants && typeof grants === 'object') {
    const failClosed = inspectGrantObject(grants, 0);
    if (failClosed) return failClosed;
  }

  return {
    level,
    label:
      level >= 3 ? 'high_auto_exec' : level === 2 ? 'elevated' : level === 1 ? 'standard' : 'low',
    unknownStructure: false
  };
}

// G-09: Trust Monotonicity hard gate (incorporates Stage 0 P14 finding that GetProjectTrustStatus
// returns isProjectTrusted=true even for outside-of-project, so permissionGrants is primary).
async function evaluateTrustMonotonicity(sourceProject, targetProject, lsApi) {
  const srcTrust = computePermissionGrantTrustLevel(sourceProject);
  const dstTrust = computePermissionGrantTrustLevel(targetProject);

  let hostTargetTrusted = null;
  if (
    lsApi &&
    typeof lsApi.call === 'function' &&
    targetProject &&
    !targetProject.isOutsideOfProject
  ) {
    try {
      const res = await lsApi.call('GetProjectTrustStatus', { projectId: targetProject.id });
      if (typeof res?.isProjectTrusted === 'boolean') {
        hostTargetTrusted = res.isProjectTrusted;
      }
    } catch {}
  }

  // Block low/standard source -> high/elevated auto-execution target in-place migration
  // to prevent prompt-injection privilege escalation (RCE in auto-approved repos).
  const escalates = dstTrust.level > srcTrust.level && dstTrust.level >= 2;
  return {
    allowedInPlace: !escalates,
    code: escalates ? REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION : 'OK',
    sourceLevel: srcTrust.level,
    sourceLabel: srcTrust.label,
    targetLevel: dstTrust.level,
    targetLabel: dstTrust.label,
    hostTargetTrusted,
    reason: escalates
      ? `Blocked low-to-high trust escalation (${srcTrust.label} -> ${dstTrust.label}); use sanitized Lane C1 handoff`
      : 'ok'
  };
}

function parseSideQuestionIdsFromPbtxt(pbtxtText) {
  const ids = [];
  const re = /side_question_cascade_ids\s*:\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(String(pbtxtText || ''))) !== null) {
    const cid = String(m[1] || '').trim();
    if (cid) ids.push(cid);
  }
  return ids;
}

// FR-2.1 & G-14: Three-source BFS transitive closure with cycle protection.
async function computeSessionClosure(rootCascadeId, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  const summariesDbPath = path.join(dirs.agDir, 'conversation_summaries.db');
  const convDir = path.join(dirs.agDir, 'conversations');
  const annDir = path.join(dirs.agDir, 'annotations');

  const childrenByParent = new Map();
  const parentByChild = new Map();
  const addEdge = (parentId, childId, source) => {
    const p = String(parentId || '').trim();
    const c = String(childId || '').trim();
    if (!p || !c || p.toLowerCase() === c.toLowerCase()) return;
    const pKey = p.toLowerCase();
    const cKey = c.toLowerCase();
    if (!childrenByParent.has(pKey)) childrenByParent.set(pKey, new Map());
    childrenByParent.get(pKey).set(cKey, { id: c, source });
    if (!parentByChild.has(cKey)) parentByChild.set(cKey, { id: p, source });
  };

  // Source 1: conversation_summaries.db (conversation_parents + parent_conversation_id + embedded raw_summary f17 f5/f6).
  const relRes = await executeSqliteTask(
    {
      op: 'list_summary_relations',
      summariesDbPath,
      includeRawSummary: false,
      extractEmbeddedParents: true
    },
    options
  );
  const summaryRowsByLower = new Map();
  for (const r of relRes?.rows || []) {
    if (r.conversationId) summaryRowsByLower.set(r.conversationId.toLowerCase(), r);
  }
  for (const e of relRes?.edges || []) {
    addEdge(e.parent, e.child, e.source);
  }

  const rootLower = String(rootCascadeId || '')
    .trim()
    .toLowerCase();

  // Source 3: conversations/*.db -> trajectory_metadata_blob (f5 parent, f6 root).
  // Use conversation_summaries.db as the fast primary index: skip already-indexed DBs that have
  // complete embedded raw_summary f17 metadata, and only inspect unindexed DBs, missing-f17 rows,
  // orphan subagent rows (nestingDepth > 0 without parent), and the target root DB itself.
  const scannedDbLowers = new Set();
  const scanDbParentBatch = async (candidateEntries) => {
    const uncachedItems = [];
    for (const entry of candidateEntries) {
      const cid = entry.cascadeId;
      const dbPath = entry.dbPath;
      const cidLower = cid.toLowerCase();
      if (scannedDbLowers.has(cidLower)) continue;
      scannedDbLowers.add(cidLower);
      let sig = '';
      try {
        const st = fsImpl.statSync(dbPath);
        sig = `${st.size}:${Math.trunc(st.mtimeMs)}`;
      } catch {
        continue;
      }
      const cacheKey = process.platform === 'win32' ? dbPath.toLowerCase() : dbPath;
      const cached = options.noClosureCache === true ? null : convParentMetaCache.get(cacheKey);
      if (cached && cached.sig === sig) {
        if (cached.parentConversationId) addEdge(cached.parentConversationId, cid, 'conv_db_f5');
        else if (
          cached.rootConversationId &&
          cached.rootConversationId.toLowerCase() !== cidLower
        ) {
          addEdge(cached.rootConversationId, cid, 'conv_db_f6');
        }
      } else {
        uncachedItems.push({ cascadeId: cid, dbPath, sig, cacheKey });
      }
    }

    if (uncachedItems.length > 0) {
      const batchRes = await executeSqliteTask(
        {
          op: 'scan_closure_db_parents',
          items: uncachedItems.map(({ cascadeId, dbPath, sig }) => ({ cascadeId, dbPath, sig }))
        },
        options
      );
      const byCid = new Map();
      for (const r of batchRes?.results || []) {
        if (r && r.cascadeId) byCid.set(r.cascadeId.toLowerCase(), r);
      }
      for (const item of uncachedItems) {
        const parsed = byCid.get(item.cascadeId.toLowerCase());
        if (!parsed) continue;
        if (convParentMetaCache.size >= MAX_CLOSURE_PARENT_CACHE_ENTRIES) {
          const oldest = convParentMetaCache.keys().next().value;
          if (oldest !== undefined) convParentMetaCache.delete(oldest);
        }
        convParentMetaCache.set(item.cacheKey, {
          sig: item.sig,
          parentConversationId: parsed.parentConversationId || '',
          rootConversationId: parsed.rootConversationId || '',
          nestingDepth: Number(parsed.nestingDepth || 0)
        });
        if (parsed.parentConversationId)
          addEdge(parsed.parentConversationId, item.cascadeId, 'conv_db_f5');
        else if (
          parsed.rootConversationId &&
          parsed.rootConversationId.toLowerCase() !== item.cascadeId.toLowerCase()
        ) {
          addEdge(parsed.rootConversationId, item.cascadeId, 'conv_db_f6');
        }
      }
    }
  };

  if (fsImpl.existsSync(convDir)) {
    let dbFiles = [];
    try {
      dbFiles = fsImpl.readdirSync(convDir).filter((f) => f.endsWith('.db'));
    } catch {
      dbFiles = [];
    }
    const hasSummaryIndex = summaryRowsByLower.size > 0;
    const candidates = [];
    for (const fileName of dbFiles) {
      const cid = fileName.slice(0, -3);
      const cidLower = cid.toLowerCase();
      const sumRow = hasSummaryIndex ? summaryRowsByLower.get(cidLower) : null;
      const needsDbScan =
        !hasSummaryIndex ||
        !sumRow ||
        sumRow.hasEmbeddedMeta !== true ||
        cidLower === rootLower ||
        (Number(sumRow.nestingDepth || 0) > 0 && !sumRow.parentConversationId);
      if (needsDbScan) {
        candidates.push({ cascadeId: cid, dbPath: path.join(convDir, fileName) });
      }
    }
    if (candidates.length > 0) {
      await scanDbParentBatch(candidates);
    }
  }

  const rootParentInfo = parentByChild.get(rootLower) || null;
  const rootSummary = summaryRowsByLower.get(rootLower) || null;
  let nestingDepth = Number(rootSummary?.nestingDepth || 0);
  const rootDbPath = path.join(convDir, `${rootCascadeId}.db`);
  if (fsImpl.existsSync(rootDbPath)) {
    try {
      const rootInfo = await executeSqliteTask(
        { op: 'inspect_conv_db', dbPath: rootDbPath },
        options
      );
      const parsed = inspectTrajectoryMetadataBlob(
        Buffer.from(rootInfo?.metadataRows?.[0]?.blobHex || '', 'hex')
      );
      if (parsed.nestingDepth > nestingDepth) nestingDepth = parsed.nestingDepth;
      if (!rootParentInfo && parsed.parentConversationId) {
        parentByChild.set(rootLower, { id: parsed.parentConversationId, source: 'conv_db_f5' });
      }
    } catch {}
  }

  const effectiveParent = parentByChild.get(rootLower) || null;
  const parentDbExists = Boolean(
    effectiveParent && fsImpl.existsSync(path.join(convDir, `${effectiveParent.id}.db`))
  );
  const isSubagentWithLiveParent = Boolean((nestingDepth > 0 || effectiveParent) && parentDbExists);

  // Cycle-safe BFS across all three sources (including Source 2: annotations/*.pbtxt side_question_cascade_ids).
  const visited = new Set([rootLower]);
  const queue = [rootCascadeId];
  const closureIds = [];
  const edges = [];

  while (queue.length > 0) {
    const curId = queue.shift();
    closureIds.push(curId);
    const curLower = curId.toLowerCase();

    // Source 2: annotations/<id>.pbtxt side_question_cascade_ids
    const pbtxtPath = path.join(annDir, `${curId}.pbtxt`);
    if (fsImpl.existsSync(pbtxtPath)) {
      try {
        const pbtxt = fsImpl.readFileSync(pbtxtPath, 'utf8');
        const extraToScan = [];
        for (const sqId of parseSideQuestionIdsFromPbtxt(pbtxt)) {
          addEdge(curId, sqId, 'annotations_side_question');
          const sqLower = sqId.toLowerCase();
          if (!scannedDbLowers.has(sqLower)) {
            const sqDb = path.join(convDir, `${sqId}.db`);
            if (fsImpl.existsSync(sqDb)) {
              extraToScan.push({ cascadeId: sqId, dbPath: sqDb });
            }
          }
        }
        if (extraToScan.length > 0) {
          await scanDbParentBatch(extraToScan);
        }
      } catch {}
    }

    const kids = childrenByParent.get(curLower);
    if (!kids) continue;
    for (const [kidLower, kidInfo] of kids.entries()) {
      edges.push({ parent: curId, child: kidInfo.id, source: kidInfo.source });
      if (visited.has(kidLower)) continue;
      visited.add(kidLower);
      queue.push(kidInfo.id);
    }
  }

  return {
    rootCascadeId,
    closureIds,
    edges,
    nestingDepth,
    parentId: effectiveParent ? effectiveParent.id : '',
    parentDbExists,
    isSubagentWithLiveParent,
    summaryRowsByLower
  };
}

// Probe whether a presence/<cid>.lock file is genuinely held by a live process rather than
// a stale 0-byte historical lock stub left behind on disk by Antigravity.
function probePresenceLockState(lockPath, options = {}) {
  const fsImpl = options.fs || fs;
  if (!lockPath || !fsImpl.existsSync(lockPath)) {
    return { exists: false, active: false, reason: 'missing' };
  }
  if (typeof options.isPresenceLockActive === 'function') {
    const active = Boolean(options.isPresenceLockActive(lockPath));
    return { exists: true, active, reason: active ? 'custom_hook_active' : 'custom_hook_idle' };
  }
  let size = 0;
  try {
    const st = fsImpl.statSync(lockPath);
    size = Number(st?.size || 0);
  } catch {
    return { exists: true, active: false, reason: 'stat_failed' };
  }
  if (size > 0) {
    return { exists: true, active: true, reason: 'non_empty_lock_file' };
  }
  const platform = options.platform || process.platform;
  if (
    platform === 'win32' &&
    typeof fsImpl.openSync === 'function' &&
    typeof fsImpl.readSync === 'function'
  ) {
    let fd = null;
    try {
      fd = fsImpl.openSync(lockPath, 'r');
      const probeBuf = Buffer.alloc(1);
      fsImpl.readSync(fd, probeBuf, 0, 1, 0);
      return { exists: true, active: false, reason: 'stale_zero_byte_unlocked' };
    } catch (err) {
      const code = String(err?.code || '').toUpperCase();
      if (code === 'EBUSY' || code === 'EACCES' || code === 'EPERM' || code === 'ELOCKED') {
        return { exists: true, active: true, reason: `os_lock_${code.toLowerCase()}` };
      }
      return {
        exists: true,
        active: false,
        reason: `probe_err_${code.toLowerCase() || 'unknown'}`
      };
    } finally {
      if (fd !== null) {
        try {
          fsImpl.closeSync(fd);
        } catch {}
      }
    }
  }
  return { exists: true, active: false, reason: 'stale_zero_byte_posix' };
}

// Stage 0 P8 rule: NEVER call GetCascadeTrajectory during preflight (it warms cold sessions).
async function probeSessionWarmthAndIdle(closureIds, lsApi, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  let allTrajectories = null;
  if (lsApi && typeof lsApi.call === 'function') {
    try {
      allTrajectories = await lsApi.call('GetAllCascadeTrajectories', {});
    } catch {}
  }
  const summaries = allTrajectories?.trajectorySummaries || {};

  let allIdle = true;
  const nonIdleIds = [];
  let warmthHint = 'cold';
  const warmthSignals = [];
  if (options.isActiveInRenderer === true && closureIds.length > 0) {
    warmthHint = 'warm';
    warmthSignals.push({ cascadeId: closureIds[0], signal: 'renderer_active_session' });
  }

  for (const cid of closureIds) {
    const entry = summaries[cid] || summaries[cid.toLowerCase()] || null;
    const status = String(entry?.status || '').toUpperCase();
    const running =
      status.includes('RUNNING') ||
      status.includes('EXECUTING') ||
      status.includes('STREAMING') ||
      status.includes('ACTIVE');
    const hasActiveChildren =
      entry?.hasActiveChildren === true || entry?.has_active_children === true;
    if (running || hasActiveChildren) {
      allIdle = false;
      nonIdleIds.push(cid);
    }

    const presenceLockPath = path.join(dirs.agDir, 'presence', `${cid}.lock`);
    const lockState = probePresenceLockState(presenceLockPath, { ...options, fs: fsImpl });
    if (lockState.active) {
      warmthHint = 'warm';
      warmthSignals.push({ cascadeId: cid, signal: 'presence_lock', reason: lockState.reason });
    }
    const walPath = path.join(dirs.agDir, 'conversations', `${cid}.db-wal`);
    try {
      if (fsImpl.existsSync(walPath)) {
        const wst = fsImpl.statSync(walPath);
        if (wst && wst.size > 0) {
          warmthHint = 'warm';
          warmthSignals.push({ cascadeId: cid, signal: 'non_empty_wal', walBytes: wst.size });
        }
      }
    } catch {}
    if (entry && (entry.inMemory === true || entry.isLoaded === true || entry.warm === true)) {
      warmthHint = 'warm';
      warmthSignals.push({ cascadeId: cid, signal: 'ls_summary_warm_flag' });
    }
  }

  return {
    allIdle,
    nonIdleIds,
    warmthHint,
    warmthSignals,
    lsSummaries: summaries
  };
}

async function computeFingerprintSnapshot(closureIds, dirs, targetProject, options = {}) {
  const fsImpl = options.fs || fs;
  const convDir = path.join(dirs.agDir, 'conversations');
  const summariesDbPath = path.join(dirs.agDir, 'conversation_summaries.db');
  const perSession = {};

  for (const cid of closureIds) {
    const dbPath = path.join(convDir, `${cid}.db`);
    let dbSize = 0;
    let dbMtimeMs = 0;
    let maxStepIdx = -1;
    let stepCount = 0;
    let metadataBlobSha256 = '';
    if (fsImpl.existsSync(dbPath)) {
      const st = fsImpl.statSync(dbPath);
      dbSize = Number(st.size || 0);
      dbMtimeMs = Math.trunc(Number(st.mtimeMs || 0));
      const info = await executeSqliteTask({ op: 'inspect_conv_db', dbPath }, options);
      maxStepIdx = Number(info?.maxStepIdx ?? -1);
      stepCount = Number(info?.stepCount || 0);
      metadataBlobSha256 = info?.metadataRows?.[0]?.blobSha256 || '';
    }
    const sumRes = await executeSqliteTask(
      { op: 'read_summary_row', summariesDbPath, cascadeId: cid },
      options
    );
    const summaryHash = sha256Text(sumRes?.found ? sumRes.row.rawSummaryHex : '');
    perSession[cid.toLowerCase()] = {
      dbSize,
      dbMtimeMs,
      maxStepIdx,
      stepCount,
      metadataBlobSha256,
      summaryHash
    };
  }

  return {
    perSession,
    targetProjectJsonHash: targetProject?.projectJsonHash || ''
  };
}

function fingerprintsMatch(expectedFp, currentFp) {
  if (!expectedFp || !currentFp) return false;
  if (expectedFp.targetProjectJsonHash !== currentFp.targetProjectJsonHash) return false;
  const keys = Object.keys(expectedFp.perSession || {});
  if (keys.length !== Object.keys(currentFp.perSession || {}).length) return false;
  for (const k of keys) {
    const a = expectedFp.perSession[k];
    const b = currentFp.perSession[k];
    if (!a || !b) return false;
    if (
      a.dbSize !== b.dbSize ||
      a.dbMtimeMs !== b.dbMtimeMs ||
      a.maxStepIdx !== b.maxStepIdx ||
      a.summaryHash !== b.summaryHash ||
      a.metadataBlobSha256 !== b.metadataBlobSha256
    ) {
      return false;
    }
  }
  return true;
}

function pruneExpiredPreflightTokens(nowMs = Date.now()) {
  for (const [tok, rec] of preflightTokenStore.entries()) {
    if (!rec || rec.expiresAt <= nowMs) preflightTokenStore.delete(tok);
  }
  while (preflightTokenStore.size > MAX_STORED_TOKENS) {
    const oldest = preflightTokenStore.keys().next().value;
    if (oldest === undefined) break;
    preflightTokenStore.delete(oldest);
  }
}

function readQuarantineFileSync(autoGuardStateDir, fsImpl = fs) {
  const filePath = path.join(autoGuardStateDir, REHOME_QUARANTINE_FILENAME);
  const parsed = readJsonFileSafe(filePath, fsImpl);
  if (parsed && parsed.version === 1 && parsed.entries && typeof parsed.entries === 'object') {
    return { filePath, doc: parsed };
  }
  return { filePath, doc: { version: 1, entries: {} } };
}

function writeQuarantineEntriesSync(autoGuardStateDir, mutateFn, fsImpl = fs) {
  const filePath = path.join(autoGuardStateDir, REHOME_QUARANTINE_FILENAME);
  fsImpl.mkdirSync(autoGuardStateDir, { recursive: true });
  return withFileLockSync(filePath, () => {
    const { doc } = readQuarantineFileSync(autoGuardStateDir, fsImpl);
    mutateFn(doc);
    const res = safeWriteJsonSync(filePath, doc, {
      fs: fsImpl,
      validate: (obj) =>
        Boolean(obj && obj.version === 1 && obj.entries && typeof obj.entries === 'object')
    });
    if (!res.ok) {
      throw new Error(`Failed writing rehome quarantine file: ${res.error}`);
    }
    return doc;
  });
}

function shouldQuarantineDraftText(draftText, lane, sourceWorkspaceRoots = []) {
  const text = String(draftText || '').trim();
  if (!text) return false;
  const roots = Array.isArray(sourceWorkspaceRoots) ? sourceWorkspaceRoots.filter(Boolean) : [];
  // Lane B and C1 always quarantine active old-project drafts to read-only strip.
  // Lane B2 also quarantines any draft coming from a real workspace project or containing relative paths,
  // while allowing plain-text drafts from outside-of-project (no source workspace roots) to move to C_new.
  if (lane === 'B' || lane === 'C1') return true;
  if (lane === 'B2' && roots.length > 0) return true;
  if (lane !== 'A' && lane !== 'B2') return true;
  if (RELATIVE_CMD_PATH_RE.test(text)) return true;
  const lower = text.toLowerCase().replace(/\\/g, '/');
  for (const root of roots) {
    const norm = normalizePathSlashesForCompare(root, process.platform);
    if (norm && norm.length >= 4 && lower.includes(norm)) return true;
  }
  return false;
}

function extractNativeConversationAnnotations(data) {
  if (!data || typeof data !== 'object') return null;
  const cand =
    (data.conversation && typeof data.conversation === 'object' && data.conversation.annotations) ||
    data.annotations ||
    null;
  if (!cand || typeof cand !== 'object' || Array.isArray(cand)) return null;
  return { ...cand };
}

// Best-effort sync of native Antigravity ConversationService annotations.archived so archived sources
// do not appear as unarchived duplicates in the native sidebar, while keeping source .db files 100% intact.
async function syncNativeConversationArchiveState(
  lsApi,
  sessionIds = [],
  archived = true,
  { prevAnnotationsById = {} } = {}
) {
  const syncedIds = [];
  const failedIds = [];
  const capturedPrev = {};
  if (!lsApi || typeof lsApi.callConversationService !== 'function') {
    return { syncedIds, failedIds, prevAnnotationsById: capturedPrev };
  }
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(sessionIds) ? sessionIds : [sessionIds])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  if (cleanIds.length === 0) {
    return { syncedIds, failedIds, prevAnnotationsById: capturedPrev };
  }

  let negotiated = false;
  const ensureConversationServicePrefix = async () => {
    if (negotiated) return;
    negotiated = true;
    try {
      await lsApi.callConversationService('ListConversations', { pageSize: 1 }, 4000);
    } catch {}
  };

  for (const cid of cleanIds) {
    try {
      let existingAnnotations = null;
      try {
        const getRes = await lsApi.callConversationService(
          'GetConversation',
          { conversationId: cid },
          4000
        );
        existingAnnotations = extractNativeConversationAnnotations(getRes);
      } catch (getErr) {
        const status = Number(getErr?.status) || 0;
        if ((status === 404 || status === 501) && !negotiated) {
          await ensureConversationServicePrefix();
          try {
            const retryGet = await lsApi.callConversationService(
              'GetConversation',
              { conversationId: cid },
              4000
            );
            existingAnnotations = extractNativeConversationAnnotations(retryGet);
          } catch {}
        }
      }

      const prevRec = prevAnnotationsById[cid] || prevAnnotationsById[cid.toLowerCase()] || null;
      const targetArchived = archived
        ? true
        : prevRec && typeof prevRec.archived === 'boolean'
          ? prevRec.archived
          : false;
      capturedPrev[cid] = { archived: Boolean(existingAnnotations?.archived) };

      const mergedAnnotations = existingAnnotations
        ? { ...existingAnnotations, archived: targetArchived }
        : { archived: targetArchived };

      try {
        await lsApi.callConversationService(
          'UpdateConversation',
          {
            conversationId: cid,
            annotations: mergedAnnotations
          },
          5000
        );
      } catch (updErr) {
        const status = Number(updErr?.status) || 0;
        if ((status === 404 || status === 501) && !negotiated) {
          await ensureConversationServicePrefix();
          await lsApi.callConversationService(
            'UpdateConversation',
            {
              conversationId: cid,
              annotations: mergedAnnotations
            },
            5000
          );
        } else {
          throw updErr;
        }
      }
      syncedIds.push(cid);
    } catch {
      failedIds.push(cid);
    }
  }

  return { syncedIds, failedIds, prevAnnotationsById: capturedPrev };
}

function backupAndCleanLegacyPluginFakeBindings(closureIds, dirs, vaultTxDir, fsImpl = fs) {
  const cleaned = [];
  for (const cid of closureIds) {
    const brainDir = path.join(dirs.agDir, 'brain', cid);
    if (!fsImpl.existsSync(brainDir)) continue;
    for (const fileName of LEGACY_PLUGIN_FAKE_BINDING_FILES) {
      const fullPath = path.join(brainDir, fileName);
      if (!fsImpl.existsSync(fullPath)) continue;
      const parsed = readJsonFileSafe(fullPath, fsImpl);
      // Strictly verify legacy plugin marker keys so host/user metadata files are never removed.
      const isLegacyPluginFake = Boolean(
        parsed &&
          typeof parsed === 'object' &&
          typeof parsed.migratedAt === 'string' &&
          Object.hasOwn(parsed, 'previousProjectUri')
      );
      if (!isLegacyPluginFake) continue;
      try {
        const backupDest = path.join(
          vaultTxDir,
          'legacy_bindings',
          `${cid.toLowerCase()}_${fileName}`
        );
        fsImpl.mkdirSync(path.dirname(backupDest), { recursive: true });
        fsImpl.copyFileSync(fullPath, backupDest);
        fsImpl.unlinkSync(fullPath);
        cleaned.push({ cascadeId: cid, fileName, backupPath: backupDest });
      } catch {}
    }
  }
  return cleaned;
}

function checkDiskSpaceForRehome(vaultRoot, estimatedBackupBytes, options = {}) {
  const minReserve = Number.isFinite(Number(options.minFreeDiskBytes))
    ? Number(options.minFreeDiskBytes)
    : DEFAULT_DISK_RESERVE_BYTES;
  const requiredBytes = Math.max(0, Number(estimatedBackupBytes) || 0) * 3 + minReserve;
  const statfsFn = typeof options.statfsSync === 'function' ? options.statfsSync : fs.statfsSync;
  if (typeof statfsFn !== 'function') {
    return { ok: true, freeBytes: null, requiredBytes };
  }
  try {
    let probePath = vaultRoot;
    while (probePath && !fs.existsSync(probePath)) {
      const parent = path.dirname(probePath);
      if (!parent || parent === probePath) break;
      probePath = parent;
    }
    const stat = statfsFn(probePath);
    const freeBytes = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(freeBytes) && freeBytes < requiredBytes) {
      return { ok: false, freeBytes, requiredBytes };
    }
    return { ok: true, freeBytes, requiredBytes };
  } catch {
    return { ok: true, freeBytes: null, requiredBytes };
  }
}

function readJournalFile(vaultRoot, txId, fsImpl = fs) {
  const filePath = path.join(vaultRoot, txId, 'journal.json');
  return readJsonFileSafe(filePath, fsImpl);
}

function listAllJournals(vaultRoot, fsImpl = fs) {
  if (!fsImpl.existsSync(vaultRoot)) return [];
  let dirs = [];
  try {
    dirs = fsImpl.readdirSync(vaultRoot);
  } catch {
    return [];
  }
  const journals = [];
  for (const name of dirs) {
    const j = readJournalFile(vaultRoot, name, fsImpl);
    if (j && j.txId) journals.push(j);
  }
  journals.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
  return journals;
}

function writeJournalFileSync(vaultTxDir, journalDoc, fsImpl = fs) {
  fsImpl.mkdirSync(vaultTxDir, { recursive: true });
  const journalPath = path.join(vaultTxDir, 'journal.json');
  const nextDoc = {
    version: 1,
    ...journalDoc,
    updatedAt: new Date().toISOString()
  };
  safeWriteJsonSync(journalPath, nextDoc, { fs: fsImpl });
  return nextDoc;
}

function pruneRehomeVaultLru(vaultRoot, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  const maxBytes = Number.isFinite(Number(options.vaultMaxBytes))
    ? Number(options.vaultMaxBytes)
    : VAULT_MAX_BYTES;
  const maxAgeMs = Number.isFinite(Number(options.vaultMaxAgeMs))
    ? Number(options.vaultMaxAgeMs)
    : VAULT_MAX_AGE_MS;
  const nowMs = Date.now();
  if (!fsImpl.existsSync(vaultRoot)) return { prunedSnapshots: 0, prunedDirs: 0 };

  const journals = listAllJournals(vaultRoot, fsImpl);
  let prunedSnapshots = 0;
  let prunedDirs = 0;

  // Step 1: Drop stale full-DB .vacuum.sqlite snapshots for sessions that already diverged
  // (lightweight journal preBlobHex row bytes remain intact).
  for (const j of journals) {
    const txDir = path.join(vaultRoot, j.txId);
    for (const item of j.items || []) {
      if (!item.backupFile) continue;
      const snapPath = path.join(txDir, item.backupFile);
      if (!fsImpl.existsSync(snapPath)) continue;
      const ageMs = nowMs - (Date.parse(j.createdAt || '') || nowMs);
      if (ageMs > maxAgeMs) {
        try {
          fsImpl.unlinkSync(snapPath);
          prunedSnapshots += 1;
        } catch {}
      }
    }
  }

  // Step 2: Enforce total vault byte cap by evicting oldest snapshots first.
  const entriesWithSize = [];
  let totalBytes = 0;
  for (const j of journals) {
    const txDir = path.join(vaultRoot, j.txId);
    let txBytes = 0;
    try {
      for (const f of fsImpl.readdirSync(txDir)) {
        const fp = path.join(txDir, f);
        try {
          const st = fsImpl.statSync(fp);
          if (st.isFile()) txBytes += st.size;
        } catch {}
      }
    } catch {}
    totalBytes += txBytes;
    entriesWithSize.push({ journal: j, txDir, txBytes, ts: Date.parse(j.createdAt || '') || 0 });
  }

  if (totalBytes > maxBytes) {
    entriesWithSize.sort((a, b) => a.ts - b.ts);
    for (const e of entriesWithSize) {
      if (totalBytes <= maxBytes) break;
      for (const item of e.journal.items || []) {
        if (!item.backupFile) continue;
        const snapPath = path.join(e.txDir, item.backupFile);
        if (!fsImpl.existsSync(snapPath)) continue;
        try {
          const sz = fsImpl.statSync(snapPath).size;
          fsImpl.unlinkSync(snapPath);
          totalBytes = Math.max(0, totalBytes - sz);
          prunedSnapshots += 1;
        } catch {}
      }
      if (e.journal.state === 'ROLLED_BACK' && totalBytes > maxBytes) {
        try {
          fsImpl.rmSync(e.txDir, { recursive: true, force: true });
          totalBytes = Math.max(0, totalBytes - e.txBytes);
          prunedDirs += 1;
        } catch {}
      }
    }
  }

  return { prunedSnapshots, prunedDirs };
}

// Startup/status crash reconciliation for incomplete PREPARED or ROLLBACK_PENDING_SUMMARY_SYNC journals.
async function reconcilePendingRehomeJournals({ lsApi, dirs, canaryVerdict, options = {} }) {
  const fsImpl = options.fs || fs;
  const journals = listAllJournals(dirs.vaultRoot, fsImpl);
  const reconciled = [];

  for (const j of journals) {
    const vaultTxDir = path.join(dirs.vaultRoot, j.txId);
    if (j.state === 'ROLLBACK_PENDING_SUMMARY_SYNC') {
      if (lsApi && typeof lsApi.callBinary === 'function') {
        const rbRes = await InPlaceSqliteProtoDriver.rollbackItems({
          items: j.items || [],
          lsApi,
          agDir: dirs.agDir,
          options
        });
        const nextState = rbRes.summarySyncFailed ? 'ROLLBACK_PENDING_SUMMARY_SYNC' : 'ROLLED_BACK';
        writeJournalFileSync(vaultTxDir, { ...j, state: nextState }, fsImpl);
        reconciled.push({ txId: j.txId, prevState: j.state, nextState });
      }
      continue;
    }

    if (j.state === 'PREPARED') {
      // Never blindly overwrite if steps increased or schema canary drifted.
      let mustManualReconcile = Boolean(canaryVerdict && canaryVerdict.ok === false);
      if (!mustManualReconcile) {
        for (const item of j.items || []) {
          if (!item.dbPath || !fsImpl.existsSync(item.dbPath)) {
            mustManualReconcile = true;
            break;
          }
          try {
            const cur = await executeSqliteTask(
              { op: 'inspect_conv_db', dbPath: item.dbPath },
              options
            );
            const preMax = Number(item.postCommit?.maxStepIdx ?? -1);
            const preCnt = Number(item.postCommit?.stepCount ?? 0);
            if (cur.maxStepIdx > preMax || cur.stepCount > preCnt) {
              mustManualReconcile = true;
              break;
            }
          } catch {
            mustManualReconcile = true;
            break;
          }
        }
      }

      if (mustManualReconcile) {
        writeJournalFileSync(
          vaultTxDir,
          {
            ...j,
            state: 'NEEDS_MANUAL_RECONCILE',
            reconcileReason:
              canaryVerdict && !canaryVerdict.ok
                ? 'canary_schema_drift'
                : 'post_crash_steps_diverged'
          },
          fsImpl
        );
        reconciled.push({
          txId: j.txId,
          prevState: 'PREPARED',
          nextState: 'NEEDS_MANUAL_RECONCILE'
        });
      } else {
        const rbRes = await InPlaceSqliteProtoDriver.rollbackItems({
          items: j.items || [],
          lsApi,
          agDir: dirs.agDir,
          options
        });
        writeJournalFileSync(vaultTxDir, { ...j, state: rbRes.state }, fsImpl);
        reconciled.push({ txId: j.txId, prevState: 'PREPARED', nextState: rbRes.state });
      }
    }
  }
  return reconciled;
}

// Replicate or move plugin-owned metadata (bookmarks, tags, status) on new-session lanes (A2/B2/C1).
function transferPluginSessionMetadata({
  sourceId,
  targetId,
  mode = 'copy',
  inheritTags = true,
  inheritBookmarks = true,
  inheritStatus = true,
  dirs,
  options = {}
}) {
  const summary = { tagsTransferred: 0, bookmarksTransferred: 0, statusTransferred: false };

  if (inheritTags) {
    try {
      const searchMod = require('./meter-session-search-index');
      const tagStore = searchMod.createTagStore({ stateDir: dirs.stateDir, fs: options.fs || fs });
      const srcTags = tagStore.listTags(sourceId);
      if (Array.isArray(srcTags) && srcTags.length > 0) {
        tagStore.setTags(targetId, srcTags);
        if (mode === 'move') tagStore.deleteSession(sourceId);
        summary.tagsTransferred = srcTags.length;
      }
    } catch {}
  }

  if (inheritBookmarks) {
    try {
      const bmMod = require('./meter-session-bookmarks');
      const bmOpts = { stateDir: dirs.stateDir, homeDir: dirs.homeDir, fs: options.fs || fs };
      const readRes = bmMod.readSessionBookmarksStoreSync(bmOpts);
      const list = Array.isArray(readRes?.store?.bookmarks) ? readRes.store.bookmarks : [];
      const srcLow = sourceId.toLowerCase();
      const matching = list.filter((b) => String(b?.cascadeId || '').toLowerCase() === srcLow);
      if (matching.length > 0) {
        const nextList =
          mode === 'move'
            ? list.filter((b) => String(b?.cascadeId || '').toLowerCase() !== srcLow)
            : [...list];
        for (const bm of matching) {
          const clonedId =
            typeof bmMod.makeBookmarkId === 'function'
              ? bmMod.makeBookmarkId(targetId, bm.turnIndex, bm.stepIndex)
              : `${targetId}:${bm.turnIndex ?? 0}:${bm.stepIndex ?? 0}`;
          nextList.push({
            ...bm,
            id: clonedId,
            cascadeId: targetId,
            updatedAt: new Date().toISOString()
          });
        }
        bmMod.writeSessionBookmarksStoreSync(
          { ...readRes.store, bookmarks: nextList },
          { ...bmOpts, prevRead: readRes }
        );
        summary.bookmarksTransferred = matching.length;
      }
    } catch {}
  }

  if (inheritStatus) {
    try {
      const collectorMod = require('./meter-collector');
      const loaded = collectorMod.loadSessionStatusStore(dirs.settingsDir);
      const map = loaded?.map && typeof loaded.map === 'object' ? loaded.map : {};
      const srcKey = Object.keys(map).find((k) => k.toLowerCase() === sourceId.toLowerCase());
      if (srcKey && map[srcKey]) {
        const patch = { [targetId]: { ...map[srcKey], updatedAt: Date.now() } };
        if (mode === 'move') patch[sourceId] = null;
        collectorMod.mergeSessionStatusStore(patch, dirs.settingsDir);
        summary.statusTransferred = true;
      }
    } catch {}
  }

  return summary;
}

function parsePrimaryWorkspacePathFromRawUris(rawUris) {
  const txt = String(rawUris || '').trim();
  if (!txt) return '';
  let first = '';
  if (txt.startsWith('[')) {
    try {
      const arr = JSON.parse(txt);
      if (Array.isArray(arr) && arr.length > 0) first = String(arr[0] || '').trim();
    } catch {}
  }
  if (!first) {
    first =
      txt
        .split(/[\r\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)[0] || '';
  }
  if (!first) return '';
  if (/^file:\/\//i.test(first)) {
    try {
      const u = new URL(first);
      let p = decodeURIComponent(u.pathname || '');
      if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
      return path.normalize(p);
    } catch {}
  }
  return first;
}

// Trigger the 4 backend cache/index/metadata invalidations (Spec 02 §2.2 #14-17).
async function runPostRehomeCacheInvalidations({
  closureIds,
  targetProject,
  dirs,
  lsApi,
  options = {}
}) {
  const collectorMod = require('./meter-collector');
  try {
    collectorMod.invalidateRehomeCaches(closureIds, { agDir: dirs.agDir, stateDir: dirs.stateDir });
  } catch {}

  try {
    const storageStatsMod = require('./meter-session-storage-stats');
    for (const cid of closureIds) {
      storageStatsMod.invalidateStorageStatsCache(cid, dirs.agDir);
    }
  } catch {}

  try {
    const searchMod = require('./meter-session-search-index');
    const summariesDbPath = path.join(dirs.agDir, 'conversation_summaries.db');
    for (const cid of closureIds) {
      const sumRes = await executeSqliteTask(
        { op: 'read_summary_row', summariesDbPath, cascadeId: cid },
        options
      );
      let wsPath = '';
      let projectName = '';
      if (sumRes?.found && sumRes.row) {
        const rowProjectId = String(sumRes.row.projectId || '').trim();
        const isRowOutside = rowProjectId.toLowerCase() === OUTSIDE_OF_PROJECT_ID;
        if (!isRowOutside) {
          wsPath = parsePrimaryWorkspacePathFromRawUris(sumRes.row.workspaceUris);
          const matchesTarget = Boolean(
            targetProject && !targetProject.isOutsideOfProject && targetProject.id === rowProjectId
          );
          projectName =
            matchesTarget && targetProject.name
              ? targetProject.name
              : wsPath
                ? path.basename(wsPath)
                : rowProjectId || '';
        }
      } else if (targetProject) {
        wsPath = targetProject.isOutsideOfProject
          ? ''
          : targetProject.workspaceTargets?.[0]?.canonicalRealPath || '';
        projectName = targetProject.isOutsideOfProject ? '' : targetProject.name || '';
      }
      const descriptor = {
        cascadeId: cid,
        title: sumRes?.found ? sumRes.row.title : undefined,
        projectName,
        projectPath: wsPath,
        workspacePath: wsPath,
        updatedAt: Date.now(),
        authoritativeWorkspace: true
      };
      if (
        options.searchDispatcher &&
        typeof options.searchDispatcher.invalidateSessionForRehome === 'function'
      ) {
        options.searchDispatcher.invalidateSessionForRehome(cid, descriptor);
      } else {
        searchMod.invalidateSessionSearchForRehome(cid, descriptor);
      }
    }
  } catch {}
}

async function withRehomeLocks(closureIds, dirs, taskFn, options = {}) {
  const storageStatsMod = require('./meter-session-storage-stats');
  const collectorMod = require('./meter-collector');
  const fsp = options.fs && options.fs.promises ? options.fs.promises : fs.promises;

  const vaultLock = await storageStatsMod.acquireVaultOperationLock(
    fsp,
    dirs.vaultRoot,
    { op: 'reclaim', txId: options.txId || null },
    { createVaultDir: true }
  );
  if (!vaultLock || !vaultLock.acquired) {
    const err = new Error(
      'Another rehome or vault operation is currently holding the cross-process lock'
    );
    err.code = REHOME_ERRORS.ERR_REHOME_LOCK_BUSY;
    throw err;
  }

  let collectorLease = null;
  try {
    const acquireLeaseFn =
      typeof options.acquireCollectorPauseLease === 'function'
        ? options.acquireCollectorPauseLease
        : collectorMod.acquireCollectorPauseLease;
    collectorLease = await acquireLeaseFn(closureIds, {
      ttlMs: Number(options.collectorLeaseTtlMs) || 30000,
      drainTimeoutMs: Number(options.collectorDrainTimeoutMs) || 5000
    });
    return await taskFn();
  } finally {
    try {
      collectorLease?.release?.();
    } catch {}
    try {
      await vaultLock.release?.();
    } catch {}
  }
}

async function updateBatchMetaForRehome(dirs, mutateFn, options = {}) {
  const batchMod = require('./meter-session-batch');
  const fsImpl = options.fs || fs;
  // Lock order invariant: outer cross-process vault lock -> inner short millisecond batch state lock.
  return await batchMod.withBatchStateLock(dirs.stateDir, () => {
    return batchMod.updateBatchMetaLockedSync(dirs.stateDir, fsImpl, mutateFn, undefined, {
      stateDir: dirs.stateDir
    });
  });
}

async function handleRehomeStatus(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const canaryVerdict = await runDifferentialLocusCanary(
    {
      agDir: dirs.agDir,
      hostAppVersion: options.hostAppVersion || 'unknown',
      lsBinarySha256: resolveLsBinaryFingerprint(options),
      noCache: options.noCanaryCache === true
    },
    options
  );

  const reconciled = await reconcilePendingRehomeJournals({ lsApi, dirs, canaryVerdict, options });
  const l0Probe = await NativeHostRpcDriver.probe(lsApi);
  const l1Ready = Boolean(canaryVerdict.ok);
  const l2Ready = Boolean(canaryVerdict.ok);
  const { doc: quarantineDoc } = readQuarantineFileSync(dirs.autoGuardStateDir, options.fs || fs);
  const activeFences = Object.entries(quarantineDoc.entries || {})
    .filter(([, e]) => e && !e.liftedAt)
    .map(([cid, e]) => ({
      sessionId: cid,
      txId: e.txId,
      formerWorkspaceRoots: e.formerWorkspaceRoots,
      createdAt: e.createdAt
    }));

  const recentTransactions = listAllJournals(dirs.vaultRoot, options.fs || fs)
    .slice(0, 20)
    .map((j) => ({
      txId: j.txId,
      state: j.state,
      lane: j.lane,
      rootCascadeId: j.rootCascadeId,
      sourceProjectId: j.sourceProjectId,
      targetProjectId: j.targetProjectId,
      createdAt: j.createdAt,
      undoneByTxId: j.undoneByTxId || null
    }));

  return {
    ok: true,
    capabilities: {
      L0: l0Probe.available === true,
      L1: l1Ready,
      L2: l2Ready,
      L3: true
    },
    canaryVerdict,
    // Stage 0 P13 confirmed HookArgsCommon always carries conversationId & rootConversationId.
    hookSessionScoped:
      options.hookSessionScoped !== undefined ? Boolean(options.hookSessionScoped) : true,
    activeHookFence: activeFences,
    reconciled,
    recentTransactions
  };
}

async function handleRehomeListProjects(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const projects = await listRegisteredProjects(lsApi, dirs, options);
  return {
    ok: true,
    projects: projects
      .filter((p) => !p.isCliProject && p.id !== DEFAULT_CLI_PROJECT_ID)
      .map((p) => ({
        id: p.id,
        name: p.name,
        backendType: p.backendType,
        isRemote: p.isRemote,
        isOutsideOfProject: p.isOutsideOfProject,
        hasLocalFolders: p.hasLocalFolders,
        workspaceUris: p.workspaceUris,
        workspacePaths: p.workspaceTargets.map((w) => w.canonicalRealPath)
      }))
  };
}

async function handleRehomePreflight(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const fsImpl = options.fs || fs;

  const sessionId = String(payload.sessionId || payload.cascadeId || '').trim();
  const targetProjectId = String(payload.targetProjectId || '').trim();
  if (!sessionId || !UUID_RE.test(sessionId)) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      'Invalid sessionId for rehome preflight'
    );
  }
  if (!targetProjectId) {
    return makeRehomeFail(REHOME_ERRORS.ERR_REHOME_TARGET_NOT_FOUND, 'targetProjectId is required');
  }

  // Enforce desktop Antigravity app_data_dir & CLI project boundary (Strict Non-Goal #4).
  if (payload.appDataDir && String(payload.appDataDir).trim().toLowerCase() !== 'antigravity') {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV,
      'External CLI app_data_dir sessions cannot be rehomed in-place'
    );
  }
  if (targetProjectId === DEFAULT_CLI_PROJECT_ID) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV,
      'External CLI default-cli-project is not a valid Desktop Hub rehome target'
    );
  }

  const projects = await listRegisteredProjects(lsApi, dirs, options);
  const targetProject = projects.find((p) => p.id === targetProjectId) || null;
  if (!targetProject) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_TARGET_NOT_FOUND,
      `Registered target project not found: ${targetProjectId}`
    );
  }
  if (targetProject.isRemote || targetProject.isCliProject) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV,
      'Remote/cloud/SSH/CLI target projects are not supported for in-place rehome'
    );
  }

  // Closure & source metadata inspection (read-only, NEVER calls GetCascadeTrajectory).
  const closure = await computeSessionClosure(sessionId, dirs, options);
  if (closure.isSubagentWithLiveParent) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_SUBAGENT_ROOT_REQUIRED,
      `Subagent session ${sessionId} cannot be rehomed independently while parent ${closure.parentId} exists`,
      { parentId: closure.parentId }
    );
  }

  const rootDbPath = path.join(dirs.agDir, 'conversations', `${sessionId}.db`);
  if (!fsImpl.existsSync(rootDbPath)) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Conversation database not found: ${sessionId}`
    );
  }
  const rootInspect = await executeSqliteTask(
    { op: 'inspect_conv_db', dbPath: rootDbPath },
    options
  );
  const rootMeta = inspectTrajectoryMetadataBlob(
    Buffer.from(rootInspect?.metadataRows?.[0]?.blobHex || '', 'hex')
  );
  const rootSummaryRow = closure.summaryRowsByLower.get(sessionId.toLowerCase()) || null;

  const currentProjectId = rootMeta.projectId || rootSummaryRow?.projectId || OUTSIDE_OF_PROJECT_ID;
  if (currentProjectId === targetProjectId) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_SAME_PROJECT,
      `Session is already assigned to project ${targetProjectId}`
    );
  }

  const sourceProject = projects.find((p) => p.id === currentProjectId) || {
    id: currentProjectId,
    name: currentProjectId,
    backendType: 'local',
    isRemote: false,
    isOutsideOfProject: currentProjectId === OUTSIDE_OF_PROJECT_ID,
    hasLocalFolders: false,
    workspaceTargets: [],
    permissionGrants: null,
    trustLevel: currentProjectId === OUTSIDE_OF_PROJECT_ID ? 'low' : 'standard'
  };

  // Virtual target project with 0 local folderUris blocks Lane B.
  const targetNoLocalFolder = !targetProject.isOutsideOfProject && !targetProject.hasLocalFolders;

  // Quiesce & warmth check (P8-compliant: never calls GetCascadeTrajectory).
  const isActiveInRenderer = payload.isActiveInRenderer === true;
  const warmth = await probeSessionWarmthAndIdle(closure.closureIds, lsApi, dirs, {
    ...options,
    isActiveInRenderer
  });
  if (!warmth.allIdle) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_NOT_IDLE,
      `Session closure has active running tasks: ${warmth.nonIdleIds.join(', ')}`,
      { nonIdleIds: warmth.nonIdleIds }
    );
  }

  // Hard environment blockers: worktrees, non-empty environment_id (f19), remote source, or CLI app_data_dir.
  const summaryAppDataDir = String(rootSummaryRow?.appDataDir || '')
    .trim()
    .toLowerCase();
  const isExternalCliSession = Boolean(
    (summaryAppDataDir && summaryAppDataDir !== 'antigravity') ||
      currentProjectId === DEFAULT_CLI_PROJECT_ID ||
      sourceProject.isCliProject
  );
  let hasWorktree = false;
  let hasEnvironmentId = Boolean(rootMeta.environmentId);
  for (const cid of closure.closureIds) {
    if (fsImpl.existsSync(path.join(dirs.agDir, 'worktrees', cid))) {
      hasWorktree = true;
    }
    if (cid !== sessionId) {
      const cDb = path.join(dirs.agDir, 'conversations', `${cid}.db`);
      if (fsImpl.existsSync(cDb)) {
        try {
          const cInfo = await executeSqliteTask({ op: 'inspect_conv_db', dbPath: cDb }, options);
          const cMeta = inspectTrajectoryMetadataBlob(
            Buffer.from(cInfo?.metadataRows?.[0]?.blobHex || '', 'hex')
          );
          if (cMeta.environmentId) hasEnvironmentId = true;
        } catch {}
      }
    }
  }
  const unsupportedEnv = Boolean(
    hasWorktree || hasEnvironmentId || sourceProject.isRemote || isExternalCliSession
  );

  // Trust Monotonicity check (G-09).
  const trustCheck = await evaluateTrustMonotonicity(sourceProject, targetProject, lsApi);

  // Fail-Closed structured risk scan (G-13).
  const sourceRoots = [
    ...sourceProject.workspaceTargets.map((w) => w.canonicalRealPath),
    ...rootMeta.workspaces.map((w) => w.workspaceFolderAbsoluteUri).filter(Boolean)
  ];
  const riskScan = await executeSqliteTask(
    {
      op: 'scan_steps_risk',
      dbPath: rootDbPath,
      maxBytes: Number(options.riskScanMaxBytes) || 40 * 1024 * 1024,
      maxDurationMs: Number(options.riskScanMaxDurationMs) || 1500,
      sourceRoots
    },
    options
  );

  const hasMediaAttachments = closure.closureIds.some(
    (cid) =>
      fsImpl.existsSync(path.join(dirs.agDir, 'brain', cid, '.user_uploaded')) ||
      fsImpl.existsSync(path.join(dirs.agDir, 'brain', cid, '.tempmediaStorage'))
  );

  const signals = [];
  if (riskScan.timedOut) signals.push('scan_budget_exceeded_fail_closed');
  if (hasWorktree) signals.push('active_worktree');
  if (hasEnvironmentId) signals.push('non_empty_environment_id');
  if (sourceProject.isRemote) signals.push('remote_source_project');
  if (isExternalCliSession) signals.push('external_cli_session');
  if (!trustCheck.allowedInPlace) signals.push('trust_escalation');
  if (riskScan.credentialPatternHits > 0) signals.push('credential_patterns_in_history');
  if (riskScan.writeToolHits > 0) signals.push('prior_file_write_tools');
  if (riskScan.oldPathHits > 0) signals.push('former_project_path_references');
  if (riskScan.crossProjectRuleHits > 0) signals.push('cross_project_rules_in_gen_metadata');
  if (hasMediaAttachments) signals.push('media_attachments');

  let riskLevel = 'low';
  if (
    riskScan.timedOut ||
    unsupportedEnv ||
    !trustCheck.allowedInPlace ||
    riskScan.credentialPatternHits > 0 ||
    riskScan.writeToolHits >= 5
  ) {
    riskLevel = 'high';
  } else if (
    riskScan.writeToolHits > 0 ||
    riskScan.oldPathHits > 0 ||
    hasMediaAttachments ||
    riskScan.crossProjectRuleHits > 0
  ) {
    riskLevel = 'medium';
  }

  const riskReport = {
    level: riskLevel,
    timedOut: Boolean(riskScan.timedOut),
    totalSteps: riskScan.totalSteps,
    userInputSteps: riskScan.userInputSteps,
    oldPathHits: riskScan.oldPathHits,
    writeToolHits: riskScan.writeToolHits,
    credentialPatternHits: riskScan.credentialPatternHits,
    crossProjectRuleHits: riskScan.crossProjectRuleHits,
    hasMediaAttachments,
    signals
  };

  // Differential Locus Canary (G-10).
  const canaryVerdict = await runDifferentialLocusCanary(
    {
      agDir: dirs.agDir,
      hostAppVersion: options.hostAppVersion || 'unknown',
      lsBinarySha256: resolveLsBinaryFingerprint(options),
      targetSessionId: sessionId,
      noCache: options.noCanaryCache === true
    },
    options
  );

  const isZeroTurnStub =
    riskScan.userInputSteps === 0 &&
    riskScan.totalSteps === 0 &&
    closure.closureIds.length === 1 &&
    !unsupportedEnv;

  let blockedCode = null;
  let recommendedLane = 'B';
  const allowedLanes = ['C1'];

  // Only hard safety / structural blockers force Lane C1 (blank sanitized handoff).
  // Normal coding-session risk signals are surfaced in riskReport and guarded by the G-08
  // PreToolUse former-workspace write fence without stripping full-history migration (Lane B / B2).
  if (targetNoLocalFolder) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_TARGET_NO_LOCAL_FOLDER;
    recommendedLane = 'C1';
  } else if (unsupportedEnv) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV;
    recommendedLane = 'C1';
  } else if (!trustCheck.allowedInPlace) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION;
    recommendedLane = 'C1';
  } else if (isZeroTurnStub) {
    recommendedLane = 'A';
    allowedLanes.unshift('A');
    if (canaryVerdict.ok && warmth.warmthHint === 'cold') allowedLanes.push('B');
  } else if (!canaryVerdict.ok) {
    blockedCode = REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT;
    recommendedLane = 'C1';
  } else if (warmth.warmthHint === 'warm') {
    // Stage 0 P2b promoted Lane B2 (zero-restart Cold-Clone Re-Key) for warm/active sessions,
    // including sessions with completed historical subagents (which stay readable on disk).
    recommendedLane = 'B2';
    allowedLanes.unshift('B2');
  } else {
    recommendedLane = 'B';
    allowedLanes.unshift('B', 'B2');
  }

  // Build TOCTOU-bound confirm token (60s TTL + single-use nonce + pre-state fingerprint).
  const fingerprint = await computeFingerprintSnapshot(
    closure.closureIds,
    dirs,
    targetProject,
    options
  );
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now();
  const ttlMs = Number.isFinite(Number(options.tokenTtlMs))
    ? Math.max(10, Number(options.tokenTtlMs))
    : TOKEN_TTL_MS;
  const expiresAt = nowMs + ttlMs;
  const confirmToken = `rhtok_${crypto.randomBytes(16).toString('hex')}`;

  pruneExpiredPreflightTokens(nowMs);
  preflightTokenStore.set(confirmToken, {
    confirmToken,
    createdAt: nowMs,
    expiresAt,
    sessionId,
    closureIds: closure.closureIds,
    sourceProject,
    targetProject,
    fingerprint,
    allowedLanes,
    recommendedLane,
    blockedCode,
    trustCheck,
    riskReport,
    warmthHint: warmth.warmthHint,
    canaryVerdict
  });

  return {
    ok: true,
    confirmToken,
    expiresAt,
    sourceProject: {
      id: sourceProject.id,
      name: sourceProject.name,
      isOutsideOfProject: sourceProject.isOutsideOfProject
    },
    targetProject: {
      id: targetProject.id,
      name: targetProject.name,
      isOutsideOfProject: targetProject.isOutsideOfProject,
      workspaceUris: targetProject.workspaceUris,
      workspacePaths: targetProject.workspaceTargets.map((w) => w.canonicalRealPath)
    },
    closureTree: closure.closureIds.map((cid) => ({
      cascadeId: cid,
      isRoot: cid.toLowerCase() === sessionId.toLowerCase()
    })),
    closureEdges: closure.edges,
    riskReport,
    trustCheck,
    warmthHint: warmth.warmthHint,
    warmthSignals: warmth.warmthSignals,
    canaryVerdict,
    recommendedLane,
    allowedLanes,
    ...(blockedCode ? { blockedCode } : {})
  };
}

async function handleRehomeCommit(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const fsImpl = options.fs || fs;
  const nowMs = typeof options.now === 'function' ? options.now() : Date.now();

  const confirmToken = String(payload.confirmToken || '').trim();
  const tokRec = preflightTokenStore.get(confirmToken);
  if (!tokRec) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_TOKEN_EXPIRED,
      'Confirmation token is missing, invalid, or already consumed'
    );
  }
  if (tokRec.expiresAt <= nowMs) {
    preflightTokenStore.delete(confirmToken);
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_TOKEN_EXPIRED,
      'Confirmation token has expired; run preflight again'
    );
  }

  const requestedLane = String(payload.lane || tokRec.recommendedLane || '')
    .trim()
    .toUpperCase();
  if (!tokRec.allowedLanes.includes(requestedLane)) {
    const code = tokRec.blockedCode || REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV;
    return makeRehomeFail(
      code,
      `Requested lane ${requestedLane} is not permitted for this session (allowed: ${tokRec.allowedLanes.join(', ')})`,
      { allowedLanes: tokRec.allowedLanes, recommendedLane: tokRec.recommendedLane }
    );
  }

  // Single-use nonce consumption.
  preflightTokenStore.delete(confirmToken);

  const txId = generateTxId();
  const vaultTxDir = path.join(dirs.vaultRoot, txId);
  const commitOpts = payload.options && typeof payload.options === 'object' ? payload.options : {};
  const inheritTags = commitOpts.inheritTags !== false;
  const inheritBookmarks = commitOpts.inheritBookmarks !== false;
  const inheritStatus = commitOpts.inheritStatus !== false;
  const archiveSource = commitOpts.archiveSource !== false;

  const closureIds = tokRec.closureIds;
  const sourceProject = tokRec.sourceProject;
  const targetProject = tokRec.targetProject;

  try {
    return await withRehomeLocks(
      closureIds,
      dirs,
      async () => {
        // Secondary TOCTOU fingerprint verification inside cross-process lock.
        const latestProjects = await listRegisteredProjects(lsApi, dirs, options);
        const latestTarget = latestProjects.find((p) => p.id === targetProject.id) || null;
        if (!latestTarget) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_TARGET_NOT_FOUND,
            `Target project no longer exists: ${targetProject.id}`
          );
        }
        const currentFp = await computeFingerprintSnapshot(closureIds, dirs, latestTarget, options);
        if (!fingerprintsMatch(tokRec.fingerprint, currentFp)) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
            'Session database, summary, or target project changed since preflight; aborting commit'
          );
        }

        // Check existing composer draft text for G-12 quarantine decision.
        const collectorMod = require('./meter-collector');
        let existingDraftText = '';
        try {
          const draftRes = collectorMod.handleComposerDraftsAction(
            { action: 'get', scopeKey: tokRec.sessionId },
            { agDir: dirs.settingsDir }
          );
          existingDraftText = String(draftRes?.draft?.text || '');
        } catch {}
        const sourceRoots = sourceProject.workspaceTargets.map((w) => w.canonicalRealPath);
        const targetRoots = latestTarget.workspaceTargets.map((w) => w.canonicalRealPath);
        const draftQuarantined = shouldQuarantineDraftText(
          existingDraftText,
          requestedLane,
          sourceRoots
        );

        // Lane A (A2): 0-turn native respawn (zero disk SQLite modifications).
        if (requestedLane === 'A') {
          const created = await PureRpcCleanHandoffDriver.createNativeSession(lsApi, {
            targetProjectId: latestTarget.id,
            workspaceUris: latestTarget.workspaceUris,
            isOutsideOfProject: latestTarget.isOutsideOfProject
          });
          const newSessionId = created.newSessionId;

          const transferredMeta = transferPluginSessionMetadata({
            sourceId: tokRec.sessionId,
            targetId: newSessionId,
            mode: 'move',
            inheritTags: true,
            inheritBookmarks: true,
            inheritStatus: true,
            dirs,
            options
          });

          let carriedDraft = null;
          if (existingDraftText && !draftQuarantined) {
            const ts = Date.now();
            collectorMod.handleComposerDraftsAction(
              { action: 'save', scopeKey: newSessionId, text: existingDraftText, updatedAt: ts },
              { agDir: dirs.settingsDir }
            );
            collectorMod.handleComposerDraftsAction(
              { action: 'delete', scopeKey: tokRec.sessionId },
              { agDir: dirs.settingsDir }
            );
            carriedDraft = {
              scopeKey: newSessionId,
              text: existingDraftText,
              updatedAt: ts,
              truncated: false
            };
          }

          const batchMod = require('./meter-session-batch');
          const stubRes = await PureRpcCleanHandoffDriver.cleanupZeroTurnStub(
            lsApi,
            tokRec.sessionId,
            {
              archiveFallbackFn: async (oldId) => {
                await batchMod.withBatchStateLock(dirs.stateDir, () =>
                  batchMod.batchSetArchived(
                    { sessionIds: [oldId], archived: true },
                    { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
                  )
                );
              }
            }
          );

          const journalDoc = writeJournalFileSync(
            vaultTxDir,
            {
              txId,
              state: 'COMMITTED',
              lane: 'A',
              rootCascadeId: tokRec.sessionId,
              newSessionId,
              closureIds,
              sourceProjectId: sourceProject.id,
              targetProjectId: latestTarget.id,
              targetWorkspaceUris: latestTarget.workspaceUris,
              createdAt: new Date().toISOString(),
              undoneByTxId: null,
              items: []
            },
            fsImpl
          );

          await updateBatchMetaForRehome(
            dirs,
            (meta) => {
              meta.rehomeTransactions = [
                ...(meta.rehomeTransactions || []),
                {
                  txId,
                  lane: 'A',
                  state: 'COMMITTED',
                  rootCascadeId: tokRec.sessionId,
                  newSessionId,
                  sourceProjectId: sourceProject.id,
                  targetProjectId: latestTarget.id,
                  createdAt: journalDoc.createdAt
                }
              ];
            },
            options
          );

          await runPostRehomeCacheInvalidations({
            closureIds: [tokRec.sessionId, newSessionId],
            targetProject: latestTarget,
            dirs,
            lsApi,
            options
          });

          return {
            ok: true,
            txId,
            state: 'COMMITTED',
            laneUsed: 'A',
            migratedIds: [tokRec.sessionId],
            newSessionId,
            ...(carriedDraft ? { handoffDraft: carriedDraft } : {}),
            stubCleanup: stubRes.stubCleanup,
            transferredMeta,
            draftQuarantined,
            quarantinedDraftText: draftQuarantined ? existingDraftText : '',
            verifyReport: [{ cascadeId: newSessionId, ok: true }],
            undoAvailable: false
          };
        }

        // Lane C1: Evergreen Pure-RPC Automated Clean Handoff (zero disk SQLite writes, zero token burn).
        if (requestedLane === 'C1') {
          const created = await PureRpcCleanHandoffDriver.createNativeSession(lsApi, {
            targetProjectId: latestTarget.id,
            workspaceUris: latestTarget.workspaceUris,
            isOutsideOfProject: latestTarget.isOutsideOfProject
          });
          const newSessionId = created.newSessionId;

          // Collect lightweight step excerpts using meter-session-export parser (Spec 02 §3.2) without burning tokens.
          const handoffSteps = [];
          const transcriptCandidates = [
            path.join(
              dirs.agDir,
              'brain',
              tokRec.sessionId,
              '.system_generated',
              'logs',
              'transcript.jsonl'
            ),
            path.join(dirs.agDir, 'brain', tokRec.sessionId, 'transcript.jsonl')
          ];
          for (const tp of transcriptCandidates) {
            if (!fsImpl.existsSync(tp)) continue;
            try {
              const exportMod = require('./meter-session-export');
              if (typeof exportMod.parseTranscriptForExportAsync === 'function') {
                const parsedExport = await exportMod.parseTranscriptForExportAsync(tp);
                for (const turn of Array.isArray(parsedExport?.turns) ? parsedExport.turns : []) {
                  const uTxt = String(turn?.userText || '').trim();
                  if (uTxt) handoffSteps.push({ role: 'user', text: uTxt });
                  const aTxt = Array.isArray(turn?.assistantParts)
                    ? turn.assistantParts
                        .map((p) =>
                          typeof p === 'string'
                            ? p
                            : String(p?.markdown || p?.text || p?.content || '')
                        )
                        .filter(Boolean)
                        .join('\n\n')
                        .trim()
                    : '';
                  if (aTxt) handoffSteps.push({ role: 'assistant', text: aTxt });
                }
              }
            } catch {}
            if (handoffSteps.length === 0) {
              try {
                const rawLines = fsImpl
                  .readFileSync(tp, 'utf8')
                  .split(/\r?\n/)
                  .filter(Boolean)
                  .slice(-60);
                for (const line of rawLines) {
                  try {
                    const obj = JSON.parse(line);
                    const role =
                      obj.role ||
                      (obj.userInput
                        ? 'user'
                        : obj.plannerResponse || obj.assistant
                          ? 'assistant'
                          : '');
                    const txt =
                      obj.text ||
                      obj.content ||
                      obj.userInput?.userResponse ||
                      obj.plannerResponse?.response ||
                      '';
                    if (role && txt) handoffSteps.push({ role, text: String(txt) });
                  } catch {}
                }
              } catch {}
            }
            if (handoffSteps.length > 0) break;
          }
          if (
            Array.isArray(payload.handoffSteps) &&
            payload.handoffSteps.length > 0 &&
            handoffSteps.length === 0
          ) {
            handoffSteps.push(...payload.handoffSteps);
          }

          const sumRow = await executeSqliteTask(
            {
              op: 'read_summary_row',
              summariesDbPath: path.join(dirs.agDir, 'conversation_summaries.db'),
              cascadeId: tokRec.sessionId
            },
            options
          );

          const sourceUrisForRedaction = [
            ...sourceProject.workspaceTargets.map((w) => w.folderUriEncoded),
            ...sourceProject.workspaceTargets.map((w) => w.workspaceFolderAbsoluteUri)
          ].filter(Boolean);
          const brief = buildSanitizedHandoffBrief({
            title: sumRow?.found ? sumRow.row.title : tokRec.sessionId,
            sourceProjectId: sourceProject.id,
            sourceProjectPath: sourceRoots[0] || '',
            sourceProjectPaths: sourceRoots,
            sourceWorkspaceUris: sourceUrisForRedaction,
            targetProjectName: latestTarget.name,
            steps: handoffSteps,
            brainDir: path.join(dirs.agDir, 'brain', tokRec.sessionId),
            maxBytes: HANDOFF_BRIEF_MAX_BYTES
          });

          const draftTs = Date.now();
          collectorMod.handleComposerDraftsAction(
            {
              action: 'save',
              scopeKey: newSessionId,
              text: brief.text,
              truncated: brief.truncated,
              updatedAt: draftTs
            },
            { agDir: dirs.settingsDir }
          );

          const transferredMeta = transferPluginSessionMetadata({
            sourceId: tokRec.sessionId,
            targetId: newSessionId,
            mode: 'copy',
            inheritTags,
            inheritBookmarks,
            inheritStatus,
            dirs,
            options
          });

          let nativeArchiveRes = { syncedIds: [], failedIds: [], prevAnnotationsById: {} };
          if (archiveSource) {
            try {
              const batchMod = require('./meter-session-batch');
              await batchMod.withBatchStateLock(dirs.stateDir, () =>
                batchMod.batchSetArchived(
                  { sessionIds: closureIds, archived: true },
                  { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
                )
              );
            } catch {}
            nativeArchiveRes = await syncNativeConversationArchiveState(lsApi, closureIds, true);
          }

          if (draftQuarantined && existingDraftText) {
            try {
              collectorMod.handleComposerDraftsAction(
                { action: 'delete', scopeKey: tokRec.sessionId },
                { agDir: dirs.settingsDir }
              );
            } catch {}
          }

          const createdAtIso = new Date().toISOString();
          writeJournalFileSync(
            vaultTxDir,
            {
              txId,
              state: 'COMMITTED',
              lane: 'C1',
              rootCascadeId: tokRec.sessionId,
              newSessionId,
              closureIds,
              sourceProjectId: sourceProject.id,
              targetProjectId: latestTarget.id,
              targetWorkspaceUris: latestTarget.workspaceUris,
              archivedSource: archiveSource,
              nativeArchivedIds: nativeArchiveRes.syncedIds,
              prevNativeAnnotationsById: nativeArchiveRes.prevAnnotationsById,
              ...(existingDraftText ? { preDraftText: existingDraftText } : {}),
              createdAt: createdAtIso,
              undoneByTxId: null,
              items: []
            },
            fsImpl
          );

          await updateBatchMetaForRehome(
            dirs,
            (meta) => {
              meta.rehomeLinks = meta.rehomeLinks || {};
              meta.rehomeLinks[newSessionId.toLowerCase()] = {
                from: tokRec.sessionId,
                txId,
                lane: 'C1',
                at: createdAtIso
              };
              meta.rehomeLinks[tokRec.sessionId.toLowerCase()] = {
                to: newSessionId,
                txId,
                lane: 'C1',
                at: createdAtIso
              };
              meta.rehomeTransactions = [
                ...(meta.rehomeTransactions || []),
                {
                  txId,
                  lane: 'C1',
                  state: 'COMMITTED',
                  rootCascadeId: tokRec.sessionId,
                  newSessionId,
                  sourceProjectId: sourceProject.id,
                  targetProjectId: latestTarget.id,
                  createdAt: createdAtIso
                }
              ];
            },
            options
          );

          await runPostRehomeCacheInvalidations({
            closureIds: [tokRec.sessionId, newSessionId],
            targetProject: latestTarget,
            dirs,
            lsApi,
            options
          });
          pruneRehomeVaultLru(dirs.vaultRoot, dirs, options);

          return {
            ok: true,
            txId,
            state: 'COMMITTED',
            laneUsed: 'C1',
            migratedIds: closureIds,
            newSessionId,
            handoffDraft: {
              scopeKey: newSessionId,
              text: brief.text,
              updatedAt: draftTs,
              truncated: brief.truncated
            },
            transferredMeta,
            nativeSourceArchived: nativeArchiveRes.syncedIds.length > 0,
            nativeArchivedIds: nativeArchiveRes.syncedIds,
            draftQuarantined,
            quarantinedDraftText: draftQuarantined ? existingDraftText : '',
            verifyReport: [{ cascadeId: newSessionId, ok: true }],
            undoAvailable: true
          };
        }

        // Disk space pre-check for SQLite snapshot lanes (B / B2).
        let estimatedBackupBytes = 0;
        for (const cid of closureIds) {
          try {
            const st = fsImpl.statSync(path.join(dirs.agDir, 'conversations', `${cid}.db`));
            estimatedBackupBytes += Number(st.size || 0);
          } catch {}
        }
        const spaceCheck = checkDiskSpaceForRehome(dirs.vaultRoot, estimatedBackupBytes, options);
        if (!spaceCheck.ok) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_DISK_SPACE_LOW,
            `Insufficient disk space for safe SQLite backup (free=${spaceCheck.freeBytes}, required=${spaceCheck.requiredBytes})`,
            spaceCheck
          );
        }

        // Lane B2 (Stage 0 P2b promoted): Zero-restart Spatial Cold-Clone & Atomic Re-Key for warm flat sessions.
        if (requestedLane === 'B2') {
          const cloneRes = await ColdCloneRekeyDriver.execute({
            rootCascadeId: tokRec.sessionId,
            targetProjectId: latestTarget.id,
            workspaceTargets: latestTarget.workspaceTargets,
            isOutsideOfProject: latestTarget.isOutsideOfProject,
            agDir: dirs.agDir,
            lsApi,
            options
          });
          if (!cloneRes.ok) {
            return makeRehomeFail(
              cloneRes.code || REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
              cloneRes.error,
              {
                txId,
                state: cloneRes.state,
                verifyReport: cloneRes.verifyReport
              }
            );
          }
          const newSessionId = cloneRes.newSessionId;
          const createdAtIso = new Date().toISOString();
          const floorEpochMs = Date.now();

          const transferredMeta = transferPluginSessionMetadata({
            sourceId: tokRec.sessionId,
            targetId: newSessionId,
            mode: 'copy',
            inheritTags,
            inheritBookmarks,
            inheritStatus,
            dirs,
            options
          });

          let carriedDraft = null;
          if (existingDraftText && !draftQuarantined) {
            const ts = Date.now();
            try {
              collectorMod.handleComposerDraftsAction(
                { action: 'save', scopeKey: newSessionId, text: existingDraftText, updatedAt: ts },
                { agDir: dirs.settingsDir }
              );
              collectorMod.handleComposerDraftsAction(
                { action: 'delete', scopeKey: tokRec.sessionId },
                { agDir: dirs.settingsDir }
              );
              carriedDraft = {
                scopeKey: newSessionId,
                text: existingDraftText,
                updatedAt: ts,
                truncated: false
              };
            } catch {}
          } else if (existingDraftText && draftQuarantined) {
            try {
              collectorMod.handleComposerDraftsAction(
                { action: 'delete', scopeKey: tokRec.sessionId },
                { agDir: dirs.settingsDir }
              );
            } catch {}
          }

          let nativeArchiveRes = { syncedIds: [], failedIds: [], prevAnnotationsById: {} };
          if (archiveSource) {
            try {
              const batchMod = require('./meter-session-batch');
              await batchMod.withBatchStateLock(dirs.stateDir, () =>
                batchMod.batchSetArchived(
                  { sessionIds: [tokRec.sessionId], archived: true },
                  { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
                )
              );
            } catch {}
            nativeArchiveRes = await syncNativeConversationArchiveState(
              lsApi,
              [tokRec.sessionId],
              true
            );
          }

          if (sourceRoots.length > 0) {
            writeQuarantineEntriesSync(
              dirs.autoGuardStateDir,
              (doc) => {
                doc.entries[newSessionId.toLowerCase()] = {
                  txId,
                  formerWorkspaceRoots: sourceRoots,
                  activeWorkspaceRoots: targetRoots,
                  createdAt: createdAtIso,
                  liftedAt: null,
                  liftedReason: null
                };
              },
              fsImpl
            );
          }

          const linkedSubagentIds = closureIds.filter(
            (id) => id.toLowerCase() !== tokRec.sessionId.toLowerCase()
          );
          writeJournalFileSync(
            vaultTxDir,
            {
              txId,
              state: 'COMMITTED',
              lane: 'B2',
              rootCascadeId: tokRec.sessionId,
              newSessionId,
              newTrajectoryId: cloneRes.newTrajectoryId || '',
              clonedBaseline: cloneRes.clonedBaseline || null,
              draftMovedToNew: Boolean(carriedDraft),
              closureIds: [tokRec.sessionId],
              ...(linkedSubagentIds.length > 0 ? { linkedSubagentIds } : {}),
              sourceProjectId: sourceProject.id,
              targetProjectId: latestTarget.id,
              targetWorkspaceUris: latestTarget.workspaceUris,
              archivedSource: archiveSource,
              nativeArchivedIds: nativeArchiveRes.syncedIds,
              prevNativeAnnotationsById: nativeArchiveRes.prevAnnotationsById,
              ...(existingDraftText ? { preDraftText: existingDraftText } : {}),
              createdAt: createdAtIso,
              undoneByTxId: null,
              items: []
            },
            fsImpl
          );

          await updateBatchMetaForRehome(
            dirs,
            (meta) => {
              meta.rehomeFloorBySession = meta.rehomeFloorBySession || {};
              meta.rehomeFloorBySession[newSessionId.toLowerCase()] = floorEpochMs;
              meta.rehomeLinks = meta.rehomeLinks || {};
              meta.rehomeLinks[newSessionId.toLowerCase()] = {
                from: tokRec.sessionId,
                txId,
                lane: 'B2',
                at: createdAtIso
              };
              meta.rehomeLinks[tokRec.sessionId.toLowerCase()] = {
                to: newSessionId,
                txId,
                lane: 'B2',
                at: createdAtIso
              };
              meta.rehomeTransactions = [
                ...(meta.rehomeTransactions || []),
                {
                  txId,
                  lane: 'B2',
                  state: 'COMMITTED',
                  rootCascadeId: tokRec.sessionId,
                  newSessionId,
                  sourceProjectId: sourceProject.id,
                  targetProjectId: latestTarget.id,
                  createdAt: createdAtIso
                }
              ];
            },
            options
          );

          await runPostRehomeCacheInvalidations({
            closureIds: [tokRec.sessionId, newSessionId],
            targetProject: latestTarget,
            dirs,
            lsApi,
            options
          });
          pruneRehomeVaultLru(dirs.vaultRoot, dirs, options);

          return {
            ok: true,
            txId,
            state: 'COMMITTED',
            laneUsed: 'B2',
            migratedIds: [tokRec.sessionId],
            newSessionId,
            newTrajectoryId: cloneRes.newTrajectoryId || '',
            ...(carriedDraft ? { handoffDraft: carriedDraft } : {}),
            transferredMeta,
            nativeSourceArchived: nativeArchiveRes.syncedIds.length > 0,
            nativeArchivedIds: nativeArchiveRes.syncedIds,
            draftQuarantined,
            quarantinedDraftText: draftQuarantined ? existingDraftText : '',
            verifyReport: cloneRes.verifyReport,
            undoAvailable: true
          };
        }

        // Lane B: Cold-session in-place row-level SQLite Wire-Safe TLV + Binary ConnectRPC driver (L1).
        const createdAtIso = new Date().toISOString();
        const baseJournal = {
          txId,
          lane: 'B',
          rootCascadeId: tokRec.sessionId,
          closureIds,
          sourceProjectId: sourceProject.id,
          targetProjectId: latestTarget.id,
          targetWorkspaceUris: latestTarget.workspaceUris,
          sourceWorkspaceRoots: sourceRoots,
          targetWorkspaceRoots: targetRoots,
          hostAppVersion: options.hostAppVersion || 'unknown',
          lsBinarySha256: resolveLsBinaryFingerprint(options),
          createdAt: createdAtIso,
          undoneByTxId: null
        };

        const driverRes = await InPlaceSqliteProtoDriver.execute({
          txId,
          closureIds,
          targetProjectId: latestTarget.id,
          workspaceTargets: latestTarget.workspaceTargets,
          isOutsideOfProject: latestTarget.isOutsideOfProject,
          agDir: dirs.agDir,
          vaultTxDir,
          lsApi,
          faultHook: options.faultHook,
          writeJournal: (patch) =>
            writeJournalFileSync(vaultTxDir, { ...baseJournal, ...patch }, fsImpl),
          options
        });

        if (!driverRes.ok) {
          return {
            ok: false,
            code: driverRes.code || REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
            error: driverRes.error,
            txId,
            state: driverRes.state,
            laneUsed: 'B',
            rollback: driverRes.rollback,
            verifyReport: driverRes.verifyReport,
            undoAvailable: false
          };
        }

        // Post-commit 6-point linkage (Spec 02 §2.2 #12-17).
        const floorEpochMs = Date.now();
        const cleanedLegacyBindings = backupAndCleanLegacyPluginFakeBindings(
          closureIds,
          dirs,
          vaultTxDir,
          fsImpl
        );

        // (1) Write PreToolUse quarantine fence (G-08).
        if (sourceRoots.length > 0) {
          writeQuarantineEntriesSync(
            dirs.autoGuardStateDir,
            (doc) => {
              for (const cid of closureIds) {
                doc.entries[cid.toLowerCase()] = {
                  txId,
                  formerWorkspaceRoots: sourceRoots,
                  activeWorkspaceRoots: targetRoots,
                  createdAt: createdAtIso,
                  liftedAt: null,
                  liftedReason: null
                };
              }
            },
            fsImpl
          );
        }

        // (2) Update session_batch_meta_v1.json (rehomeFloorBySession, remove stale workspaceMap, record tx).
        await updateBatchMetaForRehome(
          dirs,
          (meta) => {
            meta.rehomeFloorBySession = meta.rehomeFloorBySession || {};
            meta.workspaceMap = meta.workspaceMap || {};
            for (const cid of closureIds) {
              meta.rehomeFloorBySession[cid.toLowerCase()] = floorEpochMs;
              delete meta.workspaceMap[cid];
              delete meta.workspaceMap[cid.toLowerCase()];
            }
            meta.rehomeTransactions = [
              ...(meta.rehomeTransactions || []),
              {
                txId,
                lane: 'B',
                state: 'COMMITTED',
                rootCascadeId: tokRec.sessionId,
                closureIds,
                sourceProjectId: sourceProject.id,
                targetProjectId: latestTarget.id,
                createdAt: createdAtIso
              }
            ];
          },
          options
        );

        // (3) Clear active composer draft if quarantined so former relative-path prompts cannot misfire.
        if (draftQuarantined && existingDraftText) {
          try {
            collectorMod.handleComposerDraftsAction(
              { action: 'delete', scopeKey: tokRec.sessionId },
              { agDir: dirs.settingsDir }
            );
          } catch {}
        }

        // (4-6) Invalidate collector maps/WAL sig, storage stats cache, and refresh search index authoritatively.
        await runPostRehomeCacheInvalidations({
          closureIds,
          targetProject: latestTarget,
          dirs,
          lsApi,
          options
        });

        // Enforce vault LRU quota asynchronously-safe.
        pruneRehomeVaultLru(dirs.vaultRoot, dirs, options);

        return {
          ok: true,
          txId,
          state: 'COMMITTED',
          laneUsed: 'B',
          migratedIds: closureIds,
          draftQuarantined,
          quarantinedDraftText: draftQuarantined ? existingDraftText : '',
          cleanedLegacyBindings,
          verifyReport: driverRes.verifyReport,
          undoAvailable: true
        };
      },
      { ...options, txId }
    );
  } catch (err) {
    return makeRehomeFail(
      err?.code || REHOME_ERRORS.ERR_REHOME_LOCK_BUSY,
      err?.message || String(err),
      { txId }
    );
  }
}

// FR-3.5 & G-06: Single-session LIFO dual-mode epoch-guarded Undo.
async function handleRehomeUndo(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const fsImpl = options.fs || fs;
  const txId = String(payload.txId || '').trim();
  if (!txId) {
    return makeRehomeFail(REHOME_ERRORS.ERR_REHOME_STATE_DRIFT, 'txId is required for undo');
  }

  const journal = readJournalFile(dirs.vaultRoot, txId, fsImpl);
  if (!journal) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Rehome transaction not found: ${txId}`
    );
  }
  if (journal.undoneByTxId) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_ALREADY_UNDONE,
      `Transaction ${txId} has already been undone by ${journal.undoneByTxId}`
    );
  }
  if (journal.state !== 'COMMITTED') {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Transaction ${txId} is in state ${journal.state} and cannot be undone`
    );
  }
  if (journal.lane === 'A') {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_UNDO_UNSUPPORTED_LANE,
      'Lane A (0-turn respawn) does not support transaction rollback undo'
    );
  }

  const closureIds =
    Array.isArray(journal.closureIds) && journal.closureIds.length > 0
      ? journal.closureIds
      : [journal.rootCascadeId];

  // Single-session LIFO check across every cascadeId in the transaction closure.
  const allJournals = listAllJournals(dirs.vaultRoot, fsImpl);
  const targetIdSet = new Set(closureIds.map((c) => c.toLowerCase()));
  for (const other of allJournals) {
    if (other.txId === txId || other.state !== 'COMMITTED' || other.undoneByTxId) continue;
    const otherTs = Date.parse(other.createdAt || '') || 0;
    const thisTs = Date.parse(journal.createdAt || '') || 0;
    if (otherTs < thisTs) continue;
    const otherIds = Array.isArray(other.closureIds) ? other.closureIds : [other.rootCascadeId];
    const overlaps = otherIds.some((id) => targetIdSet.has(String(id || '').toLowerCase()));
    if (overlaps && (otherTs > thisTs || other.txId !== txId)) {
      return makeRehomeFail(
        REHOME_ERRORS.ERR_REHOME_UNDO_NOT_LATEST,
        `Cannot undo ${txId} out of order; newer active transaction ${other.txId} must be undone first`,
        { blockingTxId: other.txId }
      );
    }
  }

  const undoTxId = generateTxId();
  const vaultTxDir = path.join(dirs.vaultRoot, txId);

  try {
    return await withRehomeLocks(
      closureIds,
      dirs,
      async () => {
        // Lane C1 / B2 Undo: unarchive source session (only archive new session if it has zero new turns).
        if (journal.lane === 'C1' || journal.lane === 'B2') {
          const batchMod = require('./meter-session-batch');
          let nativeUnarchiveRes = { syncedIds: [], failedIds: [], prevAnnotationsById: {} };
          if (journal.archivedSource !== false) {
            await batchMod.withBatchStateLock(dirs.stateDir, () =>
              batchMod.batchSetArchived(
                { sessionIds: closureIds, archived: false },
                { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
              )
            );
            nativeUnarchiveRes = await syncNativeConversationArchiveState(
              lsApi,
              closureIds,
              false,
              { prevAnnotationsById: journal.prevNativeAnnotationsById || {} }
            );
          }

          let preservedNewTurns = 0;
          let archivedNewSession = false;
          if (journal.newSessionId) {
            try {
              const newDbPath = path.join(
                dirs.agDir,
                'conversations',
                `${journal.newSessionId}.db`
              );
              if (fsImpl.existsSync(newDbPath)) {
                const newInfo = await executeSqliteTask(
                  { op: 'inspect_conv_db', dbPath: newDbPath },
                  options
                );
                let baselineSteps = 0;
                let baselineMaxIdx = -1;
                if (journal.lane === 'B2') {
                  if (journal.clonedBaseline && typeof journal.clonedBaseline === 'object') {
                    baselineSteps = Number(journal.clonedBaseline.stepCount || 0);
                    baselineMaxIdx = Number(journal.clonedBaseline.maxStepIdx ?? -1);
                  } else if (journal.rootCascadeId) {
                    const srcDbPath = path.join(
                      dirs.agDir,
                      'conversations',
                      `${journal.rootCascadeId}.db`
                    );
                    if (fsImpl.existsSync(srcDbPath)) {
                      const srcInfo = await executeSqliteTask(
                        { op: 'inspect_conv_db', dbPath: srcDbPath },
                        options
                      );
                      baselineSteps = Number(srcInfo?.stepCount || 0);
                      baselineMaxIdx = Number(srcInfo?.maxStepIdx ?? -1);
                    }
                  }
                }
                const stepDelta = Math.max(0, Number(newInfo?.stepCount || 0) - baselineSteps);
                const maxIdxGrew = Number(newInfo?.maxStepIdx ?? -1) > baselineMaxIdx;
                if (stepDelta > 0 || maxIdxGrew) {
                  preservedNewTurns = Math.max(1, stepDelta);
                } else {
                  archivedNewSession = true;
                  await batchMod.withBatchStateLock(dirs.stateDir, () =>
                    batchMod.batchSetArchived(
                      { sessionIds: [journal.newSessionId], archived: true },
                      { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
                    )
                  );
                }
              }
            } catch {}
            if (archivedNewSession) {
              await syncNativeConversationArchiveState(lsApi, [journal.newSessionId], true);
              // Lift quarantine only when the cloned B2 session is archived; if it gained new turns
              // and remains active in the target project, keep its former-workspace fence intact.
              if (journal.lane === 'B2') {
                writeQuarantineEntriesSync(
                  dirs.autoGuardStateDir,
                  (doc) => {
                    delete doc.entries[journal.newSessionId.toLowerCase()];
                  },
                  fsImpl
                );
              }
            }
          }
          // Restore pre-rehome draft back to source session if it currently has no draft, and clean
          // unmodified moved draft from the archived clone to avoid stale duplicate drafts.
          if (journal.preDraftText && journal.rootCascadeId) {
            try {
              const collectorMod = require('./meter-collector');
              const curSrcDraft = collectorMod.handleComposerDraftsAction(
                { action: 'get', scopeKey: journal.rootCascadeId },
                { agDir: dirs.settingsDir }
              );
              if (!String(curSrcDraft?.draft?.text || '').trim()) {
                collectorMod.handleComposerDraftsAction(
                  {
                    action: 'save',
                    scopeKey: journal.rootCascadeId,
                    text: journal.preDraftText,
                    updatedAt: Date.now()
                  },
                  { agDir: dirs.settingsDir }
                );
              }
              if (archivedNewSession && journal.draftMovedToNew && journal.newSessionId) {
                const curNewDraft = collectorMod.handleComposerDraftsAction(
                  { action: 'get', scopeKey: journal.newSessionId },
                  { agDir: dirs.settingsDir }
                );
                if (String(curNewDraft?.draft?.text || '') === String(journal.preDraftText || '')) {
                  collectorMod.handleComposerDraftsAction(
                    { action: 'delete', scopeKey: journal.newSessionId },
                    { agDir: dirs.settingsDir }
                  );
                }
              }
            } catch {}
          }
          writeJournalFileSync(vaultTxDir, { ...journal, undoneByTxId: undoTxId }, fsImpl);
          await updateBatchMetaForRehome(
            dirs,
            (meta) => {
              const activeTxForCid = (cidLow) =>
                (meta.rehomeTransactions || []).some(
                  (rec) =>
                    rec &&
                    rec.txId !== txId &&
                    rec.state === 'COMMITTED' &&
                    !rec.undoneByTxId &&
                    ((Array.isArray(rec.closureIds) &&
                      rec.closureIds.some((id) => String(id || '').toLowerCase() === cidLow)) ||
                      String(rec.newSessionId || '').toLowerCase() === cidLow)
                );
              const floorIds =
                journal.newSessionId && archivedNewSession
                  ? [...closureIds, journal.newSessionId]
                  : closureIds;
              for (const cid of floorIds) {
                const low = String(cid || '').toLowerCase();
                if (low && meta.rehomeFloorBySession && !activeTxForCid(low)) {
                  delete meta.rehomeFloorBySession[low];
                }
              }
              if (meta.rehomeLinks && typeof meta.rehomeLinks === 'object') {
                for (const linkCid of [...closureIds, journal.newSessionId].filter(Boolean)) {
                  const low = String(linkCid).toLowerCase();
                  if (meta.rehomeLinks[low] && meta.rehomeLinks[low].txId === txId) {
                    delete meta.rehomeLinks[low];
                  }
                }
              }
              for (const rec of meta.rehomeTransactions || []) {
                if (rec && rec.txId === txId) rec.undoneByTxId = undoTxId;
              }
            },
            options
          );
          const invalidationIds = Array.from(
            new Set([...closureIds, journal.newSessionId].filter(Boolean))
          );
          await runPostRehomeCacheInvalidations({
            closureIds: invalidationIds,
            targetProject: null,
            dirs,
            lsApi,
            options
          });
          return {
            ok: true,
            undoMode: 'C1_UNARCHIVE',
            undoTxId,
            restoredIds: closureIds,
            nativeSourceUnarchived: nativeUnarchiveRes.syncedIds.length > 0,
            preservedNewTurns,
            keptNewSessionVisible: Boolean(journal.newSessionId && preservedNewTurns > 0),
            verifyReport: [{ ok: true }]
          };
        }

        // Lane B Undo: check postCommit watermarks to pick U1_PRISTINE vs U2_COMPENSATING vs NEEDS_MANUAL_RECONCILE.
        const items = Array.isArray(journal.items) ? journal.items : [];
        let totalNewTurns = 0;
        let metadataExternallyDrifted = false;

        for (const item of items) {
          if (!item.dbPath || !fsImpl.existsSync(item.dbPath)) {
            return makeRehomeFail(
              REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
              `Database missing for undo: ${item.cascadeId}`
            );
          }
          const cur = await executeSqliteTask(
            { op: 'inspect_conv_db', dbPath: item.dbPath },
            options
          );
          const post = item.postCommit || {};
          const stepDelta = Math.max(0, Number(cur.stepCount || 0) - Number(post.stepCount || 0));
          const maxIdxGrew = Number(cur.maxStepIdx ?? -1) > Number(post.maxStepIdx ?? -1);
          if (stepDelta > 0 || maxIdxGrew) {
            totalNewTurns += Math.max(1, stepDelta);
          } else if (
            post.metadataBlobSha256 &&
            cur.metadataRows?.[0]?.blobSha256 !== post.metadataBlobSha256
          ) {
            metadataExternallyDrifted = true;
          }
        }

        // Cloud sync or external tool altered metadata without adding steps: refuse blind rollback.
        if (totalNewTurns === 0 && metadataExternallyDrifted) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
            'Conversation metadata hash drifted externally since commit (possible cloud sync overwrite); manual reconciliation required'
          );
        }

        // Verify idle and cold state before mutating disk SQLite during both U1 and U2 undo (Hard Invariant #5).
        const warmth = await probeSessionWarmthAndIdle(closureIds, lsApi, dirs, options);
        if (!warmth.allIdle) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_NOT_IDLE,
            'Cannot undo while session is actively running'
          );
        }
        if (warmth.warmthHint === 'warm') {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
            'Session is currently warm in LS memory; close or cool session before undoing in-place rehome'
          );
        }

        const projects = await listRegisteredProjects(lsApi, dirs, options);
        const origSourceProject = projects.find((p) => p.id === journal.sourceProjectId) || null;
        const curTargetProject = projects.find((p) => p.id === journal.targetProjectId) || null;

        // Mode U1_PRISTINE: zero new turns added -> exact row-level metadata restore + summary push + write-through verify.
        if (totalNewTurns === 0) {
          const rbRes = await InPlaceSqliteProtoDriver.rollbackItems({
            items,
            lsApi,
            agDir: dirs.agDir,
            options
          });
          if (!rbRes.ok && !rbRes.summarySyncFailed) {
            return makeRehomeFail(
              REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
              'Row-level pristine undo failed',
              { rollback: rbRes }
            );
          }

          // Wait for LS's async summary write-through (~980ms debounce) before returning so callers never
          // observe stale pre-undo summaries or trigger TOCTOU drift on immediate follow-up preflight.
          const u1VerifyResults = [];
          let u1VerifyFailed = false;
          if (!rbRes.summarySyncFailed) {
            const isOrigOutside = journal.sourceProjectId === OUTSIDE_OF_PROJECT_ID;
            const expectedSrcUris =
              origSourceProject && !isOrigOutside
                ? origSourceProject.workspaceTargets.map((w) => w.workspaceFolderAbsoluteUri)
                : [];
            for (const item of items) {
              if (!item.preRawSummaryHex) continue;
              const vr = await verifyRehomeWriteThrough({
                lsApi,
                agDir: dirs.agDir,
                cascadeId: item.cascadeId,
                targetProjectId: journal.sourceProjectId,
                isOutsideOfProject: isOrigOutside,
                expectedWorkspaceUris: expectedSrcUris,
                options
              });
              u1VerifyResults.push({ cascadeId: item.cascadeId, ...vr });
              if (!vr.ok) u1VerifyFailed = true;
            }
          }

          if (u1VerifyFailed) {
            writeJournalFileSync(
              vaultTxDir,
              {
                ...journal,
                state: 'ROLLBACK_PENDING_SUMMARY_SYNC',
                error: 'U1_PRISTINE write-through verification did not converge within timeout'
              },
              fsImpl
            );
            return makeRehomeFail(
              REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
              'Pristine undo summary write-through verification failed; marked ROLLBACK_PENDING_SUMMARY_SYNC',
              { verifyReport: u1VerifyResults }
            );
          }

          writeQuarantineEntriesSync(
            dirs.autoGuardStateDir,
            (doc) => {
              for (const cid of closureIds) {
                delete doc.entries[cid.toLowerCase()];
              }
            },
            fsImpl
          );
          writeJournalFileSync(
            vaultTxDir,
            {
              ...journal,
              undoneByTxId: undoTxId,
              ...(rbRes.summarySyncFailed ? { state: 'ROLLBACK_PENDING_SUMMARY_SYNC' } : {})
            },
            fsImpl
          );
          await updateBatchMetaForRehome(
            dirs,
            (meta) => {
              const activeTxForCid = (cidLow) =>
                (meta.rehomeTransactions || []).some(
                  (rec) =>
                    rec &&
                    rec.txId !== txId &&
                    rec.state === 'COMMITTED' &&
                    !rec.undoneByTxId &&
                    Array.isArray(rec.closureIds) &&
                    rec.closureIds.some((id) => String(id || '').toLowerCase() === cidLow)
                );
              for (const cid of closureIds) {
                const low = cid.toLowerCase();
                if (meta.rehomeFloorBySession && !activeTxForCid(low)) {
                  delete meta.rehomeFloorBySession[low];
                }
              }
              for (const rec of meta.rehomeTransactions || []) {
                if (rec && rec.txId === txId) rec.undoneByTxId = undoTxId;
              }
            },
            options
          );
          await runPostRehomeCacheInvalidations({
            closureIds,
            targetProject: origSourceProject,
            dirs,
            lsApi,
            options
          });
          return {
            ok: true,
            undoMode: 'U1_PRISTINE',
            undoTxId,
            restoredIds: closureIds,
            preservedNewTurns: 0,
            verifyReport:
              u1VerifyResults.length > 0
                ? u1VerifyResults
                : [{ ok: !rbRes.summarySyncFailed, summarySyncPending: rbRes.summarySyncFailed }]
          };
        }

        // Mode U2_COMPENSATING: user sent new turns after rehome -> forward compensating rehome back to
        // original source project (preserving 100% of new steps), re-running safety/trust/cold gates!
        if (!origSourceProject) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_TARGET_NOT_FOUND,
            `Original source project ${journal.sourceProjectId} no longer exists for compensating undo`
          );
        }
        const reverseTrust = await evaluateTrustMonotonicity(
          curTargetProject,
          origSourceProject,
          lsApi
        );
        if (!reverseTrust.allowedInPlace) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION,
            `Compensating undo blocked by trust monotonicity (${reverseTrust.reason})`
          );
        }

        const compVaultDir = path.join(dirs.vaultRoot, undoTxId);
        const compRes = await InPlaceSqliteProtoDriver.execute({
          txId: undoTxId,
          closureIds,
          targetProjectId: origSourceProject.id,
          workspaceTargets: origSourceProject.workspaceTargets,
          isOutsideOfProject: origSourceProject.isOutsideOfProject,
          agDir: dirs.agDir,
          vaultTxDir: compVaultDir,
          lsApi,
          writeJournal: (patch) =>
            writeJournalFileSync(
              compVaultDir,
              {
                txId: undoTxId,
                lane: 'B',
                compensatesTxId: txId,
                rootCascadeId: journal.rootCascadeId,
                closureIds,
                sourceProjectId: journal.targetProjectId,
                targetProjectId: origSourceProject.id,
                targetWorkspaceUris: origSourceProject.workspaceUris,
                createdAt: new Date().toISOString(),
                undoneByTxId: null,
                ...patch
              },
              fsImpl
            ),
          options
        });

        if (!compRes.ok) {
          return makeRehomeFail(
            compRes.code || REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
            compRes.error,
            {
              undoTxId,
              rollback: compRes.rollback
            }
          );
        }

        // Swap quarantine roots (new active = origSource, former = target) and bump project-memory floor.
        const swapFormerRoots = curTargetProject
          ? curTargetProject.workspaceTargets.map((w) => w.canonicalRealPath)
          : journal.targetWorkspaceRoots || [];
        const swapActiveRoots = origSourceProject.workspaceTargets.map((w) => w.canonicalRealPath);
        const nowIso = new Date().toISOString();
        const newFloorMs = Date.now();

        writeQuarantineEntriesSync(
          dirs.autoGuardStateDir,
          (doc) => {
            for (const cid of closureIds) {
              if (swapFormerRoots.length > 0) {
                doc.entries[cid.toLowerCase()] = {
                  txId: undoTxId,
                  formerWorkspaceRoots: swapFormerRoots,
                  activeWorkspaceRoots: swapActiveRoots,
                  createdAt: nowIso,
                  liftedAt: null,
                  liftedReason: null
                };
              } else {
                delete doc.entries[cid.toLowerCase()];
              }
            }
          },
          fsImpl
        );

        writeJournalFileSync(vaultTxDir, { ...journal, undoneByTxId: undoTxId }, fsImpl);
        await updateBatchMetaForRehome(
          dirs,
          (meta) => {
            meta.rehomeFloorBySession = meta.rehomeFloorBySession || {};
            for (const cid of closureIds) {
              meta.rehomeFloorBySession[cid.toLowerCase()] = newFloorMs;
            }
            for (const rec of meta.rehomeTransactions || []) {
              if (rec && rec.txId === txId) rec.undoneByTxId = undoTxId;
            }
          },
          options
        );

        await runPostRehomeCacheInvalidations({
          closureIds,
          targetProject: origSourceProject,
          dirs,
          lsApi,
          options
        });

        return {
          ok: true,
          undoMode: 'U2_COMPENSATING',
          undoTxId,
          restoredIds: closureIds,
          preservedNewTurns: totalNewTurns,
          verifyReport: compRes.verifyReport
        };
      },
      { ...options, txId: undoTxId }
    );
  } catch (err) {
    return makeRehomeFail(
      err?.code || REHOME_ERRORS.ERR_REHOME_LOCK_BUSY,
      err?.message || String(err)
    );
  }
}

async function handleRehomeQuarantineLift(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const fsImpl = options.fs || fs;
  const sessionId = String(payload.sessionId || payload.cascadeId || '').trim();
  if (!sessionId) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      'sessionId is required to lift quarantine'
    );
  }
  const cidLower = sessionId.toLowerCase();
  const liftedAt = new Date().toISOString();
  const reason = String(payload.reason || 'user_explicit_lift')
    .trim()
    .slice(0, 200);
  let existed = false;

  writeQuarantineEntriesSync(
    dirs.autoGuardStateDir,
    (doc) => {
      if (doc.entries[cidLower]) {
        existed = true;
        doc.entries[cidLower].liftedAt = liftedAt;
        doc.entries[cidLower].liftedReason = reason;
      }
    },
    fsImpl
  );

  return {
    ok: true,
    sessionId,
    existed,
    liftedAt,
    reason
  };
}

function isRehomeActionName(rawAction) {
  const act = String(rawAction || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return (
    act === 'rehome_status' ||
    act === 'rehome_list_projects' ||
    act === 'rehome_preflight' ||
    act === 'rehome_commit' ||
    act === 'rehome_undo' ||
    act === 'rehome_quarantine_lift'
  );
}

function isLegacyMigrateActionName(rawAction) {
  const act = String(rawAction || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  return (
    act === 'migrate' ||
    act === 'migrate_project' ||
    act === 'batch_migrate' ||
    act === 'batch_migrate_project'
  );
}

async function dispatchRehomeAction(payload = {}, options = {}) {
  const req = payload && typeof payload === 'object' ? payload : {};
  const action = String(req.action || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (isLegacyMigrateActionName(action)) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_LEGACY_MIGRATE_DEPRECATED,
      'Legacy brain/<id>/workspace.json migration has been deprecated; use rehome_preflight and rehome_commit instead.'
    );
  }
  switch (action) {
    case 'rehome_status':
      return await handleRehomeStatus(req, options);
    case 'rehome_list_projects':
      return await handleRehomeListProjects(req, options);
    case 'rehome_preflight':
      return await handleRehomePreflight(req, options);
    case 'rehome_commit':
      return await handleRehomeCommit(req, options);
    case 'rehome_undo':
      return await handleRehomeUndo(req, options);
    case 'rehome_quarantine_lift':
      return await handleRehomeQuarantineLift(req, options);
    default:
      return makeRehomeFail(
        'ERR_REHOME_UNSUPPORTED_ACTION',
        `Unsupported rehome action: ${req.action || ''}`
      );
  }
}

function resolveLsBinaryFingerprint(options = {}) {
  if (
    typeof options.lsBinarySha256 === 'string' &&
    options.lsBinarySha256.trim() &&
    options.lsBinarySha256 !== 'unknown'
  ) {
    return options.lsBinarySha256.trim();
  }
  if (cachedLsBinaryFingerprint) return cachedLsBinaryFingerprint;
  const candidates = [];
  const resPath =
    typeof process.resourcesPath === 'string' && process.resourcesPath ? process.resourcesPath : '';
  if (process.platform === 'win32') {
    if (resPath) candidates.push(path.join(resPath, 'bin', 'language_server.exe'));
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(
      path.join(localAppData, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe')
    );
  } else if (process.platform === 'darwin') {
    if (resPath) candidates.push(path.join(resPath, 'bin', 'language_server'));
    candidates.push('/Applications/Antigravity.app/Contents/Resources/bin/language_server');
  } else {
    if (resPath) candidates.push(path.join(resPath, 'bin', 'language_server'));
    candidates.push('/opt/antigravity/resources/bin/language_server');
  }
  for (const binPath of candidates) {
    try {
      if (!binPath || !fs.existsSync(binPath)) continue;
      const st = fs.statSync(binPath);
      if (!st || !st.isFile()) continue;
      // Fast deterministic fingerprint combining path, size, mtimeMs, and first 64KB header hash.
      const fd = fs.openSync(binPath, 'r');
      try {
        const buf = Buffer.allocUnsafe(Math.min(65536, st.size));
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        const h = crypto
          .createHash('sha256')
          .update(`${st.size}:${Math.trunc(st.mtimeMs)}:`)
          .update(buf.subarray(0, bytesRead))
          .digest('hex');
        cachedLsBinaryFingerprint = h;
        return h;
      } finally {
        try {
          fs.closeSync(fd);
        } catch {}
      }
    } catch {}
  }
  return 'unknown';
}

function clearPreflightTokensForTest() {
  preflightTokenStore.clear();
}

function clearClosureParentCacheForTest() {
  convParentMetaCache.clear();
}

module.exports = {
  REHOME_ERRORS,
  REHOME_QUARANTINE_FILENAME,
  TOKEN_TTL_MS,
  resolveRehomeDirs,
  resolveLsBinaryFingerprint,
  listRegisteredProjects,
  computePermissionGrantTrustLevel,
  evaluateTrustMonotonicity,
  computeSessionClosure,
  probePresenceLockState,
  probeSessionWarmthAndIdle,
  shouldQuarantineDraftText,
  reconcilePendingRehomeJournals,
  pruneRehomeVaultLru,
  isRehomeActionName,
  isLegacyMigrateActionName,
  syncNativeConversationArchiveState,
  handleRehomeStatus,
  handleRehomeListProjects,
  handleRehomePreflight,
  handleRehomeCommit,
  handleRehomeUndo,
  handleRehomeQuarantineLift,
  dispatchRehomeAction,
  clearPreflightTokensForTest,
  clearClosureParentCacheForTest
};
