'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT_DIR = path.resolve(__dirname, '..');
const hostGuard = require('../lib/host-guard');
const lsWatchdogProbe = require('../lib/ls-watchdog-probe');
const meterMain = require('../lib/meter-main');
const collector = require('../lib/meter-collector');
const rendererWatchdog = require('../src/renderer/ls-watchdog');
const composerDraftsMod = require('../src/renderer/composer-drafts');
const uiFeedback = require('../src/renderer/ui-feedback');

function scanOrdinaryCommentsLexical(source) {
  const hits = [];
  let line = 1;
  let state = 'code';
  let quote = '';
  let tplDepth = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (ch === '\n') line += 1;
    if (state === 'string') {
      if (ch === '\\') {
        i += 1;
        if (source[i] === '\n') line += 1;
        continue;
      }
      if (ch === quote) state = 'code';
      continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        i += 1;
        if (source[i] === '\n') line += 1;
        continue;
      }
      if (ch === '`') {
        state = 'code';
        continue;
      }
      if (ch === '$' && next === '{') {
        tplDepth += 1;
        i += 1;
        state = 'code';
        continue;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      state = 'string';
      quote = ch;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      continue;
    }
    if (ch === '}' && tplDepth > 0) {
      tplDepth -= 1;
      state = 'template';
      continue;
    }
    if (ch === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const text = (end === -1 ? source.slice(i) : source.slice(i, end)).trim();
      if (!/^\/\/\s*(?:@ag-|eslint-|ts-)/.test(text)) hits.push({ line, text });
      if (end === -1) break;
      i = end - 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const text = (end === -1 ? source.slice(i) : source.slice(i, end + 2)).trim();
      if (!/^\/\*\s*(?:@ag-|eslint-)/.test(text)) hits.push({ line, text });
      if (end === -1) break;
      for (let k = i; k < end + 2; k += 1) if (source[k] === '\n') line += 1;
      i = end + 1;
    }
  }
  return hits;
}

function encodeVarint(val) {
  const out = [];
  let v = val >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function encodeLenDelimited(fieldNum, payloadBuf) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(payloadBuf.length);
  return Buffer.concat([tag, len, payloadBuf]);
}

function loadContextMenuHubWithFakeDom(extraOptions = {}) {
  const src = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'context-menu-hub.js'),
    'utf8'
  );
  const styleNodes = [];
  const bodyChildren = [];
  const docListeners = new Map();

  function makeEl(tag) {
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      value: '',
      type: '',
      disabled: false,
      hidden: false,
      tabIndex: 0,
      isConnected: true,
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        }
      },
      dataset: {},
      attributes: new Map(),
      children: [],
      listeners: new Map(),
      shadowRoot: null,
      parentNode: null,
      parentElement: null,
      classList: {
        _set: new Set(),
        add(...cls) {
          cls.forEach((c) => this._set.add(c));
          el.className = Array.from(this._set).join(' ');
        },
        remove(...cls) {
          cls.forEach((c) => this._set.delete(c));
          el.className = Array.from(this._set).join(' ');
        },
        contains(c) {
          return this._set.has(c);
        }
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'class') {
          this.className = String(v);
          this.classList._set = new Set(String(v).split(/\s+/).filter(Boolean));
        }
      },
      getAttribute(k) {
        return this.attributes.has(k) ? this.attributes.get(k) : null;
      },
      removeAttribute(k) {
        this.attributes.delete(k);
      },
      hasAttribute(k) {
        return this.attributes.has(k);
      },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        child.parentElement = this;
        child.isConnected = true;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
        child.isConnected = false;
        return child;
      },
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
        this.isConnected = false;
      },
      addEventListener(ev, fn) {
        if (!this.listeners.has(ev)) this.listeners.set(ev, []);
        this.listeners.get(ev).push(fn);
      },
      removeEventListener(ev, fn) {
        const arr = this.listeners.get(ev);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(evObj) {
        const arr = this.listeners.get(evObj.type) || [];
        for (const fn of [...arr]) fn(evObj);
        return true;
      },
      click() {
        if (this.disabled) return;
        this.dispatchEvent({
          type: 'click',
          preventDefault() {},
          stopPropagation() {},
          target: this,
          currentTarget: this
        });
      },
      focus() {
        doc.activeElement = this;
      },
      getBoundingClientRect() {
        return { left: 20, top: 40, right: 140, bottom: 72, width: 120, height: 32 };
      },
      attachShadow() {
        const sr = makeEl('#shadow-root');
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      },
      querySelector(sel) {
        const all = this.querySelectorAll(sel);
        return all[0] || null;
      },
      querySelectorAll(sel) {
        const res = [];
        const matchNode = (n) => {
          if (sel.startsWith('[data-testid="') && sel.endsWith('"]')) {
            return n.getAttribute('data-testid') === sel.slice(14, -2);
          }
          if (sel.startsWith('.')) {
            const cls = sel.slice(1);
            return String(n.className || '')
              .split(/\s+/)
              .includes(cls);
          }
          if (sel.startsWith('#')) return n.id === sel.slice(1);
          return n.tagName === sel.toUpperCase();
        };
        const walk = (node) => {
          for (const c of node.children || []) {
            if (matchNode(c)) res.push(c);
            walk(c);
          }
        };
        walk(this);
        return res;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode || cur.host || null;
        }
        return false;
      }
    };
    return el;
  }

  const head = makeEl('head');
  const body = makeEl('body');
  const origAppendBody = body.appendChild.bind(body);
  body.appendChild = (c) => {
    bodyChildren.push(c);
    return origAppendBody(c);
  };
  const doc = {
    head,
    body,
    documentElement: makeEl('html'),
    activeElement: null,
    hidden: false,
    createElement(tag) {
      const n = makeEl(tag);
      if (String(tag).toLowerCase() === 'style') styleNodes.push(n);
      return n;
    },
    getElementById(id) {
      const search = (root) => {
        if (!root) return null;
        if (root.id === id) return root;
        for (const c of root.children || []) {
          const hit = search(c);
          if (hit) return hit;
        }
        return null;
      };
      return search(body) || search(head);
    },
    querySelectorAll() {
      return [];
    },
    querySelector() {
      return null;
    },
    addEventListener(ev, fn) {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = docListeners.get(ev);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
  };
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {
        getPropertyValue() {
          return '';
        },
        backgroundColor: 'rgb(24,24,27)',
        color: 'rgb(244,244,246)'
      };
    },
    requestAnimationFrame(fn) {
      fn();
      return 1;
    },
    setTimeout,
    clearTimeout,
    ...extraOptions.win
  };
  const sandbox = {
    window: win,
    document: doc,
    globalThis: win,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    WeakMap,
    Date,
    Math,
    URL,
    HTMLElement: Object,
    Node: { ELEMENT_NODE: 1 },
    CSSStyleSheet: undefined
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'context-menu-hub.js' });
  return { mod: sandbox.AGContextMenuHub, doc, win, body, bodyChildren, styleNodes };
}

test('P0-1 & Module 4: host-guard async notifications neutralize PS quote injection, memoize AUMID, tag/dismiss, and harden Linux/macOS', async () => {
  hostGuard.resetAsyncNotificationCacheForTest();
  const calls = [];
  const fakeExecFile = (file, args, opts, cb) => {
    calls.push({ file, args: [...args], opts });
    const done = typeof opts === 'function' ? opts : cb;
    setImmediate(() => done(null, 'TOAST_SENT_OK\n', ''));
  };

  const maliciousTitle = 'Stall \' ; Remove-Item C:\\x \u2018smart\u2019 <tag>&"';
  const maliciousBody = "Line \u201a1\u201b & <script>'evil'</script>";
  const tag = hostGuard.buildToastTag('cascade:11111111-1111-4111-8111-111111111111');
  assert.ok(tag.length > 0 && tag.length <= 16);
  assert.match(tag, /^[A-Za-z0-9_-]+$/);

  const r1 = await hostGuard.sendSystemNotificationAsync(
    {
      title: maliciousTitle,
      body: maliciousBody,
      anchorKey: 'cascade:11111111-1111-4111-8111-111111111111'
    },
    { platform: 'win32', _execFile: fakeExecFile, enableMemoForTest: true }
  );
  assert.equal(r1.ok, true);
  assert.equal(r1.record.tag, tag);
  assert.equal(r1.record.group, hostGuard.WINDOWS_TOAST_WATCHDOG_GROUP);
  assert.equal(calls.length, 2);

  const psToastCall = calls[1];
  assert.equal(psToastCall.opts.windowsHide, true);
  const encIdx = psToastCall.args.indexOf('-EncodedCommand');
  assert.ok(encIdx >= 0);
  const psScript = Buffer.from(psToastCall.args[encIdx + 1], 'base64').toString('utf16le');
  assert.equal(psScript.includes('Remove-Item'), false);
  assert.equal(psScript.includes('\u2018'), false);
  assert.equal(psScript.includes('\u2019'), false);
  assert.ok(psScript.includes('FromBase64String'));
  assert.ok(psScript.includes(`$toast.Group = '${hostGuard.WINDOWS_TOAST_WATCHDOG_GROUP}'`));
  assert.ok(psScript.includes(`$toast.Tag = '${tag}'`));
  const b64Match = psScript.match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
  assert.ok(b64Match);
  const decodedXml = Buffer.from(b64Match[1], 'base64').toString('utf8');
  assert.ok(decodedXml.includes('&lt;tag&gt;&amp;&quot;'));
  assert.ok(decodedXml.includes('&lt;script&gt;'));

  const r2 = await hostGuard.sendSystemNotificationAsync(
    { title: 'Second alert', body: 'Clean body', tag },
    { platform: 'win32', _execFile: fakeExecFile, enableMemoForTest: true }
  );
  assert.equal(r2.ok, true);
  assert.equal(calls.length, 3);

  const dRes = await hostGuard.dismissSystemNotificationAsync(
    'cascade:11111111-1111-4111-8111-111111111111',
    { platform: 'win32', _execFile: fakeExecFile }
  );
  assert.equal(dRes.ok, true);
  const dEncIdx = calls[3].args.indexOf('-EncodedCommand');
  assert.ok(dEncIdx >= 0);
  const psDismissScript = Buffer.from(calls[3].args[dEncIdx + 1], 'base64').toString('utf16le');
  assert.ok(psDismissScript.includes('ToastNotificationManager]::History.Remove'));
  assert.ok(psDismissScript.includes(tag));
  assert.ok(psDismissScript.includes(hostGuard.WINDOWS_TOAST_WATCHDOG_GROUP));

  const linuxCalls = [];
  await hostGuard.sendSystemNotificationAsync(
    { title: '--icon=evil', body: 'body text' },
    {
      platform: 'linux',
      _execFile: (file, args, opts, cb) => {
        linuxCalls.push({ file, args });
        cb(null, '', '');
      }
    }
  );
  assert.equal(linuxCalls[0].file, 'notify-send');
  assert.equal(linuxCalls[0].args.includes('--'), true);
  const ddIdx = linuxCalls[0].args.indexOf('--');
  assert.equal(linuxCalls[0].args[ddIdx + 1], '--icon=evil');

  const macCalls = [];
  await hostGuard.sendSystemNotificationAsync(
    { title: 'Alert "quote"', body: 'Safe body' },
    {
      platform: 'darwin',
      _execFile: (file, args, opts, cb) => {
        macCalls.push({ file, args });
        cb(null, '', '');
      }
    }
  );
  assert.equal(macCalls[0].file, 'osascript');
  assert.ok(macCalls[0].args.includes('on run argv'));
  assert.equal(macCalls[0].args[macCalls[0].args.length - 2], 'Alert "quote"');
  assert.equal(macCalls[0].args[macCalls[0].args.length - 1], 'Safe body');

  let syncPsScript = '';
  const syncRes = hostGuard.sendSystemNotification(
    { title: "Sync \u2018test\u2019 'quoted'", body: 'Body \u201aok\u201b' },
    {
      platform: 'win32',
      _execFileSync: (cmd, args) => {
        const ei = Array.isArray(args) ? args.indexOf('-EncodedCommand') : -1;
        if (ei >= 0) syncPsScript = Buffer.from(args[ei + 1], 'base64').toString('utf16le');
        return 'TOAST_SENT_OK\n';
      }
    }
  );
  assert.equal(syncRes.ok, true);
  assert.equal(/[\u2018\u2019\u201a\u201b]/.test(syncPsScript), false);
  assert.ok(syncPsScript.includes('&#8216;'));
  assert.ok(syncPsScript.includes('&apos;quoted&apos;'));
});

