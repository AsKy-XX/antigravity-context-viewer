'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');

const meterCore = require('../lib/meter-core');
const meterCollector = require('../lib/meter-collector');
const meterWebhook = require('../lib/meter-webhook');
const meterMain = require('../lib/meter-main');
const modularInstaller = require('../lib/modular-installer');
const { createLiveRequestHandler } = require('../lib/live-host');
const { createIdeBridge } = require('../lib/ide-bridge');
const {
  createSessionRecoveryCoordinator,
  inspectEmptyResponseGuardStateSync,
  isValidCascadeUuid,
  resetSharedSessionRecoveryCoordinatorForTest
} = require('../lib/session-recovery-coordinator');
const AGUiFeedback = require('../src/renderer/ui-feedback');
const sessionRecoveryRenderer = require('../src/renderer/session-error-recovery');
const { buildRenderer, IDE_EXCLUDED_RENDERER_MODULES } = require('../scripts/build-renderer');

const SID_A = '11111111-2222-4333-8444-555555555555';
const SID_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SID_C = '22222222-3333-4444-8555-666666666666';
const SID_D = '33333333-4444-4555-8666-777777777777';

function matchSimpleSelector(node, rawSelector) {
  if (!node || !rawSelector) return false;
  const sel = String(rawSelector).trim();
  if (!sel) return false;
  if (sel === ':popover-open') return Boolean(node._popoverOpen);
  if (sel.startsWith('#')) {
    return node.id === sel.slice(1);
  }
  if (sel.startsWith('.')) {
    return Boolean(node.classList?.contains?.(sel.slice(1)));
  }
  const tagAttrMatch = sel.match(/^([a-z0-9_-]+)\[([^\]]+)\]$/i);
  if (tagAttrMatch) {
    if (String(node.tagName || '').toLowerCase() !== tagAttrMatch[1].toLowerCase()) return false;
    return matchSimpleSelector(node, `[${tagAttrMatch[2]}]`);
  }
  if (sel.startsWith('[') && sel.endsWith(']')) {
    const inner = sel.slice(1, -1).trim();
    const containsMatch = inner.match(/^([a-z0-9_-]+)\*=(["'])(.*?)\2(\s+i)?$/i);
    if (containsMatch) {
      const val = node.getAttribute?.(containsMatch[1]);
      if (val == null) return false;
      const needle = containsMatch[3];
      return containsMatch[4]
        ? String(val).toLowerCase().includes(needle.toLowerCase())
        : String(val).includes(needle);
    }
    const eqMatch = inner.match(/^([a-z0-9_-]+)=(["'])(.*?)\2(\s+i)?$/i);
    if (eqMatch) {
      const val = node.getAttribute?.(eqMatch[1]);
      if (val == null) return false;
      return eqMatch[4]
        ? String(val).toLowerCase() === eqMatch[3].toLowerCase()
        : String(val) === eqMatch[3];
    }
    return Boolean(node.hasAttribute?.(inner));
  }
  if (/^[a-z0-9_-]+$/i.test(sel)) {
    return String(node.tagName || '').toLowerCase() === sel.toLowerCase();
  }
  return false;
}

function matchCompoundOrDescendant(node, rawSelector) {
  const parts = String(rawSelector || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return false;
  if (!matchSimpleSelector(node, parts[parts.length - 1])) return false;
  let cur = node.parentElement || null;
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let matchedAnc = false;
    while (cur) {
      if (matchSimpleSelector(cur, parts[i])) {
        matchedAnc = true;
        cur = cur.parentElement || null;
        break;
      }
      cur = cur.parentElement || null;
    }
    if (!matchedAnc) return false;
  }
  return true;
}

function matchSelectorList(node, selectorList) {
  const selectors = String(selectorList || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return selectors.some((s) => matchCompoundOrDescendant(node, s));
}

function countOrdinaryJsComments(source) {
  let state = 'code';
  let count = 0;
  let blockStart = 0;
  let lineStart = 0;
  let quote = '';
  let inRegexClass = false;
  let regexAllowed = true;
  const braceDepthStack = [];
  const regexPrefixKw = new Set([
    'return',
    'case',
    'throw',
    'in',
    'of',
    'typeof',
    'void',
    'delete',
    'new',
    'else',
    'do',
    'yield',
    'await'
  ]);
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (state === 'code') {
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue;
      if (ch === "'" || ch === '"') {
        state = 'string';
        quote = ch;
        regexAllowed = false;
        continue;
      }
      if (ch === '`') {
        state = 'template';
        regexAllowed = false;
        continue;
      }
      if (ch === '/' && next === '/') {
        state = 'line_comment';
        lineStart = i;
        i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block_comment';
        blockStart = i;
        i += 1;
        continue;
      }
      if (ch === '/' && regexAllowed) {
        state = 'regex';
        inRegexClass = false;
        regexAllowed = false;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch)) {
        let end = i + 1;
        while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
        const ident = source.slice(i, end);
        regexAllowed = regexPrefixKw.has(ident);
        i = end - 1;
        continue;
      }
      if (/[0-9]/.test(ch)) {
        let end = i + 1;
        while (end < source.length && /[0-9a-fA-FxXoObBn._]/.test(source[end])) end += 1;
        regexAllowed = false;
        i = end - 1;
        continue;
      }
      if (ch === '{' && braceDepthStack.length > 0) {
        braceDepthStack[braceDepthStack.length - 1] += 1;
        regexAllowed = true;
      } else if (ch === '}' && braceDepthStack.length > 0) {
        braceDepthStack[braceDepthStack.length - 1] -= 1;
        if (braceDepthStack[braceDepthStack.length - 1] === 0) {
          braceDepthStack.pop();
          state = 'template';
          regexAllowed = false;
        } else {
          regexAllowed = true;
        }
      } else if (ch === ')' || ch === ']') {
        regexAllowed = false;
      } else {
        regexAllowed = true;
      }
    } else if (state === 'string') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) state = 'code';
    } else if (state === 'regex') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '[') {
        inRegexClass = true;
      } else if (ch === ']') {
        inRegexClass = false;
      } else if (ch === '/' && !inRegexClass) {
        state = 'code';
      }
    } else if (state === 'template') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '`') {
        state = 'code';
      } else if (ch === '$' && next === '{') {
        braceDepthStack.push(1);
        state = 'code';
        regexAllowed = true;
        i += 1;
      }
    } else if (state === 'line_comment') {
      if (ch === '\n' || i === source.length - 1) {
        const text = source.slice(lineStart, ch === '\n' ? i : i + 1);
        if (!/@ag-ide-exclude-(?:start|end)/i.test(text)) count += 1;
        state = 'code';
      }
    } else if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        const text = source.slice(blockStart, i + 2);
        if (!/@ag-ide-exclude-(?:start|end)/i.test(text)) count += 1;
        state = 'code';
        i += 1;
      }
    }
  }
  return count;
}

