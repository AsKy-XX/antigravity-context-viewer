'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ERR_TEST_PROD_LEAK_BLOCKED = 'ERR_TEST_PROD_LEAK_BLOCKED';

function normalizePathForGuard(rawPath, platform = process.platform) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let resolved;
  try {
    resolved = path.resolve(rawPath);
  } catch {
    return '';
  }
  const normalized = resolved.replace(/[\\/]+/g, path.sep).replace(/[\\/]+$/, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isSameOrSubPathGuard(candidatePath, basePath, platform = process.platform) {
  const cand = normalizePathForGuard(candidatePath, platform);
  const base = normalizePathForGuard(basePath, platform);
  if (!cand || !base) return false;
  if (cand === base) return true;
  return cand.startsWith(base + path.sep);
}

function resolveRealOrNearestPath(targetPath, fsImpl = fs) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  let cur = path.resolve(targetPath);
  const tail = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const rp = typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(cur) : cur;
      return tail.length > 0 ? path.join(rp, ...tail.reverse()) : rp;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(targetPath);
}

async function resolveRealOrNearestPathAsync(targetPath, fsp = fs.promises) {
  if (!targetPath || typeof targetPath !== 'string') return '';
  let cur = path.resolve(targetPath);
  const tail = [];
  for (let i = 0; i < 64; i += 1) {
    try {
      const rp = fsp && typeof fsp.realpath === 'function' ? await fsp.realpath(cur) : cur;
      return tail.length > 0 ? path.join(rp, ...tail.reverse()) : rp;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) break;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
  return path.resolve(targetPath);
}

function isTestRuntime(env = process.env, options = {}) {
  if (options && typeof options.isTestRuntime === 'boolean') {
    return options.isTestRuntime;
  }
  const e = env || process.env;
  if (
    e.ACV_BLOCK_PROD_WRITES === '1' ||
    Boolean(e.ACV_TEST_SANDBOX_ROOT) ||
    e.NODE_ENV === 'test' ||
    e.AG_METER_TEST_MODE === '1' ||
    e.ANTIGRAVITY_TEST_MODE === '1' ||
    Boolean(e.NODE_TEST_CONTEXT)
  ) {
    return true;
  }
  try {
    if (
      Array.isArray(process.execArgv) &&
      process.execArgv.some((a) => a === '--test' || String(a).startsWith('--test-'))
    ) {
      return true;
    }
  } catch {}
  return false;
}

const cachedSafeRootsByKey = new Map();
const cachedProtectedDirsByKey = new Map();

function collectSafeTempAndSandboxRoots(env = process.env, options = {}) {
  const e = env || process.env;
  const hasCustom = Boolean(
    options.sandboxRoot || (Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0)
  );
  let tmpOs = '';
  try {
    tmpOs = os.tmpdir();
  } catch {}
  const cacheKey = hasCustom
    ? ''
    : `${e.ACV_TEST_SANDBOX_ROOT || ''}|${e.TEMP || ''}|${e.TMP || ''}|${e.TMPDIR || ''}|${tmpOs}`;
  if (cacheKey && cachedSafeRootsByKey.has(cacheKey)) {
    return cachedSafeRootsByKey.get(cacheKey);
  }
  const roots = new Set();
  const addRoot = (raw) => {
    if (!raw || typeof raw !== 'string' || !raw.trim()) return;
    try {
      const resolved = path.resolve(raw.trim());
      roots.add(resolved);
      const real = resolveRealOrNearestPath(resolved);
      if (real) roots.add(real);
    } catch {}
  };
  addRoot(options.sandboxRoot);
  addRoot(e.ACV_TEST_SANDBOX_ROOT);
  addRoot(e.TEMP);
  addRoot(e.TMP);
  addRoot(e.TMPDIR);
  addRoot(tmpOs);
  if (Array.isArray(options.allowedRoots)) {
    for (const r of options.allowedRoots) addRoot(r);
  }
  const out = Array.from(roots);
  if (cacheKey) {
    if (cachedSafeRootsByKey.size >= 16) cachedSafeRootsByKey.clear();
    cachedSafeRootsByKey.set(cacheKey, out);
  }
  return out;
}

function getProtectedUserDirs(env = process.env, options = {}) {
  const e = env || process.env;
  const platform = options.platform || process.platform;
  let realHome = '';
  try {
    realHome = options.homeDir || os.homedir();
  } catch {
    realHome = '';
  }
  if (!realHome) {
    realHome = e.USERPROFILE || e.HOME || '';
  }
  const cacheKey = `${platform}|${realHome}|${e.LOCALAPPDATA || ''}|${e.APPDATA || ''}|${e.XDG_CONFIG_HOME || ''}|${e.XDG_DATA_HOME || ''}`;
  if (cachedProtectedDirsByKey.has(cacheKey)) {
    return cachedProtectedDirsByKey.get(cacheKey);
  }
  const dirs = new Set();
  const addDir = (raw) => {
    if (!raw || typeof raw !== 'string' || !raw.trim()) return;
    try {
      const resolved = path.resolve(raw.trim());
      dirs.add(resolved);
      const real = resolveRealOrNearestPath(resolved);
      if (real) dirs.add(real);
    } catch {}
  };

  if (realHome) {
    addDir(path.join(realHome, '.gemini'));
  }

  if (platform === 'win32') {
    const localAppData =
      e.LOCALAPPDATA || (realHome ? path.join(realHome, 'AppData', 'Local') : '');
    const appData = e.APPDATA || (realHome ? path.join(realHome, 'AppData', 'Roaming') : '');
    if (localAppData) addDir(path.join(localAppData, 'AntigravityContextMeter'));
    if (appData) addDir(path.join(appData, 'Antigravity'));
  } else if (platform === 'darwin') {
    if (realHome) {
      addDir(path.join(realHome, 'Library', 'Application Support', 'AntigravityContextMeter'));
      addDir(path.join(realHome, 'Library', 'Application Support', 'Antigravity'));
    }
  } else {
    const xdgConfig = e.XDG_CONFIG_HOME || (realHome ? path.join(realHome, '.config') : '');
    const xdgData = e.XDG_DATA_HOME || (realHome ? path.join(realHome, '.local', 'share') : '');
    if (xdgConfig) {
      addDir(path.join(xdgConfig, 'AntigravityContextMeter'));
      addDir(path.join(xdgConfig, 'Antigravity'));
    }
    if (xdgData) {
      addDir(path.join(xdgData, 'AntigravityContextMeter'));
    }
  }

  const out = Array.from(dirs);
  if (cachedProtectedDirsByKey.size >= 16) cachedProtectedDirsByKey.clear();
  cachedProtectedDirsByKey.set(cacheKey, out);
  return out;
}

function isPathUnderAnyRoot(candidatePath, roots, platform = process.platform) {
  for (let i = 0; i < roots.length; i += 1) {
    if (isSameOrSubPathGuard(candidatePath, roots[i], platform)) return true;
  }
  return false;
}

function isInsideSafeSandbox(targetPath, env = process.env, options = {}) {
  const platform = options.platform || process.platform;
  const safeRoots = collectSafeTempAndSandboxRoots(env, options);
  const resolvedTarget = path.resolve(String(targetPath));
  if (isPathUnderAnyRoot(resolvedTarget, safeRoots, platform)) {
    return true;
  }
  if (options.skipRealpath === true) return false;
  const realTarget = options.precomputedRealTarget || resolveRealOrNearestPath(resolvedTarget);
  if (
    realTarget &&
    realTarget !== resolvedTarget &&
    isPathUnderAnyRoot(realTarget, safeRoots, platform)
  ) {
    return true;
  }
  return false;
}

function assertSafeWriteTarget(targetPath, options = {}) {
  if (!targetPath || typeof targetPath !== 'string') return { ok: true, skipped: true };
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.allowProdInTest === true) return { ok: true, bypassed: true };
  const env = opts.env || process.env;
  if (!isTestRuntime(env, opts)) return { ok: true, testRuntime: false };

  const platform = opts.platform || process.platform;
  const resolvedTarget = path.resolve(targetPath);
  const realTarget = resolveRealOrNearestPath(resolvedTarget, opts.fs || fs);
  const safeRoots = collectSafeTempAndSandboxRoots(env, opts);
  const protectedDirs = getProtectedUserDirs(env, opts);

  // Check realTarget against protected user dirs BEFORE trusting sandbox path prefix
  // so symlinks inside os.tmpdir() pointing into real user directories are always blocked.
  if (realTarget) {
    for (let i = 0; i < protectedDirs.length; i += 1) {
      const prodDir = protectedDirs[i];
      if (isPathUnderAnyRoot(prodDir, safeRoots, platform)) continue;
      if (isSameOrSubPathGuard(realTarget, prodDir, platform)) {
        const err = new Error(
          `[${ERR_TEST_PROD_LEAK_BLOCKED}] Refusing test write to real user directory: ${resolvedTarget} -> ${realTarget} (matched protected root: ${prodDir})`
        );
        err.code = ERR_TEST_PROD_LEAK_BLOCKED;
        err.targetPath = resolvedTarget;
        err.realTargetPath = realTarget;
        err.protectedRoot = prodDir;
        throw err;
      }
    }
  }

  // Anything genuinely inside the test sandbox / OS temp root (without symlink escape) is isolated and safe.
  if (
    isPathUnderAnyRoot(resolvedTarget, safeRoots, platform) ||
    (realTarget && isPathUnderAnyRoot(realTarget, safeRoots, platform))
  ) {
    return { ok: true, isolated: true };
  }

  for (let i = 0; i < protectedDirs.length; i += 1) {
    const prodDir = protectedDirs[i];
    // If the protected dir itself happens to live inside the temp sandbox (e.g. mocked HOME), skip.
    if (isPathUnderAnyRoot(prodDir, safeRoots, platform)) continue;
    if (isSameOrSubPathGuard(resolvedTarget, prodDir, platform)) {
      const err = new Error(
        `[${ERR_TEST_PROD_LEAK_BLOCKED}] Refusing test write to real user directory: ${resolvedTarget} (matched protected root: ${prodDir})`
      );
      err.code = ERR_TEST_PROD_LEAK_BLOCKED;
      err.targetPath = resolvedTarget;
      err.protectedRoot = prodDir;
      throw err;
    }
  }

  return { ok: true, isolated: true };
}

