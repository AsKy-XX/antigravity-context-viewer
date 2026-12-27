'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const localApi = require('../lib/local-api');
const collector = require('../lib/meter-collector');
const batchMod = require('../lib/meter-session-batch');
const storageStats = require('../lib/meter-session-storage-stats');
const lifecycleMod = require('../lib/session-lifecycle-service');
const bookmarksMod = require('../lib/meter-session-bookmarks');
const storageUi = require('../src/renderer/session-storage-ui');
const sidebarRecent = require('../src/renderer/sidebar-recent');
const sidebarStatus = require('../src/renderer/sidebar-status');
const batchUi = require('../src/renderer/session-batch-manager');

const CID_1 = '11111111-1111-4111-8111-111111111111';
const CID_2 = '22222222-2222-4222-8222-222222222222';
const CID_3 = '33333333-3333-4333-8333-333333333333';

function mkTmpDir(t, prefix = 'acv-p13-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  return dir;
}

function seedSessionFiles(appDataDir, cid, opts = {}) {
  const brainDir = path.join(appDataDir, 'brain', cid);
  const convDir = path.join(appDataDir, 'conversations');
  const annDir = path.join(appDataDir, 'annotations');
  const impDir = path.join(appDataDir, 'implicit');
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(annDir, { recursive: true });
  fs.mkdirSync(impDir, { recursive: true });

  const oldDate = new Date(Date.now() - Number(opts.ageDays ?? 30) * 86400 * 1000);

  if (opts.noBrainDir !== true) {
    fs.mkdirSync(brainDir, { recursive: true });
    const transcript = path.join(brainDir, 'transcript.jsonl');
    fs.writeFileSync(
      transcript,
      opts.transcriptContent || `{"cid":"${cid}","role":"user","text":"hello"}\n`,
      'utf8'
    );
    fs.utimesSync(transcript, oldDate, oldDate);
    if (opts.stepBytes > 0) {
      const sysGenDir = path.join(brainDir, '.system_generated');
      const stepsDir = path.join(sysGenDir, 'steps');
      const logsDir = path.join(stepsDir, '1');
      fs.mkdirSync(logsDir, { recursive: true });
      const logFile = path.join(logsDir, 'output.txt');
      fs.writeFileSync(logFile, 'x'.repeat(opts.stepBytes), 'utf8');
      fs.utimesSync(logFile, oldDate, oldDate);
      fs.utimesSync(logsDir, oldDate, oldDate);
      fs.utimesSync(stepsDir, oldDate, oldDate);
      fs.utimesSync(sysGenDir, oldDate, oldDate);
    }
    fs.utimesSync(brainDir, oldDate, oldDate);
  }

  const pbFile = path.join(convDir, `${cid}.pb`);
  const sqliteFile = path.join(convDir, `${cid}.sqlite`);
  const annFile = path.join(annDir, `${cid}.pbtxt`);
  if (opts.noPb !== true) {
    fs.writeFileSync(pbFile, opts.pbContent || `PB_DATA_${cid}`, 'utf8');
    fs.utimesSync(pbFile, oldDate, oldDate);
  }
  if (opts.withSqlite) {
    fs.writeFileSync(sqliteFile, `SQLITE_${cid}`, 'utf8');
    fs.utimesSync(sqliteFile, oldDate, oldDate);
  }
  if (opts.annContent !== null) {
    fs.writeFileSync(
      annFile,
      opts.annContent || `title: "Session ${cid.slice(0, 4)}"\narchived: false\n`,
      'utf8'
    );
    fs.utimesSync(annFile, oldDate, oldDate);
  }
  return { brainDir, pbFile, sqliteFile, annFile };
}

function createRichMiniDom() {
  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {
        setProperty(k, v) {
          this[k] = String(v);
        }
      };
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.type = '';
      this.name = '';
      this.placeholder = '';
      this.tabIndex = 0;
      this.clientHeight = 0;
      this.clientWidth = 960;
      this.scrollTop = 0;
      this._textContent = '';
      this._innerHTML = '';
      this.isConnected = false;
      this.classList = {
        _set: new Set(),
        add: (...names) => {
          for (const n of names) if (n) this.classList._set.add(n);
          this.attributes.set('class', Array.from(this.classList._set).join(' '));
        },
        remove: (...names) => {
          for (const n of names) this.classList._set.delete(n);
          this.attributes.set('class', Array.from(this.classList._set).join(' '));
        },
        toggle: (name, force) => {
          const next = force === undefined ? !this.classList._set.has(name) : Boolean(force);
          if (next) this.classList._set.add(name);
          else this.classList._set.delete(name);
          this.attributes.set('class', Array.from(this.classList._set).join(' '));
          return next;
        },
        contains: (n) => this.classList._set.has(n)
      };
    }
    get id() {
      return this.attributes.get('id') || '';
    }
    set id(v) {
      this.attributes.set('id', String(v || ''));
    }
    get className() {
      return this.attributes.get('class') || '';
    }
    set className(v) {
      this.classList._set = new Set(
        String(v || '')
          .split(/\s+/)
          .filter(Boolean)
      );
      this.attributes.set('class', String(v || ''));
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get childNodes() {
      return this.children;
    }
    get nextElementSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 ? this.parentElement.children[i + 1] || null : null;
    }
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i > 0 ? this.parentElement.children[i - 1] || null : null;
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
    }
    get innerHTML() {
      return this._innerHTML || this.textContent;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      this._textContent = '';
      const matches = this._innerHTML.matchAll(/<span([^>]*)>([\s\S]*?)<\/span>/g);
      for (const m of matches) {
        const sp = new MiniElement('span', this.ownerDocument);
        const cm = (m[1] || '').match(/class="([^"]+)"/);
        if (cm) sp.className = cm[1];
        sp._textContent = (m[2] || '').replace(/<[^>]+>/g, '');
        this.appendChild(sp);
      }
    }
    _markConnected(flag) {
      this.isConnected = flag;
      for (const ch of this.children) ch._markConnected(flag);
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = this;
      child.parentNode = this;
      this.children.push(child);
      child._markConnected(this.isConnected);
      return child;
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentElement) child.parentElement.removeChild(child);
      child.parentElement = this;
      child.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      child._markConnected(this.isConnected);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentElement = null;
        child.parentNode = null;
        child._markConnected(false);
      }
      return child;
    }
    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attributes.set(key, val);
      if (key === 'class') this.className = val;
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    getBoundingClientRect() {
      return {
        left: 0,
        top: 0,
        width: this.clientWidth || 960,
        height: this.clientHeight || 600,
        right: this.clientWidth || 960,
        bottom: this.clientHeight || 600
      };
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const event = {
        target: this,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        ...(ev || {})
      };
      for (const fn of Array.from(this.listeners.get(event.type) || [])) fn(event);
      return !event.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    matches(selector) {
      const s = String(selector || '').trim();
      if (!s) return false;
      if (s.includes(',')) return s.split(',').some((p) => this.matches(p));
      if (s === 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') {
        if (this.hidden || this.disabled) return false;
        const tag = this.tagName;
        if (['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(tag)) return true;
        const ti = this.getAttribute('tabindex');
        return ti !== null && ti !== '-1';
      }
      let rest = s;
      // Handle :not([disabled]) / :not([hidden])
      if (rest.includes(':not([disabled])')) {
        if (this.disabled) return false;
        rest = rest.replace(/:not\(\[disabled\]\)/g, '');
      }
      if (rest.includes(':not([hidden])')) {
        if (this.hidden) return false;
        rest = rest.replace(/:not\(\[hidden\]\)/g, '');
      }
      if (rest.includes(':not([tabindex="-1"])')) {
        if (this.getAttribute('tabindex') === '-1') return false;
        rest = rest.replace(/:not\(\[tabindex="-1"\]\)/g, '');
      }
      // Attribute selectors
      const attrMatches = Array.from(rest.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g));
      for (const am of attrMatches) {
        const ak = am[1].trim();
        const av = am[2];
        if (av === undefined) {
          if (!this.attributes.has(ak) && !(ak === 'href' && this.href)) return false;
        } else {
          if (this.getAttribute(ak) !== av) return false;
        }
      }
      rest = rest.replace(/\[[^\]]+\]/g, '');
      // ID selector
      const idM = rest.match(/#([a-zA-Z0-9_-]+)/);
      if (idM) {
        if (this.id !== idM[1]) return false;
        rest = rest.replace(/#[a-zA-Z0-9_-]+/g, '');
      }
      // Class selectors
      const clsMatches = Array.from(rest.matchAll(/\.([a-zA-Z0-9_-]+)/g));
      for (const cm of clsMatches) {
        if (!this.classList.contains(cm[1])) return false;
      }
      rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '').trim();
      if (rest && rest !== '*') {
        if (this.tagName !== rest.toUpperCase()) return false;
      }
      return true;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const doc = {
    activeElement: null,
    listeners: new Map(),
    createElement(tag) {
      return new MiniElement(tag, doc);
    },
    createDocumentFragment() {
      const frag = new MiniElement('#fragment', doc);
      return frag;
    },
    getElementById(id) {
      const find = (node) => {
        if (!node) return null;
        if (node.id === id) return node;
        for (const ch of node.children || []) {
          const hit = find(ch);
          if (hit) return hit;
        }
        return null;
      };
      return find(doc.documentElement);
    },
    querySelector(sel) {
      return doc.documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return doc.documentElement.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const event = {
        target: doc.activeElement || doc.body,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        ...(ev || {})
      };
      for (const fn of Array.from(this.listeners.get(event.type) || [])) fn(event);
      return !event.defaultPrevented;
    }
  };
  doc.documentElement = new MiniElement('html', doc);
  doc.head = new MiniElement('head', doc);
  doc.body = new MiniElement('body', doc);
  doc.documentElement.isConnected = true;
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const winListeners = new Map();
  const storageMap = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => {
        storageMap.set(k, String(v));
      },
      removeItem: (k) => {
        storageMap.delete(k);
      },
      key: (i) => Array.from(storageMap.keys())[i] ?? null,
      get length() {
        return storageMap.size;
      }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    MutationObserver: class FakeMutationObserver {
      constructor(cb) {
        this._cb = cb;
        this.observing = false;
      }
      observe() {
        this.observing = true;
      }
      disconnect() {
        this.observing = false;
      }
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setTimeout,
    clearTimeout,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(winListeners.get(ev.type) || [])) fn(ev);
      return true;
    },
    _listenerCount(type) {
      return winListeners.get(type)?.size || 0;
    },
    _storageMap: storageMap
  };
  doc.defaultView = win;
  return { doc, win, MiniElement };
}

// =============================================================================
// PHASE 1: Security & Contract Bug Fixes (P0/P1)
// =============================================================================

test('P1-01 local-api: callConversationRead is strictly read-only, callQuotaAutoStart excludes UpdateConversation, and 404 on mutating RPC never mutates service prefix or replays', async () => {
  const calls = [];
  let list404Once = true;

  const sessionFetch = async (url, init) => {
    if (String(url).endsWith('/')) {
      return {
        ok: true,
        status: 200,
        text: async () => '<script>window.__APP_CONFIG__ = {"csrfToken":"test-csrf"};</script>'
      };
    }
    calls.push({ url, body: init?.body });
    // Simulate normal 404 "conversation not found" on UpdateConversation / DeleteConversation
    if (url.endsWith('/UpdateConversation') || url.endsWith('/DeleteConversation')) {
      return { ok: false, status: 404, text: async () => '{"code":"not_found"}' };
    }
    if (url.endsWith('/product.v1.ConversationService/ListConversations') && list404Once) {
      list404Once = false;
      return { ok: false, status: 404, text: async () => '{}' };
    }
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };

  const client = await localApi.connectOrigin('http://127.0.0.1:41234', null, null, {
    csrfToken: 'test-csrf',
    sessionFetch
  });

  // 1) callConversationRead rejects all write methods
  for (const m of ['CreateConversation', 'UpdateConversation', 'DeleteConversation']) {
    await assert.rejects(() => client.callConversationRead(m, {}), /unsupported_quota_method/);
  }
  // Allows read-only methods
  await client.callConversationRead('GetConversation', { conversationId: CID_1 });

  // 2) callQuotaAutoStart excludes UpdateConversation
  await assert.rejects(
    () => client.callQuotaAutoStart('UpdateConversation', {}),
    /unsupported_quota_method/
  );

  // 3) Create fresh client where service is NOT yet negotiated, verify 404 on UpdateConversation / DeleteConversation
  // does NOT mutate conversationService or replay to jetski.product.v1.ConversationService
  calls.length = 0;
  const freshClient = await localApi.connectOrigin('http://127.0.0.1:41234', null, null, {
    csrfToken: 'test-csrf',
    sessionFetch
  });
  await assert.rejects(
    () => freshClient.callConversationService('UpdateConversation', { conversationId: CID_1 }),
    /quota_rpc_failed/
  );
  assert.equal(calls.length, 1, '404 on UpdateConversation must NOT replay to fallback service');
  assert.ok(calls[0].url.includes('/product.v1.ConversationService/UpdateConversation'));

  await assert.rejects(
    () => freshClient.callConversationService('DeleteConversation', { conversationId: CID_1 }),
    /quota_rpc_failed/
  );
  assert.equal(calls.length, 2, '404 on DeleteConversation must NOT replay to fallback service');
  assert.ok(calls[1].url.includes('/product.v1.ConversationService/DeleteConversation'));

  // 4) Idempotent ListConversations before negotiation MAY fall back once on 404
  list404Once = true;
  calls.length = 0;
  await freshClient.callConversationRead('ListConversations', {});
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes('/product.v1.ConversationService/ListConversations'));
  assert.ok(calls[1].url.includes('/jetski.product.v1.ConversationService/ListConversations'));
});