function createFakeDom() {
  const nodesById = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const children = [];
    const listeners = new Map();
    let textContentVal = '';
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      hidden: false,
      disabled: false,
      open: false,
      isConnected: true,
      parentElement: null,
      style: {
        setProperty(k, v) {
          this[k] = v;
        }
      },
      classList: {
        add(...cs) {
          cs.forEach((c) => classes.add(c));
        },
        remove(...cs) {
          cs.forEach((c) => classes.delete(c));
        },
        contains(c) {
          return classes.has(c);
        },
        toggle(c, f) {
          if (f === undefined ? !classes.has(c) : f) classes.add(c);
          else classes.delete(c);
        }
      },
      get className() {
        return [...classes].join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '')
          .trim()
          .split(/\s+/)) {
          if (c) classes.add(c);
        }
      },
      get children() {
        return children;
      },
      get firstChild() {
        return children[0] || null;
      },
      get textContent() {
        return textContentVal;
      },
      set textContent(v) {
        textContentVal = String(v ?? '');
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') nodesById.set(String(v), el);
        if (k === 'open') el.open = true;
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'open') el.open = false;
      },
      appendChild(child) {
        child.parentElement = el;
        children.push(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentElement = el;
        const idx = children.indexOf(ref);
        if (idx >= 0) children.splice(idx, 0, child);
        else children.unshift(child);
        if (child.id) nodesById.set(child.id, child);
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {} });
      },
      contains(other) {
        if (other === el) return true;
        return children.some((c) => c.contains?.(other));
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (matchSelectorList(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      getBoundingClientRect() {
        return { width: 100, height: 32, top: 0, left: 0, right: 100, bottom: 32 };
      },
      matches(sel) {
        return matchSelectorList(el, sel);
      },
      showPopover() {
        el._popoverOpen = true;
      },
      hidePopover() {
        el._popoverOpen = false;
      },
      querySelector(sel) {
        const list = el.querySelectorAll(sel);
        return list[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children || []) {
            if (matchSelectorList(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      }
    };
    Object.defineProperty(el, 'id', {
      get() {
        return attrs.get('id') || '';
      },
      set(v) {
        el.setAttribute('id', v);
      }
    });
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const html = makeEl('html');
  const fakeProto = {};
  Object.defineProperty(fakeProto, 'popover', { value: '', configurable: true });
  const win = {
    HTMLElement: { prototype: fakeProto },
    CustomEvent: class FakeCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    requestAnimationFrame: (cb) => cb(),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    }
  };
  const doc = {
    nodeType: 9,
    head,
    body,
    documentElement: html,
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    defaultView: win,
    hasFocus: () => true,
    createElement: makeEl,
    getElementById(id) {
      return nodesById.get(id) || null;
    },
    querySelector(sel) {
      return body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return body.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchKeydown(key) {
      const ev = {
        key,
        defaultPrevented: false,
        stopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        }
      };
      for (const fn of [...(docListeners.get('keydown') || [])]) fn(ev);
      return ev;
    }
  };
  return { doc, win, makeEl, docListeners, winListeners };
}

test('Phase 1 Bug 1 & 3: classifyRequestError alignment, lookahead guards, retryability, quota variants, 429 non_retryable, and stale quota override prevention', () => {
  const cases = [
    ['HTTP 500 Internal Server Error', 'service_unavailable', 'auto_retryable'],
    ['rpc error: code = INTERNAL desc = backend panic', 'service_unavailable', 'auto_retryable'],
    ['overloaded_error: model overloaded', 'service_unavailable', 'auto_retryable'],
    ['stream_interrupted while reading chunks', 'network_error', 'auto_retryable'],
    ['write tcp: EPIPE broken pipe', 'network_error', 'auto_retryable'],
    ['read tcp: ECONNABORTED connection aborted by peer', 'network_error', 'auto_retryable'],
    ['connection aborted unexpectedly', 'network_error', 'auto_retryable'],
    ['read tcp: connection reset by peer', 'network_error', 'auto_retryable'],
    ['unexpected EOF while streaming response', 'network_error', 'auto_retryable'],
    ['HTTP 429 Too Many Requests: retry in 18s', 'rate_limited', 'non_retryable'],
    ['HTTP 429 RESOURCE_EXHAUSTED', 'rate_limited', 'non_retryable'],
    ['Individual usage limit reached for this account', 'quota_exhausted', 'non_retryable'],
    ['Individual quota reached', 'quota_exhausted', 'non_retryable'],
    ['model limit exceeded on current tier', 'quota_exhausted', 'non_retryable'],
    ['plan limit exhausted', 'quota_exhausted', 'non_retryable'],
    ['content_filter triggered by safety policy', 'safety_blocked', 'non_retryable'],
    ['HTTP 400 Bad Request: invalid_argument schema mismatch', 'invalid_request', 'non_retryable'],
    ['request was aborted by user', 'canceled', 'user_canceled'],
    ['mysterious custom vendor failure xyz', 'unknown', 'non_retryable']
  ];
  for (const [msg, expectedKind, expectedRetryability] of cases) {
    const res = meterCore.classifyRequestError(msg);
    assert.equal(res.kind, expectedKind, `kind mismatch for: ${msg}`);
    assert.equal(res.retryability, expectedRetryability, `retryability mismatch for: ${msg}`);
    if (res.suggestedBackoffMs !== null) {
      assert.ok(
        res.suggestedBackoffMs >= 1000 && res.suggestedBackoffMs <= 60000,
        `backoff bounds for: ${msg}`
      );
    }
  }

  assert.equal(
    meterCore.classifyRequestError('failed after 500 ms with 403 tokens and 429 lines').kind,
    'unknown'
  );
  assert.equal(
    meterCore.classifyRequestError('failed after 500 ms with 403 tokens and 429 lines')
      .retryability,
    'non_retryable'
  );

  const zeroQuotaOpts = {
    currentModel: 'gemini-4-argon-high',
    cascadeModelConfigs: [
      {
        modelId: 'gemini-4-argon-high',
        label: 'Gemini 4 Argon (High)',
        quotaInfo: { remainingFraction: 0 }
      }
    ]
  };
  assert.equal(
    meterCore.classifyRequestError('read tcp: ECONNABORTED connection aborted', zeroQuotaOpts).kind,
    'network_error'
  );
  assert.equal(
    meterCore.classifyRequestError('HTTP 503 Service Unavailable', zeroQuotaOpts).kind,
    'service_unavailable'
  );
  assert.equal(
    meterCore.classifyRequestError('HTTP 500 Internal Server Error', zeroQuotaOpts).kind,
    'service_unavailable'
  );
  assert.equal(
    meterCore.classifyRequestError('unclassified error text', zeroQuotaOpts).kind,
    'quota_exhausted'
  );

  assert.equal(meterCore.classifyRequestError('429 retry in 0.2s').suggestedBackoffMs, 1000);
  assert.equal(meterCore.classifyRequestError('429 retry in 180s').suggestedBackoffMs, 60000);
});

test('Phase 1 Bug 2 & 3: summarize/parseGeneratorCall ignore stale m.error after successful lastRetry, analyzeSteps handles CORTEX_STEP_TYPE_ERROR_MESSAGE and ignores recoverable tool errors', () => {
  const gmRow = {
    stepIndices: [4],
    chatModel: {
      model: 'gemini-4-argon-high',
      error: 'stale initial 503 error',
      retryInfos: [
        { error: 'HTTP 503 Service Unavailable' },
        { usage: { inputTokens: 1200, outputTokens: 350 } }
      ]
    }
  };
  const sum = meterCore.summarize(gmRow, { currentModel: 'gemini-4-argon-high' });
  assert.equal(sum.error, '');
  assert.equal(sum.status, 'reported');
  assert.equal(sum.actual, 1550);
  assert.equal(sum.retryCount, 2);

  const callRec = meterCore.parseGeneratorCall(gmRow, SID_A, 'desktop');
  assert.equal(callRec.error, undefined);
  assert.equal(callRec.outcomeStatus, 'success');
  assert.equal(callRec.retryCount, 2);

  const steps = [
    { userInput: { userResponse: 'run tests' } },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      status: 'CORTEX_STEP_STATUS_ERROR',
      runCommand: { commandLine: 'npm test', output: 'exit 1' },
      error: 'command failed with exit code 1'
    },
    {
      type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
      parts: [{ text: 'HTTP 503 overloaded_error' }]
    }
  ];
  const analyzed = meterCore.analyzeSteps(steps);
  assert.equal(analyzed.compositionSubgroups.toolCount, 1);
  assert.ok(analyzed.currentError);
  assert.equal(analyzed.currentError.index, 2);
  assert.equal(analyzed.currentError.text, 'HTTP 503 overloaded_error');

  const toolErrOnly = meterCore.analyzeSteps(steps.slice(0, 2));
  assert.equal(toolErrOnly.currentError, null);
  assert.equal(toolErrOnly.compositionSubgroups.toolCount, 1);

  const cpDelta = meterCore.analyzeSteps([{ checkpoint: { sessionSummary: 'compacted cleanly' } }]);
  const merged = meterCollector.mergeAnalyzedStepDelta(analyzed, cpDelta, steps.length).merged;
  assert.equal(merged.currentError, null);
  assert.equal(merged.checkpointCount, 1);
});

test('Phase 1 Bug 1 & 3: evaluateSessionRuntimeStatus retrying precedence & evaluateTerminalTurnFault stale cross-turn rejection + .text extraction', () => {
  const rt = meterCore.evaluateSessionRuntimeStatus({
    lastError: 'HTTP 503 Service Unavailable',
    retryAttempt: 1,
    retryCountdownSec: 4,
    isOffline: false,
    isUserCanceled: false
  });
  assert.equal(rt.state, 'slow');
  assert.equal(rt.reasonCode, 'retrying');

  const rtOffline = meterCore.evaluateSessionRuntimeStatus({
    lastError: 'HTTP 503',
    retryAttempt: 1,
    retryCountdownSec: 4,
    isOffline: true
  });
  assert.equal(rtOffline.state, 'error');
  assert.equal(rtOffline.reasonCode, 'offline');

  const faultFromObj = meterCore.evaluateTerminalTurnFault({
    scanSession: { lastUserAt: 5, currentError: { index: 6, text: 'context canceled', id: 'e-1' } },
    nowMs: 100000,
    liveTransition: true
  });
  assert.equal(faultFromObj.terminalKind, 'canceled');
  assert.equal(faultFromObj.hasFault, false);

  const staleFault = meterCore.evaluateTerminalTurnFault({
    scanSession: { lastUserAt: 10, currentError: null },
    latest: { error: 'HTTP 502 Bad Gateway', stepIndex: 3 },
    latestCall: {
      error: 'HTTP 502 Bad Gateway',
      stepIndex: 3,
      outcomeStatus: 'service_unavailable'
    },
    nowMs: 100000,
    liveTransition: true
  });
  assert.equal(staleFault.hasFault, false);
  assert.equal(staleFault.staleRejected, true);
  assert.equal(staleFault.terminalKind, 'normal');

  const freshFault = meterCore.evaluateTerminalTurnFault({
    scanSession: {
      lastUserAt: 10,
      currentError: { index: 11, text: 'stream_interrupted', timestampMs: 95000 }
    },
    nowMs: 100000
  });
  assert.equal(freshFault.hasFault, true);
  assert.equal(freshFault.isRecent, true);
  assert.equal(freshFault.classification.kind, 'network_error');

  const oldFault = meterCore.evaluateTerminalTurnFault({
    scanSession: {
      lastUserAt: 10,
      currentError: { index: 11, text: 'stream_interrupted', timestampMs: 10000 }
    },
    nowMs: 100000
  });
  assert.equal(oldFault.hasFault, true);
  assert.equal(oldFault.isRecent, false);
});

test('Phase 1 Bug 4 & 5 & 6: buildLastStepSignature object diffing, bounded tail-only collectTurnState, live-host /turn-state forwarding, broadcastLsHealthAlertToAllWindows import, and unconditional dispatchId', async () => {
  const sig1 = meterCollector.buildLastStepSignature({
    type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
    errorMessage: { error: { shortError: 'timeout A', errorId: 'e1' } }
  });
  const sig2 = meterCollector.buildLastStepSignature({
    type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
    errorMessage: { error: { shortError: 'timeout B longer error', errorId: 'e2' } }
  });
  assert.notEqual(sig1, sig2);
  assert.ok(!sig1.includes('[object Object]'));

  const rpcLog = [];
  const fakeSteps = Array.from({ length: 30 }, (_, idx) =>
    idx === 29
      ? {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          parts: [{ text: 'HTTP 503 Service Unavailable' }],
          metadata: { completedAt: new Date().toISOString() }
        }
      : idx === 25
        ? { userInput: { userResponse: 'check file' } }
        : { viewFile: { absolutePathUri: 'file:///a.js' } }
  );
  const fakeGm = Array.from({ length: 20 }, (_, idx) => ({
    stepIndices: [idx + 10],
    chatModel: {
      model: 'gemini-4-argon',
      retryInfos:
        idx === 19
          ? [{ error: 'HTTP 503 Service Unavailable' }]
          : [{ usage: { inputTokens: 100, outputTokens: 20 } }]
    }
  }));
  const mockSessionFetch = async (urlStr, init) => {
    const method = urlStr.split('/').pop();
    const body = JSON.parse(init?.body || '{}');
    rpcLog.push({ method, body });
    let payload = {};
    if (method === 'GetAllCascadeTrajectories') {
      payload = {
        trajectorySummaries: {
          [SID_A]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: fakeSteps.length,
            lastUserInputStepIndex: 25
          }
        }
      };
    } else if (method === 'GetCascadeTrajectorySteps') {
      payload = { steps: fakeSteps.slice(body.stepOffset || 0) };
    } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      payload = { generatorMetadata: fakeGm.slice(body.generatorMetadataOffset || 0) };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload
    };
  };

  const turnTail = await meterCollector.collectTurnState('http://127.0.0.1:41234', SID_A, {
    csrfToken: 'test-csrf',
    sessionFetch: mockSessionFetch,
    includeTailError: true,
    force: true
  });
  assert.ok(turnTail.tailFault);
  assert.equal(turnTail.tailFault.errorStep.text, 'HTTP 503 Service Unavailable');
  assert.equal(turnTail.tailFault.classification.kind, 'service_unavailable');
  assert.deepEqual(turnTail.tailFault.toolsSinceLastUser, ['view_file']);
  const stepCalls = rpcLog.filter((r) => r.method === 'GetCascadeTrajectorySteps');
  assert.equal(stepCalls.length, 1);
  assert.equal(stepCalls[0].body.stepOffset, 22);

  const turnNormal = await meterCollector.collectTurnState('http://127.0.0.1:41234', SID_A, {
    csrfToken: 'test-csrf',
    sessionFetch: mockSessionFetch,
    includeTailError: false
  });
  assert.equal(turnNormal.tailFault, undefined);

  const capturedCalls = [];
  const liveOrigin = 'http://127.0.0.1:41234';
  const liveSecret = 'test-live-secret';
  const liveHandler = createLiveRequestHandler({
    api: { origin: liveOrigin, origins: [liveOrigin] },
    secret: liveSecret,
    readCacheTtlMs: 2000,
    _collectTurnState: async (origin, id, opts) => {
      capturedCalls.push({ origin, id, opts });
      return {
        conversation: id,
        cascadeStatus: 'IDLE',
        tailFault: opts.includeTailError ? { ok: true } : undefined
      };
    }
  });
  const liveSrv = http.createServer(liveHandler);
  await new Promise((r) => liveSrv.listen(0, '127.0.0.1', r));
  const livePort = liveSrv.address().port;
  try {
    const postLive = (routePath, body) =>
      new Promise((resolve, reject) => {
        const payload = JSON.stringify(body);
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: livePort,
            path: routePath,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              Origin: liveOrigin,
              'X-AG-Context-Token': liveSecret
            }
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => {
              raw += c;
            });
            res.on('end', () => resolve(JSON.parse(raw)));
          }
        );
        req.on('error', reject);
        req.end(payload);
      });

    const r1 = await postLive('/turn-state', { id: SID_A, force: true, includeTailError: true });
    assert.equal(r1.ok, true);
    assert.ok(r1.data.tailFault);
    assert.equal(capturedCalls.length, 1);
    assert.equal(capturedCalls[0].opts.force, true);
    assert.equal(capturedCalls[0].opts.includeTailError, true);

    const r2 = await postLive('/turn-state', { id: SID_A, force: false, includeTailError: false });
    assert.equal(r2.ok, true);
    assert.equal(r2.data.tailFault, undefined);
    assert.equal(capturedCalls.length, 2);

    const rRec = await postLive('/session-recovery-action', {
      action: 'get_state',
      cascadeId: SID_A
    });
    assert.equal(rRec.ok, true);
  } finally {
    try {
      liveHandler.dispose?.();
    } catch {}
    await new Promise((r) => liveSrv.close(r));
  }

  let collectStepPhase = 1;
  const collectFetch = async (urlStr, init) => {
    const method = urlStr.split('/').pop();
    const body = JSON.parse(init?.body || '{}');
    let payload = {};
    if (method === 'GetAllCascadeTrajectories') {
      payload = {
        trajectorySummaries: {
          [SID_D]: {
            status:
              collectStepPhase === 1 ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 2,
            lastUserInputStepIndex: 0
          }
        }
      };
    } else if (method === 'GetCascadeTrajectory') {
      payload = {
        status: collectStepPhase === 1 ? 'CASCADE_RUN_STATUS_RUNNING' : 'CASCADE_RUN_STATUS_IDLE',
        numTotalSteps: 2,
        numTotalGeneratorMetadata: 1,
        trajectory: {}
      };
    } else if (method === 'GetCascadeTrajectorySteps') {
      const stepsPhase1 = [
        { userInput: { userResponse: 'hello' } },
        { plannerResponse: { response: 'working...' }, status: 'CORTEX_STEP_STATUS_RUNNING' }
      ];
      const stepsPhase2 = [
        { userInput: { userResponse: 'hello' } },
        {
          type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE',
          parts: [{ text: 'HTTP 503 Service Unavailable' }],
          status: 'CORTEX_STEP_STATUS_ERROR'
        }
      ];
      const list = collectStepPhase === 1 ? stepsPhase1 : stepsPhase2;
      payload = { steps: list.slice(body.stepOffset || 0) };
    } else if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      payload = {
        generatorMetadata: [
          {
            stepIndices: [1],
            chatModel:
              collectStepPhase === 1
                ? { model: 'gemini-4-argon', usage: { inputTokens: 100, outputTokens: 10 } }
                : {
                    model: 'gemini-4-argon',
                    retryInfos: [{ error: 'HTTP 503 Service Unavailable' }]
                  }
          }
        ]
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(payload),
      json: async () => payload
    };
  };
  const scan1 = await meterCollector.collect('http://127.0.0.1:41234', SID_D, {
    csrfToken: 'test-csrf',
    sessionFetch: collectFetch,
    force: true
  });
  assert.equal(scan1.session.currentError, null);
  collectStepPhase = 2;
  const scan2 = await meterCollector.collect('http://127.0.0.1:41234', SID_D, {
    csrfToken: 'test-csrf',
    sessionFetch: collectFetch,
    force: true
  });
  assert.ok(
    scan2.session.currentError,
    'in-place RUNNING -> ERROR with same numTotalSteps must not reuse stale running cache'
  );
  assert.equal(scan2.session.currentError.text, 'HTTP 503 Service Unavailable');
  assert.equal(scan2.latest?.errorClassification?.kind, 'service_unavailable');

  const sentPayloads = [];
  const sentCount = meterMain.broadcastLsHealthAlertToAllWindows(
    { kind: 'ls_rpc_unresponsive', cleared: false },
    [{ isDestroyed: () => false, send: (ch, p) => sentPayloads.push({ ch, p }) }]
  );
  assert.equal(sentCount, 1);
  assert.equal(sentPayloads[0].ch, 'context-meter:ls-health-alert');

  const decScript = modularInstaller.generateMainWorldDecoratorScript();
  const sandbox = { globalThis: null, console, Promise, Proxy, Reflect, WeakSet, WeakMap, Date };
  sandbox.globalThis = sandbox;
  const results = [];
  sandbox.__AG_METER_ON_SEND_MESSAGE__ = () => null;
  sandbox.__AG_METER_ON_SEND_RESULT__ = (id, ok, err, _val, cid) =>
    results.push({ id, ok, err: err?.message, cid });
  vm.runInNewContext(decScript, sandbox);
  const fakeClient = {
    async sendUserCascadeMessage() {
      throw new Error('Failed to fetch');
    }
  };
  const wrapped = sandbox.__JETSKI_LS_CLIENT_DECORATOR__(fakeClient);
  await assert.rejects(
    () => wrapped.sendUserCascadeMessage({ cascadeId: SID_A }),
    /Failed to fetch/
  );
  assert.equal(results.length, 1);
  assert.ok(results[0].id && results[0].id.startsWith('snd-'));
  assert.equal(results[0].ok, false);
  assert.equal(results[0].cid, SID_A);
});