async function collectSafeTempAndSandboxRootsAsync(env = process.env, options = {}) {
  const e = env || process.env;
  const hasCustom = Boolean(
    options.sandboxRoot || (Array.isArray(options.allowedRoots) && options.allowedRoots.length > 0)
  );
  let tmpOs = '';
  try {
    tmpOs = os.tmpdir();
  } catch {}
  const cacheKey = hasCustom
    ? ''
    : `${e.ACV_TEST_SANDBOX_ROOT || ''}|${e.TEMP || ''}|${e.TMP || ''}|${e.TMPDIR || ''}|${tmpOs}`;
  if (cacheKey && cachedSafeRootsByKey.has(cacheKey)) {
    return cachedSafeRootsByKey.get(cacheKey);
  }
  const roots = new Set();
  const addRoot = async (raw) => {
    if (!raw || typeof raw !== 'string' || !raw.trim()) return;
    try {
      const resolved = path.resolve(raw.trim());
      roots.add(resolved);
      const real = await resolveRealOrNearestPathAsync(resolved);
      if (real) roots.add(real);
    } catch {}
  };
  await addRoot(options.sandboxRoot);
  await addRoot(e.ACV_TEST_SANDBOX_ROOT);
  await addRoot(e.TEMP);
  await addRoot(e.TMP);
  await addRoot(e.TMPDIR);
  await addRoot(tmpOs);
  if (Array.isArray(options.allowedRoots)) {
    for (const r of options.allowedRoots) await addRoot(r);
  }
  const out = Array.from(roots);
  if (cacheKey) {
    if (cachedSafeRootsByKey.size >= 16) cachedSafeRootsByKey.clear();
    cachedSafeRootsByKey.set(cacheKey, out);
  }
  return out;
}

