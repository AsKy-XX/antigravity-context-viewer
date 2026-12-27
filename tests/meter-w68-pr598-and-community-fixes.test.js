'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const core = require('../lib/meter-core');
const liveHost = require('../lib/live-host');
const hostGuard = require('../lib/host-guard');
const starBadge = require('../lib/meter-star-badge');
const collector = require('../lib/meter-collector');
const settingsUi = require('../src/renderer/context-settings-ui');
const compactRightPane = require('../src/renderer/compact-right-pane');
const composerGlow = require('../src/renderer/composer-glow');
const typingFx = require('../src/renderer/typing-prediction-fx');
const kernelXray = require('../src/renderer/kernel-xray');

function createMiniI18nDom() {
  class MiniNode {
    constructor(nodeType, ownerDocument) {
      this.nodeType = nodeType;
      this.ownerDocument = ownerDocument;
      this.parentElement = null;
      this.parentNode = null;
      this.childNodes = [];
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 ? this.parentNode.childNodes[idx + 1] || null : null;
    }
  }
  class MiniText extends MiniNode {
    constructor(value, ownerDocument) {
      super(3, ownerDocument);
      this.nodeValue = String(value);
    }
    get textContent() {
      return this.nodeValue;
    }
    set textContent(v) {
      this.nodeValue = String(v);
    }
  }
  class MiniElement extends MiniNode {
    constructor(tagName, ownerDocument) {
      super(1, ownerDocument);
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.attrs = new Map();
      this.isContentEditable = false;
      this.className = '';
      this.style = {};
    }
    setAttribute(k, v) {
      this.attrs.set(String(k), String(v));
    }
    getAttribute(k) {
      return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null;
    }
    hasAttribute(k) {
      return this.attrs.has(String(k));
    }
    removeAttribute(k) {
      this.attrs.delete(String(k));
    }
    appendChild(child) {
      child.parentNode = this;
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
    matches(sel) {
      const parts = String(sel || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        const mEq = p.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (mEq && this.getAttribute(mEq[1]) === mEq[2]) return true;
        const mHas = p.match(/^\[([^=\]]+)\]$/);
        if (mHas && this.hasAttribute(mHas[1])) return true;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
  }
  const doc = {
    body: null,
    documentElement: null,
    readyState: 'complete',
    title: 'Antigravity',
    addEventListener() {},
    removeEventListener() {},
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    createElement(tag) {
      return new MiniElement(tag, doc);
    },
    createTextNode(txt) {
      return new MiniText(txt, doc);
    }
  };
  doc.documentElement = new MiniElement('HTML', doc);
  doc.body = new MiniElement('BODY', doc);
  doc.documentElement.appendChild(doc.body);
  return doc;
}

function createEventFakeDom() {
  const listenersByNode = new WeakMap();
  function ensureMap(node) {
    let map = listenersByNode.get(node);
    if (!map) {
      map = new Map();
      listenersByNode.set(node, map);
    }
    return map;
  }
  class FakeEl {
    constructor(tag, doc) {
      this.nodeType = 1;
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.ownerDocument = doc;
      this.attrs = new Map();
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.className = '';
      this.id = '';
      this.style = {
        setProperty(k, v) {
          this[k] = String(v);
        },
        removeProperty(k) {
          delete this[k];
        }
      };
      this.textContent = '';
      this.hidden = false;
      this.isConnected = true;
      this.classList = {
        contains: (c) => this.className.split(/\s+/).includes(c),
        add: (c) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          set.add(c);
          this.className = Array.from(set).join(' ');
        },
        remove: (c) => {
          this.className = this.className
            .split(/\s+/)
            .filter((x) => x && x !== c)
            .join(' ');
        },
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        }
      };
    }
    get childElementCount() {
      return this.children.length;
    }
    setAttribute(k, v) {
      const sv = String(v);
      this.attrs.set(String(k), sv);
      if (k === 'id') this.id = sv;
      if (k === 'class') this.className = sv;
    }
    getAttribute(k) {
      return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null;
    }
    hasAttribute(k) {
      return this.attrs.has(String(k));
    }
    removeAttribute(k) {
      this.attrs.delete(String(k));
    }
    appendChild(child) {
      if (child && child.__isFrag) {
        for (const item of child.children.slice()) this.appendChild(item);
        child.children.length = 0;
        return child;
      }
      child.parentElement = this;
      child.parentNode = this;
      child.isConnected = this.isConnected;
      this.children.push(child);
      return child;
    }
    insertBefore(child, refNode) {
      const idx = this.children.indexOf(refNode);
      if (idx < 0) return this.appendChild(child);
      child.parentElement = this;
      child.parentNode = this;
      child.isConnected = this.isConnected;
      this.children.splice(idx, 0, child);
      return child;
    }
    replaceChildren(...nodes) {
      this.children.length = 0;
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx >= 0) this.parentElement.children.splice(idx, 1);
      }
      this.parentElement = null;
      this.parentNode = null;
      this.isConnected = false;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    matches(sel) {
      const parts = String(sel || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        let rest = p;
        let ok = true;
        const mTag = /^([a-zA-Z0-9_-]+)/.exec(rest);
        if (mTag) {
          if (this.tagName !== mTag[1].toUpperCase()) ok = false;
          rest = rest.slice(mTag[0].length);
        }
        const mId = /#([a-zA-Z0-9_\\-]+)/.exec(rest);
        if (ok && mId) {
          if (this.id !== mId[1].replace(/\\/g, '')) ok = false;
          rest = rest.replace(mId[0], '');
        }
        const clsRe = /\.([a-zA-Z0-9_-]+)/g;
        let mCls;
        while (ok && (mCls = clsRe.exec(rest))) {
          if (!this.classList.contains(mCls[1])) ok = false;
        }
        const attrRe = /\[([^=\]]+)(?:="([^"]*)")?\]/g;
        let mAttr;
        while (ok && (mAttr = attrRe.exec(rest))) {
          if (mAttr[2] === undefined) {
            if (!this.hasAttribute(mAttr[1])) ok = false;
          } else if (this.getAttribute(mAttr[1]) !== mAttr[2]) {
            ok = false;
          }
        }
        if (ok && (mTag || mId || p.includes('.') || p.includes('['))) return true;
      }
      return false;
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.nodeType === 1 && cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const out = [];
      const mAttr = String(sel || '').match(/^\[([^=\]]+)="([^"]*)"\]$/);
      const mId = String(sel || '').startsWith('#') ? String(sel).slice(1) : null;
      const walk = (n) => {
        for (const c of n.children) {
          if (mId && c.id === mId) out.push(c);
          else if (mAttr && c.getAttribute(mAttr[1]) === mAttr[2]) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() {
      return { left: 10, top: 10, right: 310, bottom: 56, width: 300, height: 46 };
    }
    blur() {}
    addEventListener(type, fn) {
      const map = ensureMap(this);
      if (!map.has(type)) map.set(type, new Set());
      map.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      const map = ensureMap(this);
      map.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const eventObj = ev || { type: '' };
      eventObj.target = eventObj.target || this;
      let stopped = false;
      let prevented = false;
      eventObj.stopPropagation = () => {
        stopped = true;
      };
      eventObj.preventDefault = () => {
        prevented = true;
      };
      Object.defineProperty(eventObj, 'defaultPrevented', {
        get: () => prevented,
        configurable: true
      });
      Object.defineProperty(eventObj, 'propagationStopped', {
        get: () => stopped,
        configurable: true
      });
      let cur = this;
      while (cur) {
        const set = ensureMap(cur).get(eventObj.type);
        if (set) {
          for (const fn of Array.from(set)) fn(eventObj);
        }
        if (stopped) break;
        cur = cur.parentElement;
      }
      return !prevented;
    }
  }
  const doc = {
    visibilityState: 'visible',
    hidden: false,
    head: null,
    body: null,
    documentElement: null,
    defaultView: null,
    _docListeners: new Map(),
    createElement(tag) {
      return new FakeEl(tag, doc);
    },
    createDocumentFragment() {
      return {
        __isFrag: true,
        children: [],
        appendChild(c) {
          this.children.push(c);
          return c;
        }
      };
    },
    getElementById(id) {
      return doc.documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!doc._docListeners.has(type)) doc._docListeners.set(type, new Set());
      doc._docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      doc._docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = doc._docListeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    }
  };
  doc.documentElement = new FakeEl('HTML', doc);
  doc.head = new FakeEl('HEAD', doc);
  doc.body = new FakeEl('BODY', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  const winListeners = new Map();
  const win = {
    document: doc,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    screenX: 0,
    screenY: 0,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    getComputedStyle: () => ({
      borderTopLeftRadius: '12px',
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      position: 'relative',
      fontSize: '14px',
      lineHeight: '20px',
      fontFamily: 'sans-serif'
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = winListeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
      return true;
    }
  };
  doc.defaultView = win;
  return { doc, win, FakeEl };
}

test('W68-1: PR #598 原生 i18n 让位、enabled=false 防误杀与运行时动态断连观察器', () => {
  const srcRt = fs.readFileSync(path.join(ROOT, 'src', 'i18n', 'i18n-runtime.js'), 'utf8');
  const rootRt = fs.readFileSync(path.join(ROOT, 'i18n', 'i18n-runtime.js'), 'utf8');
  assert.equal(srcRt, rootRt, 'src/i18n/i18n-runtime.js 与 i18n/i18n-runtime.js 必须逐字节同步');

  const docDisabledFiber = createMiniI18nDom();
  docDisabledFiber.documentElement.setAttribute('lang', 'zh-CN');
  docDisabledFiber.getElementById = (id) =>
    id === 'root'
      ? {
          __reactContainer$fiber: {
            child: {
              memoizedProps: {
                value: { enabled: false, locale: 'zh-CN', supportedLocales: ['en', 'zh-CN'] }
              }
            }
          }
        }
      : null;
  const txtDisabled = docDisabledFiber.createTextNode('Settings');
  docDisabledFiber.body.appendChild(txtDisabled);

  let observeCalls = 0;
  let disconnectCalls = 0;
  class TrackedMO {
    observe() {
      observeCalls += 1;
    }
    disconnect() {
      disconnectCalls += 1;
    }
  }
  const sbDisabled = {
    document: docDisabledFiber,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    MutationObserver: TrackedMO,
    chrome: { i18n: { getUILanguage: () => 'zh-CN' } },
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    __AGY_I18N_CONFIG__: { enabled: true, language: 'zh-CN', brandTitle: 'english' },
    __AGY_I18N_DATA__: { exact: { Settings: '设置' }, patterns: [] }
  };
  sbDisabled.window = sbDisabled;
  sbDisabled.globalThis = sbDisabled;
  vm.runInNewContext(srcRt, sbDisabled);

  assert.equal(
    sbDisabled.__AGY_NATIVE_I18N_YIELDED__(),
    false,
    'Fiber enabled=false 不得落入 html[lang] 或 chrome.i18n 误判'
  );
  assert.equal(txtDisabled.nodeValue, '设置');
  assert.ok(observeCalls >= 1, '正常未让位时应挂载观察器');

  const disconnectBeforeYield = disconnectCalls;
  docDisabledFiber.documentElement.setAttribute('data-ag-native-i18n', 'zh-CN');
  assert.equal(sbDisabled.__AGY_NATIVE_I18N_YIELDED__(), true);
  sbDisabled.__AGY_I18N_HOT_UPDATE__(sbDisabled.__AGY_I18N_DATA__, sbDisabled.__AGY_I18N_CONFIG__);
  assert.ok(
    disconnectCalls > disconnectBeforeYield,
    '运行时首次检测到原生本地化激活时必须主动 disconnect 观察器'
  );

  const obsAfterHotUpdate = observeCalls;
  sbDisabled.__AGY_RUN_FULL_SCAN__();
  assert.equal(observeCalls, obsAfterHotUpdate, '让位后 fullScan 不得重连观察器');
});

test('W68-2: meter-core 新旧中文推理档位与 Off/None 双向解析兼容', () => {
  assert.ok(core.EFFORT_WHITELIST.includes('Off'));
  assert.ok(core.EFFORT_WHITELIST.includes('None'));

  const pairs = [
    ['Gemini 4 Neon (极高)', 'Gemini 4 Neon', 'Extra High'],
    ['Gemini 4 Neon (極高)', 'Gemini 4 Neon', 'Extra High'],
    ['Claude Opus 4.6 (最大)', 'Claude Opus 4.6', 'Max'],
    ['GPT-5.3 (无)', 'GPT-5.3', 'Off'],
    ['GPT-5.3 (無)', 'GPT-5.3', 'Off'],
    ['Gemini 4 Neon 极高', 'Gemini 4 Neon', 'Extra High'],
    ['Claude Opus 4.6 最大', 'Claude Opus 4.6', 'Max'],
    ['GPT-5.3 无', 'GPT-5.3', 'Off'],
    ['Gemini 4 Neon (高思考)', 'Gemini 4 Neon', 'High'],
    ['Gemini 4 Neon (低思考)', 'Gemini 4 Neon', 'Low'],
    ['Gemini 4 Neon (中等)', 'Gemini 4 Neon', 'Medium'],
    ['Gemini 4 Neon (超高)', 'Gemini 4 Neon', 'Extra High'],
    ['Claude Opus 4.6 (最高)', 'Claude Opus 4.6', 'Max'],
    ['Gemini 4 Neon (低)', 'Gemini 4 Neon', 'Low'],
    ['Gemini 4 Neon (中)', 'Gemini 4 Neon', 'Medium'],
    ['Gemini 4 Neon (高)', 'Gemini 4 Neon', 'High'],
    ['Gemini 4 Neon (Off)', 'Gemini 4 Neon', 'Off'],
    ['Gemini 4 Neon (None)', 'Gemini 4 Neon', 'None']
  ];
  for (const [input, expBase, expEffort] of pairs) {
    const parsed = core.splitModelDisplayAndEffort(input);
    assert.equal(parsed.baseLabel, expBase, `baseLabel mismatch for ${input}`);
    assert.equal(parsed.effort, expEffort, `effort mismatch for ${input}`);
  }
  assert.equal(core.normalizeEffortValue('极高'), 'Extra High');
  assert.equal(core.normalizeEffortValue('極高'), 'Extra High');
  assert.equal(core.normalizeEffortValue('最大'), 'Max');
  assert.equal(core.normalizeEffortValue('无'), 'Off');
  assert.equal(core.normalizeEffortValue('無'), 'Off');
  assert.equal(core.normalizeEffortValue('Off'), 'Off');
  assert.equal(core.normalizeEffortValue('None'), 'None');
});

test('W68-3: agy-dart 共存冷启动 1.2s 快扫、vscode-webview 面板识别与桌面 ASAR 共存守护', async () => {
  const sidecarMod = await import(
    pathToFileURL(path.join(ROOT, 'sidecars', 'panel', 'main.mjs')).href
  );
  assert.equal(sidecarMod.POLL_COLD_START_INTERVAL_MS, 1200);
  assert.equal(sidecarMod.POLL_COLD_START_WINDOW_MS, 20000);

  const bootAt = 100000;
  assert.equal(
    sidecarMod.computeNextDualPollDelayMs({
      mountMode: 'dual',
      cdpConnected: false,
      totalWindowCount: 0,
      injectedWindowCount: 0,
      startedAt: bootAt,
      nowMs: bootAt + 5000
    }),
    1200,
    '冷启动前 20 秒未挂载窗口时必须采用 1200ms 快速轮询'
  );
  assert.equal(
    sidecarMod.computeNextDualPollDelayMs({
      mountMode: 'dual',
      cdpConnected: false,
      totalWindowCount: 0,
      injectedWindowCount: 0,
      startedAt: bootAt,
      nowMs: bootAt + 25000
    }),
    2500,
    '超过 20 秒仍未挂载时回落至常规 2500ms 活跃探测'
  );
  assert.equal(
    sidecarMod.computeNextDualPollDelayMs({
      mountMode: 'dual',
      cdpConnected: true,
      totalWindowCount: 1,
      injectedWindowCount: 1,
      lastInjectError: null,
      startedAt: bootAt,
      nowMs: bootAt + 3000
    }),
    30000,
    '已稳定挂载所有窗口后切入 30000ms 空闲轮询'
  );

  const wbMain = {
    id: 'wb-dart-1',
    type: 'page',
    url: 'vscode-file://vscode-app/workbench.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:59111/devtools/page/wb-dart-1'
  };
  const webviewTarget = {
    id: 'wv-agy-dart',
    type: 'iframe',
    url: 'vscode-webview://1a2b3c4d/index.html?id=agy-dart&extensionId=agy.dart',
    webSocketDebuggerUrl: 'ws://127.0.0.1:59111/devtools/page/wv-agy-dart'
  };
  const matched = liveHost.filterOwnedCdpPages([wbMain], {
    ownedLsAddress: '127.0.0.1:58212',
    ownedWebPort: 58210,
    allTargets: [wbMain, webviewTarget],
    cdpPort: 59111
  });
  assert.deepEqual(
    matched.map((p) => p.id),
    ['wb-dart-1'],
    'vscode-webview 第三方扩展面板并存时应立即匹配主工作台'
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w68-coexist-'));
  try {
    const stateDir = path.join(tmpRoot, 'state');
    const homeDir = path.join(tmpRoot, 'home');
    const pluginsDir = path.join(homeDir, '.gemini', 'config', 'plugins');
    const appDir = path.join(tmpRoot, 'app', 'resources');
    const asarFile = path.join(appDir, 'app.asar');
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'context-viewer'), { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'agy-dart'), { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(asarFile, 'stub-asar', 'utf8');
    fs.writeFileSync(
      path.join(stateDir, 'installation.json'),
      JSON.stringify({
        installed: asarFile,
        version: '2.42.0'
      }),
      'utf8'
    );

    assert.equal(hostGuard.detectThirdPartyNativePluginCoexist({ homeDir }), true);
    assert.equal(
      hostGuard.isDualCoexistGuardedActive(
        stateDir,
        'win32',
        { enabled: false, preference: 'default', disabledBy: null },
        true,
        { homeDir }
      ),
      true,
      '存在活跃桌面 app.asar 且同级目录存在 agy-dart 时不应误失守护'
    );
    assert.equal(
      hostGuard.isDualCoexistGuardedActive(
        stateDir,
        'win32',
        { enabled: false, preference: 'disabled', disabledBy: 'user' },
        true,
        { homeDir }
      ),
      false,
      '用户手动关闭宿主守护时必须尊重用户选择'
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('W68-4: Star 搜索关键词命中铭牌卡片、40 页深度扫描、输入清洗与限流提示', async () => {
  const entries = settingsUi.buildPluginSettingsSearchIndex({
    lang: 'zh-CN',
    bypassCache: true
  });
  for (const query of ['star', 'github', '铭牌', '创世', 'nameplate']) {
    const hits = settingsUi.matchPluginSettingsSearch(entries, query);
    assert.ok(
      hits.some((item) => item.targetId === 'ag-ns-star-badge-card'),
      `搜索 "${query}" 必须命中创世 Star 铭牌卡片 ag-ns-star-badge-card`
    );
  }

  assert.equal(starBadge.STAR_BADGE_MAX_PAGES, 40);
  assert.equal(starBadge.STAR_BADGE_ASC_FALLBACK_PAGES, 10);
  assert.equal(starBadge.normalizeGithubUsernameInput('  @HXHXXYXH  '), 'HXHXXYXH');
  assert.equal(
    starBadge.normalizeGithubUsernameInput('https://github.com/HXHXXYXH?tab=stars'),
    'HXHXXYXH'
  );
  assert.equal(starBadge.normalizeGithubUsernameInput('  @@octo-cat/  '), 'octo-cat');

  const tmpSeal = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w68-star-'));
  try {
    let fetchedPages = 0;
    const deepRes = await starBadge.verifyStarBadgeAsync(
      { username: '  https://github.com/HXHXXYXH?tab=repositories  ' },
      {
        stateDir: tmpSeal,
        skipGhDetect: true,
        apiBaseUrl: 'http://127.0.0.1:1',
        fetchImpl: async (url) => {
          if (url.includes('/repos/')) {
            return {
              ok: true,
              status: 200,
              headers: new Headers(),
              json: async () => ({
                stargazers_count: 3510,
                full_name: 'elvisc06/antigravity-context-viewer',
                id: 1079825753
              })
            };
          }
          const m = /[?&]page=(\d+)/.exec(url);
          const page = m ? Number(m[1]) : 1;
          fetchedPages = Math.max(fetchedPages, page);
          const items = Array.from({ length: 100 }, (_, i) => ({
            starred_at: '2026-12-20T00:00:00Z',
            repo: { id: page * 1000 + i, full_name: `other/repo-${page}-${i}` }
          }));
          if (page === 35) {
            items[42] = {
              starred_at: '2026-12-26T12:00:00Z',
              repo: { id: 1079825753, full_name: 'elvisc06/antigravity-context-viewer' }
            };
          }
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => items
          };
        }
      }
    );
    assert.equal(deepRes.ok, true, `第 35 页 Star 应成功验证: ${JSON.stringify(deepRes)}`);
    assert.equal(fetchedPages, 35);
    assert.equal(deepRes.starBadge.username, 'HXHXXYXH');

    const rateRes = await starBadge.verifyStarBadgeAsync(
      { username: '@HXHXXYXH' },
      {
        stateDir: tmpSeal,
        skipGhDetect: true,
        apiBaseUrl: 'http://127.0.0.1:1',
        fetchImpl: async () => ({
          ok: false,
          status: 403,
          headers: new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' }),
          json: async () => ({ message: 'API rate limit exceeded' })
        })
      }
    );
    assert.equal(rateRes.ok, false);
    assert.equal(rateRes.reason, 'rate_limited');
    assert.equal(rateRes.rateLimited, true);
    assert.ok(typeof rateRes.hint === 'string' && rateRes.hint.includes('限流'));
  } finally {
    fs.rmSync(tmpSeal, { recursive: true, force: true });
  }
});

test('W68-5: 顶栏胶囊三按钮防冒泡阻止宿主焦点回跳与 main.js 折叠态展开锁定', () => {
  const { doc } = createEventFakeDom();
  const hostToolbar = doc.createElement('div');
  hostToolbar.setAttribute('role', 'toolbar');
  doc.body.appendChild(hostToolbar);

  let hostBubbledMouseDown = 0;
  let hostBubbledPointerDown = 0;
  let hostBubbledClick = 0;
  hostToolbar.addEventListener('mousedown', () => {
    hostBubbledMouseDown += 1;
  });
  hostToolbar.addEventListener('pointerdown', () => {
    hostBubbledPointerDown += 1;
  });
  hostToolbar.addEventListener('click', () => {
    hostBubbledClick += 1;
  });

  const calls = [];
  const ctrl = compactRightPane.createCompactTopbarController({
    document: doc,
    isRightPaneMounted: () => false,
    onClickContext: () => calls.push('context'),
    onClickQuota: () => calls.push('quota'),
    onSwitchToFull: () => calls.push('full')
  });

  ctrl.render(
    { parent: hostToolbar, beforeNode: null },
    { lang: 'zh-CN', theme: 'dark', usedPct: 42, usedTokens: 42000, limitTokens: 100000 },
    {
      lang: 'zh-CN',
      poolTitle: 'Gemini',
      windows: [
        { windowKey: '5h', pctText: '88%', tone: 'ok', hasData: true },
        { windowKey: 'weekly', pctText: '72%', tone: 'ok', hasData: true }
      ]
    }
  );

  const ctxBtn = hostToolbar.querySelector('[data-testid="ag-compact-topbar-context"]');
  const quotaBtn = hostToolbar.querySelector('[data-testid="ag-compact-topbar-quota"]');
  const fullBtn = hostToolbar.querySelector('[data-testid="ag-compact-topbar-switch-full"]');
  assert.ok(ctxBtn && quotaBtn && fullBtn, '三个顶栏按钮均应挂载');

  for (const btn of [ctxBtn, quotaBtn, fullBtn]) {
    const mdEv = { type: 'mousedown' };
    btn.dispatchEvent(mdEv);
    assert.equal(mdEv.defaultPrevented, true, 'mousedown 必须 preventDefault 阻止焦点回跳');
    assert.equal(mdEv.propagationStopped, true, 'mousedown 必须 stopPropagation');

    const pdEv = { type: 'pointerdown' };
    btn.dispatchEvent(pdEv);
    assert.equal(pdEv.propagationStopped, true, 'pointerdown 必须 stopPropagation');

    const ckEv = { type: 'click' };
    btn.dispatchEvent(ckEv);
    assert.equal(ckEv.propagationStopped, true, 'click 必须 stopPropagation');
  }

  assert.deepEqual(calls, ['context', 'quota', 'full']);
  assert.equal(hostBubbledMouseDown, 0, 'mousedown 不得冒泡至宿主 toolbar');
  assert.equal(hostBubbledPointerDown, 0, 'pointerdown 不得冒泡至宿主 toolbar');
  assert.equal(hostBubbledClick, 0, 'click 不得冒泡至宿主 toolbar');
  ctrl.dispose();

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
  assert.ok(mainSrc.includes('function lockPanelTabSelection('));
  assert.ok(mainSrc.includes('function ensureAuxPluginSurfaceForTab('));
  assert.ok(mainSrc.includes("!isPanelTabLockedAwayFrom('context')"));
});

test('W68-6: Issue #599 应用内更新诊断始终返回官方最新 Release 直达链接', async () => {
  const rateCheck = await collector.checkUpdateAsync({
    force: true,
    currentVersion: '1.2.4',
    _requestGithubUrl: async () => {
      const err = new Error('HTTP 403 API rate limit exceeded');
      err.statusCode = 403;
      throw err;
    }
  });
  assert.equal(rateCheck.ok, false);
  assert.equal(rateCheck.apiRateLimited, true);
  assert.equal(rateCheck.latestReleaseUrl, collector.OFFICIAL_RELEASES_LATEST);

  const badUrlApply = await collector.applyUpdateAsync({
    currentVersion: '1.2.4',
    version: '1.2.5',
    platform: 'win32',
    arch: 'x64',
    _requestGithubUrl: async () =>
      JSON.stringify([
        {
          tag_name: 'v1.2.5',
          html_url: 'https://github.com/elvisc06/antigravity-context-viewer/releases/tag/v1.2.5',
          assets: [
            {
              name: 'checksums.txt',
              browser_download_url: 'https://evil.example.com/checksums.txt'
            },
            {
              name: 'antigravity-context-viewer_1.2.5_windows_amd64.zip',
              browser_download_url: 'https://evil.example.com/pkg.zip'
            }
          ]
        }
      ])
  });
  assert.equal(badUrlApply.ok, false);
  assert.equal(badUrlApply.latestReleaseUrl, collector.OFFICIAL_RELEASES_LATEST);
  assert.ok(badUrlApply.error.includes('官方最新发布页'));
});

test('W68-7: Issue #572 关闭态与轻量模式下三个渲染模块全局观察器均按需休眠零挂载并可重连', () => {
  const { doc, win } = createEventFakeDom();
  let glowActiveObs = 0;
  class GlowMO {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
    }
    observe() {
      if (!this.active) {
        this.active = true;
        glowActiveObs += 1;
      }
    }
    disconnect() {
      if (this.active) {
        this.active = false;
        glowActiveObs -= 1;
      }
    }
  }
  const origMO = globalThis.MutationObserver;
  globalThis.MutationObserver = GlowMO;
  win.MutationObserver = GlowMO;
  try {
    const glowCtrl = composerGlow.createComposerGlowController({
      document: doc,
      window: win,
      singleton: false,
      initialConfig: { enabled: false }
    });
    glowCtrl.start();
    assert.equal(glowActiveObs, 0, 'composer-glow 关闭态启动不得挂载 document.body 观察器');
    assert.equal(glowCtrl.getMetrics().docObserverActive, false);

    glowCtrl.setConfig({ enabled: true });
    assert.equal(glowActiveObs, 1, 'composer-glow 开启后应自动挂载观察器');
    assert.equal(glowCtrl.getMetrics().docObserverActive, true);

    doc.documentElement.setAttribute('data-ag-lite-mode', 'true');
    win.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: true } });
    assert.equal(glowActiveObs, 0, '进入轻量模式后 composer-glow 观察器必须立即 disconnect');
    assert.equal(glowCtrl.getMetrics().docObserverActive, false);

    doc.documentElement.removeAttribute('data-ag-lite-mode');
    win.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: false } });
    assert.equal(glowActiveObs, 1, '退出轻量模式后 composer-glow 观察器应自动重连');
    glowCtrl.dispose();
    assert.equal(glowActiveObs, 0);

    let tfxActiveObs = 0;
    class TfxMO {
      constructor(cb) {
        this.cb = cb;
        this.active = false;
      }
      observe() {
        if (!this.active) {
          this.active = true;
          tfxActiveObs += 1;
        }
      }
      disconnect() {
        if (this.active) {
          this.active = false;
          tfxActiveObs -= 1;
        }
      }
    }
    win.MutationObserver = TfxMO;
    const editor = doc.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    editor.setAttribute('data-testid', 'composer-editor');
    doc.body.appendChild(editor);

    const tfxCtrl = typingFx.createTypingPredictionFxController({
      document: doc,
      window: win,
      getExtraEditors: () => [editor],
      initialConfig: { enabled: false, predictEnabled: false }
    });
    tfxCtrl.start();
    assert.equal(tfxActiveObs, 0, 'typing-prediction-fx 关闭态不得挂载观察器');
    assert.equal(tfxCtrl.getMetrics().activeMutationObserverCount, 0);

    tfxCtrl.setConfig({ enabled: true, predictEnabled: true });
    assert.equal(tfxActiveObs, 1, 'typing-prediction-fx 开启光效后应挂载观察器');
    assert.equal(tfxCtrl.getMetrics().activeMutationObserverCount, 1);

    tfxCtrl.setLiteModeSuspended(true);
    assert.equal(
      tfxActiveObs,
      0,
      'typing-prediction-fx 进入轻量模式后即使预测开启也必须断开观察器'
    );
    assert.equal(tfxCtrl.getMetrics().activeMutationObserverCount, 0);

    tfxCtrl.setLiteModeSuspended(false);
    assert.equal(tfxActiveObs, 1, 'typing-prediction-fx 退出轻量模式后应自动重连观察器');
    tfxCtrl.dispose();
    assert.equal(tfxActiveObs, 0);

    let kxActiveObs = 0;
    class KxMO {
      constructor(cb) {
        this.cb = cb;
        this.active = false;
      }
      observe() {
        if (!this.active) {
          this.active = true;
          kxActiveObs += 1;
        }
      }
      disconnect() {
        if (this.active) {
          this.active = false;
          kxActiveObs -= 1;
        }
      }
    }
    const kxHandle = kernelXray.installChatRunningBadgeObserver(
      doc,
      () => ({ isRunning: false, chatMicroBadgeText: '' }),
      { MutationObserver: KxMO, enabled: false }
    );
    assert.equal(kxActiveObs, 0, 'kernel-xray 关闭态不得挂载 document.body 观察器');
    assert.equal(kxHandle.isObserving(), false);

    kxHandle.setEnabled(true);
    assert.equal(kxActiveObs, 1, 'kernel-xray 开启后应自动挂载观察器');
    assert.equal(kxHandle.isObserving(), true);

    doc.documentElement.setAttribute('data-ag-lite-mode', 'true');
    doc.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: true } });
    assert.equal(kxActiveObs, 0, 'kernel-xray 进入轻量模式后必须立即 disconnect');
    assert.equal(kxHandle.isObserving(), false);

    doc.documentElement.removeAttribute('data-ag-lite-mode');
    doc.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: false } });
    assert.equal(kxActiveObs, 1, 'kernel-xray 退出轻量模式后应自动重连观察器');
    kxHandle.dispose();
    assert.equal(kxActiveObs, 0);
  } finally {
    globalThis.MutationObserver = origMO;
  }
});
