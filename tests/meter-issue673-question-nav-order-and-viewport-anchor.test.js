'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const cmdkMod = require(path.join(ROOT, 'src', 'renderer', 'command-palette-and-nav.js'));
const { buildRenderer } = require(path.join(ROOT, 'scripts', 'build-renderer.js'));
const { findBrowserExecutable, CdpClient } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const HTTP_LOOPBACK = ['http:', '', '127.0.0.1'].join('/');

async function allocateFreeTcpPort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const freePort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return freePort;
}

function readRepoUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractFunctionBlock(src, marker) {
  const startIdx = src.indexOf(marker);
  assert.ok(startIdx >= 0, `Missing marker: ${marker}`);
  const arrowIdx = src.indexOf('=>', startIdx);
  const braceOpen = src.indexOf('{', arrowIdx >= 0 ? arrowIdx + 2 : startIdx);
  assert.ok(braceOpen >= 0, `Missing opening brace for: ${marker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceOpen; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      if (inSingle || inDouble || inTemplate) escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return src.slice(startIdx, i + 1);
      }
    }
  }
  throw new Error(`Unbalanced braces for: ${marker}`);
}

function createMiniDomEnv() {
  const storageMap = new Map();
  const localStorage = {
    getItem(k) {
      return storageMap.has(String(k)) ? storageMap.get(String(k)) : null;
    },
    setItem(k, v) {
      storageMap.set(String(k), String(v));
    },
    removeItem(k) {
      storageMap.delete(String(k));
    }
  };

  class ClassList {
    constructor(el) {
      this.el = el;
    }
    _set() {
      return new Set(
        String(this.el.className || '')
          .split(/\s+/)
          .filter(Boolean)
      );
    }
    contains(tok) {
      return this._set().has(tok);
    }
  }

  class El {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.nodeType = 1;
      this.ownerDocument = doc;
      this.id = '';
      this.className = '';
      this.classList = new ClassList(this);
      this.hidden = false;
      this.textContent = '';
      this._innerHTML = '';
      this.style = {};
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.listeners = new Map();
      this._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      this._docOrder = -1;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument?.body || cur === this.ownerDocument?.documentElement)
          return true;
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(v) {
      this._innerHTML = String(v || '');
      this.textContent = this._innerHTML.replace(/<[^>]+>/g, '');
    }
    compareDocumentPosition(other) {
      if (!other || other === this) return 0;
      if (this._docOrder >= 0 && other._docOrder >= 0) {
        return this._docOrder < other._docOrder ? 4 : 2;
      }
      return 1;
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attributes.set(key, val);
      if (key === 'id') this.id = val;
      if (key === 'class') this.className = val;
    }
    getAttribute(k) {
      return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null;
    }
    removeAttribute(k) {
      this.attributes.delete(String(k));
    }
    appendChild(ch) {
      if (!ch) return ch;
      ch.remove?.();
      ch.parentElement = this;
      ch.parentNode = this;
      this.children.push(ch);
      return ch;
    }
    removeChild(ch) {
      const idx = this.children.indexOf(ch);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        ch.parentElement = null;
        ch.parentNode = null;
      }
      return ch;
    }
    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement || cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const e = ev || { type: '' };
      if (!e.target) e.target = this;
      if (!e.preventDefault)
        e.preventDefault = () => {
          e.defaultPrevented = true;
        };
      if (!e.stopPropagation)
        e.stopPropagation = () => {
          e.stopped = true;
        };
      let cur = this;
      while (cur && !e.stopped) {
        const set = cur.listeners?.get?.(e.type);
        if (set) {
          for (const fn of Array.from(set)) fn(e);
        }
        cur = cur.parentElement || cur.parentNode;
      }
      if (!e.stopped) {
        const docSet = this.ownerDocument?.listeners?.get?.(e.type);
        if (docSet) {
          for (const fn of Array.from(docSet)) fn(e);
        }
      }
      return !e.defaultPrevented;
    }
    click() {
      this.dispatchEvent({ type: 'click', target: this });
    }
    getBoundingClientRect() {
      return this._rect;
    }
    matches(sel) {
      return String(sel || '')
        .split(',')
        .map((s) => s.trim())
        .some((part) => {
          if (!part) return false;
          if (part.startsWith('#')) return this.id === part.slice(1);
          if (part.startsWith('.'))
            return String(this.className || '')
              .split(/\s+/)
              .includes(part.slice(1));
          const attrM = part.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
          if (attrM) {
            const val = this.getAttribute(attrM[1]);
            return attrM[2] !== undefined ? val === attrM[2] : val !== null;
          }
          return this.tagName === part.toUpperCase();
        });
    }
    closest(sel) {
      let cur = this;
      while (cur && cur.matches) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement || cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const doc = {
    defaultView: null,
    head: null,
    body: null,
    documentElement: null,
    listeners: new Map(),
    createElement(tag) {
      return new El(tag, doc);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    getElementById(id) {
      const walk = (n) => {
        if (!n) return null;
        if (n.id === id) return n;
        for (const c of n.children || []) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this.documentElement);
    },
    querySelectorAll(sel) {
      return this.documentElement.querySelectorAll(sel);
    },
    querySelector(sel) {
      return this.documentElement.querySelector(sel);
    }
  };
  doc.documentElement = new El('html', doc);
  doc.head = new El('head', doc);
  doc.body = new El('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const win = {
    innerWidth: 1365,
    innerHeight: 912,
    document: doc,
    localStorage,
    location: { pathname: '/c/sess-673', hash: '' },
    addEventListener() {},
    removeEventListener() {}
  };
  doc.defaultView = win;
  return { doc, win, localStorage };
}

function createResolveNavHarness({
  scrollerHeight = 600,
  scrollHeight = 4000,
  initialScrollTop = 0,
  turnOffsets = [18, 418, 818, 1218, 1618],
  sessionRoute = '11111111-1111-4111-8111-111111111111'
} = {}) {
  const mainSrc = readRepoUtf8('src/renderer/main.js');
  const scrollFnCode = extractFunctionBlock(
    mainSrc,
    'const scrollElementIntoViewport = (el, cid, idx) =>'
  );
  const resolvePropCode = extractFunctionBlock(
    mainSrc,
    'resolveNavigationTarget: (direction, turns, session, helpers = {}) =>'
  );
  const resolveFnCode = resolvePropCode.replace(
    /^resolveNavigationTarget:\s*/,
    'const resolveNavigationTarget = '
  );

  let clockMs = 10000;
  let curScrollTop = initialScrollTop;
  const scroller = {
    scrollHeight,
    clientHeight: scrollerHeight,
    get scrollTop() {
      return curScrollTop;
    },
    set scrollTop(v) {
      const maxTop = Math.max(0, this.scrollHeight - this.clientHeight);
      curScrollTop = Math.max(0, Math.min(maxTop, Number(v) || 0));
    },
    getBoundingClientRect() {
      return {
        top: 40,
        bottom: 40 + this.clientHeight,
        left: 0,
        right: 800,
        width: 800,
        height: this.clientHeight
      };
    },
    addEventListener() {},
    removeEventListener() {}
  };

  const domTurns = turnOffsets.map((offsetTop, idx) => {
    const el = {
      isConnected: true,
      textContent: `Turn ${idx + 1} question`,
      _order: idx,
      compareDocumentPosition(other) {
        if (!other || other === this) return 0;
        return this._order < other._order ? 4 : 2;
      },
      getBoundingClientRect() {
        const top = 40 + offsetTop - scroller.scrollTop;
        return { top, bottom: top + 36, left: 20, right: 760, width: 740, height: 36 };
      }
    };
    return {
      role: 'user',
      turnIndex: idx + 1,
      stepIndex: idx,
      text: el.textContent,
      _domEl: el
    };
  });

  const sandbox = {
    Math,
    Number,
    String,
    Boolean,
    Object,
    Array,
    Date: { now: () => clockMs },
    performance: { now: () => clockMs },
    requestAnimationFrame: (fn) => {
      fn(clockMs);
      return 1;
    },
    cancelAnimationFrame: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: {
      documentElement: {
        getAttribute: (k) => (k === 'data-ag-lite-mode' ? 'true' : null)
      }
    },
    window: {
      innerHeight: 800,
      matchMedia: () => ({ matches: false })
    },
    state: { route: sessionRoute, disposed: false },
    activeScrollCancel: null,
    navAnchor: null,
    lastNavTurnIdx: null,
    lastNavSessionId: '',
    navLoadingOlder: false,
    navLoadOlderTimer: null,
    navResourcesCleaned: false,
    sameRouteId: (a, b) => Boolean(a && b && String(a).toLowerCase() === String(b).toLowerCase()),
    cancelActiveNavScroll: () => {
      if (typeof sandbox.activeScrollCancel === 'function') {
        sandbox.activeScrollCancel();
        sandbox.activeScrollCancel = null;
      }
    },
    findScrollContainer: () => scroller,
    scrollTargetWithinLocalPaneScroller: () => {},
    flashNavTargetEl: () => {},
    getActiveConvRoot: () => ({ querySelector: () => null }),
    collectNativeDomUserMessages: () => domTurns,
    resolveCmdPaletteSessionId: () => String(sessionRoute).toLowerCase(),
    normalizeCmdPaletteSessionId: (v) =>
      String(v || '')
        .trim()
        .toLowerCase()
  };

  vm.createContext(sandbox);
  const exportsObj = vm.runInContext(
    `(() => { ${scrollFnCode}; ${resolveFnCode}; return { scrollElementIntoViewport, resolveNavigationTarget }; })()`,
    sandbox
  );

  return {
    scroller,
    domTurns,
    sandbox,
    scrollElementIntoViewport: exportsObj.scrollElementIntoViewport,
    resolveNavigationTarget: exportsObj.resolveNavigationTarget,
    advanceClock: (ms) => {
      clockMs += ms;
    }
  };
}

test('Issue673-Unit-1: getUserTurns preserves DOM document order with mixed/inverted stepIndex, keeps non-DOM stepIndex sort, fixes !customHandled DOM stepping, and walks 24 Fiber hops', () => {
  const env = createMiniDomEnv();
  const conv = env.doc.createElement('div');
  conv.setAttribute('data-testid', 'conversation-view');
  conv._rect = { left: 200, top: 40, right: 1200, bottom: 860, width: 1000, height: 820 };
  env.doc.body.appendChild(conv);

  let currentStepRaw = 14;
  let activeMessages = [];
  const jumped = [];

  const ctrl = cmdkMod.createCommandPaletteAndNavController({
    document: env.doc,
    window: env.win,
    storage: env.localStorage,
    lang: 'zh-CN',
    observeChatDom: false,
    getCurrentSession: () => ({ cascadeId: 'sess-673' }),
    getCurrentStepIndex: () => currentStepRaw,
    getCurrentSessionMessages: () => activeMessages,
    onJumpToMessage: (payload) => jumped.push(payload)
  });
  ctrl.start();

  const plainMessages = [
    { role: 'user', stepIndex: 9, turnIndex: 3, text: 'Q3' },
    { role: 'assistant', stepIndex: 10, text: 'A3' },
    { role: 'user', stepIndex: 0, turnIndex: 1, text: 'Q1' },
    { role: 'user', stepIndex: 4, turnIndex: 2, text: 'Q2' }
  ];
  assert.deepEqual(
    ctrl.getUserTurns(plainMessages).map((m) => m.stepIndex),
    [0, 4, 9],
    'Plain non-DOM message arrays must still sort ascending by stepIndex'
  );

  const mixedSteps = [52, 53, 14, 54, 30, 55, 0, 1, 2, 77];
  const domNodes = mixedSteps.map((step, i) => {
    const el = env.doc.createElement('div');
    el.setAttribute('data-testid', 'user-message');
    el.setAttribute('data-ag-step-index', String(step));
    el.textContent = `Question ${i + 1}`;
    el._docOrder = i;
    conv.appendChild(el);
    return {
      role: 'user',
      stepIndex: step,
      turnIndex: i + 1,
      text: el.textContent,
      _domEl: el
    };
  });

  const scrambledInput = [
    domNodes[7],
    domNodes[2],
    domNodes[9],
    domNodes[0],
    domNodes[5],
    domNodes[1],
    domNodes[8],
    domNodes[3],
    domNodes[6],
    domNodes[4]
  ];
  const orderedDom = ctrl.getUserTurns(scrambledInput);
  assert.deepEqual(
    orderedDom.map((m) => m.turnIndex),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    'DOM-backed turns must sort strictly by document position even when stepIndex values are inverted/mixed'
  );
  assert.deepEqual(
    orderedDom.map((m) => m.stepIndex),
    mixedSteps
  );

  const disconnectedNodes = [
    { role: 'user', stepIndex: 88, turnIndex: 1, text: 'D1', _domEl: { textContent: 'D1' } },
    { role: 'user', stepIndex: 12, turnIndex: 2, text: 'D2', _domEl: { textContent: 'D2' } },
    { role: 'user', stepIndex: 5, turnIndex: 3, text: 'D3', _domEl: { textContent: 'D3' } }
  ];
  assert.deepEqual(
    ctrl.getUserTurns(disconnectedNodes).map((m) => m.turnIndex),
    [1, 2, 3],
    'DOM-backed turns without compareDocumentPosition must fall back to turnIndex/original order, never mixed stepIndex'
  );

  activeMessages = domNodes.slice(0, 5);
  currentStepRaw = 14;
  jumped.length = 0;
  const prevFallback = ctrl.jumpToQuestion('prev');
  assert.equal(prevFallback.ok, true);
  assert.equal(
    prevFallback.target.stepIndex,
    53,
    'DOM fallback prev from step 14 (idx 2) must step to idx 1 (step 53)'
  );
  const nextFallback = ctrl.jumpToQuestion('next');
  assert.equal(nextFallback.ok, true);
  assert.equal(
    nextFallback.target.stepIndex,
    54,
    'DOM fallback next from step 14 (idx 2) must step to idx 3 (step 54)'
  );

  const deepFiberEl = env.doc.createElement('div');
  deepFiberEl.setAttribute('data-testid', 'user-message');
  deepFiberEl.textContent = 'Deep fiber turn';
  let fiberCursor = { memoizedProps: { stepIndex: 42 }, return: null };
  for (let h = 0; h < 18; h += 1) {
    fiberCursor = { memoizedProps: {}, return: fiberCursor };
  }
  deepFiberEl.__reactFiber$test = fiberCursor;
  conv.appendChild(deepFiberEl);
  ctrl.enhanceMessageStars(conv);
  assert.equal(
    deepFiberEl.getAttribute('data-ag-step-index'),
    '42',
    'extractStepIndexFromFiber must resolve stepIndex across up to 24 fiber hops'
  );

  ctrl.dispose();
});

test('Issue673-Unit-2: viewport geometric baseline handles non-scrollable short chats, long-reply bottom turn, case-insensitive sessionId via sameRouteId, expectedScrollTop drift, and pollOlder stepIndex', () => {
  const shortH = createResolveNavHarness({
    scrollerHeight: 700,
    scrollHeight: 520,
    initialScrollTop: 0,
    turnOffsets: [16, 110, 210, 310, 410]
  });
  const shortPrev = shortH.resolveNavigationTarget('prev', shortH.domTurns, {
    cascadeId: shortH.sandbox.state.route
  });
  assert.equal(shortPrev.handled, true);
  assert.equal(shortPrev.boundary, undefined);
  assert.equal(
    shortPrev.target.turnIndex,
    4,
    'Non-scrollable 5-turn chat prev without navAnchor must step to Turn 4, not stick at Turn 1'
  );

  const shortNext = shortH.resolveNavigationTarget('next', shortH.domTurns, {
    cascadeId: shortH.sandbox.state.route
  });
  assert.equal(shortNext.handled, true);
  assert.equal(
    shortNext.target.turnIndex,
    2,
    'Non-scrollable 5-turn chat next without navAnchor must step to Turn 2'
  );

  const longReplyH = createResolveNavHarness({
    scrollerHeight: 600,
    scrollHeight: 3600,
    initialScrollTop: 3000,
    turnOffsets: [20, 620, 1220, 1820, 2600]
  });
  const bringLastInView = longReplyH.resolveNavigationTarget('prev', longReplyH.domTurns, {
    cascadeId: longReplyH.sandbox.state.route
  });
  assert.equal(bringLastInView.handled, true);
  assert.equal(
    bringLastInView.target.turnIndex,
    5,
    'When last turn prompt scrolled above viewport at bottom, prev must bring Turn 5 into view first'
  );

  const cidLower = 'aabbccdd-1111-4111-8111-111111111111';
  const cidUpper = 'AABBCCDD-1111-4111-8111-111111111111';
  const anchorH = createResolveNavHarness({
    scrollerHeight: 600,
    scrollHeight: 4200,
    initialScrollTop: 1200,
    turnOffsets: [20, 420, 820, 1220, 1620, 2020],
    sessionRoute: cidLower
  });
  anchorH.scrollElementIntoViewport(anchorH.domTurns[3]._domEl, cidLower, 3);
  assert.equal(anchorH.sandbox.navAnchor.sessionId, cidLower);
  assert.equal(anchorH.sandbox.navAnchor.expectedScrollTop, 1202);

  const upperRes = anchorH.resolveNavigationTarget('next', anchorH.domTurns, {
    cascadeId: cidUpper
  });
  assert.equal(upperRes.handled, true);
  assert.equal(
    upperRes.target.turnIndex,
    5,
    'Case-insensitive UUID sessionId must keep navAnchor intact via sameRouteId'
  );

  anchorH.scroller.scrollTop = 402;
  const afterManualDrag = anchorH.resolveNavigationTarget('next', anchorH.domTurns, {
    cascadeId: cidLower
  });
  assert.equal(afterManualDrag.handled, true);
  assert.equal(
    anchorH.sandbox.navAnchor,
    null,
    'Manual scroll drift > 28px from expectedScrollTop must invalidate navAnchor'
  );
  assert.equal(
    afterManualDrag.target.turnIndex,
    3,
    'After manual scroll to Turn 2, next must land on Turn 3 instead of stale Turn 5'
  );

  const mainSrc = readRepoUtf8('src/renderer/main.js');
  assert.match(
    mainSrc,
    /scrollElementIntoViewport\(refreshed\[newPos - 1\]\._domEl,\s*cid,\s*refreshed\[newPos - 1\]\.stepIndex\)/,
    'pollOlder must pass refreshed[newPos - 1].stepIndex into scrollElementIntoViewport'
  );
});

function buildIssue673E2ePageHtml(cid) {
  const turnsHtml = Array.from({ length: 10 }, (_, idx) => {
    const n = idx + 1;
    const topPx = 24 + idx * 280;
    return [
      `<div class="turn-block" id="turn-block-${n}" style="top: ${topPx}px;">`,
      `  <div class="user-q" id="user-turn-${n}" data-testid="user-message" data-ag-step-index="0">第 ${n} 轮提问：验证排序与锚点定位 (${n})</div>`,
      `  <div class="assistant-reply">第 ${n} 轮助手回复正文，包含多行内容以形成真实滚动高度。</div>`,
      `</div>`
    ].join('\n');
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Issue #673 Question Nav Order & Viewport Anchor E2E</title>
<style>
  :root {
    --background: #141414;
    --foreground: #ececef;
    --card: #1c1c1f;
    --muted: #1b1b1e;
    --muted-foreground: #94a3b8;
    --border: rgba(255, 255, 255, 0.12);
    --accent: rgba(128, 128, 128, 0.16);
    --primary: #3b82f6;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--background);
    color: var(--foreground);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    overflow: hidden;
  }
  .workbench {
    display: flex;
    width: 100vw;
    height: 100vh;
  }
  .chat-column {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .pane-header {
    height: 38px;
    border-bottom: 1px solid var(--border);
  }
  [data-testid="autoscroll-viewport"] {
    position: relative;
    height: 600px;
    flex: 0 0 600px;
    overflow-y: auto;
    padding: 0 24px;
  }
  .scroll-canvas {
    position: relative;
    height: 2960px;
    width: 100%;
  }
  .turn-block {
    position: absolute;
    left: 0;
    right: 0;
    width: 700px;
  }
  .user-q {
    height: 44px;
    padding: 10px 14px;
    border-radius: 10px;
    background: var(--card);
    border: 1px solid var(--border);
    font-size: 13px;
  }
  .assistant-reply {
    margin-top: 10px;
    height: 180px;
    padding: 12px 14px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.03);
    font-size: 13px;
  }
  .composer-wrap {
    margin-top: auto;
    padding: 10px 24px;
    border-top: 1px solid var(--border);
  }
</style>
</head>
<body>
<div class="workbench">
  <main class="chat-column" data-testid="conversation-view" data-focused="true" data-cascade-id="${cid}">
    <div class="pane-header"></div>
    <div id="chat-scroller" data-testid="autoscroll-viewport">
      <div class="scroll-canvas" id="scroll-canvas">
${turnsHtml}
      </div>
    </div>
    <div class="composer-wrap" data-testid="composer">
      <textarea aria-label="Chat input" rows="1" style="width:100%;background:transparent;color:inherit;border:1px solid var(--border);border-radius:8px;padding:6px;"></textarea>
    </div>
  </main>
</div>
<script>
  (function () {
    try { window.history.replaceState({}, '', '/c/${cid}'); } catch (e) {}
    try {
      localStorage.setItem('ag_display_mode', 'compact');
      localStorage.setItem('ag_question_nav_capsule_enabled', 'true');
    } catch (e) {}
    var prefs = {
      panelLanguage: 'zh-CN',
      themeMode: 'dark',
      displayMode: 'compact',
      questionNavCapsuleEnabled: true,
      compactModeToggleGuideSeen: true,
      dualModeShowcaseV1017Seen: true
    };
    window.contextMeterAPI = {
      getSettings: async function () { return { ok: true, displayMode: prefs.displayMode, uiPreferences: Object.assign({}, prefs) }; },
      saveSettings: async function (patch) {
        if (patch && typeof patch === 'object' && patch.uiPreferences) Object.assign(prefs, patch.uiPreferences);
        return { ok: true, uiPreferences: Object.assign({}, prefs) };
      },
      getPluginState: async function () { return { ok: true, pluginName: 'context-meter', enabled: true, explicit: true }; },
      getRuntimeInfo: async function () { return { ok: true, version: '1.2.37', backendVersion: '1.2.37', backendSource: 'electron-ipc' }; },
      getQuota: async function () { return { ok: true, data: { ok: true, snapshot: { syncState: 'fresh', pools: [] } } }; },
      getAccountsOverview: async function () { return { ok: true, accounts: [], autoSwitch: { enabled: false } }; },
      getTokenHistory: async function () { return { ok: true, ledger: { records: [] } }; },
      scan: async function () {
        return {
          ok: true,
          data: {
            found: true,
            cascadeId: '${cid}',
            conversation: '${cid}',
            model: 'gemini-4-neon-high',
            contextUsed: 120000,
            contextLimit: 1000000,
            turns: 10,
            steps: 20
          }
        };
      },
      getSessionTimeline: async function () {
        return {
          ok: true,
          data: {
            cascadeId: '${cid}',
            turns: Array.from({ length: 10 }, function (_, i) { return { turnIndex: i + 1, stepIndex: i * 2 }; }),
            contextFromDb: { groups: [] }
          }
        };
      },
      onUpdate: function () { return function () {}; }
    };
  })();
</script>
<script src="/meter-core.js"></script>
<script src="/meter-renderer.js"></script>
</body>
</html>`;
}

test(
  'Issue673-Chromium-E2E: 10-turn mixed/inverted stepIndex prev/next monotonicity, boundary toasts, short-reply +52px, top-banner +84px, manual expectedScrollTop invalidation, and case-insensitive sessionId',
  { timeout: 90000 },
  async (t) => {
    const browserInfo = findBrowserExecutable();
    const browserExe = typeof browserInfo === 'string' ? browserInfo : browserInfo?.path;
    if (!browserExe) {
      t.skip('No local Chromium/Edge binary found');
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue673-e2e-'));
    const profileDir = path.join(tmpDir, 'profile');
    const tmpBundlePath = path.join(tmpDir, 'meter-renderer-issue673.js');
    fs.mkdirSync(profileDir, { recursive: true });

    buildRenderer({ targetFile: tmpBundlePath });
    const rendererJs = fs.readFileSync(tmpBundlePath, 'utf8');
    const coreJs = readRepoUtf8('lib/meter-core.js');
    const cid = '67367367-6736-4673-8673-673673673673';
    const pageHtml = buildIssue673E2ePageHtml(cid);

    const server = http.createServer((req, res) => {
      const reqPath = String(req.url || '/').split('?')[0];
      if (reqPath === '/meter-core.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(coreJs);
        return;
      }
      if (reqPath === '/meter-renderer.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(rendererJs);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const cdpPort = await allocateFreeTcpPort();

    let proc = null;
    let cdp = null;
    let browserCdp = null;
    try {
      proc = spawn(
        browserExe,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-extensions',
          '--disable-background-networking',
          '--window-size=1440,900',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${profileDir}`,
          `${HTTP_LOOPBACK}:${port}/c/${cid}`
        ],
        { stdio: 'ignore', windowsHide: true }
      );

      let wsUrl = '';
      let browserWsUrl = '';
      for (let i = 0; i < 80; i += 1) {
        try {
          const verRes = await fetch(`${HTTP_LOOPBACK}:${cdpPort}/json/version`);
          if (verRes.ok) {
            const verJson = await verRes.json();
            if (verJson?.webSocketDebuggerUrl) browserWsUrl = verJson.webSocketDebuggerUrl;
          }
          const listRes = await fetch(`${HTTP_LOOPBACK}:${cdpPort}/json/list`);
          if (listRes.ok) {
            const targets = await listRes.json();
            const pageTarget = targets.find(
              (item) => item.type === 'page' && String(item.url || '').includes(`:${port}/c/${cid}`)
            );
            if (pageTarget?.webSocketDebuggerUrl) {
              wsUrl = pageTarget.webSocketDebuggerUrl;
              break;
            }
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(wsUrl, 'Expected Chromium CDP target');
      if (browserWsUrl) {
        browserCdp = new CdpClient(browserWsUrl);
        await browserCdp.connect();
      }

      cdp = new CdpClient(wsUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      for (let i = 0; i < 80; i += 1) {
        const ready = await cdp.evaluate(
          `Boolean(window.__agRsiProductivityCtrls?.cmd && document.querySelector('#ag-cmdk-nav-root [data-ag-nav-action="prev"]'))`
        );
        if (ready) break;
        await new Promise((r) => setTimeout(r, 60));
      }

      const e2eResult = await cdp.evaluate(`(() => {
        const scroller = document.getElementById('chat-scroller');
        const cmd = window.__agRsiProductivityCtrls.cmd;
        const prevBtn = document.querySelector('#ag-cmdk-nav-root [data-ag-nav-action="prev"]');
        const nextBtn = document.querySelector('#ag-cmdk-nav-root [data-ag-nav-action="next"]');
        const toastEl = document.querySelector('#ag-cmdk-nav-root [data-ag-nav-toast]');
        const turnEls = Array.from({ length: 10 }, (_, i) => document.getElementById('user-turn-' + (i + 1)));
        const blockEls = Array.from({ length: 10 }, (_, i) => document.getElementById('turn-block-' + (i + 1)));

        document.documentElement.setAttribute('data-ag-lite-mode', 'true');

        const setStepIndices = (arr) => {
          arr.forEach((step, idx) => {
            turnEls[idx].setAttribute('data-ag-step-index', String(step));
          });
        };

        const setDefaultLayout = () => {
          document.getElementById('scroll-canvas').style.height = '2960px';
          blockEls.forEach((b, idx) => {
            b.style.top = (24 + idx * 280) + 'px';
          });
        };

        const getNearestAlignedTurnIndex = () => {
          const vpTop = scroller.getBoundingClientRect().top;
          let bestIdx = -1;
          let bestDist = Infinity;
          turnEls.forEach((el, idx) => {
            const relTop = el.getBoundingClientRect().top - vpTop;
            const d = Math.abs(relTop - 18);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = idx;
            }
          });
          return {
            bestIdx,
            relTop: Number((turnEls[bestIdx].getBoundingClientRect().top - vpTop).toFixed(2)),
            scrollTop: Math.round(scroller.scrollTop)
          };
        };

        const getFlashedTurnIndex = () => turnEls.findIndex((el) => el.classList.contains('ag-nav-target-lock-flash'));

        const runFullTenTurnCycle = (stepArray) => {
          setDefaultLayout();
          setStepIndices(stepArray);
          toastEl.className = 'ag-nav-toast';
          toastEl.textContent = '';
          const maxScrollTop = scroller.scrollHeight - scroller.clientHeight;
          scroller.scrollTop = maxScrollTop;
          document.dispatchEvent(new WheelEvent('wheel'));

          const prevIndices = [];
          const prevScrollTops = [];
          const prevToastsDuringWalk = [];
          for (let i = 0; i < 9; i += 1) {
            prevBtn.click();
            const flashed = getFlashedTurnIndex();
            prevIndices.push(flashed);
            prevScrollTops.push(Math.round(scroller.scrollTop));
            prevToastsDuringWalk.push(toastEl.classList.contains('is-visible') ? toastEl.textContent : '');
          }

          const scrollTopAtFirst = Math.round(scroller.scrollTop);
          prevBtn.click();
          const firstBoundaryToast = toastEl.classList.contains('is-visible') ? toastEl.textContent : '';
          const scrollTopAfterFirstBoundary = Math.round(scroller.scrollTop);

          toastEl.className = 'ag-nav-toast';
          toastEl.textContent = '';

          const nextIndices = [];
          const nextScrollTops = [];
          const nextToastsDuringWalk = [];
          for (let i = 0; i < 9; i += 1) {
            nextBtn.click();
            const flashed = getFlashedTurnIndex();
            nextIndices.push(flashed);
            nextScrollTops.push(Math.round(scroller.scrollTop));
            nextToastsDuringWalk.push(toastEl.classList.contains('is-visible') ? toastEl.textContent : '');
          }

          const scrollTopAtLast = Math.round(scroller.scrollTop);
          nextBtn.click();
          const lastBoundaryToast = toastEl.classList.contains('is-visible') ? toastEl.textContent : '';
          const scrollTopAfterLastBoundary = Math.round(scroller.scrollTop);

          return {
            stepArray,
            prevIndices,
            prevScrollTops,
            prevToastsDuringWalk,
            scrollTopAtFirst,
            scrollTopAfterFirstBoundary,
            firstBoundaryToast,
            nextIndices,
            nextScrollTops,
            nextToastsDuringWalk,
            scrollTopAtLast,
            scrollTopAfterLastBoundary,
            lastBoundaryToast
          };
        };

        const scenarioA1 = runFullTenTurnCycle([4, 5, 6, 7, 8, 9, 0, 1, 2, 3]);
        const scenarioA2 = runFullTenTurnCycle([52, 53, 14, 54, 30, 55, 0, 1, 2, 77]);

        setDefaultLayout();
        setStepIndices([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
        blockEls[0].style.top = '100px';
        blockEls[1].style.top = '134px';
        blockEls[2].style.top = '494px';
        scroller.scrollTop = 82;
        document.dispatchEvent(new WheelEvent('wheel'));
        const shortReplyBeforeRelTops = [0, 1, 2].map((i) => Number((turnEls[i].getBoundingClientRect().top - scroller.getBoundingClientRect().top).toFixed(2)));
        nextBtn.click();
        const shortReplyLanded = getFlashedTurnIndex();
        const shortReplyAligned = getNearestAlignedTurnIndex();

        setDefaultLayout();
        blockEls[0].style.top = '84px';
        blockEls[1].style.top = '444px';
        scroller.scrollTop = 0;
        document.dispatchEvent(new WheelEvent('wheel'));
        const bannerTurn1RelTop = Number((turnEls[0].getBoundingClientRect().top - scroller.getBoundingClientRect().top).toFixed(2));
        nextBtn.click();
        const bannerLanded = getFlashedTurnIndex();
        const bannerAligned = getNearestAlignedTurnIndex();

        setDefaultLayout();
        scroller.scrollTop = 0;
        document.dispatchEvent(new WheelEvent('wheel'));
        nextBtn.click();
        nextBtn.click();
        nextBtn.click();
        nextBtn.click();
        const beforeManualDragTurn = getFlashedTurnIndex();
        scroller.scrollTop = 286;
        nextBtn.click();
        const afterManualDragTurn = getFlashedTurnIndex();

        const convEl = document.querySelector('[data-testid="conversation-view"]');
        convEl.setAttribute('data-cascade-id', ${JSON.stringify(cid.toUpperCase())});
        nextBtn.click();
        const afterUppercaseCidTurn = getFlashedTurnIndex();

        return {
          scenarioA1,
          scenarioA2,
          scenarioB1: {
            shortReplyBeforeRelTops,
            shortReplyLanded,
            shortReplyAligned
          },
          scenarioB2: {
            bannerTurn1RelTop,
            bannerLanded,
            bannerAligned
          },
          scenarioC: {
            beforeManualDragTurn,
            afterManualDragTurn,
            afterUppercaseCidTurn
          }
        };
      })()`);

      for (const [name, res] of [
        ['Scenario A1 (inverted auto-step)', e2eResult.scenarioA1],
        ['Scenario A2 (mixed Fiber+auto+fallback)', e2eResult.scenarioA2]
      ]) {
        assert.deepEqual(
          res.prevIndices,
          [8, 7, 6, 5, 4, 3, 2, 1, 0],
          `${name}: prev walk must step monotonically [8..0], got ${JSON.stringify(res.prevIndices)}`
        );
        assert.equal(
          res.prevToastsDuringWalk.every((t) => !t),
          true,
          `${name}: prev walk must not trigger premature boundary toast, got ${JSON.stringify(res.prevToastsDuringWalk)}`
        );
        assert.equal(
          res.scrollTopAfterFirstBoundary,
          res.scrollTopAtFirst,
          `${name}: clicking prev at Turn 1 must stay at Turn 1 and never slide to bottom`
        );
        assert.ok(
          res.firstBoundaryToast.includes('第一条'),
          `${name}: clicking prev at Turn 1 must show first-question toast, got "${res.firstBoundaryToast}"`
        );
        assert.deepEqual(
          res.nextIndices,
          [1, 2, 3, 4, 5, 6, 7, 8, 9],
          `${name}: next walk must step monotonically [1..9], got ${JSON.stringify(res.nextIndices)}`
        );
        assert.equal(
          res.nextToastsDuringWalk.every((t) => !t),
          true,
          `${name}: next walk must not trigger premature boundary toast, got ${JSON.stringify(res.nextToastsDuringWalk)}`
        );
        assert.equal(
          res.scrollTopAfterLastBoundary,
          res.scrollTopAtLast,
          `${name}: clicking next at Turn 10 must stay at Turn 10 and never jump upward`
        );
        assert.ok(
          res.lastBoundaryToast.includes('最后一条'),
          `${name}: clicking next at Turn 10 must show last-question toast, got "${res.lastBoundaryToast}"`
        );
      }

      assert.equal(e2eResult.scenarioB1.shortReplyBeforeRelTops[0], 18);
      assert.equal(e2eResult.scenarioB1.shortReplyBeforeRelTops[1], 52);
      assert.equal(
        e2eResult.scenarioB1.shortReplyLanded,
        1,
        'Short-reply Turn 2 at vpTop+52 (< +72) must land on Turn 2 (idx 1), never skip to Turn 3'
      );

      assert.equal(e2eResult.scenarioB2.bannerTurn1RelTop, 84);
      assert.equal(
        e2eResult.scenarioB2.bannerLanded,
        1,
        'At scrollTop=0 with 84px banner pushing Turn 1 to vpTop+84, next must land on Turn 2 (idx 1)'
      );

      assert.equal(
        e2eResult.scenarioC.beforeManualDragTurn,
        4,
        'Four next clicks from Turn 1 land on Turn 5 (idx 4)'
      );
      assert.equal(
        e2eResult.scenarioC.afterManualDragTurn,
        2,
        'Manual scrollbar drag to Turn 2 without wheel event must invalidate stale Turn 5 anchor and land on Turn 3 (idx 2)'
      );
      assert.equal(
        e2eResult.scenarioC.afterUppercaseCidTurn,
        3,
        'Uppercase UUID sessionId must preserve navAnchor via sameRouteId and advance from Turn 3 (idx 2) to Turn 4 (idx 3)'
      );

      if (process.env.AG_ISSUE673_PRINT_METRICS === '1') {
        console.log(JSON.stringify(e2eResult));
      }
    } finally {
      try {
        await (browserCdp || cdp)?.send('Browser.close');
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
      try {
        cdp?.close();
      } catch {}
      try {
        browserCdp?.close();
      } catch {}
      try {
        proc?.kill();
      } catch {}
      try {
        server.close();
      } catch {}
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }
);