test('P1-02 meter-session-batch: companion symlink rejection, atomic temp+rename restore, companion-only rollback, stateful token replay/TTL/sender/mode/TOCTOU, and issue_token disabled in prod', async (t) => {
  const root = mkTmpDir(t, 'acv-p1-batch-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  seedSessionFiles(appDataDir, CID_1, { withSqlite: true });

  // 1) collectSessionCompanionFilesSync is exported and collects .pb + .sqlite + .pbtxt
  const compFiles = batchMod.collectSessionCompanionFilesSync(CID_1, appDataDir, fs);
  assert.ok(compFiles.length >= 3, `expected >= 3 companion files, got ${compFiles.length}`);
  assert.ok(compFiles.some((f) => f.relPath === `conversations/${CID_1}.pb`));
  assert.ok(compFiles.some((f) => f.relPath === `conversations/${CID_1}.sqlite`));
  assert.ok(compFiles.some((f) => f.relPath === `annotations/${CID_1}.pbtxt`));

  // 2) Symlink chain rejection on assertAuthorizedCompanionOriginalPath & assertSafeCompanionBackupPath via mocked lstatSync
  const symFs = {
    ...fs,
    lstatSync(p) {
      if (String(p).endsWith(`${CID_1}.pb`) || String(p).endsWith('conversations')) {
        return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false };
      }
      return fs.lstatSync(p);
    }
  };
  assert.throws(
    () =>
      batchMod.assertAuthorizedCompanionOriginalPath(
        appDataDir,
        `conversations/${CID_1}.pb`,
        path.join(appDataDir, 'conversations', `${CID_1}.pb`),
        { appDataDirs: [appDataDir] },
        symFs
      ),
    (err) =>
      err && /SYMLINK_BLOCKED|SYMLINK_PATH_BLOCKED|FORBIDDEN/.test(String(err.code || err.message))
  );
  const backupRoot = path.join(stateDir, 'session_batch_backups', 'btx_test');
  const backupRel = `companion/${CID_1}/conversations/${CID_1}.pb`;
  const backupFile = path.join(backupRoot, backupRel);
  fs.mkdirSync(path.dirname(backupFile), { recursive: true });
  fs.writeFileSync(backupFile, 'backup', 'utf8');
  assert.throws(
    () => batchMod.assertSafeCompanionBackupPath(backupRoot, backupRel, symFs),
    (err) => err && /SYMLINK_BLOCKED|SYMLINK_PATH_BLOCKED/.test(String(err.code || err.message))
  );

  // 3) Companion-only (existedOnDisk === false, no brain/<cid>) rollback on fault during delete
  seedSessionFiles(appDataDir, CID_2, {
    noBrainDir: true,
    pbContent: 'COMPANION_ONLY_KEEP',
    annContent: 'title:"keep"\n'
  });
  const comp2Pb = path.join(appDataDir, 'conversations', `${CID_2}.pb`);
  const comp2Ann = path.join(appDataDir, 'annotations', `${CID_2}.pbtxt`);
  let rmCount = 0;
  const faultDeleteFs = {
    ...fs,
    rmSync(p, opts) {
      if (
        String(p).includes(CID_2) &&
        (String(p).endsWith('.pb') || String(p).endsWith('.pbtxt'))
      ) {
        rmCount++;
        if (rmCount === 2) {
          const err = new Error('Simulated mid-delete EBUSY');
          err.code = 'EBUSY';
          throw err;
        }
      }
      return fs.rmSync(p, opts);
    }
  };
  const tok2 = batchMod.issueBatchConfirmToken({ action: 'delete', sessionIds: [CID_2] });
  const faultDelRes = batchMod.batchDeleteSessionsWithBackup(
    { sessionIds: [CID_2], confirmed: true, confirmToken: tok2 },
    { appDataDir, stateDir, fs: faultDeleteFs }
  );
  assert.equal(faultDelRes.ok, false);
  assert.equal(
    fs.existsSync(comp2Pb),
    true,
    'rolled-back companion .pb must still exist after companion-only delete failure'
  );
  assert.equal(fs.readFileSync(comp2Pb, 'utf8'), 'COMPANION_ONLY_KEEP');
  assert.equal(fs.existsSync(comp2Ann), true);

  // 4) Stateful capability token: single-use replay, TTL, senderKey, mode separation, TOCTOU fingerprint
  const fp1 = batchMod.computeSessionCoreFingerprintsSync([CID_1], [appDataDir], fs);
  const now0 = 1_700_000_000_000;
  const cap = batchMod.issueStatefulConfirmToken({
    action: 'delete_vault',
    sessionIds: [CID_1],
    senderKey: 'ipc:10',
    fileFingerprints: fp1,
    nowMs: now0
  });
  assert.ok(String(cap).startsWith('agcap_v2_'));

  // Wrong senderKey rejected (without consuming)
  const badSender = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: cap },
    {
      action: 'delete_vault',
      sessionIds: [CID_1],
      senderKey: 'ipc:99',
      currentFingerprints: fp1,
      nowMs: now0 + 1000
    }
  );
  assert.equal(badSender.ok, false);
  assert.equal(badSender.code, 'CONFIRM_TOKEN_MISMATCH');

  // Wrong mode/action (delete_vault token used for delete_permanent) rejected
  const badMode = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: cap },
    {
      action: 'delete_permanent',
      sessionIds: [CID_1],
      senderKey: 'ipc:10',
      currentFingerprints: fp1,
      nowMs: now0 + 1000
    }
  );
  assert.equal(badMode.ok, false);
  assert.equal(badMode.code, 'CONFIRM_TOKEN_MISMATCH');

  // TOCTOU: core file fingerprint changed -> rejected
  const mutatedFp = { [CID_1]: `${fp1[CID_1] || 'none'}::mutated` };
  const badFp = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: cap },
    {
      action: 'delete_vault',
      sessionIds: [CID_1],
      senderKey: 'ipc:10',
      currentFingerprints: mutatedFp,
      nowMs: now0 + 1000
    }
  );
  assert.equal(badFp.ok, false);
  assert.equal(badFp.code, 'TOCTOU_FILE_MODIFIED');

  // Valid consume succeeds once, then replay fails
  const okConsume = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: cap },
    {
      action: 'delete_vault',
      sessionIds: [CID_1],
      senderKey: 'ipc:10',
      currentFingerprints: fp1,
      nowMs: now0 + 2000
    }
  );
  assert.equal(okConsume.ok, true);

  const replay = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: cap },
    {
      action: 'delete_vault',
      sessionIds: [CID_1],
      senderKey: 'ipc:10',
      currentFingerprints: fp1,
      nowMs: now0 + 3000
    }
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'CONFIRM_TOKEN_REPLAYED');

  // Expired token (> 5 min TTL) fails
  const expCap = batchMod.issueStatefulConfirmToken({
    action: 'delete_permanent',
    sessionIds: [CID_1],
    senderKey: 'ipc:10',
    nowMs: now0
  });
  const expRes = batchMod.verifyAndConsumeStatefulConfirmToken(
    { confirmed: true, confirmToken: expCap },
    {
      action: 'delete_permanent',
      sessionIds: [CID_1],
      senderKey: 'ipc:10',
      nowMs: now0 + 6 * 60 * 1000
    }
  );
  assert.equal(expRes.ok, false);
  assert.equal(expRes.code, 'CONFIRM_TOKEN_EXPIRED');

  // 5) Permanent delete enforces permanentPhrase === 'DELETE' when permanentConfirmed is used without bypass
  const permCap = batchMod.issueStatefulConfirmToken({
    action: 'delete_permanent',
    sessionIds: [CID_1],
    senderKey: 'ipc:10',
    fileFingerprints: fp1
  });
  const noPhrase = batchMod.batchDeleteSessionsWithBackup(
    {
      sessionIds: [CID_1],
      confirmed: true,
      confirmToken: permCap,
      skipBackup: true,
      permanentConfirmed: true,
      permanentPhrase: 'WRONG',
      senderKey: 'ipc:10',
      requirePermanentPhrase: true
    },
    { appDataDir, stateDir }
  );
  assert.equal(noPhrase.ok, false);
  assert.equal(noPhrase.code, 'PERMANENT_PHRASE_REQUIRED');

  // 6) issue_token action is blocked in production mode (no AG_METER_TEST_MODE / NODE_TEST_CONTEXT)
  const prevTestMode = process.env.AG_METER_TEST_MODE;
  const prevNodeTestCtx = process.env.NODE_TEST_CONTEXT;
  delete process.env.AG_METER_TEST_MODE;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const prodRes = await batchMod.dispatchSessionBatchAction(
      { action: 'issue_token', confirmAction: 'delete', sessionIds: [CID_1] },
      {
        appDataDir: path.join(os.homedir(), '.gemini', 'antigravity'),
        stateDir: path.join(os.homedir(), '.antigravity-context-meter-prod-check')
      }
    );
    assert.equal(prodRes.ok, false);
    assert.equal(prodRes.code, 'ISSUE_TOKEN_DISABLED');
  } finally {
    if (prevTestMode !== undefined) process.env.AG_METER_TEST_MODE = prevTestMode;
    if (prevNodeTestCtx !== undefined) process.env.NODE_TEST_CONTEXT = prevNodeTestCtx;
  }

  // 7) Atomic companion restore: corrupted backup checksum fails cleanly WITHOUT truncating existing destination file
  seedSessionFiles(appDataDir, CID_3, { pbContent: 'ORIGINAL_PB_V1' });
  const tok3 = batchMod.issueBatchConfirmToken({ action: 'delete', sessionIds: [CID_3] });
  const del3 = batchMod.batchDeleteSessionsWithBackup(
    { sessionIds: [CID_3], confirmed: true, confirmToken: tok3 },
    { appDataDir, stateDir }
  );
  assert.equal(del3.ok, true);
  assert.ok(
    Number(del3.companionFileCount) >= 2,
    'batchDeleteSessionsWithBackup must return companionFileCount'
  );

  // Re-create a newer file at destination and tamper backup companion file to force SHA-256 verification failure during restore
  const destPb3 = path.join(appDataDir, 'conversations', `${CID_3}.pb`);
  fs.writeFileSync(destPb3, 'CURRENT_LIVE_DATA_DO_NOT_TRUNCATE', 'utf8');
  const backupPb3 = path.join(
    stateDir,
    'session_batch_backups',
    del3.txId,
    'companion',
    CID_3,
    'conversations',
    `${CID_3}.pb`
  );
  fs.writeFileSync(backupPb3, 'TAMPERED_CORRUPT_BACKUP', 'utf8');

  const undoCorrupt = batchMod.undoBatchTransaction(del3.txId, { appDataDir, stateDir });
  assert.equal(undoCorrupt.ok, false, 'tampered companion backup must fail integrity verification');
  assert.equal(
    fs.readFileSync(destPb3, 'utf8'),
    'CURRENT_LIVE_DATA_DO_NOT_TRUNCATE',
    'failed atomic companion restore must NOT truncate destination file'
  );
});

