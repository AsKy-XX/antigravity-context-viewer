'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const compactMod = require(path.join(ROOT_DIR, 'src', 'renderer', 'compact-right-pane.js'));
const meterMain = require(path.join(ROOT_DIR, 'lib', 'meter-main.js'));
const { auditUiThemeTokens } = require(path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js'));

function createMockDom(opts = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const observers = [];
  const storageMap = new Map();

  const mockLocalStorage = {
    getItem(k) {
      return storageMap.has(String(k)) ? storageMap.get(String(k)) : null;
    },
    setItem(k, v) {
      storageMap.set(String(k), String(v));
    },
    removeItem(k) {
      storageMap.delete(String(k));
    },
    clear() {
      storageMap.clear();
    }
  };

  class MockClassList {
    constructor(el) {
      this._el = el;
      this._set = new Set();
    }
    add(...cls) {
      cls.forEach((c) => {
        if (c) this._set.add(c);
      });
      this._sync();
    }
    remove(...cls) {
      cls.forEach((c) => this._set.delete(c));
      this._sync();
    }
    toggle(c, force) {
      const on = force !== undefined ? Boolean(force) : !this._set.has(c);
      if (on) this._set.add(c);
      else this._set.delete(c);
      this._sync();
      return on;
    }
    contains(c) {
      return this._set.has(c);
    }
    _sync() {
      this._el._className = Array.from(this._set).join(' ');
    }
    _fromStr(s) {
      this._set = new Set(
        String(s || '')
          .split(/\s+/)
          .filter(Boolean)
      );
    }
  }

  class MockElement {
    constructor(tag, doc) {
      this.nodeType = 1;
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.ownerDocument = doc;
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.style = {
        setProperty(k, v) {
          this[String(k)] = String(v);
        },
        getPropertyValue(k) {
          return this[String(k)] || '';
        }
      };
      this.hidden = false;
      this.disabled = false;
      this.tabIndex = -1;
      this._className = '';
      this.classList = new MockClassList(this);
      this._textContent = '';
      this.title = '';
      this._listeners = new Map();
      this._rect = { left: 960, top: 10, right: 1000, bottom: 44, width: 40, height: 34 };
    }
    get id() {
      return this.attributes.get('id') || '';
    }
    set id(v) {
      this.attributes.set('id', String(v || ''));
    }
    get className() {
      return this._className;
    }
    set className(v) {
      this._className = String(v || '');
      this.classList._fromStr(v);
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (
          cur === this.ownerDocument.body ||
          cur === this.ownerDocument.head ||
          cur === this.ownerDocument.documentElement
        ) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    }
    get childElementCount() {
      return this.children.length;
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get lastElementChild() {
      return this.children.length ? this.children[this.children.length - 1] : null;
    }
    get nextSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }
    get textContent() {
      if (!this.children.length) return this._textContent;
      return this.children.map((c) => c.textContent ?? c.nodeValue ?? '').join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
    }
    getBoundingClientRect() {
      if (this.hidden) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      return { ...this._rect };
    }
    getClientRects() {
      if (this.hidden) return [];
      const r = this.getBoundingClientRect();
      return r.width > 0 || r.height > 0 ? [r] : [];
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attributes.set(key, val);
      if (key === 'class') this.className = val;
      if (key === 'hidden') this.hidden = true;
    }
    getAttribute(k) {
      return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(String(k));
    }
    removeAttribute(k) {
      const key = String(k);
      this.attributes.delete(key);
      if (key === 'hidden') this.hidden = false;
    }
    _notifyObservers(addedNodes, removedNodes) {
      for (const ob of observers) {
        if (!ob.active) continue;
        if (ob.target === this || (ob.subtree && ob.target?.contains?.(this))) {
          ob.cb([{ type: 'childList', target: this, addedNodes, removedNodes }], ob);
        }
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child._isFrag) {
        for (const c of child.children.slice()) this.appendChild(c);
        return child;
      }
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      this._notifyObservers([child], []);
      return child;
    }
    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      const pos = this.children.indexOf(ref);
      child.parentElement = this;
      if (pos >= 0) this.children.splice(pos, 0, child);
      else this.children.push(child);
      this._notifyObservers([child], []);
      return child;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      const p = this.parentElement;
      const idx = p.children.indexOf(this);
      if (idx >= 0) p.children.splice(idx, 1);
      this.parentElement = null;
      p._notifyObservers([], [this]);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    blur() {
      if (this.ownerDocument.activeElement === this)
        this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    _matchesSingle(sel) {
      const s = String(sel || '').trim();
      if (!s) return false;
      let rest = s;
      const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9_-]*)/);
      if (tagMatch) {
        if (this.tagName !== tagMatch[1].toUpperCase()) return false;
        rest = rest.slice(tagMatch[0].length);
      }
      while (rest.length > 0) {
        if (rest[0] === '#') {
          const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
          if (!m || this.id !== m[1]) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '.') {
          const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
          if (!m || !this.classList.contains(m[1])) return false;
          rest = rest.slice(m[0].length);
        } else if (rest[0] === '[') {
          const m = rest.match(/^\[([^=\]]+)(?:="([^"]*)")?\]/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          if (m[2] !== undefined ? val !== m[2] : val === null) return false;
          rest = rest.slice(m[0].length);
        } else {
          return false;
        }
      }
      return true;
    }
    matches(sel) {
      return String(sel || '')
        .split(',')
        .some((part) => this._matchesSingle(part));
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (ch instanceof MockElement) {
            if (ch.matches(sel)) out.push(ch);
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    dispatchEvent(typeOrEv, extra = {}) {
      let stopped = false;
      const ev =
        typeof typeOrEv === 'string'
          ? {
              type: typeOrEv,
              bubbles: true,
              target: this,
              preventDefault() {},
              stopPropagation() {
                stopped = true;
              },
              ...extra
            }
          : {
              bubbles: true,
              target: this,
              preventDefault() {},
              stopPropagation() {
                stopped = true;
              },
              ...typeOrEv
            };
      const capDoc = (docListeners.get(ev.type) || []).filter((r) => r.capture);
      for (const rec of capDoc) rec.fn(ev);
      let cur = this;
      while (cur && !stopped) {
        const list = cur._listeners?.get(ev.type);
        if (list) {
          for (const fn of Array.from(list)) fn(ev);
        }
        if (!ev.bubbles) break;
        cur = cur.parentElement;
      }
      if (!stopped && ev.bubbles) {
        const bubDoc = (docListeners.get(ev.type) || []).filter((r) => !r.capture);
        for (const rec of bubDoc) rec.fn(ev);
      }
      return ev;
    }
    click() {
      return this.dispatchEvent('click');
    }
  }

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.subtree = false;
      this.active = false;
      observers.push(this);
    }
    observe(target, o = {}) {
      this.target = target;
      this.subtree = Boolean(o.subtree);
      this.active = true;
    }
    disconnect() {
      this.active = false;
      this.target = null;
    }
  }

  const normalizeCapture = (o) => Boolean(typeof o === 'boolean' ? o : o?.capture);

  const win = {
    innerWidth: 1360,
    innerHeight: 860,
    localStorage: opts.withoutLocalStorage ? undefined : mockLocalStorage,
    MutationObserver: MockMutationObserver,
    addEventListener(type, fn, o) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture: normalizeCapture(o) });
    },
    removeEventListener(type, fn, o) {
      const list = winListeners.get(type);
      if (!list) return;
      const cap = normalizeCapture(o);
      const idx = list.findIndex((r) => r.fn === fn && r.capture === cap);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(rawEv) {
      const ev =
        typeof rawEv === 'string' ? { type: rawEv, target: win } : { target: win, ...rawEv };
      for (const rec of (winListeners.get(ev.type) || []).slice()) rec.fn(ev);
      return true;
    },
    getListenerCount(type) {
      if (type) return (winListeners.get(type) || []).length;
      let total = 0;
      for (const list of winListeners.values()) total += list.length;
      return total;
    }
  };

  const doc = {
    defaultView: win,
    hidden: false,
    visibilityState: 'visible',
    activeElement: null,
    documentElement: null,
    head: null,
    body: null,
    createElement(tag) {
      return new MockElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new MockElement(tag, doc);
    },
    createTextNode(txt) {
      return { nodeType: 3, nodeValue: String(txt ?? ''), textContent: String(txt ?? '') };
    },
    createDocumentFragment() {
      return {
        _isFrag: true,
        children: [],
        appendChild(c) {
          this.children.push(c);
          return c;
        }
      };
    },
    getElementById(id) {
      return doc.body.querySelector(`#${id}`) || doc.head.querySelector(`#${id}`) || null;
    },
    querySelector(sel) {
      return doc.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.body.querySelectorAll(sel);
    },
    addEventListener(type, fn, o) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push({ fn, capture: normalizeCapture(o) });
    },
    removeEventListener(type, fn, o) {
      const list = docListeners.get(type);
      if (!list) return;
      const cap = normalizeCapture(o);
      const idx = list.findIndex((r) => r.fn === fn && r.capture === cap);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(rawEv) {
      const ev =
        typeof rawEv === 'string' ? { type: rawEv, target: doc } : { target: doc, ...rawEv };
      for (const rec of (docListeners.get(ev.type) || []).slice()) rec.fn(ev);
      return true;
    },
    getListenerCount(type) {
      if (type) return (docListeners.get(type) || []).length;
      let total = 0;
      for (const list of docListeners.values()) total += list.length;
      return total;
    }
  };
  doc.documentElement = new MockElement('html', doc);
  doc.head = new MockElement('head', doc);
  doc.body = new MockElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  return {
    doc,
    win,
    storageMap,
    MockMutationObserver,
    getActiveObservers: () => observers.filter((o) => o.active).length
  };
}

