'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const collector = require('../lib/meter-collector.js');
const cmdkMod = require('../src/renderer/command-palette-and-nav.js');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const u = new URL(this.wsUrl);
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.connect(Number(u.port), u.hostname);
      this.socket = socket;
      let upgraded = false;
      let headerBuf = Buffer.alloc(0);

      socket.on('connect', () => {
        socket.write(
          `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
            `Host: ${u.host}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });

      socket.on('data', (chunk) => {
        if (!upgraded) {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          const idx = headerBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          upgraded = true;
          const rest = headerBuf.slice(idx + 4);
          headerBuf = Buffer.alloc(0);
          if (rest.length) this._onWsData(rest);
          resolve();
          return;
        }
        this._onWsData(chunk);
      });

      socket.on('error', reject);
    });
  }

  _onWsData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (this.buf.length < offset + len) return;
      const payload = this.buf.slice(offset, offset + len);
      this.buf = this.buf.slice(offset + len);
      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        this._writeFrame(payload, 0x0a);
        continue;
      }
      if (opcode === 0x01) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else p.resolve(msg.result);
          }
        } catch {}
      }
    }
  }

  _writeFrame(payloadBuf, opcode = 0x01) {
    const mask = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const maskedPayload = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) maskedPayload[i] = payloadBuf[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, maskedPayload]));
  }

  send(method, params = {}) {
    const id = this.nextId++;
    const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._writeFrame(payload, 0x01);
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'evaluate error';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    try {
      this.socket?.end?.();
    } catch {}
    try {
      this.socket?.destroy?.();
    } catch {}
  }
}

function buildI18nBundleScript() {
  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const bundles = {};
  for (const lf of fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    bundles[lf.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
  }
  const slotToken = ['/', '* @INSERT_PANEL_LOCALES *', '/ {}'].join('');
  return (
    i18nSrc.replace(slotToken, () => JSON.stringify(bundles)) +
    '\nwindow.__W86_I18N__ = { tForLang, t, makeT: (l) => (k, v) => tForLang(l, k, v), PANEL_LOCALE_BUNDLES };\n'
  );
}

async function withChromiumPage(t, routes, fn, opts = {}) {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chromium/Edge binary found');
    return;
  }
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const handler = Object.hasOwn(routes, parsed.pathname) ? routes[parsed.pathname] : null;
    if (typeof handler === 'function') {
      handler(req, res, parsed);
      return;
    }
    if (handler) {
      res.writeHead(200, { 'Content-Type': handler.contentType, Connection: 'close' });
      res.end(handler.body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain', Connection: 'close' });
    res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w86-e2e-'));
  const width = opts.width || 1280;
  const height = opts.height || 860;

  let proc = null;
  let cdp = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--window-size=${width},${height}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    );

    const cdpPort = await new Promise((resolve, reject) => {
      let buf = '';
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poller);
        if (err) reject(err);
        else resolve(val);
      };
      const timer = setTimeout(
        () => done(new Error(`DevTools timeout: ${buf.slice(-300)}`)),
        20000
      );
      timer.unref?.();
      const dtpPath = path.join(profileDir, 'DevToolsActivePort');
      const tryReadDtp = () => {
        try {
          if (fs.existsSync(dtpPath)) {
            const firstLine = fs.readFileSync(dtpPath, 'utf8').split(/\r?\n/)[0];
            const parsedPort = Number(String(firstLine || '').trim());
            if (parsedPort > 0) {
              done(null, parsedPort);
              return true;
            }
          }
        } catch {}
        return false;
      };
      const poller = setInterval(tryReadDtp, 60);
      poller.unref?.();
      proc.stderr.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) done(null, Number(m[1]));
      });
      proc.once('exit', (code) => {
        if (tryReadDtp()) return;
        if (code === 0) return;
        done(new Error(`Browser exited ${code}: ${buf.slice(-300)}`));
      });
    });

    let wsUrl = '';
    for (let i = 0; i < 40; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const target = list.find(
        (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
      );
      if (target?.webSocketDebuggerUrl) {
        wsUrl = target.webSocketDebuggerUrl;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(wsUrl, 'Expected CDP page target');

    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false
    });
    for (let attempt = 0; attempt < 25; attempt += 1) {
      try {
        const ready = await cdp.evaluate(`new Promise((resolve) => {
          const okUrl = String(location.href || '').includes('127.0.0.1:${port}');
          if (okUrl && document.readyState === 'complete') return resolve(true);
          window.addEventListener('load', () => resolve(String(location.href || '').includes('127.0.0.1:${port}')), { once: true });
          setTimeout(() => resolve(String(location.href || '').includes('127.0.0.1:${port}') && document.readyState === 'complete'), 600);
        })`);
        if (ready) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 80));
    }

    await fn(cdp, port);
  } finally {
    try {
      await Promise.race([
        cdp?.send?.('Browser.close')?.catch?.(() => {}),
        new Promise((r) => setTimeout(r, 600))
      ]);
    } catch {}
    try {
      cdp?.close?.();
    } catch {}
    try {
      proc?.kill?.();
    } catch {}
    await new Promise((r) => server.close(r));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }
}

