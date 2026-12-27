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
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const batchMod = require(path.join(ROOT, 'lib', 'meter-session-batch.js'));
const storageStats = require(path.join(ROOT, 'lib', 'meter-session-storage-stats.js'));
const lifecycleMod = require(path.join(ROOT, 'lib', 'session-lifecycle-service.js'));
const storageUi = require(path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js'));
const sidebarRecent = require(path.join(ROOT, 'src', 'renderer', 'sidebar-recent.js'));
const batchUi = require(path.join(ROOT, 'src', 'renderer', 'session-batch-manager.js'));
const { findBrowserExecutable } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

function mkTmpDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
  return dir;
}

function seedSession(appDataDir, cid, opts = {}) {
  const brainDir = path.join(appDataDir, 'brain', cid);
  const convDir = path.join(appDataDir, 'conversations');
  const annDir = path.join(appDataDir, 'annotations');
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(convDir, { recursive: true });
  fs.mkdirSync(annDir, { recursive: true });
  const transcriptPath = path.join(brainDir, 'transcript.jsonl');
  const pbPath = path.join(convDir, `${cid}.pb`);
  const annPath = path.join(annDir, `${cid}.pbtxt`);
  fs.writeFileSync(
    transcriptPath,
    opts.transcript || `{"role":"user","text":"hello ${cid}"}\n`,
    'utf8'
  );
  fs.writeFileSync(pbPath, opts.pb || `pb-${cid}`, 'utf8');
  fs.writeFileSync(
    annPath,
    opts.ann ||
      `title: "${opts.title || cid}"\narchived: ${opts.archived === true ? 'true' : 'false'}\npinned: ${opts.pinned === true ? 'true' : 'false'}\n`,
    'utf8'
  );
  if (opts.mtimeMs) {
    const dt = new Date(opts.mtimeMs);
    for (const p of [transcriptPath, pbPath, annPath, brainDir]) {
      try {
        fs.utimesSync(p, dt, dt);
      } catch {}
    }
  }
  return { brainDir, transcriptPath, pbPath, annPath };
}

function createMiniDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const styleStore = {};
    const style = new Proxy(styleStore, {
      get(target, prop) {
        if (prop === 'setProperty')
          return (k, v) => {
            target[k] = String(v);
          };
        if (prop === 'removeProperty')
          return (k) => {
            delete target[k];
          };
        if (prop === 'getPropertyValue') return (k) => target[k] || '';
        return target[prop] || '';
      },
      set(target, prop, val) {
        target[prop] = String(val);
        return true;
      }
    });
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      type: '',
      value: '',
      name: '',
      checked: false,
      disabled: false,
      hidden: false,
      scrollTop: 0,
      clientHeight: 520,
      parentElement: null,
      children: [],
      style,
      get firstChild() {
        return this.children[0] || null;
      },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const idx = this.parentElement.children.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentElement.children.length
          ? this.parentElement.children[idx + 1]
          : null;
      },
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === doc.body || cur === doc.head || cur === doc.documentElement) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      classList: {
        add(...cls) {
          const cur = new Set(
            String(el.className || '')
              .split(/\s+/)
              .filter(Boolean)
          );
          for (const c of cls) cur.add(c);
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
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') el.id = String(v);
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) {
        if (k === 'id') return el.id || null;
        if (k === 'class') return el.className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx >= 0) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentElement) {
          const oldIdx = child.parentElement.children.indexOf(child);
          if (oldIdx >= 0) child.parentElement.children.splice(oldIdx, 1);
        }
        child.parentElement = el;
        const refIdx = ref ? el.children.indexOf(ref) : -1;
        if (refIdx >= 0) el.children.splice(refIdx, 0, child);
        else el.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) {
          el.children.splice(idx, 1);
          child.parentElement = null;
        }
        return child;
      },
      remove() {
        if (el.parentElement) el.parentElement.removeChild(el);
      },
      contains(target) {
        if (!target) return false;
        if (target === el) return true;
        return el.children.some((c) => c.contains(target));
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const eventObj = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
        eventObj.target = eventObj.target || el;
        eventObj.preventDefault = eventObj.preventDefault || (() => {});
        eventObj.stopPropagation = eventObj.stopPropagation || (() => {});
        for (const fn of Array.from(listeners.get(eventObj.type) || [])) {
          fn(eventObj);
        }
        return true;
      },
      click() {
        if (el.disabled) return;
        el.dispatchEvent({ type: 'click', target: el });
      },
      focus() {
        doc.activeElement = el;
      },
      getBoundingClientRect() {
        return {
          left: 0,
          top: 0,
          right: 600,
          bottom: 640,
          width: 600,
          height: Number.parseInt(el.style.height, 10) || 640
        };
      },
      _text: '',
      get textContent() {
        if (el.children.length === 0) return el._text;
        return el._text + el.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        el.children = [];
        el._text = String(v ?? '');
      },
      set innerHTML(html) {
        el.children = [];
        el._text = '';
        const str = String(html || '');
        const spanMatches = Array.from(str.matchAll(/<span([^>]*)><\/span>/g));
        for (const m of spanMatches) {
          const sp = makeEl('span');
          const clsM = /class="([^"]+)"/.exec(m[1] || '');
          if (clsM) sp.className = clsM[1];
          el.appendChild(sp);
        }
      },
      get innerHTML() {
        return el._text;
      },
      matches(sel) {
        const parts = String(sel || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        return parts.some((p) => {
          let rest = p;
          if (rest.startsWith('#')) {
            const idM = /^#([a-zA-Z0-9_-]+)/.exec(rest);
            if (!idM || el.id !== idM[1]) return false;
            rest = rest.slice(idM[0].length);
          }
          const tagM = /^([a-zA-Z0-9]+)/.exec(rest);
          if (tagM) {
            if (el.tagName.toLowerCase() !== tagM[1].toLowerCase()) return false;
            rest = rest.slice(tagM[0].length);
          }
          const clsRe = /\.([a-zA-Z0-9_-]+)/g;
          let cm;
          while ((cm = clsRe.exec(rest)) !== null) {
            if (!el.classList.contains(cm[1])) return false;
          }
          const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
          let am;
          while ((am = attrRe.exec(rest)) !== null) {
            const actual = el.getAttribute(am[1]);
            if (am[2] !== undefined) {
              if (actual !== am[2]) return false;
            } else if (actual === null) {
              return false;
            }
          }
          return true;
        });
      },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const c of node.children) {
            if (c.matches(sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      }
    };
    return el;
  };

  const doc = {
    documentElement: makeEl('html'),
    head: makeEl('head'),
    body: makeEl('body'),
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    createElement: makeEl,
    getElementById(id) {
      const walk = (node) => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(doc.body) || walk(doc.head);
    },
    querySelector(sel) {
      return doc.body.querySelector(sel) || doc.head.querySelector(sel);
    },
    querySelectorAll(sel) {
      return [...doc.head.querySelectorAll(sel), ...doc.body.querySelectorAll(sel)];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(docListeners.get(ev.type) || [])) fn(ev);
    }
  };
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  let computedStyleCalls = 0;
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 860,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    getComputedStyle() {
      computedStyleCalls += 1;
      return { display: 'flex', flexDirection: 'column', paddingLeft: '8px', paddingRight: '8px' };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      for (const fn of Array.from(winListeners.get(ev.type) || [])) fn(ev);
    },
    getComputedStyleCalls: () => computedStyleCalls,
    resetComputedStyleCalls: () => {
      computedStyleCalls = 0;
    }
  };
  return { doc, win };
}

