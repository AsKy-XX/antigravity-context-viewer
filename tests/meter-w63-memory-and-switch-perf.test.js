'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const CORE_PATH = path.join(REPO_ROOT, 'lib', 'meter-core.js');
const RENDERER_PATH = path.join(REPO_ROOT, 'lib', 'meter-renderer.js');
const collector = require(path.join(REPO_ROOT, 'lib', 'meter-collector.js'));

function makeUuid(idx) {
  const hex = idx.toString(16).padStart(12, '0');
  return `11111111-2222-4333-8444-${hex}`;
}

function createFakeDomEnv(options = {}) {
  const stepRectCalls = { count: 0 };
  const allElements = [];
  const idMap = new Map();
  const windowListeners = new Map();
  const docListeners = new Map();
  const rafQueue = [];
  let rafSeq = 0;

  function makeClassList(el) {
    return {
      add(...cls) {
        const cur = new Set(
          String(el.className || '')
            .split(/\s+/)
            .filter(Boolean)
        );
        for (const c of cls) if (c) cur.add(c);
        el.className = Array.from(cur).join(' ');
      },
      remove(...cls) {
        const cur = new Set(
          String(el.className || '')
            .split(/\s+/)
            .filter(Boolean)
        );
        for (const c of cls) cur.delete(c);
        el.className = Array.from(cur).join(' ');
      },
      contains(c) {
        return String(el.className || '')
          .split(/\s+/)
          .includes(c);
      },
      toggle(c, force) {
        const has = this.contains(c);
        const next = force !== undefined ? Boolean(force) : !has;
        if (next) this.add(c);
        else this.remove(c);
        return next;
      }
    };
  }

  function matchesSimpleSelector(el, rawSel) {
    if (!el || el.nodeType !== 1) return false;
    const sel = String(rawSel || '').trim();
    if (!sel) return false;
    if (sel.includes(',')) {
      return sel.split(',').some((part) => matchesSimpleSelector(el, part));
    }
    if (sel.includes(' ')) {
      const tokens = sel.split(/\s+/).filter(Boolean);
      const last = tokens[tokens.length - 1];
      if (!matchesSimpleSelector(el, last)) return false;
      let cur = el.parentElement;
      for (let tIdx = tokens.length - 2; tIdx >= 0; tIdx -= 1) {
        const tok = tokens[tIdx];
        if (tok === '>') {
          tIdx -= 1;
          if (!cur || !matchesSimpleSelector(cur, tokens[tIdx])) return false;
          cur = cur.parentElement;
          continue;
        }
        let matched = false;
        while (cur) {
          if (matchesSimpleSelector(cur, tok)) {
            matched = true;
            cur = cur.parentElement;
            break;
          }
          cur = cur.parentElement;
        }
        if (!matched) return false;
      }
      return true;
    }
    let rest = sel;
    const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
    if (tagMatch) {
      if (String(el.tagName || '').toUpperCase() !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      if (rest[0] === '#') {
        const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '.') {
        const m = rest.match(/^\.([a-zA-Z0-9_@/-]+)/);
        if (!m || !el.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest[0] === '[') {
        const m = rest.match(/^\[([a-zA-Z0-9_-]+)(?:([*^$]?=)"([^"]*)"(\s*i)?)?\]/);
        if (!m) return false;
        const attrName = m[1];
        const op = m[2] || '';
        const expected = m[3] || '';
        const ci = Boolean(m[4]);
        const actual = el.getAttribute(attrName);
        if (!op) {
          if (actual === null) return false;
        } else if (actual === null) {
          return false;
        } else {
          const a = ci ? actual.toLowerCase() : actual;
          const b = ci ? expected.toLowerCase() : expected;
          if (op === '=' && a !== b) return false;
          if (op === '*=' && !a.includes(b)) return false;
          if (op === '^=' && !a.startsWith(b)) return false;
          if (op === '$=' && !a.endsWith(b)) return false;
        }
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith(':first-child')) {
        const siblings = el.parentElement ? el.parentElement.children : [];
        if (siblings[0] !== el) return false;
        rest = rest.slice(':first-child'.length);
      } else {
        return false;
      }
    }
    return true;
  }

  function createElement(tag, opts = {}) {
    const attrs = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        },
        getPropertyValue(k) {
          return this[k] || '';
        }
      },
      children: [],
      parentElement: null,
      parentNode: null,
      isConnected: false,
      textContent: '',
      innerHTML: '',
      __rect: opts.rect || { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 },
      __isStep: Boolean(opts.isStep),
      get childElementCount() {
        return this.children.length;
      },
      get firstElementChild() {
        return this.children[0] || null;
      },
      get lastElementChild() {
        return this.children[this.children.length - 1] || null;
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
      },
      get previousElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx > 0 ? this.parentElement.children[idx - 1] : null;
      },
      setAttribute(k, v) {
        const val = String(v);
        attrs.set(k, val);
        if (k === 'id') {
          if (this.id && idMap.get(this.id) === this) idMap.delete(this.id);
          this.id = val;
          if (this.isConnected) idMap.set(val, this);
        }
        if (k === 'class') this.className = val;
      },
      getAttribute(k) {
        if (k === 'id' && this.id) return this.id;
        if (k === 'class' && this.className) return this.className;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return this.getAttribute(k) !== null;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'id') {
          if (this.id && idMap.get(this.id) === this) idMap.delete(this.id);
          this.id = '';
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentElement) child.remove();
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        const markConnected = (n, flag) => {
          n.isConnected = flag;
          if (n.id) {
            if (flag) idMap.set(n.id, n);
            else if (idMap.get(n.id) === n) idMap.delete(n.id);
          }
          for (const c of n.children || []) markConnected(c, flag);
        };
        if (this.isConnected) markConnected(child, true);
        return child;
      },
      replaceChildren(...nodes) {
        while (this.children.length > 0) this.children[0].remove();
        for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n);
      },
      insertBefore(node, ref) {
        if (!node) return node;
        if (node.parentElement) node.remove();
        node.parentElement = this;
        node.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
        const markConnected = (n, flag) => {
          n.isConnected = flag;
          if (n.id) {
            if (flag) idMap.set(n.id, n);
            else if (idMap.get(n.id) === n) idMap.delete(n.id);
          }
          for (const c of n.children || []) markConnected(c, flag);
        };
        if (this.isConnected) markConnected(node, true);
        return node;
      },
      after(node) {
        if (!this.parentElement || !node) return;
        const idx = this.parentElement.children.indexOf(this);
        this.parentElement.insertBefore(node, this.parentElement.children[idx + 1] || null);
      },
      remove() {
        if (!this.parentElement) return;
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
        this.parentNode = null;
        const markDisconnected = (n) => {
          n.isConnected = false;
          if (n.id && idMap.get(n.id) === n) idMap.delete(n.id);
          for (const c of n.children || []) markDisconnected(c);
        };
        markDisconnected(this);
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      matches(sel) {
        return matchesSimpleSelector(this, sel);
      },
      closest(sel) {
        let cur = this;
        while (cur && cur.nodeType === 1) {
          if (matchesSimpleSelector(cur, sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children || []) {
            if (matchesSimpleSelector(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect() {
        if (this.__isStep) stepRectCalls.count += 1;
        return this.__rect;
      },
      attachShadow() {
        const sr = createElement('shadow-root');
        sr.isConnected = true;
        sr.getElementById = (id) => sr.querySelector(`#${id}`);
        this.shadowRoot = sr;
        return sr;
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      }
    };
    el.classList = makeClassList(el);
    allElements.push(el);
    return el;
  }

  const documentElement = createElement('html');
  documentElement.isConnected = true;
  documentElement.clientWidth = options.innerWidth || 1280;
  documentElement.clientHeight = options.innerHeight || 800;
  const head = createElement('head');
  const body = createElement('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const locationObj = {
    protocol: 'http:',
    hostname: '127.0.0.1',
    pathname: options.initialPath || `/c/${makeUuid(1)}`,
    search: options.initialSearch || '',
    hash: '',
    href: `http://127.0.0.1${options.initialPath || `/c/${makeUuid(1)}`}${options.initialSearch || ''}`
  };

  const historyObj = {
    replaceState(_st, _t, url) {
      const u = new URL(String(url), 'http://127.0.0.1');
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
      locationObj.hash = u.hash;
      locationObj.href = u.href;
    },
    pushState(_st, _t, url) {
      this.replaceState(_st, _t, url);
    }
  };

  let pointHitsFn = options.elementsFromPoint || (() => []);

  const documentObj = {
    documentElement,
    head,
    body,
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag) => createElement(tag),
    createElementNS: (_ns, tag) => createElement(tag),
    createTextNode: (txt) => ({ nodeType: 3, data: String(txt || '') }),
    getElementById: (id) => idMap.get(id) || documentElement.querySelector(`#${id}`),
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    contains: (node) => documentElement.contains(node),
    elementsFromPoint: (x, y) => pointHitsFn(x, y),
    elementFromPoint: (x, y) => pointHitsFn(x, y)[0] || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(docListeners.get(ev?.type) || [])) {
        try {
          fn(ev);
        } catch {}
      }
      return true;
    }
  };

  const localStore = new Map();
  const storageObj = {
    get length() {
      return localStore.size;
    },
    key(i) {
      return Array.from(localStore.keys())[i] || null;
    },
    getItem(k) {
      return localStore.has(k) ? localStore.get(k) : null;
    },
    setItem(k, v) {
      localStore.set(String(k), String(v));
    },
    removeItem(k) {
      localStore.delete(String(k));
    },
    clear() {
      localStore.clear();
    }
  };

  const winObj = {
    innerWidth: options.innerWidth || 1280,
    innerHeight: options.innerHeight || 800,
    devicePixelRatio: 1,
    document: documentObj,
    location: locationObj,
    history: historyObj,
    localStorage: storageObj,
    sessionStorage: storageObj,
    __APP_CONFIG__: { csrfToken: 'test-csrf-token' },
    __AGContextMeterSettings: { litePerformanceMode: Boolean(options.liteMode) },
    contextMeterAPI: options.contextMeterAPI || {},
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      borderRadius: '0px',
      borderTopLeftRadius: '0px',
      borderTopRightRadius: '0px',
      borderBottomLeftRadius: '0px',
      borderBottomRightRadius: '0px',
      position: 'static',
      flexDirection: 'column',
      gridTemplateColumns: ''
    }),
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(windowListeners.get(ev?.type) || [])) {
        try {
          fn(ev);
        } catch {}
      }
      return true;
    },
    requestAnimationFrame(cb) {
      const id = ++rafSeq;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame(id) {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    Event: class Event {
      constructor(type) {
        this.type = type;
      }
    }
  };

  return {
    winObj,
    documentObj,
    body,
    head,
    locationObj,
    historyObj,
    createElement,
    stepRectCalls,
    setElementsFromPoint(fn) {
      pointHitsFn = fn;
    },
    flushRaf() {
      const list = rafQueue.splice(0, rafQueue.length);
      for (const item of list) {
        try {
          item.cb(Date.now());
        } catch {}
      }
    }
  };
}

