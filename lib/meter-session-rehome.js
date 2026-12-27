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
  normalizePathSlashesForCompare,
  encodeJetboxDeleteSummaryRequest
} = require('./proto-patch');
const {
  HANDOFF_BRIEF_MAX_BYTES,
  assertSafeUuid,
  assertPathWithinRootNoSymlinkSync,
  resolveSafeConvDbPath,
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
const REHOME_TX_ID_RE = /^rh_[a-zA-Z0-9_-]{3,80}$/;
const SAFE_BACKUP_FILE_RE = /^[a-zA-Z0-9_-]{1,80}\.vacuum\.sqlite$/i;
const QUARANTINE_STATE_FILENAME = 'session_quarantine_v1.json';
const RELATIVE_CMD_PATH_RE = /(?:^|[\s"'`(=])(?:\.\.?[\\/])/;
const MAX_CLOSURE_PARENT_CACHE_ENTRIES = 4096;

const preflightTokenStore = new Map();
const convParentMetaCache = new Map();
const activeInFlightTxIds = new Set();
let cachedLsBinaryFingerprint = null;

function isValidRehomeTxId(rawTxId) {
  const s = String(rawTxId || '').trim();
  return Boolean(s && REHOME_TX_ID_RE.test(s) && path.basename(s) === s);
}

function resolveSafeVaultTxDir(vaultRoot, txId, fsImpl = fs) {
  if (!isValidRehomeTxId(txId)) return '';
  try {
    return assertPathWithinRootNoSymlinkSync(
      vaultRoot,
      path.join(vaultRoot, String(txId).trim()),
      fsImpl
    );
  } catch {
    return '';
  }
}

function resolveSafeBackupFilePath(txDir, backupFile, fsImpl = fs) {
  const f = String(backupFile || '').trim();
  if (!f || !SAFE_BACKUP_FILE_RE.test(f) || path.basename(f) !== f) return '';
  try {
    return assertPathWithinRootNoSymlinkSync(txDir, path.join(txDir, f), fsImpl);
  } catch {
    return '';
  }
}

function computeDirectoryBytesNoSymlinkSync(dirPath, fsImpl = fs, depth = 0) {
  if (!dirPath || depth > 24) return 0;
  let rootSt = null;
  try {
    rootSt = fsImpl.lstatSync(dirPath);
  } catch {
    return 0;
  }
  if (!rootSt || rootSt.isSymbolicLink() || !rootSt.isDirectory()) return 0;
  let total = 0;
  let entries = [];
  try {
    entries = fsImpl.readdirSync(dirPath);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const child = path.join(dirPath, name);
    let st = null;
    try {
      st = fsImpl.lstatSync(child);
    } catch {
      continue;
    }
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      total += computeDirectoryBytesNoSymlinkSync(child, fsImpl, depth + 1);
    } else if (st.isFile()) {
      total += Number(st.size || 0);
    }
  }
  return total;
}

function resolveSharedStorageVaultRoot(dirs, options = {}) {
  try {
    const storageStatsMod = require('./meter-session-storage-stats');
    if (storageStatsMod && typeof storageStatsMod.resolveVaultRootDir === 'function') {
      const resolved = storageStatsMod.resolveVaultRootDir(
        {
          stateDir: dirs.stateDir,
          homeDir: dirs.homeDir,
          appDataDirs: [dirs.agDir],
          vaultRoot: options.storageVaultRoot
        },
        dirs.agDir
      );
      if (resolved) return path.resolve(resolved);
    }
  } catch {}
  return path.join(dirs.stateDir, 'storage_reclaim_vault');
}

function readStorageQuarantinedSessionIdSetSync(dirs, options = {}) {
  const fsImpl = options.fs || fs;
  const candidateFiles = [];
  const seenFiles = new Set();
  const addFile = (fp) => {
    if (!fp) return;
    const resolved = path.resolve(fp);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seenFiles.has(key)) return;
    seenFiles.add(key);
    candidateFiles.push(resolved);
  };
  try {
    const storageStatsMod = require('./meter-session-storage-stats');
    if (storageStatsMod && typeof storageStatsMod.resolveCacheFilePath === 'function') {
      const cacheFile = storageStatsMod.resolveCacheFilePath(
        { stateDir: dirs.stateDir, homeDir: dirs.homeDir, appDataDirs: [dirs.agDir] },
        dirs.agDir
      );
      if (cacheFile) addFile(path.join(path.dirname(cacheFile), QUARANTINE_STATE_FILENAME));
    }
  } catch {}
  addFile(path.join(dirs.stateDir, QUARANTINE_STATE_FILENAME));

  const out = new Set();
  for (const fp of candidateFiles) {
    try {
      const st = fsImpl.lstatSync(fp);
      if (!st || st.isSymbolicLink() || !st.isFile()) continue;
      const parsed = JSON.parse(fsImpl.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      for (const rec of Object.values(parsed)) {
        if (!rec || typeof rec !== 'object' || rec.restoredAt || rec.purgedAt) continue;
        const cid = String(rec.sessionId || '').trim();
        if (UUID_RE.test(cid)) out.add(cid.toLowerCase());
      }
    } catch {}
  }
  return out;
}

function detectAutoGuardHookInstallState(dirs, options = {}) {
  if (options.autoGuardHookInstalled !== undefined) {
    const installed = Boolean(options.autoGuardHookInstalled);
    return {
      autoGuardHookInstalled: installed,
      autoGuardHookStatus: installed ? 'enabled' : 'not_installed'
    };
  }
  try {
    const agMod = require('./meter-autoguard');
    if (agMod && typeof agMod.getAutoGuardStatus === 'function') {
      const st = agMod.getAutoGuardStatus({
        homeDir: dirs.homeDir,
        stateDir: dirs.autoGuardStateDir
      });
      if (st && typeof st === 'object') {
        return {
          autoGuardHookInstalled: Boolean(
            st.enabled === true && st.hookRegistered === true && st.scriptInstalled === true
          ),
          autoGuardHookStatus: String(st.status || 'not_installed')
        };
      }
    }
  } catch {}
  return { autoGuardHookInstalled: false, autoGuardHookStatus: 'unknown' };
}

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

  if (grants !== null && grants !== undefined && typeof grants !== 'object') {
    return { level: 3, label: 'unknown_fail_closed_high', unknownStructure: true };
  }

  let level = 1;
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
        continue;
      }
      if (k === 'permissionGrants' && v && typeof v === 'object') {
        const nestedFail = inspectGrantObject(v, depth + 1);
        if (nestedFail) return nestedFail;
        continue;
      }
      if (!KNOWN_ELEVATED_GRANT_KEYS.has(k)) {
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
    if (UUID_RE.test(cid)) ids.push(cid);
  }
  return ids;
}

