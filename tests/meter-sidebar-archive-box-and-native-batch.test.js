'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const batchMod = require('../lib/meter-session-batch.js');
const collector = require('../lib/meter-collector.js');
const sidebarRecent = require('../src/renderer/sidebar-recent.js');
const contextMenuHub = require('../src/renderer/context-menu-hub.js');
const batchUi = require('../src/renderer/session-batch-manager.js');

function createMiniDom() {
  class MiniNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.nodeType = 1;
      this.children = [];
      this.parentElement = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this._textContent = '';
      this._innerHTML = '';
      this.id = '';
      this.className = '';
      this.classList = {
        add: (...cls) => {
          const cur = new Set(
            String(this.className || '')
              .split(/\s+/)
              .filter(Boolean)
          );
          for (const c of cls) cur.add(c);
          this.className = Array.from(cur).join(' ');
        },
        remove: (...cls) => {
          const cur = new Set(
            String(this.className || '')
              .split(/\s+/)
              .filter(Boolean)
          );
          for (const c of cls) cur.delete(c);
          this.className = Array.from(cur).join(' ');
        },
        contains: (c) =>
          String(this.className || '')
            .split(/\s+/)
            .includes(c),
        toggle: (c, force) => {
          const has = this.classList.contains(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        }
      };
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement || cur === doc.body || cur === doc.head) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get nextElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? this.parentElement.children[idx + 1] || null : null;
    }

    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] || null : null;
    }

    get firstChild() {
      return this.children[0] || null;
    }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join('');
    }

    set textContent(v) {
      this._textContent = String(v ?? '');
      this.children = [];
    }

    get innerHTML() {
      return this._innerHTML || this.textContent;
    }

    set innerHTML(v) {
      this._innerHTML = String(v ?? '');
      this.children = [];
      // Parse minimal span/button structure for archive box and menu items
      const str = this._innerHTML;
      const classMatches = Array.from(
        str.matchAll(/<span[^>]*class="([^"]+)"[^>]*>(.*?)<\/span>/g)
      );
      for (const m of classMatches) {
        const sp = new MiniNode('span');
        sp.className = m[1];
        sp.parentElement = this;
        const innerSpans = Array.from(
          m[2].matchAll(/<span[^>]*class="([^"]+)"[^>]*>([^<]*)<\/span>/g)
        );
        if (innerSpans.length > 0) {
          for (const im of innerSpans) {
            const isp = new MiniNode('span');
            isp.className = im[1];
            isp._textContent = im[2];
            isp.parentElement = sp;
            sp.children.push(isp);
          }
        } else {
          sp._textContent = m[2].replace(/<[^>]+>/g, '');
        }
        this.children.push(sp);
      }
    }

    setAttribute(k, v) {
      const val = String(v);
      this.attributes.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'class') this.className = val;
    }

    getAttribute(k) {
      if (k === 'id') return this.id || this.attributes.get('id') || null;
      if (k === 'class') return this.className || this.attributes.get('class') || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }

    hasAttribute(k) {
      return this.attributes.has(k) || (k === 'id' && Boolean(this.id));
    }

    removeAttribute(k) {
      this.attributes.delete(k);
      if (k === 'id') this.id = '';
    }

    appendChild(child) {
      if (!child) return child;
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentElement) child.remove();
      child.parentElement = this;
      if (!ref) {
        this.children.push(child);
        return child;
      }
      const idx = this.children.indexOf(ref);
      if (idx === -1) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentElement = null;
      }
      return child;
    }

    remove() {
      if (this.parentElement) this.parentElement.removeChild(this);
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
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
      const event = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
      if (!event.target) event.target = this;
      const list = Array.from(this.listeners.get(event.type) || []);
      for (const fn of list) fn(event);
      return true;
    }

    click() {
      this.dispatchEvent({
        type: 'click',
        target: this,
        preventDefault() {},
        stopPropagation() {}
      });
    }

    matches(sel) {
      const parts = String(sel || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (matchesSingle(this, p)) return true;
      }
      return false;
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
        for (const ch of n.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, right: 240, bottom: 32, width: 240, height: 32 };
    }
  }

  function matchesSingle(node, sel) {
    const clean = sel.trim();
    if (!clean) return false;
    const tokens = clean.split(/\s+/);
    const leaf = tokens[tokens.length - 1];
    if (!matchSimple(node, leaf)) return false;
    if (tokens.length === 1) return true;
    let cur = node.parentElement;
    let ti = tokens.length - 2;
    while (cur && ti >= 0) {
      if (matchSimple(cur, tokens[ti])) ti -= 1;
      cur = cur.parentElement;
    }
    return ti < 0;
  }

  function matchSimple(node, simple) {
    let rem = simple;
    const tagMatch = rem.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (node.tagName !== tagMatch[1].toUpperCase()) return false;
      rem = rem.slice(tagMatch[1].length);
    }
    const idMatch = rem.match(/#([a-zA-Z0-9_-]+)/g);
    if (idMatch) {
      for (const m of idMatch) {
        if (node.id !== m.slice(1)) return false;
        rem = rem.replace(m, '');
      }
    }
    const attrMatches = Array.from(rem.matchAll(/\[([^\]=^$*]+)(?:([*^$]?=)"([^"]*)")?\]/g));
    for (const am of attrMatches) {
      const attrName = am[1];
      const op = am[2];
      const val = am[3];
      const actual = node.getAttribute(attrName);
      if (!op) {
        if (actual === null) return false;
      } else if (op === '=') {
        if (actual !== val) return false;
      } else if (op === '^=') {
        if (!actual || !actual.startsWith(val)) return false;
      } else if (op === '*=') {
        if (!actual || !actual.includes(val)) return false;
      }
      rem = rem.replace(am[0], '');
    }
    const clsMatches = rem.match(/\.([a-zA-Z0-9_-]+)/g);
    if (clsMatches) {
      for (const cm of clsMatches) {
        if (!node.classList.contains(cm.slice(1))) return false;
      }
    }
    return true;
  }

  const doc = {
    documentElement: null,
    head: null,
    body: null,
    hidden: false,
    visibilityState: 'visible',
    listeners: new Map(),
    createElement: (tag) => new MiniNode(tag),
    getElementById: (id) => {
      const find = (n) => {
        if (!n) return null;
        if (n.id === id) return n;
        for (const ch of n.children) {
          const hit = find(ch);
          if (hit) return hit;
        }
        return null;
      };
      return find(doc.documentElement);
    },
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const list = Array.from(this.listeners.get(ev.type) || []);
      for (const fn of list) fn(ev);
      return true;
    }
  };
  doc.documentElement = new MiniNode('html');
  doc.head = new MiniNode('head');
  doc.body = new MiniNode('body');
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    KeyboardEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key;
      }
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const list = Array.from(winListeners.get(ev.type) || []);
      for (const fn of list) fn(ev);
      return true;
    }
  };
  return { doc, win };
}

