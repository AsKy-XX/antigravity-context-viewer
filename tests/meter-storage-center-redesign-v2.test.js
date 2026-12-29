'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const collector = require('../lib/meter-collector');
const storageStats = require('../lib/meter-session-storage-stats');
const bookmarksMod = require('../lib/meter-session-bookmarks');
const storageUi = require('../src/renderer/session-storage-ui');

const COLOR_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function createMiniDom() {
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
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(val) {
      this.children = [];
      this._textContent = String(val ?? '');
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
      this.children = [];
      this._textContent = '';
      if (this._innerHTML.includes('<span')) {
        const matches = this._innerHTML.matchAll(/<span([^>]*)>([\s\S]*?)<\/span>/g);
        for (const m of matches) {
          const sp = new MiniElement('span', this.ownerDocument);
          const attrs = m[1] || '';
          const cm = attrs.match(/class="([^"]+)"/);
          if (cm) sp.className = cm[1];
          sp._textContent = m[2] || '';
          this.appendChild(sp);
        }
      }
    }
    get outerHTML() {
      const attrs = Array.from(this.attributes.entries())
        .map(([k, v]) => ` ${k}="${v}"`)
        .join('');
      const inner = this.children.length
        ? this.children.map((c) => c.outerHTML).join('')
        : this._innerHTML || this._textContent;
      return `<${this.tagName.toLowerCase()}${attrs}>${inner}</${this.tagName.toLowerCase()}>`;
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
      const idx = ref ? this.children.indexOf(ref) : -1;
      child.parentElement = this;
      child.parentNode = this;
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
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const event = { target: this, preventDefault() {}, stopPropagation() {}, ...(ev || {}) };
      for (const fn of Array.from(this.listeners.get(event.type) || [])) fn(event);
      return true;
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
    getBoundingClientRect() {
      return { left: 100, top: 40, right: 900, bottom: 700, width: 800, height: 660 };
    }
    matches(sel) {
      return String(sel || '')
        .split(',')
        .some((raw) => {
          let s = raw.trim();
          if (!s) return false;
          const attrs = [];
          s = s.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, ak, av) => {
            attrs.push([ak, av]);
            return '';
          });
          for (const [ak, av] of attrs) {
            if (!this.attributes.has(ak)) return false;
            if (av !== undefined && this.attributes.get(ak) !== av) return false;
          }
          if (s.startsWith('#')) return this.id === s.slice(1);
          if (s.startsWith('.'))
            return s
              .slice(1)
              .split('.')
              .every((c) => this.classList.contains(c));
          if (!s || s === '*') return attrs.length > 0;
          const dotIdx = s.indexOf('.');
          if (dotIdx > 0) {
            const tg = s.slice(0, dotIdx).toUpperCase();
            const cls = s.slice(dotIdx + 1).split('.');
            return this.tagName === tg && cls.every((c) => this.classList.contains(c));
          }
          return this.tagName === s.toUpperCase();
        });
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
  }

  const docListeners = new Map();
  const doc = {
    visibilityState: 'visible',
    hidden: false,
    activeElement: null,
    createElement(tag) {
      return new MiniElement(tag, doc);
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
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const e = { preventDefault() {}, stopPropagation() {}, ...(ev || {}) };
      for (const fn of Array.from(docListeners.get(e.type) || [])) fn(e);
      return e;
    }
  };
  doc.documentElement = new MiniElement('html', doc);
  doc.documentElement.isConnected = true;
  doc.head = new MiniElement('head', doc);
  doc.body = new MiniElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const storageMap = new Map();
  const winListeners = new Map();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 860,
    location: { pathname: '/', href: 'http://localhost/' },
    localStorage: {
      getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
      setItem: (k, v) => {
        storageMap.set(String(k), String(v));
      },
      removeItem: (k) => {
        storageMap.delete(String(k));
      }
    },
    CustomEvent: class {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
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
      for (const fn of Array.from(winListeners.get(ev?.type) || [])) fn(ev);
      return true;
    }
  };
  return { doc, win, storageMap };
}