async function getProtectedUserDirsAsync(env = process.env, options = {}) {
  const e = env || process.env;
  const platform = options.platform || process.platform;
  let realHome = '';
  try {
    realHome = options.homeDir || os.homedir();
  } catch {
    realHome = '';
  }
  if (!realHome) {
    realHome = e.USERPROFILE || e.HOME || '';
  }
  const cacheKey = `${platform}|${realHome}|${e.LOCALAPPDATA || ''}|${e.APPDATA || ''}|${e.XDG_CONFIG_HOME || ''}|${e.XDG_DATA_HOME || ''}`;
  if (cachedProtectedDirsByKey.has(cacheKey)) {
    return cachedProtectedDirsByKey.get(cacheKey);
  }
  const dirs = new Set();
  const addDir = async (raw) => {
    if (!raw || typeof raw !== 'string' || !raw.trim()) return;
    try {
      const resolved = path.resolve(raw.trim());
      dirs.add(resolved);
      const real = await resolveRealOrNearestPathAsync(resolved);
      if (real) dirs.add(real);
    } catch {}
  };

  if (realHome) {
    await addDir(path.join(realHome, '.gemini'));
  }

  if (platform === 'win32') {
    const localAppData =
      e.LOCALAPPDATA || (realHome ? path.join(realHome, 'AppData', 'Local') : '');
    const appData = e.APPDATA || (realHome ? path.join(realHome, 'AppData', 'Roaming') : '');
    if (localAppData) await addDir(path.join(localAppData, 'AntigravityContextMeter'));
    if (appData) await addDir(path.join(appData, 'Antigravity'));
  } else if (platform === 'darwin') {
    if (realHome) {
      await addDir(
        path.join(realHome, 'Library', 'Application Support', 'AntigravityContextMeter')
      );
      await addDir(path.join(realHome, 'Library', 'Application Support', 'Antigravity'));
    }
  } else {
    const xdgConfig = e.XDG_CONFIG_HOME || (realHome ? path.join(realHome, '.config') : '');
    const xdgData = e.XDG_DATA_HOME || (realHome ? path.join(realHome, '.local', 'share') : '');
    if (xdgConfig) {
      await addDir(path.join(xdgConfig, 'AntigravityContextMeter'));
      await addDir(path.join(xdgConfig, 'Antigravity'));
    }
    if (xdgData) {
      await addDir(path.join(xdgData, 'AntigravityContextMeter'));
    }
  }

  const out = Array.from(dirs);
  if (cachedProtectedDirsByKey.size >= 16) cachedProtectedDirsByKey.clear();
  cachedProtectedDirsByKey.set(cacheKey, out);
  return out;
}

