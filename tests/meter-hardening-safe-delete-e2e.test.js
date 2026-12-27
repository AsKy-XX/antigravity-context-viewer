'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const safeDeleteGuard = require('../lib/safe-delete-guard');
const storageStats = require('../lib/meter-session-storage-stats');
const bookmarksMod = require('../lib/meter-session-bookmarks');
const batchMod = require('../lib/meter-session-batch');
const collector = require('../lib/meter-collector');
const meterStorage = require('../lib/meter-storage');
const storageUi = require('../src/renderer/session-storage-ui');
const batchUi = require('../src/renderer/session-batch-manager');
const cmdNavUi = require('../src/renderer/command-palette-and-nav');
const uiFeedback = require('../src/renderer/ui-feedback');
const insightsMod = require('../src/renderer/insights-and-views');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function makeSandbox(prefix = 'acv-safe-del-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const appDataDir = path.join(root, '.gemini', 'antigravity');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(path.join(appDataDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(appDataDir, 'brain'), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return { root, appDataDir, stateDir };
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  } catch {}
}

function seedActiveSession(appDataDir, cid, tempAgeDays = 10) {
  const convPath = path.join(appDataDir, 'conversations', `${cid}.pb`);
  fs.writeFileSync(convPath, `conversation-core-${cid}`.repeat(10), 'utf8');
  const brainDir = path.join(appDataDir, 'brain', cid);
  const logsDir = path.join(brainDir, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(brainDir, 'task.md'), `# Core task for ${cid}`, 'utf8');
  const tempFile = path.join(logsDir, 'step_output_01.txt');
  fs.writeFileSync(tempFile, 'T'.repeat(20480), 'utf8');
  const oldSec = Math.floor((Date.now() - tempAgeDays * 86400000) / 1000);
  fs.utimesSync(tempFile, oldSec, oldSec);
  return { convPath, brainDir, tempFile };
}

function seedSqliteLedger(appDataDir) {
  const ledgerJson = path.join(appDataDir, 'pricing_ledger_v1.json');
  const res = meterStorage.writeSqliteLedgerAllSync(ledgerJson, {
    version: 1,
    updatedAt: new Date().toISOString(),
    calls: {
      'core-1': {
        callId: 'core-1',
        cascadeId: 'sess-A',
        stepIndex: 0,
        source: 'desktop',
        timestamp: Date.now(),
        date: '2026-04-01',
        model: 'gemini-2.5-pro',
        inputTokens: 1000,
        cacheReadTokens: 0,
        outputTokens: 234,
        totalTokens: 1234,
        apiValueUSD: 0.01
      }
    }
  });
  assert.equal(res.ok, true);
  return { ledgerJson, sqlitePath: meterStorage.getPricingLedgerSqlitePath(ledgerJson) };
}

function writeStatusStoreFile(statusFile, entriesObj) {
  const entries = {};
  const nowIso = new Date().toISOString();
  for (const [k, st] of Object.entries(entriesObj)) {
    entries[k] = typeof st === 'string' ? { status: st, source: 'manual', updatedAt: nowIso } : st;
  }
  fs.mkdirSync(path.dirname(statusFile), { recursive: true });
  fs.writeFileSync(
    statusFile,
    JSON.stringify({ version: 1, updatedAt: nowIso, entries }, null, 2),
    'utf8'
  );
}

function readStatusStoreEntries(statusFile) {
  if (!fs.existsSync(statusFile)) return {};
  const parsed = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
  return parsed && parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
}

