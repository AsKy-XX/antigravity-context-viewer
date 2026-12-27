'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const UUID_STRICT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMPTY_GUARD_HOSTS = Object.freeze(['antigravity', 'antigravity-ide', 'antigravity-cli']);
const EMPTY_GUARD_STATE_FILENAME = 'empty_response_guard_state.json';
const MAX_EMPTY_GUARD_STATE_BYTES = 256 * 1024;

const VALID_ERROR_KINDS = Object.freeze(
  new Set([
    'network_error',
    'service_unavailable',
    'rate_limited',
    'quota_exhausted',
    'context_overflow',
    'auth_error',
    'safety_blocked',
    'invalid_request',
    'unknown'
  ])
);

const NOTIFICATION_KIND_TITLES = Object.freeze({
  network_error: 'Network interruption',
  service_unavailable: 'Model service unavailable',
  rate_limited: 'Request rate limited',
  quota_exhausted: 'Model quota exhausted',
  context_overflow: 'Context limit exceeded',
  auth_error: 'Authentication error',
  safety_blocked: 'Response blocked by safety policy',
  invalid_request: 'Invalid request error',
  unknown: 'Session request interrupted'
});

const DEFAULT_LEASE_TTL_MS = 75 * 1000;
const DEFAULT_ALERT_DEDUPE_MS = 60 * 1000;
const DEFAULT_OS_NOTIFY_COOLDOWN_MS = 4 * 1000;
const DEFAULT_IPC_RATE_WINDOW_MS = 10 * 1000;
const DEFAULT_IPC_RATE_LIMIT = 30;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 3;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 120 * 1000;
const DEFAULT_EMPTY_GUARD_RECENT_SEC = 60;
const MAX_TRACKED_ENTRIES = 256;

function isValidCascadeUuid(value) {
  return typeof value === 'string' && UUID_STRICT_RE.test(value.trim());
}

function normalizeCascadeUuid(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toLowerCase();
  return UUID_STRICT_RE.test(trimmed) ? trimmed : '';
}

function normalizeTurnAnchor(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return 'turn:0';
  return raw.replace(/[\r\n\t\x00-\x1f]/g, '').slice(0, 64) || 'turn:0';
}

function normalizeProviderKey(value) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  if (!raw) return 'default';
  const parts = raw
    .split(':')
    .map((seg) => {
      const s = seg.trim();
      if (!s) return '';
      if (s.includes('@')) {
        const digest = crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
        return `acct_${digest}`;
      }
      return s.replace(/[^a-z0-9._/-]/g, '');
    })
    .filter(Boolean);
  return parts.join(':').slice(0, 80) || 'default';
}

function normalizeErrorKind(value) {
  const raw = String(value == null ? '' : value)
    .trim()
    .toLowerCase();
  return VALID_ERROR_KINDS.has(raw) ? raw : 'unknown';
}

let _scrubSensitiveTextFn = null;

function resolveScrubSensitiveText() {
  if (_scrubSensitiveTextFn !== null) return _scrubSensitiveTextFn;
  try {
    const wh = require('./meter-webhook');
    _scrubSensitiveTextFn =
      typeof wh?.scrubSensitiveText === 'function' ? wh.scrubSensitiveText : false;
  } catch {
    _scrubSensitiveTextFn = false;
  }
  return _scrubSensitiveTextFn;
}