async function assertSafeWriteTargetAsync(targetPath, options = {}) {
  if (!targetPath || typeof targetPath !== 'string') return { ok: true, skipped: true };
  const opts = options && typeof options === 'object' ? options : {};
  if (opts.allowProdInTest === true) return { ok: true, bypassed: true };
  const env = opts.env || process.env;
  if (!isTestRuntime(env, opts)) return { ok: true, testRuntime: false };

  const platform = opts.platform || process.platform;
  const resolvedTarget = path.resolve(targetPath);
  const fsp = opts.fs && opts.fs.promises ? opts.fs.promises : fs.promises;
  const realTarget = await resolveRealOrNearestPathAsync(resolvedTarget, fsp);
  const safeRoots = await collectSafeTempAndSandboxRootsAsync(env, opts);
  const protectedDirs = await getProtectedUserDirsAsync(env, opts);

  if (realTarget) {
    for (let i = 0; i < protectedDirs.length; i += 1) {
      const prodDir = protectedDirs[i];
      if (isPathUnderAnyRoot(prodDir, safeRoots, platform)) continue;
      if (isSameOrSubPathGuard(realTarget, prodDir, platform)) {
        const err = new Error(
          `[${ERR_TEST_PROD_LEAK_BLOCKED}] Refusing test write to real user directory: ${resolvedTarget} -> ${realTarget} (matched protected root: ${prodDir})`
        );
        err.code = ERR_TEST_PROD_LEAK_BLOCKED;
        err.targetPath = resolvedTarget;
        err.realTargetPath = realTarget;
        err.protectedRoot = prodDir;
        throw err;
      }
    }
  }

  if (
    isPathUnderAnyRoot(resolvedTarget, safeRoots, platform) ||
    (realTarget && isPathUnderAnyRoot(realTarget, safeRoots, platform))
  ) {
    return { ok: true, isolated: true };
  }

  for (let i = 0; i < protectedDirs.length; i += 1) {
    const prodDir = protectedDirs[i];
    if (isPathUnderAnyRoot(prodDir, safeRoots, platform)) continue;
    if (isSameOrSubPathGuard(resolvedTarget, prodDir, platform)) {
      const err = new Error(
        `[${ERR_TEST_PROD_LEAK_BLOCKED}] Refusing test write to real user directory: ${resolvedTarget} (matched protected root: ${prodDir})`
      );
      err.code = ERR_TEST_PROD_LEAK_BLOCKED;
      err.targetPath = resolvedTarget;
      err.protectedRoot = prodDir;
      throw err;
    }
  }

  return { ok: true, isolated: true };
}