test('Module 4: Electron desktop notifications enforce zero-PII copy, background_only/always/off, cooldown, click-jump, and auto-close', () => {
  meterMain.resetLsWatchdogStateForTest();
  const secretPrompt = 'SECRET_USER_PROMPT_TOKEN_998877';
  const cid = '11111111-1111-4111-8111-111111111111';
  const parentCid = '22222222-2222-4222-8222-222222222222';
  for (const lang of ['zh-CN', 'zh-TW', 'en']) {
    for (const kind of [
      'subagent_startup_stalled',
      'fleet_sessions_stalled',
      'ls_rpc_unresponsive',
      'silent_turn_stalled',
      'background_session_stalled'
    ]) {
      const copy = meterMain.formatWatchdogDesktopNotificationCopy(
        {
          kind,
          stalledPhase: kind === 'subagent_startup_stalled' ? 'child_zero_step' : undefined,
          cascadeId: cid,
          parentCascadeId: parentCid,
          stalledCount: 2,
          excerpt: secretPrompt,
          reason: secretPrompt
        },
        lang
      );
      assert.ok(copy.title.length > 0 && copy.body.length > 0);
      assert.equal(copy.title.includes(secretPrompt), false);
      assert.equal(copy.body.includes(secretPrompt), false);
      assert.equal(copy.title.includes(cid), false);
      assert.equal(copy.body.includes(cid), false);
    }
  }

  const createdNotifs = [];
  class FakeNotification {
    constructor(opts) {
      this.opts = opts;
      this.handlers = new Map();
      this.shown = false;
      this.closed = false;
      createdNotifs.push(this);
    }
    static isSupported() {
      return true;
    }
    on(ev, fn) {
      this.handlers.set(ev, fn);
    }
    show() {
      this.shown = true;
    }
    close() {
      this.closed = true;
      const fn = this.handlers.get('close');
      if (fn) fn();
    }
    triggerClick() {
      const fn = this.handlers.get('click');
      if (fn) fn();
    }
  }

  const sentEvents = [];
  let winFocused = true;
  let winMinimized = false;
  let restoredCalls = 0;
  let focusCalls = 0;
  const fakeWin = {
    isDestroyed: () => false,
    isFocused: () => winFocused,
    isMinimized: () => winMinimized,
    restore: () => {
      restoredCalls += 1;
      winMinimized = false;
    },
    show: () => {},
    focus: () => {
      focusCalls += 1;
      winFocused = true;
    }
  };
  const fakeWc = {
    id: 501,
    isDestroyed: () => false,
    send: (ch, data) => sentEvents.push({ ch, data })
  };

  const alertPayload = {
    id: 'ls-alert-test-1',
    kind: 'subagent_startup_stalled',
    anchorKey: `subagent:${cid}`,
    cascadeId: cid,
    parentCascadeId: parentCid,
    jumpCascadeId: parentCid,
    excerpt: secretPrompt,
    cleared: false
  };

  const resOff = meterMain.showBackgroundDesktopNotification(alertPayload, fakeWc, {
    lsWatchdogDesktopNotifyMode: 'off',
    NotificationCtor: FakeNotification,
    targetWin: fakeWin,
    now: 100000
  });
  assert.equal(resOff.shown, false);
  assert.equal(resOff.reason, 'mode_off');

  const resFg = meterMain.showBackgroundDesktopNotification(alertPayload, fakeWc, {
    lsWatchdogDesktopNotifyMode: 'background_only',
    NotificationCtor: FakeNotification,
    targetWin: fakeWin,
    now: 100000
  });
  assert.equal(resFg.shown, false);
  assert.equal(resFg.reason, 'target_window_focused');

  winFocused = false;
  winMinimized = true;
  const resBg = meterMain.showBackgroundDesktopNotification(alertPayload, fakeWc, {
    lsWatchdogDesktopNotifyMode: 'background_only',
    NotificationCtor: FakeNotification,
    targetWin: fakeWin,
    lang: 'en',
    now: 100000
  });
  assert.equal(resBg.shown, true);
  assert.equal(resBg.channel, 'electron');
  assert.equal(createdNotifs.length, 1);
  assert.equal(createdNotifs[0].shown, true);
  assert.equal(createdNotifs[0].opts.body.includes(secretPrompt), false);

  const resCooldown = meterMain.showBackgroundDesktopNotification(alertPayload, fakeWc, {
    lsWatchdogDesktopNotifyMode: 'background_only',
    NotificationCtor: FakeNotification,
    targetWin: fakeWin,
    now: 130000
  });
  assert.equal(resCooldown.shown, false);
  assert.equal(resCooldown.reason, 'cooldown');

  createdNotifs[0].triggerClick();
  assert.equal(restoredCalls, 1);
  assert.equal(focusCalls, 1);
  const jumpEvt = sentEvents.find((e) => e.data?.phase === 'ls_alert_focus_jump');
  assert.ok(jumpEvt);
  assert.equal(jumpEvt.data.jumpCascadeId, parentCid);
  assert.equal(jumpEvt.data.anchorKey, `subagent:${cid}`);

  meterMain.closeOsNotificationByAnchor(`subagent:${cid}`);
  assert.equal(createdNotifs[0].closed, true);

  winFocused = true;
  winMinimized = false;
  const resAlways = meterMain.showBackgroundDesktopNotification(alertPayload, fakeWc, {
    lsWatchdogDesktopNotifyMode: 'always',
    NotificationCtor: FakeNotification,
    targetWin: fakeWin,
    now: 300000
  });
  assert.equal(resAlways.shown, true);
  assert.equal(createdNotifs.length, 2);

  meterMain.closeAllOsNotifications();
  assert.equal(createdNotifs[1].closed, true);
  meterMain.resetLsWatchdogStateForTest();
});

test('P0-5 & Module 1: /compact + prompt binary protobuf traversal, step classification, and two-phase compacting state machine', async () => {
  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'renderer', 'main.js'), 'utf8');
  const budgetEngine = require('../src/renderer/context-budget-engine');
  assert.ok(budgetEngine && typeof budgetEngine.parseProtoFields === 'function');

  const startIdx = mainSrc.indexOf('function isCompactCommandName(');
  const detectIdx = mainSrc.indexOf('function detectProtoCompactInfo(', startIdx);
  assert.ok(startIdx > 0 && detectIdx > startIdx);
  const snippetEndIdx = mainSrc.indexOf('\n  function ', detectIdx + 20);
  const snippet = mainSrc.slice(startIdx, snippetEndIdx);
  const helpers = vm.runInNewContext(
    `(function(){ const state = { route: null }; ${snippet}\n return { detectProtoCompactInfo, hasProtoCompactPayload, extractSlashCompactFromObject }; })()`,
    {
      budgetEngine,
      Uint8Array,
      ArrayBuffer,
      TextDecoder,
      Number,
      String,
      Boolean,
      Set,
      Array,
      Object
    }
  );

  const decoder = new TextDecoder();
  const itemMsgField2 = encodeLenDelimited(
    1,
    Buffer.from('/compact keep architecture decisions', 'utf8')
  );
  const reqBufField2 = encodeLenDelimited(2, itemMsgField2);
  const info2 = helpers.detectProtoCompactInfo(reqBufField2, decoder);
  assert.ok(info2);
  assert.equal(info2.isCompact, true);
  assert.equal(info2.hasAppendedPrompt, true);
  assert.equal(helpers.hasProtoCompactPayload(reqBufField2, decoder), true);

  const realSlashScopeItem = encodeLenDelimited(
    2,
    encodeLenDelimited(
      2,
      encodeLenDelimited(
        27,
        encodeLenDelimited(1, encodeLenDelimited(1, Buffer.from('compact', 'utf8')))
      )
    )
  );
  const realMetadataField3 = encodeLenDelimited(
    3,
    Buffer.concat([
      encodeLenDelimited(1, Buffer.from('antigravity', 'utf8')),
      encodeLenDelimited(6, Buffer.from('1.2.32', 'utf8'))
    ])
  );
  const realBareCompactReq = Buffer.concat([
    encodeLenDelimited(1, Buffer.from('33333333-3333-4333-8333-333333333333', 'utf8')),
    realSlashScopeItem,
    realMetadataField3
  ]);
  const infoBareReal = helpers.detectProtoCompactInfo(realBareCompactReq, decoder);
  assert.ok(infoBareReal);
  assert.equal(infoBareReal.isCompact, true);
  assert.equal(infoBareReal.hasAppendedPrompt, false);

  const realPromptItem = encodeLenDelimited(
    2,
    encodeLenDelimited(1, Buffer.from('preserve all architectural decisions', 'utf8'))
  );
  const realCompactWithPromptReq = Buffer.concat([
    encodeLenDelimited(1, Buffer.from('33333333-3333-4333-8333-333333333333', 'utf8')),
    realSlashScopeItem,
    realPromptItem,
    realMetadataField3
  ]);
  const infoPromptReal = helpers.detectProtoCompactInfo(realCompactWithPromptReq, decoder);
  assert.ok(infoPromptReal);
  assert.equal(infoPromptReal.isCompact, true);
  assert.equal(infoPromptReal.hasAppendedPrompt, true);

  const proxyMsgField4 = encodeLenDelimited(6, Buffer.from('/compact', 'utf8'));
  const reqBufField4 = encodeLenDelimited(4, proxyMsgField4);
  const info4 = helpers.detectProtoCompactInfo(reqBufField4, decoder);
  assert.ok(info4);
  assert.equal(info4.isCompact, true);
  assert.equal(info4.hasAppendedPrompt, false);

  const normalBuf = encodeLenDelimited(
    2,
    encodeLenDelimited(1, Buffer.from('Explain compact binary format', 'utf8'))
  );
  assert.equal(helpers.hasProtoCompactPayload(normalBuf, decoder), false);

  const jsonQuery = helpers.extractSlashCompactFromObject({ query: '/compact keep test summary' });
  assert.equal(jsonQuery.isCompact, true);
  assert.equal(jsonQuery.hasAppendedPrompt, true);
  const jsonBare = helpers.extractSlashCompactFromObject({ items: [{ text: '/compact' }] });
  assert.equal(jsonBare.isCompact, true);
  assert.equal(jsonBare.hasAppendedPrompt, false);

  const chkRun = lsWatchdogProbe.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_CHECKPOINT',
    status: 'CORTEX_STEP_STATUS_RUNNING'
  });
  assert.equal(chkRun.isRunningCheckpoint, true);
  assert.equal(chkRun.isCompletedCheckpoint, false);

  const chkDone = lsWatchdogProbe.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_CHECKPOINT',
    status: 'CORTEX_STEP_STATUS_DONE'
  });
  assert.equal(chkDone.isCompletedCheckpoint, true);

  const usrCompact = lsWatchdogProbe.classifyCascadeStepForWatchdog({
    type: 'CORTEX_STEP_TYPE_USER_INPUT',
    status: 'CORTEX_STEP_STATUS_DONE',
    userInput: { items: [{ text: '/compact summarize open TODOs' }] }
  });
  assert.equal(usrCompact.isCompactUserInput, true);
  assert.equal(usrCompact.compactHasAppendedPrompt, true);

  let now = 1_000_000;
  const probes = [];
  const alerts = [];
  const cid = '33333333-3333-4333-8333-333333333333';
  const ctrl = rendererWatchdog.createLsWatchdogController({
    now: () => now,
    monoNow: () => now,
    onAlert: (a) => alerts.push(a),
    checkLsHealth: async (p) => {
      probes.push(p);
      if (probes.length === 1) {
        return {
          ok: true,
          state: 'compacting',
          compacting: true,
          checkpointPhase: 'active_checkpoint',
          rpcResponsive: true
        };
      }
      if (probes.length === 2) {
        return { ok: true, state: 'ls_rpc_unresponsive', unresponsive: true };
      }
      return {
        ok: true,
        state: 'healthy',
        checkpointCompleted: true,
        checkpointCompletedAtMs: now,
        numTotalSteps: 12,
        observedStepSignature: '12:CHECKPOINT:DONE'
      };
    }
  });

  ctrl.noteCompactingBegin(cid, { hasAppendedPrompt: true, nowMs: now });
  const suppressed = ctrl.noteSendBegin({ cascadeId: cid, nowMs: now + 50 });
  assert.equal(suppressed, null);

  for (let i = 0; i < 4; i += 1) {
    now += 5000;
    const rStep = ctrl.tick({
      activeRouteId: cid,
      isExpectedRunning: true,
      stepCount: 10,
      stepSignature: '10:USER_INPUT:DONE'
    });
    assert.equal(rStep.action, 'idle');
  }
  assert.equal(probes.length, 0);

  for (let i = 0; i < 3; i += 1) {
    now += 5000;
    ctrl.tick({
      activeRouteId: cid,
      isExpectedRunning: true,
      stepCount: 10,
      stepSignature: '10:USER_INPUT:DONE'
    });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(probes.length, 1);
  assert.equal(alerts.length, 0);
  assert.equal(ctrl.getSnapshotForTest().compactingEntries[0].sawCheckpoint, true);

  for (let i = 0; i < 7; i += 1) {
    now += 5000;
    ctrl.tick({
      activeRouteId: cid,
      isExpectedRunning: true,
      stepCount: 11,
      stepSignature: '11:CHECKPOINT:RUNNING'
    });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(
    alerts.some((a) => a.kind === 'ls_rpc_unresponsive'),
    true
  );

  for (let i = 0; i < 7; i += 1) {
    now += 5000;
    ctrl.tick({
      activeRouteId: cid,
      isExpectedRunning: true,
      stepCount: 12,
      stepSignature: '12:CHECKPOINT:DONE'
    });
    await ctrl.flushActiveProbeForTest();
  }
  const snapAfterDone = ctrl.getSnapshotForTest();
  assert.equal(snapAfterDone.compactingCount, 0);
  assert.equal(snapAfterDone.cascadeTrackCount, 1);
  assert.equal(snapAfterDone.cascadeTracks[0].waitingModelTtft, true);
  assert.equal(
    snapAfterDone.cascadeTracks[0].requiredThresholdMs,
    rendererWatchdog.LS_WATCHDOG_DEFAULTS.modelWaitStallThresholdMs
  );

  let captureCalls = 0;
  const probeRunner = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method) => {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      if (method === 'GetCascadeTrajectory')
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 2 };
      if (method === 'GetCascadeTrajectorySteps') {
        return {
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_USER_INPUT',
              status: 'CORTEX_STEP_STATUS_DONE',
              userInput: { items: [{ text: '/compact keep detail' }] }
            },
            { type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_DONE' }
          ]
        };
      }
      return {};
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    captureSnapshotAsync: async () => {
      captureCalls += 1;
      return {};
    }
  });
  const followRes = await probeRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    {
      cascadeId: cid,
      stalledMs: 10000,
      hasAppendedPrompt: true,
      expectedRunning: true
    },
    { bypassProbeCache: true }
  );
  assert.equal(followRes.state, 'healthy');
  assert.equal(followRes.waitingBackgroundTask, undefined);
  assert.equal(followRes.checkpointCompleted, true);
  assert.equal(captureCalls, 0);

  let idleNow = 3_000_000;
  const idleCtrl = rendererWatchdog.createLsWatchdogController({
    now: () => idleNow,
    monoNow: () => idleNow,
    checkLsHealth: async () => ({ ok: true, state: 'not_running', rpcResponsive: true })
  });
  idleCtrl.noteCompactingBegin(cid, { hasAppendedPrompt: false, nowMs: idleNow });
  idleNow += 31000;
  idleCtrl.tick({ activeRouteId: cid, isExpectedRunning: false });
  await idleCtrl.flushActiveProbeForTest();
  assert.equal(idleCtrl.getSnapshotForTest().compactingCount, 0);

  const cpNowMs = 1_750_000_500_000;
  const cpStalledRunner = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method) => {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      if (method === 'GetCascadeTrajectory')
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 3 };
      if (method === 'GetCascadeTrajectorySteps') {
        return {
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_CHECKPOINT',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              metadata: { startedAt: new Date(cpNowMs - 260000).toISOString() }
            }
          ]
        };
      }
      return {};
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    emitVerifiedLsHealthAlert: () => ({ id: 'cp-stall-1', anchorKey: `cascade:${cid}` }),
    captureSnapshotAsync: async () => ({})
  });
  const cpStalledRes = await cpStalledRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { cascadeId: cid, stalledMs: 30000, expectedRunning: true },
    { now: cpNowMs, bypassProbeCache: true }
  );
  assert.equal(cpStalledRes.state, 'silent_turn_stalled');
  assert.ok(cpStalledRes.stalledMs >= 260000);

  const cpFailedRunner = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method) => {
      if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
      if (method === 'GetCascadeTrajectory')
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 3 };
      if (method === 'GetCascadeTrajectorySteps') {
        return {
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_CHECKPOINT',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              checkpoint: { modelSummarizationFailed: true }
            }
          ]
        };
      }
      return {};
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    emitVerifiedLsHealthAlert: () => ({ id: 'cp-fail-1', anchorKey: `cascade:${cid}` }),
    captureSnapshotAsync: async () => ({})
  });
  const cpFailedRes = await cpFailedRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { cascadeId: cid, stalledMs: 12000, expectedRunning: true },
    { now: cpNowMs, bypassProbeCache: true }
  );
  assert.equal(cpFailedRes.state, 'silent_turn_stalled');
});