test('Phase 1 & 2: SessionRecoveryCoordinator UUID guard, single-flight lease, shared budget, provider circuit, read-only empty_response_guard_state, OS notification + flashFrame, and Webhook redaction', async (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-recovery-coord-'));
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

  assert.equal(isValidCascadeUuid(SID_A), true);
  assert.equal(isValidCascadeUuid('../etc/passwd'), false);
  assert.equal(isValidCascadeUuid('not-a-uuid'), false);

  let fakeNow = 1_700_000_000_000;
  const shownNotifs = [];
  const sentNavs = [];
  const sentWebhooks = [];
  let winFocused = false;
  let winMinimized = true;
  let winFlashed = false;
  let winRestored = false;
  let winShown = false;
  const winFocusListeners = [];
  const fakeWin = {
    isDestroyed: () => false,
    isFocused: () => winFocused,
    isMinimized: () => winMinimized,
    isVisible: () => !winMinimized,
    restore() {
      winMinimized = false;
      winRestored = true;
    },
    show() {
      winShown = true;
    },
    focus() {
      winFocused = true;
      for (const fn of winFocusListeners.splice(0)) fn();
    },
    flashFrame(flag) {
      winFlashed = Boolean(flag);
    },
    once(ev, fn) {
      if (ev === 'focus') winFocusListeners.push(fn);
    },
    webContents: {
      id: 101,
      isDestroyed: () => false,
      send(ch, payload) {
        sentNavs.push({ ch, payload });
      }
    }
  };
  class MockNotification {
    static isSupported() {
      return true;
    }
    constructor(opts) {
      this.opts = opts;
      this._handlers = new Map();
    }
    on(ev, fn) {
      this._handlers.set(ev, fn);
    }
    show() {
      shownNotifs.push(this);
    }
    triggerClick() {
      this._handlers.get('click')?.();
    }
  }

  const coord = createSessionRecoveryCoordinator({
    now: () => fakeNow,
    homeDir: tmpHome,
    NotificationCtor: MockNotification,
    getWindows: () => [fakeWin],
    loadWebhookConfig: () => ({
      enabled: true,
      provider: 'generic',
      url: 'https://hooks.example.com/webhook/secret-token',
      events: { sessionError: true }
    }),
    sendWebhook: async (cfg, ev) => {
      sentWebhooks.push({ cfg, ev });
      return { ok: true, skipped: false };
    }
  });

  assert.equal(
    (await coord.handleAction({ action: 'report_fault', cascadeId: '../bad' })).ok,
    false
  );
  assert.equal(
    (await coord.handleAction({ action: 'acquire_lease', cascadeId: 'bad-id' })).ok,
    false
  );

  const rep = await coord.reportFault(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      errorKind: 'network_error',
      modelOrPool: 'Gemini 4 D:\\Users\\secret\\key.pem sk-proj-abcdef1234567890',
      retryAttempts: 1,
      reason: 'MUST_NOT_LEAK_FREE_TEXT D:\\secret\\keys.txt',
      firstUserMessage: 'MY_PRIVATE_PROMPT'
    },
    { wcId: 101 }
  );
  assert.equal(rep.ok, true);
  assert.equal(rep.deduped, false);
  assert.equal(shownNotifs.length, 1);
  assert.doesNotMatch(shownNotifs[0].opts.body, /key\.pem|sk-proj-|Users/i);
  assert.equal(winFlashed, true);
  assert.equal(sentWebhooks.length, 1);
  assert.equal(sentWebhooks[0].ev.event, 'session_error');
  assert.equal(sentWebhooks[0].ev.sessionShortId, SID_A.slice(0, 8));
  assert.equal(sentWebhooks[0].ev.reason, undefined);

  const repDup = await coord.reportFault(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      errorKind: 'network_error'
    },
    { wcId: 101 }
  );
  assert.equal(repDup.deduped, true);
  assert.equal(shownNotifs.length, 1);

  shownNotifs[0].triggerClick();
  assert.equal(winRestored, true);
  assert.equal(winShown, true);
  assert.equal(winFocused, true);
  assert.equal(winFlashed, false);
  assert.ok(
    sentNavs.some(
      (m) =>
        m.ch === 'context-meter:session-recovery-event' &&
        m.payload.type === 'navigate' &&
        m.payload.cascadeId === SID_A
    )
  );

  const lease1 = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u5:s6:e6',
      providerKey: 'google:gemini',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 101 }
  );
  assert.equal(lease1.acquired, true);
  assert.equal(lease1.attempt, 1);
  assert.equal(lease1.maxFrontendRetries, 2);

  const lease2 = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u5:s6:e6',
      providerKey: 'google:gemini',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 202 }
  );
  assert.equal(lease2.acquired, false);
  assert.equal(lease2.reason, 'lease_held');
  assert.equal(lease2.attempt, 1);
  assert.equal(lease2.maxFrontendRetries, 2);

  coord.releaseRetryLease({ cascadeId: SID_A, leaseId: lease1.leaseId, outcome: 'failed' });
  const leaseBudgetZero = coord.acquireRetryLease(
    {
      cascadeId: SID_B,
      turnAnchor: 'u1:s2:e2',
      providerKey: 'google:gemini',
      hostRetryCount: 3,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 101 }
  );
  assert.equal(leaseBudgetZero.acquired, false);
  assert.equal(leaseBudgetZero.reason, 'retry_budget_exhausted');

  for (let i = 0; i < 2; i += 1) {
    const l = coord.acquireRetryLease(
      {
        cascadeId: SID_B,
        turnAnchor: `u${i + 10}:s1:e1`,
        providerKey: 'google:gemini',
        hostRetryCount: 0,
        windowFocused: true,
        isBackgroundSession: false
      },
      { wcId: 101 }
    );
    assert.equal(l.acquired, true);
    coord.releaseRetryLease({ cascadeId: SID_B, leaseId: l.leaseId, outcome: 'failed' });
  }
  const blockedByCircuit = coord.acquireRetryLease(
    {
      cascadeId: SID_B,
      turnAnchor: 'u99:s1:e1',
      providerKey: 'google:gemini',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 101 }
  );
  assert.equal(blockedByCircuit.acquired, false);
  assert.equal(blockedByCircuit.reason, 'provider_circuit_open');

  coord.resetProviderCircuit({ providerKey: 'google:gemini' });
  const afterReset = coord.acquireRetryLease(
    {
      cascadeId: SID_B,
      turnAnchor: 'u99:s1:e1',
      providerKey: 'google:gemini',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 101 }
  );
  assert.equal(afterReset.acquired, true);
  coord.releaseRetryLease({ cascadeId: SID_B, leaseId: afterReset.leaseId, outcome: 'succeeded' });

  const logsDir = path.join(
    tmpHome,
    '.gemini',
    'antigravity',
    'brain',
    SID_C,
    '.system_generated',
    'logs'
  );
  fs.mkdirSync(logsDir, { recursive: true });
  const stateFile = path.join(logsDir, 'empty_response_guard_state.json');
  const origContent = JSON.stringify({
    last_recovered_at: Math.floor(fakeNow / 1000) - 10,
    sessions: { [SID_C]: { last_recovered_at: Math.floor(fakeNow / 1000) - 10 } }
  });
  fs.writeFileSync(stateFile, origContent, 'utf8');
  const guardCheck = inspectEmptyResponseGuardStateSync(SID_C, {
    homeDir: tmpHome,
    nowMs: fakeNow
  });
  assert.equal(guardCheck.found, true);
  assert.equal(guardCheck.recentlyRecovered, true);

  const deniedByGuard = coord.acquireRetryLease(
    {
      cascadeId: SID_C,
      turnAnchor: 'u1:s2:e2',
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 101 }
  );
  assert.equal(deniedByGuard.acquired, false);
  assert.equal(deniedByGuard.reason, 'empty_response_guard_active');
  assert.equal(
    fs.readFileSync(stateFile, 'utf8'),
    origContent,
    'must never write to empty_response_guard_state.json'
  );
});

test('Phase 1: meter-webhook session_error strict enum redaction + multi-drive/UNC/POSIX path and secret scrubbing', async () => {
  const safe = meterWebhook.buildSafeWebhookEventPayload({
    event: 'session_error',
    errorKind: 'network_error',
    modelOrPool:
      'Custom D:\\Users\\alice\\key.pem \\\\corp-nas\\share\\doc.txt /srv/secrets/app.env sk-proj-abcdef1234567890',
    retryAttempts: 2,
    cascadeId: SID_A,
    reason: 'RAW_RENDERER_FREE_TEXT_MUST_BE_DROPPED',
    firstUserMessage: 'SECRET_USER_PROMPT_MUST_BE_DROPPED'
  });
  assert.equal(safe.event, 'session_error');
  assert.equal(safe.reason, null);
  assert.equal(safe.sessionError.errorKind, 'network_error');
  assert.equal(safe.sessionError.sessionShortId, SID_A.slice(0, 8));
  assert.equal(safe.sessionError.retryAttempts, 2);
  const serialized = JSON.stringify(safe);
  assert.doesNotMatch(serialized, /RAW_RENDERER_FREE_TEXT/);
  assert.doesNotMatch(serialized, /SECRET_USER_PROMPT/);
  assert.doesNotMatch(serialized, /alice|corp-nas|secrets|sk-proj-/i);

  const summary = meterWebhook.formatHumanSummary(safe);
  assert.match(summary.title, /会话请求异常中断/);
  assert.match(summary.text, /网络故障/);
  assert.match(summary.text, new RegExp(SID_A.slice(0, 8)));

  const safeUnknown = meterWebhook.buildSafeWebhookEventPayload({
    event: 'session_error',
    errorKind: 'arbitrary_injected_text',
    cascadeId: SID_A
  });
  assert.equal(safeUnknown.sessionError.errorKind, 'unknown');

  const skipRes = await meterWebhook.sendWebhookNotification(
    {
      enabled: true,
      provider: 'generic',
      url: 'http://127.0.0.1:19999/hook',
      events: { sessionError: false }
    },
    {
      event: 'session_error',
      errorKind: 'network_error',
      cascadeId: SID_A
    }
  );
  assert.equal(skipRes.ok, true);
  assert.equal(skipRes.skipped, true);
  assert.equal(skipRes.reason, 'event_disabled');
});

test('Phase 1: unified Top-Layer alert stack priority (LS Watchdog > Request Error), R25-11 Escape yield & stopPropagation, and theme sync', () => {
  const { doc, win, makeEl } = createFakeDom();
  const prevBtn = makeEl('button');
  let restoredFocus = false;
  prevBtn.focus = () => {
    restoredFocus = true;
  };
  doc.activeElement = prevBtn;

  const seEl = AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Request failed',
      detail: 'Network timeout',
      canRetry: true
    },
    {
      document: doc,
      onRetryNow: () => {}
    }
  );
  const lsEl = AGUiFeedback.showLsHealthAlertBanner(
    {
      kind: 'ls_rpc_unresponsive',
      cleared: false
    },
    {
      document: doc,
      onRestart: async () => ({ ok: true })
    }
  );

  const stack = doc.getElementById('ag-top-alert-stack');
  assert.ok(stack);
  assert.equal(stack.getAttribute('popover'), 'manual');
  assert.equal(stack._popoverOpen, true);
  assert.equal(stack.children[0].id, 'ag-ls-health-alert-region');
  assert.equal(stack.children[1].id, 'ag-session-error-alert');
  assert.equal(AGUiFeedback.getTopAlertStackState(doc).topPriorityKind, 'ls_watchdog');

  doc.documentElement.setAttribute('data-ag-popover-tone', 'light');
  win.dispatchEvent({ type: 'ag-host-theme-palette-change' });
  assert.equal(stack.getAttribute('data-theme'), 'light');
  assert.equal(lsEl.getAttribute('data-theme'), 'light');
  assert.equal(seEl.getAttribute('data-theme'), 'light');

  const modalEl = makeEl('div');
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  doc.body.appendChild(modalEl);
  const escYieldModal = doc.dispatchKeydown('Escape');
  assert.equal(lsEl.hidden, false);
  assert.equal(seEl.hidden, false);
  assert.equal(escYieldModal.defaultPrevented, false);
  assert.equal(escYieldModal.stopped, false);
  modalEl.hidden = true;

  const extInput = makeEl('input');
  doc.body.appendChild(extInput);
  doc.activeElement = extInput;
  const escYieldInput = doc.dispatchKeydown('Escape');
  assert.equal(lsEl.hidden, false);
  assert.equal(seEl.hidden, false);
  assert.equal(escYieldInput.defaultPrevented, false);
  doc.activeElement = prevBtn;

  const esc1 = doc.dispatchKeydown('Escape');
  assert.equal(lsEl.hidden, true);
  assert.equal(seEl.hidden, false);
  assert.equal(stack.hidden, false);
  assert.equal(esc1.defaultPrevented, true);
  assert.equal(esc1.stopped, true);

  doc.activeElement = seEl.querySelector('[data-testid="ag-session-error-dismiss-btn"]');
  const esc2 = doc.dispatchKeydown('Escape');
  assert.equal(seEl.hidden, true);
  assert.equal(stack.hidden, true);
  assert.equal(stack._popoverOpen, false);
  assert.equal(restoredFocus, true);
  assert.equal(esc2.defaultPrevented, true);
  assert.equal(esc2.stopped, true);
});

