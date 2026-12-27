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
  isValidCascadeUuid
} = require('../lib/session-recovery-coordinator');
const AGUiFeedback = require('../src/renderer/ui-feedback');
const sessionRecoveryRenderer = require('../src/renderer/session-error-recovery');
const { buildRenderer, IDE_EXCLUDED_RENDERER_MODULES } = require('../scripts/build-renderer');

const SID_A = '11111111-2222-4333-8444-555555555555';
const SID_B = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SID_C = '22222222-3333-4444-8555-666666666666';
const SID_D = '33333333-4444-4555-8666-777777777777';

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
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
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
      closest() {
        return null;
      },
      getBoundingClientRect() {
        return { width: 100, height: 32, top: 0, left: 0, right: 100, bottom: 32 };
      },
      matches(sel) {
        if (sel === ':popover-open') return Boolean(el._popoverOpen);
        return false;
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
            let matched = false;
            if (sel.startsWith('.')) matched = c.classList.contains(sel.slice(1));
            else if (sel.startsWith('[data-testid="')) {
              const tid = sel.slice(14, -2);
              matched = c.getAttribute('data-testid') === tid;
            } else if (sel.includes('retry')) {
              matched =
                String(c.getAttribute('data-testid') || '')
                  .toLowerCase()
                  .includes('retry') ||
                String(c.getAttribute('aria-label') || '')
                  .toLowerCase()
                  .includes('retry');
            } else if (sel.includes('textarea')) {
              matched =
                c.tagName === 'TEXTAREA' ||
                c.getAttribute('contenteditable') === 'true' ||
                c.getAttribute('role') === 'textbox';
            } else if (sel.includes('button')) {
              matched = c.tagName === 'BUTTON' || c.getAttribute('role') === 'button';
            }
            if (matched) out.push(c);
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
      for (const fn of [...(docListeners.get('keydown') || [])]) fn({ key });
    }
  };
  return { doc, win, makeEl, docListeners, winListeners };
}