function createSimpleDom() {
  class El {
    constructor(tag, doc) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.ownerDocument = doc;
      this.parentNode = null;
      this.children = [];
      this.attrs = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.type = '';
      this._text = '';
      this._html = '';
      this.isConnected = false;
      this.focused = false;
      this.classList = {
        _s: new Set(),
        add: (...a) => {
          a.forEach((x) => x && this.classList._s.add(x));
          this.attrs.set('class', [...this.classList._s].join(' '));
        },
        remove: (...a) => {
          a.forEach((x) => this.classList._s.delete(x));
          this.attrs.set('class', [...this.classList._s].join(' '));
        },
        contains: (x) => this.classList._s.has(x),
        toggle: (x, f) => {
          const on = f === undefined ? !this.classList._s.has(x) : Boolean(f);
          if (on) this.classList._s.add(x);
          else this.classList._s.delete(x);
          this.attrs.set('class', [...this.classList._s].join(' '));
          return on;
        }
      };
    }
    get id() {
      return this.attrs.get('id') || '';
    }
    set id(v) {
      this.attrs.set('id', String(v || ''));
    }
    get className() {
      return this.attrs.get('class') || '';
    }
    set className(v) {
      this.classList._s = new Set(
        String(v || '')
          .split(/\s+/)
          .filter(Boolean)
      );
      this.attrs.set('class', [...this.classList._s].join(' '));
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    }
    get innerHTML() {
      return this._html;
    }
    set innerHTML(v) {
      this._html = String(v ?? '');
      this.children = [];
      this._text = '';
    }
    get firstChild() {
      return this.children[0] || null;
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attrs.set(key, val);
      if (key === 'class') this.className = val;
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) {
      return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null;
    }
    removeAttribute(k) {
      this.attrs.delete(String(k));
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      const mark = (n, conn) => {
        n.isConnected = conn;
        n.children.forEach((c) => mark(c, conn));
      };
      mark(child, this.isConnected);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        const mark = (n) => {
          n.isConnected = false;
          n.children.forEach(mark);
        };
        mark(child);
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(ev) {
      const e = ev || {};
      if (!e.target) e.target = this;
      if (!e.preventDefault)
        e.preventDefault = () => {
          e.defaultPrevented = true;
        };
      if (!e.stopPropagation) e.stopPropagation = () => {};
      for (const fn of [...(this.listeners.get(e.type) || [])]) fn(e);
      return !e.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() {
      this.focused = true;
      this.ownerDocument.activeElement = this;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    _matchesSimple(sel) {
      const s = sel.trim();
      if (!s) return false;
      if (s.startsWith('#')) return this.id === s.slice(1);
      if (s.startsWith('.')) return this.classList.contains(s.slice(1));
      const attrEq = /^\[([^=\]]+)="([^"]*)"\]$/.exec(s);
      if (attrEq) return this.getAttribute(attrEq[1]) === attrEq[2];
      const attrHas = /^\[([^\]]+)\]$/.exec(s);
      if (attrHas) return this.getAttribute(attrHas[1]) !== null;
      return this.tagName.toLowerCase() === s.toLowerCase();
    }
    querySelectorAll(selector) {
      const parts = String(selector || '')
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          for (const p of parts) {
            const chain = p.split(/\s+/).filter(Boolean);
            if (chain.length === 1) {
              if (c._matchesSimple(chain[0])) {
                out.push(c);
                break;
              }
            } else if (c._matchesSimple(chain[chain.length - 1])) {
              let anc = c.parentNode;
              let idx = chain.length - 2;
              while (anc && idx >= 0) {
                if (anc._matchesSimple(chain[idx])) idx -= 1;
                anc = anc.parentNode;
              }
              if (idx < 0) {
                out.push(c);
                break;
              }
            }
          }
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
  const docListeners = new Map();
  const doc = {
    activeElement: null,
    createElement: (tag) => new El(tag, doc),
    getElementById: (id) =>
      doc.body.querySelector(`#${id}`) || doc.head.querySelector(`#${id}`) || null,
    querySelector: (sel) => doc.body.querySelector(sel) || doc.head.querySelector(sel) || null,
    querySelectorAll: (sel) => [
      ...doc.head.querySelectorAll(sel),
      ...doc.body.querySelectorAll(sel)
    ],
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => docListeners.get(type)?.delete(fn),
    dispatchEvent: (ev) => {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    }
  };
  doc.head = new El('head', doc);
  doc.body = new El('body', doc);
  doc.head.isConnected = true;
  doc.body.isConnected = true;
  doc.documentElement = new El('html', doc);
  doc.documentElement.isConnected = true;

  const win = {
    document: doc,
    location: { pathname: '/c/sess-A' },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => winListeners.get(type)?.delete(fn),
    dispatchEvent: (ev) => {
      for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    }
  };
  return { doc, win };
}

test('Domain G: two-phase preview -> confirmToken + fingerprint -> commit, single-use consume, expiry, TOCTOU drift, session drift, >80% warning & zero cross-category cascade (I-7)', async () => {
  const sb = makeSandbox('acv-domain-g-');
  try {
    const nowMs = Date.now();
    const sessA = seedActiveSession(sb.appDataDir, 'sess-A', 12);
    const sessB = seedActiveSession(sb.appDataDir, 'sess-B', 12);
    const { sqlitePath } = seedSqliteLedger(sb.appDataDir);

    // 1. Composer drafts
    collector.handleComposerDraftsAction(
      {
        action: 'save',
        scopeKey: 'sess-A',
        text: 'Draft for A',
        updatedAt: nowMs
      },
      { agDir: sb.appDataDir, nowMs }
    );
    collector.handleComposerDraftsAction(
      {
        action: 'save',
        scopeKey: 'sess-B',
        text: 'Draft for B',
        updatedAt: nowMs
      },
      { agDir: sb.appDataDir, nowMs }
    );

    // 2. Bookmarks
    const bmA = bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'toggle',
        cascadeId: 'sess-A',
        turnIndex: 1,
        preview: 'Bookmark A'
      },
      { stateDir: sb.stateDir, appDataDir: sb.appDataDir }
    );
    const bmB = bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'toggle',
        cascadeId: 'sess-B',
        turnIndex: 2,
        preview: 'Bookmark B'
      },
      { stateDir: sb.stateDir, appDataDir: sb.appDataDir }
    );
    assert.equal(bmA.ok, true);
    assert.equal(bmB.ok, true);
    const bmAId = bmA.bookmark.id;
    const bmBId = bmB.bookmark.id;

    // 3. Session statuses (2 active + 15 orphans -> 88.2% orphan ratio for >80% elevated warning)
    const statusFile = path.join(sb.appDataDir, batchMod.SESSION_STATUS_STORE_FILENAME);
    const statusMap = {
      'sess-A': 'completed',
      'sess-B': 'in_progress'
    };
    for (let i = 0; i < 15; i += 1) {
      statusMap[`orphan-sess-${i}`] = 'blocked';
    }
    writeStatusStoreFile(statusFile, statusMap);

    // 4. Plugin stats redundant mirror
    const acctLedgersDir = path.join(sb.appDataDir, 'account_ledgers');
    fs.mkdirSync(acctLedgersDir, { recursive: true });
    const mirrorPath = path.join(acctLedgersDir, 'acct_dup.json');
    fs.writeFileSync(mirrorPath, '{"calls":{}}', 'utf8');

    const draftsFile = path.join(sb.appDataDir, 'composer_drafts_v1.json');
    const bookmarksFile = bookmarksMod.resolveBookmarksFilePath({
      stateDir: sb.stateDir,
      appDataDir: sb.appDataDir
    });

    const guard = safeDeleteGuard.createSafeDeleteGuard({ ttlMs: 60000 });
    const scanner = storageStats.createSessionStorageScanner({
      appDataDir: sb.appDataDir,
      stateDir: sb.stateDir,
      statusStoreDir: sb.appDataDir,
      syncStatusStore: true,
      persistThrottleMs: 0,
      safeDeleteGuard: guard
    });

    // Guard check: non-batch category declaring cascadeEffects MUST throw ERR_IMPLICIT_CASCADE_FORBIDDEN (I-7)
    assert.throws(
      () =>
        guard.issuePreviewToken({
          category: 'composerDrafts',
          mode: 'all',
          itemCount: 1,
          reclaimableBytes: 10,
          cascadeEffects: [{ category: 'sessionBookmarks', itemCount: 1 }]
        }),
      (err) => err && err.code === safeDeleteGuard.ERR_IMPLICIT_CASCADE_FORBIDDEN
    );

    // Guard check: bookmark (cascadeId, bookmarkId) dual-key mismatch MUST fail closed
    const badBmRemove = bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'remove',
        id: bmBId,
        cascadeId: 'sess-A',
        expectedCascadeId: 'sess-A'
      },
      { stateDir: sb.stateDir, appDataDir: sb.appDataDir }
    );
    assert.equal(badBmRemove.ok, false);
    assert.equal(badBmRemove.code, 'ERR_BOOKMARK_SCOPE_MISMATCH');

    // Wildcard/traversal rejected on clearSession
    const badClear = bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'clearSession',
        cascadeId: '../sess-A*'
      },
      { stateDir: sb.stateDir, appDataDir: sb.appDataDir }
    );
    assert.equal(badClear.ok, false);

    // Test 1: Elevated >80% warning on orphan status preview (15 orphans out of 17 total = 88.2%)
    const orphanStatusPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'orphans'
    });
    assert.equal(
      orphanStatusPrev.ok,
      true,
      `orphan status preview failed: ${JSON.stringify(orphanStatusPrev)}`
    );
    assert.equal(orphanStatusPrev.itemCount, 15);
    assert.equal(
      orphanStatusPrev.requiresElevatedWarning,
      true,
      'Orphan ratio >80% and >10 items must set requiresElevatedWarning'
    );
    assert.equal(orphanStatusPrev.elevatedWarningReason, 'ORPHAN_RATIO_EXCEEDS_80PCT');

    // Test 2: Session drift detection (preview bound to sess-A, commit claims currentActiveSessionId=sess-B)
    const statusAPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'sessions',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    assert.equal(statusAPrev.ok, true);
    const driftRes = await scanner.reclaimSessionStatuses({
      mode: 'sessions',
      sessionIds: ['sess-A'],
      confirmed: true,
      confirmToken: statusAPrev.confirmToken,
      expectedFingerprint: statusAPrev.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-B'
    });
    assert.equal(driftRes.ok, false);
    assert.equal(driftRes.errorCode, safeDeleteGuard.ERR_IMPACT_DRIFT_ABORTED);

    // Test 3: Disk TOCTOU drift detection (mutate status store between preview and commit)
    const statusPrev2 = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'sessions',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    writeStatusStoreFile(statusFile, { ...statusMap, 'sess-A': 'in_review' });
    const toctouRes = await scanner.reclaimSessionStatuses({
      mode: 'sessions',
      sessionIds: ['sess-A'],
      confirmed: true,
      confirmToken: statusPrev2.confirmToken,
      expectedFingerprint: statusPrev2.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-A'
    });
    assert.equal(toctouRes.ok, false);
    assert.equal(toctouRes.errorCode, safeDeleteGuard.ERR_IMPACT_DRIFT_ABORTED);

    // Restore original status map for clean commit & zero-cascade verification
    writeStatusStoreFile(statusFile, statusMap);

    // Record exact SHA-256 of untouched categories before cleaning sessionStatus
    const draftsHashBefore = sha256File(draftsFile);
    const bookmarksHashBefore = sha256File(bookmarksFile);
    const sqliteHashBefore = sha256File(sqlitePath);
    const tempHashBefore = sha256File(sessA.tempFile);

    const statusPrev3 = await scanner.previewStorageCleanupImpact({
      category: 'sessionStatus',
      mode: 'sessions',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    const statusCommit = await scanner.reclaimSessionStatuses({
      mode: 'sessions',
      sessionIds: ['sess-A'],
      confirmed: true,
      confirmToken: statusPrev3.confirmToken,
      expectedFingerprint: statusPrev3.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-A'
    });
    assert.equal(statusCommit.ok, true, `Status reclaim failed: ${JSON.stringify(statusCommit)}`);
    assert.equal(statusCommit.removedCount, 1);
    assert.ok(statusCommit.txId, 'Status reclaim must create vault txId for undo');

    // Reusing the exact same confirmToken MUST be rejected (single-use)
    const reuseRes = await scanner.reclaimSessionStatuses({
      mode: 'sessions',
      sessionIds: ['sess-A'],
      confirmed: true,
      confirmToken: statusPrev3.confirmToken,
      expectedFingerprint: statusPrev3.fingerprint
    });
    assert.equal(reuseRes.ok, false);
    assert.equal(reuseRes.errorCode, safeDeleteGuard.ERR_CONFIRM_TOKEN_INVALID);

    // Zero implicit cross-category cascade check (I-7): all other categories byte-identical!
    assert.equal(
      sha256File(draftsFile),
      draftsHashBefore,
      'Cleaning sessionStatus must NOT touch composerDrafts'
    );
    assert.equal(
      sha256File(bookmarksFile),
      bookmarksHashBefore,
      'Cleaning sessionStatus must NOT touch sessionBookmarks'
    );
    assert.equal(
      sha256File(sqlitePath),
      sqliteHashBefore,
      'Cleaning sessionStatus must NOT touch SQLite ledger'
    );
    assert.equal(
      sha256File(sessA.tempFile),
      tempHashBefore,
      'Cleaning sessionStatus must NOT touch sessionTemp'
    );
    // sess-B status must also remain untouched
    const statusAfter = readStatusStoreEntries(statusFile);
    assert.equal(statusAfter['sess-A'], undefined);
    assert.equal(statusAfter['sess-B']?.status, 'in_progress');

    // One-click Vault restore MUST bring back sess-A status losslessly
    const restoreStatus = await scanner.restoreReclaimedStorage(statusCommit.txId);
    assert.equal(restoreStatus.ok, true, `Status restore failed: ${JSON.stringify(restoreStatus)}`);
    const statusRestored = readStatusStoreEntries(statusFile);
    assert.equal(
      statusRestored['sess-A']?.status,
      'completed',
      'Vault restore must recover deleted session status'
    );

    // Test 4: Token expiry check with short TTL guard
    const shortGuard = safeDeleteGuard.createSafeDeleteGuard({ ttlMs: 10 });
    const issued = shortGuard.issuePreviewToken(
      { category: 'composerDrafts', mode: 'all', itemCount: 2, reclaimableBytes: 120 },
      { nowMs: 1000, ttlMs: 10 }
    );
    const expCheck = shortGuard.verifyAndConsumeToken({
      confirmToken: issued.confirmToken,
      expectedFingerprint: issued.fingerprint,
      actualFingerprint: issued.fingerprint,
      category: 'composerDrafts',
      nowMs: 2000
    });
    assert.equal(expCheck.ok, false);
    assert.equal(expCheck.code, safeDeleteGuard.ERR_CONFIRM_TOKEN_EXPIRED);

    // Test 5: Clean composerDrafts for sess-A only -> bookmarks, statuses, temp, ledger & sess-B draft untouched
    const statusHashBeforeDraft = sha256File(statusFile);
    const bmHashBeforeDraft = sha256File(bookmarksFile);
    const draftPrev = await scanner.previewStorageCleanupImpact({
      category: 'composerDrafts',
      mode: 'sessions',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    assert.equal(draftPrev.ok, true);
    const draftRes = await scanner.reclaimComposerDrafts({
      mode: 'sessions',
      conversationIds: ['sess-A'],
      confirmed: true,
      confirmToken: draftPrev.confirmToken,
      expectedFingerprint: draftPrev.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-A'
    });
    assert.equal(draftRes.ok, true, `Draft reclaim failed: ${JSON.stringify(draftRes)}`);
    assert.equal(sha256File(statusFile), statusHashBeforeDraft);
    assert.equal(sha256File(bookmarksFile), bmHashBeforeDraft);
    assert.equal(sha256File(sqlitePath), sqliteHashBefore);
    assert.equal(
      collector.loadComposerDraftsStore(sb.appDataDir, nowMs).entries['sess-B']?.text,
      'Draft for B'
    );

    // Test 6: Clean sessionBookmarks for sess-A only -> sess-B bookmark & other categories untouched
    const bmPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionBookmarks',
      mode: 'sessions',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    assert.equal(bmPrev.ok, true);
    const bmRes = await scanner.reclaimPluginBookmarks({
      mode: 'sessions',
      conversationIds: ['sess-A'],
      confirmed: true,
      confirmToken: bmPrev.confirmToken,
      expectedFingerprint: bmPrev.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-A'
    });
    assert.equal(bmRes.ok, true, `Bookmark reclaim failed: ${JSON.stringify(bmRes)}`);
    assert.equal(sha256File(statusFile), statusHashBeforeDraft);
    assert.equal(sha256File(sqlitePath), sqliteHashBefore);
    const remainingBms = bookmarksMod.dispatchSessionBookmarksAction(
      { action: 'list' },
      { stateDir: sb.stateDir, appDataDir: sb.appDataDir }
    );
    assert.equal(
      remainingBms.bookmarks.some((b) => b.id === bmAId),
      false
    );
    assert.equal(
      remainingBms.bookmarks.some((b) => b.id === bmBId),
      true,
      'sess-B bookmark must remain intact'
    );

    // Test 7: Clean pluginStatsAndBackups (legacyAccountPartitions) -> core ledger & session files untouched
    const retPrev = await scanner.previewStorageCleanupImpact({
      category: 'pluginStatsAndBackups',
      subcategories: ['legacyAccountPartitions']
    });
    assert.equal(retPrev.ok, true);
    const retRes = await scanner.reclaimPluginStatsAndBackups({
      subcategories: ['legacyAccountPartitions'],
      confirmed: true,
      confirmToken: retPrev.confirmToken,
      expectedFingerprint: retPrev.fingerprint
    });
    assert.equal(retRes.ok, true, `Retention reclaim failed: ${JSON.stringify(retRes)}`);
    assert.equal(fs.existsSync(mirrorPath), false);
    assert.equal(fs.existsSync(sqlitePath), true);
    assert.equal(sha256File(statusFile), statusHashBeforeDraft);

    // Test 8: Clean sessionTemp for sess-A only -> core task.md, conv.pb, sess-B temp & ledger untouched
    const tempPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionTemp',
      mode: 'selected',
      sessionIds: ['sess-A'],
      activeSessionId: 'sess-A'
    });
    assert.equal(tempPrev.ok, true);
    const tempRes = await scanner.reclaimSessionTempStorage({
      conversationIds: ['sess-A'],
      confirmed: true,
      confirmToken: tempPrev.confirmToken,
      expectedFingerprint: tempPrev.fingerprint,
      expectedActiveSessionId: 'sess-A',
      currentActiveSessionId: 'sess-A'
    });
    assert.equal(tempRes.ok, true, `Temp reclaim failed: ${JSON.stringify(tempRes)}`);
    assert.equal(fs.existsSync(sessA.convPath), true, 'Core conversation .pb must stay intact');
    assert.equal(
      fs.existsSync(path.join(sessA.brainDir, 'task.md')),
      true,
      'Core brain/task.md must stay intact'
    );
    assert.equal(fs.existsSync(sessB.tempFile), true, 'Unselected sess-B temp must stay intact');

    // Test 9: Batch delete sessions explicitly lists related counts, removes ONLY deletedIds, and undo restores statuses
    const batchOpts = {
      appDataDirs: [sb.appDataDir],
      stateDir: sb.stateDir,
      statusStoreDir: sb.appDataDir,
      syncStatusStore: true,
      safeDeleteGuard: guard
    };
    const batchPrev = batchMod.previewBatchImpact(
      { action: 'delete', sessionIds: ['sess-B'] },
      batchOpts
    );
    assert.equal(batchPrev.ok, true, `batch preview failed: ${JSON.stringify(batchPrev)}`);
    assert.equal(batchPrev.relatedBookmarksCount, 1);
    assert.equal(batchPrev.relatedStatusesCount, 1);
    assert.ok(batchPrev.safeDeleteConfirmToken && batchPrev.safeDeleteFingerprint);
    assert.ok(Array.isArray(batchPrev.cascadeEffects) && batchPrev.cascadeEffects.length >= 1);

    const batchUnconfirmed = batchMod.batchDeleteSessionsWithBackup(
      {
        sessionIds: ['sess-B'],
        confirmToken: batchPrev.confirmToken,
        safeDeleteConfirmToken: batchPrev.safeDeleteConfirmToken,
        safeDeleteFingerprint: batchPrev.safeDeleteFingerprint
      },
      batchOpts
    );
    assert.equal(batchUnconfirmed.ok, false);
    assert.equal(batchUnconfirmed.code, 'CONFIRMATION_REQUIRED');

    const batchDel = batchMod.batchDeleteSessionsWithBackup(
      {
        sessionIds: ['sess-B'],
        confirmed: true,
        confirmToken: batchPrev.confirmToken,
        safeDeleteConfirmToken: batchPrev.safeDeleteConfirmToken,
        safeDeleteFingerprint: batchPrev.safeDeleteFingerprint
      },
      batchOpts
    );
    assert.equal(batchDel.ok, true, `Batch delete failed: ${JSON.stringify(batchDel)}`);
    const stAfterBatch = readStatusStoreEntries(statusFile);
    assert.equal(stAfterBatch['sess-B'], undefined);
    assert.equal(
      stAfterBatch['sess-A']?.status,
      'completed',
      'Unselected sess-A status must remain untouched'
    );

    const batchUndo = batchMod.undoBatchTransaction(batchDel.txId, batchOpts);
    assert.equal(batchUndo.ok, true, `Batch undo failed: ${JSON.stringify(batchUndo)}`);
    assert.equal(
      readStatusStoreEntries(statusFile)['sess-B']?.status,
      'in_progress',
      'Batch undo must restore sess-B status'
    );

    // Test 10: Symlink / Junction path-chain rejection
    const outsideFile = path.join(sb.root, 'outside-secret.txt');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');
    const symlinkTarget = path.join(sb.stateDir, 'evil-link.txt');
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, symlinkTarget);
      symlinkCreated = true;
    } catch {
      try {
        const outsideDir = path.join(sb.root, 'outside-dir');
        fs.mkdirSync(outsideDir, { recursive: true });
        fs.symlinkSync(outsideDir, path.join(sb.stateDir, 'evil-junction'), 'junction');
        const checkJ = safeDeleteGuard.verifyPathChainNoSymlinkSync(
          sb.stateDir,
          path.join(sb.stateDir, 'evil-junction')
        );
        assert.equal(checkJ.ok, false);
        assert.equal(checkJ.code, safeDeleteGuard.ERR_SYMLINK_BLOCKED);
        symlinkCreated = true;
      } catch {}
    }
    if (symlinkCreated && fs.existsSync(symlinkTarget)) {
      const checkS = safeDeleteGuard.verifyPathChainNoSymlinkSync(sb.stateDir, symlinkTarget);
      assert.equal(checkS.ok, false);
      assert.equal(checkS.code, safeDeleteGuard.ERR_SYMLINK_BLOCKED);
    }
  } finally {
    rmSafe(sb.root);
  }
});