test('PR1-01: sidebarArchiveBoxEnabled 默认开启且支持持久化关闭与重新开启', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pr1-pref-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const defPrefs = collector.getPluginSettings({ stateDir: tmpDir });
  assert.equal(defPrefs.sidebarArchiveBoxEnabled, true, 'sidebarArchiveBoxEnabled 必须默认开启');

  collector.savePluginSettings({ sidebarArchiveBoxEnabled: false }, { stateDir: tmpDir });
  const offPrefs = collector.getPluginSettings({ stateDir: tmpDir });
  assert.equal(offPrefs.sidebarArchiveBoxEnabled, false);

  collector.savePluginSettings({ sidebarArchiveBoxEnabled: true }, { stateDir: tmpDir });
  const onPrefs = collector.getPluginSettings({ stateDir: tmpDir });
  assert.equal(onPrefs.sidebarArchiveBoxEnabled, true);
});

test('PR1-02: 批量删除完整备份并联动删除 brain/ + conversations/*.pb/.sqlite* + annotations/*.pbtxt，隔离 media_cas，支持 SHA-256 无损撤销与运行中硬拦截', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pr1-batch-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const appDataDir = path.join(tmpRoot, 'appdata');
  const stateDir = path.join(tmpRoot, 'state');
  const cid = '11111111-2222-3333-4444-555555555555';
  const runningCid = '99999999-2222-3333-4444-555555555555';

  fs.mkdirSync(path.join(appDataDir, 'brain', cid), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'brain', runningCid), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'annotations'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'media_cas'), { recursive: true });

  const brainFile = path.join(appDataDir, 'brain', cid, 'artifact.md');
  const pbFile = path.join(appDataDir, 'conversations', `${cid}.pb`);
  const sqliteFile = path.join(appDataDir, 'conversations', `${cid}.sqlite`);
  const annFile = path.join(appDataDir, 'annotations', `${cid}.pbtxt`);
  const mediaCasFile = path.join(appDataDir, 'media_cas', 'shared_blob_hash.png');

  fs.writeFileSync(brainFile, '# Artifact content');
  fs.writeFileSync(pbFile, 'PB_BINARY_PAYLOAD_123456');
  fs.writeFileSync(sqliteFile, 'SQLITE_PAYLOAD_123456');
  fs.writeFileSync(annFile, 'title:"测试对话" archived:true');
  fs.writeFileSync(mediaCasFile, 'SHARED_MEDIA_DO_NOT_DELETE');

  // Running session hard lock check
  const tokenRun = batchMod.issueBatchConfirmToken({
    action: 'delete',
    sessionIds: [cid, runningCid]
  });
  const blockedRes = batchMod.batchDeleteSessionsWithBackup(
    {
      sessionIds: [cid, runningCid],
      runningSessionIds: [runningCid],
      confirmed: true,
      confirmToken: tokenRun
    },
    { appDataDir, stateDir }
  );
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.code, 'RUNNING_SESSION_LOCKED');
  assert.deepEqual(blockedRes.blockedRunningIds, [runningCid]);

  // Safe delete with companion files backup + undo
  const token = batchMod.issueBatchConfirmToken({ action: 'delete', sessionIds: [cid] });
  const delRes = batchMod.batchDeleteSessionsWithBackup(
    { sessionIds: [cid], confirmed: true, confirmToken: token },
    { appDataDir, stateDir }
  );
  assert.equal(delRes.ok, true);
  assert.equal(fs.existsSync(brainFile), false);
  assert.equal(fs.existsSync(pbFile), false, '应联动删除 conversations/<cid>.pb');
  assert.equal(fs.existsSync(sqliteFile), false, '应联动删除 conversations/<cid>.sqlite');
  assert.equal(fs.existsSync(annFile), false, '应联动删除 annotations/<cid>.pbtxt');
  assert.equal(fs.existsSync(mediaCasFile), true, 'media_cas 共享内容池必须严格隔离保留');

  const undoRes = batchMod.undoBatchTransaction(delRes.txId, { appDataDir, stateDir });
  assert.equal(undoRes.ok, true);
  assert.equal(fs.readFileSync(brainFile, 'utf8'), '# Artifact content');
  assert.equal(fs.readFileSync(pbFile, 'utf8'), 'PB_BINARY_PAYLOAD_123456');
  assert.equal(fs.readFileSync(sqliteFile, 'utf8'), 'SQLITE_PAYLOAD_123456');
  assert.equal(fs.readFileSync(annFile, 'utf8'), 'title:"测试对话" archived:true');

  // Permanent skipBackup mode
  const permToken = batchMod.issueBatchConfirmToken({ action: 'delete', sessionIds: [cid] });
  const permRes = batchMod.batchDeleteSessionsWithBackup(
    {
      sessionIds: [cid],
      confirmed: true,
      confirmToken: permToken,
      skipBackup: true,
      permanentConfirmed: true
    },
    { appDataDir, stateDir }
  );
  assert.equal(permRes.ok, true);
  assert.equal(permRes.permanent, true);
  assert.equal(permRes.txId, '');
  assert.equal(fs.existsSync(pbFile), false);
  assert.equal(fs.existsSync(mediaCasFile), true);
});