test('Phase 1 & 2: session-error-recovery state machine — edge probes, mass-exit breaker, fail-closed eligibility, atomic pre-click gate, background alert-only, and dispose cleanup', async () => {
  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const retryBtn = makeEl('button');
  retryBtn.setAttribute('data-testid', 'retry-turn-btn');
  retryBtn.textContent = 'Retry';
  let retryClicks = 0;
  retryBtn.addEventListener('click', () => {
    retryClicks += 1;
  });
  convView.appendChild(retryBtn);
  const composer = makeEl('textarea');
  composer.setAttribute('data-testid', 'composer-input');
  composer.value = '';
  convView.appendChild(composer);
  doc.body.appendChild(convView);

  let nowMs = 500000;
  let routeSid = SID_A;
  let domAligned = true;
  let turnAnchorNow = 'u1:s2:e2';
  let activeModelEndpoint = '';
  let online = true;
  const pendingTimers = [];
  const recoveryActions = [];
  const lsHealthCalls = [];
  const navigated = [];

  const ctrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = pendingTimers.length + 1;
      pendingTimers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = pendingTimers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 999,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    isOnline: () => online,
    getActiveModelEndpoint: () => activeModelEndpoint,
    getCurrentRoute: () => routeSid,
    getDomScope: () => ({ aligned: domAligned }),
    getCurrentTurnAnchor: () => turnAnchorNow,
    navigateToConversation: (sid) => navigated.push(sid),
    getTurnState: async (sid) => ({
      conversation: sid,
      cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
      numTotalSteps: 2,
      tailFault: {
        lastUserStepIndex: 1,
        errorStep: { index: 2, text: 'HTTP 503 Service Unavailable', timestampMs: nowMs - 1000 },
        toolsSinceLastUser: ['view_file'],
        hasRecoveryGuardTag: false,
        isSubagent: false,
        isArchived: false,
        isQuotaProbe: false
      }
    }),
    invokeRecoveryAction: async (payload) => {
      recoveryActions.push(payload);
      if (payload.action === 'acquire_lease') {
        return { ok: true, acquired: true, leaseId: 'lease-1', attempt: 1, maxFrontendRetries: 2 };
      }
      return { ok: true };
    },
    checkLsHealth: async (payload) => {
      lsHealthCalls.push(payload);
      return { ok: true };
    }
  });

  composer.value = 'user typing...';
  assert.equal(
    ctrl.checkAtomicPreClickGate(SID_A, turnAnchorNow).reason,
    'composer_active_or_nonempty'
  );
  composer.value = '';
  doc.activeElement = composer;
  assert.equal(
    ctrl.checkAtomicPreClickGate(SID_A, turnAnchorNow).reason,
    'composer_active_or_nonempty'
  );
  doc.activeElement = null;
  domAligned = false;
  assert.equal(ctrl.checkAtomicPreClickGate(SID_A, turnAnchorNow).reason, 'dom_scope_unaligned');
  domAligned = true;
  assert.equal(
    ctrl.checkAtomicPreClickGate(SID_A, 'different-anchor').reason,
    'turn_anchor_changed'
  );
  assert.equal(ctrl.checkAtomicPreClickGate(SID_A, turnAnchorNow).ok, true);

  const mutFault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs,
    liveTransition: true
  });
  const mutRes = await ctrl.handleLiveSessionFault(SID_A, mutFault, {
    turnAnchor: 'u1:s3:e3',
    toolsSinceLastUser: ['view_file', 'run_command']
  });
  assert.equal(mutRes.mode, 'alert_only');
  assert.equal(mutRes.reason, 'mutating_or_unknown_tool_executed');

  online = false;
  const offCloud = await ctrl.handleLiveSessionFault(SID_A, mutFault, {
    turnAnchor: 'u2:s4:e4',
    toolsSinceLastUser: []
  });
  assert.equal(offCloud.mode, 'alert_only');
  assert.equal(offCloud.reason, 'offline');

  activeModelEndpoint = 'http://127.0.0.1:11434/v1';
  const offLocal = await ctrl.handleLiveSessionFault(SID_A, mutFault, {
    turnAnchor: 'u3:s5:e5',
    toolsSinceLastUser: []
  });
  assert.equal(offLocal.mode, 'auto_retry_scheduled');
  assert.ok(ctrl.getRetryStatusForSession(SID_A).retryCountdownSec >= 4);
  online = true;
  activeModelEndpoint = '';

  turnAnchorNow = 'u3:s5:e5';
  const execTimer = pendingTimers.find((t) => !t.cleared);
  assert.ok(execTimer);
  await execTimer.fn();
  assert.equal(retryClicks, 1);

  const bgRes = await ctrl.handleLiveSessionFault(SID_B, mutFault, {
    turnAnchor: 'u1:s2:e2',
    toolsSinceLastUser: []
  });
  assert.equal(bgRes.mode, 'alert_only');
  assert.equal(bgRes.reason, 'background_session_alert_only');

  ctrl.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A, SID_B, SID_C, SID_D]),
    cancelingIds: new Set(),
    archivedIds: new Set()
  });
  const massOut = ctrl.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set(),
    cancelingIds: new Set(),
    archivedIds: new Set()
  });
  assert.equal(massOut.massExitTripped, true);

  win.dispatchEvent({ type: 'ag:ls-hot-restart-before' });
  assert.equal(ctrl.isPlannedLsRestartActive(nowMs), true);
  const silenced = await ctrl.onSendRpcFailure({
    dispatchId: 'd1',
    cascadeId: SID_A,
    error: new Error('Failed to fetch')
  });
  assert.equal(silenced.handled, false);

  ctrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: '../invalid' });
  ctrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: SID_B });
  assert.deepEqual(navigated, [SID_B]);

  ctrl.dispose();

  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: meterCore.classifyRequestError('HTTP 429 Too Many Requests, retry in 90s'),
      toolsSinceLastUser: []
    }).reason,
    'non_retryable_rate_limited'
  );
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: meterCore.classifyRequestError('HTTP 429 Too Many Requests, retry in 15s'),
      toolsSinceLastUser: ['view_file', 'grep_search']
    }).reason,
    'non_retryable_rate_limited'
  );
  assert.equal(Object.hasOwn(sessionRecoveryRenderer, 'probeNativeHostLsRetryMethod'), false);

  const nativeCalls = [];
  const fgTimers = [];
  const fgLsHealth = [];
  let fgClicks = 0;
  const fgDocBundle = createFakeDom();
  const fgConv = fgDocBundle.makeEl('div');
  fgConv.setAttribute('data-testid', 'conversation-view');
  const fgRetryBtn = fgDocBundle.makeEl('button');
  fgRetryBtn.setAttribute('data-testid', 'retry-turn-btn');
  fgRetryBtn.textContent = 'Retry';
  fgRetryBtn.addEventListener('click', () => {
    fgClicks += 1;
  });
  fgConv.appendChild(fgRetryBtn);
  fgDocBundle.doc.body.appendChild(fgConv);

  const fgCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: fgDocBundle.win,
    document: fgDocBundle.doc,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = fgTimers.length + 1;
      fgTimers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = fgTimers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 888,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getHostLsClient: () => ({
      retryCascadeStep: async ({ cascadeId }) => {
        nativeCalls.push(cascadeId);
      },
      resumeCascade: async ({ cascadeId }) => {
        nativeCalls.push(cascadeId);
      }
    }),
    getTurnState: async (sid) => ({
      conversation: sid,
      cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
      numTotalSteps: 2,
      tailFault: {
        lastUserStepIndex: 1,
        errorStep: { index: 2, text: 'ECONNABORTED connection aborted' }
      }
    }),
    invokeRecoveryAction: async (p) =>
      p.action === 'acquire_lease'
        ? {
            ok: true,
            acquired: true,
            leaseId: `fg-${fgClicks + 1}`,
            attempt: fgClicks + 1,
            maxFrontendRetries: 2
          }
        : { ok: true },
    checkLsHealth: async (p) => {
      fgLsHealth.push(p);
      return { ok: true };
    }
  });

  const abortErr = new Error('The user aborted a request');
  abortErr.name = 'AbortError';
  assert.equal(
    (await fgCtrl.onSendRpcFailure({ dispatchId: 'd-ab', cascadeId: SID_B, error: abortErr }))
      .reason,
    'user_canceled'
  );

  const bgNoRpc = await fgCtrl.onSendRpcFailure({
    dispatchId: 'd-bg-1',
    cascadeId: SID_B,
    error: new Error('ECONNABORTED connection aborted')
  });
  assert.equal(bgNoRpc.mode, 'alert_only');
  assert.equal(bgNoRpc.reason, 'background_session_alert_only');
  assert.equal(nativeCalls.length, 0);

  const fgSched1 = await fgCtrl.onSendRpcFailure({
    dispatchId: 'd-net-1',
    cascadeId: SID_A,
    error: new Error('ECONNABORTED connection aborted')
  });
  assert.equal(fgSched1.mode, 'auto_retry_scheduled');
  await fgTimers[0].fn();
  assert.equal(fgClicks, 1);
  assert.equal(nativeCalls.length, 0);
  await fgTimers[1].fn();

  const fgSched2 = await fgCtrl.onSendRpcFailure({
    dispatchId: 'd-net-2',
    cascadeId: SID_A,
    error: new Error('ECONNABORTED connection aborted')
  });
  assert.equal(fgSched2.mode, 'auto_retry_scheduled');
  await fgTimers[2].fn();
  assert.equal(fgClicks, 2);
  await fgTimers[3].fn();
  assert.equal(fgLsHealth.length, 1);
  assert.equal(fgLsHealth[0].cascadeId, SID_A);
  assert.equal(fgLsHealth[0].reason, 'consecutive_retry_timeout');
  fgCtrl.dispose();
});