test('Domain G UI: createSafeDeleteConfirmModal ARIA/focus/cancel/drift invalidation & Cleanup Center modal gating', async () => {
  const { doc, win } = createSimpleDom();
  let activeCid = 'sess-A';

  // 1. Cancel returns { confirmed: false, canceled: true } and defaults focus to Cancel
  const cancelPromise = storageUi.createSafeDeleteConfirmModal({
    document: doc,
    window: win,
    lang: 'zh-CN',
    preview: {
      category: 'sessionStatus',
      mode: 'orphans',
      itemCount: 15,
      reclaimableBytes: 4096,
      reversible: true,
      requiresElevatedWarning: true,
      confirmToken: 'tok-1',
      fingerprint: 'fp-1',
      untouchedGuarantees: ['pricing_ledger_v1.sqlite', 'conversations/*']
    }
  });
  const modalBackdrop = doc.getElementById('ag-safe-delete-confirm-modal');
  assert.ok(modalBackdrop, 'SafeDeleteConfirmModal backdrop must be mounted');
  const dialog = modalBackdrop.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  const cancelBtn = doc.getElementById('ag-safe-delete-cancel-btn');
  const confirmBtn = doc.getElementById('ag-safe-delete-confirm-btn');
  assert.ok(cancelBtn && confirmBtn);
  assert.equal(doc.activeElement, cancelBtn, 'Initial focus must default to Cancel button');
  assert.ok(
    modalBackdrop.querySelector('[data-testid="ag-safe-delete-elevated-warn"]'),
    'High-risk >80% warning banner must render'
  );
  cancelBtn.click();
  const cancelRes = await cancelPromise;
  assert.equal(cancelRes.confirmed, false);
  assert.equal(cancelRes.canceled, true);

  // 2. Active session switch drift MUST set data-session-drift="true" and disable confirm button
  const driftPromise = storageUi.createSafeDeleteConfirmModal({
    document: doc,
    window: win,
    lang: 'en',
    preview: {
      category: 'composerDrafts',
      mode: 'sessions',
      itemCount: 1,
      reclaimableBytes: 1024,
      activeSessionId: 'sess-A',
      confirmToken: 'tok-2',
      fingerprint: 'fp-2'
    },
    getActiveSessionId: () => activeCid
  });
  const driftBackdrop = doc.getElementById('ag-safe-delete-confirm-modal');
  const driftConfirmBtn = doc.getElementById('ag-safe-delete-confirm-btn');
  assert.equal(driftConfirmBtn.disabled, false);

  // Simulate user switching active session from sess-A -> sess-B while dialog is open
  activeCid = 'sess-B';
  await new Promise((r) => setTimeout(r, 420));
  assert.equal(
    driftBackdrop.getAttribute('data-session-drift'),
    'true',
    'Session drift must mark backdrop with data-session-drift="true"'
  );
  assert.equal(
    driftConfirmBtn.disabled,
    true,
    'Confirm button must be disabled after active session drift'
  );
  doc.getElementById('ag-safe-delete-cancel-btn').click();
  const driftModalRes = await driftPromise;
  assert.equal(driftModalRes.confirmed, false);
  assert.equal(driftModalRes.drifted, true);

  // 3. Cleanup Center buttons with confirmModalEnabled=true MUST open modal before committing, 0 side-effects on Cancel, forward token on Confirm
  activeCid = 'sess-A';
  const headerHost = doc.createElement('header');
  headerHost.setAttribute('data-testid', 'conversation-header');
  doc.body.appendChild(headerHost);

  const previewCalls = [];
  const reclaimCalls = [];
  const ctrl = storageUi.createSessionStorageUiController({
    document: doc,
    window: win,
    lang: 'zh-CN',
    activeConversationId: 'sess-A',
    getActiveConversationId: () => activeCid,
    getHeaderElement: () => headerHost,
    confirmModalEnabled: true,
    fetchStorageStats: async () => ({
      totalBytes: 20480,
      reclaimableBytes: 10240,
      sessionCount: 1,
      sessions: [
        {
          conversationId: 'sess-A',
          totalBytes: 20480,
          reclaimableBytes: 10240,
          draftBytes: 512,
          draftScopeKeys: ['sess-A'],
          bookmarkCount: 2
        }
      ],
      pluginStorage: {
        drafts: {
          count: 1,
          totalBytes: 512,
          orphanCount: 0,
          byScope: { 'sess-A': { bytes: 512 } }
        },
        bookmarks: { count: 2, totalBytes: 256, orphanCount: 0, bySession: { 'sess-A': 2 } },
        statuses: {
          count: 3,
          totalBytes: 128,
          orphanCount: 2,
          orphanBytes: 80,
          bySession: { 'sess-A': 'done' }
        },
        pluginStatsRetention: {
          totalBytes: 4096,
          totalFileCount: 2,
          subcategories: {
            legacyAccountPartitions: { fileCount: 1, bytes: 2048 },
            migratedLegacyLedgerJson: { fileCount: 0, bytes: 0 },
            legacyRepairJsonBackups: { fileCount: 0, bytes: 0 },
            expiredHostBackups: { fileCount: 0, bytes: 0 },
            rebuildableCaches: { fileCount: 1, bytes: 2048 }
          },
          protectedCoreAssets: [{ label: 'pricing_ledger_v1.sqlite', bytes: 102400 }]
        }
      }
    }),
    onPreviewCleanupImpact: async (req) => {
      previewCalls.push(req);
      return {
        ok: true,
        category: req.category,
        mode: req.mode || 'all',
        itemCount: 2,
        reclaimableBytes: 1024,
        reversible: true,
        activeSessionId: activeCid,
        confirmToken: `tok_${previewCalls.length}`,
        fingerprint: `fp_${previewCalls.length}`,
        untouchedGuarantees: ['pricing_ledger_v1.sqlite']
      };
    },
    onReclaimStorage: async (payload) => {
      reclaimCalls.push(payload);
      return { ok: true, removedCount: 1, reclaimedBytes: 128, txId: 'tx_mock_1' };
    }
  });

  ctrl.start();
  await ctrl.refreshStatsFromProvider({ force: true });
  ctrl.openCleanupCenter({ refreshOnOpen: false });

  // Verify new cards & locked core assets bar exist
  assert.ok(
    doc.getElementById('ag-scc-status-storage-bar'),
    'Persisted Session Statuses card must be rendered'
  );
  assert.ok(
    doc.getElementById('ag-scc-plugin-stats-retention-section'),
    'Plugin Stats Caches & Legacy Backups section must be rendered'
  );
  const coreBar = doc.getElementById('ag-scc-protected-core-assets-bar');
  assert.ok(
    coreBar && coreBar.textContent.includes('pricing_ledger_v1.sqlite'),
    'Protected core assets readonly bar must list pricing_ledger_v1.sqlite'
  );

  // Click Clear Current Status -> opens modal, does NOT call onReclaimStorage yet -> Cancel => 0 reclaim calls
  const clearCurStatusBtn = doc.getElementById('ag-scc-clear-current-status-btn');
  assert.ok(clearCurStatusBtn);
  clearCurStatusBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(previewCalls.length, 1);
  assert.equal(
    reclaimCalls.length,
    0,
    'Clicking cleanup button must NEVER invoke onReclaimStorage before user confirms modal'
  );
  doc.getElementById('ag-safe-delete-cancel-btn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reclaimCalls.length, 0, 'Canceling modal must result in 0 side effects');

  // Click again and Confirm -> onReclaimStorage receives confirmToken & expectedFingerprint
  clearCurStatusBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  doc.getElementById('ag-safe-delete-confirm-btn').click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reclaimCalls.length, 1);
  assert.equal(reclaimCalls[0].action, 'reclaimSessionStatuses');
  assert.equal(reclaimCalls[0].confirmToken, 'tok_2');
  assert.equal(reclaimCalls[0].expectedFingerprint, 'fp_2');

  ctrl.dispose?.();
});