function bootRendererInSandbox(domEnv, { fetchImpl, contextMeterAPI } = {}) {
  const coreSrc = fs.readFileSync(CORE_PATH, 'utf8');
  const rendererSrc = fs.readFileSync(RENDERER_PATH, 'utf8');
  if (contextMeterAPI) {
    domEnv.winObj.contextMeterAPI = contextMeterAPI;
  }

  let capturedTick = null;
  const sandbox = {
    window: domEnv.winObj,
    document: domEnv.documentObj,
    location: domEnv.locationObj,
    history: domEnv.historyObj,
    localStorage: domEnv.winObj.localStorage,
    sessionStorage: domEnv.winObj.sessionStorage,
    navigator: { language: 'zh-CN', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
    requestAnimationFrame: domEnv.winObj.requestAnimationFrame,
    cancelAnimationFrame: domEnv.winObj.cancelAnimationFrame,
    CustomEvent: domEnv.winObj.CustomEvent,
    Event: domEnv.winObj.Event,
    AbortController,
    URL,
    TextEncoder,
    Buffer,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    performance: { now: () => Date.now() },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => {
      if (ms === 500 && typeof fn === 'function' && !capturedTick) {
        capturedTick = fn;
      }
      return 999999;
    },
    clearInterval: () => {},
    fetch:
      fetchImpl ||
      (async () => ({ ok: true, status: 200, json: async () => ({ generatorMetadata: [] }) })),
    process: { env: { NODE_TEST_CONTEXT: '1' } }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  domEnv.winObj.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(coreSrc, ctx, { filename: 'meter-core.js' });
  vm.runInContext(rendererSrc, ctx, { filename: 'meter-renderer.js' });
  return { sandbox, api: sandbox.__AGContextMeter, tick: () => capturedTick && capturedTick() };
}

test('W63-4.1 titlebar wrapper scan measures 0 conversation body nodes and caches within layout version', () => {
  const dom = createFakeDomEnv({ innerWidth: 1280, innerHeight: 800 });
  const appRoot = dom.createElement('div');
  appRoot.setAttribute('id', 'app');

  const header = dom.createElement('header', {
    rect: { left: 0, top: 0, width: 1280, height: 38, right: 1280, bottom: 38 }
  });
  const wcoWrap = dom.createElement('div', {
    rect: { left: 1140, top: 0, width: 140, height: 36, right: 1280, bottom: 36 }
  });
  const minBtn = dom.createElement('button', {
    rect: { left: 1140, top: 0, width: 46, height: 36, right: 1186, bottom: 36 }
  });
  minBtn.setAttribute('aria-label', '最小化');
  const maxBtn = dom.createElement('button', {
    rect: { left: 1186, top: 0, width: 46, height: 36, right: 1232, bottom: 36 }
  });
  maxBtn.setAttribute('aria-label', '最大化');
  const closeBtn = dom.createElement('button', {
    rect: { left: 1232, top: 0, width: 48, height: 36, right: 1280, bottom: 36 }
  });
  closeBtn.setAttribute('aria-label', '关闭');
  wcoWrap.appendChild(minBtn);
  wcoWrap.appendChild(maxBtn);
  wcoWrap.appendChild(closeBtn);
  header.appendChild(wcoWrap);

  const convView = dom.createElement('main');
  convView.setAttribute('data-testid', 'conversation-view');
  convView.setAttribute('id', 'conversation-view');
  for (let i = 0; i < 1758; i += 1) {
    const step = dom.createElement('div', {
      isStep: true,
      rect: { left: 20, top: 80 + i * 32, width: 800, height: 28, right: 820, bottom: 108 + i * 32 }
    });
    step.className = 'step';
    convView.appendChild(step);
  }
  appRoot.appendChild(header);
  appRoot.appendChild(convView);
  dom.body.appendChild(appRoot);

  const { api } = bootRendererInSandbox(dom);
  try {
    dom.stepRectCalls.count = 0;
    const beforeStats = api.getTopRightCtrlWrapStatsForTest();
    const firstMarked = api.markHostTopRightControlWrappersForTest({ force: true });
    assert.ok(firstMarked >= 1, 'should mark titlebar WCO wrapper');
    assert.equal(wcoWrap.getAttribute('data-ag-top-ctrl-wrap'), 'true');
    assert.equal(dom.stepRectCalls.count, 0, 'conversation step nodes must never be measured');

    const afterFirst = api.getTopRightCtrlWrapStatsForTest();
    assert.equal(afterFirst.scanCount, beforeStats.scanCount + 1);

    for (let i = 0; i < 5; i += 1) {
      api.markHostTopRightControlWrappersForTest();
    }
    const afterSameFrame = api.getTopRightCtrlWrapStatsForTest();
    assert.equal(
      afterSameFrame.scanCount,
      afterFirst.scanCount,
      'same layout version must reuse cached query'
    );
    assert.equal(afterSameFrame.cacheHitCount, afterFirst.cacheHitCount + 5);
    assert.equal(dom.stepRectCalls.count, 0);

    dom.winObj.dispatchEvent(
      new dom.winObj.CustomEvent('ag-host-theme-palette-change', { detail: {} })
    );
    api.markHostTopRightControlWrappersForTest();
    const afterTheme = api.getTopRightCtrlWrapStatsForTest();
    assert.equal(
      afterTheme.scanCount,
      afterSameFrame.scanCount + 1,
      'theme change must invalidate cache'
    );
    assert.equal(dom.stepRectCalls.count, 0);

    dom.winObj.innerWidth = 1440;
    api.markHostTopRightControlWrappersForTest();
    const afterResize = api.getTopRightCtrlWrapStatsForTest();
    assert.equal(
      afterResize.scanCount,
      afterTheme.scanCount + 1,
      'viewport resize must invalidate cache'
    );
    assert.equal(dom.stepRectCalls.count, 0);

    dom.winObj.innerWidth = 1280;
    header.remove();
    const anonymousBar = dom.createElement('div', {
      rect: { left: 1140, top: 0, width: 140, height: 36, right: 1280, bottom: 36 }
    });
    const b1 = dom.createElement('button', {
      rect: { left: 1140, top: 0, width: 44, height: 36, right: 1184, bottom: 36 }
    });
    const b2 = dom.createElement('button', {
      rect: { left: 1184, top: 0, width: 44, height: 36, right: 1228, bottom: 36 }
    });
    const b3 = dom.createElement('button', {
      rect: { left: 1228, top: 0, width: 52, height: 36, right: 1280, bottom: 36 }
    });
    anonymousBar.appendChild(b1);
    anonymousBar.appendChild(b2);
    anonymousBar.appendChild(b3);
    appRoot.insertBefore(anonymousBar, convView);
    dom.setElementsFromPoint((x, y) => (x >= 1140 && y <= 36 ? [b3, anonymousBar, appRoot] : []));

    const fallbackCount = api.markHostTopRightControlWrappersForTest({ force: true });
    assert.ok(
      fallbackCount >= 1,
      'unlabelled host fallback via top-right hit points must detect wrapper'
    );
    assert.equal(anonymousBar.getAttribute('data-ag-top-ctrl-wrap'), 'true');
    assert.equal(
      dom.stepRectCalls.count,
      0,
      'unlabelled fallback must still measure 0 conversation step nodes'
    );
  } finally {
    api.dispose();
  }
});

test('W63-4.2 split-pane empty foreground enforces normal(64) and lite(12) snapshot caps, byte budget, and stale async drop', async () => {
  const foregroundId = makeUuid(9999);
  const dom = createFakeDomEnv({
    initialPath: `/c/${foregroundId}+${makeUuid(1)}`,
    initialSearch: `?focused=${foregroundId}`,
    liteMode: true
  });

  const makeBgTimeline = (sid, stepCount) => ({
    cascadeId: sid,
    steps: Array.from({ length: stepCount }, (_, idx) => ({
      stepIndex: idx,
      kind: 'assistant',
      title: `step-${idx}`
    }))
  });

  let delayedResolve = null;
  const delayTargetId = makeUuid(500);
  const { api, tick } = bootRendererInSandbox(dom, {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ generatorMetadata: [] })
    }),
    contextMeterAPI: {
      scan: async (id) => {
        if (id === foregroundId) return { ok: false, error: 'empty_foreground' };
        return {
          ok: true,
          data: {
            latest: { model: 'gemini-4-neon', actual: 1200, budget: 256000 },
            generatorCount: 1
          }
        };
      },
      getSessionTimeline: async (id) => {
        if (id === foregroundId) return { ok: false, error: 'empty_foreground' };
        if (id === delayTargetId) {
          return await new Promise((resolve) => {
            delayedResolve = () => resolve({ ok: true, data: makeBgTimeline(id, 100) });
          });
        }
        return { ok: true, data: makeBgTimeline(id, 40) };
      }
    }
  });

  try {
    for (let i = 1; i <= 40; i += 1) {
      const bgId = makeUuid(i);
      dom.historyObj.replaceState(null, '', `/c/${foregroundId}+${bgId}?focused=${foregroundId}`);
      tick();
      api.syncBackgroundSplitPaneSessionsForTest({
        panes: [foregroundId, bgId],
        targets: [
          { id: foregroundId, role: 'pane', isFocused: true },
          { id: bgId, role: 'pane', isFocused: false }
        ],
        layoutKey: `${foregroundId}+${bgId}|${foregroundId}||`
      });
      await new Promise((r) => setTimeout(r, 4));
      const snapStats = api.getSessionSnapshotCacheStatsForTest();
      assert.ok(
        snapStats.size <= 12,
        `lite mode snapshot cache exceeded 12 at step ${i}: got ${snapStats.size}`
      );
      assert.ok(
        snapStats.totalEstimatedBytes <= snapStats.maxBytes,
        'lite mode byte budget must not be exceeded'
      );
    }

    api.setLitePerformanceModeForTest(false, { persist: false, silent: true });
    for (let i = 41; i <= 125; i += 1) {
      const bgId = makeUuid(i);
      dom.historyObj.replaceState(null, '', `/c/${foregroundId}+${bgId}?focused=${foregroundId}`);
      tick();
      api.syncBackgroundSplitPaneSessionsForTest({
        panes: [foregroundId, bgId],
        targets: [
          { id: foregroundId, role: 'pane', isFocused: true },
          { id: bgId, role: 'pane', isFocused: false }
        ],
        layoutKey: `${foregroundId}+${bgId}|${foregroundId}||`
      });
      await new Promise((r) => setTimeout(r, 2));
      const snapStats = api.getSessionSnapshotCacheStatsForTest();
      assert.ok(
        snapStats.size <= 64,
        `normal mode snapshot cache exceeded 64 at step ${i}: got ${snapStats.size}`
      );
    }

    api.setLitePerformanceModeForTest(true, { persist: false, silent: true });
    assert.ok(
      api.getSessionSnapshotCacheStatsForTest().size <= 12,
      'switching to lite mode must prune snapshots to <= 12'
    );

    dom.historyObj.replaceState(
      null,
      '',
      `/c/${foregroundId}+${delayTargetId}?focused=${foregroundId}`
    );
    tick();
    api.syncBackgroundSplitPaneSessionsForTest({
      panes: [foregroundId, delayTargetId],
      targets: [
        { id: foregroundId, role: 'pane', isFocused: true },
        { id: delayTargetId, role: 'pane', isFocused: false }
      ],
      layoutKey: `${foregroundId}+${delayTargetId}|${foregroundId}||`
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(typeof delayedResolve, 'function', 'delayed background task should be in flight');

    const replacementBg = makeUuid(501);
    dom.historyObj.replaceState(
      null,
      '',
      `/c/${foregroundId}+${replacementBg}?focused=${foregroundId}`
    );
    tick();
    delayedResolve();
    await new Promise((r) => setTimeout(r, 10));
    const afterStaleDrop = api.getSessionSnapshotCacheStatsForTest();
    assert.equal(
      afterStaleDrop.keys.includes(delayTargetId.toLowerCase()),
      false,
      'stale out-of-layout async snapshot must be dropped'
    );
    assert.ok(afterStaleDrop.size <= 12);

    const hugeId = makeUuid(600);
    const hugeSteps = Array.from({ length: 1200 }, (_, idx) => ({
      stepIndex: idx,
      kind: 'assistant',
      title: 'x'.repeat(2600)
    }));
    api.seedSessionSnapshotForTest(
      hugeId,
      {
        latest: { model: 'gemini-4-neon', actual: 1000, budget: 256000 },
        sessionTimeline: { cascadeId: hugeId, steps: hugeSteps }
      },
      { applyToActiveState: false }
    );
    const afterHuge = api.getSessionSnapshotCacheStatsForTest();
    assert.ok(
      afterHuge.totalEstimatedBytes <= afterHuge.maxBytes || afterHuge.size <= 1,
      'oversized snapshot must respect byte budget'
    );
  } finally {
    api.dispose();
  }
});