function buildCompactModels(sessionId = 'sess-w86-playground') {
  const ctxModel = compactMod.buildCompactContextModel({
    lang: 'zh-CN',
    theme: 'dark',
    rpDetail: {
      sessionId,
      usedTokens: 48000,
      usedSource: 'reported',
      limitTokens: 256000,
      modelKey: 'gemini 4 neon',
      recentTurns: []
    },
    dbContext: {
      usedTokens: 48000,
      maxTokens: 256000,
      groups: [
        {
          label: 'Chat Messages',
          tokens: 32000,
          children: [
            { label: 'USER_INPUT', tokens: 12000 },
            { label: 'ASSISTANT', tokens: 20000 }
          ]
        },
        { label: 'System Prompt', tokens: 16000, children: [] }
      ]
    }
  });
  const qModel = compactMod.buildCompactQuotaModel({
    lang: 'zh-CN',
    accountEmail: 'playground@example.com',
    quotaView: {
      syncState: 'ok',
      fetchedAtMs: Date.now() - 30_000,
      planTierName: 'PRO',
      activePool: {
        key: 'gemini',
        title: 'Gemini',
        buckets: [
          { windowKey: '5h', remainingFraction: 0.82 },
          { windowKey: 'weekly', remainingFraction: 0.91 }
        ]
      }
    }
  });
  return { ctxModel, qModel };
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function writeBundleDir(dir, versionLabel, extra = {}) {
  fs.mkdirSync(dir, { recursive: true });
  if (extra.manifest !== null) {
    const manifestObj =
      extra.manifest !== undefined
        ? extra.manifest
        : { meterVersion: versionLabel, updatedAt: new Date().toISOString() };
    const manifestText =
      typeof manifestObj === 'string' ? manifestObj : JSON.stringify(manifestObj);
    fs.writeFileSync(path.join(dir, '.runtime-manifest.json'), manifestText, 'utf8');
  }
  if (extra.coreCode !== null) {
    const code =
      extra.coreCode !== undefined
        ? extra.coreCode
        : `window.__TEST_CORE_VER__ = ${JSON.stringify(versionLabel)};\n`;
    fs.writeFileSync(path.join(dir, 'meter-core.js'), code, 'utf8');
  }
  if (extra.rendererCode !== null) {
    const code =
      extra.rendererCode !== undefined
        ? extra.rendererCode
        : `window.__TEST_RENDERER_VER__ = ${JSON.stringify(versionLabel)};\n`;
    fs.writeFileSync(path.join(dir, 'meter-renderer.js'), code, 'utf8');
  }
  if (extra.packedLocale) {
    const i18nDir = path.join(dir, 'i18n');
    fs.mkdirSync(i18nDir, { recursive: true });
    fs.writeFileSync(
      path.join(i18nDir, 'panel-locales-packed.json'),
      JSON.stringify(extra.packedLocale),
      'utf8'
    );
  }
}

test('W86-A1: isConversationSurfaceActiveForFallbackOverview 精准区分会话态与设置/全页/空文档态', () => {
  const { doc } = createMockDom();
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), false);
  assert.equal(compactMod.findOverviewMountTarget(doc), null);

  const convView = doc.createElement('main');
  convView.setAttribute('data-testid', 'conversation-view');
  doc.body.appendChild(convView);
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), true);

  doc.documentElement.setAttribute('data-om-fullpage-active', 'true');
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), false);
  doc.documentElement.removeAttribute('data-om-fullpage-active');
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), true);

  doc.documentElement.setAttribute('data-ag-community-fullpage', 'true');
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), false);
  doc.documentElement.removeAttribute('data-ag-community-fullpage');

  const settingsSidebar = doc.createElement('aside');
  settingsSidebar.setAttribute('data-testid', 'settings-sidebar');
  doc.body.appendChild(settingsSidebar);
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), false);
  settingsSidebar.hidden = true;
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), true);
  settingsSidebar.remove();

  for (const pageId of [
    'ag-context-insights-page',
    'ag-profile-home-page',
    'ag-community-lounge-page'
  ]) {
    const pageEl = doc.createElement('div');
    pageEl.id = pageId;
    doc.body.appendChild(pageEl);
    assert.equal(
      compactMod.isConversationSurfaceActiveForFallbackOverview(doc),
      false,
      `${pageId} 可见时必须抑制兜底概览`
    );
    pageEl.hidden = true;
    assert.equal(
      compactMod.isConversationSurfaceActiveForFallbackOverview(doc),
      true,
      `${pageId} 隐藏后应恢复会话态识别`
    );
    pageEl.remove();
  }

  convView.remove();
  const toolbar = doc.createElement('div');
  toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
  doc.body.appendChild(toolbar);
  assert.equal(compactMod.isConversationSurfaceActiveForFallbackOverview(doc), true);
});

