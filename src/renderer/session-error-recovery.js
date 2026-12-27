const {
  SESSION_RECOVERY_UUID_RE,
  isValidSessionRecoveryUuid,
  hashAccountIdentifier,
  findNativeRetryButtonInDoc,
  isComposerEmptyAndUnfocused,
  createSessionErrorRecoveryController
} = (function () {
  'use strict';

  const SESSION_RECOVERY_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const MAX_CONCURRENT_EXIT_PROBES = 2;
  const MAX_EXIT_PROBE_QUEUE = 16;
  const MASS_EXIT_WINDOW_MS = 1500;
  const MASS_EXIT_THRESHOLD = 4;
  const MASS_EXIT_COOLDOWN_MS = 5000;
  const ERROR_RECENCY_MAX_MS = 60000;
  const MIN_GRACE_DELAY_MS = 4500;
  const RETRY_VERIFY_TIMEOUT_MS = 12000;
  const MAX_VERIFY_RESCHEDULES = 5;
  const USER_CANCEL_TTL_MS = 30000;
  const DRAFT_FLUSH_WAIT_MS = 250;
  const LOCALHOST_ENDPOINT_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;
  const PLUGIN_OWNED_SELECTOR = '#ag-context-meter, #ag-top-alert-stack, [data-ag-ws-owned="true"]';
  const COMPOSER_CONTAINER_SELECTOR = '.surface-composer, [data-testid="agent-input-box"], [data-testid*="composer"]';
  const RETRY_EXCLUDED_ANCESTOR_SELECTOR =
    '#ag-context-meter, #ag-top-alert-stack, [data-ag-ws-owned="true"], pre, code, dialog, [role="dialog"], .surface-composer, [data-testid="agent-input-box"], [data-testid*="composer"], [data-testid*="sidebar"], nav, aside, .left-nav-item, [data-testid="user-message"], [data-testid="user-input-step"]';
  const COMPOSER_EDITOR_SELECTOR =
    'textarea, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [role="textbox"], [data-testid*="composer"] textarea, [data-testid*="composer"] [contenteditable="true"], [data-testid*="composer"] [contenteditable=""], [data-testid*="composer"] [contenteditable="plaintext-only"]';
  const COMPOSER_ATTACHMENT_SELECTOR =
    '[data-testid="input-attachment"], [data-attachment-id], [data-testid="chat-composer-attachment"], .composer-attachment';
  const VOICE_ATTRS = Object.freeze(['aria-label', 'title', 'data-testid']);
  const VOICE_LABEL_RE = /voice|dictat|mic|record|\u8BED\u97F3|\u9EA6\u514B\u98CE|\u5F55\u97F3|\u542C\u5199/i;
  const VOICE_STOP_LABEL_RE = /stop.*(?:record|dictat|listening|voice)|\u505C\u6B62.*(?:\u8BED\u97F3|\u5F55\u97F3|\u542C\u5199)/i;

  function isValidSessionRecoveryUuid(raw) {
    return typeof raw === 'string' && SESSION_RECOVERY_UUID_RE.test(raw.trim());
  }

  function hashAccountIdentifier(raw) {
    if (typeof raw !== 'string') return '';
    const norm = raw.trim().toLowerCase();
    if (!norm) return '';
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    for (let i = 0; i < norm.length; i += 1) {
      const c = norm.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    }
    return `acct_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }

  function toOptionalInt(value, fallback = -1) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return fallback;
    const n = Number(value);
    return Number.isInteger(n) ? n : fallback;
  }

  function normalizeSid(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim().toLowerCase();
    return SESSION_RECOVERY_UUID_RE.test(trimmed) ? trimmed : '';
  }

  function extractUserStepFromAnchor(anchor) {
    const raw = String(anchor || '').trim();
    if (!raw) return -1;
    const m = raw.match(/^u(-?\d+)(?::|$)/i);
    if (!m) return -1;
    const parsed = Number(m[1]);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : -1;
  }

  function isAbortOrUserCancelError(err) {
    if (!err) return false;
    const name = String(err.name || '').trim();
    if (name === 'AbortError') return true;
    const msg = typeof err === 'string' ? err : String(err.message || err.error || '');
    if (/connection[\s_-]?aborted|\bECONNABORTED\b/i.test(msg)) return false;
    return /\b(?:context|user)\s+cancel(?:l)?ed\b|request was aborted|\bAbortError\b|(?:abort(?:ed)?|stop(?:ped)?)[\s_-]+by[\s_-]+user/i.test(msg);
  }

  function isElementVisibleSafe(el, winObj) {
    if (!el || el.hidden || el.disabled) return false;
    if (el.isConnected === false) return false;
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('aria-disabled') === 'true') return false;
    }
    try {
      const style = typeof winObj?.getComputedStyle === 'function' ? winObj.getComputedStyle(el) : el.style;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        return false;
      }
      if (typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
      }
    } catch { }
    return true;
  }

  function isNodePresentAndVisible(el, winObj) {
    if (!el || el.hidden === true || el.isConnected === false) return false;
    if (el.getAttribute?.('aria-hidden') === 'true') return false;
    try {
      const style = typeof winObj?.getComputedStyle === 'function' ? winObj.getComputedStyle(el) : el.style;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) {
        return false;
      }
      if (typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
      }
    } catch { }
    return true;
  }

  function isComposerEmptyAndUnfocused(docObj) {
    if (!docObj || typeof docObj.querySelectorAll !== 'function') return true;
    const winObj = docObj.defaultView || (typeof window !== 'undefined' ? window : null);
    try {
      const activeEl = docObj.activeElement || null;
      const editors = Array.from(docObj.querySelectorAll(COMPOSER_EDITOR_SELECTOR) || []);
      for (const ed of editors) {
        if (!ed || ed.isConnected === false) continue;
        if (typeof ed.closest === 'function' && ed.closest(PLUGIN_OWNED_SELECTOR)) {
          continue;
        }
        const ceRaw = ed.hasAttribute?.('contenteditable')
          ? String(ed.getAttribute?.('contenteditable') ?? '').trim().toLowerCase()
          : 'false';
        const isEditableCe = ed.hasAttribute?.('contenteditable') && (ceRaw === '' || ceRaw === 'true' || ceRaw === 'plaintext-only');
        const isComposerLike = Boolean(
          (typeof ed.closest === 'function' && ed.closest('.surface-composer, [data-testid="agent-input-box"], [data-testid*="composer"], [data-testid="conversation-view"]'))
          || String(ed.getAttribute?.('data-testid') || '').toLowerCase().includes('composer')
          || String(ed.getAttribute?.('role') || '').toLowerCase() === 'textbox'
          || isEditableCe
        );
        if (!isComposerLike) continue;
        if (activeEl && (activeEl === ed || (typeof ed.contains === 'function' && ed.contains(activeEl)))) {
          return false;
        }
        const rawText = typeof ed.value === 'string'
          ? ed.value
          : String(ed.textContent || '');
        if (rawText.replace(/[\u200B-\u200D\uFEFF\s]+/g, '').length > 0) {
          return false;
        }
      }

      const attachments = Array.from(docObj.querySelectorAll(COMPOSER_ATTACHMENT_SELECTOR) || []);
      for (const att of attachments) {
        if (!isNodePresentAndVisible(att, winObj)) continue;
        if (typeof att.closest === 'function' && att.closest(PLUGIN_OWNED_SELECTOR)) continue;
        const isExplicitComposerAttachment = Boolean(
          att.getAttribute?.('data-testid') === 'input-attachment'
          || att.getAttribute?.('data-testid') === 'chat-composer-attachment'
          || att.classList?.contains?.('composer-attachment')
        );
        if (
          !isExplicitComposerAttachment
          && typeof att.closest === 'function'
          && att.closest('[data-testid="user-message"], [data-testid="assistant-message"], [data-testid="message-list"]')
          && !att.closest(COMPOSER_CONTAINER_SELECTOR)
        ) {
          continue;
        }
        return false;
      }

      const buttons = Array.from(docObj.querySelectorAll('button, [role="button"]') || []);
      for (const btn of buttons) {
        if (!isNodePresentAndVisible(btn, winObj)) continue;
        if (typeof btn.closest === 'function' && btn.closest(PLUGIN_OWNED_SELECTOR)) continue;
        const isVoiceBtn = VOICE_ATTRS.some((attr) => VOICE_LABEL_RE.test(String(btn.getAttribute?.(attr) || '')));
        if (!isVoiceBtn) continue;
        const voiceActive = Boolean(
          btn.getAttribute?.('aria-pressed') === 'true'
          || /^(recording|active|listening)$/i.test(String(btn.getAttribute?.('data-state') || '').trim())
          || VOICE_ATTRS.some((attr) => VOICE_STOP_LABEL_RE.test(String(btn.getAttribute?.(attr) || '')))
        );
        if (voiceActive) return false;
      }
    } catch {
      return false;
    }
    return true;
  }

  function findNativeRetryButtonInDoc(docObj, winObj, scopeRootOverride = null) {
    if (scopeRootOverride !== null && scopeRootOverride !== undefined) {
      if (typeof scopeRootOverride.querySelectorAll !== 'function' || scopeRootOverride.isConnected === false) {
        return null;
      }
    } else if (!docObj || typeof docObj.querySelectorAll !== 'function') {
      return null;
    }
    try {
      let scopeRoot = scopeRootOverride || null;
      if (!scopeRoot) {
        const convViews = Array.from(docObj.querySelectorAll?.('[data-testid="conversation-view"]') || [])
          .filter((v) => v && v.isConnected !== false && isElementVisibleSafe(v, winObj));
        if (convViews.length > 1) {
          const focusedViews = convViews.filter(
            (v) => v.getAttribute?.('data-focused') === 'true' || v.getAttribute?.('aria-current') === 'true'
          );
          if (focusedViews.length === 1) {
            scopeRoot = focusedViews[0];
          } else {
            return null;
          }
        } else if (convViews.length === 1) {
          scopeRoot = convViews[0];
        } else {
          const singleView = docObj.querySelector?.('[data-testid="conversation-view"]');
          if (!singleView || singleView.isConnected === false || !isElementVisibleSafe(singleView, winObj)) {
            return null;
          }
          scopeRoot = singleView;
        }
      }
      if (!scopeRoot || typeof scopeRoot.querySelectorAll !== 'function') return null;
      const isExcludedAncestor = (el) => Boolean(
        typeof el?.closest === 'function'
        && el.closest(RETRY_EXCLUDED_ANCESTOR_SELECTOR)
      );
      const explicitSels = [
        'button[data-testid*="retry" i]',
        'button[data-testid*="regenerate" i]',
        'button[aria-label*="retry" i]',
        'button[aria-label*="try again" i]',
        'button[aria-label*="regenerate" i]',
        'button[aria-label*="\u91cd\u8bd5"]',
        'button[aria-label*="\u91cd\u8a66"]',
        'button[aria-label*="\u518d\u8a66\u884c"]'
      ];
      for (const sel of explicitSels) {
        try {
          const nodes = Array.from(scopeRoot.querySelectorAll(sel) || []);
          for (let i = nodes.length - 1; i >= 0; i -= 1) {
            const btn = nodes[i];
            if (!btn || String(btn.tagName || '').toUpperCase() !== 'BUTTON') continue;
            if (isExcludedAncestor(btn)) continue;
            if (isElementVisibleSafe(btn, winObj)) return btn;
          }
        } catch { }
      }
      const localizedExactRe = /^(?:retry|try again|regenerate|resend|retry now|\u91cd\u8bd5|\u7acb\u5373\u91cd\u8bd5|\u91cd\u65b0\u751f\u6210|\u518d\u8bd5\u4e00\u6b21|\u91cd\u8a66|\u7acb\u5373\u91cd\u8a66|\u518d\u8a66\u4e00\u6b21|\u518d\u8a66\u884c|\u30ea\u30c8\u30e9\u30a4|\ub2e4\uc2dc\s*\uc2dc\ub3c4|reintentar|r\u00e9essayer|erneut\s+versuchen|\u043f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u044c|tentar\s+novamente|riprova)$/i;
      const allButtons = Array.from(scopeRoot.querySelectorAll('button') || []);
      for (let i = allButtons.length - 1; i >= 0; i -= 1) {
        const btn = allButtons[i];
        if (!btn || String(btn.tagName || '').toUpperCase() !== 'BUTTON') continue;
        if (isExcludedAncestor(btn)) continue;
        if (!isElementVisibleSafe(btn, winObj)) continue;
        const txt = String(btn.textContent || '').trim();
        const aria = String(btn.getAttribute?.('aria-label') || '').trim();
        if (
          (txt && localizedExactRe.test(txt))
          || (aria && localizedExactRe.test(aria))
        ) {
          return btn;
        }
      }
    } catch { }
    return null;
  }

  function createSessionErrorRecoveryController(deps = {}) {
    const win = deps.window || (typeof window !== 'undefined' ? window : null);
    const doc = deps.document || (typeof document !== 'undefined' ? document : null);
    const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now();
    const setTimer = typeof deps.setTimeout === 'function' ? deps.setTimeout : setTimeout;
    const clearTimer = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : clearTimeout;
    const setIntervalFn = typeof deps.setInterval === 'function' ? deps.setInterval : setInterval;
    const clearIntervalFn = typeof deps.clearInterval === 'function' ? deps.clearInterval : clearInterval;
    const tr = typeof deps.t === 'function'
      ? deps.t
      : (key, fallbackOrParams, maybeFallback) => {
        const fb = typeof fallbackOrParams === 'string' ? fallbackOrParams : (typeof maybeFallback === 'string' ? maybeFallback : key);
        if (fallbackOrParams && typeof fallbackOrParams === 'object') {
          return fb.replace(/\{(\w+)\}/g, (_m, k) => (fallbackOrParams[k] != null ? String(fallbackOrParams[k]) : ''));
        }
        return fb;
      };

    const evalFault = typeof deps.evaluateTerminalTurnFault === 'function'
      ? deps.evaluateTerminalTurnFault
      : (typeof evaluateTerminalTurnFault === 'function' ? evaluateTerminalTurnFault : null);
    const evalEligibility = typeof deps.evaluateRetryEligibility === 'function'
      ? deps.evaluateRetryEligibility
      : (typeof evaluateRetryEligibility === 'function' ? evaluateRetryEligibility : null);
    const classifyErr = typeof deps.classifyRequestError === 'function'
      ? deps.classifyRequestError
      : (typeof classifyRequestError === 'function' ? classifyRequestError : null);
    const extractErrText = typeof deps.extractStepErrorText === 'function'
      ? deps.extractStepErrorText
      : (typeof extractStepErrorText === 'function' ? extractStepErrorText : ((v) => (typeof v === 'string' ? v : String(v?.text || v?.message || ''))));
    const showBanner = typeof deps.showSessionErrorAlertBanner === 'function'
      ? deps.showSessionErrorAlertBanner
      : (typeof showSessionErrorAlertBanner === 'function' ? showSessionErrorAlertBanner : null);
    const dismissBanner = typeof deps.dismissSessionErrorAlertBanner === 'function'
      ? deps.dismissSessionErrorAlertBanner
      : (typeof dismissSessionErrorAlertBanner === 'function' ? dismissSessionErrorAlertBanner : null);
    const readStackState = typeof deps.getTopAlertStackState === 'function'
      ? deps.getTopAlertStackState
      : (typeof getTopAlertStackState === 'function' ? getTopAlertStackState : null);

    let disposed = false;
    let plannedRestartUntilMs = 0;
    let massExitSuppressUntilMs = 0;
    let activeExitProbes = 0;
    let activeBannerCascadeId = '';
    let hasObservedHostBaseline = false;
    let lastObservedProviderKey = '';
    const windowInstanceId = `win-${nowFn().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const prevRunningSet = new Set();
    const knownHostSessionIds = new Set();
    const prevScanRunningBySid = new Map();
    const scanEpochBySid = new Map();
    const userCancelBySid = new Map();
    const ownRetryDispatchTokenBySid = new Map();
    const delegatedBannerBySid = new Map();
    const exitProbeQueue = [];

    function bumpScanEpoch(sid) {
      const next = (scanEpochBySid.get(sid) || 0) + 1;
      scanEpochBySid.set(sid, next);
      while (scanEpochBySid.size > 64) {
        const oldest = scanEpochBySid.keys().next().value;
        if (oldest === undefined) break;
        scanEpochBySid.delete(oldest);
      }
      return next;
    }

    const exitProbePendingSet = new Set();
    const recentExitTimestamps = [];
    const retryStateBySid = new Map();
    const handledFaultAnchors = new Map();
    const consecutiveTimeoutRetriesBySid = new Map();
    const activeTimers = new Set();
    const activeIntervals = new Set();

    function trackTimeout(fn, ms) {
      const id = setTimer(() => {
        activeTimers.delete(id);
        if (!disposed) return fn();
      }, ms);
      activeTimers.add(id);
      return id;
    }

    function untrackTimeout(id) {
      if (id == null) return;
      activeTimers.delete(id);
      try { clearTimer(id); } catch { }
    }

    function trackInterval(fn, ms) {
      const id = setIntervalFn(() => {
        if (!disposed) fn();
      }, ms);
      activeIntervals.add(id);
      return id;
    }

    function untrackInterval(id) {
      if (id == null) return;
      activeIntervals.delete(id);
      try { clearIntervalFn(id); } catch { }
    }

    function isSuppressed() {
      if (disposed) return true;
      if (typeof deps.isSuppressed === 'function' && deps.isSuppressed()) return true;
      return false;
    }

    function isPlannedLsRestartActive(nowMs = nowFn()) {
      if (plannedRestartUntilMs > nowMs) return true;
      const globalUntil = Number(win?.__AG_PLANNED_LS_SYNC_UNTIL__ || 0);
      return Number.isFinite(globalUntil) && globalUntil > nowMs;
    }

    function isLsWatchdogActive() {
      if (typeof deps.isLsWatchdogActive === 'function') {
        try { return Boolean(deps.isLsWatchdogActive()); } catch { }
      }
      if (readStackState && doc) {
        try { return Boolean(readStackState(doc)?.lsAlertActive); } catch { }
      }
      return false;
    }

    function isLocalCustomModelActive(sid) {
      if (typeof deps.isLocalCustomModel === 'function') {
        try { return Boolean(deps.isLocalCustomModel(sid)); } catch { }
      }
      const endpoint = typeof deps.getActiveModelEndpoint === 'function'
        ? String(deps.getActiveModelEndpoint(sid) || '')
        : '';
      return Boolean(endpoint && LOCALHOST_ENDPOINT_RE.test(endpoint));
    }

    function isOnlineNow() {
      if (typeof deps.isOnline === 'function') {
        try { return Boolean(deps.isOnline()); } catch { }
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
      return true;
    }

    function isAutoRetryEnabled() {
      if (typeof deps.isAutoRetryEnabled === 'function') {
        try { return Boolean(deps.isAutoRetryEnabled()); } catch { }
      }
      return false;
    }

    function isWindowFocused() {
      if (typeof deps.isWindowFocused === 'function') {
        try { return Boolean(deps.isWindowFocused()); } catch { }
      }
      try {
        if (doc && (doc.hidden === true || doc.visibilityState === 'hidden')) return false;
        if (doc && typeof doc.hasFocus === 'function' && doc.hasFocus() === false) return false;
      } catch { }
      return true;
    }

    function isUserCancelActive(sid, observedLastUserStepIndex = -1, nowMs = nowFn()) {
      const norm = normalizeSid(sid);
      if (!norm) return false;
      const rec = userCancelBySid.get(norm);
      if (!rec) return false;
      const ageMs = nowMs - Number(rec.canceledAtMs || 0);
      if (ageMs < -5000 || ageMs > USER_CANCEL_TTL_MS) {
        userCancelBySid.delete(norm);
        return false;
      }
      const obsIdx = toOptionalInt(observedLastUserStepIndex, -1);
      if (rec.lastUserStepIndex >= 0 && obsIdx >= 0 && obsIdx > rec.lastUserStepIndex) {
        userCancelBySid.delete(norm);
        return false;
      }
      return true;
    }

    function isSessionCanceledNow(sid, observedLastUserStepIndex = -1, nowMs = nowFn()) {
      if (isUserCancelActive(sid, observedLastUserStepIndex, nowMs)) return true;
      if (typeof deps.isSessionCanceled === 'function') {
        try { return Boolean(deps.isSessionCanceled(sid)); } catch { }
      }
      return false;
    }

    function noteUserCancel(cascadeId, opts = {}) {
      const norm = normalizeSid(cascadeId || deps.getCurrentRoute?.() || '');
      if (!norm) return false;
      let lastUserStepIndex = toOptionalInt(opts?.lastUserStepIndex, -1);
      if (lastUserStepIndex < 0 && typeof deps.getCurrentTurnAnchor === 'function') {
        try {
          lastUserStepIndex = extractUserStepFromAnchor(deps.getCurrentTurnAnchor(norm));
        } catch { }
      }
      userCancelBySid.set(norm, {
        canceledAtMs: nowFn(),
        lastUserStepIndex
      });
      while (userCancelBySid.size > 64) {
        const oldest = userCancelBySid.keys().next().value;
        if (oldest === undefined) break;
        userCancelBySid.delete(oldest);
      }
      delegatedBannerBySid.delete(norm);
      clearRetryStateForSession(norm, { action: 'cancel_retry', outcome: 'canceled', refundBudget: true });
      if (activeBannerCascadeId === norm && dismissBanner && doc) {
        activeBannerCascadeId = '';
        dismissBanner({ document: doc, invokeCallback: false });
      }
      return true;
    }

    function notifyUiUpdate() {
      if (typeof deps.onStatusUpdated === 'function') {
        try { deps.onStatusUpdated(); } catch { }
      }
    }

    async function callRecoveryBridge(payload) {
      const enriched = payload && typeof payload === 'object' && !payload.windowId
        ? { ...payload, windowId: windowInstanceId }
        : payload;
      if (typeof deps.invokeRecoveryAction === 'function') {
        return await deps.invokeRecoveryAction(enriched);
      }
      if (win?.contextMeterAPI && typeof win.contextMeterAPI.sessionRecoveryAction === 'function') {
        return await win.contextMeterAPI.sessionRecoveryAction(enriched);
      }
      return null;
    }

    async function fetchTurnStateTail(sid) {
      if (typeof deps.getTurnState === 'function') {
        return await deps.getTurnState(sid, { force: true, includeTailError: true });
      }
      if (win?.contextMeterAPI && typeof win.contextMeterAPI.getTurnState === 'function') {
        const res = await win.contextMeterAPI.getTurnState(sid, { force: true, includeTailError: true });
        return res && res.ok !== false ? (res.data || res) : null;
      }
      return null;
    }

    function resolveBudgetAndFaultAnchors(fault, turnData, explicitAnchor = '') {
      const rawExplicit = String(explicitAnchor || '').trim();
      const faultErrIdx = toOptionalInt(fault?.errorStepIndex, -1);
      const totalSteps = Math.max(0, toOptionalInt(turnData?.numTotalSteps, 0));
      const tfLastUser = toOptionalInt(turnData?.tailFault?.lastUserStepIndex, -1);
      const explicitUser = extractUserStepFromAnchor(rawExplicit);

      if (rawExplicit.startsWith('send:')) {
        return {
          budgetAnchor: rawExplicit,
          faultSignature: rawExplicit,
          lastUserStepIndex: -1,
          isSendInit: true
        };
      }

      const lastUserStepIndex = tfLastUser >= 0 ? tfLastUser : explicitUser;
      const budgetAnchor = lastUserStepIndex >= 0 ? `u${lastUserStepIndex}` : '';
      const faultSignature = rawExplicit && rawExplicit.includes(':s')
        ? rawExplicit
        : `u${lastUserStepIndex}:s${totalSteps}:e${faultErrIdx}`;

      return {
        budgetAnchor,
        faultSignature,
        lastUserStepIndex,
        isSendInit: false
      };
    }

    function getErrorKindLabel(errorKind) {
      const k = String(errorKind || 'unknown');
      const key = `sessionRecovery.kind.${k}`;
      const fallbacks = {
        network_error: 'Network error',
        service_unavailable: 'Service unavailable',
        rate_limited: 'Rate limited',
        quota_exhausted: 'Quota exhausted',
        context_overflow: 'Context limit exceeded',
        auth_error: 'Authentication error',
        safety_blocked: 'Safety blocked',
        invalid_request: 'Invalid request',
        unknown: 'Request failed'
      };
      return tr(key, fallbacks[k] || fallbacks.unknown);
    }

    function clearRetryStateForSession(sid, releaseOpts = null) {
      const norm = normalizeSid(sid);
      if (!norm) return;
      const st = retryStateBySid.get(norm);
      if (!st) return;
      if (st.countdownIntervalId != null) untrackInterval(st.countdownIntervalId);
      if (st.executeTimerId != null) untrackTimeout(st.executeTimerId);
      if (st.verifyTimerId != null) untrackTimeout(st.verifyTimerId);
      retryStateBySid.delete(norm);
      if (releaseOpts && st.leaseId) {
        void callRecoveryBridge({
          action: releaseOpts.action || 'release_lease',
          cascadeId: norm,
          leaseId: st.leaseId,
          providerKey: st.providerKey,
          outcome: releaseOpts.outcome || 'canceled',
          refundBudget: releaseOpts.refundBudget === true
        }).catch(() => { });
      }
      notifyUiUpdate();
    }

    function cancelAllPendingRetries(reason = 'canceled') {
      for (const sid of Array.from(retryStateBySid.keys())) {
        clearRetryStateForSession(sid, {
          action: 'cancel_retry',
          outcome: reason,
          refundBudget: true
        });
      }
      delegatedBannerBySid.clear();
      if (activeBannerCascadeId && dismissBanner && doc) {
        activeBannerCascadeId = '';
        dismissBanner({ document: doc, invokeCallback: false });
      }
    }

    function showAlertForFault(sid, fault, options = {}) {
      if (isSuppressed() || !showBanner || !doc) return;
      const currentRoute = normalizeSid(deps.getCurrentRoute?.() || '');
      const isBackground = Boolean(sid && currentRoute !== sid);
      const errorKind = String(fault?.classification?.kind || 'unknown');
      const kindLabel = getErrorKindLabel(errorKind);
      const retryCountdownSec = Math.max(0, Math.ceil(Number(options.retryCountdownSec || 0)));
      const retryAttempt = Math.max(0, Number(options.retryAttempt || 0));
      const maxRetries = Math.max(0, Number(options.maxRetries || 0));
      const isDelegatedLease = options.denyReason === 'lease_held';
      const shortId = sid.slice(0, 8);

      const title = (retryCountdownSec > 0 || isDelegatedLease)
        ? tr('sessionRecovery.banner.retryingTitle', { kind: kindLabel, attempt: Math.max(1, retryAttempt), max: Math.max(1, maxRetries) }, `${kindLabel} - Retrying (${Math.max(1, retryAttempt)}/${Math.max(1, maxRetries)})`)
        : (isBackground
          ? tr('sessionRecovery.banner.bgTitle', { kind: kindLabel, id: shortId }, `Background chat #${shortId}: ${kindLabel}`)
          : tr('sessionRecovery.banner.title', { kind: kindLabel }, `Request interrupted: ${kindLabel}`));

      const detail = retryCountdownSec > 0
        ? tr('sessionRecovery.banner.retryingDesc', { sec: retryCountdownSec }, `Auto-retrying safely in ${retryCountdownSec}s. Click Retry Now or Cancel anytime.`)
        : ((options.denyReason === 'mutating_or_unknown_tool_executed' || options.denyReason === 'turn_tools_unverified')
          ? tr('sessionRecovery.banner.mutatingSkipDesc', 'Auto-retry was skipped because this turn executed write/command tools. Review state and retry manually.')
          : (options.denyReason === 'retry_budget_exhausted'
            ? tr('sessionRecovery.banner.budgetExhaustedDesc', 'Automatic retry limit reached for this turn. Click Retry Now or check connection.')
            : tr('sessionRecovery.banner.manualDesc', { kind: kindLabel }, `Request stopped (${kindLabel}). Click Retry Now or inspect the chat.`)));

      activeBannerCascadeId = sid;
      showBanner({
        cascadeId: sid,
        errorKind,
        title,
        detail,
        retryCountdownSec,
        retryAttempt,
        maxRetries,
        isBackground,
        canRetry: options.canRetry !== false && !isBackground && !isDelegatedLease,
        cleared: false
      }, {
        document: doc,
        copy: {
          btnRetryNow: tr('sessionRecovery.btn.retryNow', 'Retry Now'),
          btnCancelRetry: tr('sessionRecovery.btn.cancelRetry', 'Cancel'),
          btnFocusSession: tr('sessionRecovery.btn.openChat', 'Open Chat'),
          btnDismiss: tr('lsWatchdog.btnDismiss', 'Dismiss')
        },
        onRetryNow: isDelegatedLease
          ? null
          : () => {
            void triggerManualOrImmediateRetry(sid, fault);
          },
        onCancelRetry: isDelegatedLease
          ? null
          : () => {
            clearRetryStateForSession(sid, { action: 'cancel_retry', outcome: 'canceled', refundBudget: true });
            showAlertForFault(sid, fault, { canRetry: true, retryCountdownSec: 0 });
          },
        onFocusSession: () => {
          if (isValidSessionRecoveryUuid(sid) && typeof deps.navigateToConversation === 'function') {
            deps.navigateToConversation(sid);
          }
          if (dismissBanner && doc) {
            activeBannerCascadeId = '';
            dismissBanner({ document: doc, invokeCallback: false });
          }
        },
        onDismiss: () => {
          delegatedBannerBySid.delete(sid);
          if (activeBannerCascadeId === sid) activeBannerCascadeId = '';
        }
      });
    }

    async function reportFaultToCoordinator(sid, fault, faultSignature, extra = {}) {
      const currentRoute = normalizeSid(deps.getCurrentRoute?.() || '');
      const isBackground = Boolean(sid && currentRoute !== sid);
      const errorKind = String(fault?.classification?.kind || 'unknown');
      const modelOrPool = String(fault?.classification?.modelOrPool || deps.getCurrentModel?.(sid) || '');
      const retryAttempts = Math.max(0, Number(extra.retryAttempts || 0));
      return await callRecoveryBridge({
        action: 'report_fault',
        cascadeId: sid,
        turnAnchor: faultSignature,
        faultSignature,
        errorKind,
        modelOrPool,
        retryAttempts,
        isBackgroundSession: isBackground,
        windowFocused: isWindowFocused()
      });
    }

    function anchorsMatchForGate(curAnchor, scheduledAnchor) {
      const cur = String(curAnchor || '').trim();
      const sched = String(scheduledAnchor || '').trim();
      if (!cur || !sched) return true;
      if (cur === sched) return true;
      const curBase = cur.match(/^(u-?\d+:s\d+)(?::|$)/);
      const schedBase = sched.match(/^(u-?\d+:s\d+)(?::|$)/);
      if (curBase && schedBase && (!cur.includes(':e') || !sched.includes(':e'))) {
        return curBase[1] === schedBase[1];
      }
      return false;
    }

    function checkAtomicPreClickGate(sid, scheduledTurnAnchor) {
      const currentRoute = normalizeSid(deps.getCurrentRoute?.() || '');
      if (currentRoute !== sid) {
        return { ok: false, reason: 'route_changed' };
      }
      if (!isWindowFocused()) {
        return { ok: false, reason: 'window_not_focused' };
      }
      const domScope = typeof deps.getDomScope === 'function' ? deps.getDomScope(sid) : { aligned: true };
      if (!domScope || domScope.aligned !== true) {
        return { ok: false, reason: 'dom_scope_unaligned' };
      }
      if (isLsWatchdogActive()) {
        return { ok: false, reason: 'ls_watchdog_active' };
      }
      if (isPlannedLsRestartActive()) {
        return { ok: false, reason: 'planned_ls_restart' };
      }
      const scheduledUserIdx = extractUserStepFromAnchor(scheduledTurnAnchor);
      if (isSessionCanceledNow(sid, scheduledUserIdx)) {
        return { ok: false, reason: 'user_canceled' };
      }
      if (typeof deps.getCurrentTurnAnchor === 'function' && scheduledTurnAnchor) {
        const curAnchor = String(deps.getCurrentTurnAnchor(sid) || '');
        if (curAnchor && !anchorsMatchForGate(curAnchor, scheduledTurnAnchor)) {
          return { ok: false, reason: 'turn_anchor_changed' };
        }
      }
      if (!isComposerEmptyAndUnfocused(doc)) {
        return { ok: false, reason: 'composer_active_or_nonempty' };
      }
      const scopeEl = domScope?.stageEl || null;
      const btn = typeof deps.findRetryButton === 'function'
        ? deps.findRetryButton(doc, win, scopeEl)
        : findNativeRetryButtonInDoc(doc, win, scopeEl);
      if (!btn || !isElementVisibleSafe(btn, win)) {
        return { ok: false, reason: 'retry_button_unavailable' };
      }
      return { ok: true, button: btn };
    }

    async function flushComposerDraftsBeforeRetry(reason) {
      if (!win || typeof win.dispatchEvent !== 'function') return;
      const waiters = [];
      try {
        const CustomEvtCtor = typeof win.CustomEvent === 'function'
          ? win.CustomEvent
          : (typeof CustomEvent === 'function' ? CustomEvent : null);
        const ev = CustomEvtCtor
          ? new CustomEvtCtor('ag:composer-drafts-flush', { detail: { waiters, reason } })
          : { type: 'ag:composer-drafts-flush', detail: { waiters, reason } };
        win.dispatchEvent(ev);
      } catch { }
      if (waiters.length > 0) {
        let timerId = null;
        try {
          await Promise.race([
            Promise.allSettled(waiters),
            new Promise((resolve) => {
              timerId = setTimer(resolve, DRAFT_FLUSH_WAIT_MS);
            })
          ]);
        } catch { } finally {
          if (timerId != null) {
            try { clearTimer(timerId); } catch { }
          }
        }
      }
    }

    function clickRetryButtonWithOwnDispatchToken(sid, btn) {
      const token = { active: true };
      ownRetryDispatchTokenBySid.set(sid, token);
      try {
        btn.click();
      } finally {
        Promise.resolve().then(() => {
          if (ownRetryDispatchTokenBySid.get(sid) === token) {
            ownRetryDispatchTokenBySid.delete(sid);
          }
        });
      }
    }

    async function executeRetryPrimitive(sid, scheduledTurnAnchor, { isManual = false } = {}) {
      if (isManual) {
        if (typeof deps.getCurrentRoute === 'function') {
          const currentRoute = normalizeSid(deps.getCurrentRoute() || '');
          if (currentRoute && currentRoute !== sid) {
            return { ok: false, reason: 'route_changed' };
          }
        }
        const domScope = typeof deps.getDomScope === 'function' ? deps.getDomScope(sid) : { aligned: true };
        if (!domScope || domScope.aligned !== true) {
          return { ok: false, reason: 'dom_scope_unaligned' };
        }
        const scopeEl = domScope?.stageEl || null;
        const btn = typeof deps.findRetryButton === 'function'
          ? deps.findRetryButton(doc, win, scopeEl)
          : findNativeRetryButtonInDoc(doc, win, scopeEl);
        if (!btn || !isElementVisibleSafe(btn, win)) {
          return { ok: false, reason: 'retry_button_unavailable' };
        }
        await flushComposerDraftsBeforeRetry('session_recovery_manual_retry');
        try {
          clickRetryButtonWithOwnDispatchToken(sid, btn);
          return { ok: true, method: 'dom_click_manual' };
        } catch (err) {
          return { ok: false, reason: 'dom_click_error', error: err };
        }
      }

      const gate = checkAtomicPreClickGate(sid, scheduledTurnAnchor);
      if (!gate.ok) {
        return { ok: false, reason: gate.reason };
      }
      await flushComposerDraftsBeforeRetry('session_recovery_auto_retry');
      const postFlushGate = checkAtomicPreClickGate(sid, scheduledTurnAnchor);
      if (!postFlushGate.ok) {
        return { ok: false, reason: postFlushGate.reason };
      }
      try {
        clickRetryButtonWithOwnDispatchToken(sid, postFlushGate.button);
        return { ok: true, method: 'dom_click_auto' };
      } catch (err) {
        return { ok: false, reason: 'dom_click_error', error: err };
      }
    }

    async function triggerManualOrImmediateRetry(sid, fault) {
      const norm = normalizeSid(sid);
      if (!norm) return { ok: false, reason: 'invalid_cascade_id' };
      const pending = retryStateBySid.get(norm);
      if (pending) {
        if (pending.countdownIntervalId != null) untrackInterval(pending.countdownIntervalId);
        if (pending.executeTimerId != null) untrackTimeout(pending.executeTimerId);
        pending.countdownIntervalId = null;
        pending.executeTimerId = null;
        pending.retryCountdownSec = 0;
        pending.executing = true;
        pending.executingStartedAtMs = nowFn();
        notifyUiUpdate();
      }
      const res = await executeRetryPrimitive(norm, pending?.gateAnchor ?? pending?.faultSignature ?? '', { isManual: true });
      if (res.ok) {
        if (activeBannerCascadeId === norm && dismissBanner && doc) {
          activeBannerCascadeId = '';
          dismissBanner({ document: doc, invokeCallback: false });
        }
        if (pending) {
          scheduleRetryVerification(norm, pending, fault);
        }
      } else {
        if (pending) {
          clearRetryStateForSession(norm, { outcome: 'aborted', refundBudget: true });
        }
        showAlertForFault(norm, fault, { canRetry: true, retryCountdownSec: 0 });
      }
      return res;
    }

    function scheduleRetryVerification(sid, st, fault) {
      if (st.verifyTimerId != null) untrackTimeout(st.verifyTimerId);
      const timeoutMs = Number(deps.retryVerifyTimeoutMs) > 0 ? Number(deps.retryVerifyTimeoutMs) : RETRY_VERIFY_TIMEOUT_MS;
      st.verifyTimerId = trackTimeout(async () => {
        const cur = retryStateBySid.get(sid);
        if (!cur || cur.leaseId !== st.leaseId) return;
        let recovered = false;
        let stillFailed = false;
        try {
          const turnData = await fetchTurnStateTail(sid);
          const cascadeSt = String(turnData?.cascadeStatus || '').toUpperCase();
          if (cascadeSt.includes('RUNNING') || cascadeSt.includes('STREAMING')) {
            cur.sawRunning = true;
            if (cur.verifyReschedules < MAX_VERIFY_RESCHEDULES) {
              cur.verifyReschedules += 1;
              void callRecoveryBridge({
                action: 'renew_lease',
                cascadeId: sid,
                leaseId: cur.leaseId
              }).catch(() => { });
              scheduleRetryVerification(sid, cur, fault);
              return;
            }
            stillFailed = true;
          } else if (turnData) {
            const hasTailErr = Boolean(turnData.tailFault?.errorStep || turnData.tailFault?.latestGmError);
            const stepsAdvanced = Number(turnData.numTotalSteps || 0) > Number(cur.baselineSteps || 0);
            if (!hasTailErr && (cur.sawRunning === true || stepsAdvanced)) {
              recovered = true;
            } else {
              stillFailed = true;
            }
          } else {
            stillFailed = true;
          }
        } catch {
          stillFailed = true;
        }
        if (recovered) {
          consecutiveTimeoutRetriesBySid.delete(sid);
          clearRetryStateForSession(sid, { outcome: 'succeeded' });
          return;
        }
        const errKind = String(fault?.classification?.kind || 'unknown');
        const isTimeoutLike = errKind === 'network_error' || errKind === 'service_unavailable' || !stillFailed;
        const nextConsec = isTimeoutLike ? ((consecutiveTimeoutRetriesBySid.get(sid) || 0) + 1) : 0;
        consecutiveTimeoutRetriesBySid.set(sid, nextConsec);
        clearRetryStateForSession(sid, { outcome: 'failed' });

        if (nextConsec >= 2 && typeof deps.checkLsHealth === 'function') {
          try {
            await deps.checkLsHealth({
              cascadeId: sid,
              stalledMs: timeoutMs * nextConsec,
              expectedRunning: true,
              reason: 'consecutive_retry_timeout'
            });
          } catch { }
        }
        showAlertForFault(sid, fault, { canRetry: true, retryCountdownSec: 0 });
        void reportFaultToCoordinator(sid, fault, st.faultSignature || st.turnAnchor, { retryAttempts: st.attempt });
      }, timeoutMs);
    }

    async function handleLiveSessionFault(sid, fault, ctx = {}) {
      const norm = normalizeSid(sid);
      if (!norm || !fault || !fault.hasFault || isSuppressed()) return { handled: false, reason: 'no_fault' };
      if (isPlannedLsRestartActive()) return { handled: false, reason: 'planned_ls_restart' };
      if (!fault.isRecent) return { handled: false, reason: 'stale_fault' };

      const turnData = ctx.turnData || null;
      const anchors = resolveBudgetAndFaultAnchors(fault, turnData, ctx.turnAnchor || '');
      const nowMs = nowFn();
      if (isSessionCanceledNow(norm, anchors.lastUserStepIndex, nowMs)) {
        return { handled: false, reason: 'user_canceled' };
      }

      const dedupeKey = `${norm}|${anchors.faultSignature}|${fault.classification?.kind || 'unknown'}`;
      const prevHandledAt = Number(handledFaultAnchors.get(dedupeKey) || 0);
      if (ctx.bypassLocalDedupe !== true && prevHandledAt > 0 && (nowMs - prevHandledAt) < 15000) {
        return { handled: false, reason: 'deduped_local' };
      }
      handledFaultAnchors.set(dedupeKey, nowMs);
      while (handledFaultAnchors.size > 128) {
        const oldest = handledFaultAnchors.keys().next().value;
        if (oldest === undefined) break;
        handledFaultAnchors.delete(oldest);
      }

      const currentRoute = normalizeSid(deps.getCurrentRoute?.() || '');
      const isBackground = Boolean(norm && currentRoute !== norm);
      const focusedNow = isWindowFocused();
      const rawProviderKey = String(deps.getProviderKey?.(norm) || '').trim();
      const providerKey = (rawProviderKey && rawProviderKey !== ':')
        ? rawProviderKey
        : String(fault.classification?.modelOrPool || 'default');
      const toolsSinceLastUser = Array.isArray(ctx.toolsSinceLastUser)
        ? ctx.toolsSinceLastUser
        : (Array.isArray(turnData?.tailFault?.toolsSinceLastUser) ? turnData.tailFault.toolsSinceLastUser : []);
      const toolsTruncated = Boolean(ctx.toolsTruncated ?? turnData?.tailFault?.toolsTruncated);
      const hasRecoveryGuardTag = Boolean(ctx.hasRecoveryGuardTag || turnData?.tailFault?.hasRecoveryGuardTag);

      const eligibility = evalEligibility
        ? evalEligibility({
          autoRetryEnabled: isAutoRetryEnabled(),
          lsWatchdogActive: isLsWatchdogActive(),
          isPlannedLsRestart: isPlannedLsRestartActive(nowMs),
          isOffline: !isOnlineNow(),
          isLocalCustomModel: isLocalCustomModelActive(norm),
          classification: fault.classification,
          hostRetryCount: fault.hostRetryCount || 0,
          frontendRetriesUsed: 0,
          toolsSinceLastUser,
          toolsTruncated,
          hasRecoveryGuardTag,
          minGraceMs: MIN_GRACE_DELAY_MS
        })
        : { eligible: false, reason: 'missing_eligibility_fn' };

      if (!eligibility.eligible || isBackground || !focusedNow || !anchors.budgetAnchor) {
        const denyReason = !eligibility.eligible
          ? eligibility.reason
          : (isBackground
            ? 'background_session_alert_only'
            : (!focusedNow ? 'window_not_focused' : 'invalid_turn_user_step'));
        showAlertForFault(norm, fault, {
          canRetry: !isBackground,
          retryCountdownSec: 0,
          denyReason
        });
        await reportFaultToCoordinator(norm, fault, anchors.faultSignature, { retryAttempts: 0 });
        return { handled: true, mode: 'alert_only', reason: denyReason };
      }

      const leaseRes = await callRecoveryBridge({
        action: 'acquire_lease',
        cascadeId: norm,
        turnAnchor: anchors.budgetAnchor,
        faultSignature: anchors.faultSignature,
        ...(anchors.lastUserStepIndex >= 0 ? { lastUserStepIndex: anchors.lastUserStepIndex } : {}),
        providerKey,
        hostRetryCount: fault.hostRetryCount || 0,
        windowFocused: true,
        isBackgroundSession: false
      });

      if (!leaseRes || leaseRes.acquired !== true) {
        const denyReason = leaseRes?.reason || 'lease_denied';
        if (denyReason === 'lease_held') {
          delegatedBannerBySid.set(norm, {
            leaseId: String(leaseRes.leaseId || ''),
            atMs: nowMs
          });
          showAlertForFault(norm, fault, {
            canRetry: false,
            retryCountdownSec: 0,
            retryAttempt: Number(leaseRes.attempt || 1),
            maxRetries: Number(leaseRes.maxFrontendRetries || 2),
            denyReason: 'lease_held'
          });
          return { handled: true, mode: 'delegated_to_other_window', reason: denyReason };
        }
        showAlertForFault(norm, fault, {
          canRetry: !isBackground,
          retryCountdownSec: 0,
          denyReason
        });
        await reportFaultToCoordinator(norm, fault, anchors.faultSignature, {
          retryAttempts: Number(leaseRes?.used || 0)
        });
        return { handled: true, mode: 'alert_only', reason: denyReason };
      }

      const attemptNum = Math.max(1, Number(leaseRes.attempt || 1));
      const baseDelayMs = Math.max(MIN_GRACE_DELAY_MS, Number(eligibility.delayMs || MIN_GRACE_DELAY_MS));
      const backoffScale = attemptNum > 1 ? Math.pow(2, attemptNum - 1) : 1;
      const delayMs = Math.max(MIN_GRACE_DELAY_MS, Math.min(60000, Math.round(baseDelayMs * backoffScale)));
      const executeAtMs = nowFn() + delayMs;
      const gateAnchor = anchors.isSendInit
        ? (typeof deps.getCurrentTurnAnchor === 'function' ? String(deps.getCurrentTurnAnchor(norm) || '') : '')
        : anchors.faultSignature;
      const stateObj = {
        cascadeId: norm,
        leaseId: leaseRes.leaseId,
        turnAnchor: anchors.budgetAnchor,
        faultSignature: anchors.faultSignature,
        gateAnchor,
        providerKey,
        attempt: attemptNum,
        maxRetries: Number(leaseRes.maxFrontendRetries || 2),
        baselineSteps: Number(turnData?.numTotalSteps || 0),
        retryCountdownSec: Math.ceil(delayMs / 1000),
        executing: false,
        executingStartedAtMs: 0,
        sawRunning: false,
        verifyReschedules: 0,
        countdownIntervalId: null,
        executeTimerId: null,
        verifyTimerId: null
      };
      clearRetryStateForSession(norm);
      delegatedBannerBySid.delete(norm);
      retryStateBySid.set(norm, stateObj);
      notifyUiUpdate();
      showAlertForFault(norm, fault, {
        canRetry: true,
        retryCountdownSec: stateObj.retryCountdownSec,
        retryAttempt: stateObj.attempt,
        maxRetries: stateObj.maxRetries
      });

      stateObj.countdownIntervalId = trackInterval(() => {
        const cur = retryStateBySid.get(norm);
        if (!cur || cur.leaseId !== stateObj.leaseId || cur.executing) return;
        const remainSec = Math.max(0, Math.ceil((executeAtMs - nowFn()) / 1000));
        cur.retryCountdownSec = remainSec;
        notifyUiUpdate();
        if (remainSec <= 0) {
          if (cur.countdownIntervalId != null) {
            untrackInterval(cur.countdownIntervalId);
            cur.countdownIntervalId = null;
          }
          return;
        }
        if (activeBannerCascadeId === norm) {
          showAlertForFault(norm, fault, {
            canRetry: true,
            retryCountdownSec: remainSec,
            retryAttempt: cur.attempt,
            maxRetries: cur.maxRetries
          });
        }
      }, 1000);

      stateObj.executeTimerId = trackTimeout(async () => {
        const cur = retryStateBySid.get(norm);
        if (!cur || cur.leaseId !== stateObj.leaseId) return;
        if (cur.countdownIntervalId != null) {
          untrackInterval(cur.countdownIntervalId);
          cur.countdownIntervalId = null;
        }
        cur.retryCountdownSec = 0;
        cur.executing = true;
        cur.executingStartedAtMs = nowFn();
        notifyUiUpdate();

        const execRes = await executeRetryPrimitive(norm, cur.gateAnchor, { isManual: false });
        if (!execRes.ok) {
          clearRetryStateForSession(norm, {
            outcome: execRes.reason === 'user_canceled' ? 'canceled' : 'aborted',
            refundBudget: true
          });
          if (execRes.reason !== 'user_canceled') {
            showAlertForFault(norm, fault, { canRetry: true, retryCountdownSec: 0, denyReason: execRes.reason });
            await reportFaultToCoordinator(norm, fault, cur.faultSignature, { retryAttempts: cur.attempt - 1 });
          }
          return;
        }

        if (activeBannerCascadeId === norm && dismissBanner && doc) {
          activeBannerCascadeId = '';
          dismissBanner({ document: doc, invokeCallback: false });
        }
        scheduleRetryVerification(norm, cur, fault);
      }, delayMs);

      return {
        handled: true,
        mode: 'auto_retry_scheduled',
        leaseId: leaseRes.leaseId,
        attempt: stateObj.attempt,
        delayMs
      };
    }

    function drainExitProbeQueue() {
      if (isSuppressed()) return;
      const nowMs = nowFn();
      if (massExitSuppressUntilMs > nowMs || isPlannedLsRestartActive(nowMs)) {
        exitProbeQueue.length = 0;
        exitProbePendingSet.clear();
        return;
      }
      while (activeExitProbes < MAX_CONCURRENT_EXIT_PROBES && exitProbeQueue.length > 0) {
        const sid = exitProbeQueue.shift();
        exitProbePendingSet.delete(sid);
        if (!sid) continue;
        activeExitProbes += 1;
        void (async () => {
          try {
            const turnData = await fetchTurnStateTail(sid);
            if (isSuppressed() || !turnData || !turnData.tailFault) return;
            const tf = turnData.tailFault;
            if (tf.isSubagent || tf.isArchived || tf.isQuotaProbe) return;
            const cascadeUpper = String(turnData.cascadeStatus || '').toUpperCase();
            if (cascadeUpper.includes('RUNNING') || cascadeUpper.includes('STREAMING')) return;

            const canceledNow = isSessionCanceledNow(sid, tf.lastUserStepIndex, nowFn());
            const fault = evalFault
              ? evalFault({
                tailFault: tf,
                currentLastUserStepIndex: tf.lastUserStepIndex,
                nowMs: nowFn(),
                maxRecencyMs: ERROR_RECENCY_MAX_MS,
                liveTransition: true,
                isUserCanceled: canceledNow
              })
              : null;

            const activeRetry = retryStateBySid.get(sid);
            if (fault && fault.hasFault) {
              let wasExecutingRetry = false;
              let inheritedTurnAnchor = '';
              if (activeRetry && activeRetry.executing) {
                wasExecutingRetry = true;
                inheritedTurnAnchor = String(activeRetry.turnAnchor || '');
                clearRetryStateForSession(sid, { outcome: 'failed' });
              }
              await handleLiveSessionFault(sid, fault, {
                turnData,
                ...(inheritedTurnAnchor ? { turnAnchor: inheritedTurnAnchor } : {}),
                bypassLocalDedupe: wasExecutingRetry
              });
            } else if (activeRetry && activeRetry.executing) {
              if (canceledNow || fault?.terminalKind === 'canceled') {
                clearRetryStateForSession(sid, { outcome: 'canceled' });
              } else {
                consecutiveTimeoutRetriesBySid.delete(sid);
                clearRetryStateForSession(sid, { outcome: 'succeeded' });
              }
            }
          } catch { } finally {
            activeExitProbes = Math.max(0, activeExitProbes - 1);
            if (!disposed) drainExitProbeQueue();
          }
        })();
      }
    }

    function isExcludedSummaryMeta(meta) {
      if (!meta || typeof meta !== 'object') return false;
      if (meta.annotations?.archived === true || meta.archived === true) return true;
      if (
        meta.parentConversationId
        || meta.parentCascadeId
        || meta.parent_conversation_id
        || meta.parent_cascade_id
        || Number(meta.nestingDepth ?? meta.nesting_depth ?? 0) > 0
      ) {
        return true;
      }
      const title = String(meta.title || meta.summary || '');
      if (/\[quota[- ]?autostart[- ]?probe\]/i.test(title) || meta.annotations?.quotaAutoStartProbe === true) {
        return true;
      }
      return false;
    }

    function observeHostTrajectoryTick(hostLive, rawSummaries = null) {
      if (isSuppressed() || !hostLive || !hostLive.hasHostStore) return { exited: [], massExitTripped: false };
      if (typeof deps.getProviderKey === 'function') {
        try {
          const rawProv = String(deps.getProviderKey(deps.getCurrentRoute?.() || '') || '').trim();
          const curProvKey = rawProv === ':' ? '' : rawProv;
          if (curProvKey && lastObservedProviderKey && curProvKey !== lastObservedProviderKey) {
            onAccountOrModelChanged(lastObservedProviderKey);
          }
          if (curProvKey) lastObservedProviderKey = curProvKey;
        } catch { }
      }
      const nowMs = nowFn();
      const normalizeIdSet = (rawSet) => {
        const out = new Set();
        if (rawSet instanceof Set) {
          for (const rawId of rawSet) {
            const normId = normalizeSid(rawId);
            if (normId) out.add(normId);
          }
        }
        return out;
      };
      const runningNow = normalizeIdSet(hostLive.runningIds);
      const cancelingNow = normalizeIdSet(hostLive.cancelingIds);
      const archivedNow = normalizeIdSet(hostLive.archivedIds);
      const knownNow = normalizeIdSet(hostLive.knownIds);
      if (knownNow.size > 0 || (rawSummaries && typeof rawSummaries === 'object')) {
        knownHostSessionIds.clear();
        for (const sid of knownNow) knownHostSessionIds.add(sid);
        if (rawSummaries && typeof rawSummaries === 'object') {
          for (const rawKey of Object.keys(rawSummaries)) {
            const normKey = normalizeSid(rawKey);
            if (normKey) knownHostSessionIds.add(normKey);
          }
        }
      }

      if (!hasObservedHostBaseline) {
        hasObservedHostBaseline = true;
        prevScanRunningBySid.clear();
        scanEpochBySid.clear();
        for (const sid of runningNow) {
          prevRunningSet.add(sid);
        }
        return { exited: [], massExitTripped: false };
      }

      const resolveSummaryMeta = (sid) => {
        if (!rawSummaries || typeof rawSummaries !== 'object') return null;
        if (Object.hasOwn(rawSummaries, sid)) return rawSummaries[sid];
        for (const [k, v] of Object.entries(rawSummaries)) {
          if (normalizeSid(k) === sid) return v;
        }
        return null;
      };

      const newlyExited = [];
      for (const prevSid of Array.from(prevRunningSet)) {
        if (runningNow.has(prevSid)) continue;
        prevRunningSet.delete(prevSid);
        if (cancelingNow.has(prevSid) || archivedNow.has(prevSid)) continue;
        const meta = resolveSummaryMeta(prevSid);
        const metaUserStep = toOptionalInt(meta?.lastUserInputStepIndex, -1);
        if (isSessionCanceledNow(prevSid, metaUserStep, nowMs)) continue;
        if (isExcludedSummaryMeta(meta)) continue;
        newlyExited.push(prevSid);
      }

      for (const sid of runningNow) {
        prevRunningSet.add(sid);
        const retrySt = retryStateBySid.get(sid);
        if (retrySt && retrySt.executing) {
          retrySt.sawRunning = true;
        }
      }

      if (newlyExited.length === 0) {
        return { exited: [], massExitTripped: false };
      }
      if (isPlannedLsRestartActive(nowMs) || isLsWatchdogActive()) {
        return { exited: newlyExited, massExitTripped: false, suppressed: true };
      }

      for (let i = 0; i < newlyExited.length; i += 1) {
        recentExitTimestamps.push(nowMs);
      }
      while (recentExitTimestamps.length > 0 && (nowMs - recentExitTimestamps[0]) > MASS_EXIT_WINDOW_MS) {
        recentExitTimestamps.shift();
      }
      if (recentExitTimestamps.length >= MASS_EXIT_THRESHOLD) {
        massExitSuppressUntilMs = nowMs + MASS_EXIT_COOLDOWN_MS;
        exitProbeQueue.length = 0;
        exitProbePendingSet.clear();
        return { exited: newlyExited, massExitTripped: true };
      }

      if (massExitSuppressUntilMs > nowMs) {
        return { exited: newlyExited, massExitTripped: true };
      }

      for (const sid of newlyExited) {
        if (exitProbePendingSet.has(sid)) continue;
        if (exitProbeQueue.length >= MAX_EXIT_PROBE_QUEUE) exitProbeQueue.shift();
        exitProbeQueue.push(sid);
        exitProbePendingSet.add(sid);
      }
      drainExitProbeQueue();
      return { exited: newlyExited, massExitTripped: false };
    }

    async function observeActiveScanSnapshot({
      cascadeId,
      cascadeStatus,
      currentError,
      latest,
      lastUserStepIndex,
      numTotalSteps,
      toolsSinceLastUser,
      toolsTruncated,
      hasRecoveryGuardTag,
      isQuotaAutoStartProbe,
      isSubagent,
      isArchived
    } = {}) {
      if (isSuppressed()) return { transitioned: false, handled: false, reason: 'suppressed' };
      if (hasObservedHostBaseline) {
        if (prevScanRunningBySid.size > 0) prevScanRunningBySid.clear();
        if (scanEpochBySid.size > 0) scanEpochBySid.clear();
        return { transitioned: false, handled: false, reason: 'host_store_active' };
      }
      const sid = normalizeSid(cascadeId);
      if (!sid) return { transitioned: false, handled: false, reason: 'invalid_cascade_id' };
      if (isQuotaAutoStartProbe === true || isSubagent === true || isArchived === true) {
        return { transitioned: false, handled: false, reason: 'excluded_session' };
      }

      if (typeof deps.getProviderKey === 'function') {
        try {
          const rawProv = String(deps.getProviderKey(sid) || '').trim();
          const curProvKey = rawProv === ':' ? '' : rawProv;
          if (curProvKey && lastObservedProviderKey && curProvKey !== lastObservedProviderKey) {
            onAccountOrModelChanged(lastObservedProviderKey);
          }
          if (curProvKey) lastObservedProviderKey = curProvKey;
        } catch { }
      }

      const myEpoch = bumpScanEpoch(sid);
      const statusUpper = String(cascadeStatus || '').toUpperCase();
      const isRunningNow = statusUpper.includes('RUNNING') || statusUpper.includes('STREAMING');
      const wasRunning = prevScanRunningBySid.get(sid) === true;
      prevScanRunningBySid.set(sid, isRunningNow);
      while (prevScanRunningBySid.size > 64) {
        const oldest = prevScanRunningBySid.keys().next().value;
        if (oldest === undefined) break;
        prevScanRunningBySid.delete(oldest);
      }

      if (isRunningNow) {
        const retrySt = retryStateBySid.get(sid);
        if (retrySt && retrySt.executing) {
          retrySt.sawRunning = true;
        }
        return { transitioned: false, handled: false, reason: 'running' };
      }

      if (!wasRunning) {
        return { transitioned: false, handled: false, reason: 'no_running_transition' };
      }

      const nowMs = nowFn();
      if (isPlannedLsRestartActive(nowMs) || isLsWatchdogActive()) {
        return { transitioned: true, handled: false, reason: 'suppressed_by_ls_state' };
      }
      const lastUserIdx = toOptionalInt(lastUserStepIndex, -1);
      if (isSessionCanceledNow(sid, lastUserIdx, nowMs)) {
        return { transitioned: true, handled: false, reason: 'user_canceled' };
      }

      const snapshotFault = evalFault
        ? evalFault({
          scanSession: {
            lastUserAt: lastUserIdx,
            currentError: currentError || null
          },
          latest: latest || null,
          currentLastUserStepIndex: lastUserIdx,
          currentModel: deps.getCurrentModel?.(sid) || latest?.model || '',
          nowMs,
          maxRecencyMs: ERROR_RECENCY_MAX_MS,
          liveTransition: true,
          isUserCanceled: false
        })
        : null;

      if (!snapshotFault || !snapshotFault.hasFault) {
        const activeRetry = retryStateBySid.get(sid);
        if (activeRetry && activeRetry.executing) {
          consecutiveTimeoutRetriesBySid.delete(sid);
          clearRetryStateForSession(sid, { outcome: 'succeeded' });
        }
        return { transitioned: true, handled: false, reason: snapshotFault?.terminalKind === 'canceled' ? 'user_canceled' : 'no_fault' };
      }

      if (!snapshotFault.isRecent) {
        return { transitioned: true, handled: false, reason: 'stale_fault' };
      }

      const totalSteps = Math.max(0, toOptionalInt(numTotalSteps, 0));
      let effectiveFault = snapshotFault;
      let resolvedTools = Array.isArray(toolsSinceLastUser) ? toolsSinceLastUser : [];
      let resolvedToolsTruncated = Boolean(toolsTruncated);
      let resolvedGuardTag = Boolean(hasRecoveryGuardTag);
      let resolvedTurnData = {
        conversation: sid,
        cascadeStatus: String(cascadeStatus || ''),
        numTotalSteps: totalSteps,
        tailFault: {
          lastUserStepIndex: lastUserIdx,
          toolsSinceLastUser: resolvedTools,
          toolsTruncated: resolvedToolsTruncated,
          hasRecoveryGuardTag: resolvedGuardTag
        }
      };

      if (!Array.isArray(toolsSinceLastUser)) {
        let fetchedTurn = null;
        try {
          fetchedTurn = await fetchTurnStateTail(sid);
        } catch {
          fetchedTurn = null;
        }
        if (isSuppressed() || hasObservedHostBaseline) {
          return { transitioned: true, handled: false, reason: 'suppressed' };
        }
        if (scanEpochBySid.get(sid) !== myEpoch || prevScanRunningBySid.get(sid) === true) {
          return { transitioned: true, handled: false, reason: 'stale_scan_superseded' };
        }
        if (isPlannedLsRestartActive() || isLsWatchdogActive()) {
          return { transitioned: true, handled: false, reason: 'suppressed_by_ls_state' };
        }
        const tf = fetchedTurn?.tailFault || null;
        const tailLastUserIdxForCancel = toOptionalInt(tf?.lastUserStepIndex, lastUserIdx);
        if (isSessionCanceledNow(sid, tailLastUserIdxForCancel)) {
          return { transitioned: true, handled: false, reason: 'user_canceled' };
        }
        if (tf) {
          if (tf.isSubagent || tf.isArchived || tf.isQuotaProbe) {
            return { transitioned: true, handled: false, reason: 'excluded_session' };
          }
          const fetchedUpper = String(fetchedTurn.cascadeStatus || '').toUpperCase();
          if (fetchedUpper.includes('RUNNING') || fetchedUpper.includes('STREAMING')) {
            prevScanRunningBySid.set(sid, true);
            return { transitioned: false, handled: false, reason: 'running' };
          }
          resolvedTools = Array.isArray(tf.toolsSinceLastUser) ? tf.toolsSinceLastUser : [];
          resolvedToolsTruncated = Boolean(tf.toolsTruncated);
          resolvedGuardTag = Boolean(tf.hasRecoveryGuardTag || hasRecoveryGuardTag);
          resolvedTurnData = fetchedTurn;
          const tailLastUserIdx = toOptionalInt(tf.lastUserStepIndex, -1);
          const fetchedSteps = Math.max(0, toOptionalInt(fetchedTurn.numTotalSteps, 0));
          if (evalFault && (tf.errorStep || tf.latestGmError)) {
            const tailEvaluated = evalFault({
              tailFault: tf,
              currentLastUserStepIndex: tailLastUserIdx >= 0 ? tailLastUserIdx : lastUserIdx,
              currentModel: deps.getCurrentModel?.(sid) || latest?.model || '',
              nowMs: nowFn(),
              maxRecencyMs: ERROR_RECENCY_MAX_MS,
              liveTransition: true,
              isUserCanceled: false
            });
            if (tailEvaluated && tailEvaluated.terminalKind === 'canceled') {
              const liveRetry = retryStateBySid.get(sid);
              if (liveRetry && liveRetry.executing) {
                clearRetryStateForSession(sid, { outcome: 'canceled' });
              }
              return { transitioned: true, handled: false, reason: 'user_canceled' };
            }
            if (tailEvaluated && tailEvaluated.hasFault) {
              effectiveFault = tailEvaluated;
            } else if (tailEvaluated && tailEvaluated.staleRejected) {
              return { transitioned: true, handled: false, reason: 'stale_fault' };
            }
          } else if (
            !tf.errorStep
            && !tf.latestGmError
            && (
              (fetchedSteps > totalSteps)
              || (tailLastUserIdx >= 0 && lastUserIdx >= 0 && tailLastUserIdx > lastUserIdx)
            )
          ) {
            const liveRetry = retryStateBySid.get(sid);
            if (liveRetry && liveRetry.executing) {
              consecutiveTimeoutRetriesBySid.delete(sid);
              clearRetryStateForSession(sid, { outcome: 'succeeded' });
            }
            return { transitioned: true, handled: false, reason: 'recovered_on_tail_verify' };
          }
        } else {
          resolvedToolsTruncated = true;
          resolvedTurnData.tailFault.toolsTruncated = true;
        }
      }

      if (!effectiveFault.isRecent) {
        return { transitioned: true, handled: false, reason: 'stale_fault' };
      }

      const liveRetry = retryStateBySid.get(sid);
      let wasExecutingRetry = false;
      let inheritedTurnAnchor = '';
      if (liveRetry && liveRetry.executing) {
        wasExecutingRetry = true;
        inheritedTurnAnchor = String(liveRetry.turnAnchor || '');
        clearRetryStateForSession(sid, { outcome: 'failed' });
      }

      const res = await handleLiveSessionFault(sid, effectiveFault, {
        turnData: resolvedTurnData,
        ...(inheritedTurnAnchor ? { turnAnchor: inheritedTurnAnchor } : {}),
        toolsSinceLastUser: resolvedTools,
        toolsTruncated: resolvedToolsTruncated,
        hasRecoveryGuardTag: resolvedGuardTag,
        bypassLocalDedupe: wasExecutingRetry
      });
      return { transitioned: true, ...res };
    }

    async function onSendRpcFailure({ dispatchId, cascadeId, error } = {}) {
      if (isSuppressed()) return { handled: false, reason: 'suppressed' };
      if (isAbortOrUserCancelError(error)) return { handled: false, reason: 'user_canceled' };
      const sid = normalizeSid(cascadeId || deps.getCurrentRoute?.() || '');
      if (!sid) return { handled: false, reason: 'missing_cascade_id' };
      if (isSessionCanceledNow(sid, -1, nowFn())) return { handled: false, reason: 'user_canceled' };
      const errText = extractErrText(error);
      if (!errText) return { handled: false, reason: 'empty_error' };

      const fault = evalFault
        ? evalFault({
          sendRpcError: errText,
          currentModel: deps.getCurrentModel?.(sid) || '',
          nowMs: nowFn(),
          maxRecencyMs: ERROR_RECENCY_MAX_MS,
          liveTransition: true
        })
        : {
          hasFault: true,
          terminalKind: 'blocked',
          errorText: errText,
          classification: classifyErr ? classifyErr(errText) : { kind: 'unknown', retryability: 'non_retryable' },
          isRecent: true,
          hostRetryCount: 0,
          source: 'send_rpc_error'
        };

      if (!fault || !fault.hasFault) return { handled: false, reason: 'not_a_fault' };
      const activeRetry = retryStateBySid.get(sid);
      let wasExecutingRetry = false;
      if (activeRetry && activeRetry.executing) {
        wasExecutingRetry = true;
        clearRetryStateForSession(sid, { outcome: 'failed' });
      }
      return await handleLiveSessionFault(sid, fault, {
        turnAnchor: activeRetry?.turnAnchor || `send:${String(dispatchId || nowFn())}`,
        toolsSinceLastUser: [],
        bypassLocalDedupe: wasExecutingRetry
      });
    }

    function onUserSentMessage(cascadeId) {
      const sid = normalizeSid(cascadeId || deps.getCurrentRoute?.() || '');
      if (!sid) return;
      const ownTok = ownRetryDispatchTokenBySid.get(sid);
      if (ownTok && ownTok.active) {
        ownTok.active = false;
        ownRetryDispatchTokenBySid.delete(sid);
        return;
      }
      userCancelBySid.delete(sid);
      delegatedBannerBySid.delete(sid);
      bumpScanEpoch(sid);
      clearRetryStateForSession(sid, { action: 'cancel_retry', outcome: 'canceled', refundBudget: true });
      if (activeBannerCascadeId === sid && dismissBanner && doc) {
        activeBannerCascadeId = '';
        dismissBanner({ document: doc, invokeCallback: false });
      }
    }

    function onAccountOrModelChanged(providerKey = '') {
      void callRecoveryBridge({
        action: 'reset_circuit',
        ...(providerKey ? { providerKey } : { all: true })
      }).catch(() => { });
    }

    function getRetryStatusForSession(cascadeId) {
      const sid = normalizeSid(cascadeId);
      if (!sid) return { retryAttempt: 0, retryCountdownSec: 0, executing: false };
      const st = retryStateBySid.get(sid);
      if (!st) return { retryAttempt: 0, retryCountdownSec: 0, executing: false };
      return {
        retryAttempt: Number(st.attempt || 0),
        retryCountdownSec: Number(st.retryCountdownSec || 0),
        executing: Boolean(st.executing)
      };
    }

    function handleCoordinatorPushEvent(ev) {
      if (disposed || !ev || typeof ev !== 'object') return;
      if (ev.type === 'navigate') {
        const sid = normalizeSid(ev.cascadeId);
        if (!sid || typeof deps.navigateToConversation !== 'function') return;
        if (typeof deps.hasKnownSession === 'function') {
          try {
            if (deps.hasKnownSession(sid) === false) return;
          } catch { }
        } else if (knownHostSessionIds.size > 0 && !knownHostSessionIds.has(sid)) {
          return;
        }
        deps.navigateToConversation(sid);
        return;
      }
      if (ev.type === 'lease_released') {
        const sid = normalizeSid(ev.cascadeId);
        if (!sid) return;
        if (delegatedBannerBySid.has(sid)) {
          delegatedBannerBySid.delete(sid);
          if (activeBannerCascadeId === sid && dismissBanner && doc) {
            activeBannerCascadeId = '';
            dismissBanner({ document: doc, invokeCallback: false });
          }
        }
        return;
      }
      if (ev.type === 'retry_canceled') {
        const sid = normalizeSid(ev.cascadeId);
        if (!sid) return;
        delegatedBannerBySid.delete(sid);
        clearRetryStateForSession(sid);
        if (activeBannerCascadeId === sid && dismissBanner && doc) {
          activeBannerCascadeId = '';
          dismissBanner({ document: doc, invokeCallback: false });
        }
      }
    }

    const onPlannedBefore = () => {
      plannedRestartUntilMs = Math.max(plannedRestartUntilMs, nowFn() + 20000);
      cancelAllPendingRetries('canceled');
    };
    const onPlannedComplete = () => {
      plannedRestartUntilMs = Math.max(plannedRestartUntilMs, nowFn() + 4000);
      consecutiveTimeoutRetriesBySid.clear();
    };

    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('ag:ls-hot-restart-before', onPlannedBefore);
      win.addEventListener('ag:ls-hot-restart-complete', onPlannedComplete);
    }

    let unsubPushEvent = null;
    if (typeof deps.onRecoveryEvent === 'function') {
      unsubPushEvent = deps.onRecoveryEvent(handleCoordinatorPushEvent);
    } else if (win?.contextMeterAPI && typeof win.contextMeterAPI.onSessionRecoveryEvent === 'function') {
      unsubPushEvent = win.contextMeterAPI.onSessionRecoveryEvent(handleCoordinatorPushEvent);
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      for (const id of Array.from(activeTimers)) {
        try { clearTimer(id); } catch { }
      }
      activeTimers.clear();
      for (const id of Array.from(activeIntervals)) {
        try { clearIntervalFn(id); } catch { }
      }
      activeIntervals.clear();
      retryStateBySid.clear();
      exitProbeQueue.length = 0;
      exitProbePendingSet.clear();
      prevRunningSet.clear();
      knownHostSessionIds.clear();
      prevScanRunningBySid.clear();
      scanEpochBySid.clear();
      userCancelBySid.clear();
      ownRetryDispatchTokenBySid.clear();
      delegatedBannerBySid.clear();
      handledFaultAnchors.clear();
      consecutiveTimeoutRetriesBySid.clear();
      if (win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag:ls-hot-restart-before', onPlannedBefore); } catch { }
        try { win.removeEventListener('ag:ls-hot-restart-complete', onPlannedComplete); } catch { }
      }
      try { unsubPushEvent?.(); } catch { }
      unsubPushEvent = null;
      if (activeBannerCascadeId && dismissBanner && doc) {
        activeBannerCascadeId = '';
        try { dismissBanner({ document: doc, invokeCallback: false }); } catch { }
      }
    }

    return {
      observeHostTrajectoryTick,
      observeActiveScanSnapshot,
      onSendRpcFailure,
      onUserSentMessage,
      noteUserCancel,
      onAccountOrModelChanged,
      handleLiveSessionFault,
      triggerManualOrImmediateRetry,
      cancelAllPendingRetries,
      getRetryStatusForSession,
      checkAtomicPreClickGate,
      isPlannedLsRestartActive,
      handleCoordinatorPushEvent,
      dispose
    };
  }

  return {
    SESSION_RECOVERY_UUID_RE,
    isValidSessionRecoveryUuid,
    hashAccountIdentifier,
    findNativeRetryButtonInDoc,
    isComposerEmptyAndUnfocused,
    createSessionErrorRecoveryController
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SESSION_RECOVERY_UUID_RE,
    isValidSessionRecoveryUuid,
    hashAccountIdentifier,
    findNativeRetryButtonInDoc,
    isComposerEmptyAndUnfocused,
    createSessionErrorRecoveryController
  };
}