test('W69-P0-1: emptyVault strictly ignores non-delete backups (pin/archive) and preserves active/archived sessions untouched', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p01-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  const oldTs = Date.now() - 20 * 24 * 3600 * 1000;
  const cidPin = 'a6900001-1111-4111-8111-111111111111';
  const cidArch = 'a6900002-1111-4111-8111-111111111111';
  const cidDel = 'a6900003-1111-4111-8111-111111111111';
  const sPin = seedSession(appDataDir, cidPin, { title: 'Pinned Active', mtimeMs: oldTs });
  const sArch = seedSession(appDataDir, cidArch, { title: 'Archived Active', mtimeMs: oldTs });
  const sDel = seedSession(appDataDir, cidDel, { title: 'Vault Deleted', mtimeMs: oldTs });

  const lsDeleteCalls = [];
  const mockLocalApi = {
    async connect() {
      return {
        async callConversationRead(method, body) {
          if (method === 'GetConversation') {
            return { conversation: { id: body.conversationId, annotations: { archived: false } } };
          }
          if (method === 'ListConversations') return { conversations: [], nextPageToken: '' };
          return {};
        },
        async callConversationService(method, body) {
          if (method === 'DeleteConversation') {
            lsDeleteCalls.push(body.conversationId);
            return { ok: true };
          }
          return { ok: true };
        }
      };
    }
  };

  const svc = lifecycleMod.createSessionLifecycleService({
    localApi: mockLocalApi,
    forceInTest: true
  });

  const pinRes = await svc.handleSessionBatchAction(
    { action: 'set_pinned', sessionIds: [cidPin], pinned: true, appDataDir, stateDir },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(pinRes.ok, true);
  assert.ok(pinRes.txId);

  const archRes = await svc.handleSessionStorageReclaim(
    {
      action: 'archiveSessions',
      conversationIds: [cidArch],
      slimTemp: false,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(archRes.ok, true);

  const pvDel = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [cidDel],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(pvDel.ok, true);
  const delRes = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [cidDel],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvDel.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(delRes.ok, true);

  const pvEmpty = await svc.handleSessionStorageReclaim(
    { action: 'previewEmptyVault', appDataDir, stateDir },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(pvEmpty.ok, true);
  assert.deepEqual(pvEmpty.purgedQuarantinedSessionIds, [cidDel]);

  lsDeleteCalls.length = 0;
  const emptyRes = await svc.handleSessionStorageReclaim(
    {
      action: 'emptyVault',
      confirmed: true,
      confirmToken: pvEmpty.confirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69', allowTestOverrides: true }
  );
  assert.equal(emptyRes.ok, true);
  assert.deepEqual(lsDeleteCalls, [cidDel]);

  assert.equal(fs.existsSync(sPin.transcriptPath), true);
  assert.equal(fs.existsSync(sPin.pbPath), true);
  assert.equal(fs.existsSync(sPin.annPath), true);
  assert.equal(fs.existsSync(sArch.transcriptPath), true);
  assert.equal(fs.existsSync(sArch.pbPath), true);
  assert.equal(fs.existsSync(sArch.annPath), true);
  assert.equal(
    fs.existsSync(path.join(stateDir, 'session_batch_backups', pinRes.txId, 'manifest.json')),
    true
  );
  assert.equal(fs.existsSync(path.join(stateDir, 'session_batch_backups', delRes.txId)), false);
  assert.equal(fs.existsSync(sDel.brainDir), false);
});

test('W69-P0-2: quarantine ledger path traversal and symlink brain directories are blocked from recursive deletion', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p02-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  const outsideSecretDir = path.join(root, 'outside-secret');
  fs.mkdirSync(path.join(appDataDir, 'brain'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'conversations'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(outsideSecretDir, { recursive: true });

  const convSentinel = path.join(appDataDir, 'conversations', 'important.pb');
  const outsideSentinel = path.join(outsideSecretDir, 'must-survive.txt');
  fs.writeFileSync(convSentinel, 'keep-conversations', 'utf8');
  fs.writeFileSync(outsideSentinel, 'keep-outside', 'utf8');

  const symCid = 'b6900001-1111-4111-8111-111111111111';
  const symBrainPath = path.join(appDataDir, 'brain', symCid);
  fs.symlinkSync(outsideSecretDir, symBrainPath, process.platform === 'win32' ? 'junction' : 'dir');

  const qPath = path.join(stateDir, lifecycleMod.QUARANTINE_STATE_FILENAME);
  fs.writeFileSync(
    qPath,
    JSON.stringify({
      '..': { sessionId: '..', txId: 'evil1', quarantinedAt: Date.now() },
      '../conversations': {
        sessionId: '../conversations',
        txId: 'evil2',
        quarantinedAt: Date.now()
      },
      [symCid.toLowerCase()]: { sessionId: symCid, txId: 'sym1', quarantinedAt: Date.now() }
    }),
    'utf8'
  );

  const svc = lifecycleMod.createSessionLifecycleService({ forceInTest: false });
  const qIds = svc.getQuarantinedSessionIdsSync({ appDataDir, stateDir });
  assert.deepEqual(qIds, [symCid]);

  const pvEmpty = await svc.handleSessionStorageReclaim(
    { action: 'previewEmptyVault', appDataDir, stateDir },
    { senderKey: 'ipc:w69-p02', allowTestOverrides: true }
  );
  assert.equal(pvEmpty.ok, true);
  const emptyRes = await svc.handleSessionStorageReclaim(
    {
      action: 'emptyVault',
      confirmed: true,
      confirmToken: pvEmpty.confirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69-p02', allowTestOverrides: true }
  );
  assert.equal(emptyRes.ok, true);

  assert.equal(fs.existsSync(convSentinel), true);
  assert.equal(fs.existsSync(outsideSentinel), true);
  assert.equal(fs.readFileSync(outsideSentinel, 'utf8'), 'keep-outside');
});

test('W69-P0-3: concurrent restoreDeletedSessions and emptyVault never wipes freshly restored session data', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p03-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  const oldTs = Date.now() - 15 * 24 * 3600 * 1000;
  const cid1 = 'c6900001-1111-4111-8111-111111111111';
  const seeded = seedSession(appDataDir, cid1, {
    mtimeMs: oldTs,
    transcript: '{"msg":"precious"}\n'
  });

  const svc = lifecycleMod.createSessionLifecycleService({ forceInTest: false });
  const pvDel = await svc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [cid1],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
  );
  const delRes = await svc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [cid1],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvDel.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
  );
  assert.equal(delRes.ok, true);
  assert.equal(fs.existsSync(seeded.transcriptPath), false);

  const pvEmpty = await svc.handleSessionStorageReclaim(
    { action: 'previewEmptyVault', appDataDir, stateDir },
    { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
  );
  assert.equal(pvEmpty.ok, true);

  const [restoreRes, emptyRes] = await Promise.all([
    svc.handleSessionStorageReclaim(
      { action: 'restoreDeletedSessions', txId: delRes.txId, appDataDir, stateDir },
      { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
    ),
    svc.handleSessionStorageReclaim(
      {
        action: 'emptyVault',
        confirmed: true,
        confirmToken: pvEmpty.confirmToken,
        appDataDir,
        stateDir
      },
      { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
    )
  ]);

  if (restoreRes.ok) {
    assert.equal(emptyRes.ok, false);
    assert.equal(fs.existsSync(seeded.transcriptPath), true);
    assert.equal(fs.readFileSync(seeded.transcriptPath, 'utf8'), '{"msg":"precious"}\n');
    const pvEmptyAfter = await svc.handleSessionStorageReclaim(
      { action: 'previewEmptyVault', appDataDir, stateDir },
      { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
    );
    assert.deepEqual(pvEmptyAfter.purgedQuarantinedSessionIds, []);
    const emptyAfter = await svc.handleSessionStorageReclaim(
      {
        action: 'emptyVault',
        confirmed: true,
        confirmToken: pvEmptyAfter.confirmToken,
        appDataDir,
        stateDir
      },
      { senderKey: 'ipc:w69-p03', allowTestOverrides: true }
    );
    assert.equal(emptyAfter.ok, true);
    assert.equal(fs.existsSync(seeded.transcriptPath), true);
  } else {
    assert.equal(emptyRes.ok, true);
  }
});

test('W69-P0-4: emptyVault rejects bare confirmed:true and frontend aborts on previewEmptyVault failure', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p04-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });

  const bareRes = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true
  });
  assert.equal(bareRes.ok, false);
  assert.equal(bareRes.errorCode, 'CONFIRM_TOKEN_REQUIRED');

  const pv1 = await scanner.dispatchStorageCleanupAction({
    action: 'previewEmptyVault',
    senderKey: 'ipc:A'
  });
  assert.equal(pv1.ok, true);
  assert.ok(String(pv1.confirmToken).startsWith('agcap_v2_'));

  const wrongSender = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true,
    confirmToken: pv1.confirmToken,
    senderKey: 'ipc:B'
  });
  assert.equal(wrongSender.ok, false);
  assert.equal(wrongSender.errorCode, 'CONFIRM_TOKEN_MISMATCH');

  const okRes = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true,
    confirmToken: pv1.confirmToken,
    senderKey: 'ipc:A'
  });
  assert.equal(okRes.ok, true);

  const replayRes = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true,
    confirmToken: pv1.confirmToken,
    senderKey: 'ipc:A'
  });
  assert.equal(replayRes.ok, false);
  assert.equal(replayRes.errorCode, 'CONFIRM_TOKEN_REPLAYED');

  const { doc, win } = createMiniDom();
  const seenActions = [];
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    showTopbarPill: false,
    showSidebarBadges: false,
    initialSnapshot: {
      sessions: [],
      pluginStorage: { vaultBytes: 4096 }
    },
    onReclaimStorage: async (payload) => {
      seenActions.push(payload.action);
      if (payload.action === 'previewEmptyVault') {
        return { ok: false, errorCode: 'VAULT_OPERATION_IN_PROGRESS', error: 'busy' };
      }
      return { ok: true };
    }
  });
  ctrl.start();
  ctrl.openCleanupCenter({ initialTab: 'cache', refreshOnOpen: false });
  const btn = doc.getElementById('ag-scc-vault-empty-btn');
  assert.ok(btn && !btn.disabled);
  btn.click();
  btn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seenActions.includes('previewEmptyVault'), true);
  assert.equal(seenActions.includes('emptyVault'), false);
  ctrl.dispose();
});