test('Domain A Frontend: single-account profile aligns firstUseDate to scoped account & shows clickable unattributed history hint badge', () => {
  const scopeA = 'acct_single_a';
  const tokenData = {
    firstUseDate: '2026-01-05',
    summary: {
      grandTotalTokens: 150000,
      totalInputTokens: 50000,
      totalCacheTokens: 80000,
      totalOutputTokens: 20000,
      totalConversations: 3
    },
    dailyMap: {
      '2026-01-05': { total: 100000, input: 30000, cache: 55000, output: 15000, steps: 4 },
      '2026-03-10': { total: 50000, input: 20000, cache: 25000, output: 5000, steps: 2 }
    },
    unattributedUsage: {
      totalTokens: 100000,
      firstUseDate: '2026-01-05',
      dailyMap: {
        '2026-01-05': { total: 100000, input: 30000, cache: 55000, output: 15000, steps: 4 }
      }
    },
    usageByAccount: {
      [scopeA]: {
        accountScopeKey: scopeA,
        email: 'solo@example.com',
        firstUseDate: '2026-03-10',
        totalTokens: 50000,
        inputTokens: 20000,
        cacheReadTokens: 25000,
        outputTokens: 5000,
        dailyMap: {
          '2026-03-10': { total: 50000, input: 20000, cache: 25000, output: 5000, steps: 2 }
        }
      }
    },
    accounts: [{ email: 'solo@example.com', accountScopeKey: scopeA }]
  };

  if (typeof insightsMod.buildTokenInsightsLedger === 'function') {
    const scopedLedger = insightsMod.buildTokenInsightsLedger(tokenData, {
      accountScope: scopeA,
      dateRange: 'all'
    });
    assert.equal(
      scopedLedger.firstUseDate,
      '2026-03-10',
      'Single-account view firstUseDate must align to scoped account first active day'
    );
    assert.equal(
      scopedLedger.globalFirstUseDate,
      '2026-01-05',
      'globalFirstUseDate must preserve overall earliest date'
    );
    assert.equal(scopedLedger.unattributedSummary.totalTokens, 100000);
    assert.equal(scopedLedger.unattributedSummary.hasEarlierGlobalHistory, true);
  }
});