test('Phase 2: IDE bridge supports /session-recovery-action and /turn-state options; IDE bundle excludes session-error-recovery and stays under 7.6 MiB', async (t) => {
  assert.equal(IDE_EXCLUDED_RENDERER_MODULES.has('session-error-recovery.js'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-ide-bundle-budget-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const ideTarget = path.join(tmpDir, 'meter-renderer.ide.js');
  const built = buildRenderer({ target: 'ide', targetFile: ideTarget });
  assert.ok(built.bytes < 7.6 * 1024 * 1024, `IDE bundle must stay < 7.6 MiB, got ${built.bytes}`);
  const ideSrc = fs.readFileSync(ideTarget, 'utf8');
  assert.ok(
    !ideSrc.includes('createSessionErrorRecoveryController'),
    'IDE bundle must exclude session-error-recovery.js'
  );

  let seenTurnOpts = null;
  const bridge = createIdeBridge({
    discoverEndpoints: async () => ['http://127.0.0.1:41234'],
    collectTurnState: async (_origin, id, opts) => {
      seenTurnOpts = opts;
      return {
        conversation: id,
        cascadeStatus: 'IDLE',
        tailFault: opts?.includeTailError ? { ok: true } : undefined
      };
    }
  });
  const turnRes = await bridge.dispatch('/turn-state', {
    id: SID_A,
    force: true,
    includeTailError: true
  });
  assert.equal(turnRes.ok, true);
  assert.equal(seenTurnOpts.force, true);
  assert.equal(seenTurnOpts.includeTailError, true);

  const recRes = await bridge.dispatch('/session-recovery-action', {
    action: 'get_state',
    cascadeId: SID_A
  });
  assert.equal(recRes.ok, true);
  bridge.dispose();
});

test('Review hardening regressions: classification edge cases, fail-closed tail truncation, same-turn recovery, BaseWindow focus, own-retry lease safety, and main.js wiring', async (t) => {
  assert.equal(
    meterCore.classifyRequestError(
      'The connection was aborted by the software in your host machine'
    ).kind,
    'network_error'
  );
  assert.equal(
    meterCore.classifyRequestError('ECONNABORTED: stream aborted').kind,
    'network_error'
  );
  assert.equal(
    meterCore.classifyRequestError('The model is overloaded. Please try again later.').kind,
    'service_unavailable'
  );
  assert.equal(
    meterCore.classifyRequestError('The model is overloaded. Please try again later.').retryability,
    'auto_retryable'
  );

  const rlMs = meterCore.classifyRequestError('HTTP 429 Too Many Requests: retry in 500ms');
  assert.equal(rlMs.kind, 'rate_limited');
  assert.equal(rlMs.retryAfterSec, 0.5);
  assert.equal(rlMs.suggestedBackoffMs, 1000);
  assert.equal(rlMs.retryability, 'non_retryable');
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: rlMs,
      toolsSinceLastUser: []
    }).reason,
    'non_retryable_rate_limited'
  );

  const rlMin = meterCore.classifyRequestError('HTTP 429 Too Many Requests: retry in 2 minutes');
  assert.equal(rlMin.kind, 'rate_limited');
  assert.equal(rlMin.retryAfterSec, 120);
  assert.equal(rlMin.retryability, 'non_retryable');
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: rlMin,
      toolsSinceLastUser: []
    }).reason,
    'non_retryable_rate_limited'
  );

  const toolWithErrMsg = meterCore.analyzeSteps([
    { userInput: { userResponse: 'run build' } },
    {
      type: 'CORTEX_STEP_TYPE_RUN_COMMAND',
      runCommand: { commandLine: 'npm run build', output: 'fail' },
      errorMessage: 'Command exited with code 1'
    }
  ]);
  assert.equal(toolWithErrMsg.currentError, null);
  assert.equal(toolWithErrMsg.compositionSubgroups.toolCount, 1);

  const sumWithStep = meterCore.summarize({
    stepIndices: [7],
    chatModel: { model: 'gemini-4-argon', retryInfos: [{ error: 'HTTP 503 Service Unavailable' }] }
  });
  assert.equal(sumWithStep.stepIndex, 7);

  const truncFault = meterCollector.extractTurnStateTailFault({
    stepOffset: 17,
    summaryEntry: { lastUserInputStepIndex: 10 },
    tailSteps: [
      { viewFile: { absolutePathUri: 'file:///a.js' } },
      { type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', parts: [{ text: 'HTTP 503 Service Unavailable' }] }
    ],
    tailGm: []
  });
  assert.equal(truncFault.toolsTruncated, true);
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: truncFault.classification,
      toolsSinceLastUser: truncFault.toolsSinceLastUser,
      toolsTruncated: truncFault.toolsTruncated
    }).reason,
    'turn_tools_unverified'
  );

  const recoveredTail = meterCollector.extractTurnStateTailFault({
    stepOffset: 20,
    summaryEntry: { lastUserInputStepIndex: 20 },
    tailSteps: [
      { userInput: { userResponse: 'retry test' } },
      { type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', parts: [{ text: 'HTTP 503 Service Unavailable' }] },
      { plannerResponse: { response: 'All good now!' } }
    ],
    tailGm: [
      {
        stepIndices: [21],
        chatModel: { model: 'gemini-4', retryInfos: [{ error: 'HTTP 503 Service Unavailable' }] }
      },
      {
        stepIndices: [22],
        chatModel: { model: 'gemini-4', usage: { inputTokens: 200, outputTokens: 50 } }
      }
    ]
  });
  assert.equal(recoveredTail.errorStep, null);
  assert.equal(recoveredTail.latestGmError, null);
  assert.equal(recoveredTail.classification, null);

  const verbositySeen = [];
  const fallbackTurn = await meterCollector.collectTurnState('http://127.0.0.1:41234', SID_B, {
    csrfToken: 'test-csrf',
    includeTailError: true,
    force: true,
    sessionFetch: async (urlStr, init) => {
      const method = urlStr.split('/').pop();
      const body = JSON.parse(init?.body || '{}');
      if (method === 'GetCascadeTrajectorySteps') {
        verbositySeen.push(body.trajectoryVerbosity);
        if (body.trajectoryVerbosity === 3) {
          return {
            ok: false,
            status: 400,
            text: async () => 'verbosity unsupported',
            json: async () => ({})
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ steps: [{ userInput: { userResponse: 'hi' } }] }),
          json: async () => ({ steps: [{ userInput: { userResponse: 'hi' } }] })
        };
      }
      const payload =
        method === 'GetAllCascadeTrajectories'
          ? {
              trajectorySummaries: {
                [SID_B]: {
                  status: 'CASCADE_RUN_STATUS_IDLE',
                  stepCount: 1,
                  lastUserInputStepIndex: 0
                }
              }
            }
          : { generatorMetadata: [] };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(payload),
        json: async () => payload
      };
    }
  });
  assert.deepEqual(verbositySeen, [3, 1]);
  assert.equal(fallbackTurn.numTotalSteps, 1);
  assert.equal(fallbackTurn.tailFault.toolsTruncated, true);

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-guard-isolation-'));
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));
  const logsDirA = path.join(
    tmpHome,
    '.gemini',
    'antigravity',
    'brain',
    SID_A,
    '.system_generated',
    'logs'
  );
  fs.mkdirSync(logsDirA, { recursive: true });
  const nowSec = Math.floor(Date.now() / 1000);
  fs.writeFileSync(
    path.join(logsDirA, 'empty_response_guard_state.json'),
    JSON.stringify({
      last_recovered_at: nowSec - 5,
      sessions: { [SID_B]: { last_recovered_at: nowSec - 5 } }
    }),
    'utf8'
  );
  const isolatedRes = inspectEmptyResponseGuardStateSync(SID_A, {
    homeDir: tmpHome,
    nowMs: nowSec * 1000
  });
  assert.equal(isolatedRes.found, false);
  assert.equal(isolatedRes.recentlyRecovered, false);

  const baseNavs = [];
  const fakeBaseWin = {
    isDestroyed: () => false,
    isMinimized: () => false,
    isFocused: () => false,
    isVisible: () => true,
    show() {},
    focus() {},
    flashFrame() {},
    once() {},
    contentView: {
      children: [
        {
          webContents: {
            id: 777,
            isDestroyed: () => false,
            send: (ch, payload) => baseNavs.push({ ch, payload })
          }
        }
      ]
    }
  };
  const baseCoord = createSessionRecoveryCoordinator({
    getWindows: () => [fakeBaseWin]
  });
  assert.equal(baseCoord.focusAndNavigateToCascade(SID_A, 777), true);
  assert.equal(baseNavs.length, 1);
  assert.equal(baseNavs[0].payload.cascadeId, SID_A);
  assert.equal(baseCoord.focusAndNavigateToCascade(SID_A, 999), false);
  assert.equal(baseNavs.length, 1);

  const scrubbed = meterWebhook.scrubSensitiveText(
    'file:///D:/secret/k.pem /app/config/.env GOCSPX-abc123xyz987 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig xoxb-1234567890-abcdef',
    300
  );
  assert.equal(
    scrubbed,
    '[REDACTED_PATH] [REDACTED_PATH] [REDACTED_SECRET] [REDACTED_JWT] [REDACTED_SECRET]'
  );
  assert.doesNotMatch(scrubbed, /k\.pem|\.env|abc123xyz987|GOCSPX-|eyJhbGci|xoxb-/i);

  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const codeBlock = makeEl('pre');
  const fakeCodeBtn = makeEl('button');
  fakeCodeBtn.textContent = 'Retry';
  codeBlock.appendChild(fakeCodeBtn);
  convView.appendChild(codeBlock);

  const zhRetryBtn = makeEl('button');
  zhRetryBtn.textContent = '重试';
  let zhClicks = 0;
  zhRetryBtn.addEventListener('click', () => {
    zhClicks += 1;
    ctrl2.onUserSentMessage(SID_A);
  });
  convView.appendChild(zhRetryBtn);
  doc.body.appendChild(convView);

  assert.equal(sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win), zhRetryBtn);

  let tNow = 800000;
  let routeNow = SID_A;
  let probeFaultActive = true;
  const timers2 = [];
  const coord2 = createSessionRecoveryCoordinator({
    now: () => tNow,
    getWindows: () => []
  });
  const ctrl2 = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => tNow,
    setTimeout: (fn, ms) => {
      const id = timers2.length + 1;
      timers2.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const found = timers2.find((x) => x.id === id);
      if (found) found.cleared = true;
    },
    setInterval: () => 555,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => routeNow,
    getCurrentTurnAnchor: () => 'u1:s2',
    getTurnState: async (sid) => ({
      conversation: sid,
      cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
      numTotalSteps: 2,
      tailFault: probeFaultActive
        ? {
            lastUserStepIndex: 1,
            errorStep: { index: 2, text: 'HTTP 503 Service Unavailable', timestampMs: tNow - 500 },
            toolsSinceLastUser: [],
            toolsTruncated: false
          }
        : {
            lastUserStepIndex: 1,
            errorStep: null,
            latestGmError: null,
            toolsSinceLastUser: [],
            toolsTruncated: false
          }
    }),
    invokeRecoveryAction: async (payload) => coord2.handleAction(payload, { wcId: 1 })
  });

  ctrl2.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A.toUpperCase()])
  });
  const stayRunning = ctrl2.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A.toUpperCase()])
  });
  assert.deepEqual(stayRunning.exited, []);

  routeNow = '';
  const homeFault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs: tNow,
    liveTransition: true
  });
  const homeRes = await ctrl2.handleLiveSessionFault(SID_B, homeFault, {
    turnAnchor: 'u0:s1:e1',
    toolsSinceLastUser: []
  });
  assert.equal(homeRes.mode, 'alert_only');
  assert.equal(homeRes.reason, 'background_session_alert_only');

  routeNow = SID_A;
  const sched1 = await ctrl2.onSendRpcFailure({
    dispatchId: 'd-own-1',
    cascadeId: SID_A,
    error: new Error('HTTP 503 Service Unavailable')
  });
  assert.equal(sched1.mode, 'auto_retry_scheduled');
  assert.equal(sched1.attempt, 1);
  const firstDelay = sched1.delayMs;

  await timers2[0].fn();
  assert.equal(zhClicks, 1);
  assert.equal(
    coord2.getState({ cascadeId: SID_A }).activeLease?.attempt,
    1,
    'own retry dispatch must preserve active lease'
  );

  ctrl2.observeHostTrajectoryTick({ hasHostStore: true, runningIds: new Set([SID_A]) });
  assert.equal(
    coord2.getState({ cascadeId: SID_A }).activeLease?.attempt,
    1,
    'RUNNING start must not prematurely release lease'
  );

  tNow += 1500;
  ctrl2.observeHostTrajectoryTick({ hasHostStore: true, runningIds: new Set() });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const stAfterFail = coord2.getState({ cascadeId: SID_A, providerKey: 'default' });
  assert.equal(stAfterFail.providerCircuit.consecutiveFailures, 1);
  assert.equal(stAfterFail.activeLease?.attempt, 2);
  const attempt2Timer = timers2.find((x) => !x.cleared && x.ms > firstDelay);
  assert.ok(
    attempt2Timer && attempt2Timer.ms >= firstDelay * 2,
    `attempt 2 delay (${attempt2Timer?.ms}) should scale >= 2x attempt 1 (${firstDelay})`
  );

  await attempt2Timer.fn();
  assert.equal(zhClicks, 2);
  probeFaultActive = false;
  ctrl2.observeHostTrajectoryTick({ hasHostStore: true, runningIds: new Set([SID_A]) });
  ctrl2.observeHostTrajectoryTick({ hasHostStore: true, runningIds: new Set() });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const stAfterSuccess = coord2.getState({ cascadeId: SID_A, providerKey: 'default' });
  assert.equal(stAfterSuccess.activeLease, null);
  assert.equal(stAfterSuccess.providerCircuit.consecutiveFailures, 0);
  ctrl2.dispose();

  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  const glueMatch = mainSrc.match(
    /\/\/\s*@ag-ide-exclude-start:session-error-recovery\r?\n([\s\S]*?)\/\/\s*@ag-ide-exclude-end:session-error-recovery/
  );
  assert.ok(glueMatch, 'session-error-recovery glue block must exist in src/renderer/main.js');
  const glueLines = glueMatch[1].trim().split(/\r?\n/).length;
  assert.ok(glueLines < 40, `main.js glue must stay < 40 lines, got ${glueLines}`);
  assert.match(glueMatch[1], /SIDEBAR_STATUS_MOD\?\.navigateToConversation/);
  assert.doesNotMatch(glueMatch[1], /[^.]navigateToConversation\?\./);
  assert.match(glueMatch[1], /getActiveModelEndpoint:/);
  assert.match(glueMatch[1], /getCurrentTurnAnchor:/);
  assert.match(glueMatch[1], /hasKnownSession:/);
  assert.match(glueMatch[1], /activeAccountEmail/);
  assert.doesNotMatch(glueMatch[1], /state\.planStatus/);
  assert.match(
    glueMatch[1],
    /isAutoRetryEnabled:\s*\(\)\s*=>\s*autoRetryOnTransientError\s*===\s*true/
  );
  const tickIdx = mainSrc.indexOf('function tick()');
  const observeIdx = mainSrc.indexOf(
    'sessionErrorRecoveryCtrl.observeHostTrajectoryTick(',
    tickIdx
  );
  assert.ok(
    tickIdx > 0 && observeIdx > tickIdx,
    'observeHostTrajectoryTick must run inside tick()'
  );
  const betweenTickAndObserve = mainSrc.slice(tickIdx, observeIdx);
  assert.match(
    betweenTickAndObserve,
    /if\s*\(autoSessionStatusEnabled && id === prevRoute\)\s*\{\s*try\s*\{\s*reconcileAutoSessionStatuses\(\);\s*\}\s*catch\s*\{\s*\}\s*\}\s*\}/,
    'observeHostTrajectoryTick must run after closing the !document.hidden / autoSessionStatusEnabled block'
  );
});