test('W69-P1-2 & P1-3 & P1-4: async pipeline runs non-blocking with agcap_v2_, skipBackup blocks symlink brain, per-session companions and reversible Redux delta', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p1-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const oldTs = Date.now() - 20 * 24 * 3600 * 1000;

  const cidAsync = 'd6900001-1111-4111-8111-111111111111';
  seedSession(appDataDir, cidAsync, { mtimeMs: oldTs });
  let asyncPromiseOps = 0;
  const countingFsp = new Proxy(fs.promises, {
    get(target, prop) {
      const fn = target[prop];
      if (typeof fn !== 'function') return fn;
      return (...args) => {
        asyncPromiseOps += 1;
        return fn.apply(target, args);
      };
    }
  });
  const tokenAsync = batchMod.issueStatefulConfirmToken({
    action: 'delete_vault',
    mode: 'vault',
    sessionIds: [cidAsync],
    senderKey: 'ipc:async-test'
  });
  const asyncRes = await batchMod.batchDeleteSessionsWithBackupAsync(
    {
      sessionIds: [cidAsync],
      confirmed: true,
      confirmToken: tokenAsync,
      senderKey: 'ipc:async-test',
      includeCompanionFiles: true
    },
    { appDataDir, stateDir, senderKey: 'ipc:async-test', fs: { ...fs, promises: countingFsp } }
  );
  assert.equal(asyncRes.ok, true);
  assert.ok(asyncPromiseOps >= 5, `expected async fs.promises operations, got ${asyncPromiseOps}`);

  const outsideTarget = path.join(root, 'outside-skipbackup');
  fs.mkdirSync(outsideTarget, { recursive: true });
  const outsideFile = path.join(outsideTarget, 'keep.txt');
  fs.writeFileSync(outsideFile, 'safe', 'utf8');
  const cidSym = 'd6900002-1111-4111-8111-111111111111';
  fs.symlinkSync(
    outsideTarget,
    path.join(appDataDir, 'brain', cidSym),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  const permTok = batchMod.issueStatefulConfirmToken({
    action: 'delete_permanent',
    mode: 'permanent',
    sessionIds: [cidSym],
    senderKey: 'ipc:sym'
  });
  await assert.rejects(
    () =>
      batchMod.batchDeleteSessionsWithBackupAsync(
        {
          sessionIds: [cidSym],
          confirmed: true,
          confirmToken: permTok,
          senderKey: 'ipc:sym',
          skipBackup: true,
          permanentConfirmed: true,
          permanentPhrase: 'DELETE',
          skipFingerprintCheck: true
        },
        { appDataDir, stateDir, senderKey: 'ipc:sym', requirePermanentPhrase: true }
      ),
    (err) => err && (err.code === 'SYMLINK_BLOCKED' || err.code === 'PATH_ESCAPE_BLOCKED')
  );
  assert.equal(fs.existsSync(outsideFile), true);

  const cidA = 'd6900003-1111-4111-8111-111111111111';
  const cidB = 'd6900004-1111-4111-8111-111111111111';
  const sA = seedSession(appDataDir, cidA, { mtimeMs: oldTs, archived: true });
  const sB = seedSession(appDataDir, cidB, { mtimeMs: oldTs, archived: false });

  const partialLsApi = {
    async connect() {
      return {
        async callConversationRead(method, body) {
          if (method === 'GetConversation' && body.conversationId === cidA) {
            return { conversation: { id: cidA, annotations: { archived: true } } };
          }
          if (method === 'ListConversations') return { conversations: [], nextPageToken: '' };
          return {};
        },
        async callConversationService(method, body) {
          if (method === 'UpdateConversation' && body.conversationId === cidB) {
            throw Object.assign(new Error('LS_PARTIAL_FAIL'), { status: 500 });
          }
          return { ok: true };
        }
      };
    }
  };
  const partialSvc = lifecycleMod.createSessionLifecycleService({
    localApi: partialLsApi,
    forceInTest: true
  });
  const pvPartial = await partialSvc.handleSessionStorageReclaim(
    {
      action: 'previewDeleteSessions',
      conversationIds: [cidA, cidB],
      mode: 'vault',
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:partial', allowTestOverrides: true }
  );
  const delPartial = await partialSvc.handleSessionStorageReclaim(
    {
      action: 'deleteSessions',
      conversationIds: [cidA, cidB],
      mode: 'vault',
      confirmed: true,
      confirmToken: pvPartial.vaultConfirmToken,
      appDataDir,
      stateDir
    },
    { senderKey: 'ipc:partial', allowTestOverrides: true }
  );
  assert.equal(delPartial.ok, true);
  assert.equal(fs.existsSync(sA.pbPath), true);
  assert.equal(fs.existsSync(sB.pbPath), false);
  assert.equal(delPartial.prevAnnotationsById[cidA]?.archived, true);

  const restPartial = await partialSvc.handleSessionStorageReclaim(
    { action: 'restoreDeletedSessions', txId: delPartial.txId, appDataDir, stateDir },
    { senderKey: 'ipc:partial', allowTestOverrides: true }
  );
  assert.equal(restPartial.ok, true);
  assert.equal(fs.existsSync(sB.pbPath), true);
  assert.equal(restPartial.restoredAnnotationsById[cidA]?.archived, true);

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
  const deltaStart = mainSrc.indexOf('const applyOptimisticLifecycleDeltaToHost =');
  const deltaSnippet = mainSrc.slice(deltaStart, deltaStart + 4200);
  assert.equal(deltaSnippet.includes('if (isPermanentOrEmpty)'), true);
  assert.equal(deltaSnippet.includes("type: 'trajectorySummaries/updateAnnotations'"), true);

  const batchMgrSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'session-batch-manager.js'),
    'utf8'
  );
  assert.equal(batchMgrSrc.includes('reversibleVault: true'), true);
  assert.equal(typeof batchUi.createSessionBatchController, 'function');
});