test('PR2-01: 修复弹窗内 --ag-st-cat-* 变量作用域、严格字重 <= 500 且零彩色 Emoji', () => {
  const css = storageUi.buildSessionStorageCss();
  const modalBlockMatch = css.match(/#ag-storage-cleanup-modal\s*\{[\s\S]*?\}/);
  assert.ok(modalBlockMatch, 'CSS 必须包含 #ag-storage-cleanup-modal 规则');
  assert.match(modalBlockMatch[0], /--ag-st-cat-transcript:\s*var\(--ag-scc-cat-transcript\)/);
  assert.match(modalBlockMatch[0], /--ag-st-cat-media:\s*var\(--ag-scc-cat-media\)/);
  assert.match(modalBlockMatch[0], /--ag-st-cat-temp:\s*var\(--ag-scc-cat-temp\)/);
  assert.match(modalBlockMatch[0], /--ag-st-cat-artifact:\s*var\(--ag-scc-cat-artifact\)/);

  const weights = Array.from(css.matchAll(/font-weight:\s*(\d+)/g)).map((m) => Number(m[1]));
  assert.ok(weights.length > 0);
  for (const w of weights) {
    assert.ok(w <= 500, `CSS font-weight 必须 <= 500，实际发现 ${w}`);
  }
  assert.equal(COLOR_EMOJI_RE.test(css), false, 'CSS 不得包含彩色 Emoji');
});

test('PR2-02: 从会话 A 顶栏打开默认聚焦 Tab 1、宿主侧栏标题优先于首句提示词，支持无缝切换全局与回归', async () => {
  const { doc, win } = createMiniDom();
  const header = doc.createElement('header');
  header.setAttribute('data-testid', 'conversation-header');
  doc.body.appendChild(header);

  const nowMs = Date.now();
  const MB = 1024 * 1024;
  const cidA = 'aaaa1111-1111-4111-8111-111111111111';
  const cidB = 'bbbb2222-2222-4222-8222-222222222222';
  win.location.pathname = `/c/${cidA}`;

  const snap = {
    sessions: [
      {
        conversationId: cidA,
        title: '',
        titleSource: 'fallback_prompt',
        promptSnippet: '请你帮我把整个数据库架构重新审查一遍...',
        workspaceLabel: 'antigravity-context-viewer',
        totalBytes: 85 * MB,
        transcriptBytes: 40 * MB,
        mediaBytes: 25 * MB,
        tempSystemBytes: 15 * MB,
        artifactOtherBytes: 5 * MB,
        reclaimableBytes: 12 * MB,
        reclaimableFileCount: 4,
        reclaimBreakdown: {
          step_output: { count: 3, bytes: 10 * MB },
          scratch: { count: 1, bytes: 2 * MB }
        },
        fileCount: 30,
        updatedAtMs: nowMs - 2 * 3600 * 1000,
        draftCount: 1,
        draftBytes: 512,
        draftPreview: '未发送的架构重构待办草稿',
        bookmarkCount: 2,
        bookmarkBytes: 1024,
        bookmarksPreview: [
          { id: 'bm-1', snippet: '关键索引锁分析结论' },
          { id: 'bm-2', snippet: '回滚方案要点' }
        ]
      },
      {
        conversationId: cidB,
        title: '',
        titleSource: 'fallback_prompt',
        promptSnippet: '这是一段仅靠首句预览兜底的历史对话',
        workspaceLabel: 'legacy-app',
        totalBytes: 20 * MB,
        transcriptBytes: 18 * MB,
        mediaBytes: 0,
        tempSystemBytes: 2 * MB,
        artifactOtherBytes: 0,
        reclaimableBytes: 2 * MB,
        fileCount: 8,
        updatedAtMs: nowMs - 45 * 24 * 3600 * 1000
      }
    ]
  };

  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    activeConversationId: cidA,
    getActiveConversationId: () => cidA,
    getHeaderElement: () => header,
    initialSnapshot: snap,
    resolveSessionMeta: (cid) =>
      cid === cidA
        ? {
            title: '磁盘管理中心重构设计',
            workspaceLabel: 'antigravity-context-viewer',
            archived: false
          }
        : null,
    onReclaimStorage: async () => ({ ok: true })
  });

  ctrl.start();
  const openBtn = doc.getElementById('ag-topbar-open-cleanup-btn');
  assert.ok(openBtn);
  openBtn.click();

  assert.equal(ctrl.getActiveTab(), 'focus');
  assert.equal(ctrl.getFocusedSessionId(), cidA);
  assert.equal(doc.getElementById('ag-scc-panel-focus').hidden, false);
  assert.equal(doc.getElementById('ag-scc-panel-all').hidden, true);
  const focusTitleEl = doc.querySelector('[data-testid="ag-scc-focus-title"]');
  assert.equal(
    focusTitleEl.textContent,
    '磁盘管理中心重构设计',
    '必须优先显示侧栏真实标题而非首句提示词'
  );
  assert.ok(
    doc.getElementById('ag-scc-panel-focus').textContent.includes('未发送的架构重构待办草稿'),
    '当前会话面板应就地展示草稿预览'
  );
  assert.ok(
    doc.getElementById('ag-scc-panel-focus').textContent.includes('关键索引锁分析结论'),
    '当前会话面板应就地展示书签摘要'
  );
  assert.equal(
    COLOR_EMOJI_RE.test(doc.getElementById('ag-storage-cleanup-modal').outerHTML),
    false
  );

  doc.getElementById('ag-scc-focus-switch-all-btn').click();
  assert.equal(ctrl.getActiveTab(), 'all');
  assert.equal(doc.getElementById('ag-scc-panel-all').hidden, false);
  assert.equal(
    doc.getElementById('ag-scc-current-anchor-bar').hidden,
    false,
    '全局 Tab 应显示当前会话锚点条'
  );
  const rowB = doc.querySelector(`[data-session-row-id="${cidB}"]`);
  assert.ok(
    rowB && rowB.textContent.includes('首句预览'),
    '无侧栏标题时回退首句应显式标注「首句预览」'
  );

  doc.getElementById('ag-scc-anchor-focus-btn').click();
  assert.equal(ctrl.getActiveTab(), 'focus');
  ctrl.dispose();
});