test('W86-A2: 无原生概览会话在精简模式自动挂载兜底概览按钮与右侧外壳，支持开关持久化、关闭按钮与精简面板联动挂载', () => {
  const { doc, win, storageMap, MockMutationObserver, getActiveObservers } = createMockDom();
  const prevMO = global.MutationObserver;
  global.MutationObserver = MockMutationObserver;

  try {
    const header = doc.createElement('header');
    header.setAttribute('data-testid', 'conversation-header');
    header._rect = { left: 0, top: 0, right: 1360, bottom: 52, width: 1360, height: 52 };
    const toolbar = doc.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    toolbar._rect = { left: 960, top: 10, right: 1340, bottom: 42, width: 380, height: 32 };
    const moreBtn = doc.createElement('button');
    moreBtn.setAttribute('aria-label', 'More Actions');
    const winCloseBtn = doc.createElement('button');
    winCloseBtn.setAttribute('aria-label', 'Close Window');
    toolbar.appendChild(moreBtn);
    toolbar.appendChild(winCloseBtn);
    header.appendChild(toolbar);

    const convView = doc.createElement('main');
    convView.setAttribute('data-testid', 'conversation-view');
    doc.body.appendChild(header);
    doc.body.appendChild(convView);

    const toggleEvents = [];
    const callbackCalls = [];
    win.addEventListener('ag:compact-fallback-overview-toggle', (ev) => {
      toggleEvents.push(ev?.detail?.open);
    });

    const ovCtrl = compactMod.createOverviewModeToggleController({
      document: doc,
      window: win,
      enableFallbackOverviewShell: true,
      onFallbackOverviewToggle: (open) => {
        callbackCalls.push(open);
      }
    });
    const paneCtrl = compactMod.createCompactRightPaneController({
      document: doc,
      window: win
    });
    const { ctxModel, qModel } = buildCompactModels('sess-playground-1');

    const fullRes = ovCtrl.sync({ displayMode: 'full', lang: 'zh-CN', theme: 'dark', force: true });
    assert.equal(fullRes.mounted, true);
    assert.equal(fullRes.fallback, true);
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '完整模式不得挂载兜底概览按钮'
    );
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '完整模式不得挂载兜底概览外壳'
    );

    const cmpRes = ovCtrl.sync({
      displayMode: 'compact',
      lang: 'zh-CN',
      theme: 'dark',
      force: true
    });
    assert.equal(cmpRes.mounted, true);
    assert.equal(cmpRes.fallback, true);
    assert.equal(cmpRes.fallbackOverviewMounted, true);
    assert.equal(cmpRes.fallbackOverviewOpen, true);

    const modeBtn = doc.getElementById(compactMod.OVERVIEW_MODE_TOGGLE_ID);
    const fbToggleBtn = doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID);
    const fbShell = doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID);
    assert.ok(modeBtn && fbToggleBtn && fbShell);

    assert.equal(fbToggleBtn.parentElement, toolbar);
    assert.equal(modeBtn.nextSibling, fbToggleBtn, '兜底概览按钮必须紧跟在模式切换按钮正右侧');
    assert.equal(fbToggleBtn.nextSibling, winCloseBtn, '兜底概览按钮必须位于窗口控制按钮之前');
    assert.equal(fbToggleBtn.getAttribute('data-ag-ws-owned'), 'true');
    assert.equal(fbToggleBtn.getAttribute('data-ag-fallback-overview-toggle'), 'true');
    assert.equal(fbToggleBtn.getAttribute('data-testid'), 'ag-compact-fallback-overview-toggle');
    assert.equal(fbToggleBtn.getAttribute('data-open'), 'true');
    assert.equal(fbToggleBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(fbToggleBtn.getAttribute('aria-label'), '显示/隐藏概览面板');

    assert.equal(
      compactMod.findOverviewToggleButton(doc),
      null,
      'findOverviewToggleButton 必须忽略兜底概览按钮'
    );

    const modePaths = modeBtn.querySelectorAll('path');
    const fbRects = fbToggleBtn.querySelectorAll('rect');
    const fbPaths = fbToggleBtn.querySelectorAll('path');
    assert.equal(fbRects.length, 1);
    assert.equal(fbRects[0].getAttribute('x'), '2.5');
    assert.equal(fbRects[0].getAttribute('y'), '2');
    assert.equal(fbRects[0].getAttribute('width'), '11');
    assert.equal(fbRects[0].getAttribute('height'), '12');
    assert.equal(fbRects[0].getAttribute('rx'), '2.2');
    assert.equal(fbPaths.length, 1);
    assert.equal(fbPaths[0].getAttribute('d'), 'M5.25 5.5H10.75M5.25 8H10.75M5.25 10.5H8.5');
    assert.equal(fbPaths[0].getAttribute('stroke-linecap'), 'round');
    assert.notEqual(
      fbPaths.length,
      modePaths.length,
      '兜底概览按钮图标必须区别于模式切换双路径图标'
    );

    fbToggleBtn.dispatchEvent('pointerenter');
    const tip = doc.getElementById('ag-overview-mode-toggle-tooltip');
    assert.ok(tip && tip.getAttribute('data-visible') === 'true');
    assert.equal(tip.textContent, '显示/隐藏概览面板');
    fbToggleBtn.dispatchEvent('pointerleave');
    assert.equal(tip.getAttribute('data-visible'), 'false');

    assert.equal(fbShell.parentElement, doc.body, '兜底外壳必须直接挂载在 doc.body 上');
    assert.equal(fbShell.getAttribute('data-ag-ws-owned'), 'true');
    assert.equal(fbShell.getAttribute('data-ag-fallback-overview-shell'), 'true');
    assert.equal(fbShell.getAttribute('data-ag-cs-overview-shell'), '1');
    assert.equal(fbShell.getAttribute('data-theme'), 'dark');
    assert.equal(fbShell.style.getPropertyValue('--ag-fb-ov-top'), '52px');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-compact-fallback-overview-title"]')?.textContent,
      '概览'
    );
    assert.equal(fbShell.querySelector('[data-testid="ag-compact-fallback-overview-close"]'), null);
    assert.equal(fbShell.querySelector('[data-testid="ag-fb-ov-row-files"]')?.textContent, '文件');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-browser"]')?.textContent,
      '浏览器'
    );
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-plugins"]')?.textContent,
      '插件'
    );

    const target = compactMod.findOverviewMountTarget(doc);
    assert.ok(target && target.overviewPanel === fbShell && target.isFallbackShell === true);
    assert.equal(target.scrollContainer.getAttribute('data-ag-overview-scroll-container'), 'true');

    const renderRes = paneCtrl.render(ctxModel, qModel, { force: true });
    assert.equal(renderRes.mounted, true);
    assert.equal(renderRes.overviewPanel, fbShell);
    const compactRoot = doc.getElementById(compactMod.COMPACT_ROOT_ID);
    assert.ok(compactRoot && fbShell.contains(compactRoot));

    const repeatRes = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.equal(repeatRes.mounted, true);
    assert.equal(modeBtn.nextSibling, fbToggleBtn, '重复 sync 不得打乱模式按钮与兜底按钮相对顺序');
    assert.equal(fbToggleBtn.nextSibling, winCloseBtn);

    ovCtrl.sync({ displayMode: 'compact', lang: 'en', theme: 'light' });
    assert.equal(fbToggleBtn.getAttribute('aria-label'), 'Show/Hide Overview Panel');
    assert.equal(fbShell.getAttribute('data-theme'), 'light');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-compact-fallback-overview-title"]')?.textContent,
      'Overview'
    );
    assert.equal(fbShell.querySelector('[data-testid="ag-fb-ov-row-files"]')?.textContent, 'Files');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-browser"]')?.textContent,
      'Browser'
    );
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-plugins"]')?.textContent,
      'Plugins'
    );

    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-TW', theme: 'dark' });
    assert.equal(fbToggleBtn.getAttribute('aria-label'), '顯示/隱藏概覽面板');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-compact-fallback-overview-title"]')?.textContent,
      '概覽'
    );
    assert.equal(fbShell.querySelector('[data-testid="ag-fb-ov-row-files"]')?.textContent, '檔案');
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-browser"]')?.textContent,
      '瀏覽器'
    );
    assert.equal(
      fbShell.querySelector('[data-testid="ag-fb-ov-row-plugins"]')?.textContent,
      '外掛'
    );

    fbToggleBtn.click();
    assert.equal(storageMap.get(compactMod.FALLBACK_OVERVIEW_OPEN_STORAGE_KEY), 'false');
    assert.equal(fbToggleBtn.getAttribute('data-open'), 'false');
    assert.equal(fbToggleBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);
    assert.equal(paneCtrl.getState().mounted, false);
    assert.equal(
      paneCtrl.getListenerStats().timerCount,
      0,
      '手动关闭兜底概览后不得启动多余重挂轮询定时器'
    );
    assert.equal(callbackCalls[callbackCalls.length - 1], false);
    assert.equal(toggleEvents[toggleEvents.length - 1], false);

    fbToggleBtn.click();
    assert.equal(storageMap.get(compactMod.FALLBACK_OVERVIEW_OPEN_STORAGE_KEY), 'true');
    assert.equal(fbToggleBtn.getAttribute('data-open'), 'true');
    assert.equal(fbToggleBtn.getAttribute('aria-pressed'), 'true');
    const reopenedShell = doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID);
    assert.ok(reopenedShell && reopenedShell.isConnected);
    assert.equal(paneCtrl.getState().mounted, true, '重新打开兜底概览后精简面板必须立即回挂');
    assert.ok(reopenedShell.contains(doc.getElementById(compactMod.COMPACT_ROOT_ID)));
    assert.equal(callbackCalls[callbackCalls.length - 1], true);

    assert.equal(
      reopenedShell.querySelector('[data-testid="ag-compact-fallback-overview-close"]'),
      null
    );
    fbToggleBtn.click();
    assert.equal(storageMap.get(compactMod.FALLBACK_OVERVIEW_OPEN_STORAGE_KEY), 'false');
    assert.equal(fbToggleBtn.getAttribute('data-open'), 'false');
    assert.equal(fbToggleBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);
    assert.equal(paneCtrl.getState().mounted, false);

    ovCtrl.dispose();
    paneCtrl.dispose();
    assert.equal(ovCtrl.getListenerStats().listenerCount, 0);
    assert.equal(paneCtrl.getListenerStats().listenerCount, 0);
    assert.equal(paneCtrl.getListenerStats().observerCount, 0);
    assert.equal(paneCtrl.getListenerStats().timerCount, 0);
    assert.equal(getActiveObservers(), 0);
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID), null);
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);
  } finally {
    global.MutationObserver = prevMO;
  }
});