test('P0-2 & Module 2: /boost L2 subagent Starting detection (Phase A child_zero_step & Phase B pre_spawn) with 0 extra list RPC and 0 PowerShell', async () => {
  const parentId = 'aaaa1111-1111-4111-8111-111111111111';
  const stuckChildId = 'bbbb2222-2222-4222-8222-222222222222';
  const healthySiblingId = 'cccc3333-3333-4333-8333-333333333333';
  const orphanChildId = 'dddd4444-4444-4444-8444-444444444444';
  const nowMs = 1_750_000_000_000;

  let captureCalls = 0;
  let listRpcCalls = 0;
  const emitted = [];

  const runnerA = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') {
        listRpcCalls += 1;
        return {
          trajectorySummaries: {
            [parentId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 8,
              lastModifiedTime: new Date(nowMs - 52000).toISOString(),
              createdTime: new Date(nowMs - 120000).toISOString()
            },
            [stuckChildId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 0,
              parentCascadeId: parentId,
              createdTime: new Date(nowMs - 48000).toISOString(),
              lastModifiedTime: new Date(nowMs - 48000).toISOString()
            },
            [healthySiblingId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 5,
              parentCascadeId: parentId,
              createdTime: new Date(nowMs - 48000).toISOString(),
              lastModifiedTime: new Date(nowMs - 3000).toISOString()
            },
            [orphanChildId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 0,
              parentCascadeId: parentId,
              createdTime: new Date(nowMs - 35 * 60 * 1000).toISOString(),
              lastModifiedTime: new Date(nowMs - 35 * 60 * 1000).toISOString()
            }
          }
        };
      }
      if (method === 'GetCascadeTrajectory') {
        if (body.cascadeId === stuckChildId)
          return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 0 };
        if (body.cascadeId === parentId)
          return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 8 };
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 5 };
      }
      if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === parentId) {
        return {
          steps: [
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              generic: { toolName: 'invoke_subagent' }
            }
          ]
        };
      }
      return { steps: [] };
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    emitVerifiedLsHealthAlert: (wc, spec) => {
      emitted.push(spec);
      return spec;
    },
    captureSnapshotAsync: async () => {
      captureCalls += 1;
      return {};
    }
  });

  const resPhaseA = await runnerA.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { probeMode: 'fleet_stalled', activeCascadeId: parentId },
    { now: nowMs, bypassProbeCache: true }
  );
  assert.equal(listRpcCalls, 1);
  assert.equal(captureCalls, 0);
  assert.equal(resPhaseA.state, 'subagent_startup_stalled');
  assert.equal(resPhaseA.stuckPhase, 'child_zero_step');
  assert.equal(resPhaseA.abortableChildCascadeId, stuckChildId);
  assert.equal(resPhaseA.parentCascadeId, parentId);
  assert.equal(resPhaseA.jumpCascadeId, parentId);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].kind, 'subagent_startup_stalled');

  const runnerCold = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            [parentId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 4,
              lastModifiedTime: new Date(nowMs - 50000).toISOString()
            },
            [stuckChildId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 0,
              parentCascadeId: parentId,
              createdTime: new Date(nowMs - 48000).toISOString(),
              lastModifiedTime: new Date(nowMs - 48000).toISOString()
            }
          }
        };
      }
      if (method === 'GetCascadeTrajectory') {
        return {
          status: 'CASCADE_RUN_STATUS_RUNNING',
          numTotalSteps: body.cascadeId === stuckChildId ? 0 : 4
        };
      }
      if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === parentId) {
        return {
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              generic: { toolName: 'invoke_subagent' }
            }
          ]
        };
      }
      return { steps: [] };
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    emitVerifiedLsHealthAlert: () => {},
    captureSnapshotAsync: async () => {
      captureCalls += 1;
      return {};
    }
  });
  const resColdEarly = await runnerCold.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { probeMode: 'fleet_stalled', activeCascadeId: parentId },
    { now: nowMs, bypassProbeCache: true }
  );
  assert.notEqual(resColdEarly.state, 'subagent_startup_stalled');
  assert.equal(captureCalls, 0);

  const runnerPreSpawn = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            [parentId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 6,
              lastModifiedTime: new Date(nowMs - 65000).toISOString()
            }
          }
        };
      }
      if (method === 'GetCascadeTrajectory')
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 6 };
      if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === parentId) {
        return {
          steps: [
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              generic: { toolName: 'invoke_subagent' }
            }
          ]
        };
      }
      return { steps: [] };
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    captureSnapshotAsync: async () => {
      captureCalls += 1;
      return {};
    }
  });
  const resPreSpawn = await runnerPreSpawn.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { probeMode: 'fleet_stalled', activeCascadeId: parentId },
    { now: nowMs, bypassProbeCache: true }
  );
  assert.equal(resPreSpawn.state, 'subagent_startup_stalled');
  assert.equal(resPreSpawn.stuckPhase, 'pre_spawn');
  assert.equal(resPreSpawn.parentCascadeId, parentId);
  assert.equal(resPreSpawn.invokeStepIndex, 5);
  assert.equal(captureCalls, 0);

  const l1CoordId = 'eeee5555-5555-4555-8555-555555555555';
  const runnerL2PreSpawn = lsWatchdogProbe.createWatchdogProbeRunner({
    normalizeLoopbackOrigin: (o) => o,
    createLsOriginRpcCaller: () => async (method, body) => {
      if (method === 'GetAllCascadeTrajectories') {
        return {
          trajectorySummaries: {
            [parentId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 4,
              createdTime: new Date(nowMs - 180000).toISOString(),
              lastModifiedTime: new Date(nowMs - 120000).toISOString()
            },
            [l1CoordId]: {
              status: 'CASCADE_RUN_STATUS_RUNNING',
              stepCount: 5,
              parentCascadeId: parentId,
              rootCascadeId: parentId,
              createdTime: new Date(nowMs - 110000).toISOString(),
              lastModifiedTime: new Date(nowMs - 70000).toISOString()
            }
          }
        };
      }
      if (method === 'GetCascadeTrajectory') {
        if (body.cascadeId === parentId)
          return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 4 };
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 5 };
      }
      if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === parentId) {
        return {
          steps: [
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              metadata: { startedAt: new Date(nowMs - 115000).toISOString() },
              generic: { toolName: 'invoke_subagent' }
            }
          ]
        };
      }
      if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === l1CoordId) {
        return {
          steps: [
            { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
            {
              type: 'CORTEX_STEP_TYPE_GENERIC',
              status: 'CORTEX_STEP_STATUS_RUNNING',
              metadata: { startedAt: new Date(nowMs - 68000).toISOString() },
              generic: { toolName: 'invoke_subagent' }
            }
          ]
        };
      }
      return { steps: [] };
    },
    isProbeAuthOrEndpointMismatchError: () => false,
    sanitizeDiagnosticString: (s) => String(s || ''),
    captureSnapshotAsync: async () => {
      captureCalls += 1;
      return {};
    }
  });
  const resL2PreSpawn = await runnerL2PreSpawn.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { cascadeId: parentId, stalledMs: 50000, expectedRunning: true },
    { now: nowMs, bypassProbeCache: true }
  );
  assert.equal(resL2PreSpawn.state, 'subagent_startup_stalled');
  assert.equal(resL2PreSpawn.stuckPhase, 'pre_spawn');
  assert.equal(resL2PreSpawn.parentCascadeId, l1CoordId);
  assert.equal(resL2PreSpawn.rootCascadeId, parentId);
  assert.equal(resL2PreSpawn.jumpCascadeId, parentId);
  assert.equal(resL2PreSpawn.invokeStepIndex, 4);
  assert.equal(captureCalls, 0);
});