test('PR2-03: 时间排序正逆序翻转、年龄与原生归档箱筛选、近 7 天保护开关与布局记忆', async () => {
  const { doc, win, storageMap } = createMiniDom();
  const nowMs = Date.now();
  const DAY = 24 * 3600 * 1000;
  const MB = 1024 * 1024;
  const cidOld = '10000000-0000-4000-8000-000000000001';
  const cidMid = '10000000-0000-4000-8000-000000000002';
  const cidFresh = '10000000-0000-4000-8000-000000000003';
  const cidArch = '10000000-0000-4000-8000-000000000004';

  const unarchiveCalls = [];
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    showTopbarPill: false,
    showSidebarBadges: false,
    initialSnapshot: {
      sessions: [
        {
          conversationId: cidFresh,
          title: '今天新建的会话',
          totalBytes: 10 * MB,
          transcriptBytes: 5 * MB,
          mediaBytes: 0,
          tempSystemBytes: 5 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 5 * MB,
          updatedAtMs: nowMs - 2 * 3600 * 1000
        },
        {
          conversationId: cidMid,
          title: '两周前的会话',
          totalBytes: 30 * MB,
          transcriptBytes: 20 * MB,
          mediaBytes: 0,
          tempSystemBytes: 10 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 10 * MB,
          updatedAtMs: nowMs - 14 * DAY
        },
        {
          conversationId: cidOld,
          title: '百天前的老会话',
          totalBytes: 5 * MB,
          transcriptBytes: 3 * MB,
          mediaBytes: 0,
          tempSystemBytes: 2 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 2 * MB,
          updatedAtMs: nowMs - 110 * DAY
        },
        {
          conversationId: cidArch,
          title: '原生已归档的旧项目',
          totalBytes: 15 * MB,
          transcriptBytes: 15 * MB,
          mediaBytes: 0,
          tempSystemBytes: 0,
          artifactOtherBytes: 0,
          reclaimableBytes: 0,
          archived: true,
          updatedAtMs: nowMs - 40 * DAY
        }
      ]
    },
    onReclaimStorage: async (payload) => {
      if (payload.action === 'unarchiveSessions') {
        unarchiveCalls.push(payload.conversationIds);
        return {
          ok: true,
          action: 'unarchiveSessions',
          archived: false,
          sessionIds: payload.conversationIds
        };
      }
      return { ok: true };
    }
  });

  ctrl.start();
  ctrl.openCleanupCenter({ refreshOnOpen: false });

  const freshCb = doc.querySelector(`.ag-scc-row-checkbox[data-session-id="${cidFresh}"]`);
  const midCb = doc.querySelector(`.ag-scc-row-checkbox[data-session-id="${cidMid}"]`);
  assert.equal(freshCb.checked, false, '开启近 7 天保护后不得默认勾选今天新建会话');
  assert.equal(midCb.checked, true, '超过 7 天的可回收会话可被勾选');

  const timeSortBtn = doc.querySelector('[data-ag-scc-sort="time"]');
  timeSortBtn.click();
  const ascIds = doc
    .querySelectorAll('.ag-scc-row')
    .map((r) => r.getAttribute('data-session-row-id'));
  assert.deepEqual(ascIds, [cidOld, cidArch, cidMid, cidFresh], '按时间首次点击应为最久未用优先');

  timeSortBtn.click();
  const descIds = doc
    .querySelectorAll('.ag-scc-row')
    .map((r) => r.getAttribute('data-session-row-id'));
  assert.deepEqual(
    descIds,
    [cidFresh, cidMid, cidArch, cidOld],
    '再次点击按时间应翻转为最近活跃优先'
  );

  doc.querySelector('[data-ag-scc-age="90d"]').click();
  assert.deepEqual(
    doc.querySelectorAll('.ag-scc-row').map((r) => r.getAttribute('data-session-row-id')),
    [cidOld]
  );

  doc.querySelector('[data-ag-scc-age="archived"]').click();
  assert.deepEqual(
    doc.querySelectorAll('.ag-scc-row').map((r) => r.getAttribute('data-session-row-id')),
    [cidArch]
  );
  const unarchBtn = doc.querySelector(`[data-ag-unarchive-session-id="${cidArch}"]`);
  assert.ok(unarchBtn, '已归档筛选视图内应提供就地「取消归档」按钮');
  unarchBtn.click();
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(unarchiveCalls, [[cidArch]]);

  doc.getElementById('ag-scc-toggle-overview-btn').click();
  assert.equal(ctrl.getLayoutState().overviewCollapsed, true);
  assert.ok(storageMap.get('ag_storage_modal_layout_v2').includes('"overviewCollapsed":true'));

  ctrl.dispose();
});