test('W86-A3: 原生概览面板/按钮出现、切回完整模式或进入设置页时，兜底按钮与外壳瞬时让位并平滑迁移', () => {
  const { doc, win, MockMutationObserver } = createMockDom();
  const prevMO = global.MutationObserver;
  global.MutationObserver = MockMutationObserver;

  try {
    const toolbar = doc.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    toolbar._rect = { left: 960, top: 8, right: 1320, bottom: 40, width: 360, height: 32 };
    const moreBtn = doc.createElement('button');
    moreBtn.setAttribute('aria-label', 'More Actions');
    toolbar.appendChild(moreBtn);
    const convView = doc.createElement('main');
    convView.setAttribute('data-testid', 'conversation-view');
    doc.body.appendChild(toolbar);
    doc.body.appendChild(convView);

    const ovCtrl = compactMod.createOverviewModeToggleController({
      document: doc,
      window: win,
      enableFallbackOverviewShell: true
    });
    const paneCtrl = compactMod.createCompactRightPaneController({ document: doc, window: win });
    const { ctxModel, qModel } = buildCompactModels('sess-yield-1');

    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
    paneCtrl.render(ctxModel, qModel, { force: true });
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID));
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID));

    const settingsSidebar = doc.createElement('aside');
    settingsSidebar.setAttribute('data-testid', 'settings-sidebar');
    doc.body.appendChild(settingsSidebar);
    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '进入设置页必须立即卸载兜底按钮'
    );
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '进入设置页必须立即卸载兜底外壳'
    );

    settingsSidebar.remove();
    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID));
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID));

    const nativeOverview = doc.createElement('div');
    nativeOverview.setAttribute('data-testid', 'overview-panel');
    const nativeScroll = doc.createElement('div');
    nativeScroll.className = 'flex flex-col overflow-y-auto';
    nativeOverview.appendChild(nativeScroll);
    doc.body.appendChild(nativeOverview);

    const targetAfterNative = compactMod.findOverviewMountTarget(doc);
    assert.equal(targetAfterNative.overviewPanel, nativeOverview);
    assert.equal(targetAfterNative.isFallbackShell, undefined);
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '原生 overview-panel 出现时 findOverviewMountTarget 必须立即清理兜底外壳'
    );

    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '原生 overview-panel 存在时必须让位移除兜底按钮'
    );
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);

    paneCtrl.render(ctxModel, qModel, { force: true });
    assert.ok(nativeScroll.contains(doc.getElementById(compactMod.COMPACT_ROOT_ID)));

    nativeOverview.remove();
    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID));
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID));

    const nativeToggleBtn = doc.createElement('button');
    nativeToggleBtn.setAttribute('data-testid', 'toggle-overview-panel');
    nativeToggleBtn.setAttribute('aria-label', '切换概览面板');
    toolbar.insertBefore(nativeToggleBtn, moreBtn);

    const migrated = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.equal(migrated.fallback, false);
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '原生 toggle-overview-panel 出现后必须瞬时让位'
    );
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);
    assert.equal(
      doc.getElementById(compactMod.OVERVIEW_MODE_TOGGLE_ID).nextSibling,
      nativeToggleBtn
    );

    nativeToggleBtn.remove();
    ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark' });
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID));
    assert.ok(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID));

    ovCtrl.sync({ displayMode: 'full', lang: 'zh-CN', theme: 'dark' });
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '切回 full 模式必须立即卸载兜底按钮'
    );
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '切回 full 模式必须立即卸载兜底外壳'
    );

    ovCtrl.dispose();
    paneCtrl.dispose();
  } finally {
    global.MutationObserver = prevMO;
  }
});