test('P1-03 meter-session-storage-stats: previewDelete companion count, skipRunning does NOT wipe running drafts/bookmarks, restoreDeleted reads restoredIds, fail-closed vault lock & openSessionDir symlink checks, payload sanitization', async (t) => {
  const root = mkTmpDir(t, 'acv-p1-storage-');
  const appDataDir = path.join(root, 'app');
  const draftsHome = path.join(root, 'drafts-home');
  const stateRoot = path.join(root, 'state');
  fs.mkdirSync(draftsHome, { recursive: true });
  fs.mkdirSync(stateRoot, { recursive: true });

  seedSessionFiles(appDataDir, CID_1, { stepBytes: 4096 });
  seedSessionFiles(appDataDir, CID_2, { stepBytes: 4096 });

  // Enable composer draft persistence in appDataDir and seed drafts & bookmarks for BOTH CID_1 (running) and CID_2 (deletable)
  fs.writeFileSync(
    path.join(appDataDir, 'custom_plan_v1.json'),
    JSON.stringify({
      uiPreferences: {
        composerDraftPersistenceEnabled: true,
        composerDraftPolicy: {
          autoSaveSeconds: 15,
          maxAgeDays: 7,
          maxEntries: 40,
          maxMiB: 256,
          includeAttachments: true
        }
      }
    }),
    'utf8'
  );
  const nowDraft = Date.now() - 1000;
  collector.handleComposerDraftsAction(
    { action: 'save', scopeKey: CID_1, text: 'RUNNING_DRAFT_MUST_SURVIVE', updatedAt: nowDraft },
    { agDir: appDataDir, nowMs: nowDraft }
  );
  collector.handleComposerDraftsAction(
    { action: 'save', scopeKey: CID_2, text: 'DELETABLE_DRAFT', updatedAt: nowDraft },
    { agDir: appDataDir, nowMs: nowDraft }
  );
  assert.equal(
    collector.loadComposerDraftsStore(appDataDir).entries[CID_1]?.text,
    'RUNNING_DRAFT_MUST_SURVIVE',
    'sanity: CID_1 draft seeded'
  );
  const bmAdd1 = bookmarksMod.dispatchSessionBookmarksAction(
    {
      action: 'add',
      bookmark: {
        id: `${CID_1}::turn::0`,
        cascadeId: CID_1,
        turnIndex: 0,
        preview: 'Running BM',
        createdAt: nowDraft
      }
    },
    { stateDir: stateRoot }
  );
  const bmAdd2 = bookmarksMod.dispatchSessionBookmarksAction(
    {
      action: 'add',
      bookmark: {
        id: `${CID_2}::turn::0`,
        cascadeId: CID_2,
        turnIndex: 0,
        preview: 'Deletable BM',
        createdAt: nowDraft
      }
    },
    { stateDir: stateRoot }
  );
  assert.equal(bmAdd1.ok, true, 'sanity: CID_1 bookmark added');
  assert.equal(bmAdd2.ok, true, 'sanity: CID_2 bookmark added');

  const scanner = storageStats.createSessionStorageScanner({
    appDataDir,
    stateDir: stateRoot,
    bookmarksOptions: { stateDir: stateRoot },
    discoverActiveSessionsAsync: async () => ({ ok: true, activeIds: new Set([CID_1]) })
  });

  // 1) previewDeleteSessions reports accurate companionFileCount (> 0) and issues stateful tokens
  const preview = await scanner.dispatchStorageCleanupAction({
    action: 'previewDeleteSessions',
    sessionIds: [CID_1, CID_2],
    mode: 'vault',
    senderKey: 'ipc:42'
  });
  assert.equal(preview.ok, true);
  assert.ok(
    preview.companionFileCount >= 2,
    `companionFileCount must be >= 2 (reversed args bug fixed), got ${preview.companionFileCount}`
  );
  assert.ok(String(preview.vaultConfirmToken || '').startsWith('agcap_v2_'));
  assert.ok(String(preview.permanentConfirmToken || '').startsWith('agcap_v2_'));

  // 2) deleteSessions with skipRunning: true deletes ONLY CID_2 and preserves CID_1's drafts & bookmarks!
  const delRes = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    sessionIds: [CID_1, CID_2],
    runningSessionIds: [CID_1],
    mode: 'vault',
    skipRunning: true,
    confirmed: true,
    confirmToken: preview.vaultConfirmToken,
    senderKey: 'ipc:42'
  });
  assert.equal(delRes.ok, true);
  assert.deepEqual(delRes.deletedIds, [CID_2]);
  assert.ok(delRes.blockedRunningIds.includes(CID_1));

  // CRITICAL ASSERTION: CID_1 draft & bookmark survived! CID_2 draft & bookmark reclaimed!
  const draftsAfter = collector.loadComposerDraftsStore(appDataDir);
  assert.equal(
    draftsAfter.entries[CID_1]?.text,
    'RUNNING_DRAFT_MUST_SURVIVE',
    'running session draft MUST NOT be wiped'
  );
  assert.equal(draftsAfter.entries[CID_2], undefined, 'deleted session draft should be reclaimed');
  const bmsAfter =
    bookmarksMod.readSessionBookmarksStoreSync({ stateDir: stateRoot }).store?.bookmarks || [];
  assert.ok(
    bmsAfter.some((b) => b.cascadeId === CID_1),
    'running session bookmark MUST NOT be wiped'
  );
  assert.ok(
    !bmsAfter.some((b) => b.cascadeId === CID_2),
    'deleted session bookmark should be reclaimed'
  );

  // 3) restoreDeletedSessions reads undoRes.restoredIds & auto-restores linked drafts + bookmarks + bytes
  const restoreRes = await scanner.dispatchStorageCleanupAction({
    action: 'restoreDeletedSessions',
    txId: delRes.txId
  });
  assert.equal(restoreRes.ok, true);
  assert.deepEqual(restoreRes.restoredIds, [CID_2]);
  assert.ok(Number(restoreRes.restoredBytes) > 0, 'restoredBytes must be reported');
  assert.ok(Number(restoreRes.restoredFileCount) > 0, 'restoredFileCount must be reported');
  const draftsRestored = collector.loadComposerDraftsStore(appDataDir);
  assert.equal(
    draftsRestored.entries[CID_2]?.text,
    'DELETABLE_DRAFT',
    'linked composer draft must be restored'
  );
  const bmsRestored =
    bookmarksMod.readSessionBookmarksStoreSync({ stateDir: stateRoot }).store?.bookmarks || [];
  assert.ok(
    bmsRestored.some((b) => b.cascadeId === CID_2),
    'linked bookmark must be restored'
  );

  // 4) acquireVaultOperationLock fail-closed on symlink parent & missing dir (createVaultDir: false)
  const missingVault = path.join(root, 'never-created-parent', 'vault');
  const missingLock = await storageStats.acquireVaultOperationLock(
    fs.promises,
    missingVault,
    { op: 'reclaim' },
    { createVaultDir: false }
  );
  assert.equal(missingLock.acquired, false);
  assert.equal(missingLock.errorCode, 'VAULT_DIR_MISSING');

  const symFsp = {
    ...fs.promises,
    async lstat(p) {
      if (
        String(p) === path.dirname(missingVault) ||
        String(p) === missingVault ||
        String(p) === root
      ) {
        return { isSymbolicLink: () => true, isDirectory: () => false };
      }
      return fs.promises.lstat(p);
    }
  };
  const symLock = await storageStats.acquireVaultOperationLock(
    symFsp,
    missingVault,
    { op: 'reclaim' },
    { createVaultDir: true }
  );
  assert.equal(symLock.acquired, false);
  assert.equal(symLock.errorCode, 'SYMLINK_PATH_BLOCKED');

  // 5) openSessionDirAction blocks symlink chains and pins realpath when clean
  const revealedCalls = [];
  const cleanRevealScanner = storageStats.createSessionStorageScanner({
    appDataDir,
    stateDir: stateRoot,
    revealFn: async (p, opts) => {
      revealedCalls.push({ p, opts });
      return { ok: true };
    }
  });
  const okOpen = await cleanRevealScanner.dispatchStorageCleanupAction({
    action: 'openSessionDir',
    conversationId: CID_1
  });
  assert.equal(okOpen.ok, true);
  assert.equal(revealedCalls.length, 1);
  assert.equal(
    revealedCalls[0].opts?.expectedRealPath,
    fs.realpathSync(path.join(appDataDir, 'brain', CID_1))
  );

  const symOpenScanner = storageStats.createSessionStorageScanner({
    appDataDir,
    stateDir: stateRoot,
    fs: {
      ...fs,
      promises: {
        ...fs.promises,
        async lstat(p) {
          if (String(p).endsWith(CID_1))
            return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p);
        }
      }
    },
    revealFn: async () => ({ ok: true })
  });
  const blockedOpen = await symOpenScanner.dispatchStorageCleanupAction({
    action: 'openSessionDir',
    conversationId: CID_1
  });
  assert.equal(blockedOpen.ok, false);
  assert.equal(blockedOpen.errorCode, 'SYMLINK_PATH_BLOCKED');

  // 6) sanitizeStorageRequestPayload strips privileged/test-only keys in production
  const prevTestMode = process.env.AG_METER_TEST_MODE;
  const prevNodeTestCtx2 = process.env.NODE_TEST_CONTEXT;
  delete process.env.AG_METER_TEST_MODE;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const clean = storageStats.sanitizeStorageRequestPayload({
      action: 'deleteSessions',
      sessionIds: [CID_1],
      skipActiveWriteCheck: true,
      nativeArchivedIds: [CID_1],
      nativeArchivedAuthoritative: true,
      skipFingerprintCheck: true,
      senderKey: 'spoofed',
      allowIssueTokenAction: true,
      quarantinedSessionIds: [CID_2],
      _vaultLockAlreadyHeld: true
    });
    assert.equal(clean.skipActiveWriteCheck, undefined);
    assert.equal(clean.nativeArchivedIds, undefined);
    assert.equal(clean.nativeArchivedAuthoritative, undefined);
    assert.equal(clean.skipFingerprintCheck, undefined);
    assert.equal(clean.senderKey, undefined);
    assert.equal(clean.allowIssueTokenAction, undefined);
    assert.equal(clean.quarantinedSessionIds, undefined);
    assert.equal(clean._vaultLockAlreadyHeld, undefined);
  } finally {
    if (prevTestMode !== undefined) process.env.AG_METER_TEST_MODE = prevTestMode;
    if (prevNodeTestCtx2 !== undefined) process.env.NODE_TEST_CONTEXT = prevNodeTestCtx2;
  }
});

test('P1-04 session-batch-manager: uses AGSidebarRecent/AGSidebarStatus globals, awaits draft drain waiters before delete, purges localStorage drafts & emits change event', async () => {
  const { doc, win } = createRichMiniDom();
  const prevRecent = globalThis.AGSidebarRecent;
  const prevStatus = globalThis.AGSidebarStatus;

  const recentServiceLookups = [];
  let batchMutatedEvent = null;
  globalThis.AGSidebarRecent = {
    resolveRecentHostServices: () => {
      recentServiceLookups.push('called');
      return { reduxStore: { getState: () => ({}), dispatch: () => {} } };
    }
  };
  globalThis.AGSidebarStatus = {
    normalizeStatus: (s) => s
  };
  win.addEventListener('ag-sidebar-batch-mutated', (ev) => {
    batchMutatedEvent = ev;
  });

  try {
    // Seed localStorage draft cache for CID_1 (real key: ag_composer_drafts_local_cache_v1)
    const draftCacheKey = 'ag_composer_drafts_local_cache_v1';
    win.localStorage.setItem(
      draftCacheKey,
      JSON.stringify({
        [CID_1]: { text: 'cached-draft-to-purge', updatedAt: Date.now() },
        [CID_2]: { text: 'other-session-draft-keep', updatedAt: Date.now() }
      })
    );

    const eventsOrder = [];
    let draftsChangedEvent = null;
    win.addEventListener('ag:composer-drafts-will-reclaim', (ev) => {
      eventsOrder.push('will-reclaim');
      assert.ok(Array.isArray(ev?.detail?.waiters), 'must pass waiters array for async drain');
      ev.detail.waiters.push(
        new Promise((resolve) =>
          setTimeout(() => {
            eventsOrder.push('waiter-resolved');
            resolve();
          }, 25)
        )
      );
    });
    win.addEventListener('ag:composer-drafts-changed', (ev) => {
      draftsChangedEvent = ev;
      eventsOrder.push('drafts-changed');
    });

    const mgr = batchUi.createSessionBatchController({
      document: doc,
      window: win,
      lang: 'zh-CN',
      getCurrentSessionId: () => CID_1,
      invokeBatchAction: async (req) => {
        if (req.action === 'preview') {
          return { ok: true, confirmToken: 'tok-test', sessionCount: 1, totalBytes: 1024 };
        }
        if (req.action === 'delete') {
          eventsOrder.push('delete-invoked');
          return {
            ok: true,
            txId: 'btx_1',
            deletedIds: [CID_1],
            deletedCount: 1,
            nativeSyncedCount: 1
          };
        }
        return { ok: true, state: { statuses: {}, tags: {}, archived: [], pinned: [] } };
      }
    });

    mgr.start();
    mgr.enterSelectionMode();
    mgr.selectSession(CID_1);
    await mgr.openConfirmDialog('delete');
    await mgr.submitConfirmedAction();

    assert.deepEqual(
      eventsOrder.slice(0, 3),
      ['will-reclaim', 'waiter-resolved', 'delete-invoked'],
      'delete RPC must wait for ag:composer-drafts-will-reclaim waiters to finish'
    );
    assert.ok(draftsChangedEvent, 'must emit ag:composer-drafts-changed after delete');

    const parsedDrafts = JSON.parse(win.localStorage.getItem(draftCacheKey) || '{}');
    assert.equal(
      parsedDrafts[CID_1],
      undefined,
      'deleted session draft must be purged from localStorage'
    );
    assert.equal(
      parsedDrafts[CID_2]?.text,
      'other-session-draft-keep',
      'other session draft must remain intact'
    );

    assert.ok(
      recentServiceLookups.length >= 1,
      'AGSidebarRecent global must be resolved (not broken __AGSidebarRecent)'
    );
    assert.ok(
      batchMutatedEvent && batchMutatedEvent.detail?.action === 'delete',
      'ag-sidebar-batch-mutated event must be dispatched for cross-surface sync'
    );
    mgr.dispose();
  } finally {
    if (prevRecent === undefined) delete globalThis.AGSidebarRecent;
    else globalThis.AGSidebarRecent = prevRecent;
    if (prevStatus === undefined) delete globalThis.AGSidebarStatus;
    else globalThis.AGSidebarStatus = prevStatus;
  }
});

// =============================================================================
// PHASE 2: Unified Coordinator, Quarantine vs Permanent LS-First, 5-Way Archive
// =============================================================================