test('P0-2 & Module 2: abortStalledSubagent enforces zero-trust 403 on root, exact CancelCascadeInvocation wire without metadata, 3-tier circuit breaker, and safe 15s reverify escalation', async () => {
  meterMain.resetLsWatchdogStateForTest();
  const rootId = '1111aaaa-1111-4111-8111-111111111111';
  const child1 = '2222bbbb-2222-4222-8222-222222222222';
  const child2 = '3333cccc-3333-4333-8333-333333333333';
  const child3 = '4444dddd-4444-4444-8444-444444444444';
  const activeChild = '5555eeee-5555-4555-8555-555555555555';
  let nowMs = 1_750_000_000_000;
  const rpcLog = [];
  let parentStepCount = 10;

  const mockCallRpc = async (method, body) => {
    rpcLog.push({ method, body });
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [rootId]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: parentStepCount,
            lastModifiedTime: new Date(nowMs - 60000).toISOString()
          },
          [child1]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: 0,
            parentCascadeId: rootId,
            createdTime: new Date(nowMs - 60000).toISOString(),
            lastModifiedTime: new Date(nowMs - 60000).toISOString()
          },
          [child2]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: 0,
            parentCascadeId: rootId,
            createdTime: new Date(nowMs - 60000).toISOString(),
            lastModifiedTime: new Date(nowMs - 60000).toISOString()
          },
          [child3]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: 0,
            parentCascadeId: rootId,
            createdTime: new Date(nowMs - 60000).toISOString(),
            lastModifiedTime: new Date(nowMs - 60000).toISOString()
          },
          [activeChild]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: 4,
            parentCascadeId: rootId,
            createdTime: new Date(nowMs - 60000).toISOString(),
            lastModifiedTime: new Date(nowMs - 2000).toISOString()
          }
        }
      };
    }
    if (method === 'GetCascadeTrajectory') {
      if (body.cascadeId === rootId)
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: parentStepCount };
      if (body.cascadeId === activeChild)
        return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 4 };
      return { status: 'CASCADE_RUN_STATUS_RUNNING', numTotalSteps: 0 };
    }
    if (method === 'GetCascadeTrajectorySteps' && body.cascadeId === rootId) {
      return {
        steps: [
          {
            type: 'CORTEX_STEP_TYPE_GENERIC',
            status: 'CORTEX_STEP_STATUS_RUNNING',
            generic: { toolName: 'invoke_subagent' }
          }
        ]
      };
    }
    if (method === 'CancelCascadeSteps') {
      throw new Error('HTTP 404: unimplemented method CancelCascadeSteps');
    }
    return { ok: true };
  };

  const rootRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: rootId },
    { _callRpc: mockCallRpc, now: nowMs }
  );
  assert.equal(rootRes.ok, false);
  assert.equal(rootRes.statusCode, 403);
  assert.equal(rootRes.code, 'NOT_A_SUBAGENT');
  assert.equal(
    rpcLog.some((r) => r.method === 'CancelCascadeInvocation'),
    false
  );

  const activeRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: activeChild },
    { _callRpc: mockCallRpc, now: nowMs }
  );
  assert.equal(activeRes.ok, false);
  assert.equal(activeRes.statusCode, 409);
  assert.equal(activeRes.code, 'SUBAGENT_ACTIVE');

  const activeProcRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child1 },
    { _callRpc: mockCallRpc, now: nowMs, _hasActiveChildProcess: () => true }
  );
  assert.equal(activeProcRes.ok, false);
  assert.equal(activeProcRes.statusCode, 409);
  assert.equal(activeProcRes.code, 'SUBAGENT_HAS_ACTIVE_PROCESS');

  const justCreatedRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child1 },
    { _callRpc: mockCallRpc, now: nowMs - 55000 }
  );
  assert.equal(justCreatedRes.ok, false);
  assert.equal(justCreatedRes.statusCode, 409);
  assert.equal(justCreatedRes.code, 'SUBAGENT_ACTIVE');

  const disabledAutoRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child1, auto: true },
    { _callRpc: mockCallRpc, now: nowMs, lsWatchdogAutoAbortStartingSubagent: false }
  );
  assert.equal(disabledAutoRes.ok, false);
  assert.equal(disabledAutoRes.statusCode, 403);
  assert.equal(disabledAutoRes.code, 'AUTO_ABORT_DISABLED');

  const autoOpts = { _callRpc: mockCallRpc, now: nowMs, lsWatchdogAutoAbortStartingSubagent: true };
  const okRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child1, auto: true },
    autoOpts
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.mode, 'cancel_cascade_invocation');
  const cancelCall = rpcLog.find((r) => r.method === 'CancelCascadeInvocation');
  assert.ok(cancelCall);
  assert.deepEqual(cancelCall.body, {
    cascadeId: child1,
    killBackgroundTasks: true,
    notifyParent: true
  });
  assert.equal('metadata' in cancelCall.body, false);

  const cbChild = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child1, auto: true },
    { _callRpc: mockCallRpc, now: nowMs + 70000, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(cbChild.ok, false);
  assert.equal(cbChild.code, 'AUTO_ABORT_CHILD_EXHAUSTED');

  const cbParentStep = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child2, auto: true },
    { _callRpc: mockCallRpc, now: nowMs + 70000, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(cbParentStep.ok, false);
  assert.equal(cbParentStep.code, 'AUTO_ABORT_PARENT_STEP_EXHAUSTED');

  parentStepCount = 11;
  const cbRootGap = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child2, auto: true },
    { _callRpc: mockCallRpc, now: nowMs + 20000, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(cbRootGap.ok, false);
  assert.equal(cbRootGap.code, 'AUTO_ABORT_ROOT_COOLDOWN');

  const okRes2 = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child2, auto: true },
    { _callRpc: mockCallRpc, now: nowMs + 70000, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(okRes2.ok, true);

  parentStepCount = 12;
  const cbRootCap = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { childCascadeId: child3, auto: true },
    { _callRpc: mockCallRpc, now: nowMs + 150000, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(cbRootCap.ok, false);
  assert.equal(cbRootCap.code, 'AUTO_ABORT_ROOT_WINDOW_LIMIT');

  const preSpawnMismatch = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { stuckPhase: 'pre_spawn', parentCascadeId: rootId, invokeStepIndex: 0 },
    { _callRpc: mockCallRpc, now: nowMs }
  );
  assert.equal(preSpawnMismatch.ok, false);
  assert.equal(preSpawnMismatch.statusCode, 409);
  assert.equal(preSpawnMismatch.code, 'STEP_INDEX_MISMATCH');

  const preSpawnAuto = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { stuckPhase: 'pre_spawn', parentCascadeId: rootId, invokeStepIndex: 11, auto: true },
    { _callRpc: mockCallRpc, now: nowMs, lsWatchdogAutoAbortStartingSubagent: true }
  );
  assert.equal(preSpawnAuto.ok, false);
  assert.equal(preSpawnAuto.statusCode, 403);

  const preSpawnUnimpl = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { stuckPhase: 'pre_spawn', parentCascadeId: rootId, invokeStepIndex: 11 },
    { _callRpc: mockCallRpc, now: nowMs }
  );
  assert.equal(preSpawnUnimpl.ok, false);
  assert.equal(preSpawnUnimpl.code, 'CANCEL_STEPS_UNIMPLEMENTED');
  assert.equal(preSpawnUnimpl.recommendHotRestart, true);

  let rNow = 500000;
  const reverifyAlerts = [];
  let restartCalled = 0;
  const rCtrl = rendererWatchdog.createLsWatchdogController({
    now: () => rNow,
    monoNow: () => rNow,
    onAlert: (a) => reverifyAlerts.push(a),
    onRestart: () => {
      restartCalled += 1;
    },
    checkLsHealth: async (p) => {
      if (p.probeMode === 'recovery_ping') {
        return { ok: true, recovered: false, reason: 'still_stalled' };
      }
      return { ok: true, state: 'healthy' };
    }
  });
  rCtrl.trackSubagentAbortReverify(
    {
      anchorKey: `subagent:${child1}`,
      kind: 'subagent_startup_stalled',
      cascadeId: child1,
      abortableChildCascadeId: child1,
      parentCascadeId: rootId
    },
    { nowMs: rNow }
  );
  rNow += 5000;
  const rv1 = rCtrl.tick({ activeRouteId: rootId });
  assert.equal(rv1.action, 'reverify_subagent_abort');
  await rCtrl.flushActiveProbeForTest();
  rNow += 5000;
  rCtrl.tick({ activeRouteId: rootId });
  await rCtrl.flushActiveProbeForTest();
  rNow += 6000;
  rCtrl.tick({ activeRouteId: rootId });
  await rCtrl.flushActiveProbeForTest();
  assert.equal(restartCalled, 0);
  const esc = reverifyAlerts.find((a) => a.abortReverifyFailed === true);
  assert.ok(esc);
  assert.equal(esc.kind, 'subagent_startup_stalled');
  meterMain.resetLsWatchdogStateForTest();
});

