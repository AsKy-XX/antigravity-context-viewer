'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');
const { runPublicFileAction } = require('./meter-file-reveal');
const { redactText, redactTranscriptValue } = require('./meter-redaction');
const {
  previewConfigBundleNonBlocking,
  resolveRecordCallsAttributionOptions
} = require('./runtime-utils');
const { execFile } = require('child_process');
const DEFAULT_SOURCE_ROOT = (!fs.existsSync(path.join(__dirname, 'cli.js')) && fs.existsSync(path.join(__dirname, '..', 'cli.js')))
  ? path.resolve(__dirname, '..')
  : __dirname;
let ipcMain = null;
let app = null;
let Menu = null;
let nativeTheme = null;
let shell = null;
try {
  const electron = require('electron');
  if (electron && typeof electron === 'object') {
    ipcMain = electron.ipcMain;
    app = electron.app;
    Menu = electron.Menu;
    nativeTheme = electron.nativeTheme;
    shell = electron.shell || null;
  }
} catch { }
const {
  collect,
  collectTurnState,
  getTokenHistoryResponse,
  collectSessionTimelineAsync,
  recordModelCalls,
  recordModelCallsAsync,
  getPluginSettings,
  savePluginSettings,
  savePluginSettingsAsync,
  stripClientSettingsPathOverrides,
  getPendingSettingsWriteCount,
  drainPendingSettingsWritesAsync,
  getStarBadgeStatusAsync,
  verifyStarBadgeAsync,
  getCommunitySubmitCapability,
  startGithubBrowserAuth,
  pollGithubBrowserAuth,
  cancelGithubBrowserAuth,
  disconnectGithubBrowserAuth,
  submitCommunityIssue,
  submitCommunityPr,
  launchCliSession,
  checkUpdateAsync,
  applyUpdateAsync,
  isAsarLockedByRunningHostError,
  stagePendingAsarUpdate,
  readValidPendingAsarUpdate,
  spawnPendingAsarUpdateApplier,
  resolveNodeRuntime,
  getLiveRuntimeDir,
  getContextUnlockStatus,
  applyContextUnlockAsync,
  restoreContextUnlockAsync,
  syncPricingCatalogAsync
} = require('./meter-collector');
const { isValidExternalUrl, compareVersions } = require('./meter-core');
const { fetchCommunityLoungeFeed, submitCommunityLoungeComment, uploadCommunityImage } = require('./meter-community-submit');
const { normalizeLoopbackOrigin } = require('./local-api');
const { cleanupStalePluginDataTempFiles } = require('./meter-storage');

function isMainExternalOpenBlockedInTestMode(env = process.env) {
  return String(env?.AG_METER_TEST_MODE || '').trim() === '1' || Boolean(env?.NODE_TEST_CONTEXT);
}

function isHostVersionAtLeast(targetVersion = '2.34.0') {
  try {
    const raw = typeof app?.getVersion === 'function' ? String(app.getVersion() || '').trim() : '';
    if (!raw) return false;
    return compareVersions(raw, targetVersion) >= 0;
  } catch {
    return false;
  }
}
const { PROJECT_VERSION } = require('./modules-config');
const MAIN_STARTED_AT = Date.now();
const MAIN_CAPABILITIES = {
  scan: true,
  tokenHistory: true,
  sessionTimeline: true,
  quota: true,
  recordCalls: true,
  settings: true,
  launchCli: true,
  contextUnlock: true,
  enhance: true,
  rehydrate: true,
  visualExplain: true,
  visualExplainEnv: true,
  autoguard: true,
  modules: true,
  accounts: true,
  checkUpdate: true,
  applyUpdate: true,
  restartHost: true,
  hotReload: true,
  syncPricing: true,
  hostTheme: true,
  hostInstallPath: true,
  cloudCodeContextProxy: true,
  customModels: true,
  swarmNativeBridge: true,
  windowDrag: true,
  workStepsTranslate: true,
  starBadge: true,
  communitySubmit: true,
  openLocalFile: true,
  openContextItem: true,
  workspaceFs: true,
  readWorkspaceFile: true,
  writeWorkspaceFile: true,
  composerDrafts: true,
  listSiblingMedia: true,
  readLocalMedia: true,
  configBackupSync: true
};

const {
  applyProxyEnvironment,
  normalizeProxyUrl,
  normalizeBypassListForCompare,
  parseAndValidateProxyUrl,
  redactProxyUrl
} = require('./meter-proxy');
const { getStateDir, isIsolatedTestPath } = require('./asar-engine');

function resolveBootProxySnapshot() {
  const bootInfo = (typeof globalThis !== 'undefined' && globalThis.__AG_PROXY_BOOT_INFO__ && globalThis.__AG_PROXY_BOOT_INFO__.injectedAtStartup)
    ? globalThis.__AG_PROXY_BOOT_INFO__
    : null;
  if (bootInfo) {
    return {
      injectedAtStartup: true,
      enabled: Boolean(bootInfo.active && bootInfo.proxyUrl),
      proxyUrl: bootInfo.proxyUrl || null,
      bypassList: typeof bootInfo.bypassList === 'string' ? bootInfo.bypassList : null
    };
  }
  const envProxy = normalizeProxyUrl(process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy || '');
  const envBypass = String(process.env.NO_PROXY || process.env.no_proxy || '').trim() || null;
  return {
    injectedAtStartup: false,
    enabled: Boolean(envProxy),
    proxyUrl: envProxy || null,
    bypassList: envBypass
  };
}

const bootProxySnapshot = resolveBootProxySnapshot();
let languageServerProxy = null;
let mainCloudCodeProxyBootStarted = false;
let mainCustomModelsLsAttachedEndpoint = null;
let mainCustomModelsFileWatcher = null;
let mainCustomModelsPendingRestartTimer = null;
const bootChineseSnapshots = new Map();
const secondInstanceTimers = new Set();
const startupMaintenanceTimers = new Set();
const periodicMaintenanceIntervals = new Set();
const appLifecycleListeners = [];

function clearPeriodicMaintenanceIntervals() {
  for (const t of Array.from(periodicMaintenanceIntervals)) {
    try { clearInterval(t); } catch { }
    periodicMaintenanceIntervals.delete(t);
  }
}

function removeEmitterListener(emitter, eventName, listener) {
  if (!emitter || typeof listener !== 'function') return;
  try {
    if (typeof emitter.removeListener === 'function') {
      emitter.removeListener(eventName, listener);
    } else if (typeof emitter.off === 'function') {
      emitter.off(eventName, listener);
    }
  } catch { }
}

function closeMainCustomModelsWatcher() {
  if (mainCustomModelsFileWatcher) {
    try { mainCustomModelsFileWatcher.close?.(); } catch { }
    mainCustomModelsFileWatcher = null;
  }
  if (mainCustomModelsPendingRestartTimer) {
    clearTimeout(mainCustomModelsPendingRestartTimer);
    mainCustomModelsPendingRestartTimer = null;
  }
}

function clearTrackedTimeoutSet(timerSet) {
  for (const timer of timerSet) {
    clearTimeout(timer);
  }
  timerSet.clear();
}

const READONLY_BRIDGE_THROTTLE_MS = 350;
const READONLY_BRIDGE_CACHE_MAX = 32;
const chineseConfigBridgeCache = new Map();
const customModelsBridgeCache = new Map();

function setReadOnlyBridgeCacheEntry(map, key, entry) {
  if (map.has(key)) map.delete(key);
  map.set(key, entry);
  while (map.size > READONLY_BRIDGE_CACHE_MAX) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function invalidateReadOnlyBridgeCache(scope = 'all') {
  if (scope === 'all' || scope === 'chinese') {
    chineseConfigBridgeCache.clear();
  }
  if (scope === 'all' || scope === 'customModels') {
    customModelsBridgeCache.clear();
  }
}

function readChineseConfigBridgeThrottled(options = {}) {
  const ttlMs = Number.isFinite(Number(options.ttlMs))
    ? Math.max(0, Number(options.ttlMs))
    : READONLY_BRIDGE_THROTTLE_MS;
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const stateKey = String(process.env.AG_METER_STATE_DIR || '__default__');
  const cached = ttlMs > 0 ? chineseConfigBridgeCache.get(stateKey) : null;
  if (cached && cached.expiresAt > now) {
    return { ...cached.value };
  }
  const loader = typeof options.loadModulesConfig === 'function'
    ? options.loadModulesConfig
    : require('./modules-config').loadModulesConfig;
  const cfg = loader();
  const ch = cfg?.modules?.chinese;
  let value;
  if (ch && typeof ch === 'object') {
    const enabled = ch.enabled === true && ch.language !== 'en';
    const language = ch.language || (enabled ? 'zh-CN' : 'en');
    const brandTitle = ch.brandTitle || 'english';
    value = { enabled, language, brandTitle, resolved: true };
  } else {
    value = { enabled: false, language: 'en', brandTitle: 'english', resolved: false };
  }
  if (ttlMs > 0) {
    setReadOnlyBridgeCacheEntry(chineseConfigBridgeCache, stateKey, {
      expiresAt: now + ttlMs,
      value
    });
  }
  return { ...value };
}

function cloneBrandMetaList(list) {
  return Array.isArray(list) ? list.map(item => (item && typeof item === 'object' ? { ...item } : item)) : [];
}

function cloneRoleIdsSnapshot(roles) {
  if (!roles || typeof roles !== 'object') return null;
  return {
    orchestrators: Array.isArray(roles.orchestrators) ? roles.orchestrators.slice() : [],
    executors: Array.isArray(roles.executors) ? roles.executors.slice() : []
  };
}

function readCustomModelsBridgeThrottled(options = {}) {
  const ttlMs = Number.isFinite(Number(options.ttlMs))
    ? Math.max(0, Number(options.ttlMs))
    : READONLY_BRIDGE_THROTTLE_MS;
  const now = typeof options.now === 'function' ? options.now() : Date.now();
  const customModelsMod = options.customModelsMod || require('./custom-models');
  const cfgPath = typeof customModelsMod.resolveCustomModelsConfigPath === 'function'
    ? customModelsMod.resolveCustomModelsConfigPath(options)
    : String(process.env.AG_METER_STATE_DIR || '__default__');
  const cached = ttlMs > 0 ? customModelsBridgeCache.get(cfgPath) : null;
  if (cached && cached.expiresAt > now) {
    return {
      brandMeta: cloneBrandMetaList(cached.brandMeta),
      roleIds: cloneRoleIdsSnapshot(cached.roleIds)
    };
  }
  const cfg = customModelsMod.readConfig(cfgPath);
  const brandMeta = customModelsMod.extractCustomModelBrandMeta(cfg);
  const roleIds = customModelsMod.extractCustomRoleIds(cfg);
  if (ttlMs > 0) {
    setReadOnlyBridgeCacheEntry(customModelsBridgeCache, cfgPath, {
      expiresAt: now + ttlMs,
      brandMeta: cloneBrandMetaList(brandMeta),
      roleIds: cloneRoleIdsSnapshot(roleIds)
    });
  }
  return {
    brandMeta: cloneBrandMetaList(brandMeta),
    roleIds: cloneRoleIdsSnapshot(roleIds)
  };
}

function getMainCloudCodeProxy(options = {}) {
  const { getSharedCloudCodeProxy } = require('./cloudcode-proxy');
  return getSharedCloudCodeProxy(options);
}

function buildCustomModelsCatalogSignature(cfg) {
  try {
    if (!cfg || cfg.enabled !== true || !Array.isArray(cfg.providers)) return 'disabled';
    const items = [];
    for (const p of cfg.providers) {
      if (!p || p.enabled === false || !Array.isArray(p.models)) continue;
      for (const m of p.models) {
        if (!m || m.enabled === false) continue;
        items.push([
          String(p.id || ''),
          String(m.slot ?? ''),
          String(m.id || ''),
          String(m.upstreamId || ''),
          String(m.label || ''),
          String(m.effort || ''),
          Array.isArray(m.levels) ? m.levels.join(',') : '',
          Array.isArray(m.roles) ? [...m.roles].sort().join(',') : '',
          m.vision === true ? '1' : '0',
          m.tools === false ? '0' : '1'
        ].join('|'));
      }
    }
    items.sort();
    return items.length ? items.join(';') : 'disabled';
  } catch {
    return 'unknown';
  }
}

function detectCurrentHostLanguageServer(options = {}) {
  try {
    const lsMod = options.languageServerModule || require('./languageServer');
    if (!lsMod || typeof lsMod.getLsProcess !== 'function') return null;
    const proc = lsMod.getLsProcess();
    if (!proc || !Number.isInteger(Number(proc.pid)) || Number(proc.pid) <= 0) {
      return { lsMod, proc: null, pid: null, running: false };
    }
    const exited = (proc.exitCode ?? null) !== null || (proc.signalCode ?? null) !== null;
    return { lsMod, proc, pid: Number(proc.pid), running: !exited };
  } catch {
    return null;
  }
}

const PREFIXED_CLI_SECRET_FLAG_RE =
  /(--?(?:(?:[a-z0-9][a-z0-9_-]*[_-])?(?:csrf[_-]?token|xsrf[_-]?token|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|oauth[_-]?token|client[_-]?secret|secret|password|passwd)|bearer|token|authorization)\s*[=\s]\s*)("[^"]*"|'[^']*'|\S+)/gi;

function sanitizeDiagnosticString(rawInput, options = {}) {
  const s = String(rawInput ?? '');
  if (!s) return '';
  const redactPiiAndPaths = options.redactPii !== false;
  const preCleaned = s
    .replace(PREFIXED_CLI_SECRET_FLAG_RE, '$1[REDACTED_SECRET]')
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic)\s+)\S+/gi, '$1[REDACTED_AUTH]');
  return redactText(preCleaned, { redactSecrets: true, redactPiiAndPaths }).text;
}

function sanitizeDiagnosticPayload(value, options = {}, seen = new WeakSet(), depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeDiagnosticString(value, options);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth > 8) return '[TRUNCATED_DEPTH]';
  if (typeof value !== 'object') return sanitizeDiagnosticString(String(value), options);
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  const cloned = Array.isArray(value)
    ? value.slice(0, 64).map((item) => sanitizeDiagnosticPayload(item, options, seen, depth + 1))
    : (() => {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = sanitizeDiagnosticPayload(v, options, seen, depth + 1);
      }
      return out;
    })();
  return redactTranscriptValue(cloned, {
    redactSecrets: true,
    redactPiiAndPaths: options.redactPii !== false
  });
}

async function verifyLsRpcReadyOnPort(port, options = {}) {
  if (typeof options._verifyLsRpcReady === 'function') {
    return Boolean(await options._verifyLsRpcReady(port, options));
  }
  const portNum = Number(port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
  const timeoutMs = Number.isFinite(Number(options.rpcProbeTimeoutMs))
    ? Math.max(250, Math.min(5000, Number(options.rpcProbeTimeoutMs)))
    : 1500;
  try {
    const localApi = options.localApi || require('./local-api');
    const newPid = Number.isInteger(Number(options.newPid)) && Number(options.newPid) > 0
      ? Number(options.newPid)
      : null;
    const candidates = [];
    const seenKeys = new Set();
    const addCandidate = (rawOrigin, rawToken) => {
      const safeOrig = normalizeLoopbackOrigin(rawOrigin);
      if (!safeOrig) return;
      const tok = typeof rawToken === 'string' ? rawToken.trim() : '';
      const key = `${safeOrig}|${tok}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      candidates.push({ origin: safeOrig, csrfToken: tok });
    };

    let lsModToken = '';
    try {
      const lsMod = options.lsMod || null;
      if (lsMod) {
        const rawTok = typeof lsMod.getLsCsrfToken === 'function'
          ? lsMod.getLsCsrfToken()
          : (typeof lsMod.getCsrfToken === 'function' ? lsMod.getCsrfToken() : '');
        if (typeof rawTok === 'string') lsModToken = rawTok.trim();
      }
    } catch { }

    const explicitToken = typeof options.csrfToken === 'string' ? options.csrfToken.trim() : '';
    const discoverFn = typeof options._discoverLiveDaemonHubs === 'function'
      ? options._discoverLiveDaemonHubs
      : localApi.discoverLiveDaemonHubs;
    if (typeof discoverFn === 'function') {
      try {
        const hubs = discoverFn({ ...options, allowDaemonFallback: true }) || [];
        const matchedHubs = [];
        for (const hub of hubs) {
          if (!hub || typeof hub !== 'object') continue;
          const hubPid = Number(hub.pid);
          const hubPorts = [Number(hub.httpsPort), Number(hub.httpPort), Number(hub.port)];
          if (hub.origin) {
            try { hubPorts.push(Number(new URL(hub.origin).port)); } catch { }
          }
          const pidHit = Boolean(newPid && hubPid === newPid);
          const portHit = hubPorts.includes(portNum);
          if (pidHit || portHit) {
            matchedHubs.push({ hub, pidHit, portHit });
          }
        }
        matchedHubs.sort((a, b) => (Number(b.pidHit) - Number(a.pidHit)) || (Number(b.portHit) - Number(a.portHit)));
        for (const { hub } of matchedHubs) {
          const tok = (typeof hub.csrfToken === 'string' && hub.csrfToken.trim()) || explicitToken || lsModToken;
          if (hub.httpsOrigin && Number(hub.httpsPort) === portNum) addCandidate(hub.httpsOrigin, tok);
          if (hub.httpOrigin && Number(hub.httpPort) === portNum) addCandidate(hub.httpOrigin, tok);
          if (hub.origin) {
            try {
              const u = new URL(hub.origin);
              if (Number(u.port) === portNum) addCandidate(hub.origin, tok);
            } catch { }
          }
          if (newPid && Number(hub.pid) === newPid) {
            if (hub.httpsOrigin) addCandidate(hub.httpsOrigin, tok);
            if (hub.httpOrigin) addCandidate(hub.httpOrigin, tok);
            if (hub.origin) addCandidate(hub.origin, tok);
          }
        }
      } catch { }
    }

    if (typeof localApi.loadHostAuthBootstrap === 'function') {
      try {
        const auth = localApi.loadHostAuthBootstrap({ ...options, allowDaemonFallback: true });
        if (auth && auth.origin) {
          const u = new URL(auth.origin);
          if (Number(u.port) === portNum) {
            addCandidate(auth.origin, auth.csrfToken || explicitToken || lsModToken);
          }
        }
      } catch { }
    }

    if (typeof options.origin === 'string' && options.origin.trim()) {
      const optOrig = normalizeLoopbackOrigin(options.origin);
      if (optOrig) {
        try {
          if (Number(new URL(optOrig).port) === portNum) {
            const fallbackTok = explicitToken
              || lsModToken
              || getCapturedCsrfToken(optOrig)
              || (typeof localApi.resolveOriginCsrfToken === 'function'
                ? localApi.resolveOriginCsrfToken(optOrig, { ...options, allowDaemonFallback: true })
                : '')
              || '';
            addCandidate(optOrig, fallbackTok);
          }
        } catch { }
      }
    }

    for (const proto of ['https:', 'http:']) {
      const candOrig = `${proto}//127.0.0.1:${portNum}`;
      const candTok = explicitToken
        || lsModToken
        || getCapturedCsrfToken(candOrig)
        || (typeof localApi.resolveOriginCsrfToken === 'function'
          ? localApi.resolveOriginCsrfToken(candOrig, { ...options, allowDaemonFallback: true })
          : '')
        || '';
      addCandidate(candOrig, candTok);
    }

    const requestOpts = typeof options.sessionFetch === 'function'
      ? { sessionFetch: options.sessionFetch }
      : null;
    const totalDeadline = Date.now() + Math.max(timeoutMs * 2, 2500);
    for (const cand of candidates) {
      const remaining = totalDeadline - Date.now();
      if (remaining <= 0) break;
      const attemptTimeoutMs = Math.max(250, Math.min(timeoutMs, remaining));
      try {
        if (typeof localApi.callRpc === 'function') {
          await localApi.callRpc(cand.origin, 'GetWorkingDirectories', {}, {
            csrfToken: cand.csrfToken || null,
            timeoutMs: attemptTimeoutMs
          });
          return true;
        }
        if (typeof localApi.request === 'function') {
          const endpoint = `${cand.origin}/exa.language_server_pb.LanguageServerService/GetWorkingDirectories`;
          await localApi.request(endpoint, {}, cand.csrfToken || '', attemptTimeoutMs, requestOpts);
          return true;
        }
        if (typeof localApi.connect === 'function') {
          const client = await localApi.connect({
            origin: cand.origin,
            csrfToken: cand.csrfToken || null,
            timeoutMs: attemptTimeoutMs,
            probeTimeoutMs: attemptTimeoutMs,
            allowDaemonFallback: true
          });
          if (client && typeof client.call === 'function') {
            await client.call('GetWorkingDirectories', {}, attemptTimeoutMs);
            return true;
          }
        }
      } catch { }
    }
  } catch { }
  return false;
}

async function awaitHostLanguageServerReady(prevPid, options = {}) {
  const timeoutMs = Number.isFinite(Number(options.lsReadyTimeoutMs))
    ? Math.max(200, Number(options.lsReadyTimeoutMs))
    : 6500;
  const pollMs = Number.isFinite(Number(options.lsReadyPollMs))
    ? Math.max(40, Number(options.lsReadyPollMs))
    : 120;
  const shouldVerifyRpc = options.verifyRpcReady !== undefined
    ? Boolean(options.verifyRpcReady)
    : (typeof options._verifyLsRpcReady === 'function' || !options.languageServerModule);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const cur = detectCurrentHostLanguageServer(options);
    if (cur && cur.running && cur.pid && cur.pid !== prevPid) {
      let portNum = null;
      let portOk = true;
      try {
        if (typeof cur.lsMod?.getLsPort === 'function') {
          const p = Number(cur.lsMod.getLsPort());
          portOk = Number.isInteger(p) && p > 0;
          if (portOk) portNum = p;
        }
      } catch {
        portOk = false;
      }
      if (portOk) {
        if (!shouldVerifyRpc || !portNum) {
          return { ready: true, pid: cur.pid, port: portNum, rpcVerified: !shouldVerifyRpc };
        }
        const rpcOk = await verifyLsRpcReadyOnPort(portNum, {
          ...options,
          newPid: cur.pid,
          lsMod: cur.lsMod
        });
        if (rpcOk) {
          return { ready: true, pid: cur.pid, port: portNum, rpcVerified: true };
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { ready: false, pid: null, port: null, rpcVerified: false };
}

const lsWatchdogProbe = require('./ls-watchdog-probe');

const LS_WATCHDOG_ALERT_COOLDOWN_MS = 15000;
const LS_WATCHDOG_ACTIVE_ALERT_TTL_MS = 5 * 60 * 1000;
const LS_RESTART_COOLDOWN_MS = 8000;
const LS_WATCHDOG_ACTIVE_ALERTS_MAX = 16;
const LS_WATCHDOG_OS_NOTIFY_COOLDOWN_MS = 120000;
const LS_WATCHDOG_POST_RESTART_NOTIFY_QUIET_MS = 15000;
const LS_WATCHDOG_AUTO_ABORT_ROOT_WINDOW_MS = 15 * 60 * 1000;
const LS_WATCHDOG_AUTO_ABORT_ROOT_MIN_GAP_MS = 60 * 1000;
const LS_WATCHDOG_AUTO_ABORT_ROOT_MAX_IN_WINDOW = 2;
const LS_WATCHDOG_STRICT_UUID_RE = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const LS_ALERT_SEVERITY = Object.freeze({
  stalled_turn_ended_without_reply: 1,
  background_session_stalled: 1,
  silent_turn_stalled: 2,
  executor_input_stalled: 2,
  start_confirmation_timed_out: 2,
  subagent_startup_stalled: 3,
  trajectory_load_stalled: 3,
  fleet_sessions_stalled: 3,
  ls_rpc_unresponsive: 4
});
function createEmptyAutoAbortLedger() {
  return {
    abortedChildIds: new Set(),
    abortedParentStepKeys: new Set(),
    rootAbortTimestamps: new Map()
  };
}
let lsWatchdogState = {
  lastAlertAt: 0,
  hitCount: 0,
  activeAlert: null,
  activeAlertRecordedAtMs: 0,
  activeAlerts: new Map(),
  activeOsNotifications: new Map(),
  lastOsNotifyAtByAnchor: new Map(),
  lsRpcRecoveryConsecutivePasses: 0,
  autoAbortLedger: createEmptyAutoAbortLedger(),
  lastAlertByWc: new WeakMap(),
  snapshotInFlight: false,
  restartInFlight: null,
  lastRestartCompletedAt: 0
};

function getLsAlertSeverity(kind) {
  return Number(LS_ALERT_SEVERITY[String(kind || '')] || 2);
}

function computeLsAlertAnchorKey(alert) {
  if (!alert || typeof alert !== 'object') return 'global:unknown';
  const kind = String(alert.kind || '').trim();
  if (kind === 'ls_rpc_unresponsive') return 'global:ls_rpc';
  if (kind === 'fleet_sessions_stalled' || alert.scope === 'multi_session_fleet') return 'global:fleet';
  if (kind === 'subagent_startup_stalled') {
    const subKey = String(alert.abortableChildCascadeId || alert.cascadeId || alert.parentCascadeId || '').trim().toLowerCase();
    return subKey ? `subagent:${subKey}` : 'subagent:unknown';
  }
  const cid = String(alert.cascadeId || '').trim().toLowerCase();
  if (cid) return `cascade:${cid}`;
  return `global:${kind || 'unknown'}`;
}

function closeOsNotificationByAnchor(anchorKey, options = {}) {
  const key = String(anchorKey || '').trim();
  if (!key) return false;
  const entry = lsWatchdogState.activeOsNotifications.get(key);
  if (!entry) return false;
  lsWatchdogState.activeOsNotifications.delete(key);
  try {
    if (entry.notif && typeof entry.notif.close === 'function') {
      entry.notif.close();
      return true;
    }
    if (entry.mode === 'host_guard_async' && entry.tag) {
      const hostGuard = options.hostGuard || require('./host-guard');
      if (typeof hostGuard?.dismissSystemNotificationAsync === 'function') {
        void hostGuard.dismissSystemNotificationAsync(entry.tag, {
          platform: options.platform,
          _execFile: options._execFile
        }).catch(() => { });
      }
      return true;
    }
  } catch { }
  return false;
}

function closeAllOsNotifications(options = {}) {
  for (const key of Array.from(lsWatchdogState.activeOsNotifications.keys())) {
    closeOsNotificationByAnchor(key, options);
  }
}

function syncLegacyActiveAlertMirror() {
  let best = null;
  let bestSev = -1;
  let bestTs = -1;
  for (const rec of lsWatchdogState.activeAlerts.values()) {
    if (!rec || rec.cleared === true) continue;
    const sev = getLsAlertSeverity(rec.kind);
    const ts = Number(rec.detectedAt || 0);
    if (sev > bestSev || (sev === bestSev && ts >= bestTs)) {
      best = rec;
      bestSev = sev;
      bestTs = ts;
    }
  }
  lsWatchdogState.activeAlert = best ? { ...best } : null;
  lsWatchdogState.activeAlertRecordedAtMs = best ? Number(best._recordedAtMs || Date.now()) : 0;
}

function pruneExpiredLsActiveAlerts(now, hasExplicitNow = false) {
  let removedAny = false;
  for (const [anchorKey, rec] of Array.from(lsWatchdogState.activeAlerts.entries())) {
    const refTs = hasExplicitNow
      ? Number(rec?.detectedAt || 0)
      : (Number(rec?.detectedAt || 0) > 1e11
        ? Number(rec.detectedAt)
        : Number(rec?._recordedAtMs || 0));
    if (refTs > 0 && (now - refTs) > LS_WATCHDOG_ACTIVE_ALERT_TTL_MS) {
      lsWatchdogState.activeAlerts.delete(anchorKey);
      closeOsNotificationByAnchor(anchorKey);
      removedAny = true;
    }
  }
  while (lsWatchdogState.activeAlerts.size > LS_WATCHDOG_ACTIVE_ALERTS_MAX) {
    const oldestKey = lsWatchdogState.activeAlerts.keys().next().value;
    if (oldestKey === undefined) break;
    lsWatchdogState.activeAlerts.delete(oldestKey);
    closeOsNotificationByAnchor(oldestKey);
    removedAny = true;
  }
  if (removedAny) syncLegacyActiveAlertMirror();
}

function resetLsWatchdogStateForTest() {
  closeAllOsNotifications();
  lsWatchdogState = {
    lastAlertAt: 0,
    hitCount: 0,
    activeAlert: null,
    activeAlertRecordedAtMs: 0,
    activeAlerts: new Map(),
    activeOsNotifications: new Map(),
    lastOsNotifyAtByAnchor: new Map(),
    lsRpcRecoveryConsecutivePasses: 0,
    autoAbortLedger: createEmptyAutoAbortLedger(),
    lastAlertByWc: new WeakMap(),
    snapshotInFlight: false,
    restartInFlight: null,
    lastRestartCompletedAt: 0
  };
  lsWatchdogProbe.resetWatchdogProbeCachesForTest();
}

function isLsHealthWatchdogEnabledInSettings(options = {}) {
  if (typeof options?.lsHealthWatchdogEnabled === 'boolean') {
    return options.lsHealthWatchdogEnabled;
  }
  if (typeof options?._getPluginSettings === 'function') {
    try {
      return options._getPluginSettings()?.lsHealthWatchdogEnabled !== false;
    } catch {
      return true;
    }
  }
  try {
    return getPluginSettings()?.lsHealthWatchdogEnabled !== false;
  } catch {
    return true;
  }
}

function getLsWatchdogDesktopNotifyMode(options = {}) {
  const valid = new Set(['background_only', 'always', 'off']);
  if (typeof options?.lsWatchdogDesktopNotifyMode === 'string') {
    const m = options.lsWatchdogDesktopNotifyMode.trim().toLowerCase();
    return valid.has(m) ? m : 'background_only';
  }
  try {
    const settings = typeof options?._getPluginSettings === 'function'
      ? options._getPluginSettings()
      : getPluginSettings();
    const raw = String(settings?.lsWatchdogDesktopNotifyMode || '').trim().toLowerCase();
    return valid.has(raw) ? raw : 'background_only';
  } catch {
    return 'background_only';
  }
}

function isLsWatchdogAutoAbortEnabledInSettings(options = {}) {
  if (typeof options?.lsWatchdogAutoAbortStartingSubagent === 'boolean') {
    return options.lsWatchdogAutoAbortStartingSubagent;
  }
  try {
    const settings = typeof options?._getPluginSettings === 'function'
      ? options._getPluginSettings()
      : getPluginSettings();
    return settings?.lsWatchdogAutoAbortStartingSubagent === true;
  } catch {
    return false;
  }
}

function resolveWatchdogNotificationLang(options = {}) {
  try {
    const explicit = String(options?.lang || '').trim();
    if (explicit) return explicit;
    const settings = typeof options?._getPluginSettings === 'function'
      ? options._getPluginSettings()
      : getPluginSettings();
    const pLang = String(settings?.panelLanguage || settings?.uiPreferences?.panelLanguage || '').trim();
    if (pLang) return pLang;
    const ch = readChineseConfigBridgeThrottled({ ttlMs: 1000 });
    if (ch && ch.enabled && ch.language) return ch.language;
  } catch { }
  return 'zh-CN';
}

function formatWatchdogDesktopNotificationCopy(alertPayload = {}, langRaw = 'zh-CN') {
  const lang = String(langRaw || 'zh-CN').toLowerCase();
  const isZhTw = lang.includes('tw') || lang.includes('hk') || lang.includes('hant');
  const isZh = lang.startsWith('zh') && !isZhTw;
  const kind = String(alertPayload.kind || 'silent_turn_stalled');
  const stalledSec = Number.isFinite(Number(alertPayload.stalledMs)) && Number(alertPayload.stalledMs) > 0
    ? Math.max(1, Math.round(Number(alertPayload.stalledMs) / 1000))
    : 45;
  const stalledCount = Number.isFinite(Number(alertPayload.stalledCount)) && Number(alertPayload.stalledCount) > 1
    ? Math.floor(Number(alertPayload.stalledCount))
    : (Array.isArray(alertPayload.stalledCascadeIds) && alertPayload.stalledCascadeIds.length > 1
      ? alertPayload.stalledCascadeIds.length
      : 1);

  if (isZh) {
    const title = 'Antigravity 对话疑似卡死';
    if (kind === 'subagent_startup_stalled') {
      return {
        title,
        body: alertPayload.stuckPhase === 'pre_spawn'
          ? '检测到后台子代理长时间未能创建，点击切回窗口处理。'
          : '检测到 1 个后台子代理长时间卡在「启动中」，点击切回窗口处理。'
      };
    }
    if (kind === 'ls_rpc_unresponsive' || kind === 'fleet_sessions_stalled') {
      return {
        title,
        body: kind === 'fleet_sessions_stalled'
          ? `检测到 ${stalledCount} 个并发对话无响应，点击切回窗口查看或一键热重启。`
          : '语言服务或并发对话无响应，点击切回窗口查看或一键热重启。'
      };
    }
    if (kind === 'trajectory_load_stalled') {
      return {
        title,
        body: `历史对话已超过 ${stalledSec} 秒未能加载，点击切回窗口查看或热重启。`
      };
    }
    return {
      title,
      body: `当前对话已超过 ${stalledSec} 秒无进展，点击切回窗口查看或热重启。`
    };
  }
  if (isZhTw) {
    const title = 'Antigravity 對話疑似卡死';
    if (kind === 'subagent_startup_stalled') {
      return {
        title,
        body: alertPayload.stuckPhase === 'pre_spawn'
          ? '偵測到背景子代理長時間未能建立，點擊切回視窗處理。'
          : '偵測到 1 個背景子代理長時間卡在「啟動中」，點擊切回視窗處理。'
      };
    }
    if (kind === 'ls_rpc_unresponsive' || kind === 'fleet_sessions_stalled') {
      return {
        title,
        body: kind === 'fleet_sessions_stalled'
          ? `偵測到 ${stalledCount} 個並行對話無回應，點擊切回視窗檢視或一鍵熱重啟。`
          : '語言服務或並行對話無回應，點擊切回視窗檢視或一鍵熱重啟。'
      };
    }
    if (kind === 'trajectory_load_stalled') {
      return {
        title,
        body: `歷史對話已超過 ${stalledSec} 秒未能載入，點擊切回視窗檢視或熱重啟。`
      };
    }
    return {
      title,
      body: `目前對話已超過 ${stalledSec} 秒無進展，點擊切回視窗檢視或熱重啟。`
    };
  }
  const title = 'Antigravity Chat May Be Stalled';
  if (kind === 'subagent_startup_stalled') {
    return {
      title,
      body: alertPayload.stuckPhase === 'pre_spawn'
        ? 'A background subagent failed to spawn. Click to return and handle it.'
        : '1 background subagent has been stuck in Starting. Click to return and handle it.'
    };
  }
  if (kind === 'ls_rpc_unresponsive' || kind === 'fleet_sessions_stalled') {
    return {
      title,
      body: kind === 'fleet_sessions_stalled'
        ? `${stalledCount} concurrent chats are unresponsive. Click to return or hot-restart.`
        : 'Language server is unresponsive. Click to return or hot-restart.'
    };
  }
  if (kind === 'trajectory_load_stalled') {
    return {
      title,
      body: `Conversation history failed to load after ${stalledSec}s. Click to return or hot-restart.`
    };
  }
  return {
    title,
    body: `A chat has made no progress for ${stalledSec}s. Click to return or hot-restart.`
  };
}

function findWindowForWebContents(wc, options = {}) {
  if (options.targetWin) return options.targetWin;
  try {
    const wins = typeof options._getWindows === 'function'
      ? (options._getWindows() || [])
      : getAllActiveElectronWindowsSafe();
    if (wc && typeof wc === 'object') {
      for (const w of wins) {
        const wWc = getWindowWebContents(w);
        if (wWc === wc || (wc.id !== undefined && wWc?.id === wc.id)) return w;
      }
    }
    return wins[0] || null;
  } catch {
    return null;
  }
}

function isAnyElectronWindowFocused(options = {}) {
  try {
    const wins = typeof options._getWindows === 'function'
      ? (options._getWindows() || [])
      : getAllActiveElectronWindowsSafe();
    for (const w of wins) {
      if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) continue;
      if (typeof w.isMinimized === 'function' && w.isMinimized()) continue;
      if (typeof w.isFocused === 'function' && w.isFocused()) return true;
    }
  } catch { }
  return false;
}

function showBackgroundDesktopNotification(alertPayload, wc = null, options = {}) {
  if (!alertPayload || alertPayload.cleared === true) return { shown: false, reason: 'invalid_payload' };
  if (alertPayload.kind === 'stalled_turn_ended_without_reply') return { shown: false, reason: 'diagnostic_only' };
  const mode = getLsWatchdogDesktopNotifyMode(options);
  if (mode === 'off') return { shown: false, reason: 'mode_off' };
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  if (lsWatchdogState.restartInFlight) return { shown: false, reason: 'restart_in_flight' };
  if (
    lsWatchdogState.lastRestartCompletedAt > 0 &&
    (now - lsWatchdogState.lastRestartCompletedAt) >= 0 &&
    (now - lsWatchdogState.lastRestartCompletedAt) < LS_WATCHDOG_POST_RESTART_NOTIFY_QUIET_MS
  ) {
    return { shown: false, reason: 'post_restart_quiet' };
  }

  const anchorKey = alertPayload.anchorKey || computeLsAlertAnchorKey(alertPayload);
  const isGlobalAlert = anchorKey === 'global:ls_rpc' || anchorKey === 'global:fleet';
  if (mode === 'background_only') {
    if (options.documentHidden !== undefined) {
      if (options.documentHidden !== true) {
        return { shown: false, reason: 'foreground_document' };
      }
    } else if (isGlobalAlert) {
      if (isAnyElectronWindowFocused(options)) {
        return { shown: false, reason: 'any_window_focused' };
      }
    } else {
      const targetWin = findWindowForWebContents(wc, options);
      const isBg = !targetWin
        || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())
        || (typeof targetWin.isMinimized === 'function' && targetWin.isMinimized())
        || (typeof targetWin.isFocused === 'function' && !targetWin.isFocused());
      if (!isBg) {
        return { shown: false, reason: 'target_window_focused' };
      }
    }
  }

  const prevNotifyRec = lsWatchdogState.lastOsNotifyAtByAnchor.get(anchorKey) || null;
  const nextSeverity = getLsAlertSeverity(alertPayload.kind);
  const isSubstantialUpgrade = Boolean(prevNotifyRec && nextSeverity > Number(prevNotifyRec.severity || 0));
  const cooldownMs = Number.isFinite(Number(options.osNotifyCooldownMs))
    ? Math.max(0, Number(options.osNotifyCooldownMs))
    : LS_WATCHDOG_OS_NOTIFY_COOLDOWN_MS;
  if (
    prevNotifyRec &&
    !isSubstantialUpgrade &&
    cooldownMs > 0 &&
    (now - prevNotifyRec.at) >= 0 &&
    (now - prevNotifyRec.at) < cooldownMs
  ) {
    return { shown: false, reason: 'cooldown' };
  }

  const lang = resolveWatchdogNotificationLang(options);
  const copy = formatWatchdogDesktopNotificationCopy(alertPayload, lang);
  const jumpCascadeId = String(
    alertPayload.jumpCascadeId || alertPayload.rootCascadeId || alertPayload.parentCascadeId || alertPayload.cascadeId || ''
  ).trim();
  const alertId = String(alertPayload.id || '');

  const NotificationCtor = options.NotificationCtor || (() => {
    try { return require('electron')?.Notification || null; } catch { return null; }
  })();
  if (
    NotificationCtor &&
    (typeof NotificationCtor.isSupported !== 'function' || NotificationCtor.isSupported())
  ) {
    try {
      closeOsNotificationByAnchor(anchorKey, options);
      const notif = new NotificationCtor({ title: copy.title, body: copy.body, silent: false });
      lsWatchdogState.activeOsNotifications.set(anchorKey, { notif, mode: 'electron', alertId });
      lsWatchdogState.lastOsNotifyAtByAnchor.set(anchorKey, { at: now, severity: nextSeverity });
      if (typeof notif.on === 'function') {
        notif.on('click', () => {
          try {
            const winToFocus = findWindowForWebContents(wc, options);
            if (winToFocus && !(typeof winToFocus.isDestroyed === 'function' && winToFocus.isDestroyed())) {
              if (typeof winToFocus.isMinimized === 'function' && winToFocus.isMinimized()) {
                winToFocus.restore?.();
              }
              winToFocus.show?.();
              winToFocus.focus?.();
            }
            const curRec = lsWatchdogState.activeAlerts.get(anchorKey) || null;
            const targetWc = (wc && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed()))
              ? wc
              : getWindowWebContents(winToFocus);
            const focusPayload = {
              cleared: false,
              phase: 'ls_alert_focus_jump',
              anchorKey,
              alertId: curRec?.id || alertId,
              jumpCascadeId: curRec?.jumpCascadeId || jumpCascadeId,
              recovered: !curRec,
              ...(curRec ? { alert: { ...curRec } } : {})
            };
            if (targetWc && typeof targetWc.send === 'function') {
              targetWc.send('context-meter:ls-health-alert', focusPayload);
            } else {
              broadcastLsHealthAlertToAllWindows(focusPayload);
            }
          } catch { }
        });
        notif.on('close', () => {
          const cur = lsWatchdogState.activeOsNotifications.get(anchorKey);
          if (cur && cur.notif === notif) {
            lsWatchdogState.activeOsNotifications.delete(anchorKey);
          }
        });
      }
      if (typeof notif.show === 'function') notif.show();
      return { shown: true, channel: 'electron', anchorKey, title: copy.title, body: copy.body };
    } catch { }
  }

  if (options.allowHostGuardFallback === true) {
    try {
      const hostGuard = options.hostGuard || require('./host-guard');
      if (typeof hostGuard?.sendSystemNotificationAsync === 'function') {
        const tag = typeof hostGuard.buildToastTag === 'function'
          ? hostGuard.buildToastTag(anchorKey)
          : '';
        lsWatchdogState.activeOsNotifications.set(anchorKey, { notif: null, mode: 'host_guard_async', tag, alertId });
        lsWatchdogState.lastOsNotifyAtByAnchor.set(anchorKey, { at: now, severity: nextSeverity });
        void hostGuard.sendSystemNotificationAsync(
          {
            kind: alertPayload.kind,
            title: copy.title,
            body: copy.body,
            tag,
            anchorKey
          },
          {
            platform: options.platform,
            _execFile: options._execFile,
            _sendNotification: options._sendNotification
          }
        ).catch(() => { });
        return { shown: true, channel: 'host_guard_async', anchorKey, tag, title: copy.title, body: copy.body };
      }
    } catch { }
  }
  return { shown: false, reason: 'notification_unavailable' };
}

function clearAllActiveLsHealthAlerts(reason = 'watchdog_disabled') {
  const hadActive = lsWatchdogState.activeAlerts.size > 0 || Boolean(lsWatchdogState.activeAlert);
  const prevAlert = lsWatchdogState.activeAlert;
  lsWatchdogState.activeAlerts.clear();
  lsWatchdogState.activeAlert = null;
  lsWatchdogState.activeAlertRecordedAtMs = 0;
  lsWatchdogState.lsRpcRecoveryConsecutivePasses = 0;
  closeAllOsNotifications();
  broadcastLsHealthAlertToAllWindows({
    cleared: true,
    reason: String(reason || 'watchdog_disabled'),
    ...(prevAlert?.id ? { alertId: prevAlert.id } : {}),
    ...(prevAlert?.anchorKey ? { anchorKey: prevAlert.anchorKey } : {}),
    ...(prevAlert?.kind ? { kind: prevAlert.kind } : {}),
    ...(prevAlert?.cascadeId ? { cascadeId: prevAlert.cascadeId } : {})
  });
  return hadActive;
}

function getActiveLsHealthAlerts(options = {}) {
  if (!isLsHealthWatchdogEnabledInSettings(options)) return [];
  const hasExplicitNow = Number.isFinite(Number(options?.now));
  const now = hasExplicitNow ? Number(options.now) : Date.now();
  pruneExpiredLsActiveAlerts(now, hasExplicitNow);
  const out = [];
  for (const alert of lsWatchdogState.activeAlerts.values()) {
    if (!alert || alert.cleared === true) continue;
    const targetWcId = alert.targetWcId;
    if (targetWcId !== undefined && targetWcId !== null) {
      const hasCallerWcId = options && options.wcId !== undefined && options.wcId !== null;
      if (!hasCallerWcId) {
        if (options && options.allowUnscopedSessionAlert === false) continue;
      } else if (String(options.wcId) !== String(targetWcId)) {
        continue;
      }
    }
    const copy = { ...alert };
    delete copy._recordedAtMs;
    out.push(copy);
  }
  out.sort((a, b) => {
    const sevDiff = getLsAlertSeverity(b.kind) - getLsAlertSeverity(a.kind);
    if (sevDiff !== 0) return sevDiff;
    return Number(b.detectedAt || 0) - Number(a.detectedAt || 0);
  });
  return out;
}

function getActiveLsHealthAlertState(options = {}) {
  const list = getActiveLsHealthAlerts(options);
  return list.length > 0 ? list[0] : null;
}

function clearActiveLsHealthAlertForRecovery(criteria = {}) {
  if (lsWatchdogState.activeAlerts.size === 0) return false;
  const reason = String(criteria.reason || 'recovered');
  const clearedEntries = [];

  if (criteria.anchorKey && lsWatchdogState.activeAlerts.has(String(criteria.anchorKey))) {
    const key = String(criteria.anchorKey);
    const rec = lsWatchdogState.activeAlerts.get(key);
    lsWatchdogState.activeAlerts.delete(key);
    closeOsNotificationByAnchor(key);
    clearedEntries.push(rec);
  } else if (criteria.alertId) {
    const targetId = String(criteria.alertId);
    for (const [key, rec] of Array.from(lsWatchdogState.activeAlerts.entries())) {
      if (rec && rec.id === targetId) {
        lsWatchdogState.activeAlerts.delete(key);
        closeOsNotificationByAnchor(key);
        clearedEntries.push(rec);
      }
    }
  } else if (criteria.kind === 'ls_rpc_unresponsive') {
    const rec = lsWatchdogState.activeAlerts.get('global:ls_rpc');
    if (rec) {
      const isTrajTimeout = rec.matchedPattern === 'ls_trajectory_rpc_timeout';
      if (isTrajTimeout && criteria.trajectoryRpcOk !== true) {
        lsWatchdogState.lsRpcRecoveryConsecutivePasses = 0;
        return false;
      }
      if (criteria.fromRecoveryPing === true || criteria.basicProbeOk === true) {
        lsWatchdogState.lsRpcRecoveryConsecutivePasses += 1;
        if (lsWatchdogState.lsRpcRecoveryConsecutivePasses < 2) {
          return false;
        }
      }
      lsWatchdogState.lsRpcRecoveryConsecutivePasses = 0;
      lsWatchdogState.activeAlerts.delete('global:ls_rpc');
      closeOsNotificationByAnchor('global:ls_rpc');
      clearedEntries.push(rec);
    }
  } else if (criteria.kind === 'fleet_sessions_stalled') {
    const rec = lsWatchdogState.activeAlerts.get('global:fleet');
    if (rec) {
      if (Array.isArray(criteria.healthyCascadeIds) && criteria.healthyCascadeIds.length > 0 && Array.isArray(rec.stalledCascadeIds) && rec.stalledCascadeIds.length > 0) {
        const healthyLower = new Set(criteria.healthyCascadeIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean));
        const remaining = rec.stalledCascadeIds.filter((id) => !healthyLower.has(String(id || '').trim().toLowerCase()));
        if (remaining.length >= 2) {
          const updated = {
            ...rec,
            stalledCascadeIds: remaining,
            stalledCount: remaining.length,
            cascadeId: remaining[0]
          };
          lsWatchdogState.activeAlerts.set('global:fleet', updated);
          syncLegacyActiveAlertMirror();
          broadcastLsHealthAlertToAllWindows(updated);
          return false;
        }
        if (remaining.length === 1) {
          lsWatchdogState.activeAlerts.delete('global:fleet');
          closeOsNotificationByAnchor('global:fleet');
          const singleCid = remaining[0];
          const singleKey = `cascade:${singleCid.toLowerCase()}`;
          const downgraded = {
            ...rec,
            id: `ls-alert-${Date.now()}-${++lsWatchdogState.hitCount}`,
            anchorKey: singleKey,
            kind: 'background_session_stalled',
            scope: 'background_session',
            cascadeId: singleCid,
            jumpCascadeId: singleCid,
            stalledCount: 1,
            stalledCascadeIds: [singleCid],
            _recordedAtMs: Date.now()
          };
          lsWatchdogState.activeAlerts.set(singleKey, downgraded);
          syncLegacyActiveAlertMirror();
          broadcastLsHealthAlertToAllWindows({
            cleared: true,
            reason: 'fleet_downgraded_single',
            alertId: rec.id,
            anchorKey: 'global:fleet',
            kind: rec.kind,
            cascadeId: rec.cascadeId
          });
          broadcastLsHealthAlertToAllWindows(downgraded);
          return true;
        }
      }
      lsWatchdogState.activeAlerts.delete('global:fleet');
      closeOsNotificationByAnchor('global:fleet');
      clearedEntries.push(rec);
    }
  } else {
    const targetKind = criteria.kind ? String(criteria.kind) : '';
    const targetCidLower = criteria.cascadeId ? String(criteria.cascadeId).trim().toLowerCase() : '';
    for (const [key, rec] of Array.from(lsWatchdogState.activeAlerts.entries())) {
      if (!rec) continue;
      let matched = false;
      if (targetKind && targetCidLower) {
        matched = rec.kind === targetKind && (
          String(rec.cascadeId || '').toLowerCase() === targetCidLower ||
          String(rec.abortableChildCascadeId || '').toLowerCase() === targetCidLower ||
          String(rec.parentCascadeId || '').toLowerCase() === targetCidLower
        );
      } else if (targetKind) {
        matched = rec.kind === targetKind;
      } else if (targetCidLower) {
        if (
          rec.kind !== 'fleet_sessions_stalled' &&
          rec.kind !== 'ls_rpc_unresponsive' &&
          rec.kind !== 'stalled_turn_ended_without_reply' &&
          rec.kind !== 'subagent_startup_stalled'
        ) {
          matched = String(rec.cascadeId || '').toLowerCase() === targetCidLower;
        }
      }
      if (matched) {
        lsWatchdogState.activeAlerts.delete(key);
        closeOsNotificationByAnchor(key);
        clearedEntries.push(rec);
      }
    }
  }

  if (clearedEntries.length === 0) return false;
  syncLegacyActiveAlertMirror();
  for (const prevAlert of clearedEntries) {
    broadcastLsHealthAlertToAllWindows({
      cleared: true,
      reason,
      alertId: prevAlert.id,
      anchorKey: prevAlert.anchorKey || computeLsAlertAnchorKey(prevAlert),
      kind: prevAlert.kind,
      ...(prevAlert.cascadeId ? { cascadeId: prevAlert.cascadeId } : {})
    });
  }
  return true;
}

function handleLsHealthAlertAction(payload = {}, ctx = {}) {
  const action = String(payload?.action || '').trim().toLowerCase();
  const anchorKey = typeof payload?.anchorKey === 'string' ? payload.anchorKey.trim() : '';
  const alertId = typeof payload?.alertId === 'string' ? payload.alertId.trim() : '';
  const kind = typeof payload?.kind === 'string' ? payload.kind.trim() : '';
  const cascadeId = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  if (action === 'dismiss' || action === 'clear_recovered') {
    const reason = action === 'dismiss'
      ? 'user_dismissed'
      : String(payload?.reason || 'recovered');
    const cleared = clearActiveLsHealthAlertForRecovery({
      ...(anchorKey ? { anchorKey } : {}),
      ...(alertId ? { alertId } : {}),
      ...(kind ? { kind } : {}),
      ...(cascadeId ? { cascadeId } : {}),
      ...(Array.isArray(payload?.healthyCascadeIds) ? { healthyCascadeIds: payload.healthyCascadeIds } : {}),
      reason
    });
    return { ok: true, action, cleared };
  }
  if (action === 'downgrade_diagnostic') {
    const targetKey = anchorKey || (cascadeId ? `cascade:${cascadeId.toLowerCase()}` : '');
    const existing = targetKey ? lsWatchdogState.activeAlerts.get(targetKey) : null;
    const now = Date.now();
    const hasNumericWcId = ctx?.wcId !== undefined && ctx.wcId !== null && Number.isInteger(Number(ctx.wcId));
    const diagPayload = {
      ...(existing || {}),
      id: `ls-alert-${now}-${++lsWatchdogState.hitCount}`,
      cleared: false,
      anchorKey: targetKey || computeLsAlertAnchorKey({ kind: 'stalled_turn_ended_without_reply', cascadeId }),
      kind: 'stalled_turn_ended_without_reply',
      matchedPattern: 'stalled_turn_ended_without_reply',
      cascadeId: cascadeId || existing?.cascadeId || '',
      jumpCascadeId: existing?.jumpCascadeId || cascadeId || '',
      detectedAt: now,
      excerpt: 'Session transitioned to idle without producing a valid reply.',
      ...(hasNumericWcId ? { targetWcId: Number(ctx.wcId) } : {}),
      _recordedAtMs: now
    };
    if (targetKey) {
      closeOsNotificationByAnchor(targetKey);
      lsWatchdogState.activeAlerts.set(targetKey, diagPayload);
      syncLegacyActiveAlertMirror();
    }
    const pub = { ...diagPayload };
    delete pub._recordedAtMs;
    if (ctx?.wc && typeof ctx.wc.send === 'function' && !(typeof ctx.wc.isDestroyed === 'function' && ctx.wc.isDestroyed())) {
      try { ctx.wc.send('context-meter:ls-health-alert', pub); } catch { }
    } else {
      broadcastLsHealthAlertToAllWindows(pub);
    }
    return { ok: true, action, alert: pub };
  }
  if (action === 'escalate_subagent_alert') {
    const safeCid = LS_WATCHDOG_STRICT_UUID_RE.test(cascadeId) ? cascadeId : '';
    const parentCidRaw = String(payload?.parentCascadeId || '').trim();
    const safeParentCid = LS_WATCHDOG_STRICT_UUID_RE.test(parentCidRaw) ? parentCidRaw : '';
    const rootCidRaw = String(payload?.rootCascadeId || '').trim();
    const safeRootCid = LS_WATCHDOG_STRICT_UUID_RE.test(rootCidRaw) ? rootCidRaw : safeParentCid;
    const childCidRaw = String(payload?.abortableChildCascadeId || '').trim();
    const safeChildCid = LS_WATCHDOG_STRICT_UUID_RE.test(childCidRaw) ? childCidRaw : safeCid;
    if (!safeCid && !safeParentCid) {
      return { ok: false, error: 'invalid_escalation_target' };
    }
    const abortFailed = payload?.abortReverifyFailed === true;
    const emitted = emitVerifiedLsHealthAlert(
      ctx?.wc || null,
      {
        kind: 'subagent_startup_stalled',
        matchedPattern: abortFailed ? 'subagent_abort_reverify_failed' : 'subagent_child_zero_step_stalled',
        stuckPhase: String(payload?.stuckPhase || (safeChildCid ? 'child_zero_step' : 'pre_spawn')),
        abortReverifyFailed: abortFailed,
        cascadeId: safeCid || safeChildCid || safeParentCid,
        abortableChildCascadeId: safeChildCid || null,
        parentCascadeId: safeParentCid,
        rootCascadeId: safeRootCid,
        jumpCascadeId: safeRootCid || safeParentCid || safeCid,
        excerpt: abortFailed
          ? 'Targeted subagent abort did not unblock parent within 15s; hot restart recommended.'
          : 'Subagent stayed stuck at 0 steps in Starting.',
        stalledMs: Number.isFinite(Number(payload?.stalledMs)) ? Number(payload.stalledMs) : 45000,
        scope: 'subagent_startup',
        stalledCount: 1,
        stalledCascadeIds: [safeCid || safeChildCid || safeParentCid]
      },
      {
        captureSnapshot: false,
        forceCooldownBypass: true,
        allowHostGuardFallback: ctx?.allowHostGuardFallback === true,
        ...(typeof payload?.documentHidden === 'boolean' ? { documentHidden: payload.documentHidden } : {})
      }
    );
    return { ok: true, action, alert: emitted || null };
  }
  return { ok: false, error: 'unsupported_alert_action' };
}

function matchLanguageServerFreezeConsoleMessage(rawMessage) {
  return lsWatchdogProbe.matchLanguageServerFreezeConsoleMessage(rawMessage, sanitizeDiagnosticString);
}

function classifyLanguageServerChildProcess(proc, context = {}) {
  return lsWatchdogProbe.classifyLanguageServerChildProcess(proc, context);
}

function classifyLanguageServerProcessTree(snapshot = {}) {
  return lsWatchdogProbe.classifyLanguageServerProcessTree(snapshot);
}

function sanitizeProcessCommandLineForDiagnostic(rawCmd) {
  const s = String(rawCmd || '').trim();
  if (!s) return '';
  const cleaned = s
    .replace(PREFIXED_CLI_SECRET_FLAG_RE, '$1<redacted>')
    .replace(/(Authorization\s*:\s*(?:Bearer|Basic)\s+)\S+/gi, '$1<redacted>');
  return sanitizeDiagnosticString(cleaned, { redactPii: true }).slice(0, 220);
}

function captureLanguageServerProcessTreeSnapshotAsync(options = {}) {
  return lsWatchdogProbe.captureLanguageServerProcessTreeSnapshotAsync(options, {
    detectCurrentHostLanguageServer,
    sanitizeProcessCommandLineForDiagnostic
  });
}

function broadcastLsHealthAlertToAllWindows(payload, extraWcs = []) {
  const sentWcs = new Set();
  const trySend = (wc) => {
    if (!wc || sentWcs.has(wc)) return;
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return;
    sentWcs.add(wc);
    try {
      wc.send?.('context-meter:ls-health-alert', payload);
    } catch { }
  };
  for (const extra of (Array.isArray(extraWcs) ? extraWcs : [])) {
    trySend(extra);
  }
  for (const win of Array.from(activeBoundWindows)) {
    trySend(getWindowWebContents(win));
  }
  try {
    const electronMod = require('electron');
    const BrowserWindowCls = electronMod?.BrowserWindow;
    const BaseWindowCls = electronMod?.BaseWindow;
    const wins = [
      ...(typeof BrowserWindowCls?.getAllWindows === 'function' ? BrowserWindowCls.getAllWindows() : []),
      ...(typeof BaseWindowCls?.getAllWindows === 'function' ? BaseWindowCls.getAllWindows() : [])
    ];
    for (const w of wins) {
      trySend(getWindowWebContents(w));
    }
  } catch { }
  return sentWcs.size;
}

function getAllActiveElectronWindowsSafe() {
  const seen = new Set();
  const list = [];
  const addWin = (w) => {
    if (!w || seen.has(w)) return;
    if (typeof w.isDestroyed === 'function' && w.isDestroyed()) return;
    seen.add(w);
    list.push(w);
  };
  for (const win of Array.from(activeBoundWindows)) {
    addWin(win);
  }
  try {
    const electronMod = require('electron');
    const BrowserWindowCls = electronMod?.BrowserWindow;
    const BaseWindowCls = electronMod?.BaseWindow;
    const all = [
      ...(typeof BrowserWindowCls?.getAllWindows === 'function' ? BrowserWindowCls.getAllWindows() : []),
      ...(typeof BaseWindowCls?.getAllWindows === 'function' ? BaseWindowCls.getAllWindows() : [])
    ];
    for (const w of all) addWin(w);
  } catch { }
  return list;
}

function broadcastSessionRecoveryEventToAllWindows(payload, extraWcs = []) {
  const sentWcs = new Set();
  const trySend = (wc) => {
    if (!wc || sentWcs.has(wc)) return;
    if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return;
    sentWcs.add(wc);
    try {
      wc.send?.('context-meter:session-recovery-event', payload);
    } catch { }
  };
  for (const extra of (Array.isArray(extraWcs) ? extraWcs : [])) {
    trySend(extra);
  }
  for (const win of getAllActiveElectronWindowsSafe()) {
    trySend(getWindowWebContents(win));
  }
  return sentWcs.size;
}

function getMainSessionRecoveryCoordinator() {
  const { getSharedSessionRecoveryCoordinator } = require('./session-recovery-coordinator');
  return getSharedSessionRecoveryCoordinator({
    getWindows: getAllActiveElectronWindowsSafe,
    getWindowWebContents,
    broadcastEvent: (ev) => broadcastSessionRecoveryEventToAllWindows(ev)
  });
}

async function handleSessionRecoveryAction(payload = {}, ctx = {}) {
  const coordinator = getMainSessionRecoveryCoordinator();
  return await coordinator.handleAction(payload && typeof payload === 'object' ? payload : {}, ctx);
}

function isTrustedConsoleSourceId(rawSourceId, mainOrigin) {
  const src = String(rawSourceId || '').trim();
  if (!src) return true;
  const lower = src.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('javascript:') || lower.startsWith('about:')) {
    return false;
  }
  if (lower.startsWith('blob:')) {
    const inner = src.slice(5);
    try {
      const innerUrl = new URL(inner);
      return Boolean(mainOrigin && innerUrl.origin === mainOrigin);
    } catch {
      return false;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(src)) {
    try {
      const parsed = new URL(src);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        if (!isLoopbackHostname(parsed.hostname)) return false;
        return !mainOrigin || parsed.origin === mainOrigin;
      }
      if (parsed.protocol === 'vscode-file:' || parsed.protocol === 'vscode-app:' || parsed.protocol === 'devtools:') {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }
  return true;
}

const SESSION_SCOPED_LS_ALERT_KINDS = new Set([
  'silent_turn_stalled',
  'background_session_stalled',
  'executor_input_stalled',
  'start_confirmation_timed_out',
  'subagent_startup_stalled',
  'stalled_turn_ended_without_reply'
]);

function isTrustedMainFrameConsoleEvent(wc, event, sourceId = '') {
  if (!wc || typeof wc !== 'object') return false;
  try {
    if (event && typeof event === 'object' && event.frame && wc.mainFrame && event.frame !== wc.mainFrame) {
      return false;
    }
    const rawUrl = typeof wc.getURL === 'function' ? String(wc.getURL() || '') : '';
    if (!rawUrl) return false;
    const parsed = new URL(rawUrl);
    const isDesktopAppScheme = parsed.protocol === 'vscode-file:' || parsed.protocol === 'vscode-app:';
    let mainOrigin = '';
    if (!isDesktopAppScheme) {
      const portNum = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : (parsed.protocol === 'http:' ? 80 : 0));
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isLoopbackHostname(parsed.hostname) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        return false;
      }
      mainOrigin = parsed.origin;
    }
    const effectiveSourceId = sourceId || (event && typeof event === 'object' ? event.sourceId : '');
    if (!isTrustedConsoleSourceId(effectiveSourceId, mainOrigin)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function emitVerifiedLsHealthAlert(wc, alertSpec, options = {}) {
  if (!alertSpec || !alertSpec.kind) return null;
  if (options.ignoreWatchdogToggle !== true && !isLsHealthWatchdogEnabledInSettings(options)) {
    return { suppressed: true, disabled: true, kind: alertSpec.kind };
  }
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const cooldownMs = Number.isFinite(Number(options.cooldownMs))
    ? Math.max(0, Number(options.cooldownMs))
    : LS_WATCHDOG_ALERT_COOLDOWN_MS;
  const prevWcAt = (wc && typeof wc === 'object') ? (lsWatchdogState.lastAlertByWc.get(wc) || 0) : 0;
  const globalGap = lsWatchdogState.lastAlertAt > 0 ? (now - lsWatchdogState.lastAlertAt) : Infinity;
  const wcGap = prevWcAt > 0 ? (now - prevWcAt) : Infinity;
  const nextSeverity = getLsAlertSeverity(alertSpec.kind);
  const prevSeverity = lsWatchdogState.activeAlert ? getLsAlertSeverity(lsWatchdogState.activeAlert.kind) : 0;
  const isSeverityUpgrade = nextSeverity > prevSeverity;
  lsWatchdogState.hitCount += 1;

  if (
    cooldownMs > 0
    && !isSeverityUpgrade
    && ((prevWcAt > 0 && wcGap < cooldownMs) || (lsWatchdogState.lastAlertAt > 0 && globalGap < cooldownMs))
  ) {
    return { throttled: true, hitCount: lsWatchdogState.hitCount, kind: alertSpec.kind };
  }

  lsWatchdogState.lastAlertAt = now;
  if (wc && typeof wc === 'object') {
    lsWatchdogState.lastAlertByWc.set(wc, now);
  }
  const hostLs = detectCurrentHostLanguageServer(options);
  const hostLsPid = (hostLs && Number.isInteger(hostLs.pid) && hostLs.pid > 0) ? hostLs.pid : null;
  const hasLiveTargetWc = Boolean(
    wc
    && typeof wc === 'object'
    && typeof wc.send === 'function'
    && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed())
  );
  const isFleetScoped = alertSpec.kind === 'fleet_sessions_stalled' || alertSpec.scope === 'multi_session_fleet';
  const isSessionScoped = SESSION_SCOPED_LS_ALERT_KINDS.has(alertSpec.kind) && !isFleetScoped && hasLiveTargetWc;
  const strictUuidRe = LS_WATCHDOG_STRICT_UUID_RE;
  const safeCascadeIdRaw = String(alertSpec.cascadeId || '').trim();
  const safeCascadeId = strictUuidRe.test(safeCascadeIdRaw) ? safeCascadeIdRaw : '';
  const safeParentCidRaw = String(alertSpec.parentCascadeId || '').trim();
  const safeParentCid = strictUuidRe.test(safeParentCidRaw) ? safeParentCidRaw : '';
  const safeRootCidRaw = String(alertSpec.rootCascadeId || '').trim();
  const safeRootCid = strictUuidRe.test(safeRootCidRaw) ? safeRootCidRaw : '';
  const safeAbortableChildRaw = String(alertSpec.abortableChildCascadeId || '').trim();
  const safeAbortableChild = strictUuidRe.test(safeAbortableChildRaw) ? safeAbortableChildRaw : '';
  const safeJumpRaw = String(alertSpec.jumpCascadeId || safeRootCid || safeParentCid || safeCascadeId).trim();
  const safeJumpCid = strictUuidRe.test(safeJumpRaw) ? safeJumpRaw : '';
  const safeStepTypeRaw = String(alertSpec.lastStepType || '').trim().slice(0, 80);
  const safeLastStepType = /^[A-Z0-9_.:-]{1,80}$/i.test(safeStepTypeRaw) ? safeStepTypeRaw : '';
  const safeStalledIds = Array.isArray(alertSpec.stalledCascadeIds)
    ? alertSpec.stalledCascadeIds.map((id) => String(id || '').trim()).filter((id) => strictUuidRe.test(id)).slice(0, 12)
    : [];
  const anchorKey = computeLsAlertAnchorKey({
    kind: alertSpec.kind,
    scope: alertSpec.scope,
    cascadeId: safeCascadeId,
    parentCascadeId: safeParentCid,
    abortableChildCascadeId: safeAbortableChild
  });
  const parsedInvokeStepIndex = typeof alertSpec.invokeStepIndex === 'number'
    ? (Number.isInteger(alertSpec.invokeStepIndex) && alertSpec.invokeStepIndex >= 0 ? alertSpec.invokeStepIndex : null)
    : (typeof alertSpec.invokeStepIndex === 'string' && /^\d+$/.test(alertSpec.invokeStepIndex.trim())
      ? Number(alertSpec.invokeStepIndex.trim())
      : null);
  const alertPayload = {
    id: `ls-alert-${now}-${lsWatchdogState.hitCount}`,
    anchorKey,
    cleared: false,
    kind: alertSpec.kind,
    matchedPattern: alertSpec.matchedPattern || alertSpec.kind,
    hitCount: lsWatchdogState.hitCount,
    detectedAt: now,
    hostLsPid,
    excerpt: sanitizeDiagnosticString(String(alertSpec.excerpt || ''), { redactPii: true }).slice(0, 240),
    ...(isSessionScoped && wc.id !== undefined ? { targetWcId: wc.id } : {}),
    ...(safeCascadeId ? { cascadeId: safeCascadeId } : {}),
    ...(safeParentCid ? { parentCascadeId: safeParentCid } : {}),
    ...(safeRootCid ? { rootCascadeId: safeRootCid } : {}),
    ...(safeJumpCid ? { jumpCascadeId: safeJumpCid } : {}),
    ...(alertSpec.stuckPhase ? { stuckPhase: String(alertSpec.stuckPhase) } : {}),
    ...(alertSpec.abortReverifyFailed === true ? { abortReverifyFailed: true } : {}),
    ...(safeAbortableChild ? { abortableChildCascadeId: safeAbortableChild } : (alertSpec.abortableChildCascadeId === null ? { abortableChildCascadeId: null } : {})),
    ...(parsedInvokeStepIndex !== null ? { invokeStepIndex: parsedInvokeStepIndex } : {}),
    ...(Number.isFinite(Number(alertSpec.parentStepCount)) ? { parentStepCount: Number(alertSpec.parentStepCount) } : {}),
    ...(Number.isFinite(Number(alertSpec.baselineStepCount)) ? { baselineStepCount: Number(alertSpec.baselineStepCount) } : {}),
    ...(typeof alertSpec.baselineStepSig === 'string' && alertSpec.baselineStepSig ? { baselineStepSig: alertSpec.baselineStepSig.slice(0, 256) } : {}),
    ...(Number.isFinite(Number(alertSpec.siblingActiveCount)) ? { siblingActiveCount: Number(alertSpec.siblingActiveCount) } : {}),
    ...(Number.isFinite(Number(alertSpec.stalledMs)) ? { stalledMs: Number(alertSpec.stalledMs) } : {}),
    ...(alertSpec.scope ? { scope: String(alertSpec.scope) } : {}),
    ...(Number.isFinite(Number(alertSpec.stalledCount)) && Number(alertSpec.stalledCount) > 0
      ? { stalledCount: Number(alertSpec.stalledCount) }
      : {}),
    ...(safeStalledIds.length > 0 ? { stalledCascadeIds: safeStalledIds } : {}),
    ...(safeLastStepType ? { lastStepType: safeLastStepType } : {}),
    ...(Number.isFinite(Number(alertSpec.hookChildCount)) ? { hookChildCount: Number(alertSpec.hookChildCount) } : {})
  };
  if (alertSpec.kind === 'ls_rpc_unresponsive') {
    lsWatchdogState.lsRpcRecoveryConsecutivePasses = 0;
  }
  const existingForAnchor = lsWatchdogState.activeAlerts.get(anchorKey);
  const existingFresh = Boolean(
    existingForAnchor && (!existingForAnchor.detectedAt || (now - Number(existingForAnchor.detectedAt)) <= LS_WATCHDOG_ACTIVE_ALERT_TTL_MS)
  );
  if (!existingFresh || getLsAlertSeverity(alertPayload.kind) >= getLsAlertSeverity(existingForAnchor.kind)) {
    lsWatchdogState.activeAlerts.set(anchorKey, { ...alertPayload, _recordedAtMs: Date.now() });
    pruneExpiredLsActiveAlerts(now, Number.isFinite(Number(options.now)));
    syncLegacyActiveAlertMirror();
  }

  if (isSessionScoped) {
    try {
      wc.send('context-meter:ls-health-alert', alertPayload);
    } catch { }
  } else {
    broadcastLsHealthAlertToAllWindows(alertPayload, wc ? [wc] : []);
  }
  if (options.suppressDesktopNotification !== true) {
    showBackgroundDesktopNotification(alertPayload, wc, options);
  }

  const preCapturedSnapshot = (options.preCapturedSnapshot && typeof options.preCapturedSnapshot === 'object')
    ? options.preCapturedSnapshot
    : null;
  const shouldCaptureSnapshot = !preCapturedSnapshot
    && options.captureSnapshot !== false
    && !lsWatchdogState.snapshotInFlight
    && (globalGap >= cooldownMs || lsWatchdogState.hitCount === 1);
  if (preCapturedSnapshot) {
    logDiagnostic('ls_watchdog:freeze_detected', {
      wcId: wc?.id ?? null,
      kind: alertSpec.kind,
      hitCount: lsWatchdogState.hitCount,
      excerpt: alertPayload.excerpt,
      snapshot: preCapturedSnapshot
    });
  } else if (shouldCaptureSnapshot) {
    lsWatchdogState.snapshotInFlight = true;
    const captureFn = typeof options._captureSnapshot === 'function'
      ? options._captureSnapshot
      : captureLanguageServerProcessTreeSnapshotAsync;
    Promise.resolve(captureFn(options))
      .then((snapshot) => {
        logDiagnostic('ls_watchdog:freeze_detected', {
          wcId: wc?.id ?? null,
          kind: alertSpec.kind,
          hitCount: lsWatchdogState.hitCount,
          excerpt: alertPayload.excerpt,
          snapshot
        });
      })
      .catch(() => {
        logDiagnostic('ls_watchdog:freeze_detected', {
          wcId: wc?.id ?? null,
          kind: alertSpec.kind,
          hitCount: lsWatchdogState.hitCount,
          excerpt: alertPayload.excerpt,
          snapshotError: 'snapshot_capture_failed'
        });
      })
      .finally(() => {
        lsWatchdogState.snapshotInFlight = false;
      });
  } else {
    logDiagnostic('ls_watchdog:freeze_detected', {
      wcId: wc?.id ?? null,
      kind: alertSpec.kind,
      hitCount: lsWatchdogState.hitCount,
      excerpt: alertPayload.excerpt,
      snapshotSkipped: true
    });
  }

  return alertPayload;
}

function handleRendererConsoleForLsWatchdog(wc, message, options = {}) {
  if (options.isWarnOrError === false) return null;
  if (options.level !== undefined && Number(options.level) < 2) return null;
  if (options.ignoreWatchdogToggle !== true && !isLsHealthWatchdogEnabledInSettings(options)) {
    return null;
  }
  const frameObj = options.frame || options.event?.frame || null;
  if (frameObj && wc && typeof wc === 'object' && wc.mainFrame && frameObj !== wc.mainFrame) {
    return null;
  }
  const sourceId = String(options.sourceId || options.event?.sourceId || '').trim();
  if (
    (options.enforceTrustedOrigin === true || options.event || options.frame || sourceId)
    && !isTrustedMainFrameConsoleEvent(wc, options.event || (frameObj ? { frame: frameObj } : null), sourceId)
  ) {
    return null;
  }
  const hit = matchLanguageServerFreezeConsoleMessage(message);
  if (!hit) return null;
  return emitVerifiedLsHealthAlert(wc, hit, options);
}

function isOwnUserProcessPidAlive(pid, options = {}) {
  const pidNum = Number(pid);
  if (!Number.isInteger(pidNum) || pidNum <= 0) return false;
  if (typeof options._isPidAlive === 'function') {
    return Boolean(options._isPidAlive(pidNum));
  }
  const killFn = typeof options._kill === 'function' ? options._kill : (p, sig) => process.kill(p, sig);
  try {
    killFn(pidNum, 0);
    return true;
  } catch {
    return false;
  }
}

function verifyManagedLsPidIdentitySync(pid, options = {}) {
  const pidNum = Number(pid);
  if (!Number.isInteger(pidNum) || pidNum <= 0) return false;
  if (typeof options._verifyPidIdentity === 'function') {
    const res = options._verifyPidIdentity(pidNum, options);
    return Boolean(res && typeof res === 'object' ? res.matched : res);
  }
  try {
    const enhanceMod = options.enhanceModule || require('./meter-enhance');
    if (typeof enhanceMod.queryLanguageServerProcessIdentitySync === 'function') {
      return Boolean(enhanceMod.queryLanguageServerProcessIdentitySync(pidNum, options)?.matched);
    }
  } catch { }
  return false;
}

const DEFAULT_MAX_DAEMON_HUB_AGE_MS = 24 * 60 * 60 * 1000;

function resolveOriginDaemonLsPid(senderOrigin, options = {}) {
  if (!senderOrigin || typeof senderOrigin !== 'string') return null;
  let portNum = 0;
  try {
    const parsed = new URL(senderOrigin);
    if (!isLoopbackHostname(parsed.hostname)) return null;
    portNum = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  } catch {
    return null;
  }
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  try {
    const localApi = options.localApi || require('./local-api');
    const hasCustomDiscover = typeof options._discoverLiveDaemonHubs === 'function';
    const discoverFn = hasCustomDiscover
      ? options._discoverLiveDaemonHubs
      : localApi.discoverLiveDaemonHubs;
    if (typeof discoverFn !== 'function') return null;
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    const maxDaemonAgeMs = Number.isFinite(Number(options.maxDaemonAgeMs))
      ? Math.max(1000, Number(options.maxDaemonAgeMs))
      : DEFAULT_MAX_DAEMON_HUB_AGE_MS;
    const shouldVerifyIdentity = typeof options._verifyPidIdentity === 'function'
      || options.verifyDaemonPidIdentity === true
      || !hasCustomDiscover;
    const hubs = discoverFn({ ...options, allowDaemonFallback: true }) || [];
    for (const hub of hubs) {
      if (!hub || typeof hub !== 'object') continue;
      const hubPid = Number(hub.pid);
      if (!Number.isInteger(hubPid) || hubPid <= 1 || hubPid === process.pid) continue;
      const hubMtimeMs = Number(hub.mtimeMs);
      if (Number.isFinite(hubMtimeMs) && hubMtimeMs > 0) {
        if (hubMtimeMs > now + 5 * 60 * 1000 || (now - hubMtimeMs) > maxDaemonAgeMs) {
          continue;
        }
      }
      const hubPorts = [
        Number(hub.port),
        Number(hub.httpPort),
        Number(hub.httpsPort),
        Number(hub.extensionServerPort)
      ];
      if (hub.origin) {
        try {
          const hu = new URL(hub.origin);
          hubPorts.push(Number(hu.port));
        } catch { }
      }
      if (!hubPorts.includes(portNum)) continue;
      if (shouldVerifyIdentity) {
        if (!isOwnUserProcessPidAlive(hubPid, options)) continue;
        if (!verifyManagedLsPidIdentitySync(hubPid, { ...options, hubMtimeMs })) continue;
      }
      return hubPid;
    }
  } catch { }
  return null;
}

async function terminateSingleHostLsPidGracefullyAsync(proc, pid, options = {}) {
  if (typeof options._terminateHostProc === 'function') {
    await Promise.resolve(options._terminateHostProc(proc, pid));
    return;
  }
  const pidNum = Number(pid);
  if (!Number.isInteger(pidNum) || pidNum <= 0) return;
  const isProcHandleExited = () => Boolean(
    proc && ((proc.exitCode ?? null) !== null || (proc.signalCode ?? null) !== null)
  );
  if (isProcHandleExited() || (proc && proc.killed === true && !isOwnUserProcessPidAlive(pidNum, options))) {
    return;
  }
  const gracefulWaitMs = Number.isFinite(Number(options.gracefulWaitMs))
    ? Math.max(0, Number(options.gracefulWaitMs))
    : 1500;
  const platform = options.platform || process.platform;
  const execFileFn = typeof options._execFile === 'function' ? options._execFile : execFile;
  const killFn = typeof options._kill === 'function' ? options._kill : (p, sig) => process.kill(p, sig);
  const canForceEscalate = () => {
    if (isProcHandleExited()) return false;
    if (!isOwnUserProcessPidAlive(pidNum, options)) return false;
    if (typeof options._verifyPidIdentity === 'function') {
      return verifyManagedLsPidIdentitySync(pidNum, options);
    }
    if (typeof options._execFile !== 'function' && typeof options._kill !== 'function' && options.skipPreKillIdentityCheck !== true) {
      return verifyManagedLsPidIdentitySync(pidNum, options);
    }
    return true;
  };
  if (platform === 'win32') {
    await new Promise((resolve) => {
      execFileFn('taskkill.exe', ['/PID', String(pidNum)], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true
      }, async (err) => {
        if (!err) {
          const deadline = Date.now() + gracefulWaitMs;
          while (Date.now() < deadline && !isProcHandleExited() && isOwnUserProcessPidAlive(pidNum, options)) {
            await new Promise((r) => setTimeout(r, Math.min(100, Math.max(15, deadline - Date.now()))));
          }
          if (isProcHandleExited() || !isOwnUserProcessPidAlive(pidNum, options)) {
            resolve();
            return;
          }
        }
        if (!canForceEscalate()) {
          resolve();
          return;
        }
        execFileFn('taskkill.exe', ['/PID', String(pidNum), '/T', '/F'], {
          encoding: 'utf8',
          timeout: 5000,
          windowsHide: true
        }, (forceErr) => {
          if (forceErr && !isProcHandleExited() && isOwnUserProcessPidAlive(pidNum, options)) {
            try { proc?.kill?.('SIGTERM'); } catch { }
          }
          resolve();
        });
      });
    });
    return;
  }
  try {
    if (proc && typeof proc.kill === 'function') proc.kill('SIGTERM');
    else killFn(pidNum, 'SIGTERM');
  } catch {
    try { killFn(pidNum, 'SIGTERM'); } catch { }
  }
  const deadline = Date.now() + gracefulWaitMs;
  while (Date.now() < deadline && !isProcHandleExited() && isOwnUserProcessPidAlive(pidNum, options)) {
    await new Promise((r) => setTimeout(r, Math.min(100, Math.max(15, deadline - Date.now()))));
  }
  if (canForceEscalate()) {
    try { killFn(pidNum, 'SIGKILL'); } catch { }
  }
}

function notifyCloudCodeProxyAfterLsRestart(options = {}) {
  try {
    const proxyObj = options.cloudCodeProxy || getMainCloudCodeProxy(options);
    if (!proxyObj || typeof proxyObj.ensureLanguageServerBound !== 'function') return false;
    const status = typeof proxyObj.getStatus === 'function' ? proxyObj.getStatus() : null;
    if (status && status.enabled !== true && status.customModelsEnabled !== true) return false;
    void Promise.resolve(proxyObj.ensureLanguageServerBound({ minIntervalMs: 0, force: true })).catch(() => { });
    return true;
  } catch {
    return false;
  }
}

function resetWatchdogAndCsrfAfterLsRestart() {
  lsWatchdogState.activeAlerts.clear();
  lsWatchdogState.activeAlert = null;
  lsWatchdogState.activeAlertRecordedAtMs = 0;
  lsWatchdogState.lsRpcRecoveryConsecutivePasses = 0;
  lsWatchdogState.hitCount = 0;
  closeAllOsNotifications();
  try { capturedCsrfByOrigin.clear(); } catch { }
  lsWatchdogProbe.resetWatchdogProbeCachesForTest();
}

async function broadcastLsRestartBeforeAndWait(restartId, options = {}) {
  broadcastLsHealthAlertToAllWindows({
    cleared: false,
    phase: 'ls_restart_before',
    reason: 'ls_restart_before',
    restartId,
    restartingAt: Date.now()
  }, options.wc ? [options.wc] : []);
  const preFlushWaitMs = Number.isFinite(Number(options.preRestartFlushWaitMs))
    ? Math.max(0, Math.min(1500, Number(options.preRestartFlushWaitMs)))
    : (typeof options._terminateHostProc === 'function' || Boolean(options.enhanceModule) ? 0 : 300);
  if (preFlushWaitMs > 0) {
    await new Promise((r) => setTimeout(r, preFlushWaitMs));
  }
}

async function restartLanguageServersWithCliGuard(options = {}) {
  const isQuittingNow = typeof options.getAppQuitting === 'function'
    ? Boolean(options.getAppQuitting())
    : getAppQuitting();
  if (isQuittingNow && options.ignoreQuittingForTest !== true) {
    return { ok: false, code: 'HOST_APP_QUITTING', error: 'host_app_quitting' };
  }
  if (lsWatchdogState.restartInFlight) {
    return lsWatchdogState.restartInFlight;
  }
  const cooldownMs = Number.isFinite(Number(options.restartCooldownMs))
    ? Math.max(0, Number(options.restartCooldownMs))
    : LS_RESTART_COOLDOWN_MS;
  const now = Date.now();
  if (cooldownMs > 0 && lsWatchdogState.lastRestartCompletedAt > 0 && (now - lsWatchdogState.lastRestartCompletedAt) < cooldownMs) {
    return {
      ok: false,
      code: 'LS_RESTART_COOLDOWN',
      error: 'ls_restart_cooldown',
      retryAfterMs: cooldownMs - (now - lsWatchdogState.lastRestartCompletedAt)
    };
  }
  const enhanceMod = options.enhanceModule || require('./meter-enhance');
  const task = Promise.resolve()
    .then(() => broadcastLsRestartBeforeAndWait(`ls-restart-cli-${Date.now()}`, options))
    .then(() => enhanceMod.restartLanguageServersAsync({ includeCli: true }))
    .then((res) => {
      if (res && res.ok) {
        resetWatchdogAndCsrfAfterLsRestart();
        notifyCloudCodeProxyAfterLsRestart(options);
        broadcastLsHealthAlertToAllWindows({
          cleared: true,
          reason: 'ls_restarted',
          restartedAt: Date.now()
        }, options.wc ? [options.wc] : []);
      }
      return res;
    })
    .finally(() => {
      lsWatchdogState.lastRestartCompletedAt = Date.now();
      if (lsWatchdogState.restartInFlight === task) {
        lsWatchdogState.restartInFlight = null;
      }
    });
  lsWatchdogState.restartInFlight = task;
  return task;
}

async function restartCurrentHostLanguageServer(options = {}) {
  const isQuittingNow = typeof options.getAppQuitting === 'function'
    ? Boolean(options.getAppQuitting())
    : getAppQuitting();
  if (isQuittingNow && options.ignoreQuittingForTest !== true) {
    return { ok: false, code: 'HOST_APP_QUITTING', error: 'host_app_quitting' };
  }
  if (lsWatchdogState.restartInFlight) {
    return lsWatchdogState.restartInFlight;
  }
  const cooldownMs = Number.isFinite(Number(options.restartCooldownMs))
    ? Math.max(0, Number(options.restartCooldownMs))
    : LS_RESTART_COOLDOWN_MS;
  const now = Date.now();
  if (cooldownMs > 0 && lsWatchdogState.lastRestartCompletedAt > 0 && (now - lsWatchdogState.lastRestartCompletedAt) < cooldownMs) {
    return {
      ok: false,
      code: 'LS_RESTART_COOLDOWN',
      error: 'ls_restart_cooldown',
      retryAfterMs: cooldownMs - (now - lsWatchdogState.lastRestartCompletedAt)
    };
  }

  const runRestart = async () => {
    const hostLs = detectCurrentHostLanguageServer(options);
    if (hostLs && hostLs.running && hostLs.proc && hostLs.pid) {
      const pid = hostLs.pid;
      const plannedToken = { pid, expiresAt: Date.now() + 15000 };
      try {
        if (typeof hostLs.lsMod.setIntentionalTermination === 'function') {
          hostLs.lsMod.setIntentionalTermination(false);
        }
        global.__AG_METER_PLANNED_LS_RESTART__ = plannedToken;
        const restartId = `ls-restart-${Date.now()}-${pid}`;
        broadcastLsHealthAlertToAllWindows({
          cleared: false,
          phase: 'ls_restart_before',
          reason: 'ls_restart_before',
          restartId,
          restartingAt: Date.now()
        }, options.wc ? [options.wc] : []);
        const preFlushWaitMs = Number.isFinite(Number(options.preRestartFlushWaitMs))
          ? Math.max(0, Math.min(1500, Number(options.preRestartFlushWaitMs)))
          : (typeof options._terminateHostProc === 'function' ? 0 : 300);
        if (preFlushWaitMs > 0) {
          await new Promise((r) => setTimeout(r, preFlushWaitMs));
        }
        await terminateSingleHostLsPidGracefullyAsync(hostLs.proc, pid, options);
        const shouldWaitReady = options.awaitLsReady !== undefined
          ? Boolean(options.awaitLsReady)
          : (typeof options._terminateHostProc !== 'function');
        let readyInfo = { ready: true, pid: null, port: null, rpcVerified: false };
        if (shouldWaitReady) {
          readyInfo = await awaitHostLanguageServerReady(pid, options);
        }
        if (shouldWaitReady && !readyInfo.ready) {
          return {
            ok: false,
            mode: 'host-ls-child',
            killed: [`language_server#${pid}`],
            pid,
            lsReady: false,
            newPid: null,
            newPort: null,
            error: 'ls_restart_not_ready'
          };
        }
        resetWatchdogAndCsrfAfterLsRestart();
        notifyCloudCodeProxyAfterLsRestart(options);
        broadcastLsHealthAlertToAllWindows({
          cleared: true,
          reason: 'ls_restarted',
          restartedAt: Date.now(),
          newPid: readyInfo.pid || null
        }, options.wc ? [options.wc] : []);
        return {
          ok: true,
          mode: 'host-ls-child',
          killed: [`language_server#${pid}`],
          pid,
          lsReady: Boolean(readyInfo.ready),
          rpcVerified: Boolean(readyInfo.rpcVerified),
          newPid: readyInfo.pid,
          newPort: readyInfo.port
        };
      } catch (err) {
        return { ok: false, mode: 'host-ls-child', error: err?.message || 'restart_host_ls_failed' };
      } finally {
        if (global.__AG_METER_PLANNED_LS_RESTART__ === plannedToken) {
          global.__AG_METER_PLANNED_LS_RESTART__ = false;
        }
      }
    }

    const enhanceMod = options.enhanceModule || require('./meter-enhance');
    const restartAsyncFn = enhanceMod.restartLanguageServersAsync;
    const isHostAntigravityExec = Boolean(
      process.execPath && /antigravity/i.test(path.basename(String(process.execPath)))
    );
    const hostExecDir = isHostAntigravityExec ? path.dirname(path.resolve(process.execPath)) : '';

    const awaitFallbackLsReady = async (killedPid, fallbackMode) => {
      const shouldWaitFallback = options.awaitLsReady !== false && (
        options.awaitLsReady === true
        || typeof options.awaitReadyFn === 'function'
        || typeof options._verifyLsRpcReady === 'function'
        || !options.enhanceModule
      );
      if (!shouldWaitFallback) {
        return { ready: true, pid: null, port: null, rpcVerified: false };
      }
      if (typeof options.awaitReadyFn === 'function') {
        return await Promise.resolve(options.awaitReadyFn(killedPid, options));
      }
      const timeoutMs = Number.isFinite(Number(options.lsReadyTimeoutMs))
        ? Math.max(200, Number(options.lsReadyTimeoutMs))
        : 6500;
      const pollMs = Number.isFinite(Number(options.lsReadyPollMs))
        ? Math.max(40, Number(options.lsReadyPollMs))
        : 150;
      let originPort = 0;
      if (options.senderOrigin) {
        try {
          const u = new URL(options.senderOrigin);
          if (isLoopbackHostname(u.hostname)) {
            originPort = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
          }
        } catch { }
      }
      const localApi = options.localApi || require('./local-api');
      const discoverFn = typeof options._discoverLiveDaemonHubs === 'function'
        ? options._discoverLiveDaemonHubs
        : localApi.discoverLiveDaemonHubs;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hostNow = detectCurrentHostLanguageServer(options);
        if (hostNow && hostNow.running && hostNow.pid && hostNow.pid !== killedPid) {
          let p = 0;
          try { p = Number(hostNow.lsMod?.getLsPort?.() || 0); } catch { p = 0; }
          if (p > 0 && await verifyLsRpcReadyOnPort(p, { ...options, newPid: hostNow.pid, lsMod: hostNow.lsMod })) {
            return { ready: true, pid: hostNow.pid, port: p, rpcVerified: true };
          }
        }
        const hubPid = resolveOriginDaemonLsPid(options.senderOrigin, options);
        if (hubPid && hubPid !== killedPid && originPort > 0) {
          if (await verifyLsRpcReadyOnPort(originPort, { ...options, newPid: hubPid })) {
            return { ready: true, pid: hubPid, port: originPort, rpcVerified: true };
          }
        }
        if (typeof discoverFn === 'function') {
          try {
            const freshHubs = discoverFn({ ...options, allowDaemonFallback: true }) || [];
            for (const h of freshHubs) {
              const hPid = Number(h?.pid);
              const hPort = Number(h?.httpsPort || h?.httpPort || h?.port || 0);
              if (!Number.isInteger(hPid) || hPid <= 1 || hPid === killedPid || hPid === process.pid) continue;
              if (!Number.isInteger(hPort) || hPort < 1 || hPort > 65535) continue;
              if (await verifyLsRpcReadyOnPort(hPort, { ...options, newPid: hPid, csrfToken: h.csrfToken || '' })) {
                return { ready: true, pid: hPid, port: hPort, rpcVerified: true };
              }
            }
          } catch { }
        }
        if (originPort > 0 && fallbackMode === 'host-descendant-tree') {
          if (await verifyLsRpcReadyOnPort(originPort, { ...options, newPid: hubPid || undefined })) {
            return { ready: true, pid: hubPid || null, port: originPort, rpcVerified: true };
          }
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
      return { ready: false, pid: null, port: null, rpcVerified: false, reason: 'ls_restart_not_ready' };
    };

    const originDaemonPid = resolveOriginDaemonLsPid(options.senderOrigin, options);
    if (originDaemonPid) {
      await broadcastLsRestartBeforeAndWait(`ls-restart-daemon-${Date.now()}-${originDaemonPid}`, options);
      const originRes = await restartAsyncFn({
        includeCli: false,
        targetPids: [originDaemonPid],
        failOnEmptyScope: true,
        ...(hostExecDir ? { hostDir: hostExecDir } : {})
      });
      if (originRes && originRes.ok && Array.isArray(originRes.killed) && originRes.killed.length > 0) {
        const readyInfo = await awaitFallbackLsReady(originDaemonPid, 'origin-daemon-pid');
        if (!readyInfo || !readyInfo.ready) {
          return {
            ...originRes,
            ok: false,
            mode: 'origin-daemon-pid',
            lsReady: false,
            error: readyInfo?.reason || 'ls_restart_not_ready'
          };
        }
        resetWatchdogAndCsrfAfterLsRestart();
        notifyCloudCodeProxyAfterLsRestart(options);
        broadcastLsHealthAlertToAllWindows({
          cleared: true,
          reason: 'ls_restarted',
          restartedAt: Date.now(),
          ...(readyInfo.pid ? { newPid: readyInfo.pid } : {})
        }, options.wc ? [options.wc] : []);
        return {
          ...originRes,
          mode: 'origin-daemon-pid',
          lsReady: true,
          rpcVerified: Boolean(readyInfo.rpcVerified),
          newPid: readyInfo.pid || null,
          newPort: readyInfo.port || null
        };
      }
    }

    await broadcastLsRestartBeforeAndWait(`ls-restart-tree-${Date.now()}-${process.pid}`, options);
    const treeRes = await restartAsyncFn({
      includeCli: false,
      parentPid: Number.isInteger(Number(options.parentPid)) ? Number(options.parentPid) : process.pid,
      onlyCurrentHostChildren: true,
      failOnEmptyScope: true,
      ...(hostExecDir ? { hostDir: hostExecDir } : {})
    });
    if (treeRes && treeRes.ok && Array.isArray(treeRes.killed) && treeRes.killed.length > 0) {
      const killedPid = Array.isArray(treeRes.killedPids) && treeRes.killedPids.length > 0
        ? Number(treeRes.killedPids[0])
        : 0;
      const readyInfo = await awaitFallbackLsReady(killedPid, 'host-descendant-tree');
      if (!readyInfo || !readyInfo.ready) {
        return {
          ...treeRes,
          ok: false,
          mode: 'host-descendant-tree',
          lsReady: false,
          error: readyInfo?.reason || 'ls_restart_not_ready'
        };
      }
      resetWatchdogAndCsrfAfterLsRestart();
      notifyCloudCodeProxyAfterLsRestart(options);
      broadcastLsHealthAlertToAllWindows({
        cleared: true,
        reason: 'ls_restarted',
        restartedAt: Date.now(),
        ...(readyInfo.pid ? { newPid: readyInfo.pid } : {})
      }, options.wc ? [options.wc] : []);
      return {
        ...treeRes,
        mode: 'host-descendant-tree',
        lsReady: true,
        rpcVerified: Boolean(readyInfo.rpcVerified),
        newPid: readyInfo.pid || null,
        newPort: readyInfo.port || null
      };
    }

    return {
      ok: false,
      mode: 'scoped-refused',
      code: 'NO_SCOPED_LS_TARGET',
      killed: [],
      lsReady: false,
      error: 'Unable to locate a language server owned by the current Antigravity window; refusing global kill.'
    };
  };

  const task = runRestart().finally(() => {
    lsWatchdogState.lastRestartCompletedAt = Date.now();
    if (lsWatchdogState.restartInFlight === task) {
      lsWatchdogState.restartInFlight = null;
    }
  });
  lsWatchdogState.restartInFlight = task;
  return task;
}

function hashPromptForPendingSendVerify(rawText) {
  const norm = String(rawText || '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  return crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 24);
}

function extractUserInputTextFromStep(step) {
  if (!step || typeof step !== 'object') return '';
  const ui = step.userInput || step.user_input || null;
  if (!ui || typeof ui !== 'object') return '';
  if (typeof ui.userResponse === 'string' && ui.userResponse.trim()) return ui.userResponse;
  if (typeof ui.text === 'string' && ui.text.trim()) return ui.text;
  if (Array.isArray(ui.items)) {
    const parts = ui.items
      .map((it) => (typeof it === 'string' ? it : (it?.text || it?.content || '')))
      .filter(Boolean);
    if (parts.length > 0) return parts.join('\n');
  }
  return '';
}

function createLsOriginRpcCaller(safeOrigin, options = {}) {
  if (typeof options._callRpc === 'function') {
    return options._callRpc;
  }
  return async (method, body, timeoutMs = 3500) => {
    const effectiveTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : 3500;
    const localApi = options.localApi || require('./local-api');
    const requestOpts = typeof options.sessionFetch === 'function'
      ? { sessionFetch: options.sessionFetch }
      : null;
    const resolveTokenNow = async () => {
      const explicit = typeof options.csrfToken === 'string' ? options.csrfToken.trim() : '';
      if (explicit) return explicit;
      if (typeof options.getCapturedCsrfToken === 'function') {
        try {
          const t = String(options.getCapturedCsrfToken(safeOrigin) || '').trim();
          if (t) return t;
        } catch { }
      }
      const captured = getCapturedCsrfToken(safeOrigin);
      if (captured) return captured;
      if (typeof localApi.resolveOriginCsrfToken === 'function') {
        try {
          const fromOrigin = String(localApi.resolveOriginCsrfToken(safeOrigin, { ...options, allowDaemonFallback: true }) || '').trim();
          if (fromOrigin) return fromOrigin;
        } catch { }
      }
      if (typeof options.resolveCsrfToken === 'function') {
        try {
          const resolved = String((await options.resolveCsrfToken(safeOrigin)) || '').trim();
          if (resolved) return resolved;
        } catch { }
      }
      if (typeof options.refreshCapturedCsrfToken === 'function') {
        try {
          const refreshed = String((await options.refreshCapturedCsrfToken(safeOrigin)) || '').trim();
          if (refreshed) return refreshed;
        } catch { }
      }
      return '';
    };
    const csrfToken = await resolveTokenNow();
    if (typeof localApi.callRpc === 'function') {
      return await localApi.callRpc(safeOrigin, method, body, { csrfToken: csrfToken || null, timeoutMs: effectiveTimeoutMs });
    }
    if (csrfToken && typeof localApi.request === 'function') {
      const endpoint = `${safeOrigin}/exa.language_server_pb.LanguageServerService/${method}`;
      try {
        const raw = await localApi.request(endpoint, body || {}, csrfToken, effectiveTimeoutMs, requestOpts);
        return JSON.parse(raw || '{}');
      } catch (err) {
        if (/^HTTP 40[13]\b/.test(String(err?.message || ''))) {
          if (typeof options.onCapturedCsrfRejected === 'function') {
            try { options.onCapturedCsrfRejected(safeOrigin); } catch { }
          }
          let nextToken = '';
          if (typeof options.refreshCapturedCsrfToken === 'function') {
            try { nextToken = String((await options.refreshCapturedCsrfToken(safeOrigin)) || '').trim(); } catch { }
          }
          if (!nextToken && typeof options.resolveCsrfToken === 'function') {
            try { nextToken = String((await options.resolveCsrfToken(safeOrigin)) || '').trim(); } catch { }
          }
          if (!nextToken && typeof localApi.resolveOriginCsrfToken === 'function') {
            try { nextToken = String((await localApi.resolveOriginCsrfToken(safeOrigin)) || '').trim(); } catch { }
          }
          if (!nextToken) {
            try {
              const hostLs = detectCurrentHostLanguageServer(options);
              if (hostLs?.lsMod && typeof hostLs.lsMod.getLsCsrfToken === 'function') {
                nextToken = String(hostLs.lsMod.getLsCsrfToken() || '').trim();
              }
            } catch { }
          }
          if (nextToken && nextToken !== csrfToken) {
            const rawRetry = await localApi.request(endpoint, body || {}, nextToken, effectiveTimeoutMs, requestOpts);
            return JSON.parse(rawRetry || '{}');
          }
        }
        throw err;
      }
    }
    const client = await localApi.connect({
      origin: safeOrigin,
      csrfToken: csrfToken || null,
      timeoutMs: effectiveTimeoutMs,
      probeTimeoutMs: effectiveTimeoutMs,
      allowDaemonFallback: true,
      ...(typeof options.getCapturedCsrfToken === 'function' ? { getCapturedCsrfToken: options.getCapturedCsrfToken } : {}),
      ...(typeof options.onCapturedCsrfRejected === 'function' ? { onCapturedCsrfRejected: options.onCapturedCsrfRejected } : {}),
      ...(typeof options.refreshCapturedCsrfToken === 'function' ? { refreshCapturedCsrfToken: options.refreshCapturedCsrfToken } : {}),
      ...(typeof options.resolveCsrfToken === 'function' ? { resolveCsrfToken: options.resolveCsrfToken } : {}),
      ...(typeof options.sessionFetch === 'function' ? { sessionFetch: options.sessionFetch } : {})
    });
    return await client.call(method, body, effectiveTimeoutMs);
  };
}

function normalizeWorkspacePathForMatch(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      s = decodeURIComponent(u.pathname || '');
      if (/^\/[a-zA-Z]:/.test(s)) s = s.slice(1);
    } catch { }
  }
  return s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function extractSummaryWorkspacePaths(summary) {
  const out = [];
  if (!summary || typeof summary !== 'object') return out;
  const pushVal = (v) => {
    if (typeof v === 'string') {
      const norm = normalizeWorkspacePathForMatch(v);
      if (norm) out.push(norm);
      return;
    }
    if (v && typeof v === 'object') {
      for (const k of ['workspaceFolderAbsoluteUri', 'workspaceUri', 'workspacePath', 'uri', 'path', 'cwd', 'rootPath']) {
        if (typeof v[k] === 'string') {
          const norm = normalizeWorkspacePathForMatch(v[k]);
          if (norm) out.push(norm);
        }
      }
    }
  };
  for (const k of ['workspaceUri', 'workspacePath', 'projectPath', 'cwd', 'rootPath']) {
    if (summary[k]) pushVal(summary[k]);
  }
  if (Array.isArray(summary.workspaces)) {
    for (const w of summary.workspaces) pushVal(w);
  }
  return Array.from(new Set(out));
}

function isHighEntropyNewChatPrompt(normText) {
  const s = String(normText || '').replace(/\s+/g, ' ').trim();
  if (s.length < 16) return false;
  const compact = s.replace(/\s+/g, '');
  if (compact.length < 12) return false;
  const uniqueChars = new Set(Array.from(compact.toLowerCase())).size;
  if (uniqueChars < 5) return false;
  const tokens = s.split(/\s+/).filter(Boolean);
  return tokens.length >= 2 || compact.length >= 20;
}

function isProbeAuthOrEndpointMismatchError(err) {
  if (!err) return false;
  const status = Number(err?.status) || Number(/^HTTP (\d{3})\b/.exec(String(err?.message || ''))?.[1]) || 0;
  if (status === 401 || status === 403 || status === 404) return true;
  if (err?.authSource === 'local_ls_csrf') return true;
  return false;
}

async function verifyPendingSendOnOrigin(origin, payload = {}, options = {}) {
  const safeOrigin = normalizeLoopbackOrigin(origin);
  if (!safeOrigin) {
    return { ok: false, status: 'unknown', error: 'invalid_origin' };
  }
  const cascadeId = typeof payload.cascadeId === 'string' ? payload.cascadeId.trim() : '';
  const promptText = typeof payload.promptText === 'string'
    ? payload.promptText
    : (typeof payload.text === 'string' ? payload.text : '');
  const normPromptText = String(promptText || '').replace(/\s+/g, ' ').trim();
  const promptFp = typeof payload.promptFingerprint === 'string' && payload.promptFingerprint.trim()
    ? payload.promptFingerprint.trim()
    : hashPromptForPendingSendVerify(promptText);
  const promptExcerpt = String(payload.promptExcerpt || promptText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const sentAtMs = Number.isFinite(Number(payload.sentAtMs ?? payload.sentAt)) ? Number(payload.sentAtMs ?? payload.sentAt) : 0;
  const baselineStepCount = payload.baselineStepCount !== null && payload.baselineStepCount !== undefined && Number.isFinite(Number(payload.baselineStepCount))
    ? Math.max(0, Math.floor(Number(payload.baselineStepCount)))
    : null;
  const attachmentNames = Array.isArray(payload.attachmentNames)
    ? payload.attachmentNames.map((n) => String(n || '').trim().toLowerCase()).filter(Boolean)
    : [];
  const requestedWorkspace = normalizeWorkspacePathForMatch(
    payload.workspacePath || payload.workspaceUri || payload.projectPath || ''
  );

  if (!promptFp && !promptExcerpt && attachmentNames.length === 0) {
    return { ok: true, status: 'not_found', reason: 'empty_probe' };
  }

  const callRpcFn = createLsOriginRpcCaller(safeOrigin, options);

  const stepPassesMonotonicGate = (step, absIndex = null) => {
    if (baselineStepCount !== null && absIndex !== null && absIndex < baselineStepCount) {
      return false;
    }
    if (sentAtMs > 0 && step && typeof step === 'object') {
      const tsRaw = step.metadata?.createdAt || step.metadata?.startedAt || step.createdAt || step.startedAt || '';
      const tsMs = tsRaw ? Date.parse(String(tsRaw)) : NaN;
      if (Number.isFinite(tsMs) && tsMs > 0 && tsMs < sentAtMs - 10000) {
        return false;
      }
    }
    return true;
  };

  const stepMatches = (step, strictNewChat = false, absIndex = null) => {
    if (!strictNewChat && !stepPassesMonotonicGate(step, absIndex)) {
      return false;
    }
    const txt = extractUserInputTextFromStep(step);
    const normTxt = txt.replace(/\s+/g, ' ').trim();
    if (promptFp && normTxt && hashPromptForPendingSendVerify(normTxt) === promptFp) {
      return true;
    }
    if (strictNewChat) {
      if (promptExcerpt && promptExcerpt.length >= 24 && isHighEntropyNewChatPrompt(promptExcerpt) && normTxt && normTxt.includes(promptExcerpt)) {
        return true;
      }
      return false;
    }
    if (promptExcerpt && promptExcerpt.length >= 8 && normTxt && normTxt.includes(promptExcerpt)) {
      return true;
    }
    if (!promptExcerpt && attachmentNames.length > 0 && step?.userInput) {
      const rawStr = JSON.stringify(step.userInput).toLowerCase();
      if (attachmentNames.every((name) => rawStr.includes(name))) return true;
    }
    return false;
  };

  try {
    if (cascadeId && /^[a-f\d-]{36}$/i.test(cascadeId)) {
      const head = await callRpcFn('GetCascadeTrajectory', { cascadeId, trajectoryVerbosity: 0 }, 3500);
      const rawStepCount = head?.numTotalSteps ?? head?.trajectory?.steps?.length;
      const hasKnownStepCount = rawStepCount !== undefined && rawStepCount !== null && Number.isFinite(Number(rawStepCount));
      const totalSteps = hasKnownStepCount ? Number(rawStepCount) : 0;
      if (hasKnownStepCount && totalSteps <= 0) {
        return { ok: true, status: 'not_found', cascadeId, stepCount: 0 };
      }
      const offset = totalSteps > 0 ? Math.max(0, totalSteps - 30) : 0;
      const page = await callRpcFn('GetCascadeTrajectorySteps', {
        cascadeId,
        stepOffset: offset,
        trajectoryVerbosity: 1
      }, 4000);
      const steps = Array.isArray(page?.steps) ? page.steps : [];
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        if (stepMatches(steps[i], false, offset + i)) {
          return { ok: true, status: 'persisted', matchedCascadeId: cascadeId, stepCount: Math.max(totalSteps, steps.length) };
        }
      }
      return { ok: true, status: 'not_found', cascadeId, stepCount: Math.max(totalSteps, steps.length) };
    }

    const effectiveNewChatPrompt = normPromptText || promptExcerpt;
    if (!isHighEntropyNewChatPrompt(effectiveNewChatPrompt)) {
      return { ok: true, status: 'not_found', reason: 'insufficient_new_chat_fingerprint' };
    }

    const allRes = await callRpcFn('GetAllCascadeTrajectories', {}, 4000);
    const summaries = allRes?.trajectorySummaries && typeof allRes.trajectorySummaries === 'object'
      ? allRes.trajectorySummaries
      : {};
    const candidates = Object.entries(summaries)
      .map(([cid, s]) => {
        const modMs = Date.parse(s?.lastModifiedTime || s?.updatedAt || s?.createdTime || '') || 0;
        const workspaces = extractSummaryWorkspacePaths(s);
        return { cid, summary: s, modMs, workspaces };
      })
      .filter((x) => {
        if (!/^[a-f\d-]{36}$/i.test(x.cid)) return false;
        if (sentAtMs > 0) {
          if (x.modMs <= 0) return false;
          if (x.modMs < sentAtMs - 10000 || x.modMs > sentAtMs + 120000) return false;
        }
        if (requestedWorkspace && x.workspaces.length > 0 && !x.workspaces.includes(requestedWorkspace)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.modMs - a.modMs)
      .slice(0, 6);

    const matchedCandidates = [];
    for (const cand of candidates) {
      const page = await callRpcFn('GetCascadeTrajectorySteps', {
        cascadeId: cand.cid,
        stepOffset: 0,
        trajectoryVerbosity: 1
      }, 3500).catch(() => null);
      const steps = Array.isArray(page?.steps) ? page.steps.slice(0, 6) : [];
      if (steps.some((st) => stepMatches(st, true))) {
        matchedCandidates.push({ cid: cand.cid, stepCount: steps.length });
      }
    }
    if (matchedCandidates.length === 1) {
      return {
        ok: true,
        status: 'persisted',
        matchedCascadeId: matchedCandidates[0].cid,
        stepCount: matchedCandidates[0].stepCount
      };
    }
    if (matchedCandidates.length > 1) {
      return {
        ok: true,
        status: 'not_found',
        reason: 'ambiguous_new_chat_match',
        candidateCount: matchedCandidates.length
      };
    }
    return { ok: true, status: 'not_found', checkedTrajectories: candidates.length };
  } catch (err) {
    return {
      ok: false,
      status: 'unknown',
      error: sanitizeDiagnosticString(String(err?.message || 'verify_pending_send_failed'), { redactPii: true })
    };
  }
}

function checkAndRecordSubagentAutoAbortCircuitBreaker(childLower, parentLower, parentStepCount, rootLower, nowMs) {
  const ledger = lsWatchdogState.autoAbortLedger;
  if (ledger.abortedChildIds.has(childLower)) {
    return { allowed: false, code: 'AUTO_ABORT_CHILD_EXHAUSTED', reason: 'child_already_aborted' };
  }
  const parentStepKey = `${parentLower}:${Number.isFinite(Number(parentStepCount)) ? Number(parentStepCount) : 'x'}`;
  if (parentLower && ledger.abortedParentStepKeys.has(parentStepKey)) {
    return { allowed: false, code: 'AUTO_ABORT_PARENT_STEP_EXHAUSTED', reason: 'parent_step_already_aborted' };
  }
  const effectiveRoot = rootLower || parentLower || childLower;
  const recent = (ledger.rootAbortTimestamps.get(effectiveRoot) || [])
    .filter((t) => (nowMs - t) >= 0 && (nowMs - t) <= LS_WATCHDOG_AUTO_ABORT_ROOT_WINDOW_MS);
  if (recent.length >= LS_WATCHDOG_AUTO_ABORT_ROOT_MAX_IN_WINDOW) {
    return { allowed: false, code: 'AUTO_ABORT_ROOT_WINDOW_LIMIT', reason: 'root_window_limit_reached' };
  }
  if (recent.length > 0 && (nowMs - recent[recent.length - 1]) < LS_WATCHDOG_AUTO_ABORT_ROOT_MIN_GAP_MS) {
    return { allowed: false, code: 'AUTO_ABORT_ROOT_COOLDOWN', reason: 'root_min_gap_cooldown' };
  }
  ledger.abortedChildIds.add(childLower);
  if (parentLower) ledger.abortedParentStepKeys.add(parentStepKey);
  recent.push(nowMs);
  ledger.rootAbortTimestamps.set(effectiveRoot, recent);
  if (ledger.abortedChildIds.size > 128) {
    const first = ledger.abortedChildIds.values().next().value;
    if (first !== undefined) ledger.abortedChildIds.delete(first);
  }
  if (ledger.abortedParentStepKeys.size > 128) {
    const first = ledger.abortedParentStepKeys.values().next().value;
    if (first !== undefined) ledger.abortedParentStepKeys.delete(first);
  }
  if (ledger.rootAbortTimestamps.size > 64) {
    const first = ledger.rootAbortTimestamps.keys().next().value;
    if (first !== undefined) ledger.rootAbortTimestamps.delete(first);
  }
  return { allowed: true };
}

async function abortStalledSubagent(origin, payload = {}, options = {}) {
  const safeOrigin = normalizeLoopbackOrigin(origin);
  if (!safeOrigin) {
    return { ok: false, statusCode: 400, code: 'INVALID_ORIGIN', error: 'invalid_origin' };
  }
  const nowMs = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const isAuto = payload?.auto === true;
  const stuckPhase = String(payload?.stuckPhase || '').trim().toLowerCase();
  const childCid = String(payload?.childCascadeId || payload?.abortableChildCascadeId || '').trim();
  const parentCid = String(payload?.parentCascadeId || '').trim();
  const invokeStepIndex = typeof payload?.invokeStepIndex === 'number'
    ? (Number.isInteger(payload.invokeStepIndex) && payload.invokeStepIndex >= 0 ? payload.invokeStepIndex : null)
    : (typeof payload?.invokeStepIndex === 'string' && /^\d+$/.test(payload.invokeStepIndex.trim())
      ? Number(payload.invokeStepIndex.trim())
      : null);
  const callRpcFn = createLsOriginRpcCaller(safeOrigin, options);

  if (stuckPhase === 'pre_spawn' || (!childCid && parentCid)) {
    if (isAuto) {
      return { ok: false, statusCode: 403, code: 'AUTO_ABORT_PRE_SPAWN_DISALLOWED', error: 'pre_spawn_requires_manual_action' };
    }
    if (!LS_WATCHDOG_STRICT_UUID_RE.test(parentCid) || !Number.isInteger(invokeStepIndex) || invokeStepIndex < 0) {
      return { ok: false, statusCode: 400, code: 'INVALID_PRE_SPAWN_TARGET', error: 'invalid_pre_spawn_target' };
    }
    try {
      const pHead = await callRpcFn('GetCascadeTrajectory', { cascadeId: parentCid, trajectoryVerbosity: 0 }, 3500);
      const pSteps = Number(pHead?.numTotalSteps);
      const pTail = Number.isFinite(pSteps) && pSteps > 0
        ? await lsWatchdogProbe.inspectCascadeTailStepForWatchdog(callRpcFn, parentCid, pSteps, 3500)
        : { inspected: false };
      if (!pTail.inspected || (!pTail.isInvokeSubagentStep && !pTail.isAsyncWaitStep)) {
        return { ok: false, statusCode: 409, code: 'PARENT_NOT_WAITING_SUBAGENT', error: 'parent_not_waiting_subagent' };
      }
      if (Number.isFinite(pSteps) && invokeStepIndex >= pSteps) {
        return { ok: false, statusCode: 409, code: 'STEP_INDEX_MISMATCH', error: 'invoke_step_index_out_of_bounds' };
      }
      const verifiedStepIndex = Number.isInteger(pTail.tailStepIndex) && pTail.tailStepIndex >= 0
        ? pTail.tailStepIndex
        : invokeStepIndex;
      const matchesLastStep = Number.isFinite(pSteps) && invokeStepIndex === (pSteps - 1);
      if (invokeStepIndex !== verifiedStepIndex && !matchesLastStep) {
        return { ok: false, statusCode: 409, code: 'STEP_INDEX_MISMATCH', error: 'invoke_step_index_mismatch' };
      }
      const stepIndexToCancel = invokeStepIndex === verifiedStepIndex ? verifiedStepIndex : invokeStepIndex;
      await callRpcFn('CancelCascadeSteps', {
        cascadeId: parentCid,
        stepIndices: [stepIndexToCancel]
      }, 4000);
      return {
        ok: true,
        mode: 'cancel_cascade_steps',
        parentCascadeId: parentCid,
        stepIndices: [stepIndexToCancel]
      };
    } catch (err) {
      const msg = String(err?.message || 'cancel_cascade_steps_failed');
      const isUnimplemented = /unimplemented|unknown method|method not found|HTTP 404/i.test(msg);
      return {
        ok: false,
        statusCode: isUnimplemented ? 501 : 500,
        code: isUnimplemented ? 'CANCEL_STEPS_UNIMPLEMENTED' : 'CANCEL_STEPS_FAILED',
        recommendHotRestart: true,
        error: sanitizeDiagnosticString(msg, { redactPii: true })
      };
    }
  }

  if (!LS_WATCHDOG_STRICT_UUID_RE.test(childCid)) {
    return { ok: false, statusCode: 400, code: 'INVALID_CASCADE_ID', error: 'invalid_cascade_id' };
  }
  const childLower = childCid.toLowerCase();

  let allRes = null;
  try {
    allRes = await callRpcFn('GetAllCascadeTrajectories', {}, 4000);
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      code: 'TRAJECTORY_LIST_FAILED',
      error: sanitizeDiagnosticString(String(err?.message || 'trajectory_list_failed'), { redactPii: true })
    };
  }
  const fleet = lsWatchdogProbe.summarizeFleetTrajectoriesForWatchdog(allRes, nowMs, 45000);
  const childSummary = fleet.summariesByLower ? fleet.summariesByLower[childLower] : null;
  if (!childSummary || typeof childSummary !== 'object') {
    return { ok: false, statusCode: 404, code: 'SUBAGENT_NOT_FOUND', error: 'subagent_not_found' };
  }
  const childMeta = lsWatchdogProbe.extractTrajectoryHierarchyMeta(childSummary, childLower);
  if (!childMeta.isSubagent) {
    return { ok: false, statusCode: 403, code: 'NOT_A_SUBAGENT', error: 'refused_not_a_subagent' };
  }

  let childHead = null;
  try {
    childHead = await callRpcFn('GetCascadeTrajectory', { cascadeId: childCid, trajectoryVerbosity: 0 }, 3500);
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      code: 'SUBAGENT_HEAD_FAILED',
      error: sanitizeDiagnosticString(String(err?.message || 'subagent_head_failed'), { redactPii: true })
    };
  }
  const numSteps = Number.isFinite(Number(childHead?.numTotalSteps))
    ? Number(childHead.numTotalSteps)
    : (Number.isFinite(Number(childSummary.stepCount)) ? Number(childSummary.stepCount) : 0);
  const createdMs = Date.parse(childSummary.createdTime || childSummary.createdAt || childSummary.lastModifiedTime || '') || 0;
  const modMs = Date.parse(childSummary.lastModifiedTime || childSummary.updatedAt || childSummary.createdTime || '') || 0;
  const ageMs = createdMs > 0 ? Math.max(0, nowMs - createdMs) : 0;
  const effectiveParentLower = childMeta.parentCascadeId || (LS_WATCHDOG_STRICT_UUID_RE.test(parentCid) ? parentCid.toLowerCase() : '');
  const effectiveRootLower = childMeta.rootCascadeId || effectiveParentLower;
  const parentRec = effectiveParentLower ? fleet.runningStateByLower?.get(effectiveParentLower) : null;
  const hasReportedActiveProcess = Boolean(
    Number(childMeta.backgroundTaskCount || 0) > 0 ||
    childMeta.hasRunningSubagents === true ||
    Number(childSummary.backgroundTaskCount || childSummary.activeChildCount || childSummary.runningChildCount || childSummary.activeProcessCount || 0) > 0 ||
    Number(childHead?.backgroundTaskCount || childHead?.trajectory?.backgroundTaskCount || childHead?.activeChildCount || 0) > 0 ||
    (typeof options._hasActiveChildProcess === 'function' && await Promise.resolve(options._hasActiveChildProcess(childCid, childSummary, childHead)))
  );
  if (hasReportedActiveProcess) {
    return { ok: false, statusCode: 409, code: 'SUBAGENT_HAS_ACTIVE_PROCESS', error: 'subagent_has_active_child_process' };
  }

  if (isAuto) {
    if (!isLsWatchdogAutoAbortEnabledInSettings(options)) {
      return { ok: false, statusCode: 403, code: 'AUTO_ABORT_DISABLED', error: 'auto_abort_disabled_in_settings' };
    }
    if (numSteps !== 0) {
      return { ok: false, statusCode: 409, code: 'SUBAGENT_HAS_STEPS', error: 'auto_abort_requires_zero_steps' };
    }
    if (ageMs < lsWatchdogProbe.LS_WATCHDOG_SUBAGENT_START_MIN_MS || ageMs > lsWatchdogProbe.LS_WATCHDOG_SUBAGENT_START_MAX_AGE_MS) {
      return { ok: false, statusCode: 409, code: 'SUBAGENT_AGE_OUT_OF_RANGE', error: 'auto_abort_age_out_of_range' };
    }
    if (!parentRec || !parentRec.isRunning) {
      return { ok: false, statusCode: 409, code: 'PARENT_NOT_RUNNING', error: 'parent_not_running' };
    }
    const pTail = parentRec.stepCount > 0
      ? await lsWatchdogProbe.inspectCascadeTailStepForWatchdog(callRpcFn, parentRec.cid, parentRec.stepCount, 3500)
      : { inspected: false };
    if (!pTail.inspected || (!pTail.isInvokeSubagentStep && !pTail.isAsyncWaitStep)) {
      return { ok: false, statusCode: 409, code: 'PARENT_NOT_WAITING_SUBAGENT', error: 'parent_not_waiting_subagent' };
    }
    const cb = checkAndRecordSubagentAutoAbortCircuitBreaker(
      childLower,
      effectiveParentLower,
      parentRec.stepCount,
      effectiveRootLower,
      nowMs
    );
    if (!cb.allowed) {
      return { ok: false, statusCode: 429, code: cb.code, error: cb.reason, circuitBreakerTripped: true };
    }
  } else {
    if (modMs > 0 && (nowMs - modMs) >= 0 && (nowMs - modMs) < 15000) {
      return { ok: false, statusCode: 409, code: 'SUBAGENT_ACTIVE', error: 'subagent_recently_active' };
    }
    if (createdMs > 0 && (nowMs - createdMs) >= 0 && (nowMs - createdMs) < 15000) {
      return { ok: false, statusCode: 409, code: 'SUBAGENT_ACTIVE', error: 'subagent_just_created' };
    }
    if (numSteps > 0 && fleet.runningStateByLower?.get(childLower)?.isRunning) {
      return { ok: false, statusCode: 409, code: 'SUBAGENT_ACTIVE', error: 'subagent_actively_running' };
    }
  }

  try {
    await callRpcFn('CancelCascadeInvocation', {
      cascadeId: childCid,
      killBackgroundTasks: true,
      notifyParent: true
    }, 4000);
    return {
      ok: true,
      mode: 'cancel_cascade_invocation',
      cascadeId: childCid,
      parentCascadeId: parentRec?.cid || childMeta.parentCascadeId || '',
      rootCascadeId: childMeta.rootCascadeId || parentRec?.cid || '',
      auto: isAuto
    };
  } catch (err) {
    return {
      ok: false,
      statusCode: 502,
      code: 'CANCEL_INVOCATION_FAILED',
      recommendHotRestart: true,
      error: sanitizeDiagnosticString(String(err?.message || 'cancel_cascade_invocation_failed'), { redactPii: true })
    };
  }
}

function classifyCascadeStepForWatchdog(step) {
  return lsWatchdogProbe.classifyCascadeStepForWatchdog(step);
}

const _watchdogProbeRunner = lsWatchdogProbe.createWatchdogProbeRunner({
  normalizeLoopbackOrigin,
  createLsOriginRpcCaller,
  isProbeAuthOrEndpointMismatchError,
  sanitizeDiagnosticString,
  emitVerifiedLsHealthAlert,
  clearActiveLsHealthAlertForRecovery,
  isAutoAbortSubagentEnabled: isLsWatchdogAutoAbortEnabledInSettings,
  normalizeWorkspacePathForMatch,
  extractSummaryWorkspacePaths,
  captureSnapshotAsync: captureLanguageServerProcessTreeSnapshotAsync
});

async function checkLanguageServerHealthAndSilentHang(origin, payload = {}, options = {}) {
  return _watchdogProbeRunner.checkLanguageServerHealthAndSilentHang(origin, payload, options);
}

async function resolveCustomModelsLsEndpointIfEnabled(options = {}) {
  try {
    const customModelsMod = require('./custom-models');
    const cfgPath = customModelsMod.resolveCustomModelsConfigPath(options);
    const cfg = customModelsMod.readConfig(cfgPath);
    if (!cfg || cfg.enabled !== true) {
      mainCustomModelsLsAttachedEndpoint = null;
      return null;
    }
    const created = customModelsMod.createModels(cfg);
    if (!created || created.enabled !== true) {
      mainCustomModelsLsAttachedEndpoint = null;
      return null;
    }
    const proxyObj = getMainCloudCodeProxy({ customModels: cfg, fixedEndpoint: true });
    try { proxyObj.updateCustomModels?.(cfg); } catch { }
    const state = await proxyObj.applyConfig({
      enabled: true,
      syncLs: false,
      skipProbe: true
    });
    if (!state || !state.localUrl || !/^http:\/\/127\.0\.0\.1:\d+$/.test(state.localUrl)) {
      return null;
    }
    mainCustomModelsLsAttachedEndpoint = state.localUrl;
    if (!mainCustomModelsFileWatcher && options.watch !== false) {
      try {
        const watchDir = path.dirname(cfgPath);
        const watchBase = path.basename(cfgPath);
        if (fs.existsSync(watchDir)) {
          mainCustomModelsFileWatcher = fs.watch(watchDir, (_ev, fname) => {
            if (fname && String(fname) !== watchBase) return;
            invalidateReadOnlyBridgeCache('customModels');
            try {
              const latest = customModelsMod.readConfig(cfgPath);
              proxyObj.updateCustomModels?.(latest);
            } catch { }
          });
          mainCustomModelsFileWatcher.unref?.();
        }
      } catch { }
    }
    return state.localUrl;
  } catch {
    return null;
  }
}

async function handleCustomModelsAction(payload = {}, options = {}) {
  const customModelsMod = require('./custom-models');
  const catalog = require('./provider-catalog');
  const pricing = require('./model-pricing');
  const cfgPath = customModelsMod.resolveCustomModelsConfigPath(options);

  if (payload && payload.detect) {
    try {
      const entries = await catalog.detect(payload.detect, cfgPath);
      return { ok: true, entries };
    } catch (err) {
      return { ok: false, error: err?.message || 'detect_failed' };
    }
  }

  let prevConfig = {};
  let prevModelsEnabled = false;
  let prevCatalogSig = 'disabled';
  try {
    prevConfig = customModelsMod.readConfig(cfgPath);
    prevModelsEnabled = Boolean(customModelsMod.createModels(prevConfig).enabled);
    prevCatalogSig = buildCustomModelsCatalogSignature(prevConfig);
  } catch { }

  let savedPanel = null;
  if (payload && payload.saveQuickEffort && typeof payload.saveQuickEffort === 'object') {
    try {
      savedPanel = customModelsMod.saveQuickEffort(
        payload.saveQuickEffort.slot,
        payload.saveQuickEffort.effort,
        cfgPath
      );
    } catch (err) {
      return { ok: false, error: err?.message || 'save_quick_effort_failed' };
    }
  } else if (payload && payload.save) {
    try {
      savedPanel = customModelsMod.saveConfig(payload.save, cfgPath);
    } catch (err) {
      return { ok: false, error: err?.message || 'save_custom_models_failed' };
    }
  }

  let fullConfig = {};
  try {
    fullConfig = customModelsMod.readConfig(cfgPath);
  } catch (err) {
    return { ok: false, error: err?.message || 'read_custom_models_failed' };
  }

  const config = savedPanel || customModelsMod.panelConfig(fullConfig);
  let modelsEnabled = false;
  try {
    modelsEnabled = Boolean(customModelsMod.createModels(fullConfig).enabled);
  } catch {
    modelsEnabled = false;
  }
  const nextCatalogSig = buildCustomModelsCatalogSignature(fullConfig);

  const proxyObj = getMainCloudCodeProxy({ customModels: fullConfig, fixedEndpoint: true });
  let lsRestartScheduled = false;
  let lsRestarted = false;
  let lsReady = false;
  let newLsPid = null;
  if (payload && payload.ensureBound === true && modelsEnabled) {
    try {
      proxyObj.updateCustomModels?.(fullConfig);
    } catch { }
    const stNow = proxyObj.getStatus();
    if (!stNow.running || !stNow.proxyActive) {
      try {
        await proxyObj.applyConfig({
          enabled: true,
          overrides: stNow.overrides || {},
          autoRebind: Boolean(getPluginSettings()?.cloudCodeContextAutoRebind || modelsEnabled),
          syncLs: !mainCustomModelsLsAttachedEndpoint,
          skipProbe: true
        });
      } catch { }
    }
    if (typeof proxyObj.ensureLanguageServerBound === 'function') {
      try {
        await proxyObj.ensureLanguageServerBound({
          minIntervalMs: 3000,
          force: true,
          refreshModelCatalog: true
        });
      } catch { }
    }
  } else if (payload && (payload.save || payload.saveQuickEffort)) {
    invalidateReadOnlyBridgeCache('customModels');
    try {
      proxyObj.updateCustomModels?.(fullConfig);
    } catch { }
    const stNow = proxyObj.getStatus();
    if (modelsEnabled) {
      if (!stNow.running || !stNow.enabled) {
        try {
          await proxyObj.applyConfig({
            enabled: true,
            overrides: stNow.overrides || {},
            autoRebind: Boolean(getPluginSettings()?.cloudCodeContextAutoRebind || modelsEnabled),
            syncLs: false,
            skipProbe: true
          });
        } catch { }
      }
    }
    const hostLs = detectCurrentHostLanguageServer(options);
    const hasRunningHostLs = Boolean(hostLs && hostLs.running && hostLs.pid);
    const needAttachLs = Boolean(modelsEnabled && !mainCustomModelsLsAttachedEndpoint);
    const needRefreshCatalog = Boolean(modelsEnabled && payload.save && prevCatalogSig !== nextCatalogSig);
    const needDetachLs = Boolean(prevModelsEnabled && !modelsEnabled && mainCustomModelsLsAttachedEndpoint);
    if (needDetachLs) {
      mainCustomModelsLsAttachedEndpoint = null;
    }
    if ((needAttachLs || needRefreshCatalog || needDetachLs) && hasRunningHostLs && options.autoRestartLs !== false) {
      const delayMs = Number.isFinite(Number(options.lsRestartDelayMs))
        ? Math.max(0, Number(options.lsRestartDelayMs))
        : 0;
      if (mainCustomModelsPendingRestartTimer) {
        clearTimeout(mainCustomModelsPendingRestartTimer);
        mainCustomModelsPendingRestartTimer = null;
      }
      if (delayMs === 0) {
        const restartRes = await restartCurrentHostLanguageServer({
          ...options,
          restartCooldownMs: 0
        });
        lsRestarted = Boolean(restartRes && restartRes.ok);
        lsRestartScheduled = lsRestarted;
        lsReady = Boolean(restartRes && restartRes.lsReady);
        newLsPid = restartRes?.newPid || null;
      } else {
        lsRestartScheduled = true;
        mainCustomModelsPendingRestartTimer = setTimeout(() => {
          mainCustomModelsPendingRestartTimer = null;
          void restartCurrentHostLanguageServer({
            ...options,
            restartCooldownMs: 0
          });
        }, delayMs);
        mainCustomModelsPendingRestartTimer.unref?.();
      }
    } else if (modelsEnabled && !stNow.languageServerConnected && !mainCustomModelsLsAttachedEndpoint && options.syncLsOnSave !== false) {
      try {
        await proxyObj.applyConfig({
          enabled: true,
          overrides: stNow.overrides || {},
          autoRebind: Boolean(getPluginSettings()?.cloudCodeContextAutoRebind || modelsEnabled),
          syncLs: true,
          skipProbe: true
        });
      } catch { }
    }
  }

  const status = proxyObj.getStatus();
  const lsAttached = Boolean(mainCustomModelsLsAttachedEndpoint || status.languageServerConnected);
  const needsLsRestart = Boolean(modelsEnabled && !lsAttached && !lsRestartScheduled);
  return {
    ok: true,
    config,
    presets: catalog.presets,
    prices: pricing.rates,
    status: status.customModels || [],
    brandMeta: customModelsMod.extractCustomModelBrandMeta(fullConfig),
    modelsEnabled,
    connected: lsAttached,
    lsAttached,
    lsRestartScheduled,
    lsRestarted,
    lsReady,
    newLsPid,
    attachedEndpoint: mainCustomModelsLsAttachedEndpoint || (lsRestartScheduled ? status.localUrl : null),
    needsLsRestart
  };
}

async function handleSwarmSessionStatus(payload = {}, options = {}) {
  const { getSwarmSessionStatus } = require('./swarm-native-bridge');
  const req = (typeof payload === 'string') ? { conversationId: payload } : (payload && typeof payload === 'object' ? payload : {});
  return getSwarmSessionStatus({
    conversationId: req.conversationId || '',
    ...(req.appDataDirs ? { appDataDirs: req.appDataDirs } : {}),
    ...(req.force ? { force: true } : {}),
    ...options
  });
}

function buildMainConfigSyncOptions(request = null, extraOptions = {}) {
  const opts = {};
  const injected = extraOptions && typeof extraOptions === 'object'
    ? (extraOptions.configSyncOptions && typeof extraOptions.configSyncOptions === 'object'
      ? extraOptions.configSyncOptions
      : extraOptions)
    : null;
  if (injected) {
    if (typeof injected.stateDir === 'string' && injected.stateDir.trim()) {
      opts.stateDir = injected.stateDir.trim();
    }
    if (typeof injected.transport === 'function') {
      opts.transport = injected.transport;
    }
    for (const key of ['settingsPath', 'modulesPath', 'customModelsPath', 'accountsPath', 'debounceMs', 'onComplete']) {
      if (injected[key] !== undefined) {
        opts[key] = injected[key];
      }
    }
  }
  if (
    process.env.AG_METER_TEST_MODE === '1'
    && request && typeof request === 'object'
    && typeof request.stateDir === 'string' && request.stateDir.trim()
  ) {
    opts.stateDir = request.stateDir.trim();
  }
  return opts;
}

function notifyConfigChangedQuietly(extraOptions = {}) {
  try {
    const { notifyConfigChangedForAutoSync } = require('./meter-config-sync');
    if (typeof notifyConfigChangedForAutoSync === 'function') {
      notifyConfigChangedForAutoSync(buildMainConfigSyncOptions(null, extraOptions));
    }
  } catch { }
}

async function handleConfigBackupSyncRoute(routeOrPayload, request, extraOptions = {}) {
  let rawRoute = '';
  let req = {};
  if (routeOrPayload && typeof routeOrPayload === 'object') {
    if (typeof routeOrPayload.route === 'string' && routeOrPayload.route.trim()) {
      rawRoute = routeOrPayload.route.trim();
      if (routeOrPayload.body && typeof routeOrPayload.body === 'object' && !Array.isArray(routeOrPayload.body)) {
        req = routeOrPayload.body;
      } else {
        const rest = { ...routeOrPayload };
        delete rest.route;
        delete rest.body;
        req = rest;
      }
    } else if (typeof routeOrPayload.action === 'string' && routeOrPayload.action.trim()) {
      rawRoute = routeOrPayload.action.trim();
      if (routeOrPayload.body && typeof routeOrPayload.body === 'object' && !Array.isArray(routeOrPayload.body)) {
        req = routeOrPayload.body;
      } else {
        const rest = { ...routeOrPayload };
        delete rest.action;
        delete rest.body;
        req = rest;
      }
    }
  } else {
    rawRoute = String(routeOrPayload || '').trim();
    req = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
  }

  const routePath = rawRoute ? (rawRoute.startsWith('/') ? rawRoute : '/' + rawRoute) : '';

  if (routePath === '/config-backup-export') {
    try {
      const { exportConfigBundleAsync } = require('./meter-config-sync');
      const syncOpts = buildMainConfigSyncOptions(req, extraOptions);
      return await exportConfigBundleAsync({
        ...syncOpts,
        includeCredentials: req?.includeCredentials === true,
        passphrase: typeof req?.passphrase === 'string' ? req.passphrase : '',
        ...(req?.extraUserMetadata && typeof req.extraUserMetadata === 'object'
          ? { extraUserMetadata: req.extraUserMetadata }
          : {})
      });
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_EXPORT_FAILED', error: err?.message || 'config_backup_export_failed' };
    }
  }

  if (routePath === '/config-backup-preview') {
    try {
      return await previewConfigBundleNonBlocking(req?.bundle, {
        passphrase: typeof req?.passphrase === 'string' ? req.passphrase : ''
      });
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_INVALID_BUNDLE', error: err?.message || 'config_backup_preview_failed' };
    }
  }

  if (routePath === '/config-backup-import') {
    try {
      const { importConfigBundleAsync } = require('./meter-config-sync');
      const syncOpts = buildMainConfigSyncOptions(req, extraOptions);
      const out = await importConfigBundleAsync(req?.bundle, {
        ...syncOpts,
        passphrase: typeof req?.passphrase === 'string' ? req.passphrase : '',
        ...(typeof req?.includeCredentials === 'boolean' ? { includeCredentials: req.includeCredentials } : {})
      });
      if (out && out.ok) invalidateReadOnlyBridgeCache('all');
      return out;
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_IMPORT_FAILED', error: err?.message || 'config_backup_import_failed' };
    }
  }

  if (routePath === '/config-backup-snapshots') {
    try {
      const { listConfigSnapshots } = require('./meter-config-sync');
      return listConfigSnapshots(buildMainConfigSyncOptions(req, extraOptions));
    } catch (err) {
      return { ok: false, snapshots: [], error: err?.message || 'config_backup_snapshots_failed' };
    }
  }

  if (routePath === '/config-backup-restore-snapshot') {
    try {
      const { restoreConfigSnapshot } = require('./meter-config-sync');
      const out = restoreConfigSnapshot(
        typeof req?.snapshotId === 'string' ? req.snapshotId : '',
        buildMainConfigSyncOptions(req, extraOptions)
      );
      if (out && out.ok) invalidateReadOnlyBridgeCache('all');
      return out;
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_SNAPSHOT_RESTORE_FAILED', error: err?.message || 'config_backup_restore_failed' };
    }
  }

  if (routePath === '/config-sync-status') {
    try {
      const { getSyncStatus } = require('./meter-config-sync');
      return getSyncStatus(buildMainConfigSyncOptions(req, extraOptions));
    } catch (err) {
      return { ok: false, error: err?.message || 'config_sync_status_failed' };
    }
  }

  if (routePath === '/config-sync-save') {
    try {
      const { saveSyncSettings } = require('./meter-config-sync');
      return saveSyncSettings(req && typeof req === 'object' ? req : {}, buildMainConfigSyncOptions(req, extraOptions));
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_SYNC_SAVE_FAILED', error: err?.message || 'config_sync_save_failed' };
    }
  }

  if (routePath === '/config-sync-run') {
    try {
      const { runConfigSync } = require('./meter-config-sync');
      const out = await runConfigSync(
        {
          action: req?.action,
          passphrase: typeof req?.passphrase === 'string' ? req.passphrase : '',
          force: Boolean(req?.force)
        },
        buildMainConfigSyncOptions(req, extraOptions)
      );
      if (out && out.ok && String(req?.action || '').toLowerCase() === 'pull') {
        invalidateReadOnlyBridgeCache('all');
      }
      return out;
    } catch (err) {
      return { ok: false, code: err?.code || 'ERR_SYNC_FAILED', error: err?.message || 'config_sync_run_failed' };
    }
  }

  return { ok: false, code: 'ERR_UNKNOWN_ROUTE', error: 'unknown_config_backup_sync_route' };
}

function buildMainCloudCodeContextStatusPayload() {
  try {
    const proxyObj = getMainCloudCodeProxy();
    const st = proxyObj.getStatus();
    const saved = getPluginSettings();
    return {
      ok: true,
      ...st,
      savedEnabled: Boolean(saved?.cloudCodeContextProxyEnabled),
      savedAutoRebind: Boolean(saved?.cloudCodeContextAutoRebind),
      savedOverrides: (saved?.cloudCodeContextOverrides && typeof saved.cloudCodeContextOverrides === 'object')
        ? saved.cloudCodeContextOverrides
        : {}
    };
  } catch (e) {
    return { ok: false, error: e?.message || 'cloudcode_proxy_unavailable' };
  }
}

function maybeStartMainCloudCodeProxyBootRestore(options = {}) {
  const bypassTestGuard = options.forceForTest === true;
  if (!bypassTestGuard) {
    if (mainCloudCodeProxyBootStarted) return;
    mainCloudCodeProxyBootStarted = true;
    if (
      !app
      || typeof app.whenReady !== 'function'
      || process.env.AG_METER_TEST_MODE === '1'
      || process.env.NODE_ENV === 'test'
      || Boolean(process.env.NODE_TEST_CONTEXT)
    ) {
      return;
    }
  }
  try {
    const readSettings = typeof options.getPluginSettings === 'function' ? options.getPluginSettings : getPluginSettings;
    const saved = readSettings();
    if (saved?.cloudCodeContextProxyEnabled !== true) return { ok: true, skipped: true, reason: 'disabled' };
    const { DEFAULT_CONTEXT_OVERRIDE_SPEC } = require('./cloudcode-proxy');
    const proxyObj = options.proxyObj || getMainCloudCodeProxy();
    const savedOverrides = saved.cloudCodeContextOverrides;
    const hasSavedOverrides = savedOverrides && typeof savedOverrides === 'object' && !Array.isArray(savedOverrides) && Object.keys(savedOverrides).length > 0;
    const effectiveOverrides = hasSavedOverrides ? savedOverrides : { '*': DEFAULT_CONTEXT_OVERRIDE_SPEC };
    const effectiveAutoRebind = saved?.cloudCodeContextAutoRebind === true;

    const attachedEndpoint = options.attachedEndpoint !== undefined
      ? options.attachedEndpoint
      : mainCustomModelsLsAttachedEndpoint;
    if (attachedEndpoint) {
      if (typeof proxyObj.applyConfig === 'function') {
        const syncPromise = Promise.resolve(proxyObj.applyConfig({
          enabled: true,
          overrides: effectiveOverrides,
          autoRebind: effectiveAutoRebind,
          syncLs: false,
          skipProbe: true
        })).catch(() => ({ ok: false }));
        return {
          ok: true,
          mode: 'memory_sync_only',
          attachedEndpoint,
          promise: syncPromise
        };
      }
      return { ok: true, mode: 'memory_sync_only', attachedEndpoint };
    }

    if (typeof proxyObj.startBootRestore !== 'function') return { ok: false, skipped: true, reason: 'unsupported' };
    const task = proxyObj.startBootRestore({
      overrides: effectiveOverrides,
      autoRebind: effectiveAutoRebind,
      syncLs: true,
      isCancelled: () => {
        if (isAppQuitting) return true;
        try {
          return readSettings()?.cloudCodeContextProxyEnabled !== true;
        } catch {
          return false;
        }
      }
    });
    return { ok: true, mode: 'boot_restore', task };
  } catch {
    return { ok: false };
  }
}

function setMainCustomModelsLsAttachedEndpointForTest(nextEndpoint) {
  mainCustomModelsLsAttachedEndpoint = nextEndpoint ? String(nextEndpoint) : null;
}

function resetMainCloudCodeProxyBootStateForTest() {
  mainCloudCodeProxyBootStarted = false;
  mainCustomModelsLsAttachedEndpoint = null;
}

function resolveBootChineseSnapshot(customAsarPath = null) {
  const rawAsarTarget = customAsarPath || process.env.AG_METER_TEST_HOST_ASAR || null;
  const asarKey = rawAsarTarget
    ? (process.platform === 'win32' ? path.resolve(String(rawAsarTarget)).toLowerCase() : path.resolve(String(rawAsarTarget)))
    : '__default_asar__';
  const key = `${String(process.env.AG_METER_STATE_DIR || '__default__')}::${asarKey}`;
  if (bootChineseSnapshots.has(key)) return bootChineseSnapshots.get(key);
  let snap = { enabled: false, language: 'en' };
  try {
    const { loadModulesConfig, inspectDiskModules } = require('./modules-config');
    const cfg = loadModulesConfig();
    const disk = inspectDiskModules(rawAsarTarget);
    const ch = cfg?.modules?.chinese || {};
    const diskReady = disk.chineseReady !== undefined ? Boolean(disk.chineseReady) : Boolean(disk.chinese);
    const active = Boolean(ch.enabled && String(ch.language || '').toLowerCase() !== 'en' && diskReady);
    snap = {
      enabled: active,
      language: String(ch.language || (ch.enabled ? 'zh-CN' : 'en'))
    };
  } catch { }
  bootChineseSnapshots.set(key, snap);
  return snap;
}
try { resolveBootChineseSnapshot(); } catch { }

function buildRuntimeModulesMeta(cfg, customAsarPath = null) {
  const diskProxy = cfg?.modules?.proxy || {};
  const diskEnabled = Boolean(diskProxy.enabled);
  const diskUrl = normalizeProxyUrl(diskProxy.proxyUrl || '');
  const diskBypass = normalizeBypassListForCompare(diskProxy.bypassList || '');
  const runtimeEnabled = Boolean(bootProxySnapshot.enabled);
  const runtimeUrl = normalizeProxyUrl(bootProxySnapshot.proxyUrl || '');
  const runtimeBypass = normalizeBypassListForCompare(bootProxySnapshot.bypassList || '');
  const proxyNeedsRestart = runtimeEnabled !== diskEnabled ||
    (diskEnabled && runtimeEnabled && (diskUrl !== runtimeUrl || diskBypass !== runtimeBypass));
  const bootZh = resolveBootChineseSnapshot(customAsarPath);
  const diskCh = cfg?.modules?.chinese || {};
  const diskZhActive = Boolean(diskCh.enabled && String(diskCh.language || '').toLowerCase() !== 'en');
  let detectedSystemProxy = null;
  try {
    const isTestEnv = process.env.AG_METER_TEST_MODE === '1' || process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
    if (!isTestEnv) {
      const { detectSystemProxy } = require('./meter-proxy');
      const sysProxy = detectSystemProxy({ preferCachedSystemProxy: true });
      if (sysProxy && sysProxy.detected && sysProxy.proxyUrl) {
        detectedSystemProxy = redactProxyUrl(sysProxy.proxyUrl) || null;
      }
    }
  } catch { }
  let proxyDeferredAsarPatch = false;
  try {
    if (diskEnabled) {
      const pendingPatch = readValidPendingAsarUpdate({ currentVersion: PROJECT_VERSION });
      if (pendingPatch && pendingPatch.allowSameVersion) {
        proxyDeferredAsarPatch = true;
      }
    }
  } catch { }
  return {
    injectedAtStartup: Boolean(bootProxySnapshot.injectedAtStartup),
    proxyActive: runtimeEnabled,
    runtimeProxyUrl: redactProxyUrl(runtimeUrl) || null,
    runtimeBypassList: typeof bootProxySnapshot.bypassList === 'string' ? bootProxySnapshot.bypassList : null,
    proxyNeedsRestart: Boolean(proxyNeedsRestart || proxyDeferredAsarPatch),
    proxyDeferredAsarPatch,
    detectedSystemProxy,
    languageServerProxy,
    chineseActive: Boolean(bootZh.enabled),
    chineseBootLanguage: bootZh.language,
    chineseNeedsRestart: diskZhActive !== Boolean(bootZh.enabled)
  };
}

function ensureProxyEnvironment(targetEnv = process.env) {
  try {
    const env = applyProxyEnvironment(targetEnv, { overrideExisting: true });
    if (targetEnv !== process.env) {
      const url = env.HTTPS_PROXY;
      const httpConsistent = Boolean(url && ['HTTP_PROXY', 'http_proxy', 'https_proxy'].every(key => env[key] === url));
      const allConsistent = Boolean(env.ALL_PROXY && env.all_proxy === env.ALL_PROXY);
      languageServerProxy = {
        endpoint: redactProxyUrl(url),
        configured: httpConsistent && allConsistent && env.NODE_USE_ENV_PROXY === '1',
        bypassConsistent: (env.NO_PROXY || '') === (env.no_proxy || '')
      };
    }
    return env;
  } catch {
    return targetEnv;
  }
}
ensureProxyEnvironment(process.env);
exports.ensureProxyEnvironment = ensureProxyEnvironment;

function buildBootBackendPayload() {
  return {
    backendVersion: PROJECT_VERSION,
    backendSource: 'electron-ipc',
    pid: process.pid,
    startedAt: MAIN_STARTED_AT,
    capabilities: { ...MAIN_CAPABILITIES }
  };
}

const DIAGNOSTIC_LOG_MAX_BYTES = 512 * 1024;
const DIAGNOSTIC_LOG_KEEP_BYTES = 128 * 1024;
const DIAGNOSTIC_LOG_MAX_QUEUE = 200;
const diagnosticLogQueue = [];
let diagnosticFlushPromise = null;
let diagnosticDirReadyFor = null;
const LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES = 256 * 1024;
const LARGE_METER_SOURCE_CACHE_TTL_MS = 12000;
const meterSourceFileCache = new Map();
let meterSourceCacheTrimTimer = null;
let meterSourceCacheActiveTtlMs = LARGE_METER_SOURCE_CACHE_TTL_MS;

async function trimDiagnosticLogIfNeeded(logFile) {
  try {
    const st = await fs.promises.lstat(logFile).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isFile() || st.size <= DIAGNOSTIC_LOG_MAX_BYTES) return;
    const keepBytes = Math.min(DIAGNOSTIC_LOG_KEEP_BYTES, st.size);
    const startOffset = Math.max(0, st.size - keepBytes);
    const handle = await fs.promises.open(logFile, 'r');
    let tail = '';
    try {
      const buf = Buffer.allocUnsafe(keepBytes);
      const { bytesRead } = await handle.read(buf, 0, keepBytes, startOffset);
      tail = buf.subarray(0, bytesRead).toString('utf8');
      if (startOffset > 0) {
        const nlIdx = tail.indexOf('\n');
        if (nlIdx >= 0 && nlIdx + 1 < tail.length) {
          tail = tail.slice(nlIdx + 1);
        }
      }
    } finally {
      await handle.close().catch(() => { });
    }
    const tmpPath = `${logFile}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    let renamed = false;
    try {
      await fs.promises.writeFile(tmpPath, tail, { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') {
        await fs.promises.chmod(tmpPath, 0o600).catch(() => { });
      }
      await fs.promises.rename(tmpPath, logFile);
      renamed = true;
    } finally {
      if (!renamed) {
        await fs.promises.unlink(tmpPath).catch(() => { });
      }
    }
  } catch { }
}

async function flushDiagnosticLogQueue() {
  while (diagnosticLogQueue.length > 0) {
    const first = diagnosticLogQueue[0];
    const targetDir = first.logDir;
    const targetFile = first.logFile;
    let batch = '';
    while (diagnosticLogQueue.length > 0 && diagnosticLogQueue[0].logFile === targetFile) {
      batch += diagnosticLogQueue.shift().line;
    }
    try {
      if (diagnosticDirReadyFor !== targetDir) {
        await fs.promises.mkdir(targetDir, { recursive: true });
        diagnosticDirReadyFor = targetDir;
      }
      await fs.promises.appendFile(targetFile, batch, { encoding: 'utf8', mode: 0o600 });
      await trimDiagnosticLogIfNeeded(targetFile);
    } catch {
      diagnosticDirReadyFor = null;
    }
  }
}

const DIAGNOSTIC_LOG_MAX_LINE_CHARS = 16 * 1024;

function logDiagnostic(stage, details = {}) {
  try {
    const logDir = getStateDir();
    const logFile = path.join(logDir, 'meter-stage-diagnostics.log');
    const time = new Date().toISOString();
    const safeStage = sanitizeDiagnosticString(String(stage || 'unknown'), { redactPii: true }).slice(0, 120);
    const safeDetails = sanitizeDiagnosticPayload(details && typeof details === 'object' ? details : { value: details }, { redactPii: true });
    let serialized = JSON.stringify(safeDetails);
    if (serialized.length > DIAGNOSTIC_LOG_MAX_LINE_CHARS) {
      serialized = JSON.stringify({
        truncated: true,
        preview: serialized.slice(0, DIAGNOSTIC_LOG_MAX_LINE_CHARS - 64)
      });
    }
    const line = `[${time}] [STAGE:${safeStage}] ${serialized}\n`;
    if (diagnosticLogQueue.length >= DIAGNOSTIC_LOG_MAX_QUEUE) {
      diagnosticLogQueue.shift();
    }
    diagnosticLogQueue.push({ logDir, logFile, line });
    if (!diagnosticFlushPromise) {
      const startFlush = () => {
        diagnosticFlushPromise = flushDiagnosticLogQueue()
          .catch(() => { })
          .finally(() => {
            diagnosticFlushPromise = null;
            if (diagnosticLogQueue.length > 0) {
              startFlush();
            }
          });
      };
      startFlush();
    }
  } catch { }
}

async function flushDiagnosticLogsForTest() {
  while (diagnosticFlushPromise || diagnosticLogQueue.length > 0) {
    if (diagnosticFlushPromise) {
      await diagnosticFlushPromise;
    } else {
      await flushDiagnosticLogQueue();
    }
  }
}

function cancelMeterSourceCacheTrimTimer() {
  if (meterSourceCacheTrimTimer) {
    clearTimeout(meterSourceCacheTrimTimer);
    meterSourceCacheTrimTimer = null;
  }
}

function scheduleLargeMeterSourceCacheTrim(ttlMs = LARGE_METER_SOURCE_CACHE_TTL_MS) {
  const resolvedTtlMs = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0
    ? Math.max(10, Math.floor(Number(ttlMs)))
    : LARGE_METER_SOURCE_CACHE_TTL_MS;
  meterSourceCacheActiveTtlMs = resolvedTtlMs;
  cancelMeterSourceCacheTrimTimer();
  meterSourceCacheTrimTimer = setTimeout(() => {
    meterSourceCacheTrimTimer = null;
    const now = Date.now();
    let nextExpireWaitMs = Infinity;
    for (const [key, entry] of Array.from(meterSourceFileCache.entries())) {
      if (!entry || Number(entry.size || 0) <= LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES) continue;
      const entryTtlMs = Number.isFinite(Number(entry.ttlMs)) && Number(entry.ttlMs) > 0
        ? Number(entry.ttlMs)
        : meterSourceCacheActiveTtlMs;
      const ageMs = now - Number(entry.lastAccessAt || 0);
      if (ageMs >= entryTtlMs) {
        meterSourceFileCache.delete(key);
      } else {
        nextExpireWaitMs = Math.min(nextExpireWaitMs, Math.max(10, entryTtlMs - ageMs));
      }
    }
    if (Number.isFinite(nextExpireWaitMs)) {
      scheduleLargeMeterSourceCacheTrim(nextExpireWaitMs);
    }
  }, resolvedTtlMs);
  if (typeof meterSourceCacheTrimTimer.unref === 'function') {
    meterSourceCacheTrimTimer.unref();
  }
}

function getMeterSourceCacheStatsForTest() {
  let cachedBytes = 0;
  let largeEntryCount = 0;
  let largeCachedBytes = 0;
  for (const entry of meterSourceFileCache.values()) {
    const bytes = Number(entry?.byteLength ?? entry?.size ?? 0);
    cachedBytes += bytes;
    if (Number(entry?.size || 0) > LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES) {
      largeEntryCount += 1;
      largeCachedBytes += bytes;
    }
  }
  return {
    entryCount: meterSourceFileCache.size,
    size: meterSourceFileCache.size,
    cachedBytes,
    totalBytes: cachedBytes,
    largeEntryCount,
    largeCachedBytes,
    hasTrimTimer: Boolean(meterSourceCacheTrimTimer),
    largeThresholdBytes: LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES,
    largeTtlMs: LARGE_METER_SOURCE_CACHE_TTL_MS
  };
}

function trimMeterSourceCache(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const includeAll = opts.includeAll === true;
  const hasMaxIdle = opts.maxIdleMs !== undefined && Number.isFinite(Number(opts.maxIdleMs));
  const maxIdleMs = hasMaxIdle ? Math.max(0, Number(opts.maxIdleMs)) : 0;
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  let trimmedEntries = 0;
  let trimmedBytes = 0;
  if (includeAll) {
    cancelMeterSourceCacheTrimTimer();
    for (const entry of meterSourceFileCache.values()) {
      trimmedEntries += 1;
      trimmedBytes += Number(entry?.byteLength ?? entry?.size ?? 0);
    }
    meterSourceFileCache.clear();
    return {
      trimmedEntries,
      trimmedBytes,
      remainingEntries: 0,
      cachedBytes: 0
    };
  }
  let remainingLarge = 0;
  for (const [key, entry] of Array.from(meterSourceFileCache.entries())) {
    const size = Number(entry?.size || 0);
    if (size <= LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES) continue;
    const idleElapsed = nowMs - Number(entry?.lastAccessAt || 0);
    const shouldEvict = !hasMaxIdle || (maxIdleMs <= 0 ? idleElapsed >= 0 : idleElapsed >= maxIdleMs);
    if (shouldEvict) {
      trimmedEntries += 1;
      trimmedBytes += Number(entry?.byteLength ?? size);
      meterSourceFileCache.delete(key);
    } else {
      remainingLarge += 1;
    }
  }
  if (remainingLarge === 0) {
    cancelMeterSourceCacheTrimTimer();
  }
  const afterStats = getMeterSourceCacheStatsForTest();
  return {
    trimmedEntries,
    trimmedBytes,
    remainingEntries: afterStats.entryCount,
    cachedBytes: afterStats.cachedBytes
  };
}

function readCachedSourceFile(filePath, options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const ttlMs = Number.isFinite(Number(opts.ttlMs)) && Number(opts.ttlMs) > 0
    ? Math.max(10, Math.floor(Number(opts.ttlMs)))
    : LARGE_METER_SOURCE_CACHE_TTL_MS;
  const resolved = path.resolve(filePath);
  const st = fs.statSync(resolved);
  const isLarge = st.size > LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES;
  const cached = meterSourceFileCache.get(resolved);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    const effectiveTtl = Number.isFinite(Number(cached.ttlMs)) && Number(cached.ttlMs) > 0 ? Number(cached.ttlMs) : ttlMs;
    if (!isLarge || (nowMs - Number(cached.lastAccessAt || 0)) < effectiveTtl) {
      cached.lastAccessAt = nowMs;
      if (isLarge) {
        cached.ttlMs = ttlMs;
        scheduleLargeMeterSourceCacheTrim(ttlMs);
      }
      return cached.content;
    }
    meterSourceFileCache.delete(resolved);
  }
  const content = fs.readFileSync(resolved, 'utf8');
  const byteLength = Buffer.byteLength(content, 'utf8');
  meterSourceFileCache.set(resolved, {
    size: st.size,
    byteLength,
    mtimeMs: st.mtimeMs,
    lastAccessAt: nowMs,
    ...(isLarge ? { ttlMs } : {}),
    content
  });
  if (isLarge) {
    scheduleLargeMeterSourceCacheTrim(ttlMs);
  }
  return content;
}

function clearMeterSourceCacheForTest() {
  trimMeterSourceCache({ includeAll: true });
  _cachedLiveRuntimeManifestInfo = { path: '', mtimeMs: 0, size: 0, version: '' };
  _cachedPackedPanelLocalesInfo = { path: '', mtimeMs: 0, size: 0, keysJson: '', payloads: null };
}

let _cachedLiveRuntimeManifestInfo = { path: '', mtimeMs: 0, size: 0, version: '' };

function readCachedLiveRuntimeManifestVersion(manifestPath) {
  try {
    const st = fs.statSync(manifestPath);
    if (!st || !st.isFile()) return '';
    if (
      _cachedLiveRuntimeManifestInfo.path === manifestPath
      && _cachedLiveRuntimeManifestInfo.mtimeMs === st.mtimeMs
      && _cachedLiveRuntimeManifestInfo.size === st.size
    ) {
      return _cachedLiveRuntimeManifestInfo.version;
    }
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rawVer = parsed && typeof parsed === 'object'
      ? String(parsed.meterVersion || parsed.version || '').trim()
      : '';
    _cachedLiveRuntimeManifestInfo = {
      path: manifestPath,
      mtimeMs: st.mtimeMs,
      size: st.size,
      version: rawVer
    };
    return rawVer;
  } catch {
    if (_cachedLiveRuntimeManifestInfo.path === manifestPath) {
      _cachedLiveRuntimeManifestInfo = { path: '', mtimeMs: 0, size: 0, version: '' };
    }
    return '';
  }
}

function resolveEffectiveMeterBundleDir(options = {}) {
  const opts = (options && typeof options === 'object') ? options : {};
  const localDir = (typeof opts._localBundleDir === 'string' && opts._localBundleDir.trim())
    ? opts._localBundleDir.trim()
    : __dirname;
  const localVer = (typeof opts._localVersion === 'string' && opts._localVersion.trim())
    ? opts._localVersion.trim()
    : String(PROJECT_VERSION || '').trim();
  const hasExplicitLiveDir = typeof opts._liveRuntimeDir === 'string' && opts._liveRuntimeDir.trim().length > 0;
  const procVers = opts._processVersions && typeof opts._processVersions === 'object'
    ? opts._processVersions
    : process.versions;
  const allowLiveOverride = Boolean(
    hasExplicitLiveDir
    || opts._forceAllowLiveOverride === true
    || procVers?.electron
    || String(localDir).toLowerCase().includes('app.asar')
  );
  if (!allowLiveOverride) return localDir;
  try {
    const liveDir = hasExplicitLiveDir
      ? opts._liveRuntimeDir.trim()
      : path.join(getStateDir(), 'live-runtime');
    if (!liveDir || path.resolve(liveDir) === path.resolve(localDir)) {
      return localDir;
    }
    const manifestPath = path.join(liveDir, '.runtime-manifest.json');
    const liveVer = readCachedLiveRuntimeManifestVersion(manifestPath);
    if (!liveVer || compareVersions(liveVer, localVer) <= 0) {
      return localDir;
    }
    const liveCorePath = path.join(liveDir, 'meter-core.js');
    const liveRendererPath = path.join(liveDir, 'meter-renderer.js');
    if (!fs.existsSync(liveCorePath) || !fs.existsSync(liveRendererPath)) {
      return localDir;
    }
    const coreStat = fs.statSync(liveCorePath);
    const rendererStat = fs.statSync(liveRendererPath);
    if (!coreStat.isFile() || coreStat.size <= 0 || !rendererStat.isFile() || rendererStat.size <= 0) {
      return localDir;
    }
    return liveDir;
  } catch {
    return localDir;
  }
}

let _cachedPackedPanelLocalesInfo = { path: '', mtimeMs: 0, size: 0, keysJson: '', payloads: null };

function loadExternalPanelLocaleEntry(langCode, bundleDir = null) {
  const clean = typeof langCode === 'string' ? langCode.trim() : '';
  if (!clean || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,4})?$/.test(clean)) return null;
  if (clean === 'zh-CN' || clean === 'zh-TW' || clean === 'en') return null;
  const effectiveDir = (typeof bundleDir === 'string' && bundleDir.trim()) ? bundleDir.trim() : __dirname;
  const candidates = [
    path.join(effectiveDir, 'i18n', 'panel-locales-packed.json'),
    path.join(effectiveDir, '..', 'i18n', 'panel-locales-packed.json')
  ];
  if (path.resolve(effectiveDir) !== path.resolve(__dirname)) {
    candidates.push(
      path.join(__dirname, 'i18n', 'panel-locales-packed.json'),
      path.join(__dirname, '..', 'i18n', 'panel-locales-packed.json')
    );
  }
  const packedPath = candidates.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
  if (!packedPath) return null;
  try {
    const st = fs.statSync(packedPath);
    if (
      _cachedPackedPanelLocalesInfo.path !== packedPath
      || _cachedPackedPanelLocalesInfo.mtimeMs !== st.mtimeMs
      || _cachedPackedPanelLocalesInfo.size !== st.size
      || !_cachedPackedPanelLocalesInfo.payloads
    ) {
      const parsed = JSON.parse(fs.readFileSync(packedPath, 'utf8'));
      if (parsed && parsed.__agPackedLocalesV1__ === 1 && typeof parsed.keysJson === 'string' && parsed.payloads) {
        _cachedPackedPanelLocalesInfo = {
          path: packedPath,
          mtimeMs: st.mtimeMs,
          size: st.size,
          keysJson: parsed.keysJson,
          payloads: parsed.payloads
        };
      }
    }
    const rawPayload = _cachedPackedPanelLocalesInfo.payloads && Object.hasOwn(_cachedPackedPanelLocalesInfo.payloads, clean)
      ? _cachedPackedPanelLocalesInfo.payloads[clean]
      : null;
    if (typeof rawPayload !== 'string') return null;
    return {
      ok: true,
      lang: clean,
      keysJson: _cachedPackedPanelLocalesInfo.keysJson,
      payload: rawPayload
    };
  } catch {
    return null;
  }
}

function getMeterSource(options = {}) {
  try {
    const opts = (options && typeof options === 'object') ? options : {};
    const localDir = (typeof opts._localBundleDir === 'string' && opts._localBundleDir.trim())
      ? opts._localBundleDir.trim()
      : __dirname;
    let bundleDir = resolveEffectiveMeterBundleDir(opts);
    let coreCode = '';
    let rendererCode = '';
    try {
      coreCode = readCachedSourceFile(path.join(bundleDir, 'meter-core.js'));
      rendererCode = readCachedSourceFile(path.join(bundleDir, 'meter-renderer.js'));
    } catch (bundleErr) {
      if (path.resolve(bundleDir) === path.resolve(localDir)) {
        throw bundleErr;
      }
      bundleDir = localDir;
      coreCode = readCachedSourceFile(path.join(localDir, 'meter-core.js'));
      rendererCode = readCachedSourceFile(path.join(localDir, 'meter-renderer.js'));
    }
    let bootstrap = `window.__AGContextMeterBootBackend = ${JSON.stringify(buildBootBackendPayload())};\n`;
    let bootActiveLang = '';
    try {
      const settingsSnap = getPluginSettings();
      if (settingsSnap && settingsSnap.ok) {
        bootstrap += `window.__AGContextMeterSettings = ${JSON.stringify(settingsSnap)};\n`;
        bootActiveLang = String(settingsSnap.uiPreferences?.panelLanguage || settingsSnap.panelLanguage || '').trim();
      }
    } catch { }
    try {
      if (bootActiveLang && bootActiveLang !== 'zh-CN' && bootActiveLang !== 'zh-TW' && bootActiveLang !== 'en') {
        const preloaded = loadExternalPanelLocaleEntry(bootActiveLang, bundleDir);
        if (preloaded && preloaded.ok) {
          bootstrap += `window.__AG_PRELOADED_PANEL_LOCALES__ = ${JSON.stringify({
            __agPackedLocalesV1__: 1,
            keysJson: preloaded.keysJson,
            payloads: { [preloaded.lang]: preloaded.payload }
          })};\n`;
        }
      }
    } catch { }
    try {
      const { readHostThemeConfig } = require('./local-api');
      const hostThemeSnap = readHostThemeConfig();
      if (hostThemeSnap && hostThemeSnap.ok) {
        bootstrap += `window.__AGHostThemeConfig = ${JSON.stringify(hostThemeSnap)};\n`;
      }
    } catch { }
    try {
      const { loadModulesConfig } = require('./modules-config');
      const mCfg = loadModulesConfig();
      if (mCfg?.modules?.chinese) {
        bootstrap += `window.__AGY_CHINESE_CONFIG__ = ${JSON.stringify(mCfg.modules.chinese)};\n`;
      }
    } catch { }
    try {
      const { readOfficialPluginEnabledState } = require('./host-guard');
      const pState = readOfficialPluginEnabledState();
      if (pState && typeof pState === 'object') {
        bootstrap += `window.__AGContextMeterOfficialPluginState = ${JSON.stringify(pState)};\n`;
      }
    } catch { }
    return `(() => {
  try {
    ${bootstrap}
    ${coreCode}
    ${rendererCode}
    return true;
  } catch (fatalErr) {
    const msg = String(fatalErr && fatalErr.stack ? fatalErr.stack : fatalErr);
    console.error('[Context Meter Fatal Init Error]:', msg);
    try { window.__AGContextMeterFatalError = msg; } catch {}
    try { window.__AGContextMeterActiveHost?.__agForceDispose?.(); } catch {}
    return false;
  }
})();`;
  } catch (e) {
    return '';
  }
}

function isLoopbackHostname(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost';
}

function isLocalMainFrameSender(event) {
  try {
    const rawUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || '';
    const url = new URL(rawUrl);
    const portNum = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : (url.protocol === 'http:' ? 80 : 0));
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !isLoopbackHostname(url.hostname) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
    if (event.senderFrame && event.sender?.mainFrame && event.senderFrame !== event.sender.mainFrame) return null;
    return url;
  } catch {
    return null;
  }
}

async function readRendererCsrfTokenFromSender(sender, expectedOrigin) {
  const safeOrigin = normalizeLoopbackOrigin(expectedOrigin);
  if (!safeOrigin || !sender || sender.isDestroyed?.() || typeof sender.executeJavaScript !== 'function') {
    return null;
  }
  try {
    const curUrl = typeof sender.getURL === 'function' ? String(sender.getURL() || '') : '';
    if (curUrl) {
      const curOrigin = normalizeLoopbackOrigin(curUrl);
      if (curOrigin && curOrigin !== safeOrigin) return null;
    }
  } catch {
    return null;
  }
  const script = `(() => {
    try {
      if (window.location && window.location.origin !== ${JSON.stringify(safeOrigin)}) return '';
      const cfg = window.__APP_CONFIG__;
      const direct = typeof cfg?.csrfToken === 'string' ? cfg.csrfToken.trim() : '';
      if (direct) return direct;
      for (const store of [window.localStorage, window.sessionStorage]) {
        try {
          const v = String(store?.getItem?.('agy_session_csrf_token') || '').trim();
          if (v) return v;
        } catch {}
      }
      return '';
    } catch { return ''; }
  })()`;
  try {
    const res = await Promise.race([
      sender.executeJavaScript(script, true),
      new Promise(resolve => setTimeout(() => resolve(''), 600))
    ]);
    const clean = typeof res === 'string' ? res.trim() : '';
    return clean || null;
  } catch {
    return null;
  }
}

function createSenderCsrfResolver(event, expectedOrigin) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed?.() || typeof sender.executeJavaScript !== 'function' || !expectedOrigin) {
    return undefined;
  }
  return async (targetOrigin) => {
    if (targetOrigin && targetOrigin !== expectedOrigin) return null;
    return readRendererCsrfTokenFromSender(sender, expectedOrigin);
  };
}

function createSenderQuotaRpcFetcher(event, expectedOrigin) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed?.() || typeof sender.executeJavaScript !== 'function' || !expectedOrigin) {
    return undefined;
  }
  return async (targetOrigin) => {
    if (targetOrigin && targetOrigin !== expectedOrigin) return null;
    if (sender.isDestroyed?.()) return null;
    try {
      const curUrl = typeof sender.getURL === 'function' ? String(sender.getURL() || '') : '';
      if (curUrl && new URL(curUrl).origin !== expectedOrigin) return null;
    } catch {
      return null;
    }
    const script = `(async () => {
      try {
        if (window.location && window.location.origin !== ${JSON.stringify(expectedOrigin)}) return null;
        const cfg = window.__APP_CONFIG__;
        let csrf = typeof cfg?.csrfToken === 'string' ? cfg.csrfToken.trim() : '';
        if (!csrf) {
          for (const store of [window.localStorage, window.sessionStorage]) {
            try {
              const v = String(store?.getItem?.('agy_session_csrf_token') || '').trim();
              if (v) { csrf = v; break; }
            } catch {}
          }
        }
        const headers = { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' };
        if (csrf) headers['x-codeium-csrf-token'] = csrf;
        const callRpc = async (method) => {
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), 10000);
          try {
            const resp = await fetch('/exa.language_server_pb.LanguageServerService/' + method, {
              method: 'POST',
              credentials: 'same-origin',
              headers,
              body: '{}',
              signal: ctrl.signal
            });
            if (!resp || !resp.ok) return null;
            return await resp.json();
          } catch {
            return null;
          } finally {
            clearTimeout(timer);
          }
        };
        const [userStatusRes, quotaSummaryRes] = await Promise.all([
          callRpc('GetUserStatus'),
          callRpc('RetrieveUserQuotaSummary')
        ]);
        if (!userStatusRes && !quotaSummaryRes) return null;
        return { userStatusRes: userStatusRes || null, quotaSummaryRes: quotaSummaryRes || null };
      } catch {
        return null;
      }
    })()`;
    try {
      const out = await Promise.race([
        sender.executeJavaScript(script, true),
        new Promise(resolve => setTimeout(() => resolve(null), 12000))
      ]);
      return (out && typeof out === 'object') ? out : null;
    } catch {
      return null;
    }
  };
}

function matchesSenderWebContents(candidate, sender) {
  if (!candidate || !sender) return false;
  if (candidate === sender) return true;
  if (sender.id != null && candidate.id != null && candidate.id === sender.id) return true;
  return false;
}

function windowContainsSenderView(win, sender) {
  if (!win || !sender || win.isDestroyed?.()) return false;
  if (matchesSenderWebContents(win.webContents, sender)) return true;

  const visited = new Set();
  const stack = [];
  const pushView = (v) => {
    if (!v || typeof v !== 'object' || visited.has(v)) return;
    visited.add(v);
    stack.push(v);
  };

  try {
    if (win.contentView) pushView(win.contentView);
  } catch { }
  try {
    if (typeof win.getBrowserViews === 'function') {
      for (const bv of win.getBrowserViews() || []) pushView(bv);
    }
  } catch { }

  while (stack.length > 0) {
    const view = stack.pop();
    try {
      if (matchesSenderWebContents(view.webContents, sender)) return true;
    } catch { }
    try {
      const children = view.children;
      if (Array.isArray(children)) {
        for (const child of children) pushView(child);
      }
    } catch { }
    try {
      if (view.contentView) pushView(view.contentView);
    } catch { }
  }
  return false;
}

function resolveTargetWindow(sender, deps = null) {
  if (!sender) return null;
  let electronMod = deps && deps.electron ? deps.electron : null;
  if (!electronMod) {
    try { electronMod = require('electron'); } catch { electronMod = null; }
  }
  const BrowserWindowCls = electronMod?.BrowserWindow;
  const BaseWindowCls = electronMod?.BaseWindow;

  try {
    if (BrowserWindowCls && typeof BrowserWindowCls.fromWebContents === 'function') {
      const direct = BrowserWindowCls.fromWebContents(sender);
      if (direct && !direct.isDestroyed?.()) return direct;
    }
  } catch { }

  try {
    const utils = (deps && Object.hasOwn(deps, 'hostUtils'))
      ? deps.hostUtils
      : require('./utils');
    if (utils && typeof utils.resolveHubWindowFromWebContents === 'function') {
      const hubWin = utils.resolveHubWindowFromWebContents(sender);
      if (hubWin && !hubWin.isDestroyed?.()) return hubWin;
    }
  } catch { }

  const candidateWins = new Set();
  try {
    if (BaseWindowCls && typeof BaseWindowCls.getAllWindows === 'function') {
      for (const w of BaseWindowCls.getAllWindows() || []) {
        if (w && !w.isDestroyed?.()) candidateWins.add(w);
      }
    }
  } catch { }
  try {
    if (BrowserWindowCls && typeof BrowserWindowCls.getAllWindows === 'function') {
      for (const w of BrowserWindowCls.getAllWindows() || []) {
        if (w && !w.isDestroyed?.()) candidateWins.add(w);
      }
    }
  } catch { }

  for (const win of candidateWins) {
    if (windowContainsSenderView(win, sender)) return win;
  }
  return null;
}

function createWindowDragController(deps = {}) {
  const sessions = new Map();
  const destroyHookedSenders = new WeakSet();
  const clampNum = (val, min, max) => Math.min(max, Math.max(min, val));

  const getElectron = () => {
    if (deps && deps.electron) return deps.electron;
    try { return require('electron'); } catch { return null; }
  };

  const resolveWin = (sender) => {
    if (typeof deps?.resolveTargetWindow === 'function') {
      return deps.resolveTargetWindow(sender);
    }
    return resolveTargetWindow(sender, deps);
  };

  const checkLocalSender = (event) => {
    if (typeof deps?.isLocalMainFrameSender === 'function') {
      return deps.isLocalMainFrameSender(event);
    }
    return isLocalMainFrameSender(event);
  };

  const getSenderKey = (sender) => {
    if (!sender) return null;
    if (sender.id != null) return `id:${sender.id}`;
    return sender;
  };

  const readCursorScreenPoint = (payload) => {
    try {
      const electronMod = getElectron();
      if (electronMod?.screen && typeof electronMod.screen.getCursorScreenPoint === 'function') {
        const pt = electronMod.screen.getCursorScreenPoint();
        if (pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y))) {
          return { x: Number(pt.x), y: Number(pt.y), source: 'screen' };
        }
      }
    } catch { }
    const sx = Number(payload?.screenX);
    const sy = Number(payload?.screenY);
    if (Number.isFinite(sx) && Number.isFinite(sy)) {
      return { x: sx, y: sy, source: 'renderer' };
    }
    return null;
  };

  const readWindowBounds = (win) => {
    try {
      const b = typeof win?.getBounds === 'function' ? win.getBounds() : null;
      if (!b || typeof b !== 'object') return null;
      const x = Number(b.x);
      const y = Number(b.y);
      const width = Number(b.width);
      const height = Number(b.height);
      if (![x, y, width, height].every(Number.isFinite)) return null;
      return { x, y, width, height };
    } catch {
      return null;
    }
  };

  const applyWindowBounds = (win, bounds) => {
    if (!win || !bounds) return false;
    if (typeof win.setBounds === 'function') {
      win.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height)
      });
      return true;
    }
    if (typeof win.setPosition === 'function') {
      win.setPosition(Math.round(bounds.x), Math.round(bounds.y));
      return true;
    }
    return false;
  };

  const bindSenderDestroyCleanup = (sender, senderKey) => {
    if (!sender || typeof sender !== 'object' || destroyHookedSenders.has(sender)) return;
    if (typeof sender.once !== 'function') return;
    destroyHookedSenders.add(sender);
    try {
      sender.once('destroyed', () => {
        sessions.delete(senderKey);
      });
    } catch { }
  };

  const handleMove = (event, payload = {}) => {
    if (!checkLocalSender(event)) return { ok: false, reason: 'forbidden' };
    const senderKey = getSenderKey(event?.sender);
    if (senderKey == null) return { ok: false, reason: 'no_sender' };
    const session = sessions.get(senderKey);
    if (!session) return { ok: false, reason: 'no_session' };

    const win = session.win;
    if (!win || win.isDestroyed?.() || win.isFullScreen?.()) {
      sessions.delete(senderKey);
      return { ok: false, reason: 'unavailable' };
    }

    const cursor = readCursorScreenPoint(payload);
    if (!cursor) return { ok: false, reason: 'no_cursor' };

    const dx = cursor.x - session.startCursor.x;
    const dy = cursor.y - session.startCursor.y;

    if (session.wasMaximized) {
      if (Math.hypot(dx, dy) < 5) {
        return { ok: true, skipped: true, maximized: true };
      }
      try { win.unmaximize?.(); } catch { }
      const restored = readWindowBounds(win) || session.startBounds;
      const ratioX = clampNum(
        (session.startCursor.x - session.startBounds.x) / Math.max(1, session.startBounds.width),
        0.08,
        0.92
      );
      const anchorX = Math.round(cursor.x - restored.width * ratioX);
      const anchorY = Math.round(cursor.y - clampNum(session.clientY || 18, 8, 36));
      session.wasMaximized = false;
      session.startCursor = { x: cursor.x, y: cursor.y };
      session.startBounds = {
        x: anchorX,
        y: anchorY,
        width: restored.width,
        height: restored.height
      };
      applyWindowBounds(win, session.startBounds);
      return { ok: true, unmaximized: true, bounds: { ...session.startBounds } };
    }

    const nextBounds = {
      x: Math.round(session.startBounds.x + dx),
      y: Math.round(session.startBounds.y + dy),
      width: session.startBounds.width,
      height: session.startBounds.height
    };
    applyWindowBounds(win, nextBounds);
    return { ok: true, bounds: nextBounds };
  };

  const handleAction = (event, payload = {}) => {
    if (!checkLocalSender(event)) return { ok: false, reason: 'forbidden' };
    const sender = event?.sender;
    const senderKey = getSenderKey(sender);
    if (senderKey == null) return { ok: false, reason: 'no_sender' };

    const action = String(payload?.action || '').trim().toLowerCase();
    if (action === 'end') {
      sessions.delete(senderKey);
      return { ok: true };
    }
    if (action === 'move') {
      return handleMove(event, payload);
    }
    if (action === 'start') {
      const win = resolveWin(sender);
      if (!win || win.isDestroyed?.() || win.isFullScreen?.()) {
        sessions.delete(senderKey);
        return { ok: false, reason: 'unavailable' };
      }
      const startCursor = readCursorScreenPoint(payload);
      const startBounds = readWindowBounds(win);
      if (!startCursor || !startBounds) {
        sessions.delete(senderKey);
        return { ok: false, reason: 'unavailable' };
      }
      const wasMaximized = Boolean(win.isMaximized?.());
      const rawClientY = Number(payload?.clientY);
      const clientY = Number.isFinite(rawClientY) ? rawClientY : 18;
      sessions.set(senderKey, {
        win,
        startCursor: { x: startCursor.x, y: startCursor.y },
        startBounds,
        wasMaximized,
        clientY
      });
      bindSenderDestroyCleanup(sender, senderKey);
      return { ok: true, maximized: wasMaximized };
    }
    if (action === 'toggle-maximize') {
      sessions.delete(senderKey);
      const win = resolveWin(sender);
      if (!win || win.isDestroyed?.() || win.isFullScreen?.()) {
        return { ok: false, reason: 'unavailable' };
      }
      if (win.isMaximized?.()) {
        try { win.unmaximize?.(); } catch { }
      } else {
        try { win.maximize?.(); } catch { }
      }
      return { ok: true, maximized: Boolean(win.isMaximized?.()) };
    }
    return { ok: false, reason: 'unknown_action' };
  };

  return {
    handleAction,
    handleMove,
    getSessionCount: () => sessions.size,
    hasSession: (sender) => {
      const key = getSenderKey(sender);
      return key != null && sessions.has(key);
    },
    clearAllSessions: () => sessions.clear()
  };
}

const CAPTURED_CSRF_MAX_ENTRIES = 64;
const capturedCsrfByOrigin = new Map();
const capturedCsrfBySession = new WeakMap();
const csrfCaptureBoundSessions = new WeakSet();

function extractCsrfHeaderValue(requestHeaders) {
  if (!requestHeaders || typeof requestHeaders !== 'object') return '';
  for (const [key, val] of Object.entries(requestHeaders)) {
    if (String(key || '').toLowerCase() !== 'x-codeium-csrf-token') continue;
    if (Array.isArray(val)) {
      const first = val.find(item => typeof item === 'string' && item.trim());
      return first ? first.trim() : '';
    }
    return typeof val === 'string' ? val.trim() : '';
  }
  return '';
}

function recordCapturedCsrfToken(rawUrlOrOrigin, rawToken, ses = null) {
  const safeOrigin = normalizeLoopbackOrigin(rawUrlOrOrigin);
  const token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!safeOrigin || !token) return false;
  if (capturedCsrfByOrigin.has(safeOrigin)) capturedCsrfByOrigin.delete(safeOrigin);
  capturedCsrfByOrigin.set(safeOrigin, token);
  while (capturedCsrfByOrigin.size > CAPTURED_CSRF_MAX_ENTRIES) {
    const oldest = capturedCsrfByOrigin.keys().next().value;
    capturedCsrfByOrigin.delete(oldest);
  }
  if (ses && typeof ses === 'object') {
    let sesMap = capturedCsrfBySession.get(ses);
    if (!sesMap) {
      sesMap = new Map();
      capturedCsrfBySession.set(ses, sesMap);
    }
    if (sesMap.has(safeOrigin)) sesMap.delete(safeOrigin);
    sesMap.set(safeOrigin, token);
    while (sesMap.size > CAPTURED_CSRF_MAX_ENTRIES) {
      const oldest = sesMap.keys().next().value;
      sesMap.delete(oldest);
    }
  }
  return true;
}

function getCapturedCsrfToken(rawOrigin, ses = null) {
  const safeOrigin = normalizeLoopbackOrigin(rawOrigin);
  if (!safeOrigin) return null;
  if (ses && typeof ses === 'object') {
    const sesToken = capturedCsrfBySession.get(ses)?.get(safeOrigin);
    if (sesToken) return sesToken;
  }
  return capturedCsrfByOrigin.get(safeOrigin) || null;
}

function clearCapturedCsrfToken(rawOrigin, ses = null) {
  const safeOrigin = normalizeLoopbackOrigin(rawOrigin);
  if (!safeOrigin) return;
  if (ses && typeof ses === 'object') {
    capturedCsrfBySession.get(ses)?.delete(safeOrigin);
  }
  capturedCsrfByOrigin.delete(safeOrigin);
}

function attachSessionCsrfCapture(ses) {
  if (!ses || typeof ses !== 'object' || csrfCaptureBoundSessions.has(ses)) return false;
  const webRequest = ses.webRequest;
  if (!webRequest || typeof webRequest !== 'object') return false;
  const filter = { urls: ['http://127.0.0.1:*/*', 'https://127.0.0.1:*/*'] };
  const handleHeaders = (details) => {
    try {
      const token = extractCsrfHeaderValue(details?.requestHeaders);
      if (token) {
        recordCapturedCsrfToken(details?.url, token, ses);
      }
    } catch { }
  };
  try {
    if (typeof webRequest.onSendHeaders === 'function') {
      webRequest.onSendHeaders(filter, handleHeaders);
      csrfCaptureBoundSessions.add(ses);
      return true;
    }
    if (typeof webRequest.onBeforeSendHeaders === 'function') {
      webRequest.onBeforeSendHeaders(filter, (details, callback) => {
        handleHeaders(details);
        if (typeof callback === 'function') callback({ cancel: false });
      });
      csrfCaptureBoundSessions.add(ses);
      return true;
    }
  } catch { }
  return false;
}

function isRemoteSenderSession(sender) {
  if (!sender || typeof sender !== 'object') return false;
  if (sender.__isRemoteSession === true) return true;
  try {
    const wb = require('./remote/windowBackends');
    if (typeof wb.remoteBackendOf === 'function' && wb.remoteBackendOf(sender)) return true;
  } catch { }
  try {
    const rws = require('./remote/remoteWindowSecurity');
    if (typeof rws.isRemoteContents === 'function' && rws.isRemoteContents(sender)) return true;
  } catch { }
  try {
    const electron = require('electron');
    const defaultSes = electron?.session?.defaultSession;
    if (sender.session && defaultSes && sender.session !== defaultSes) return true;
  } catch { }
  return false;
}

function buildSenderOriginAuthOptions(event, origin) {
  const sender = event?.sender || null;
  const senderSession = sender?.session || null;
  if (senderSession) {
    attachSessionCsrfCapture(senderSession);
  }
  const safeOrigin = normalizeLoopbackOrigin(origin);
  const useSessionFetch = Boolean(
    safeOrigin &&
    senderSession &&
    typeof senderSession.fetch === 'function' &&
    isRemoteSenderSession(sender)
  );
  return {
    getCapturedCsrfToken: (targetOrigin) => getCapturedCsrfToken(targetOrigin, senderSession),
    onCapturedCsrfRejected: (targetOrigin) => clearCapturedCsrfToken(targetOrigin, senderSession),
    refreshCapturedCsrfToken: async (targetOrigin) => {
      const existing = getCapturedCsrfToken(targetOrigin, senderSession);
      if (existing) return existing;
      const fromRenderer = await readRendererCsrfTokenFromSender(sender, targetOrigin);
      if (fromRenderer) {
        recordCapturedCsrfToken(targetOrigin, fromRenderer, senderSession);
        return fromRenderer;
      }
      return null;
    },
    ...(useSessionFetch ? { sessionFetch: (u, init) => senderSession.fetch(u, init) } : {})
  };
}

let registered = false;
let isAppQuitting = false;
const inFlightSaveSettingsWrites = new Set();
let quitDrainInProgress = false;
let quitDrainAttempts = 0;
let quitDrainTimedOut = false;
let quitDrainResetTimer = null;

function hasPendingMainSettingsWrites() {
  if (inFlightSaveSettingsWrites.size > 0) return true;
  if (typeof getPendingSettingsWriteCount === 'function') {
    try { return getPendingSettingsWriteCount() > 0; } catch { }
  }
  return false;
}

function maybeDrainPendingSettingsWritesOnQuit(event, appRef = app, options = {}) {
  if (quitDrainTimedOut) return false;
  if (quitDrainInProgress) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
      return true;
    }
    return false;
  }
  if (!hasPendingMainSettingsWrites()) return false;
  if (quitDrainAttempts >= 2) return false;
  if (!event || typeof event.preventDefault !== 'function') return false;
  if (quitDrainResetTimer) {
    clearTimeout(quitDrainResetTimer);
    quitDrainResetTimer = null;
  }
  const timeoutMs = Math.max(50, Math.min(5000, Number(options?.timeoutMs) || 2500));
  event.preventDefault();
  quitDrainInProgress = true;
  quitDrainAttempts += 1;
  const tasks = Array.from(inFlightSaveSettingsWrites).map((p) => Promise.resolve(p).catch(() => null));
  if (typeof drainPendingSettingsWritesAsync === 'function') {
    tasks.push(drainPendingSettingsWritesAsync({ timeoutMs }).catch(() => null));
  }
  let hardTimer = null;
  const drainRace = Promise.race([
    Promise.allSettled(tasks).then((settled) => {
      const innerTimedOut = settled.some((r) => r.status === 'fulfilled' && r.value && r.value.timedOut === true);
      return innerTimedOut || hasPendingMainSettingsWrites();
    }),
    new Promise((resolve) => {
      hardTimer = setTimeout(() => resolve(true), timeoutMs);
      hardTimer.unref?.();
    })
  ]);
  void drainRace
    .then((hitTimeout) => {
      if (hitTimeout === true) {
        quitDrainTimedOut = true;
      }
    })
    .catch(() => { })
    .finally(() => {
      if (hardTimer) clearTimeout(hardTimer);
      quitDrainInProgress = false;
      try {
        if (appRef && typeof appRef.quit === 'function') {
          appRef.quit();
        }
      } catch { }
      if (quitDrainResetTimer) {
        clearTimeout(quitDrainResetTimer);
      }
      quitDrainResetTimer = setTimeout(() => {
        quitDrainResetTimer = null;
        if (!quitDrainInProgress) {
          quitDrainAttempts = 0;
          quitDrainTimedOut = false;
        }
      }, 3000);
      quitDrainResetTimer.unref?.();
    });
  return true;
}

function resetQuitSettingsDrainStateForTest() {
  if (quitDrainResetTimer) {
    clearTimeout(quitDrainResetTimer);
    quitDrainResetTimer = null;
  }
  quitDrainInProgress = false;
  quitDrainAttempts = 0;
  quitDrainTimedOut = false;
}
const boundWindows = new WeakSet();
const activeBoundWindows = new Set();
const windowCleanupFns = new WeakMap();
const boundWebContents = new WeakSet();
const wcCleanupFns = new WeakMap();
const injectionTimers = new WeakMap();
const deferredInPageProbeTimers = new WeakMap();
const inFlightInjections = new WeakMap();
const pendingForceInjections = new WeakMap();
const wcProbeTimers = new WeakMap();
const lastOverlayHeightByWin = new WeakMap();
const ipcHandlerRegistry = new WeakMap();
const nativeCtxHookRegistry = new WeakMap();
const stagedCtxDestroyHookedSenders = new WeakSet();

function setAppQuitting(val = true) {
  isAppQuitting = Boolean(val);
}

function getAppQuitting() {
  return isAppQuitting;
}

async function handleModulesStatus(event, customAsar = null) {
  const url = isLocalMainFrameSender(event);
  if (!url) throw new Error('仅允许本机主聊天窗口');
  try {
    const { loadModulesConfig, inspectDiskModules, readLaunchProxyStatus } = require('./modules-config');
    try {
      const { ensureSystemProxyDetectedAsync } = require('./meter-proxy');
      await ensureSystemProxyDetectedAsync({ timeoutMs: 800 });
    } catch { }
    const cfg = loadModulesConfig();
    return {
      ok: true,
      data: cfg,
      disk: inspectDiskModules(customAsar),
      runtime: buildRuntimeModulesMeta(cfg, customAsar),
      launchProxyStatus: readLaunchProxyStatus({ modulesConfig: cfg }),
      configCorrupted: Boolean(cfg.__configCorrupted),
      configError: cfg.__configError || null,
      corruptedConfigPath: cfg.__corruptedConfigPath || null
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function validateProxyUrlInput(proxyUrlStr) {
  return parseAndValidateProxyUrl(proxyUrlStr);
}

function getRecordedInstallerDir() {
  try {
    const manifestPath = path.join(getStateDir(), 'installation.json');
    if (!fs.existsSync(manifestPath)) return null;
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (m && typeof m.installerDir === 'string' && m.installerDir.trim()) {
      return m.installerDir.trim();
    }
  } catch { }
  return null;
}

function formatInstallCommandHint(subCommand = 'install', installerDir = getRecordedInstallerDir()) {
  const cmdPart = process.platform === 'win32' && subCommand === 'install'
    ? 'install.bat（或在外部终端运行 node cli.js install）'
    : `node cli.js ${subCommand}`;
  if (installerDir) {
    return process.platform === 'win32'
      ? `在目录「${installerDir}」打开外部终端运行 ${cmdPart}`
      : `在目录「${installerDir}」的终端执行 ${cmdPart}`;
  }
  return `在插件安装包目录打开外部终端运行 ${cmdPart}`;
}

async function handleToggleModule(event, moduleName, enable, extraOpts = {}) {
  const url = isLocalMainFrameSender(event);
  if (!url) throw new Error('仅允许本机主聊天窗口');
  try {
    const {
      loadModulesConfig,
      updateModulesConfig,
      inspectDiskModules,
      normalizeBrandTitle,
      normalizeClientLanguage,
      EMODULESCORRUPT_CODE
    } = require('./modules-config');
    const cfg = loadModulesConfig({ bypassCache: true });
    if (cfg && cfg.__configFatalCorrupted) {
      return {
        ok: false,
        status: 'config_corrupted',
        errorCode: EMODULESCORRUPT_CODE,
        code: EMODULESCORRUPT_CODE,
        configCorrupted: true,
        corruptedConfigPath: cfg.__corruptedConfigPath || null,
        error: cfg.__configError || 'modules.json 配置文件已损坏，已拒绝覆盖原文件',
        restartRequired: false
      };
    }
    if (!cfg.modules[moduleName]) throw new Error(`未知的模块标识: ${moduleName}`);

    const targetEnable = Boolean(enable);
    const disk = inspectDiskModules(extraOpts?.asarPath || null);

    const hasDiskCapability = (() => {
      if (moduleName === 'chinese') {
        return Boolean(disk.chineseReady);
      } else if (moduleName === 'proxy') {
        return Boolean(disk.proxyReady || (process.platform === 'darwin' && !extraOpts?.asarPath));
      } else if (moduleName === 'meter') {
        return Boolean(disk.meterReady);
      }
      return false;
    })();

    const buildCorruptResponse = (err) => ({
      ok: false,
      status: 'config_corrupted',
      errorCode: EMODULESCORRUPT_CODE,
      code: EMODULESCORRUPT_CODE,
      configCorrupted: true,
      corruptedConfigPath: err?.configPath || null,
      error: err?.message || 'modules.json 配置文件已损坏，已拒绝覆盖原文件',
      restartRequired: false
    });

    const redactResponseCfg = (rawCfg) => {
      if (!rawCfg || typeof rawCfg !== 'object') return rawCfg;
      const p = rawCfg.modules?.proxy;
      if (!p || !p.proxyUrl) return rawCfg;
      return {
        ...rawCfg,
        modules: {
          ...rawCfg.modules,
          proxy: {
            ...p,
            proxyUrl: redactProxyUrl(p.proxyUrl) || p.proxyUrl
          }
        }
      };
    };

    const validateAndProbeProxyForEnable = async () => {
      const candidateUrl = extraOpts?.proxyUrl !== undefined ? extraOpts.proxyUrl : cfg.modules.proxy.proxyUrl;
      if (!candidateUrl || !String(candidateUrl).trim()) {
        return {
          ok: false,
          response: {
            ok: false,
            status: 'invalid_config',
            errorCode: 'proxy_url_empty',
            messageCode: 'proxy_url_empty',
            messageParams: {},
            data: redactResponseCfg(cfg),
            disk,
            runtime: buildRuntimeModulesMeta(cfg, extraOpts?.asarPath),
            error: '开启免 TUN 前请填写有效的本地代理地址',
            restartRequired: false
          }
        };
      }
      const check = validateProxyUrlInput(candidateUrl);
      if (!check.ok) {
        return {
          ok: false,
          response: {
            ok: false,
            status: 'invalid_config',
            errorCode: check.errorCode || 'proxy_url_invalid_format',
            messageCode: check.errorCode || 'proxy_url_invalid_format',
            messageParams: {},
            data: redactResponseCfg(cfg),
            disk,
            runtime: buildRuntimeModulesMeta(cfg, extraOpts?.asarPath),
            error: check.error,
            restartRequired: false
          }
        };
      }
      const validatedUrl = check.value;
      const safeValidatedUrl = redactProxyUrl(validatedUrl) || `${check.protocol}//${check.hostname}:${check.port}`;
      const probeFn = typeof extraOpts?._testProxyHealth === 'function'
        ? extraOpts._testProxyHealth
        : require('./modules-config').testProxyHealth;
      let probe = null;
      try {
        probe = await probeFn(validatedUrl, { timeout: 3000, connectOnly: true });
      } catch (probeErr) {
        probe = { configValid: true, proxyReachable: false, errorCode: 'proxy_probe_error', error: `代理连接检测异常: ${probeErr?.message || String(probeErr)}` };
      }
      if (!probe || !probe.configValid || !probe.proxyReachable || probe.authFailed) {
        const failCode = probe?.errorCode || (probe?.authFailed ? 'proxy_auth_failed' : 'proxy_port_unreachable');
        return {
          ok: false,
          response: {
            ok: false,
            status: probe?.authFailed ? 'proxy_auth_failed' : 'proxy_unreachable',
            errorCode: failCode,
            messageCode: failCode,
            messageParams: {
              endpoint: probe?.endpoint || `${check.hostname}:${check.port}`,
              url: safeValidatedUrl,
              suggestedProxyUrl: probe?.suggestedProxyUrl || null,
              detectedSystemProxy: probe?.detectedSystemProxy || null,
              httpStatus: probe?.httpStatus || null
            },
            data: redactResponseCfg(cfg),
            disk,
            runtime: buildRuntimeModulesMeta(cfg, extraOpts?.asarPath),
            error: probe?.error || `代理地址 (${safeValidatedUrl}) 连接失败，已保留原设置`,
            suggestedProxyUrl: probe?.suggestedProxyUrl || null,
            detectedSystemProxy: probe?.detectedSystemProxy || null,
            protocolMismatch: probe?.protocolMismatch || null,
            httpStatus: probe?.httpStatus || null,
            probe,
            restartRequired: false
          }
        };
      }
      return { ok: true, validatedProxyUrl: validatedUrl, proxyProbe: probe };
    };

    if (hasDiskCapability) {
      resolveBootChineseSnapshot(extraOpts?.asarPath);
      let validatedProxyUrl = null;
      let proxyProbe = null;
      if (moduleName === 'proxy') {
        if (targetEnable) {
          const checkAndProbe = await validateAndProbeProxyForEnable();
          if (!checkAndProbe.ok) {
            return checkAndProbe.response;
          }
          validatedProxyUrl = checkAndProbe.validatedProxyUrl;
          proxyProbe = checkAndProbe.proxyProbe;
        } else if (extraOpts?.proxyUrl !== undefined && String(extraOpts.proxyUrl).trim()) {
          const check = validateProxyUrlInput(extraOpts.proxyUrl);
          if (check.ok) validatedProxyUrl = check.value;
        }
      }

      let prevChineseEnabled = Boolean(cfg.modules.chinese?.enabled);
      let prevChineseLang = cfg.modules.chinese?.language || (prevChineseEnabled ? 'zh-CN' : 'en');
      let savedCfg;
      try {
        savedCfg = await updateModulesConfig((latest) => {
          prevChineseEnabled = Boolean(latest.modules.chinese?.enabled);
          prevChineseLang = latest.modules.chinese?.language || (prevChineseEnabled ? 'zh-CN' : 'en');
          if (moduleName === 'proxy') {
            if (validatedProxyUrl) {
              latest.modules.proxy.proxyUrl = validatedProxyUrl;
            }
            if (typeof extraOpts?.bypassList === 'string') {
              latest.modules.proxy.bypassList = extraOpts.bypassList.trim();
            }
            latest.modules.proxy.enabled = targetEnable;
            latest.modules.proxy.lastUpdated = new Date().toISOString();
          } else if (moduleName === 'chinese') {
            const nextLang = normalizeClientLanguage(extraOpts?.language, targetEnable);
            const nextBrand = extraOpts?.brandTitle !== undefined
              ? normalizeBrandTitle(extraOpts.brandTitle)
              : latest.modules.chinese.brandTitle;
            latest.modules.chinese.language = nextLang;
            latest.modules.chinese.enabled = nextLang === 'zh-CN';
            latest.modules.chinese.brandTitle = nextBrand;
            latest.modules.chinese.lastUpdated = new Date().toISOString();
          } else {
            latest.modules[moduleName].enabled = targetEnable;
          }
        });
      } catch (updateErr) {
        if (updateErr && updateErr.code === EMODULESCORRUPT_CODE) {
          return buildCorruptResponse(updateErr);
        }
        throw updateErr;
      }

      if (moduleName === 'chinese') {
        invalidateReadOnlyBridgeCache('chinese');
      }
      if (moduleName === 'proxy' && !targetEnable) {
        try {
          const { stripManagedProxyEnv, configureDesktopLaunchEntries } = require('./launcher-config');
          const bootManaged = Boolean(globalThis.__AG_PROXY_BOOT_INFO__?.active);
          stripManagedProxyEnv(process.env, { inPlace: true, forceManaged: bootManaged });
          configureDesktopLaunchEntries({
            cdpMode: 'preserve',
            proxySpec: { enabled: false, proxyUrl: '', chromiumBypass: '', envNoProxy: '' }
          });
        } catch { }
      }
      if (moduleName === 'chinese' && extraOpts?.brandTitle !== undefined) {
        try {
          const utils = require('./utils');
          const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
          for (const w of wins) {
            const wc = getWindowWebContents(w);
            if (wc && !wc.isDestroyed()) {
              wc.send('context-meter:brand-title-changed', savedCfg.modules.chinese.brandTitle);
            }
          }
        } catch { }
      }

      const runtime = buildRuntimeModulesMeta(savedCfg, extraOpts?.asarPath);
      const langChanged = moduleName === 'chinese' && (
        Boolean(savedCfg.modules.chinese.enabled) !== prevChineseEnabled ||
        savedCfg.modules.chinese.language !== prevChineseLang
      );
      const brandOnlyUpdate = moduleName === 'chinese' && extraOpts?.brandTitle !== undefined && !langChanged;
      const restartRequired = moduleName === 'proxy'
        ? Boolean(runtime.proxyNeedsRestart)
        : (brandOnlyUpdate ? false : Boolean(runtime.chineseNeedsRestart));
      const isEnabledNow = savedCfg.modules[moduleName].enabled;
      let messageCode = null;
      const safeProxyUrlForMsg = redactProxyUrl(savedCfg.modules.proxy.proxyUrl) || '';
      const messageParams = moduleName === 'proxy'
        ? {
            url: safeProxyUrlForMsg,
            endpoint: proxyProbe?.endpoint || null,
            httpStatus: proxyProbe?.httpStatus || null
          }
        : {};
      if (moduleName === 'proxy') {
        if (!isEnabledNow) {
          messageCode = restartRequired ? 'proxy_disabled_restart' : 'proxy_disabled_active';
        } else if (proxyProbe?.upstreamSlow) {
          messageCode = restartRequired ? 'proxy_enabled_upstream_slow_restart' : 'proxy_enabled_upstream_slow_active';
        } else if (proxyProbe?.upstreamError) {
          messageCode = restartRequired ? 'proxy_enabled_upstream_unreachable_restart' : 'proxy_enabled_upstream_unreachable_active';
        } else {
          messageCode = restartRequired ? 'proxy_enabled_restart' : 'proxy_synced_active';
        }
      }
      const msg = brandOnlyUpdate
        ? '已保存并热同步品牌标题设置'
        : (!restartRequired
          ? (moduleName === 'proxy' && !isEnabledNow
            ? '已关闭免 TUN 代理并清除插件写入的启动参数与环境变量，已恢复直连'
            : (moduleName === 'proxy' && proxyProbe?.upstreamSlow
              ? '代理端口可连接，但上游节点响应较慢，已保存并同步当前状态'
              : (moduleName === 'proxy' && proxyProbe?.upstreamError
                ? `代理端口可连接，但外网或上游暂时不通${proxyProbe.httpStatus ? ` (HTTP ${proxyProbe.httpStatus})` : ''}，已保存并同步当前状态`
                : '已同步回当前运行状态，无需重启')))
          : (isEnabledNow
            ? (moduleName === 'proxy'
              ? (proxyProbe?.upstreamSlow
                ? '代理端口可连接，但上游节点响应较慢，已保存设置，请完全退出（含托盘图标）后重新打开客户端生效'
                : (proxyProbe?.upstreamError
                  ? `代理端口可连接，但外网或上游暂时不通${proxyProbe.httpStatus ? ` (HTTP ${proxyProbe.httpStatus})` : ''}，已保存设置，请完全退出（含托盘图标）后重新打开客户端生效`
                  : '代理连接测试通过并已保存，请完全退出（含托盘图标）后重新打开客户端生效'))
              : '已更新并保存设置，重启客户端后生效')
            : (moduleName === 'chinese' && savedCfg.modules.chinese.brandTitle !== 'english')
              ? '已保存品牌标题设置，重启客户端后生效'
              : (moduleName === 'proxy'
                ? '已关闭代理并清除插件写入的启动参数与环境变量，重启客户端后恢复直连'
                : '已关闭配置，重启客户端后生效')));
      return {
        ok: true,
        status: 'config_toggled',
        ...(messageCode ? { messageCode, messageParams } : {}),
        ...(proxyProbe?.warningCode ? { warningCode: proxyProbe.warningCode } : {}),
        data: redactResponseCfg(savedCfg),
        disk,
        runtime,
        restartRequired,
        message: msg
      };
    }

    if (!targetEnable && !(moduleName === 'chinese' && extraOpts?.brandTitle && extraOpts.brandTitle !== 'english')) {
      let savedCfg;
      try {
        savedCfg = await updateModulesConfig((latest) => {
          latest.modules[moduleName].enabled = false;
          if (moduleName === 'chinese') {
            latest.modules.chinese.language = 'en';
            if (extraOpts?.brandTitle !== undefined) {
              latest.modules.chinese.brandTitle = normalizeBrandTitle(extraOpts.brandTitle);
            }
            latest.modules.chinese.lastUpdated = new Date().toISOString();
          }
          if (moduleName === 'proxy' && extraOpts) {
            if (typeof extraOpts.proxyUrl === 'string' && extraOpts.proxyUrl.trim()) {
              latest.modules.proxy.proxyUrl = extraOpts.proxyUrl.trim();
            }
            if (typeof extraOpts.bypassList === 'string') {
              latest.modules.proxy.bypassList = extraOpts.bypassList.trim();
            }
            latest.modules.proxy.lastUpdated = new Date().toISOString();
          }
        });
      } catch (updateErr) {
        if (updateErr && updateErr.code === EMODULESCORRUPT_CODE) {
          return buildCorruptResponse(updateErr);
        }
        throw updateErr;
      }
      if (moduleName === 'chinese') {
        invalidateReadOnlyBridgeCache('chinese');
      }
      if (moduleName === 'proxy') {
        try {
          const { stripManagedProxyEnv, configureDesktopLaunchEntries } = require('./launcher-config');
          const bootManaged = Boolean(globalThis.__AG_PROXY_BOOT_INFO__?.active);
          stripManagedProxyEnv(process.env, { inPlace: true, forceManaged: bootManaged });
          configureDesktopLaunchEntries({
            cdpMode: 'preserve',
            proxySpec: { enabled: false, proxyUrl: '', chromiumBypass: '', envNoProxy: '' }
          });
        } catch { }
      }
      if (moduleName === 'chinese' && extraOpts?.brandTitle !== undefined) {
        try {
          const utils = require('./utils');
          const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
          for (const w of wins) {
            const wc = getWindowWebContents(w);
            if (wc && !wc.isDestroyed()) {
              wc.send('context-meter:brand-title-changed', savedCfg.modules.chinese.brandTitle);
            }
          }
        } catch { }
      }
      return {
        ok: true,
        status: 'config_toggled',
        data: savedCfg,
        disk,
        runtime: buildRuntimeModulesMeta(savedCfg, extraOpts?.asarPath),
        restartRequired: false,
        message: '模块未注入，配置保持关闭'
      };
    }

    const installerDir = (typeof extraOpts?._installerDir === 'string' && extraOpts._installerDir.trim())
      ? extraOpts._installerDir.trim()
      : (fs.existsSync(path.join(DEFAULT_SOURCE_ROOT, 'package.json')) ? DEFAULT_SOURCE_ROOT : getLiveRuntimeDir());
    const installBrandSupport = moduleName === 'chinese' && extraOpts.brandTitle && extraOpts.brandTitle !== 'english';
    const hasOptionalInstaller = typeof extraOpts?._execOptionalInstall === 'function'
      || fs.existsSync(path.join(installerDir, 'install.js'))
      || fs.existsSync(path.join(installerDir, 'lib', 'install.js'));
    if ((targetEnable || installBrandSupport) && disk.meterReady && disk.asarPath && ['proxy', 'chinese'].includes(moduleName)
      && hasOptionalInstaller) {
      const patch = { enabled: true };
      let validatedProxyUrl = null;
      let proxyProbe = null;
      if (moduleName === 'proxy') {
        const checkAndProbe = await validateAndProbeProxyForEnable();
        if (!checkAndProbe.ok) {
          return checkAndProbe.response;
        }
        validatedProxyUrl = checkAndProbe.validatedProxyUrl;
        proxyProbe = checkAndProbe.proxyProbe;
        patch.proxyUrl = validatedProxyUrl;
        if (typeof extraOpts.bypassList === 'string') patch.bypassList = extraOpts.bypassList.trim();
      } else {
        const { normalizeBrandTitle, normalizeClientLanguage } = require('./modules-config');
        patch.language = normalizeClientLanguage(extraOpts.language, targetEnable);
        patch.enabled = patch.language === 'zh-CN';
        if (extraOpts.brandTitle !== undefined) patch.brandTitle = normalizeBrandTitle(extraOpts.brandTitle);
      }
      resolveBootChineseSnapshot(disk.asarPath);
      const rt = resolveNodeRuntime();
      const installModRel = fs.existsSync(path.join(installerDir, 'install.js')) ? './install' : './lib/install';
      const argv = [
        ...rt.args, '-e',
        `process.noAsar = true; const args = JSON.parse(process.env.AG_OPTIONAL_MODULE_INSTALL); require(${JSON.stringify(installModRel)}).install(args).catch(e => { console.error(e.message); process.exitCode = 1; });`
      ];
      const installEnv = {
        ...rt.env,
        AG_METER_STATE_DIR: extraOpts?.stateDir || getStateDir(),
        AG_OPTIONAL_MODULE_INSTALL: JSON.stringify({
          path: disk.asarPath,
          modules: { [moduleName]: patch },
          noHotInject: true
        })
      };
      try {
        if (typeof extraOpts?._execOptionalInstall === 'function') {
          await extraOpts._execOptionalInstall({ installerDir, disk, moduleName, patch, argv, env: installEnv });
        } else {
          await new Promise((resolve, reject) => {
            execFile(rt.runtime, argv, {
              cwd: installerDir,
              env: installEnv,
              windowsHide: true,
              timeout: 60000
            }, (error, _stdout, stderr) => {
              if (error) reject(new Error(String(stderr || error.message || '可选模块安装未完成').trim()));
              else resolve();
            });
          });
        }
        const installed = inspectDiskModules(disk.asarPath, { forceRefresh: true });
        const next = loadModulesConfig();
        const ready = moduleName === 'proxy' ? installed.proxyReady : installed.chineseReady;
        if (!ready) throw new Error('磁盘校验未找到可选模块');
        return {
          ok: true, status: 'config_toggled', data: redactResponseCfg(next), disk: installed,
          runtime: buildRuntimeModulesMeta(next, disk.asarPath), restartRequired: true,
          message: '可选模块已安装，重启客户端后生效'
        };
      } catch (error) {
        if (moduleName === 'proxy' && targetEnable && isAsarLockedByRunningHostError(error?.message)) {
          let savedCfg;
          try {
            savedCfg = await updateModulesConfig((latest) => {
              latest.modules.proxy.proxyUrl = validatedProxyUrl;
              if (typeof extraOpts?.bypassList === 'string') {
                latest.modules.proxy.bypassList = extraOpts.bypassList.trim();
              }
              latest.modules.proxy.enabled = true;
              latest.modules.proxy.lastUpdated = new Date().toISOString();
            });
          } catch (updateErr) {
            if (updateErr && updateErr.code === EMODULESCORRUPT_CODE) {
              return buildCorruptResponse(updateErr);
            }
            throw updateErr;
          }
          try {
            const { configureDesktopLaunchEntries, resolveEffectiveProxyLaunchSpec } = require('./launcher-config');
            configureDesktopLaunchEntries({
              cdpMode: 'preserve',
              proxySpec: resolveEffectiveProxyLaunchSpec({ modulesConfig: savedCfg }),
              ...(typeof extraOpts?._runPowerShell === 'function' ? { _runPowerShell: extraOpts._runPowerShell } : {})
            });
          } catch { }
          let stagedPending = null;
          try {
            stagedPending = stagePendingAsarUpdate({
              extractRoot: installerDir,
              targetVersion: PROJECT_VERSION,
              currentVersion: PROJECT_VERSION,
              targetAsarPath: disk.asarPath,
              runtimeInfo: rt,
              allowSameVersion: true,
              options: {
                stateDir: extraOpts?.stateDir || getStateDir(),
                allowSameVersion: true,
                skipDevDirs: true
              }
            });
          } catch { }
          const safeProxyUrlForMsg = redactProxyUrl(savedCfg.modules.proxy.proxyUrl) || '';
          const messageParams = {
            url: safeProxyUrlForMsg,
            endpoint: proxyProbe?.endpoint || null,
            httpStatus: proxyProbe?.httpStatus || null
          };
          const messageCode = proxyProbe?.upstreamSlow
            ? 'proxy_enabled_upstream_slow_restart'
            : (proxyProbe?.upstreamError
              ? 'proxy_enabled_upstream_unreachable_restart'
              : 'proxy_enabled_deferred_asar_restart');
          const msg = proxyProbe?.upstreamSlow
            ? '代理端口可连接，但上游节点响应较慢，已保存设置并暂存退出后自动补丁，重启客户端后生效'
            : (proxyProbe?.upstreamError
              ? `代理端口可连接，但外网或上游暂时不通${proxyProbe.httpStatus ? ` (HTTP ${proxyProbe.httpStatus})` : ''}，已保存设置并暂存退出后自动补丁，重启客户端后生效`
              : '代理连接测试通过并已保存，当前客户端正在运行，已暂存退出后自动补丁，重启客户端后生效');
          return {
            ok: true,
            status: 'config_toggled',
            deferredAsarPatch: true,
            ...(stagedPending?.manifestPath ? { pendingUpdateManifestPath: stagedPending.manifestPath } : {}),
            messageCode,
            messageParams,
            ...(proxyProbe?.warningCode ? { warningCode: proxyProbe.warningCode } : {}),
            data: redactResponseCfg(savedCfg),
            disk,
            runtime: {
              ...buildRuntimeModulesMeta(savedCfg, disk.asarPath),
              proxyNeedsRestart: true,
              proxyDeferredAsarPatch: true
            },
            restartRequired: true,
            message: msg
          };
        }
        return {
          ok: false, status: 'install_failed', data: redactResponseCfg(loadModulesConfig()),
          disk: inspectDiskModules(disk.asarPath, { forceRefresh: true }),
          restartRequired: false, error: error.message
        };
      }
    }

    const modLabel = moduleName === 'chinese' ? '汉化' : (moduleName === 'proxy' ? '免 TUN 代理' : '核心监控');
    const partialReason = moduleName === 'chinese'
      ? (disk.chinese && !disk.chineseReady ? (disk.chineseReason || '汉化资源或门禁不完整') : '')
      : (moduleName === 'proxy'
        ? (disk.proxy && !disk.proxyReady ? (disk.proxyReason || '代理拦截代码不完整') : '')
        : (disk.meter && !disk.meterReady ? (disk.meterReason || '核心监控资源不完整') : ''));
    const subCmd = moduleName === 'proxy' ? 'proxy:enable' : (moduleName === 'chinese' ? 'chinese:enable' : 'install');
    const cmdHint = formatInstallCommandHint(subCmd);
    const detailSuffix = partialReason ? `原因：${partialReason}。` : '';
    return {
      ok: false,
      status: 'install_failed',
      data: cfg,
      disk,
      runtime: buildRuntimeModulesMeta(cfg, extraOpts?.asarPath),
      error: `当前客户端磁盘 ASAR 未注入${modLabel}组件（或组件不完整）。${detailSuffix}请先从系统托盘/菜单完全退出 Antigravity（仅点关闭按钮可能后台驻留锁定 app.asar），然后${cmdHint} 完成注入后再重启。`,
      restartRequired: false
    };
  } catch (e) {
    console.error(`[AntigravityContextMeter] 切换模块 ${moduleName} 异常:`, e);
    return { ok: false, status: 'error', error: e.message };
  }
}

let hostRestartInFlight = false;
let deferredAsarUpdateHelperDispatched = false;

async function handleRestartHost(event, options = {}) {
  const url = isLocalMainFrameSender(event);
  if (!url) throw new Error('仅允许本机主聊天窗口');
  const targetApp = options?.appOverride || app;
  if (!targetApp || typeof targetApp.relaunch !== 'function' || typeof targetApp.quit !== 'function') {
    return { ok: true, supported: false };
  }
  const useGlobalGuard = !options?.appOverride;
  if (useGlobalGuard && hostRestartInFlight) {
    return { ok: true, supported: true, duplicate: true };
  }
  let args;
  let syncedProxySpec = null;
  if (Array.isArray(options?.args)) {
    args = options.args;
  } else {
    const rawArgv = Array.isArray(process.argv) ? process.argv.slice(1) : [];
    const shouldSyncProxyArgs = !options?.appOverride || Boolean(options?.stateDir) || options?.syncProxyLaunch === true;
    if (shouldSyncProxyArgs) {
      try {
        const { resolveEffectiveProxyLaunchSpec } = require('./launcher-config');
        syncedProxySpec = resolveEffectiveProxyLaunchSpec(
          options?.stateDir ? { stateDir: options.stateDir } : {}
        );
      } catch { }
      const cleanedArgs = [];
      for (let i = 0; i < rawArgv.length; i += 1) {
        const tok = String(rawArgv[i] ?? '');
        if (/^--proxy-server=/i.test(tok) || /^--proxy-bypass-list=/i.test(tok)) continue;
        if (/^--proxy-server$/i.test(tok) || /^--proxy-bypass-list$/i.test(tok)) {
          if (i + 1 < rawArgv.length) i += 1;
          continue;
        }
        cleanedArgs.push(tok);
      }
      if (syncedProxySpec && syncedProxySpec.enabled && syncedProxySpec.proxyUrl) {
        cleanedArgs.push(`--proxy-server=${syncedProxySpec.proxyUrl}`);
        if (syncedProxySpec.chromiumBypass) {
          cleanedArgs.push(`--proxy-bypass-list=${syncedProxySpec.chromiumBypass}`);
        }
      }
      args = cleanedArgs;
    } else {
      args = rawArgv;
    }
  }
  const rawDelay = options?.delayMs;
  const hasExplicitDelay = rawDelay !== null && rawDelay !== undefined && typeof rawDelay !== 'boolean' && !(typeof rawDelay === 'string' && !rawDelay.trim()) && Number.isFinite(Number(rawDelay));
  const parsedDelay = hasExplicitDelay ? Number(rawDelay) : 45;
  const delayMs = (options?.appOverride && hasExplicitDelay && parsedDelay <= 0)
    ? 0
    : Math.max(20, Math.min(300, Math.round(parsedDelay)));
  let deferredApplied = null;
  try {
    if (useGlobalGuard) hostRestartInFlight = true;
    try { delete process.env.AG_METER_PROXY_BYPASSED; } catch { }
    try { delete process.env.AG_METER_PROXY_BYPASS_REASON; } catch { }
    if (!options?.appOverride && syncedProxySpec) {
      try {
        const { stripManagedProxyEnv } = require('./launcher-config');
        if (syncedProxySpec.enabled && syncedProxySpec.proxyUrl) {
          for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
            process.env[k] = syncedProxySpec.proxyUrl;
          }
          if (syncedProxySpec.envNoProxy) {
            process.env.NO_PROXY = syncedProxySpec.envNoProxy;
            process.env.no_proxy = syncedProxySpec.envNoProxy;
          }
          process.env.NODE_USE_ENV_PROXY = '1';
          process.env.AG_METER_NO_TUN_LAUNCH = '1';
        } else {
          const bootManaged = Boolean(globalThis.__AG_PROXY_BOOT_INFO__?.active) || String(process.env.AG_METER_NO_TUN_LAUNCH || '').trim() === '1';
          stripManagedProxyEnv(process.env, { inPlace: true, forceManaged: bootManaged });
        }
      } catch { }
    } else {
      try { delete process.env.AG_METER_NO_TUN_LAUNCH; } catch { }
    }
    const shouldCheckPendingAsar = options?.skipPendingAsarApply !== true && (
      options?.pendingAsarUpdateOverride !== undefined ||
      !options?.appOverride ||
      Boolean(options?.stateDir)
    );
    const pendingUpdate = shouldCheckPendingAsar
      ? (options?.pendingAsarUpdateOverride !== undefined
        ? options.pendingAsarUpdateOverride
        : readValidPendingAsarUpdate({
          stateDir: options?.stateDir,
          currentVersion: options?.currentVersion || PROJECT_VERSION
        }))
      : null;
    if (pendingUpdate) {
      const spawnRes = spawnPendingAsarUpdateApplier({
        stateDir: options?.stateDir,
        currentVersion: options?.currentVersion || PROJECT_VERSION,
        pendingUpdate,
        relaunch: true,
        hostPid: options?.hostPid || process.pid,
        hostExecPath: options?.hostExecPath || process.execPath,
        relaunchArgs: args,
        _spawn: options?._spawn
      });
      if (!spawnRes || !spawnRes.ok) {
        if (useGlobalGuard) hostRestartInFlight = false;
        return { ok: false, supported: true, error: spawnRes?.error || '无法启动退出后更新落盘进程' };
      }
      if (useGlobalGuard) deferredAsarUpdateHelperDispatched = true;
      deferredApplied = {
        deferredUpdateApplying: true,
        targetVersion: pendingUpdate.targetVersion || null,
        helperPid: spawnRes.pid || null
      };
    } else {
      targetApp.relaunch({ args });
    }
  } catch (error) {
    if (useGlobalGuard) hostRestartInFlight = false;
    return { ok: false, supported: true, error: error.message };
  }
  const triggerRestart = () => {
    try {
      setAppQuitting(true);
      try {
        const hostUtils = require('./utils');
        if (typeof hostUtils?.setShowQuitConfirmation === 'function') {
          hostUtils.setShowQuitConfirmation(false);
        }
      } catch { }
      try {
        const wins = Array.isArray(options?.windowsOverride)
          ? options.windowsOverride
          : (typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []);
        for (const win of wins) {
          if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) continue;
          try { if (typeof win.setOpacity === 'function') win.setOpacity(0); } catch { }
          try { if (typeof win.hide === 'function') win.hide(); } catch { }
        }
      } catch { }
      targetApp.quit();
    } catch { }
  };
  if (delayMs <= 0) {
    triggerRestart();
  } else {
    setTimeout(triggerRestart, delayMs);
  }
  return deferredApplied ? { ok: true, supported: true, ...deferredApplied } : { ok: true, supported: true };
}

function dispatchDeferredAsarUpdateOnWillQuit(options = {}) {
  const useGlobalGuard = !options?.stateDir && !options?._spawn && options?.pendingAsarUpdateOverride === undefined;
  if (useGlobalGuard && deferredAsarUpdateHelperDispatched) {
    return { ok: true, skipped: true, reason: 'already_dispatched' };
  }
  const pendingUpdate = options?.pendingAsarUpdateOverride !== undefined
    ? options.pendingAsarUpdateOverride
    : readValidPendingAsarUpdate({
      stateDir: options?.stateDir,
      currentVersion: options?.currentVersion || PROJECT_VERSION
    });
  if (!pendingUpdate) {
    return { ok: false, skipped: true, reason: 'no_pending_update' };
  }
  const spawnRes = spawnPendingAsarUpdateApplier({
    stateDir: options?.stateDir,
    currentVersion: options?.currentVersion || PROJECT_VERSION,
    pendingUpdate,
    relaunch: false,
    hostPid: options?.hostPid || process.pid,
    hostExecPath: options?.hostExecPath || process.execPath,
    _spawn: options?._spawn
  });
  if (spawnRes && spawnRes.ok && useGlobalGuard) {
    deferredAsarUpdateHelperDispatched = true;
  }
  return spawnRes;
}

function registerIpcOnce() {
  if (registered || !ipcMain) return;
  registered = true;
  try {
    const electron = require('electron');
    if (electron?.session?.defaultSession) {
      attachSessionCsrfCapture(electron.session.defaultSession);
    }
  } catch { }
  registerMeterIpcHandlers(ipcMain);
}

const STAGED_NATIVE_CTX_MAX_ENTRIES = 64;
const stagedNativeContextMenus = new Map();

function pruneExpiredStagedNativeContextMenus(now = Date.now()) {
  for (const [key, entry] of stagedNativeContextMenus) {
    if (!entry || entry.expiresAt < now) {
      stagedNativeContextMenus.delete(key);
    }
  }
  while (stagedNativeContextMenus.size > STAGED_NATIVE_CTX_MAX_ENTRIES) {
    const oldestKey = stagedNativeContextMenus.keys().next().value;
    stagedNativeContextMenus.delete(oldestKey);
  }
}

function sanitizeNativeContextMenuItems(items, depth = 0) {
  if (!Array.isArray(items) || depth > 2) return [];
  const out = [];
  for (const raw of items.slice(0, 24)) {
    if (!raw || typeof raw !== 'object') continue;
    if (raw.type === 'separator') {
      out.push({ type: 'separator' });
      continue;
    }
    const id = typeof raw.id === 'string' ? raw.id.slice(0, 120) : '';
    const label = typeof raw.label === 'string' ? raw.label.slice(0, 120) : '';
    if (!label) continue;
    if (raw.type === 'submenu' && Array.isArray(raw.submenu)) {
      out.push({
        id,
        label,
        type: 'submenu',
        disabled: raw.disabled === true,
        submenu: sanitizeNativeContextMenuItems(raw.submenu, depth + 1)
      });
    } else {
      out.push({
        id,
        label,
        type: (raw.type === 'radio' || raw.type === 'checkbox') ? raw.type : 'normal',
        checked: raw.checked === true,
        disabled: raw.disabled === true
      });
    }
  }
  return out;
}

function wrapShowContextMenuHandler(origHandler) {
  if (typeof origHandler !== 'function' || origHandler.__agNativeCtxWrapped) return origHandler;
  const wrapped = async function agWrappedShowContextMenu(event, items, ...rest) {
    const senderId = event?.sender?.id;
    const staged = senderId != null ? stagedNativeContextMenus.get(senderId) : null;
    if (staged) stagedNativeContextMenus.delete(senderId);
    const useStaged = Boolean(
      staged
      && staged.expiresAt >= Date.now()
      && Array.isArray(items)
      && items.length > 0
      && Array.isArray(staged.items)
      && staged.items.length > 0
    );
    const mergedItems = useStaged ? [...items, ...staged.items] : items;
    const selectedId = await origHandler.call(this, event, mergedItems, ...rest);
    if (useStaged && typeof selectedId === 'string' && selectedId.startsWith('__ag_cm_')) {
      try {
        event?.sender?.send?.('context-meter:native-context-menu-action', {
          actionId: selectedId,
          sessionId: staged.sessionId,
          sessionTitle: staged.sessionTitle,
          x: staged.x,
          y: staged.y
        });
      } catch { }
      return null;
    }
    return selectedId;
  };
  wrapped.__agNativeCtxWrapped = true;
  wrapped.__agNativeCtxOrig = origHandler;
  return wrapped;
}

function installNativeContextMenuAugmentHook(ipcTarget) {
  if (!ipcTarget || typeof ipcTarget.handle !== 'function') return false;
  let record = nativeCtxHookRegistry.get(ipcTarget);
  if (!record) {
    record = { stageListener: null, rawHandle: null, wrappedHandle: null };
    nativeCtxHookRegistry.set(ipcTarget, record);
  }
  if (typeof ipcTarget.on === 'function' && !ipcTarget.__agStageCtxMenuListenerBound) {
    ipcTarget.__agStageCtxMenuListenerBound = true;
    const stageListener = (event, payload) => {
      try {
        const sender = event?.sender;
        const senderId = sender?.id;
        if (senderId == null) return;
        pruneExpiredStagedNativeContextMenus();
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.items)) {
          stagedNativeContextMenus.delete(senderId);
          return;
        }
        const items = sanitizeNativeContextMenuItems(payload.items);
        if (!items.length) {
          stagedNativeContextMenus.delete(senderId);
          return;
        }
        if (stagedNativeContextMenus.has(senderId)) stagedNativeContextMenus.delete(senderId);
        stagedNativeContextMenus.set(senderId, {
          sessionId: String(payload.sessionId || '').slice(0, 200),
          sessionTitle: String(payload.sessionTitle || '').slice(0, 200),
          x: Number.isFinite(Number(payload.x)) ? Math.round(Number(payload.x)) : 0,
          y: Number.isFinite(Number(payload.y)) ? Math.round(Number(payload.y)) : 0,
          items,
          expiresAt: Date.now() + 2000
        });
        if (sender && typeof sender.once === 'function' && !stagedCtxDestroyHookedSenders.has(sender)) {
          stagedCtxDestroyHookedSenders.add(sender);
          try {
            sender.once('destroyed', () => {
              stagedNativeContextMenus.delete(senderId);
            });
          } catch { }
        }
      } catch { }
    };
    record.stageListener = stageListener;
    ipcTarget.on('context-meter:stage-native-context-menu', stageListener);
  }

  try {
    const handlersMap = ipcTarget._invokeHandlers;
    if (handlersMap && typeof handlersMap.get === 'function' && handlersMap.has('window:show-context-menu')) {
      const existing = handlersMap.get('window:show-context-menu');
      if (typeof existing === 'function' && !existing.__agNativeCtxWrapped) {
        if (typeof ipcTarget.removeHandler === 'function') {
          ipcTarget.removeHandler('window:show-context-menu');
          ipcTarget.handle('window:show-context-menu', wrapShowContextMenuHandler(existing));
        } else {
          handlersMap.set('window:show-context-menu', wrapShowContextMenuHandler(existing));
        }
      }
    }
  } catch { }

  if (!ipcTarget.__agCtxMenuHandleWrapped) {
    const rawHandle = ipcTarget.handle;
    const origHandle = rawHandle.bind(ipcTarget);
    const wrappedHandle = function agPatchedIpcHandle(channel, listener, ...rest) {
      if (channel === 'window:show-context-menu' && typeof listener === 'function') {
        return origHandle(channel, wrapShowContextMenuHandler(listener), ...rest);
      }
      return origHandle(channel, listener, ...rest);
    };
    record.rawHandle = rawHandle;
    record.wrappedHandle = wrappedHandle;
    ipcTarget.__agCtxMenuHandleWrapped = true;
    ipcTarget.handle = wrappedHandle;
  }
  return true;
}

function uninstallNativeContextMenuAugmentHook(ipcTarget) {
  if (!ipcTarget) return false;
  const record = nativeCtxHookRegistry.get(ipcTarget);
  if (record) {
    if (record.stageListener) {
      removeEmitterListener(ipcTarget, 'context-meter:stage-native-context-menu', record.stageListener);
      record.stageListener = null;
    }
    if (record.rawHandle && ipcTarget.handle === record.wrappedHandle) {
      ipcTarget.handle = record.rawHandle;
    }
    nativeCtxHookRegistry.delete(ipcTarget);
  }
  try { delete ipcTarget.__agStageCtxMenuListenerBound; } catch { ipcTarget.__agStageCtxMenuListenerBound = false; }
  try { delete ipcTarget.__agCtxMenuHandleWrapped; } catch { ipcTarget.__agCtxMenuHandleWrapped = false; }
  try {
    const handlersMap = ipcTarget._invokeHandlers;
    if (handlersMap && typeof handlersMap.get === 'function' && handlersMap.has('window:show-context-menu')) {
      const current = handlersMap.get('window:show-context-menu');
      if (current && current.__agNativeCtxWrapped && typeof current.__agNativeCtxOrig === 'function') {
        if (typeof ipcTarget.removeHandler === 'function') {
          ipcTarget.removeHandler('window:show-context-menu');
          ipcTarget.handle('window:show-context-menu', current.__agNativeCtxOrig);
        } else {
          handlersMap.set('window:show-context-menu', current.__agNativeCtxOrig);
        }
      }
    }
  } catch { }
  stagedNativeContextMenus.clear();
  return true;
}

function cleanupHostConfigWatch(entry) {
  if (!entry || typeof entry !== 'object') return false;
  let cleaned = false;
  entry.hostConfigDisposed = true;
  if (entry.hostConfigWatchTimer) {
    clearTimeout(entry.hostConfigWatchTimer);
    entry.hostConfigWatchTimer = null;
    cleaned = true;
  }
  if (entry.hostConfigWatcher) {
    const watcher = entry.hostConfigWatcher;
    entry.hostConfigWatcher = null;
    try { watcher.close?.(); } catch { }
    cleaned = true;
  }
  if (entry.pluginToggleWatchTimer) {
    clearTimeout(entry.pluginToggleWatchTimer);
    entry.pluginToggleWatchTimer = null;
    cleaned = true;
  }
  if (entry.pluginToggleWatcher) {
    const pWatcher = entry.pluginToggleWatcher;
    entry.pluginToggleWatcher = null;
    try { pWatcher.close?.(); } catch { }
    cleaned = true;
  }
  return cleaned;
}

const DEFAULT_PDF_RENDER_TIMEOUT_MS = 15000;
const REPORT_EXPORT_ABORT_CODE = 'ERR_EXPORT_ABORTED';

function createExportAbortError(message = 'Export canceled by user') {
  const err = new Error(message);
  err.code = REPORT_EXPORT_ABORT_CODE;
  return err;
}

function runPromiseWithTimeout(promise, timeoutMs, errorMessage, activeTimers, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(createExportAbortError());
      return;
    }
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeTimers.delete(timer);
      reject(createExportAbortError());
    };
    const cleanup = () => {
      clearTimeout(timer);
      activeTimers.delete(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbort); } catch { }
      }
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(errorMessage));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    activeTimers.add(timer);
    if (signal && typeof signal.addEventListener === 'function') {
      try { signal.addEventListener('abort', onAbort, { once: true }); } catch { }
    }

    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

const MAX_REPORT_ARTIFACT_HTML_BYTES = 6 * 1024 * 1024;
const MAX_REPORT_PNG_CSS_HEIGHT_PX = 24000;
const MAX_REPORT_PNG_PHYSICAL_HEIGHT_PX = 28000;
const MAX_REPORT_PNG_PIXELS = 72_000_000;
const PNG_TILE_CSS_HEIGHT_PX = 1800;
const STALE_REPORT_RENDER_TMP_MAX_AGE_MS = 15 * 60 * 1000;
const STALE_GH_PAGES_STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_GH_PAGES_STAGING_DIRS = 12;
const GH_PAGES_SITE_SENTINEL_CONTENT = 'antigravity-context-viewer usage-report github-pages site\n';
const REPORT_SANDBOX_PARTITION = 'in-memory-report-sandbox';
const MAX_EXPORT_RECEIPTS = 10;
const EXPORT_RECEIPT_TTL_MS = 10 * 60 * 1000;
const MAX_EXPORT_JOB_HISTORY = 20;

let activeReportRenderJobs = 0;
let creatingReportSandboxWindowCount = 0;
const reportSandboxWindows = new WeakSet();
const inFlightReportBuildJobs = new Map();
const recentBuiltInteractiveHtmlCache = new Map();
const RECENT_BUILT_HTML_CACHE_MAX = 2;
const RECENT_BUILT_HTML_CACHE_TTL_MS = 90 * 1000;
const activeReportRenderJobDirs = new Set();
let sandboxedArtifactWindowQueue = Promise.resolve();
let activeUsageReportExportJob = null;
const usageReportExportJobHistory = new Map();
const recentUsageReportExportReceipts = new Map();
let lastUsageReportExportDir = '';

// --- Pure-Node Lossless Vertical PNG Stitcher (Electron nativeImage fast-path + zlib fallback) ---
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let pngCrc32Table = null;

function getPngCrc32Table() {
  if (pngCrc32Table) return pngCrc32Table;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  pngCrc32Table = table;
  return table;
}

function pngCrc32(buf) {
  const table = getPngCrc32Table();
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);
  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(pngCrc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToUnfilteredRows(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG buffer');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > buf.length) break;
    if (chunkType === 'IHDR' && chunkLen >= 13) {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      interlace = buf[dataStart + 12];
    } else if (chunkType === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (chunkType === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format for stitching (${width}x${height}, depth=${bitDepth}, color=${colorType}, interlace=${interlace})`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const rowBytes = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const expectedLen = height * (rowBytes + 1);
  if (inflated.length < expectedLen) {
    throw new Error(`Truncated PNG IDAT stream (${inflated.length} < ${expectedLen})`);
  }
  const raw = Buffer.allocUnsafe(height * rowBytes);
  let inPos = 0;
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[inPos];
    inPos += 1;
    const rowOff = y * rowBytes;
    const prevOff = (y - 1) * rowBytes;
    for (let x = 0; x < rowBytes; x += 1) {
      const filt = inflated[inPos + x];
      const left = x >= bpp ? raw[rowOff + x - bpp] : 0;
      const up = y > 0 ? raw[prevOff + x] : 0;
      const upLeft = (y > 0 && x >= bpp) ? raw[prevOff + x - bpp] : 0;
      let val = filt;
      if (filterType === 1) val = (filt + left) & 0xff;
      else if (filterType === 2) val = (filt + up) & 0xff;
      else if (filterType === 3) val = (filt + ((left + up) >>> 1)) & 0xff;
      else if (filterType === 4) val = (filt + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filterType !== 0) {
        throw new Error(`Unsupported PNG scanline filter: ${filterType}`);
      }
      raw[rowOff + x] = val;
    }
    inPos += rowBytes;
  }
  return { width, height, colorType, bpp, raw };
}

function stitchPngBuffersVertically(pngBuffers, options = {}) {
  const list = Array.isArray(pngBuffers) ? pngBuffers.filter((b) => Buffer.isBuffer(b) && b.length > 0) : [];
  if (list.length === 0) {
    throw new Error('No PNG buffers provided for stitching');
  }
  if (list.length === 1) {
    return list[0];
  }
  if (options.forcePureNode !== true) {
    let nativeImageImpl = options.nativeImage || null;
    if (!nativeImageImpl) {
      try { nativeImageImpl = require('electron').nativeImage || null; } catch { nativeImageImpl = null; }
    }
    if (
      nativeImageImpl
      && typeof nativeImageImpl.createFromBuffer === 'function'
      && typeof nativeImageImpl.createFromBitmap === 'function'
    ) {
      try {
        const bitmaps = [];
        let targetWidth = 0;
        let totalHeight = 0;
        let ok = true;
        for (const buf of list) {
          const img = nativeImageImpl.createFromBuffer(buf, { scaleFactor: 1 });
          if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
            ok = false;
            break;
          }
          const sz = typeof img.getSize === 'function' ? img.getSize() : null;
          if (!sz || sz.width <= 0 || sz.height <= 0) {
            ok = false;
            break;
          }
          if (!targetWidth) targetWidth = sz.width;
          if (sz.width !== targetWidth) {
            ok = false;
            break;
          }
          const bmp = img.toBitmap();
          if (!Buffer.isBuffer(bmp) || bmp.length !== sz.width * sz.height * 4) {
            ok = false;
            break;
          }
          bitmaps.push(bmp);
          totalHeight += sz.height;
        }
        if (ok && targetWidth > 0 && totalHeight > 0) {
          const joined = Buffer.concat(bitmaps);
          const outImg = nativeImageImpl.createFromBitmap(joined, { width: targetWidth, height: totalHeight });
          const outPng = outImg && typeof outImg.toPNG === 'function' ? outImg.toPNG() : null;
          if (Buffer.isBuffer(outPng) && outPng.length > 33) {
            return outPng;
          }
        }
      } catch { }
    }
  }

  const decoded = list.map((b) => decodePngToUnfilteredRows(b));
  const width = decoded[0].width;
  const targetColorType = decoded.some((d) => d.colorType === 6) ? 6 : 2;
  const targetBpp = targetColorType === 6 ? 4 : 3;
  const targetRowBytes = width * targetBpp;
  let totalHeight = 0;
  for (const d of decoded) {
    if (d.width !== width) {
      throw new Error(`PNG tile width mismatch (${d.width} vs ${width})`);
    }
    totalHeight += d.height;
  }
  const scanlines = Buffer.allocUnsafe(totalHeight * (targetRowBytes + 1));
  let outPos = 0;
  for (const d of decoded) {
    if (d.colorType === targetColorType) {
      for (let y = 0; y < d.height; y += 1) {
        scanlines[outPos] = 0;
        d.raw.copy(scanlines, outPos + 1, y * targetRowBytes, (y + 1) * targetRowBytes);
        outPos += targetRowBytes + 1;
      }
    } else {
      // Upgrade RGB (3 bpp) to RGBA (4 bpp)
      const srcRowBytes = width * 3;
      for (let y = 0; y < d.height; y += 1) {
        scanlines[outPos] = 0;
        let dst = outPos + 1;
        let src = y * srcRowBytes;
        for (let x = 0; x < width; x += 1) {
          scanlines[dst] = d.raw[src];
          scanlines[dst + 1] = d.raw[src + 1];
          scanlines[dst + 2] = d.raw[src + 2];
          scanlines[dst + 3] = 255;
          dst += 4;
          src += 3;
        }
        outPos += targetRowBytes + 1;
      }
    }
  }
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(totalHeight, 4);
  ihdr[8] = 8;
  ihdr[9] = targetColorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const compressed = zlib.deflateSync(scanlines, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0))
  ]);
}

// --- Pure-Node Zero-Dependency /DCTDecode Multi-Page Exact-MediaBox PDF 1.4 Writer ---
function parseJpegDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Invalid JPEG buffer (missing SOI)');
  }
  let pos = 2;
  while (pos + 4 <= buf.length) {
    while (pos < buf.length && buf[pos] === 0xff) pos += 1;
    if (pos >= buf.length) break;
    const marker = buf[pos];
    pos += 1;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) break;
      continue;
    }
    if (pos + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > buf.length) break;
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 8) {
      const height = buf.readUInt16BE(pos + 3);
      const width = buf.readUInt16BE(pos + 5);
      const components = buf[pos + 7];
      if (width > 0 && height > 0) {
        return { width, height, components };
      }
    }
    pos += segLen;
  }
  throw new Error('Failed to parse JPEG SOF dimensions');
}

function buildPdfFromJpegPages(pages) {
  const list = Array.isArray(pages) ? pages.filter((p) => p && Buffer.isBuffer(p.jpegBuffer) && p.jpegBuffer.length > 0) : [];
  if (list.length === 0) {
    throw new Error('No JPEG pages provided for PDF assembly');
  }
  const chunks = [];
  let byteOffset = 0;
  const pushBuf = (b) => {
    chunks.push(b);
    byteOffset += b.length;
  };
  const pushStr = (s) => pushBuf(Buffer.from(s, 'latin1'));

  // Header + binary comment
  pushBuf(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const totalObjects = 2 + list.length * 3;
  const offsets = new Array(totalObjects + 1).fill(0);
  const pageObjNums = list.map((_, idx) => 5 + idx * 3);

  // 1 0 obj: Catalog
  offsets[1] = byteOffset;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // 2 0 obj: Pages
  offsets[2] = byteOffset;
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${list.length} >>\nendobj\n`);

  for (let i = 0; i < list.length; i += 1) {
    const page = list[i];
    const dims = parseJpegDimensions(page.jpegBuffer);
    const cssW = Math.max(100, Number(page.cssWidth) || dims.width);
    const cssH = Math.max(100, Number(page.cssHeight) || dims.height);
    const ptW = Number((cssW * 0.75).toFixed(2));
    const ptH = Number((cssH * 0.75).toFixed(2));
    const colorSpace = dims.components === 1 ? '/DeviceGray' : '/DeviceRGB';
    const imgObjNum = 3 + i * 3;
    const contentObjNum = 4 + i * 3;
    const pageObjNum = 5 + i * 3;

    offsets[imgObjNum] = byteOffset;
    pushStr(
      `${imgObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${dims.width} /Height ${dims.height} /ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBuffer.length} >>\nstream\n`
    );
    pushBuf(page.jpegBuffer);
    pushStr('\nendstream\nendobj\n');

    const contentStream = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBuf = Buffer.from(contentStream, 'ascii');
    offsets[contentObjNum] = byteOffset;
    pushStr(`${contentObjNum} 0 obj\n<< /Length ${contentBuf.length} >>\nstream\n`);
    pushBuf(contentBuf);
    pushStr('endstream\nendobj\n');

    offsets[pageObjNum] = byteOffset;
    pushStr(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /CropBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 ${imgObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );
  }

  const xrefOffset = byteOffset;
  pushStr(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let objNum = 1; objNum <= totalObjects; objNum += 1) {
    pushStr(`${String(offsets[objNum]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

async function ensurePrivateReportRenderTempRootAsync(stateDirOverride = null) {
  const fsp = fs.promises;
  const baseDir = stateDirOverride || getStateDir();
  const root = path.join(baseDir, 'report-render-tmp');
  await fsp.mkdir(baseDir, { recursive: true, mode: 0o700 });
  let existingStat = null;
  try {
    existingStat = await fsp.lstat(root);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (existingStat) {
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
      const err = new Error('Refusing to use symlinked report render temp directory');
      err.code = 'ELOOP';
      throw err;
    }
  } else {
    try {
      await fsp.mkdir(root, { recursive: false, mode: 0o700 });
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const recheck = await fsp.lstat(root);
      if (recheck.isSymbolicLink() || !recheck.isDirectory()) {
        const e = new Error('Refusing to use symlinked report render temp directory');
        e.code = 'ELOOP';
        throw e;
      }
    }
  }
  return root;
}

async function ensurePrivateGhPagesStagingRootAsync(stateDirOverride = null) {
  const fsp = fs.promises;
  const baseDir = stateDirOverride || getStateDir();
  const root = path.join(baseDir, 'gh-pages-staging');
  await fsp.mkdir(baseDir, { recursive: true, mode: 0o700 });
  let existingStat = null;
  try {
    existingStat = await fsp.lstat(root);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  if (existingStat) {
    if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
      const err = new Error('Refusing to use symlinked GitHub Pages staging directory');
      err.code = 'ELOOP';
      throw err;
    }
  } else {
    try {
      await fsp.mkdir(root, { recursive: false, mode: 0o700 });
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const recheck = await fsp.lstat(root);
      if (recheck.isSymbolicLink() || !recheck.isDirectory()) {
        const e = new Error('Refusing to use symlinked GitHub Pages staging directory');
        e.code = 'ELOOP';
        throw e;
      }
    }
  }
  return root;
}

function cleanupStaleGhPagesStagingDirs(stateDirOverride = null, options = {}) {
  const maxAgeMs = Number.isFinite(Number(options.maxAgeMs)) && Number(options.maxAgeMs) >= 0
    ? Number(options.maxAgeMs)
    : STALE_GH_PAGES_STAGING_MAX_AGE_MS;
  const maxRetained = Number.isFinite(Number(options.maxRetained)) && Number(options.maxRetained) >= 0
    ? Math.floor(Number(options.maxRetained))
    : MAX_GH_PAGES_STAGING_DIRS;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const root = path.join(stateDirOverride || getStateDir(), 'gh-pages-staging');
  const removed = [];
  if (!fs.existsSync(root)) return { removed };
  try {
    const rootSt = fs.lstatSync(root);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return { removed };
    const survivors = [];
    for (const name of fs.readdirSync(root)) {
      if (!/^acv-report-[a-z0-9_-]+$/i.test(name)) continue;
      const abs = path.join(root, name);
      try {
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink()) continue;
        const mtimeMs = Number(st.mtimeMs || 0);
        if (maxAgeMs === 0 || (nowMs - mtimeMs) >= maxAgeMs) {
          fs.rmSync(abs, { recursive: true, force: true });
          removed.push(abs);
        } else {
          survivors.push({ abs, name, mtimeMs });
        }
      } catch { }
    }
    if (survivors.length > maxRetained) {
      survivors.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
      for (const extra of survivors.slice(maxRetained)) {
        try {
          fs.rmSync(extra.abs, { recursive: true, force: true });
          removed.push(extra.abs);
        } catch { }
      }
    }
  } catch { }
  return { removed };
}

async function stageGithubPagesHtmlBundleAsync({ html, period = '30d', stateDir = null } = {}) {
  const fsp = fs.promises;
  const htmlStr = String(html || '');
  if (!htmlStr.trim()) {
    const err = new Error('Rendered HTML report is empty');
    err.code = 'ERR_EMPTY_REPORT_HTML';
    throw err;
  }
  const htmlBuf = Buffer.from(htmlStr, 'utf8');
  if (htmlBuf.length > MAX_REPORT_ARTIFACT_HTML_BYTES) {
    const err = new Error(`Rendered HTML (${htmlBuf.length} bytes) exceeds ${MAX_REPORT_ARTIFACT_HTML_BYTES}-byte limit`);
    err.code = 'ERR_HTML_TOO_LARGE';
    throw err;
  }
  try {
    cleanupStaleGhPagesStagingDirs(stateDir, { maxRetained: Math.max(0, MAX_GH_PAGES_STAGING_DIRS - 1) });
  } catch { }
  const root = await ensurePrivateGhPagesStagingRootAsync(stateDir);
  const safePeriod = String(period || '30d').replace(/[^a-z0-9_-]/gi, '').slice(0, 16) || '30d';
  const shortId = crypto.randomBytes(4).toString('hex');
  const stagedDir = path.join(root, `acv-report-${safePeriod}-${shortId}`);
  await fsp.mkdir(stagedDir, { recursive: false, mode: 0o700 });
  const stagedHtmlPath = path.join(stagedDir, 'index.html');
  const nojekyllPath = path.join(stagedDir, '.nojekyll');
  const sentinelPath = path.join(stagedDir, '.acv-usage-report-site');
  await fsp.writeFile(stagedHtmlPath, htmlBuf, { mode: 0o600, flag: 'wx' });
  await fsp.writeFile(nojekyllPath, '', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  await fsp.writeFile(sentinelPath, GH_PAGES_SITE_SENTINEL_CONTENT, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  const stagedHtmlSha256 = crypto.createHash('sha256').update(htmlBuf).digest('hex');
  return {
    stagedDir,
    stagedHtmlPath,
    nojekyllPath,
    sentinelPath,
    stagedHtmlBytes: htmlBuf.length,
    stagedHtmlSha256
  };
}

function cleanupStaleReportRenderTempDirs(stateDirOverride = null, options = {}) {
  const maxAgeMs = Number.isFinite(Number(options.maxAgeMs)) && Number(options.maxAgeMs) >= 0
    ? Number(options.maxAgeMs)
    : STALE_REPORT_RENDER_TMP_MAX_AGE_MS;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const root = path.join(stateDirOverride || getStateDir(), 'report-render-tmp');
  const removed = [];
  if (!fs.existsSync(root)) return { removed };
  try {
    const rootSt = fs.lstatSync(root);
    if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) return { removed };
    for (const name of fs.readdirSync(root)) {
      if (!/^job-[0-9a-f-]+$/i.test(name)) continue;
      const abs = path.join(root, name);
      if (activeReportRenderJobDirs.has(abs)) continue;
      try {
        const st = fs.lstatSync(abs);
        if (st.isSymbolicLink()) continue;
        if (maxAgeMs === 0 || (nowMs - Number(st.mtimeMs || 0)) >= maxAgeMs) {
          fs.rmSync(abs, { recursive: true, force: true });
          removed.push(abs);
        }
      } catch { }
    }
  } catch { }
  return { removed };
}

function normalizeFileUrlForExactCompare(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'file:' || u.search || u.hash) return '';
    return decodeURIComponent(u.pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\\/g, '/').toLowerCase();
  } catch {
    return '';
  }
}

function enqueueSandboxedArtifactWindowTask(taskFn) {
  const prev = sandboxedArtifactWindowQueue;
  let release = null;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  sandboxedArtifactWindowQueue = prev.then(() => gate, () => gate);
  return prev.then(
    () => Promise.resolve().then(taskFn),
    () => Promise.resolve().then(taskFn)
  ).finally(() => {
    release?.();
  });
}

async function withSandboxedHtmlArtifactWindow({
  html,
  widthPx = 960,
  heightPx = 1200,
  backgroundColor = '#ffffff',
  offscreen = false,
  BrowserWindowCtor,
  timeoutMs = DEFAULT_PDF_RENDER_TIMEOUT_MS,
  loadTimeoutMs,
  settleDelayMs,
  stateDir = null,
  signal = null
} = {}, fn) {
  const htmlStr = String(html || '');
  if (Buffer.byteLength(htmlStr, 'utf8') > MAX_REPORT_ARTIFACT_HTML_BYTES) {
    const err = new Error(`Artifact HTML exceeds ${MAX_REPORT_ARTIFACT_HTML_BYTES} bytes limit`);
    err.code = 'ERR_HTML_TOO_LARGE';
    throw err;
  }
  if (signal && signal.aborted) {
    throw createExportAbortError();
  }
  let WindowCtor = BrowserWindowCtor;
  if (typeof WindowCtor !== 'function') {
    try { WindowCtor = require('electron').BrowserWindow; } catch { WindowCtor = null; }
  }
  if (typeof WindowCtor !== 'function') {
    throw new Error('BrowserWindow unavailable');
  }
  const baseTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.floor(Number(timeoutMs))
    : DEFAULT_PDF_RENDER_TIMEOUT_MS;
  const resolvedLoadTimeoutMs = Number.isFinite(Number(loadTimeoutMs)) && Number(loadTimeoutMs) > 0
    ? Math.floor(Number(loadTimeoutMs))
    : baseTimeoutMs;
  const resolvedSettleDelayMs = Number.isFinite(Number(settleDelayMs)) && Number(settleDelayMs) >= 0
    ? Math.floor(Number(settleDelayMs))
    : Math.min(220, Math.max(0, Math.floor(baseTimeoutMs / 4)));

  // Serialize all offscreen sandbox renders so the single non-persistent partition never has cross-job webRequest races or Session leaks
  return await enqueueSandboxedArtifactWindowTask(async () => {
    if (signal && signal.aborted) {
      throw createExportAbortError();
    }
    const fsp = fs.promises;
    const tmpRoot = await ensurePrivateReportRenderTempRootAsync(stateDir);
    const jobDir = path.join(tmpRoot, `job-${crypto.randomUUID()}`);
    await fsp.mkdir(jobDir, { recursive: false, mode: 0o700 });
    activeReportRenderJobDirs.add(jobDir);
    const tmpHtml = path.join(jobDir, 'report.html');
    const expectedFilePathNorm = path.resolve(tmpHtml).replace(/\\/g, '/').toLowerCase();
    const SAFE_INLINE_RASTER_DATA_RE = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/;
    const isAllowedTargetUrl = (rawUrl) => {
      const norm = normalizeFileUrlForExactCompare(rawUrl);
      return Boolean(norm && norm === expectedFilePathNorm);
    };
    const isAllowedSubresourceUrl = (details) => {
      const rawUrl = String(details?.url || '');
      if (isAllowedTargetUrl(rawUrl)) return true;
      const resType = String(details?.resourceType || '').toLowerCase();
      if ((!resType || resType === 'image') && SAFE_INLINE_RASTER_DATA_RE.test(rawUrl)) {
        return true;
      }
      return false;
    };
    const activeTimers = new Set();
    let artifactWin = null;
    let boundWebRequest = null;
    let boundSession = null;
    let failFastReject = null;
    const failFastPromise = new Promise((_, reject) => {
      failFastReject = reject;
    });
    // Prevent unhandled rejection when fail-fast triggers after normal completion
    failFastPromise.catch(() => { });
    const onAbortSignal = () => {
      try {
        if (artifactWin && !(typeof artifactWin.isDestroyed === 'function' && artifactWin.isDestroyed())) {
          try {
            if (offscreen === true && artifactWin.webContents && typeof artifactWin.webContents.stopPainting === 'function') {
              artifactWin.webContents.stopPainting();
            }
          } catch { }
          artifactWin.destroy?.();
        }
      } catch { }
      failFastReject?.(createExportAbortError());
    };
    if (signal && typeof signal.addEventListener === 'function') {
      try { signal.addEventListener('abort', onAbortSignal, { once: true }); } catch { }
    }
    try {
      const fh = await fsp.open(tmpHtml, 'wx', 0o600);
      try {
        await fh.writeFile(htmlStr, 'utf8');
      } finally {
        await fh.close();
      }

      const useOffscreen = offscreen === true;
      creatingReportSandboxWindowCount += 1;
      try {
        artifactWin = new WindowCtor({
          show: false,
          paintWhenInitiallyHidden: true,
          width: Math.max(320, Math.min(2000, Math.round(Number(widthPx) || 960))),
          height: Math.max(320, Math.min(2000, Math.round(Number(heightPx) || 1200))),
          backgroundColor: String(backgroundColor || '#ffffff'),
          webPreferences: {
            ...(useOffscreen ? { offscreen: true } : {}),
            backgroundThrottling: false,
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            javascript: false,
            partition: REPORT_SANDBOX_PARTITION
          }
        });
        if (artifactWin && typeof artifactWin === 'object') {
          reportSandboxWindows.add(artifactWin);
        }
      } finally {
        creatingReportSandboxWindowCount = Math.max(0, creatingReportSandboxWindowCount - 1);
      }

      const wc = artifactWin.webContents;
      if (wc) {
        if (useOffscreen) {
          try { if (typeof wc.setFrameRate === 'function') wc.setFrameRate(60); } catch { }
          try { if (typeof wc.startPainting === 'function') wc.startPainting(); } catch { }
        }
        if (typeof wc.setWindowOpenHandler === 'function') {
          try { wc.setWindowOpenHandler(() => ({ action: 'deny' })); } catch { }
        }
        if (typeof wc.on === 'function') {
          try {
            wc.on('will-navigate', (ev, navUrl) => {
              if (!isAllowedTargetUrl(navUrl)) {
                try { ev.preventDefault(); } catch { }
              }
            });
            wc.on('render-process-gone', (_ev, details) => {
              const reason = details?.reason || 'crashed';
              failFastReject?.(new Error(`Offscreen render process exited unexpectedly (${reason})`));
            });
            wc.on('did-fail-load', (_ev, errorCode, errorDescription, validatedURL, isMainFrame) => {
              if (isMainFrame !== false && Number(errorCode) !== -3) {
                failFastReject?.(new Error(`Offscreen load failed (${errorCode}: ${errorDescription || validatedURL || 'unknown'})`));
              }
            });
          } catch { }
        }
        if (typeof artifactWin.on === 'function') {
          try {
            artifactWin.on('closed', () => {
              failFastReject?.(new Error('Offscreen render window closed unexpectedly'));
            });
          } catch { }
        }
        if (wc.session) {
          boundSession = wc.session;
          if (wc.session.webRequest && typeof wc.session.webRequest.onBeforeRequest === 'function') {
            try {
              boundWebRequest = wc.session.webRequest;
              wc.session.webRequest.onBeforeRequest((details, callback) => {
                const allow = isAllowedSubresourceUrl(details);
                callback({ cancel: !allow });
              });
            } catch { }
          }
        }
      }

      await runPromiseWithTimeout(
        Promise.race([Promise.resolve(artifactWin.loadFile(tmpHtml)), failFastPromise]),
        resolvedLoadTimeoutMs,
        `PDF render loadFile timeout after ${resolvedLoadTimeoutMs}ms`,
        activeTimers,
        signal
      );
      if (useOffscreen && wc && typeof wc.invalidate === 'function') {
        try { wc.invalidate(); } catch { }
      }
      if (resolvedSettleDelayMs > 0) {
        await runPromiseWithTimeout(
          Promise.race([
            new Promise((resolve) => {
              const settleTimer = setTimeout(() => {
                activeTimers.delete(settleTimer);
                resolve();
              }, resolvedSettleDelayMs);
              if (typeof settleTimer.unref === 'function') settleTimer.unref();
              activeTimers.add(settleTimer);
            }),
            failFastPromise
          ]),
          resolvedSettleDelayMs + 1000,
          'Offscreen render settle aborted',
          activeTimers,
          signal
        );
      }
      return await Promise.race([
        Promise.resolve(fn(artifactWin, {
          activeTimers,
          tmpHtml,
          targetFileUrl: pathToFileURL(tmpHtml).href,
          baseTimeoutMs,
          signal,
          failFastPromise
        })),
        failFastPromise
      ]);
    } finally {
      if (signal && typeof signal.removeEventListener === 'function') {
        try { signal.removeEventListener('abort', onAbortSignal); } catch { }
      }
      for (const timer of activeTimers) {
        clearTimeout(timer);
      }
      activeTimers.clear();
      if (boundWebRequest && typeof boundWebRequest.onBeforeRequest === 'function') {
        try { boundWebRequest.onBeforeRequest(null); } catch { }
      }
      try {
        if (artifactWin && !(typeof artifactWin.isDestroyed === 'function' && artifactWin.isDestroyed())) {
          try {
            if (offscreen === true && artifactWin.webContents && typeof artifactWin.webContents.stopPainting === 'function') {
              artifactWin.webContents.stopPainting();
            }
          } catch { }
          artifactWin.destroy?.();
        }
      } catch { }
      if (boundSession) {
        try {
          if (typeof boundSession.clearCache === 'function') {
            await Promise.race([
              Promise.resolve(boundSession.clearCache()).catch(() => { }),
              new Promise((r) => setTimeout(r, 400))
            ]);
          }
          if (typeof boundSession.clearStorageData === 'function') {
            await Promise.race([
              Promise.resolve(boundSession.clearStorageData()).catch(() => { }),
              new Promise((r) => setTimeout(r, 400))
            ]);
          }
        } catch { }
      }
      try {
        await fsp.rm(jobDir, { recursive: true, force: true });
      } catch {
        try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch { }
      }
      activeReportRenderJobDirs.delete(jobDir);
    }
  });
}

async function renderPdfBufferWithTimeout({
  html,
  BrowserWindowCtor,
  timeoutMs = DEFAULT_PDF_RENDER_TIMEOUT_MS,
  loadTimeoutMs,
  printTimeoutMs,
  settleDelayMs,
  backgroundColor = '#ffffff',
  stateDir = null,
  signal = null
} = {}) {
  const baseTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.floor(Number(timeoutMs))
    : DEFAULT_PDF_RENDER_TIMEOUT_MS;
  const resolvedPrintTimeoutMs = Number.isFinite(Number(printTimeoutMs)) && Number(printTimeoutMs) > 0
    ? Math.floor(Number(printTimeoutMs))
    : baseTimeoutMs;

  return await withSandboxedHtmlArtifactWindow(
    {
      html,
      widthPx: 960,
      heightPx: 1200,
      backgroundColor,
      BrowserWindowCtor,
      timeoutMs: baseTimeoutMs,
      loadTimeoutMs,
      settleDelayMs,
      stateDir,
      signal
    },
    async (pdfWin, { activeTimers }) => {
      if (typeof pdfWin.isDestroyed === 'function' && pdfWin.isDestroyed()) {
        throw new Error('PDF render window destroyed before printToPDF');
      }
      return await runPromiseWithTimeout(
        pdfWin.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          pageSize: 'A4',
          margins: { top: 0, bottom: 0, left: 0, right: 0 }
        }),
        resolvedPrintTimeoutMs,
        `PDF render printToPDF timeout after ${resolvedPrintTimeoutMs}ms`,
        activeTimers,
        signal
      );
    }
  );
}

function chooseQuantizedPngDpr(safeWidth, cssHeight, preferFullRetina = false) {
  if (preferFullRetina) return 2;
  const maxByHeight = MAX_REPORT_PNG_PHYSICAL_HEIGHT_PX / Math.max(1, cssHeight);
  const maxByPixels = Math.sqrt(MAX_REPORT_PNG_PIXELS / Math.max(1, safeWidth * cssHeight));
  const rawMax = Math.min(2, maxByHeight, maxByPixels);
  for (const tier of [2, 1.5, 1.25, 1]) {
    if (tier <= rawMax + 1e-6) return tier;
  }
  return 1;
}

async function renderReportImagePdfWithTimeout({
  html,
  widthPx = 1120,
  heightPx = 900,
  backgroundColor = '#0B0E14',
  BrowserWindowCtor,
  timeoutMs = 60000,
  loadTimeoutMs = 20000,
  captureTimeoutMs = 20000,
  settleDelayMs = 220,
  jpegQuality = 93,
  stateDir = null,
  signal = null,
  onProgress = null
} = {}) {
  const baseTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.floor(Number(timeoutMs))
    : 60000;
  const resolvedCaptureTimeoutMs = Number.isFinite(Number(captureTimeoutMs)) && Number(captureTimeoutMs) > 0
    ? Math.floor(Number(captureTimeoutMs))
    : 20000;
  const safeWidth = Math.max(360, Math.min(2000, Math.round(Number(widthPx) || 1120)));
  const fixedViewportH = Math.max(400, Math.min(1800, Math.round(Number(heightPx) || 900)));
  const quality = Math.max(70, Math.min(98, Math.round(Number(jpegQuality) || 93)));

  return await withSandboxedHtmlArtifactWindow(
    {
      html,
      widthPx: safeWidth,
      heightPx: fixedViewportH,
      backgroundColor,
      offscreen: true,
      BrowserWindowCtor,
      timeoutMs: baseTimeoutMs,
      loadTimeoutMs,
      settleDelayMs,
      stateDir,
      signal
    },
    async (win, { activeTimers }) => {
      if (typeof win.isDestroyed === 'function' && win.isDestroyed()) {
        throw new Error('PDF render window destroyed before capture');
      }
      const emitProgress = (payload) => {
        if (typeof onProgress === 'function') {
          try { onProgress(payload); } catch { }
        }
      };
      emitProgress({ stage: 'rendering', percent: 44 });
      const wc = win.webContents;
      const dbg = wc && wc.debugger;
      if (!dbg || typeof dbg.attach !== 'function' || typeof dbg.sendCommand !== 'function') {
        if (wc && typeof wc.printToPDF === 'function') {
          return await runPromiseWithTimeout(
            wc.printToPDF({
              printBackground: true,
              preferCSSPageSize: true,
              pageSize: 'A4',
              margins: { top: 0, bottom: 0, left: 0, right: 0 }
            }),
            resolvedCaptureTimeoutMs,
            `PDF render printToPDF timeout after ${resolvedCaptureTimeoutMs}ms`,
            activeTimers,
            signal
          );
        }
        throw new Error('WebContents debugger unavailable for PDF capture');
      }
      let attached = false;
      let detachReject = null;
      const detachPromise = new Promise((_, reject) => {
        detachReject = reject;
      });
      detachPromise.catch(() => { });
      const onDetach = (_ev, reason) => {
        detachReject?.(new Error(`PDF capture debugger detached (${reason || 'unknown'})`));
      };
      const sendCdp = (method, params, label) => runPromiseWithTimeout(
        Promise.race([Promise.resolve(dbg.sendCommand(method, params)), detachPromise]),
        resolvedCaptureTimeoutMs,
        `PDF render ${label || method} timeout after ${resolvedCaptureTimeoutMs}ms`,
        activeTimers,
        signal
      );
      try {
        dbg.attach('1.3');
        attached = true;
        if (typeof dbg.on === 'function') {
          try { dbg.on('detach', onDetach); } catch { }
        }
        await sendCdp('Emulation.setDeviceMetricsOverride', {
          width: safeWidth,
          height: fixedViewportH,
          deviceScaleFactor: 2,
          mobile: false
        }, 'viewport override');

        const boxes = [];
        try {
          await sendCdp('DOM.enable', {}, 'DOM.enable');
          const docRes = await sendCdp('DOM.getDocument', { depth: 0 }, 'DOM.getDocument');
          const rootNodeId = docRes?.root?.nodeId;
          if (rootNodeId) {
            const qRes = await sendCdp('DOM.querySelectorAll', {
              nodeId: rootNodeId,
              selector: '[data-pdf-page="true"]'
            }, 'DOM.querySelectorAll');
            const nodeIds = Array.isArray(qRes?.nodeIds) ? qRes.nodeIds : [];
            for (const nid of nodeIds) {
              if (signal && signal.aborted) throw createExportAbortError();
              try {
                const bm = await sendCdp('DOM.getBoxModel', { nodeId: nid }, 'DOM.getBoxModel');
                const border = Array.isArray(bm?.model?.border) ? bm.model.border : null;
                if (!border || border.length < 8) continue;
                const xs = [border[0], border[2], border[4], border[6]];
                const ys = [border[1], border[3], border[5], border[7]];
                const minX = Math.max(0, Math.floor(Math.min(...xs)));
                const minY = Math.max(0, Math.floor(Math.min(...ys)));
                const maxX = Math.ceil(Math.max(...xs));
                const maxY = Math.ceil(Math.max(...ys));
                const w = Math.min(safeWidth - minX, maxX - minX);
                const h = maxY - minY;
                if (w >= 24 && h >= 24) {
                  boxes.push({ x: minX, y: minY, width: w, height: h });
                }
              } catch { }
            }
          }
        } catch { }

        if (boxes.length === 0) {
          const metrics = await sendCdp('Page.getLayoutMetrics', {}, 'Page.getLayoutMetrics');
          const contentH = Math.max(
            400,
            Math.min(MAX_REPORT_PNG_CSS_HEIGHT_PX, Math.ceil(Number(metrics?.cssContentSize?.height || metrics?.contentSize?.height || fixedViewportH)))
          );
          const sliceStep = 1400;
          for (let y = 0; y < contentH; y += sliceStep) {
            boxes.push({ x: 0, y, width: safeWidth, height: Math.min(sliceStep, contentH - y) });
          }
        } else {
          boxes.sort((a, b) => a.y - b.y || a.x - b.x);
        }
        emitProgress({ stage: 'rendering', pageIndex: 0, pageTotal: boxes.length, percent: 47 });

        const capturedPages = [];
        for (let i = 0; i < boxes.length; i += 1) {
          if (signal && signal.aborted) throw createExportAbortError();
          const box = boxes[i];
          const sliceScale = box.height > 4200 ? 0.85 : 1;
          const shot = await sendCdp('Page.captureScreenshot', {
            format: 'jpeg',
            quality,
            captureBeyondViewport: true,
            fromSurface: true,
            clip: {
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              scale: sliceScale
            }
          }, `page ${i + 1}/${boxes.length}`);
          if (!shot || typeof shot.data !== 'string' || !shot.data) {
            throw new Error(`Empty JPEG capture for PDF page ${i + 1}`);
          }
          capturedPages.push({
            jpegBuffer: Buffer.from(shot.data, 'base64'),
            cssWidth: box.width,
            cssHeight: box.height
          });
          emitProgress({
            stage: 'rendering',
            pageIndex: i + 1,
            pageTotal: boxes.length,
            percent: Math.round(48 + ((i + 1) / boxes.length) * 40)
          });
        }
        emitProgress({ stage: 'rendering', pageIndex: boxes.length, pageTotal: boxes.length, percent: 90 });
        return buildPdfFromJpegPages(capturedPages);
      } finally {
        if (typeof dbg.removeListener === 'function') {
          try { dbg.removeListener('detach', onDetach); } catch { }
        }
        if (attached) {
          try { dbg.detach?.(); } catch { }
        }
      }
    }
  );
}

async function renderPngBufferWithTimeout({
  html,
  widthPx = 1120,
  heightPx = 900,
  fixedHeightPx = null,
  backgroundColor = '#0B0E14',
  BrowserWindowCtor,
  timeoutMs = 60000,
  loadTimeoutMs,
  captureTimeoutMs,
  settleDelayMs = 220,
  stateDir = null,
  signal = null,
  onProgress = null,
  nativeImage = null
} = {}) {
  const baseTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.floor(Number(timeoutMs))
    : 60000;
  const resolvedCaptureTimeoutMs = Number.isFinite(Number(captureTimeoutMs)) && Number(captureTimeoutMs) > 0
    ? Math.floor(Number(captureTimeoutMs))
    : Math.min(30000, baseTimeoutMs);
  const safeWidth = Math.max(360, Math.min(2000, Math.round(Number(widthPx) || 1120)));
  const fixedViewportH = Math.max(400, Math.min(1800, Math.round(Number(fixedHeightPx || heightPx) || 900)));

  return await withSandboxedHtmlArtifactWindow(
    {
      html,
      widthPx: safeWidth,
      heightPx: fixedViewportH,
      backgroundColor,
      offscreen: true,
      BrowserWindowCtor,
      timeoutMs: baseTimeoutMs,
      loadTimeoutMs,
      settleDelayMs,
      stateDir,
      signal
    },
    async (win, { activeTimers }) => {
      if (typeof win.isDestroyed === 'function' && win.isDestroyed()) {
        throw new Error('PNG render window destroyed before capture');
      }
      const emitProgress = (payload) => {
        if (typeof onProgress === 'function') {
          try { onProgress(payload); } catch { }
        }
      };
      emitProgress({ stage: 'rendering', percent: 44 });
      const wc = win.webContents;
      const dbg = wc && wc.debugger;
      if (!dbg || typeof dbg.attach !== 'function' || typeof dbg.sendCommand !== 'function') {
        throw new Error('WebContents debugger unavailable for PNG capture');
      }
      let attached = false;
      let detachReject = null;
      const detachPromise = new Promise((_, reject) => {
        detachReject = reject;
      });
      detachPromise.catch(() => { });
      const onDetach = (_ev, reason) => {
        detachReject?.(new Error(`PNG capture debugger detached (${reason || 'unknown'})`));
      };
      const sendCdp = (method, params, label) => runPromiseWithTimeout(
        Promise.race([Promise.resolve(dbg.sendCommand(method, params)), detachPromise]),
        resolvedCaptureTimeoutMs,
        `PNG render ${label || method} timeout after ${resolvedCaptureTimeoutMs}ms`,
        activeTimers,
        signal
      );
      try {
        dbg.attach('1.3');
        attached = true;
        if (typeof dbg.on === 'function') {
          try { dbg.on('detach', onDetach); } catch { }
        }
        // Keep viewport height strictly fixed (NEVER expand to full document height, preventing 100vh layout distortion!)
        await sendCdp('Emulation.setDeviceMetricsOverride', {
          width: safeWidth,
          height: fixedViewportH,
          deviceScaleFactor: 2,
          mobile: false
        }, 'initial viewport override');

        const metrics = await sendCdp('Page.getLayoutMetrics', {}, 'metrics');
        const measuredH = Number(metrics?.cssContentSize?.height || metrics?.contentSize?.height || fixedViewportH);
        const totalCssH = fixedHeightPx
          ? Math.max(400, Math.min(MAX_REPORT_PNG_CSS_HEIGHT_PX, Math.round(Number(fixedHeightPx))))
          : Math.max(400, Math.min(MAX_REPORT_PNG_CSS_HEIGHT_PX, Math.ceil(measuredH)));

        const preferFullRetina = Boolean(fixedHeightPx) || totalCssH <= PNG_TILE_CSS_HEIGHT_PX;
        const dpr = chooseQuantizedPngDpr(safeWidth, totalCssH, preferFullRetina);
        if (dpr !== 2) {
          await sendCdp('Emulation.setDeviceMetricsOverride', {
            width: safeWidth,
            height: fixedViewportH,
            deviceScaleFactor: dpr,
            mobile: false
          }, 'adaptive DPR override');
        }

        const tileSpecs = [];
        for (let y = 0; y < totalCssH; y += PNG_TILE_CSS_HEIGHT_PX) {
          tileSpecs.push({ y, height: Math.min(PNG_TILE_CSS_HEIGHT_PX, totalCssH - y) });
        }
        emitProgress({ stage: 'rendering', pageIndex: 0, pageTotal: tileSpecs.length, percent: 47 });

        const tileBuffers = [];
        for (let i = 0; i < tileSpecs.length; i += 1) {
          if (signal && signal.aborted) throw createExportAbortError();
          const tile = tileSpecs[i];
          const shot = await sendCdp('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: true,
            fromSurface: true,
            clip: {
              x: 0,
              y: tile.y,
              width: safeWidth,
              height: tile.height,
              scale: 1
            }
          }, `tile ${i + 1}/${tileSpecs.length}`);
          if (!shot || typeof shot.data !== 'string' || !shot.data) {
            throw new Error(`Empty PNG capture result on tile ${i + 1}`);
          }
          tileBuffers.push(Buffer.from(shot.data, 'base64'));
          emitProgress({
            stage: 'rendering',
            pageIndex: i + 1,
            pageTotal: tileSpecs.length,
            percent: Math.round(48 + ((i + 1) / tileSpecs.length) * 40)
          });
        }
        emitProgress({ stage: 'rendering', pageIndex: tileSpecs.length, pageTotal: tileSpecs.length, percent: 90 });
        return stitchPngBuffersVertically(tileBuffers, { nativeImage });
      } finally {
        if (typeof dbg.removeListener === 'function') {
          try { dbg.removeListener('detach', onDetach); } catch { }
        }
        if (attached) {
          try { dbg.detach?.(); } catch { }
        }
      }
    }
  );
}

const cachedSessionArchivesSnapshotState = {
  path: '',
  sig: '',
  archives: []
};

function resolveCachedSessionArchivesPath(options = {}) {
  const normOpts = typeof options === 'string' ? { agDir: options } : (options && typeof options === 'object' ? options : {});
  const collectorMod = require('./meter-collector');
  return typeof collectorMod.getTokenHistorySnapshotCachePath === 'function'
    ? collectorMod.getTokenHistorySnapshotCachePath(normOpts)
    : path.join(normOpts.agDir || path.join(os.homedir(), '.gemini', 'antigravity'), 'token_history_snapshot_cache_v1.json');
}

function parseSessionArchivesFromSnapshotText(raw) {
  const parsed = JSON.parse(raw);
  const payload = (parsed && typeof parsed === 'object' && parsed.out && typeof parsed.out === 'object')
    ? parsed.out
    : ((parsed && typeof parsed === 'object' && parsed.data && typeof parsed.data === 'object')
      ? parsed.data
      : parsed);
  return Array.isArray(payload?.crossSessionInsights?.sessionArchives)
    ? payload.crossSessionInsights.sessionArchives
    : [];
}

function readCachedSessionArchivesFast(options = {}) {
  try {
    const snapPath = resolveCachedSessionArchivesPath(options);
    if (!snapPath || !fs.existsSync(snapPath)) return [];
    const st = fs.statSync(snapPath);
    if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) return [];
    const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
    if (cachedSessionArchivesSnapshotState.path === snapPath && cachedSessionArchivesSnapshotState.sig === sig) {
      return cachedSessionArchivesSnapshotState.archives;
    }
    const raw = fs.readFileSync(snapPath, 'utf8');
    const archives = parseSessionArchivesFromSnapshotText(raw);
    cachedSessionArchivesSnapshotState.path = snapPath;
    cachedSessionArchivesSnapshotState.sig = sig;
    cachedSessionArchivesSnapshotState.archives = archives;
    return archives;
  } catch {
    return [];
  }
}

async function readCachedSessionArchivesFastAsync(options = {}) {
  try {
    const fsp = fs.promises;
    const snapPath = resolveCachedSessionArchivesPath(options);
    if (!snapPath) return [];
    let st = null;
    try {
      st = await fsp.stat(snapPath);
    } catch {
      return [];
    }
    if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) return [];
    const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
    if (cachedSessionArchivesSnapshotState.path === snapPath && cachedSessionArchivesSnapshotState.sig === sig) {
      return cachedSessionArchivesSnapshotState.archives;
    }
    const raw = await fsp.readFile(snapPath, 'utf8');
    const archives = parseSessionArchivesFromSnapshotText(raw);
    cachedSessionArchivesSnapshotState.path = snapPath;
    cachedSessionArchivesSnapshotState.sig = sig;
    cachedSessionArchivesSnapshotState.archives = archives;
    return archives;
  } catch {
    return [];
  }
}

function resolveDefaultUsageReportExportDir() {
  if (lastUsageReportExportDir) {
    try {
      if (fs.existsSync(lastUsageReportExportDir) && fs.statSync(lastUsageReportExportDir).isDirectory()) {
        return lastUsageReportExportDir;
      }
    } catch { }
  }
  try {
    if (app && typeof app.getPath === 'function') {
      const dl = app.getPath('downloads');
      if (dl && fs.existsSync(dl)) return dl;
    }
  } catch { }
  const fallbackDl = path.join(os.homedir(), 'Downloads');
  try {
    if (fs.existsSync(fallbackDl) && fs.statSync(fallbackDl).isDirectory()) {
      return fallbackDl;
    }
  } catch { }
  return os.homedir();
}

function pruneExpiredExportReceipts(nowMs = Date.now()) {
  for (const [tok, rec] of recentUsageReportExportReceipts.entries()) {
    if (!rec || nowMs > rec.expiresAt) {
      recentUsageReportExportReceipts.delete(tok);
    }
  }
  while (recentUsageReportExportReceipts.size > MAX_EXPORT_RECEIPTS) {
    const oldestKey = recentUsageReportExportReceipts.keys().next().value;
    if (!oldestKey) break;
    recentUsageReportExportReceipts.delete(oldestKey);
  }
}

function issueExportRevealToken(filePath, savedFilename) {
  pruneExpiredExportReceipts();
  const token = crypto.randomBytes(16).toString('hex');
  recentUsageReportExportReceipts.set(token, {
    filePath: String(filePath),
    savedFilename: String(savedFilename || path.basename(String(filePath))),
    expiresAt: Date.now() + EXPORT_RECEIPT_TTL_MS
  });
  pruneExpiredExportReceipts();
  return token;
}

function snapshotExportJobStatus(job) {
  if (!job) return null;
  return {
    ok: true,
    jobId: job.jobId,
    format: job.format,
    status: job.status,
    stage: job.stage,
    percent: job.percent,
    pageIndex: job.pageIndex || 0,
    pageTotal: job.pageTotal || 0,
    savedFilename: job.savedFilename || '',
    suggestedFilename: job.suggestedFilename || '',
    bytesWritten: job.bytesWritten || 0,
    copied: Boolean(job.copied),
    copiedSummaryCard: Boolean(job.copiedSummaryCard),
    canceled: job.status === 'canceled',
    revealToken: job.revealToken || '',
    errorCode: job.errorCode || '',
    error: job.error || ''
  };
}

function archiveExportJobSnapshot(job) {
  if (!job || !job.jobId) return;
  usageReportExportJobHistory.set(job.jobId, snapshotExportJobStatus(job));
  while (usageReportExportJobHistory.size > MAX_EXPORT_JOB_HISTORY) {
    const oldest = usageReportExportJobHistory.keys().next().value;
    if (!oldest) break;
    usageReportExportJobHistory.delete(oldest);
  }
}

function classifyExportRenderError(err, fallbackCode = 'REPORT_BUILD_FAILED') {
  if (!err) return fallbackCode;
  if (err.code === REPORT_EXPORT_ABORT_CODE) return REPORT_EXPORT_ABORT_CODE;
  if (err.code === 'ERR_HTML_TOO_LARGE') return 'ERR_HTML_TOO_LARGE';
  if (err.code === 'ERR_TARGET_FILE_LOCKED') return 'ERR_TARGET_FILE_LOCKED';
  if (err.code === 'ELOOP' || err.code === 'EISDIR' || err.code === 'EACCES' || err.code === 'EPERM') {
    return err.code;
  }
  if (/timeout/i.test(String(err.message || ''))) return 'ERR_RENDER_TIMEOUT';
  return fallbackCode;
}

function resolveUsageReportSaveDialog(deps = {}) {
  if (typeof deps.showSaveDialog === 'function') {
    return deps.showSaveDialog;
  }
  try {
    const { dialog } = require('electron');
    if (dialog && typeof dialog.showSaveDialog === 'function') {
      const defaultDir = resolveDefaultUsageReportExportDir();
      const parentWin = deps.targetWin && !(typeof deps.targetWin.isDestroyed === 'function' && deps.targetWin.isDestroyed())
        ? deps.targetWin
        : null;
      return async ({ defaultPath, filters }) => {
        const opts = {
          title: 'Export Usage Report',
          defaultPath: path.join(defaultDir, defaultPath),
          filters
        };
        // Attach parent window on desktop so Windows never spawns the Save dialog hidden behind a maximized frameless window;
        // once Save/Cancel returns, the dialog closes immediately and the background export runs completely non-blocking.
        return parentWin
          ? await dialog.showSaveDialog(parentWin, opts)
          : await dialog.showSaveDialog(opts);
      };
    }
  } catch { }
  return null;
}

function makeInteractiveHtmlCacheKey(normQuery, deps = {}) {
  try {
    return JSON.stringify({
      q: normQuery,
      l: deps.ledgerPath || '',
      s: deps.stateDir || '',
      a: deps.agDir || ''
    });
  } catch {
    return '';
  }
}

function cacheBuiltInteractiveHtml(cacheKey, built) {
  if (!cacheKey || !built || !built.ok || typeof built.previewHtml !== 'string' || !built.previewHtml) return;
  recentBuiltInteractiveHtmlCache.delete(cacheKey);
  recentBuiltInteractiveHtmlCache.set(cacheKey, {
    previewHtml: built.previewHtml,
    report: built.report,
    widthPx: built.widthPx,
    heightPx: built.heightPx,
    skinBgTop: built.skinBgTop,
    cachedAtMs: Date.now()
  });
  while (recentBuiltInteractiveHtmlCache.size > RECENT_BUILT_HTML_CACHE_MAX) {
    const oldest = recentBuiltInteractiveHtmlCache.keys().next().value;
    if (!oldest) break;
    recentBuiltInteractiveHtmlCache.delete(oldest);
  }
}

function getCachedBuiltInteractiveHtml(cacheKey) {
  if (!cacheKey) return null;
  const hit = recentBuiltInteractiveHtmlCache.get(cacheKey);
  if (!hit) return null;
  if ((Date.now() - hit.cachedAtMs) > RECENT_BUILT_HTML_CACHE_TTL_MS) {
    recentBuiltInteractiveHtmlCache.delete(cacheKey);
    return null;
  }
  return hit;
}

function notifyDesktopUsageReportExportDone(job, targetFilePath, targetWin, deps = {}) {
  if (!job || job.status !== 'done' || job.format === 'copy-png' || !targetFilePath) return;
  try {
    const winMinimizedOrUnfocused = !targetWin
      || (typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())
      || (typeof targetWin.isMinimized === 'function' && targetWin.isMinimized())
      || (typeof targetWin.isFocused === 'function' && !targetWin.isFocused());
    if (!winMinimizedOrUnfocused) return;
    const NotificationCtor = deps.NotificationCtor || (() => {
      try { return require('electron').Notification; } catch { return null; }
    })();
    if (!NotificationCtor || (typeof NotificationCtor.isSupported === 'function' && !NotificationCtor.isSupported())) {
      return;
    }
    const lang = String(job.lang || '').toLowerCase();
    const isZhTw = lang.includes('tw') || lang.includes('hk') || lang.includes('hant');
    const isZh = lang.startsWith('zh');
    const title = isZhTw
      ? 'Antigravity 使用報告匯出完成'
      : (isZh ? 'Antigravity 使用报告导出完成' : 'Antigravity Usage Report Exported');
    const body = isZhTw
      ? `已儲存：${job.savedFilename || path.basename(targetFilePath)}（點擊開啟資料夾）`
      : (isZh
        ? `已保存：${job.savedFilename || path.basename(targetFilePath)}（点击打开所在文件夹）`
        : `Saved: ${job.savedFilename || path.basename(targetFilePath)} (click to reveal)`);
    const notif = new NotificationCtor({ title, body, silent: false });
    if (typeof notif.on === 'function') {
      notif.on('click', () => {
        try {
          const { revealLocalFileInManager } = require('./meter-file-reveal');
          let effectiveShell = deps.electronShell || shell;
          if (!effectiveShell) {
            try { effectiveShell = require('electron').shell || null; } catch { }
          }
          void revealLocalFileInManager(targetFilePath, { electronShell: effectiveShell, literalPath: true });
        } catch { }
      });
    }
    if (typeof notif.show === 'function') notif.show();
  } catch { }
}

const USAGE_REPORT_EXPORT_FILTERS = Object.freeze({
  png: [{ name: 'PNG Image', extensions: ['png'] }],
  pdf: [{ name: 'PDF Document', extensions: ['pdf'] }],
  html: [{ name: 'HTML Document', extensions: ['html'] }],
  md: [{ name: 'Markdown Document', extensions: ['md'] }]
});

function resolveExportBuildConfig(format, rawQuery) {
  const q = rawQuery && typeof rawQuery === 'object' ? { ...rawQuery } : {};
  let copiedSummaryCard = false;
  if (format === 'copy-png' && q.layout !== 'card-16x9' && q.layout !== 'card-4x5' && q.preserveScrollForClipboard !== true) {
    q.layout = 'card-4x5';
    copiedSummaryCard = true;
  }
  const exportMode = format === 'pdf'
    ? 'static-pdf'
    : (format === 'png' || format === 'copy-png' ? 'static-png' : 'interactive');
  const skipPreviewHtml = format === 'md';
  return { query: q, exportMode, skipPreviewHtml, copiedSummaryCard };
}

async function runUsageReportExportPipeline({
  job,
  rawQuery,
  buildOpts,
  deps,
  targetFilePath = null,
  signal = null
}) {
  const usageReportMod = require('./meter-usage-report');
  const { writeExportFileAtomically } = require('./meter-session-export');
  const format = job.format;
  const checkAbort = () => {
    if (signal && signal.aborted) throw createExportAbortError();
  };

  job.stage = 'preparing';
  job.percent = 12;
  checkAbort();

  // Yield a macrotask so IPC returns immediately and polling/cancel stays responsive
  await new Promise((r) => setImmediate(r));
  checkAbort();

  const cfg = resolveExportBuildConfig(format, rawQuery);
  job.copiedSummaryCard = cfg.copiedSummaryCard;
  job.stage = 'composing';
  job.percent = 28;

  let built = null;
  if (format === 'html') {
    const normHtmlCheck = usageReportMod.normalizeUsageReportQuery(cfg.query);
    if (normHtmlCheck.ok) {
      const cachedInteractive = getCachedBuiltInteractiveHtml(makeInteractiveHtmlCacheKey(normHtmlCheck.query, deps));
      if (cachedInteractive && cachedInteractive.previewHtml) {
        built = {
          ok: true,
          query: normHtmlCheck.query,
          report: cachedInteractive.report,
          previewHtml: cachedInteractive.previewHtml,
          widthPx: cachedInteractive.widthPx,
          heightPx: cachedInteractive.heightPx,
          skinBgTop: cachedInteractive.skinBgTop
        };
      }
    }
  }
  if (!built) {
    built = usageReportMod.buildUsageReportPayload(cfg.query, {
      ...buildOpts,
      exportMode: cfg.exportMode,
      skipPreviewHtml: cfg.skipPreviewHtml
    });
  }
  checkAbort();
  if (!built || !built.ok) {
    const err = new Error(built?.error || 'Report build failed');
    err.code = built?.code || 'REPORT_BUILD_FAILED';
    throw err;
  }
  await new Promise((r) => setImmediate(r));
  checkAbort();

  let dataToWrite = null;
  let writeEncoding = 'utf8';
  const isFixedPoster = built.query.layout === 'card-16x9' || built.query.layout === 'card-4x5';

  if (format === 'md') {
    job.stage = 'rendering';
    job.percent = 70;
    dataToWrite = usageReportMod.renderUsageReportMarkdown(built.report, { lang: built.query.lang });
  } else if (format === 'html') {
    job.stage = 'rendering';
    job.percent = 75;
    dataToWrite = built.previewHtml;
  } else if (format === 'pdf') {
    job.stage = 'rendering';
    job.percent = 42;
    const renderPdfFn = typeof deps.renderPdfBuffer === 'function'
      ? deps.renderPdfBuffer
      : (opts) => renderReportImagePdfWithTimeout({
        ...opts,
        BrowserWindowCtor: deps.BrowserWindowCtor,
        stateDir: deps.stateDir || null,
        signal,
        onProgress: (p) => {
          job.stage = p.stage || 'rendering';
          if (Number.isFinite(p.percent)) job.percent = p.percent;
          if (Number.isFinite(p.pageIndex)) job.pageIndex = p.pageIndex;
          if (Number.isFinite(p.pageTotal)) job.pageTotal = p.pageTotal;
        }
      });
    dataToWrite = await renderPdfFn({
      html: built.previewHtml,
      widthPx: built.widthPx,
      heightPx: built.heightPx,
      backgroundColor: built.skinBgTop,
      signal
    });
    writeEncoding = null;
  } else {
    // png or copy-png
    job.stage = 'rendering';
    job.percent = 42;
    const renderPngFn = typeof deps.renderPngBuffer === 'function'
      ? deps.renderPngBuffer
      : (opts) => renderPngBufferWithTimeout({
        ...opts,
        BrowserWindowCtor: deps.BrowserWindowCtor,
        stateDir: deps.stateDir || null,
        nativeImage: deps.nativeImage || null,
        signal,
        onProgress: (p) => {
          job.stage = p.stage || 'rendering';
          if (Number.isFinite(p.percent)) job.percent = p.percent;
          if (Number.isFinite(p.pageIndex)) job.pageIndex = p.pageIndex;
          if (Number.isFinite(p.pageTotal)) job.pageTotal = p.pageTotal;
        }
      });
    dataToWrite = await renderPngFn({
      html: built.previewHtml,
      widthPx: built.widthPx,
      heightPx: built.heightPx,
      fixedHeightPx: isFixedPoster ? built.heightPx : null,
      backgroundColor: built.skinBgTop,
      signal
    });
    writeEncoding = null;
  }

  checkAbort();

  if (format === 'copy-png') {
    job.stage = 'writing';
    job.percent = 92;
    let clipboardImpl = deps.clipboard;
    let nativeImageImpl = deps.nativeImage;
    if (!clipboardImpl || !nativeImageImpl) {
      try {
        const el = require('electron');
        clipboardImpl = clipboardImpl || el.clipboard;
        nativeImageImpl = nativeImageImpl || el.nativeImage;
      } catch { }
    }
    if (
      !clipboardImpl
      || typeof clipboardImpl.writeImage !== 'function'
      || !nativeImageImpl
      || typeof nativeImageImpl.createFromBuffer !== 'function'
    ) {
      const err = new Error('System image clipboard is unavailable; please download PNG instead.');
      err.code = 'ERR_CLIPBOARD_UNAVAILABLE';
      throw err;
    }
    const img = nativeImageImpl.createFromBuffer(dataToWrite);
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
      const err = new Error('Failed to decode rendered PNG image for clipboard.');
      err.code = 'ERR_CLIPBOARD_UNAVAILABLE';
      throw err;
    }
    clipboardImpl.writeImage(img);
    job.copied = true;
    job.bytesWritten = Buffer.isBuffer(dataToWrite) ? dataToWrite.length : 0;
    job.stage = 'done';
    job.percent = 100;
    job.status = 'done';
    return job;
  }

  job.stage = 'writing';
  job.percent = 94;
  await writeExportFileAtomically(targetFilePath, dataToWrite, writeEncoding, { mode: 0o600 });
  const byteLen = Buffer.isBuffer(dataToWrite)
    ? dataToWrite.length
    : Buffer.byteLength(String(dataToWrite || ''), 'utf8');
  job.bytesWritten = byteLen;
  job.savedFilename = path.basename(String(targetFilePath));
  job.revealToken = issueExportRevealToken(targetFilePath, job.savedFilename);
  try {
    lastUsageReportExportDir = path.dirname(String(targetFilePath));
  } catch { }
  job.stage = 'done';
  job.percent = 100;
  job.status = 'done';
  return job;
}

async function dispatchUsageReportAction(payload = {}, deps = {}) {
  const reqObj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const action = String(reqObj.action || '').trim();
  if (![
    'build',
    'prewarm',
    'export',
    'copy-png',
    'stage-ai-handoff',
    'export-start',
    'export-status',
    'export-cancel',
    'reveal-export'
  ].includes(action)) {
    return { ok: false, code: 'INVALID_ACTION', error: `Unsupported usage report action: ${action || '(empty)'}` };
  }
  const usageReportMod = require('./meter-usage-report');
  const buildOpts = {
    ...(deps.ledgerPath ? { ledgerPath: deps.ledgerPath } : {}),
    ...(deps.agDir ? { agDir: deps.agDir } : {}),
    ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
    ...(deps.disableSqlite ? { disableSqlite: true } : {}),
    ...(Array.isArray(deps.sessionArchives) ? { sessionArchives: deps.sessionArchives } : {}),
    ...(deps.accountDisplayEmail ? { accountDisplayEmail: deps.accountDisplayEmail } : {}),
    ...(deps.nowMs !== undefined ? { nowMs: deps.nowMs } : {})
  };

  if (action === 'export-status') {
    const reqJobId = typeof reqObj.jobId === 'string' ? reqObj.jobId.trim() : '';
    if (activeUsageReportExportJob && (!reqJobId || activeUsageReportExportJob.jobId === reqJobId)) {
      return snapshotExportJobStatus(activeUsageReportExportJob);
    }
    if (reqJobId && usageReportExportJobHistory.has(reqJobId)) {
      return usageReportExportJobHistory.get(reqJobId);
    }
    return {
      ok: true,
      jobId: reqJobId,
      status: 'idle',
      stage: 'idle',
      percent: 0
    };
  }

  if (action === 'export-cancel') {
    const reqJobId = typeof reqObj.jobId === 'string' ? reqObj.jobId.trim() : '';
    if (!activeUsageReportExportJob || (reqJobId && activeUsageReportExportJob.jobId !== reqJobId)) {
      return { ok: true, canceled: false, jobId: reqJobId, status: 'idle' };
    }
    const targetJob = activeUsageReportExportJob;
    targetJob.status = 'canceled';
    targetJob.stage = 'canceled';
    try {
      targetJob.abortController?.abort();
    } catch { }
    archiveExportJobSnapshot(targetJob);
    return { ok: true, canceled: true, jobId: targetJob.jobId, status: 'canceled' };
  }

  if (action === 'reveal-export') {
    pruneExpiredExportReceipts();
    const token = typeof reqObj.revealToken === 'string' ? reqObj.revealToken.trim() : '';
    const receipt = token ? recentUsageReportExportReceipts.get(token) : null;
    if (!receipt || !receipt.filePath) {
      return { ok: false, code: 'ERR_REVEAL_EXPIRED', error: 'Export receipt not found or expired.' };
    }
    if (typeof deps.revealExportFile === 'function') {
      await deps.revealExportFile(receipt.filePath);
      return { ok: true, revealed: true, savedFilename: receipt.savedFilename };
    }
    const { revealLocalFileInManager } = require('./meter-file-reveal');
    let effectiveShell = deps.electronShell || shell;
    if (!effectiveShell) {
      try { effectiveShell = require('electron').shell || null; } catch { }
    }
    const revealRes = await runPublicFileAction(
      () => revealLocalFileInManager(receipt.filePath, { electronShell: effectiveShell, literalPath: true }),
      'reveal_failed'
    );
    return revealRes && revealRes.ok !== false
      ? { ok: true, revealed: true, savedFilename: receipt.savedFilename }
      : { ok: false, code: 'ERR_REVEAL_FAILED', error: revealRes?.error || 'Failed to reveal exported file.' };
  }

  if (action === 'prewarm') {
    const normCheck = usageReportMod.normalizeUsageReportQuery(reqObj.query || {});
    if (!normCheck.ok) return normCheck;
    const dedupKey = `prewarm|${JSON.stringify({ q: { period: normCheck.query.period, accountScope: normCheck.query.accountScope, sourceFilter: normCheck.query.sourceFilter }, l: deps.ledgerPath || '', s: deps.stateDir || '' })}`;
    if (inFlightReportBuildJobs.has(dedupKey)) {
      return await inFlightReportBuildJobs.get(dedupKey);
    }
    const warmPromise = Promise.resolve().then(() => {
      const warmed = usageReportMod.buildReportFacts(normCheck.query, buildOpts);
      if (!warmed || !warmed.ok) {
        return warmed || { ok: false, code: 'REPORT_BUILD_FAILED', error: 'Failed to prewarm usage report facts' };
      }
      return { ok: true, prewarmed: true, cacheHit: Boolean(warmed.cacheHit) };
    }).finally(() => {
      inFlightReportBuildJobs.delete(dedupKey);
    });
    inFlightReportBuildJobs.set(dedupKey, warmPromise);
    return await warmPromise;
  }

  if (action === 'build') {
    const normCheck = usageReportMod.normalizeUsageReportQuery(reqObj.query);
    if (!normCheck.ok) return normCheck;
    const dedupKey = JSON.stringify({ q: normCheck.query, l: deps.ledgerPath || '', s: deps.stateDir || '' });
    if (inFlightReportBuildJobs.has(dedupKey)) {
      return await inFlightReportBuildJobs.get(dedupKey);
    }
    const jobPromise = Promise.resolve().then(() => {
      const built = usageReportMod.buildUsageReportPayload(normCheck.query, buildOpts);
      if (!built.ok) return built;
      cacheBuiltInteractiveHtml(makeInteractiveHtmlCacheKey(normCheck.query, deps), built);
      return {
        ok: true,
        report: built.report,
        previewHtml: built.previewHtml,
        widthPx: built.widthPx,
        heightPx: built.heightPx
      };
    }).finally(() => {
      inFlightReportBuildJobs.delete(dedupKey);
    });
    inFlightReportBuildJobs.set(dedupKey, jobPromise);
    return await jobPromise;
  }

  if (action === 'stage-ai-handoff') {
    if (reqObj.publicConfirmed !== true) {
      return {
        ok: false,
        code: 'PUBLIC_CONFIRM_REQUIRED',
        error: 'Explicit confirmation of public privacy settings is required before staging AI handoff.'
      };
    }
    const rawStageQuery =
      reqObj.query && typeof reqObj.query === 'object' && !Array.isArray(reqObj.query)
        ? reqObj.query
        : {};
    const rawStagePrivacy =
      rawStageQuery.privacy && typeof rawStageQuery.privacy === 'object' && !Array.isArray(rawStageQuery.privacy)
        ? rawStageQuery.privacy
        : {};
    const lockedStageQuery = {
      ...rawStageQuery,
      privacy: {
        ...rawStagePrivacy,
        hideLocalPaths: true,
        hideSessionTitles: true,
        hideProjectNames: true,
        hideCosts: true
      }
    };
    const built = usageReportMod.buildUsageReportPayload(lockedStageQuery, {
      ...buildOpts,
      publicDefaults: true,
      exportMode: 'interactive',
      skipPreviewHtml: false
    });
    if (!built.ok) return built;
    let staged = null;
    try {
      staged = await stageGithubPagesHtmlBundleAsync({
        html: built.previewHtml,
        period: built.query.period,
        stateDir: buildOpts.stateDir || null
      });
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'ERR_STAGE_HTML_FAILED',
        error: err?.message || 'Failed to stage interactive HTML report bundle for GitHub Pages.'
      };
    }
    let resolvedGhLogin = typeof reqObj.ghLogin === 'string' ? reqObj.ghLogin.trim() : '';
    if (!resolvedGhLogin && typeof deps.getCommunitySubmitCapability === 'function') {
      try {
        const cap = await deps.getCommunitySubmitCapability({ force: false });
        if (cap && cap.ghAuthenticated && typeof cap.ghLogin === 'string') {
          resolvedGhLogin = cap.ghLogin.trim();
        }
      } catch { }
    }
    const promptRes = usageReportMod.buildAiGithubPagesHandoffPrompt(built.report, {
      period: built.query.period,
      layout: built.query.layout,
      theme: built.query.theme,
      lang: built.query.lang,
      ghLogin: resolvedGhLogin,
      stagedDir: staged.stagedDir,
      stagedHtmlPath: staged.stagedHtmlPath,
      stagedHtmlBytes: staged.stagedHtmlBytes,
      stagedHtmlSha256: staged.stagedHtmlSha256
    });
    const revealToken = issueExportRevealToken(staged.stagedHtmlPath, 'index.html');
    return {
      ok: true,
      handoffPrompt: promptRes.handoffPrompt,
      nonceTag: promptRes.nonceTag,
      exposedCategories: usageReportMod.collectExposedCategories(built.query.privacy),
      stagedDir: staged.stagedDir,
      stagedHtmlPath: staged.stagedHtmlPath,
      stagedHtmlBytes: staged.stagedHtmlBytes,
      stagedHtmlSha256: staged.stagedHtmlSha256,
      repoName: promptRes.repoName,
      expectedPagesUrl: promptRes.expectedPagesUrl,
      revealToken
    };
  }

  if (action === 'export-start') {
    const format = String(reqObj.format || '').trim().toLowerCase();
    if (!['png', 'pdf', 'html', 'md', 'copy-png'].includes(format)) {
      return { ok: false, code: 'INVALID_ACTION', error: `Unsupported export format: ${format}` };
    }
    if (deps.liveHostMode === true) {
      return { ok: false, code: 'UNSUPPORTED_IN_LIVE_HOST', error: 'Async desktop export requires Electron desktop host.' };
    }
    if (activeUsageReportExportJob || activeReportRenderJobs > 0) {
      return {
        ok: false,
        code: 'ERR_EXPORT_IN_PROGRESS',
        activeJobId: activeUsageReportExportJob?.jobId || '',
        error: 'A report export job is already in progress.'
      };
    }
    const normCheck = usageReportMod.normalizeUsageReportQuery(reqObj.query);
    if (!normCheck.ok) return normCheck;

    const { sanitizeExportTargetFilename, sanitizeExportOutputPath } = require('./meter-session-export');
    const jobId = (typeof reqObj.jobId === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(reqObj.jobId.trim()))
      ? reqObj.jobId.trim()
      : `exp-${crypto.randomUUID()}`;
    const extForName = format === 'copy-png' ? 'png' : format;
    const suggestedFilename = sanitizeExportTargetFilename(
      usageReportMod.suggestUsageReportFilename(normCheck.query, extForName),
      { fallbackName: `antigravity-usage-report.${extForName}` }
    );

    const abortController = new AbortController();
    const job = {
      jobId,
      format,
      lang: normCheck.query.lang || 'en',
      status: format === 'copy-png' ? 'running' : 'dialog_open',
      stage: format === 'copy-png' ? 'preparing' : 'dialog',
      percent: format === 'copy-png' ? 8 : 0,
      pageIndex: 0,
      pageTotal: 0,
      savedFilename: '',
      suggestedFilename,
      bytesWritten: 0,
      copied: false,
      copiedSummaryCard: false,
      revealToken: '',
      errorCode: '',
      error: '',
      abortController
    };
    activeUsageReportExportJob = job;

    let targetFilePath = null;
    if (format !== 'copy-png') {
      const showSaveDialog = resolveUsageReportSaveDialog(deps);
      if (typeof showSaveDialog !== 'function') {
        activeUsageReportExportJob = null;
        return { ok: false, code: 'UNSUPPORTED_IN_LIVE_HOST', error: 'Save dialog is unavailable.' };
      }
      let dlgRes = null;
      try {
        dlgRes = await showSaveDialog({
          defaultPath: suggestedFilename,
          format,
          filters: USAGE_REPORT_EXPORT_FILTERS[format]
        });
      } catch (err) {
        activeUsageReportExportJob = null;
        return { ok: false, code: 'REPORT_BUILD_FAILED', error: err?.message || 'Save dialog failed' };
      }
      if (!dlgRes || dlgRes.canceled || !dlgRes.filePath) {
        job.status = 'canceled';
        job.stage = 'canceled';
        archiveExportJobSnapshot(job);
        activeUsageReportExportJob = null;
        return { ok: true, format, jobId, canceled: true, suggestedFilename };
      }
      targetFilePath = sanitizeExportOutputPath(dlgRes.filePath, {
        fallbackName: suggestedFilename
      });
      if (!targetFilePath) {
        activeUsageReportExportJob = null;
        return { ok: false, code: 'INVALID_OUTPUT_PATH', error: 'Selected output path is invalid.' };
      }
      // Pre-check parent directory writability before spending render seconds
      try {
        const parentDir = path.dirname(targetFilePath);
        await fs.promises.mkdir(parentDir, { recursive: true });
        await fs.promises.access(parentDir, fs.constants.W_OK);
      } catch (err) {
        activeUsageReportExportJob = null;
        return {
          ok: false,
          code: err?.code === 'EACCES' || err?.code === 'EPERM' ? err.code : 'ERR_DIR_NOT_WRITABLE',
          error: err?.message || 'Target directory is not writable.'
        };
      }
      job.savedFilename = path.basename(targetFilePath);
      job.status = 'running';
      job.stage = 'preparing';
      job.percent = 8;
    }

    activeReportRenderJobs += 1;
    const targetWin = deps.targetWin || null;
    const onTargetWinClosed = () => {
      try { abortController.abort(); } catch { }
    };
    if (targetWin && typeof targetWin.once === 'function') {
      try { targetWin.once('closed', onTargetWinClosed); } catch { }
    }

    // Fire-and-forget background pipeline; renderer polls export-status at 250ms
    void runUsageReportExportPipeline({
      job,
      rawQuery: reqObj.query,
      buildOpts,
      deps,
      targetFilePath,
      signal: abortController.signal
    }).then(() => {
      archiveExportJobSnapshot(job);
      notifyDesktopUsageReportExportDone(job, targetFilePath, targetWin, deps);
    }).catch((err) => {
      if (job.status === 'canceled' || err?.code === REPORT_EXPORT_ABORT_CODE) {
        job.status = 'canceled';
        job.stage = 'canceled';
      } else {
        job.status = 'error';
        job.stage = 'error';
        job.errorCode = classifyExportRenderError(err);
        job.error = err?.message || `Report ${format} export failed`;
      }
      archiveExportJobSnapshot(job);
    }).finally(() => {
      if (targetWin && typeof targetWin.removeListener === 'function') {
        try { targetWin.removeListener('closed', onTargetWinClosed); } catch { }
      }
      activeReportRenderJobs = Math.max(0, activeReportRenderJobs - 1);
      if (activeUsageReportExportJob === job) {
        activeUsageReportExportJob = null;
      }
    });

    return {
      ok: true,
      started: true,
      jobId,
      format,
      status: job.status,
      stage: job.stage,
      percent: job.percent,
      savedFilename: job.savedFilename,
      suggestedFilename
    };
  }

  if (action === 'copy-png') {
    if (deps.liveHostMode === true) {
      return {
        ok: false,
        code: 'UNSUPPORTED_IN_LIVE_HOST',
        error: 'Clipboard PNG copy requires Electron desktop host.'
      };
    }
    const cfg = resolveExportBuildConfig('copy-png', reqObj.query);
    const built = usageReportMod.buildUsageReportPayload(cfg.query, {
      ...buildOpts,
      exportMode: cfg.exportMode
    });
    if (!built.ok) return built;
    if (activeReportRenderJobs > 0 || activeUsageReportExportJob) {
      return { ok: false, code: 'ERR_RENDER_BUSY', error: 'A report render/export job is already in progress.' };
    }
    activeReportRenderJobs += 1;
    try {
      const isFixedPoster = built.query.layout === 'card-16x9' || built.query.layout === 'card-4x5';
      const renderPngFn = typeof deps.renderPngBuffer === 'function'
        ? deps.renderPngBuffer
        : (opts) => renderPngBufferWithTimeout({
          ...opts,
          BrowserWindowCtor: deps.BrowserWindowCtor,
          stateDir: deps.stateDir || null,
          nativeImage: deps.nativeImage || null
        });
      const pngBuf = await renderPngFn({
        html: built.previewHtml,
        widthPx: built.widthPx,
        heightPx: built.heightPx,
        fixedHeightPx: isFixedPoster ? built.heightPx : null,
        backgroundColor: built.skinBgTop
      });
      let clipboardImpl = deps.clipboard;
      let nativeImageImpl = deps.nativeImage;
      if (!clipboardImpl || !nativeImageImpl) {
        try {
          const el = require('electron');
          clipboardImpl = clipboardImpl || el.clipboard;
          nativeImageImpl = nativeImageImpl || el.nativeImage;
        } catch { }
      }
      if (
        !clipboardImpl
        || typeof clipboardImpl.writeImage !== 'function'
        || !nativeImageImpl
        || typeof nativeImageImpl.createFromBuffer !== 'function'
      ) {
        return {
          ok: false,
          code: 'ERR_CLIPBOARD_UNAVAILABLE',
          error: 'System image clipboard is unavailable; please download PNG instead.'
        };
      }
      const img = nativeImageImpl.createFromBuffer(pngBuf);
      if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
        return {
          ok: false,
          code: 'ERR_CLIPBOARD_UNAVAILABLE',
          error: 'Failed to decode rendered PNG image for clipboard.'
        };
      }
      clipboardImpl.writeImage(img);
      return { ok: true, copied: true, copiedSummaryCard: cfg.copiedSummaryCard };
    } catch (err) {
      return { ok: false, code: classifyExportRenderError(err), error: err?.message || 'PNG copy failed' };
    } finally {
      activeReportRenderJobs = Math.max(0, activeReportRenderJobs - 1);
    }
  }

  const format = String(reqObj.format || '').trim().toLowerCase();
  if (!['png', 'md', 'html', 'pdf'].includes(format)) {
    return { ok: false, code: 'INVALID_ACTION', error: `Unsupported export format: ${format}` };
  }
  const { sanitizeExportTargetFilename, sanitizeExportOutputPath, writeExportFileAtomically } = require('./meter-session-export');

  if (deps.liveHostMode === true || reqObj.useSaveDialog === false) {
    const cfg = resolveExportBuildConfig(format, reqObj.query);
    const built = usageReportMod.buildUsageReportPayload(cfg.query, {
      ...buildOpts,
      exportMode: cfg.exportMode,
      skipPreviewHtml: cfg.skipPreviewHtml
    });
    if (!built.ok) return built;
    const suggestedFilename = sanitizeExportTargetFilename(
      usageReportMod.suggestUsageReportFilename(built.query, format),
      { fallbackName: `antigravity-usage-report.${format}` }
    );
    if (format === 'md') {
      return {
        ok: true,
        format,
        suggestedFilename,
        content: usageReportMod.renderUsageReportMarkdown(built.report, { lang: built.query.lang })
      };
    }
    if (format === 'html') {
      return {
        ok: true,
        format,
        suggestedFilename,
        content: built.previewHtml
      };
    }
    if (format === 'pdf') {
      return {
        ok: true,
        format,
        suggestedFilename,
        printHtml: built.previewHtml
      };
    }
    return {
      ok: false,
      code: 'UNSUPPORTED_IN_LIVE_HOST',
      error: 'High-DPI PNG rasterization requires Electron desktop host; please export single-file HTML instead.'
    };
  }

  // Legacy synchronous desktop export: Save-Dialog-First + Non-Modal + Static Export Mode
  const normCheck = usageReportMod.normalizeUsageReportQuery(reqObj.query);
  if (!normCheck.ok) return normCheck;
  const suggestedFilename = sanitizeExportTargetFilename(
    usageReportMod.suggestUsageReportFilename(normCheck.query, format),
    { fallbackName: `antigravity-usage-report.${format}` }
  );
  const showSaveDialog = resolveUsageReportSaveDialog(deps);
  if (typeof showSaveDialog !== 'function') {
    return { ok: false, code: 'UNSUPPORTED_IN_LIVE_HOST', error: 'Save dialog is unavailable.' };
  }
  const dlgRes = await showSaveDialog({
    defaultPath: suggestedFilename,
    format,
    filters: USAGE_REPORT_EXPORT_FILTERS[format]
  });
  if (!dlgRes || dlgRes.canceled || !dlgRes.filePath) {
    return { ok: true, format, canceled: true, suggestedFilename };
  }
  const targetFilePath = sanitizeExportOutputPath(dlgRes.filePath, { fallbackName: suggestedFilename });
  if (!targetFilePath) {
    return { ok: false, code: 'INVALID_OUTPUT_PATH', error: 'Selected output path is invalid.' };
  }

  const cfg = resolveExportBuildConfig(format, reqObj.query);
  const built = usageReportMod.buildUsageReportPayload(cfg.query, {
    ...buildOpts,
    exportMode: cfg.exportMode,
    skipPreviewHtml: cfg.skipPreviewHtml
  });
  if (!built.ok) return built;

  let dataToWrite = null;
  let writeEncoding = 'utf8';
  if (format === 'md') {
    dataToWrite = usageReportMod.renderUsageReportMarkdown(built.report, { lang: built.query.lang });
  } else if (format === 'html') {
    dataToWrite = built.previewHtml;
  } else {
    if (activeReportRenderJobs > 0 || activeUsageReportExportJob) {
      return { ok: false, code: 'ERR_RENDER_BUSY', error: 'A report render/export job is already in progress.' };
    }
    activeReportRenderJobs += 1;
    try {
      const isFixedPoster = built.query.layout === 'card-16x9' || built.query.layout === 'card-4x5';
      if (format === 'pdf') {
        const renderPdfFn = typeof deps.renderPdfBuffer === 'function'
          ? deps.renderPdfBuffer
          : (opts) => renderReportImagePdfWithTimeout({
            ...opts,
            BrowserWindowCtor: deps.BrowserWindowCtor,
            stateDir: deps.stateDir || null
          });
        dataToWrite = await renderPdfFn({
          html: built.previewHtml,
          widthPx: built.widthPx,
          heightPx: built.heightPx,
          backgroundColor: built.skinBgTop
        });
      } else {
        const renderPngFn = typeof deps.renderPngBuffer === 'function'
          ? deps.renderPngBuffer
          : (opts) => renderPngBufferWithTimeout({
            ...opts,
            BrowserWindowCtor: deps.BrowserWindowCtor,
            stateDir: deps.stateDir || null,
            nativeImage: deps.nativeImage || null
          });
        dataToWrite = await renderPngFn({
          html: built.previewHtml,
          widthPx: built.widthPx,
          heightPx: built.heightPx,
          fixedHeightPx: isFixedPoster ? built.heightPx : null,
          backgroundColor: built.skinBgTop
        });
      }
      writeEncoding = null;
    } catch (err) {
      return { ok: false, code: classifyExportRenderError(err), error: err?.message || `Report ${format} render failed` };
    } finally {
      activeReportRenderJobs = Math.max(0, activeReportRenderJobs - 1);
    }
  }

  await writeExportFileAtomically(targetFilePath, dataToWrite, writeEncoding, { mode: 0o600 });
  const savedFilename = path.basename(String(targetFilePath));
  try {
    lastUsageReportExportDir = path.dirname(String(targetFilePath));
  } catch { }
  const revealToken = issueExportRevealToken(targetFilePath, savedFilename);
  return {
    ok: true,
    format,
    canceled: false,
    savedFilename,
    suggestedFilename,
    revealToken
  };
}

function unregisterMeterIpcHandlers(ipcTarget = ipcMain) {
  if (!ipcTarget) return false;
  const entry = ipcHandlerRegistry.get(ipcTarget);
  if (entry) {
    if (typeof ipcTarget.removeHandler === 'function') {
      for (const channel of entry.handles) {
        try { ipcTarget.removeHandler(channel); } catch { }
      }
    }
    for (const item of entry.listeners) {
      removeEmitterListener(ipcTarget, item.channel, item.listener);
    }
    try { entry.windowDragCtrl?.clearAllSessions?.(); } catch { }
    cleanupHostConfigWatch(entry);
    ipcHandlerRegistry.delete(ipcTarget);
  }
  uninstallNativeContextMenuAugmentHook(ipcTarget);
  if (ipcTarget === ipcMain) {
    registered = false;
  }
  return Boolean(entry);
}

function registerMeterIpcHandlers(ipcTarget, options = {}) {
  if (!ipcTarget) return;
  if (ipcHandlerRegistry.has(ipcTarget)) {
    unregisterMeterIpcHandlers(ipcTarget);
  }
  installNativeContextMenuAugmentHook(ipcTarget);
  const registryEntry = {
    handles: new Set(),
    listeners: [],
    windowDragCtrl: null,
    hostConfigWatcher: null,
    hostConfigWatchTimer: null,
    pluginToggleWatcher: null,
    pluginToggleWatchTimer: null,
    hostConfigDisposed: false
  };
  ipcHandlerRegistry.set(ipcTarget, registryEntry);
  const ipcMain = {
    handle(channel, listener, ...rest) {
      registryEntry.handles.add(channel);
      return ipcTarget.handle(channel, listener, ...rest);
    },
    ...(typeof ipcTarget.on === 'function' ? {
      on(channel, listener, ...rest) {
        registryEntry.listeners.push({ channel, listener });
        return ipcTarget.on(channel, listener, ...rest);
      }
    } : {})
  };

  ipcMain.handle('context-meter:diag-probe', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const rawObj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
      let serialized = '';
      try { serialized = JSON.stringify(rawObj); } catch { serialized = ''; }
      if (serialized.length > 16 * 1024) {
        logDiagnostic('swarm:probe', { truncated: true, bytes: serialized.length, preview: serialized.slice(0, 4096) });
      } else {
        logDiagnostic('swarm:probe', rawObj);
      }
    } catch { }
    return { ok: true };
  });

  ipcMain.handle('context-meter:runtime-info', async (event) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return {
      ok: true,
      ...buildBootBackendPayload()
    };
  });

  ipcMain.handle('context-meter:scan', async (event, id, force) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const fallbackOrigins = getActiveHubWindowOrigins().filter(o => o !== url.origin);
      const collected = await collect(url.origin, id, {
        force: force === true,
        supersedePrevious: true,
        ...senderAuthOpts,
        ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
        allowHostOriginFallback: true,
        fallbackOrigins
      });
      const ccSnap = buildMainCloudCodeContextStatusPayload();
      if (ccSnap && ccSnap.ok && (ccSnap.enabled || ccSnap.customModelsEnabled) && !mainCustomModelsLsAttachedEndpoint) {
        try {
          const proxyObj = getMainCloudCodeProxy();
          if (typeof proxyObj.ensureLanguageServerBound === 'function') {
            void proxyObj.ensureLanguageServerBound().catch(() => {});
          }
        } catch { }
      }
      return {
        ok: true,
        data: {
          ...(collected || {}),
          ...(ccSnap && ccSnap.ok ? { cloudCodeContextStatus: ccSnap } : {})
        }
      };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('context-meter:turn-state', async (event, id, opts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const safeOpts = opts && typeof opts === 'object' ? opts : {};
      return {
        ok: true,
        data: await collectTurnState(url.origin, id, {
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
          ...(safeOpts.force === true ? { force: true } : {}),
          ...(safeOpts.includeTailError === true ? { includeTailError: true } : {})
        })
      };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('context-meter:quota-autostart-action', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-collector').quotaAutoStartAction(payload, { origin: url.origin });
  });

  ipcMain.handle('context-meter:record-task-quota', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safe = payload && typeof payload === 'object' ? payload : {};
      if (JSON.stringify(safe).length > 64 * 1024) return { ok: false, error: 'payload_too_large' };
      const { mergeRendererTaskQuotaObservation } = require('./meter-collector');
      return mergeRendererTaskQuotaObservation(safe);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:sync-daily-usage-compare', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safe = payload && typeof payload === 'object' ? payload : {};
      if (JSON.stringify(safe).length > 512 * 1024) return { ok: false, error: 'payload_too_large' };
      const { syncDailyUsageCompareState } = require('./meter-collector');
      return syncDailyUsageCompareState(safe, { coalesce: true });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:record-calls', async (event, calls) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      let recOpts = {};
      try {
        const { getSharedAccountsManager } = require('./meter-accounts');
        const mgr = getSharedAccountsManager({ origin: url.origin, getLiveOrigins: getActiveHubWindowOrigins, preserveAuthHooks: true });
        recOpts = await resolveRecordCallsAttributionOptions(mgr);
      } catch { }
      const res = typeof recordModelCallsAsync === 'function'
        ? await recordModelCallsAsync(calls, recOpts)
        : recordModelCalls(calls, recOpts);
      if (res && typeof res === 'object') {
        if (res.ok === false) {
          return {
            ok: false,
            error: res.error || '入账失败',
            ...(res.phase ? { phase: res.phase } : {}),
            ...(res.code ? { code: res.code } : {}),
            changed: false
          };
        }
        return { ok: true, changed: !!res.changed };
      }
      return { ok: true, changed: !!res };
    } catch (e) {
      return { ok: false, error: e.message, changed: false };
    }
  });

  ipcMain.handle('context-meter:token-history', async (event, force, knownRevision, knownAccountKey, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const safeReqOpts = (reqOpts && typeof reqOpts === 'object') ? reqOpts : {};
      const includeFullDetails = safeReqOpts.includeFullDetails === true;
      return await getTokenHistoryResponse({
        force: force === true,
        knownRevision,
        knownAccountKey,
        slimDetails: !includeFullDetails,
        includeFullDetails,
        origin: url.origin,
        allowDaemonFallback: isRemoteSenderSession(event?.sender),
        ...senderAuthOpts,
        ...(resolveCsrfToken ? { resolveCsrfToken } : {})
      });
    }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('context-meter:session-timeline', async (event, id, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const opts = options && typeof options === 'object' ? options : {};
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const safeOpts = {
        origin: url.origin,
        force: opts.force === true,
        ...(opts.lightweightFooterOnly === true ? { lightweightFooterOnly: true } : {}),
        ...senderAuthOpts,
        ...(Array.isArray(opts.liveSteps) ? { liveSteps: opts.liveSteps } : {}),
        ...(Array.isArray(opts.liveCalls) ? { liveCalls: opts.liveCalls } : {}),
        ...(Array.isArray(opts.cascadeModelConfigs) ? { cascadeModelConfigs: opts.cascadeModelConfigs } : {}),
        ...(opts.userStatus && typeof opts.userStatus === 'object' ? { userStatus: opts.userStatus } : {})
      };
      const data = await collectSessionTimelineAsync(id, safeOpts);
      return { ok: true, data: { ...(data || {}), backendVersion: PROJECT_VERSION, backendSource: 'electron-ipc' } };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:get-quota-ledger', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-collector').getQuotaLedger(payload, { origin: url.origin });
  });

  ipcMain.handle('context-meter:get-quota', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collector = require('./meter-collector');
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const rendererRpcFetcher = createSenderQuotaRpcFetcher(event, url.origin);
      const isRemoteSender = isRemoteSenderSession(event?.sender);
      const fallbackOrigins = getActiveHubWindowOrigins().filter(o => o !== url.origin);
      const opts = {
        force: options === true || options?.force === true,
        manual: options?.manual === true,
        isBackground: options?.isBackground === true,
        resetKey: typeof options?.resetKey === 'string' ? options.resetKey : '',
        enforceAutoQuotaGate: true,
        allowEmptyCacheRetry: options?.allowEmptyCacheRetry === true,
        allowRecoveryRefresh: options?.allowRecoveryRefresh === true,
        source: typeof options?.source === 'string' ? options.source : undefined,
        expectedAccountScopeKey: typeof options?.expectedAccountScopeKey === 'string' ? options.expectedAccountScopeKey : undefined,
        currentModel: typeof options?.currentModel === 'string' ? options.currentModel : null,
        browsePoolKey: typeof options?.browsePoolKey === 'string' ? options.browsePoolKey : null,
        origin: url.origin,
        backendSource: 'electron-ipc',
        allowDaemonFallback: isRemoteSender,
        ...senderAuthOpts,
        ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
        ...(rendererRpcFetcher ? { rendererRpcFetcher } : {}),
        allowHostOriginFallback: true,
        fallbackOrigins
      };
      const res = await collector.fetchQuotaSnapshotFromHost(opts);
      const { _raw, ...safePayload } = res || {};
      const pluginSettingsNow = typeof collector.getPluginSettings === 'function' ? collector.getPluginSettings() : {};
      const autoQuotaEnabledNow = pluginSettingsNow?.autoQuotaRefreshEnabled !== false;
      const directBackupQueryEnabledNow = pluginSettingsNow?.directBackupAccountQuotaQueryEnabled === true;
      let accountSyncResult = null;
      let syncedAccountsOverview = null;
      try {
        const { getSharedAccountsManager, deriveTrustedAutoSwitchQuotaContext, isNonLiveQuotaCacheResult } = require('./meter-accounts');
        const mgr = getSharedAccountsManager({
          origin: url.origin,
          getLiveOrigins: getActiveHubWindowOrigins,
          isRemoteSender,
          allowDaemonFallback: isRemoteSender,
          allowHostOriginFallback: true,
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
          ...(rendererRpcFetcher ? { rendererRpcFetcher } : {})
        });
        const switchInFlight = Boolean(mgr.isSwitchInFlight?.());
        const isCachedQuota = typeof isNonLiveQuotaCacheResult === 'function' ? isNonLiveQuotaCacheResult(res) : false;
        const isDiscardedOrInvalidIdentity = Boolean(
          res?.staleDiscarded === true ||
          res?.accountIdentityMismatch === true ||
          res?.identityVerified === false ||
          res?.errorKind === 'account_mismatch' ||
          res?.errorKind === 'unverified_account'
        );
        const sourceEmail = (!switchInFlight && !isDiscardedOrInvalidIdentity && !isCachedQuota)
          ? (res?.email || _raw?.planStatus?.email || _raw?.userStatus?.email || _raw?.email || res?.planStatus?.email || null)
          : null;
        const ovBeforeQuotaSync = !switchInFlight ? mgr.getOverviewState?.() : null;
        if (!switchInFlight && !isDiscardedOrInvalidIdentity && !isCachedQuota && sourceEmail && ovBeforeQuotaSync?.pendingRestartTargetEmail) {
          await mgr.detectCurrentActiveAccount();
        }
        const activeDetectedEmail = !switchInFlight
          ? (sourceEmail || (await mgr.detectCurrentActiveAccount())?.email || null)
          : null;
        const trustCtx = deriveTrustedAutoSwitchQuotaContext({
          res,
          raw: _raw,
          activeEmail: activeDetectedEmail
        });
        const shouldSkipAutoSwitchEval = Boolean(
          isDiscardedOrInvalidIdentity ||
          trustCtx.syncState === 'stale_discarded' ||
          trustCtx.syncState === 'account_mismatch' ||
          trustCtx.syncState === 'unverified_account'
        );
        if (!switchInFlight && !shouldSkipAutoSwitchEval && !isCachedQuota && trustCtx.trusted && trustCtx.email && res?.snapshot) {
          mgr.syncActiveHostQuotaSnapshot(res, trustCtx.email);
          syncedAccountsOverview = mgr.getOverviewState();
        }
        const ov = syncedAccountsOverview || mgr.getOverviewState();
        if (!switchInFlight && !shouldSkipAutoSwitchEval && ov.autoSwitch?.enabled) {
          const { buildAutoSwitchRuleSignature } = require('./meter-accounts');
          const requiresClientRestart = isHostVersionAtLeast('2.34.0');
          const autoRestartEnabled = ov.autoSwitch?.autoRestartClient !== false;
          const openWindowCount = countOpenHostWindows();
          const hasRestartApi = typeof app?.relaunch === 'function' && typeof app?.quit === 'function';
          const isGeneratingNow = options?.isGenerating === true;
          const hasUnsavedDraft = options?.hasUnsavedDraft === true;
          const canRestart = requiresClientRestart
            && autoRestartEnabled
            && !isGeneratingNow
            && !hasUnsavedDraft
            && openWindowCount <= 1
            && hasRestartApi;
          const blockedRestartReason = !requiresClientRestart
            ? undefined
            : (!autoRestartEnabled
              ? 'auto_restart_disabled_by_user'
              : (isGeneratingNow
                ? 'generation_in_progress'
                : (hasUnsavedDraft
                  ? 'unsaved_draft_present'
                  : (openWindowCount > 1 ? 'multi_window_open' : (!hasRestartApi ? 'client_restart_requires_idle_window' : undefined)))));
          const expectedActiveEmail = (trustCtx.email || activeDetectedEmail)
            ? String(trustCtx.email || activeDetectedEmail).trim().toLowerCase()
            : null;
          const snapshotRuleSig = buildAutoSwitchRuleSignature(ov.autoSwitch);
          const queryLiveGuardState = async () => {
            if (typeof options?.getLiveGuardState === 'function') {
              try {
                const live = await options.getLiveGuardState();
                if (live && typeof live === 'object') return live;
              } catch { }
            }
            if (event?.sender && !event.sender.isDestroyed?.() && typeof event.sender.executeJavaScript === 'function') {
              try {
                const live = await Promise.race([
                  event.sender.executeJavaScript('window.__AGContextMeter?.getLiveAutoSwitchGuardState?.() || null', true),
                  new Promise(resolve => setTimeout(() => resolve(null), 500))
                ]);
                if (live && typeof live === 'object') return live;
              } catch { }
            }
            return {
              isGenerating: options?.isGenerating === true,
              hasComposerDraft: false,
              hasRuleDraft: options?.hasUnsavedDraft === true
            };
          };
          const evalSyncState = trustCtx.trusted
            ? 'fresh'
            : (trustCtx.syncState && trustCtx.syncState !== 'fresh' ? trustCtx.syncState : 'untrusted');
          accountSyncResult = await mgr.evaluateAutoSwitch({
            activeEmail: expectedActiveEmail,
            activeSnapshot: res?.snapshot || null,
            syncState: evalSyncState,
            autoQuotaEnabled: autoQuotaEnabledNow,
            directBackupAccountQuotaQueryEnabled: directBackupQueryEnabledNow,
            autoQuotaGate: (req) => collector.evaluateSharedAutoQuotaGate({
              manual: false,
              source: req?.source || 'autoswitch_candidate_backfill',
              nowMs: req?.nowMs,
              isBackground: options?.isBackground === true
            }),
            allowLiveCandidateRefresh: autoQuotaEnabledNow && directBackupQueryEnabledNow,
            isGenerating: isGeneratingNow,
            hasUnsavedDraft,
            openWindowCount,
            requiresClientRestart,
            blockedRestartReason,
            preRestartNoticeDelayMs: (options?.preRestartNoticeDelayMs !== null && options?.preRestartNoticeDelayMs !== undefined && typeof options?.preRestartNoticeDelayMs !== 'boolean' && !(typeof options?.preRestartNoticeDelayMs === 'string' && !options.preRestartNoticeDelayMs.trim()) && Number.isFinite(Number(options.preRestartNoticeDelayMs)))
              ? Number(options.preRestartNoticeDelayMs)
              : (event?.sender && typeof event.sender.executeJavaScript === 'function' ? 2000 : 0),
            onBeforeRestartNotice: async (meta) => {
              if (event?.sender && !event.sender.isDestroyed?.()) {
                try {
                  if (typeof event.sender.send === 'function') {
                    event.sender.send('context-meter:auto-switch-notice', { action: 'show', meta });
                  } else if (typeof event.sender.executeJavaScript === 'function') {
                    await event.sender.executeJavaScript(
                      `window.__AGContextMeter?.showAutoSwitchPreRestartNotice?.(${JSON.stringify(meta)})`,
                      true
                    );
                  }
                } catch { }
              }
            },
            onAbortRestartNotice: async (abortInfo) => {
              if (event?.sender && !event.sender.isDestroyed?.()) {
                try {
                  if (typeof event.sender.send === 'function') {
                    event.sender.send('context-meter:auto-switch-notice', { action: 'clear', error: abortInfo?.error || '' });
                  } else if (typeof event.sender.executeJavaScript === 'function') {
                    await event.sender.executeJavaScript(
                      `window.__AGContextMeter?.clearAutoSwitchPreRestartNotice?.(${JSON.stringify(abortInfo?.error || '')})`,
                      true
                    );
                  }
                } catch { }
              }
            },
            preCommitCheck: async ({ phase } = {}) => {
              const latestOv = mgr.getOverviewState();
              if (!latestOv?.autoSwitch?.enabled) {
                return { ok: false, deferred: true, reason: 'auto_switch_disabled', error: '自动切号已被关闭，取消切换' };
              }
              const latestRuleSig = buildAutoSwitchRuleSignature(latestOv.autoSwitch);
              if (latestRuleSig !== snapshotRuleSig) {
                return { ok: false, deferred: true, reason: 'rule_changed_before_commit', error: '自动切号规则已变更，已中止旧切换并回滚' };
              }
              if (expectedActiveEmail && latestOv.activeAccountEmail && String(latestOv.activeAccountEmail).trim().toLowerCase() !== expectedActiveEmail) {
                return { ok: false, deferred: true, reason: 'active_account_changed', error: '当前激活账号已发生变化，取消旧上下文切换' };
              }
              const latestWinCount = countOpenHostWindows();
              if (latestWinCount > 1) {
                return { ok: false, deferred: true, reason: 'multi_window_open', error: '检测到新打开的 Antigravity 窗口，已延后切号与重启' };
              }
              const liveGuard = await queryLiveGuardState();
              if (liveGuard?.isGenerating === true) {
                return { ok: false, deferred: true, reason: 'generation_in_progress', error: phase === 'before_restart' ? '会话开始生成，已中止并回滚本次切换' : '当前有会话正在生成，已延后自动切号' };
              }
              if (liveGuard?.hasComposerDraft === true || liveGuard?.hasRuleDraft === true) {
                return { ok: false, deferred: true, reason: 'unsaved_draft_present', error: '检测到未发送的聊天草稿或未保存规则，已延后自动切号并回滚' };
              }
              return { ok: true };
            },
            restartClient: canRestart ? () => handleRestartHost(event) : undefined
          });
          if (accountSyncResult && typeof accountSyncResult === 'object') {
            accountSyncResult.overview = mgr.getOverviewState();
          }
        }
      } catch { }
      return { ok: true, data: safePayload, accountSyncResult, ...(syncedAccountsOverview ? { accountsOverview: syncedAccountsOverview } : {}) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:connector-names', event => {
    if (!isLocalMainFrameSender(event)) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-storage').getConnectorNames();
  });

  ipcMain.handle('context-meter:project-memory', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url || isRemoteSenderSession(event.sender)) return { ok: false, code: 'no-project' };
    return require('./meter-collector').projectMemoryRequest(url.origin, payload, {
      ...buildSenderOriginAuthOptions(event, url.origin), resolveCsrfToken: createSenderCsrfResolver(event, url.origin),
      projectMemoryLocal: true
    });
  });
  ipcMain.handle('context-meter:personal-instructions', (event, request) => {
    if (!isLocalMainFrameSender(event)) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-storage').personalInstructions(request);
  });

  ipcMain.handle('context-meter:get-settings', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safeOpts = typeof stripClientSettingsPathOverrides === 'function'
        ? stripClientSettingsPathOverrides(options)
        : (options || {});
      const settingsRes = getPluginSettings(safeOpts);
      try {
        const localApiMod = require('./local-api');
        const themeCfg = typeof localApiMod.readHostThemeConfigAsync === 'function'
          ? await localApiMod.readHostThemeConfigAsync()
          : localApiMod.readHostThemeConfig();
        if (themeCfg && themeCfg.ok && settingsRes && typeof settingsRes === 'object') {
          settingsRes.hostThemeConfig = themeCfg;
        }
      } catch { }
      return settingsRes;
    }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('context-meter:save-settings', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const safePayload = typeof stripClientSettingsPathOverrides === 'function'
      ? stripClientSettingsPathOverrides(payload)
      : (payload || {});
    const writeTask = (async () => {
      const out = typeof savePluginSettingsAsync === 'function'
        ? await savePluginSettingsAsync(safePayload)
        : savePluginSettings(safePayload);
      const shouldSync = Boolean(
        out
        && out.ok !== false
        && out.skipped !== true
        && !(out.sessionStatusOnly === true && out.syncRelevant === false)
      );
      if (shouldSync) {
        notifyConfigChangedQuietly(options);
      }
      if (
        safePayload?.lsHealthWatchdogEnabled === false
        || safePayload?.uiPreferences?.lsHealthWatchdogEnabled === false
        || out?.lsHealthWatchdogEnabled === false
      ) {
        clearAllActiveLsHealthAlerts('watchdog_disabled');
      }
      return out;
    })();
    inFlightSaveSettingsWrites.add(writeTask);
    try { return await writeTask; }
    catch (e) { return { ok: false, error: e.message }; }
    finally { inFlightSaveSettingsWrites.delete(writeTask); }
  });

  ipcMain.handle('context-meter:star-badge-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safeOpts = {
        force: Boolean(options && options.force === true),
        offlineOnly: Boolean(options && options.offlineOnly === true)
      };
      return await getStarBadgeStatusAsync(safeOpts);
    } catch (e) {
      return { ok: false, degraded: true, error: e?.message || 'star_badge_status_failed' };
    }
  });

  ipcMain.handle('context-meter:star-badge-verify', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safePayload = {
        username: typeof payload === 'string' ? payload : String(payload?.username || ''),
        oneClick: Boolean(payload && typeof payload === 'object' && payload.oneClick === true),
        activateTheme: Boolean(payload && typeof payload === 'object' && payload.activateTheme === true)
      };
      return await verifyStarBadgeAsync(safePayload);
    } catch (e) {
      return { ok: false, reason: 'network_error', error: e?.message || 'star_badge_verify_failed' };
    }
  });

  ipcMain.handle('context-meter:community-submit-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const safeOpts = {
        force: Boolean(options && typeof options === 'object' && options.force === true)
      };
      return await getCommunitySubmitCapability(safeOpts);
    } catch (e) {
      return { ok: false, ghAvailable: false, ghAuthenticated: false, ghLogin: '', hasSavedToken: false, error: e?.message || 'community_status_failed' };
    }
  });

  ipcMain.handle('context-meter:community-submit-issue', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await submitCommunityIssue({
        title: typeof p.title === 'string' ? p.title : '',
        category: typeof p.category === 'string' ? p.category : 'feedback',
        body: typeof p.body === 'string' ? p.body : '',
        ...(typeof p.includeEnv === 'boolean' ? { includeEnv: p.includeEnv } : {}),
        ...(p.minimalTitleOnly === true ? { minimalTitleOnly: true } : {}),
        ...(typeof p.allowEmptyBody === 'boolean' ? { allowEmptyBody: p.allowEmptyBody } : {}),
        ...(p.requireBody === true ? { requireBody: true } : {}),
        runtimeMeta: (p.runtimeMeta && typeof p.runtimeMeta === 'object') ? p.runtimeMeta : {},
        githubToken: typeof p.githubToken === 'string' ? p.githubToken : '',
        saveToken: p.saveToken === true,
        clearSavedToken: p.clearSavedToken === true
      });
    } catch (e) {
      return { ok: false, fallbackWeb: true, reason: 'ipc_submit_failed', message: e?.message || 'community_issue_failed' };
    }
  });

  ipcMain.handle('context-meter:community-submit-pr', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await submitCommunityPr({
        title: typeof p.title === 'string' ? p.title : '',
        head: typeof p.head === 'string' ? p.head : '',
        base: typeof p.base === 'string' ? p.base : 'main',
        body: typeof p.body === 'string' ? p.body : '',
        checklistConfirmed: p.checklistConfirmed !== false && p.appendChecklist !== false,
        runtimeMeta: (p.runtimeMeta && typeof p.runtimeMeta === 'object') ? p.runtimeMeta : {},
        githubToken: typeof p.githubToken === 'string' ? p.githubToken : '',
        saveToken: p.saveToken === true,
        clearSavedToken: p.clearSavedToken === true
      });
    } catch (e) {
      return { ok: false, fallbackWeb: true, reason: 'ipc_submit_failed', message: e?.message || 'community_pr_failed' };
    }
  });

  ipcMain.handle('context-meter:community-auth-start', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await startGithubBrowserAuth({
        force: p.force === true,
        preferEngine: typeof p.preferEngine === 'string' ? p.preferEngine : 'auto',
        autoOpenBrowser: p.autoOpenBrowser === true
      });
    } catch (e) {
      return { ok: false, fallbackManual: true, reason: 'ipc_auth_start_failed', message: e?.message || 'community_auth_start_failed' };
    }
  });

  ipcMain.handle('context-meter:community-auth-poll', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await pollGithubBrowserAuth({
        sessionId: typeof p.sessionId === 'string' ? p.sessionId : ''
      });
    } catch (e) {
      return { ok: false, status: 'error', reason: 'ipc_auth_poll_failed', message: e?.message || 'community_auth_poll_failed' };
    }
  });

  ipcMain.handle('context-meter:community-auth-cancel', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return cancelGithubBrowserAuth({
        sessionId: typeof p.sessionId === 'string' ? p.sessionId : ''
      });
    } catch (e) {
      return { ok: false, error: e?.message || 'community_auth_cancel_failed' };
    }
  });

  ipcMain.handle('context-meter:community-auth-disconnect', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return disconnectGithubBrowserAuth({
        clearPat: p.clearPat !== false
      });
    } catch (e) {
      return { ok: false, error: e?.message || 'community_auth_disconnect_failed' };
    }
  });

  ipcMain.handle('context-meter:community-lounge-feed', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await fetchCommunityLoungeFeed(
        {
          mode: typeof p.mode === 'string' ? p.mode : undefined,
          state: typeof p.state === 'string' ? p.state : undefined,
          number: p.number,
          force: p.force === true,
          fullReload: p.fullReload === true,
          limit: p.limit,
          perPage: p.perPage
        },
        {
          readSavedToken: () => {
            try { return getPluginSettings()?.uiPreferences?.communityGithubPat || ''; } catch { return ''; }
          }
        }
      );
    } catch (e) {
      return { ok: false, issueNumber: 161, comments: [], error: e?.message || 'community_lounge_feed_failed' };
    }
  });

  ipcMain.handle('context-meter:community-lounge-comment', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await submitCommunityLoungeComment(
        {
          ...(typeof p.action === 'string' && p.action.trim() ? { action: p.action.trim() } : {}),
          ...(typeof p.targetType === 'string' && p.targetType.trim() ? { targetType: p.targetType.trim() } : {}),
          ...(p.commentId !== undefined ? { commentId: p.commentId } : {}),
          ...(typeof p.content === 'string' ? { content: p.content } : {}),
          number: p.number,
          body: typeof p.body === 'string' ? p.body : '',
          githubToken: typeof p.githubToken === 'string' ? p.githubToken : ''
        },
        {
          readSavedToken: () => {
            try { return getPluginSettings()?.uiPreferences?.communityGithubPat || ''; } catch { return ''; }
          }
        }
      );
    } catch (e) {
      return { ok: false, reason: 'ipc_comment_failed', message: e?.message || 'community_lounge_comment_failed' };
    }
  });

  ipcMain.handle('context-meter:community-upload-image', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const p = (payload && typeof payload === 'object') ? payload : {};
      return await uploadCommunityImage(
        {
          ...(typeof p.dataBase64 === 'string' ? { dataBase64: p.dataBase64 } : {}),
          ...(typeof p.dataUrl === 'string' ? { dataUrl: p.dataUrl } : {}),
          ...(typeof p.fileName === 'string' ? { fileName: p.fileName } : {}),
          ...(typeof p.altText === 'string' ? { altText: p.altText } : {}),
          ...(typeof p.githubToken === 'string' ? { githubToken: p.githubToken } : {})
        },
        {
          readSavedToken: () => {
            try { return getPluginSettings()?.uiPreferences?.communityGithubPat || ''; } catch { return ''; }
          }
        }
      );
    } catch (e) {
      return { ok: false, errorCode: 'ipc_upload_failed', error: e?.message || 'community_upload_image_failed' };
    }
  });

  ipcMain.handle('context-meter:launch-cli', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const targetWin = resolveTargetWindow(event.sender);
      let ownerHwndStr = '0';
      let hostBounds = null;
      if (targetWin && !targetWin.isDestroyed()) {
        try {
          const buf = targetWin.getNativeWindowHandle();
          if (buf && buf.length >= 8) {
            ownerHwndStr = buf.readBigInt64LE(0).toString();
          } else if (buf && buf.length >= 4) {
            ownerHwndStr = buf.readInt32LE(0).toString();
          }
        } catch { }
        try {
          hostBounds = targetWin.getBounds();
        } catch { }
      }
      const res = await launchCliSession({
        ...options,
        ownerHwnd: ownerHwndStr,
        hostBounds
      }, ownerHwndStr);

      try {
        console.log('[AntigravityContextMeter:CLI] launch-cli result:', JSON.stringify({
          ok: res?.ok,
          terminalSpawned: res?.terminalSpawned,
          cliAlive: res?.cliAlive,
          isCentered: res?.isCentered,
          isForeground: res?.isForeground,
          pid: res?.pid,
          runtimeInfo: res?.runtimeInfo,
          telemetry: res?.telemetry
        }));
      } catch { }

      return res;
    }
    catch (e) {
      console.error('[AntigravityContextMeter:CLI] launch-cli exception:', e);
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:sync-overlay', async (event, options) => {
    if (!isLocalMainFrameSender(event)) {
      return { ok: false, rejected: 'non_main_frame' };
    }
    try {
      const targetWin = resolveTargetWindow(event.sender);
      if (!targetWin || targetWin.isDestroyed?.()) return { ok: false };
      if (process.platform === 'win32') {
        try {
          if (typeof targetWin.setMenuBarVisibility === 'function' && (typeof targetWin.isMenuBarVisible !== 'function' || targetWin.isMenuBarVisible() !== false)) {
            targetWin.setMenuBarVisibility(false);
          }
          if (targetWin.autoHideMenuBar !== true) {
            targetWin.autoHideMenuBar = true;
          }
        } catch { }
        syncWin11WindowFrameBorder(targetWin, {
          color: typeof options?.frameColor === 'string' && /^#[0-9a-f]{6}$/i.test(options.frameColor)
            ? options.frameColor
            : (typeof options?.color === 'string' && /^#[0-9a-f]{6}$/i.test(options.color) ? options.color : ''),
          isDark: typeof options?.isDark === 'boolean' ? options.isDark : undefined,
          themeMode: typeof options?.themeMode === 'string' ? options.themeMode : undefined
        });
      }
      if (isWindowUsingCustomControls(targetWin, options) || typeof targetWin.setTitleBarOverlay !== 'function') {
        return { ok: true, customWindowControls: isWindowUsingCustomControls(targetWin, options) };
      }
      const patch = {};
      if (options && typeof options.color === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(options.color.trim())) {
        patch.color = options.color.trim();
      }
      if (options && typeof options.symbolColor === 'string') patch.symbolColor = options.symbolColor;
      const rawHeight = options?.height ?? options?.heightCssPx;
      if (options && Number.isFinite(Number(rawHeight)) && Number(rawHeight) >= 24) {
        patch.height = Math.max(26, Math.min(32, Math.round(Number(rawHeight))));
      } else {
        patch.height = 30;
      }
      targetWin.setTitleBarOverlay(patch);
      return { ok: true, patch };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:check-update', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try { return await checkUpdateAsync(options || {}); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('context-meter:apply-update', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const updateRes = await applyUpdateAsync({
        version: typeof options?.version === 'string' ? options.version : undefined,
        allowBetaUpdates: typeof options?.allowBetaUpdates === 'boolean' ? options.allowBetaUpdates : undefined,
        diskOnly: true
      });
      if (updateRes && updateRes.ok && (updateRes.deferredOnExit || updateRes.stagedForRestart)) {
        deferredAsarUpdateHelperDispatched = false;
      }
      return updateRes.ok ? { ...updateRes, restartRequired: true } : updateRes;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:open-external', async (event, targetUrl) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    if (typeof targetUrl !== 'string' || /[\r\n\t\x00-\x1f\x7f]/.test(targetUrl) || !isValidExternalUrl(targetUrl)) {
      return { ok: false, error: '仅允许打开官方白名单链接（GitHub 仓库或作者署名主页）' };
    }
    if (isMainExternalOpenBlockedInTestMode()) {
      return { ok: false, blockedInTestMode: true, url: targetUrl, error: 'Blocked external browser launch in test mode' };
    }
    try {
      const { shell } = require('electron');
      await shell.openExternal(targetUrl);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:context-unlock-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      return { ok: true, data: await getContextUnlockStatus(undefined, options || {}) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:context-unlock-apply', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const opts = (options && typeof options === 'object') ? { ...options } : {};
      if (opts.syncConfigFiles === undefined && !opts.backupDir) opts.syncConfigFiles = true;
      return await applyContextUnlockAsync(opts);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:context-unlock-restore', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const opts = (options && typeof options === 'object') ? { ...options } : {};
      if (opts.syncConfigFiles === undefined && !opts.backupDir) opts.syncConfigFiles = true;
      return await restoreContextUnlockAsync(opts);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:rehydrate-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getRehydrateStatusAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      return { ok: true, data: await getRehydrateStatusAsync(sanitizeRehydrateRendererOptions(options, 'status')) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:rehydrate-apply', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { applyRehydrateAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      const res = await applyRehydrateAsync(sanitizeRehydrateRendererOptions(reqOpts, 'apply'));
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:rehydrate-disable', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { disableRehydrateAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      const res = await disableRehydrateAsync(sanitizeRehydrateRendererOptions(reqOpts, 'disable'));
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:rehydrate-restore', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { restoreRehydrateAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      const res = await restoreRehydrateAsync(sanitizeRehydrateRendererOptions(reqOpts, 'restore'));
      if (res && res.ok && res.changed !== false && res.skippedUnmanaged !== true) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:rehydrate-install-python', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { installPythonRuntimeAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      return await installPythonRuntimeAsync(sanitizeRehydrateRendererOptions(options, 'install-python'));
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:anti-silence-nudge-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getAntiSilenceNudgeStatusAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      return { ok: true, data: await getAntiSilenceNudgeStatusAsync(sanitizeRehydrateRendererOptions(options, 'status')) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:anti-silence-nudge-apply', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { applyAntiSilenceNudgeAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      const res = await applyAntiSilenceNudgeAsync(sanitizeRehydrateRendererOptions(reqOpts, 'apply'));
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:anti-silence-nudge-disable', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { disableAntiSilenceNudgeAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      const res = await disableAntiSilenceNudgeAsync(sanitizeRehydrateRendererOptions(reqOpts, 'disable'));
      if (res && res.ok && res.changed !== false && res.skippedUnmanaged !== true) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:translate-work-steps', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { translateWorkStepsBatchAsync } = require('./meter-step-translator');
      const safePayload = {
        texts: Array.isArray(payload?.texts) ? payload.texts.slice(0, 24) : [],
        targetLang: typeof payload?.targetLang === 'string' ? payload.targetLang : 'zh-CN'
      };
      return await translateWorkStepsBatchAsync(safePayload);
    } catch (e) {
      return { ok: false, translations: {}, source: 'unavailable', error: e.message };
    }
  });

  ipcMain.handle('context-meter:sync-work-steps-rule', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { syncWorkStepsGeminiRuleAsync, sanitizeRehydrateRendererOptions } = require('./meter-rehydrate');
      return await syncWorkStepsGeminiRuleAsync(sanitizeRehydrateRendererOptions(payload, 'work-steps'));
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:visual-explain-config', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const isWrite = Boolean(payload && typeof payload === 'object' && !Array.isArray(payload) && Object.keys(payload).length > 0);
    const res = await require('./meter-rehydrate').handleVisualExplainConfig(payload);
    if (isWrite && res && res.ok && res.changed !== false) {
      notifyConfigChangedQuietly(options);
    }
    return res;
  });

  ipcMain.handle('context-meter:visual-explain-env', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-rehydrate').handleVisualExplainEnv(payload);
  });

  ipcMain.handle('context-meter:autoguard-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getAutoGuardStatusAsync, sanitizeAutoGuardRendererOptions } = require('./meter-autoguard');
      return { ok: true, data: await getAutoGuardStatusAsync(sanitizeAutoGuardRendererOptions(options, 'status')) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:autoguard-apply', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { applyAutoGuardAsync, sanitizeAutoGuardRendererOptions } = require('./meter-autoguard');
      const res = await applyAutoGuardAsync(sanitizeAutoGuardRendererOptions(reqOpts, 'apply'));
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:autoguard-disable', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { disableAutoGuardAsync, sanitizeAutoGuardRendererOptions } = require('./meter-autoguard');
      const res = await disableAutoGuardAsync(sanitizeAutoGuardRendererOptions(reqOpts, 'disable'));
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:autoguard-restore', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { restoreAutoGuardAsync, sanitizeAutoGuardRendererOptions } = require('./meter-autoguard');
      const res = await restoreAutoGuardAsync(sanitizeAutoGuardRendererOptions(reqOpts, 'restore'));
      if (res && res.ok && res.changed !== false && res.skippedUnmanaged !== true) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:restart-host', handleRestartHost);

  let lastBroadcastPluginToggleEnabled = null;
  const broadcastPluginToggleStateToOpenWindows = (nextState) => {
    const sent = broadcastPluginToggleStateToOpenWindowsTop(nextState);
    if (nextState && typeof nextState === 'object' && typeof nextState.enabled === 'boolean') {
      lastBroadcastPluginToggleEnabled = nextState.enabled;
    }
    return sent;
  };

  ipcMain.handle('context-meter:get-plugin-state', async (event, opts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { readOfficialPluginEnabledState } = require('./host-guard');
      const stateRes = readOfficialPluginEnabledState({
        configPath: typeof opts?.configPath === 'string' ? opts.configPath : undefined
      });
      if (stateRes && typeof stateRes.enabled === 'boolean' && lastBroadcastPluginToggleEnabled !== null && stateRes.enabled !== lastBroadcastPluginToggleEnabled) {
        broadcastPluginToggleStateToOpenWindows(stateRes);
      } else if (stateRes && typeof stateRes.enabled === 'boolean' && lastBroadcastPluginToggleEnabled === null) {
        lastBroadcastPluginToggleEnabled = stateRes.enabled;
      }
      return stateRes;
    } catch (e) {
      let fallbackName = 'context-viewer';
      try { fallbackName = require('./host-guard').resolveSelfPluginName(); } catch { }
      return { ok: true, pluginName: fallbackName, enabled: true, explicit: false, error: e?.message || String(e) };
    }
  });

  try {
    const watchOptsPlugin = (options && typeof options === 'object') ? options : {};
    const shouldWatchPluginToggle = (
      watchOptsPlugin.watchPluginToggle === true
      || process.env.AG_METER_TEST_MODE !== '1'
    );
    if (shouldWatchPluginToggle) {
      const { readOfficialPluginEnabledState } = require('./host-guard');
      const initPluginState = readOfficialPluginEnabledState({
        configPath: typeof watchOptsPlugin.pluginConfigPath === 'string' ? watchOptsPlugin.pluginConfigPath : undefined
      });
      if (initPluginState && typeof initPluginState.enabled === 'boolean') {
        lastBroadcastPluginToggleEnabled = initPluginState.enabled;
      }
      const pluginCfgPath = initPluginState?.configPath;
      const pluginCfgDir = pluginCfgPath ? path.dirname(pluginCfgPath) : '';
      const pluginCfgBase = pluginCfgPath ? path.basename(pluginCfgPath).toLowerCase() : '';
      const watchFn = typeof watchOptsPlugin.watchFs === 'function' ? watchOptsPlugin.watchFs : fs.watch;
      if (pluginCfgDir && (typeof watchOptsPlugin.watchFs === 'function' || fs.existsSync(pluginCfgDir))) {
        const pWatcher = watchFn(pluginCfgDir, { persistent: false }, (_evt, filename) => {
          if (registryEntry.hostConfigDisposed) return;
          if (filename && pluginCfgBase && String(filename).toLowerCase() !== pluginCfgBase) return;
          if (registryEntry.pluginToggleWatchTimer) {
            clearTimeout(registryEntry.pluginToggleWatchTimer);
            registryEntry.pluginToggleWatchTimer = null;
          }
          const timer = setTimeout(() => {
            if (registryEntry.pluginToggleWatchTimer === timer) registryEntry.pluginToggleWatchTimer = null;
            if (registryEntry.hostConfigDisposed) return;
            try {
              const latest = readOfficialPluginEnabledState({ configPath: pluginCfgPath, bypassCache: true });
              if (latest && typeof latest.enabled === 'boolean' && latest.enabled !== lastBroadcastPluginToggleEnabled) {
                broadcastPluginToggleStateToOpenWindows(latest);
              }
            } catch { }
          }, 120);
          if (typeof timer.unref === 'function') timer.unref();
          registryEntry.pluginToggleWatchTimer = timer;
        });
        registryEntry.pluginToggleWatcher = pWatcher || null;
        pWatcher?.on?.('error', () => {});
      }
    }
  } catch { }

  if (typeof ipcMain.on === 'function') {
    ipcMain.on('context-meter:get-chinese-config-sync', (event) => {
      const url = isLocalMainFrameSender(event);
      if (!url) {
        event.returnValue = { enabled: false, language: 'en', brandTitle: 'english', resolved: false };
        return;
      }
      try {
        event.returnValue = readChineseConfigBridgeThrottled();
      } catch (e) {
        event.returnValue = { enabled: false, language: 'en', brandTitle: 'english', resolved: false };
      }
    });
  }

  ipcMain.handle('context-meter:enhance-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getEnhanceStatusAsync } = require('./meter-enhance');
      return { ok: true, data: await getEnhanceStatusAsync(options && typeof options === 'object' ? options : {}) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:enhance-apply', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { applyEnhancePatchAsync } = require('./meter-enhance');
      const res = await applyEnhancePatchAsync(payload && typeof payload === 'object' ? payload : {});
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:enhance-restore', async (event, reqOpts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { restoreAllEnhanceAsync } = require('./meter-enhance');
      const res = await restoreAllEnhanceAsync(reqOpts && typeof reqOpts === 'object' ? reqOpts : {});
      if (res && res.ok && res.changed !== false) {
        notifyConfigChangedQuietly(options);
      }
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:restart-language-servers', async (event, opts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const reqOpts = opts && typeof opts === 'object' ? opts : {};
      if (reqOpts.includeCli === true) {
        return await restartLanguageServersWithCliGuard({
          includeCli: true,
          senderOrigin: url.origin,
          wc: event?.sender || null
        });
      }
      return await restartCurrentHostLanguageServer({
        includeCli: false,
        onlyCurrentHostChildren: true,
        senderOrigin: url.origin,
        wc: event?.sender || null
      });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:ls-health-alert-state', async (event) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const alerts = getActiveLsHealthAlerts({ wcId: event?.sender?.id ?? null });
    return { ok: true, alert: alerts[0] || null, alerts };
  });

  ipcMain.handle('context-meter:check-ls-health', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      if (!isLsHealthWatchdogEnabledInSettings()) {
        return { ok: true, state: 'disabled', disabled: true, unresponsive: false };
      }
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      return await checkLanguageServerHealthAndSilentHang(
        url.origin,
        payload && typeof payload === 'object' ? payload : {},
        {
          wc: event?.sender || null,
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {})
        }
      );
    } catch (e) {
      return { ok: false, state: 'error', error: sanitizeDiagnosticString(String(e?.message || 'check_ls_health_failed'), { redactPii: true }) };
    }
  });

  ipcMain.handle('context-meter:abort-stalled-subagent', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      return await abortStalledSubagent(
        url.origin,
        payload && typeof payload === 'object' ? payload : {},
        {
          wc: event?.sender || null,
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {})
        }
      );
    } catch (e) {
      return { ok: false, code: 'ABORT_SUBAGENT_ERROR', error: sanitizeDiagnosticString(String(e?.message || 'abort_stalled_subagent_failed'), { redactPii: true }) };
    }
  });

  ipcMain.handle('context-meter:ls-health-alert-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      return handleLsHealthAlertAction(
        payload && typeof payload === 'object' ? payload : {},
        { wc: event?.sender || null, wcId: event?.sender?.id ?? null }
      );
    } catch (e) {
      return { ok: false, error: sanitizeDiagnosticString(String(e?.message || 'ls_health_alert_action_failed'), { redactPii: true }) };
    }
  });

  ipcMain.handle('context-meter:verify-pending-send', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      return await verifyPendingSendOnOrigin(
        url.origin,
        payload && typeof payload === 'object' ? payload : {},
        {
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {})
        }
      );
    } catch (e) {
      return { ok: false, status: 'unknown', error: sanitizeDiagnosticString(String(e?.message || 'verify_pending_send_failed'), { redactPii: true }) };
    }
  });

  ipcMain.handle('context-meter:session-recovery-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      return await handleSessionRecoveryAction(
        payload && typeof payload === 'object' ? payload : {},
        { wcId: event?.sender?.id ?? null }
      );
    } catch (e) {
      return { ok: false, error: sanitizeDiagnosticString(String(e?.message || 'session_recovery_failed'), { redactPii: true }) };
    }
  });

  ipcMain.handle('context-meter:modules-status', handleModulesStatus);
  ipcMain.handle('context-meter:toggle-module', async (event, name, enable, modOpts) => {
    const out = await handleToggleModule(event, name, enable, {
      language: modOpts?.language,
      brandTitle: modOpts?.brandTitle,
      proxyUrl: modOpts?.proxyUrl,
      bypassList: modOpts?.bypassList,
      asarPath: modOpts?.asarPath
    });
    if (out && out.ok) {
      notifyConfigChangedQuietly(options);
    }
    return out;
  });

  ipcMain.handle('context-meter:test-proxy', async (event, proxyUrl) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { testProxyHealth } = require('./modules-config');
      const report = await testProxyHealth(proxyUrl);
      return { ok: true, data: report };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:accounts-overview', async (event) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getSharedAccountsManager } = require('./meter-accounts');
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const rendererRpcFetcher = createSenderQuotaRpcFetcher(event, url.origin);
      const isRemoteSender = isRemoteSenderSession(event?.sender);
      const mgr = getSharedAccountsManager({
        origin: url.origin,
        getLiveOrigins: getActiveHubWindowOrigins,
        isRemoteSender,
        allowDaemonFallback: isRemoteSender,
        allowHostOriginFallback: true,
        ...senderAuthOpts,
        ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
        ...(rendererRpcFetcher ? { rendererRpcFetcher } : {})
      });
      await mgr.detectCurrentActiveAccount();
      if (typeof mgr.hydrateMissingAvatars === 'function') {
        void mgr.hydrateMissingAvatars({ limit: 4, allowRemoteFetch: false }).catch(() => { });
      }
      const overviewState = mgr.getOverviewState();
      let accountUsageByScope = {};
      try {
        const collector = require('./meter-collector');
        if (typeof collector.computeAccountApiUsageSummary === 'function') {
          accountUsageByScope = collector.computeAccountApiUsageSummary(overviewState.accounts || []);
        }
      } catch { }
      return {
        ...overviewState,
        accountUsageByScope,
        openWindowCount: Math.max(1, getActiveHubWindowOrigins().length)
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:accounts-action', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collector = require('./meter-collector');
      const { getSharedAccountsManager, dispatchAccountsAction, openExternalUrlWithOsFallback } = require('./meter-accounts');
      const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
      const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
      const rendererRpcFetcher = createSenderQuotaRpcFetcher(event, url.origin);
      const isRemoteSender = isRemoteSenderSession(event?.sender);
      const fallbackOrigins = getActiveHubWindowOrigins().filter(o => o !== url.origin);
      const mgr = getSharedAccountsManager({
        origin: url.origin,
        getLiveOrigins: getActiveHubWindowOrigins,
        isRemoteSender,
        allowDaemonFallback: isRemoteSender,
        allowHostOriginFallback: true,
        ...senderAuthOpts,
        ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
        ...(rendererRpcFetcher ? { rendererRpcFetcher } : {})
      });
      const openWindowCount = Math.max(1, getActiveHubWindowOrigins().length);
      const requiresClientRestart = isHostVersionAtLeast('2.34.0');
      const hasRestartApi = typeof app?.relaunch === 'function' && typeof app?.quit === 'function';
      const deferRestart = payload?.deferRestart === true;
      const canAutoRestart = Boolean(requiresClientRestart && hasRestartApi);
      const restartClient = (!deferRestart && canAutoRestart)
        ? () => handleRestartHost(event)
        : undefined;
      const openExternal = (targetUrl) => {
        const isRealElectronRuntime = Boolean(process.versions?.electron);
        const effectiveShell = (isRealElectronRuntime && isMainExternalOpenBlockedInTestMode()) ? null : shell;
        if (effectiveShell && typeof effectiveShell.openExternal === 'function') {
          return effectiveShell.openExternal(targetUrl);
        }
        return openExternalUrlWithOsFallback(targetUrl);
      };
      return await dispatchAccountsAction(mgr, payload || {}, {
        openExternal,
        restartClient,
        requiresClientRestart,
        canAutoRestart,
        deferRestart,
        allowManualRestartPending: true,
        persistOnVerifyMismatch: payload?.persistOnVerifyMismatch !== false,
        fetchActiveHostSnapshot: async ({ force, manual, accountScopeKey }) => collector.fetchQuotaSnapshotFromHost({
          origin: url.origin,
          force: Boolean(force),
          manual: manual !== false,
          source: manual !== false ? 'manual_account_refresh' : 'auto_poll',
          allowDaemonFallback: isRemoteSender,
          allowHostOriginFallback: true,
          fallbackOrigins,
          ...(accountScopeKey ? { expectedAccountScopeKey: accountScopeKey } : {}),
          ...senderAuthOpts,
          ...(resolveCsrfToken ? { resolveCsrfToken } : {}),
          ...(rendererRpcFetcher ? { rendererRpcFetcher } : {})
        }),
        openWindowCount
      });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:sync-pricing', async (event, opts) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      return await syncPricingCatalogAsync({ force: opts?.force !== false });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:open-dashboard-browser', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { startCliUiServer } = require('./meter-cli-ui');
      const rawSid = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : '';
      const cleanSid = (rawSid && !/[/\\]|\.\./.test(rawSid)) ? rawSid : '';
      const rawSrc = typeof payload?.source === 'string' ? payload.source.trim().toLowerCase() : 'desktop';
      const cleanSrc = (rawSrc === 'cli' || rawSrc === 'desktop') ? rawSrc : 'desktop';
      const shouldOpenExternal = payload?.openExternal === true && !isMainExternalOpenBlockedInTestMode();
      const srv = await startCliUiServer({
        open: false,
        sessionId: cleanSid || undefined,
        source: cleanSid ? cleanSrc : undefined
      });
      const baseUrl = srv.baseUrl || srv.url || `http://127.0.0.1:${srv.port || 56780}`;
      const dashboardUrl = cleanSid
        ? `${baseUrl}/?sessionId=${encodeURIComponent(cleanSid)}&source=${encodeURIComponent(cleanSrc)}`
        : baseUrl;
      if (shouldOpenExternal) {
        const { shell } = require('electron');
        if (shell && typeof shell.openExternal === 'function') {
          await shell.openExternal(dashboardUrl);
        }
      }
      return {
        ok: true,
        baseUrl,
        url: dashboardUrl,
        port: srv.port,
        pid: srv.pid,
        sessionId: cleanSid || null,
        source: cleanSrc,
        openedExternal: shouldOpenExternal
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:host-guard-status', async (event, options) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getHostGuardOverview } = require('./host-guard');
      return getHostGuardOverview(options || {});
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:host-guard-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const action = String(payload?.action || '').trim().toLowerCase();
      const { enableHostGuard, disableHostGuard, getHostGuardOverview } = require('./host-guard');
      const { recoverHostInstallation } = require('./host-recovery');
      if (action === 'enable') {
        const res = await enableHostGuard({
          asarPath: typeof payload?.asarPath === 'string' ? payload.asarPath : undefined,
          port: payload?.port ? Number(payload.port) : undefined,
          liveOnly: Boolean(payload?.liveOnly)
        });
        if (res && res.ok && res.changed !== false) {
          notifyConfigChangedQuietly(options);
        }
        return res;
      }
      if (action === 'disable') {
        const res = await disableHostGuard({
          asarPath: typeof payload?.asarPath === 'string' ? payload.asarPath : undefined
        });
        if (res && res.ok && res.changed !== false) {
          notifyConfigChangedQuietly(options);
        }
        return res;
      }
      if (action === 'recover') {
        const rec = await recoverHostInstallation({
          asarPath: typeof payload?.asarPath === 'string' ? payload.asarPath : undefined,
          noHotInject: true
        });
        if (rec && rec.ok && rec.changed !== false) {
          notifyConfigChangedQuietly(options);
        }
        return { ...rec, overview: getHostGuardOverview({}) };
      }
      if (action === 'check' || action === 'status') {
        return { ok: true, overview: getHostGuardOverview({}) };
      }
      return { ok: false, error: '不支持的恢复操作' };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  let lastBroadcastHostThemeSig = '';
  const broadcastHostThemeConfigToOpenWindows = async () => {
    try {
      const localApiMod = require('./local-api');
      const cfg = typeof localApiMod.readHostThemeConfigAsync === 'function'
        ? await localApiMod.readHostThemeConfigAsync()
        : localApiMod.readHostThemeConfig();
      if (!cfg || !cfg.ok) return;
      const sig = JSON.stringify({
        mode: cfg.mode,
        conversationWidth: cfg.conversationWidth,
        hasExplicitConversationWidth: Boolean(cfg.hasExplicitConversationWidth),
        accentDark: cfg.accentDark,
        accentLight: cfg.accentLight,
        seedsDark: cfg.seedsDark,
        seedsLight: cfg.seedsLight
      });
      if (sig === lastBroadcastHostThemeSig) return;
      lastBroadcastHostThemeSig = sig;
      const script = `try { window.__AGHostThemeConfig = ${JSON.stringify(cfg)}; window.dispatchEvent(new CustomEvent('ag-host-theme-config-updated', { detail: window.__AGHostThemeConfig })); } catch {}`;
      const { BrowserWindow, BaseWindow } = require('electron');
      const wins = [
        ...(typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []),
        ...(typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])
      ];
      const seenWc = new Set();
      for (const w of wins) {
        const wc = getWindowWebContents(w);
        if (!wc || seenWc.has(wc) || wc.isDestroyed?.()) continue;
        seenWc.add(wc);
        try {
          const u = String(wc.getURL?.() || '');
          if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u)) {
            if (typeof wc.send === 'function') {
              wc.send('context-meter:host-theme-config-updated', cfg);
            } else {
              void wc.executeJavaScript(script).catch(() => {});
            }
          }
        } catch { }
      }
      if (process.platform === 'win32') {
        const activeSeeds = cfg.mode === 'light' ? cfg.seedsLight : (cfg.mode === 'dark' ? cfg.seedsDark : null);
        syncAllOpenWin11WindowFrames({
          themeMode: cfg.mode,
          ...(activeSeeds?.background ? { color: activeSeeds.background } : {})
        });
      }
    } catch { }
  };
  const watchOptions = (options && typeof options === 'object') ? options : {};
  const shouldWatchHostConfig = (
    watchOptions.watchHostConfig === true
    || typeof watchOptions.watchFs === 'function'
    || typeof watchOptions.hostConfigDir === 'string'
  ) || process.env.AG_METER_TEST_MODE !== '1';
  const watchDebounceMs = Number.isFinite(Number(watchOptions.hostConfigWatchDebounceMs))
    ? Math.max(0, Number(watchOptions.hostConfigWatchDebounceMs))
    : 120;
  try {
    if (shouldWatchHostConfig) {
      const cfgDir = typeof watchOptions.hostConfigDir === 'string' && watchOptions.hostConfigDir
        ? watchOptions.hostConfigDir
        : path.join(os.homedir(), '.gemini', 'config');
      const watchFn = typeof watchOptions.watchFs === 'function' ? watchOptions.watchFs : fs.watch;
      if (typeof watchOptions.watchFs === 'function' || fs.existsSync(cfgDir)) {
        const watcher = watchFn(cfgDir, { persistent: false }, (_evt, filename) => {
          if (registryEntry.hostConfigDisposed) return;
          if (filename && String(filename).toLowerCase() !== 'config.json') return;
          if (registryEntry.hostConfigWatchTimer) {
            clearTimeout(registryEntry.hostConfigWatchTimer);
            registryEntry.hostConfigWatchTimer = null;
          }
          const timer = setTimeout(() => {
            if (registryEntry.hostConfigWatchTimer === timer) {
              registryEntry.hostConfigWatchTimer = null;
            }
            if (registryEntry.hostConfigDisposed) return;
            if (typeof watchOptions.onHostConfigChange === 'function') {
              watchOptions.onHostConfigChange();
              return;
            }
            broadcastHostThemeConfigToOpenWindows();
          }, watchDebounceMs);
          if (typeof timer.unref === 'function') timer.unref();
          registryEntry.hostConfigWatchTimer = timer;
        });
        registryEntry.hostConfigWatcher = watcher || null;
        watcher?.on?.('error', () => {});
      }
    }
  } catch { }

  ipcMain.handle('context-meter:host-theme', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { readHostThemeConfig, readHostThemeConfigAsync, writeHostThemeMode } = require('./local-api');
      const action = String(payload?.action || 'get').trim().toLowerCase();
      if (action === 'set') {
        const res = await writeHostThemeMode(payload?.mode, { origin: url.origin });
        if (res && res.ok && process.platform === 'win32') {
          try {
            const targetMode = String(payload?.mode || '').trim().toLowerCase();
            const targetSeeds = targetMode === 'light' ? res.seedsLight : (targetMode === 'dark' ? res.seedsDark : null);
            syncAllOpenWin11WindowFrames({
              themeMode: targetMode,
              isDark: targetMode === 'dark' ? true : (targetMode === 'light' ? false : undefined),
              ...(targetSeeds?.background ? { color: targetSeeds.background } : {}),
              force: true
            });
          } catch { }
        }
        return res;
      }
      return typeof readHostThemeConfigAsync === 'function'
        ? await readHostThemeConfigAsync()
        : readHostThemeConfig();
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:host-install-path', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const {
        resolveAsarTarget,
        getConfiguredCustomAsarPath,
        saveConfiguredCustomAsarPath,
        clearConfiguredCustomAsarPath,
        inspectCustomAsarPath,
        buildHostInstallPathStatusPayload
      } = require('./asar-engine');
      const action = String(payload?.action || 'get').trim().toLowerCase();
      if (action === 'browse') {
        const { dialog } = require('electron');
        const targetWin = resolveTargetWindow(event.sender);
        if (!dialog || typeof dialog.showOpenDialog !== 'function') {
          return { ok: false, supported: false, error: '当前环境不支持目录选择对话框，请直接填写路径' };
        }
        const pickRes = await dialog.showOpenDialog(targetWin || undefined, {
          title: '选择 Antigravity 安装目录或 app.asar',
          properties: ['openDirectory', 'openFile'],
          filters: [{ name: 'Antigravity ASAR / App', extensions: ['asar', 'exe', 'app'] }]
        });
        if (!pickRes || pickRes.canceled || !Array.isArray(pickRes.filePaths) || !pickRes.filePaths[0]) {
          return { ok: false, cancelled: true };
        }
        const picked = pickRes.filePaths[0];
        const inspected = inspectCustomAsarPath(picked);
        return { ...inspected, inspection: inspected, selectedPath: picked };
      }
      if (action === 'set') {
        const res = saveConfiguredCustomAsarPath(payload?.path || payload?.customPath || '');
        if (res && res.ok) {
          notifyConfigChangedQuietly(options);
        }
        const resolved = resolveAsarTarget(null, {});
        const statusPayload = buildHostInstallPathStatusPayload(res?.ok ? res.customPath : getConfiguredCustomAsarPath(), resolved);
        return {
          ...statusPayload,
          ...res,
          resolved: statusPayload.resolved,
          effectiveAsarPath: statusPayload.effectiveAsarPath,
          effectiveSource: statusPayload.effectiveSource,
          hostVersion: res?.hostVersion || statusPayload.hostVersion
        };
      }
      if (action === 'clear') {
        const res = clearConfiguredCustomAsarPath();
        if (res && res.ok) {
          notifyConfigChangedQuietly(options);
        }
        const resolved = resolveAsarTarget(null, {});
        const statusPayload = buildHostInstallPathStatusPayload(null, resolved);
        return {
          ...statusPayload,
          ...res,
          resolved: statusPayload.resolved,
          effectiveAsarPath: statusPayload.effectiveAsarPath,
          effectiveSource: statusPayload.effectiveSource,
          hostVersion: statusPayload.hostVersion
        };
      }
      const customPath = getConfiguredCustomAsarPath();
      const resolved = resolveAsarTarget(null, {});
      return {
        ok: true,
        ...buildHostInstallPathStatusPayload(customPath, resolved)
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:predict-next-prompt', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const settings = getPluginSettings();
      const isTypingPredictorReq = payload?.mode === 'inline' || payload?.source === 'typing-predictor';
      const featureAllowed = isTypingPredictorReq
        ? (settings.typingPredictionFx?.predictEnabled !== false)
        : (settings.nextPromptEnabled === true);
      if (!featureAllowed && payload?.allowWhenDisabled !== true) {
        return { ok: true, abstained: true, suggestion: '', reason: 'feature_disabled', requestCount: 0 };
      }
      const { predictNextPromptAsync, extractTurnsFromRawSteps } = require('./meter-next-prompt');
      const reqCascadeId = typeof payload?.cascadeId === 'string' ? payload.cascadeId.trim() : '';
      const validCascadeId = (reqCascadeId && reqCascadeId.toLowerCase() !== 'default' && !reqCascadeId.startsWith('new:')) ? reqCascadeId : '';
      let turns = Array.isArray(payload?.turns) ? payload.turns : [];
      let turnsSource = turns.length > 0 ? 'renderer_turns' : 'none';
      const hasValidPair = turns.some(t => t && (t.role === 'user' || t.sourceType === 'user') && (t.text || t.content))
        && turns.some(t => t && (t.role === 'assistant' || t.sourceType === 'assistant') && (t.text || t.content));
      if (!hasValidPair && validCascadeId) {
        try {
          const tl = await collectSessionTimelineAsync(validCascadeId, { force: true });
          const tlId = String(tl?.cascadeId || tl?.conversationId || tl?.sessionId || '').trim();
          const idMatches = Boolean(tlId && tlId.toLowerCase() === validCascadeId.toLowerCase());
          if (idMatches) {
            const recentTurns = Array.isArray(tl?.recentConversationTurns) && tl.recentConversationTurns.length > 0
              ? tl.recentConversationTurns
              : extractTurnsFromRawSteps(tl?.rawSteps || [], 8);
            if (recentTurns.length > 0) {
              turns = recentTurns;
              turnsSource = Array.isArray(tl?.recentConversationTurns) && tl.recentConversationTurns.length > 0
                ? 'timeline_recent_turns'
                : 'timeline_raw_steps';
            }
          }
        } catch { }
      }
      const safeInput = {
        mode: payload?.mode === 'inline' ? 'inline' : undefined,
        draftPrefix: typeof payload?.draftPrefix === 'string' ? payload.draftPrefix : undefined,
        contextSummary: typeof payload?.contextSummary === 'string' ? payload.contextSummary : undefined,
        cascadeId: validCascadeId || undefined,
        turnId: typeof payload?.turnId === 'string' ? payload.turnId : undefined,
        language: typeof payload?.language === 'string' ? payload.language : undefined,
        turns,
        preferences: Array.isArray(payload?.preferences) ? payload.preferences : [],
        verificationEvidence: typeof payload?.verificationEvidence === 'string' ? payload.verificationEvidence : undefined,
        taskMarkdown: typeof payload?.taskMarkdown === 'string' ? payload.taskMarkdown : undefined
      };
      const tfx = settings.typingPredictionFx || {};
      const out = await predictNextPromptAsync(safeInput, {
        mode: payload?.mode === 'inline' ? 'inline' : undefined,
        origin: url.origin,
        model: typeof payload?.model === 'string' && payload.model.trim() ? payload.model.trim() : undefined,
        allowGetModelResponseFallback: payload?.allowGetModelResponseFallback !== false,
        predictBackend: payload?.predictBackend || tfx.predictBackend || 'host_account',
        predictExternalModel: payload?.predictExternalModel ?? tfx.predictExternalModel ?? 'auto',
        predictCustomBaseUrl: payload?.predictCustomBaseUrl ?? tfx.predictCustomBaseUrl ?? '',
        predictMaxTokens: payload?.predictMaxTokens ?? tfx.predictMaxTokens,
        predictInlineMaxTokens: payload?.predictInlineMaxTokens ?? tfx.predictInlineMaxTokens,
        predictReasoningEffort: payload?.predictReasoningEffort ?? tfx.predictReasoningEffort,
        predictCustomModel: payload?.predictCustomModel ?? tfx.predictCustomModel ?? '',
        predictCustomApiKey: (typeof payload?.predictCustomApiKey === 'string' && payload.predictCustomApiKey)
          ? payload.predictCustomApiKey
          : (tfx.predictCustomApiKey || ''),
        predictStrictIsolation: typeof payload?.predictStrictIsolation === 'boolean'
          ? payload.predictStrictIsolation
          : (tfx.predictStrictIsolation !== false)
      });
      return { ...out, ...(validCascadeId ? { cascadeId: validCascadeId } : {}), turnsSource };
    } catch (e) {
      return { ok: false, abstained: true, suggestion: '', error: e.message };
    }
  });

  ipcMain.handle('context-meter:export-session-meta', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { getSessionExportMetaAsync } = require('./meter-session-export');
      return await getSessionExportMetaAsync(payload?.conversationId || payload?.sessionId || '');
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:export-session', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { exportSessionTranscriptAsync } = require('./meter-session-export');
      const { dialog, BrowserWindow } = require('electron');
      const targetWin = resolveTargetWindow(event.sender);
      const useDialog = payload?.useSaveDialog !== false && dialog && typeof dialog.showSaveDialog === 'function';
      const pdfTimeoutMs = Number.isFinite(Number(payload?.pdfTimeoutMs)) && Number(payload.pdfTimeoutMs) > 0
        ? Math.floor(Number(payload.pdfTimeoutMs))
        : DEFAULT_PDF_RENDER_TIMEOUT_MS;
      const pdfLoadTimeoutMs = Number.isFinite(Number(payload?.pdfLoadTimeoutMs)) && Number(payload.pdfLoadTimeoutMs) > 0
        ? Math.floor(Number(payload.pdfLoadTimeoutMs))
        : undefined;
      const pdfPrintTimeoutMs = Number.isFinite(Number(payload?.pdfPrintTimeoutMs)) && Number(payload.pdfPrintTimeoutMs) > 0
        ? Math.floor(Number(payload.pdfPrintTimeoutMs))
        : undefined;
      const renderPdfBuffer = (typeof BrowserWindow === 'function')
        ? async ({ html }) => renderPdfBufferWithTimeout({
          html,
          BrowserWindowCtor: BrowserWindow,
          timeoutMs: pdfTimeoutMs,
          ...(pdfLoadTimeoutMs !== undefined ? { loadTimeoutMs: pdfLoadTimeoutMs } : {}),
          ...(pdfPrintTimeoutMs !== undefined ? { printTimeoutMs: pdfPrintTimeoutMs } : {})
        })
        : undefined;
      return await exportSessionTranscriptAsync(payload || {}, {
        showSaveDialog: useDialog ? async ({ defaultPath, format }) => {
          const filters = format === 'pdf'
            ? [{ name: 'PDF Document', extensions: ['pdf'] }]
            : (format === 'html'
              ? [{ name: 'HTML Document', extensions: ['html'] }]
              : [{ name: 'Markdown Document', extensions: ['md'] }]);
          return await dialog.showSaveDialog(targetWin || undefined, {
            title: '导出会话记录',
            defaultPath,
            filters
          });
        } : undefined,
        renderPdfBuffer
      });
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('context-meter:usage-report-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      let rawSize = 0;
      try {
        rawSize = Buffer.byteLength(JSON.stringify(payload || {}), 'utf8');
      } catch {
        return { ok: false, code: 'INVALID_ACTION', error: 'Invalid usage report request payload' };
      }
      if (rawSize > 65536) {
        return { ok: false, code: 'INVALID_ACTION', error: 'Request payload exceeds 64 KB limit' };
      }
      const targetWin = resolveTargetWindow(event.sender);
      const actionName = String(payload?.action || '').trim();
      const needsArchives = !['export-status', 'export-cancel', 'reveal-export'].includes(actionName);
      const sessionArchives = needsArchives ? await readCachedSessionArchivesFastAsync() : [];
      return await dispatchUsageReportAction(payload || {}, {
        targetWin,
        sessionArchives,
        getCommunitySubmitCapability
      });
    } catch (e) {
      return { ok: false, code: 'REPORT_BUILD_FAILED', error: e.message };
    }
  });

  ipcMain.handle('context-meter:ledger-claim-single-account', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collectorMod = require('./meter-collector');
      const reqObj = payload && typeof payload === 'object' ? payload : {};
      const dryRun = reqObj.dryRun !== false;
      const res = collectorMod.claimSingleAccountUnattributedHistory({
        dryRun,
        confirmed: reqObj.confirmed === true,
        requireConfirmed: !dryRun,
        requirePlanToken: !dryRun,
        planToken: typeof reqObj.planToken === 'string' ? reqObj.planToken : undefined
      });
      return collectorMod.sanitizeClaimResultForTransport(res);
    } catch (e) {
      return { ok: false, code: 'ERR_CLAIM_FAILED', error: e.message };
    }
  });

  ipcMain.handle('context-meter:ledger-rollback-last-claim', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collectorMod = require('./meter-collector');
      const reqObj = payload && typeof payload === 'object' ? payload : {};
      return collectorMod.rollbackLastUiSingleAccountClaim({
        confirmed: reqObj.confirmed === true
      });
    } catch (e) {
      return { ok: false, code: 'ERR_CLAIM_ROLLBACK_FAILED', error: e.message };
    }
  });

  ipcMain.handle('context-meter:export-ledger', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const {
      exportLedgerToDiskAsync,
      pickLedgerExportRequest,
      buildLedgerExportErrorResponse
    } = require('./meter-ledger-export');
    try {
      const { dialog } = require('electron');
      const targetWin = resolveTargetWindow(event.sender);
      if (!dialog || typeof dialog.showSaveDialog !== 'function') {
        return buildLedgerExportErrorResponse('save_dialog_unavailable');
      }
      const safePayload = pickLedgerExportRequest(payload, { allowUsageHistory: true });
      return await exportLedgerToDiskAsync(safePayload, {
        showSaveDialog: async ({ defaultPath, format }) => {
          const filters = format === 'json'
            ? [{ name: 'JSON', extensions: ['json'] }]
            : [{ name: 'CSV', extensions: ['csv'] }];
          return await dialog.showSaveDialog(targetWin || undefined, {
            defaultPath,
            filters
          });
        }
      });
    } catch (e) {
      try {
        console.error(
          '[context-meter:export-ledger] export failed:',
          e?.code || e?.message || String(e)
        );
      } catch {}
      return buildLedgerExportErrorResponse(e);
    }
  });

  ipcMain.handle('context-meter:query-ledger', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { querySqliteLedgerPageSync } = require('./meter-storage');
      const { pickLedgerQueryRequest } = require('./meter-ledger-filter');
      const { resolveLedgerPath } = require('./meter-ledger-export');
      const safePayload = pickLedgerQueryRequest(payload);
      const ledgerPath = resolveLedgerPath();
      return querySqliteLedgerPageSync(ledgerPath, safePayload);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  let draftPickerBusy = false;
  ipcMain.handle('context-meter:composer-drafts', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collector = require('./meter-collector');
      if (['attach', 'readAttachment', 'forgetAttachments', 'beginAttachment', 'appendAttachment',
        'finishAttachment', 'cancelAttachment'].includes(payload?.action)) {
        return collector.handleComposerDraftFile(payload);
      }
      if (payload?.action === 'openFolder') {
        const { shell } = require('electron');
        const meta = collector.getComposerDraftLocationMeta();
        if (!meta?.currentDir || !shell?.openPath) return { ok: false, error: 'picker_unavailable' };
        if (meta.missingDir || !fs.existsSync(meta.currentDir)) return { ok: false, error: 'path_not_found' };
        const errText = await shell.openPath(meta.currentDir);
        return errText ? { ok: false, error: 'path_not_found' } : { ok: true };
      }
      if (payload?.action === 'resetFolder') {
        if (draftPickerBusy) return { ok: false, error: 'busy' };
        draftPickerBusy = true;
        try {
          const moved = collector.resetComposerDraftsFolder();
          const meta = collector.getComposerDraftLocationMeta();
          return {
            ...moved,
            folder: meta.folderLabel,
            isCustom: meta.isCustom,
            draftCount: meta.draftCount,
            unavailable: meta.unavailable,
            missingDir: meta.missingDir
          };
        } finally {
          draftPickerBusy = false;
        }
      }
      if (payload?.action !== 'chooseFolder') return collector.dispatchComposerDrafts(payload, undefined, true);

      if (draftPickerBusy) return { ok: false, error: 'busy' };
      const { dialog } = require('electron');
      const owner = resolveTargetWindow(event.sender);
      if (!owner || !dialog?.showOpenDialog) return { ok: false, error: 'picker_unavailable' };
      const preMeta = collector.getComposerDraftLocationMeta();
      const existingDraftCount = Number.isFinite(Number(preMeta?.draftCount)) ? Number(preMeta.draftCount) : 0;
      const title = existingDraftCount > 0
        ? (payload.lang === 'zh-TW' ? `選擇資料夾並遷移 ${existingDraftCount} 筆未送出草稿`
          : payload.lang === 'zh-CN' ? `选择文件夹并迁移 ${existingDraftCount} 条未发送草稿`
            : `Choose a folder and move ${existingDraftCount} unsent drafts`)
        : (payload.lang === 'zh-TW' ? '選擇草稿儲存目錄'
          : payload.lang === 'zh-CN' ? '选择草稿保存目录' : 'Choose draft save folder');
      const buttonLabel = existingDraftCount > 0
        ? (payload.lang === 'zh-TW' ? '更改並遷移目錄' : payload.lang === 'zh-CN' ? '更改并迁移目录' : 'Change & move folder')
        : (payload.lang === 'zh-TW' ? '設為儲存目錄' : payload.lang === 'zh-CN' ? '设为保存目录' : 'Set save folder');
      draftPickerBusy = true;
      try {
        const selected = await dialog.showOpenDialog(owner, {
          title, buttonLabel, defaultPath: collector.getComposerDraftPickerPath(),
          properties: ['openDirectory', 'createDirectory']
        });
        if (selected?.canceled || selected?.filePaths?.length !== 1) return { ok: true, cancelled: true };
        if (owner.isDestroyed?.() || !isLocalMainFrameSender(event)) return { ok: false, error: 'picker_unavailable' };
        const moved = collector.moveComposerDrafts(selected.filePaths[0]);
        const meta = collector.getComposerDraftLocationMeta();
        return {
          ...moved,
          folder: meta.folderLabel,
          isCustom: meta.isCustom,
          draftCount: meta.draftCount,
          unavailable: meta.unavailable,
          missingDir: meta.missingDir
        };
      } finally {
        draftPickerBusy = false;
      }
    } catch {
      return { ok: false, error: 'draft_operation_failed' };
    }
  });

  ipcMain.handle('context-meter:list-sibling-media', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-media-preview').handleMediaRequest('/list-sibling-media', payload, url.origin);
  });

  ipcMain.handle('context-meter:read-local-media', async (event, payload) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return require('./meter-media-preview').handleMediaRequest('/read-local-media', payload, url.origin);
  });

  ipcMain.handle('context-meter:reveal-local-file', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { revealLocalFileInManager } = require('./meter-file-reveal');
      const { shell } = require('electron');
      const rawUri = typeof payload === 'string' ? payload : (payload?.uri || payload?.path || '');
      const trimmedUri = String(rawUri || '').trim();
      const literalPath = !/^file:/i.test(trimmedUri)
        && !/^https?:\/\//i.test(trimmedUri)
        && !/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i.test(trimmedUri);
      const effectiveUri = literalPath && !/[\x00-\x1f\x7f]/.test(String(rawUri || '')) ? trimmedUri : rawUri;
      const effectiveShell = isMainExternalOpenBlockedInTestMode() ? null : shell;
      return runPublicFileAction(() => revealLocalFileInManager(effectiveUri, { electronShell: effectiveShell, literalPath }), 'reveal_failed');
    } catch {
      return { ok: false, status: 'reveal_failed', errorCode: 'reveal_failed' };
    }
  });

  ipcMain.handle('context-meter:open-local-file', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { openLocalFileSafe } = require('./meter-file-reveal');
      const { shell } = require('electron');
      const rawUri = typeof payload === 'string' ? payload : (payload?.uri || payload?.path || payload?.url || '');
      const mode = (payload && typeof payload === 'object' && typeof payload.mode === 'string') ? payload.mode : 'default';
      const trimmedUri = String(rawUri || '').trim();
      const literalPath = !/^file:/i.test(trimmedUri)
        && !/^https?:\/\//i.test(trimmedUri)
        && !/(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?)$/i.test(trimmedUri);
      const effectiveUri = literalPath && !/[\x00-\x1f\x7f]/.test(String(rawUri || '')) ? trimmedUri : rawUri;
      const effectiveShell = isMainExternalOpenBlockedInTestMode() ? null : shell;
      return runPublicFileAction(() => openLocalFileSafe(effectiveUri, { mode, electronShell: effectiveShell, literalPath }));
    } catch {
      return { ok: false, status: 'open_failed', errorCode: 'open_failed' };
    }
  });

  ipcMain.handle('context-meter:probe-local-html', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { probeLocalHtmlRisk } = require('./meter-file-reveal');
      const rawUri = typeof payload === 'string' ? payload : (payload?.uri || payload?.path || '');
      return runPublicFileAction(() => probeLocalHtmlRisk(rawUri, {}), 'probe_failed');
    } catch {
      return { ok: false, isHtml: false, risky: false, errorCode: 'probe_failed' };
    }
  });

  ipcMain.handle('context-meter:workspace-fs', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { shell } = require('electron');
      const { handleWorkspaceFsAction } = require('./meter-workspace-fs');
      return await handleWorkspaceFsAction(payload, { electronShell: shell });
    } catch {
      return { ok: false, errorCode: 'fs_error' };
    }
  });

  ipcMain.handle('context-meter:read-workspace-file', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { readWorkspaceFile } = require('./meter-workspace-fs');
      return readWorkspaceFile(payload, {});
    } catch {
      return { ok: false, errorCode: 'read_failed' };
    }
  });

  ipcMain.handle('context-meter:write-workspace-file', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { writeWorkspaceFile } = require('./meter-workspace-fs');
      return writeWorkspaceFile(payload, {});
    } catch {
      return { ok: false, errorCode: 'write_failed' };
    }
  });

  const broadcastSessionLifecycleDelta = (delta) => {
    try {
      const wins = typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [];
      for (const w of wins) {
        try {
          if (!w || w.isDestroyed?.()) continue;
          const wc = w.webContents;
          if (!wc || wc.isDestroyed?.() || typeof wc.send !== 'function') continue;
          wc.send('context-meter:session-lifecycle-delta', delta);
        } catch { }
      }
    } catch { }
  };

  let _sessionLifecycleService = null;
  const getSessionLifecycleService = () => {
    if (!_sessionLifecycleService) {
      const lifecycleMod = require('./session-lifecycle-service');
      _sessionLifecycleService = lifecycleMod.createSessionLifecycleService({
        onLifecycleDelta: broadcastSessionLifecycleDelta,
        onConfigChanged: () => notifyConfigChangedQuietly(options),
        onBookmarksChanged: () => {
          try { notifyConfigChangedForAutoSync(); } catch { }
        }
      });
    }
    return _sessionLifecycleService;
  };

  const resolveIpcSenderKey = (event) => {
    const sid = event?.sender?.id;
    return Number.isFinite(Number(sid)) ? `ipc:${Number(sid)}` : 'ipc:unknown';
  };

  ipcMain.handle('context-meter:session-batch-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const reqPayload = payload && typeof payload === 'object' ? payload : {};
      const act = String(reqPayload.action || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      const rehomeMod = require('./meter-session-rehome');
      if (
        (typeof rehomeMod.isRehomeActionName === 'function' && rehomeMod.isRehomeActionName(act))
        || (typeof rehomeMod.isLegacyMigrateActionName === 'function' && rehomeMod.isLegacyMigrateActionName(act))
      ) {
        let lsApi = null;
        try {
          const localApiMod = require('./local-api');
          if (process.env.AG_METER_TEST_MODE !== '1' || reqPayload.forceNativeInTest === true) {
            lsApi = await localApiMod.connect({ timeoutMs: 4500 });
          }
        } catch {
          lsApi = null;
        }
        const out = await rehomeMod.dispatchRehomeAction(reqPayload, {
          lsApi,
          hostAppVersion: typeof app !== 'undefined' && typeof app?.getVersion === 'function' ? app.getVersion() : 'unknown',
          lsBinarySha256: typeof rehomeMod.resolveLsBinaryFingerprint === 'function' ? rehomeMod.resolveLsBinaryFingerprint() : 'unknown'
        });
        if (out && out.ok && (act === 'rehome_commit' || act === 'rehome_undo')) {
          try { notifyConfigChangedQuietly(options); } catch { }
          try { notifyConfigChangedForAutoSync(); } catch { }
        }
        return out;
      }
      const svc = getSessionLifecycleService();
      return await svc.handleSessionBatchAction(reqPayload, {
        senderKey: resolveIpcSenderKey(event)
      });
    } catch (err) {
      return { ok: false, error: err?.message || 'session_batch_failed' };
    }
  });

  ipcMain.handle('context-meter:session-storage-stats', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let storageMod = null;
    try {
      storageMod = require('./meter-session-storage-stats');
      const svc = getSessionLifecycleService();
      return await svc.handleSessionStorageStats(payload && typeof payload === 'object' ? payload : {}, {
        senderKey: resolveIpcSenderKey(event),
        allowTestOverrides: process.env.AG_METER_TEST_MODE === '1'
      });
    } catch (err) {
      if (storageMod && typeof storageMod.buildSanitizedStorageErrorResponse === 'function') {
        return storageMod.buildSanitizedStorageErrorResponse(err, 'session_storage_stats_failed');
      }
      return { ok: false, error: 'session_storage_stats_failed' };
    }
  });

  ipcMain.handle('context-meter:session-storage-reclaim', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let storageMod = null;
    try {
      storageMod = require('./meter-session-storage-stats');
      const svc = getSessionLifecycleService();
      return await svc.handleSessionStorageReclaim(payload && typeof payload === 'object' ? payload : {}, {
        senderKey: resolveIpcSenderKey(event),
        allowTestOverrides: process.env.AG_METER_TEST_MODE === '1',
        onConfigChanged: () => {
          notifyConfigChangedQuietly(options);
          try { notifyConfigChangedForAutoSync(); } catch { }
        },
        onBookmarksChanged: () => {
          notifyConfigChangedQuietly(options);
          try { notifyConfigChangedForAutoSync(); } catch { }
        }
      });
    } catch (err) {
      if (storageMod && typeof storageMod.buildSanitizedStorageErrorResponse === 'function') {
        return storageMod.buildSanitizedStorageErrorResponse(err, 'session_storage_reclaim_failed');
      }
      return { ok: false, error: 'session_storage_reclaim_failed' };
    }
  });

  ipcMain.handle('context-meter:session-storage-preview-impact', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let storageMod = null;
    try {
      storageMod = require('./meter-session-storage-stats');
      const rawReq = payload && typeof payload === 'object' ? payload : {};
      const reqBody = typeof storageMod.sanitizeStorageRequestPayload === 'function'
        ? storageMod.sanitizeStorageRequestPayload(rawReq, { allowTestOverrides: process.env.AG_METER_TEST_MODE === '1' })
        : { ...rawReq };
      const out = typeof storageMod.previewStorageCleanupImpact === 'function'
        ? await storageMod.previewStorageCleanupImpact(reqBody)
        : { ok: false, error: 'session_storage_preview_unavailable' };
      return typeof storageMod.sanitizeStorageResponseForClient === 'function'
        ? storageMod.sanitizeStorageResponseForClient(out, { fallbackError: 'session_storage_preview_failed' })
        : out;
    } catch (err) {
      if (storageMod && typeof storageMod.buildSanitizedStorageErrorResponse === 'function') {
        return storageMod.buildSanitizedStorageErrorResponse(err, 'session_storage_preview_failed');
      }
      return { ok: false, error: 'session_storage_preview_failed' };
    }
  });

  ipcMain.handle('context-meter:ledger-details-page', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const collectorMod = require('./meter-collector');
      const req = payload && typeof payload === 'object' ? payload : {};
      return await collectorMod.queryLedgerDetailsPage({
        kind: req.kind,
        page: req.page,
        pageSize: req.pageSize,
        accountScopeKey: req.accountScopeKey,
        startDate: req.startDate,
        endDate: req.endDate
      });
    } catch (err) {
      return { ok: false, error: err?.message || 'ledger_details_page_failed' };
    }
  });

  ipcMain.handle('context-meter:session-search-query', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const searchMod = require('./meter-session-search-index');
      const searchFn = searchMod.searchSessions || searchMod.dispatchSessionSearch;
      return typeof searchFn === 'function'
        ? await searchFn(payload && typeof payload === 'object' ? payload : {})
        : { ok: false, error: 'session_search_unavailable' };
    } catch (err) {
      return { ok: false, error: err?.message || 'session_search_failed' };
    }
  });

  ipcMain.handle('context-meter:session-tags-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const searchMod = require('./meter-session-search-index');
      const tagFn = searchMod.dispatchSessionTagsAction || searchMod.handleSessionTagsAction;
      return typeof tagFn === 'function'
        ? await tagFn(payload && typeof payload === 'object' ? payload : {})
        : { ok: false, error: 'session_tags_unavailable' };
    } catch (err) {
      return { ok: false, error: err?.message || 'session_tags_failed' };
    }
  });

  ipcMain.handle('context-meter:get-panel-locale', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const lang = typeof payload === 'string' ? payload : String(payload?.lang || '');
    const entry = loadExternalPanelLocaleEntry(lang, resolveEffectiveMeterBundleDir());
    return entry || { ok: false, error: 'locale_not_found' };
  });

  ipcMain.handle('context-meter:session-bookmarks-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let bmMod = null;
    try {
      bmMod = require('./meter-session-bookmarks');
      const bmFn = bmMod.dispatchSessionBookmarksActionAsync || bmMod.dispatchSessionBookmarksAction || bmMod.handleSessionBookmarksAction;
      const rawReq = payload && typeof payload === 'object' ? payload : {};
      const reqBody = { ...rawReq };
      delete reqBody.stateDir;
      delete reqBody.storageDir;
      delete reqBody.dataDir;
      delete reqBody.filePath;
      delete reqBody.fs;
      delete reqBody.fsp;
      delete reqBody.customFs;
      delete reqBody.env;
      delete reqBody.homeDir;
      delete reqBody.platform;
      delete reqBody.cliProfilesDir;
      const bmOpts = {};
      if (process.env.AG_METER_TEST_MODE === '1' && typeof rawReq.stateDir === 'string' && rawReq.stateDir.trim()) {
        bmOpts.stateDir = rawReq.stateDir.trim();
      }
      const out = typeof bmFn === 'function'
        ? await bmFn(reqBody, bmOpts)
        : { ok: false, error: 'session_bookmarks_unavailable' };
      if (out && out.ok !== false && out.written === true) {
        try { require('./meter-config-sync').notifyConfigChangedForAutoSync(); } catch { }
      }
      return typeof bmMod.sanitizeBookmarksResponseForClient === 'function'
        ? bmMod.sanitizeBookmarksResponseForClient(out, { fallbackError: 'session_bookmarks_failed' })
        : out;
    } catch (err) {
      if (bmMod && typeof bmMod.sanitizeBookmarksResponseForClient === 'function') {
        return bmMod.sanitizeBookmarksResponseForClient(
          { ok: false, error: err?.message || 'session_bookmarks_failed' },
          { fallbackError: 'session_bookmarks_failed' }
        );
      }
      return { ok: false, error: 'session_bookmarks_failed' };
    }
  });

  ipcMain.handle('context-meter:skills-manager-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let smMod = null;
    try {
      smMod = require('./meter-skills-manager');
      const rawJson = JSON.stringify(payload && typeof payload === 'object' ? payload : {});
      if (Buffer.byteLength(rawJson, 'utf8') > smMod.MAX_ACTION_PAYLOAD_BYTES) {
        return { ok: false, code: 'ERR_PAYLOAD_TOO_LARGE', error: 'Payload exceeds 32 KB limit' };
      }
      const collector = require('./meter-collector');
      const rawReq = payload && typeof payload === 'object' ? payload : {};
      const reqBody = smMod.stripUntrustedSkillsManagerFields(rawReq);
      const smOpts = {
        skillUsageMap: typeof collector.getCachedSkillUsageMap === 'function'
          ? collector.getCachedSkillUsageMap()
          : {}
      };
      if (typeof collector.discoverActiveWorkspaceRoots === 'function') {
        try {
          const wsRoots = collector.discoverActiveWorkspaceRoots();
          if (Array.isArray(wsRoots) && wsRoots.length > 0 && typeof wsRoots[0] === 'string') {
            smOpts.workspacePath = wsRoots[0];
          }
        } catch { }
      }
      if (process.env.AG_METER_TEST_MODE === '1') {
        if (typeof rawReq.geminiRoot === 'string' && rawReq.geminiRoot.trim()) {
          smOpts.geminiRoot = rawReq.geminiRoot.trim();
        }
        if (typeof rawReq.agentsRoot === 'string' && rawReq.agentsRoot.trim()) {
          smOpts.agentsRoot = rawReq.agentsRoot.trim();
        }
        if (typeof rawReq.workspacePath === 'string' && rawReq.workspacePath.trim()) {
          smOpts.workspacePath = rawReq.workspacePath.trim();
        }
        if (rawReq.skillUsageMap && typeof rawReq.skillUsageMap === 'object') {
          smOpts.skillUsageMap = rawReq.skillUsageMap;
        }
      }
      return smMod.sanitizeSkillsManagerResponseForClient(
        smMod.dispatchSkillsManagerAction(reqBody, smOpts)
      );
    } catch (err) {
      if (smMod && typeof smMod.sanitizeSkillsManagerResponseForClient === 'function') {
        return smMod.sanitizeSkillsManagerResponseForClient({
          ok: false,
          error: err?.message || 'skills_manager_failed'
        });
      }
      return { ok: false, error: 'skills_manager_failed' };
    }
  });

  ipcMain.handle('context-meter:sidebar-decorations-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let decorMod = null;
    try {
      decorMod = require('./meter-sidebar-decorations');
      const decorFn = decorMod.dispatchSidebarDecorationsAction || decorMod.handleSidebarDecorationsAction;
      const rawReq = payload && typeof payload === 'object' ? payload : {};
      const reqBody = typeof decorMod.stripUntrustedDecorationRequestFields === 'function'
        ? decorMod.stripUntrustedDecorationRequestFields(rawReq)
        : {};
      const decorOpts = {
        ...(typeof decorMod.resolveRuntimeDecorationOptions === 'function'
          ? decorMod.resolveRuntimeDecorationOptions(rawReq)
          : {}),
        clientRequest: true
      };
      const out = typeof decorFn === 'function'
        ? await decorFn(reqBody, decorOpts)
        : { ok: false, error: 'sidebar_decorations_unavailable' };
      return typeof decorMod.sanitizeDecorationsResponseForClient === 'function'
        ? decorMod.sanitizeDecorationsResponseForClient(out, { fallbackError: 'sidebar_decorations_failed' })
        : out;
    } catch (err) {
      const errPayload = err?.code === 'SANDBOX_VIOLATION'
        ? { ok: false, error: 'SANDBOX_VIOLATION', code: 'SANDBOX_VIOLATION' }
        : { ok: false, error: err?.message || 'sidebar_decorations_failed', ...(err?.code ? { code: err.code } : {}) };
      if (decorMod && typeof decorMod.sanitizeDecorationsResponseForClient === 'function') {
        return decorMod.sanitizeDecorationsResponseForClient(
          errPayload,
          { fallbackError: 'sidebar_decorations_failed' }
        );
      }
      return errPayload;
    }
  });

  ipcMain.handle('context-meter:sidebar-folders-action', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    let foldersMod = null;
    try {
      foldersMod = require('./meter-sidebar-folders');
      const rawReq = payload && typeof payload === 'object' ? payload : {};
      const reqBody = typeof foldersMod.stripUntrustedFolderRequestFields === 'function'
        ? foldersMod.stripUntrustedFolderRequestFields(rawReq)
        : {};
      const folderOpts = {
        ...(typeof foldersMod.resolveRuntimeFolderOptions === 'function'
          ? foldersMod.resolveRuntimeFolderOptions(rawReq)
          : {}),
        clientRequest: true
      };
      const act = String(reqBody.action || '').trim().toLowerCase();
      if (act === 'create_conversation') {
        try {
          if (process.env.AG_METER_TEST_MODE !== '1') {
            const { connect } = require('./local-api');
            folderOpts.lsApi = await connect({ timeoutMs: 4500 });
          }
        } catch {
          folderOpts.lsApi = null;
        }
      }
      const out = await foldersMod.dispatchSidebarFoldersAction(reqBody, folderOpts);
      return foldersMod.sanitizeFoldersResponseForClient(out, { fallbackError: 'sidebar_folders_failed' });
    } catch (err) {
      const errPayload = err?.code === 'SANDBOX_VIOLATION'
        ? { ok: false, error: 'SANDBOX_VIOLATION', code: 'SANDBOX_VIOLATION' }
        : { ok: false, error: err?.message || 'sidebar_folders_failed', ...(err?.code ? { code: err.code } : {}) };
      if (foldersMod && typeof foldersMod.sanitizeFoldersResponseForClient === 'function') {
        return foldersMod.sanitizeFoldersResponseForClient(errPayload, { fallbackError: 'sidebar_folders_failed' });
      }
      return errPayload;
    }
  });

  ipcMain.handle('context-meter:request-annotations', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const annMod = require('./meter-annotations');
      return typeof annMod.dispatchRequestAnnotationsAction === 'function'
        ? await annMod.dispatchRequestAnnotationsAction(
            payload && typeof payload === 'object' ? payload : {}
          )
        : { ok: false, error: 'request_annotations_unavailable' };
    } catch (err) {
      return { ok: false, error: err?.message || 'request_annotations_failed' };
    }
  });

  ipcMain.handle('context-meter:code-snippet-open-editor', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { openCodeSnippetSafe } = require('./meter-file-reveal');
      const { shell } = require('electron');
      const blocked = isMainExternalOpenBlockedInTestMode();
      const snippetExt = (typeof payload?.ext === 'string' && payload.ext.trim())
        ? payload.ext
        : ((typeof payload?.language === 'string' && payload.language.trim()) ? payload.language : 'txt');
      const out = await openCodeSnippetSafe(
        {
          content: typeof payload?.content === 'string' ? payload.content : (typeof payload?.code === 'string' ? payload.code : ''),
          ext: snippetExt
        },
        {
          blockedInTestMode: blocked,
          electronShell: blocked ? null : shell
        }
      );
      return {
        ok: Boolean(out?.ok),
        ...(out?.opened ? { opened: true } : {}),
        ...(typeof out?.openedAsText === 'boolean' ? { openedAsText: out.openedAsText } : {}),
        ...(out?.blockedInTestMode ? { blockedInTestMode: true } : {}),
        ...(out?.status ? { status: out.status } : {}),
        ...(out?.filePath ? { filePath: out.filePath } : {}),
        ...(out?.extension ? { extension: out.extension } : {}),
        ...(typeof out?.downgradedExtension === 'boolean' ? { downgradedExtension: out.downgradedExtension } : {}),
        ...(out?.error ? { error: out.error } : {})
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'open_editor_failed' };
    }
  });


  ipcMain.handle('context-meter:read-context-item', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const { readContextInventoryItemById } = require('./meter-collector');
    const itemId = typeof payload === 'string' ? payload : (payload?.itemId || '');
    return readContextInventoryItemById(itemId);
  });

  ipcMain.handle('context-meter:reveal-context-item', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { revealContextInventoryItemById } = require('./meter-collector');
      const { shell } = require('electron');
      const itemId = typeof payload === 'string' ? payload : (payload?.itemId || '');
      const effectiveShell = isMainExternalOpenBlockedInTestMode() ? null : shell;
      return runPublicFileAction(() => revealContextInventoryItemById(itemId, { electronShell: effectiveShell }), 'reveal_failed');
    } catch {
      return { ok: false, errorCode: 'reveal_failed' };
    }
  });

  ipcMain.handle('context-meter:open-context-item', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const { openContextInventoryItemById } = require('./meter-collector');
      const { shell } = require('electron');
      const itemId = typeof payload === 'string' ? payload : (payload?.itemId || '');
      const mode = (payload && typeof payload === 'object' && typeof payload.mode === 'string') ? payload.mode : 'default';
      const effectiveShell = isMainExternalOpenBlockedInTestMode() ? null : shell;
      return runPublicFileAction(() => openContextInventoryItemById(itemId, { mode, electronShell: effectiveShell }));
    } catch {
      return { ok: false, errorCode: 'open_failed', status: 'open_failed', openedAsText: false };
    }
  });

  ipcMain.handle('context-meter:read-session-file', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const { readSessionTouchedFile } = require('./meter-collector');
    return readSessionTouchedFile(payload && typeof payload === 'object' ? payload : {});
  });

  ipcMain.handle('context-meter:cloudcode-context-status', async (event) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return buildMainCloudCodeContextStatusPayload();
  });

  ipcMain.handle('context-meter:cloudcode-context-save', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      const {
        DEFAULT_CONTEXT_OVERRIDE_SPEC,
        normalizeContextOverrides
      } = require('./cloudcode-proxy');
      const proxyObj = getMainCloudCodeProxy();
      const request = (payload && typeof payload === 'object') ? payload : {};
      const saved = getPluginSettings();
      const hasExplicitEnabled = Object.hasOwn(request, 'enabled');
      const hasExplicitOverrides = Object.hasOwn(request, 'overrides');
      const hasExplicitAutoRebind = Object.hasOwn(request, 'autoRebind');
      const nextAutoRebind = hasExplicitAutoRebind
        ? request.autoRebind === true
        : Boolean(saved?.cloudCodeContextAutoRebind);
      if (!hasExplicitEnabled && !hasExplicitOverrides && hasExplicitAutoRebind) {
        proxyObj.setAutoRebind?.(nextAutoRebind);
        if (typeof savePluginSettingsAsync === 'function') {
          await savePluginSettingsAsync({ cloudCodeContextAutoRebind: nextAutoRebind });
        } else {
          savePluginSettings({ cloudCodeContextAutoRebind: nextAutoRebind });
        }
        return {
          ok: true,
          ...proxyObj.getStatus(),
          savedEnabled: Boolean(saved?.cloudCodeContextProxyEnabled),
          savedAutoRebind: nextAutoRebind,
          savedOverrides: (saved?.cloudCodeContextOverrides && typeof saved.cloudCodeContextOverrides === 'object')
            ? saved.cloudCodeContextOverrides
            : {}
        };
      }
      const nextEnabled = request.enabled === true;
      const rawOverrides = hasExplicitOverrides
        ? request.overrides
        : (saved?.cloudCodeContextOverrides || {});
      let nextOverrides = normalizeContextOverrides(rawOverrides);
      if (nextEnabled && !hasExplicitOverrides && Object.keys(nextOverrides).length === 0) {
        nextOverrides = { '*': DEFAULT_CONTEXT_OVERRIDE_SPEC };
      }
      const out = await proxyObj.applyConfig({
        enabled: nextEnabled,
        overrides: nextOverrides,
        autoRebind: nextAutoRebind,
        syncLs: request.syncLs !== false
      });
      const effectiveSavedEnabled = nextEnabled ? Boolean(out && out.ok) : false;
      const cloudCodeSavePayload = {
        cloudCodeContextProxyEnabled: effectiveSavedEnabled,
        cloudCodeContextAutoRebind: nextAutoRebind,
        cloudCodeContextOverrides: nextOverrides
      };
      if (typeof savePluginSettingsAsync === 'function') {
        await savePluginSettingsAsync(cloudCodeSavePayload);
      } else {
        savePluginSettings(cloudCodeSavePayload);
      }
      return {
        ...out,
        savedEnabled: effectiveSavedEnabled,
        savedAutoRebind: nextAutoRebind,
        savedOverrides: nextOverrides
      };
    } catch (e) {
      return { ok: false, error: e?.message || 'cloudcode_context_save_failed' };
    }
  });

  ipcMain.handle('context-meter:custom-models', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const req = payload && typeof payload === 'object' ? payload : {};
    const out = await handleCustomModelsAction(req);
    if (out && out.ok && (req.save || req.saveQuickEffort)) {
      notifyConfigChangedQuietly(options);
    }
    return out;
  });

  const replayManager = require('./request-replay').createReplayManager();
  const replaySenderCleanupWired = new Set();

  ipcMain.handle('context-meter:replay-request', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const req = payload && typeof payload === 'object' ? payload : {};
    const replayMod = require('./request-replay');
    const customModelsMod = require('./custom-models');
    const cfgPath = customModelsMod.resolveCustomModelsConfigPath(options);

    const actionCheck = replayMod.validateReplayAction(req.action);
    if (!actionCheck.ok) {
      return {
        ok: false,
        code: actionCheck.code,
        error: actionCheck.error
      };
    }

    if (actionCheck.action === 'list-models') {
      try {
        const cfg = customModelsMod.readConfig(cfgPath);
        return { ok: true, models: replayMod.listReplayModels(cfg) };
      } catch (err) {
        return { ok: false, models: [], error: err?.message || 'list_models_failed' };
      }
    }

    if (actionCheck.action === 'hydrate-context') {
      try {
        const request = req.request && typeof req.request === 'object' ? req.request : {};
        const isSafeReplayCascadeId = (val) => {
          if (val === undefined || val === null) return true;
          if (typeof val !== 'string') return false;
          const trimmed = val.trim();
          if (!trimmed) return true;
          if (trimmed.length > 128 || trimmed.includes('..')) return false;
          const lower = trimmed.toLowerCase();
          if (lower === 'default' || lower.startsWith('new:')) return false;
          return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(trimmed);
        };
        if (!isSafeReplayCascadeId(req.cascadeId) || !isSafeReplayCascadeId(request.cascadeId)) {
          return { ok: false, error: 'invalid_cascade_id' };
        }
        const cid =
          (typeof req.cascadeId === 'string' ? req.cascadeId.trim() : '') ||
          (typeof request.cascadeId === 'string' ? request.cascadeId.trim() : '');
        let timeline =
          req.fallbackTimeline && typeof req.fallbackTimeline === 'object'
            ? req.fallbackTimeline
            : null;
        let turnState = null;

        if (cid) {
          const senderAuthOpts = buildSenderOriginAuthOptions(event, url.origin);
          const resolveCsrfToken = createSenderCsrfResolver(event, url.origin);
          const loadTimeline =
            typeof options.collectSessionTimelineAsync === 'function'
              ? options.collectSessionTimelineAsync
              : collectSessionTimelineAsync;
          const loadTurnState =
            typeof options.collectTurnState === 'function'
              ? options.collectTurnState
              : collectTurnState;
          const tasks = [];
          if (!timeline && typeof loadTimeline === 'function') {
            tasks.push(
              Promise.resolve(
                loadTimeline(cid, {
                  origin: url.origin,
                  force: false,
                  ...senderAuthOpts
                })
              )
                .then((res) => {
                  timeline = res && typeof res === 'object' ? res : null;
                })
                .catch(() => {})
            );
          }
          if (typeof loadTurnState === 'function') {
            tasks.push(
              Promise.resolve(
                loadTurnState(url.origin, cid, {
                  ...senderAuthOpts,
                  ...(resolveCsrfToken ? { resolveCsrfToken } : {})
                })
              )
                .then((res) => {
                  turnState = res && typeof res === 'object' ? res : null;
                })
                .catch(() => {})
            );
          }
          if (tasks.length) await Promise.all(tasks);
        }

        const hydrated = replayMod.hydrateReplayContext({
          timeline,
          turnState,
          request,
          stepIndex: req.stepIndex ?? null,
          redactSecrets: req.redactSecrets !== false
        });
        return { ok: true, hydrated };
      } catch (err) {
        return { ok: false, error: err?.message || 'hydrate_context_failed' };
      }
    }

    const senderKey = event?.sender?.id ?? 'default';
    if (
      event?.sender &&
      typeof event.sender.once === 'function' &&
      !replaySenderCleanupWired.has(senderKey)
    ) {
      replaySenderCleanupWired.add(senderKey);
      event.sender.once('destroyed', () => {
        replaySenderCleanupWired.delete(senderKey);
        replayManager.abortSender(senderKey);
      });
    }

    return replayManager.runForSender(senderKey, {
      replayId:
        typeof req.replayId === 'string' && req.replayId.trim() ? req.replayId.trim() : undefined,
      modelRef: req.modelRef || req.model || '',
      systemInstruction: typeof req.systemInstruction === 'string' ? req.systemInstruction : '',
      messages: Array.isArray(req.messages) ? req.messages : [],
      tools: Array.isArray(req.tools) ? req.tools : [],
      effort: req.effort || '',
      temperature: req.temperature,
      maxOutputTokens: req.maxOutputTokens,
      deadlineMs: req.deadlineMs,
      redactSecrets: req.redactSecrets !== false,
      configPath: cfgPath,
      onEvent: (evt) => {
        try {
          if (event?.sender && !event.sender.isDestroyed?.()) {
            event.sender.send('context-meter:replay-event', evt);
          }
        } catch {}
      }
    });
  });

  ipcMain.handle('context-meter:replay-abort', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    const req = payload && typeof payload === 'object' ? payload : {};
    const senderKey = event?.sender?.id ?? 'default';
    const aborted = replayManager.abortSender(
      senderKey,
      typeof req.replayId === 'string' ? req.replayId.trim() : ''
    );
    return { ok: true, aborted };
  });

  ipcMain.handle('context-meter:config-backup-sync', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    return handleConfigBackupSyncRoute(payload, undefined, options);
  });

  ipcMain.handle('context-meter:swarm-session-status', async (event, payload = {}) => {
    const url = isLocalMainFrameSender(event);
    if (!url) throw new Error('仅允许本机主聊天窗口');
    try {
      return await handleSwarmSessionStatus(payload, { senderUrl: url });
    } catch (e) {
      return { ok: false, hasSwarm: false, sidecarFound: false, error: e?.message || 'swarm_status_failed' };
    }
  });

  if (typeof ipcMain.on === 'function') {
    ipcMain.on('context-meter:custom-model-labels-sync', (event) => {
      if (!isLocalMainFrameSender(event)) {
        event.returnValue = [];
        return;
      }
      try {
        event.returnValue = readCustomModelsBridgeThrottled().brandMeta;
      } catch {
        event.returnValue = [];
      }
    });
    ipcMain.on('context-meter:custom-role-ids-sync', (event) => {
      if (!isLocalMainFrameSender(event)) {
        event.returnValue = null;
        return;
      }
      try {
        event.returnValue = readCustomModelsBridgeThrottled().roleIds;
      } catch {
        event.returnValue = null;
      }
    });
  }

  const windowDragCtrl = createWindowDragController();
  registryEntry.windowDragCtrl = windowDragCtrl;
  ipcMain.handle('context-meter:window-drag-action', async (event, payload = {}) => {
    try {
      return windowDragCtrl.handleAction(event, payload && typeof payload === 'object' ? payload : {});
    } catch {
      return { ok: false, reason: 'internal_error' };
    }
  });
  if (typeof ipcMain.on === 'function') {
    ipcMain.on('context-meter:window-drag-move', (event, payload = {}) => {
      try {
        windowDragCtrl.handleMove(event, payload && typeof payload === 'object' ? payload : {});
      } catch { }
    });
  }
}

function getWindowWebContents(win) {
  if (!win || win.isDestroyed?.()) return null;

  try {
    const utils = require('./utils');
    if (typeof utils.getHubWebContents === 'function') {
      const wc = utils.getHubWebContents(win);
      if (wc && !wc.isDestroyed?.()) return wc;
    }
  } catch { }

  if (win.webContents && !win.webContents.isDestroyed?.()) return win.webContents;

  try {
    const children = win.contentView?.children;
    if (Array.isArray(children)) {
      for (const child of children) {
        if (child?.webContents && !child.webContents.isDestroyed?.()) {
          const url = child.webContents.getURL?.() || '';
          if (/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(url)) return child.webContents;
        }
      }
      for (const child of children) {
        if (child?.webContents && !child.webContents.isDestroyed?.()) {
          const url = child.webContents.getURL?.() || '';
          if (!url.startsWith('data:')) return child.webContents;
        }
      }
    }
  } catch { }
  return null;
}

function getActiveHubWindowOrigins() {
  const origins = [];
  const pushUrl = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    try {
      const m = rawUrl.trim().match(/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i);
      if (!m) return;
      const o = new URL(rawUrl.trim()).origin;
      if (o && !origins.includes(o)) origins.push(o);
    } catch { }
  };
  try {
    const utils = require('./utils');
    const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
    for (const win of wins) {
      const wc = getWindowWebContents(win);
      if (wc && !wc.isDestroyed?.()) pushUrl(wc.getURL?.());
    }
  } catch { }
  try {
    const { BrowserWindow, BaseWindow } = require('electron');
    const seenWins = new Set();
    const allWins = [
      ...(typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []),
      ...(typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])
    ];
    for (const win of allWins) {
      if (!win || seenWins.has(win)) continue;
      seenWins.add(win);
      const wc = getWindowWebContents(win);
      if (wc && !wc.isDestroyed?.()) pushUrl(wc.getURL?.());
    }
  } catch { }
  return origins;
}

function countOpenHostWindows() {
  const seenWins = new Set();
  const seenWcIds = new Set();
  let count = 0;
  const collectWin = (win) => {
    if (!win || seenWins.has(win) || win.isDestroyed?.()) return;
    seenWins.add(win);
    try {
      if (typeof win.isVisible === 'function' && !win.isVisible() && !win.isMinimized?.()) return;
      const wc = getWindowWebContents(win);
      if (wc && !wc.isDestroyed?.()) {
        const url = String(wc.getURL?.() || '').trim();
        if (url && !/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+/i.test(url)) return;
        const wcId = wc.id;
        if (wcId != null) {
          if (seenWcIds.has(wcId)) return;
          seenWcIds.add(wcId);
        }
      }
    } catch { }
    count += 1;
  };
  try {
    const utils = require('./utils');
    const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
    for (const w of wins) collectWin(w);
  } catch { }
  try {
    const { BrowserWindow, BaseWindow } = require('electron');
    const allWins = [
      ...(typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []),
      ...(typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])
    ];
    for (const w of allWins) collectWin(w);
  } catch { }
  if (count > 0) return count;
  return getActiveHubWindowOrigins().length;
}


const DWM_COLOR_NONE = 0xFFFFFFFE;
const DWM_COLOR_DEFAULT = 0xFFFFFFFF;
let lastDwmFrameSigByWin = new WeakMap();
const DWM_CIRCUIT_FILE_NAME = 'dwm-helper-circuit.json';
let dwmHelperCircuitLoaded = false;
let dwmHelperCircuitBroken = false;
let dwmHelperCircuitReason = null;
let dwmHelperCircuitLogged = false;
let dwmHelperProbeInFlight = false;
let dwmHelperVerifiedOnce = false;

function getDwmCircuitFilePath(options = {}) {
  const dir = options._stateDir || getStateDir();
  return path.join(dir, DWM_CIRCUIT_FILE_NAME);
}

function loadPersistedDwmHelperCircuit(options = {}) {
  if (options._skipPersistedCircuit === true) return dwmHelperCircuitBroken;
  if (dwmHelperCircuitLoaded && !options._stateDir) return dwmHelperCircuitBroken;
  if (!options._stateDir) dwmHelperCircuitLoaded = true;
  try {
    const fp = getDwmCircuitFilePath(options);
    if (!fs.existsSync(fp)) return dwmHelperCircuitBroken;
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
    if (
      raw
      && raw.disabled === true
      && raw.reason !== 'netfx_unavailable'
      && String(raw.pluginVersion || '') === String(PROJECT_VERSION || '')
    ) {
      dwmHelperCircuitBroken = true;
      dwmHelperCircuitReason = String(raw.reason || 'helper_circuit_open');
    }
  } catch { }
  return dwmHelperCircuitBroken;
}

function tripDwmHelperCircuit(reason, details = {}, options = {}) {
  const safeReason = String(reason || 'helper_failed');
  dwmHelperCircuitBroken = true;
  dwmHelperCircuitReason = safeReason;
  dwmHelperCircuitLoaded = true;
  dwmHelperProbeInFlight = false;
  if (!dwmHelperCircuitLogged) {
    dwmHelperCircuitLogged = true;
    logDiagnostic('win11_dwm_frame:circuit_open', {
      reason: safeReason,
      pluginVersion: PROJECT_VERSION,
      ...details
    });
  }
  const shouldPersist = (
    options._skipPersistedCircuit !== true
    && safeReason !== 'netfx_unavailable'
    && (!details?.simulated || Boolean(options._stateDir))
  );
  if (shouldPersist) {
    try {
      const fp = getDwmCircuitFilePath(options);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      fs.writeFileSync(fp, JSON.stringify({
        disabled: true,
        pluginVersion: PROJECT_VERSION,
        reason: safeReason,
        error: details?.error ? String(details.error).slice(0, 300) : null,
        updatedAt: new Date().toISOString()
      }, null, 2), 'utf8');
    } catch { }
  }
}

function resetWin11DwmHelperStateForTest() {
  lastDwmFrameSigByWin = new WeakMap();
  dwmHelperCircuitLoaded = false;
  dwmHelperCircuitBroken = false;
  dwmHelperCircuitReason = null;
  dwmHelperCircuitLogged = false;
  dwmHelperProbeInFlight = false;
  dwmHelperVerifiedOnce = false;
  try {
    const { resetNetFrameworkCheckCacheForTest } = require('./meter-cli-launcher');
    if (typeof resetNetFrameworkCheckCacheForTest === 'function') {
      resetNetFrameworkCheckCacheForTest();
    }
  } catch { }
}

function isWindowUsingCustomControls(win, options = null) {
  if (options && options.customWindowControls === true) return true;
  if (!win) return false;
  try {
    const utils = require('./utils');
    if (typeof utils?.hasCustomWindowControls === 'function') {
      return Boolean(utils.hasCustomWindowControls(win));
    }
  } catch { }
  if (process.platform !== 'darwin') {
    try {
      const cwc = require('./customWindowControls');
      if (cwc && (typeof cwc.CUSTOM_WINDOW_CONTROLS_ARG === 'string' || typeof cwc.windowControlsHtml === 'function')) {
        return true;
      }
    } catch { }
  }
  return false;
}

function hexToWin32ColorRef(hexOrKeyword) {
  const raw = String(hexOrKeyword || '').trim().toLowerCase();
  if (raw === 'none') return DWM_COLOR_NONE;
  if (raw === 'default') return DWM_COLOR_DEFAULT;
  const m = raw.match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff);
}

function isDarkHexColor(hex) {
  const m = String(hex || '').trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) < 128;
}

function parseNativeWindowHandleId(win) {
  try {
    if (!win || typeof win.getNativeWindowHandle !== 'function') return '';
    const buf = win.getNativeWindowHandle();
    if (!Buffer.isBuffer(buf) || buf.length < 4) return '';
    if (buf.length >= 8 && typeof buf.readBigUInt64LE === 'function') {
      const val = buf.readBigUInt64LE(0);
      return val > 0n ? val.toString(10) : '';
    }
    const val32 = buf.readUInt32LE(0);
    return val32 > 0 ? String(val32) : '';
  } catch {
    return '';
  }
}

function syncNativeThemeSourceForHost(options = {}) {
  const themeObj = options._nativeTheme || nativeTheme;
  if (!themeObj || typeof themeObj !== 'object') return null;
  let mode = String(options.themeMode || '').trim().toLowerCase();
  if (mode !== 'dark' && mode !== 'light' && mode !== 'auto' && mode !== 'system') {
    try {
      const readCfg = options._readHostThemeConfig || require('./local-api').readHostThemeConfig;
      const cfg = typeof readCfg === 'function' ? readCfg() : null;
      if (cfg && typeof cfg.mode === 'string') {
        mode = cfg.mode.trim().toLowerCase();
      }
    } catch { }
  }
  const targetSource = mode === 'dark'
    ? 'dark'
    : (mode === 'light' ? 'light' : (mode === 'auto' || mode === 'system' ? 'system' : null));
  if (targetSource && themeObj.themeSource !== targetSource) {
    try { themeObj.themeSource = targetSource; } catch { }
  }
  return { mode: mode || 'auto', themeSource: themeObj.themeSource || null };
}

function resolvePreferredHostDarkState(options = {}) {
  if (typeof options.isDark === 'boolean') return options.isDark;
  const fromColor = isDarkHexColor(options.color);
  if (fromColor !== null) return fromColor;
  const explicitMode = String(options.themeMode || '').trim().toLowerCase();
  if (explicitMode === 'dark') return true;
  if (explicitMode === 'light') return false;
  try {
    const readCfg = options._readHostThemeConfig || require('./local-api').readHostThemeConfig;
    const cfg = typeof readCfg === 'function' ? readCfg() : null;
    if (cfg?.mode === 'dark') return true;
    if (cfg?.mode === 'light') return false;
  } catch { }
  const themeObj = options._nativeTheme || nativeTheme;
  if (themeObj && typeof themeObj.shouldUseDarkColors === 'boolean') {
    return themeObj.shouldUseDarkColors;
  }
  return true;
}

function syncWin11WindowFrameBorder(win, options = {}) {
  const platform = options._platform || process.platform;
  if (platform !== 'win32' || !win || win.isDestroyed?.()) {
    return { applied: false, skipped: true, reason: 'unsupported_or_destroyed' };
  }
  syncNativeThemeSourceForHost(options);
  const isDark = resolvePreferredHostDarkState(options);
  const rawColor = String(options.color || '').trim();
  const surfaceHex = /^#[0-9a-f]{6}$/i.test(rawColor)
    ? rawColor.toLowerCase()
    : (isDark ? '#212121' : '#fafafa');

  try {
    if (typeof win.setBackgroundColor === 'function') {
      win.setBackgroundColor(surfaceHex);
    }
  } catch { }

  const hwndStr = options._hwndStr || parseNativeWindowHandleId(win);
  if (!hwndStr) {
    return { applied: false, skipped: true, reason: 'no_hwnd', isDark, surfaceHex };
  }

  const borderColorRef = isDark
    ? (hexToWin32ColorRef(surfaceHex) ?? hexToWin32ColorRef('#212121'))
    : DWM_COLOR_DEFAULT;
  const captionColorRef = isDark
    ? (hexToWin32ColorRef(surfaceHex) ?? hexToWin32ColorRef('#212121'))
    : DWM_COLOR_DEFAULT;

  loadPersistedDwmHelperCircuit(options);
  if (dwmHelperCircuitBroken) {
    return {
      applied: false,
      skipped: true,
      circuitBroken: true,
      reason: dwmHelperCircuitReason || 'helper_circuit_open',
      isDark,
      surfaceHex
    };
  }

  const sig = `${hwndStr}|${isDark ? 1 : 0}|${borderColorRef}|${captionColorRef}`;
  if (!options.force && lastDwmFrameSigByWin.get(win) === sig) {
    return { applied: false, skipped: true, reason: 'unchanged', sig, isDark, surfaceHex };
  }

  const execFn = options._execFile || execFile;
  const allowSimulated = (
    process.env.AG_METER_TEST_MODE === '1'
    || Boolean(options._stateDir)
    || options._allowSimulate === true
  );
  const simNetFxUnavailable = allowSimulated && String(process.env.AG_SIMULATE_NETFX_UNAVAILABLE || '').trim() === '1';
  const simHelperFail = allowSimulated && String(process.env.AG_SIMULATE_HELPER_FAIL || '').trim() === '1';
  if (
    process.env.AG_METER_TEST_MODE === '1'
    && !options._execFile
    && !options._checkNetFx
    && !options._queryRegistry
    && !options._execFileSync
    && !simNetFxUnavailable
    && !simHelperFail
  ) {
    lastDwmFrameSigByWin.set(win, sig);
    return { applied: true, simulated: true, sig, isDark, surfaceHex, borderColorRef, captionColorRef };
  }

  let netfxStatus = null;
  try {
    if (typeof options._checkNetFx === 'function') {
      netfxStatus = options._checkNetFx();
    } else {
      const { checkNetFramework45Available } = require('./meter-cli-launcher');
      netfxStatus = checkNetFramework45Available({
        _platform: options._platform,
        _queryRegistry: options._queryRegistry,
        _execFileSync: options._execFileSync,
        _env: options._env,
        _allowSimulate: allowSimulated
      });
    }
  } catch {
    netfxStatus = { available: false, release: null, reason: 'netfx_unavailable' };
  }
  if (!netfxStatus || !netfxStatus.available) {
    tripDwmHelperCircuit('netfx_unavailable', {
      hwnd: hwndStr,
      release: netfxStatus?.release ?? null,
      simulated: Boolean(netfxStatus?.simulated)
    }, options);
    return {
      applied: false,
      skipped: true,
      circuitBroken: true,
      reason: 'netfx_unavailable',
      isDark,
      surfaceHex
    };
  }

  if (!dwmHelperVerifiedOnce && dwmHelperProbeInFlight) {
    return {
      applied: false,
      skipped: true,
      reason: 'probe_in_flight',
      isDark,
      surfaceHex
    };
  }

  let helperPath = options._helperPath || '';
  if (!helperPath) {
    try {
      const { resolveHelperExecutable } = require('./meter-cli-launcher');
      const probed = typeof resolveHelperExecutable === 'function' ? resolveHelperExecutable() : null;
      helperPath = probed?.ok && probed.helperPath ? probed.helperPath : '';
    } catch { }
  }
  if (!helperPath) {
    return { applied: false, skipped: true, reason: 'helper_not_found', isDark, surfaceHex };
  }

  const args = [
    '--set-dwm-frame',
    hwndStr,
    isDark ? '1' : '0',
    `0x${(borderColorRef >>> 0).toString(16).padStart(8, '0')}`,
    `0x${(captionColorRef >>> 0).toString(16).padStart(8, '0')}`
  ];
  lastDwmFrameSigByWin.set(win, sig);

  if (simHelperFail && !options._execFile) {
    tripDwmHelperCircuit('helper_failed', {
      hwnd: hwndStr,
      simulated: true,
      error: 'Simulated helper startup failure'
    }, options);
    return {
      applied: false,
      circuitBroken: true,
      reason: 'helper_failed',
      simulated: true,
      isDark,
      surfaceHex
    };
  }

  if (!dwmHelperVerifiedOnce) {
    dwmHelperProbeInFlight = true;
  }

  try {
    execFn(helperPath, args, { windowsHide: true, timeout: 3000 }, (err, stdout) => {
      dwmHelperProbeInFlight = false;
      if (!err) {
        dwmHelperVerifiedOnce = true;
        return;
      }
      const outText = String(stdout || '');
      const isTransientWindowGone = (
        Boolean(win.isDestroyed?.())
        || Number(err?.code) === 3
        || /window not found/i.test(outText)
      );
      if (isTransientWindowGone) {
        try { lastDwmFrameSigByWin.delete(win); } catch { }
        return;
      }
      tripDwmHelperCircuit('helper_failed', {
        hwnd: hwndStr,
        code: err?.code ?? null,
        killed: Boolean(err?.killed),
        error: err?.message || String(err)
      }, options);
    });
    return { applied: true, sig, hwnd: hwndStr, isDark, surfaceHex, borderColorRef, captionColorRef, args };
  } catch (err) {
    tripDwmHelperCircuit('helper_spawn_error', {
      hwnd: hwndStr,
      error: err?.message || String(err)
    }, options);
    return { applied: false, circuitBroken: true, reason: 'helper_spawn_error', error: err?.message || String(err) };
  }
}

function syncAllOpenWin11WindowFrames(options = {}) {
  if ((options._platform || process.platform) !== 'win32') return 0;
  const seen = new Set();
  const list = [];
  const pushWin = (w) => {
    if (!w || seen.has(w) || w.isDestroyed?.()) return;
    seen.add(w);
    list.push(w);
  };
  try {
    const utils = require('./utils');
    const wins = typeof utils?.getHubWindows === 'function' ? utils.getHubWindows() : [];
    for (const w of wins) pushWin(w);
  } catch { }
  try {
    const { BrowserWindow, BaseWindow } = require('electron');
    for (const w of (typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : [])) pushWin(w);
    for (const w of (typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])) pushWin(w);
  } catch { }
  for (const w of list) {
    syncWin11WindowFrameBorder(w, options);
  }
  return list.length;
}

function syncWindowOverlayHeight(win) {
  try {
    if (!win || process.platform === 'darwin' || win.isDestroyed?.() || isWindowUsingCustomControls(win) || typeof win.setTitleBarOverlay !== 'function') return;
    const wc = getWindowWebContents(win);
    const zf = typeof wc?.getZoomFactor === 'function' ? wc.getZoomFactor() : 1;
    const baseH = 30;
    const targetH = Math.max(26, Math.min(48, Math.round(baseH * (Number.isFinite(zf) && zf > 0 ? zf : 1))));
    if (lastOverlayHeightByWin.get(win) === targetH) return;
    win.setTitleBarOverlay({ height: targetH });
    lastOverlayHeightByWin.set(win, targetH);
  } catch { }
}

const INJECT_RETRY_DELAYS_MS = Object.freeze([300, 600, 1000, 1500, 2500]);
const INJECT_ERROR_RETRY_DELAYS_MS = Object.freeze([350, 1000, 2500]);
const IN_PAGE_NAV_ALIVE_COOLDOWN_MS = 60000;
const IN_PAGE_SKIP_PROBE_COOLDOWN_MS = IN_PAGE_NAV_ALIVE_COOLDOWN_MS;
const IN_PAGE_IDLE_PROBE_DEFER_MS = 1200;
const SOFT_EVENT_ALIVE_COOLDOWN_MS = IN_PAGE_NAV_ALIVE_COOLDOWN_MS;
const DID_START_LOADING_DIAG_THROTTLE_MS = 5000;
const COOLDOWN_ARMOR_TRIGGERS = new Set([
  'did-navigate-in-page',
  'win-focus',
  'win-show',
  'win-restore',
  'app-activate',
  'second-instance',
  'focus-hook'
]);

function safeDiagnosticUrl(wcOrUrl) {
  try {
    const raw = typeof wcOrUrl === 'string'
      ? wcOrUrl
      : (typeof wcOrUrl?.getURL === 'function' ? String(wcOrUrl.getURL() || '') : '');
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      return `${parsed.origin}${parsed.pathname}`.slice(0, 64);
    } catch {
      return raw.slice(0, 64);
    }
  } catch {
    return '';
  }
}

function clearDeferredInPageProbeTimer(wc) {
  if (!wc) return;
  const prev = deferredInPageProbeTimers.get(wc);
  if (prev) {
    clearTimeout(prev);
    deferredInPageProbeTimers.delete(wc);
  }
}

function resetWebContentsAliveState(wc) {
  if (!wc) return;
  clearDeferredInPageProbeTimer(wc);
  wc.__agDocumentAliveConfirmed = false;
  wc.__agLastAliveConfirmedAt = 0;
  wc.__agLastAliveOrigin = '';
}

function scheduleDeferredInPageIdleProbe(win, wc, expectedOrigin, delayMs = IN_PAGE_IDLE_PROBE_DEFER_MS, trigger = 'did-navigate-in-page') {
  if (!win || win.isDestroyed?.() || !wc || wc.isDestroyed?.()) return false;
  clearDeferredInPageProbeTimer(wc);
  const waitMs = Number.isFinite(Number(delayMs)) ? Math.max(50, Number(delayMs)) : IN_PAGE_IDLE_PROBE_DEFER_MS;
  const timer = setTimeout(() => {
    if (deferredInPageProbeTimers.get(wc) === timer) {
      deferredInPageProbeTimers.delete(wc);
    }
    if (!win || win.isDestroyed?.() || !wc || wc.isDestroyed?.()) return;
    const currentUrl = wc.getURL?.() || '';
    const currentOrigin = (() => { try { return new URL(currentUrl).origin; } catch { return ''; } })();
    if (!currentOrigin || (expectedOrigin && currentOrigin !== expectedOrigin)) return;
    void ensureMeterInjected(win, {
      force: false,
      softEvent: true,
      inPageNavigation: true,
      idleProbeExecution: true,
      trigger: String(trigger || 'did-navigate-in-page')
    });
  }, waitMs);
  timer.unref?.();
  deferredInPageProbeTimers.set(wc, timer);
  return true;
}

function scheduleInjectionRetry(win, options, delays) {
  const attempt = Number(options.attempt || 0);
  if (attempt >= delays.length || !win || win.isDestroyed?.()) return false;
  const prevTimer = injectionTimers.get(win);
  if (prevTimer) clearTimeout(prevTimer);
  const t = setTimeout(() => {
    injectionTimers.delete(win);
    if (!win || win.isDestroyed?.()) return;
    void ensureMeterInjected(win, { ...options, attempt: attempt + 1 });
  }, delays[attempt]);
  t.unref?.();
  injectionTimers.set(win, t);
  return true;
}

async function runEnsureMeterInjected(win, options = {}) {
  try {
    if (!win || win.isDestroyed?.()) return false;
    const wc = getWindowWebContents(win);
    if (!wc || wc.isDestroyed?.()) {
      scheduleInjectionRetry(win, options, INJECT_RETRY_DELAYS_MS);
      return false;
    }
    const url = wc.getURL?.() || '';
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(url)) {
      scheduleInjectionRetry(win, options, INJECT_RETRY_DELAYS_MS);
      return false;
    }

    syncWindowOverlayHeight(win);
    const curOrigin = (() => { try { return new URL(url).origin; } catch { return ''; } })();
    const trigger = String(options?.trigger || 'unknown');

    if (!options.force) {
      const nowAliveCheck = Date.now();
      const lastAliveAt = wc.__agLastAliveConfirmedAt || 0;
      const lastAliveOrigin = wc.__agLastAliveOrigin || '';
      const docAliveConfirmed = wc.__agDocumentAliveConfirmed === true;
      const sameAliveDocument = Boolean(
        docAliveConfirmed
        && lastAliveAt > 0
        && url
        && curOrigin
        && curOrigin === lastAliveOrigin
      );
      const isCooldownWakeTrigger = Boolean(
        options.softEvent === true
        || options.inPageNavigation === true
        || COOLDOWN_ARMOR_TRIGGERS.has(trigger)
      );

      if (sameAliveDocument && isCooldownWakeTrigger) {
        const elapsed = nowAliveCheck - lastAliveAt;
        const cooldownMs = Number.isFinite(Number(options.inPageCooldownMs))
          ? Math.max(0, Number(options.inPageCooldownMs))
          : IN_PAGE_NAV_ALIVE_COOLDOWN_MS;
        if (elapsed < cooldownMs) {
          return false;
        }
        if (options.inPageNavigation === true && !options.idleProbeExecution) {
          scheduleDeferredInPageIdleProbe(win, wc, curOrigin, options.idleProbeDelayMs, trigger);
          return true;
        }
      }

      try {

        const probeScript = '((window.__AGContextMeter && (window.__AGContextMeter.isPluginSuspended?.() === true || window.__AGContextMeterPluginGate?.isSuspended?.() === true)) || (window.__AGContextMeter && document.getElementById("ag-context-meter") && window.__AGContextMeter.alive !== false)) ? true : (window.__AGContextMeter && window.__AGContextMeter.alive !== false ? "detached" : false)';
        const probeStartMs = Date.now();
        const probeResult = await wc.executeJavaScript(probeScript, false);
        const ipcMs = Math.max(0, Date.now() - probeStartMs);

        if (probeResult === true || probeResult === 'alive') {
          clearDeferredInPageProbeTimer(wc);
          wc.__agLastAliveConfirmedAt = Date.now();
          wc.__agLastAliveOrigin = curOrigin;
          wc.__agDocumentAliveConfirmed = true;
          logDiagnostic('inject:alive_already', {
            wcId: wc.id,
            trigger,
            ipcMs,
            url: safeDiagnosticUrl(wc)
          });
          return true;
        }

        if (probeResult === 'detached') {
          const healStartMs = Date.now();
          const healed = await wc.executeJavaScript(
            'Boolean(window.__AGContextMeter && typeof window.__AGContextMeter.ensureAlive === "function" && window.__AGContextMeter.ensureAlive() === true)',
            false
          );
          const healIpcMs = Math.max(0, Date.now() - healStartMs);
          if (healed === true) {
            clearDeferredInPageProbeTimer(wc);
            wc.__agLastAliveConfirmedAt = Date.now();
            wc.__agLastAliveOrigin = curOrigin;
            wc.__agDocumentAliveConfirmed = true;
            logDiagnostic('inject:healed_detached', {
              wcId: wc.id,
              trigger,
              ipcMs: ipcMs + healIpcMs,
              url: safeDiagnosticUrl(wc)
            });
            return true;
          }
        }
      } catch { }
    } else {
      clearDeferredInPageProbeTimer(wc);
    }

    const runtimeSource = getMeterSource();
    if (!runtimeSource) {
      logDiagnostic('inject:empty_source', { wcId: wc.id, trigger });
      return false;
    }

    const res = await wc.executeJavaScript(runtimeSource);
    if (res !== false) {
      wc.__agLastAliveConfirmedAt = Date.now();
      wc.__agLastAliveOrigin = curOrigin;
      wc.__agDocumentAliveConfirmed = true;
    }
    logDiagnostic('inject:executed', { wcId: wc.id, trigger, result: res, url: safeDiagnosticUrl(wc) });
    return res !== false;
  } catch (error) {
    const attempt = Number(options.attempt || 0);
    logDiagnostic('inject:catch_error', { attempt, trigger: String(options?.trigger || 'unknown'), error: error?.message || String(error) });
    if (!scheduleInjectionRetry(win, options, INJECT_ERROR_RETRY_DELAYS_MS)) {
      console.warn('[Context Meter]', error?.message || String(error));
    }
    return false;
  }
}

async function ensureMeterInjected(win, options = {}) {
  if (!win || win.isDestroyed?.() || reportSandboxWindows.has(win)) return false;
  const existing = inFlightInjections.get(win);
  if (!existing && pendingForceInjections.has(win)) {
    return pendingForceInjections.get(win).promise;
  }
  if (existing) {
    if (options?.force === true && !existing.isForce) {
      let pending = pendingForceInjections.get(win);
      if (!pending) {
        pending = { options: { ...options, attempt: 0 }, promise: null };
        pending.promise = existing.promise.then(() => {
          if (pendingForceInjections.get(win) === pending) {
            pendingForceInjections.delete(win);
          }
          if (!win || win.isDestroyed?.()) return false;
          return ensureMeterInjected(win, pending.options);
        });
        pendingForceInjections.set(win, pending);
      } else {
        pending.options = { ...options, attempt: 0 };
      }
      return pending.promise;
    }
    const pending = pendingForceInjections.get(win);
    return pending ? pending.promise : existing.promise;
  }

  const isForce = options?.force === true;
  const task = (async () => {
    try {
      return await runEnsureMeterInjected(win, options);
    } finally {
      if (inFlightInjections.get(win)?.promise === task) {
        inFlightInjections.delete(win);
      }
    }
  })();
  inFlightInjections.set(win, { promise: task, isForce });
  return task;
}

exports.ensureMeterInjected = ensureMeterInjected;

let disposeQuotaClock = null;
let quotaAutoStartHost;
const quotaWindows = new Set();
function localQuotaWindows() {
  const windows = [];
  for (const win of quotaWindows) {
    if (!win || win.isDestroyed?.()) { quotaWindows.delete(win); continue; }
    const sender = getWindowWebContents(win);
    if (!sender || sender.isDestroyed?.() || isRemoteSenderSession(sender)) continue;
    const origin = normalizeLoopbackOrigin(sender.getURL?.());
    if (origin) windows.push({ origin, sender });
  }
  return windows;
}

async function connectLocalQuotaWindow({ origin }) {
  const found = localQuotaWindows().find(w => w.origin === origin);
  if (!found) throw Error('quota_window_unavailable');
  const event = { sender: found.sender };
  const client = await require('./local-api').connect({
    origin, allowDaemonFallback: false,
    ...buildSenderOriginAuthOptions(event, origin),
    resolveCsrfToken: createSenderCsrfResolver(event, origin)
  });
  if (client?.origin !== origin || !localQuotaWindows().some(w => w.origin === origin && w.sender === found.sender)) {
    throw Error('quota_window_changed');
  }
  return client;
}

async function isQuotaRendererBusy() {
  for (const { sender } of localQuotaWindows()) {
    let timeout;
    try {
      const busy = await Promise.race([
        sender.executeJavaScript('window.__AGContextMeter?.getLiveAutoSwitchGuardState?.()?.isGenerating === true'),
        new Promise(resolve => { timeout = setTimeout(() => resolve(true), 1500); })
      ]);
      if (busy) return true;
    } catch { return true; }
    finally { clearTimeout(timeout); }
  }
  return false;
}

function detachWebContentsMeter(wc) {
  if (!wc) return false;
  clearDeferredInPageProbeTimer(wc);
  const cleanup = wcCleanupFns.get(wc);
  if (typeof cleanup === 'function') {
    wcCleanupFns.delete(wc);
    try { cleanup(); } catch { }
    return true;
  }
  boundWebContents.delete(wc);
  return false;
}

function clearWindowPendingTimers(win) {
  if (!win) return;
  const injTimer = injectionTimers.get(win);
  if (injTimer) {
    clearTimeout(injTimer);
    injectionTimers.delete(win);
  }
  const probeTimer = wcProbeTimers.get(win);
  if (probeTimer) {
    clearInterval(probeTimer);
    wcProbeTimers.delete(win);
  }
}

function detachWindowMeter(win) {
  if (!win) return false;
  clearWindowPendingTimers(win);
  inFlightInjections.delete(win);
  pendingForceInjections.delete(win);
  lastOverlayHeightByWin.delete(win);
  quotaWindows.delete(win);
  activeBoundWindows.delete(win);
  const cleanup = windowCleanupFns.get(win);
  if (typeof cleanup === 'function') {
    windowCleanupFns.delete(win);
    try { cleanup(); } catch { }
    return true;
  }
  boundWindows.delete(win);
  return false;
}

function disposeMeterMain(options = {}) {
  const targetIpc = options.ipcMain || ipcMain;
  for (const win of Array.from(activeBoundWindows)) {
    detachWindowMeter(win);
  }
  closeMainCustomModelsWatcher();
  clearTrackedTimeoutSet(secondInstanceTimers);
  clearTrackedTimeoutSet(startupMaintenanceTimers);
  clearPeriodicMaintenanceIntervals();
  try { disposeQuotaClock?.(); } catch { }
  disposeQuotaClock = null;
  try { quotaAutoStartHost?.dispose?.(); } catch { }
  quotaAutoStartHost = null;
  quotaWindows.clear();
  stagedNativeContextMenus.clear();
  capturedCsrfByOrigin.clear();
  invalidateReadOnlyBridgeCache('all');
  trimMeterSourceCache({ includeAll: true });
  deferredAsarUpdateHelperDispatched = false;
  hostRestartInFlight = false;

  if (options.unbindApp !== false && app && appLifecycleListeners.length > 0) {
    while (appLifecycleListeners.length > 0) {
      const item = appLifecycleListeners.pop();
      removeEmitterListener(app, item.event, item.listener);
    }
  }
  const targetEntry = targetIpc ? ipcHandlerRegistry.get(targetIpc) : null;
  if (targetEntry) {
    cleanupHostConfigWatch(targetEntry);
  }
  unregisterMeterIpcHandlers(targetIpc);
  return { ok: true };
}

function getMeterMainLifecycleStatsForTest(ipcTarget = ipcMain) {
  const ipcEntry = ipcTarget ? ipcHandlerRegistry.get(ipcTarget) : null;
  return {
    activeBoundWindows: activeBoundWindows.size,
    quotaWindows: quotaWindows.size,
    stagedNativeContextMenus: stagedNativeContextMenus.size,
    secondInstanceTimers: secondInstanceTimers.size,
    startupMaintenanceTimers: startupMaintenanceTimers.size,
    appLifecycleListeners: appLifecycleListeners.length,
    hasCustomModelsWatcher: Boolean(mainCustomModelsFileWatcher),
    hasPendingLsRestartTimer: Boolean(mainCustomModelsPendingRestartTimer),
    hasHostConfigWatcher: Boolean(ipcEntry && ipcEntry.hostConfigWatcher),
    hasHostConfigWatchTimer: Boolean(ipcEntry && ipcEntry.hostConfigWatchTimer),
    registeredIpcHandles: ipcEntry ? ipcEntry.handles.size : 0,
    registeredIpcListeners: ipcEntry ? ipcEntry.listeners.length : 0,
    chineseBridgeCacheSize: chineseConfigBridgeCache.size,
    customModelsBridgeCacheSize: customModelsBridgeCache.size
  };
}

exports.installContextMeter = function (win) {
  registerIpcOnce();
  maybeStartMainCloudCodeProxyBootRestore();
  if (!win || win.isDestroyed?.() || creatingReportSandboxWindowCount > 0 || reportSandboxWindows.has(win)) return;

  logDiagnostic('install:win_called', { winId: win.id, isDestroyed: win.isDestroyed?.() });

  const attachedWcs = new Set();

  if (!boundWindows.has(win)) {
    boundWindows.add(win);
    activeBoundWindows.add(win);
    if (app) {
      quotaWindows.add(win);
      if (!disposeQuotaClock) {
        let powerMonitor;
        try { powerMonitor = require('electron').powerMonitor; } catch {  }
        disposeQuotaClock = require('./meter-collector').startQuotaBoundaryClock({
          getOrigins: () => localQuotaWindows().map(w => w.origin),
          connect: connectLocalQuotaWindow, powerMonitor
        });
      }
      quotaAutoStartHost ||= require('./meter-collector').startQuotaAutoStartHost({
        getOrigins: () => localQuotaWindows().map(w => w.origin),
        connect: connectLocalQuotaWindow,
        isGenerating: isQuotaRendererBusy
      });
    }
    const ensureHiddenMenuBar = () => {
      if (process.platform !== 'win32') return;
      try {
        if (typeof win.setMenuBarVisibility === 'function' && (typeof win.isMenuBarVisible !== 'function' || win.isMenuBarVisible() !== false)) {
          win.setMenuBarVisibility(false);
        }
        if (win.autoHideMenuBar !== true) {
          win.autoHideMenuBar = true;
        }
      } catch { }
    };
    ensureHiddenMenuBar();
    syncWin11WindowFrameBorder(win);
    const createWinVisibleOrActiveHandler = (trigger) => () => {
      ensureHiddenMenuBar();
      syncWin11WindowFrameBorder(win);
      void ensureMeterInjected(win, { force: false, softEvent: true, trigger });
    };
    const onWinShow = createWinVisibleOrActiveHandler('win-show');
    const onWinRestore = createWinVisibleOrActiveHandler('win-restore');
    const onWinFocus = createWinVisibleOrActiveHandler('win-focus');
    const onWinUnmaximize = () => {
      ensureHiddenMenuBar();
      syncWin11WindowFrameBorder(win, { force: true });
    };
    const onWinClose = (event) => {
      if (shouldInterceptWindowClose(win)) {
        if (typeof event?.preventDefault === 'function') {
          event.preventDefault();
          if (typeof win.hide === 'function') win.hide();
        }
      }
    };
    const onWinClosed = () => {
      detachWindowMeter(win);
    };

    win.on?.('show', onWinShow);
    win.on?.('restore', onWinRestore);
    win.on?.('focus', onWinFocus);
    win.on?.('unmaximize', onWinUnmaximize);

    try {
      win.on?.('close', onWinClose);
    } catch { }
    try {
      win.once?.('closed', onWinClosed);
    } catch { }

    windowCleanupFns.set(win, () => {
      clearWindowPendingTimers(win);
      removeEmitterListener(win, 'show', onWinShow);
      removeEmitterListener(win, 'restore', onWinRestore);
      removeEmitterListener(win, 'focus', onWinFocus);
      removeEmitterListener(win, 'unmaximize', onWinUnmaximize);
      removeEmitterListener(win, 'close', onWinClose);
      removeEmitterListener(win, 'closed', onWinClosed);
      for (const boundWc of attachedWcs) {
        detachWebContentsMeter(boundWc);
      }
      attachedWcs.clear();
      boundWindows.delete(win);
    });
  }

  const bindToWc = (wc) => {
    if (!wc || boundWebContents.has(wc)) return;
    boundWebContents.add(wc);
    attachedWcs.add(wc);
    attachSessionCsrfCapture(wc.session);
    logDiagnostic('bind:wc_attached', { wcId: wc.id, url: wc.getURL?.()?.slice(0, 32) });

    const onDidStartLoading = () => {

      const now = Date.now();
      const prevLogAt = Number(wc.__agLastDidStartLoadingLogAt || 0);
      if (now - prevLogAt >= DID_START_LOADING_DIAG_THROTTLE_MS) {
        wc.__agLastDidStartLoadingLogAt = now;
        const isMainFrame = typeof wc.isLoadingMainFrame === 'function' ? Boolean(wc.isLoadingMainFrame()) : null;
        logDiagnostic('event:did-start-loading', { wcId: wc.id, isMainFrame, url: safeDiagnosticUrl(wc) });
      }
    };
    const onRenderProcessGone = () => {
      resetWebContentsAliveState(wc);
      logDiagnostic('event:render-process-gone', { wcId: wc.id });
    };
    const onDidFinishLoad = () => {
      clearDeferredInPageProbeTimer(wc);
      logDiagnostic('event:did-finish-load', { wcId: wc.id });
      void ensureMeterInjected(win, { force: true, trigger: 'did-finish-load' });
    };
    const onDomReady = () => {
      logDiagnostic('event:dom-ready', { wcId: wc.id });
      void ensureMeterInjected(win, { force: false, trigger: 'dom-ready' });
    };
    const onDidNavigate = () => {
      resetWebContentsAliveState(wc);
      logDiagnostic('event:did-navigate', { wcId: wc.id });
      void ensureMeterInjected(win, { force: false, trigger: 'did-navigate' });
    };
    const onDidNavigateInPage = (_event, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      logDiagnostic('event:did-navigate-in-page', { wcId: wc.id, isMainFrame: isMainFrame !== false });
      void ensureMeterInjected(win, {
        force: false,
        softEvent: true,
        inPageNavigation: true,
        trigger: 'did-navigate-in-page'
      });
    };
    const onZoomChanged = () => syncWindowOverlayHeight(win);
    const onConsoleMessage = function (event) {
      const isModernEvent = event && typeof event === 'object' && typeof event.message === 'string';
      const level = isModernEvent ? event.level : arguments[1];
      const message = isModernEvent ? event.message : String(arguments[2] ?? '');
      const line = isModernEvent ? event.lineNumber : arguments[3];
      const sourceId = isModernEvent ? String(event.sourceId || '') : String(arguments[4] || '');
      const isWarnOrError = typeof level === 'string'
        ? (level === 'warning' || level === 'error')
        : Number(level) >= 2;
      if (message.includes('Context Meter') || message.includes('ag-context-meter') || isWarnOrError) {
        logDiagnostic('renderer:console', { level, line, message: message.slice(0, 200) });
      }
      if (isWarnOrError && isTrustedMainFrameConsoleEvent(wc, isModernEvent ? event : null, sourceId)) {
        handleRendererConsoleForLsWatchdog(wc, message, {
          isWarnOrError,
          enforceTrustedOrigin: true,
          event: isModernEvent ? event : null,
          sourceId
        });
      }
    };
    const onWcDestroyed = () => {
      detachWebContentsMeter(wc);
    };

    wc.on('did-start-loading', onDidStartLoading);
    wc.on('render-process-gone', onRenderProcessGone);
    wc.on('did-finish-load', onDidFinishLoad);
    wc.on('dom-ready', onDomReady);
    wc.on('did-navigate', onDidNavigate);
    wc.on('did-navigate-in-page', onDidNavigateInPage);
    wc.on('zoom-changed', onZoomChanged);
    wc.on('console-message', onConsoleMessage);
    wc.once?.('destroyed', onWcDestroyed);

    wcCleanupFns.set(wc, () => {
      clearDeferredInPageProbeTimer(wc);
      removeEmitterListener(wc, 'did-start-loading', onDidStartLoading);
      removeEmitterListener(wc, 'render-process-gone', onRenderProcessGone);
      removeEmitterListener(wc, 'did-finish-load', onDidFinishLoad);
      removeEmitterListener(wc, 'dom-ready', onDomReady);
      removeEmitterListener(wc, 'did-navigate', onDidNavigate);
      removeEmitterListener(wc, 'did-navigate-in-page', onDidNavigateInPage);
      removeEmitterListener(wc, 'zoom-changed', onZoomChanged);
      removeEmitterListener(wc, 'console-message', onConsoleMessage);
      removeEmitterListener(wc, 'destroyed', onWcDestroyed);
      attachedWcs.delete(wc);
      boundWebContents.delete(wc);
    });
  };

  const initialWc = getWindowWebContents(win);
  if (initialWc) {
    bindToWc(initialWc);
  } else {
    const prevProbe = wcProbeTimers.get(win);
    if (prevProbe) clearInterval(prevProbe);

    let retries = 0;
    const probeInterval = setInterval(() => {
      retries++;
      const candidateWc = getWindowWebContents(win);
      if (candidateWc) {
        clearInterval(probeInterval);
        wcProbeTimers.delete(win);
        bindToWc(candidateWc);
        void ensureMeterInjected(win, { force: false, trigger: 'wc-probe-attached' });
      } else if (retries >= 10 || !win || win.isDestroyed?.()) {
        clearInterval(probeInterval);
        wcProbeTimers.delete(win);
      }
    }, 150);
    probeInterval.unref?.();
    wcProbeTimers.set(win, probeInterval);
  }
};

try {
  if (app && typeof app.on === 'function') {
    const trackAppListener = (eventName, listener) => {
      appLifecycleListeners.push({ event: eventName, listener });
      return listener;
    };
    app.on('before-quit', trackAppListener('before-quit', (event) => {
      if (maybeDrainPendingSettingsWritesOnQuit(event, app)) return;
      isAppQuitting = true;
      closeMainCustomModelsWatcher();
      clearTrackedTimeoutSet(secondInstanceTimers);
      clearTrackedTimeoutSet(startupMaintenanceTimers);
      clearPeriodicMaintenanceIntervals();
      closeAllOsNotifications();
      for (const win of Array.from(activeBoundWindows)) {
        clearWindowPendingTimers(win);
      }
      disposeQuotaClock?.();
      disposeQuotaClock = null;
      quotaAutoStartHost?.dispose();
      quotaAutoStartHost = null;
      quotaWindows.clear();
      stagedNativeContextMenus.clear();
      invalidateReadOnlyBridgeCache('all');
      try {
        const storageMod = require('./meter-storage');
        storageMod.flushAllPendingHotWritesSync?.();
        storageMod.flushIdleSqliteWalCheckpointsSync?.({ busyTimeoutMs: 500 });
        storageMod.cancelIdleSqliteWalCheckpoints?.();
      } catch { }
      try {
        replayManager.abortAll?.();
      } catch { }
      try {
        activeUsageReportExportJob?.abortController?.abort();
        cleanupStaleReportRenderTempDirs();
      } catch { }
      try {
        require('./meter-otlp-exporter').shutdownOtlpExporter?.();
      } catch { }
      try {
        const proxyObj = getMainCloudCodeProxy();
        proxyObj.cancelBootRestore?.();
        if (proxyObj.getStatus?.().running) {
          void proxyObj.stop({ restoreUpstream: true }).catch(() => { });
        }
      } catch { }
    }));
    app.on('will-quit', trackAppListener('will-quit', (event) => {
      if (maybeDrainPendingSettingsWritesOnQuit(event, app)) return;
      isAppQuitting = true;
      closeMainCustomModelsWatcher();
      clearTrackedTimeoutSet(secondInstanceTimers);
      clearTrackedTimeoutSet(startupMaintenanceTimers);
      clearPeriodicMaintenanceIntervals();
      try {
        const proxyObj = getMainCloudCodeProxy();
        proxyObj.cancelBootRestore?.();
      } catch { }
      try {
        dispatchDeferredAsarUpdateOnWillQuit();
      } catch { }
    }));
    const handleCreated = (_event, win) => {
      try {
        if (creatingReportSandboxWindowCount > 0) {
          if (win && typeof win === 'object') reportSandboxWindows.add(win);
          return;
        }
        if (reportSandboxWindows.has(win)) return;
        exports.installContextMeter(win);
        void ensureMeterInjected(win, { force: false, trigger: 'window-created' });
      } catch { }
    };
    app.on('browser-window-created', trackAppListener('browser-window-created', handleCreated));
    app.on('base-window-created', trackAppListener('base-window-created', handleCreated));
    app.on('activate', trackAppListener('activate', () => {
      try {
        const utils = require('./utils');
        const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
        for (const w of wins) {
          exports.installContextMeter(w);
          void ensureMeterInjected(w, { force: false, softEvent: true, trigger: 'app-activate' });
        }
      } catch { }
    }));
    app.on('second-instance', trackAppListener('second-instance', () => {
      try {
        const utils = require('./utils');
        const t = setTimeout(() => {
          secondInstanceTimers.delete(t);
          try {
            const wins = typeof utils.getHubWindows === 'function' ? utils.getHubWindows() : [];
            for (const w of wins) {
              exports.installContextMeter(w);
              void ensureMeterInjected(w, { force: false, softEvent: true, trigger: 'second-instance' });
            }
          } catch { }
        }, 120);
        t.unref?.();
        secondInstanceTimers.add(t);
      } catch { }
    }));
  }
} catch { }

function isHostRunInBackgroundEnabled() {
  try {
    if (process.platform === 'darwin') return true;
    let storagePath = null;
    if (app && typeof app.getPath === 'function') {
      try {
        storagePath = path.join(app.getPath('userData'), 'app_storage.json');
      } catch { }
    }
    if (!storagePath) {
      const home = typeof os.homedir === 'function' ? os.homedir() : '';
      const appData = process.env.APPDATA || (process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : path.join(home, '.config'));
      storagePath = path.join(appData, 'Antigravity', 'app_storage.json');
    }
    if (!fs.existsSync(storagePath)) return false;
    const content = fs.readFileSync(storagePath, 'utf8');
    const data = JSON.parse(content);
    return data?.runInBackground === 'true' || data?.runInBackground === true;
  } catch {
    return false;
  }
}

function shouldInterceptWindowClose(win, options = {}) {
  try {
    if (isAppQuitting) return false;

    const isBgEnabled = typeof options.isBackgroundEnabled === 'function'
      ? options.isBackgroundEnabled()
      : isHostRunInBackgroundEnabled();
    if (!isBgEnabled) return false;

    let wins = null;
    if (typeof options.getHubWindows === 'function') {
      wins = options.getHubWindows();
    } else {
      try {
        const utils = require('./utils');
        if (typeof utils.getHubWindows === 'function') wins = utils.getHubWindows();
      } catch { }
    }

    if (!Array.isArray(wins) || !wins.includes(win)) return false;

    const remainingVisible = wins.filter(
      w => w !== win && !w.isDestroyed?.() && (typeof w.isVisible === 'function' ? w.isVisible() : true)
    );
    return remainingVisible.length === 0;
  } catch {
    return false;
  }
}

function defaultPostLiveHttpJson(port, token, routePath, origin, body = {}, timeoutMs = 2500) {
  return new Promise((resolve) => {
    try {
      const http = require('http');
      const net = require('net');
      const dataStr = JSON.stringify(body || {});
      const numPort = Number(port);
      const req = http.request({
        hostname: '127.0.0.1',
        port: numPort,
        path: routePath,
        method: 'POST',
        agent: false,
        createConnection: () => net.connect(numPort, '127.0.0.1'),
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(dataStr),
          'Origin': origin,
          'X-AG-Context-Token': String(token || '')
        }
      }, res => {
        let raw = '';
        res.on('data', c => raw += c);
        res.on('end', () => {
          try { resolve({ statusCode: res.statusCode, ...JSON.parse(raw || '{}') }); }
          catch { resolve({ ok: false, statusCode: res.statusCode }); }
        });
      });
      req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
      req.on('error', e => resolve({ ok: false, error: e.message }));
      req.end(dataStr);
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  });
}

async function tryInAppHotReloadAfterUpdate(updateRes, options = {}) {
  if (!updateRes || !updateRes.ok || !updateRes.diskInstalled) {
    return updateRes;
  }
  const targetVer = updateRes.version || updateRes.installedVersion;
  if (updateRes.liveInjected && updateRes.backendHotReloaded && updateRes.backendVersion === targetVer) {
    return updateRes;
  }
  const stateDir = options._stateDir || getStateDir();
  const runtimeDir = updateRes.liveRuntimeDir || getLiveRuntimeDir(stateDir);
  if (
    !runtimeDir ||
    !fs.existsSync(path.join(runtimeDir, 'live-host.js')) ||
    !fs.existsSync(path.join(runtimeDir, 'meter-core.js')) ||
    !fs.existsSync(path.join(runtimeDir, 'meter-renderer.js'))
  ) {
    return {
      ...updateRes,
      liveInjected: false,
      backendHotReloaded: false,
      restartRequired: true,
      hotReloadReason: 'missing_live_runtime'
    };
  }

  let wins = [];
  if (typeof options._getHubWindows === 'function') {
    wins = options._getHubWindows() || [];
  } else {
    try {
      const utils = require('./utils');
      wins = typeof utils.getHubWindows === 'function' ? (utils.getHubWindows() || []) : [];
    } catch { }
  }
  const activeTargets = [];
  for (const w of wins) {
    const wc = getWindowWebContents(w);
    if (!wc || wc.isDestroyed?.() || typeof wc.executeJavaScript !== 'function') continue;
    const rawUrl = wc.getURL?.() || '';
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost):\d+\//i.test(rawUrl)) continue;
    try {
      activeTargets.push({ win: w, wc, origin: new URL(rawUrl).origin });
    } catch { }
  }
  if (!activeTargets.length) {
    return {
      ...updateRes,
      liveInjected: false,
      backendHotReloaded: false,
      restartRequired: true,
      hotReloadReason: 'no_active_hub_windows'
    };
  }

  const origins = Array.from(new Set(activeTargets.map(t => t.origin)));
  const liveSessionPath = path.join(stateDir, '.live-session.json');
  let previousLiveInfo = null;
  try {
    if (fs.existsSync(liveSessionPath)) {
      previousLiveInfo = JSON.parse(fs.readFileSync(liveSessionPath, 'utf8'));
    }
  } catch { }

  const probeFn = typeof options._probeLiveHost === 'function'
    ? options._probeLiveHost
    : (info, origin) => defaultPostLiveHttpJson(info.port, info.token, '/runtime-info', origin, {}, 2500);
  const shutdownFn = typeof options._shutdownLiveHost === 'function'
    ? options._shutdownLiveHost
    : async (info) => {
      if (!info) return;
      const o = info.origin || (Array.isArray(info.origins) && info.origins[0]) || origins[0];
      if (info.port && info.token) {
        await defaultPostLiveHttpJson(info.port, info.token, '/shutdown', o, {}, 1200);
      }
      if (info.pid) {
        try { process.kill(info.pid); } catch { }
      }
    };

  let newLiveInfo = null;
  let stagingStamp = null;
  let spawnedChild = null;
  if (typeof options._startLiveHost === 'function') {
    newLiveInfo = await options._startLiveHost({ runtimeDir, origins, targetVer, stateDir });
  } else {
    stagingStamp = path.join(stateDir, `.live-session.inapp.${process.pid}.${Date.now()}.json`);
    const rt = (typeof options._resolveNodeRuntime === 'function' ? options._resolveNodeRuntime() : resolveNodeRuntime());
    const spawner = options._spawn || require('child_process').spawn;
    const childEnv = {
      ...(rt.env || process.env),
      AG_LIVE_STAMP_PATH: stagingStamp,
      AG_LIVE_ORIGINS: JSON.stringify(origins),
      AG_LIVE_HOST_PID: String(process.pid)
    };
    try {
      spawnedChild = spawner(rt.runtime, [...(rt.args || []), path.join(runtimeDir, 'live-host.js')], {
        cwd: runtimeDir,
        env: childEnv,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      spawnedChild.unref?.();
    } catch (e) {
      return {
        ...updateRes,
        liveInjected: false,
        backendHotReloaded: false,
        restartRequired: true,
        hotReloadReason: `spawn_live_host_failed:${e.message}`
      };
    }

    const deadline = Date.now() + (options._probeTimeoutMs || 6000);
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 150));
      if (!fs.existsSync(stagingStamp)) continue;
      try {
        const cand = JSON.parse(fs.readFileSync(stagingStamp, 'utf8'));
        if (cand && cand.port && cand.token) {
          const probe = await probeFn(cand, origins[0]);
          if (probe && probe.ok && (!targetVer || probe.backendVersion === targetVer)) {
            newLiveInfo = {
              ...cand,
              version: probe.backendVersion || cand.version || targetVer,
              backendSource: 'live-host',
              capabilities: probe.capabilities || cand.capabilities || null,
              origins: probe.origins || cand.origins || origins
            };
            break;
          }
        }
      } catch { }
    }
    try { if (fs.existsSync(stagingStamp)) fs.unlinkSync(stagingStamp); } catch { }
  }

  if (!newLiveInfo || !newLiveInfo.port || !newLiveInfo.token) {
    if (spawnedChild?.pid) {
      try { process.kill(spawnedChild.pid); } catch { }
    }
    return {
      ...updateRes,
      liveInjected: false,
      backendHotReloaded: false,
      restartRequired: true,
      hotReloadReason: 'live_host_unavailable'
    };
  }

  try {
    const { renameFileWithTransientRetrySync } = require('./meter-storage');
    const tmpMain = `${liveSessionPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    try {
      fs.writeFileSync(tmpMain, JSON.stringify(newLiveInfo, null, 2));
      renameFileWithTransientRetrySync(fs, tmpMain, liveSessionPath);
    } finally {
      try { if (fs.existsSync(tmpMain)) fs.unlinkSync(tmpMain); } catch { }
    }
  } catch {
    try { fs.writeFileSync(liveSessionPath, JSON.stringify(newLiveInfo, null, 2)); } catch { }
  }

  let injectedCount = 0;
  let backendVerified = false;
  try {
    const coreCode = fs.readFileSync(path.join(runtimeDir, 'meter-core.js'), 'utf8');
    const rendererCode = fs.readFileSync(path.join(runtimeDir, 'meter-renderer.js'), 'utf8');
    let settingsBootstrap = '';
    try {
      const settingsSnap = getPluginSettings();
      if (settingsSnap && settingsSnap.ok) {
        settingsBootstrap = `window.__AGContextMeterSettings = ${JSON.stringify(settingsSnap)};\n`;
      }
    } catch { }
    try {
      const { readHostThemeConfig } = require('./local-api');
      const hostThemeSnap = readHostThemeConfig();
      if (hostThemeSnap && hostThemeSnap.ok) {
        settingsBootstrap += `window.__AGHostThemeConfig = ${JSON.stringify(hostThemeSnap)};\n`;
      }
    } catch { }
    let chineseBootstrap = '';
    try {
      const { loadModulesConfig } = require('./modules-config');
      const mCfg = loadModulesConfig();
      if (mCfg?.modules?.chinese) {
        chineseBootstrap = `window.__AGY_CHINESE_CONFIG__ = ${JSON.stringify(mCfg.modules.chinese)};\n`;
      }
    } catch { }
    let officialPluginStateBootstrap = '';
    try {
      const { readOfficialPluginEnabledState } = require('./host-guard');
      const pState = readOfficialPluginEnabledState();
      if (pState && typeof pState === 'object') {
        officialPluginStateBootstrap = `window.__AGContextMeterOfficialPluginState = ${JSON.stringify(pState)};\n`;
      }
    } catch { }

    for (const target of activeTargets) {
      const targetIsRemote = isRemoteSenderSession(target.wc);
      const liveBridgeObj = {
        port: newLiveInfo.port,
        token: newLiveInfo.token,
        origin: target.origin,
        origins: newLiveInfo.origins || origins,
        version: newLiveInfo.version || targetVer,
        backendSource: 'live-host',
        capabilities: newLiveInfo.capabilities || null,
        verified: true
      };
      const hotCtxObj = {
        expectedVersion: targetVer,
        source: 'in-app-update',
        hotInjectedAt: Date.now(),
        preferLiveHost: !targetIsRemote
      };
      const injectScript = `
window.__AGContextMeterLive = ${JSON.stringify(liveBridgeObj)};
window.__AGContextMeterHotReloadContext = ${JSON.stringify(hotCtxObj)};
${settingsBootstrap}${chineseBootstrap}${officialPluginStateBootstrap}
${coreCode}
${rendererCode}
true;`;
      const resExec = await target.wc.executeJavaScript(injectScript);
      if (resExec !== false) {
        injectedCount++;
        try {
          const verify = await target.wc.executeJavaScript(`(async () => {
            const api = window.__AGContextMeter;
            if (!api) return null;
            if (typeof api.verifyHotReloadAndRefreshQuota === 'function') {
              return await api.verifyHotReloadAndRefreshQuota();
            }
            return { rendererVersion: api.version || null };
          })()`);
          if (verify && (!targetVer || verify.backendVersion === targetVer)) {
            backendVerified = true;
          }
        } catch { }
      }
    }
  } catch (injectErr) {
    if (injectedCount === 0) {
      await shutdownFn(newLiveInfo).catch(() => { });
      if (previousLiveInfo) {
        try { fs.writeFileSync(liveSessionPath, JSON.stringify(previousLiveInfo, null, 2)); } catch { }
      }
      return {
        ...updateRes,
        liveInjected: false,
        backendHotReloaded: false,
        restartRequired: true,
        hotReloadReason: `window_inject_failed:${injectErr.message}`
      };
    }
  }

  if (injectedCount === 0) {
    await shutdownFn(newLiveInfo).catch(() => { });
    if (previousLiveInfo) {
      try { fs.writeFileSync(liveSessionPath, JSON.stringify(previousLiveInfo, null, 2)); } catch { }
    }
    return {
      ...updateRes,
      liveInjected: false,
      backendHotReloaded: false,
      restartRequired: true,
      hotReloadReason: 'no_windows_injected'
    };
  }

  if (previousLiveInfo && (!previousLiveInfo.pid || previousLiveInfo.pid !== newLiveInfo.pid)) {
    await shutdownFn(previousLiveInfo).catch(() => { });
  }

  return {
    ...updateRes,
    liveInjected: true,
    backendHotReloaded: Boolean(backendVerified || newLiveInfo.version === targetVer),
    backendVersion: newLiveInfo.version || targetVer,
    backendSource: 'live-host',
    injectedWindowCount: injectedCount,
    totalWindowCount: activeTargets.length
  };
}

function isLoopbackHubUrlLike(value) {
  try {
    const parsed = new URL(String(value || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = String(parsed.hostname || '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return false;
    const port = Number(parsed.port);
    return Number.isInteger(port) && port > 0;
  } catch {
    return false;
  }
}

function probeLoopbackPort(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { }
      resolve(ok);
    };
    try {
      socket = require('node:net').connect({ host, port });
      socket.setTimeout(Math.max(120, Number(timeoutMs) || 400));
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

function isRemoteHubWindow(win, options = {}) {
  if (!win || typeof win !== 'object') return false;
  if (win.__isRemoteWindow === true || win.__isRemoteSession === true) return true;
  const wb = options.windowBackends || (() => {
    try { return require('./remote/windowBackends'); } catch { return null; }
  })();
  if (wb && typeof wb === 'object') {
    try {
      if (typeof wb.remoteBackendOfWindow === 'function' && wb.remoteBackendOfWindow(win)) {
        return true;
      }
      if (!win.isDestroyed?.() && typeof wb.isLocalAppWindow === 'function' && wb.isLocalAppWindow(win) === false) {
        return true;
      }
    } catch { }
  }
  const wc = typeof options.getWebContents === 'function'
    ? options.getWebContents(win)
    : getWindowWebContents(win);
  if (wc && isRemoteSenderSession(wc)) return true;
  return false;
}

async function resolveStaleHubUrlBeforeLoad(rawUrl, win = null, options = {}) {
  const url = String(rawUrl || '');
  if (!url || !isLoopbackHubUrlLike(url)) return rawUrl;
  if (isRemoteHubWindow(win, options)) return rawUrl;
  let target = null;
  try {
    target = new URL(url);
  } catch {
    return rawUrl;
  }
  const stalePort = Number(target.port);
  let authBootstrap = options.authBootstrap || null;
  if (!authBootstrap) {
    try {
      authBootstrap = require('./authBootstrap');
    } catch {
      authBootstrap = null;
    }
  }
  const readActivePort = () => {
    try {
      const port = authBootstrap && typeof authBootstrap.getActiveLsPort === 'function'
        ? Number(authBootstrap.getActiveLsPort())
        : 0;
      return Number.isInteger(port) && port > 0 ? port : 0;
    } catch {
      return 0;
    }
  };
  const rebase = (nextPort) => {
    try {
      target.port = String(nextPort);
      return target.toString();
    } catch {
      return rawUrl;
    }
  };
  const probeFn = typeof options.probePort === 'function' ? options.probePort : probeLoopbackPort;
  if (await probeFn(target.hostname, stalePort)) return rawUrl;
  const activeNow = readActivePort();
  if (activeNow > 0 && activeNow !== stalePort) {
    return rebase(activeNow);
  }
  const startedAt = Date.now();
  const parseMainPosNum = (v, fb, minVal = 0) => {
    if (v === null || v === undefined || typeof v === 'boolean') return fb;
    if (typeof v === 'string' && !v.trim()) return fb;
    const n = Number(v);
    return Number.isFinite(n) && n >= minVal ? n : fb;
  };
  const timeoutMs = parseMainPosNum(options.waitTimeoutMs, 12000, 0);
  const pollIntervalMs = parseMainPosNum(options.pollIntervalMs, 200, 10);
  const deadline = startedAt + timeoutMs;
  while (Date.now() < deadline) {
    if (win && typeof win.isDestroyed === 'function' && win.isDestroyed()) return rawUrl;
    const nextPort = readActivePort();
    if (nextPort > 0 && nextPort !== stalePort) {
      try {
        console.log(`[HubReadyGuard] stale hub port ${stalePort} -> ${nextPort} after ${Date.now() - startedAt}ms`);
      } catch { }
      return rebase(nextPort);
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  return rawUrl;
}

let cachedNativeMenuEngine = undefined;

function getNativeMenuI18nEngine() {
  if (cachedNativeMenuEngine !== undefined) return cachedNativeMenuEngine;
  let liveDir = null;
  try {
    liveDir = typeof getLiveRuntimeDir === 'function' ? getLiveRuntimeDir() : null;
  } catch { }
  const dictPath = [
    path.join(__dirname, 'i18n', 'zh-CN.json'),
    path.join(__dirname, 'src', 'i18n', 'zh-CN.json'),
    path.join(DEFAULT_SOURCE_ROOT, 'i18n', 'zh-CN.json'),
    ...(liveDir ? [path.join(liveDir, 'i18n', 'zh-CN.json')] : [])
  ].find(p => fs.existsSync(p));
  const runtimePath = [
    path.join(__dirname, 'i18n', 'i18n-runtime.js'),
    path.join(__dirname, 'src', 'i18n', 'i18n-runtime.js'),
    path.join(DEFAULT_SOURCE_ROOT, 'i18n', 'i18n-runtime.js'),
    ...(liveDir ? [path.join(liveDir, 'i18n', 'i18n-runtime.js')] : [])
  ].find(p => fs.existsSync(p));
  if (!dictPath || !runtimePath) {
    cachedNativeMenuEngine = null;
    return null;
  }
  const { createI18nEngine } = require(runtimePath);
  const dictData = JSON.parse(fs.readFileSync(dictPath, 'utf8'));
  cachedNativeMenuEngine = createI18nEngine(dictData);
  return cachedNativeMenuEngine;
}

function isNativeMenuChineseEnabled() {
  try {
    const { loadModulesConfig } = require('./modules-config');
    const ch = loadModulesConfig()?.modules?.chinese;
    return Boolean(ch && ch.enabled !== false && String(ch.language || '').toLowerCase() !== 'en');
  } catch {
    return false;
  }
}

function translateMenuTemplate(template, engine) {
  if (!Array.isArray(template) || !engine) return template;
  return template.map((item) => {
    if (!item || typeof item !== 'object') return item;
    let next = null;
    for (const key of ['label', 'sublabel', 'toolTip']) {
      if (typeof item[key] === 'string' && item[key]) {
        const translated = engine.translate(item[key]);
        if (translated && translated !== item[key]) {
          if (!next) next = { ...item };
          next[key] = translated;
        }
      }
    }
    if (Array.isArray(item.submenu)) {
      const translatedSub = translateMenuTemplate(item.submenu, engine);
      if (translatedSub !== item.submenu) {
        if (!next) next = { ...item };
        next.submenu = translatedSub;
      }
    }
    return next || item;
  });
}

function installNativeMenuTranslation(MenuObj = Menu) {
  if (!MenuObj || typeof MenuObj.buildFromTemplate !== 'function') return false;
  if (MenuObj.buildFromTemplate.__agI18nWrapped) return true;
  const origBuildFromTemplate = MenuObj.buildFromTemplate;
  const wrappedBuildFromTemplate = function (template) {
    if (Array.isArray(template) && isNativeMenuChineseEnabled()) {
      try {
        const engine = getNativeMenuI18nEngine();
        if (engine) {
          return origBuildFromTemplate.call(this, translateMenuTemplate(template, engine));
        }
      } catch { }
    }
    return origBuildFromTemplate.call(this, template);
  };
  wrappedBuildFromTemplate.__agI18nWrapped = true;
  MenuObj.buildFromTemplate = wrappedBuildFromTemplate;
  return true;
}

installNativeMenuTranslation(Menu);
installNativeContextMenuAugmentHook(ipcMain);

if (
  app
  && typeof app.whenReady === 'function'
  && process.env.AG_METER_TEST_MODE !== '1'
  && process.env.NODE_ENV !== 'test'
  && !process.env.NODE_TEST_CONTEXT
  && !isIsolatedTestPath(getStateDir())
) {
  Promise.resolve(app.whenReady()).then(() => {
    const timer = setTimeout(() => {
      startupMaintenanceTimers.delete(timer);
      try {
        const { ensureHostGuardSelfHealOnStartup } = require('./host-guard');
        const selfAsarPath = process.resourcesPath ? path.join(process.resourcesPath, 'app.asar') : undefined;
        Promise.resolve(ensureHostGuardSelfHealOnStartup({
          asarPath: (selfAsarPath && fs.existsSync(selfAsarPath)) ? selfAsarPath : undefined,
          sourceDir: getLiveRuntimeDir() || DEFAULT_SOURCE_ROOT
        })).catch(() => {});
      } catch {}
      try {
        const { syncManagedRehydrateUpgradeAsync } = require('./meter-rehydrate');
        Promise.resolve(syncManagedRehydrateUpgradeAsync()).catch(() => {});
      } catch {}
      try {
        const rehomeMod = require('./meter-session-rehome');
        const rehomeDriversMod = require('./rehome-drivers');
        const dirs = rehomeMod.resolveRehomeDirs({});
        if (dirs?.vaultRoot && fs.existsSync(dirs.vaultRoot)) {
          const entries = fs.readdirSync(dirs.vaultRoot);
          if (entries.length > 0) {
            const localApiMod = require('./local-api');
            const hostAppVersion = typeof app !== 'undefined' && typeof app?.getVersion === 'function' ? app.getVersion() : 'unknown';
            const lsBinarySha256 = typeof rehomeMod.resolveLsBinaryFingerprint === 'function' ? rehomeMod.resolveLsBinaryFingerprint() : 'unknown';
            Promise.all([
              localApiMod.connect({ timeoutMs: 3500 }).catch(() => null),
              rehomeDriversMod.runDifferentialLocusCanary({ agDir: dirs.agDir, hostAppVersion, lsBinarySha256 }).catch(() => ({ ok: false, code: 'ERR_HOST_SCHEMA_DRIFT', unknownLoci: [] }))
            ])
              .then(([lsApi, canaryVerdict]) => rehomeMod.reconcilePendingRehomeJournals({ lsApi, dirs, canaryVerdict }))
              .catch(() => {});
          }
        }
      } catch {}
    }, 2500);
    if (typeof timer.unref === 'function') timer.unref();
    startupMaintenanceTimers.add(timer);

    const tmpCleanTimer = setTimeout(() => {
      startupMaintenanceTimers.delete(tmpCleanTimer);
      try {
        const homeDir = os.homedir();
        for (const sub of ['antigravity', 'antigravity-cli']) {
          const dir = path.join(homeDir, '.gemini', sub);
          if (fs.existsSync(dir)) {
            cleanupStalePluginDataTempFiles(dir);
          }
        }
        cleanupStaleReportRenderTempDirs();
      } catch {}
    }, 8000);
    if (typeof tmpCleanTimer.unref === 'function') tmpCleanTimer.unref();
    startupMaintenanceTimers.add(tmpCleanTimer);

    const idleMemTrimInterval = setInterval(() => {
      try {
        const collectorMod = require('./meter-collector');
        if (typeof collectorMod.trimCollectorIdleMemory === 'function') {
          collectorMod.trimCollectorIdleMemory({ maxIdleMs: 180000 });
        }
        cleanupStaleReportRenderTempDirs();
      } catch { }
    }, 5 * 60 * 1000);
    if (typeof idleMemTrimInterval.unref === 'function') idleMemTrimInterval.unref();
    periodicMaintenanceIntervals.add(idleMemTrimInterval);

    const runScheduledColdArchiveAndMaintenance = () => {
      try {
        const collectorMod = require('./meter-collector');
        const homeDir = os.homedir();
        const dirs = ['antigravity', 'antigravity-cli'].map((sub) => path.join(homeDir, '.gemini', sub));
        if (typeof collectorMod.runScheduledMaintenanceAsync === 'function') {
          void collectorMod.runScheduledMaintenanceAsync(dirs, {
            retentionDays: 90,
            batchSize: 128,
            budgetMs: 800,
            incrementalVacuumPages: 200,
            migrateAutoVacuum: true,
            maxDbSpeedEntries: 500,
            maxAgeMs: 90 * 86400000
          }).catch(() => {});
          return;
        }
        const storageMod = require('./meter-storage');
        for (const dir of dirs) {
          const ledgerJsonPath = path.join(dir, 'pricing_ledger_v1.json');
          const sqlitePath = typeof storageMod.getPricingLedgerSqlitePath === 'function'
            ? storageMod.getPricingLedgerSqlitePath(ledgerJsonPath)
            : '';
          if (!sqlitePath || !fs.existsSync(sqlitePath)) continue;
          if (typeof collectorMod.archiveColdPricingLedger === 'function') {
            collectorMod.archiveColdPricingLedger(dir, {
              retentionDays: 90,
              batchSize: 128,
              budgetMs: 800,
              includeArchivedCalls: false
            });
          }
          if (typeof storageMod.runSqliteMaintenanceSync === 'function') {
            storageMod.runSqliteMaintenanceSync(ledgerJsonPath, {
              incrementalVacuumPages: 200,
              migrateAutoVacuum: false
            });
          }
          if (typeof storageMod.pruneScanCacheOrphansSync === 'function') {
            storageMod.pruneScanCacheOrphansSync(dir, {
              maxDbSpeedEntries: 500,
              maxAgeMs: 90 * 86400000
            });
          }
        }
      } catch { }
    };

    const coldArchiveBootTimer = setTimeout(() => {
      startupMaintenanceTimers.delete(coldArchiveBootTimer);
      runScheduledColdArchiveAndMaintenance();
    }, 90000);
    if (typeof coldArchiveBootTimer.unref === 'function') coldArchiveBootTimer.unref();
    startupMaintenanceTimers.add(coldArchiveBootTimer);

    const coldArchiveInterval = setInterval(runScheduledColdArchiveAndMaintenance, 6 * 60 * 60 * 1000);
    if (typeof coldArchiveInterval.unref === 'function') coldArchiveInterval.unref();
    periodicMaintenanceIntervals.add(coldArchiveInterval);
  }).catch(() => {});
}

exports.MAIN_CAPABILITIES = MAIN_CAPABILITIES;
exports.resolveCustomModelsLsEndpointIfEnabled = resolveCustomModelsLsEndpointIfEnabled;
exports.maybeStartMainCloudCodeProxyBootRestore = maybeStartMainCloudCodeProxyBootRestore;
exports.setMainCustomModelsLsAttachedEndpointForTest = setMainCustomModelsLsAttachedEndpointForTest;
exports.resetMainCloudCodeProxyBootStateForTest = resetMainCloudCodeProxyBootStateForTest;
exports.handleCustomModelsAction = handleCustomModelsAction;
exports.handleConfigBackupSyncRoute = handleConfigBackupSyncRoute;
exports.detectCurrentHostLanguageServer = detectCurrentHostLanguageServer;
exports.verifyLsRpcReadyOnPort = verifyLsRpcReadyOnPort;
exports.resolveOriginDaemonLsPid = resolveOriginDaemonLsPid;
exports.terminateSingleHostLsPidGracefullyAsync = terminateSingleHostLsPidGracefullyAsync;
exports.restartCurrentHostLanguageServer = restartCurrentHostLanguageServer;
exports.restartLanguageServersWithCliGuard = restartLanguageServersWithCliGuard;
exports.clearAllActiveLsHealthAlerts = clearAllActiveLsHealthAlerts;
exports.isLsHealthWatchdogEnabledInSettings = isLsHealthWatchdogEnabledInSettings;
exports.getActiveLsHealthAlerts = getActiveLsHealthAlerts;
exports.getActiveLsHealthAlertState = getActiveLsHealthAlertState;
exports.clearActiveLsHealthAlertForRecovery = clearActiveLsHealthAlertForRecovery;
exports.handleLsHealthAlertAction = handleLsHealthAlertAction;
exports.abortStalledSubagent = abortStalledSubagent;
exports.showBackgroundDesktopNotification = showBackgroundDesktopNotification;
exports.formatWatchdogDesktopNotificationCopy = formatWatchdogDesktopNotificationCopy;
exports.closeOsNotificationByAnchor = closeOsNotificationByAnchor;
exports.closeAllOsNotifications = closeAllOsNotifications;
exports.computeLsAlertAnchorKey = computeLsAlertAnchorKey;
exports.verifyPendingSendOnOrigin = verifyPendingSendOnOrigin;
exports.checkLanguageServerHealthAndSilentHang = checkLanguageServerHealthAndSilentHang;
exports.classifyLanguageServerChildProcess = classifyLanguageServerChildProcess;
exports.classifyLanguageServerProcessTree = classifyLanguageServerProcessTree;
exports.classifyCascadeStepForWatchdog = classifyCascadeStepForWatchdog;
exports.extractTrajectoryHierarchyMeta = lsWatchdogProbe.extractTrajectoryHierarchyMeta;
exports.isTrajectorySummaryWaitingOnAsyncChildren = lsWatchdogProbe.isTrajectorySummaryWaitingOnAsyncChildren;
exports.summarizeFleetTrajectoriesForWatchdog = lsWatchdogProbe.summarizeFleetTrajectoriesForWatchdog;
exports.matchLanguageServerFreezeConsoleMessage = matchLanguageServerFreezeConsoleMessage;
exports.sanitizeProcessCommandLineForDiagnostic = sanitizeProcessCommandLineForDiagnostic;
exports.captureLanguageServerProcessTreeSnapshotAsync = captureLanguageServerProcessTreeSnapshotAsync;
exports.handleRendererConsoleForLsWatchdog = handleRendererConsoleForLsWatchdog;
exports.isTrustedMainFrameConsoleEvent = isTrustedMainFrameConsoleEvent;
exports.resetLsWatchdogStateForTest = resetLsWatchdogStateForTest;
exports.handleSwarmSessionStatus = handleSwarmSessionStatus;
exports.installNativeContextMenuAugmentHook = installNativeContextMenuAugmentHook;
exports.uninstallNativeContextMenuAugmentHook = uninstallNativeContextMenuAugmentHook;
exports.resolveStaleHubUrlBeforeLoad = resolveStaleHubUrlBeforeLoad;
exports.tryInAppHotReloadAfterUpdate = tryInAppHotReloadAfterUpdate;
exports.handleModulesStatus = handleModulesStatus;
exports.handleToggleModule = handleToggleModule;
exports.handleRestartHost = handleRestartHost;
exports.dispatchDeferredAsarUpdateOnWillQuit = dispatchDeferredAsarUpdateOnWillQuit;
exports.registerMeterIpcHandlers = registerMeterIpcHandlers;
exports.unregisterMeterIpcHandlers = unregisterMeterIpcHandlers;
exports.detachWindowMeter = detachWindowMeter;
exports.detachWebContentsMeter = detachWebContentsMeter;
exports.disposeMeterMain = disposeMeterMain;
exports.readChineseConfigBridgeThrottled = readChineseConfigBridgeThrottled;
exports.readCustomModelsBridgeThrottled = readCustomModelsBridgeThrottled;
exports.invalidateReadOnlyBridgeCache = invalidateReadOnlyBridgeCache;
exports.getMeterMainLifecycleStatsForTest = getMeterMainLifecycleStatsForTest;
exports.setAppQuitting = setAppQuitting;
exports.getAppQuitting = getAppQuitting;
exports.maybeDrainPendingSettingsWritesOnQuit = maybeDrainPendingSettingsWritesOnQuit;
exports.resetQuitSettingsDrainStateForTest = resetQuitSettingsDrainStateForTest;
exports.shouldInterceptWindowClose = shouldInterceptWindowClose;
exports.isHostRunInBackgroundEnabled = isHostRunInBackgroundEnabled;
exports.getWindowWebContents = getWindowWebContents;
exports.getActiveHubWindowOrigins = getActiveHubWindowOrigins;
exports.countOpenHostWindows = countOpenHostWindows;
exports.LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES = LARGE_METER_SOURCE_CACHE_THRESHOLD_BYTES;
exports.LARGE_METER_SOURCE_CACHE_TTL_MS = LARGE_METER_SOURCE_CACHE_TTL_MS;
exports.readCachedSourceFile = readCachedSourceFile;
exports.resolveEffectiveMeterBundleDir = resolveEffectiveMeterBundleDir;
exports.loadExternalPanelLocaleEntry = loadExternalPanelLocaleEntry;
exports.getMeterSource = getMeterSource;
exports.trimMeterSourceCache = trimMeterSourceCache;
exports.getMeterSourceCacheStatsForTest = getMeterSourceCacheStatsForTest;
exports.clearMeterSourceCacheForTest = clearMeterSourceCacheForTest;
exports.logDiagnostic = logDiagnostic;
exports.flushDiagnosticLogsForTest = flushDiagnosticLogsForTest;
exports.attachSessionCsrfCapture = attachSessionCsrfCapture;
exports.recordCapturedCsrfToken = recordCapturedCsrfToken;
exports.getCapturedCsrfToken = getCapturedCsrfToken;
exports.clearCapturedCsrfToken = clearCapturedCsrfToken;
exports.buildSenderOriginAuthOptions = buildSenderOriginAuthOptions;
exports.translateMenuTemplate = translateMenuTemplate;
exports.installNativeMenuTranslation = installNativeMenuTranslation;
exports.hexToWin32ColorRef = hexToWin32ColorRef;
exports.parseNativeWindowHandleId = parseNativeWindowHandleId;
exports.syncNativeThemeSourceForHost = syncNativeThemeSourceForHost;
exports.syncWin11WindowFrameBorder = syncWin11WindowFrameBorder;
exports.resetWin11DwmHelperStateForTest = resetWin11DwmHelperStateForTest;
exports.resolveTargetWindow = resolveTargetWindow;
exports.createWindowDragController = createWindowDragController;
exports.IN_PAGE_NAV_ALIVE_COOLDOWN_MS = IN_PAGE_NAV_ALIVE_COOLDOWN_MS;
exports.IN_PAGE_SKIP_PROBE_COOLDOWN_MS = IN_PAGE_SKIP_PROBE_COOLDOWN_MS;
exports.IN_PAGE_IDLE_PROBE_DEFER_MS = IN_PAGE_IDLE_PROBE_DEFER_MS;
exports.SOFT_EVENT_ALIVE_COOLDOWN_MS = SOFT_EVENT_ALIVE_COOLDOWN_MS;
exports.safeDiagnosticUrl = safeDiagnosticUrl;
exports.resetWebContentsAliveStateForTest = resetWebContentsAliveState;
exports.DEFAULT_PDF_RENDER_TIMEOUT_MS = DEFAULT_PDF_RENDER_TIMEOUT_MS;
exports.MAX_REPORT_ARTIFACT_HTML_BYTES = MAX_REPORT_ARTIFACT_HTML_BYTES;
exports.cleanupStaleReportRenderTempDirs = cleanupStaleReportRenderTempDirs;
exports.cleanupStaleGhPagesStagingDirs = cleanupStaleGhPagesStagingDirs;
exports.stageGithubPagesHtmlBundleAsync = stageGithubPagesHtmlBundleAsync;
exports.withSandboxedHtmlArtifactWindow = withSandboxedHtmlArtifactWindow;
exports.renderPdfBufferWithTimeout = renderPdfBufferWithTimeout;
exports.renderReportImagePdfWithTimeout = renderReportImagePdfWithTimeout;
exports.renderPngBufferWithTimeout = renderPngBufferWithTimeout;
exports.stitchPngBuffersVertically = stitchPngBuffersVertically;
exports.buildPdfFromJpegPages = buildPdfFromJpegPages;
exports.dispatchUsageReportAction = dispatchUsageReportAction;
exports.readCachedSessionArchivesFast = readCachedSessionArchivesFast;
exports.readCachedSessionArchivesFastAsync = readCachedSessionArchivesFastAsync;
exports.resolveRecordCallsAttributionOptions = resolveRecordCallsAttributionOptions;
exports.isLocalMainFrameSender = isLocalMainFrameSender;
exports.broadcastLsHealthAlertToAllWindows = broadcastLsHealthAlertToAllWindows;
function broadcastPluginToggleStateToOpenWindowsTop(nextState, extraWcs = []) {
  try {
    if (!nextState || typeof nextState !== 'object' || typeof nextState.enabled !== 'boolean') return 0;
    let BrowserWindow = null;
    let BaseWindow = null;
    try {
      const electron = require('electron');
      BrowserWindow = electron.BrowserWindow || null;
      BaseWindow = electron.BaseWindow || null;
    } catch { }
    const wins = [
      ...(typeof BrowserWindow?.getAllWindows === 'function' ? BrowserWindow.getAllWindows() : []),
      ...(typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])
    ];
    const seenWc = new Set();
    let sent = 0;
    for (const wcItem of [...wins.map((w) => getWindowWebContents(w)), ...(Array.isArray(extraWcs) ? extraWcs : [])]) {
      if (!wcItem || seenWc.has(wcItem) || wcItem.isDestroyed?.()) continue;
      seenWc.add(wcItem);
      try {
        const u = String(wcItem.getURL?.() || '');
        const isAllowedLocalOrigin = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u);
        const isExplicitExtra = Array.isArray(extraWcs) && extraWcs.includes(wcItem);
        if ((isAllowedLocalOrigin || (isExplicitExtra && !u)) && typeof wcItem.send === 'function') {
          wcItem.send('context-meter:plugin-toggle-changed', nextState);
          sent += 1;
        }
      } catch { }
    }
    return sent;
  } catch {
    return 0;
  }
}
exports.broadcastPluginToggleStateToOpenWindows = broadcastPluginToggleStateToOpenWindowsTop;
exports.handleSessionRecoveryAction = handleSessionRecoveryAction;