test('Phase 1 Bug 1 & 3: classifyRequestError alignment, lookahead guards, retryability, and stale quota override prevention', () => {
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
    ['HTTP 429 Too Many Requests: retry in 18s', 'rate_limited', 'retryable_with_delay'],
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

  // Unit lookahead prevents false HTTP status classification on durations/token counts
  assert.equal(
    meterCore.classifyRequestError('failed after 500 ms with 403 tokens and 429 lines').kind,
    'unknown'
  );
  assert.equal(
    meterCore.classifyRequestError('failed after 500 ms with 403 tokens and 429 lines')
      .retryability,
    'non_retryable'
  );

  // Stale quotaZeroEvidence must NOT override explicit network or 5xx error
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
  // Unclassified generic error still falls back to quotaZeroEvidence when no explicit error matches
  assert.equal(
    meterCore.classifyRequestError('unclassified error text', zeroQuotaOpts).kind,
    'quota_exhausted'
  );

  // Rate limit backoff is clamped to [1000, 60000]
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

  // analyzeSteps: CORTEX_STEP_TYPE_ERROR_MESSAGE (parts/content/error) not classified as tool step; recoverable tool error not fatal currentError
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

  // Recoverable tool error alone produces NO fatal currentError
  const toolErrOnly = meterCore.analyzeSteps(steps.slice(0, 2));
  assert.equal(toolErrOnly.currentError, null);
  assert.equal(toolErrOnly.compositionSubgroups.toolCount, 1);

  // mergeAnalyzedStepDelta clears currentError on checkpoint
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

  // Offline still takes top precedence over retrying
  const rtOffline = meterCore.evaluateSessionRuntimeStatus({
    lastError: 'HTTP 503',
    retryAttempt: 1,
    retryCountdownSec: 4,
    isOffline: true
  });
  assert.equal(rtOffline.state, 'error');
  assert.equal(rtOffline.reasonCode, 'offline');

  // extractStepErrorText never turns structured error object into "[object Object]"
  const faultFromObj = meterCore.evaluateTerminalTurnFault({
    scanSession: { lastUserAt: 5, currentError: { index: 6, text: 'context canceled', id: 'e-1' } },
    nowMs: 100000,
    liveTransition: true
  });
  assert.equal(faultFromObj.terminalKind, 'canceled');
  assert.equal(faultFromObj.hasFault, false);

  // Stale cross-turn error (stepIndex < currentLastUserStepIndex) is rejected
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

  // Current-turn fault succeeds and reports recency properly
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
  // Bug 4a: buildLastStepSignature distinguishes structured error objects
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

  // Bug 4b: collectTurnState bounded tail-only mode (<=8 steps, <=5 GM, 0 backward hops, separate cache key)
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
  // Verify bounded stepOffset = 30 - 8 = 22 and zero backward hops (only 1 GetCascadeTrajectorySteps call)
  const stepCalls = rpcLog.filter((r) => r.method === 'GetCascadeTrajectorySteps');
  assert.equal(stepCalls.length, 1);
  assert.equal(stepCalls[0].body.stepOffset, 22);

  // Verify normal mode uses a separate cache key and does not return tailFault
  const turnNormal = await meterCollector.collectTurnState('http://127.0.0.1:41234', SID_A, {
    csrfToken: 'test-csrf',
    sessionFetch: mockSessionFetch,
    includeTailError: false
  });
  assert.equal(turnNormal.tailFault, undefined);

  // Bug 4c: live-host /turn-state forwards force & includeTailError with separate cache keys, and /session-recovery-action works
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

  // Bug 4d: collect() bypasses same-stepCount cache reuse when transitioning prevRunning -> !isHeadRunning (in-place RUNNING -> ERROR)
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

  // Bug 5: broadcastLsHealthAlertToAllWindows does not throw ReferenceError without top-level electron import
  const sentPayloads = [];
  const sentCount = meterMain.broadcastLsHealthAlertToAllWindows(
    { kind: 'ls_rpc_unresponsive', cleared: false },
    [{ isDestroyed: () => false, send: (ch, p) => sentPayloads.push({ ch, p }) }]
  );
  assert.equal(sentCount, 1);
  assert.equal(sentPayloads[0].ch, 'context-meter:ls-health-alert');

  // Bug 6: modular-installer main-world decorator mints unconditional dispatchId even when __AG_METER_ON_SEND_MESSAGE__ returns null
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

  // Invalid cascadeId rejected everywhere
  assert.equal(
    (await coord.handleAction({ action: 'report_fault', cascadeId: '../bad' })).ok,
    false
  );
  assert.equal(
    (await coord.handleAction({ action: 'acquire_lease', cascadeId: 'bad-id' })).ok,
    false
  );

  // Unfocused/minimized window triggers OS notification + flashFrame + webhook; clicking notification restores & navigates
  const rep = await coord.reportFault(
    {
      cascadeId: SID_A,
      turnAnchor: 'u1:s2:e2',
      errorKind: 'network_error',
      modelOrPool: 'Gemini 4',
      retryAttempts: 1,
      reason: 'MUST_NOT_LEAK_FREE_TEXT D:\\secret\\keys.txt',
      firstUserMessage: 'MY_PRIVATE_PROMPT'
    },
    { wcId: 101 }
  );
  assert.equal(rep.ok, true);
  assert.equal(rep.deduped, false);
  assert.equal(shownNotifs.length, 1);
  assert.equal(winFlashed, true);
  assert.equal(sentWebhooks.length, 1);
  assert.equal(sentWebhooks[0].ev.event, 'session_error');
  assert.equal(sentWebhooks[0].ev.sessionShortId, SID_A.slice(0, 8));
  assert.equal(sentWebhooks[0].ev.reason, undefined);

  // Dedupe suppresses duplicate alert within 60s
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

  // Click notification restores, focuses, clears flashFrame, and sends navigate event with strict UUID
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

  // Single-flight retry lease blocks second window
  const lease1 = coord.acquireRetryLease(
    { cascadeId: SID_A, turnAnchor: 'u5:s6:e6', providerKey: 'google:gemini', hostRetryCount: 0 },
    { wcId: 101 }
  );
  assert.equal(lease1.acquired, true);
  assert.equal(lease1.attempt, 1);
  assert.equal(lease1.maxFrontendRetries, 2);

  const lease2 = coord.acquireRetryLease(
    { cascadeId: SID_A, turnAnchor: 'u5:s6:e6', providerKey: 'google:gemini', hostRetryCount: 0 },
    { wcId: 202 }
  );
  assert.equal(lease2.acquired, false);
  assert.equal(lease2.reason, 'lease_held');

  // Release & verify shared budget with hostRetryCount >= 3 -> max 0
  coord.releaseRetryLease({ cascadeId: SID_A, leaseId: lease1.leaseId, outcome: 'failed' });
  const leaseBudgetZero = coord.acquireRetryLease(
    { cascadeId: SID_B, turnAnchor: 'u1:s2:e2', providerKey: 'google:gemini', hostRetryCount: 3 },
    { wcId: 101 }
  );
  assert.equal(leaseBudgetZero.acquired, false);
  assert.equal(leaseBudgetZero.reason, 'retry_budget_exhausted');

  // Provider circuit breaker opens after 3 consecutive failures and resets on resetProviderCircuit
  for (let i = 0; i < 2; i += 1) {
    const l = coord.acquireRetryLease(
      {
        cascadeId: SID_B,
        turnAnchor: `u${i + 10}:s1:e1`,
        providerKey: 'google:gemini',
        hostRetryCount: 0
      },
      { wcId: 101 }
    );
    assert.equal(l.acquired, true);
    coord.releaseRetryLease({ cascadeId: SID_B, leaseId: l.leaseId, outcome: 'failed' });
  }
  const blockedByCircuit = coord.acquireRetryLease(
    { cascadeId: SID_B, turnAnchor: 'u99:s1:e1', providerKey: 'google:gemini', hostRetryCount: 0 },
    { wcId: 101 }
  );
  assert.equal(blockedByCircuit.acquired, false);
  assert.equal(blockedByCircuit.reason, 'provider_circuit_open');

  coord.resetProviderCircuit({ providerKey: 'google:gemini' });
  const afterReset = coord.acquireRetryLease(
    { cascadeId: SID_B, turnAnchor: 'u99:s1:e1', providerKey: 'google:gemini', hostRetryCount: 0 },
    { wcId: 101 }
  );
  assert.equal(afterReset.acquired, true);
  coord.releaseRetryLease({ cascadeId: SID_B, leaseId: afterReset.leaseId, outcome: 'succeeded' });

  // Read-only empty_response_guard_state.json inspection blocks retry when recently recovered & NEVER writes file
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
    { cascadeId: SID_C, turnAnchor: 'u1:s2:e2', providerKey: 'p1', hostRetryCount: 0 },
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

  // Unknown errorKind falls back to 'unknown'
  const safeUnknown = meterWebhook.buildSafeWebhookEventPayload({
    event: 'session_error',
    errorKind: 'arbitrary_injected_text',
    cascadeId: SID_A
  });
  assert.equal(safeUnknown.sessionError.errorKind, 'unknown');

  // Event toggle off skips dispatch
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

test('Phase 1: unified Top-Layer alert stack priority (LS Watchdog > Request Error), single Escape handler, and theme sync', () => {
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

  // Theme palette change syncs data-theme to stack and both alerts
  doc.documentElement.setAttribute('data-ag-popover-tone', 'light');
  win.dispatchEvent({ type: 'ag-host-theme-palette-change' });
  assert.equal(stack.getAttribute('data-theme'), 'light');
  assert.equal(lsEl.getAttribute('data-theme'), 'light');
  assert.equal(seEl.getAttribute('data-theme'), 'light');

  // First Escape closes highest-priority LS Watchdog alert; second Escape closes Request Error alert and hides stack
  doc.dispatchKeydown('Escape');
  assert.equal(lsEl.hidden, true);
  assert.equal(seEl.hidden, false);
  assert.equal(stack.hidden, false);

  doc.activeElement = seEl.querySelector('[data-testid="ag-session-error-dismiss-btn"]');
  doc.dispatchKeydown('Escape');
  assert.equal(seEl.hidden, true);
  assert.equal(stack.hidden, true);
  assert.equal(stack._popoverOpen, false);
  assert.equal(restoredFocus, true);
});

test('Phase 1 & 2: session-error-recovery state machine — edge probes, mass-exit breaker, fail-closed eligibility, atomic pre-click gate, native RPC, and dispose cleanup', async () => {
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

  // 1. Atomic pre-click gate blocks when composer has text or is focused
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

  // 2. Fail-closed eligibility blocks mutating tools (run_command / write_file)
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

  // 3. Offline blocks cloud model, but allows 127.0.0.1 local custom model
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

  // 4. Executing scheduled auto-retry passes atomic pre-click gate and clicks native Retry button
  turnAnchorNow = 'u3:s5:e5';
  const execTimer = pendingTimers.find((t) => !t.cleared);
  assert.ok(execTimer);
  await execTimer.fn();
  assert.equal(retryClicks, 1);

  // 5. Background session without native retry RPC NEVER forges prompts — alert-only + focus action
  const bgRes = await ctrl.handleLiveSessionFault(SID_B, mutFault, {
    turnAnchor: 'u1:s2:e2',
    toolsSinceLastUser: []
  });
  assert.equal(bgRes.mode, 'alert_only');
  assert.equal(bgRes.reason, 'background_no_native_retry_rpc');

  // 6. Mass-exit circuit breaker trips when >= 4 sessions exit within 1500ms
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

  // 7. Planned LS restart silences alerts and cancels pending retries
  win.dispatchEvent({ type: 'ag:ls-hot-restart-before' });
  assert.equal(ctrl.isPlannedLsRestartActive(nowMs), true);
  const silenced = await ctrl.onSendRpcFailure({
    dispatchId: 'd1',
    cascadeId: SID_A,
    error: new Error('Failed to fetch')
  });
  assert.equal(silenced.handled, false);

  // 8. Coordinator navigate event routes only valid UUID
  ctrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: '../invalid' });
  ctrl.handleCoordinatorPushEvent({ type: 'navigate', cascadeId: SID_B });
  assert.deepEqual(navigated, [SID_B]);

  ctrl.dispose();

  // 9. Edge cases: AbortError filtered vs connection aborted preserved, 429 > 60s denied, native LS retry RPC works in background, consecutive retry timeout escalates to checkLsHealth
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: meterCore.classifyRequestError('HTTP 429 Too Many Requests, retry in 90s'),
      toolsSinceLastUser: []
    }).reason,
    'retry_after_exceeds_limit'
  );
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: meterCore.classifyRequestError('HTTP 429 Too Many Requests, retry in 15s'),
      toolsSinceLastUser: ['view_file', 'grep_search']
    }).eligible,
    true
  );

  const nativeCalls = [];
  const bgTimers = [];
  const bgLsHealth = [];
  const bgCtrl = sessionRecoveryRenderer.createSessionErrorRecoveryController({
    window: win,
    document: doc,
    now: () => nowMs,
    setTimeout: (fn, ms) => {
      const id = bgTimers.length + 1;
      bgTimers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = bgTimers.find((x) => x.id === id);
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
            leaseId: `nl-${nativeCalls.length + 1}`,
            attempt: nativeCalls.length + 1,
            maxFrontendRetries: 2
          }
        : { ok: true },
    checkLsHealth: async (p) => {
      bgLsHealth.push(p);
      return { ok: true };
    }
  });

  // AbortError must be filtered out
  const abortErr = new Error('The user aborted a request');
  abortErr.name = 'AbortError';
  assert.equal(
    (await bgCtrl.onSendRpcFailure({ dispatchId: 'd-ab', cascadeId: SID_B, error: abortErr }))
      .reason,
    'user_canceled'
  );

  // connection aborted in background WITH native LS retry RPC schedules & invokes native retry twice, then escalates to checkLsHealth
  const bgSched1 = await bgCtrl.onSendRpcFailure({
    dispatchId: 'd-net-1',
    cascadeId: SID_B,
    error: new Error('ECONNABORTED connection aborted')
  });
  assert.equal(bgSched1.mode, 'auto_retry_scheduled');
  await bgTimers[0].fn(); // execute native retry #1
  assert.deepEqual(nativeCalls, [SID_B]);
  await bgTimers[1].fn(); // verify timeout #1 -> consecutive=1

  const bgSched2 = await bgCtrl.onSendRpcFailure({
    dispatchId: 'd-net-2',
    cascadeId: SID_B,
    error: new Error('ECONNABORTED connection aborted')
  });
  assert.equal(bgSched2.mode, 'auto_retry_scheduled');
  await bgTimers[2].fn(); // execute native retry #2
  assert.deepEqual(nativeCalls, [SID_B, SID_B]);
  await bgTimers[3].fn(); // verify timeout #2 -> consecutive=2 -> escalate!
  assert.equal(bgLsHealth.length, 1);
  assert.equal(bgLsHealth[0].cascadeId, SID_B);
  assert.equal(bgLsHealth[0].reason, 'consecutive_retry_timeout');
  bgCtrl.dispose();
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

  // Verify IDE bridge /turn-state forwards force & includeTailError and /session-recovery-action works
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
  // 1. classifyRequestError: connection/stream aborted, bare overloaded, and retry-after units (ms / minutes)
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
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: rlMs,
      toolsSinceLastUser: []
    }).eligible,
    true
  );

  const rlMin = meterCore.classifyRequestError('HTTP 429 Too Many Requests: retry in 2 minutes');
  assert.equal(rlMin.kind, 'rate_limited');
  assert.equal(rlMin.retryAfterSec, 120);
  assert.equal(
    meterCore.evaluateRetryEligibility({
      autoRetryEnabled: true,
      classification: rlMin,
      toolsSinceLastUser: []
    }).reason,
    'retry_after_exceeds_limit'
  );

  // 2. Tool step with top-level errorMessage is NOT misclassified as fatal ERROR_MESSAGE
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

  // 3. summarize attaches stepIndex
  const sumWithStep = meterCore.summarize({
    stepIndices: [7],
    chatModel: { model: 'gemini-4-argon', retryInfos: [{ error: 'HTTP 503 Service Unavailable' }] }
  });
  assert.equal(sumWithStep.stepIndex, 7);

  // 4. Fail-closed tail truncation: long turn where stepOffset > lastUserStepIndex + 1 sets toolsTruncated = true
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

  // 5. Same-turn recovery clears earlier errorStep and earlier failed GM row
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

  // 6. collectTurnState falls back from verbosity 3 to verbosity 1 if verbosity 3 rejects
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

  // 7. inspectEmptyResponseGuardStateSync does NOT leak another session's top-level last_recovered_at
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

  // 8. BaseWindow (contentView.children[].webContents) focusAndNavigateToCascade & findTargetWindow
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

  // 9. Webhook scrubbing covers file:// URIs, /app/ POSIX paths, and JWT/GOCSPX/Slack tokens
  const scrubbed = meterWebhook.scrubSensitiveText(
    'file:///D:/secret/k.pem /app/config/.env GOCSPX-abc123xyz987 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig xoxb-1234567890-abcdef',
    300
  );
  assert.equal(
    scrubbed,
    '[REDACTED_PATH] [REDACTED_PATH] [REDACTED_SECRET] [REDACTED_JWT] [REDACTED_SECRET]'
  );
  assert.doesNotMatch(scrubbed, /k\.pem|\.env|abc123xyz987|GOCSPX-|eyJhbGci|xoxb-/i);

  // 10. Session recovery state machine: own retry dispatch is NOT canceled by onUserSentMessage, RUNNING does NOT prematurely succeed, failed exit increments circuit & schedules attempt 2 with 2x backoff, uppercase UUIDs normalized, Home screen treated as background, localized Retry button matched
  const { doc, win, makeEl } = createFakeDom();
  const convView = makeEl('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const codeBlock = makeEl('pre');
  const fakeCodeBtn = makeEl('button');
  fakeCodeBtn.textContent = 'Retry';
  fakeCodeBtn.closest = (sel) => (sel.includes('pre') ? codeBlock : null);
  codeBlock.appendChild(fakeCodeBtn);
  convView.appendChild(codeBlock);

  const zhRetryBtn = makeEl('button');
  zhRetryBtn.textContent = '重试';
  let zhClicks = 0;
  zhRetryBtn.addEventListener('click', () => {
    zhClicks += 1;
    // Simulate host SendUserCascadeMessage firing immediately upon Retry click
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

  // Uppercase UUID baseline & stay-running must NOT false-exit
  ctrl2.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A.toUpperCase()])
  });
  const stayRunning = ctrl2.observeHostTrajectoryTick({
    hasHostStore: true,
    runningIds: new Set([SID_A.toUpperCase()])
  });
  assert.deepEqual(stayRunning.exited, []);

  // Home screen (routeNow = '') treats failed session as background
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
  assert.equal(homeRes.reason, 'background_no_native_retry_rpc');

  // Foreground send RPC failure passes gate when getCurrentTurnAnchor returns 'u1:s2' unchanged
  routeNow = SID_A;
  const sched1 = await ctrl2.onSendRpcFailure({
    dispatchId: 'd-own-1',
    cascadeId: SID_A,
    error: new Error('HTTP 503 Service Unavailable')
  });
  assert.equal(sched1.mode, 'auto_retry_scheduled');
  assert.equal(sched1.attempt, 1);
  const firstDelay = sched1.delayMs;

  // Fire attempt 1 -> clicks localized '重试' -> triggers onUserSentMessage(SID_A) which must NOT cancel own lease!
  await timers2[0].fn();
  assert.equal(zhClicks, 1);
  assert.equal(
    coord2.getState({ cascadeId: SID_A }).activeLease?.attempt,
    1,
    'own retry dispatch must preserve active lease'
  );

  // Entering RUNNING must NOT prematurely release lease as succeeded
  ctrl2.observeHostTrajectoryTick({ hasHostStore: true, runningIds: new Set([SID_A]) });
  assert.equal(
    coord2.getState({ cascadeId: SID_A }).activeLease?.attempt,
    1,
    'RUNNING start must not prematurely release lease'
  );

  // Exit probe STILL sees fault -> releases attempt 1 as failed (circuit failures=1) & schedules attempt 2 with 2x backoff!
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

  // Attempt 2 executes & succeeds on exit probe -> releases lease & resets provider circuit to 0!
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

  // 11. Static wiring audit on src/renderer/main.js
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
  assert.match(glueMatch[1], /activeAccountEmail/);
  assert.doesNotMatch(glueMatch[1], /state\.planStatus/);
  // Verify observeHostTrajectoryTick runs in tick() outside !document.hidden and independent of autoSessionStatusEnabled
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
  // Issue 1: Split-pane Retry button strictly scoped to target pane (both auto pre-click gate and manual retry)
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

  // Split-pane missing stageEl must NOT fall back to Pane A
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

  // Manual retry rejects null domScope and mismatched current route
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

  // Issue 2: Non-reversible deterministic account email hashing prevents plaintext email leakage into IPC providerKey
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
    /sessionErrorRecoveryCtrl\.observeActiveScanSnapshot\([\s\S]*?\.catch\(/,
    'main.js scan() must wire observeActiveScanSnapshot fallback with rejection guard'
  );

  // Coordinator state using hashed providerKey (and defense-in-depth if raw email is ever passed directly) contains zero plaintext email characters
  const hashedCoord = createSessionRecoveryCoordinator({ getWindows: () => [] });
  const providerKey = `${h1}:gemini-4-argon`;
  const leaseHashed = hashedCoord.acquireRetryLease(
    { cascadeId: SID_A, turnAnchor: 'u1:s2:e2', providerKey, hostRetryCount: 0 },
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
      hostRetryCount: 0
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

  // Issue 3: Non-Redux fallback foreground interruption detection via observeActiveScanSnapshot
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

  // 3a. Initial IDLE scan with historical error (no prior RUNNING) must NOT fire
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

  // 3b. RUNNING -> IDLE with recent fault & read-only tools schedules auto-retry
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

  // 3c. RUNNING -> IDLE with mutating tool fails closed to alert_only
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

  // 3d. RUNNING -> IDLE with hasRecoveryGuardTag fails closed to alert_only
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

  // 3e. RUNNING -> IDLE when toolsSinceLastUser is omitted and tail fetch unavailable -> fail-closed turn_tools_unverified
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

  // 3f. RUNNING -> IDLE when toolsSinceLastUser is omitted and tail fetch confirms read-only tools -> auto_retry_scheduled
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

  // 3g. RUNNING -> IDLE with stale error (> 60s) is rejected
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

  // 3g2. evaluateTerminalTurnFault must not coerce null currentLastUserStepIndex to 0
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

  // 3g3. Async race guards during fetchTurnStateTail: user sends message mid-await, tailFault returns canceled, or tailFault confirms recovery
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

  // tailFault returns user cancel -> must NOT fall back to stale snapshotFault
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

  // tailFault confirms turn progressed cleanly without error -> must NOT alert/retry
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

  // 3h. Once Redux host baseline is observed, observeActiveScanSnapshot becomes a strict no-op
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

  // Issue 4: showSessionErrorAlertBanner sets aria-live="off" & role="region" BEFORE updating text on pure countdown ticks, and countdown=0 does not flash manual error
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

  // Instrument descNode textContent setter to confirm aria-live="off" & role="region" BEFORE text mutation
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

  // Background -> foreground mode change re-enables assertive alert announcement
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

  // Attempt transition (1 -> 2) re-enables assertive announcement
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

  // Countdown tick on attempt 2 goes back to "off" + "region"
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

  // Mode transition from countdown (warn) to manual error (err) re-enables assertive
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

  // Different cascadeId re-enables assertive even if already in countdown mode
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

  // Dismiss resets role="alert" & aria-live="assertive"
  AGUiFeedback.dismissSessionErrorAlertBanner(a11yDoc);
  assert.equal(banner1.getAttribute('aria-live'), 'assertive');
  assert.equal(banner1.getAttribute('role'), 'alert');

  // Countdown interval reaching remainSec=0 must NOT flash a manual error banner before executeTimer runs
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

  // Issue 5: sidebar-status navigateToConversation rejects path traversal and unsafe sessionId inputs without breaking valid IDs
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