test('P0-4 & Module 3: onLsRestartBefore separates drafts from Pending-Send Vault, verifyPendingSendOnOrigin enforces monotonic time/step gate, and all restart paths broadcast ls_restart_before', async () => {
  const lsMap = new Map();
  const storage = {
    getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
    setItem: (k, v) => lsMap.set(k, String(v)),
    removeItem: (k) => lsMap.delete(k)
  };
  const savedRemotes = [];
  const editorEl = {
    tagName: 'DIV',
    nodeType: 1,
    isConnected: true,
    isContentEditable: true,
    textContent: 'unsent split draft text',
    innerText: 'unsent split draft text',
    getAttribute: (k) =>
      k === 'contenteditable'
        ? 'true'
        : k === 'data-lexical-editor'
          ? 'true'
          : k === 'role'
            ? 'textbox'
            : null,
    hasAttribute: (k) => k === 'contenteditable' || k === 'data-lexical-editor' || k === 'role',
    closest: (sel) =>
      sel === '.surface-composer' ? { tagName: 'DIV', getAttribute: () => null } : null,
    getBoundingClientRect: () => ({ width: 400, height: 48, top: 600, left: 200 }),
    addEventListener() {},
    removeEventListener() {}
  };
  const doc = {
    body: { contains: () => true },
    activeElement: editorEl,
    hidden: false,
    querySelectorAll: (sel) =>
      sel.includes('contenteditable') || sel.includes('lexical') ? [editorEl] : [],
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {}
  };
  const winListeners = new Map();
  const win = {
    document: doc,
    localStorage: storage,
    location: {
      pathname: '/c/66666666-6666-4666-8666-666666666666',
      href: 'http://127.0.0.1/c/66666666-6666-4666-8666-666666666666'
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = winListeners.get(ev);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent(evObj) {
      const arr = winListeners.get(evObj.type) || [];
      for (const fn of [...arr]) fn(evObj);
      return true;
    },
    setTimeout,
    clearTimeout
  };
  const ctrl = composerDraftsMod.createComposerDraftsController({
    window: win,
    document: doc,
    storage,
    enabled: true,
    getScopeKey: () => '66666666-6666-4666-8666-666666666666',
    saveDraftRemote: async (scope, text) => {
      savedRemotes.push({ scope, text });
      return { ok: true };
    },
    getDraftRemote: async () => ({ ok: true, draft: null })
  });
  ctrl.start();
  win.dispatchEvent({
    type: composerDraftsMod.LS_RESTART_BEFORE_EVENT,
    detail: { reason: 'manual_hot_restart' }
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(
    savedRemotes.some((r) => r.text === 'unsent split draft text'),
    true
  );
  assert.equal(lsMap.get(composerDraftsMod.PENDING_SEND_VAULT_KEY), undefined);

  const existingVault = {
    '66666666-6666-4666-8666-666666666666': {
      scopeKey: '66666666-6666-4666-8666-666666666666',
      prompt: 'already submitted prompt',
      sentAtMs: Date.now() - 5000,
      needsReconcile: false
    }
  };
  lsMap.set(composerDraftsMod.PENDING_SEND_VAULT_KEY, JSON.stringify(existingVault));
  win.dispatchEvent({
    type: composerDraftsMod.LS_RESTART_BEFORE_EVENT,
    detail: { reason: 'manual_hot_restart' }
  });
  const updatedVault = JSON.parse(lsMap.get(composerDraftsMod.PENDING_SEND_VAULT_KEY));
  assert.equal(
    updatedVault['66666666-6666-4666-8666-666666666666'].prompt,
    'already submitted prompt'
  );
  assert.equal(updatedVault['66666666-6666-4666-8666-666666666666'].needsReconcile, true);
  ctrl.dispose();

  const verifiedPayloads = [];
  const lsMapStep = new Map();
  const storageStep = {
    getItem: (k) => (lsMapStep.has(k) ? lsMapStep.get(k) : null),
    setItem: (k, v) => lsMapStep.set(k, String(v)),
    removeItem: (k) => lsMapStep.delete(k)
  };
  let curEditorText = 'Please verify monotonic step count';
  const stepComposerBox = {
    tagName: 'DIV',
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const stepEditorEl = {
    ...editorEl,
    closest: (sel) => (String(sel || '').includes('.surface-composer') ? stepComposerBox : null),
    get textContent() {
      return curEditorText;
    },
    set textContent(v) {
      curEditorText = String(v);
    },
    get innerText() {
      return curEditorText;
    }
  };
  const stepDocListeners = new Map();
  const stepDoc = {
    ...doc,
    activeElement: stepEditorEl,
    querySelectorAll: (sel) =>
      sel.includes('contenteditable') || sel.includes('lexical') ? [stepEditorEl] : [],
    addEventListener(ev, fn) {
      if (!stepDocListeners.has(ev)) stepDocListeners.set(ev, []);
      stepDocListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = stepDocListeners.get(ev);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    }
  };
  const stepWin = { ...win, document: stepDoc, localStorage: storageStep };
  const stepCtrl = composerDraftsMod.createComposerDraftsController({
    window: stepWin,
    document: stepDoc,
    storage: storageStep,
    enabled: true,
    getScopeKey: () => '66666666-6666-4666-8666-666666666666',
    getBaselineStepCount: () => 9,
    verifyPendingSend: async (req) => {
      verifiedPayloads.push(req);
      return { ok: true, status: 'persisted' };
    },
    saveDraftRemote: async () => ({ ok: true }),
    getDraftRemote: async () => ({ ok: true, draft: null })
  });
  stepCtrl.start();
  for (const fn of [...(stepDocListeners.get('focusin') || [])]) {
    fn({ target: stepEditorEl });
  }
  for (const fn of [...(stepDocListeners.get('keydown') || [])]) {
    fn({
      key: 'Enter',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      isComposing: false,
      target: stepEditorEl
    });
  }
  curEditorText = '';
  for (const fn of [...(stepDocListeners.get('input') || [])]) {
    fn({ target: stepEditorEl });
  }
  await new Promise((r) => setTimeout(r, 150));
  const vaultEntries = stepCtrl.getPendingSendVaultEntries();
  assert.equal(vaultEntries.length, 1);
  assert.equal(vaultEntries[0].baselineStepCount, 9);
  await stepCtrl.reconcilePendingSendVault({ onlyNeedsReconcile: false });
  assert.equal(verifiedPayloads.length, 1);
  assert.equal(verifiedPayloads[0].baselineStepCount, 9);
  stepCtrl.dispose();

  const targetCid = '77777777-7777-4777-8777-777777777777';
  const sentAtMs = 1_750_000_100_000;
  const oldStepRes = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:41234',
    {
      cascadeId: targetCid,
      promptText: 'Please summarize the module changes carefully',
      sentAtMs,
      baselineStepCount: 5
    },
    {
      _callRpc: async (method) => {
        if (method === 'GetCascadeTrajectory') return { numTotalSteps: 5 };
        if (method === 'GetCascadeTrajectorySteps') {
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                metadata: { createdAt: new Date(sentAtMs - 120000).toISOString() },
                userInput: { items: [{ text: 'Please summarize the module changes carefully' }] }
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.equal(oldStepRes.status, 'not_found');

  const newStepRes = await meterMain.verifyPendingSendOnOrigin(
    'http://127.0.0.1:41234',
    {
      cascadeId: targetCid,
      promptText: 'Please summarize the module changes carefully',
      sentAtMs,
      baselineStepCount: 5
    },
    {
      _callRpc: async (method) => {
        if (method === 'GetCascadeTrajectory') return { numTotalSteps: 6 };
        if (method === 'GetCascadeTrajectorySteps') {
          return {
            steps: [
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                metadata: { createdAt: new Date(sentAtMs - 500000).toISOString() },
                userInput: { items: [{ text: 'earlier turn 1' }] }
              },
              { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' },
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                metadata: { createdAt: new Date(sentAtMs - 300000).toISOString() },
                userInput: { items: [{ text: 'earlier turn 2' }] }
              },
              { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' },
              { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' },
              {
                type: 'CORTEX_STEP_TYPE_USER_INPUT',
                metadata: { createdAt: new Date(sentAtMs + 1000).toISOString() },
                userInput: { items: [{ text: 'Please summarize the module changes carefully' }] }
              }
            ]
          };
        }
        return {};
      }
    }
  );
  assert.equal(newStepRes.status, 'persisted');

  const mainBackendSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'meter-main.js'), 'utf8');
  const broadcastHits = (mainBackendSrc.match(/broadcastLsRestartBeforeAndWait\(/g) || []).length;
  assert.ok(broadcastHits >= 4);
});

test('Module 3: merged Stall Rescue UI menu, structured scope/avoid/impact dialog, Ctrl+K commands, and collector settings persistence', async () => {
  const { mod, doc, body } = loadContextMenuHubWithFakeDom();
  let hotRestartCalls = 0;
  let resetPanelsCalls = 0;
  const toasts = [];
  const hub = mod.createContextMenuHub({
    doc,
    win: doc.defaultView || {
      document: doc,
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: (f) => f(),
      setTimeout,
      clearTimeout
    },
    getLang: () => 'zh-CN',
    getActiveRunningSessionCount: () => 2,
    onHotRestartLanguageServer: async () => {
      hotRestartCalls += 1;
      return { ok: true };
    },
    onRescueSidePanels: async () => {
      resetPanelsCalls += 1;
      return { ok: true, kind: 'done' };
    },
    showToast: (msg, tone) => toasts.push({ msg, tone })
  });

  const opened = hub.openRescueMenu(null);
  assert.equal(opened, true);
  const menuHost = body.children.find((c) => c.id === 'ag-context-menu-hub-host');
  assert.ok(menuHost && menuHost.shadowRoot);
  const rescueMenu = menuHost.shadowRoot.querySelector('[data-testid="ag-stall-rescue-menu"]');
  assert.ok(rescueMenu);
  const btnHot = menuHost.shadowRoot.querySelector('[data-testid="ag-rescue-menu-hot-restart"]');
  const btnSide = menuHost.shadowRoot.querySelector('[data-testid="ag-rescue-menu-side-panels"]');
  assert.ok(btnHot && btnSide);

  btnHot.click();
  const dlgHost = body.children.find((c) => c.id === 'ag-cm-dialog-host');
  assert.ok(dlgHost && dlgHost.shadowRoot);
  const sections = dlgHost.shadowRoot.querySelectorAll('.dialog-section');
  assert.equal(sections.length, 3);
  const items = dlgHost.shadowRoot.querySelectorAll('.dialog-section-item');
  assert.ok(items.some((n) => String(n.textContent).includes('2')));
  assert.ok(items.some((n) => String(n.textContent).includes('仅清理侧栏面板记忆')));

  const okBtn = dlgHost.shadowRoot.querySelector('[data-testid="ag-cm-dialog-ok"]');
  assert.ok(okBtn);
  okBtn.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(hotRestartCalls, 1);
  assert.equal(resetPanelsCalls, 0);

  hub.openRescueConfirmDialog('reset_panels');
  const dlgHost2 = body.children.find((c) => c.id === 'ag-cm-dialog-host');
  assert.ok(dlgHost2 && dlgHost2.shadowRoot);
  const sections2 = dlgHost2.shadowRoot.querySelectorAll('.dialog-section');
  assert.equal(sections2.length, 3);
  const okBtn2 = dlgHost2.shadowRoot.querySelector('[data-testid="ag-cm-dialog-ok"]');
  okBtn2.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(resetPanelsCalls, 1);

  const cmdSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'command-palette-and-nav.js'),
    'utf8'
  );
  assert.ok(cmdSrc.includes("id: 'rescue.hotRestartLs'"));
  assert.ok(cmdSrc.includes("id: 'rescue.resetSidePanels'"));
  assert.ok(cmdSrc.includes('cmd_rescue_hot_restart_ls'));
  assert.ok(cmdSrc.includes('cmd_rescue_reset_side_panels'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wd-v2-settings-'));
  try {
    const defSettings = collector.getPluginSettings({ agDir: tmpDir });
    assert.equal(defSettings.lsWatchdogDesktopNotifyMode, 'background_only');
    assert.equal(defSettings.lsWatchdogAutoAbortStartingSubagent, false);

    collector.savePluginSettings(
      {
        lsWatchdogDesktopNotifyMode: 'always',
        lsWatchdogAutoAbortStartingSubagent: true
      },
      { agDir: tmpDir }
    );
    const saved1 = collector.getPluginSettings({ agDir: tmpDir });
    assert.equal(saved1.lsWatchdogDesktopNotifyMode, 'always');
    assert.equal(saved1.lsWatchdogAutoAbortStartingSubagent, true);

    collector.savePluginSettings(
      {
        lsWatchdogDesktopNotifyMode: 'bogus_mode',
        lsWatchdogAutoAbortStartingSubagent: false
      },
      { agDir: tmpDir }
    );
    const saved2 = collector.getPluginSettings({ agDir: tmpDir });
    assert.equal(saved2.lsWatchdogDesktopNotifyMode, 'background_only');
    assert.equal(saved2.lsWatchdogAutoAbortStartingSubagent, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0-3 & Module 5: multi-window activeAlerts Map SSOT, IDLE tail forensics, fleet downgrade, dual-RPC 2-pass recovery, backoff & 0 PowerShell', async () => {
  meterMain.resetLsWatchdogStateForTest();
  const cidA = '88881111-1111-4111-8111-111111111111';
  const cidB = '88882222-2222-4222-8222-222222222222';
  const wcA = { id: 101, isDestroyed: () => false, send() {} };
  const wcB = { id: 202, isDestroyed: () => false, send() {} };

  const resDownA = meterMain.handleLsHealthAlertAction(
    { action: 'downgrade_diagnostic', anchorKey: `cascade:${cidA}`, cascadeId: cidA },
    { wcId: 101, wc: wcA }
  );
  const resDownB = meterMain.handleLsHealthAlertAction(
    { action: 'downgrade_diagnostic', anchorKey: `cascade:${cidB}`, cascadeId: cidB },
    { wcId: 202, wc: wcB }
  );
  assert.equal(resDownA.ok, true);
  assert.equal(resDownB.ok, true);
  const alertsA = meterMain.getActiveLsHealthAlerts({ wcId: 101 });
  const alertsB = meterMain.getActiveLsHealthAlerts({ wcId: 202 });
  assert.equal(alertsA.length, 1);
  assert.equal(alertsA[0].cascadeId, cidA);
  assert.equal(alertsB.length, 1);
  assert.equal(alertsB[0].cascadeId, cidB);

  const cidLive = '88883333-3333-4333-8333-333333333333';
  const resLiveDiag = meterMain.handleLsHealthAlertAction(
    { action: 'downgrade_diagnostic', anchorKey: `cascade:${cidLive}`, cascadeId: cidLive },
    { wc: null, wcId: null }
  );
  assert.equal(resLiveDiag.ok, true);
  const liveVisibleAlerts = meterMain.getActiveLsHealthAlerts({ allowUnscopedSessionAlert: false });
  assert.equal(
    liveVisibleAlerts.some((a) => a.cascadeId === cidLive),
    true
  );

  let captureCalls = 0;
  const makeRecoveryRunner = (rpcImpl) =>
    lsWatchdogProbe.createWatchdogProbeRunner({
      normalizeLoopbackOrigin: (o) => o,
      createLsOriginRpcCaller: () => rpcImpl,
      isProbeAuthOrEndpointMismatchError: () => false,
      sanitizeDiagnosticString: (s) => String(s || ''),
      captureSnapshotAsync: async () => {
        captureCalls += 1;
        return {};
      }
    });

  const completedRunner = makeRecoveryRunner(async (method) => {
    if (method === 'GetCascadeTrajectory')
      return { status: 'CASCADE_RUN_STATUS_IDLE', numTotalSteps: 4 };
    if (method === 'GetCascadeTrajectorySteps') {
      return {
        steps: [
          {
            type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
            status: 'CORTEX_STEP_STATUS_DONE',
            plannerResponse: { response: 'All done.' }
          }
        ]
      };
    }
    return {};
  });
  const recCompleted = await completedRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    {
      probeMode: 'recovery_ping',
      kind: 'silent_turn_stalled',
      cascadeId: cidA,
      baselineStepCount: 3
    },
    { bypassProbeCache: true }
  );
  assert.equal(recCompleted.recovered, true);
  assert.equal(captureCalls, 0);

  const errorDropRunner = makeRecoveryRunner(async (method) => {
    if (method === 'GetCascadeTrajectory')
      return { status: 'CASCADE_RUN_STATUS_IDLE', numTotalSteps: 3 };
    if (method === 'GetCascadeTrajectorySteps') {
      return {
        steps: [{ type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' }]
      };
    }
    return {};
  });
  const recErrorDrop = await errorDropRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    {
      probeMode: 'recovery_ping',
      kind: 'silent_turn_stalled',
      cascadeId: cidA,
      baselineStepCount: 3
    },
    { bypassProbeCache: true }
  );
  assert.equal(recErrorDrop.recovered, false);
  assert.equal(recErrorDrop.endedWithoutReply, true);
  assert.equal(recErrorDrop.diagnosticKind, 'stalled_turn_ended_without_reply');
  assert.equal(captureCalls, 0);

  const nowMs = 1_750_000_000_000;
  const fleetPartialRunner = makeRecoveryRunner(async (method) => {
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cidA]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            stepCount: 5,
            lastModifiedTime: new Date(nowMs - 1000).toISOString()
          },
          [cidB]: {
            status: 'CASCADE_RUN_STATUS_RUNNING',
            stepCount: 2,
            lastModifiedTime: new Date(nowMs - 65000).toISOString()
          }
        }
      };
    }
    return {};
  });
  const recFleetPartial = await fleetPartialRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    { probeMode: 'recovery_ping', kind: 'fleet_sessions_stalled', stalledCascadeIds: [cidA, cidB] },
    { now: nowMs, bypassProbeCache: true }
  );
  assert.equal(recFleetPartial.recovered, false);
  assert.equal(recFleetPartial.state, 'downgrade_single');
  assert.deepEqual(recFleetPartial.remainingStalledIds, [cidB]);
  assert.equal(recFleetPartial.downgradeToSingle, cidB);
  assert.equal(captureCalls, 0);

  const dualRpcCalls = [];
  const dualRpcRunner = makeRecoveryRunner(async (method) => {
    dualRpcCalls.push(method);
    if (method === 'GetAllCascadeTrajectories') return { trajectorySummaries: {} };
    if (method === 'GetCascadeTrajectory')
      return { status: 'CASCADE_RUN_STATUS_IDLE', numTotalSteps: 2 };
    return {};
  });
  const recDual = await dualRpcRunner.checkLanguageServerHealthAndSilentHang(
    'http://127.0.0.1:41234',
    {
      probeMode: 'recovery_ping',
      kind: 'ls_rpc_unresponsive',
      matchedPattern: 'ls_trajectory_rpc_timeout',
      cascadeId: cidA
    },
    { bypassProbeCache: true }
  );
  assert.equal(recDual.rpcCheckPassed, true);
  assert.equal(recDual.trajectoryRpcOk, true);
  assert.ok(dualRpcCalls.includes('GetAllCascadeTrajectories'));

  let rNow = 2_000_000;
  const rAlerts = [];
  const recoveryPingTimes = [];
  const ctrl = rendererWatchdog.createLsWatchdogController({
    now: () => rNow,
    monoNow: () => rNow,
    onAlert: (a) => rAlerts.push(a),
    checkLsHealth: async (p) => {
      if (p.probeMode === 'recovery_ping') {
        recoveryPingTimes.push(rNow);
        if (p.kind === 'ls_rpc_unresponsive' || p.alertKind === 'ls_rpc_unresponsive') {
          return { ok: true, recovered: false, rpcCheckPassed: true, trajectoryRpcOk: true };
        }
        return { ok: true, recovered: false, reason: 'still_stalled' };
      }
      return { ok: true, state: 'healthy' };
    }
  });
  ctrl.trackActiveAlert({
    id: 'rpc-alert-1',
    anchorKey: 'global:ls_rpc',
    kind: 'ls_rpc_unresponsive',
    matchedPattern: 'ls_trajectory_rpc_timeout',
    cascadeId: cidA,
    detectedAt: rNow
  });
  for (let i = 0; i < 3; i += 1) {
    rNow += 4000;
    ctrl.tick({ activeRouteId: cidA });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(
    rAlerts.some((a) => a.cleared === true),
    false
  );

  for (let i = 0; i < 6; i += 1) {
    rNow += 4000;
    ctrl.tick({ activeRouteId: cidA });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(
    rAlerts.some((a) => a.cleared === true && a.anchorKey === 'global:ls_rpc'),
    true
  );

  ctrl.trackActiveAlert({
    id: 'stall-backoff-1',
    anchorKey: `cascade:${cidB}`,
    kind: 'silent_turn_stalled',
    cascadeId: cidB,
    detectedAt: rNow
  });
  const countBeforeBackoff = recoveryPingTimes.length;
  for (let i = 0; i < 3; i += 1) {
    rNow += 4000;
    ctrl.tick({ activeRouteId: cidB });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(recoveryPingTimes.length, countBeforeBackoff + 1);
  for (let i = 0; i < 3; i += 1) {
    rNow += 4000;
    ctrl.tick({ activeRouteId: cidB });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(recoveryPingTimes.length, countBeforeBackoff + 1);
  for (let i = 0; i < 3; i += 1) {
    rNow += 4000;
    ctrl.tick({ activeRouteId: cidB });
    await ctrl.flushActiveProbeForTest();
  }
  assert.equal(recoveryPingTimes.length, countBeforeBackoff + 2);

  let startNow = 5_000_000;
  const startAlerts = [];
  const startCtrl = rendererWatchdog.createLsWatchdogController({
    now: () => startNow,
    monoNow: () => startNow,
    onAlert: (a) => startAlerts.push(a),
    checkLsHealth: async () => ({ ok: true, recovered: false })
  });
  startCtrl.trackActiveAlert({
    id: 'start-to-1',
    anchorKey: 'global:start_confirmation_timed_out',
    kind: 'start_confirmation_timed_out',
    previousRouteId: cidA,
    detectedAt: startNow
  });
  startNow += 5000;
  startCtrl.tick({ activeRouteId: cidA });
  assert.equal(
    startAlerts.some((a) => a.cleared === true),
    false
  );
  startNow += 1000;
  startCtrl.tick({ activeRouteId: cidB });
  assert.equal(
    startAlerts.some((a) => a.cleared === true && a.reason === 'new_session_created'),
    true
  );

  let dedupeNow = 6_000_000;
  const dedupeLocalAlerts = [];
  const dedupeCtrl = rendererWatchdog.createLsWatchdogController({
    now: () => dedupeNow,
    monoNow: () => dedupeNow,
    hasMainAlertPushChannel: true,
    onAlert: (a) => dedupeLocalAlerts.push(a),
    checkLsHealth: async () => ({
      ok: true,
      state: 'ls_rpc_unresponsive',
      matchedPattern: 'ls_trajectory_rpc_timeout',
      emittedByMain: true,
      emittedAlertId: 'main-alert-99',
      emittedAnchorKey: 'global:ls_rpc'
    })
  });
  dedupeCtrl.noteWsSocketClosed(null, 1006);
  dedupeNow += 100;
  dedupeCtrl.noteWsSocketClosed(null, 1006);
  dedupeNow += 100;
  dedupeCtrl.noteWsSocketClosed(null, 1006);
  dedupeCtrl.tick({ activeRouteId: cidA });
  await dedupeCtrl.flushActiveProbeForTest();
  assert.equal(dedupeLocalAlerts.length, 0);
  assert.equal(dedupeCtrl.getSnapshotForTest().trackedActiveAlertCount, 1);
  assert.equal(dedupeCtrl.getSnapshotForTest().trackedActiveAlerts[0].alertId, 'main-alert-99');
  assert.equal(
    dedupeCtrl.getSnapshotForTest().trackedActiveAlerts[0].matchedPattern,
    'ls_trajectory_rpc_timeout'
  );

  meterMain.resetLsWatchdogStateForTest();
});

test(
  'Real Chromium E2E: merged Stall Rescue dock button opens menu, supports ArrowDown/Escape, dark/light themes, and renders 3-section scope/avoid/impact confirm dialogs',
  { timeout: 45000 },
  async (t) => {
    const { execFileSync } = require('node:child_process');
    const { pathToFileURL } = require('node:url');
    const { findBrowserExecutable } = require('./host-settings-browser-fixture');
    const browser = findBrowserExecutable().path;
    if (!browser) {
      t.skip('No local Chromium browser');
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wd-v2-e2e-'));
    t.after(() => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    });
    const htmlFile = path.join(tmpDir, 'stall-rescue-e2e.html');
    const hubUrl = pathToFileURL(
      path.join(ROOT_DIR, 'src', 'renderer', 'context-menu-hub.js')
    ).href;
    const html = [
      '<!doctype html><meta charset="utf-8">',
      '<style>',
      'body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:#18181b; color:#f4f4f6; }',
      'aside { width:260px; padding:8px; display:flex; flex-direction:column; gap:4px; }',
      '.nav-row { display:flex; align-items:center; }',
      '.nav-btn { display:flex; align-items:center; gap:8px; padding:6px 10px; border:0; background:transparent; color:inherit; font-size:13px; font-weight:400; width:100%; }',
      '</style>',
      '<body data-theme="dark">',
      '<aside><div id="nav-list"><div class="nav-row"><button type="button" class="nav-btn" data-testid="plugins-button"><svg width="16" height="16"></svg><span>Plugins</span></button></div></div></aside>',
      `<script src="${hubUrl}"></script>`,
      '<script>',
      '(async () => {',
      '  const assert = (c, m) => { if (!c) throw new Error(m || "assert failed"); };',
      '  let hotRestartCalls = 0;',
      '  let sideResetCalls = 0;',
      '  let curTheme = "dark";',
      '  const hub = window.AGContextMenuHub.createContextMenuHub({',
      '    document, window,',
      '    getLang: () => "zh-CN",',
      '    getTheme: () => curTheme,',
      '    panelRescueButtonPosition: "sidebar-nav",',
      '    getActiveRunningSessionCount: () => 3,',
      '    canRestartLanguageServer: () => true,',
      '    onHotRestartLanguageServer: async () => { hotRestartCalls += 1; return { ok: true, lsReady: true }; },',
      '    onRescueSidePanels: async () => { sideResetCalls += 1; return { ok: true, kind: "done" }; }',
      '  });',
      '  hub.start();',
      '  hub.syncPanelRescueDock();',
      '  const dockBtn = document.getElementById("ag-panel-rescue-dock-btn");',
      '  assert(dockBtn, "dock btn missing");',
      '  assert(dockBtn.textContent.includes("卡死救援"), "dock label must be 卡死救援");',
      '  dockBtn.click();',
      '  const menuHost = document.getElementById("ag-context-menu-hub-host");',
      '  assert(menuHost && menuHost.shadowRoot, "menu host missing");',
      '  const menuEl = menuHost.shadowRoot.querySelector("[data-testid=ag-stall-rescue-menu]");',
      '  assert(menuEl, "rescue menu missing");',
      '  const mRect = menuEl.getBoundingClientRect();',
      '  assert(mRect.width >= 260 && mRect.height >= 80, "menu rect invalid: " + JSON.stringify(mRect));',
      '  document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));',
      '  assert(menuHost.shadowRoot.activeElement?.getAttribute("data-testid") === "ag-rescue-menu-hot-restart", "ArrowDown must focus hot-restart item");',
      '  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));',
      '  assert(!document.getElementById("ag-context-menu-hub-host"), "Escape must close rescue menu");',
      '  dockBtn.click();',
      '  const hotItem = document.getElementById("ag-context-menu-hub-host").shadowRoot.querySelector("[data-testid=ag-rescue-menu-hot-restart]");',
      '  hotItem.click();',
      '  const dlgHost = document.getElementById("ag-cm-dialog-host");',
      '  assert(dlgHost && dlgHost.shadowRoot, "hot restart dialog missing");',
      '  assert(dlgHost.getAttribute("data-ag-meter-ui") === "true", "dialog host must mark data-ag-meter-ui");',
      '  const secs = Array.from(dlgHost.shadowRoot.querySelectorAll(".dialog-section"));',
      '  assert(secs.length === 3, "must have 3 sections");',
      '  assert(secs.map((s) => s.getAttribute("data-tone")).join(",") === "good,avoid,warn", "section tones mismatch");',
      '  const allTxt = secs.map((s) => s.textContent).join("\\n");',
      '  assert(allTxt.includes("3") && allTxt.includes("仅清理侧栏面板记忆") && allTxt.includes("language_server"), "missing required scope/avoid/impact text");',
      '  curTheme = "light";',
      '  document.body.setAttribute("data-theme", "light");',
      '  hub.setTheme("light");',
      '  assert(dlgHost.getAttribute("data-theme") === "light", "dialog must sync light theme");',
      '  dlgHost.shadowRoot.querySelector("[data-testid=ag-cm-dialog-ok]").click();',
      '  await new Promise((r) => setTimeout(r, 30));',
      '  assert(hotRestartCalls === 1, "confirm hot restart must invoke callback once");',
      '  assert(!document.getElementById("ag-cm-dialog-host"), "dialog must close after confirm");',
      '  dockBtn.click();',
      '  document.getElementById("ag-context-menu-hub-host").shadowRoot.querySelector("[data-testid=ag-rescue-menu-side-panels]").click();',
      '  const dlgHost2 = document.getElementById("ag-cm-dialog-host");',
      '  assert(dlgHost2 && dlgHost2.shadowRoot, "side panels dialog missing");',
      '  const secs2 = Array.from(dlgHost2.shadowRoot.querySelectorAll(".dialog-section"));',
      '  assert(secs2.length === 3, "side panels dialog must have 3 sections");',
      '  assert(secs2.map((s) => s.textContent).join("\\n").includes("Computer Use"), "side panels dialog must mention Computer Use");',
      '  dlgHost2.shadowRoot.querySelector("[data-testid=ag-cm-dialog-cancel]").click();',
      '  assert(sideResetCalls === 0, "cancel must not reset side panels");',
      '  assert(!document.getElementById("ag-cm-dialog-host"), "cancel must close dialog");',
      '  hub.dispose();',
      '  document.body.textContent = "PASS";',
      '})().catch((e) => { document.body.textContent = "ERR:" + (e && e.stack ? e.stack : String(e)); });',
      '</script></body>'
    ].join('\n');
    fs.writeFileSync(htmlFile, html, 'utf8');
    const dom = execFileSync(
      browser,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-gpu',
        '--no-proxy-server',
        `--user-data-dir=${path.join(tmpDir, 'prof')}`,
        '--virtual-time-budget=3000',
        '--dump-dom',
        pathToFileURL(htmlFile).href
      ],
      { encoding: 'utf8', timeout: 25000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const bodyText = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/)?.[1]?.trim();
    assert.equal(bodyText, 'PASS');
  }
);

test('UI feedback banner UX polish: Locate Chat hides on click and Abort Stuck Subagent stays locked across 15s reverify window with clean reset on dismiss, escalation, or new alert', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nodesById = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      type: '',
      style: {},
      children: [],
      firstChild: null,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k === 'id') nodesById.set(String(v), el);
      },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      hasAttribute: (k) => attrs.has(k),
      removeAttribute: (k) => attrs.delete(k),
      focus: () => {
        doc.activeElement = el;
      },
      appendChild: (child) => {
        if (child.id) nodesById.set(child.id, child);
        el.children.push(child);
        el.firstChild = el.children[0] || null;
        return child;
      },
      insertBefore: (child, ref) => {
        if (child.id) nodesById.set(child.id, child);
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, child);
        else el.children.unshift(child);
        el.firstChild = el.children[0] || null;
        return child;
      },
      contains: (target) => target === el || el.children.some((c) => c.contains?.(target)),
      querySelector: (sel) => {
        const match = (node) => {
          if (sel.startsWith('.')) {
            return String(node.className || '')
              .split(/\s+/)
              .includes(sel.slice(1));
          }
          const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(sel);
          if (m) return node.getAttribute?.(m[1]) === m[2];
          return false;
        };
        const stack = [...el.children];
        while (stack.length) {
          const cur = stack.shift();
          if (match(cur)) return cur;
          if (cur.children) stack.push(...cur.children);
        }
        return null;
      },
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      click: async () => {
        for (const fn of listeners.get('click') || []) {
          await fn({ stopPropagation() {} });
        }
      }
    };
    Object.defineProperty(el, 'id', {
      get: () => attrs.get('id') || '',
      set: (v) => {
        attrs.set('id', String(v));
        nodesById.set(String(v), el);
      }
    });
    return el;
  };
  const doc = {
    nodeType: 9,
    head: makeEl('head'),
    body: makeEl('body'),
    documentElement: makeEl('html'),
    activeElement: null,
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => nodesById.get(id) || null,
    addEventListener: () => {}
  };
  doc.defaultView = {
    document: doc,
    addEventListener: () => {},
    requestAnimationFrame: (cb) => cb()
  };

  const baseCopy = {
    titleSubagentStalled: 'Background subagent stuck in Starting',
    btnAbortSubagent: 'Abort Stuck Subagent',
    abortingSubagent: 'Aborting...',
    btnLocateSession: 'Locate Chat',
    abortSubagentOk: 'Targeted subagent abort sent. Verifying parent recovery...',
    abortSubagentFail: 'Failed to abort stuck subagent.'
  };
  const baseAlert = {
    id: 'alert-sub-1',
    anchorKey: 'subagent:parent-1:child-1',
    kind: 'subagent_startup_stalled',
    cascadeId: 'child-1',
    parentCascadeId: 'parent-1',
    rootCascadeId: 'parent-1',
    jumpCascadeId: 'parent-1',
    abortableChildCascadeId: 'child-1',
    stuckPhase: 'child_zero_step'
  };

  const locatedPayloads = [];
  let locateShouldThrow = false;
  let abortCalls = 0;
  let abortImpl = async () => ({ ok: true });

  const renderBanner = (payload = baseAlert, extraOpts = {}) =>
    uiFeedback.showLsHealthAlertBanner(payload, {
      document: doc,
      copy: baseCopy,
      showLocateSession: true,
      onLocateSession: (p) => {
        locatedPayloads.push(p);
        if (locateShouldThrow) throw new Error('nav failed');
      },
      onAbortSubagent: async (p) => {
        abortCalls += 1;
        return abortImpl(p);
      },
      onRestart: async () => ({ ok: true, lsReady: true }),
      ...extraOpts
    });

  const alertEl = renderBanner();
  assert.ok(alertEl);
  const locateBtn = alertEl.querySelector('[data-testid="ag-ls-health-locate-btn"]');
  const abortSubBtn = alertEl.querySelector('[data-testid="ag-ls-health-abort-subagent-btn"]');
  assert.ok(locateBtn);
  assert.ok(abortSubBtn);

  assert.equal(locateBtn.hidden, false);
  await locateBtn.click();
  assert.equal(locatedPayloads.length, 1);
  assert.equal(locatedPayloads[0].id, 'alert-sub-1');
  assert.equal(locateBtn.hidden, true);

  renderBanner();
  assert.equal(locateBtn.hidden, false);
  locateShouldThrow = true;
  await locateBtn.click();
  locateShouldThrow = false;
  assert.equal(locatedPayloads.length, 2);
  assert.equal(locateBtn.hidden, true);

  assert.equal(abortSubBtn.hidden, false);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');

  await abortSubBtn.click();
  assert.equal(abortCalls, 1);
  assert.equal(abortSubBtn.disabled, true);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), 'true');
  assert.equal(abortSubBtn.textContent, 'Aborting...');
  assert.ok(alertEl._agLsAbortReverifyTimer);

  await abortSubBtn.click();
  assert.equal(abortCalls, 1);

  abortSubBtn.disabled = false;
  await abortSubBtn.click();
  assert.equal(abortCalls, 1);

  renderBanner({ ...baseAlert, invokeStepIndex: null }, { showLocateSession: false });
  assert.equal(abortSubBtn.disabled, true);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), 'true');
  assert.equal(abortSubBtn.textContent, 'Aborting...');
  await abortSubBtn.click();
  assert.equal(abortCalls, 1);

  t.mock.timers.tick(14999);
  assert.equal(abortSubBtn.disabled, true);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), 'true');
  assert.equal(abortSubBtn.textContent, 'Aborting...');

  t.mock.timers.tick(1);
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');

  await abortSubBtn.click();
  assert.equal(abortCalls, 2);
  assert.equal(abortSubBtn.disabled, true);
  assert.ok(alertEl._agLsAbortReverifyTimer);

  assert.equal(uiFeedback.dismissLsHealthAlertBanner(doc), true);
  assert.equal(alertEl.hidden, true);
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(alertEl._agLsAbortReverifyPending, false);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');

  renderBanner();
  assert.equal(abortSubBtn.disabled, false);
  await abortSubBtn.click();
  assert.equal(abortCalls, 3);
  assert.equal(abortSubBtn.disabled, true);
  assert.ok(alertEl._agLsAbortReverifyTimer);

  renderBanner({ ...baseAlert, abortReverifyFailed: true });
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(alertEl._agLsAbortReverifyPending, false);
  assert.equal(abortSubBtn.hidden, true);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);

  renderBanner(baseAlert);
  assert.equal(abortSubBtn.hidden, false);
  assert.equal(abortSubBtn.disabled, false);
  await abortSubBtn.click();
  assert.equal(abortCalls, 4);
  assert.equal(abortSubBtn.disabled, true);
  assert.ok(alertEl._agLsAbortReverifyTimer);

  renderBanner({
    ...baseAlert,
    id: 'alert-sub-2',
    anchorKey: 'subagent:parent-2:child-2',
    cascadeId: 'child-2',
    abortableChildCascadeId: 'child-2'
  });
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(alertEl._agLsAbortReverifyPending, false);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');

  abortImpl = async () => ({ ok: false, error: 'conflict_409' });
  await abortSubBtn.click();
  assert.equal(abortCalls, 5);
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');

  abortImpl = async () => {
    throw new Error('network_502');
  };
  await abortSubBtn.click();
  assert.equal(abortCalls, 6);
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);

  let resolveInFlight;
  abortImpl = () =>
    new Promise((resolve) => {
      resolveInFlight = resolve;
    });
  const pendingClick = abortSubBtn.click();
  assert.equal(abortCalls, 7);
  assert.equal(abortSubBtn.disabled, true);

  renderBanner({
    ...baseAlert,
    id: 'alert-sub-3',
    anchorKey: 'subagent:parent-3:child-3',
    cascadeId: 'child-3',
    abortableChildCascadeId: 'child-3'
  });
  uiFeedback.dismissFeedbackToast(doc);
  t.mock.timers.tick(500);
  assert.equal(abortSubBtn.disabled, false);
  resolveInFlight({ ok: true });
  await pendingClick;
  assert.equal(alertEl._agLsAbortReverifyTimer, null);
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(abortSubBtn.getAttribute('aria-busy'), null);
  assert.equal(abortSubBtn.textContent, 'Abort Stuck Subagent');
  const toastAfterStaleOk = doc.getElementById('ag-global-feedback-toast');
  assert.equal(Boolean(toastAfterStaleOk && !toastAfterStaleOk.hidden), false);

  let rejectInFlight;
  abortImpl = () =>
    new Promise((_, reject) => {
      rejectInFlight = reject;
    });
  const pendingRejectClick = abortSubBtn.click();
  renderBanner(
    {
      ...baseAlert,
      id: 'alert-sub-4',
      anchorKey: 'subagent:parent-4:child-4',
      cascadeId: 'child-4',
      abortableChildCascadeId: 'child-4'
    },
    { copy: { ...baseCopy, abortSubagentFail: 'NEW_ALERT_FAIL_COPY' } }
  );
  uiFeedback.dismissFeedbackToast(doc);
  t.mock.timers.tick(500);
  rejectInFlight(new Error('stale_502'));
  await pendingRejectClick;
  const toastAfterStaleErr = doc.getElementById('ag-global-feedback-toast');
  assert.equal(Boolean(toastAfterStaleErr && !toastAfterStaleErr.hidden), false);

  renderBanner(
    {
      id: 'alert-prespawn-bad-step',
      anchorKey: 'subagent:parent-bad',
      kind: 'subagent_startup_stalled',
      stuckPhase: 'pre_spawn',
      cascadeId: 'parent-bad',
      parentCascadeId: 'parent-bad',
      abortableChildCascadeId: null,
      invokeStepIndex: '   '
    },
    { showLocateSession: true }
  );
  assert.equal(abortSubBtn.hidden, true);
  assert.equal(alertEl._agLsAbortInvokeStepIndex, -1);

  renderBanner(
    {
      id: 'alert-prespawn-bool-step',
      anchorKey: 'subagent:parent-bool',
      kind: 'subagent_startup_stalled',
      stuckPhase: 'pre_spawn',
      cascadeId: 'parent-bool',
      parentCascadeId: 'parent-bool',
      abortableChildCascadeId: null,
      invokeStepIndex: false
    },
    { showLocateSession: true }
  );
  assert.equal(abortSubBtn.hidden, true);
  assert.equal(alertEl._agLsAbortInvokeStepIndex, -1);

  abortImpl = async () => ({ ok: true });
  renderBanner({
    anchorKey: 'subagent:phase-switch',
    kind: 'subagent_startup_stalled',
    stuckPhase: 'child_zero_step',
    cascadeId: 'parent-ps',
    parentCascadeId: 'parent-ps',
    abortableChildCascadeId: null,
    invokeStepIndex: 4
  });
  assert.equal(abortSubBtn.hidden, false);
  await abortSubBtn.click();
  assert.equal(abortSubBtn.disabled, true);
  renderBanner({
    anchorKey: 'subagent:phase-switch',
    kind: 'subagent_startup_stalled',
    stuckPhase: 'pre_spawn',
    cascadeId: 'parent-ps',
    parentCascadeId: 'parent-ps',
    abortableChildCascadeId: null,
    invokeStepIndex: 4
  });
  assert.equal(abortSubBtn.disabled, false);
  assert.equal(alertEl._agLsAbortReverifyTimer, null);

  const restartBtn = alertEl.querySelector('[data-testid="ag-ls-health-restart-btn"]');
  renderBanner(baseAlert, { showLocateSession: true });
  await abortSubBtn.click();
  assert.equal(abortSubBtn.disabled, true);
  locateBtn.focus();
  await locateBtn.click();
  assert.equal(locateBtn.hidden, true);
  assert.equal(doc.activeElement, restartBtn);

  const externalInput = doc.createElement('input');
  renderBanner(baseAlert, {
    showLocateSession: true,
    onLocateSession: () => {
      externalInput.focus();
    }
  });
  locateBtn.focus();
  await locateBtn.click();
  assert.equal(locateBtn.hidden, true);
  assert.equal(doc.activeElement, externalInput);

  renderBanner(baseAlert, {
    showLocateSession: true,
    onLocateSession: () => {
      renderBanner(
        {
          ...baseAlert,
          id: 'alert-sub-reentrant',
          anchorKey: 'subagent:parent-r:child-r',
          cascadeId: 'child-r',
          abortableChildCascadeId: 'child-r'
        },
        { showLocateSession: true }
      );
    }
  });
  await locateBtn.click();
  assert.equal(alertEl._agLsAlertId, 'alert-sub-reentrant');
  assert.equal(locateBtn.hidden, false);

  abortImpl = () => new Promise(() => {});
  void abortSubBtn.click();
  assert.equal(alertEl._agLsAbortBusy, true);
  alertEl.hidden = true;
  assert.equal(uiFeedback.dismissLsHealthAlertBanner(doc), false);
  assert.equal(alertEl._agLsAbortBusy, false);
  assert.equal(abortSubBtn.disabled, false);

  const wdNullStepAlerts = [];
  let wdNow = 200000;
  const fakePreCid = '11111111-1111-4111-8111-111111111111';
  const wdNullStep = rendererWatchdog.createLsWatchdogController({
    now: () => wdNow,
    monoNow: () => wdNow,
    onAlert: (a) => wdNullStepAlerts.push(a),
    checkLsHealth: async () => ({
      ok: true,
      state: 'subagent_startup_stalled',
      stuckPhase: 'pre_spawn',
      cascadeId: fakePreCid,
      parentCascadeId: fakePreCid,
      abortableChildCascadeId: null,
      invokeStepIndex: null
    })
  });
  wdNullStep.tick({
    activeRouteId: fakePreCid,
    isExpectedRunning: true,
    stepCount: 2,
    stepSig: 's2'
  });
  wdNow += 25000;
  wdNullStep.tick({
    activeRouteId: fakePreCid,
    isExpectedRunning: true,
    stepCount: 2,
    stepSig: 's2'
  });
  await wdNullStep.flushActiveProbeForTest();
  assert.equal(wdNullStepAlerts.length, 1);
  assert.equal(wdNullStepAlerts[0].invokeStepIndex, null);

  const badPreSpawnRes = await meterMain.abortStalledSubagent(
    'http://127.0.0.1:41234',
    { stuckPhase: 'pre_spawn', parentCascadeId: fakePreCid, invokeStepIndex: '   ' },
    { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) }
  );
  assert.equal(badPreSpawnRes.ok, false);
  assert.equal(badPreSpawnRes.code, 'INVALID_PRE_SPAWN_TARGET');

  uiFeedback.dismissLsHealthAlertBanner(doc);
});