test('W86-A4: 兜底概览外壳与按钮样式严格通过主题引擎令牌审计与零粗体门禁', () => {
  const report = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(report.ok, true, `UI 主题令牌审计失败: ${JSON.stringify(report.violations)}`);

  const compactSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'compact-right-pane.js'),
    'utf8'
  );
  const fbStart = compactSrc.indexOf('const FALLBACK_OVERVIEW_CSS =');
  assert.ok(fbStart > 0);
  const fbSlice = compactSrc.slice(fbStart, compactSrc.indexOf('`;', fbStart) + 2);
  assert.match(fbSlice, /var\(--ag-host-bg,\s*var\(--ag-panel-surface,/);
  assert.match(fbSlice, /var\(--ag-host-fg,/);
  assert.match(fbSlice, /var\(--ag-host-border,/);
  assert.equal(/var\(\s*--popover/.test(fbSlice), false);
  assert.equal(/font-weight\s*:\s*(?:[6-9]\d\d|bold|bolder)\b/i.test(fbSlice), false);
});

test('W86-B1: resolveEffectiveMeterBundleDir 与 getMeterSource 在新版 live-runtime 可用时优先加载并同步打包语言', (t) => {
  meterMain.clearMeterSourceCacheForTest();
  const root = makeTempDir('ag-w86-live-bundle-');
  t.after(() => {
    meterMain.clearMeterSourceCacheForTest();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const localDir = path.join(root, 'app.asar', 'lib');
  const liveDir = path.join(root, 'live-runtime');
  writeBundleDir(localDir, '1.2.20', {
    packedLocale: {
      __agPackedLocalesV1__: 1,
      keysJson: JSON.stringify(['greeting']),
      payloads: { ja: JSON.stringify(['古い']) }
    }
  });
  writeBundleDir(liveDir, '1.2.25', {
    packedLocale: {
      __agPackedLocalesV1__: 1,
      keysJson: JSON.stringify(['greeting']),
      payloads: { ja: JSON.stringify(['新しい']) }
    }
  });

  const resolvedNewer = meterMain.resolveEffectiveMeterBundleDir({
    _localBundleDir: localDir,
    _localVersion: '1.2.20',
    _liveRuntimeDir: liveDir
  });
  assert.equal(resolvedNewer, liveDir);

  const src = meterMain.getMeterSource({
    _localBundleDir: localDir,
    _localVersion: '1.2.20',
    _liveRuntimeDir: liveDir
  });
  assert.ok(src.includes('window.__TEST_CORE_VER__ = "1.2.25";'));
  assert.ok(src.includes('window.__TEST_RENDERER_VER__ = "1.2.25";'));
  assert.equal(src.includes('"1.2.20"'), false);

  const localeFromLive = meterMain.loadExternalPanelLocaleEntry('ja', resolvedNewer);
  assert.ok(localeFromLive && localeFromLive.ok);
  assert.equal(localeFromLive.payload, JSON.stringify(['新しい']));

  const liveDirVersionField = path.join(root, 'live-runtime-ver-field');
  writeBundleDir(liveDirVersionField, '1.2.26', {
    manifest: { version: '1.2.26', updatedAt: new Date().toISOString() }
  });
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.20',
      _liveRuntimeDir: liveDirVersionField
    }),
    liveDirVersionField
  );
});

test('W86-B2: 同版本或更旧版本 live-runtime、缺失/损坏/空文件均安全回退至本地目录', (t) => {
  meterMain.clearMeterSourceCacheForTest();
  const root = makeTempDir('ag-w86-live-fallback-');
  t.after(() => {
    meterMain.clearMeterSourceCacheForTest();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const localDir = path.join(root, 'local-lib');
  writeBundleDir(localDir, '1.2.25');

  const equalDir = path.join(root, 'live-equal');
  writeBundleDir(equalDir, '1.2.25');
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: equalDir
    }),
    localDir
  );

  const olderDir = path.join(root, 'live-older');
  writeBundleDir(olderDir, '1.2.20');
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: olderDir
    }),
    localDir
  );

  const missingRendererDir = path.join(root, 'live-no-renderer');
  writeBundleDir(missingRendererDir, '1.2.30', { rendererCode: null });
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: missingRendererDir
    }),
    localDir
  );

  const emptyCoreDir = path.join(root, 'live-empty-core');
  writeBundleDir(emptyCoreDir, '1.2.30', { coreCode: '' });
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: emptyCoreDir
    }),
    localDir
  );

  const corruptManifestDir = path.join(root, 'live-corrupt-manifest');
  writeBundleDir(corruptManifestDir, '1.2.30', { manifest: '{not-valid-json' });
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: corruptManifestDir
    }),
    localDir
  );

  const invalidSemverDir = path.join(root, 'live-bad-semver');
  writeBundleDir(invalidSemverDir, 'not-a-semver', { manifest: { meterVersion: 'not-a-semver' } });
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: invalidSemverDir
    }),
    localDir
  );

  const missingDir = path.join(root, 'live-does-not-exist');
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: localDir,
      _localVersion: '1.2.25',
      _liveRuntimeDir: missingDir
    }),
    localDir
  );

  const srcFallback = meterMain.getMeterSource({
    _localBundleDir: localDir,
    _localVersion: '1.2.25',
    _liveRuntimeDir: corruptManifestDir
  });
  assert.ok(srcFallback.includes('window.__TEST_CORE_VER__ = "1.2.25";'));
  assert.ok(srcFallback.includes('window.__TEST_RENDERER_VER__ = "1.2.25";'));
});