test('P2-01 session-lifecycle-service: pooled client, >15 page pagination, SWR cache, safe RMW annotations, vault quarantine vs permanent LS-first teardown, emptyVault LS purge & delta broadcast', async (t) => {
  const root = mkTmpDir(t, 'acv-p2-life-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  const draftsHome = path.join(root, 'drafts');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(draftsHome, { recursive: true });

  seedSessionFiles(appDataDir, CID_1, {
    stepBytes: 2048,
    annContent: 'title: "Keep Title"\npinned: true\narchived: false\n'
  });
  seedSessionFiles(appDataDir, CID_2, {
    stepBytes: 2048,
    annContent: 'title: "Perm Target"\narchived: false\n'
  });
  collector.handleComposerDraftsAction(
    { action: 'save', scopeKey: CID_2, text: 'perm-draft', updatedAt: Date.now() - 1000 },
    { agDir: appDataDir }
  );

  // Fake pooled localApi with 18 pages of ListConversations (1,800 items) & RMW Get/Update/Delete
  let connectCount = 0;
  let listPageCalls = 0;
  const rpcLog = [];
  const remoteAnnotations = {
    [CID_1]: { title: 'Keep Title', pinned: true, unread: true, archived: false },
    [CID_2]: { title: 'Perm Target', archived: false }
  };

  const fakeLocalApi = {
    async connect() {
      connectCount++;
      const callConv = async (method, body = {}) => {
        rpcLog.push({ method, body });
        if (method === 'ListConversations') {
          listPageCalls++;
          const pageIdx = body.pageToken ? Number(body.pageToken) : 0;
          const conversations = [];
          for (let i = 0; i < 100; i++) {
            const idx = pageIdx * 100 + i;
            conversations.push({
              conversationId: `aaaa0000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
              annotations: { archived: idx === 1750 } // archived item on page 18 (> page 15!)
            });
          }
          return {
            conversations,
            nextPageToken: pageIdx < 17 ? String(pageIdx + 1) : ''
          };
        }
        if (method === 'GetConversation') {
          const cid = body.conversationId || body.cascadeId;
          return {
            conversation: {
              conversationId: cid,
              annotations: { ...(remoteAnnotations[cid] || {}) }
            }
          };
        }
        if (method === 'UpdateConversation') {
          const cid = body.conversationId || body.cascadeId;
          remoteAnnotations[cid] = { ...(body.annotations || {}) };
          return { ok: true };
        }
        if (method === 'DeleteConversation') {
          const cid = body.conversationId || body.cascadeId;
          delete remoteAnnotations[cid];
          return { ok: true };
        }
        return {};
      };
      return {
        callConversationRead: callConv,
        callConversationService: callConv
      };
    }
  };

  const deltas = [];
  const scanner = storageStats.createSessionStorageScanner({
    appDataDir,
    stateDir,
    draftsHomeDir: draftsHome,
    bookmarksOptions: { stateDir }
  });
  const service = lifecycleMod.createSessionLifecycleService({
    localApi: fakeLocalApi,
    storageMod: scanner,
    batchMod,
    forceInTest: true,
    onLifecycleDelta: (delta) => deltas.push(delta)
  });

  // 1) Pagination scans all 18 pages (> 15 cap) and finds item #1750; pooled client reused
  const archRes = await service.listNativeArchivedIds({ forceRefresh: true });
  assert.equal(archRes.ok, true);
  assert.equal(archRes.authoritative, true);
  assert.equal(listPageCalls, 18, 'must paginate beyond old page < 15 limit');
  assert.ok(archRes.archivedIds.includes('aaaa0000-0000-4000-8000-000000001750'));

  // Cached hit does not re-connect or re-fetch
  const cachedRes = await service.listNativeArchivedIds();
  assert.equal(cachedRes.cached, true);
  assert.equal(listPageCalls, 18);
  assert.equal(connectCount, 1, 'NativeConversationClientPool must reuse single connection');

  // 2) singleOnly: true skips listNativeArchivedIds completely
  const listBeforeSingle = listPageCalls;
  await service.handleSessionStorageStats({
    singleOnly: true,
    conversationId: CID_1,
    appDataDir,
    stateDir
  });
  assert.equal(listPageCalls, listBeforeSingle, 'singleOnly scan must skip listNativeArchivedIds');

  // 3) safeUpdateConversationAnnotations does GetConversation RMW preserving title/pinned/unread
  const rmw = await service.safeUpdateConversationAnnotations(CID_1, { archived: true });
  assert.equal(rmw.ok, true);
  assert.deepEqual(
    remoteAnnotations[CID_1],
    {
      title: 'Keep Title',
      pinned: true,
      unread: true,
      archived: true
    },
    'UpdateConversation must merge existing annotations and not wipe title/pinned/unread'
  );
  // Reset back to archived: false before vault delete test
  await service.safeUpdateConversationAnnotations(CID_1, { archived: false });

  // 4) Reversible Quarantine (mode: 'vault') must NOT call DeleteConversation, hides CID_1 from stats, and undo restores prevAnnotations
  rpcLog.length = 0;
  const pv1 = await service.handleSessionStorageReclaim(
    { action: 'previewDeleteSessions', sessionIds: [CID_1], mode: 'vault', appDataDir, stateDir },
    { senderKey: 'ipc:7' }
  );
  assert.equal(pv1.ok, true);
  const delVault = await service.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      sessionIds: [CID_1],
      mode: 'vault',
      confirmed: true,
      confirmToken: pv1.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:7' }
  );
  assert.equal(delVault.ok, true);
  assert.equal(
    rpcLog.some((r) => r.method === 'DeleteConversation'),
    false,
    'vault quarantine MUST NOT call irreversible DeleteConversation'
  );
  assert.equal(remoteAnnotations[CID_1]?.archived, true, 'vault quarantine archives session in LS');
  assert.equal(
    remoteAnnotations[CID_1]?.pinned,
    true,
    'vault quarantine preserves existing pinned annotation'
  );
  assert.equal(
    fs.existsSync(path.join(appDataDir, 'conversations', `${CID_1}.pb`)),
    true,
    'vault quarantine preserves live companion files under online LS'
  );

  // Quarantined session hidden from active storage stats
  const statsWhileQuarantined = await service.handleSessionStorageStats({
    appDataDir,
    stateDir,
    forceRescan: true
  });
  assert.ok(
    !statsWhileQuarantined.sessions.some((s) => s.conversationId === CID_1),
    'quarantined session must be hidden from active stats'
  );
  assert.ok(
    deltas.some((d) => d.type === 'delete' && d.mode === 'vault' && d.sessionIds.includes(CID_1))
  );

  // Undo restores prevAnnotations (archived: false, pinned: true) and removes quarantine
  const undoVault = await service.handleSessionStorageReclaim(
    { action: 'restoreDeletedSessions', txId: delVault.txId, appDataDir, stateDir },
    { senderKey: 'ipc:7' }
  );
  assert.equal(undoVault.ok, true);
  assert.equal(
    remoteAnnotations[CID_1]?.archived,
    false,
    'undo must restore prevAnnotations.archived = false'
  );
  assert.equal(
    remoteAnnotations[CID_1]?.pinned,
    true,
    'undo must preserve prevAnnotations.pinned = true'
  );

  const statsAfterUndo = await service.handleSessionStorageStats({
    appDataDir,
    stateDir,
    forceRescan: true
  });
  assert.ok(
    statsAfterUndo.sessions.some((s) => s.conversationId === CID_1),
    'restored session reappears in stats'
  );

  // 5) Irreversible Permanent Delete (mode: 'permanent') invokes LS-first DeleteConversation & skipVault: true
  rpcLog.length = 0;
  const pv2 = await service.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      sessionIds: [CID_2],
      mode: 'permanent',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:7' }
  );
  const delPerm = await service.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      sessionIds: [CID_2],
      mode: 'permanent',
      confirmed: true,
      permanentConfirmed: true,
      permanentPhrase: 'DELETE',
      confirmToken: pv2.permanentConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:7' }
  );
  assert.equal(delPerm.ok, true);
  assert.equal(
    rpcLog.some(
      (r) =>
        r.method === 'DeleteConversation' &&
        (r.body.conversationId === CID_2 || r.body.cascadeId === CID_2)
    ),
    true,
    'permanent delete must invoke LS DeleteConversation'
  );
  assert.equal(fs.existsSync(path.join(appDataDir, 'brain', CID_2)), false);
  assert.equal(fs.existsSync(path.join(appDataDir, 'conversations', `${CID_2}.pb`)), false);
  // No vault transaction left for permanent draft deletion
  const txAfterPerm = await scanner.listReclaimTransactions({ appDataDir, stateDir });
  assert.equal(
    txAfterPerm.some((tx) => tx.sessionIds?.includes(CID_2)),
    false,
    'permanent delete must pass skipVault: true and leave zero vault residue'
  );

  // 6) Re-quarantine CID_1 then emptyVault: must purge batch backups + call LS DeleteConversation for quarantined CID_1
  const pv3 = await service.handleSessionStorageReclaim(
    { action: 'previewDeleteSessions', sessionIds: [CID_1], mode: 'vault', appDataDir, stateDir },
    { senderKey: 'ipc:7' }
  );
  await service.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      sessionIds: [CID_1],
      mode: 'vault',
      confirmed: true,
      confirmToken: pv3.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:7' }
  );
  rpcLog.length = 0;
  const emptyRes = await service.handleSessionStorageReclaim(
    { action: 'emptyVault', confirmed: true, appDataDir, stateDir },
    { senderKey: 'ipc:7' }
  );
  assert.equal(emptyRes.ok, true);
  assert.equal(
    rpcLog.some(
      (r) =>
        r.method === 'DeleteConversation' &&
        (r.body.conversationId === CID_1 || r.body.cascadeId === CID_1)
    ),
    true,
    'emptyVault must permanently purge quarantined sessions via LS DeleteConversation'
  );
  const txAfterEmpty = await scanner.listReclaimTransactions({ appDataDir, stateDir });
  assert.equal(
    txAfterEmpty.filter((tx) => tx.restorable).length,
    0,
    'emptyVault must clear both storage vault and batch backups'
  );
});

test('P2-02 5-way archive consistency: quoted pbtxt title literal ignored, unarchive flips archived true->false without sticky-OR, SQLite db-wal invalidates cache and annArchived=false overrides stale killed=1', async (t) => {
  const root = mkTmpDir(t, 'acv-p2-archive-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  // 1) Quoted "archived: true" inside title MUST NOT be misparsed as archived: true
  const { annFile: ann1 } = seedSessionFiles(appDataDir, CID_1, {
    annContent: 'title: "Bug report: archived: true inside title"\npinned: false\n'
  });
  const { annFile: ann2 } = seedSessionFiles(appDataDir, CID_2, {
    annContent: 'title: "Actually Archived"\narchived: true\n'
  });

  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });
  const scan1 = await scanner.scanAllSessionsStorage({ appDataDir, stateDir, forceRescan: true });
  const s1a = scan1.sessions.find((s) => s.conversationId === CID_1);
  const s2a = scan1.sessions.find((s) => s.conversationId === CID_2);
  assert.equal(
    s1a?.archived,
    false,
    'quoted "archived: true" inside title must NOT mark session archived'
  );
  assert.equal(s2a?.archived, true, 'real archived: true must mark session archived');

  // 2) Flip CID_2 pbtxt from archived: true -> archived: false (with newer mtime) and rescan: NO sticky-OR!
  const futureDate = new Date(Date.now() + 5000);
  fs.writeFileSync(ann2, 'title: "Unarchived Now"\narchived: false\n', 'utf8');
  fs.utimesSync(ann2, futureDate, futureDate);

  const scan2 = await scanner.scanAllSessionsStorage({ appDataDir, stateDir });
  const s2b = scan2.sessions.find((s) => s.conversationId === CID_2);
  assert.equal(
    s2b?.archived,
    false,
    'unarchiving pbtxt must flip cached archived from true -> false (no sticky-OR)'
  );

  // 3) Real SQLite conversation_summaries.db + -wal cache invalidation + annArchived === false override
  let DatabaseSync = null;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {}
  if (DatabaseSync) {
    const dbPath = path.join(appDataDir, 'conversation_summaries.db');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode=WAL;');
      db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        workspace_uris TEXT,
        project_id TEXT,
        step_count INTEGER DEFAULT 0,
        status TEXT DEFAULT '',
        killed INTEGER DEFAULT 0
      );`);
      db.prepare(
        'INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(CID_1, 'SQLite Title 1', '', '', '', 1, '', 1);
      db.prepare(
        'INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, preview, workspace_uris, project_id, step_count, status, killed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(CID_3, 'SQLite Title 3', '', '', '', 1, '', 1);

      // Seed CID_1 annotation explicitly with archived: false -> must override stale SQLite killed=1!
      fs.writeFileSync(ann1, 'title: "Explicit Active"\narchived: false\n', 'utf8');
      const idx1 = collector.loadConversationSummariesIndex([appDataDir]);
      assert.equal(
        idx1.get(CID_1)?.archived,
        false,
        'explicit annArchived === false must override stale killed=1 in SQLite'
      );
      assert.equal(
        idx1.get(CID_3)?.archived,
        true,
        'CID_3 with killed=1 and no pbtxt override is archived'
      );

      // Mutate SQLite in WAL mode (only -wal changes, main db file unchanged) and ensure cache invalidates!
      db.prepare(
        'UPDATE conversation_summaries SET killed = 0, title = ? WHERE conversation_id = ?'
      ).run('Updated In WAL', CID_3);
      const idx2 = collector.loadConversationSummariesIndex([appDataDir]);
      assert.equal(
        idx2.get(CID_3)?.title,
        'Updated In WAL',
        'db-wal change must invalidate conversationSummariesDbCache'
      );
      assert.equal(idx2.get(CID_3)?.archived, false);

      // Verify scanAllSessionsStorage uses real SQLite summaries when default fs is used (not broken by `{ fs: fsImpl }`)
      seedSessionFiles(appDataDir, CID_3, { annContent: null });
      const scanWithDb = await scanner.scanAllSessionsStorage({
        appDataDir,
        stateDir,
        forceRescan: true
      });
      const s3 = scanWithDb.sessions.find((s) => s.conversationId === CID_3);
      assert.equal(
        s3?.title,
        'Updated In WAL',
        'scanAllSessionsStorage must load SQLite title when fsImpl === fs'
      );
    } finally {
      db.close();
    }
  }
});

// =============================================================================
// PHASE 3: 1,800+ Scale Performance, UX Hardening & Archive Box Independence
// =============================================================================

test('P3-01 session-storage-ui (1,800 sessions): single hoisted host meta lookup, virtual scroll bounds DOM & search scrollTop reset, hidden tab skips list rebuild, clean rows selectable, 7d auto-select protection, zero splitter listener leaks, confirm focus trap, Tab 3 vault restore & openSessionDir error feedback', async () => {
  const { doc, win } = createRichMiniDom();
  const sessions = [];
  const hostMetaMap = new Map();
  const now = Date.now();
  for (let i = 0; i < 1800; i++) {
    const cid = `99990000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const isProtectedRecent = i === 1799; // largest totalBytes -> guaranteed in top virtual slice!
    const isCleanSession = i === 1798; // 2nd largest totalBytes, 0 reclaimable -> guaranteed in top virtual slice!
    sessions.push({
      conversationId: cid,
      title: `Session #${i}`,
      totalBytes: 1024 * 1024 + i * 1000,
      reclaimableBytes: isCleanSession ? 0 : 512 * 1024,
      fileCount: 4,
      reclaimableCount: isCleanSession ? 0 : 2,
      updatedAtMs: isProtectedRecent ? now - 3600 * 1000 : now - (30 + (i % 60)) * 86400 * 1000,
      ageDays: isProtectedRecent ? 0 : 30 + (i % 60),
      isRunning: false,
      archived: i % 10 === 0,
      breakdown: {
        core: 2048,
        tempSystem: isCleanSession ? 0 : 512 * 1024,
        media: 0,
        artifacts: 0,
        other: 0
      },
      reclaimBreakdown: {
        step_output: { count: isCleanSession ? 0 : 2, bytes: isCleanSession ? 0 : 512 * 1024 },
        task_log: { count: 0, bytes: 0 },
        scratch: { count: 0, bytes: 0 },
        system_temp: { count: 0, bytes: 0 }
      }
    });
    hostMetaMap.set(cid, {
      title: `Host Title #${i}`,
      archived: i % 10 === 0,
      updatedAtMs: isProtectedRecent ? now - 3600 * 1000 : now - (30 + (i % 60)) * 86400 * 1000
    });
  }

  let hostMapLookups = 0;
  let openDirCalls = 0;
  const restoredVaultTxCalls = [];
  const toasts = [];
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    onToast: (msg, level) => toasts.push({ msg, level }),
    resolveAllHostSessionMetaMap: () => {
      hostMapLookups++;
      return hostMetaMap;
    },
    fetchStorageStats: async () => ({
      ok: true,
      sessions,
      totals: {
        totalBytes: 2_500_000_000,
        reclaimableBytes: 900_000_000,
        sessionCount: sessions.length,
        reclaimableSessionCount: sessions.length - 1
      },
      pluginStorage: { vaultBytes: 4096, vaultTxCount: 1, draftsCount: 0, bookmarksCount: 0 }
    }),
    onReclaimStorage: async (req) => {
      if (req.action === 'openSessionDir') {
        openDirCalls++;
        return { ok: false, errorCode: 'SYMLINK_PATH_BLOCKED', error: 'Blocked symlink path' };
      }
      if (req.action === 'listTransactions') {
        return {
          ok: true,
          transactions: [
            {
              txId: 'tx_delete_vault_001',
              txKind: 'session_delete',
              restorable: true,
              createdAt: now - 60000,
              totalReclaimedBytes: 4096,
              sessionCount: 1,
              draftReclaimTxId: 'tx_draft_linked_001'
            }
          ]
        };
      }
      if (req.action === 'restoreDeletedSessions') {
        restoredVaultTxCalls.push(req);
        return {
          ok: true,
          txId: req.txId,
          restoredIds: [CID_1],
          restoredBytes: 4096,
          restoredFileCount: 2
        };
      }
      if (req.action === 'previewDeleteSessions') {
        const ids = Array.isArray(req.conversationIds)
          ? req.conversationIds
          : [sessions[1797].conversationId];
        return {
          ok: true,
          eligibleIds: ids,
          blockedRunningIds: [],
          frozenTargets: ids
            .slice(0, 3)
            .map((id) => ({ conversationId: id, totalBytes: 2048, isRunning: false })),
          tokenDigest: 'abc123def456',
          vaultConfirmToken: 'tok-v',
          permanentConfirmToken: 'tok-p'
        };
      }
      return { ok: true };
    }
  });

  // Open modal on Tab 1 ('focus') with real data fetched: hidden Tab 2 ('all') MUST skip mounting 1,800 rows
  ctrl.openCleanupCenter({ initialTab: 'focus', focusSessionId: sessions[1799].conversationId });
  await new Promise((r) => setTimeout(r, 20));
  const listEl = doc.getElementById('ag-scc-session-list');
  assert.ok(listEl, 'session list container must exist');
  assert.equal(
    listEl.querySelectorAll('.ag-scc-row').length,
    0,
    'hidden Tab 2 list must skip mounting 1,800 rows while on Tab 1'
  );

  // 7) handleOpenSessionDir on Tab 1 surfaces error feedback when backend returns { ok: false }
  const openDirBtn = doc.getElementById('ag-scc-focus-open-dir-btn');
  assert.ok(openDirBtn, '#ag-scc-focus-open-dir-btn must exist on Focus tab');
  openDirBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(openDirCalls, 1, 'clicking openDirBtn must invoke openSessionDir backend action');
  const fbMsg = doc.getElementById('ag-scc-feedback-msg');
  assert.ok(
    fbMsg && fbMsg.textContent.length > 0,
    'openSessionDir failure must display error feedback in feedback bar'
  );

  // Switch to Tab 2 ('all') with real viewport height so virtual scroll activates
  listEl.clientHeight = 520;
  hostMapLookups = 0;
  ctrl.setActiveTab('all');

  // 1) Hoisted host metadata lookup: called at most 1-3 times per render, NOT 1,800 or 5,400 times!
  assert.ok(
    hostMapLookups <= 3,
    `expected <= 3 hoisted host meta lookups for 1,800 sessions, got ${hostMapLookups}`
  );

  // 2) Virtual scrolling bounds mounted DOM rows well below 1,800
  const renderedRows = listEl.querySelectorAll('.ag-scc-row');
  assert.ok(
    renderedRows.length > 0 && renderedRows.length < 60,
    `virtual scroll must bound DOM rows (< 60), got ${renderedRows.length}`
  );

  // Switch sort to 'total' so #1799 (protected <7d, largest) and #1798 (clean 0 reclaimable, 2nd largest) are guaranteed rows 0 and 1!
  const totalSortBtn = doc.querySelector('[data-ag-scc-sort="total"]');
  assert.ok(totalSortBtn, 'total sort button must exist');
  totalSortBtn.click();
  const rowsBySize = listEl.querySelectorAll('.ag-scc-row');

  // 3) Clean (reclaimableBytes === 0) session #1798 checkbox MUST be rendered and ENABLED (unconditional!)
  const cleanSession = sessions[1798];
  const cleanRow = rowsBySize.find(
    (r) => r.getAttribute('data-session-row-id') === cleanSession.conversationId
  );
  assert.ok(cleanRow, 'clean session #1798 must be in top virtual slice under size sort');
  const cleanCb = cleanRow.querySelector('.ag-scc-row-checkbox');
  assert.ok(
    cleanCb && !cleanCb.disabled,
    'clean session checkbox must be enabled for lifecycle batch actions'
  );

  // 4) Protected (< 7d) session #1799 MUST be rendered and NOT auto-selected on first fetch (unconditional!)
  const recentRow = rowsBySize.find(
    (r) => r.getAttribute('data-session-row-id') === sessions[1799].conversationId
  );
  assert.ok(recentRow, 'protected <7d session #1799 must be in top virtual slice under size sort');
  const recentCb = recentRow.querySelector('.ag-scc-row-checkbox');
  assert.equal(
    recentCb?.checked,
    false,
    'protected <7d session must NOT be auto-selected on first fetch'
  );

  // 4b) Virtual scroll search reset: scroll deep to row #1,250 then filter -> MUST reset scrollTop and render matching rows (no blank viewport!)
  listEl.scrollTop = 90000;
  listEl.dispatchEvent({ type: 'scroll' });
  await new Promise((r) => setTimeout(r, 25));
  const searchInput = doc.getElementById('ag-scc-search-input');
  assert.ok(searchInput, 'search input must exist');
  searchInput.value = 'Host Title #17';
  searchInput.dispatchEvent({ type: 'input' });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(
    listEl.scrollTop,
    0,
    'changing search filter must reset virtual list scrollTop to 0'
  );
  assert.ok(
    listEl.querySelectorAll('.ag-scc-row').length > 0,
    'filtering after deep scroll must render matching rows (never blank viewport)'
  );
  searchInput.value = '';
  searchInput.dispatchEvent({ type: 'input' });
  await new Promise((r) => setTimeout(r, 150));

  // 5) Hidden tab dirty-bit: switch to Tab 3 ('cache') so Tab 2 is hidden, push update, verify Tab 2 list DOM is not rebuilt
  const sentinelChild = listEl.querySelectorAll('.ag-scc-row')[0];
  ctrl.setActiveTab('cache');
  await new Promise((r) => setTimeout(r, 20));
  ctrl.updateStorageSnapshot({
    ok: true,
    sessions,
    totals: {
      totalBytes: 2_500_000_000,
      reclaimableBytes: 900_000_000,
      sessionCount: sessions.length,
      reclaimableSessionCount: sessions.length - 1
    },
    pluginStorage: { vaultBytes: 4096, vaultTxCount: 1, draftsCount: 0, bookmarksCount: 0 }
  });
  assert.equal(
    listEl.querySelectorAll('.ag-scc-row')[0],
    sentinelChild,
    'hidden Tab 2 list DOM should not rebuild while Tab 3 is active'
  );

  // 5b) Tab 3 Vault Recovery restores session_delete tx via restoreDeletedSessions and updates vault list
  const vaultListEl = doc.getElementById('ag-scc-vault-tx-list');
  const vaultRestoreBtn = vaultListEl?.querySelector('button');
  assert.ok(
    vaultRestoreBtn,
    'Tab 3 Vault Recovery must render restore button for session_delete tx'
  );
  vaultRestoreBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(
    restoredVaultTxCalls.length,
    1,
    'Tab 3 session_delete restore must invoke restoreDeletedSessions'
  );
  assert.equal(restoredVaultTxCalls[0].txId, 'tx_delete_vault_001');
  assert.equal(restoredVaultTxCalls[0].draftReclaimTxId, 'tx_draft_linked_001');
  assert.equal(
    vaultListEl.querySelectorAll('.ag-scc-vault-tx-row').length,
    0,
    'restored tx must be removed from restorable vault list'
  );

  // Switch back to Tab 2 for splitter & confirm tests
  ctrl.setActiveTab('all');

  // 6) Splitter / Height resizer pointer listeners cleaned up completely on pointercancel / blur / dispose (unconditional!)
  const heightResizer = doc.getElementById('ag-scc-height-resizer');
  assert.ok(heightResizer, '#ag-scc-height-resizer must exist');
  const moveBefore = win._listenerCount('pointermove');
  const upBefore = win._listenerCount('pointerup');
  heightResizer.dispatchEvent({ type: 'pointerdown', clientY: 500, pointerId: 1 });
  assert.ok(
    win._listenerCount('pointermove') > moveBefore,
    'dragging heightResizer attaches pointermove listener'
  );
  win.dispatchEvent({ type: 'pointercancel', pointerId: 1 });
  assert.equal(
    win._listenerCount('pointermove'),
    moveBefore,
    'pointercancel must detach window pointermove listener'
  );
  assert.equal(
    win._listenerCount('pointerup'),
    upBefore,
    'pointercancel must detach window pointerup listener'
  );

  const vSplitter = doc.getElementById('ag-scc-v-splitter');
  assert.ok(vSplitter, '#ag-scc-v-splitter must exist');
  vSplitter.dispatchEvent({ type: 'pointerdown', clientX: 400, pointerId: 2 });
  assert.ok(
    win._listenerCount('pointermove') > moveBefore,
    'dragging vSplitter attaches pointermove listener'
  );
  win.dispatchEvent({ type: 'blur' });
  assert.equal(
    win._listenerCount('pointermove'),
    moveBefore,
    'blur must detach vSplitter pointermove listener'
  );

  // 8) Confirm overlay focus-on-open, Tab focus trap & Escape closes confirm before closing main modal (unconditional!)
  const deleteBtn = doc.getElementById('ag-scc-batch-delete-btn');
  assert.ok(deleteBtn && !deleteBtn.disabled, '#ag-scc-batch-delete-btn must be enabled');
  deleteBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  const overlay = doc.getElementById('ag-scc-confirm-overlay');
  assert.ok(overlay && !overlay.hidden, 'confirmOverlay must open on batch delete click');
  assert.ok(
    overlay.contains(doc.activeElement),
    'confirmOverlay must move focus inside alertdialog when opened'
  );
  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(overlay.hidden, true, 'first Escape must close confirmOverlay');
  assert.equal(
    ctrl.isCleanupCenterOpen(),
    true,
    'first Escape must NOT close the underlying Cleanup Center modal'
  );

  ctrl.dispose();
  assert.equal(
    win._listenerCount('pointermove'),
    0,
    'dispose must leave zero pointermove listeners'
  );
});

test('P3-02 sidebar-recent: Archive Box works with sidebarRecentEnabled=false, toggleNativeArchivedOnlyMode fails honestly, delete does not inflate archived count, executeRecentHostNativeAction avoids double-invoke & supports HTTP unarchive fallback', async () => {
  const { doc, win } = createRichMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const footer = doc.createElement('div');
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footer.appendChild(acctHost);
  sidebar.appendChild(footer);
  doc.body.appendChild(sidebar);

  let subscribers = [];
  const fakeStore = {
    _state: {
      trajectorySummaries: {
        summaries: {
          [CID_1]: { summary: 'Archived 1', annotations: { archived: true } },
          [CID_2]: { summary: 'Archived 2', annotations: { archived: true } }
        }
      }
    },
    getState() {
      return this._state;
    },
    subscribe(fn) {
      subscribers.push(fn);
      return () => {
        subscribers = subscribers.filter((s) => s !== fn);
      };
    },
    dispatch() {}
  };

  // 1) sidebarRecentEnabled: false MUST still mount Archive Box, sync theme, and subscribe Redux while mounted
  const ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: false,
    archiveBoxEnabled: true,
    reduxStore: fakeStore
  });
  ctrl.start();

  const wrap = doc.getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID);
  assert.ok(wrap, 'Archive Box must mount even when sidebarRecentEnabled === false');
  assert.ok(
    subscribers.length >= 1,
    'Redux subscription stays active while Archive Box is mounted'
  );
  ctrl.setTheme('light');
  assert.equal(
    wrap.getAttribute('data-theme'),
    'light',
    'setTheme must sync Archive Box theme even when sidebarRecentEnabled === false'
  );

  // 2) Live Redux update while sidebarRecentEnabled === false updates Archive Box count
  fakeStore._state = {
    trajectorySummaries: {
      summaries: {
        ...fakeStore._state.trajectorySummaries.summaries,
        [CID_3]: { summary: 'Archived 3', annotations: { archived: true } }
      }
    }
  };
  for (const fn of subscribers.slice()) fn();
  await new Promise((r) => setTimeout(r, 30));
  const countEl = wrap.querySelector('.ag-sb-archive-box-count');
  assert.ok(countEl, 'Archive Box count badge exists');
  assert.equal(
    String(countEl.textContent).trim(),
    '3',
    'Redux store update must live-refresh Archive Box count even when sidebarRecentEnabled=false'
  );

  // 3) Deleting CID_1 via ag-sidebar-batch-mutated must NOT count deleted CID_1 as archived
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: { action: 'delete', sessionIds: [CID_1] }
    })
  );
  assert.equal(
    String(countEl.textContent).trim(),
    '2',
    'deleted session must be excluded from archived count (3 -> 2)'
  );

  // 4) toggleNativeArchivedOnlyMode returns { ok: false, active: false } honestly when no native customizer exists
  const toggleRes = await sidebarRecent.toggleNativeArchivedOnlyMode(doc, win, null, true);
  assert.equal(
    toggleRes.ok,
    false,
    'must NOT fake success when native customizer button is missing'
  );
  assert.equal(
    sidebarRecent.isNativeArchivedOnlyModeActive(doc),
    false,
    'must NOT pollute docArchivedOnlyStateByDoc on failure'
  );

  // 5) executeRecentHostNativeAction uses hostActions.unarchive exclusively and does NOT double-invoke agentService
  const invokeLog = [];
  const bothServices = {
    hostActions: {
      unarchive: async ({ cascadeId }) => {
        invokeLog.push(`hostActions:${cascadeId}`);
      }
    },
    agentService: {
      unarchiveConversation: async ({ cascadeId }) => {
        invokeLog.push(`agentService:unarch:${cascadeId}`);
      },
      updateConversationAnnotations: async (req) => {
        invokeLog.push(`agentService:upd:${req.cascadeId}`);
      }
    },
    reduxStore: fakeStore
  };
  const noDoubleRes = await sidebarRecent.executeRecentHostNativeAction(
    'unarchive',
    { sessionId: CID_2 },
    { document: doc, window: win, services: bothServices }
  );
  assert.equal(noDoubleRes.ok, true);
  assert.deepEqual(
    invokeLog,
    [`hostActions:${CID_2}`],
    `must invoke ONLY hostActions.unarchive and never double-invoke agentService (got ${JSON.stringify(invokeLog)})`
  );

  // 6) executeRecentHostNativeAction('unarchive') falls back to __agInvokePluginBackendRoute when host services absent
  const httpCalls = [];
  win.__agInvokePluginBackendRoute = async (route, payload) => {
    httpCalls.push({ route, payload });
    return { ok: true, updatedCount: 1 };
  };
  const fallbackRes = await sidebarRecent.executeRecentHostNativeAction(
    'unarchive',
    { sessionId: CID_2 },
    { document: doc, window: win, services: { reduxStore: fakeStore } }
  );
  assert.equal(fallbackRes.ok, true);
  assert.equal(httpCalls.length, 1);
  assert.equal(httpCalls[0].route, '/session-batch-action');
  assert.equal(httpCalls[0].payload.action, 'native_unarchive');
  assert.deepEqual(httpCalls[0].payload.sessionIds, [CID_2]);

  ctrl.dispose();
  assert.equal(subscribers.length, 0, 'dispose must cleanly unsubscribe Redux');
});