test(
  'Real Chromium E2E: LS health alert banner hides Locate Chat with keyboard focus handoff and locks Abort Stuck Subagent across real 15s reverify window',
  { timeout: 45000 },
  async (t) => {
    const { execFileSync } = require('node:child_process');
    const { pathToFileURL } = require('node:url');
    const { findBrowserExecutable } = require('./host-settings-browser-fixture');
    const browser = findBrowserExecutable().path;
    if (!browser) {
      t.skip('No local Chromium browser');
      return;
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acv-wd-banner-e2e-'));
    t.after(() => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    });
    const htmlFile = path.join(tmpDir, 'ls-banner-ux-e2e.html');
    const feedbackUrl = pathToFileURL(
      path.join(ROOT_DIR, 'src', 'renderer', 'ui-feedback.js')
    ).href;
    const html = [
      '<!doctype html><meta charset="utf-8">',
      '<body data-theme="dark">',
      `<script src="${feedbackUrl}"></script>`,
      '<script>',
      '(async () => {',
      '  const assert = (c, m) => { if (!c) throw new Error(m || "assert failed"); };',
      '  const copy = {',
      '    titleSubagentStalled: "Background subagent stuck in Starting",',
      '    btnAbortSubagent: "Abort Stuck Subagent",',
      '    abortingSubagent: "Aborting...",',
      '    btnLocateSession: "Locate Chat",',
      '    btnRestart: "Hot Restart Server",',
      '    abortSubagentOk: "Targeted subagent abort sent.",',
      '    abortSubagentFail: "Failed to abort."',
      '  };',
      '  const alert1 = {',
      '    id: "e2e-sub-1",',
      '    anchorKey: "subagent:p1:c1",',
      '    kind: "subagent_startup_stalled",',
      '    cascadeId: "c1",',
      '    parentCascadeId: "p1",',
      '    rootCascadeId: "p1",',
      '    jumpCascadeId: "p1",',
      '    abortableChildCascadeId: "c1",',
      '    stuckPhase: "child_zero_step"',
      '  };',
      '  let locateCalls = 0;',
      '  let abortCalls = 0;',
      '  const show = (p = alert1, extra = {}) => showLsHealthAlertBanner(p, {',
      '    document, copy, showLocateSession: true,',
      '    onLocateSession: () => { locateCalls += 1; },',
      '    onAbortSubagent: async () => { abortCalls += 1; return { ok: true }; },',
      '    onRestart: async () => ({ ok: true, lsReady: true }),',
      '    ...extra',
      '  });',
      '  const alertEl = show();',
      '  assert(alertEl && !alertEl.hidden, "banner must be visible");',
      '  const locateBtn = alertEl.querySelector("[data-testid=ag-ls-health-locate-btn]");',
      '  const abortBtn = alertEl.querySelector("[data-testid=ag-ls-health-abort-subagent-btn]");',
      '  const restartBtn = alertEl.querySelector("[data-testid=ag-ls-health-restart-btn]");',
      '  assert(locateBtn && !locateBtn.hidden && locateBtn.getBoundingClientRect().width > 0, "locateBtn must be visible");',
      '  locateBtn.focus();',
      '  assert(document.activeElement === locateBtn, "locateBtn must receive focus");',
      '  locateBtn.click();',
      '  assert(locateCalls === 1, "locate handler called once");',
      '  assert(locateBtn.hidden === true && locateBtn.getBoundingClientRect().width === 0, "locateBtn must hide immediately");',
      '  assert(document.activeElement === abortBtn, "focus must transfer from hidden locateBtn to visible banner button");',
      '  abortBtn.click();',
      '  await new Promise((r) => setTimeout(r, 50));',
      '  assert(abortCalls === 1, "abort called once");',
      '  assert(abortBtn.disabled === true && abortBtn.getAttribute("aria-busy") === "true" && abortBtn.textContent === "Aborting...", "abortBtn must stay locked");',
      '  abortBtn.click();',
      '  abortBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));',
      '  await new Promise((r) => setTimeout(r, 100));',
      '  assert(abortCalls === 1, "duplicate clicks during 15s window must be blocked");',
      '  show({ ...alert1, invokeStepIndex: null }, { showLocateSession: false });',
      '  assert(abortBtn.disabled === true && abortBtn.getAttribute("aria-busy") === "true", "same-alert re-render must preserve 15s lock");',
      '  await new Promise((r) => setTimeout(r, 15100));',
      '  assert(abortBtn.disabled === false && abortBtn.getAttribute("aria-busy") === null && abortBtn.textContent === "Abort Stuck Subagent", "abortBtn must unlock after 15s window");',
      '  abortBtn.click();',
      '  await new Promise((r) => setTimeout(r, 50));',
      '  assert(abortCalls === 2 && abortBtn.disabled === true, "second abort after expiry must work and re-lock");',
      '  show({ ...alert1, abortReverifyFailed: true });',
      '  assert(abortBtn.hidden === true && abortBtn.disabled === false && alertEl._agLsAbortReverifyTimer === null, "escalation must clear timer and hide abortBtn");',
      '  show({ ...alert1, id: "e2e-sub-2", anchorKey: "subagent:p2:c2", cascadeId: "c2", abortableChildCascadeId: "c2" });',
      '  assert(abortBtn.hidden === false && abortBtn.disabled === false, "new alert must render enabled abortBtn");',
      '  abortBtn.click();',
      '  await new Promise((r) => setTimeout(r, 50));',
      '  assert(abortCalls === 3 && abortBtn.disabled === true && alertEl._agLsAbortReverifyTimer !== null, "third abort must start timer");',
      '  assert(dismissLsHealthAlertBanner(document) === true, "dismiss must succeed");',
      '  assert(alertEl.hidden === true && alertEl._agLsAbortReverifyTimer === null && abortBtn.disabled === false, "dismiss must clear timer and reset button");',
      '  assert(restartBtn !== null, "restartBtn present");',
      '  document.body.textContent = "PASS";',
      '})().catch((e) => { document.body.textContent = "ERR:" + (e && e.stack ? e.stack : String(e)); });',
      '</script></body>'
    ].join('\n');
    fs.writeFileSync(htmlFile, html, 'utf8');
    const dom = execFileSync(
      browser,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-gpu',
        '--no-proxy-server',
        `--user-data-dir=${path.join(tmpDir, 'prof')}`,
        '--virtual-time-budget=20000',
        '--dump-dom',
        pathToFileURL(htmlFile).href
      ],
      { encoding: 'utf8', timeout: 25000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const bodyText = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/)?.[1]?.trim();
    assert.equal(bodyText, 'PASS');
  }
);