test('W69-P2-1 & P2-3 & P2-4 & P3-2: protection shield, DOM ownership attrs, Archive Box O(1) hot path, keyboard a11y and 1:1 resize', async (t) => {
  const root = mkTmpDir(t, 'acv-w69-p2-');
  const appDataDir = path.join(root, 'app');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });

  const cidRecent = 'e6900001-1111-4111-8111-111111111111';
  const cidOld = 'e6900002-1111-4111-8111-111111111111';
  const recentTs = Date.now() - 2 * 3600 * 1000;
  const oldTs = Date.now() - 30 * 24 * 3600 * 1000;
  seedSession(appDataDir, cidRecent, { mtimeMs: recentTs, pinned: true });
  seedSession(appDataDir, cidOld, { mtimeMs: oldTs });

  const scanner = storageStats.createSessionStorageScanner({ appDataDir, stateDir });
  const pvProt = await scanner.dispatchStorageCleanupAction({
    action: 'previewDeleteSessions',
    conversationIds: [cidRecent],
    mode: 'vault'
  });
  const blockedProt = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    conversationIds: [cidRecent],
    mode: 'vault',
    confirmed: true,
    confirmToken: pvProt.vaultConfirmToken,
    respectProtection: true
  });
  assert.equal(blockedProt.ok, false);
  assert.equal(blockedProt.errorCode, 'PROTECTED_SESSION_LOCKED');

  const { doc, win } = createMiniDom();
  const MB = 1024 * 1024;
  let submittedDelete = null;
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    showTopbarPill: false,
    showSidebarBadges: false,
    initialSnapshot: {
      sessions: [
        {
          conversationId: cidRecent,
          title: 'Recent Pinned',
          pinned: true,
          totalBytes: 12 * MB,
          transcriptBytes: 10 * MB,
          mediaBytes: 0,
          tempSystemBytes: 2 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 2 * MB,
          updatedAtMs: recentTs
        },
        {
          conversationId: cidOld,
          title: 'Old Cleanable',
          pinned: false,
          totalBytes: 10 * MB,
          transcriptBytes: 8 * MB,
          mediaBytes: 0,
          tempSystemBytes: 2 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 2 * MB,
          updatedAtMs: oldTs
        }
      ]
    },
    onReclaimStorage: async (payload) => {
      if (payload.action === 'previewDeleteSessions') {
        return {
          ok: true,
          confirmToken: 'tok-p',
          tokenDigest: 'abc123',
          eligibleIds: payload.conversationIds,
          blockedRunningIds: [],
          frozenTargets: [{ conversationId: cidRecent, totalBytes: 12 * MB, pinned: true }]
        };
      }
      if (payload.action === 'deleteSessions') {
        submittedDelete = payload;
        return { ok: true, deletedIds: payload.conversationIds, mode: 'vault' };
      }
      return { ok: true };
    }
  });
  ctrl.start();
  ctrl.openCleanupCenter({ initialTab: 'all', refreshOnOpen: false });

  const modalEl = doc.getElementById('ag-storage-cleanup-modal');
  assert.equal(modalEl.getAttribute('data-ag-ws-owned'), 'true');
  assert.equal(modalEl.getAttribute('data-ag-meter-ui'), 'true');

  const recentCb = doc.querySelector(`.ag-scc-row-checkbox[data-session-id="${cidRecent}"]`);
  const oldCb = doc.querySelector(`.ag-scc-row-checkbox[data-session-id="${cidOld}"]`);
  assert.equal(recentCb.disabled, true);
  assert.equal(recentCb.getAttribute('data-shield-locked'), 'true');
  assert.equal(oldCb.disabled, false);

  ctrl.setActiveTab('focus');
  const focusDelBtn = doc.getElementById('ag-scc-focus-delete-btn');
  if (focusDelBtn) {
    focusDelBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    const shieldWarn = doc.getElementById('ag-scc-confirm-shield-warn');
    const overrideChk = doc.getElementById('ag-scc-confirm-override-protection');
    const submitBtn = doc.getElementById('ag-scc-confirm-submit-btn');
    if (shieldWarn && overrideChk && submitBtn) {
      assert.equal(submitBtn.disabled, true);
      overrideChk.checked = true;
      overrideChk.dispatchEvent({ type: 'change' });
      assert.equal(submitBtn.disabled, false);
      submitBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(submittedDelete?.overrideProtection, true);
    }
  }

  const vSplitter = doc.getElementById('ag-scc-v-splitter');
  const hResizer = doc.getElementById('ag-scc-height-resizer');
  const drawer = doc.querySelector('.ag-scc-drawer');
  assert.equal(vSplitter.getAttribute('tabindex'), '0');
  assert.equal(hResizer.getAttribute('tabindex'), '0');
  const widthBefore = Number(vSplitter.getAttribute('aria-valuenow'));
  vSplitter.dispatchEvent({ type: 'keydown', key: 'ArrowLeft' });
  assert.equal(Number(vSplitter.getAttribute('aria-valuenow')), widthBefore + 16);

  drawer.style.height = '600px';
  hResizer.dispatchEvent({ type: 'pointerdown', clientY: 100 });
  win.dispatchEvent({ type: 'pointermove', clientY: 160 });
  win.dispatchEvent({ type: 'pointerup' });
  assert.equal(drawer.style.height, '660px');

  const css = storageUi.buildSessionStorageCss();
  assert.match(css, /\.ag-scc-bm-details\s+summary:focus-visible/);
  assert.match(css, /\.ag-scc-bm-details\[open\]\s*>\s*summary::before/);
  ctrl.dispose();

  const sbEnv = createMiniDom();
  const sidebar = sbEnv.doc.createElement('aside');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const footer = sbEnv.doc.createElement('div');
  footer.className = 'flex flex-col gap-px pt-2 px-2';
  let rectCalls = 0;
  footer.getBoundingClientRect = () => {
    rectCalls += 1;
    return { left: 0, top: 0, width: 260, height: 48 };
  };
  const acctHost = sbEnv.doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footer.appendChild(acctHost);
  sidebar.appendChild(footer);
  sbEnv.doc.body.appendChild(sidebar);

  const summaries = {};
  for (let i = 0; i < 1800; i += 1) {
    summaries[`s-${i}`] = { annotations: { archived: i < 12 } };
  }
  const reduxStore = {
    getState: () => ({ trajectorySummaries: { summaries } }),
    subscribe: () => () => {}
  };
  const recentCtrl = sidebarRecent.createSidebarRecentController({
    document: sbEnv.doc,
    window: sbEnv.win,
    enabled: false,
    archiveBoxEnabled: true,
    reduxStore,
    persistentStorageService: {
      get: () => 'false',
      store: () => {},
      onDidChange: () => () => {}
    }
  });
  recentCtrl.start();
  const wrap = sbEnv.doc.getElementById('ag-sidebar-archive-box-wrap');
  assert.ok(wrap);
  assert.equal(wrap.getAttribute('data-ag-ws-owned'), 'true');
  assert.equal(wrap.getAttribute('data-ag-meter-ui'), 'true');
  assert.equal(sbEnv.doc.querySelector('.ag-sb-archive-box-count').textContent, '12');

  sbEnv.win.resetComputedStyleCalls();
  rectCalls = 0;
  for (let k = 0; k < 20; k += 1) {
    recentCtrl.syncAll();
  }
  assert.equal(sbEnv.win.getComputedStyleCalls(), 0);
  assert.equal(rectCalls, 0);
  recentCtrl.dispose();
});