test('Adversarial Domain G security & UI coverage: sanitize bypass/path-leak blocking, bookmark swap drift, batch token-pool hygiene, batch status modal, bookmark drawer undo & status sync', async () => {
  const sb = makeSandbox('acv-adv-g-');
  try {
    const guard = safeDeleteGuard.createSafeDeleteGuard();
    seedActiveSession(sb.appDataDir, 'sess-1');
    seedActiveSession(sb.appDataDir, 'sess-2');
    seedSqliteLedger(sb.appDataDir);

    const statusFile = path.join(sb.appDataDir, 'session_status_v1.json');
    writeStatusStoreFile(statusFile, { 'sess-1': 'completed', 'sess-2': 'in_progress' });

    const bmOpts = { stateDir: sb.stateDir, appDataDir: sb.appDataDir };
    const bm1 = bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'add',
        bookmark: { cascadeId: 'sess-1', stepIndex: 1, preview: 'first bm' }
      },
      bmOpts
    );
    assert.equal(bm1.ok, true);

    const mirrorDir = path.join(sb.appDataDir, 'account_ledgers');
    fs.mkdirSync(mirrorDir, { recursive: true });
    fs.writeFileSync(path.join(mirrorDir, 'acct_x.json'), '{"calls":{}}', 'utf8');

    const scanner = storageStats.createSessionStorageScanner({
      appDataDir: sb.appDataDir,
      stateDir: sb.stateDir,
      safeDeleteGuard: guard
    });

    // 1. sanitizeStorageRequestPayload MUST strip cliConfirmed, statusStorePath, backupsDir, explicitTargetPaths, safeDeleteGuard
    const maliciousReq = storageStats.sanitizeStorageRequestPayload(
      {
        action: 'reclaimSessionStatuses',
        mode: 'all',
        confirmed: true,
        cliConfirmed: true,
        statusStorePath: '/etc/passwd',
        backupsDir: '/etc',
        explicitTargetPaths: ['/etc/shadow'],
        allowProdInTest: true,
        safeDeleteGuard: { verifyAndConsumeToken: () => ({ ok: true }) }
      },
      { allowTestOverrides: false }
    );
    assert.equal(
      maliciousReq.cliConfirmed,
      undefined,
      'cliConfirmed must be stripped from client request'
    );
    assert.equal(
      maliciousReq.statusStorePath,
      undefined,
      'statusStorePath must be stripped in non-test mode'
    );
    assert.equal(maliciousReq.backupsDir, undefined);
    assert.equal(maliciousReq.explicitTargetPaths, undefined);
    assert.equal(maliciousReq.allowProdInTest, undefined);
    assert.equal(maliciousReq.safeDeleteGuard, undefined);

    // Passing sanitized payload without real confirmToken MUST fail
    const bypassStatusRes = await scanner.dispatchStorageCleanupAction(maliciousReq);
    assert.equal(bypassStatusRes.ok, false);
    assert.equal(bypassStatusRes.errorCode, safeDeleteGuard.ERR_CONFIRM_TOKEN_INVALID);

    const maliciousRetReq = storageStats.sanitizeStorageRequestPayload(
      {
        action: 'reclaimPluginStatsAndBackups',
        subcategories: ['legacyAccountPartitions'],
        confirmed: true,
        cliConfirmed: true
      },
      { allowTestOverrides: false }
    );
    const bypassRetRes = await scanner.dispatchStorageCleanupAction(maliciousRetReq);
    assert.equal(bypassRetRes.ok, false);
    assert.equal(bypassRetRes.code, safeDeleteGuard.ERR_CONFIRM_TOKEN_INVALID);

    // 2. sanitizeStorageResponseForClient MUST NOT leak raw host filesystem paths in statuses / pluginStatsRetention / affectedArtifacts
    const rawScan = await scanner.scanAllSessionsStorage({ includePluginStatsRetention: true });
    const safeScan = storageStats.sanitizeStorageResponseForClient(rawScan);
    assert.equal(
      safeScan.pluginStorage?.statuses?.filePath,
      undefined,
      'statuses.filePath must be stripped'
    );
    assert.equal(
      safeScan.pluginStorage?.pluginStatsRetention?.roots,
      undefined,
      'pluginStatsRetention.roots must be stripped'
    );
    assert.equal(
      safeScan.pluginStorage?.pluginStatsRetention?.protectedPaths,
      undefined,
      'pluginStatsRetention.protectedPaths must be stripped'
    );
    for (const asset of safeScan.pluginStorage?.pluginStatsRetention?.protectedCoreAssets || []) {
      assert.equal(asset.path, undefined, 'protectedCoreAssets[*].path must be stripped');
    }
    const rawPrev = await scanner.previewStorageCleanupImpact({
      category: 'pluginStatsAndBackups',
      subcategories: ['legacyAccountPartitions']
    });
    const safePrev = storageStats.sanitizeStorageResponseForClient(rawPrev);
    for (const art of safePrev.affectedArtifacts || []) {
      assert.equal(
        String(art.id || '').includes(sb.root),
        false,
        'affectedArtifacts[*].id must not contain host root path'
      );
      assert.equal(art.path, undefined);
    }
    // Consume unused preview token so pool count test below starts clean
    guard.invalidateToken(rawPrev.confirmToken);

    // 3. Bookmark same-session swap (same count, same session, different bookmark ID) MUST trigger ERR_IMPACT_DRIFT_ABORTED
    const bmPrev = await scanner.previewStorageCleanupImpact({
      category: 'sessionBookmarks',
      mode: 'sessions',
      sessionIds: ['sess-1'],
      activeSessionId: 'sess-1'
    });
    assert.equal(bmPrev.ok, true);
    bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'remove',
        id: bm1.bookmark.id,
        cascadeId: 'sess-1',
        expectedCascadeId: 'sess-1'
      },
      bmOpts
    );
    bookmarksMod.dispatchSessionBookmarksAction(
      {
        action: 'add',
        bookmark: { cascadeId: 'sess-1', stepIndex: 2, preview: 'second b' }
      },
      bmOpts
    );
    const bmDriftRes = await scanner.reclaimPluginBookmarks({
      mode: 'sessions',
      sessionIds: ['sess-1'],
      confirmed: true,
      confirmToken: bmPrev.confirmToken,
      expectedFingerprint: bmPrev.fingerprint,
      expectedActiveSessionId: 'sess-1',
      currentActiveSessionId: 'sess-1'
    });
    assert.equal(bmDriftRes.ok, false);
    assert.equal(bmDriftRes.errorCode, safeDeleteGuard.ERR_IMPACT_DRIFT_ABORTED);

    // 4. batchDeleteSessionsWithBackup MUST NOT leak extra garbage tokens into safeDeleteGuard
    guard.clearAllTokensForTest();
    const batchOpts = {
      appDataDirs: [sb.appDataDir],
      stateDir: sb.stateDir,
      statusStoreDir: sb.appDataDir,
      syncStatusStore: true,
      safeDeleteGuard: guard
    };
    const bPrev = batchMod.previewBatchImpact(
      { action: 'delete', sessionIds: ['sess-2'] },
      batchOpts
    );
    assert.equal(guard.getActiveTokenCount(), 1);
    const bDel = batchMod.batchDeleteSessionsWithBackup(
      {
        sessionIds: ['sess-2'],
        confirmed: true,
        confirmToken: bPrev.confirmToken,
        safeDeleteConfirmToken: bPrev.safeDeleteConfirmToken,
        safeDeleteFingerprint: bPrev.safeDeleteFingerprint
      },
      batchOpts
    );
    assert.equal(bDel.ok, true);
    assert.equal(
      guard.getActiveTokenCount(),
      0,
      'batchDeleteSessionsWithBackup must consume its token without issuing a leaked garbage token'
    );

    // 5. Frontend DOM test: Cleanup Center status reclaim & undo invoke onStatusesChanged
    const { doc, win } = createSimpleDom();
    win.location.pathname = '/c/sess-1';
    const statusChangeEvents = [];
    const headerHost = doc.createElement('header');
    headerHost.setAttribute('data-testid', 'conversation-header');
    doc.body.appendChild(headerHost);
    const sCtrl = storageUi.createSessionStorageUiController({
      document: doc,
      window: win,
      lang: 'en',
      activeConversationId: 'sess-1',
      getActiveConversationId: () => 'sess-1',
      getHeaderElement: () => headerHost,
      confirmModalEnabled: true,
      onStatusesChanged: (detail) => statusChangeEvents.push(detail),
      fetchStorageStats: async () => ({
        totalBytes: 1024,
        reclaimableBytes: 0,
        sessionCount: 1,
        sessions: [{ conversationId: 'sess-1', totalBytes: 1024, reclaimableBytes: 0 }],
        pluginStorage: {
          drafts: { totalCount: 0, bytes: 0 },
          bookmarks: { totalCount: 0, bytes: 0 },
          statuses: {
            totalCount: 1,
            manualCount: 1,
            autoCount: 0,
            orphanCount: 0,
            bytes: 64,
            bySession: { 'sess-1': { status: 'completed', source: 'manual' } }
          }
        }
      }),
      onPreviewCleanupImpact: async (req) => ({
        ok: true,
        category: req.category,
        mode: req.mode,
        itemCount: 1,
        reclaimableBytes: 64,
        reversible: true,
        activeSessionId: 'sess-1',
        confirmToken: 'tok_st_1',
        fingerprint: 'fp_st_1'
      }),
      onReclaimStorage: async () => ({
        ok: true,
        removedCount: 1,
        removedSessionIds: ['sess-1'],
        reclaimedBytes: 64,
        statusesChanged: true,
        txId: 'tx_st_1'
      }),
      onRestoreStorage: async () => ({
        ok: true,
        restoredBytes: 64,
        restoredFileCount: 1,
        restoredStatuses: { 'sess-1': { status: 'completed', source: 'manual' } },
        restoredStatusCount: 1,
        statusesChanged: true
      })
    });
    sCtrl.start();
    await sCtrl.refreshStatsFromProvider({ force: true });
    sCtrl.openCleanupCenter({ refreshOnOpen: false });
    doc.getElementById('ag-scc-clear-current-status-btn').click();
    await new Promise((r) => setTimeout(r, 20));
    doc.getElementById('ag-safe-delete-confirm-btn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(statusChangeEvents.length, 1);
    assert.deepEqual(statusChangeEvents[0].removedSessionIds, ['sess-1']);
    const undoStatusBtn = doc.getElementById('ag-scc-undo-btn');
    if (undoStatusBtn && !undoStatusBtn.hidden) {
      undoStatusBtn.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(
        statusChangeEvents.length,
        2,
        'Restoring status transaction must also fire onStatusesChanged'
      );
      assert.equal(statusChangeEvents[1].restored, true);
      assert.equal(statusChangeEvents[1].restoredStatuses['sess-1']?.status, 'completed');
    }
    sCtrl.dispose?.();

    // 6. Frontend DOM test: Batch Manager executeStatusUpdateBatch(null) gates behind SafeDeleteConfirmModal & detects active session drift
    const prevGlobalStorageUi = globalThis.__AGSessionStorageUi;
    globalThis.__AGSessionStorageUi = storageUi;
    try {
      const { doc: bDoc, win: bWin } = createSimpleDom();
      let liveBatchSid = 'sess-1';
      const batchBackendCalls = [];
      const batchPreviewCalls = [];
      const bCtrl = batchUi.createSessionBatchController({
        document: bDoc,
        window: bWin,
        getLang: () => 'en',
        getTheme: () => 'dark',
        getCurrentSessionId: () => liveBatchSid,
        getSessionStatus: () => ({ status: 'completed', source: 'manual' }),
        confirmStatusClearModal: true,
        onPreviewStatusClear: async (req) => {
          batchPreviewCalls.push(req);
          return {
            ok: true,
            category: 'sessionStatus',
            mode: 'sessions',
            itemCount: 1,
            reclaimableBytes: 64,
            activeSessionId: liveBatchSid,
            confirmToken: 'tok_b_1',
            fingerprint: 'fp_b_1',
            reversible: true
          };
        },
        invokeBatchAction: async (req) => {
          batchBackendCalls.push(req);
          return { ok: true, statusBySession: { 'sess-1': null } };
        }
      });
      bCtrl.selectSession('sess-1');
      const clearPromise = bCtrl.executeStatusUpdateBatch(null);
      await new Promise((r) => setTimeout(r, 25));
      assert.equal(
        batchPreviewCalls.length,
        1,
        'Batch status clear must call onPreviewStatusClear'
      );
      assert.equal(
        batchBackendCalls.length,
        0,
        'Batch status clear must NOT mutate before modal confirmation'
      );
      // Switch active session while modal is open -> drift disables confirm
      liveBatchSid = 'sess-other';
      await new Promise((r) => setTimeout(r, 350));
      const bConfirmBtn = bDoc.getElementById('ag-safe-delete-confirm-btn');
      assert.equal(
        bConfirmBtn.disabled,
        true,
        'Batch status modal confirm must disable on active session drift'
      );
      bDoc.getElementById('ag-safe-delete-cancel-btn').click();
      const driftedBatchRes = await clearPromise;
      assert.equal(driftedBatchRes.canceled, true);
      assert.equal(driftedBatchRes.drifted, true);
      assert.equal(batchBackendCalls.length, 0);
      bCtrl.dispose?.();

      // 7. Frontend DOM test: Command Palette single bookmark remove shows 8s undo toast & restores on click,
      //    and clearCurrentSessionBookmarks opens SafeDeleteConfirmModal before clearing
      const { doc: cDoc, win: cWin } = createSimpleDom();
      cWin.location.pathname = '/c/sess-1';
      const bmBackendMutations = [];
      const bmReclaims = [];
      const memStorage = (() => {
        const m = new Map();
        return {
          getItem: (k) => (m.has(k) ? m.get(k) : null),
          setItem: (k, v) => m.set(k, String(v)),
          removeItem: (k) => m.delete(k)
        };
      })();
      const navCtrl = cmdNavUi.createCommandPaletteAndNavController({
        document: cDoc,
        window: cWin,
        storage: memStorage,
        lang: 'en',
        getActiveSession: () => ({ cascadeId: 'sess-1', title: 'Session One', isBlank: false }),
        getMessages: () => [{ stepIndex: 1, turnIndex: 0, role: 'user', text: 'hello world' }],
        bookmarksBackend: async (payload) => {
          bmBackendMutations.push(payload);
          return { ok: true };
        },
        onPreviewCleanupImpact: async (req) => ({
          ok: true,
          category: req.category,
          mode: req.mode,
          itemCount: 1,
          reclaimableBytes: 48,
          activeSessionId: 'sess-1',
          confirmToken: 'tok_bm_clr',
          fingerprint: 'fp_bm_clr',
          reversible: true
        }),
        onReclaimStorage: async (req) => {
          bmReclaims.push(req);
          return { ok: true, removedCount: 1, bookmarks: [], txId: 'tx_bm_clr' };
        }
      });
      navCtrl.mount();
      const added = navCtrl.toggleBookmarkAt({
        cascadeId: 'sess-1',
        stepIndex: 1,
        turnIndex: 0,
        preview: 'hello world'
      });
      assert.equal(added.ok, true);
      assert.equal(navCtrl.getBookmarks('sess-1').length, 1);

      // Remove single bookmark -> sends dual-key expectedCascadeId AND renders Undo button in nav toast
      navCtrl.removeBookmark(added.bookmark.id);
      assert.equal(navCtrl.getBookmarks('sess-1').length, 0);
      await new Promise((r) => setTimeout(r, 20));
      const remCall = bmBackendMutations.find((x) => x.action === 'remove');
      assert.ok(
        remCall && remCall.expectedCascadeId === 'sess-1',
        'Single bookmark remove must pass dual-key expectedCascadeId'
      );
      const undoBtn = cDoc.querySelector('[data-testid="ag-nav-toast-undo"]');
      assert.ok(undoBtn, 'Single bookmark remove must render clickable undo toast button');
      undoBtn.click();
      assert.equal(
        navCtrl.getBookmarks('sess-1').length,
        1,
        'Clicking bookmark undo toast must restore removed bookmark'
      );

      // Clear current session bookmarks -> must open SafeDeleteConfirmModal, cancel=0 reclaim, confirm=sends token
      const clearBmCancelP = navCtrl.clearCurrentSessionBookmarks();
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(
        cDoc.getElementById('ag-safe-delete-confirm-modal'),
        'clearCurrentSessionBookmarks must show confirmation modal'
      );
      assert.equal(bmReclaims.length, 0);
      cDoc.getElementById('ag-safe-delete-cancel-btn').click();
      const clearBmCancelRes = await clearBmCancelP;
      assert.equal(clearBmCancelRes.canceled, true);
      assert.equal(navCtrl.getBookmarks('sess-1').length, 1);

      const clearBmOkP = navCtrl.clearCurrentSessionBookmarks();
      await new Promise((r) => setTimeout(r, 20));
      cDoc.getElementById('ag-safe-delete-confirm-btn').click();
      const clearBmOkRes = await clearBmOkP;
      assert.equal(clearBmOkRes.ok, true);
      assert.equal(bmReclaims.length, 1);
      assert.equal(bmReclaims[0].confirmToken, 'tok_bm_clr');
      assert.equal(navCtrl.getBookmarks('sess-1').length, 0);
      navCtrl.dispose?.();
    } finally {
      globalThis.__AGSessionStorageUi = prevGlobalStorageUi;
    }

    // 8. Frontend DOM test: ui-feedback showFeedbackToast action button (used by single status clear & settings draft clear undo)
    const { doc: tDoc } = createSimpleDom();
    let undoInvoked = false;
    const toastEl = uiFeedback.showFeedbackToast('Status cleared', {
      document: tDoc,
      tone: 'info',
      durationMs: 8000,
      actionLabel: 'Undo',
      onAction: () => {
        undoInvoked = true;
      }
    });
    assert.ok(toastEl);
    const toastActionBtn = toastEl.querySelector('[data-testid="ag-fb-toast-action"]');
    assert.ok(
      toastActionBtn && toastActionBtn.hidden === false && toastActionBtn.textContent === 'Undo'
    );
    toastActionBtn.click();
    assert.equal(undoInvoked, true, 'Clicking feedback toast undo action must invoke callback');

    // 9. Route confirmation-gate static contract: /ledger-claim-single-account requires BOTH confirmed===true && dryRun===false,
    //    and main.js executeVaultClearComposerDrafts does NOT fall back to unbacked clearAllDrafts on drift/error
    const liveHostSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'live-host.js'), 'utf8');
    const meterMainSrc = fs.readFileSync(
      path.join(__dirname, '..', 'lib', 'meter-main.js'),
      'utf8'
    );
    assert.match(
      liveHostSrc,
      /dryRun:\s*!\(reqBody\.confirmed === true && reqBody\.dryRun === false\)/
    );
    assert.match(meterMainSrc, /dryRun:\s*!\(req\.confirmed === true && req\.dryRun === false\)/);
  } finally {
    rmSafe(sb.root);
  }
});

