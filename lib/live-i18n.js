'use strict';

const net = require('net');
const { getStateDir } = require('./asar-engine');
const {
  loadModulesConfig,
  normalizeBrandTitle,
  normalizeClientLanguage
} = require('./modules-config');

const BUNDLE_CACHE_LIMIT = 16;
const ASSET_CACHE_LIMIT = 32;
const VERIFIED_TARGET_CACHE_LIMIT = 64;
const DEFAULT_VERIFIED_TARGET_TTL_MS = 1500;
const RUNTIME_I18N_IDLE_RELEASE_MS = 30000;
const bundleCache = new Map();
const assetFileCache = new Map();
const verifiedTargetCache = new Map();
const runtimeI18nCacheStats = {
  bundleHits: 0,
  bundleMisses: 0,
  assetStatHits: 0,
  assetReads: 0,
  evictions: 0,
  targetMemoHits: 0,
  targetMemoMisses: 0,
  targetMemoInvalidations: 0
};

function trimRuntimeI18nCaches() {
  const releasedCount = assetFileCache.size + bundleCache.size;
  assetFileCache.clear();
  bundleCache.clear();
  return releasedCount;
}

function getRuntimeI18nCacheStats() {
  return {
    bundleSize: bundleCache.size,
    bundleCacheSize: bundleCache.size,
    bundleLimit: BUNDLE_CACHE_LIMIT,
    assetSize: assetFileCache.size,
    assetCacheSize: assetFileCache.size,
    assetLimit: ASSET_CACHE_LIMIT,
    verifiedTargetSize: verifiedTargetCache.size,
    verifiedTargetLimit: VERIFIED_TARGET_CACHE_LIMIT,
    defaultVerifiedTargetTtlMs: DEFAULT_VERIFIED_TARGET_TTL_MS,
    idleReleaseMs: RUNTIME_I18N_IDLE_RELEASE_MS,
    hasIdleReleaseTimer: false,
    ...runtimeI18nCacheStats
  };
}

function clearRuntimeI18nCacheForTest() {
  bundleCache.clear();
  assetFileCache.clear();
  verifiedTargetCache.clear();
  runtimeI18nCacheStats.bundleHits = 0;
  runtimeI18nCacheStats.bundleMisses = 0;
  runtimeI18nCacheStats.assetStatHits = 0;
  runtimeI18nCacheStats.assetReads = 0;
  runtimeI18nCacheStats.evictions = 0;
  runtimeI18nCacheStats.targetMemoHits = 0;
  runtimeI18nCacheStats.targetMemoMisses = 0;
  runtimeI18nCacheStats.targetMemoInvalidations = 0;
}

const closedCdpClients = new WeakSet();

function isIgnoredCdpTargetUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('data:') ||
    lower.startsWith('about:') ||
    lower.startsWith('devtools:') ||
    lower.startsWith('chrome-devtools:')
  ) {
    return true;
  }
  return lower.includes('agy-loading.invalid');
}

function isIgnoredCdpPageTarget(target) {
  if (!target || typeof target !== 'object') return true;
  const rawType = typeof target.type === 'string' ? target.type.trim().toLowerCase() : '';
  if (rawType && rawType !== 'page' && rawType !== 'iframe') return true;
  return isIgnoredCdpTargetUrl(target.url);
}

function safeCloseCdpClient(client) {
  if (!client || typeof client !== 'object') return;
  if (closedCdpClients.has(client)) return;
  closedCdpClients.add(client);
  if (typeof client.close === 'function') {
    try {
      const res = client.close();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch {}
    return;
  }
  if (client.ws && typeof client.ws.close === 'function') {
    try {
      const res = client.ws.close();
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch {}
  }
}

function resolvePositiveTimeoutMs(value, fallbackMs) {
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.max(20, Math.floor(n));
  return fallbackMs;
}

async function openCdpClientWithTimeout(clientFactory, wsUrl, timeoutMs) {
  if (!isLoopbackWsUrl(wsUrl)) {
    return Promise.reject(new Error('仅允许连接本机回环 CDP WebSocket 地址'));
  }
  const effectiveTimeout = resolvePositiveTimeoutMs(timeoutMs, 5000);
  let timedOut = false;
  let timer = null;
  let connectPromise;
  try {
    connectPromise = Promise.resolve(clientFactory(wsUrl, { timeoutMs: effectiveTimeout }));
  } catch (syncErr) {
    return Promise.reject(syncErr);
  }
  connectPromise.then((lateClient) => {
    if (timedOut) safeCloseCdpClient(lateClient);
  }, () => {});
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`CDP connect timeout (${effectiveTimeout}ms)`));
      }, effectiveTimeout);
      if (typeof timer.unref === 'function') timer.unref();
      connectPromise.then(resolve, reject);
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