test('W86-B3: 非 app.asar 的普通 Node 单测绝不误读宿主 %LOCALAPPDATA% live-runtime，仅 Electron 或 app.asar 允许自动接管', (t) => {
  meterMain.clearMeterSourceCacheForTest();
  const root = makeTempDir('ag-w86-node-guard-');
  const prevStateEnv = process.env.AG_METER_STATE_DIR;
  t.after(() => {
    if (prevStateEnv === undefined) delete process.env.AG_METER_STATE_DIR;
    else process.env.AG_METER_STATE_DIR = prevStateEnv;
    meterMain.clearMeterSourceCacheForTest();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const fakeStateDir = path.join(root, 'state');
  const stateLiveDir = path.join(fakeStateDir, 'live-runtime');
  writeBundleDir(stateLiveDir, '9.9.9');
  process.env.AG_METER_STATE_DIR = fakeStateDir;

  const repoLibDir = path.join(ROOT_DIR, 'lib');
  const defaultResolved = meterMain.resolveEffectiveMeterBundleDir();
  assert.equal(
    path.resolve(defaultResolved),
    path.resolve(repoLibDir),
    'Node 仓库单测默认绝不得读取 stateDir/live-runtime'
  );

  const nonAsarLocal = path.join(root, 'dev-repo', 'lib');
  writeBundleDir(nonAsarLocal, '1.2.20');
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: nonAsarLocal,
      _localVersion: '1.2.20',
      _processVersions: { node: process.versions.node }
    }),
    nonAsarLocal
  );

  const asarLocal = path.join(root, 'resources', 'app.asar', 'lib');
  writeBundleDir(asarLocal, '1.2.20');
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: asarLocal,
      _localVersion: '1.2.20',
      _processVersions: { node: process.versions.node }
    }),
    stateLiveDir,
    'app.asar 路径应自动检测并切换到更新版本的 stateDir/live-runtime'
  );

  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: nonAsarLocal,
      _localVersion: '1.2.20',
      _processVersions: { node: process.versions.node, electron: '35.1.0' }
    }),
    stateLiveDir,
    'Electron 运行时应自动检测并切换到更新版本的 stateDir/live-runtime'
  );

  fs.writeFileSync(
    path.join(stateLiveDir, '.runtime-manifest.json'),
    JSON.stringify({ meterVersion: '1.0.0', updatedAt: new Date(Date.now() + 5000).toISOString() }),
    'utf8'
  );
  const futureSec = (Date.now() + 5000) / 1000;
  fs.utimesSync(path.join(stateLiveDir, '.runtime-manifest.json'), futureSec, futureSec);
  assert.equal(
    meterMain.resolveEffectiveMeterBundleDir({
      _localBundleDir: asarLocal,
      _localVersion: '1.2.20',
      _processVersions: { node: process.versions.node }
    }),
    asarLocal,
    'manifest 变更降级后缓存应立即失效并回退本地目录'
  );
});