function createDomEnv(options = {}) {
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
    add(...tokens) {
      const s = this._set();
      for (const tok of tokens) if (tok) s.add(tok);
      this.el.className = Array.from(s).join(' ');
    }
    remove(...tokens) {
      const s = this._set();
      for (const tok of tokens) s.delete(tok);
      this.el.className = Array.from(s).join(' ');
    }
    toggle(tok, force) {
      const s = this._set();
      const want = force !== undefined ? Boolean(force) : !s.has(tok);
      if (want) s.add(tok);
      else s.delete(tok);
      this.el.className = Array.from(s).join(' ');
      return want;
    }
    contains(tok) {
      return this._set().has(tok);
    }
  }

  class StyleBag {
    constructor() {
      this._props = new Map();
    }
    setProperty(k, v) {
      this._props.set(String(k), String(v));
      this[k] = String(v);
    }
    getPropertyValue(k) {
      return this._props.get(String(k)) || '';
    }
    removeProperty(k) {
      this._props.delete(String(k));
      delete this[k];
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
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this._innerHTML = '';
      this.style = new StyleBag();
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.parentNode = null;
      this.listeners = new Map();
      this._rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      this._offsetWidth = 0;
      this._offsetHeight = 0;
    }
    get offsetWidth() {
      return this._offsetWidth || this._rect.width || 0;
    }
    set offsetWidth(v) {
      this._offsetWidth = Number(v) || 0;
    }
    get offsetHeight() {
      return this._offsetHeight || this._rect.height || 0;
    }
    set offsetHeight(v) {
      this._offsetHeight = Number(v) || 0;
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
          const tokens = part.match(
            /(?:#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|^[A-Za-z0-9_-]+)/g
          );
          if (!tokens || tokens.length === 0) return false;
          return tokens.every((tok) => {
            if (tok.startsWith('#')) return this.id === tok.slice(1);
            if (tok.startsWith('.'))
              return String(this.className || '')
                .split(/\s+/)
                .includes(tok.slice(1));
            const attrM = tok.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
            if (attrM) {
              const val = this.getAttribute(attrM[1]);
              return attrM[2] !== undefined ? val === attrM[2] : val !== null;
            }
            return this.tagName === tok.toUpperCase();
          });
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

  const winListeners = new Map();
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
    dispatchEvent(ev) {
      const set = this.listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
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

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  const win = {
    innerWidth: options.innerWidth || 1280,
    innerHeight: options.innerHeight || 860,
    document: doc,
    localStorage,
    CustomEvent: MockCustomEvent,
    location: { pathname: '/c/sess-w86', hash: '' },
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      pointerEvents: 'auto'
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
    },
    listenerCount(type) {
      return winListeners.get(type)?.size || 0;
    }
  };
  doc.defaultView = win;

  return { doc, win, localStorage };
}

function loadContextSettingsUiModule(win, doc) {
  const code = readRepoFile('src/renderer/context-settings-ui.js');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    window: win,
    document: doc,
    localStorage: win.localStorage,
    CustomEvent: win.CustomEvent,
    globalThis: null,
    console,
    setTimeout,
    clearTimeout,
    Date,
    Map,
    Set,
    WeakMap,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    RegExp,
    Promise
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: 'context-settings-ui.js' });
  return mod.exports;
}