test('W69-P2-2: real Chromium 4-polarity contrast verification for .ag-scc-heavy-media-pill (>= 4.5:1 across Stock Dark, Nord Warm Dark, Stock Light, Solarized Warm Light)', async (t) => {
  const browserInfo = findBrowserExecutable();
  const browserExe = typeof browserInfo === 'string' ? browserInfo : browserInfo?.path || '';
  if (!browserExe) {
    t.skip('No local Chromium/Edge executable');
    return;
  }
  const userDataDir = mkTmpDir(t, 'acv-w69-cdp-');
  const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><script src="/ui.js"></script></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.url === '/ui.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js'), 'utf8'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  let proc = null;
  let ws = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('CDP startup timeout')), 15000);
      const onData = (chunk) => {
        buf += String(chunk);
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
    });
    const listUrl = wsUrl
      .replace(/^ws:\/\//, 'http://')
      .replace(/\/devtools\/browser\/.*$/, '/json/list');
    const targets = await new Promise((resolve, reject) => {
      http
        .get(listUrl, (r) => {
          let data = '';
          r.on('data', (c) => {
            data += c;
          });
          r.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          });
        })
        .on('error', reject);
    });
    const pageTarget =
      targets.find((x) => x.type === 'page' && x.webSocketDebuggerUrl) || targets[0];
    ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let nextId = 1;
    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const onMsg = (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.id === id) {
            ws.removeEventListener('message', onMsg);
            if (msg.error) reject(new Error(msg.error.message));
            else resolve(msg.result);
          }
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await sendCdp('Runtime.enable');
    const evalRes = await sendCdp('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        for (let w = 0; w < 100 && !window.__AGSessionStorageUi; w += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const palettes = [
          { name: 'stock-dark', tone: 'dark', vars: { '--ag-host-bg': '#18191e', '--ag-panel-card': '#22262e', '--ag-panel-inset': '#14171d', '--ag-host-fg': '#f4f4f6' } },
          { name: 'nord-warm-dark', tone: 'dark', vars: { '--ag-host-bg': '#2e3440', '--ag-panel-card': '#383e49', '--ag-panel-inset': '#262b34', '--ag-host-fg': '#eceff4' } },
          { name: 'stock-light', tone: 'light', vars: { '--ag-host-bg': '#ffffff', '--ag-panel-card': '#f6f7f9', '--ag-panel-inset': '#eef0f4', '--ag-host-fg': '#18181b' } },
          { name: 'solarized-warm-light', tone: 'light', vars: { '--ag-host-bg': '#fdf6e3', '--ag-panel-card': '#f3ecd8', '--ag-panel-inset': '#e6dec6', '--ag-host-fg': '#2e3c43' } }
        ];
        const parseRgb = (str) => {
          const m = String(str || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
          if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
          const sm = String(str || '').match(/color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)/i);
          if (sm) return [Math.round(Number(sm[1]) * 255), Math.round(Number(sm[2]) * 255), Math.round(Number(sm[3]) * 255)];
          return null;
        };
        const relLum = ([r, g, b]) => {
          const f = (x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const contrast = (c1, c2) => {
          const a = parseRgb(c1), b = parseRgb(c2);
          if (!a || !b) return 0;
          const l1 = relLum(a), l2 = relLum(b);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        const MB = 1024 * 1024;
        const ctrl = window.__AGSessionStorageUi.createSessionStorageUiController({
          document,
          window,
          lang: 'zh-CN',
          showTopbarPill: false,
          showSidebarBadges: false,
          initialSnapshot: {
            sessions: [
              {
                conversationId: 'f6900001-1111-4111-8111-111111111111',
                title: 'Heavy Media Session',
                totalBytes: 50 * MB,
                transcriptBytes: 5 * MB,
                mediaBytes: 40 * MB,
                tempSystemBytes: 5 * MB,
                artifactOtherBytes: 0,
                reclaimableBytes: 5 * MB,
                updatedAtMs: Date.now() - 20 * 86400000
              }
            ]
          }
        });
        ctrl.start();
        ctrl.openCleanupCenter({ initialTab: 'all', refreshOnOpen: false });
        const out = [];
        for (const p of palettes) {
          document.documentElement.setAttribute('data-ag-popover-tone', p.tone);
          for (const [k, v] of Object.entries(p.vars)) {
            document.documentElement.style.setProperty(k, v);
          }
          window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change', { detail: { tone: p.tone } }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const pill = document.querySelector('.ag-scc-heavy-media-pill');
          const cs = getComputedStyle(pill);
          out.push({ name: p.name, color: cs.color, bg: cs.backgroundColor, ratio: contrast(cs.color, cs.backgroundColor) });
        }
        ctrl.dispose();
        return out;
      })()`
    });
    const results = evalRes?.result?.value;
    assert.equal(Array.isArray(results) && results.length, 4);
    for (const r of results) {
      assert.ok(
        r.ratio >= 4.5,
        `${r.name}: .ag-scc-heavy-media-pill contrast must be >= 4.5:1 (actual=${r.ratio.toFixed(2)}, fg=${r.color}, bg=${r.bg})`
      );
    }
  } finally {
    try {
      ws?.close();
    } catch {}
    try {
      proc?.kill('SIGKILL');
    } catch {}
    try {
      server.close();
    } catch {}
  }
});