test('Round 2 regressions: split-pane scoped Retry button, hashed IPC providerKey, non-Redux scan fallback, countdown aria-live throttling, and navigateToConversation input guard', async () => {
  const { doc, win, makeEl } = createFakeDom();
  const paneA = makeEl('div');
  paneA.setAttribute('data-testid', 'conversation-view');
  const btnA = makeEl('button');
  btnA.setAttribute('data-testid', 'retry-turn-btn');
  btnA.textContent = 'Retry';
  let clicksA = 0;
  btnA.addEventListener('click', () => {
    clicksA += 1;
  });
  paneA.appendChild(btnA);

  const paneB = makeEl('div');
  paneB.setAttribute('data-testid', 'conversation-view');
  const btnB = makeEl('button');
  btnB.setAttribute('data-testid', 'retry-turn-btn');
  btnB.textContent = 'Retry';
  let clicksB = 0;
  btnB.addEventListener('click', () => {
    clicksB += 1;
  });
  paneB.appendChild(btnB);

  const paneEmpty = makeEl('div');
  paneEmpty.setAttribute('data-testid', 'conversation-view');

  doc.body.appendChild(paneA);
  doc.body.appendChild(paneB);
  doc.body.appendChild(paneEmpty);

  assert.equal(
    sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win),
    null,
    'Ambiguous split-pane DOM with no focus marker and no explicit scope must fail closed instead of clicking Pane A'
  );
  paneB.setAttribute('data-focused', 'true');
  assert.equal(
    sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win),
    btnB,
    'Focused split-pane view resolves without falling back to Pane A'
  );
  paneB.removeAttribute('data-focused');
  assert.equal(sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win, paneB), btnB);
  assert.equal(
    sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win, paneEmpty),
    null,
    'Explicit pane scope with no Retry button must NOT fall back to Pane A'
  );
  paneB.isConnected = false;
  assert.equal(
    sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win, paneB),
    null,
    'Detached pane scope must return null instead of falling back to Pane A'
  );
  paneB.isConnected = true;

  let splitAligned = true;
  let splitStageEl = paneB;
  let splitRoute = SID_B;
  const splitTimers = [];
  const splitNow = 900000;
  const splitCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => splitNow,
    setTimeout: (fn, ms) => {
      const id = splitTimers.length + 1;
      splitTimers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const found = splitTimers.find((x) => x.id === id);
      if (found) found.cleared = true;
    },
    setInterval: () => 444,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => splitRoute,
    getCurrentTurnAnchor: () => 'u1:s2:e2',
    getDomScope: () =>
      splitStageEl === '__NULL_SCOPE__' ? null : { aligned: splitAligned, stageEl: splitStageEl },
    invokeRecoveryAction: async (p) =>
      p.action === 'acquire_lease'
        ? { ok: true, acquired: true, leaseId: 'split-lease-1', attempt: 1, maxFrontendRetries: 2 }
        : { ok: true }
  });

  const gatePaneB = splitCtrl.checkAtomicPreClickGate(SID_B, 'u1:s2:e2');
  assert.equal(gatePaneB.ok, true);
  assert.equal(gatePaneB.button, btnB);

  splitStageEl = null;
  const gateNoStage = splitCtrl.checkAtomicPreClickGate(SID_B, 'u1:s2:e2');
  assert.equal(gateNoStage.ok, false);
  assert.equal(gateNoStage.reason, 'retry_button_unavailable');
  splitStageEl = paneB;

  const splitFault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs: splitNow,
    liveTransition: true
  });
  const splitSched = await splitCtrl.handleLiveSessionFault(SID_B, splitFault, {
    turnAnchor: 'u1:s2:e2',
    toolsSinceLastUser: []
  });
  assert.equal(splitSched.mode, 'auto_retry_scheduled');
  await splitTimers[0].fn();
  assert.equal(clicksA, 0, 'Auto retry in Pane B must NEVER click Pane A Retry button');
  assert.equal(clicksB, 1, 'Auto retry in Pane B must click Pane B Retry button');

  const manualOk = await splitCtrl.triggerManualOrImmediateRetry(SID_B, splitFault);
  assert.equal(manualOk.ok, true);
  assert.equal(clicksA, 0, 'Manual retry in Pane B must NEVER click Pane A Retry button');
  assert.equal(clicksB, 2, 'Manual retry in Pane B must click Pane B Retry button');

  splitAligned = false;
  const manualUnaligned = await splitCtrl.triggerManualOrImmediateRetry(SID_B, splitFault);
  assert.equal(manualUnaligned.ok, false);
  assert.equal(manualUnaligned.reason, 'dom_scope_unaligned');

  splitAligned = true;
  splitStageEl = '__NULL_SCOPE__';
  const manualNullScope = await splitCtrl.triggerManualOrImmediateRetry(SID_B, splitFault);
  assert.equal(manualNullScope.ok, false);
  assert.equal(manualNullScope.reason, 'dom_scope_unaligned');
  splitStageEl = paneB;
  splitRoute = SID_A;
  const manualWrongRoute = await splitCtrl.triggerManualOrImmediateRetry(SID_B, splitFault);
  assert.equal(manualWrongRoute.ok, false);
  assert.equal(manualWrongRoute.reason, 'route_changed');
  assert.equal(clicksA, 0);
  assert.equal(clicksB, 2);
  splitCtrl.dispose();

  assert.equal(sessionRecoveryRenderer.hashAccountIdentifier(''), '');
  assert.equal(sessionRecoveryRenderer.hashAccountIdentifier(null), '');
  assert.equal(sessionRecoveryRenderer.hashAccountIdentifier({ email: 'a@b.com' }), '');
  assert.equal(sessionRecoveryRenderer.hashAccountIdentifier(true), '');
  assert.equal(sessionRecoveryRenderer.hashAccountIdentifier(12345), '');
  const h1 = sessionRecoveryRenderer.hashAccountIdentifier('Alice.Secret@Corp-Domain.io');
  const h2 = sessionRecoveryRenderer.hashAccountIdentifier('  alice.secret@corp-domain.io  ');
  const h3 = sessionRecoveryRenderer.hashAccountIdentifier('bob.other@corp-domain.io');
  assert.equal(h1, h2, 'Account hash must be deterministic and case/whitespace-insensitive');
  assert.notEqual(h1, h3, 'Different accounts must hash to different digests');
  assert.match(h1, /^acct_[0-9a-f]{16}$/);
  assert.doesNotMatch(h1, /alice|secret|corp|domain|@/i);

  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  const glueMatch = mainSrc.match(
    /\/\/\s*@ag-ide-exclude-start:session-error-recovery\r?\n([\s\S]*?)\/\/\s*@ag-ide-exclude-end:session-error-recovery/
  );
  assert.ok(glueMatch);
  assert.match(glueMatch[1], /hashAccountIdentifier\(/);
  assert.match(glueMatch[1], /\.filter\(Boolean\)\.join\(':'\)/);
  assert.doesNotMatch(
    glueMatch[1],
    /activeAccountEmail.*\.slice\(0,\s*16\)/,
    'main.js must not leak plaintext email prefix via .slice(0, 16)'
  );
  assert.match(
    mainSrc,
    /sessionErrorRecoveryCtrl\.observeActiveScanSnapshot\([\s\S]*?isSubagent:[\s\S]*?isArchived:[\s\S]*?\.catch\(/,
    'main.js scan() must wire observeActiveScanSnapshot with isSubagent, isArchived, and rejection guard'
  );

  const hashedCoord = createSessionRecoveryCoordinator({ getWindows: () => [] });
  const providerKey = `${h1}:gemini-4-argon`;
  const leaseHashed = hashedCoord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      providerKey,
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(leaseHashed.acquired, true);
  const coordDump = JSON.stringify(hashedCoord.getState({ cascadeId: SID_A, providerKey }));
  assert.doesNotMatch(coordDump, /alice|secret|corp-domain|@/i);

  const rawEmailLease = hashedCoord.acquireRetryLease(
    {
      cascadeId: SID_B,
      turnAnchor: 'u1:s2:e2',
      providerKey: 'Raw.Leaked@Example-Org.com:gemini-4-argon',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 2 }
  );
  assert.equal(rawEmailLease.acquired, true);
  const rawCoordDump = JSON.stringify(
    hashedCoord.getState({
      cascadeId: SID_B,
      providerKey: 'Raw.Leaked@Example-Org.com:gemini-4-argon'
    })
  );
  assert.doesNotMatch(rawCoordDump, /raw\.leaked|example-org|@/i);
  assert.match(rawCoordDump, /acct_[0-9a-f]{16}:gemini-4-argon/);

  const scanNow = 1_200_000;
  let mockTurnTailResp = null;
  const scanCoord = createSessionRecoveryCoordinator({
    now: () => scanNow,
    getWindows: () => []
  });
  const scanCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => scanNow,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: paneA }),
    getTurnState: async () => mockTurnTailResp,
    invokeRecoveryAction: async (p) => scanCoord.handleAction(p, { wcId: 1 })
  });

  const initialIdle = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 2, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 1000 },
    lastUserStepIndex: 1,
    numTotalSteps: 2,
    toolsSinceLastUser: []
  });
  assert.equal(initialIdle.transitioned, false);
  assert.equal(initialIdle.handled, false);
  assert.equal(initialIdle.reason, 'no_running_transition');

  const runTick1 = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    currentError: null,
    lastUserStepIndex: 1,
    numTotalSteps: 2
  });
  assert.equal(runTick1.reason, 'running');
  const failTick1 = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 3, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 500 },
    lastUserStepIndex: 1,
    numTotalSteps: 3,
    toolsSinceLastUser: ['view_file']
  });
  assert.equal(failTick1.transitioned, true);
  assert.equal(failTick1.mode, 'auto_retry_scheduled');
  scanCtrl.cancelAllPendingRetries('canceled');

  await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 4,
    numTotalSteps: 5
  });
  const mutFail = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 5, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 500 },
    lastUserStepIndex: 4,
    numTotalSteps: 5,
    toolsSinceLastUser: ['run_command']
  });
  assert.equal(mutFail.transitioned, true);
  assert.equal(mutFail.mode, 'alert_only');
  assert.equal(mutFail.reason, 'mutating_or_unknown_tool_executed');

  await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 6,
    numTotalSteps: 7
  });
  const guardFail = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 7, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 500 },
    lastUserStepIndex: 6,
    numTotalSteps: 7,
    toolsSinceLastUser: [],
    hasRecoveryGuardTag: true
  });
  assert.equal(guardFail.transitioned, true);
  assert.equal(guardFail.mode, 'alert_only');
  assert.equal(guardFail.reason, 'empty_response_guard_active');

  mockTurnTailResp = null;
  await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 8,
    numTotalSteps: 9
  });
  const unverifiedFail = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 9, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 500 },
    lastUserStepIndex: 8,
    numTotalSteps: 9
  });
  assert.equal(unverifiedFail.transitioned, true);
  assert.equal(unverifiedFail.mode, 'alert_only');
  assert.equal(unverifiedFail.reason, 'turn_tools_unverified');

  mockTurnTailResp = {
    conversation: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    numTotalSteps: 11,
    tailFault: {
      lastUserStepIndex: 10,
      errorStep: { index: 11, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 400 },
      toolsSinceLastUser: ['grep_search'],
      toolsTruncated: false,
      hasRecoveryGuardTag: false
    }
  };
  await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 10,
    numTotalSteps: 11
  });
  const verifiedFail = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 11, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 400 },
    lastUserStepIndex: 10,
    numTotalSteps: 11
  });
  assert.equal(verifiedFail.transitioned, true);
  assert.equal(verifiedFail.mode, 'auto_retry_scheduled');
  scanCtrl.cancelAllPendingRetries('canceled');

  await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 12,
    numTotalSteps: 13
  });
  const staleFail = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: {
      index: 13,
      text: 'HTTP 503 Service Unavailable',
      timestampMs: scanNow - 120000
    },
    lastUserStepIndex: 12,
    numTotalSteps: 13,
    toolsSinceLastUser: []
  });
  assert.equal(staleFail.transitioned, true);
  assert.equal(staleFail.handled, false);
  assert.equal(staleFail.reason, 'stale_fault');

  const nullUserStepFault = meterCore.evaluateTerminalTurnFault({
    currentLastUserStepIndex: null,
    scanSession: {
      lastUserAt: 5,
      currentError: { index: 2, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 }
    },
    nowMs: scanNow,
    liveTransition: true
  });
  assert.equal(nullUserStepFault.hasFault, false);
  assert.equal(nullUserStepFault.staleRejected, true);

  let resolveRaceTail = null;
  const raceCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => scanNow,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: paneA }),
    getTurnState: () =>
      new Promise((resolve) => {
        resolveRaceTail = resolve;
      }),
    invokeRecoveryAction: async (p) => scanCoord.handleAction(p, { wcId: 3 })
  });
  await raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 20,
    numTotalSteps: 21
  });
  const pendingUserSendRace = raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 21, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 },
    lastUserStepIndex: 20,
    numTotalSteps: 21
  });
  raceCtrl.onUserSentMessage(SID_A);
  resolveRaceTail({
    conversation: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    numTotalSteps: 21,
    tailFault: {
      lastUserStepIndex: 20,
      errorStep: { index: 21, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 },
      toolsSinceLastUser: []
    }
  });
  const userSendRaceRes = await pendingUserSendRace;
  assert.equal(userSendRaceRes.handled, false);
  assert.equal(userSendRaceRes.reason, 'stale_scan_superseded');

  await raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 22,
    numTotalSteps: 23
  });
  const pendingCancelTail = raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 23, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 },
    lastUserStepIndex: 22,
    numTotalSteps: 23
  });
  resolveRaceTail({
    conversation: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    numTotalSteps: 23,
    tailFault: {
      lastUserStepIndex: 22,
      errorStep: { index: 23, text: 'context canceled', timestampMs: scanNow - 50 },
      toolsSinceLastUser: []
    }
  });
  const cancelTailRes = await pendingCancelTail;
  assert.equal(cancelTailRes.handled, false);
  assert.equal(cancelTailRes.reason, 'user_canceled');

  await raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_RUNNING',
    lastUserStepIndex: 24,
    numTotalSteps: 25
  });
  const pendingRecoveredTail = raceCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 25, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 },
    lastUserStepIndex: 24,
    numTotalSteps: 25
  });
  resolveRaceTail({
    conversation: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    numTotalSteps: 26,
    tailFault: {
      lastUserStepIndex: 24,
      errorStep: null,
      latestGmError: null,
      toolsSinceLastUser: []
    }
  });
  const recoveredTailRes = await pendingRecoveredTail;
  assert.equal(recoveredTailRes.handled, false);
  assert.equal(recoveredTailRes.reason, 'recovered_on_tail_verify');
  raceCtrl.dispose();

  scanCtrl.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A])
  });
  const suppressedByHostStore = await scanCtrl.observeActiveScanSnapshot({
    cascadeId: SID_A,
    cascadeStatus: 'CASCADE_RUN_STATUS_IDLE',
    currentError: { index: 15, text: 'HTTP 503 Service Unavailable', timestampMs: scanNow - 100 },
    lastUserStepIndex: 14,
    numTotalSteps: 15,
    toolsSinceLastUser: []
  });
  assert.equal(suppressedByHostStore.transitioned, false);
  assert.equal(suppressedByHostStore.handled, false);
  assert.equal(suppressedByHostStore.reason, 'host_store_active');
  scanCtrl.dispose();

  const { doc: a11yDoc } = createFakeDom();
  const banner1 = AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Network error - Retrying (1/2)',
      detail: 'Auto-retrying safely in 5s.',
      retryCountdownSec: 5,
      retryAttempt: 1,
      maxRetries: 2
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(banner1.getAttribute('role'), 'alert');
  assert.equal(
    banner1.getAttribute('aria-live'),
    'assertive',
    'Initial countdown banner display must announce assertively'
  );

  const descNode = banner1.querySelector('.ag-se-alert-desc');
  let ariaLiveAtTextWrite = null;
  let roleAtTextWrite = null;
  let innerDescText = descNode.textContent;
  Object.defineProperty(descNode, 'textContent', {
    get: () => innerDescText,
    set: (val) => {
      ariaLiveAtTextWrite = banner1.getAttribute('aria-live');
      roleAtTextWrite = banner1.getAttribute('role');
      innerDescText = String(val ?? '');
    },
    configurable: true
  });

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Network error - Retrying (1/2)',
      detail: 'Auto-retrying safely in 4s.',
      retryCountdownSec: 4,
      retryAttempt: 1,
      maxRetries: 2
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(
    ariaLiveAtTextWrite,
    'off',
    'aria-live must be switched to "off" BEFORE mutating countdown text'
  );
  assert.equal(
    roleAtTextWrite,
    'region',
    'role must drop from "alert" to "region" BEFORE mutating countdown text'
  );
  assert.equal(banner1.getAttribute('aria-live'), 'off');
  assert.equal(banner1.getAttribute('role'), 'region');

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Network error - Retrying (1/2)',
      detail: 'Auto-retrying safely in 3s.',
      retryCountdownSec: 3,
      retryAttempt: 1,
      maxRetries: 2,
      isBackground: true
    },
    { document: a11yDoc, onFocusSession: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(ariaLiveAtTextWrite, 'assertive');
  assert.equal(roleAtTextWrite, 'alert');

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Network error - Retrying (2/2)',
      detail: 'Auto-retrying safely in 10s.',
      retryCountdownSec: 10,
      retryAttempt: 2,
      maxRetries: 2
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(ariaLiveAtTextWrite, 'assertive');
  assert.equal(roleAtTextWrite, 'alert');
  assert.equal(banner1.getAttribute('aria-live'), 'assertive');

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Network error - Retrying (2/2)',
      detail: 'Auto-retrying safely in 9s.',
      retryCountdownSec: 9,
      retryAttempt: 2,
      maxRetries: 2
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(ariaLiveAtTextWrite, 'off');
  assert.equal(roleAtTextWrite, 'region');

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Request interrupted: Network error',
      detail: 'Automatic retry limit reached.',
      retryCountdownSec: 0,
      retryAttempt: 0
    },
    { document: a11yDoc, onRetryNow: () => {} }
  );
  assert.equal(ariaLiveAtTextWrite, 'assertive');
  assert.equal(roleAtTextWrite, 'alert');
  assert.equal(banner1.getAttribute('aria-live'), 'assertive');

  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Retrying A',
      detail: 'in 5s',
      retryCountdownSec: 5,
      retryAttempt: 1
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_A,
      errorKind: 'network_error',
      title: 'Retrying A',
      detail: 'in 4s',
      retryCountdownSec: 4,
      retryAttempt: 1
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(banner1.getAttribute('aria-live'), 'off');
  AGUiFeedback.showSessionErrorAlertBanner(
    {
      cascadeId: SID_B,
      errorKind: 'network_error',
      title: 'Retrying B',
      detail: 'in 5s',
      retryCountdownSec: 5,
      retryAttempt: 1
    },
    { document: a11yDoc, onRetryNow: () => {}, onCancelRetry: () => {} }
  );
  assert.equal(ariaLiveAtTextWrite, 'assertive');
  assert.equal(roleAtTextWrite, 'alert');
  assert.equal(banner1.getAttribute('aria-live'), 'assertive');

  AGUiFeedback.dismissSessionErrorAlertBanner(a11yDoc);
  assert.equal(banner1.getAttribute('aria-live'), 'assertive');
  assert.equal(banner1.getAttribute('role'), 'alert');

  let cdNow = 3_000_000;
  let cdIntervalFn = null;
  let cdIntervalCleared = false;
  const cdBannerUpdates = [];
  const cdCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => cdNow,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: (fn) => {
      cdIntervalFn = fn;
      return 77;
    },
    clearInterval: (id) => {
      if (id === 77) cdIntervalCleared = true;
    },
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    showSessionErrorAlertBanner: (p) =>
      cdBannerUpdates.push({ sec: p.retryCountdownSec, title: p.title }),
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: paneA }),
    invokeRecoveryAction: async (p) =>
      p.action === 'acquire_lease'
        ? { ok: true, acquired: true, leaseId: 'cd-lease-1', attempt: 1, maxFrontendRetries: 2 }
        : { ok: true }
  });
  const cdFault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs: cdNow,
    liveTransition: true
  });
  await cdCtrl.handleLiveSessionFault(SID_A, cdFault, {
    turnAnchor: 'u1:s2:e2',
    toolsSinceLastUser: []
  });
  assert.equal(cdBannerUpdates.length, 1);
  assert.ok(cdBannerUpdates[0].sec > 0);
  cdNow += 5000;
  cdIntervalFn();
  assert.equal(
    cdBannerUpdates.length,
    1,
    'Countdown interval hitting 0s must NOT overwrite banner with manual error state'
  );
  assert.equal(cdIntervalCleared, true);
  cdCtrl.dispose();

  const AGSidebarStatus = require('../src/renderer/sidebar-status');
  const pushedUrls = [];
  const navWin = {
    location: {
      pathname: '/c/existing-chat',
      search: '',
      href: 'https://app.local/c/existing-chat'
    },
    history: {
      pushState(_s, _t, url) {
        pushedUrls.push(String(url));
        const qIdx = String(url).indexOf('?');
        navWin.location.pathname = qIdx >= 0 ? String(url).slice(0, qIdx) : String(url);
        navWin.location.search = qIdx >= 0 ? String(url).slice(qIdx) : '';
      }
    },
    dispatchEvent() {}
  };
  const navDoc = { querySelector: () => null, querySelectorAll: () => [] };

  const unsafeSessionIds = [
    '../etc/passwd',
    '..',
    '.',
    'a/b',
    'a\\b',
    'pane-a+pane-b',
    'foo?bar=1',
    'foo#hash',
    '%2e%2e%2fsecret',
    'javascript:alert(1)',
    '__proto__',
    'constructor',
    '_new',
    '',
    '   ',
    `${SID_A}\n`,
    `${SID_A}\u2028`,
    `${SID_A}\u2029`,
    `${SID_A}\u0085`,
    `\ufeff${SID_A}`,
    'a'.repeat(200),
    null,
    undefined,
    { toString: () => SID_A }
  ];
  for (const badId of unsafeSessionIds) {
    assert.equal(
      AGSidebarStatus.navigateToConversation(navDoc, navWin, badId),
      false,
      `navigateToConversation must reject unsafe sessionId: ${String(badId)}`
    );
    assert.equal(
      AGSidebarStatus.resolveSplitPaneNavigationTarget(navWin, badId).url,
      '',
      `resolveSplitPaneNavigationTarget must refuse unsafe sessionId: ${String(badId)}`
    );
  }
  assert.equal(pushedUrls.length, 0, 'Rejected sessionIds must never call history.pushState');

  assert.equal(AGSidebarStatus.navigateToConversation(navDoc, navWin, SID_A), true);
  assert.equal(AGSidebarStatus.navigateToConversation(navDoc, navWin, 'conv-target'), true);
  assert.deepEqual(pushedUrls, [`/c/${SID_A}`, '/c/conv-target']);
});