test('PR1-03: 底部账号栏上方归档箱按钮切换原生「仅限已归档」、自动隐藏最新会话并在右键提供「取消归档」', async () => {
  const { doc, win } = createMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  sidebar.appendChild(listEl);

  // Native customize button + simulated popover with Archived Only switch
  const customizeBtn = doc.createElement('button');
  customizeBtn.setAttribute('data-testid', 'customize-sidebar-button');
  sidebar.appendChild(customizeBtn);

  let nativeArchivedOnly = false;
  let customizerPopover = null;
  customizeBtn.addEventListener('click', () => {
    if (customizerPopover && customizerPopover.isConnected) {
      customizerPopover.remove();
      customizerPopover = null;
      return;
    }
    customizerPopover = doc.createElement('div');
    customizerPopover.setAttribute('data-radix-popover-content', '');
    const archItem = doc.createElement('button');
    archItem.setAttribute('role', 'menuitemcheckbox');
    archItem.setAttribute('aria-checked', nativeArchivedOnly ? 'true' : 'false');
    archItem.textContent = '仅限已归档';
    archItem.addEventListener('click', () => {
      nativeArchivedOnly = !nativeArchivedOnly;
      archItem.setAttribute('aria-checked', nativeArchivedOnly ? 'true' : 'false');
    });
    customizerPopover.appendChild(archItem);
    doc.body.appendChild(customizerPopover);
  });

  // Bottom account host bar (where Archive Box must mount right above!)
  const footerWrap = doc.createElement('div');
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footerWrap.appendChild(acctHost);
  sidebar.appendChild(footerWrap);
  doc.body.appendChild(sidebar);

  const archivedCid = 'aaaa1111-bbbb-cccc-dddd-eeeeffff0001';
  const activeCid = 'aaaa1111-bbbb-cccc-dddd-eeeeffff0002';
  const unarchiveCalls = [];
  const fakeAgentService = {
    async updateConversationAnnotations(req) {
      unarchiveCalls.push(req);
    }
  };
  const fakeStore = {
    _state: {
      trajectorySummaries: {
        summaries: {
          [archivedCid]: { summary: '已归档的老对话', annotations: { archived: true } },
          [activeCid]: { summary: '正常活跃对话', annotations: { archived: false } }
        }
      }
    },
    getState() {
      return this._state;
    },
    dispatch(action) {
      if (action?.type === 'trajectorySummaries/updateAnnotations') {
        const rec = this._state.trajectorySummaries.summaries[action.payload.cascadeId];
        if (rec) rec.annotations = { ...rec.annotations, ...action.payload.annotations };
      }
    }
  };

  const ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: true,
    archiveBoxEnabled: true,
    getArchivedSessionIds: () => [archivedCid],
    agentService: fakeAgentService,
    reduxStore: fakeStore
  });
  ctrl.start();

  // 1) Archive Box button mounted directly above #ag-sidebar-account-host
  const archiveBoxWrap = doc.getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID);
  const archiveBoxBtn = doc.getElementById(sidebarRecent.ARCHIVE_BOX_BTN_ID);
  assert.ok(archiveBoxWrap && archiveBoxBtn, '底部账号栏上方应渲染归档箱快捷按钮');
  assert.equal(archiveBoxWrap.parentElement, footerWrap);
  assert.equal(archiveBoxWrap.nextElementSibling, acctHost, '归档箱必须紧贴在底部账号栏正上方');
  assert.equal(archiveBoxBtn.getAttribute('aria-pressed'), 'false');

  // 2) Clicking Archive Box toggles native Archived Only ON & hides Recent Sessions section
  await ctrl.toggleArchivedOnly(true);
  assert.equal(nativeArchivedOnly, true, '点击归档箱应真实触发原生「仅限已归档」开关开启');
  assert.equal(ctrl.isArchivedOnlyActive(), true);
  assert.equal(archiveBoxBtn.getAttribute('aria-pressed'), 'true');
  const secEl = ctrl.getSectionEl();
  assert.ok(secEl);
  assert.equal(secEl.hidden, true, '开启「仅限已归档」后应自动隐藏最近会话分区');
  assert.equal(secEl.getAttribute('data-yielded-by-archived-only'), 'true');

  // 3) Right-click menu spec on archived item renders Unarchive & executes native unarchive
  const archSpec = sidebarRecent.buildRecentNativeMenuSpec(archivedCid, null, doc, win, 'zh-CN', {
    services: { agentService: fakeAgentService, reduxStore: fakeStore }
  });
  const unarchItem = archSpec.hostItems.find((it) => it && it.id === 'ag_recent_unarchive');
  assert.ok(unarchItem, '已归档会话右键菜单应显示「取消归档」按钮');
  assert.equal(unarchItem.label, '取消归档');

  const execRes = await sidebarRecent.executeRecentHostNativeAction(
    'unarchive',
    { sessionId: archivedCid },
    {
      document: doc,
      window: win,
      services: { agentService: fakeAgentService, reduxStore: fakeStore }
    }
  );
  assert.equal(execRes.ok, true);
  assert.equal(execRes.invoked, true);
  assert.equal(unarchiveCalls.length, 1);
  assert.deepEqual(unarchiveCalls[0], { cascadeId: archivedCid, annotations: { archived: false } });
  assert.equal(
    fakeStore.getState().trajectorySummaries.summaries[archivedCid].annotations.archived,
    false
  );

  // 4) Clicking Archive Box again turns native Archived Only OFF & restores Recent Sessions section
  await ctrl.toggleArchivedOnly(false);
  assert.equal(nativeArchivedOnly, false, '再次点击归档箱应关闭原生「仅限已归档」');
  assert.equal(ctrl.isArchivedOnlyActive(), false);
  assert.equal(archiveBoxBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(secEl.hidden, false, '关闭「仅限已归档」后应恢复最近会话分区');

  // 5) Optional switch turns off Archive Box cleanly
  ctrl.setArchiveBoxEnabled(false);
  assert.equal(doc.getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID), null);

  ctrl.dispose();
});