test('PR2-04: 后端 L2 归档瘦身、L3 六道安全边界联动删除（运行中拦截 + 防串台令牌 + media_cas 隔离 + 保险箱还原 / DELETE 永久删除）与清空保险箱', async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pr2-e2e-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const appDataDir = path.join(tmpRoot, 'appdata');
  const stateDir = path.join(tmpRoot, 'state');
  const nowMs = Date.now();
  const oldMtime = new Date(nowMs - 10 * 24 * 3600 * 1000);

  const cid1 = '22222222-1111-4111-8111-111111111111';
  const cidRun = '33333333-1111-4111-8111-111111111111';

  fs.mkdirSync(path.join(appDataDir, 'brain', cid1, 'scratch'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'brain', cidRun), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'annotations'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'media_cas'), { recursive: true });

  const scratchFile = path.join(appDataDir, 'brain', cid1, 'scratch', 'big.tmp');
  const pbFile = path.join(appDataDir, 'conversations', `${cid1}.pb`);
  const annFile = path.join(appDataDir, 'annotations', `${cid1}.pbtxt`);
  const mediaCasFile = path.join(appDataDir, 'media_cas', 'shared_image.webp');

  fs.writeFileSync(scratchFile, Buffer.alloc(64 * 1024, 65));
  fs.utimesSync(scratchFile, oldMtime, oldMtime);
  fs.writeFileSync(pbFile, 'PB_CONV_DATA');
  fs.utimesSync(pbFile, oldMtime, oldMtime);
  fs.writeFileSync(annFile, 'title: "真实原生标题"\narchived: false\n');
  fs.utimesSync(annFile, oldMtime, oldMtime);
  fs.writeFileSync(mediaCasFile, 'SHARED_CAS_CONTENT');

  collector.handleComposerDraftsAction(
    { action: 'save', scopeKey: cid1, text: '要联动清理的草稿', updatedAt: nowMs - 60000 },
    { agDir: appDataDir, nowMs }
  );
  bookmarksMod.dispatchSessionBookmarksAction(
    {
      action: 'sync',
      bookmarks: [
        {
          id: `${cid1}::turn::0`,
          cascadeId: cid1,
          turnIndex: 0,
          preview: '要联动清理的书签',
          createdAt: nowMs - 60000
        }
      ]
    },
    { stateDir, nowMs }
  );

  const scanner = storageStats.createSessionStorageScanner({
    appDataDir,
    stateDir,
    draftsHome: appDataDir,
    persistThrottleMs: 0
  });
  const scanRes = await scanner.scanAllSessionsStorage({ nowMs });
  const s1 = scanRes.sessionById[cid1];
  assert.ok(s1);
  assert.equal(s1.title, '真实原生标题', '后端应读取 annotations/*.pbtxt 真实标题');
  assert.equal(s1.titleSource, 'annotation');
  assert.equal(s1.draftPreview, '要联动清理的草稿');
  assert.equal(s1.bookmarksPreview.length, 1);
  assert.equal(s1.bookmarksPreview[0].snippet, '要联动清理的书签');
  assert.ok(s1.reclaimBreakdown.scratch.bytes >= 64 * 1024);

  const archRes = await scanner.dispatchStorageCleanupAction({
    action: 'archiveSessions',
    conversationIds: [cid1],
    reclaimTemp: true,
    nowMs
  });
  assert.equal(archRes.ok, true);
  assert.equal(archRes.archived, true);
  assert.ok(archRes.reclaimedBytes >= 64 * 1024);
  assert.equal(fs.existsSync(scratchFile), false);

  const prevRes = await scanner.dispatchStorageCleanupAction({
    action: 'previewDeleteSessions',
    conversationIds: [cid1, cidRun],
    runningSessionIds: [cidRun],
    skipActiveWriteCheck: true,
    nowMs
  });
  assert.equal(prevRes.ok, true);
  assert.deepEqual(prevRes.blockedRunningIds, [cidRun]);
  assert.deepEqual(prevRes.eligibleIds, [cid1]);
  assert.ok(prevRes.confirmToken && prevRes.tokenDigest.length === 12);
  assert.equal(prevRes.mediaCasIsolated, true);

  const delVaultRes = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    conversationIds: [cid1],
    confirmed: true,
    confirmToken: prevRes.confirmToken,
    mode: 'vault',
    nowMs
  });
  assert.equal(delVaultRes.ok, true);
  assert.equal(fs.existsSync(pbFile), false);
  assert.equal(fs.existsSync(annFile), false);
  assert.equal(fs.existsSync(mediaCasFile), true, 'media_cas 共享内容池必须严格保留');
  assert.equal(
    collector.loadComposerDraftsStore(appDataDir, nowMs).entries[cid1],
    undefined,
    '应联动清除关联草稿'
  );
  assert.equal(
    bookmarksMod
      .dispatchSessionBookmarksAction({ action: 'list' }, { stateDir })
      .bookmarks.filter((b) => b.cascadeId === cid1).length,
    0,
    '应联动清除关联书签'
  );

  const restoreRes = await scanner.dispatchStorageCleanupAction({
    action: 'restoreDeletedSessions',
    txId: delVaultRes.txId,
    draftReclaimTxId: delVaultRes.draftReclaimTxId,
    bookmarkReclaimTxId: delVaultRes.bookmarkReclaimTxId
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(fs.readFileSync(pbFile, 'utf8'), 'PB_CONV_DATA');
  assert.equal(fs.readFileSync(annFile, 'utf8'), 'title: "真实原生标题"\narchived: false\n');
  assert.ok(
    collector.loadComposerDraftsStore(appDataDir, nowMs).entries[cid1],
    '撤销删除应同时还原草稿'
  );

  const prevPerm = await scanner.dispatchStorageCleanupAction({
    action: 'previewDeleteSessions',
    conversationIds: [cid1],
    skipActiveWriteCheck: true,
    nowMs
  });
  const badPerm = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    conversationIds: [cid1],
    confirmed: true,
    confirmToken: prevPerm.confirmToken,
    mode: 'permanent',
    permanentConfirmed: true,
    permanentPhrase: 'WRONG'
  });
  assert.equal(badPerm.ok, false);
  assert.equal(badPerm.errorCode, 'PERMANENT_PHRASE_REQUIRED');

  const okPerm = await scanner.dispatchStorageCleanupAction({
    action: 'deleteSessions',
    conversationIds: [cid1],
    confirmed: true,
    confirmToken: prevPerm.confirmToken,
    mode: 'permanent',
    permanentConfirmed: true,
    permanentPhrase: 'DELETE'
  });
  assert.equal(okPerm.ok, true);
  assert.equal(okPerm.permanent, true);
  assert.equal(okPerm.txId, '');
  assert.equal(fs.existsSync(pbFile), false);
  assert.equal(fs.existsSync(mediaCasFile), true);

  const bareEmptyRes = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true
  });
  assert.equal(bareEmptyRes.ok, false);
  assert.equal(bareEmptyRes.errorCode, 'CONFIRM_TOKEN_REQUIRED');

  const prevEmpty = await scanner.dispatchStorageCleanupAction({
    action: 'previewEmptyVault'
  });
  assert.equal(prevEmpty.ok, true);
  assert.ok(String(prevEmpty.confirmToken || '').startsWith('agcap_v2_'));

  const emptyRes = await scanner.dispatchStorageCleanupAction({
    action: 'emptyVault',
    confirmed: true,
    confirmToken: prevEmpty.confirmToken
  });
  assert.equal(emptyRes.ok, true);
  assert.ok(emptyRes.removedCount >= 1);
  assert.ok(emptyRes.freedBytes > 0);
});

test('PR2-05: 前端 L3 删除确认弹层呈现六道安全边界、永久模式须输入 DELETE 解锁且删除活跃会话前自动导航离场', async () => {
  const { doc, win } = createMiniDom();
  const cidA = '44444444-1111-4111-8111-111111111111';
  const MB = 1024 * 1024;
  let navigatedAwayIds = null;
  let deleteSubmittedPayload = null;

  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    showTopbarPill: false,
    showSidebarBadges: false,
    activeConversationId: cidA,
    getActiveConversationId: () => cidA,
    initialSnapshot: {
      sessions: [
        {
          conversationId: cidA,
          title: '待删除的当前会话',
          totalBytes: 12 * MB,
          transcriptBytes: 10 * MB,
          mediaBytes: 0,
          tempSystemBytes: 2 * MB,
          artifactOtherBytes: 0,
          reclaimableBytes: 2 * MB,
          draftCount: 1,
          draftBytes: 256,
          bookmarkCount: 1,
          bookmarkBytes: 128,
          updatedAtMs: Date.now() - 20 * 24 * 3600 * 1000
        }
      ]
    },
    onNavigateAwayFromSessions: async (ids) => {
      navigatedAwayIds = ids;
    },
    onReclaimStorage: async (payload) => {
      if (payload.action === 'previewDeleteSessions') {
        return {
          ok: true,
          action: 'previewDeleteSessions',
          confirmToken: 'tok-abc-123',
          tokenDigest: 'deadbeef1234',
          eligibleIds: [cidA],
          blockedRunningIds: [],
          frozenTargets: [
            {
              conversationId: cidA,
              title: '待删除的当前会话',
              totalBytes: 12 * MB,
              isRunning: false
            }
          ],
          totalBytes: 12 * MB,
          companionFileCount: 2,
          draftCount: 1,
          bookmarkCount: 1,
          mediaCasIsolated: true
        };
      }
      if (payload.action === 'deleteSessions') {
        deleteSubmittedPayload = payload;
        return {
          ok: true,
          action: 'deleteSessions',
          mode: payload.mode,
          deletedIds: [cidA],
          freedBytes: 12 * MB,
          txId: ''
        };
      }
      return { ok: true };
    }
  });

  ctrl.start();
  ctrl.openCleanupCenter({ focusSessionId: cidA, refreshOnOpen: false });
  assert.equal(ctrl.getActiveTab(), 'focus');

  const delBtn = doc.getElementById('ag-scc-focus-delete-btn');
  assert.ok(delBtn);
  delBtn.click();
  await new Promise((r) => setTimeout(r, 15));

  const overlay = doc.getElementById('ag-scc-confirm-overlay');
  assert.equal(overlay.hidden, false, '应打开内置 L3 安全删除确认弹层');
  assert.ok(overlay.textContent.includes('#deadbeef1234'), '应展示防串台冻结校验码');
  assert.ok(overlay.textContent.includes('media_cas/'), '应明示共享媒体池隔离保护');
  assert.equal(COLOR_EMOJI_RE.test(overlay.outerHTML), false);

  const radios = overlay.querySelectorAll('input');
  const permRadio = radios.find((r) => r.type === 'radio' && r.value === 'permanent');
  assert.ok(permRadio);
  permRadio.checked = true;
  permRadio.dispatchEvent({ type: 'change' });

  const submitBtn = doc.getElementById('ag-scc-confirm-submit-btn');
  const phraseInput = doc.getElementById('ag-scc-confirm-phrase-input');
  assert.ok(submitBtn && phraseInput);
  assert.equal(submitBtn.disabled, true, '永久删除未输入 DELETE 前提交按钮必须禁用');

  phraseInput.value = 'DELETE';
  phraseInput.dispatchEvent({ type: 'input' });
  assert.equal(submitBtn.disabled, false, '输入 DELETE 后解锁永久删除提交按钮');

  submitBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(navigatedAwayIds, [cidA], '删除当前活跃会话前必须先安全导航离场');
  assert.ok(
    deleteSubmittedPayload &&
      deleteSubmittedPayload.mode === 'permanent' &&
      deleteSubmittedPayload.permanentPhrase === 'DELETE'
  );

  ctrl.dispose();
});