test('W86-A5: 持久化关闭初始态、--ag-fb-ov-top 边界夹紧、opt-out 开关与休眠观察器即时唤醒', () => {
  const { doc, win, storageMap, MockMutationObserver } = createMockDom();
  const prevMO = global.MutationObserver;
  global.MutationObserver = MockMutationObserver;

  try {
    storageMap.set(compactMod.FALLBACK_OVERVIEW_OPEN_STORAGE_KEY, 'false');
    const header = doc.createElement('header');
    header.setAttribute('data-testid', 'conversation-header');
    header._rect = { left: 0, top: 0, right: 1280, bottom: 140, width: 1280, height: 140 };
    const toolbar = doc.createElement('div');
    toolbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
    toolbar._rect = { left: 960, top: 8, right: 1260, bottom: 40, width: 300, height: 32 };
    header.appendChild(toolbar);
    doc.body.appendChild(header);

    const defaultCtrl = compactMod.createOverviewModeToggleController({
      document: doc,
      window: win
    });
    const defaultRes = defaultCtrl.sync({
      displayMode: 'compact',
      lang: 'zh-CN',
      theme: 'dark',
      force: true
    });
    assert.equal(defaultRes.fallbackOverviewMounted, false);
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      '默认配置下绝不挂载自定义兜底概览开关'
    );
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '默认配置下绝不挂载自定义兜底概览外壳'
    );
    defaultCtrl.dispose();

    const optOutCtrl = compactMod.createOverviewModeToggleController({
      document: doc,
      window: win,
      enableFallbackOverviewShell: false
    });
    optOutCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID),
      null,
      'enableFallbackOverviewShell=false 时不得挂载兜底开关'
    );
    assert.equal(doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID), null);
    optOutCtrl.dispose();

    const ovCtrl = compactMod.createOverviewModeToggleController({
      document: doc,
      window: win,
      enableFallbackOverviewShell: true
    });
    const paneCtrl = compactMod.createCompactRightPaneController({ document: doc, window: win });
    const { ctxModel, qModel } = buildCompactModels('sess-init-closed');

    const initRes = ovCtrl.sync({
      displayMode: 'compact',
      lang: 'zh-CN',
      theme: 'dark',
      force: true
    });
    assert.equal(initRes.fallbackOverviewMounted, true);
    assert.equal(initRes.fallbackOverviewOpen, false);
    const fbBtn = doc.getElementById(compactMod.FALLBACK_OVERVIEW_TOGGLE_ID);
    assert.ok(fbBtn);
    assert.equal(fbBtn.getAttribute('data-open'), 'false');
    assert.equal(fbBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(
      doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID),
      null,
      '初始持久化为 false 时不得自动弹出兜底外壳'
    );

    const rMiss = paneCtrl.render(ctxModel, qModel, { force: true });
    assert.equal(rMiss.mounted, false);

    fbBtn.click();
    const shellAfterOpen = doc.getElementById(compactMod.FALLBACK_OVERVIEW_SHELL_ID);
    assert.ok(shellAfterOpen && shellAfterOpen.isConnected);
    assert.equal(
      shellAfterOpen.style.getPropertyValue('--ag-fb-ov-top'),
      '84px',
      '顶部偏移上限必须夹紧为 84px'
    );
    assert.equal(
      paneCtrl.getState().mounted,
      true,
      '点击兜底按钮打开外壳后，此前未挂载的精简右栏必须即时唤醒并挂载'
    );

    header._rect = { left: 0, top: 0, right: 1280, bottom: 16, width: 1280, height: 16 };
    compactMod.syncFallbackOverviewShell(doc, { open: true, lang: 'zh-CN', theme: 'dark' });
    assert.equal(
      shellAfterOpen.style.getPropertyValue('--ag-fb-ov-top'),
      '36px',
      '顶部偏移下限必须夹紧为 36px'
    );

    ovCtrl.dispose();
    paneCtrl.dispose();
  } finally {
    global.MutationObserver = prevMO;
  }
});