async function evaluateCdpValueWithTimeout(client, expression, timeoutMs, label = 'evaluate') {
  const effectiveTimeout = resolvePositiveTimeoutMs(timeoutMs, 5000);
  let timer = null;
  let evalPromise;
  try {
    evalPromise = Promise.resolve(client.evaluateValue(expression, { timeoutMs: effectiveTimeout }));
  } catch (syncErr) {
    return Promise.reject(syncErr);
  }
  evalPromise.catch(() => {});
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        safeCloseCdpClient(client);
        reject(new Error(`CDP ${label} timeout (${effectiveTimeout}ms)`));
      }, effectiveTimeout);
      if (typeof timer.unref === 'function') timer.unref();
      evalPromise.then(resolve, reject);
    });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

function callCdpMethodWithGuardTimeout(client, method, params, timeoutMs) {
  const effectiveTimeout = resolvePositiveTimeoutMs(timeoutMs, 3500);
  let timer = null;
  let timedOut = false;
  let callPromise;
  try {
    callPromise = Promise.resolve(client.call(method, params, effectiveTimeout));
  } catch (syncErr) {
    return { promise: Promise.reject(syncErr), didTimeout: () => false, rawPromise: null };
  }
  callPromise.catch(() => {});
  const guarded = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(`CDP call timeout: ${method} (${effectiveTimeout}ms)`);
      err.code = 'CDP_CALL_TIMEOUT';
      reject(err);
    }, effectiveTimeout);
    if (typeof timer.unref === 'function') timer.unref();
    callPromise.then(resolve, reject);
  }).finally(() => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
  return { promise: guarded, didTimeout: () => timedOut, rawPromise: callPromise };
}

async function withIsolatedExecutionContexts(client, timeoutMs, workerFn) {
  if (!client || typeof client.call !== 'function' || typeof client.onEvent !== 'function') {
    return workerFn([]);
  }
  const effectiveTimeout = resolvePositiveTimeoutMs(timeoutMs, 3500);
  const disableTimeout = Math.min(effectiveTimeout, 1500);
  const isolatedIds = [];
  const seen = new Set();
  let unsubscribed = false;
  let off = null;
  const onExecutionContextCreated = (msg) => {
    if (unsubscribed || !msg || msg.method !== 'Runtime.executionContextCreated') return;
    const ctx = msg.params && msg.params.context;
    const aux = ctx && ctx.auxData;
    if (ctx && Number.isInteger(ctx.id) && aux && aux.type === 'isolated' && !seen.has(ctx.id)) {
      seen.add(ctx.id);
      isolatedIds.push(ctx.id);
    }
  };
  const unsubscribe = () => {
    if (unsubscribed) return;
    unsubscribed = true;
    try {
      if (typeof off === 'function') {
        off();
      } else if (off && typeof off.dispose === 'function') {
        off.dispose();
      } else if (typeof client.offEvent === 'function') {
        client.offEvent(onExecutionContextCreated);
      } else if (typeof client.removeListener === 'function') {
        client.removeListener('event', onExecutionContextCreated);
      }
    } catch {}
  };
  const isClientClosed = () => Boolean(
    (typeof client.isClosed === 'function' && client.isClosed()) ||
    (client.ws && typeof client.ws.isClosed === 'function' && client.ws.isClosed())
  );
  let disableSent = false;
  const sendRuntimeDisableOnce = (allowRepeat = false) => {
    if ((disableSent && !allowRepeat) || isClientClosed()) return;
    disableSent = true;
    try {
      const p = client.call('Runtime.disable', {}, disableTimeout);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {}
  };

  let enableAttempted = false;
  try {
    off = client.onEvent(onExecutionContextCreated);
    enableAttempted = true;
    const enableGuard = callCdpMethodWithGuardTimeout(client, 'Runtime.enable', {}, effectiveTimeout);
    try {
      await enableGuard.promise;
    } catch {
      unsubscribe();
      if (enableGuard.didTimeout() && enableGuard.rawPromise) {
        enableGuard.rawPromise.then(() => {
          sendRuntimeDisableOnce(true);
        }, () => {});
      }
      sendRuntimeDisableOnce();
      return await workerFn([]);
    }
    unsubscribe();
    return await workerFn(isolatedIds);
  } finally {
    unsubscribe();
    if (enableAttempted) {
      sendRuntimeDisableOnce();
    }
  }
}

const DEFAULT_BUILTIN_PLUGIN_PREFIXES = [
  'plugin://swarm/',
  'plugin://swarm--',
  'plugin://antigravity/',
  'plugin://antigravity--',
  'plugin://agy/',
  'plugin://agy--',
  'plugin://google-antigravity/',
  'plugin://google-antigravity--',
  'plugin://builtin/',
  'plugin://builtin--'
];

function isAllowedPluginIframeUrl(url, options = {}) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.trim().toLowerCase();
  if (!lower.startsWith('plugin://')) return false;
  if (options.includeAllPluginIframes === true) return true;
  const allowlist = Array.isArray(options.pluginIframeAllowlist) && options.pluginIframeAllowlist.length > 0
    ? options.pluginIframeAllowlist
    : DEFAULT_BUILTIN_PLUGIN_PREFIXES;
  return allowlist.some(rule => {
    if (!rule) return false;
    if (rule instanceof RegExp) return rule.test(url);
    return lower.startsWith(String(rule).trim().toLowerCase());
  });
}

function sanitizeTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return `${u.origin}${u.pathname}`;
    }
    if (u.protocol === 'plugin:') {
      return rawUrl.split(/[?#]/)[0];
    }
    return rawUrl.split(/[?#]/)[0];
  } catch {
    return String(rawUrl).split(/[?#]/)[0];
  }
}

function resolveRuntimeChineseConfig(options = {}) {
  const cfg = options.modulesConfig || loadModulesConfig({ stateDir: options.stateDir });
  const stored = cfg?.modules?.chinese || {};

  const hasExplicitEnable = typeof options.enabled === 'boolean';
  const language = options.language !== undefined
    ? normalizeClientLanguage(options.language, hasExplicitEnable ? options.enabled : true)
    : hasExplicitEnable
      ? (options.enabled
          ? normalizeClientLanguage(stored.language === 'en' ? '' : stored.language, true)
          : 'en')
      : normalizeClientLanguage(stored.language, stored.enabled);
  const enabled = hasExplicitEnable
    ? (options.enabled && language !== 'en')
    : Boolean(stored.enabled && language !== 'en');
  const brandTitle = options.brandTitle !== undefined
    ? normalizeBrandTitle(options.brandTitle)
    : normalizeBrandTitle(stored.brandTitle);

  return {
    enabled,
    language: enabled ? 'zh-CN' : 'en',
    brandTitle,
    shouldInject: Boolean(enabled || brandTitle !== 'english')
  };
}

function buildConfigSignature(chineseConfig) {
  const enabled = chineseConfig?.enabled === true && chineseConfig?.language !== 'en';
  const lang = enabled ? 'zh-CN' : 'en';
  const brand = normalizeBrandTitle(chineseConfig?.brandTitle);
  return `${enabled ? 1 : 0}:${lang}:${brand}`;
}

function buildEmptyRuntimeI18nProbe(options = {}) {
  const cfg = options.chineseConfig || resolveRuntimeChineseConfig({
    ...options,
    stateDir: options.stateDir || getStateDir()
  });
  return {
    configEnabled: cfg.enabled,
    language: cfg.language,
    brandTitle: cfg.brandTitle,
    cdpPort: null,
    activeTargets: 0,
    chineseActiveTargets: 0,
    totalTargets: 0,
    targets: []
  };
}

const LOOPBACK_IPV4_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv6LoopbackLiteral(rawAddr) {
  if (typeof rawAddr !== 'string') return false;
  const addr = rawAddr.trim().toLowerCase();
  if (!addr || !addr.includes(':') || !/^[0-9a-f:]+$/.test(addr)) return false;
  if (!net.isIPv6(addr)) return false;
  const doubleParts = addr.split('::');
  if (doubleParts.length > 2) return false;
  const left = doubleParts[0] ? doubleParts[0].split(':') : [];
  const right = doubleParts.length === 2 && doubleParts[1] ? doubleParts[1].split(':') : [];
  const missing = doubleParts.length === 2 ? (8 - left.length - right.length) : 0;
  if (doubleParts.length === 2 ? missing < 1 : left.length !== 8) return false;
  const groups = [...left, ...Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return false;
  for (let i = 0; i < 7; i += 1) {
    if (parseInt(groups[i], 16) !== 0) return false;
  }
  return parseInt(groups[7], 16) === 1;
}

function normalizeLoopbackHostValue(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const raw = rawHost.trim().toLowerCase();
  if (!raw || /[\s\x00-\x1f\x7f%]/.test(raw)) return null;
  if (raw.startsWith('[') || raw.endsWith(']')) {
    if (!raw.startsWith('[') || !raw.endsWith(']')) return null;
    return isIpv6LoopbackLiteral(raw.slice(1, -1)) ? '::1' : null;
  }
  if (raw === 'localhost') return 'localhost';
  if (LOOPBACK_IPV4_RE.test(raw)) return raw;
  return isIpv6LoopbackLiteral(raw) ? '::1' : null;
}

function isLoopbackHost(hostname) {
  return normalizeLoopbackHostValue(hostname) !== null;
}

function parseLoopbackWsEndpoint(wsUrl) {
  if (typeof wsUrl !== 'string') return null;
  const trimmed = wsUrl.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
  if (trimmed.slice(0, 5).toLowerCase() !== 'ws://') return null;
  const afterScheme = trimmed.slice(5);
  const slashIdx = afterScheme.search(/[/?#]/);
  const authority = slashIdx >= 0 ? afterScheme.slice(0, slashIdx) : afterScheme;
  if (!authority || authority.includes('@') || authority.includes('\\')) return null;
  let rawHostPart = '';
  let portPart = '';
  if (authority.startsWith('[')) {
    const m = authority.match(/^(\[[^\]]+\]):([1-9]\d{0,4})$/);
    if (!m) return null;
    rawHostPart = m[1];
    portPart = m[2];
  } else {
    const m = authority.match(/^([^:\[\]]+):([1-9]\d{0,4})$/);
    if (!m) return null;
    rawHostPart = m[1];
    portPart = m[2];
  }
  const port = Number(portPart);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const normRawHost = normalizeLoopbackHostValue(rawHostPart);
  if (!normRawHost) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'ws:' || u.username || u.password || u.hash) return null;
    const normUrlHost = normalizeLoopbackHostValue(u.hostname);
    if (!normUrlHost || normUrlHost !== normRawHost) return null;
    if (u.port !== '' && Number(u.port) !== port) return null;
    return {
      url: u,
      port,
      hostname: normUrlHost,
      formattedHost: normUrlHost === '::1' ? '[::1]' : normUrlHost
    };
  } catch {
    return null;
  }
}

function isLoopbackWsUrl(wsUrl) {
  return parseLoopbackWsEndpoint(wsUrl) !== null;
}

module.exports = {
  DEFAULT_BUILTIN_PLUGIN_PREFIXES,
  BUNDLE_CACHE_LIMIT,
  ASSET_CACHE_LIMIT,
  VERIFIED_TARGET_CACHE_LIMIT,
  DEFAULT_VERIFIED_TARGET_TTL_MS,
  RUNTIME_I18N_IDLE_RELEASE_MS,
  isAllowedPluginIframeUrl,
  isIgnoredCdpTargetUrl,
  isIgnoredCdpPageTarget,
  isLoopbackHost,
  isLoopbackWsUrl,
  openCdpClientWithTimeout,
  evaluateCdpValueWithTimeout,
  withIsolatedExecutionContexts,
  sanitizeTargetUrl,
  buildEmptyRuntimeI18nProbe,
  resolveRuntimeChineseConfig,
  buildConfigSignature,
  trimRuntimeI18nCaches,
  getRuntimeI18nCacheStats,
  clearRuntimeI18nCacheForTest
};