// =============================================================================
// PHASE 4 ADVERSARIAL AUDIT REGRESSIONS (Lock/TOCTOU/LS-First/Stateful/Sync)
// =============================================================================

test('P4-01 adversarial lifecycle & security invariants: in-lock TOCTOU blocks LS DeleteConversation, skipRunning mixed token matches, emptyVault LS-first ordering, authoritative unarchive overrides stale pbtxt, restore preserves prevAnnotations, batch undo restores drafts, stateful sender-bound batch preview, and ancestor symlink lock fail-closed', async (t) => {
  const root = mkTmpDir(t, 'acv-p4-adv-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  const { pbFile: pb1, annFile: ann1 } = seedSessionFiles(appDataDir, CID_1, {
    stepBytes: 1024,
    annContent: 'title: "Active"\n# archived: true\ncomment: \'archived: true\'\narchived: false\n'
  });
  const { pbFile: pb2, annFile: ann2 } = seedSessionFiles(appDataDir, CID_2, {
    stepBytes: 1024,
    annContent: 'title: "Stale Archived"\narchived: true\npinned: true\n'
  });
  const { pbFile: pb3 } = seedSessionFiles(appDataDir, CID_3, {
    stepBytes: 1024,
    annContent: 'title: "Batch Draft Session"\narchived: false\n'
  });
  collector.handleComposerDraftsAction(
    {
      action: 'save',
      scopeKey: CID_3,
      text: 'draft-must-survive-batch-undo',
      updatedAt: Date.now() - 1000
    },
    { agDir: appDataDir }
  );

  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });

  // 1) # comments and single-quoted literals in pbtxt MUST NOT mark CID_1 archived
  const scanComments = await scanner.scanAllSessionsStorage({
    appDataDir,
    stateDir,
    forceRescan: true
  });
  assert.equal(
    scanComments.sessions.find((s) => s.conversationId === CID_1)?.archived,
    false,
    'comment/single-quoted archived:true must be ignored'
  );
  assert.equal(scanComments.sessions.find((s) => s.conversationId === CID_2)?.archived, true);

  // 2) nativeArchivedAuthoritative=true with empty nativeArchivedIds MUST override stale pbtxt archived:true!
  const scanAuth = await scanner.scanAllSessionsStorage({
    appDataDir,
    stateDir,
    nativeArchivedIds: [],
    nativeArchivedAuthoritative: true,
    forceRescan: true
  });
  assert.equal(
    scanAuth.sessions.find((s) => s.conversationId === CID_2)?.archived,
    false,
    'authoritative LS unarchive must override stale pbtxt'
  );

  // 3) Mixed running + idle preview -> deleteSessions(skipRunning: true) succeeds without CONFIRM_TOKEN_MISMATCH
  const orderLog = [];
  const remoteAnn = {
    [CID_1]: { title: 'Active', pinned: false, archived: false },
    [CID_2]: { title: 'Stale Archived', pinned: true, archived: true },
    [CID_3]: { title: 'Batch Draft Session', pinned: false, archived: false }
  };
  const fakeLocalApi = {
    async connect() {
      const readFn = async (method, body = {}) => {
        orderLog.push(`READ:${method}:${body.conversationId || ''}`);
        if (method === 'GetConversation') {
          return {
            conversation: {
              conversationId: body.conversationId,
              annotations: { ...(remoteAnn[body.conversationId] || {}) }
            }
          };
        }
        return { conversations: [], nextPageToken: '' };
      };
      const writeFn = async (method, body = {}) => {
        orderLog.push(`WRITE:${method}:${body.conversationId || ''}`);
        if (method === 'UpdateConversation') {
          remoteAnn[body.conversationId] = { ...(body.annotations || {}) };
          return { ok: true };
        }
        if (method === 'DeleteConversation') {
          // Verify disk backup STILL EXISTS when emptyVault runs LS-first!
          const bkRoot = path.join(stateDir, 'session_batch_backups');
          const bkExists = fs.existsSync(bkRoot) && fs.readdirSync(bkRoot).length > 0;
          orderLog.push(`LS_DEL_DISK_BACKUP_PRESENT:${body.conversationId}:${bkExists}`);
          delete remoteAnn[body.conversationId];
          return { ok: true };
        }
        return readFn(method, body);
      };
      return { callConversationRead: readFn, callConversationService: writeFn };
    }
  };

  const svc = lifecycleMod.createSessionLifecycleService({
    localApi: fakeLocalApi,
    storageMod: scanner,
    batchMod,
    forceInTest: true
  });

  const pvMixed = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_1, CID_2],
      runningSessionIds: [CID_1],
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.deepEqual(pvMixed.eligibleIds, [CID_2]);
  assert.deepEqual(pvMixed.blockedRunningIds, [CID_1]);

  const delMixed = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_1, CID_2],
      runningSessionIds: [CID_1],
      skipRunning: true,
      confirmed: true,
      mode: 'vault',
      confirmToken: pvMixed.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.equal(
    delMixed.ok,
    true,
    `skipRunning mixed delete must succeed (got ${delMixed.errorCode})`
  );
  assert.deepEqual(delMixed.deletedIds, [CID_2]);
  assert.equal(
    remoteAnn[CID_1]?.archived,
    false,
    'running CID_1 must NOT be archived in LS during vault quarantine'
  );

  // 4) Restore CID_2 must preserve prevAnnotationsById ({ pinned: true, archived: true }), NOT clobber with { archived: false, pinned: false }
  const rest2 = await svc.handleSessionStorageReclaim(
    { action: 'restoreDeletedSessions', txId: delMixed.txId, appDataDir, stateDir },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.equal(rest2.ok, true);
  assert.equal(
    rest2.restoredAnnotationsById?.[CID_2]?.pinned,
    true,
    'restore must preserve real prevAnnotations.pinned = true'
  );
  assert.equal(
    rest2.restoredAnnotationsById?.[CID_2]?.archived,
    true,
    'restore must preserve real prevAnnotations.archived = true'
  );
  assert.equal(remoteAnn[CID_2]?.pinned, true);
  assert.equal(remoteAnn[CID_2]?.archived, true);

  // 5) Permanent delete with post-preview TOCTOU (active write) MUST fail inside lock and MUST NEVER call LS DeleteConversation!
  const pvPerm = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_1],
      mode: 'permanent',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.equal(pvPerm.ok, true);
  // Simulate live write right after preview (triggers both 15s active write & core fingerprint TOCTOU)
  fs.writeFileSync(pb1, 'LIVE_MUTATION_AFTER_PREVIEW', 'utf8');
  orderLog.length = 0;
  const blockedPerm = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_1],
      mode: 'permanent',
      confirmed: true,
      permanentConfirmed: true,
      permanentPhrase: 'DELETE',
      confirmToken: pvPerm.permanentConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.equal(blockedPerm.ok, false, 'TOCTOU active write must block permanent delete');
  assert.equal(
    orderLog.some((e) => e.startsWith('WRITE:DeleteConversation:')),
    false,
    `LS DeleteConversation MUST NOT be called when lock-side TOCTOU rejects delete (log=${JSON.stringify(orderLog)})`
  );

  // 6) Batch preview with senderKey issues stateful agcap_v2_ token; batch delete + undo restores session AND composer drafts!
  const batchPv = await svc.handleSessionBatchAction(
    { action: 'preview', targetAction: 'delete', sessionIds: [CID_3], appDataDir, stateDir },
    { senderKey: 'ipc:22', allowTestOverrides: true }
  );
  assert.equal(batchPv.ok, true);
  assert.ok(
    String(batchPv.confirmToken).startsWith('agcap_v2_'),
    'sender-scoped batch preview must issue stateful agcap_v2_ token'
  );

  // Wrong sender MUST be rejected
  const wrongSenderBatch = await svc.handleSessionBatchAction(
    {
      action: 'delete',
      sessionIds: [CID_3],
      confirmed: true,
      confirmToken: batchPv.confirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:999', allowTestOverrides: true }
  );
  assert.equal(wrongSenderBatch.ok, false);
  assert.equal(wrongSenderBatch.code, 'CONFIRM_TOKEN_MISMATCH');

  // Correct sender deletes CID_3 + drafts, then undo restores BOTH session and drafts
  const batchDel = await svc.handleSessionBatchAction(
    {
      action: 'delete',
      sessionIds: [CID_3],
      confirmed: true,
      confirmToken: batchPv.confirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:22', allowTestOverrides: true }
  );
  assert.equal(batchDel.ok, true);
  assert.equal(
    collector.loadComposerDraftsStore(appDataDir).entries[CID_3],
    undefined,
    'batch delete must clear session draft'
  );

  const batchUndo = await svc.handleSessionBatchAction(
    { action: 'undo', txId: batchDel.txId, appDataDir, stateDir },
    { senderKey: 'ipc:22', allowTestOverrides: true }
  );
  assert.equal(batchUndo.ok, true);
  assert.equal(batchUndo.draftsChanged, true, 'batch undo must restore linked composer draft');
  assert.equal(
    collector.loadComposerDraftsStore(appDataDir).entries[CID_3]?.text,
    'draft-must-survive-batch-undo'
  );

  // 7) emptyVault executes LS DeleteConversation BEFORE removing disk backups (LS-first teardown!)
  const pvQ = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_2],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_2],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvQ.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  orderLog.length = 0;
  const emptyRes = await svc.handleSessionStorageReclaim(
    { action: 'emptyVault', confirmed: true, appDataDir, stateDir },
    { senderKey: 'ipc:11', allowTestOverrides: true }
  );
  assert.equal(emptyRes.ok, true);
  assert.ok(
    orderLog.includes(`LS_DEL_DISK_BACKUP_PRESENT:${CID_2}:true`),
    `emptyVault must invoke LS DeleteConversation BEFORE removing disk backups (log=${JSON.stringify(orderLog)})`
  );

  // 8) acquireVaultOperationLock blocks symlink ancestor (not just leaf parent dir)
  const ancestorRoot = path.join(root, 'sym-ancestor');
  const nestedVault = path.join(ancestorRoot, 'nested-real-sub', 'storage_reclaim_vault');
  const normAnc = path.resolve(ancestorRoot).toLowerCase();
  const fakeFsp = {
    async lstat(p) {
      if (path.resolve(p).toLowerCase() === normAnc) {
        return { isSymbolicLink: () => true, isDirectory: () => false };
      }
      return { isSymbolicLink: () => false, isDirectory: () => true };
    },
    async mkdir() {},
    async open() {
      throw new Error('must not open lock');
    },
    async unlink() {}
  };
  const ancLockRes = await storageStats.acquireVaultOperationLock(
    fakeFsp,
    nestedVault,
    { op: 'reclaim' },
    { createVaultDir: true }
  );
  assert.equal(ancLockRes.acquired, false);
  assert.equal(
    ancLockRes.errorCode,
    'SYMLINK_PATH_BLOCKED',
    'ancestor symlink in vault lock path must fail closed'
  );
});