test('PR2-06: 配色引擎令牌全量接入校验 — 对齐大弹窗表面阶梯 (--ag-host-bg / --ag-panel-card / --ag-panel-inset)，严禁不存在的假变量与低对比裸 opacity', () => {
  const css = storageUi.buildSessionStorageCss();
  assert.equal(
    css.includes('--ag-host-surface-bg'),
    false,
    '严禁引用 colors.js 不存在的 --ag-host-surface-bg'
  );
  assert.equal(
    css.includes('--ag-host-hover-bg'),
    false,
    '严禁引用 colors.js 不存在的 --ag-host-hover-bg'
  );
  assert.match(css, /--ag-scc-bg:\s*var\(--ag-custom-panel-bg,\s*var\(--ag-host-bg,/);
  assert.match(css, /--ag-scc-surface:\s*var\(--ag-panel-card,\s*var\(--ag-host-card,/);
  assert.match(css, /--ag-scc-inset:\s*var\(--ag-panel-inset,\s*var\(--ag-host-surface-inset,/);
  assert.match(css, /--ag-scc-border:\s*var\(--ag-host-border,/);
  assert.match(css, /--ag-scc-control-border:\s*color-mix\(in srgb,\s*var\(--ag-host-fg,/);
  assert.match(css, /\.ag-scc-drawer\s*\{[^}]*border:\s*1px solid var\(--ag-scc-frame-border,/);
  assert.match(css, /--ag-scc-accent-fg:\s*var\(--ag-host-accent-fg,/);
  assert.match(css, /--ag-scc-accent-soft-bg:\s*var\(--ag-host-accent-soft-bg,/);
  assert.match(css, /--ag-scc-accent-on-soft:\s*var\(--ag-host-accent-on-soft,/);
  assert.match(css, /--ag-st-bg:\s*var\(--ag-panel-popover-bg,/);
  assert.match(css, /--ag-st-pill-bg:\s*var\(--ag-panel-row-bg,/);
  assert.match(
    css,
    /\.ag-scc-companion-row\s*\{[^}]*align-items:\s*center;/,
    '附属数据行必须垂直居中对齐右侧清空按钮'
  );
  assert.match(
    css,
    /\.ag-scc-header\s*\{[^}]*align-items:\s*center;/,
    '顶栏标题与操作按钮必须垂直居中对齐'
  );

  const { doc, win } = createMiniDom();
  doc.documentElement.setAttribute('data-ag-popover-tone', 'dark');
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    showTopbarPill: false,
    showSidebarBadges: false,
    initialSnapshot: { sessions: [] }
  });
  ctrl.start();
  ctrl.openCleanupCenter({ refreshOnOpen: false });
  const modal = doc.getElementById('ag-storage-cleanup-modal');
  assert.equal(modal.getAttribute('data-theme'), 'dark');

  doc.documentElement.setAttribute('data-ag-popover-tone', 'light');
  win.dispatchEvent({ type: 'ag-host-theme-palette-change' });
  assert.equal(
    modal.getAttribute('data-theme'),
    'light',
    '收到 ag-host-theme-palette-change 后弹窗 data-theme 应即时同步 data-ag-popover-tone'
  );

  ctrl.dispose();
});

test(
  'PR2-07: 真 Chromium 逐元素配色与几何居中 E2E — Nord 蓝灰 / Dracula 深紫 / Solarized Light 三套色系精确对齐、按钮垂直居中且全态对比度 >= 4.5:1',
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
    const storageUiJs = fs.readFileSync(
      path.join(rootDir, 'src/renderer/session-storage-ui.js'),
      'utf8'
    );
    const html = `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;width:1280px;height:820px;">
  <script src="/session-storage-ui.js"></script>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      const p = (req.url || '/').split('?')[0];
      if (p === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      if (p === '/session-storage-ui.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(storageUiJs);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-storage-theme-e2e-'));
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
            'document.readyState === "complete" && typeof window.__AGSessionStorageUi !== "undefined"'
        });
        if (r?.result?.value === true) break;
        await new Promise((res) => setTimeout(res, 50));
      }

      const evalRes = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
        const palettes = [
          {
            name: 'nord-slate',
            tone: 'dark',
            vars: {
              '--ag-host-bg': '#2e3440',
              '--ag-panel-card': '#383e49',
              '--ag-panel-surface': '#3f4653',
              '--ag-panel-inset': '#262b34',
              '--ag-panel-elevated': '#434c5e',
              '--ag-panel-popover-bg': '#414751',
              '--ag-panel-row-bg': '#4b515b',
              '--ag-host-fg': '#eceff4',
              '--ag-host-fg-secondary': '#d8dee9',
              '--ag-host-fg-muted': '#b8c2d1',
              '--ag-host-placeholder': '#b8c2d1',
              '--ag-host-border': '#485060',
              '--ag-host-control-border': '#667185',
              '--ag-host-accent': '#88c0d0',
              '--ag-host-accent-fg': '#121820',
              '--ag-host-accent-soft-bg': '#324854',
              '--ag-host-accent-on-soft': '#e5f5fa',
              '--ag-host-accent-border': '#88c0d0'
            }
          },
          {
            name: 'dracula-purple',
            tone: 'dark',
            vars: {
              '--ag-host-bg': '#282a36',
              '--ag-panel-card': '#323544',
              '--ag-panel-surface': '#3a3e50',
              '--ag-panel-inset': '#21222c',
              '--ag-panel-elevated': '#44475a',
              '--ag-panel-popover-bg': '#363949',
              '--ag-panel-row-bg': '#414557',
              '--ag-host-fg': '#f8f8f2',
              '--ag-host-fg-secondary': '#d6d8e5',
              '--ag-host-fg-muted': '#b2b8d4',
              '--ag-host-placeholder': '#b2b8d4',
              '--ag-host-border': '#44475a',
              '--ag-host-control-border': '#6272a4',
              '--ag-host-accent': '#bd93f9',
              '--ag-host-accent-fg': '#1a1523',
              '--ag-host-accent-soft-bg': '#3e3456',
              '--ag-host-accent-on-soft': '#f2e8ff',
              '--ag-host-accent-border': '#bd93f9'
            }
          },
          {
            name: 'solarized-light',
            tone: 'light',
            vars: {
              '--ag-host-bg': '#fdf6e3',
              '--ag-panel-card': '#f3ecd8',
              '--ag-panel-surface': '#ebe3cc',
              '--ag-panel-inset': '#e6dec6',
              '--ag-panel-elevated': '#ffffff',
              '--ag-panel-popover-bg': '#ffffff',
              '--ag-panel-row-bg': '#eee8d5',
              '--ag-host-fg': '#2e3c43',
              '--ag-host-fg-secondary': '#46575f',
              '--ag-host-fg-muted': '#586e75',
              '--ag-host-placeholder': '#586e75',
              '--ag-host-border': '#d8d0bc',
              '--ag-host-control-border': '#93a1a1',
              '--ag-host-accent': '#1d6fa5',
              '--ag-host-accent-fg': '#ffffff',
              '--ag-host-accent-soft-bg': '#dcecf6',
              '--ag-host-accent-on-soft': '#0f4c75',
              '--ag-host-accent-border': '#1d6fa5'
            }
          }
        ];

        const applyPalette = (p) => {
          document.documentElement.setAttribute('data-ag-popover-tone', p.tone);
          for (const [k, v] of Object.entries(p.vars)) {
            document.documentElement.style.setProperty(k, v);
          }
          window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change', { detail: { tone: p.tone } }));
        };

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
        const centerY = (el) => {
          const r = el.getBoundingClientRect();
          return r.top + r.height / 2;
        };

        const cid = '55555555-1111-4111-8111-111111111111';
        const cid2 = '55555555-2222-4222-8222-222222222222';
        const cid3 = '55555555-3333-4333-8333-333333333333';
        const MB = 1024 * 1024;
        const ctrl = window.__AGSessionStorageUi.createSessionStorageUiController({
          document,
          window,
          lang: 'zh-CN',
          showTopbarPill: false,
          showSidebarBadges: false,
          activeConversationId: cid,
          getActiveConversationId: () => cid,
          onReclaimStorage: async () => ({ ok: true }),
          initialSnapshot: {
            sessions: [
              {
                conversationId: cid,
                title: '当前高亮会话',
                totalBytes: 42 * MB,
                transcriptBytes: 30 * MB,
                mediaBytes: 8 * MB,
                tempSystemBytes: 0,
                artifactOtherBytes: 4 * MB,
                reclaimableBytes: 0,
                updatedAtMs: Date.now() - 86400000
              },
              {
                conversationId: cid2,
                title: '普通列表会话',
                totalBytes: 24 * MB,
                transcriptBytes: 18 * MB,
                mediaBytes: 4 * MB,
                tempSystemBytes: 2 * MB,
                artifactOtherBytes: 0,
                reclaimableBytes: 2 * MB,
                updatedAtMs: Date.now() - 10 * 86400000
              },
              {
                conversationId: cid3,
                title: '重度媒体会话',
                totalBytes: 30 * MB,
                transcriptBytes: 4 * MB,
                mediaBytes: 24 * MB,
                tempSystemBytes: 2 * MB,
                artifactOtherBytes: 0,
                reclaimableBytes: 2 * MB,
                updatedAtMs: Date.now() - 12 * 86400000
              }
            ]
          }
        });

        applyPalette(palettes[0]);
        ctrl.start();
        ctrl.openCleanupCenter({ refreshOnOpen: false });

        const settleStyle = async () => {
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          try {
            if (typeof document.getAnimations === 'function') {
              for (const anim of document.getAnimations()) {
                try { anim.finish(); } catch { }
              }
            }
          } catch { }
          await new Promise((r) => requestAnimationFrame(r));
        };

        const reports = [];
        for (const p of palettes) {
          applyPalette(p);
          ctrl.setActiveTab('focus');
          await settleStyle();
          const headerEl = document.querySelector('.ag-scc-header');
          const refreshBtn = document.getElementById('ag-scc-refresh-btn');
          const closeBtn = document.getElementById('ag-scc-close-btn');
          const headerCenterDiff = Math.abs(centerY(refreshBtn) - centerY(headerEl));
          const headerBtnHeightDiff = Math.abs(refreshBtn.getBoundingClientRect().height - closeBtn.getBoundingClientRect().height);
          const overviewBtnHiddenOnFocus = getComputedStyle(document.getElementById('ag-scc-toggle-overview-btn')).display === 'none';

          const compRow = document.querySelector('.ag-scc-companion-row');
          const compBtn = document.getElementById('ag-scc-focus-clear-draft-btn');
          const compCenterDiff = Math.abs(centerY(compBtn) - centerY(compRow));
          const compBtnCs = getComputedStyle(compBtn);
          const compRowCs = getComputedStyle(compRow);
          const compDisabledContrast = contrast(compBtnCs.color, compRowCs.backgroundColor);

          const l1Btn = document.getElementById('ag-scc-focus-reclaim-btn');
          const openDirBtn = document.getElementById('ag-scc-focus-open-dir-btn');
          const l1HeightDiff = Math.abs(l1Btn.getBoundingClientRect().height - openDirBtn.getBoundingClientRect().height);
          const l1CenterDiff = Math.abs(centerY(l1Btn) - centerY(openDirBtn));
          const l1DisabledCs = getComputedStyle(l1Btn);
          const l1DisabledContrast = contrast(l1DisabledCs.color, l1DisabledCs.backgroundColor);

          const archBtn = document.getElementById('ag-scc-focus-archive-btn');
          const delBtn = document.getElementById('ag-scc-focus-delete-btn');
          const lifeCard = delBtn.closest('.ag-scc-card');
          const lifeCenterDiff = Math.abs(centerY(delBtn) - centerY(lifeCard));
          const delBtnCs = getComputedStyle(delBtn);
          const delBtnContrast = contrast(delBtnCs.color, delBtnCs.backgroundColor);

          const catBoxBg = getComputedStyle(document.querySelector('.ag-scc-cat-box')).backgroundColor;
          const subtitleColor = getComputedStyle(document.querySelector('.ag-scc-subtitle')).color;

          ctrl.setActiveTab('all');
          await settleStyle();
          const drawerBg = getComputedStyle(document.querySelector('.ag-scc-drawer')).backgroundColor;
          const subtitleContrast = contrast(subtitleColor, drawerBg);
          const kpiBg = getComputedStyle(document.querySelector('.ag-scc-kpi-card')).backgroundColor;
          const regularRow = document.querySelector('.ag-scc-row:not([data-inspected="true"])');
          const inspectedRow = document.querySelector('.ag-scc-row[data-inspected="true"]');
          const rowBg = getComputedStyle(regularRow).backgroundColor;
          const inspectedRowBg = getComputedStyle(inspectedRow).backgroundColor;
          const inspectorBg = getComputedStyle(document.querySelector('.ag-scc-inspector')).backgroundColor;
          const activeTab = document.querySelector('.ag-scc-tab-btn[aria-selected="true"]');
          const activeTabCs = getComputedStyle(activeTab);
          const activeTabContrast = contrast(activeTabCs.color, activeTabCs.backgroundColor);
          const primaryBtn = document.getElementById('ag-scc-reclaim-btn');
          const batchArchiveBtn = document.getElementById('ag-scc-batch-archive-btn');
          const batchDeleteBtn = document.getElementById('ag-scc-batch-delete-btn');
          const footerBtnHeightDiff = Math.max(
            Math.abs(primaryBtn.getBoundingClientRect().height - batchArchiveBtn.getBoundingClientRect().height),
            Math.abs(primaryBtn.getBoundingClientRect().height - batchDeleteBtn.getBoundingClientRect().height)
          );
          const primaryCs = getComputedStyle(primaryBtn);
          const primaryBtnContrast = contrast(primaryCs.color, primaryCs.backgroundColor);
          const heavyPill = document.querySelector('.ag-scc-heavy-media-pill');
          const heavyPillCs = heavyPill ? getComputedStyle(heavyPill) : null;
          const heavyMediaPillContrast = heavyPillCs ? contrast(heavyPillCs.color, heavyPillCs.backgroundColor) : 0;

          ctrl.setActiveTab('cache');
          await settleStyle();
          const overviewBtnHiddenOnCache = getComputedStyle(document.getElementById('ag-scc-toggle-overview-btn')).display === 'none';
          const draftBar = document.getElementById('ag-scc-plugin-drafts-bar');
          const draftBarBtn = document.getElementById('ag-scc-clear-all-drafts-btn');
          const tab3CenterDiff = Math.abs(centerY(draftBarBtn) - centerY(draftBar));
          const draftBarCs = getComputedStyle(draftBar);
          const bookmarksBarCs = getComputedStyle(document.getElementById('ag-scc-plugin-storage-bar'));
          const vaultCardCs = getComputedStyle(document.getElementById('ag-scc-vault-card'));

          reports.push({
            name: p.name,
            modalTheme: document.getElementById('ag-storage-cleanup-modal').getAttribute('data-theme'),
            overviewBtnHiddenOnFocus,
            overviewBtnHiddenOnCache,
            drawerBg,
            kpiBg,
            rowBg,
            inspectedRowBg,
            inspectorBg,
            catBoxBg,
            draftBarBg: draftBarCs.backgroundColor,
            draftBarRadius: draftBarCs.borderRadius,
            bookmarksBarBg: bookmarksBarCs.backgroundColor,
            bookmarksBarRadius: bookmarksBarCs.borderRadius,
            vaultCardBg: vaultCardCs.backgroundColor,
            vaultCardRadius: vaultCardCs.borderRadius,
            headerCenterDiff,
            headerBtnHeightDiff,
            compCenterDiff,
            l1HeightDiff,
            l1CenterDiff,
            lifeCenterDiff,
            footerBtnHeightDiff,
            tab3CenterDiff,
            activeTabContrast,
            primaryBtnContrast,
            l1DisabledContrast,
            compDisabledContrast,
            delBtnContrast,
            subtitleContrast,
            heavyMediaPillContrast
          });
        }
        ctrl.dispose();
        return reports;
      })()`
      });

      const reports = evalRes?.result?.value;
      assert.ok(
        Array.isArray(reports) && reports.length === 3,
        '应返回 3 套不同色系主题的真实渲染报告'
      );
      const expectedDrawerByTheme = {
        'nord-slate': 'rgb(46, 52, 64)',
        'dracula-purple': 'rgb(40, 42, 54)',
        'solarized-light': 'rgb(253, 246, 227)'
      };
      const expectedCardByTheme = {
        'nord-slate': 'rgb(56, 62, 73)',
        'dracula-purple': 'rgb(50, 53, 68)',
        'solarized-light': 'rgb(243, 236, 216)'
      };
      const expectedInsetByTheme = {
        'nord-slate': 'rgb(38, 43, 52)',
        'dracula-purple': 'rgb(33, 34, 44)',
        'solarized-light': 'rgb(230, 222, 198)'
      };
      for (const r of reports) {
        assert.equal(
          r.overviewBtnHiddenOnFocus,
          true,
          `${r.name}: Tab 1 当前会话页应隐藏「折叠总览」按钮`
        );
        assert.equal(
          r.overviewBtnHiddenOnCache,
          true,
          `${r.name}: Tab 3 全局缓存页应隐藏「折叠总览」按钮`
        );
        assert.equal(
          r.drawerBg,
          expectedDrawerByTheme[r.name],
          `${r.name}: 弹窗主画布必须精准对齐宿主 --ag-host-bg (Nord=#2e3440)`
        );
        assert.equal(
          r.inspectorBg,
          expectedDrawerByTheme[r.name],
          `${r.name}: 右侧详情栏背景必须与主画布统一`
        );
        assert.equal(
          r.kpiBg,
          expectedCardByTheme[r.name],
          `${r.name}: KPI 卡片必须精准对齐 --ag-panel-card (Nord=#383e49)`
        );
        assert.equal(
          r.rowBg,
          expectedCardByTheme[r.name],
          `${r.name}: 普通列表行必须精准对齐 --ag-panel-card`
        );
        assert.equal(
          r.catBoxBg,
          expectedInsetByTheme[r.name],
          `${r.name}: 嵌套分类小卡必须精准对齐凹槽 --ag-panel-inset (Nord=#262b34)`
        );
        assert.notEqual(
          r.inspectedRowBg,
          r.rowBg,
          `${r.name}: 选中高亮行应融合当前色系强调色与普通行清晰区分`
        );
        assert.equal(
          r.draftBarBg,
          r.vaultCardBg,
          `${r.name}: Tab 3 缓存卡片与下方保险箱卡片背景必须完全统一`
        );
        assert.equal(
          r.bookmarksBarBg,
          r.vaultCardBg,
          `${r.name}: Tab 3 书签管控卡片与下方保险箱卡片背景必须完全统一`
        );
        assert.equal(r.draftBarRadius, r.vaultCardRadius, `${r.name}: Tab 3 卡片圆角必须完全统一`);
        assert.equal(
          r.bookmarksBarRadius,
          r.vaultCardRadius,
          `${r.name}: Tab 3 书签管控卡片圆角必须完全统一`
        );

        assert.ok(
          r.headerCenterDiff <= 1.5,
          `${r.name}: 顶栏操作按钮必须相对顶栏垂直居中 (diff=${r.headerCenterDiff.toFixed(2)}px)`
        );
        assert.ok(r.headerBtnHeightDiff <= 0.5, `${r.name}: 顶栏刷新与关闭按钮必须等高`);
        assert.ok(
          r.compCenterDiff <= 1.5,
          `${r.name}: 附属数据行右侧清空按钮必须相对行容器严格垂直居中 (diff=${r.compCenterDiff.toFixed(2)}px)`
        );
        assert.ok(
          r.l1HeightDiff <= 0.5 && r.l1CenterDiff <= 1.5,
          `${r.name}: L1 清理按钮与打开目录按钮必须等高且垂直居中对齐`
        );
        assert.ok(
          r.lifeCenterDiff <= 1.5,
          `${r.name}: L2/L3 生命周期卡片按钮必须相对卡片垂直居中 (diff=${r.lifeCenterDiff.toFixed(2)}px)`
        );
        assert.ok(r.footerBtnHeightDiff <= 0.5, `${r.name}: 底部操作栏三个按钮必须等高`);
        assert.ok(
          r.tab3CenterDiff <= 1.5,
          `${r.name}: Tab 3 缓存行内按钮必须相对行容器垂直居中 (diff=${r.tab3CenterDiff.toFixed(2)}px)`
        );

        assert.ok(
          r.activeTabContrast >= 4.5,
          `${r.name}: 激活 Tab 对比度必须 >= 4.5:1 (actual=${r.activeTabContrast.toFixed(2)})`
        );
        assert.ok(
          r.primaryBtnContrast >= 4.5,
          `${r.name}: 底部主按钮对比度必须 >= 4.5:1 (actual=${r.primaryBtnContrast.toFixed(2)})`
        );
        assert.ok(
          r.l1DisabledContrast >= 4.5,
          `${r.name}: L1 禁用态清理按钮必须清晰可读 >= 4.5:1 (actual=${r.l1DisabledContrast.toFixed(2)})`
        );
        assert.ok(
          r.compDisabledContrast >= 4.5,
          `${r.name}: 附属数据禁用按钮必须清晰可读 >= 4.5:1 (actual=${r.compDisabledContrast.toFixed(2)})`
        );
        assert.ok(
          r.delBtnContrast >= 4.5,
          `${r.name}: 删除危险按钮对比度必须 >= 4.5:1 (actual=${r.delBtnContrast.toFixed(2)})`
        );
        assert.ok(
          r.subtitleContrast >= 4.5,
          `${r.name}: 副标题对比度必须 >= 4.5:1 (actual=${r.subtitleContrast.toFixed(2)})`
        );
        assert.ok(
          r.heavyMediaPillContrast >= 4.5,
          `${r.name}: 重度媒体徽章 .ag-scc-heavy-media-pill 对比度必须 >= 4.5:1 (actual=${r.heavyMediaPillContrast.toFixed(2)})`
        );
      }
      assert.equal(
        reports[2].modalTheme,
        'light',
        '切换到 Solarized Light 后 ag-host-theme-palette-change 应自动切换弹窗为 light 极性'
      );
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