function sanitizeShortModelLabel(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  const cleaned = raw
    .replace(/[\r\n\t\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const scrub = resolveScrubSensitiveText();
  if (typeof scrub === 'function') {
    return scrub(cleaned, 64);
  }
  return cleaned.slice(0, 64);
}

function resolveTurnBudgetKey(sid, payload = {}) {
  const rawAnchor = String(payload?.turnAnchor == null ? '' : payload.turnAnchor).trim();
  const hasExplicitIdx =
    payload &&
    payload.lastUserStepIndex !== undefined &&
    payload.lastUserStepIndex !== null &&
    payload.lastUserStepIndex !== '' &&
    typeof payload.lastUserStepIndex !== 'boolean';
  if (hasExplicitIdx) {
    const parsedIdx = Number(payload.lastUserStepIndex);
    if (Number.isInteger(parsedIdx) && parsedIdx >= 0) {
      return `${sid}|u${parsedIdx}`;
    }
    if (rawAnchor.startsWith('send:')) {
      return `${sid}|${normalizeTurnAnchor(rawAnchor)}`;
    }
    return '';
  }
  const uMatch = rawAnchor.match(/^u(-?\d+)(?::|$)/i);
  if (uMatch) {
    const parsedIdx = Number(uMatch[1]);
    if (Number.isInteger(parsedIdx) && parsedIdx >= 0) {
      return `${sid}|u${parsedIdx}`;
    }
    return '';
  }
  if (rawAnchor.startsWith('send:')) {
    return `${sid}|${normalizeTurnAnchor(rawAnchor)}`;
  }
  return '';
}

function isTestModeActive(env = process.env) {
  const e = env && typeof env === 'object' ? env : {};
  return Boolean(
    e.AG_METER_TEST_MODE === '1' ||
      e.NODE_ENV === 'test' ||
      e.NODE_TEST_CONTEXT ||
      (Array.isArray(process.execArgv) && process.execArgv.some((arg) => String(arg) === '--test'))
  );
}

function setBoundedEntry(map, key, val, limit = MAX_TRACKED_ENTRIES) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function isSymlinkOrReparseSafe(targetPath, fsImpl = fs) {
  try {
    const st = fsImpl.lstatSync(targetPath);
    if (!st) return true;
    if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) return true;
    return false;
  } catch {
    return false;
  }
}

function inspectEmptyResponseGuardStateSync(cascadeId, options = {}) {
  const sid = normalizeCascadeUuid(cascadeId);
  if (!sid) {
    return {
      found: false,
      recentlyRecovered: false,
      lastRecoveredAtSec: null,
      ageSec: null,
      host: null
    };
  }
  const fsImpl = options.fsImpl || fs;
  const homeDir =
    typeof options.homeDir === 'string' && options.homeDir.trim()
      ? options.homeDir.trim()
      : os.homedir
        ? os.homedir()
        : '';
  if (!homeDir) {
    return {
      found: false,
      recentlyRecovered: false,
      lastRecoveredAtSec: null,
      ageSec: null,
      host: null
    };
  }
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const recentWindowSec =
    Number.isFinite(Number(options.recentWindowSec)) && Number(options.recentWindowSec) > 0
      ? Number(options.recentWindowSec)
      : DEFAULT_EMPTY_GUARD_RECENT_SEC;
  const hosts =
    Array.isArray(options.hosts) && options.hosts.length > 0 ? options.hosts : EMPTY_GUARD_HOSTS;

  let bestRecoveredAtSec = null;
  let bestHost = null;

  for (const host of hosts) {
    const logsDir = path.join(
      homeDir,
      '.gemini',
      String(host),
      'brain',
      sid,
      '.system_generated',
      'logs'
    );
    const statePath = path.join(logsDir, EMPTY_GUARD_STATE_FILENAME);
    try {
      if (isSymlinkOrReparseSafe(logsDir, fsImpl) || isSymlinkOrReparseSafe(statePath, fsImpl)) {
        continue;
      }
      const st = fsImpl.lstatSync(statePath);
      if (!st || !st.isFile() || st.size <= 0 || st.size > MAX_EMPTY_GUARD_STATE_BYTES) {
        continue;
      }
      const rawText = fsImpl.readFileSync(statePath, 'utf8');
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object') continue;
      const sessions =
        parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : null;
      const hasSessionsMap = Boolean(sessions && Object.keys(sessions).length > 0);
      const sessObj = hasSessionsMap ? sessions[sid] || sessions[cascadeId] || null : null;
      const rawTs = hasSessionsMap ? sessObj?.last_recovered_at : parsed.last_recovered_at;
      const numTs = Number(rawTs);
      if (!Number.isFinite(numTs) || numTs <= 0) continue;
      const secVal = numTs > 1e12 ? numTs / 1000 : numTs;
      if (bestRecoveredAtSec === null || secVal > bestRecoveredAtSec) {
        bestRecoveredAtSec = secVal;
        bestHost = String(host);
      }
    } catch {
      continue;
    }
  }

  if (bestRecoveredAtSec === null) {
    return {
      found: false,
      recentlyRecovered: false,
      lastRecoveredAtSec: null,
      ageSec: null,
      host: null
    };
  }

  const ageSec = nowMs / 1000 - bestRecoveredAtSec;
  const recentlyRecovered = ageSec >= -5 && ageSec <= recentWindowSec;
  return {
    found: true,
    recentlyRecovered,
    lastRecoveredAtSec: bestRecoveredAtSec,
    ageSec: Number(ageSec.toFixed(2)),
    host: bestHost
  };
}

function createSessionRecoveryCoordinator(options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : () => Date.now();
  const env = options.env || process.env;
  const leaseTtlMs =
    Number.isFinite(Number(options.leaseTtlMs)) && Number(options.leaseTtlMs) >= 1000
      ? Number(options.leaseTtlMs)
      : DEFAULT_LEASE_TTL_MS;
  const alertDedupeMs =
    Number.isFinite(Number(options.alertDedupeMs)) && Number(options.alertDedupeMs) >= 0
      ? Number(options.alertDedupeMs)
      : DEFAULT_ALERT_DEDUPE_MS;
  const osNotifyCooldownMs =
    Number.isFinite(Number(options.osNotifyCooldownMs)) && Number(options.osNotifyCooldownMs) >= 0
      ? Number(options.osNotifyCooldownMs)
      : DEFAULT_OS_NOTIFY_COOLDOWN_MS;
  const ipcRateWindowMs =
    Number.isFinite(Number(options.ipcRateWindowMs)) && Number(options.ipcRateWindowMs) > 0
      ? Number(options.ipcRateWindowMs)
      : DEFAULT_IPC_RATE_WINDOW_MS;
  const ipcRateLimit =
    Number.isFinite(Number(options.ipcRateLimit)) && Number(options.ipcRateLimit) > 0
      ? Number(options.ipcRateLimit)
      : DEFAULT_IPC_RATE_LIMIT;
  const circuitFailureThreshold =
    Number.isFinite(Number(options.circuitFailureThreshold)) &&
    Number(options.circuitFailureThreshold) > 0
      ? Number(options.circuitFailureThreshold)
      : DEFAULT_CIRCUIT_FAILURE_THRESHOLD;
  const circuitCooldownMs =
    Number.isFinite(Number(options.circuitCooldownMs)) && Number(options.circuitCooldownMs) > 0
      ? Number(options.circuitCooldownMs)
      : DEFAULT_CIRCUIT_COOLDOWN_MS;

  const activeLeases = new Map();
  const turnRetryCounts = new Map();
  const providerCircuits = new Map();
  const alertDedupeMap = new Map();
  const ipcRateByWc = new Map();
  const flashedWindows = typeof WeakSet === 'function' ? new WeakSet() : null;
  let lastOsNotifyAtMs = 0;
  let leaseSeq = 0;

  function pruneExpiredLeases(nowMs) {
    for (const [sid, lease] of activeLeases.entries()) {
      if (!lease || Number(lease.expiresAtMs || 0) <= nowMs) {
        activeLeases.delete(sid);
      }
    }
  }

  function checkRateLimit(wcId, nowMs) {
    const key = String(wcId == null ? 'default' : wcId);
    let bucket = ipcRateByWc.get(key);
    if (!bucket || nowMs - bucket.windowStartMs >= ipcRateWindowMs) {
      bucket = { windowStartMs: nowMs, count: 0 };
      setBoundedEntry(ipcRateByWc, key, bucket, 64);
    }
    bucket.count += 1;
    return bucket.count <= ipcRateLimit;
  }

  function getProviderCircuitState(providerKey, nowMs) {
    const key = normalizeProviderKey(providerKey);
    const entry = providerCircuits.get(key);
    if (!entry) return { open: false, consecutiveFailures: 0, reopenAtMs: 0 };
    if (entry.openUntilMs > 0 && entry.openUntilMs <= nowMs) {
      entry.openUntilMs = 0;
      entry.consecutiveFailures = 0;
    }
    return {
      open: entry.openUntilMs > nowMs,
      consecutiveFailures: entry.consecutiveFailures,
      reopenAtMs: entry.openUntilMs > nowMs ? entry.openUntilMs : 0
    };
  }

  function resolveElectronNotificationCtor() {
    if (options.NotificationCtor !== undefined) return options.NotificationCtor;
    if (isTestModeActive(env)) return null;
    try {
      const electron = require('electron');
      return electron && typeof electron.Notification === 'function' ? electron.Notification : null;
    } catch {
      return null;
    }
  }

  function resolveWindowsList() {
    if (typeof options.getWindows === 'function') {
      try {
        const list = options.getWindows();
        return Array.isArray(list) ? list.filter(Boolean) : [];
      } catch {
        return [];
      }
    }
    try {
      const { BrowserWindow, BaseWindow } = require('electron');
      return [
        ...(typeof BrowserWindow?.getAllWindows === 'function'
          ? BrowserWindow.getAllWindows()
          : []),
        ...(typeof BaseWindow?.getAllWindows === 'function' ? BaseWindow.getAllWindows() : [])
      ].filter(Boolean);
    } catch {
      return [];
    }
  }

  function resolveWindowWebContents(win) {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return null;
    if (typeof options.getWindowWebContents === 'function') {
      try {
        const wc = options.getWindowWebContents(win);
        if (wc && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return wc;
      } catch {}
    }
    try {
      if (
        win.webContents &&
        !(typeof win.webContents.isDestroyed === 'function' && win.webContents.isDestroyed())
      ) {
        return win.webContents;
      }
      const children = win.contentView?.children;
      if (Array.isArray(children)) {
        for (const child of children) {
          if (
            child?.webContents &&
            !(
              typeof child.webContents.isDestroyed === 'function' && child.webContents.isDestroyed()
            )
          ) {
            return child.webContents;
          }
        }
      }
    } catch {}
    return null;
  }

  function findTargetWindow(preferredWcId) {
    const wins = resolveWindowsList().filter(
      (w) => w && !(typeof w.isDestroyed === 'function' && w.isDestroyed())
    );
    if (!wins.length) return null;
    if (preferredWcId != null) {
      const matched = wins.find((w) => {
        try {
          const wc = resolveWindowWebContents(w);
          return wc && wc.id === preferredWcId;
        } catch {
          return false;
        }
      });
      return matched || null;
    }
    return wins[0];
  }

  function isAnyWindowFocused() {
    const wins = resolveWindowsList().filter(
      (w) => w && !(typeof w.isDestroyed === 'function' && w.isDestroyed())
    );
    for (const w of wins) {
      try {
        const minimized = typeof w.isMinimized === 'function' && w.isMinimized();
        const visible = typeof w.isVisible === 'function' ? w.isVisible() : true;
        const focused = typeof w.isFocused === 'function' && w.isFocused();
        if (focused && visible && !minimized) return true;
      } catch {}
    }
    return false;
  }

  function broadcastEvent(eventPayload) {
    if (typeof options.broadcastEvent === 'function') {
      try {
        options.broadcastEvent(eventPayload);
      } catch {}
      return;
    }
    const wins = resolveWindowsList();
    for (const w of wins) {
      try {
        if (!w || (typeof w.isDestroyed === 'function' && w.isDestroyed())) continue;
        const wc = resolveWindowWebContents(w);
        if (
          wc &&
          !(typeof wc.isDestroyed === 'function' && wc.isDestroyed()) &&
          typeof wc.send === 'function'
        ) {
          wc.send('context-meter:session-recovery-event', eventPayload);
        }
      } catch {}
    }
  }

  function focusAndNavigateToCascade(cascadeId, preferredWcId) {
    const sid = normalizeCascadeUuid(cascadeId);
    if (!sid) return false;
    const win = findTargetWindow(preferredWcId);
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
    try {
      if (typeof win.isMinimized === 'function' && win.isMinimized()) {
        win.restore?.();
      }
      win.show?.();
      win.focus?.();
      if (typeof win.flashFrame === 'function') {
        try {
          win.flashFrame(false);
        } catch {}
      }
    } catch {}
    const navPayload = { type: 'navigate', cascadeId: sid, ts: nowFn() };
    try {
      const wc = resolveWindowWebContents(win);
      if (
        wc &&
        !(typeof wc.isDestroyed === 'function' && wc.isDestroyed()) &&
        typeof wc.send === 'function'
      ) {
        wc.send('context-meter:session-recovery-event', navPayload);
      }
    } catch {}
    if (typeof options.onNavigate === 'function') {
      try {
        options.onNavigate(sid, win);
      } catch {}
    }
    return true;
  }

  function maybeShowOsNotificationAndFlash({
    cascadeId,
    errorKind,
    modelOrPool,
    retryAttempts,
    isBackgroundSession,
    windowFocused,
    wcId,
    nowMs
  }) {
    const targetWin = findTargetWindow(wcId);
    const hostFocused =
      windowFocused === true ? true : windowFocused === false ? false : isAnyWindowFocused();
    const targetMinimized = Boolean(
      targetWin && typeof targetWin.isMinimized === 'function' && targetWin.isMinimized()
    );
    const shouldNotify = Boolean(!hostFocused || targetMinimized || isBackgroundSession === true);

    if (!shouldNotify) {
      return { notified: false, flashed: false, reason: 'window_focused_foreground' };
    }

    let flashed = false;
    if (
      targetWin &&
      !(typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed()) &&
      typeof targetWin.flashFrame === 'function'
    ) {
      if (!hostFocused || targetMinimized) {
        try {
          targetWin.flashFrame(true);
          flashed = true;
          if (!flashedWindows || !flashedWindows.has(targetWin)) {
            flashedWindows?.add(targetWin);
            targetWin.once?.('focus', () => {
              flashedWindows?.delete(targetWin);
              try {
                if (!(typeof targetWin.isDestroyed === 'function' && targetWin.isDestroyed())) {
                  targetWin.flashFrame(false);
                }
              } catch {}
            });
          }
        } catch {}
      }
    }

    if (
      osNotifyCooldownMs > 0 &&
      lastOsNotifyAtMs > 0 &&
      nowMs - lastOsNotifyAtMs < osNotifyCooldownMs
    ) {
      return { notified: false, flashed, reason: 'os_notify_cooldown' };
    }

    const allowInTest = Boolean(options.NotificationCtor);
    if (!allowInTest && isTestModeActive(env)) {
      return { notified: false, flashed, reason: 'test_mode_suppressed' };
    }

    const NotificationCtor = resolveElectronNotificationCtor();
    if (
      !NotificationCtor ||
      typeof NotificationCtor.isSupported !== 'function' ||
      !NotificationCtor.isSupported()
    ) {
      return { notified: false, flashed, reason: 'notification_unsupported' };
    }

    const shortTitle = NOTIFICATION_KIND_TITLES[errorKind] || NOTIFICATION_KIND_TITLES.unknown;
    const modelPart = modelOrPool ? ` · ${modelOrPool}` : '';
    const retryPart = retryAttempts > 0 ? ` · retries: ${retryAttempts}` : '';
    const body = `Session #${cascadeId.slice(0, 8)}${modelPart}${retryPart}`;

    try {
      const notif = new NotificationCtor({
        title: `Antigravity: ${shortTitle}`,
        body,
        silent: false
      });
      notif.on?.('click', () => {
        focusAndNavigateToCascade(cascadeId, wcId);
      });
      notif.show?.();
      lastOsNotifyAtMs = nowMs;
      return { notified: true, flashed, reason: 'shown' };
    } catch {
      return { notified: false, flashed, reason: 'notification_error' };
    }
  }

  async function maybeDispatchSessionErrorWebhook({
    cascadeId,
    turnAnchor,
    errorKind,
    modelOrPool,
    retryAttempts,
    nowMs
  }) {
    const loadCfg =
      typeof options.loadWebhookConfig === 'function'
        ? options.loadWebhookConfig
        : () => {
            try {
              const collector = require('./meter-collector');
              return typeof collector.loadRawWebhookNotificationConfig === 'function'
                ? collector.loadRawWebhookNotificationConfig()
                : null;
            } catch {
              return null;
            }
          };
    const sendFn =
      typeof options.sendWebhook === 'function'
        ? options.sendWebhook
        : (cfg, ev, sendOpts) => {
            const wh = require('./meter-webhook');
            return wh.sendWebhookNotification(cfg, ev, sendOpts);
          };

    let cfg = null;
    try {
      cfg = loadCfg();
    } catch {
      cfg = null;
    }
    if (!cfg || !cfg.enabled || !cfg.url || cfg.events?.sessionError === false) {
      return { sent: false, skipped: true, reason: 'webhook_disabled_or_event_off' };
    }

    const eventPayload = {
      event: 'session_error',
      errorKind,
      modelOrPool: modelOrPool || null,
      retryAttempts,
      sessionShortId: cascadeId.slice(0, 8),
      alertKey: `session_error:${cascadeId.slice(0, 8)}:${turnAnchor}:${errorKind}`,
      nowMs
    };

    try {
      const res = await sendFn(cfg, eventPayload, { dedupeWindowMs: alertDedupeMs });
      return {
        sent: Boolean(res && res.ok && !res.skipped),
        skipped: Boolean(res?.skipped),
        result: res
      };
    } catch (err) {
      return { sent: false, skipped: false, error: String(err?.message || 'webhook_send_failed') };
    }
  }

  async function reportFault(payload = {}, ctx = {}) {
    const nowMs = nowFn();
    const wcId = ctx.wcId ?? payload.wcId ?? null;
    const rateKey = ctx.rateLimitKey ?? wcId;
    if (!checkRateLimit(rateKey, nowMs)) {
      return {
        ok: false,
        rateLimited: true,
        code: 'rate_limited',
        error: 'Too many recovery requests'
      };
    }
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return { ok: false, code: 'invalid_cascade_id', error: 'Invalid cascadeId' };
    }
    const faultSignature = normalizeTurnAnchor(payload.faultSignature || payload.turnAnchor);
    const errorKind = normalizeErrorKind(payload.errorKind);
    const modelOrPool = sanitizeShortModelLabel(payload.modelOrPool);
    const retryAttempts = Math.max(
      0,
      Math.min(10, Math.floor(Number(payload.retryAttempts || 0) || 0))
    );

    const dedupeKey = `${sid}|${faultSignature}|${errorKind}`;
    const prevAt = Number(alertDedupeMap.get(dedupeKey) || 0);
    if (alertDedupeMs > 0 && prevAt > 0 && nowMs - prevAt < alertDedupeMs) {
      return { ok: true, deduped: true, cascadeId: sid, errorKind };
    }
    setBoundedEntry(alertDedupeMap, dedupeKey, nowMs, MAX_TRACKED_ENTRIES);

    const osRes =
      payload.notifyOs === false
        ? { notified: false, flashed: false, reason: 'disabled_by_caller' }
        : maybeShowOsNotificationAndFlash({
            cascadeId: sid,
            errorKind,
            modelOrPool,
            retryAttempts,
            isBackgroundSession: payload.isBackgroundSession === true,
            windowFocused:
              typeof payload.windowFocused === 'boolean' ? payload.windowFocused : undefined,
            wcId,
            nowMs
          });

    const whRes =
      payload.notifyWebhook === false
        ? { sent: false, skipped: true, reason: 'disabled_by_caller' }
        : await maybeDispatchSessionErrorWebhook({
            cascadeId: sid,
            turnAnchor: faultSignature,
            errorKind,
            modelOrPool,
            retryAttempts,
            nowMs
          });

    return {
      ok: true,
      deduped: false,
      cascadeId: sid,
      errorKind,
      osNotification: osRes,
      webhook: whRes
    };
  }

  function acquireRetryLease(payload = {}, ctx = {}) {
    const nowMs = nowFn();
    const wcId = ctx.wcId ?? payload.wcId ?? null;
    const rateKey = ctx.rateLimitKey ?? wcId;
    if (!checkRateLimit(rateKey, nowMs)) {
      return { ok: false, acquired: false, rateLimited: true, reason: 'rate_limited' };
    }
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return {
        ok: false,
        acquired: false,
        code: 'invalid_cascade_id',
        reason: 'invalid_cascade_id'
      };
    }
    if (payload.isBackgroundSession === true) {
      return {
        ok: true,
        acquired: false,
        reason: 'background_session_not_allowed'
      };
    }
    if (payload.windowFocused !== true) {
      return {
        ok: true,
        acquired: false,
        reason: 'window_not_focused'
      };
    }
    const budgetKey = resolveTurnBudgetKey(sid, payload);
    if (!budgetKey) {
      return {
        ok: true,
        acquired: false,
        reason: 'invalid_turn_user_step'
      };
    }
    const turnAnchor = normalizeTurnAnchor(payload.turnAnchor);
    const faultSignature = normalizeTurnAnchor(payload.faultSignature || payload.turnAnchor);
    const providerKey = normalizeProviderKey(payload.providerKey);
    const hostRetryCount = Math.max(
      0,
      Math.min(20, Math.floor(Number(payload.hostRetryCount || 0) || 0))
    );
    const maxFrontendRetries = hostRetryCount >= 3 ? 0 : hostRetryCount >= 2 ? 1 : 2;

    pruneExpiredLeases(nowMs);

    const existingLease = activeLeases.get(sid);
    if (existingLease && existingLease.expiresAtMs > nowMs) {
      return {
        ok: true,
        acquired: false,
        reason: 'lease_held',
        holderWcId: existingLease.wcId,
        leaseId: existingLease.leaseId,
        attempt: existingLease.attempt,
        maxFrontendRetries: existingLease.maxFrontendRetries,
        expiresAtMs: existingLease.expiresAtMs
      };
    }

    const circuit = getProviderCircuitState(providerKey, nowMs);
    if (circuit.open) {
      return {
        ok: true,
        acquired: false,
        reason: 'provider_circuit_open',
        reopenAtMs: circuit.reopenAtMs,
        consecutiveFailures: circuit.consecutiveFailures
      };
    }

    const guardCheck =
      typeof options.inspectEmptyResponseGuardState === 'function'
        ? options.inspectEmptyResponseGuardState(sid, { nowMs })
        : inspectEmptyResponseGuardStateSync(sid, {
            nowMs,
            homeDir: options.homeDir,
            fsImpl: options.fsImpl
          });
    if (guardCheck && guardCheck.recentlyRecovered === true) {
      return {
        ok: true,
        acquired: false,
        reason: 'empty_response_guard_active',
        lastRecoveredAtSec: guardCheck.lastRecoveredAtSec ?? null
      };
    }

    const used = Math.max(0, Number(turnRetryCounts.get(budgetKey) || 0));
    if (used >= maxFrontendRetries) {
      return {
        ok: true,
        acquired: false,
        reason: 'retry_budget_exhausted',
        used,
        maxFrontendRetries
      };
    }

    const nextAttempt = used + 1;
    setBoundedEntry(turnRetryCounts, budgetKey, nextAttempt, MAX_TRACKED_ENTRIES);
    leaseSeq += 1;
    const leaseId = `lease-${nowMs.toString(36)}-${leaseSeq}-${crypto.randomBytes(3).toString('hex')}`;
    const effectiveTtl =
      Number.isFinite(Number(payload.ttlMs)) && Number(payload.ttlMs) >= 1000
        ? Math.min(120000, Math.round(Number(payload.ttlMs)))
        : leaseTtlMs;
    const lease = {
      leaseId,
      cascadeId: sid,
      turnAnchor,
      faultSignature,
      budgetKey,
      wcId,
      providerKey,
      attempt: nextAttempt,
      maxFrontendRetries,
      acquiredAtMs: nowMs,
      expiresAtMs: nowMs + effectiveTtl
    };
    setBoundedEntry(activeLeases, sid, lease, MAX_TRACKED_ENTRIES);
    broadcastEvent({
      type: 'lease_acquired',
      cascadeId: sid,
      turnAnchor,
      faultSignature,
      leaseId,
      wcId,
      attempt: nextAttempt,
      maxFrontendRetries,
      expiresAtMs: lease.expiresAtMs,
      ts: nowMs
    });

    return {
      ok: true,
      acquired: true,
      leaseId,
      cascadeId: sid,
      turnAnchor,
      budgetKey,
      attempt: nextAttempt,
      maxFrontendRetries,
      remainingFrontendRetries: Math.max(0, maxFrontendRetries - nextAttempt),
      expiresAtMs: lease.expiresAtMs
    };
  }

  function renewRetryLease(payload = {}, ctx = {}) {
    const nowMs = nowFn();
    const wcId = ctx.wcId ?? payload.wcId ?? null;
    const rateKey = ctx.rateLimitKey ?? wcId;
    if (!checkRateLimit(rateKey, nowMs)) {
      return { ok: false, renewed: false, rateLimited: true, reason: 'rate_limited' };
    }
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return {
        ok: false,
        renewed: false,
        code: 'invalid_cascade_id',
        reason: 'invalid_cascade_id'
      };
    }
    pruneExpiredLeases(nowMs);
    const existing = activeLeases.get(sid) || null;
    const leaseId = String(payload.leaseId || '').trim();
    if (!existing || !leaseId || existing.leaseId !== leaseId) {
      return { ok: true, renewed: false, reason: 'lease_not_found' };
    }
    const extendMs =
      Number.isFinite(Number(payload.ttlMs)) && Number(payload.ttlMs) >= 1000
        ? Math.min(120000, Math.round(Number(payload.ttlMs)))
        : leaseTtlMs;
    existing.expiresAtMs = Math.max(existing.expiresAtMs, nowMs + extendMs);
    setBoundedEntry(activeLeases, sid, existing, MAX_TRACKED_ENTRIES);
    return {
      ok: true,
      renewed: true,
      leaseId: existing.leaseId,
      cascadeId: sid,
      expiresAtMs: existing.expiresAtMs
    };
  }

  function releaseRetryLease(payload = {}, ctx = {}) {
    const nowMs = nowFn();
    const wcId = ctx.wcId ?? payload.wcId ?? null;
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return {
        ok: false,
        released: false,
        code: 'invalid_cascade_id',
        reason: 'invalid_cascade_id'
      };
    }
    pruneExpiredLeases(nowMs);
    const existing = activeLeases.get(sid) || null;
    const leaseId = String(payload.leaseId || '').trim();
    if (existing && leaseId && existing.leaseId !== leaseId) {
      return { ok: true, released: false, reason: 'lease_id_mismatch' };
    }
    const providerKey = normalizeProviderKey(payload.providerKey || existing?.providerKey);
    const outcome = String(payload.outcome || 'released')
      .trim()
      .toLowerCase();

    if (existing) {
      activeLeases.delete(sid);
      if ((outcome === 'canceled' || outcome === 'aborted') && payload.refundBudget === true) {
        const budgetKey = existing.budgetKey || resolveTurnBudgetKey(sid, existing);
        if (budgetKey) {
          const curUsed = Math.max(0, Number(turnRetryCounts.get(budgetKey) || 0));
          if (curUsed > 0)
            setBoundedEntry(turnRetryCounts, budgetKey, curUsed - 1, MAX_TRACKED_ENTRIES);
        }
      }
    }

    let circuitState = getProviderCircuitState(providerKey, nowMs);
    if (outcome === 'succeeded') {
      providerCircuits.delete(providerKey);
      circuitState = { open: false, consecutiveFailures: 0, reopenAtMs: 0 };
    } else if (outcome === 'failed') {
      const prev = providerCircuits.get(providerKey) || { consecutiveFailures: 0, openUntilMs: 0 };
      const nextFails =
        prev.openUntilMs > 0 && prev.openUntilMs <= nowMs ? 1 : prev.consecutiveFailures + 1;
      const nextOpenUntil = nextFails >= circuitFailureThreshold ? nowMs + circuitCooldownMs : 0;
      setBoundedEntry(
        providerCircuits,
        providerKey,
        { consecutiveFailures: nextFails, openUntilMs: nextOpenUntil },
        64
      );
      circuitState = {
        open: nextOpenUntil > nowMs,
        consecutiveFailures: nextFails,
        reopenAtMs: nextOpenUntil > nowMs ? nextOpenUntil : 0
      };
    }

    broadcastEvent({
      type: 'lease_released',
      cascadeId: sid,
      leaseId: existing?.leaseId || leaseId || null,
      wcId,
      outcome,
      ts: nowMs
    });

    return {
      ok: true,
      released: Boolean(existing),
      cascadeId: sid,
      outcome,
      providerKey,
      circuitOpen: circuitState.open,
      consecutiveFailures: circuitState.consecutiveFailures,
      reopenAtMs: circuitState.reopenAtMs
    };
  }

  function cancelRetry(payload = {}, ctx = {}) {
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return { ok: false, code: 'invalid_cascade_id', reason: 'invalid_cascade_id' };
    }
    const res = releaseRetryLease(
      {
        cascadeId: sid,
        leaseId: payload.leaseId,
        outcome: 'canceled',
        refundBudget: payload.refundBudget === true
      },
      ctx
    );
    broadcastEvent({ type: 'retry_canceled', cascadeId: sid, ts: nowFn() });
    return { ...res, canceled: true };
  }

  function resetProviderCircuit(payload = {}) {
    if (payload && payload.all === true) {
      providerCircuits.clear();
      return { ok: true, resetAll: true };
    }
    const providerKey = normalizeProviderKey(payload?.providerKey);
    const existed = providerCircuits.delete(providerKey);
    return { ok: true, providerKey, reset: existed };
  }

  function checkEmptyResponseGuard(payload = {}) {
    const sid = normalizeCascadeUuid(payload.cascadeId);
    if (!sid) {
      return { ok: false, code: 'invalid_cascade_id', reason: 'invalid_cascade_id' };
    }
    const nowMs = nowFn();
    const res =
      typeof options.inspectEmptyResponseGuardState === 'function'
        ? options.inspectEmptyResponseGuardState(sid, { nowMs })
        : inspectEmptyResponseGuardStateSync(sid, {
            nowMs,
            homeDir: options.homeDir,
            fsImpl: options.fsImpl
          });
    return { ok: true, cascadeId: sid, ...res };
  }

  function getState(payload = {}) {
    const nowMs = nowFn();
    pruneExpiredLeases(nowMs);
    const sid = payload.cascadeId ? normalizeCascadeUuid(payload.cascadeId) : '';
    const providerKey = payload.providerKey ? normalizeProviderKey(payload.providerKey) : '';
    return {
      ok: true,
      activeLeaseCount: activeLeases.size,
      activeLease: sid ? activeLeases.get(sid) || null : null,
      providerCircuit: providerKey ? getProviderCircuitState(providerKey, nowMs) : null
    };
  }

  async function handleAction(payload = {}, ctx = {}) {
    const action = String(payload?.action || '')
      .trim()
      .toLowerCase();
    if (action === 'report_fault') return await reportFault(payload, ctx);
    if (action === 'acquire_lease') return acquireRetryLease(payload, ctx);
    if (action === 'renew_lease') return renewRetryLease(payload, ctx);
    if (action === 'release_lease') return releaseRetryLease(payload, ctx);
    if (action === 'cancel_retry') return cancelRetry(payload, ctx);
    if (action === 'reset_circuit') return resetProviderCircuit(payload);
    if (action === 'check_guard_state') return checkEmptyResponseGuard(payload);
    if (action === 'get_state') return getState(payload);
    if (action === 'focus_session') {
      const sid = normalizeCascadeUuid(payload.cascadeId);
      if (!sid) return { ok: false, code: 'invalid_cascade_id', error: 'Invalid cascadeId' };
      const focused = focusAndNavigateToCascade(sid, ctx.wcId);
      return { ok: focused, cascadeId: sid };
    }
    return {
      ok: false,
      code: 'unknown_action',
      error: `Unsupported recovery action: ${action || 'empty'}`
    };
  }

  return {
    reportFault,
    acquireRetryLease,
    renewRetryLease,
    releaseRetryLease,
    cancelRetry,
    resetProviderCircuit,
    checkEmptyResponseGuard,
    focusAndNavigateToCascade,
    getState,
    handleAction
  };
}

let sharedCoordinator = null;

function getSharedSessionRecoveryCoordinator(options = {}) {
  if (!sharedCoordinator) {
    sharedCoordinator = createSessionRecoveryCoordinator(options);
  }
  return sharedCoordinator;
}

function resetSharedSessionRecoveryCoordinatorForTest() {
  sharedCoordinator = null;
}

module.exports = {
  UUID_STRICT_RE,
  VALID_ERROR_KINDS,
  isValidCascadeUuid,
  normalizeCascadeUuid,
  inspectEmptyResponseGuardStateSync,
  createSessionRecoveryCoordinator,
  getSharedSessionRecoveryCoordinator,
  resetSharedSessionRecoveryCoordinatorForTest
};