test('4-way bridge route parity, IDE exclude fence, and zero ordinary JS comments in probe, controller, and regression test', () => {
  const installerSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'modular-installer.js'), 'utf8');
  const liveHostSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib', 'live-host.js'), 'utf8');
  const sidecarSrc = fs.readFileSync(path.join(ROOT_DIR, 'sidecars', 'panel', 'main.mjs'), 'utf8');
  const transportSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'host-transport.js'),
    'utf8'
  );
  const uiFeedbackSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'ui-feedback.js'),
    'utf8'
  );
  const mainRendererSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'renderer', 'main.js'),
    'utf8'
  );

  assert.ok(installerSrc.includes('context-meter:abort-stalled-subagent'));
  assert.ok(installerSrc.includes('context-meter:ls-health-alert-action'));
  assert.ok(liveHostSrc.includes("'/abort-stalled-subagent'"));
  assert.ok(liveHostSrc.includes("'/ls-health-alert-action'"));
  assert.ok(sidecarSrc.includes("'/abort-stalled-subagent'"));
  assert.ok(sidecarSrc.includes("'/ls-health-alert-action'"));
  assert.ok(transportSrc.includes("'/abort-stalled-subagent': 'enhance'"));
  assert.ok(transportSrc.includes("'/ls-health-alert-action': 'enhance'"));

  const getAllowMatch = sidecarSrc.match(
    /const\s+GET_ALLOWED_PATHS\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/
  );
  if (getAllowMatch) {
    assert.equal(getAllowMatch[1].includes('abort-stalled-subagent'), false);
    assert.equal(getAllowMatch[1].includes('ls-health-alert-action'), false);
  }

  const uiExcludedBlocks = Array.from(
    uiFeedbackSrc.matchAll(
      /@ag-ide-exclude-start:ls-health-watchdog-ui([\s\S]*?)@ag-ide-exclude-end:ls-health-watchdog-ui/g
    )
  )
    .map((m) => m[1])
    .join('\n');
  assert.ok(uiExcludedBlocks.length > 0);
  assert.ok(uiExcludedBlocks.includes('matchesDisplayedLsHealthAlert'));
  assert.ok(uiExcludedBlocks.includes('subagent_startup_stalled'));
  assert.ok(uiExcludedBlocks.includes('stalled_turn_ended_without_reply'));

  assert.ok(mainRendererSrc.includes('isTypingBurstActive'));
  assert.ok(mainRendererSrc.includes('ls_alert_focus_jump'));

  for (const rel of [
    'lib/ls-watchdog-probe.js',
    'src/renderer/ls-watchdog.js',
    'tests/meter-watchdog-rescue-v2.test.js'
  ]) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    const comments = scanOrdinaryCommentsLexical(src);
    assert.deepEqual(comments, [], `${rel} must contain zero ordinary JS comments`);
  }
});