test('PR1-04: 实机 2.43.1 横向行容器（flex items-center min-w-0）包裹账号栏时，归档箱自动抬升至外层纵向 footer 正上方，绝不覆盖/挤出账号栏', () => {
  const { doc, win } = createMiniDom();
  const sidebar = doc.createElement('aside');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  sidebar.appendChild(listEl);

  // Mirror real Antigravity 2.43.1 jBe() footer DOM:
  // <div class="flex flex-col gap-px pt-2 px-2">
  //   <div class="flex items-center min-w-0">
  //     <div id="ag-sidebar-account-host"></div>
  //     <button data-testid="settings-button" hidden></button>
  //     <span data-testid="sidebar-wsl-label"></span>
  //   </div>
  // </div>
  const footerCol = doc.createElement('div');
  footerCol.className = 'flex flex-col gap-px pt-2 px-2';
  const settingsRow = doc.createElement('div');
  settingsRow.className = 'flex items-center min-w-0';
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  const nativeSettingsBtn = doc.createElement('button');
  nativeSettingsBtn.setAttribute('data-testid', 'settings-button');
  nativeSettingsBtn.setAttribute('data-ag-sa-orig-hidden', 'true');
  nativeSettingsBtn.hidden = true;
  const wslLabel = doc.createElement('span');
  wslLabel.setAttribute('data-testid', 'sidebar-wsl-label');

  settingsRow.appendChild(acctHost);
  settingsRow.appendChild(nativeSettingsBtn);
  settingsRow.appendChild(wslLabel);
  footerCol.appendChild(settingsRow);
  sidebar.appendChild(footerCol);
  doc.body.appendChild(sidebar);

  win.getComputedStyle = (el) => {
    if (el === settingsRow)
      return { display: 'flex', flexDirection: 'row', paddingLeft: '0px', paddingRight: '0px' };
    if (el === footerCol)
      return { display: 'flex', flexDirection: 'column', paddingLeft: '8px', paddingRight: '8px' };
    return { display: 'block', flexDirection: 'row', paddingLeft: '0px', paddingRight: '0px' };
  };

  const ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: false,
    archiveBoxEnabled: true
  });
  ctrl.start();

  const archiveBoxWrap = doc.getElementById(sidebarRecent.ARCHIVE_BOX_WRAP_ID);
  assert.ok(archiveBoxWrap, '应渲染归档箱容器');
  assert.equal(
    archiveBoxWrap.parentElement,
    footerCol,
    '归档箱必须抬升至外层纵向 footerCol 容器，绝不能插入横向 settingsRow 内'
  );
  assert.equal(
    archiveBoxWrap.nextElementSibling,
    settingsRow,
    '归档箱必须紧贴在包裹账号栏的 settingsRow 正上方'
  );
  assert.equal(
    archiveBoxWrap.getAttribute('data-padded-parent'),
    'true',
    '外层 footer 自带 px-2 时应消除重复水平缩进'
  );
  assert.equal(
    acctHost.parentElement,
    settingsRow,
    '账号宿主必须原样保留在 settingsRow 中不被移动'
  );
  assert.equal(
    acctHost.nextElementSibling,
    nativeSettingsBtn,
    'sidebar-account 的锚点健康检查（紧邻隐藏原生 settings-button）必须保持成立'
  );
  assert.equal(
    settingsRow.children.includes(archiveBoxWrap),
    false,
    '横向行容器中绝不能混入 width:100% 的归档箱容器'
  );

  // Compact rail mode also propagates cleanly
  acctHost.setAttribute('data-compact', 'true');
  ctrl.syncAll();
  assert.equal(archiveBoxWrap.getAttribute('data-compact'), 'true');

  ctrl.dispose();
});