test('Audit P0-1: fixed user-step budgetKey prevents cross-step infinite retries & RUNNING verification renews lease without clearing breaker', async () => {
  let nowMs = 2_000_000;
  const coord = createSessionRecoveryCoordinator({
    now: () => nowMs,
    getWindows: () => []
  });

  const invalidNeg = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u-1:s2:e2',
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(invalidNeg.acquired, false);
  assert.equal(invalidNeg.reason, 'invalid_turn_user_step');

  const invalidNoUser = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'turn:0',
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(invalidNoUser.acquired, false);
  assert.equal(invalidNoUser.reason, 'invalid_turn_user_step');

  const l1 = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u10',
      faultSignature: 'u10:s12:e11',
      lastUserStepIndex: 10,
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(l1.acquired, true);
  assert.equal(l1.attempt, 1);
  coord.releaseRetryLease({ cascadeId: SID_A, leaseId: l1.leaseId, outcome: 'failed' });

  const l2 = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u10:s15:e14',
      faultSignature: 'u10:s15:e14',
      lastUserStepIndex: 10,
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(l2.acquired, true);
  assert.equal(l2.attempt, 2);
  coord.releaseRetryLease({ cascadeId: SID_A, leaseId: l2.leaseId, outcome: 'failed' });

  const l3 = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u10:s19:e18',
      faultSignature: 'u10:s19:e18',
      lastUserStepIndex: 10,
      providerKey: 'p1',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(l3.acquired, false);
  assert.equal(l3.reason, 'retry_budget_exhausted');

  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const retryBtn = makeEl('button');
  retryBtn.setAttribute('data-testid', 'retry-turn-btn');
  retryBtn.textContent = 'Retry';
  convView.appendChild(retryBtn);
  doc.body.appendChild(convView);

  const timers = [];
  let turnStatus = 'CASCADE_RUN_STATUS_RUNNING';
  let turnSteps = 12;
  let turnHasError = false;
  const actions = [];
  const vCoord = createSessionRecoveryCoordinator({
    now: () => nowMs,
    getWindows: () => []
  });
  const seedFail = vCoord.acquireRetryLease(
    {
      cascadeId: SID_B,
      turnAnchor: 'u1',
      providerKey: 'p-verify',
      hostRetryCount: 0,
      windowFocused: true,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  vCoord.releaseRetryLease({ cascadeId: SID_B, leaseId: seedFail.leaseId, outcome: 'failed' });
  assert.equal(vCoord.getState({ providerKey: 'p-verify' }).providerCircuit.consecutiveFailures, 1);

  const vCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 101,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    classifyRequestError: meterCore.classifyRequestError,
    extractStepErrorText: meterCore.extractStepErrorText,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getTopAlertStackState: AGUiFeedback.getTopAlertStackState,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_C,
    getProviderKey: () => 'p-verify',
    getDomScope: () => ({ aligned: true, stageEl: convView }),
    getCurrentTurnAnchor: () => 'u10:s12:e11',
    getTurnState: async (sid) => ({
      conversation: sid,
      cascadeStatus: turnStatus,
      numTotalSteps: turnSteps,
      tailFault: {
        lastUserStepIndex: 10,
        errorStep: turnHasError
          ? { index: turnSteps - 1, text: 'HTTP 503 Service Unavailable' }
          : null,
        latestGmError: null
      }
    }),
    invokeRecoveryAction: async (p) => {
      actions.push(p);
      return vCoord.handleAction(p, { wcId: 1 });
    }
  });

  const fault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs,
    liveTransition: true
  });
  const sched = await vCtrl.handleLiveSessionFault(SID_C, fault, {
    turnAnchor: 'u10:s12:e11',
    toolsSinceLastUser: []
  });
  assert.equal(sched.mode, 'auto_retry_scheduled');
  await timers[0].fn();

  await timers[1].fn();
  assert.equal(
    vCoord.getState({ providerKey: 'p-verify' }).providerCircuit.consecutiveFailures,
    1,
    'RUNNING during verification must NOT clear provider circuit'
  );
  assert.ok(vCoord.getState({ cascadeId: SID_C }).activeLease);
  assert.ok(actions.some((a) => a.action === 'renew_lease'));

  for (let i = 2; i <= 5; i += 1) {
    await timers[i].fn();
    assert.ok(vCoord.getState({ cascadeId: SID_C }).activeLease);
  }

  turnStatus = 'CASCADE_RUN_STATUS_IDLE';
  turnSteps = 14;
  turnHasError = false;
  await timers[6].fn();
  assert.equal(vCoord.getState({ cascadeId: SID_C }).activeLease, null);
  assert.equal(vCoord.getState({ providerKey: 'p-verify' }).providerCircuit.consecutiveFailures, 0);
  vCtrl.dispose();
});