test('W86-1: lib/meter-collector.js persists and sanitizes questionNavCapsuleStyle, questionNavCapsuleBlur, and questionNavCapsuleTone', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-w86-collector-'));
  try {
    const initial = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(initial.questionNavCapsuleStyle, 'full');
    assert.equal(initial.questionNavCapsuleBlur, 10);
    assert.equal(initial.questionNavCapsuleTone, 0);
    assert.equal(initial.uiPreferences.questionNavCapsuleStyle, 'full');
    assert.equal(initial.uiPreferences.questionNavCapsuleBlur, 10);
    assert.equal(initial.uiPreferences.questionNavCapsuleTone, 0);

    const saveTop = collector.savePluginSettings(
      {
        questionNavCapsuleStyle: 'ICON',
        questionNavCapsuleBlur: 18.6,
        questionNavCapsuleTone: -14.2
      },
      { stateDir: tmpDir }
    );
    assert.equal(saveTop.ok, true);
    const afterTop = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(afterTop.questionNavCapsuleStyle, 'icon');
    assert.equal(afterTop.questionNavCapsuleBlur, 19);
    assert.equal(afterTop.questionNavCapsuleTone, -14);

    collector.savePluginSettings(
      {
        questionNavCapsuleStyle: 'bogus-style',
        questionNavCapsuleBlur: 999,
        questionNavCapsuleTone: 999
      },
      { stateDir: tmpDir }
    );
    const afterClampHi = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(afterClampHi.questionNavCapsuleStyle, 'icon');
    assert.equal(afterClampHi.questionNavCapsuleBlur, 24);
    assert.equal(afterClampHi.questionNavCapsuleTone, 25);

    collector.savePluginSettings(
      {
        uiPreferences: {
          questionNavCapsuleStyle: 'full',
          questionNavCapsuleBlur: -50,
          questionNavCapsuleTone: -50
        }
      },
      { stateDir: tmpDir }
    );
    const afterClampLo = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(afterClampLo.questionNavCapsuleStyle, 'full');
    assert.equal(afterClampLo.questionNavCapsuleBlur, 0);
    assert.equal(afterClampLo.questionNavCapsuleTone, -20);

    collector.savePluginSettings(
      {
        uiPreferences: {
          questionNavCapsuleStyle: 'invalid',
          questionNavCapsuleBlur: 'not-a-num',
          questionNavCapsuleTone: true
        }
      },
      { stateDir: tmpDir }
    );
    const afterInvalid = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(afterInvalid.questionNavCapsuleStyle, 'full');
    assert.equal(afterInvalid.questionNavCapsuleBlur, 0);
    assert.equal(afterInvalid.questionNavCapsuleTone, -20);

    const planPath = path.join(tmpDir, 'custom_plan_v1.json');
    const disk = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    disk.uiPreferences.questionNavCapsuleStyle = 'bad-disk-val';
    disk.uiPreferences.questionNavCapsuleBlur = 400;
    disk.uiPreferences.questionNavCapsuleTone = -400;
    fs.writeFileSync(planPath, JSON.stringify(disk, null, 2), 'utf8');
    const afterCorruptRead = collector.getPluginSettings({ stateDir: tmpDir });
    assert.equal(afterCorruptRead.questionNavCapsuleStyle, 'full');
    assert.equal(afterCorruptRead.questionNavCapsuleBlur, 24);
    assert.equal(afterCorruptRead.questionNavCapsuleTone, -20);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('W86-2: Controller appearance API, CSS var math, live event bridge, settings sync, and clean dispose', async () => {
  assert.equal(cmdkMod.NAV_CAPSULE_STYLE_STORAGE_KEY, 'ag_question_nav_capsule_style');
  assert.equal(cmdkMod.NAV_CAPSULE_BLUR_STORAGE_KEY, 'ag_question_nav_capsule_blur');
  assert.equal(cmdkMod.NAV_CAPSULE_TONE_STORAGE_KEY, 'ag_question_nav_capsule_tone');
  assert.equal(cmdkMod.NAV_CAPSULE_APPEARANCE_EVENT, 'ag:question-nav-capsule-appearance');
  assert.equal(cmdkMod.computeNavCapsuleGlassAlpha(0), 97);
  assert.equal(cmdkMod.computeNavCapsuleGlassAlpha(10), 85);
  assert.equal(cmdkMod.computeNavCapsuleGlassAlpha(24), 74);

  const env = createDomEnv();
  const convView = env.doc.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  convView._rect = { left: 200, top: 40, right: 1200, bottom: 820, width: 1000, height: 780 };
  env.doc.body.appendChild(convView);

  const savedPatches = [];
  const ctrl = cmdkMod.createCommandPaletteAndNavController({
    document: env.doc,
    window: env.win,
    storage: env.localStorage,
    lang: 'zh-CN',
    observeChatDom: false,
    onSaveNavCapsuleAppearance: (patch, meta) => {
      savedPatches.push({ patch, meta });
    },
    loadSettings: async () => ({
      ok: true,
      questionNavCapsuleEnabled: true,
      questionNavCapsuleStyle: 'icon',
      questionNavCapsuleBlur: 16,
      questionNavCapsuleTone: -8
    })
  });
  ctrl.start();

  const cap = env.doc.querySelector('[data-ag-nav-capsule]');
  assert.ok(cap);
  assert.deepEqual(ctrl.getNavCapsuleAppearance(), { style: 'full', blur: 10, tone: 0 });
  assert.equal(cap.getAttribute('data-ag-nav-style'), 'full');
  assert.equal(cap.getAttribute('data-ag-nav-glass'), 'on');
  assert.equal(cap.style.getPropertyValue('--ag-nav-blur-px'), '10px');
  assert.equal(cap.style.getPropertyValue('--ag-nav-glass-alpha'), '85%');
  assert.equal(cap.style.getPropertyValue('--ag-nav-tone-mix-pct'), '0%');

  await ctrl.syncNavCapsuleEnabledFromSettings();
  assert.deepEqual(ctrl.getNavCapsuleAppearance(), { style: 'icon', blur: 16, tone: -8 });
  assert.equal(cap.getAttribute('data-ag-nav-style'), 'icon');
  assert.equal(cap.style.getPropertyValue('--ag-nav-tone-mix-color'), '#000000');
  assert.equal(cap.style.getPropertyValue('--ag-nav-tone-mix-pct'), '8%');
  assert.equal(cap.style.getPropertyValue('--ag-nav-blur-px'), '16px');
  assert.equal(cap.style.getPropertyValue('--ag-nav-glass-alpha'), '80%');
  assert.equal(savedPatches.length, 0);

  env.win.dispatchEvent(
    new env.win.CustomEvent(cmdkMod.NAV_CAPSULE_APPEARANCE_EVENT, {
      detail: { style: 'full', blur: 0, tone: 20, source: 'context-settings' }
    })
  );
  assert.deepEqual(ctrl.getNavCapsuleAppearance(), { style: 'full', blur: 0, tone: 20 });
  assert.equal(cap.getAttribute('data-ag-nav-style'), 'full');
  assert.equal(cap.getAttribute('data-ag-nav-glass'), 'off');
  assert.equal(cap.style.getPropertyValue('--ag-nav-blur-px'), '0px');
  assert.equal(cap.style.getPropertyValue('--ag-nav-glass-alpha'), '97%');
  assert.equal(cap.style.getPropertyValue('--ag-nav-tone-mix-color'), '#ffffff');
  assert.equal(cap.style.getPropertyValue('--ag-nav-tone-mix-pct'), '20%');
  assert.equal(savedPatches.length, 0);

  const setRes = ctrl.setNavCapsuleAppearance(
    { style: 'icon', blur: 24, tone: -12 },
    { source: 'api-test' }
  );
  assert.equal(setRes.ok, true);
  assert.equal(setRes.changed, true);
  assert.equal(env.localStorage.getItem(cmdkMod.NAV_CAPSULE_STYLE_STORAGE_KEY), 'icon');
  assert.equal(env.localStorage.getItem(cmdkMod.NAV_CAPSULE_BLUR_STORAGE_KEY), '24');
  assert.equal(env.localStorage.getItem(cmdkMod.NAV_CAPSULE_TONE_STORAGE_KEY), '-12');
  assert.equal(savedPatches.length, 1);
  assert.deepEqual(savedPatches[0].patch, { style: 'icon', blur: 24, tone: -12 });
  assert.equal(ctrl.getNavCapsuleState().style, 'icon');
  assert.equal(ctrl.getNavCapsuleState().blur, 24);
  assert.equal(ctrl.getNavCapsuleState().tone, -12);

  ctrl.dispose();
  assert.equal(env.win.listenerCount(cmdkMod.NAV_CAPSULE_APPEARANCE_EVENT), 0);

  env.win.__AGContextMeterSettings = {
    uiPreferences: {
      questionNavCapsuleStyle: 'icon',
      questionNavCapsuleBlur: 6,
      questionNavCapsuleTone: 9
    }
  };
  const ctrlBoot = cmdkMod.createCommandPaletteAndNavController({
    document: env.doc,
    window: env.win,
    storage: env.localStorage,
    observeChatDom: false
  });
  assert.deepEqual(ctrlBoot.getNavCapsuleAppearance(), { style: 'icon', blur: 6, tone: 9 });
  ctrlBoot.dispose();
});

test('W86-3: Narrow gutter keeps icon-only capsule expanded down to 52px gutter while full mode collapses', () => {
  const env = createDomEnv({ innerWidth: 1000, innerHeight: 820 });
  const convView = env.doc.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  convView._rect = { left: 100, top: 40, right: 900, bottom: 780, width: 800, height: 740 };
  const msg = env.doc.createElement('div');
  msg.setAttribute('data-testid', 'user-message');
  msg._rect = { left: 140, top: 120, right: 836, bottom: 200, width: 696, height: 80 };
  convView.appendChild(msg);
  env.doc.body.appendChild(convView);

  const ctrl = cmdkMod.createCommandPaletteAndNavController({
    document: env.doc,
    window: env.win,
    storage: env.localStorage,
    observeChatDom: false,
    navCapsuleStyle: 'full'
  });
  ctrl.start();
  const cap = env.doc.querySelector('[data-ag-nav-capsule]');
  cap.offsetWidth = 104;
  cap._rect = { left: 784, top: 350, right: 888, bottom: 470, width: 104, height: 120 };

  const fullGeo = ctrl.syncNavCapsuleGeometry();
  assert.equal(fullGeo.freeGutterPx, 64);
  assert.equal(fullGeo.collapsed, true, 'Full mode (104px) must auto-collapse at 64px gutter');

  cap.offsetWidth = 36;
  cap._rect = { left: 852, top: 350, right: 888, bottom: 470, width: 36, height: 120 };
  ctrl.setNavCapsuleAppearance({ style: 'icon' }, { persist: false });
  const iconGeo = ctrl.syncNavCapsuleGeometry();
  assert.equal(iconGeo.freeGutterPx, 64);
  assert.equal(iconGeo.collapsed, false, 'Icon capsule (36px) must remain expanded at 64px gutter');

  msg._rect = { left: 140, top: 120, right: 868, bottom: 200, width: 728, height: 80 };
  const veryTightGeo = ctrl.syncNavCapsuleGeometry();
  assert.equal(veryTightGeo.freeGutterPx, 32);
  assert.equal(
    veryTightGeo.collapsed,
    true,
    'Icon capsule must collapse when gutter drops below 44px floor'
  );

  ctrl.dispose();
});

test('W86-4: Settings UI sub-rows, visibility gating, 0ms live preview, debounced/immediate persist, dblclick reset, and search index', async () => {
  const env = createDomEnv();
  const settingsApi = loadContextSettingsUiModule(env.win, env.doc);

  const idx = settingsApi.buildPluginSettingsSearchIndex({
    lang: 'zh-CN',
    capabilities: { questionNavCapsuleAvailable: true, desktopUiTogglesAvailable: true },
    bypassCache: true
  });
  const styleEntry = idx.find((it) => it.id === 'cvSession.questionNavCapsuleStyle');
  const blurEntry = idx.find((it) => it.id === 'cvSession.questionNavCapsuleBlur');
  const toneEntry = idx.find((it) => it.id === 'cvSession.questionNavCapsuleTone');
  assert.ok(styleEntry && styleEntry.targetId === 'ag-ns-row-question-nav-capsule-style');
  assert.ok(blurEntry && blurEntry.targetId === 'ag-ns-row-question-nav-capsule-blur');
  assert.ok(toneEntry && toneEntry.targetId === 'ag-ns-row-question-nav-capsule-tone');
  assert.ok(
    styleEntry.keywords.includes('纯图标') &&
      styleEntry.keywords.includes('去文字') &&
      styleEntry.keywords.includes('icon only')
  );
  assert.ok(
    blurEntry.keywords.includes('毛玻璃') &&
      blurEntry.keywords.includes('frosted glass') &&
      blurEntry.keywords.includes('blur')
  );
  assert.ok(toneEntry.keywords.includes('深浅'));

  const rootWrap = env.doc.createElement('div');
  const rootEl = env.doc.createElement('div');
  rootEl.id = 'ag-ns-root';

  const enRow = env.doc.createElement('div');
  enRow.id = 'ag-ns-row-question-nav-capsule-enabled';
  enRow.className = 'ag-ns-row is-switch-row';
  const swEl = env.doc.createElement('button');
  swEl.id = 'ag-ns-sw-questionNavCapsuleEnabled';
  swEl.className = 'ag-ns-switch is-on';
  swEl.setAttribute('aria-checked', 'true');
  swEl.setAttribute('data-ag-ns-switch', 'questionNavCapsuleEnabled');
  enRow.appendChild(swEl);
  rootEl.appendChild(enRow);

  const styleRow = env.doc.createElement('div');
  styleRow.id = 'ag-ns-row-question-nav-capsule-style';
  const styleSeg = env.doc.createElement('div');
  styleSeg.id = 'ag-ns-seg-questionNavCapsuleStyle';
  styleSeg.className = 'ag-ns-seg';
  styleSeg.setAttribute('data-ag-ns-seg', 'questionNavCapsuleStyle');
  const btnFull = env.doc.createElement('button');
  btnFull.id = 'ag-ns-btn-qnav-style-full';
  btnFull.className = 'ag-ns-seg-btn is-active';
  btnFull.setAttribute('data-val', 'full');
  btnFull.setAttribute('data-ag-qnav-style', 'full');
  btnFull.setAttribute('aria-checked', 'true');
  const btnIcon = env.doc.createElement('button');
  btnIcon.id = 'ag-ns-btn-qnav-style-icon';
  btnIcon.className = 'ag-ns-seg-btn';
  btnIcon.setAttribute('data-val', 'icon');
  btnIcon.setAttribute('data-ag-qnav-style', 'icon');
  btnIcon.setAttribute('aria-checked', 'false');
  styleSeg.appendChild(btnFull);
  styleSeg.appendChild(btnIcon);
  styleRow.appendChild(styleSeg);
  rootEl.appendChild(styleRow);

  const blurRow = env.doc.createElement('div');
  blurRow.id = 'ag-ns-row-question-nav-capsule-blur';
  const blurInp = env.doc.createElement('input');
  blurInp.id = 'ag-ns-range-questionNavCapsuleBlur';
  blurInp.className = 'ag-cg-range';
  blurInp.value = '10';
  const blurVal = env.doc.createElement('span');
  blurVal.id = 'ag-ns-val-questionNavCapsuleBlur';
  blurRow.appendChild(blurInp);
  blurRow.appendChild(blurVal);
  rootEl.appendChild(blurRow);

  const toneRow = env.doc.createElement('div');
  toneRow.id = 'ag-ns-row-question-nav-capsule-tone';
  const toneInp = env.doc.createElement('input');
  toneInp.id = 'ag-ns-range-questionNavCapsuleTone';
  toneInp.className = 'ag-cg-range';
  toneInp.value = '0';
  const toneVal = env.doc.createElement('span');
  toneVal.id = 'ag-ns-val-questionNavCapsuleTone';
  toneRow.appendChild(toneInp);
  toneRow.appendChild(toneVal);
  rootEl.appendChild(toneRow);

  rootWrap.appendChild(rootEl);
  env.doc.body.appendChild(rootWrap);

  const liveEvents = [];
  env.win.addEventListener('ag:question-nav-capsule-appearance', (ev) =>
    liveEvents.push(ev.detail)
  );

  const actionCalls = [];
  const saveCalls = [];
  const zhT = (k) =>
    ({
      'settings.questionNavCapsule.blur.off': '关闭',
      'settings.questionNavCapsule.tone.default': '默认'
    })[k] || k;

  settingsApi.initContextSettingsUI(rootWrap, {
    t: zhT,
    onAction: (name, payload) => actionCalls.push({ name, payload }),
    saveSettings: async (payload) => {
      saveCalls.push(payload);
      return { ok: true };
    }
  });

  settingsApi.renderContextSettingsUI(rootWrap, {
    t: zhT,
    settings: {
      questionNavCapsuleEnabled: true,
      questionNavCapsuleStyle: 'full',
      questionNavCapsuleBlur: 10,
      questionNavCapsuleTone: 0
    },
    status: {}
  });
  assert.equal(styleRow.hidden, false);
  assert.equal(blurRow.hidden, false);
  assert.equal(toneRow.hidden, false);
  assert.equal(blurVal.textContent, '10px');
  assert.equal(toneVal.textContent, '默认');

  btnIcon.click();
  assert.equal(btnIcon.getAttribute('aria-checked'), 'true');
  assert.equal(btnFull.getAttribute('aria-checked'), 'false');
  assert.equal(env.localStorage.getItem('ag_question_nav_capsule_style'), 'icon');
  assert.equal(liveEvents.at(-1).style, 'icon');
  assert.equal(liveEvents.at(-1).source, 'context-settings');
  assert.equal(saveCalls.at(-1).questionNavCapsuleStyle, 'icon');
  assert.equal(saveCalls.at(-1).uiPreferences.questionNavCapsuleStyle, 'icon');
  assert.equal(actionCalls.at(-1).name, 'saveQuestionNavCapsuleAppearance');

  const savesBeforeInput = saveCalls.length;
  blurInp.value = '0';
  blurInp.dispatchEvent({ type: 'input', target: blurInp });
  assert.equal(blurVal.textContent, '关闭');
  assert.equal(liveEvents.at(-1).blur, 0);
  assert.equal(env.localStorage.getItem('ag_question_nav_capsule_blur'), '0');
  assert.equal(saveCalls.length, savesBeforeInput, 'Slider input must debounce persistence');
  await new Promise((r) => setTimeout(r, 170));
  assert.equal(saveCalls.length, savesBeforeInput + 1);
  assert.equal(saveCalls.at(-1).questionNavCapsuleBlur, 0);

  blurInp.dispatchEvent({ type: 'dblclick', target: blurInp });
  assert.equal(blurInp.value, '10');
  assert.equal(blurVal.textContent, '10px');
  assert.equal(saveCalls.at(-1).questionNavCapsuleBlur, 10);

  toneInp.value = '14';
  toneInp.dispatchEvent({ type: 'change', target: toneInp });
  assert.equal(toneVal.textContent, '+14');
  assert.equal(liveEvents.at(-1).tone, 14);
  assert.equal(saveCalls.at(-1).questionNavCapsuleTone, 14);

  toneInp.value = '-9';
  toneInp.dispatchEvent({ type: 'change', target: toneInp });
  assert.equal(toneVal.textContent, '-9');
  assert.equal(saveCalls.at(-1).questionNavCapsuleTone, -9);

  toneInp.dispatchEvent({ type: 'dblclick', target: toneInp });
  assert.equal(toneInp.value, '0');
  assert.equal(toneVal.textContent, '默认');
  assert.equal(saveCalls.at(-1).questionNavCapsuleTone, 0);

  swEl.click();
  assert.equal(
    styleRow.hidden,
    true,
    'Disabling question nav capsule must immediately hide style sub-row'
  );
  assert.equal(
    blurRow.hidden,
    true,
    'Disabling question nav capsule must immediately hide blur sub-row'
  );
  assert.equal(
    toneRow.hidden,
    true,
    'Disabling question nav capsule must immediately hide tone sub-row'
  );

  swEl.click();
  assert.equal(styleRow.hidden, false);
  assert.equal(blurRow.hidden, false);
  assert.equal(toneRow.hidden, false);

  settingsApi.renderContextSettingsUI(rootWrap, {
    t: zhT,
    settings: { desktopUiTogglesAvailable: false, questionNavCapsuleEnabled: true },
    status: {}
  });
  assert.equal(styleRow.hidden, true);
  assert.equal(blurRow.hidden, true);
  assert.equal(toneRow.hidden, true);

  settingsApi.renderContextSettingsUI(rootWrap, {
    t: zhT,
    settings: {
      desktopUiTogglesAvailable: true,
      questionNavCapsuleAvailable: false,
      questionNavCapsuleEnabled: true
    },
    status: {}
  });
  assert.equal(styleRow.hidden, true);
  assert.equal(blurRow.hidden, true);
  assert.equal(toneRow.hidden, true);
});

test('W86-5: 32-language i18n coverage, zero ordinary JS comments, and CSS token invariants', () => {
  const newKeys = [
    'settings.questionNavCapsule.style.title',
    'settings.questionNavCapsule.style.desc',
    'settings.questionNavCapsule.style.full',
    'settings.questionNavCapsule.style.icon',
    'settings.questionNavCapsule.blur.title',
    'settings.questionNavCapsule.blur.desc',
    'settings.questionNavCapsule.blur.off',
    'settings.questionNavCapsule.tone.title',
    'settings.questionNavCapsule.tone.desc',
    'settings.questionNavCapsule.tone.default'
  ];
  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  for (const key of newKeys) {
    assert.ok(i18nSrc.includes(`'${key}':`), `Missing ${key} in src/renderer/i18n.js`);
  }

  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const localeFiles = fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  assert.equal(localeFiles.length, 29);

  const nonLatinChecks = {
    ar: /[\u0600-\u06ff]/,
    bn: /[\u0980-\u09ff]/,
    hi: /[\u0900-\u097f]/,
    ja: /[\u3040-\u30ff\u4e00-\u9fff]/,
    kk: /[\u0400-\u04ff]/,
    ko: /[\uac00-\ud7af]/,
    ru: /[\u0400-\u04ff]/,
    si: /[\u0d80-\u0dff]/,
    th: /[\u0e00-\u0e7f]/,
    uk: /[\u0400-\u04ff]/
  };

  for (const lf of localeFiles) {
    const code = lf.slice(0, -5);
    const json = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    for (const key of newKeys) {
      assert.equal(typeof json[key], 'string', `${lf} missing ${key}`);
      assert.ok(json[key].trim().length > 0, `${lf} empty ${key}`);
      if (Object.hasOwn(nonLatinChecks, code)) {
        assert.match(json[key], nonLatinChecks[code], `${lf}[${key}] must use native script`);
      }
    }
  }

  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  for (const rel of [
    'src/renderer/command-palette-and-nav.js',
    'tests/meter-w86-question-nav-style-glass-tone.test.js'
  ]) {
    const code = readRepoFile(rel);
    assert.deepEqual(scanFn(code), [], `Unexpected ordinary JS comment in ${rel}`);
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b/.test(code),
      false,
      `Legacy hasOwnProperty in ${rel}`
    );
  }

  const css = cmdkMod.buildCommandPaletteAndNavCss();
  assert.ok(
    css.includes(
      '--ag-nav-base-surface: color-mix(in srgb, var(--ag-host-bg, var(--ag-host-surface, #161618)) 94%, #ffffff 6%)'
    )
  );
  assert.ok(
    css.includes(
      '--ag-nav-base-surface: color-mix(in srgb, var(--ag-host-bg, var(--ag-host-surface, #f7f8fa)) 95%, #000000 5%)'
    )
  );
  assert.ok(css.includes('backdrop-filter: blur(var(--ag-nav-blur-px, 10px)) saturate(1.1)'));
  assert.ok(
    css.includes('#ag-cmdk-nav-root .ag-nav-capsule[data-ag-nav-style="icon"]:not(.is-collapsed)')
  );
  assert.equal(css.includes('0 10px 28px rgba(0, 0, 0, 0.32)'), false);
});

test(
  'W86-6: Headless Chromium E2E verifies 1-step-lighter canvas tint, tone slider, frosted glass blur, lite-mode override, and slim icon-only vertical pill',
  { timeout: 60000 },
  async (t) => {
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    :root {
      --ag-host-bg: #161616;
      --ag-host-surface: #1b1b1d;
      --ag-panel-popover-bg: #2b2b2e;
      --ag-panel-popover-fg: #f1f1f3;
      --ag-host-fg: #ececef;
      --ag-host-border: rgba(255, 255, 255, 0.14);
      --ag-host-control-border: rgba(255, 255, 255, 0.22);
      --ag-host-accent: #60a5fa;
    }
    html, body { margin: 0; padding: 0; width: 1280px; height: 860px; background: var(--ag-host-bg); color: var(--ag-host-fg); font-family: system-ui, sans-serif; }
    main { width: 920px; height: 820px; padding: 20px; box-sizing: border-box; }
    [data-testid="user-message"] { max-width: 560px; padding: 12px 16px; margin: 16px 0; border-radius: 10px; background: rgba(255,255,255,0.05); }
    #settings-host { position: fixed; left: 20px; bottom: 20px; width: 460px; }
  </style>
  <script src="/i18n.js"></script>
  <script src="/command-palette-and-nav.js"></script>
  <script src="/context-settings-ui.js"></script>
</head>
<body>
  <main data-testid="conversation-view" data-cascade-id="86000001-8600-4600-8600-860000000001">
    <div data-testid="user-message" data-step-index="0">First question</div>
    <div data-testid="user-message" data-step-index="1">Second question</div>
  </main>
  <div id="settings-host"></div>
  <script>
    window.__W86_THEME__ = 'dark';
    const settingsHost = document.getElementById('settings-host');
    const styleEl = document.createElement('style');
    styleEl.textContent = window.AGContextSettingsUI.buildNativeSettingsPageCss();
    document.head.appendChild(styleEl);
    settingsHost.innerHTML = window.AGContextSettingsUI.buildNativeSettingsPageHtml();
    const zhT = window.__W86_I18N__.makeT('zh-CN');
    window.AGContextSettingsUI.initContextSettingsUI(settingsHost, { t: zhT });
    window.AGContextSettingsUI.renderContextSettingsUI(settingsHost, {
      t: zhT,
      settings: {
        questionNavCapsuleEnabled: true,
        questionNavCapsuleStyle: 'full',
        questionNavCapsuleBlur: 10,
        questionNavCapsuleTone: 0
      },
      status: {}
    });

    const ctrl = window.__AGCommandPaletteAndNav.createCommandPaletteAndNavController({
      document,
      window,
      getTheme: () => window.__W86_THEME__,
      getLang: () => 'zh-CN',
      showNavCapsule: true,
      isNavCapsuleEnabled: () => true,
      getCurrentSessionId: () => '86000001-8600-4600-8600-860000000001'
    });
    ctrl.mount();
    ctrl.syncNavCapsuleGeometry();
    window.__W86_CTRL__ = ctrl;
  </script>
</body>
</html>`;

    const routes = {
      '/': { contentType: 'text/html; charset=utf-8', body: html },
      '/i18n.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: buildI18nBundleScript()
      },
      '/command-palette-and-nav.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/command-palette-and-nav.js')
      },
      '/context-settings-ui.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/context-settings-ui.js')
      }
    };

    await withChromiumPage(t, routes, async (cdp) => {
      const snap = await cdp.evaluate(`(async () => {
        const sampleRgba = (cssColor) => {
          const cv = document.createElement('canvas');
          cv.width = 1;
          cv.height = 1;
          const ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = cssColor;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        };
        const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await raf2();

        const root = document.getElementById('ag-cmdk-nav-root');
        const cap = root.querySelector('.ag-nav-capsule');
        const panel = root.querySelector('.ag-cp-panel');
        const csDefault = getComputedStyle(cap);
        const defaultDark = {
          rgba: sampleRgba(csDefault.backgroundColor),
          backdrop: csDefault.backdropFilter,
          shadow: csDefault.boxShadow,
          width: Number(cap.getBoundingClientRect().width.toFixed(1)),
          panelRgba: sampleRgba(getComputedStyle(panel).backgroundColor)
        };

        const toneInp = document.getElementById('ag-ns-range-questionNavCapsuleTone');
        toneInp.value = '-15';
        toneInp.dispatchEvent(new Event('input', { bubbles: true }));
        await raf2();
        const darkToneNeg = sampleRgba(getComputedStyle(cap).backgroundColor);

        toneInp.value = '20';
        toneInp.dispatchEvent(new Event('input', { bubbles: true }));
        await raf2();
        const darkTonePos = sampleRgba(getComputedStyle(cap).backgroundColor);

        toneInp.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await raf2();
        const darkToneReset = sampleRgba(getComputedStyle(cap).backgroundColor);

        const blurInp = document.getElementById('ag-ns-range-questionNavCapsuleBlur');
        blurInp.value = '0';
        blurInp.dispatchEvent(new Event('input', { bubbles: true }));
        await raf2();
        const blurOff = {
          backdrop: getComputedStyle(cap).backdropFilter,
          rgba: sampleRgba(getComputedStyle(cap).backgroundColor),
          glassAttr: cap.getAttribute('data-ag-nav-glass')
        };

        blurInp.value = '24';
        blurInp.dispatchEvent(new Event('input', { bubbles: true }));
        await raf2();
        const blurMax = {
          backdrop: getComputedStyle(cap).backdropFilter,
          rgba: sampleRgba(getComputedStyle(cap).backgroundColor),
          glassAttr: cap.getAttribute('data-ag-nav-glass')
        };

        document.documentElement.setAttribute('data-ag-lite-mode', 'true');
        await raf2();
        const liteBackdrop = getComputedStyle(cap).backdropFilter;
        document.documentElement.removeAttribute('data-ag-lite-mode');
        blurInp.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await raf2();

        const iconBtn = document.querySelector('[data-ag-qnav-style="icon"]');
        iconBtn.click();
        await raf2();
        const prevBtn = cap.querySelector('[data-ag-nav-action="prev"]');
        const prevLabel = prevBtn.querySelector('span[data-ag-nav-label="prev"]');
        const hideBtn = cap.querySelector('[data-ag-nav-action="hide"]');
        const controlsEl = cap.querySelector('.ag-nav-capsule-controls');
        const iconSnap = {
          styleAttr: cap.getAttribute('data-ag-nav-style'),
          width: Number(cap.getBoundingClientRect().width.toFixed(1)),
          borderRadius: getComputedStyle(cap).borderRadius,
          prevBtnW: Number(prevBtn.getBoundingClientRect().width.toFixed(1)),
          prevBtnH: Number(prevBtn.getBoundingClientRect().height.toFixed(1)),
          prevLabelDisplay: getComputedStyle(prevLabel).display,
          prevTitle: prevBtn.getAttribute('title'),
          prevAria: prevBtn.getAttribute('aria-label'),
          hideDisplay: getComputedStyle(hideBtn).display,
          controlsW: Number(controlsEl.getBoundingClientRect().width.toFixed(1))
        };

        window.__W86_CTRL__.setNavCapsuleCollapsed(true, { persist: false });
        await new Promise((r) => setTimeout(r, 240));
        await raf2();
        const collapsedIconW = Number(cap.getBoundingClientRect().width.toFixed(1));
        const collapsedIconH = Number(cap.getBoundingClientRect().height.toFixed(1));
        window.__W86_CTRL__.setNavCapsuleCollapsed(false, { persist: false });

        window.__W86_THEME__ = 'light';
        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.style.setProperty('--ag-host-bg', '#f7f8fa');
        document.documentElement.style.setProperty('--ag-host-surface', '#ffffff');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await raf2();
        const lightDefaultRgba = sampleRgba(getComputedStyle(cap).backgroundColor);

        return {
          defaultDark,
          darkToneNeg,
          darkTonePos,
          darkToneReset,
          blurOff,
          blurMax,
          liteBackdrop,
          iconSnap,
          collapsedIconW,
          collapsedIconH,
          lightDefaultRgba
        };
      })()`);

      assert.ok(
        snap.defaultDark.rgba[0] > 22 && snap.defaultDark.rgba[0] < 42,
        `Default dark capsule should be 1 subtle step lighter than #161616 (22) and darker than #2b2b2e (43), got ${JSON.stringify(snap.defaultDark.rgba)}`
      );
      assert.ok(
        Math.abs(snap.defaultDark.panelRgba[0] - 43) <= 3,
        `Command palette panel must keep --ag-cp-bg (#2b2b2e), got ${JSON.stringify(snap.defaultDark.panelRgba)}`
      );
      assert.match(snap.defaultDark.backdrop, /blur\(10px\)/);
      assert.match(snap.defaultDark.backdrop, /saturate\(1\.1\)/);

      assert.ok(
        snap.darkToneNeg[0] < snap.defaultDark.rgba[0],
        `Negative tone must darken capsule: neg=${JSON.stringify(snap.darkToneNeg)} vs def=${JSON.stringify(snap.defaultDark.rgba)}`
      );
      assert.ok(
        snap.darkTonePos[0] > snap.defaultDark.rgba[0] + 15,
        `Positive tone must lighten capsule: pos=${JSON.stringify(snap.darkTonePos)} vs def=${JSON.stringify(snap.defaultDark.rgba)}`
      );
      assert.ok(
        Math.abs(snap.darkToneReset[0] - snap.defaultDark.rgba[0]) <= 1,
        'Double-clicking tone slider must restore default surface tint'
      );

      assert.equal(snap.blurOff.glassAttr, 'off');
      assert.equal(snap.blurOff.backdrop, 'none');
      assert.ok(
        snap.blurOff.rgba[3] >= 242,
        `Blur=0 alpha must be ~97% (~247), got ${snap.blurOff.rgba[3]}`
      );

      assert.equal(snap.blurMax.glassAttr, 'on');
      assert.match(snap.blurMax.backdrop, /blur\(24px\)/);
      assert.ok(
        snap.blurMax.rgba[3] < snap.defaultDark.rgba[3],
        'Higher blur must increase translucency'
      );

      assert.equal(snap.liteBackdrop, 'none', 'Lite mode must disable backdrop-filter');

      assert.equal(snap.iconSnap.styleAttr, 'icon');
      assert.ok(
        snap.iconSnap.width <= 40 && snap.iconSnap.width >= 32,
        `Icon pill width should be ~36px, got ${snap.iconSnap.width}`
      );
      assert.ok(
        snap.defaultDark.width >= 80,
        `Full capsule width should be >=80px, got ${snap.defaultDark.width}`
      );
      assert.equal(snap.iconSnap.borderRadius, '999px');
      assert.equal(snap.iconSnap.prevBtnW, 26);
      assert.equal(snap.iconSnap.prevBtnH, 26);
      assert.equal(snap.iconSnap.prevLabelDisplay, 'none');
      assert.equal(snap.iconSnap.prevTitle, '上一提问');
      assert.equal(snap.iconSnap.prevAria, '上一提问');
      assert.equal(snap.iconSnap.hideDisplay, 'none');
      assert.equal(snap.iconSnap.controlsW, 26);
      assert.equal(snap.collapsedIconW, 16, 'Collapsed icon capsule must dock to 16px edge handle');
      assert.equal(
        snap.collapsedIconH,
        40,
        'Collapsed icon capsule must dock to 40px edge handle height'
      );

      assert.ok(
        snap.lightDefaultRgba[0] >= 225 && snap.lightDefaultRgba[0] <= 242,
        `Default light capsule should be 1 subtle step distinct from #f7f8fa (247), got ${JSON.stringify(snap.lightDefaultRgba)}`
      );
    });
  }
);