test('Defect 4A: cold slimmed snapshot keeps compact usageBilling & insights-and-views lazy pagination hydrates usageBilling and speedRecords across pages', async () => {
  // 1. Verify compactTokenHistoryOutForSnapshot preserves compact { labels, calls, titles } shape and flags truncation
  const fullCalls = [];
  const fullSpeed = [];
  const baseTs = Date.UTC(2026, 11, 1, 10, 0, 0);
  for (let i = 0; i < 85; i += 1) {
    fullCalls.push([
      baseTs + i * 60000,
      0, // scope label idx
      1, // session label idx
      2, // model label idx
      3, // effort
      4, // pool
      1, // desktop
      100,
      200,
      50,
      0.002,
      0,
      2,
      0,
      42.5,
      5
    ]);
  }
  for (let i = 0; i < 65; i += 1) {
    fullSpeed.push({
      id: `spd-${i}`,
      model: 'gemini-2.5-pro',
      tps: 40 + (i % 10),
      durationMs: 1200,
      timestamp: baseTs + i * 60000,
      date: '2026-12-01',
      accountScopeKey: 'acct_demo'
    });
  }
  const fullOut = {
    revision: 'rev-cold-1',
    summary: { grandTotalTokens: 29750 },
    dailyMap: {
      '2026-12-01': { total: 29750, input: 17000, cache: 8500, output: 4250, steps: 85 }
    },
    usageBilling: {
      labels: ['acct_demo', 'sess-1', 'gemini-2.5-pro', 'standard', 'shared_gemini_main', 'chat'],
      calls: fullCalls,
      titles: { 'sess-1': 'Cold Snapshot Session' }
    },
    speedRecords: fullSpeed,
    recentModelUsage: Array.from({ length: 40 }, (_, i) => ({
      id: `rmu-${i}`,
      model: 'gemini-2.5-pro',
      date: '2026-12-01'
    }))
  };
  const slim = collector.compactTokenHistoryOutForSnapshot(fullOut);
  assert.equal(
    Array.isArray(slim.usageBilling?.calls),
    true,
    'Slimmed usageBilling must preserve compact { labels, calls, titles } object structure'
  );
  assert.equal(
    slim.usageBilling.calls.length,
    50,
    'Slimmed usageBilling should cap cold preview to 50 calls'
  );
  assert.equal(slim.usageBilling.truncated, true);
  assert.equal(slim.usageBilling.totalCalls, 85);
  assert.equal(
    slim.speedRecords.length,
    20,
    'Slimmed speedRecords should cap cold preview to 20 records'
  );
  assert.equal(slim._snapshotDetailsMeta?.deferred, true);
  assert.equal(slim._snapshotDetailsMeta?.usageBillingTruncated, true);
  assert.equal(slim._snapshotDetailsMeta?.speedRecordsTruncated, true);
  assert.equal(slim._snapshotDetailsMeta?.usageBillingCount, 85);
  assert.equal(slim._snapshotDetailsMeta?.speedRecordsCount, 65);

  // 2. Verify frontend paginator & insights-and-views controller auto-hydrate truncated cold snapshots across pages
  const pageRequests = [];
  const fetchPageStub = async (req) => {
    pageRequests.push(req);
    const page = Number(req.page || 1);
    const pageSize = Number(req.pageSize || 30);
    const start = (page - 1) * pageSize;
    if (req.kind === 'usageBilling') {
      const slice = fullCalls.slice(start, start + pageSize);
      return {
        ok: true,
        kind: 'usageBilling',
        format: 'compact_usage_billing',
        page,
        pageSize,
        total: fullCalls.length,
        hasMore: start + slice.length < fullCalls.length,
        items: slice,
        usageBillingPage: {
          labels: fullOut.usageBilling.labels,
          calls: slice,
          titles: fullOut.usageBilling.titles
        }
      };
    }
    if (req.kind === 'speedRecords') {
      const slice = fullSpeed.slice(start, start + pageSize);
      return {
        ok: true,
        kind: 'speedRecords',
        page,
        pageSize,
        total: fullSpeed.length,
        hasMore: start + slice.length < fullSpeed.length,
        items: slice
      };
    }
    return { ok: true, kind: req.kind, page, pageSize, total: 0, hasMore: false, items: [] };
  };

  const { doc, win } = createSimpleDom();
  win.contextMeterAPI = { queryLedgerDetailsPage: fetchPageStub };
  const hydratedEvents = [];
  const coldTokenData = JSON.parse(JSON.stringify(slim));

  const ctrl = insightsMod.createSidebarInsightsHostController({
    document: doc,
    window: win,
    lang: 'en',
    tokenData: coldTokenData,
    ledgerDetailsPageSize: 30,
    onHydratedLedgerDetails: (ev) => hydratedEvents.push(ev)
  });

  // Hydrate truncated usageBilling (85 calls / 30 per page -> 3 pages)
  const ubRes = await ctrl.hydrateDeferredDetails('usageBilling', { pageSize: 30 });
  assert.equal(ubRes.ok, true);
  assert.equal(
    ubRes.pagesLoaded,
    3,
    'Expected 3 paginated requests for 85 usageBilling calls at pageSize=30'
  );
  assert.equal(
    coldTokenData.usageBilling.calls.length,
    85,
    'Cold slimmed usageBilling must expand from 50 to full 85 calls'
  );
  assert.equal(coldTokenData.usageBilling.truncated, false);
  assert.equal(coldTokenData.usageBilling.titles['sess-1'], 'Cold Snapshot Session');
  assert.equal(coldTokenData._snapshotDetailsMeta.usageBillingTruncated, false);
  assert.equal(
    coldTokenData._snapshotDetailsMeta.deferred,
    true,
    'deferred remains true while speedRecords is still truncated'
  );

  // Hydrate truncated speedRecords (65 records / 30 per page -> 3 pages)
  const srRes = await ctrl.hydrateDeferredDetails('speedRecords', { pageSize: 30 });
  assert.equal(srRes.ok, true);
  assert.equal(
    srRes.pagesLoaded,
    3,
    'Expected 3 paginated requests for 65 speedRecords at pageSize=30'
  );
  assert.equal(
    coldTokenData.speedRecords.length,
    65,
    'Cold slimmed speedRecords must expand from 20 to full 65 records'
  );
  assert.equal(coldTokenData._snapshotDetailsMeta.speedRecordsTruncated, false);
  assert.ok(hydratedEvents.some((e) => e.kind === 'usageBilling' && e.total === 85));
  assert.ok(hydratedEvents.some((e) => e.kind === 'speedRecords' && e.total === 65));
  assert.ok(pageRequests.filter((r) => r.kind === 'usageBilling').length === 3);
  assert.ok(pageRequests.filter((r) => r.kind === 'speedRecords').length === 3);
  ctrl.destroy?.();

  // 3. Verify backend queryLedgerDetailsPage bypasses a cold slimmed disk snapshot cache instead of returning truncated rows
  const sb = makeSandbox('acv-cold-page-');
  try {
    const ledgerJson = path.join(sb.appDataDir, 'pricing_ledger_v1.json');
    const seededCalls = {};
    for (let i = 0; i < 60; i += 1) {
      seededCalls[`cp-${i}`] = {
        callId: `cp-${i}`,
        cascadeId: `sess-cp-${i % 4}`,
        stepIndex: i,
        source: 'desktop',
        timestamp: Date.UTC(2026, 11, 2, 10, 0, 0) + i * 1000,
        date: '2026-12-02',
        model: 'gemini-2.5-pro',
        accountScopeKey: 'acct_demo',
        accountAttributionConfidence: 'session_window_verified',
        inputTokens: 100,
        cacheReadTokens: 50,
        outputTokens: 25,
        totalTokens: 175,
        apiValueUSD: 0.001
      };
    }
    const wr = meterStorage.writeSqliteLedgerAllSync(ledgerJson, {
      version: 1,
      updatedAt: new Date().toISOString(),
      calls: seededCalls
    });
    assert.equal(wr.ok, true);
    const p1 = await collector.queryLedgerDetailsPage({
      agDir: sb.appDataDir,
      stateDir: sb.stateDir,
      kind: 'usageBilling',
      page: 1,
      pageSize: 25
    });
    assert.equal(p1.ok, true);
    assert.equal(p1.format, 'compact_usage_billing');
    assert.equal(p1.total, 60, 'Backend usageBilling pagination must serve all 60 calls');
    assert.equal(p1.usageBillingPage.calls.length, 25);
    assert.equal(p1.hasMore, true);

    const p3 = await collector.queryLedgerDetailsPage({
      agDir: sb.appDataDir,
      stateDir: sb.stateDir,
      kind: 'usageBilling',
      page: 3,
      pageSize: 25
    });
    assert.equal(p3.ok, true);
    assert.equal(p3.usageBillingPage.calls.length, 10);
    assert.equal(p3.hasMore, false);
  } finally {
    rmSafe(sb.root);
  }
});