test('Audit P0-2: autoRetryOnTransientError defaults to Opt-In (false) across all layers & independent noteUserCancel TTL/new-turn reset', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-optin-default-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const prevStateDir = process.env.AG_METER_STATE_DIR;
  process.env.AG_METER_STATE_DIR = tmpDir;
  try {
    const settings = meterCollector.getPluginSettings();
    assert.equal(settings.autoRetryOnTransientError, false);
  } finally {
    if (prevStateDir === undefined) delete process.env.AG_METER_STATE_DIR;
    else process.env.AG_METER_STATE_DIR = prevStateDir;
  }

  const settingsUiSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'context-settings-ui.js'),
    'utf8'
  );
  assert.match(
    settingsUiSrc,
    /id="ag-ns-sw-autoRetryOnTransientError" class="ag-ns-switch" role="switch" aria-checked="false"/
  );
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  assert.match(mainSrc, /let autoRetryOnTransientError = false;/);
  assert.match(mainSrc, /sessionErrorRecoveryCtrl\?\.noteUserCancel\?\.\(activeSid\)/);
  assert.match(mainSrc, /sessionErrorRecoveryCtrl\?\.noteUserCancel\?\.\(cancelSid\)/);

  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const retryBtn = makeEl('button');
  retryBtn.setAttribute('data-testid', 'retry-turn-btn');
  retryBtn.textContent = 'Retry';
  convView.appendChild(retryBtn);
  doc.body.appendChild(convView);

  let nowMs = 3_000_000;
  const defaultCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: convView }),
    invokeRecoveryAction: async () => ({ ok: true })
  });
  const sampleFault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs,
    liveTransition: true
  });
  const defaultRes = await defaultCtrl.handleLiveSessionFault(SID_A, sampleFault, {
    turnAnchor: 'u1:s2:e2',
    toolsSinceLastUser: []
  });
  assert.equal(defaultRes.mode, 'alert_only');
  assert.equal(defaultRes.reason, 'auto_retry_disabled');
  defaultCtrl.dispose();

  const cancelCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getCurrentTurnAnchor: () => 'u5:s6',
    getDomScope: () => ({ aligned: true, stageEl: convView }),
    invokeRecoveryAction: async (p) =>
      p.action === 'acquire_lease'
        ? { ok: true, acquired: true, leaseId: 'c-1', attempt: 1, maxFrontendRetries: 2 }
        : { ok: true }
  });

  cancelCtrl.noteUserCancel(SID_A);
  const blockedSameTurn = await cancelCtrl.handleLiveSessionFault(SID_A, sampleFault, {
    turnAnchor: 'u5:s7:e7',
    toolsSinceLastUser: []
  });
  assert.equal(blockedSameTurn.handled, false);
  assert.equal(blockedSameTurn.reason, 'user_canceled');

  const clearedByNewStep = await cancelCtrl.handleLiveSessionFault(SID_A, sampleFault, {
    turnAnchor: 'u6:s8:e8',
    toolsSinceLastUser: []
  });
  assert.equal(clearedByNewStep.mode, 'auto_retry_scheduled');

  cancelCtrl.noteUserCancel(SID_A);
  assert.equal(cancelCtrl.checkAtomicPreClickGate(SID_A, 'u5:s6').reason, 'user_canceled');
  cancelCtrl.onUserSentMessage(SID_A);
  assert.equal(cancelCtrl.checkAtomicPreClickGate(SID_A, 'u5:s6').ok, true);

  cancelCtrl.noteUserCancel(SID_A);
  nowMs += 31000;
  assert.equal(cancelCtrl.checkAtomicPreClickGate(SID_A, 'u5:s6').ok, true);
  cancelCtrl.dispose();
});

test('Audit P1-1, P1-3, P1-4: tool side-effect gaps closed, strict Retry button DOM guards, composer attachment/voice/contenteditable guards, draft flush, and one-shot token', async () => {
  const plannerMutTail = meterCollector.extractTurnStateTailFault({
    stepOffset: 0,
    totalSteps: 3,
    summaryEntry: { lastUserInputStepIndex: 0 },
    tailSteps: [
      { userInput: { userResponse: 'edit file' } },
      { plannerResponse: { response: 'calling tool', toolCalls: [{ name: 'write_to_file' }] } },
      { type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', parts: [{ text: 'HTTP 503 Service Unavailable' }] }
    ],
    tailGm: []
  });
  assert.ok(plannerMutTail.toolsSinceLastUser.includes('write_to_file'));
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: plannerMutTail.classification,
      toolsSinceLastUser: plannerMutTail.toolsSinceLastUser
    }).reason,
    'mutating_or_unknown_tool_executed'
  );

  const unknownStepTail = meterCollector.extractTurnStateTailFault({
    stepOffset: 0,
    totalSteps: 3,
    summaryEntry: { lastUserInputStepIndex: 0 },
    tailSteps: [
      { userInput: { userResponse: 'custom' } },
      { customPluginInvocation: { id: 1 } },
      { type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', parts: [{ text: 'HTTP 503 Service Unavailable' }] }
    ],
    tailGm: []
  });
  assert.ok(unknownStepTail.toolsSinceLastUser.includes('unknown_step'));
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: unknownStepTail.classification,
      toolsSinceLastUser: unknownStepTail.toolsSinceLastUser
    }).reason,
    'mutating_or_unknown_tool_executed'
  );

  const incompleteTail = meterCollector.extractTurnStateTailFault({
    stepOffset: 0,
    totalSteps: 10,
    summaryEntry: { lastUserInputStepIndex: 0 },
    tailSteps: [{ userInput: { userResponse: 'short page' } }],
    tailGm: []
  });
  assert.equal(incompleteTail.toolsTruncated, true);

  assert.equal(meterCore.isReadOnlyToolAllowed('read_url_content'), false);
  assert.equal(meterCore.isReadOnlyToolAllowed('readurlcontent'), false);
  assert.equal(meterCore.isReadOnlyToolAllowed('mcp_agy-fast_write_file'), false);
  assert.equal(meterCore.isReadOnlyToolAllowed('mcp_agy-fast_fast_read_slices'), true);
  assert.equal(meterCore.isReadOnlyToolAllowed('default_api:view_file'), true);

  const { doc: noViewDoc, win: noViewWin, makeEl: makeNoViewEl } = createFakeDom();
  const strayBtn = makeNoViewEl('button');
  strayBtn.setAttribute('data-testid', 'retry-turn-btn');
  strayBtn.textContent = 'Retry';
  noViewDoc.body.appendChild(strayBtn);
  assert.equal(
    sessionRecoveryRenderer.findNativeRetryButtonInDoc(noViewDoc, noViewWin),
    null,
    'Must never fall back to document.body when conversation-view is absent'
  );

  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');

  const composerWrap = makeEl('div');
  composerWrap.className = 'surface-composer';
  const composerRetry = makeEl('button');
  composerRetry.textContent = 'Retry';
  composerWrap.appendChild(composerRetry);
  convView.appendChild(composerWrap);

  const userMsg = makeEl('div');
  userMsg.setAttribute('data-testid', 'user-message');
  const userMsgRetry = makeEl('button');
  userMsgRetry.textContent = 'Retry';
  userMsg.appendChild(userMsgRetry);
  convView.appendChild(userMsg);

  const roleBtn = makeEl('div');
  roleBtn.setAttribute('role', 'button');
  roleBtn.textContent = 'Retry';
  convView.appendChild(roleBtn);

  const substringBtn = makeEl('button');
  substringBtn.textContent = 'Open retry_handler.js';
  convView.appendChild(substringBtn);

  doc.body.appendChild(convView);
  assert.equal(sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win), null);

  const realRetryBtn = makeEl('button');
  realRetryBtn.textContent = 'Retry';
  convView.appendChild(realRetryBtn);
  assert.equal(sessionRecoveryRenderer.findNativeRetryButtonInDoc(doc, win), realRetryBtn);

  const cePlain = makeEl('div');
  cePlain.setAttribute('contenteditable', 'plaintext-only');
  cePlain.textContent = 'draft text';
  composerWrap.appendChild(cePlain);
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), false);
  cePlain.textContent = '';
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), true);

  const ceEmptyAttr = makeEl('div');
  ceEmptyAttr.setAttribute('contenteditable', '');
  ceEmptyAttr.textContent = 'hello';
  composerWrap.appendChild(ceEmptyAttr);
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), false);
  ceEmptyAttr.textContent = '';
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), true);

  const attChip = makeEl('div');
  attChip.setAttribute('data-testid', 'input-attachment');
  composerWrap.appendChild(attChip);
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), false);
  attChip.hidden = true;
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), true);

  const voiceBtn = makeEl('button');
  voiceBtn.setAttribute('aria-label', 'Voice dictation');
  voiceBtn.setAttribute('aria-pressed', 'true');
  composerWrap.appendChild(voiceBtn);
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), false);
  voiceBtn.setAttribute('aria-pressed', 'false');
  assert.equal(sessionRecoveryRenderer.isComposerEmptyAndUnfocused(doc), true);

  const flushEvents = [];
  win.addEventListener('ag:composer-drafts-flush', (ev) => {
    flushEvents.push(ev.detail?.reason || 'flushed');
  });
  let nowMs = 4_000_000;
  const timers = [];
  const tCoord = createSessionRecoveryCoordinator({ now: () => nowMs, getWindows: () => [] });
  const tCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval: () => 201,
    clearInterval: () => {},
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: convView }),
    invokeRecoveryAction: async (p) => tCoord.handleAction(p, { wcId: 1 })
  });

  realRetryBtn.addEventListener('click', () => {
    tCtrl.onUserSentMessage(SID_A);
  });

  const f = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs,
    liveTransition: true
  });
  await tCtrl.handleLiveSessionFault(SID_A, f, { turnAnchor: 'u2:s3:e3', toolsSinceLastUser: [] });
  await timers[0].fn();
  assert.ok(flushEvents.includes('session_recovery_auto_retry'));
  assert.ok(tCoord.getState({ cascadeId: SID_A }).activeLease);

  await Promise.resolve();
  nowMs += 50;
  tCtrl.onUserSentMessage(SID_A);
  assert.equal(
    tCoord.getState({ cascadeId: SID_A }).activeLease,
    null,
    'User message sent 50ms after retry click must NOT be swallowed by a 4000ms blind window'
  );
  tCtrl.dispose();
});

test('Audit P1-5, P2-2, P2-3, P2-4, P3-1, P3-2: unfocused lease denial, delegated read-only banner sync, cross-workspace navigate guard, live-host bucket sharing, root status vars, and zero ordinary comments', async () => {
  const coord = createSessionRecoveryCoordinator({ getWindows: () => [] });
  const unfocusedRes = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      providerKey: 'p1',
      windowFocused: false,
      isBackgroundSession: false
    },
    { wcId: 1 }
  );
  assert.equal(unfocusedRes.acquired, false);
  assert.equal(unfocusedRes.reason, 'window_not_focused');

  const bgLeaseRes = coord.acquireRetryLease(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      providerKey: 'p1',
      windowFocused: true,
      isBackgroundSession: true
    },
    { wcId: 1 }
  );
  assert.equal(bgLeaseRes.acquired, false);
  assert.equal(bgLeaseRes.reason, 'background_session_not_allowed');

  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  doc.body.appendChild(convView);

  const navigated = [];
  const delCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => 5_000_000,
    evaluateTerminalTurnFault: meterCore.evaluateTerminalTurnFault,
    evaluateRetryEligibility: meterCore.evaluateRetryEligibility,
    showSessionErrorAlertBanner: AGUiFeedback.showSessionErrorAlertBanner,
    dismissSessionErrorAlertBanner: AGUiFeedback.dismissSessionErrorAlertBanner,
    isAutoRetryEnabled: () => true,
    getCurrentRoute: () => SID_A,
    getDomScope: () => ({ aligned: true, stageEl: convView }),
    hasKnownSession: (sid) => sid === SID_A,
    navigateToConversation: (sid) => navigated.push(sid),
    invokeRecoveryAction: async (p) => {
      if (p.action === 'acquire_lease') {
        return {
          ok: true,
          acquired: false,
          reason: 'lease_held',
          leaseId: 'other-win-lease',
          attempt: 1,
          maxFrontendRetries: 2
        };
      }
      return { ok: true };
    }
  });

  const fault = meterCore.evaluateTerminalTurnFault({
    sendRpcError: 'HTTP 503 Service Unavailable',
    nowMs: 5_000_000,
    liveTransition: true
  });
  const delRes = await delCtrl.handleLiveSessionFault(SID_A, fault, {
    turnAnchor: 'u2:s3:e3',
    toolsSinceLastUser: []
  });
  assert.equal(delRes.mode, 'delegated_to_other_window');
  const alertEl = doc.getElementById('ag-session-error-alert');
  assert.ok(alertEl && !alertEl.hidden);
  assert.equal(alertEl.querySelector('[data-testid="ag-session-error-retry-btn"]').hidden, true);

  delCtrl.handleCoordinatorPushEvent({ type: 'lease_released', cascadeId: SID_A });
  assert.equal(alertEl.hidden, true);

  delCtrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: SID_B });
  assert.deepEqual(navigated, []);
  delCtrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: SID_A });
  assert.deepEqual(navigated, [SID_A]);
  delCtrl.dispose();

  const colorsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'colors.js'),
    'utf8'
  );
  assert.match(colorsSrc, /'--ag-viz-status-warn':\s*vizStatusPal\.warn/);
  assert.match(colorsSrc, /'--ag-viz-status-error':\s*vizStatusPal\.error/);

  resetSharedSessionRecoveryCoordinatorForTest();
  const liveOrigin = 'http://127.0.0.1:41234';
  const liveSecret = 'test-live-rate-secret';
  const liveHandler = createLiveRequestHandler({
    api: { origin: liveOrigin, origins: [liveOrigin] },
    secret: liveSecret
  });
  const srv = http.createServer(liveHandler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    const postRecovery = (body) =>
      new Promise((resolve, reject) => {
        const payload = JSON.stringify(body);
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/session-recovery-action',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              Origin: liveOrigin,
              'X-AG-Context-Token': liveSecret
            }
          },
          (res) => {
            let raw = '';
            res.on('data', (c) => {
              raw += c;
            });
            res.on('end', () => resolve(JSON.parse(raw)));
          }
        );
        req.on('error', reject);
        req.end(payload);
      });

    let hitRateLimit = false;
    for (let i = 0; i < 35; i += 1) {
      const r = await postRecovery({
        action: 'report_fault',
        cascadeId: SID_A,
        turnAnchor: `u1:s${i}:e${i}`,
        errorKind: 'network_error',
        notifyOs: false,
        notifyWebhook: false,
        windowId: `rotating-win-${i}`
      });
      if (r && r.rateLimited === true) {
        hitRateLimit = true;
        break;
      }
    }
    assert.equal(hitRateLimit, true, 'Rotating windowId must share live-host rate limit bucket');
  } finally {
    resetSharedSessionRecoveryCoordinatorForTest();
    try {
      liveHandler.dispose?.();
    } catch {}
    await new Promise((r) => srv.close(r));
  }

  const recoverySrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'session-error-recovery.js'),
    'utf8'
  );
  const selfTestSrc = fs.readFileSync(__filename, 'utf8');
  assert.equal(countOrdinaryJsComments(recoverySrc), 0);
  assert.equal(countOrdinaryJsComments(selfTestSrc), 0);
});