test('P4-02 quarantinedSessionIds isolation: vault-quarantined session re-hydrated in Redux as annotations.archived=true is excluded from Archive Box, Recent Sessions, and native Archived Only rows, and cleanly reappears on restore or clears on emptyVault', async (t) => {
  const root = mkTmpDir(t, 'acv-p4-quarantine-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  seedSessionFiles(appDataDir, CID_1, {
    stepBytes: 512,
    annContent: 'title: "Active 1"\narchived: false\n'
  });
  seedSessionFiles(appDataDir, CID_2, {
    stepBytes: 512,
    annContent: 'title: "Archived 2"\narchived: true\n'
  });
  seedSessionFiles(appDataDir, CID_3, {
    stepBytes: 512,
    annContent: 'title: "Active 3"\narchived: false\n'
  });

  const remoteAnn = {
    [CID_1]: { title: 'Active 1', archived: false, pinned: false },
    [CID_2]: { title: 'Archived 2', archived: true, pinned: false },
    [CID_3]: { title: 'Active 3', archived: false, pinned: false }
  };
  const fakeLocalApi = {
    async connect() {
      const readFn = async (method, body = {}) => {
        if (method === 'GetConversation') {
          return {
            conversation: {
              conversationId: body.conversationId,
              annotations: { ...(remoteAnn[body.conversationId] || {}) }
            }
          };
        }
        if (method === 'ListConversations') {
          return {
            conversations: Object.entries(remoteAnn).map(([id, annotations]) => ({
              id,
              annotations
            })),
            nextPageToken: ''
          };
        }
        return {};
      };
      const writeFn = async (method, body = {}) => {
        if (method === 'UpdateConversation') {
          remoteAnn[body.conversationId] = { ...(body.annotations || {}) };
          return { ok: true };
        }
        if (method === 'DeleteConversation') {
          delete remoteAnn[body.conversationId];
          return { ok: true };
        }
        return readFn(method, body);
      };
      return { callConversationRead: readFn, callConversationService: writeFn };
    }
  };

  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });
  const lifecycleDeltas = [];
  const svc = lifecycleMod.createSessionLifecycleService({
    localApi: fakeLocalApi,
    storageMod: scanner,
    batchMod,
    forceInTest: true,
    onLifecycleDelta: (d) => lifecycleDeltas.push(d)
  });

  // 1) Pure selectRecentSessions excludes quarantinedSet, quarantinedSessionIds, and c.quarantined=true (case-insensitive)
  const pureRes = sidebarRecent.selectRecentSessions(
    [
      { id: CID_1, title: 'S1', lastActiveMs: 3000 },
      { id: CID_2, title: 'S2', lastActiveMs: 2000 },
      { id: CID_3, title: 'S3', lastActiveMs: 1000, quarantined: true },
      { id: '44444444-4444-4444-8444-444444444444', title: 'S4', lastActiveMs: 500 }
    ],
    {},
    {
      limit: 10,
      sortBy: 'last_active',
      quarantinedSet: new Set([CID_1.toUpperCase()]),
      quarantinedSessionIds: [CID_2]
    }
  );
  assert.deepEqual(
    pureRes.items.map((it) => it.id),
    ['44444444-4444-4444-8444-444444444444'],
    'selectRecentSessions must exclude quarantinedSet, quarantinedSessionIds, and c.quarantined=true'
  );

  // 2) Backend vault-quarantine exposes quarantinedSessionIds via storage stats, list_quarantined, and excludes from list_archived_native
  const pvVault1 = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_1],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(pvVault1.ok, true);
  const delVault1 = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_1],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvVault1.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(delVault1.ok, true);
  assert.equal(delVault1.quarantined, true);

  const statsWhileQ = await svc.handleSessionStorageStats(
    { appDataDir, stateDir, forceRescan: true },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(statsWhileQ.ok, true);
  assert.deepEqual(
    statsWhileQ.quarantinedSessionIds,
    [CID_1],
    'storage stats must expose quarantinedSessionIds to renderer'
  );
  assert.equal(
    statsWhileQ.sessions.some((s) => s.conversationId === CID_1),
    false
  );

  const listQ = await svc.handleSessionBatchAction(
    { action: 'list_quarantined', appDataDir, stateDir },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.deepEqual(listQ.quarantinedSessionIds, [CID_1]);

  const listArchNative = await svc.handleSessionBatchAction(
    {
      action: 'list_archived_native',
      forceRefresh: true,
      forceNativeInTest: true,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(listArchNative.ok, true);
  assert.equal(
    listArchNative.archivedIds.includes(CID_1),
    false,
    'list_archived_native must exclude vault-quarantined CID_1'
  );
  assert.equal(
    listArchNative.archivedIds.includes(CID_2),
    true,
    'list_archived_native must retain genuinely archived CID_2'
  );
  assert.deepEqual(listArchNative.quarantinedSessionIds, [CID_1]);

  // 3) Renderer Sidebar Archive Box + Recent Sessions + Native Archived Only DOM row isolation under Redux re-hydration
  const { doc, win } = createRichMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listWrap = doc.createElement('div');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  listWrap.appendChild(listEl);
  sidebar.appendChild(listWrap);

  const mkNativeRow = (cid, title, archived = false) => {
    const row = doc.createElement('div');
    row.setAttribute('data-testid', 'conversation-row-sidebar');
    row.setAttribute('data-cascade-id', cid);
    if (archived) row.setAttribute('data-archived', 'true');
    const titleSpan = doc.createElement('span');
    titleSpan.setAttribute('data-testid', 'conversation-title');
    titleSpan.textContent = title;
    row.appendChild(titleSpan);
    return row;
  };
  const row1 = mkNativeRow(CID_1, 'Vaulted 1', true);
  const row2 = mkNativeRow(CID_2, 'Archived 2', true);
  const row3 = mkNativeRow(CID_3, 'Active 3', false);
  listEl.appendChild(row1);
  listEl.appendChild(row2);
  listEl.appendChild(row3);

  const footer = doc.createElement('div');
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footer.appendChild(acctHost);
  sidebar.appendChild(footer);
  doc.body.appendChild(sidebar);

  // Simulate host Redux re-hydrating CID_1 from ListConversations with annotations.archived === true!
  let subscribers = [];
  const fakeStore = {
    _state: {
      trajectorySummaries: {
        summaries: {
          [CID_1]: { summary: 'Vaulted 1', annotations: { archived: true } },
          [CID_2]: { summary: 'Archived 2', annotations: { archived: true } },
          [CID_3]: { summary: 'Active 3', annotations: { archived: false } }
        }
      }
    },
    getState() {
      return this._state;
    },
    subscribe(fn) {
      subscribers.push(fn);
      return () => {
        subscribers = subscribers.filter((s) => s !== fn);
      };
    },
    dispatch() {}
  };

  // Wire shared quarantinedSessionIds synced from sessionStorageUi stats / restore / emptyVault callbacks (mirrors main.js)
  const sharedQuarantined = new Set();
  let ctrl = null;
  const storageCtrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    showTopbarPill: false,
    showSidebarBadges: false,
    fetchStorageStats: async () =>
      svc.handleSessionStorageStats(
        { appDataDir, stateDir, forceRescan: true },
        { senderKey: 'ipc:42', allowTestOverrides: true }
      ),
    onReclaimStorage: async (payload) =>
      svc.handleSessionStorageReclaim(
        { ...payload, appDataDir, stateDir },
        { senderKey: 'ipc:42', allowTestOverrides: true }
      ),
    onQuarantinedSessionIdsSync: (ids) => {
      sharedQuarantined.clear();
      for (const id of ids) sharedQuarantined.add(String(id).toLowerCase());
      ctrl?.refresh?.();
    },
    onNativeRestoreSessions: ({ sessionIds }) => {
      for (const id of sessionIds || []) sharedQuarantined.delete(String(id).toLowerCase());
      ctrl?.refresh?.();
    },
    onVaultEmptied: ({ purgedSessionIds }) => {
      if (Array.isArray(purgedSessionIds) && purgedSessionIds.length > 0) {
        for (const id of purgedSessionIds) sharedQuarantined.delete(String(id).toLowerCase());
      } else {
        sharedQuarantined.clear();
      }
      ctrl?.refresh?.();
    }
  });

  // Sync quarantined IDs from storage stats (covers reload where docOpt.deleted is empty!)
  await storageCtrl.refreshStatsFromProvider({ force: true });
  assert.deepEqual(
    Array.from(sharedQuarantined),
    [CID_1],
    'storage stats snapshot must hydrate shared quarantinedSessionIds'
  );

  ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: true,
    archiveBoxEnabled: true,
    reduxStore: fakeStore,
    getQuarantinedSessionIds: () => Array.from(sharedQuarantined),
    getFallbackCandidates: () => [
      { id: CID_1, title: 'Vaulted 1', lastActiveMs: 3000 },
      { id: CID_3, title: 'Active 3', lastActiveMs: 2000 }
    ]
  });
  ctrl.start();

  const wrap = doc.getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID);
  const countEl = wrap?.querySelector('.ag-sb-archive-box-count');
  assert.ok(countEl, 'Archive Box count badge must be mounted');
  assert.equal(
    String(countEl.textContent).trim(),
    '1',
    'vault-quarantined CID_1 re-hydrated with archived:true MUST NOT inflate Archive Box count (only CID_2 counts)'
  );
  assert.equal(
    ctrl.getState().renderedIds.includes(CID_1),
    false,
    'Recent Sessions MUST exclude vault-quarantined CID_1'
  );
  assert.equal(
    ctrl.getState().renderedIds.includes(CID_3),
    true,
    'Recent Sessions must still include active CID_3'
  );
  assert.equal(
    row1.getAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR),
    'true',
    'native sidebar row for quarantined CID_1 must be marked hidden'
  );
  assert.equal(
    row1.hidden,
    true,
    'native sidebar row for quarantined CID_1 must be hidden in Archived Only / sidebar DOM'
  );
  assert.equal(row1.getAttribute('aria-hidden'), 'true');
  assert.equal(
    row2.getAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR),
    null,
    'genuinely archived CID_2 row must stay visible'
  );
  assert.equal(row2.hidden, false);

  // Even if host Redux fires another re-hydration pushing CID_1 archived:true again, isolation holds!
  fakeStore._state = {
    trajectorySummaries: {
      summaries: {
        [CID_1]: { summary: 'Vaulted 1 Rehydrated Again', annotations: { archived: true } },
        [CID_2]: { summary: 'Archived 2', annotations: { archived: true } },
        [CID_3]: { summary: 'Active 3', annotations: { archived: false } }
      }
    }
  };
  for (const fn of subscribers.slice()) fn();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(
    String(countEl.textContent).trim(),
    '1',
    'Archive Box count must remain 1 after repeated Redux re-hydration'
  );
  assert.equal(
    row1.hidden,
    true,
    'quarantined CID_1 native row must stay hidden after repeated Redux re-hydration'
  );

  // 4) Restore CID_1 through real Tab 3 Vault UI button: triggers onNativeRestoreSessions + ag-sidebar-batch-mutated automatically!
  let restoreCbCalls = 0;
  let emptyVaultCbCalls = 0;
  let resolveRestoreDone = null;
  let resolveEmptyVaultDone = null;
  const restoreDonePromise = new Promise((r) => {
    resolveRestoreDone = r;
  });
  const emptyVaultDonePromise = new Promise((r) => {
    resolveEmptyVaultDone = r;
  });
  storageCtrl.dispose();
  const liveStorageCtrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    showTopbarPill: false,
    showSidebarBadges: false,
    fetchStorageStats: async () =>
      svc.handleSessionStorageStats(
        { appDataDir, stateDir, forceRescan: true },
        { senderKey: 'ipc:42', allowTestOverrides: true }
      ),
    onReclaimStorage: async (payload) =>
      svc.handleSessionStorageReclaim(
        { ...payload, appDataDir, stateDir },
        { senderKey: 'ipc:42', allowTestOverrides: true }
      ),
    onQuarantinedSessionIdsSync: (ids) => {
      sharedQuarantined.clear();
      for (const id of ids) sharedQuarantined.add(String(id).toLowerCase());
      ctrl?.refresh?.();
    },
    onNativeRestoreSessions: ({ sessionIds, annotationsById }) => {
      restoreCbCalls += 1;
      for (const id of sessionIds || []) {
        sharedQuarantined.delete(String(id).toLowerCase());
        const prev = annotationsById?.[id] || { archived: false };
        if (fakeStore._state.trajectorySummaries.summaries[id]) {
          fakeStore._state.trajectorySummaries.summaries[id] = {
            ...fakeStore._state.trajectorySummaries.summaries[id],
            annotations: { archived: Boolean(prev.archived) }
          };
        }
      }
      ctrl?.refresh?.();
      resolveRestoreDone?.();
    },
    onVaultEmptied: ({ purgedSessionIds }) => {
      emptyVaultCbCalls += 1;
      if (Array.isArray(purgedSessionIds) && purgedSessionIds.length > 0) {
        for (const id of purgedSessionIds) sharedQuarantined.delete(String(id).toLowerCase());
      } else {
        sharedQuarantined.clear();
      }
      ctrl?.refresh?.();
      resolveEmptyVaultDone?.();
    }
  });
  liveStorageCtrl.openCleanupCenter({ refreshOnOpen: true });
  await new Promise((r) => setTimeout(r, 30));
  liveStorageCtrl.setActiveTab('cache');
  await new Promise((r) => setTimeout(r, 30));
  const vaultRestoreBtn1 = doc.getElementById('ag-scc-vault-tx-list')?.querySelector('button');
  assert.ok(vaultRestoreBtn1, 'Tab 3 Vault must render restore button for quarantined CID_1');
  row1.removeAttribute('data-archived');
  vaultRestoreBtn1.click();
  await Promise.race([restoreDonePromise, new Promise((r) => setTimeout(r, 1500))]);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(
    restoreCbCalls,
    1,
    'Tab 3 Restore click must invoke onNativeRestoreSessions callback'
  );
  assert.equal(
    sharedQuarantined.has(CID_1),
    false,
    'Tab 3 Restore must immediately remove CID_1 from quarantinedSessionIds'
  );
  const statsAfterRest1 = await svc.handleSessionStorageStats(
    { appDataDir, stateDir, forceRescan: true },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.deepEqual(
    statsAfterRest1.quarantinedSessionIds,
    [],
    'restore must clear CID_1 from backend quarantinedSessionIds'
  );
  assert.equal(
    ctrl.getState().renderedIds.includes(CID_1),
    true,
    'restored active CID_1 must reappear in Recent Sessions'
  );
  assert.equal(
    row1.getAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR),
    null,
    'restored CID_1 native row must clear quarantined-hidden attr'
  );
  assert.equal(row1.hidden, false, 'restored CID_1 native row must become visible again');
  assert.equal(String(countEl.textContent).trim(), '1', 'Archive Box count stays 1 (CID_2)');

  // 5) Vault-quarantine an originally-archived session (CID_2) then restore with sidebarRecentEnabled=false: Archive Box drops 1 -> 0, row2 hidden, and both restore cleanly
  ctrl.setConfig({ enabled: false });
  const pvVault2 = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_2],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  const delVault2 = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_2],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvVault2.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(delVault2.ok, true);
  sharedQuarantined.add(CID_2);
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: { action: 'delete', mode: 'vault', quarantined: true, sessionIds: [CID_2] }
    })
  );
  assert.equal(
    String(countEl.textContent).trim(),
    '',
    'quarantining the only archived session CID_2 must drop Archive Box count to 0 even with sidebarRecentEnabled=false'
  );
  assert.equal(
    row2.hidden,
    true,
    'quarantined CID_2 native row must be hidden even with sidebarRecentEnabled=false'
  );

  const rest2 = await svc.handleSessionStorageReclaim(
    { action: 'restoreDeletedSessions', txId: delVault2.txId, appDataDir, stateDir },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(rest2.ok, true);
  sharedQuarantined.delete(CID_2);
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: {
        action: 'restore',
        restoredIds: [CID_2],
        restoredAnnotationsById: rest2.restoredAnnotationsById || { [CID_2]: { archived: true } }
      }
    })
  );
  assert.equal(
    String(countEl.textContent).trim(),
    '1',
    'restoring originally-archived CID_2 must return Archive Box count to 1'
  );
  assert.equal(
    row2.hidden,
    false,
    'restored originally-archived CID_2 row must become visible again'
  );
  ctrl.setConfig({ enabled: true });

  // 6) Vault-quarantine CID_3 then trigger real Tab 3 Empty Vault button (2-click arm + confirm): clears quarantinedSessionIds cleanly
  const pvVault3 = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_3],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  const delVault3 = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_3],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvVault3.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.equal(delVault3.ok, true);
  sharedQuarantined.add(CID_3);
  fakeStore._state = {
    trajectorySummaries: {
      summaries: {
        [CID_1]: { summary: 'Active 1 Restored', annotations: { archived: false } },
        [CID_2]: { summary: 'Archived 2', annotations: { archived: true } },
        [CID_3]: { summary: 'Vaulted 3', annotations: { archived: true } }
      }
    }
  };
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: { action: 'delete', mode: 'vault', quarantined: true, sessionIds: [CID_3] }
    })
  );
  assert.equal(ctrl.getQuarantinedSessionIds().includes(CID_3), true);
  assert.equal(row3.hidden, true);

  await liveStorageCtrl.refreshStatsFromProvider({ force: true });
  liveStorageCtrl.setActiveTab('cache');
  await new Promise((r) => setTimeout(r, 30));
  const emptyVaultBtn = doc.getElementById('ag-scc-vault-empty-btn');
  assert.ok(
    emptyVaultBtn && !emptyVaultBtn.disabled,
    'Tab 3 Empty Vault button must be enabled when vault has quarantined session'
  );
  emptyVaultBtn.click(); // First click arms confirmation
  emptyVaultBtn.click(); // Second click executes emptyVault
  await Promise.race([emptyVaultDonePromise, new Promise((r) => setTimeout(r, 1500))]);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(emptyVaultCbCalls, 1, 'Tab 3 Empty Vault click must invoke onVaultEmptied callback');
  assert.ok(
    lifecycleDeltas.some(
      (d) =>
        d.type === 'delete' &&
        d.mode === 'permanent' &&
        d.action === 'emptyVault' &&
        d.sessionIds.includes(CID_3)
    ),
    'emptyVault must emit permanent emptyVault lifecycleDelta for purged quarantined sessions'
  );
  const statsAfterEmpty = await svc.handleSessionStorageStats(
    { appDataDir, stateDir, forceRescan: true },
    { senderKey: 'ipc:42', allowTestOverrides: true }
  );
  assert.deepEqual(
    statsAfterEmpty.quarantinedSessionIds,
    [],
    'emptyVault must clear backend quarantinedSessionIds'
  );
  assert.deepEqual(
    Array.from(sharedQuarantined),
    [],
    'emptyVault must clear shared quarantinedSessionIds'
  );
  assert.deepEqual(
    ctrl.getQuarantinedSessionIds(),
    [],
    'emptyVault must clear controller quarantinedSessionIds'
  );
  assert.equal(
    String(countEl.textContent).trim(),
    '1',
    'Archive Box count must stay 1 (CID_2 only) after emptyVault'
  );
  assert.equal(
    ctrl.getState().renderedIds.includes(CID_3),
    false,
    'permanently purged CID_3 must NOT reappear in Recent Sessions'
  );
  assert.equal(
    row3.hidden,
    true,
    'permanently purged CID_3 native row must NOT flash visible before Redux unmounts it'
  );

  ctrl.dispose();
  liveStorageCtrl.dispose();
});