test('Defect 4B: Settings #ag-ns-btn-clear-composer-drafts live preview modal (loading->enabled->Vault reclaim+8s Undo; drift/error aborts without bypassing Vault) & main.js onClearSessionStatus 8s Undo toast', async () => {
  const vm = require('node:vm');
  const settingsUi = require('../src/renderer/context-settings-ui');
  const { doc, win } = createSimpleDom();

  // Build minimal real Settings DOM subtree required by initContextSettingsUI for draft erase dialog
  const makeDialog = (id) => {
    const d = doc.createElement('dialog');
    d.id = id;
    d.open = false;
    d.showModal = () => {
      d.open = true;
    };
    d.close = () => {
      d.open = false;
      d.dispatchEvent({ type: 'close', target: d });
    };
    return d;
  };

  const root = doc.createElement('div');
  const nsRoot = doc.createElement('div');
  nsRoot.id = 'ag-ns-root';
  nsRoot._agNsLastSettings = { panelLanguage: 'en' };
  root.appendChild(nsRoot);

  const manageBtn = doc.createElement('button');
  manageBtn.id = 'ag-ns-draft-manage';
  nsRoot.appendChild(manageBtn);

  const draftOptions = makeDialog('ag-ns-draft-options');
  const scrollWrap = doc.createElement('div');
  scrollWrap.className = 'ag-draft-scroll';
  scrollWrap.scrollTop = 0;
  draftOptions.appendChild(scrollWrap);
  const feedback = doc.createElement('div');
  feedback.id = 'ag-ns-draft-feedback';
  draftOptions.appendChild(feedback);
  const warning = doc.createElement('div');
  warning.id = 'ag-ns-draft-warning';
  draftOptions.appendChild(warning);
  const filesBtn = doc.createElement('button');
  filesBtn.id = 'ag-ns-draft-files';
  draftOptions.appendChild(filesBtn);
  const intervalWrap = doc.createElement('div');
  intervalWrap.id = 'ag-ns-draft-interval';
  draftOptions.appendChild(intervalWrap);
  for (const key of ['days', 'count', 'mib']) {
    const inp = doc.createElement('input');
    inp.id = `ag-ns-draft-${key}`;
    inp.min = '1';
    inp.max = '999';
    inp.value = '7';
    inp.valueAsNumber = 7;
    inp.validity = { valid: true };
    inp.checkValidity = () => true;
    draftOptions.appendChild(inp);
    const less = doc.createElement('button');
    less.id = `ag-ns-draft-${key}-less`;
    const more = doc.createElement('button');
    more.id = `ag-ns-draft-${key}-more`;
    draftOptions.appendChild(less);
    draftOptions.appendChild(more);
  }
  const clearDraftsBtn = doc.createElement('button');
  clearDraftsBtn.id = 'ag-ns-btn-clear-composer-drafts';
  draftOptions.appendChild(clearDraftsBtn);
  for (const id of ['ag-ns-draft-cancel', 'ag-ns-draft-recommended', 'ag-ns-draft-save']) {
    const b = doc.createElement('button');
    b.id = id;
    draftOptions.appendChild(b);
  }
  nsRoot.appendChild(draftOptions);

  const eraseDialog = makeDialog('ag-ns-draft-erase');
  const eraseText = doc.createElement('p');
  eraseText.id = 'ag-ns-draft-erase-text';
  const keepBtn = doc.createElement('button');
  keepBtn.id = 'ag-ns-draft-keep';
  const eraseYesBtn = doc.createElement('button');
  eraseYesBtn.id = 'ag-ns-draft-erase-yes';
  eraseYesBtn.setAttribute('data-ag-ns-action', 'clearComposerDrafts');
  eraseDialog.appendChild(eraseText);
  eraseDialog.appendChild(keepBtn);
  eraseDialog.appendChild(eraseYesBtn);
  nsRoot.appendChild(eraseDialog);
  doc.body.appendChild(root);

  // Provide getElementById on root (ShadowRoot-compatible interface used by byId)
  root.getElementById = (id) => root.querySelector(`#${id}`);

  let resolvePreview = null;
  let previewCalls = 0;
  const actionCalls = [];

  const prevGlobalWindow = globalThis.window;
  globalThis.window = {
    ...win,
    contextMeterAPI: {
      previewStorageCleanupImpact: (req) => {
        previewCalls += 1;
        assert.deepEqual(req, { category: 'composerDrafts', mode: 'all' });
        return new Promise((resolve) => {
          resolvePreview = resolve;
        });
      }
    }
  };

  try {
    settingsUi.initContextSettingsUI(root, {
      onAction: (actionName, payload) => actionCalls.push({ actionName, payload })
    });

    // Step 1: Click #ag-ns-btn-clear-composer-drafts -> dialog opens, confirm disabled while loading
    clearDraftsBtn.click();
    assert.equal(previewCalls, 1);
    assert.equal(eraseDialog.open, true);
    assert.equal(
      eraseYesBtn.disabled,
      true,
      'Confirm button MUST be disabled while live preview is loading'
    );
    assert.equal(eraseDialog.dataset.previewReady, 'false');

    // Trusted click while still loading MUST NOT fire onAction
    eraseYesBtn.dispatchEvent({ type: 'click', target: eraseYesBtn, isTrusted: true });
    assert.equal(
      actionCalls.length,
      0,
      'Cannot submit clearComposerDrafts before preview completes'
    );

    // Step 2: Resolve live preview with confirmToken + fingerprint -> confirm becomes enabled & forwards token
    resolvePreview({
      ok: true,
      itemCount: 5,
      reclaimableBytes: 16384,
      confirmToken: 'tok_settings_live_1',
      fingerprint: 'fp_settings_live_1'
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      eraseYesBtn.disabled,
      false,
      'Confirm button must enable once preview returns items & confirmToken'
    );
    assert.equal(eraseDialog.dataset.previewReady, 'true');
    assert.match(eraseText.textContent, /5/);

    // Untrusted click must still be blocked
    eraseYesBtn.dispatchEvent({ type: 'click', target: eraseYesBtn, isTrusted: false });
    assert.equal(actionCalls.length, 0, 'Untrusted click must be rejected');

    // Trusted click submits token payload and closes modal
    eraseYesBtn.dispatchEvent({ type: 'click', target: eraseYesBtn, isTrusted: true });
    assert.equal(eraseDialog.open, false);
    assert.equal(actionCalls.length, 1);
    assert.equal(actionCalls[0].actionName, 'clearComposerDrafts');
    assert.deepEqual(actionCalls[0].payload, {
      previewUsed: true,
      confirmToken: 'tok_settings_live_1',
      expectedFingerprint: 'fp_settings_live_1'
    });

    // Step 3: Preview error / drift aborts cleanly — confirm stays disabled and never triggers onAction
    clearDraftsBtn.click();
    assert.equal(previewCalls, 2);
    assert.equal(eraseYesBtn.disabled, true);
    resolvePreview({
      ok: false,
      errorCode: 'ERR_IMPACT_DRIFT_ABORTED',
      error: 'Preview state drifted'
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      eraseYesBtn.disabled,
      true,
      'Confirm button MUST stay disabled when preview fails'
    );
    assert.equal(eraseDialog.dataset.previewReady, 'false');
    eraseYesBtn.dispatchEvent({ type: 'click', target: eraseYesBtn, isTrusted: true });
    assert.equal(actionCalls.length, 1, 'Failed preview must never invoke clearComposerDrafts');
    keepBtn.click();
    assert.equal(eraseDialog.open, false);
  } finally {
    globalThis.window = prevGlobalWindow;
  }

  // Step 4: Execute real main.js executeVaultClearComposerDrafts & onClearSessionStatus handlers in isolated VM
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');

  // Extract executeVaultClearComposerDrafts verbatim from src/renderer/main.js
  const vaultFnStart = mainSrc.indexOf('async function executeVaultClearComposerDrafts(payload)');
  assert.ok(vaultFnStart > 0, 'executeVaultClearComposerDrafts must exist in src/renderer/main.js');
  const vaultFnEnd = mainSrc.indexOf('async function openComposerDraftFolder()', vaultFnStart);
  assert.ok(vaultFnEnd > vaultFnStart);
  const vaultFnCode = mainSrc.slice(vaultFnStart, vaultFnEnd);

  const routeCalls = [];
  const toasts = [];
  let unbackedClearAllCalled = 0;
  let localClearedCount = 0;
  let afterClearedFlags = [];
  let nextVaultResp = { ok: true, txId: 'tx_vault_settings_1' };

  const vaultCtx = {
    COMPOSER_DRAFTS_MOD: {
      LOCAL_CACHE_KEY: 'ag_composer_drafts_cache_v1',
      getDraftsCopy: () => ({ clearedAllToast: 'Drafts cleared', clearFailedToast: 'Clear failed' })
    },
    currentPanelLanguage: 'en',
    t: (k) => k,
    window: { localStorage: { removeItem: () => {} } },
    composerDraftsCtrl: {
      clearAllLocal: () => {
        localClearedCount += 1;
      },
      clearAllDrafts: () => {
        unbackedClearAllCalled += 1;
        return { ok: true };
      }
    },
    afterDraftsCleared: (ok) => afterClearedFlags.push(ok),
    showFeedbackToast: (msg, opts) => toasts.push({ msg, opts }),
    invokePluginBackendRoute: async (route, body) => {
      routeCalls.push({ route, body });
      if (nextVaultResp instanceof Error) throw nextVaultResp;
      return nextVaultResp;
    }
  };
  vm.runInNewContext(`${vaultFnCode}\nthis.fn = executeVaultClearComposerDrafts;`, vaultCtx);

  // 4a. Happy path: Vault reclaim succeeds -> clears local cache + emits 8000ms Undo toast -> clicking Undo invokes restore
  await vaultCtx.fn(actionCalls[0].payload);
  assert.equal(routeCalls.length, 1);
  assert.equal(routeCalls[0].route, '/session-storage-reclaim');
  assert.equal(routeCalls[0].body.confirmToken, 'tok_settings_live_1');
  assert.equal(routeCalls[0].body.expectedFingerprint, 'fp_settings_live_1');
  assert.equal(localClearedCount, 1);
  assert.equal(unbackedClearAllCalled, 0);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].opts.durationMs, 8000);
  assert.equal(typeof toasts[0].opts.onAction, 'function');
  toasts[0].opts.onAction();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(routeCalls.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(routeCalls[1])), {
    route: '/session-storage-reclaim',
    body: { action: 'restore', txId: 'tx_vault_settings_1' }
  });

  // 4b. Drift / error path: aborts cleanly with error toast, NEVER bypasses Vault via clearAllDrafts
  nextVaultResp = { ok: false, errorCode: 'ERR_IMPACT_DRIFT_ABORTED' };
  await vaultCtx.fn({
    previewUsed: true,
    confirmToken: 'tok_stale',
    expectedFingerprint: 'fp_stale'
  });
  assert.equal(
    unbackedClearAllCalled,
    0,
    'Vault drift MUST NOT fall back to unbacked clearAllDrafts'
  );
  assert.equal(localClearedCount, 1, 'Local draft cache must not be wiped on drift error');
  assert.equal(toasts[1].opts.tone, 'err');
  assert.equal(toasts[1].msg, 'safeDeleteModal.draftClearDriftAborted');

  nextVaultResp = new Error('network_failure');
  await vaultCtx.fn({ previewUsed: true, confirmToken: 'tok_err', expectedFingerprint: 'fp_err' });
  assert.equal(
    unbackedClearAllCalled,
    0,
    'Vault exception MUST NOT fall back to unbacked clearAllDrafts'
  );
  assert.equal(toasts[2].opts.tone, 'err');

  // Step 5: Extract & execute real main.js onClearSessionStatus handler verbatim
  const clearStatusStart = mainSrc.indexOf('onClearSessionStatus: (sid) => {');
  assert.ok(clearStatusStart > 0, 'onClearSessionStatus must exist in src/renderer/main.js');
  const clearStatusEnd = mainSrc.indexOf('onExportSession:', clearStatusStart);
  assert.ok(clearStatusEnd > clearStatusStart);
  const clearStatusSnippet = mainSrc.slice(clearStatusStart, clearStatusEnd).replace(/,\s*$/, '');

  const statusMap = new Map([
    ['sess-a', { status: 'completed', source: 'manual', reason: 'user_done' }]
  ]);
  const manualCleared = [];
  let pillSyncCount = 0;
  const statusToasts = [];

  const statusCtx = {
    lastStatusPillSyncSig: 'prev-sig',
    normalizeSessionStatusId: (s) =>
      String(s || '')
        .trim()
        .toLowerCase(),
    readExplicitSessionStatusEntryForId: (id) => statusMap.get(id) || null,
    clearSessionStatusForId: (id) => {
      statusMap.delete(id);
    },
    writeSessionStatusForId: (id, st, opts) => {
      statusMap.set(id, { status: st, ...opts });
    },
    markSessionStatusManualClear: (id) => manualCleared.push(id),
    resolveActiveConversationIdForStatusPill: () => 'sess-a',
    sameRouteId: (a, b) => a === b,
    syncSessionStatusPill: () => {
      pillSyncCount += 1;
    },
    t: (k) => k,
    showFeedbackToast: (msg, opts) => statusToasts.push({ msg, opts })
  };
  vm.runInNewContext(`this.handlers = { ${clearStatusSnippet} };`, statusCtx);

  // 5a. Clear existing status -> clears status, refreshes pill, emits 8s Undo toast -> Undo restores exact entry
  statusCtx.handlers.onClearSessionStatus('sess-a');
  assert.equal(statusMap.has('sess-a'), false);
  assert.equal(manualCleared[0], 'sess-a');
  assert.equal(pillSyncCount, 1);
  assert.equal(statusToasts.length, 1);
  assert.equal(statusToasts[0].msg, 'safeDeleteModal.statusClearedUndoToast');
  assert.equal(statusToasts[0].opts.tone, 'info');
  assert.equal(statusToasts[0].opts.durationMs, 8000);
  assert.equal(statusToasts[0].opts.actionLabel, 'safeDeleteModal.undoAction');
  assert.equal(typeof statusToasts[0].opts.onAction, 'function');

  // Clicking Undo restores exact status, source & reason and re-syncs pill
  statusToasts[0].opts.onAction();
  assert.deepEqual(JSON.parse(JSON.stringify(statusMap.get('sess-a'))), {
    status: 'completed',
    source: 'manual',
    reason: 'user_done'
  });
  assert.equal(pillSyncCount, 2);

  // 5b. Clearing a session with NO prior status does NOT emit a misleading Undo toast
  statusCtx.handlers.onClearSessionStatus('sess-no-status');
  assert.equal(
    statusToasts.length,
    1,
    'Clearing a session without an existing status must not emit Undo toast'
  );
});