// Sensitive key detection carefully avoids token-usage accounting counters like totalTokens / inputTokens / outputTokens / confirmToken.
const SENSITIVE_KEY_EXACT = new Set([
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'access_token',
  'refresh_token',
  'id_token',
  'oauth_token',
  'oauthtoken',
  'bearertoken',
  'bearer_token',
  'authorization',
  'x-goog-api-key',
  'apikey',
  'api_key',
  'clientsecret',
  'client_secret',
  'password',
  'passwd',
  'secret',
  'privatekey',
  'private_key',
  'cookie',
  'set-cookie',
  'setcookie',
  'sessiontoken',
  'session_token',
  'token'
]);

const SENSITIVE_KEY_SUFFIX_RE =
  /(?:_secret|secret|_password|password|_apikey|apikey|private_key|privatekey|access_token|refresh_token|id_token|oauth_token)$/i;

function isSensitiveFieldName(key) {
  if (!key || typeof key !== 'string') return false;
  const lower = key.trim().toLowerCase();
  if (!lower) return false;
  if (SENSITIVE_KEY_EXACT.has(lower)) return true;
  if (
    lower === 'confirmtoken' ||
    lower === 'totaltokens' ||
    lower.endsWith('tokens') ||
    lower.includes('tokencount')
  ) {
    return false;
  }
  return SENSITIVE_KEY_SUFFIX_RE.test(lower);
}

const OAUTH_ACCESS_RE = /\bya29\.[A-Za-z0-9._~+/=-]{12,}\b/g;
const OAUTH_REFRESH_RE = /(?:^|(?<=[^A-Za-z0-9_]))1\/\/[A-Za-z0-9._~+/=-]{16,}/g;
const BEARER_TOKEN_RE = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const GOOGLE_API_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const EMAIL_RE = /\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