test('PR1-05: 静默直改原生 core.storageService (projectsArchivedOnlyView) 零弹窗切换，且外部变更通过 onDidChange 实时双向同步', async () => {
  const { doc, win } = createMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  sidebar.appendChild(listEl);

  const customizeBtn = doc.createElement('button');
  customizeBtn.setAttribute('data-testid', 'customize-sidebar-button');
  let customizeBtnClicks = 0;
  customizeBtn.addEventListener('click', () => {
    customizeBtnClicks += 1;
  });
  sidebar.appendChild(customizeBtn);

  const footerCol = doc.createElement('div');
  footerCol.className = 'flex flex-col pt-2 px-2';
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footerCol.appendChild(acctHost);
  sidebar.appendChild(footerCol);
  doc.body.appendChild(sidebar);

  // Mirror Antigravity BridgeStorageService (y1e) exposed via Md.Provider value.core.storageService
  const cache = new Map();
  const listeners = new Set();
  const fakeBridgeStorage = {
    get(k, fallback) {
      return cache.has(k) ? cache.get(k) : fallback;
    },
    store(k, v) {
      cache.set(k, v);
      for (const fn of [...listeners]) fn({ [k]: v });
    },
    remove(k) {
      cache.delete(k);
      for (const fn of [...listeners]) fn({ [k]: null });
    },
    onDidChange(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }
  };
  const providerFiber = {
    memoizedProps: { value: { core: { storageService: fakeBridgeStorage } } },
    return: null
  };
  listEl.__reactFiber$test = { memoizedProps: {}, return: providerFiber };

  const ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: true,
    archiveBoxEnabled: true
  });
  ctrl.start();

  const btn = doc.getElementById(sidebarRecent.ARCHIVE_BOX_BTN_ID);
  assert.ok(btn);
  assert.equal(btn.getAttribute('aria-pressed'), 'false');

  // Toggle ON via Archive Box -> must write persistent storage directly with 0 clicks on customize-sidebar-button
  const onRes = await ctrl.toggleArchivedOnly();
  assert.equal(onRes.ok, true);
  assert.equal(onRes.active, true);
  assert.equal(
    onRes.via,
    'persistent-storage',
    '必须优先走原生 BridgeStorageService 直改，绝不弹开自定义菜单'
  );
  assert.equal(customizeBtnClicks, 0, '严禁点击 customize-sidebar-button 弹开侧边栏自定义菜单');
  assert.equal(fakeBridgeStorage.get('projectsArchivedOnlyView'), 'true');
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.equal(ctrl.getSectionEl().hidden, true, '开启仅限已归档后应自动隐藏最近会话');

  // Toggle OFF -> still 0 clicks on customize-sidebar-button
  const offRes = await ctrl.toggleArchivedOnly();
  assert.equal(offRes.ok, true);
  assert.equal(offRes.active, false);
  assert.equal(offRes.via, 'persistent-storage');
  assert.equal(customizeBtnClicks, 0);
  assert.equal(fakeBridgeStorage.get('projectsArchivedOnlyView'), 'false');
  assert.equal(btn.getAttribute('aria-pressed'), 'false');
  assert.equal(ctrl.getSectionEl().hidden, false);

  // External native toggle (user manually flips switch in native menu) -> reactive sync via onDidChange
  fakeBridgeStorage.store('projectsArchivedOnlyView', 'true');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ctrl.isArchivedOnlyActive(), true);
  assert.equal(btn.getAttribute('aria-pressed'), 'true');
  assert.equal(ctrl.getSectionEl().hidden, true);

  ctrl.dispose();
  assert.equal(listeners.size, 0, 'dispose 后必须清理 storageService.onDidChange 订阅防止泄漏');
});