test('Review hardening (Defect 4): paginator preserves truncated=true on maxPages cap, stale cache does not block deferred hydration, and host-settings.js + main.js forward onPreviewComposerDraftsClear without window.contextMeterAPI', async () => {
  const insightsMod = require('../src/renderer/insights-and-views');

  // 1. When maxPages is reached before hasMore finishes, merge & applyHydrated MUST preserve truncated=true
  const cappedPaginator = insightsMod.createDeferredLedgerDetailsPaginator({
    pageSize: 10,
    maxPages: 2,
    fetchPage: async ({ page, pageSize }) => ({
      ok: true,
      kind: 'usageBilling',
      page,
      pageSize,
      total: 35,
      hasMore: page * pageSize < 35,
      usageBillingPage: {
        labels: ['acct_cap', `cas-${page}`, 'gemini-2.5-pro', '', 'shared_gemini_main', 'chat'],
        calls: Array.from({ length: pageSize }, (_, i) => [
          Date.UTC(2026, 11, 20, 0, page, i),
          0,
          1,
          2,
          3,
          4,
          1,
          0,
          10,
          5,
          0.001,
          0,
          2,
          0,
          40,
          5
        ]),
        titles: { [`cas-${page}`]: `Page ${page}` }
      }
    })
  });
  const cappedRes = await cappedPaginator.loadAllPages('usageBilling');
  assert.equal(cappedRes.ok, true);
  assert.equal(cappedRes.complete, false, 'Capped pagination MUST report complete=false');
  assert.equal(cappedRes.data.calls.length, 20);
  assert.equal(
    cappedRes.data.truncated,
    true,
    'Capped compact usageBilling MUST preserve truncated=true'
  );
  assert.equal(cappedRes.data.totalCalls, 35);

  const payloadWithMeta = {
    usageBilling: { labels: [], calls: [], titles: {}, truncated: true, totalCalls: 35 },
    _snapshotDetailsMeta: {
      deferred: true,
      usageBillingTruncated: true,
      usageBillingCount: 35,
      speedRecordsTruncated: false,
      recentModelUsageTruncated: false
    }
  };
  cappedPaginator.applyHydratedToPayload(payloadWithMeta, 'usageBilling', cappedRes);
  assert.equal(
    payloadWithMeta._snapshotDetailsMeta.usageBillingTruncated,
    true,
    'Incomplete hydration MUST NOT clear usageBillingTruncated'
  );
  assert.equal(payloadWithMeta._snapshotDetailsMeta.deferred, true);

  // 1b. Stale non-deferred primary cache MUST NOT block hydration when fallbackPayload (fresh ledger) IS deferred
  const { doc, win } = createSimpleDom();
  let staleFallbackFetchCalls = 0;
  const staleHydratedEvents = [];
  const staleCtrl = insightsMod.createSidebarInsightsHostController({
    document: doc,
    window: win,
    tokenData: { revision: 'rev-stale', usageBilling: { labels: [], calls: [], titles: {} } },
    queryLedgerDetailsPage: async ({ kind, page }) => {
      staleFallbackFetchCalls += 1;
      return {
        ok: true,
        kind,
        page,
        pageSize: 20,
        total: 2,
        hasMore: false,
        usageBillingPage: {
          labels: ['acct_live', 'cas-live', 'gemini-2.5-pro', '', 'shared_gemini_main', 'chat'],
          calls: [
            [Date.UTC(2026, 11, 21, 10, 0), 0, 1, 2, 3, 4, 1, 0, 100, 50, 0.01, 0, 2, 0, 45, 5],
            [Date.UTC(2026, 11, 21, 10, 1), 0, 1, 2, 3, 4, 1, 0, 120, 60, 0.012, 0, 2, 0, 46, 5]
          ],
          titles: { 'cas-live': 'Live Session' }
        }
      };
    },
    onHydratedLedgerDetails: (ev) => staleHydratedEvents.push(ev)
  });
  const deferredFallbackLedger = {
    billingRevision: 'rev-live-2',
    usageBilling: { labels: [], calls: [], titles: {}, truncated: true, totalCalls: 2 },
    _snapshotDetailsMeta: {
      deferred: true,
      usageBillingTruncated: true,
      usageBillingCount: 2,
      speedRecordsTruncated: false,
      recentModelUsageTruncated: false
    }
  };
  const fallbackRes = await staleCtrl.hydrateDeferredDetails('usageBilling', {
    payload: { revision: 'rev-stale', usageBilling: { labels: [], calls: [], titles: {} } },
    fallbackPayload: deferredFallbackLedger
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(
    fallbackRes.skipped,
    undefined,
    'Stale non-deferred payload must not suppress deferred fallbackPayload hydration'
  );
  assert.equal(staleFallbackFetchCalls, 1);
  assert.equal(staleHydratedEvents.length, 1);
  assert.equal(deferredFallbackLedger.usageBilling.calls.length, 2);
  assert.equal(deferredFallbackLedger._snapshotDetailsMeta.usageBillingTruncated, false);
  staleCtrl.dispose?.();

  // 2. Verify host-settings.js & main.js wire onPreviewComposerDraftsClear end-to-end (for CDP live-host mode where window.contextMeterAPI is absent)
  const hostSettingsSrc = fs.readFileSync(
    path.join(__dirname, '..', 'src', 'renderer', 'host-settings.js'),
    'utf8'
  );
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'main.js'), 'utf8');
  assert.match(
    hostSettingsSrc,
    /onPreviewComposerDraftsClear\s*=\s*null/,
    'host-settings.js must accept onPreviewComposerDraftsClear dep'
  );
  assert.match(
    hostSettingsSrc,
    /onPreviewComposerDraftsClear\s*\}/,
    'host-settings.js must forward onPreviewComposerDraftsClear to initContextSettingsUI'
  );
  assert.match(
    mainSrc,
    /onPreviewComposerDraftsClear:\s*\(\)\s*=>\s*invokePluginBackendRoute\('\/session-storage-preview-impact',\s*\{\s*category:\s*'composerDrafts',\s*mode:\s*'all'\s*\}\)/,
    'main.js must wire onPreviewComposerDraftsClear via invokePluginBackendRoute so live-host mode uses live preview + Vault reclaim'
  );
});