function sanitizeSensitiveString(raw, options = {}) {
  if (typeof raw !== 'string' || !raw) return raw;
  let out = raw
    .replace(OAUTH_ACCESS_RE, '[REDACTED_OAUTH_ACCESS_TOKEN]')
    .replace(OAUTH_REFRESH_RE, '[REDACTED_OAUTH_REFRESH_TOKEN]')
    .replace(BEARER_TOKEN_RE, '$1 [REDACTED_TOKEN]')
    .replace(JWT_RE, '[REDACTED_JWT]')
    .replace(GOOGLE_API_KEY_RE, '[REDACTED_API_KEY]');

  if (options && options.redactPii === true) {
    out = out.replace(EMAIL_RE, (_m, local, domain) => {
      const prefix = local.length <= 2 ? local[0] : local.slice(0, 2);
      return `${prefix}***@${domain}`;
    });
    try {
      const home = os.homedir();
      if (home && home.length >= 4) {
        const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(escaped, process.platform === 'win32' ? 'gi' : 'g'), '<HOME>');
        const posixHome = home.replace(/\\/g, '/');
        if (posixHome !== home) {
          const escapedPosix = posixHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          out = out.replace(
            new RegExp(escapedPosix, process.platform === 'win32' ? 'gi' : 'g'),
            '<HOME>'
          );
        }
      }
    } catch {}
  }
  return out;
}

function sanitizeSensitivePayload(input, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const seen = new WeakMap();

  const walk = (val) => {
    if (val === null || val === undefined) return val;
    const t = typeof val;
    if (t === 'string') return sanitizeSensitiveString(val, opts);
    if (t === 'number' || t === 'boolean') return val;
    if (t !== 'object') return undefined;

    if (Buffer.isBuffer(val)) return `[Buffer(${val.length})]`;
    if (val instanceof Date) return new Date(val.getTime());
    if (seen.has(val)) return '[Circular]';

    if (Array.isArray(val)) {
      const arr = [];
      seen.set(val, arr);
      for (let i = 0; i < val.length; i += 1) {
        arr.push(walk(val[i]));
      }
      return arr;
    }

    const out = {};
    seen.set(val, out);
    for (const [k, v] of Object.entries(val)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (k.toLowerCase() === 'credential' && v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = {
          redacted: true,
          hasAccessToken: Boolean(v.accessToken || v.access_token),
          hasRefreshToken: Boolean(v.refreshToken || v.refresh_token),
          hasIdToken: Boolean(v.idToken || v.id_token),
          ...(v.expiresAt ? { expiresAt: v.expiresAt } : {}),
          ...(v.authMethod ? { authMethod: v.authMethod } : {})
        };
        continue;
      }
      if (isSensitiveFieldName(k)) {
        if (v === null || v === undefined || v === '') {
          out[k] = v;
        } else {
          out[k] = '[REDACTED]';
        }
        continue;
      }
      out[k] = walk(v);
    }
    return out;
  };

  return walk(input);
}

function containsRawOAuthSecret(text) {
  if (typeof text !== 'string' || !text) return false;
  OAUTH_ACCESS_RE.lastIndex = 0;
  OAUTH_REFRESH_RE.lastIndex = 0;
  JWT_RE.lastIndex = 0;
  return OAUTH_ACCESS_RE.test(text) || OAUTH_REFRESH_RE.test(text) || JWT_RE.test(text);
}

module.exports = {
  ERR_TEST_PROD_LEAK_BLOCKED,
  normalizePathForGuard,
  isSameOrSubPathGuard,
  resolveRealOrNearestPath,
  isTestRuntime,
  collectSafeTempAndSandboxRoots,
  getProtectedUserDirs,
  isInsideSafeSandbox,
  assertSafeWriteTarget,
  assertSafeWriteTargetAsync,
  isSensitiveFieldName,
  sanitizeSensitiveString,
  sanitizeSensitivePayload,
  containsRawOAuthSecret
};