test('P4-03 quarantine edge-case hardening: post-reload emptyVault zero-resurrection, Batch-Delete -> Tab-3 Restore unhide, HTTP batch undo annotations, React-reset quarantined row batch select guard, non-delete undo & sidebar-status isolation, main.js delta routing', async (t) => {
  const root = mkTmpDir(t, 'acv-p4-edge-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  seedSessionFiles(appDataDir, CID_1, {
    stepBytes: 256,
    annContent: 'title: "Active 1"\narchived: false\n'
  });
  seedSessionFiles(appDataDir, CID_2, {
    stepBytes: 256,
    annContent: 'title: "Archived 2"\narchived: true\n'
  });
  seedSessionFiles(appDataDir, CID_3, {
    stepBytes: 256,
    annContent: 'title: "Vaulted 3"\narchived: false\n'
  });

  const remoteAnn = {
    [CID_1]: { title: 'Active 1', archived: false, pinned: false },
    [CID_2]: { title: 'Archived 2', archived: true, pinned: true },
    [CID_3]: { title: 'Vaulted 3', archived: false, pinned: false }
  };
  const fakeLocalApi = {
    async connect() {
      const readFn = async (method, body = {}) => {
        if (method === 'GetConversation') {
          return {
            conversation: {
              conversationId: body.conversationId,
              annotations: { ...(remoteAnn[body.conversationId] || {}) }
            }
          };
        }
        if (method === 'ListConversations') {
          return {
            conversations: Object.entries(remoteAnn).map(([id, annotations]) => ({
              id,
              annotations
            })),
            nextPageToken: ''
          };
        }
        return {};
      };
      const writeFn = async (method, body = {}) => {
        if (method === 'UpdateConversation') {
          remoteAnn[body.conversationId] = { ...(body.annotations || {}) };
          return { ok: true };
        }
        if (method === 'DeleteConversation') {
          delete remoteAnn[body.conversationId];
          return { ok: true };
        }
        return readFn(method, body);
      };
      return { callConversationRead: readFn, callConversationService: writeFn };
    }
  };

  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });
  const svc = lifecycleMod.createSessionLifecycleService({
    localApi: fakeLocalApi,
    storageMod: scanner,
    batchMod,
    forceInTest: true
  });

  // 1) Backend HTTP/IPC parity: Batch delete returns mode='vault' & quarantined=true; Batch undo returns restoredAnnotationsById
  const batchPv2 = await svc.handleSessionBatchAction(
    { action: 'preview', targetAction: 'delete', sessionIds: [CID_2], appDataDir, stateDir },
    { senderKey: 'http:local', allowTestOverrides: true }
  );
  assert.equal(batchPv2.ok, true);
  const batchDel2 = await svc.handleSessionBatchAction(
    {
      action: 'delete',
      sessionIds: [CID_2],
      confirmed: true,
      confirmToken: batchPv2.confirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'http:local', allowTestOverrides: true }
  );
  assert.equal(batchDel2.ok, true);
  assert.equal(batchDel2.mode, 'vault');
  assert.equal(
    batchDel2.quarantined,
    true,
    'batch delete must expose quarantined=true in response payload'
  );

  const batchUndo2 = await svc.handleSessionBatchAction(
    { action: 'undo', txId: batchDel2.txId, appDataDir, stateDir },
    { senderKey: 'http:local', allowTestOverrides: true }
  );
  assert.equal(batchUndo2.ok, true);
  assert.equal(
    batchUndo2.restoredAnnotationsById?.[CID_2]?.archived,
    true,
    'batch undo response must include merged prevAnnotations.archived=true for HTTP callers'
  );
  assert.equal(
    batchUndo2.restoredAnnotationsById?.[CID_2]?.pinned,
    true,
    'batch undo response must include merged prevAnnotations.pinned=true for HTTP callers'
  );

  // 2) Post-reload emptyVault (fresh doc with EMPTY docOpt.deleted!) MUST NOT resurrect native row or flicker Archive Box
  const pv3 = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [CID_3],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:77', allowTestOverrides: true }
  );
  const del3 = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [CID_3],
      mode: 'vault',
      confirmed: true,
      confirmToken: pv3.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:77', allowTestOverrides: true }
  );
  assert.equal(del3.ok, true);

  const { doc, win } = createRichMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listWrap = doc.createElement('div');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  listWrap.appendChild(listEl);
  sidebar.appendChild(listWrap);

  const mkRow = (cid, title, archived = false) => {
    const row = doc.createElement('div');
    row.setAttribute('data-testid', 'conversation-row-sidebar');
    row.setAttribute('data-cascade-id', cid);
    if (archived) row.setAttribute('data-archived', 'true');
    const sp = doc.createElement('span');
    sp.setAttribute('data-testid', 'conversation-title');
    sp.textContent = title;
    row.appendChild(sp);
    return row;
  };
  const row1 = mkRow(CID_1, 'Active 1', false);
  const row2 = mkRow(CID_2, 'Archived 2', true);
  const row3 = mkRow(CID_3, 'Vaulted 3', true);
  listEl.appendChild(row1);
  listEl.appendChild(row2);
  listEl.appendChild(row3);

  const footer = doc.createElement('div');
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footer.appendChild(acctHost);
  sidebar.appendChild(footer);
  doc.body.appendChild(sidebar);

  const fakeStore = {
    _state: {
      trajectorySummaries: {
        summaries: {
          [CID_1]: { summary: 'Active 1', annotations: { archived: false } },
          [CID_2]: { summary: 'Archived 2', annotations: { archived: true } },
          [CID_3]: { summary: 'Vaulted 3', annotations: { archived: true } }
        }
      }
    },
    getState() {
      return this._state;
    },
    subscribe() {
      return () => {};
    },
    dispatch() {}
  };

  // Fresh reload state: docOpt.deleted is EMPTY; CID_3 is only in sharedQuarantined hydrated from storage stats!
  const sharedQ = new Set();
  let ctrl = null;
  let resolveEmpty = null;
  const emptyDone = new Promise((r) => {
    resolveEmpty = r;
  });
  let row3UnhidDuringEmpty = false;

  const storageCtrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    showTopbarPill: false,
    showSidebarBadges: false,
    fetchStorageStats: async () =>
      svc.handleSessionStorageStats(
        { appDataDir, stateDir, forceRescan: true },
        { senderKey: 'ipc:77', allowTestOverrides: true }
      ),
    onReclaimStorage: async (payload) =>
      svc.handleSessionStorageReclaim(
        { ...payload, appDataDir, stateDir },
        { senderKey: 'ipc:77', allowTestOverrides: true }
      ),
    onQuarantinedSessionIdsSync: (ids) => {
      sharedQ.clear();
      for (const id of ids) sharedQ.add(String(id).toLowerCase());
      ctrl?.refresh?.();
    },
    onVaultEmptied: ({ purgedSessionIds }) => {
      for (const id of purgedSessionIds || []) sharedQ.delete(String(id).toLowerCase());
      ctrl?.refresh?.();
      if (row3.hidden === false) row3UnhidDuringEmpty = true;
      resolveEmpty?.();
    }
  });

  await storageCtrl.refreshStatsFromProvider({ force: true });
  assert.deepEqual(Array.from(sharedQ), [CID_3]);

  ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: true,
    archiveBoxEnabled: true,
    reduxStore: fakeStore,
    getQuarantinedSessionIds: () => Array.from(sharedQ),
    getFallbackCandidates: () => [
      { id: CID_1, title: 'Active 1', lastActiveMs: 3000 },
      { id: CID_3, title: 'Vaulted 3', lastActiveMs: 2000 }
    ]
  });
  ctrl.start();
  assert.equal(row3.hidden, true);
  assert.equal(row3.getAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR), 'true');

  // 3) Batch Manager selectAllVisible ignores data-ag-quarantined-hidden="true" even if React resets row.hidden=false!
  row3.hidden = false;
  row3.removeAttribute('aria-hidden');
  const batchCtrl = batchUi.createSessionBatchController({
    document: doc,
    window: win,
    entryVisible: true,
    invokeBatchAction: async () => ({ ok: true })
  });
  batchCtrl.mount();
  const selectedIdsAfterSelectAll = batchCtrl.selectAllVisible();
  assert.equal(
    selectedIdsAfterSelectAll.includes(CID_3),
    false,
    'selectAllVisible must NOT select row marked data-ag-quarantined-hidden="true" even when React resets row.hidden'
  );
  batchCtrl.exitSelectionMode();
  batchCtrl.dispose();
  ctrl.refresh();
  assert.equal(row3.hidden, true);

  // 4) sidebar-status excludes quarantined CID_3 from active status counts even if host still lists CID_3 as unarchived
  const statusCtrl = sidebarStatus.createSidebarStatusController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    iconEnabled: true,
    filterBarEnabled: true,
    readStatusMap: () => ({
      [CID_1]: { status: 'in_progress', updatedAt: Date.now(), source: 'manual' },
      [CID_3]: { status: 'in_progress', updatedAt: Date.now(), source: 'manual' }
    }),
    getKnownUnarchivedSessionIds: () => [CID_1, CID_3],
    getQuarantinedSessionIds: () => Array.from(sharedQ)
  });
  statusCtrl.start();
  const statusChipBtn = doc.querySelector('[data-testid="ag-sb-filter-chip-in_progress"]');
  const statusChip = statusChipBtn?.querySelector('.ag-sb-filter-chip-count');
  assert.ok(statusChipBtn && statusChip, 'sidebar-status must render in_progress filter chip');
  assert.equal(
    String(statusChip.textContent || '').trim(),
    '1',
    'sidebar-status must exclude quarantined CID_3 from active status filter counts'
  );
  statusCtrl.dispose();

  // 5) Real Tab 3 Empty Vault click after reload: row3 must NEVER unhide and Archive Box must remain 1
  storageCtrl.openCleanupCenter({ refreshOnOpen: true });
  await new Promise((r) => setTimeout(r, 20));
  storageCtrl.setActiveTab('cache');
  await new Promise((r) => setTimeout(r, 20));
  const emptyBtn = doc.getElementById('ag-scc-vault-empty-btn');
  assert.ok(emptyBtn && !emptyBtn.disabled);
  emptyBtn.click();
  emptyBtn.click();
  await Promise.race([emptyDone, new Promise((r) => setTimeout(r, 1500))]);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(
    row3UnhidDuringEmpty,
    false,
    'post-reload emptyVault MUST NOT flash-unhide row3 during onVaultEmptied refresh'
  );
  assert.equal(
    row3.hidden,
    true,
    'post-reload emptyVault MUST keep row3 hidden until Redux unmounts it'
  );
  const countEl = doc
    .getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID)
    ?.querySelector('.ag-sb-archive-box-count');
  assert.equal(
    String(countEl?.textContent || '').trim(),
    '1',
    'Archive Box count must stay 1 (CID_2 only)'
  );

  // Calling setQuarantinedSessionIds([]) after permanent purge MUST NOT clear docOpt.deleted and resurrect row3
  ctrl.setQuarantinedSessionIds([CID_3]);
  ctrl.setQuarantinedSessionIds([]);
  assert.equal(
    row3.hidden,
    true,
    'setQuarantinedSessionIds([]) must NOT erase docOpt.deleted for permanently purged CID_3'
  );

  // 6) Cross-surface Batch Manager Delete (sets data-ag-batch-deleted="true") -> Tab 3 Vault Restore clears BOTH attrs & unhides
  row1.setAttribute('data-ag-batch-deleted', 'true');
  row1.setAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR, 'true');
  row1.hidden = true;
  row1.setAttribute('aria-hidden', 'true');
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: {
        action: 'restore',
        restoredIds: [CID_1],
        restoredAnnotationsById: { [CID_1]: { archived: false } }
      }
    })
  );
  assert.equal(
    row1.getAttribute('data-ag-batch-deleted'),
    null,
    'Tab 3 Vault restore must clear data-ag-batch-deleted left by Batch Manager'
  );
  assert.equal(
    row1.getAttribute(sidebarRecent.QUARANTINED_HIDDEN_ATTR),
    null,
    'Tab 3 Vault restore must clear data-ag-quarantined-hidden'
  );
  assert.equal(
    row1.hidden,
    false,
    'Tab 3 Vault restore must make Batch-deleted row1 visible again'
  );
  assert.equal(
    ctrl.getState().renderedIds.includes(CID_1),
    true,
    'Tab 3 Vault restore must return Batch-deleted CID_1 to Recent Sessions'
  );

  // 7) Non-delete undo (undoneAction: 'set_status' / 'set_pinned') MUST NOT clobber archived status or quarantine state
  sharedQ.add(CID_1);
  ctrl.refresh();
  assert.equal(row1.hidden, true);
  win.dispatchEvent(
    new win.CustomEvent('ag-sidebar-batch-mutated', {
      detail: { action: 'undo', undoneAction: 'set_status', restoredIds: [CID_1, CID_2] }
    })
  );
  assert.equal(row1.hidden, true, 'undo of set_status must NOT unhide quarantined CID_1');
  assert.equal(
    String(countEl?.textContent || '').trim(),
    '1',
    'undo of set_status must NOT clobber archived CID_2 count'
  );

  // 8) Verify main.js source wiring invariants (pinned delta != set_archived, permanent emptyVault marks deleted before clearing, sidebarStatus gets getQuarantinedSessionIds, boot list_quarantined retries on epoch drift)
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  assert.ok(
    mainSrc.includes("action: 'set_pinned'"),
    'main.js must route pinned annotation delta to set_pinned, not set_archived'
  );
  assert.ok(
    mainSrc.includes('markSessionPermanentlyDeleted'),
    'main.js must mark purged IDs permanently deleted before clearing quarantinedSessionIds'
  );
  assert.ok(
    mainSrc.includes('hydrateQuarantinedFromBackend'),
    'main.js must retry boot list_quarantined hydration on concurrent epoch drift'
  );
  const qWiringMatches =
    mainSrc.match(/getQuarantinedSessionIds:\s*\(\)\s*=>\s*resolveQuarantinedSessionIds\(\)/g) ||
    [];
  assert.ok(
    qWiringMatches.length >= 2,
    `main.js must wire getQuarantinedSessionIds into both sidebarStatusCtrl and sidebarRecentCtrl (found ${qWiringMatches.length})`
  );

  ctrl.dispose();
  storageCtrl.dispose();
});