test('PR1-06: 第二道零弹窗防线 — 无 persistentStorageService 时通过 React Fiber 直接调用 Oye.setArchivedOnly 且零弹窗', async () => {
  const { doc, win } = createMiniDom();
  const sidebar = doc.createElement('div');
  sidebar.setAttribute('data-testid', 'left-sidebar');
  const listEl = doc.createElement('div');
  listEl.setAttribute('data-testid', 'conversation-list-sidebar');
  sidebar.appendChild(listEl);

  const customizeBtn = doc.createElement('button');
  customizeBtn.setAttribute('data-testid', 'customize-sidebar-button');
  let customizeBtnClicks = 0;
  customizeBtn.addEventListener('click', () => {
    customizeBtnClicks += 1;
  });
  sidebar.appendChild(customizeBtn);

  const footerCol = doc.createElement('div');
  const acctHost = doc.createElement('div');
  acctHost.id = 'ag-sidebar-account-host';
  footerCol.appendChild(acctHost);
  sidebar.appendChild(footerCol);
  doc.body.appendChild(sidebar);

  // Simulate React Fiber tree where sibling component Oye receives { archivedOnly, setArchivedOnly }
  let fiberArchivedOnly = false;
  const oyeFiber = {
    memoizedProps: {
      archivedOnly: false,
      setArchivedOnly(next) {
        fiberArchivedOnly = Boolean(next);
        oyeFiber.memoizedProps.archivedOnly = fiberArchivedOnly;
      }
    },
    child: null,
    sibling: null,
    return: null
  };
  const nyeFiber = { memoizedProps: {}, child: null, sibling: oyeFiber, return: null };
  const parentSidebarFiber = { memoizedProps: {}, child: nyeFiber, sibling: null, return: null };
  nyeFiber.return = parentSidebarFiber;
  oyeFiber.return = parentSidebarFiber;
  customizeBtn.__reactFiber$test = { memoizedProps: {}, return: nyeFiber };

  const ctrl = sidebarRecent.createSidebarRecentController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    enabled: true,
    archiveBoxEnabled: true
  });
  ctrl.start();

  const res = await ctrl.toggleArchivedOnly(true);
  assert.equal(res.ok, true);
  assert.equal(res.active, true);
  assert.equal(res.via, 'react-fiber', '应命中 React Fiber setArchivedOnly 直调');
  assert.equal(fiberArchivedOnly, true);
  assert.equal(customizeBtnClicks, 0, 'React Fiber 直调期间绝不点击 customize-sidebar-button');
  assert.equal(ctrl.getSectionEl().hidden, true);

  const resOff = await ctrl.toggleArchivedOnly(false);
  assert.equal(resOff.ok, true);
  assert.equal(resOff.active, false);
  assert.equal(fiberArchivedOnly, false);
  assert.equal(customizeBtnClicks, 0);
  assert.equal(ctrl.getSectionEl().hidden, false);

  ctrl.dispose();
});