async function computeSessionClosure(rootCascadeId, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  const safeRootId = assertSafeUuid(rootCascadeId, 'rootCascadeId');
  const summariesDbPath = path.join(dirs.agDir, 'conversation_summaries.db');
  const convDir = path.join(dirs.agDir, 'conversations');
  const annDir = path.join(dirs.agDir, 'annotations');

  const childrenByParent = new Map();
  const parentByChild = new Map();
  const addEdge = (parentId, childId, source) => {
    const p = String(parentId || '').trim();
    const c = String(childId || '').trim();
    if (!UUID_RE.test(p) || !UUID_RE.test(c) || p.toLowerCase() === c.toLowerCase()) return;
    const pKey = p.toLowerCase();
    const cKey = c.toLowerCase();
    if (!childrenByParent.has(pKey)) childrenByParent.set(pKey, new Map());
    childrenByParent.get(pKey).set(cKey, { id: c, source });
    if (!parentByChild.has(cKey)) parentByChild.set(cKey, { id: p, source });
  };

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
    if (r.conversationId && UUID_RE.test(r.conversationId)) {
      summaryRowsByLower.set(r.conversationId.toLowerCase(), r);
    }
  }
  for (const e of relRes?.edges || []) {
    addEdge(e.parent, e.child, e.source);
  }

  const rootLower = safeRootId.toLowerCase();

  const scannedDbLowers = new Set();
  const scanDbParentBatch = async (candidateEntries) => {
    const uncachedItems = [];
    for (const entry of candidateEntries) {
      const cid = entry.cascadeId;
      const dbPath = entry.dbPath;
      if (!UUID_RE.test(cid)) continue;
      const cidLower = cid.toLowerCase();
      if (scannedDbLowers.has(cidLower)) continue;
      scannedDbLowers.add(cidLower);
      let sig = '';
      try {
        assertPathWithinRootNoSymlinkSync(convDir, dbPath, fsImpl);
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
      assertPathWithinRootNoSymlinkSync(dirs.agDir, convDir, fsImpl);
      dbFiles = fsImpl.readdirSync(convDir).filter((f) => f.endsWith('.db'));
    } catch {
      dbFiles = [];
    }
    const hasSummaryIndex = summaryRowsByLower.size > 0;
    const candidates = [];
    for (const fileName of dbFiles) {
      const cid = fileName.slice(0, -3);
      if (!UUID_RE.test(cid)) continue;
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
  const rootDbPath = resolveSafeConvDbPath(dirs.agDir, safeRootId, fsImpl);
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
      if (
        !rootParentInfo &&
        parsed.parentConversationId &&
        UUID_RE.test(parsed.parentConversationId)
      ) {
        parentByChild.set(rootLower, { id: parsed.parentConversationId, source: 'conv_db_f5' });
      }
    } catch {}
  }

  const effectiveParent = parentByChild.get(rootLower) || null;
  const parentDbExists = Boolean(
    effectiveParent &&
      UUID_RE.test(effectiveParent.id) &&
      fsImpl.existsSync(path.join(convDir, `${effectiveParent.id}.db`))
  );
  const isSubagentWithLiveParent = Boolean((nestingDepth > 0 || effectiveParent) && parentDbExists);

  const visited = new Set([rootLower]);
  const queue = [safeRootId];
  const closureIds = [];
  const edges = [];

  while (queue.length > 0) {
    const curId = queue.shift();
    if (!UUID_RE.test(curId)) continue;
    closureIds.push(curId);
    const curLower = curId.toLowerCase();

    const pbtxtPath = path.join(annDir, `${curId}.pbtxt`);
    if (fsImpl.existsSync(pbtxtPath)) {
      try {
        assertPathWithinRootNoSymlinkSync(dirs.agDir, annDir, fsImpl);
        assertPathWithinRootNoSymlinkSync(annDir, pbtxtPath, fsImpl);
        const pbtxt = fsImpl.readFileSync(pbtxtPath, 'utf8');
        const extraToScan = [];
        for (const sqId of parseSideQuestionIdsFromPbtxt(pbtxt)) {
          if (!UUID_RE.test(sqId)) continue;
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
    rootCascadeId: safeRootId,
    closureIds,
    edges,
    nestingDepth,
    parentId: effectiveParent ? effectiveParent.id : '',
    parentDbExists,
    isSubagentWithLiveParent,
    summaryRowsByLower
  };
}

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

async function probeSessionWarmthAndIdle(closureIds, lsApi, dirs, options = {}) {
  const fsImpl = options.fs || fs;
  let allTrajectories = null;
  let lsProbeFailed = false;
  let lsProbeError = '';
  if (!lsApi || typeof lsApi.call !== 'function') {
    lsProbeFailed = true;
    lsProbeError = 'ls_api_unavailable';
  } else {
    try {
      allTrajectories = await lsApi.call('GetAllCascadeTrajectories', {});
      if (
        !allTrajectories ||
        typeof allTrajectories !== 'object' ||
        !allTrajectories.trajectorySummaries ||
        typeof allTrajectories.trajectorySummaries !== 'object' ||
        Array.isArray(allTrajectories.trajectorySummaries)
      ) {
        lsProbeFailed = true;
        lsProbeError = 'ls_trajectory_summaries_missing';
      }
    } catch (err) {
      lsProbeFailed = true;
      lsProbeError = err?.message || 'ls_probe_failed';
    }
  }
  const summaries =
    !lsProbeFailed && allTrajectories?.trajectorySummaries
      ? allTrajectories.trajectorySummaries
      : {};

  let allIdle = !lsProbeFailed;
  const nonIdleIds = [];
  let warmthHint = 'cold';
  const warmthSignals = [];
  if (lsProbeFailed) {
    warmthSignals.push({
      cascadeId: closureIds[0] || '',
      signal: 'ls_probe_failed',
      reason: lsProbeError
    });
  }
  if (options.isActiveInRenderer === true && closureIds.length > 0) {
    warmthHint = 'warm';
    warmthSignals.push({ cascadeId: closureIds[0], signal: 'renderer_active_session' });
  }

  for (const cid of closureIds) {
    const entry = summaries[cid] || summaries[cid.toLowerCase()] || null;
    const rawStatus = entry?.status;
    const statusStr = typeof rawStatus === 'string' ? rawStatus.toUpperCase() : '';
    const isTerminalOrIdleStr =
      /(?:IDLE|COMPLETED|FINISHED|DONE|STOPPED|CANCELED|CANCELLED|ERROR|FAILED)/.test(statusStr);
    const isActiveStr =
      !isTerminalOrIdleStr &&
      /(?:RUNNING|EXECUTING|STREAMING|ACTIVE|GENERATING|THINKING|PENDING|WAITING|IN_PROGRESS|BUSY)/.test(
        statusStr
      );
    const isActiveNum =
      typeof rawStatus === 'number' &&
      Number.isFinite(rawStatus) &&
      rawStatus > 0 &&
      rawStatus !== 1 &&
      rawStatus !== 3;
    const running =
      isActiveStr ||
      isActiveNum ||
      entry?.isRunning === true ||
      entry?.streaming === true ||
      entry?.isGenerating === true;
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
    lsProbeFailed,
    lsProbeError,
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
  const brainRoot = path.join(path.resolve(dirs.agDir), 'brain');
  for (const rawCid of closureIds) {
    const cid = String(rawCid || '').trim();
    if (!UUID_RE.test(cid)) continue;
    let brainDir = '';
    try {
      assertPathWithinRootNoSymlinkSync(dirs.agDir, brainRoot, fsImpl);
      brainDir = assertPathWithinRootNoSymlinkSync(brainRoot, path.join(brainRoot, cid), fsImpl);
    } catch {
      continue;
    }
    if (!fsImpl.existsSync(brainDir)) continue;
    for (const fileName of LEGACY_PLUGIN_FAKE_BINDING_FILES) {
      let fullPath = '';
      try {
        fullPath = assertPathWithinRootNoSymlinkSync(
          brainDir,
          path.join(brainDir, fileName),
          fsImpl
        );
      } catch {
        continue;
      }
      if (!fsImpl.existsSync(fullPath)) continue;
      const parsed = readJsonFileSafe(fullPath, fsImpl);
      const isLegacyPluginFake = Boolean(
        parsed &&
          typeof parsed === 'object' &&
          typeof parsed.migratedAt === 'string' &&
          Object.hasOwn(parsed, 'previousProjectUri')
      );
      if (!isLegacyPluginFake) continue;
      try {
        const backupFile = `${cid.toLowerCase()}_${fileName}`;
        const legacyDir = assertPathWithinRootNoSymlinkSync(
          vaultTxDir,
          path.join(vaultTxDir, 'legacy_bindings'),
          fsImpl
        );
        const backupDest = assertPathWithinRootNoSymlinkSync(
          legacyDir,
          path.join(legacyDir, backupFile),
          fsImpl
        );
        fsImpl.mkdirSync(legacyDir, { recursive: true });
        fsImpl.copyFileSync(fullPath, backupDest);
        fsImpl.unlinkSync(fullPath);
        cleaned.push({ cascadeId: cid, fileName, backupFile, backupPath: backupDest });
      } catch {}
    }
  }
  return cleaned;
}

function restoreLegacyPluginFakeBindings(cleanedLegacyBindings, dirs, vaultTxDir, fsImpl = fs) {
  const restored = [];
  if (!Array.isArray(cleanedLegacyBindings) || cleanedLegacyBindings.length === 0) return restored;
  const brainRoot = path.join(path.resolve(dirs.agDir), 'brain');
  let legacyDir = '';
  try {
    legacyDir = assertPathWithinRootNoSymlinkSync(
      vaultTxDir,
      path.join(vaultTxDir, 'legacy_bindings'),
      fsImpl
    );
  } catch {
    return restored;
  }
  for (const rec of cleanedLegacyBindings) {
    const cid = String(rec?.cascadeId || '').trim();
    const fileName = String(rec?.fileName || '').trim();
    if (!UUID_RE.test(cid) || !LEGACY_PLUGIN_FAKE_BINDING_FILES.includes(fileName)) continue;
    const expectedBackupFile = `${cid.toLowerCase()}_${fileName}`;
    try {
      const backupSrc = assertPathWithinRootNoSymlinkSync(
        legacyDir,
        path.join(legacyDir, expectedBackupFile),
        fsImpl
      );
      if (!fsImpl.existsSync(backupSrc)) continue;
      assertPathWithinRootNoSymlinkSync(dirs.agDir, brainRoot, fsImpl);
      const brainDir = assertPathWithinRootNoSymlinkSync(
        brainRoot,
        path.join(brainRoot, cid),
        fsImpl
      );
      fsImpl.mkdirSync(brainDir, { recursive: true });
      const targetPath = assertPathWithinRootNoSymlinkSync(
        brainDir,
        path.join(brainDir, fileName),
        fsImpl
      );
      fsImpl.copyFileSync(backupSrc, targetPath);
      restored.push({ cascadeId: cid, fileName });
    } catch {}
  }
  return restored;
}

function checkDiskSpaceForRehome(targetRoots, estimatedBackupBytes, options = {}) {
  const minReserve = Number.isFinite(Number(options.minFreeDiskBytes))
    ? Number(options.minFreeDiskBytes)
    : DEFAULT_DISK_RESERVE_BYTES;
  const requiredBytes = Math.max(0, Number(estimatedBackupBytes) || 0) * 3 + minReserve;
  const statfsFn = typeof options.statfsSync === 'function' ? options.statfsSync : fs.statfsSync;
  if (typeof statfsFn !== 'function') {
    return { ok: true, freeBytes: null, requiredBytes, checkedPaths: [] };
  }
  const rawRoots = Array.isArray(targetRoots) ? targetRoots : [targetRoots];
  const checkedPaths = [];
  let minFreeBytes = null;
  for (const rawRoot of rawRoots) {
    const cleanRoot = String(rawRoot || '').trim();
    if (!cleanRoot) continue;
    try {
      let probePath = path.resolve(cleanRoot);
      while (probePath && !fs.existsSync(probePath)) {
        const parent = path.dirname(probePath);
        if (!parent || parent === probePath) break;
        probePath = parent;
      }
      checkedPaths.push(probePath);
      const stat = statfsFn(probePath);
      const freeBytes = Number(stat.bavail) * Number(stat.bsize);
      if (Number.isFinite(freeBytes)) {
        minFreeBytes = minFreeBytes === null ? freeBytes : Math.min(minFreeBytes, freeBytes);
        if (freeBytes < requiredBytes) {
          return { ok: false, failedPath: probePath, freeBytes, requiredBytes, checkedPaths };
        }
      }
    } catch {}
  }
  return { ok: true, freeBytes: minFreeBytes, requiredBytes, checkedPaths };
}

function readJournalFile(vaultRoot, txId, fsImpl = fs) {
  const txDir = resolveSafeVaultTxDir(vaultRoot, txId, fsImpl);
  if (!txDir) return null;
  let filePath = '';
  try {
    filePath = assertPathWithinRootNoSymlinkSync(txDir, path.join(txDir, 'journal.json'), fsImpl);
  } catch {
    return null;
  }
  const parsed = readJsonFileSafe(filePath, fsImpl);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    String(parsed.txId || '').trim() !== String(txId).trim()
  ) {
    return null;
  }
  return parsed;
}

function listAllJournals(vaultRoot, fsImpl = fs) {
  if (!fsImpl.existsSync(vaultRoot)) return [];
  let dirs = [];
  try {
    const st = fsImpl.lstatSync(vaultRoot);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return [];
    dirs = fsImpl.readdirSync(vaultRoot);
  } catch {
    return [];
  }
  const journals = [];
  for (const name of dirs) {
    if (!isValidRehomeTxId(name)) continue;
    const j = readJournalFile(vaultRoot, name, fsImpl);
    if (j && j.txId === name) journals.push(j);
  }
  journals.sort((a, b) => Date.parse(b.createdAt || '') - Date.parse(a.createdAt || ''));
  return journals;
}

function writeJournalFileSync(vaultTxDir, journalDoc, fsImpl = fs) {
  fsImpl.mkdirSync(vaultTxDir, { recursive: true });
  const journalPath = assertPathWithinRootNoSymlinkSync(
    vaultTxDir,
    path.join(vaultTxDir, 'journal.json'),
    fsImpl
  );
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

  for (const j of journals) {
    const txDir = resolveSafeVaultTxDir(vaultRoot, j.txId, fsImpl);
    if (!txDir) continue;
    for (const item of j.items || []) {
      const snapPath = resolveSafeBackupFilePath(txDir, item?.backupFile, fsImpl);
      if (!snapPath || !fsImpl.existsSync(snapPath)) continue;
      const ageMs = nowMs - (Date.parse(j.createdAt || '') || nowMs);
      if (ageMs > maxAgeMs) {
        try {
          const st = fsImpl.lstatSync(snapPath);
          if (st && !st.isSymbolicLink() && st.isFile()) {
            fsImpl.unlinkSync(snapPath);
            prunedSnapshots += 1;
          }
        } catch {}
      }
    }
  }

  const entriesWithSize = [];
  let totalBytes = 0;
  for (const j of journals) {
    const txDir = resolveSafeVaultTxDir(vaultRoot, j.txId, fsImpl);
    if (!txDir) continue;
    let txBytes = 0;
    try {
      for (const f of fsImpl.readdirSync(txDir)) {
        const fp = path.join(txDir, f);
        try {
          const st = fsImpl.lstatSync(fp);
          if (st && !st.isSymbolicLink() && st.isFile()) txBytes += st.size;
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
        const snapPath = resolveSafeBackupFilePath(e.txDir, item?.backupFile, fsImpl);
        if (!snapPath || !fsImpl.existsSync(snapPath)) continue;
        try {
          const st = fsImpl.lstatSync(snapPath);
          if (!st || st.isSymbolicLink() || !st.isFile()) continue;
          const sz = st.size;
          fsImpl.unlinkSync(snapPath);
          totalBytes = Math.max(0, totalBytes - sz);
          prunedSnapshots += 1;
        } catch {}
      }
      if (e.journal.state === 'ROLLED_BACK' && totalBytes > maxBytes) {
        const verifiedDir = resolveSafeVaultTxDir(vaultRoot, e.journal.txId, fsImpl);
        if (!verifiedDir) continue;
        try {
          const dirSt = fsImpl.lstatSync(verifiedDir);
          if (dirSt && !dirSt.isSymbolicLink() && dirSt.isDirectory()) {
            fsImpl.rmSync(verifiedDir, { recursive: true, force: true });
            totalBytes = Math.max(0, totalBytes - e.txBytes);
            prunedDirs += 1;
          }
        } catch {}
      }
    }
  }

  return { prunedSnapshots, prunedDirs };
}

async function cleanupOrphanB2CloneArtifacts(sessionIds, dirs, lsApi, fsImpl = fs) {
  for (const rawId of Array.isArray(sessionIds) ? sessionIds : []) {
    const cid = String(rawId || '').trim();
    if (!UUID_RE.test(cid)) continue;
    try {
      const dbPath = resolveSafeConvDbPath(dirs.agDir, cid, fsImpl);
      for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
        try {
          const st = fsImpl.lstatSync(p);
          if (st && !st.isSymbolicLink() && st.isFile()) fsImpl.unlinkSync(p);
        } catch {}
      }
    } catch {}
    try {
      const annRoot = path.join(path.resolve(dirs.agDir), 'annotations');
      const annPath = assertPathWithinRootNoSymlinkSync(
        annRoot,
        path.join(annRoot, `${cid}.pbtxt`),
        fsImpl
      );
      const st = fsImpl.lstatSync(annPath);
      if (st && !st.isSymbolicLink() && st.isFile()) fsImpl.unlinkSync(annPath);
    } catch {}
    try {
      const chapRoot = path.join(path.resolve(dirs.agDir), 'chapter_titles');
      const chapPath = assertPathWithinRootNoSymlinkSync(
        chapRoot,
        path.join(chapRoot, `${cid}.pb`),
        fsImpl
      );
      const st = fsImpl.lstatSync(chapPath);
      if (st && !st.isSymbolicLink() && st.isFile()) fsImpl.unlinkSync(chapPath);
    } catch {}
    try {
      const brainRoot = path.join(path.resolve(dirs.agDir), 'brain');
      const brainDir = assertPathWithinRootNoSymlinkSync(
        brainRoot,
        path.join(brainRoot, cid),
        fsImpl
      );
      const st = fsImpl.lstatSync(brainDir);
      if (st && !st.isSymbolicLink() && st.isDirectory()) {
        fsImpl.rmSync(brainDir, { recursive: true, force: true });
      }
    } catch {}
    if (lsApi && typeof lsApi.callBinary === 'function') {
      try {
        await lsApi.callBinary('JetboxDeleteSummary', encodeJetboxDeleteSummaryRequest(cid));
      } catch {}
    }
  }
}

async function reconcilePendingRehomeJournals({ lsApi, dirs, canaryVerdict, options = {} }) {
  const fsImpl = options.fs || fs;
  const runBody = async () => {
    const journals = listAllJournals(dirs.vaultRoot, fsImpl);
    const reconciled = [];

    for (const j of journals) {
      if (activeInFlightTxIds.has(j.txId)) continue;
      const vaultTxDir = resolveSafeVaultTxDir(dirs.vaultRoot, j.txId, fsImpl);
      if (!vaultTxDir) continue;

      if (j.state === 'ROLLBACK_PENDING_SUMMARY_SYNC') {
        if (lsApi && typeof lsApi.callBinary === 'function') {
          const rbRes = await InPlaceSqliteProtoDriver.rollbackItems({
            items: j.items || [],
            lsApi,
            agDir: dirs.agDir,
            options
          });
          const nextState = rbRes.summarySyncFailed
            ? 'ROLLBACK_PENDING_SUMMARY_SYNC'
            : 'ROLLED_BACK';
          writeJournalFileSync(vaultTxDir, { ...j, state: nextState }, fsImpl);
          reconciled.push({ txId: j.txId, prevState: j.state, nextState });
        }
        continue;
      }

      if (j.state === 'PREPARED' && j.lane === 'B2') {
        const orphanIds = [
          j.newSessionId,
          ...(Array.isArray(j.preallocatedSubagentIds) ? j.preallocatedSubagentIds : []),
          ...(Array.isArray(j.clonedSubagentIds)
            ? j.clonedSubagentIds.map((s) => s?.newCascadeId || s)
            : [])
        ].filter((id) => UUID_RE.test(String(id || '').trim()));
        await cleanupOrphanB2CloneArtifacts(orphanIds, dirs, lsApi, fsImpl);
        writeJournalFileSync(
          vaultTxDir,
          { ...j, state: 'ROLLED_BACK', reconcileReason: 'b2_prepared_crash_cleanup' },
          fsImpl
        );
        reconciled.push({ txId: j.txId, prevState: 'PREPARED', nextState: 'ROLLED_BACK' });
        continue;
      }

      if (j.state === 'PREPARED') {
        let mustManualReconcile = Boolean(canaryVerdict && canaryVerdict.ok === false);
        const safeItems = [];
        if (!mustManualReconcile) {
          for (const item of j.items || []) {
            let safeDbPath = '';
            try {
              safeDbPath = resolveSafeConvDbPath(dirs.agDir, item?.cascadeId, fsImpl);
              if (item?.dbPath) {
                const declaredNorm = path.resolve(String(item.dbPath));
                const expectedNorm = path.resolve(safeDbPath);
                const samePath =
                  process.platform === 'win32'
                    ? declaredNorm.toLowerCase() === expectedNorm.toLowerCase()
                    : declaredNorm === expectedNorm;
                if (!samePath) {
                  mustManualReconcile = true;
                  break;
                }
              }
            } catch {
              mustManualReconcile = true;
              break;
            }
            if (!fsImpl.existsSync(safeDbPath)) {
              mustManualReconcile = true;
              break;
            }
            try {
              const cur = await executeSqliteTask(
                { op: 'inspect_conv_db', dbPath: safeDbPath },
                options
              );
              const preMax = Number(item.postCommit?.maxStepIdx ?? -1);
              const preCnt = Number(item.postCommit?.stepCount ?? 0);
              if (cur.maxStepIdx > preMax || cur.stepCount > preCnt) {
                mustManualReconcile = true;
                break;
              }
              safeItems.push({ ...item, dbPath: safeDbPath });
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
                  : 'post_crash_steps_diverged_or_unsafe_path'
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
            items: safeItems,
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
  };

  if (options.alreadyLocked === true) {
    return await runBody();
  }
  try {
    return await withRehomeLocks([], dirs, runBody, {
      ...options,
      skipCollectorLease: true
    });
  } catch (err) {
    if (err && err.code === REHOME_ERRORS.ERR_REHOME_LOCK_BUSY) {
      return [];
    }
    throw err;
  }
}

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
  const sharedStorageVaultRoot = resolveSharedStorageVaultRoot(dirs, options);
  const resolvedRehomeVault = path.resolve(String(dirs.vaultRoot || ''));
  const resolvedSharedVault = path.resolve(String(sharedStorageVaultRoot || ''));
  const sameVaultRoot =
    process.platform === 'win32'
      ? resolvedRehomeVault.toLowerCase() === resolvedSharedVault.toLowerCase()
      : resolvedRehomeVault === resolvedSharedVault;

  const storageVaultLock = await storageStatsMod.acquireVaultOperationLock(
    fsp,
    resolvedSharedVault,
    { op: 'reclaim', txId: options.txId || null },
    { createVaultDir: true }
  );
  if (!storageVaultLock || !storageVaultLock.acquired) {
    const err = new Error(
      'Another storage cleanup or rehome operation is currently holding the shared cross-process lock'
    );
    err.code = REHOME_ERRORS.ERR_REHOME_LOCK_BUSY;
    throw err;
  }

  let vaultLock = null;
  let collectorLease = null;
  try {
    if (!sameVaultRoot) {
      vaultLock = await storageStatsMod.acquireVaultOperationLock(
        fsp,
        resolvedRehomeVault,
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
    }
    if (options.skipCollectorLease !== true) {
      const acquireLeaseFn =
        typeof options.acquireCollectorPauseLease === 'function'
          ? options.acquireCollectorPauseLease
          : collectorMod.acquireCollectorPauseLease;
      collectorLease = await acquireLeaseFn(closureIds, {
        ttlMs: Number(options.collectorLeaseTtlMs) || 30000,
        drainTimeoutMs: Number(options.collectorDrainTimeoutMs) || 5000
      });
    }
    return await taskFn();
  } finally {
    try {
      collectorLease?.release?.();
    } catch {}
    try {
      await vaultLock?.release?.();
    } catch {}
    try {
      await storageVaultLock.release?.();
    } catch {}
  }
}

async function updateBatchMetaForRehome(dirs, mutateFn, options = {}) {
  const batchMod = require('./meter-session-batch');
  const fsImpl = options.fs || fs;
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
  const hookInstallState = detectAutoGuardHookInstallState(dirs, options);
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
    hookSessionScoped:
      options.hookSessionScoped !== undefined ? Boolean(options.hookSessionScoped) : true,
    autoGuardHookInstalled: hookInstallState.autoGuardHookInstalled,
    autoGuardHookStatus: hookInstallState.autoGuardHookStatus,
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

  const quarantinedSet = readStorageQuarantinedSessionIdSetSync(dirs, options);
  if (quarantinedSet.has(sessionId.toLowerCase())) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Session ${sessionId} is quarantined in the deletion vault and cannot be rehomed`,
      { quarantinedIds: [sessionId] }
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

  const closure = await computeSessionClosure(sessionId, dirs, options);
  if (closure.isSubagentWithLiveParent) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_SUBAGENT_ROOT_REQUIRED,
      `Subagent session ${sessionId} cannot be rehomed independently while parent ${closure.parentId} exists`,
      { parentId: closure.parentId }
    );
  }
  const quarantinedClosureIds = closure.closureIds.filter((cid) =>
    quarantinedSet.has(cid.toLowerCase())
  );
  if (quarantinedClosureIds.length > 0) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Session closure contains quarantined sessions in the deletion vault: ${quarantinedClosureIds.join(', ')}`,
      { quarantinedIds: quarantinedClosureIds }
    );
  }

  let rootDbPath = '';
  try {
    rootDbPath = resolveSafeConvDbPath(dirs.agDir, sessionId, fsImpl);
  } catch (pathErr) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      pathErr?.message || `Unsafe conversation database path: ${sessionId}`
    );
  }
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

  const targetNoLocalFolder = !targetProject.isOutsideOfProject && !targetProject.hasLocalFolders;

  const isActiveInRenderer = payload.isActiveInRenderer === true;
  const warmth = await probeSessionWarmthAndIdle(closure.closureIds, lsApi, dirs, {
    ...options,
    isActiveInRenderer
  });
  if (!warmth.allIdle) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_NOT_IDLE,
      warmth.lsProbeFailed
        ? `Unable to verify session idle status via Language Server (${warmth.lsProbeError})`
        : `Session closure has active running tasks: ${warmth.nonIdleIds.join(', ')}`,
      {
        nonIdleIds: warmth.nonIdleIds,
        ...(warmth.lsProbeFailed ? { lsProbeFailed: true, lsProbeError: warmth.lsProbeError } : {})
      }
    );
  }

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
      let cDb = '';
      try {
        cDb = resolveSafeConvDbPath(dirs.agDir, cid, fsImpl);
      } catch {
        continue;
      }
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

  const trustCheck = await evaluateTrustMonotonicity(sourceProject, targetProject, lsApi);

  const sourceRoots = [
    ...sourceProject.workspaceTargets.map((w) => w.canonicalRealPath),
    ...rootMeta.workspaces.map((w) => w.workspaceFolderAbsoluteUri).filter(Boolean)
  ];
  let stepsSchemaDrifted = false;
  let riskScan = null;
  try {
    riskScan = await executeSqliteTask(
      {
        op: 'scan_steps_risk',
        dbPath: rootDbPath,
        maxBytes: Number(options.riskScanMaxBytes) || 40 * 1024 * 1024,
        maxDurationMs: Number(options.riskScanMaxDurationMs) || 1500,
        sourceRoots
      },
      options
    );
  } catch (scanErr) {
    if (scanErr && scanErr.code === REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT) {
      stepsSchemaDrifted = true;
      riskScan = {
        ok: false,
        unknownSchema: true,
        timedOut: false,
        totalSteps: -1,
        userInputSteps: -1,
        oldPathHits: 0,
        writeToolHits: 0,
        credentialPatternHits: 0,
        crossProjectRuleHits: 0
      };
    } else {
      throw scanErr;
    }
  }

  const hasMediaAttachments = closure.closureIds.some(
    (cid) =>
      fsImpl.existsSync(path.join(dirs.agDir, 'brain', cid, '.user_uploaded')) ||
      fsImpl.existsSync(path.join(dirs.agDir, 'brain', cid, '.tempmediaStorage'))
  );

  const signals = [];
  if (stepsSchemaDrifted) signals.push('missing_steps_table_schema_drift');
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
    stepsSchemaDrifted ||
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
    unknownSchema: Boolean(stepsSchemaDrifted),
    totalSteps: riskScan.totalSteps,
    userInputSteps: riskScan.userInputSteps,
    oldPathHits: riskScan.oldPathHits,
    writeToolHits: riskScan.writeToolHits,
    credentialPatternHits: riskScan.credentialPatternHits,
    crossProjectRuleHits: riskScan.crossProjectRuleHits,
    hasMediaAttachments,
    signals
  };

  let canaryVerdict = await runDifferentialLocusCanary(
    {
      agDir: dirs.agDir,
      hostAppVersion: options.hostAppVersion || 'unknown',
      lsBinarySha256: resolveLsBinaryFingerprint(options),
      targetSessionId: sessionId,
      noCache: options.noCanaryCache === true
    },
    options
  );
  if (stepsSchemaDrifted) {
    canaryVerdict = {
      ...canaryVerdict,
      ok: false,
      code: REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT,
      unknownLoci: [
        ...(Array.isArray(canaryVerdict.unknownLoci) ? canaryVerdict.unknownLoci : []),
        {
          kind: 'conv_db_table',
          sampleId: sessionId,
          table: 'steps',
          reason: 'missing_steps_table'
        }
      ]
    };
  }

  const isZeroTurnStub =
    !stepsSchemaDrifted &&
    canaryVerdict.ok === true &&
    riskScan.userInputSteps === 0 &&
    riskScan.totalSteps === 0 &&
    closure.closureIds.length === 1 &&
    !unsupportedEnv;

  let blockedCode = null;
  let recommendedLane = 'B';
  const allowedLanes = ['C1'];

  if (targetNoLocalFolder) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_TARGET_NO_LOCAL_FOLDER;
    recommendedLane = 'C1';
  } else if (unsupportedEnv) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_UNSUPPORTED_ENV;
    recommendedLane = 'C1';
  } else if (!trustCheck.allowedInPlace) {
    blockedCode = REHOME_ERRORS.ERR_REHOME_TRUST_ESCALATION;
    recommendedLane = 'C1';
  } else if (!canaryVerdict.ok) {
    blockedCode = REHOME_ERRORS.ERR_HOST_SCHEMA_DRIFT;
    recommendedLane = 'C1';
  } else if (isZeroTurnStub) {
    recommendedLane = 'A';
    allowedLanes.unshift('A');
    if (warmth.warmthHint === 'cold') allowedLanes.push('B');
  } else if (warmth.warmthHint === 'warm') {
    recommendedLane = 'B2';
    allowedLanes.unshift('B2');
  } else {
    recommendedLane = 'B';
    allowedLanes.unshift('B', 'B2');
  }

  const hookInstallState = detectAutoGuardHookInstallState(dirs, options);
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
    canaryVerdict,
    autoGuardHookInstalled: hookInstallState.autoGuardHookInstalled,
    autoGuardHookStatus: hookInstallState.autoGuardHookStatus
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
    autoGuardHookInstalled: hookInstallState.autoGuardHookInstalled,
    autoGuardHookStatus: hookInstallState.autoGuardHookStatus,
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

  preflightTokenStore.delete(confirmToken);

  const txId = generateTxId();
  const vaultTxDir = resolveSafeVaultTxDir(dirs.vaultRoot, txId, fsImpl);
  const commitOpts = payload.options && typeof payload.options === 'object' ? payload.options : {};
  const inheritTags = commitOpts.inheritTags !== false;
  const inheritBookmarks = commitOpts.inheritBookmarks !== false;
  const inheritStatus = commitOpts.inheritStatus !== false;
  const archiveSource = commitOpts.archiveSource !== false;

  const closureIds = tokRec.closureIds;
  const sourceProject = tokRec.sourceProject;
  const targetProject = tokRec.targetProject;

  activeInFlightTxIds.add(txId);
  try {
    return await withRehomeLocks(
      closureIds,
      dirs,
      async () => {
        const latestQuarantined = readStorageQuarantinedSessionIdSetSync(dirs, options);
        const quarantinedHit = closureIds.filter((cid) => latestQuarantined.has(cid.toLowerCase()));
        if (quarantinedHit.length > 0) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
            `Session closure entered deletion quarantine before commit: ${quarantinedHit.join(', ')}`,
            { quarantinedIds: quarantinedHit }
          );
        }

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

        const latestWarmth = await probeSessionWarmthAndIdle(closureIds, lsApi, dirs, {
          ...options,
          isActiveInRenderer: payload.isActiveInRenderer === true
        });
        if (!latestWarmth.allIdle) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_NOT_IDLE,
            latestWarmth.lsProbeFailed
              ? `Unable to verify session idle status inside commit lock (${latestWarmth.lsProbeError})`
              : `Session became active before commit: ${latestWarmth.nonIdleIds.join(', ')}`,
            { nonIdleIds: latestWarmth.nonIdleIds }
          );
        }
        if (requestedLane === 'B' && latestWarmth.warmthHint === 'warm') {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_HOT_ROLLBACK,
            'Session warmed in LS memory since preflight; re-run preflight to use Lane B2'
          );
        }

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

        if (requestedLane === 'C1') {
          const created = await PureRpcCleanHandoffDriver.createNativeSession(lsApi, {
            targetProjectId: latestTarget.id,
            workspaceUris: latestTarget.workspaceUris,
            isOutsideOfProject: latestTarget.isOutsideOfProject
          });
          const newSessionId = created.newSessionId;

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

        let estimatedBackupBytes = 0;
        for (const cid of closureIds) {
          try {
            const st = fsImpl.statSync(resolveSafeConvDbPath(dirs.agDir, cid, fsImpl));
            estimatedBackupBytes += Number(st.size || 0);
          } catch {}
          if (requestedLane === 'B2') {
            estimatedBackupBytes += computeDirectoryBytesNoSymlinkSync(
              path.join(dirs.agDir, 'brain', cid),
              fsImpl
            );
          }
        }
        const spaceCheck = checkDiskSpaceForRehome(
          [dirs.vaultRoot, dirs.agDir],
          estimatedBackupBytes,
          options
        );
        if (!spaceCheck.ok) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_DISK_SPACE_LOW,
            `Insufficient disk space for safe SQLite backup (free=${spaceCheck.freeBytes}, required=${spaceCheck.requiredBytes})`,
            spaceCheck
          );
        }

        if (requestedLane === 'B2') {
          const preparedAtIso = new Date().toISOString();
          const preallocatedSessionId = assertSafeUuid(
            typeof options.generateSessionId === 'function'
              ? options.generateSessionId()
              : crypto.randomUUID(),
            'newSessionId'
          );
          const preallocatedTrajectoryId = assertSafeUuid(
            typeof options.generateTrajectoryId === 'function'
              ? options.generateTrajectoryId()
              : crypto.randomUUID(),
            'newTrajectoryId'
          );
          const linkedSubagentIds = closureIds.filter(
            (id) => id.toLowerCase() !== tokRec.sessionId.toLowerCase()
          );
          const preallocatedSubagentMap = {};
          const preallocatedSubagentIds = [];
          for (const oldSubId of linkedSubagentIds) {
            const newSubId = crypto.randomUUID();
            const newSubTrajId = crypto.randomUUID();
            preallocatedSubagentMap[oldSubId] = {
              newSessionId: newSubId,
              newTrajectoryId: newSubTrajId
            };
            preallocatedSubagentIds.push(newSubId);
          }
          writeJournalFileSync(
            vaultTxDir,
            {
              txId,
              state: 'PREPARED',
              lane: 'B2',
              rootCascadeId: tokRec.sessionId,
              newSessionId: preallocatedSessionId,
              newTrajectoryId: preallocatedTrajectoryId,
              preallocatedSubagentIds,
              closureIds: [tokRec.sessionId],
              ...(linkedSubagentIds.length > 0 ? { linkedSubagentIds } : {}),
              sourceProjectId: sourceProject.id,
              targetProjectId: latestTarget.id,
              targetWorkspaceUris: latestTarget.workspaceUris,
              createdAt: preparedAtIso,
              undoneByTxId: null,
              items: []
            },
            fsImpl
          );

          const cloneRes = await ColdCloneRekeyDriver.execute({
            rootCascadeId: tokRec.sessionId,
            closureIds,
            preallocatedSessionId,
            preallocatedTrajectoryId,
            preallocatedSubagentMap,
            targetProjectId: latestTarget.id,
            workspaceTargets: latestTarget.workspaceTargets,
            isOutsideOfProject: latestTarget.isOutsideOfProject,
            agDir: dirs.agDir,
            lsApi,
            faultHook: options.faultHook,
            options
          });
          if (!cloneRes.ok) {
            writeJournalFileSync(
              vaultTxDir,
              {
                txId,
                state: cloneRes.state || 'ROLLED_BACK',
                lane: 'B2',
                rootCascadeId: tokRec.sessionId,
                newSessionId: preallocatedSessionId,
                newTrajectoryId: preallocatedTrajectoryId,
                preallocatedSubagentIds,
                closureIds: [tokRec.sessionId],
                sourceProjectId: sourceProject.id,
                targetProjectId: latestTarget.id,
                error: cloneRes.error || '',
                createdAt: preparedAtIso,
                undoneByTxId: null,
                items: []
              },
              fsImpl
            );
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

          writeJournalFileSync(
            vaultTxDir,
            {
              txId,
              state: 'COMMITTED',
              lane: 'B2',
              rootCascadeId: tokRec.sessionId,
              newSessionId,
              newTrajectoryId: cloneRes.newTrajectoryId || '',
              clonedSubagentIds: Array.isArray(cloneRes.clonedSubagentIds)
                ? cloneRes.clonedSubagentIds
                : [],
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
            ...(Array.isArray(cloneRes.clonedSubagentIds) && cloneRes.clonedSubagentIds.length > 0
              ? { clonedSubagentIds: cloneRes.clonedSubagentIds }
              : {}),
            ...(carriedDraft ? { handoffDraft: carriedDraft } : {}),
            transferredMeta,
            nativeSourceArchived: nativeArchiveRes.syncedIds.length > 0,
            nativeArchivedIds: nativeArchiveRes.syncedIds,
            draftQuarantined,
            quarantinedDraftText: draftQuarantined ? existingDraftText : '',
            autoGuardHookInstalled: tokRec.autoGuardHookInstalled,
            autoGuardHookStatus: tokRec.autoGuardHookStatus,
            verifyReport: cloneRes.verifyReport,
            undoAvailable: true
          };
        }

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

        const floorEpochMs = Date.now();
        const cleanedLegacyBindings = backupAndCleanLegacyPluginFakeBindings(
          closureIds,
          dirs,
          vaultTxDir,
          fsImpl
        );
        if (cleanedLegacyBindings.length > 0) {
          writeJournalFileSync(
            vaultTxDir,
            {
              ...baseJournal,
              state: 'COMMITTED',
              items: driverRes.items || [],
              cleanedLegacyBindings: cleanedLegacyBindings.map((b) => ({
                cascadeId: b.cascadeId,
                fileName: b.fileName,
                backupFile: b.backupFile
              }))
            },
            fsImpl
          );
        }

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

        if (draftQuarantined && existingDraftText) {
          try {
            collectorMod.handleComposerDraftsAction(
              { action: 'delete', scopeKey: tokRec.sessionId },
              { agDir: dirs.settingsDir }
            );
          } catch {}
        }

        await runPostRehomeCacheInvalidations({
          closureIds,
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
          laneUsed: 'B',
          migratedIds: closureIds,
          draftQuarantined,
          quarantinedDraftText: draftQuarantined ? existingDraftText : '',
          cleanedLegacyBindings,
          autoGuardHookInstalled: tokRec.autoGuardHookInstalled,
          autoGuardHookStatus: tokRec.autoGuardHookStatus,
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
  } finally {
    activeInFlightTxIds.delete(txId);
  }
}

async function handleRehomeUndo(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const lsApi = options.lsApi || null;
  const fsImpl = options.fs || fs;
  const txId = String(payload.txId || '').trim();
  if (!isValidRehomeTxId(txId)) {
    return makeRehomeFail(REHOME_ERRORS.ERR_REHOME_STATE_DRIFT, 'Valid txId is required for undo');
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
      ? journal.closureIds.filter((c) => UUID_RE.test(String(c || '').trim()))
      : UUID_RE.test(String(journal.rootCascadeId || '').trim())
        ? [journal.rootCascadeId]
        : [];
  if (closureIds.length === 0) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Transaction ${txId} has no valid session UUIDs`
    );
  }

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
  const vaultTxDir = resolveSafeVaultTxDir(dirs.vaultRoot, txId, fsImpl);
  if (!vaultTxDir) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      `Unsafe vault transaction directory for undo: ${txId}`
    );
  }

  activeInFlightTxIds.add(undoTxId);
  try {
    return await withRehomeLocks(
      closureIds,
      dirs,
      async () => {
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
          if (journal.newSessionId && UUID_RE.test(String(journal.newSessionId).trim())) {
            try {
              const newDbPath = resolveSafeConvDbPath(dirs.agDir, journal.newSessionId, fsImpl);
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
                  } else if (
                    journal.rootCascadeId &&
                    UUID_RE.test(String(journal.rootCascadeId).trim())
                  ) {
                    const srcDbPath = resolveSafeConvDbPath(
                      dirs.agDir,
                      journal.rootCascadeId,
                      fsImpl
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
                  const newArchiveIds = [
                    journal.newSessionId,
                    ...(Array.isArray(journal.clonedSubagentIds)
                      ? journal.clonedSubagentIds
                          .map((s) => s?.newCascadeId)
                          .filter((id) => UUID_RE.test(String(id || '')))
                      : [])
                  ];
                  await batchMod.withBatchStateLock(dirs.stateDir, () =>
                    batchMod.batchSetArchived(
                      { sessionIds: newArchiveIds, archived: true },
                      { stateDir: dirs.stateDir, appDataDirs: [dirs.agDir] }
                    )
                  );
                }
              }
            } catch {}
            if (archivedNewSession) {
              const newArchiveIds = [
                journal.newSessionId,
                ...(Array.isArray(journal.clonedSubagentIds)
                  ? journal.clonedSubagentIds
                      .map((s) => s?.newCascadeId)
                      .filter((id) => UUID_RE.test(String(id || '')))
                  : [])
              ];
              await syncNativeConversationArchiveState(lsApi, newArchiveIds, true);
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

        const rawItems = Array.isArray(journal.items) ? journal.items : [];
        const items = [];
        let totalNewTurns = 0;
        let metadataExternallyDrifted = false;

        for (const item of rawItems) {
          let safeDbPath = '';
          try {
            safeDbPath = resolveSafeConvDbPath(dirs.agDir, item?.cascadeId, fsImpl);
            if (item?.dbPath) {
              const declaredNorm = path.resolve(String(item.dbPath));
              const expectedNorm = path.resolve(safeDbPath);
              const samePath =
                process.platform === 'win32'
                  ? declaredNorm.toLowerCase() === expectedNorm.toLowerCase()
                  : declaredNorm === expectedNorm;
              if (!samePath) {
                return makeRehomeFail(
                  REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
                  `Journal dbPath outside conversations directory for ${item.cascadeId}`
                );
              }
            }
          } catch (pathErr) {
            return makeRehomeFail(
              REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
              pathErr?.message || `Unsafe database path for undo: ${item?.cascadeId || ''}`
            );
          }
          if (!fsImpl.existsSync(safeDbPath)) {
            return makeRehomeFail(
              REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
              `Database missing for undo: ${item.cascadeId}`
            );
          }
          const safeItem = { ...item, dbPath: safeDbPath };
          items.push(safeItem);
          const cur = await executeSqliteTask(
            { op: 'inspect_conv_db', dbPath: safeDbPath },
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

        if (totalNewTurns === 0 && metadataExternallyDrifted) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_NEEDS_MANUAL_RECONCILE,
            'Conversation metadata hash drifted externally since commit (possible cloud sync overwrite); manual reconciliation required'
          );
        }

        const warmth = await probeSessionWarmthAndIdle(closureIds, lsApi, dirs, options);
        if (!warmth.allIdle) {
          return makeRehomeFail(
            REHOME_ERRORS.ERR_REHOME_NOT_IDLE,
            warmth.lsProbeFailed
              ? `Unable to verify session idle status for undo (${warmth.lsProbeError})`
              : 'Cannot undo while session is actively running'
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

          const restoredLegacyBindings = restoreLegacyPluginFakeBindings(
            journal.cleanedLegacyBindings,
            dirs,
            vaultTxDir,
            fsImpl
          );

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
            restoredLegacyBindings,
            preservedNewTurns: 0,
            verifyReport:
              u1VerifyResults.length > 0
                ? u1VerifyResults
                : [{ ok: !rbRes.summarySyncFailed, summarySyncPending: rbRes.summarySyncFailed }]
          };
        }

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

        const compVaultDir = resolveSafeVaultTxDir(dirs.vaultRoot, undoTxId, fsImpl);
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
  } finally {
    activeInFlightTxIds.delete(undoTxId);
  }
}

async function handleRehomeQuarantineLift(payload = {}, options = {}) {
  const dirs = resolveRehomeDirs(options);
  const fsImpl = options.fs || fs;
  const sessionId = String(payload.sessionId || payload.cascadeId || '').trim();
  if (!sessionId || !UUID_RE.test(sessionId)) {
    return makeRehomeFail(
      REHOME_ERRORS.ERR_REHOME_STATE_DRIFT,
      'Valid sessionId UUID is required to lift quarantine'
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