test('W63-4.3 syncedFinalMap bounded LRU eviction preserves pending items, blocks cross-account late acks, and replays idempotently into real ledger', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-w63-ledger-'));
  const ledgerPath = path.join(tmpDir, 'usage_ledger.json');
  const routeA = makeUuid(1001);
  const dom = createFakeDomEnv({ initialPath: `/c/${routeA}`, liteMode: true });

  const callsByRoute = new Map();
  let recordCallsCount = 0;
  let holdNextRecordAck = null;

  const { api, tick } = bootRendererInSandbox(dom, {
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body || '{}');
      const cid = body.cascadeId;
      const offset = Number(body.generatorMetadataOffset || 0);
      const rows = callsByRoute.get(cid) || [];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          generatorMetadata: rows.slice(offset),
          totalCount: rows.length
        })
      };
    },
    contextMeterAPI: {
      recordCalls: async (calls) => {
        recordCallsCount += 1;
        if (holdNextRecordAck) {
          const gate = holdNextRecordAck;
          holdNextRecordAck = null;
          await gate;
        }
        return collector.recordModelCalls(calls, {
          ledgerPath,
          stateDir: tmpDir,
          disableSqlite: true
        });
      },
      scan: async () => ({ ok: true, data: { latest: null } })
    }
  });

  const makeMetaRow = (cid, idx, inp = 1000, out = 20) => ({
    cascadeId: cid,
    stepIndices: [idx],
    chatModel: {
      model: 'gemini-4-neon',
      usage: {
        responseId: `resp-${cid.slice(-6)}-${idx}`,
        inputTokens: inp,
        outputTokens: out,
        cacheReadInputTokens: 0
      },
      timeToFirstToken: '0.2s',
      streamingDuration: '0.8s'
    }
  });

  try {
    api.setAccountScopeForTest('acct_aaaaaaaaaaaaaaaa', { forceRefresh: false });
    const sessionCount = 40;
    const callsPerSession = 32;
    for (let s = 1; s <= sessionCount; s += 1) {
      const cid = makeUuid(2000 + s);
      const rows = [];
      for (let i = 0; i < callsPerSession; i += 1) {
        rows.push(makeMetaRow(cid, i, 1000 + i, 20));
      }
      callsByRoute.set(cid, rows);
      dom.historyObj.replaceState(null, '', `/c/${cid}`);
      tick();
      await api.requestPollForTest();
      await api.flushPendingFinalCallsForTest(false);
    }

    const statsAfterEvict = api.getSyncedFinalCacheStatsForTest();
    assert.equal(statsAfterEvict.cap, 1024);
    assert.equal(
      statsAfterEvict.size,
      1024,
      `lite syncedFinalMap must evict 1280 down to 1024, got ${statsAfterEvict.size}`
    );
    assert.equal(statsAfterEvict.pendingSize, 0);
    assert.equal(statsAfterEvict.metaCount, statsAfterEvict.size);

    const ledgerBeforeReplay = collector.loadPricingLedger(ledgerPath, { readOnly: true });
    const totalCallsBefore = Object.keys(ledgerBeforeReplay.calls || {}).length;
    assert.equal(totalCallsBefore, sessionCount * callsPerSession);
    const sumTokensBefore = Object.values(ledgerBeforeReplay.calls).reduce(
      (acc, rec) => acc + Number(rec.inputTokens || 0) + Number(rec.outputTokens || 0),
      0
    );

    const evictedCid = makeUuid(2001);
    dom.historyObj.replaceState(null, '', `/c/${evictedCid}`);
    tick();
    await api.requestPollForTest();
    await api.flushPendingFinalCallsForTest(false);

    const ledgerAfterReplay = collector.loadPricingLedger(ledgerPath, { readOnly: true });
    assert.equal(
      Object.keys(ledgerAfterReplay.calls || {}).length,
      totalCallsBefore,
      'replaying evicted calls must not duplicate ledger rows'
    );
    const sumTokensAfterReplay = Object.values(ledgerAfterReplay.calls).reduce(
      (acc, rec) => acc + Number(rec.inputTokens || 0) + Number(rec.outputTokens || 0),
      0
    );
    assert.equal(
      sumTokensAfterReplay,
      sumTokensBefore,
      'replaying evicted calls must not double-count tokens'
    );

    const revisedTailIdx = callsPerSession - 1;
    const revisedRows = callsByRoute.get(evictedCid).slice();
    revisedRows[revisedTailIdx] = makeMetaRow(evictedCid, revisedTailIdx, 2500, 50);
    callsByRoute.set(evictedCid, revisedRows);
    await api.requestPollForTest();
    await api.flushPendingFinalCallsForTest(false);

    const ledgerAfterRevision = collector.loadPricingLedger(ledgerPath, { readOnly: true });
    const revisedKey = Object.keys(ledgerAfterRevision.calls).find((k) =>
      k.includes(`resp-${evictedCid.slice(-6)}-${revisedTailIdx}`)
    );
    assert.ok(revisedKey, 'revised tail call must exist in ledger');
    assert.equal(
      ledgerAfterRevision.calls[revisedKey].inputTokens,
      2500,
      'revised usage must still update ledger'
    );
    assert.equal(ledgerAfterRevision.calls[revisedKey].outputTokens, 50);

    const evictedCid2 = makeUuid(2002);
    const evictedRows2 = callsByRoute.get(evictedCid2).slice();
    evictedRows2[0] = makeMetaRow(evictedCid2, 0, 3100, 80);
    callsByRoute.set(evictedCid2, evictedRows2);
    dom.historyObj.replaceState(null, '', `/c/${evictedCid2}`);
    tick();
    await api.requestPollForTest();
    await api.flushPendingFinalCallsForTest(false);

    const ledgerAfterEvictedRevision = collector.loadPricingLedger(ledgerPath, { readOnly: true });
    const evictedRevisedKey = Object.keys(ledgerAfterEvictedRevision.calls).find((k) =>
      k.includes(`resp-${evictedCid2.slice(-6)}-0`)
    );
    assert.ok(evictedRevisedKey, 'evicted session revised call must exist in ledger');
    assert.equal(
      ledgerAfterEvictedRevision.calls[evictedRevisedKey].inputTokens,
      3100,
      'evicted session revision on full reload must update ledger'
    );
    assert.equal(ledgerAfterEvictedRevision.calls[evictedRevisedKey].outputTokens, 80);

    const callsBeforeFixed = recordCallsCount;
    await api.requestPollForTest();
    await api.flushPendingFinalCallsForTest(false);
    assert.equal(recordCallsCount, callsBeforeFixed, 'unchanged active session must not re-submit');

    let releaseLateAck;
    holdNextRecordAck = new Promise((r) => {
      releaseLateAck = r;
    });
    const crossCid = makeUuid(3001);
    callsByRoute.set(crossCid, [makeMetaRow(crossCid, 0, 1500, 30)]);
    dom.historyObj.replaceState(null, '', `/c/${crossCid}`);
    tick();
    await api.requestPollForTest();
    const pendingFlush = api.flushPendingFinalCallsForTest(false);
    await new Promise((r) => setTimeout(r, 10));
    const statsBeforeCrossSwitch = api.getSyncedFinalCacheStatsForTest();
    api.setAccountScopeForTest('acct_bbbbbbbbbbbbbbbb', { forceRefresh: false });
    releaseLateAck();
    await pendingFlush;
    const statsAfterSwitch = api.getSyncedFinalCacheStatsForTest();
    assert.ok(statsAfterSwitch.size <= 1024);
    assert.equal(
      statsAfterSwitch.size,
      statsBeforeCrossSwitch.size,
      'late ack from previous account must not write into new account syncedFinalMap'
    );
  } finally {
    api.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