test(
  'PR1-07: 真 Chromium 布局几何 E2E — 归档箱严格渲染在底部账号栏正上方（零覆盖、零横向挤出、左右对齐）且点击静默零弹窗',
  { timeout: 35000 },
  async (t) => {
    const candidates = [
      process.env.AG_CM_TEST_BROWSER,
      process.env.AG_TEST_BROWSER_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium'
    ].filter(Boolean);
    const browserPath =
      candidates.find((p) => {
        try {
          return fs.existsSync(p);
        } catch {
          return false;
        }
      }) || null;
    if (!browserPath) {
      t.skip('No local Chromium/Edge binary available');
      return;
    }

    const rootDir = path.resolve(__dirname, '..');
    const recentJs = fs.readFileSync(path.join(rootDir, 'src/renderer/sidebar-recent.js'), 'utf8');
    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100vw; height: 100vh; overflow: hidden; background: #1e2128; color: #e4e4e7; font-family: system-ui, sans-serif; }
  aside[data-testid="left-sidebar"] {
    width: 260px; height: 100%; overflow: hidden;
    display: flex; flex-direction: column;
    background: #232730; border-right: 1px solid rgba(255,255,255,0.08);
  }
  .conv-scroll { flex: 1 1 0%; min-height: 0; overflow-y: auto; padding: 8px; }
  .footer-sep { margin: 0 8px; height: 1px; background: rgba(255,255,255,0.12); flex-shrink: 0; }
  /* Test non-Tailwind CSS rules too so real getComputedStyle (not className fallback) is exercised */
  .footer-col-box { display: flex; flex-direction: column; gap: 1px; padding: 8px 8px 0; }
  .settings-row-box { display: flex; align-items: center; min-width: 0; }
  #ag-sidebar-account-host {
    display: block; width: 100%; height: 48px; flex: 1 1 auto; min-width: 0;
    background: #2b303c; border-radius: 10px;
  }
</style>
</head>
<body>
  <aside id="left-sidebar" data-testid="left-sidebar">
    <div class="conv-scroll">
      <button id="cust-btn" data-testid="customize-sidebar-button" type="button">Customize</button>
      <div id="conv-list" data-testid="conversation-list-sidebar"></div>
    </div>
    <div class="footer-sep"></div>
    <div id="native-footer-col" class="footer-col-box">
      <div id="native-settings-row" class="settings-row-box">
        <div id="ag-sidebar-account-host">Account Bar</div>
        <button data-testid="settings-button" data-ag-sa-orig-hidden="true" hidden style="display:none !important">Settings</button>
        <span data-testid="sidebar-wsl-label"></span>
      </div>
    </div>
  </aside>
  <script src="/sidebar-recent.js"></script>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      const p = (req.url || '/').split('?')[0];
      if (p === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (p === '/sidebar-recent.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(recentJs);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-archive-box-e2e-'));
    let proc = null;
    let ws = null;
    try {
      proc = spawn(
        browserPath,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--window-size=1280,820',
          `--user-data-dir=${userDataDir}`,
          '--remote-debugging-port=0',
          `http://127.0.0.1:${port}/`
        ],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
      );

      const wsUrl = await new Promise((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(
          () => reject(new Error('DevTools URL timeout: ' + buf.slice(0, 300))),
          15000
        );
        proc.stderr.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
          if (m) {
            clearTimeout(timer);
            resolve(m[1]);
          }
        });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          reject(new Error('Browser exited: ' + code));
        });
      });

      const dbgPort = new URL(wsUrl).port;
      let target = null;
      for (let i = 0; i < 40; i += 1) {
        const list = await new Promise((resolve, reject) => {
          http
            .get(`http://127.0.0.1:${dbgPort}/json`, (r) => {
              let b = '';
              r.on('data', (d) => {
                b += d;
              });
              r.on('end', () => {
                try {
                  resolve(JSON.parse(b));
                } catch (e) {
                  reject(e);
                }
              });
            })
            .on('error', reject);
        });
        target = list.find(
          (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
        );
        if (target?.webSocketDebuggerUrl) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(target?.webSocketDebuggerUrl);

      ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      let rpcId = 0;
      const pending = new Map();
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data || '{}'));
        if (msg.id && pending.has(msg.id)) {
          const { resolve, reject } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        }
      });
      const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = ++rpcId;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
      await send('Runtime.enable');
      for (let i = 0; i < 80; i += 1) {
        const r = await send('Runtime.evaluate', {
          returnByValue: true,
          expression:
            'document.readyState === "complete" && typeof window.AGSidebarRecent !== "undefined"'
        });
        if (r?.result?.value === true) break;
        await new Promise((res) => setTimeout(res, 50));
      }

      const evalRes = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
        let customizeClicks = 0;
        const custBtn = document.getElementById('cust-btn');
        custBtn.addEventListener('click', () => { customizeClicks += 1; });

        const cache = new Map();
        const listeners = new Set();
        const bridgeStorage = {
          get(k, fb) { return cache.has(k) ? cache.get(k) : fb; },
          store(k, v) { cache.set(k, v); for (const fn of [...listeners]) fn({ [k]: v }); },
          remove(k) { cache.delete(k); for (const fn of [...listeners]) fn({ [k]: null }); },
          onDidChange(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }
        };
        const listEl = document.getElementById('conv-list');
        listEl.__reactFiber$live = {
          memoizedProps: {},
          return: { memoizedProps: { value: { core: { storageService: bridgeStorage } } }, return: null }
        };

        const ctrl = window.AGSidebarRecent.createSidebarRecentController({
          document,
          window,
          lang: 'zh-CN',
          enabled: false,
          archiveBoxEnabled: true
        });
        ctrl.start();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const sidebarRect = document.getElementById('left-sidebar').getBoundingClientRect();
        const archiveWrap = document.getElementById('ag-sidebar-archive-box-wrap');
        const archiveBtn = document.getElementById('ag-sidebar-archive-box-btn');
        const acctHost = document.getElementById('ag-sidebar-account-host');
        const archiveRect = archiveBtn.getBoundingClientRect();
        const acctRect = acctHost.getBoundingClientRect();

        // Click Archive Box button directly
        archiveBtn.click();
        await new Promise((r) => setTimeout(r, 30));
        const activeAfterClick = archiveBtn.getAttribute('aria-pressed');
        const storageAfterClick = bridgeStorage.get('projectsArchivedOnlyView');

        // Hit-test both elements at their visual centers & capture parent hierarchy BEFORE dispose()
        const archiveParentId = archiveWrap?.parentElement?.id || '';
        const archiveNextId = archiveWrap?.nextElementSibling?.id || '';
        const archivePaddedParent = archiveWrap?.getAttribute('data-padded-parent') || '';
        const archiveCenterEl = document.elementFromPoint(archiveRect.left + archiveRect.width / 2, archiveRect.top + archiveRect.height / 2);
        const acctCenterEl = document.elementFromPoint(acctRect.left + acctRect.width / 2, acctRect.top + acctRect.height / 2);

        ctrl.dispose();
        return {
          sidebarRight: sidebarRect.right,
          archiveParentId,
          archiveNextId,
          archivePaddedParent,
          archiveRect: { top: archiveRect.top, bottom: archiveRect.bottom, left: archiveRect.left, right: archiveRect.right, width: archiveRect.width, height: archiveRect.height },
          acctRect: { top: acctRect.top, bottom: acctRect.bottom, left: acctRect.left, right: acctRect.right, width: acctRect.width, height: acctRect.height },
          archiveHitOk: Boolean(archiveCenterEl && (archiveCenterEl === archiveBtn || archiveBtn.contains(archiveCenterEl))),
          acctHitOk: Boolean(acctCenterEl && (acctCenterEl === acctHost || acctHost.contains(acctCenterEl))),
          customizeClicks,
          activeAfterClick,
          storageAfterClick
        };
      })()`
      });

      const m = evalRes?.result?.value;
      assert.ok(m, '真 Chromium E2E 应返回几何测量结果');
      assert.equal(
        m.archiveParentId,
        'native-footer-col',
        '归档箱应通过真实 getComputedStyle 抬升至外层纵向 footer 容器'
      );
      assert.equal(m.archiveNextId, 'native-settings-row', '归档箱应紧位于账号行容器之前');
      assert.equal(
        m.archivePaddedParent,
        'true',
        '外层 footer 自带 8px 左右 padding 时应通过真实 getComputedStyle 消除重复缩进'
      );
      assert.ok(
        m.archiveRect.width >= 200 && m.archiveRect.height >= 28,
        `归档箱尺寸应正常: ${JSON.stringify(m.archiveRect)}`
      );
      assert.ok(
        m.acctRect.width >= 200 && m.acctRect.height >= 40,
        `账号栏必须完整可见绝不被挤出: ${JSON.stringify(m.acctRect)}`
      );
      assert.ok(
        m.acctRect.right <= m.sidebarRight + 1,
        `账号栏必须完整留在侧边栏宽度内: acctRight=${m.acctRect.right}, sidebarRight=${m.sidebarRight}`
      );
      assert.ok(
        m.archiveRect.bottom <= m.acctRect.top + 1,
        `归档箱必须严格位于账号栏正上方（无重叠）: archiveBottom=${m.archiveRect.bottom}, acctTop=${m.acctRect.top}`
      );
      assert.ok(
        Math.abs(m.archiveRect.left - m.acctRect.left) <= 2,
        `归档箱与账号栏左侧应对齐: ${m.archiveRect.left} vs ${m.acctRect.left}`
      );
      assert.ok(
        Math.abs(m.archiveRect.right - m.acctRect.right) <= 2,
        `归档箱与账号栏右侧应对齐: ${m.archiveRect.right} vs ${m.acctRect.right}`
      );
      assert.equal(m.archiveHitOk, true, '归档箱中心点必须可点击命中');
      assert.equal(m.acctHitOk, true, '账号栏中心点必须未被遮挡且可点击命中');
      assert.equal(m.customizeClicks, 0, '点击归档箱必须零弹窗，绝不点击 customize-sidebar-button');
      assert.equal(m.activeAfterClick, 'true');
      assert.equal(m.storageAfterClick, 'true');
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
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {}
    }
  }
);
