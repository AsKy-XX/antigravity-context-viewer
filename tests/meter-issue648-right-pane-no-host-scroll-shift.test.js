'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const DOM_UTILS = require('../src/renderer/dom.js');
const { buildRenderer } = require('../scripts/build-renderer.js');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.readyPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (err) => reject(err), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || ''));
        if (msg.method === 'Runtime.exceptionThrown') {
          const det = msg.params?.exceptionDetails || {};
          this.exceptions.push(det.exception?.description || det.text || JSON.stringify(det));
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {}
    });
  }
  async connect() {
    await this.readyPromise;
  }
  async send(method, params = {}) {
    const id = ++this.seq;
    const p = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw new Error(
        `Page eval error: ${res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res?.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function launchHeadlessChrome(url, userDataDir, viewport = { width: 1280, height: 800 }) {
  const exe = findBrowserExecutable();
  assert.ok(exe, 'Local Chrome or Edge executable is required for browser layout verification');
  const port = 22500 + Math.floor(Math.random() * 6500);
  const env = { ...process.env, TEMP: userDataDir, TMP: userDataDir, TMPDIR: userDataDir };
  const proc = spawn(
    exe,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      `--window-size=${viewport.width},${viewport.height}`,
      url
    ],
    { stdio: 'ignore', windowsHide: true, env }
  );

  const deadline = Date.now() + 15000;
  let wsUrl = null;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      const pages = await resp.json();
      const target = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (target) {
        wsUrl = target.webSocketDebuggerUrl;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(wsUrl, 'Unable to attach to headless browser CDP endpoint');

  const cdp = new CdpClient(wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: false
  });
  await new Promise((r) => setTimeout(r, 120));

  const closed = new Promise((resolve) => proc.once('close', resolve));

  return {
    cdp,
    async close() {
      try {
        await Promise.race([
          closed,
          cdp.send('Browser.close').catch(() => {}),
          new Promise((r) => setTimeout(r, 600))
        ]);
      } catch {}
      cdp.close();
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill();
        } catch {}
        if (process.platform === 'win32') {
          try {
            spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true
            });
          } catch {}
        }
      }
      await Promise.race([closed, new Promise((r) => setTimeout(r, 1200))]);
      proc.unref();
    }
  };
}

function createSyntheticElement(tagName, opts = {}) {
  const attrs = new Map(Object.entries(opts.attrs || {}));
  const classes = new Set(
    String(opts.className || '')
      .split(/\s+/)
      .filter(Boolean)
  );
  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    id: opts.id || '',
    ownerDocument: opts.doc || null,
    parentElement: null,
    children: [],
    style: { ...(opts.style || {}) },
    scrollTop: Number(opts.scrollTop || 0),
    scrollLeft: Number(opts.scrollLeft || 0),
    scrollHeight: Number(opts.scrollHeight || 0),
    clientHeight: Number(opts.clientHeight || 0),
    clientTop: Number(opts.clientTop || 0),
    _rect: opts.rect || { top: 0, bottom: 0, height: 0, left: 0, width: 0 },
    _scrollToCalls: [],
    _scrollIntoViewCalls: 0,
    classList: {
      contains(c) {
        return classes.has(c);
      }
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    appendChild(child) {
      child.parentElement = el;
      if (!child.ownerDocument && el.ownerDocument) child.ownerDocument = el.ownerDocument;
      el.children.push(child);
      return child;
    },
    getBoundingClientRect() {
      return typeof el._rect === 'function' ? el._rect() : el._rect;
    },
    scrollTo(arg) {
      const top = typeof arg === 'object' ? Number(arg.top) : Number(arg);
      el._scrollToCalls.push(arg);
      if (Number.isFinite(top)) el.scrollTop = top;
    },
    scrollIntoView() {
      el._scrollIntoViewCalls += 1;
    }
  };
  return el;
}

test('Issue #648-0: lexical zero-comment gate and removal of right-pane scrollIntoView calls', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const lexicalTargets = [
    'src/renderer/dom.js',
    'src/renderer/right-pane-session.js',
    'src/renderer/compact-right-pane.js',
    'src/renderer/dashboard-grid.js',
    'tests/meter-issue648-right-pane-no-host-scroll-shift.test.js'
  ];
  for (const rel of lexicalTargets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code);
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b/.test(code),
      false,
      `Legacy hasOwnProperty call in ${rel}`
    );
  }

  for (const rel of [
    'src/renderer/main.js',
    'src/renderer/right-pane-session.js',
    'src/renderer/compact-right-pane.js',
    'src/renderer/dashboard-grid.js'
  ]) {
    const code = readRepoFile(rel);
    assert.equal(code.includes('scrollIntoView'), false, `${rel} must not call scrollIntoView`);
  }

  assert.equal(typeof DOM_UTILS.scrollTargetWithinLocalPaneScroller, 'function');
  assert.equal(typeof DOM_UTILS.resetHostWorkbenchOverflowHiddenScroll, 'function');

  const mainSrc = readRepoFile('src/renderer/main.js');
  assert.ok(mainSrc.includes('scrollTargetWithinLocalPaneScroller('));
  assert.ok(mainSrc.includes('resetHostWorkbenchOverflowHiddenScroll('));
});

test('Issue #648-1: unit tests for local pane scroller boundary confinement and host overflow:hidden self-heal', () => {
  const doc = { documentElement: null, body: null, querySelectorAll: () => [] };
  const htmlEl = createSyntheticElement('html', {
    doc,
    style: { overflowY: 'hidden', overflowX: 'hidden' },
    scrollTop: 28,
    scrollLeft: 12
  });
  const bodyEl = createSyntheticElement('body', {
    doc,
    style: { overflowY: 'hidden', overflowX: 'hidden' },
    scrollTop: 15
  });
  doc.documentElement = htmlEl;
  doc.body = bodyEl;
  htmlEl.appendChild(bodyEl);

  const workbench = createSyntheticElement('div', {
    doc,
    id: 'workbench',
    className: 'monaco-workbench',
    style: { overflowY: 'hidden', overflowX: 'hidden' },
    scrollTop: 30,
    scrollHeight: 835,
    clientHeight: 800,
    rect: { top: 0, bottom: 800, height: 800, left: 0, width: 1280 }
  });
  const outerAutoTrap = createSyntheticElement('div', {
    doc,
    id: 'outer-auto-trap',
    style: { overflowY: 'auto' },
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 800,
    rect: { top: 32, bottom: 800, height: 768, left: 0, width: 1280 }
  });
  const sidePanel = createSyntheticElement('div', {
    doc,
    id: 'right-side-panel',
    attrs: { 'data-side-panel-open': 'true' },
    style: { overflowY: 'hidden' },
    scrollTop: 24,
    scrollHeight: 803,
    clientHeight: 768,
    rect: { top: 32, bottom: 800, height: 768, left: 920, width: 360 }
  });
  const paneScroller = createSyntheticElement('div', {
    doc,
    id: 'right-pane-scroller',
    attrs: { 'data-ag-compact-overview': 'true' },
    style: { overflowY: 'auto' },
    scrollTop: 0,
    scrollHeight: 1200,
    clientHeight: 600,
    rect: { top: 64, bottom: 664, height: 600, left: 920, width: 360 }
  });
  const compactRoot = createSyntheticElement('div', {
    doc,
    id: 'ag-compact-right-pane-root',
    attrs: { 'data-ag-compact-right-pane': 'true' }
  });
  const topCard = createSyntheticElement('div', {
    doc,
    attrs: { 'data-testid': 'ag-compact-part-top' },
    rect: () => ({
      top: 72 - paneScroller.scrollTop,
      bottom: 240 - paneScroller.scrollTop,
      height: 168,
      left: 928,
      width: 344
    })
  });
  const quotaHdr = createSyntheticElement('div', {
    doc,
    attrs: { 'data-testid': 'ag-compact-quota-hdr' },
    rect: () => ({
      top: 860 - paneScroller.scrollTop,
      bottom: 920 - paneScroller.scrollTop,
      height: 60,
      left: 928,
      width: 344
    })
  });
  const virtualGrid = createSyntheticElement('div', {
    doc,
    attrs: { role: 'grid' },
    style: { overflowY: 'hidden' },
    scrollTop: 140
  });

  bodyEl.appendChild(workbench);
  workbench.appendChild(outerAutoTrap);
  outerAutoTrap.appendChild(sidePanel);
  sidePanel.appendChild(paneScroller);
  paneScroller.appendChild(compactRoot);
  compactRoot.appendChild(topCard);
  compactRoot.appendChild(quotaHdr);
  workbench.appendChild(virtualGrid);

  doc.querySelectorAll = () => [sidePanel, compactRoot, workbench];

  const rVisible = DOM_UTILS.scrollTargetWithinLocalPaneScroller(topCard, {
    behavior: 'instant',
    block: 'nearest'
  });
  assert.equal(rVisible.scrolled, false);
  assert.equal(rVisible.reason, 'already_visible');
  assert.equal(paneScroller.scrollTop, 0);
  assert.equal(topCard._scrollIntoViewCalls, 0);

  const rQuota = DOM_UTILS.scrollTargetWithinLocalPaneScroller(quotaHdr, {
    behavior: 'smooth',
    block: 'nearest'
  });
  assert.equal(rQuota.scrolled, true);
  assert.equal(rQuota.scroller, paneScroller);
  assert.equal(paneScroller.scrollTop, 256);
  assert.equal(outerAutoTrap.scrollTop, 0);
  assert.equal(workbench.scrollTop, 30);
  assert.equal(quotaHdr._scrollIntoViewCalls, 0);

  const rTop = DOM_UTILS.scrollTargetWithinLocalPaneScroller(topCard, {
    behavior: 'instant',
    block: 'start'
  });
  assert.equal(rTop.scrolled, true);
  assert.equal(paneScroller.scrollTop, 8);
  assert.equal(topCard._scrollIntoViewCalls, 0);

  paneScroller.style.overflowY = 'visible';
  const rNoScroller = DOM_UTILS.scrollTargetWithinLocalPaneScroller(quotaHdr, {
    behavior: 'instant',
    block: 'center'
  });
  assert.equal(rNoScroller.scrolled, false);
  assert.equal(rNoScroller.reason, 'no_local_scroller');
  assert.equal(outerAutoTrap.scrollTop, 0);
  assert.equal(quotaHdr._scrollIntoViewCalls, 0);

  paneScroller.style.overflowY = 'auto';
  paneScroller.scrollTop = 180;
  const healRes = DOM_UTILS.resetHostWorkbenchOverflowHiddenScroll(doc, compactRoot);
  assert.ok(healRes.resetCount >= 4);
  assert.equal(htmlEl.scrollTop, 0);
  assert.equal(htmlEl.scrollLeft, 0);
  assert.equal(bodyEl.scrollTop, 0);
  assert.equal(workbench.scrollTop, 0);
  assert.equal(sidePanel.scrollTop, 0);
  assert.equal(paneScroller.scrollTop, 180);
  assert.equal(virtualGrid.scrollTop, 140);
});

test(
  'Issue #648-2: headless Chromium verifies native scrollIntoView shifts overflow:hidden workbench while local scroller and self-heal keep topbar and left sidebar pinned at top=0',
  { timeout: 60000 },
  async (t) => {
    const exe = findBrowserExecutable();
    if (!exe) {
      t.skip('No local Chromium executable available');
      return;
    }

    const domJsCode = readRepoFile('src/renderer/dom.js');
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: #14161a; color: #e5e7eb; font-family: system-ui, sans-serif; }
  #host-workbench {
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    display: block;
    position: relative;
  }
  #host-topbar {
    height: 32px;
    width: 100%;
    background: #1f2430;
    border-bottom: 1px solid #303746;
    display: flex;
    align-items: center;
    padding: 0 12px;
    font-size: 12px;
  }
  #workbench-body {
    width: 100%;
    height: calc(100vh - 32px);
    display: flex;
  }
  #left-sidebar {
    width: 240px;
    flex: 0 0 240px;
    height: 100%;
    background: #181c24;
    border-right: 1px solid #2b3240;
  }
  #left-sidebar-header {
    height: 36px;
    padding: 8px 12px;
  }
  [data-testid="aux-pane-split"] {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    height: 100%;
  }
  #chat-slot {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    overflow: hidden;
  }
  [data-testid="conversation-view"] {
    height: 100%;
    overflow-y: auto;
    padding: 12px;
  }
  #right-slot {
    width: 360px;
    flex: 0 0 360px;
    height: calc(100% + 35px);
    background: #1a1f28;
    border-left: 1px solid #2b3240;
  }
  #right-side-panel {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  #right-pane-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 10px;
  }
  .spacer-block { height: 760px; margin: 12px 0; background: #232a36; border-radius: 8px; }
  .card-block { height: 140px; margin: 8px 0; padding: 12px; background: #283040; border-radius: 8px; }
</style>
<script src="/dom.js"></script>
</head>
<body>
  <div id="host-workbench" class="monaco-workbench">
    <header id="host-topbar">Antigravity Topbar (32px)</header>
    <div id="workbench-body">
      <aside id="left-sidebar">
        <div id="left-sidebar-header">Left Sidebar Top</div>
      </aside>
      <div data-testid="aux-pane-split">
        <div id="chat-slot">
          <div data-testid="conversation-view" id="conv-view">
            <div style="height: 1200px;">Chat transcript</div>
          </div>
        </div>
        <div id="right-slot">
          <div id="right-side-panel" data-side-panel-open="true">
            <div data-testid="overview-panel" id="ov-panel" style="display:flex;flex-direction:column;height:100%;">
              <div id="right-pane-scroll" class="overflow-y-auto" data-ag-compact-overview="true">
                <div id="ag-compact-right-pane-root" data-ag-compact-right-pane="true">
                  <div data-testid="ag-compact-part-top" class="card-block">Context Card</div>
                  <div class="spacer-block">Middle Overview Content</div>
                  <div data-testid="ag-compact-part-bottom" class="card-block">
                    <div data-testid="ag-compact-quota-hdr">Quota Header</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      if (req.url === '/dom.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(domJsCode);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue648-dom-'));
    let browser = null;
    try {
      const port = server.address().port;
      browser = await launchHeadlessChrome(`http://127.0.0.1:${port}/`, userDataDir, {
        width: 1280,
        height: 800
      });

      const res = await browser.cdp.evaluate(`(() => {
        const wb = document.getElementById('host-workbench');
        const topbar = document.getElementById('host-topbar');
        const sidebarHdr = document.getElementById('left-sidebar-header');
        const scroller = document.getElementById('right-pane-scroll');
        const cpRoot = document.getElementById('ag-compact-right-pane-root');
        const topCard = cpRoot.querySelector('[data-testid="ag-compact-part-top"]');
        const quotaHdr = cpRoot.querySelector('[data-testid="ag-compact-quota-hdr"]');

        const initial = {
          wbOverflowDelta: wb.scrollHeight - wb.clientHeight,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          sidebarHdrTop: sidebarHdr.getBoundingClientRect().top
        };

        scroller.scrollTop = 120;
        topCard.scrollIntoView({ behavior: 'instant', block: 'start' });
        const afterBeforeFixScrollIntoView = {
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          sidebarHdrTop: sidebarHdr.getBoundingClientRect().top,
          scrollerScrollTop: scroller.scrollTop
        };

        scroller.scrollTop = 140;
        const healAfterBug = window.__AGDomUtils.resetHostWorkbenchOverflowHiddenScroll(document, cpRoot);
        const afterSelfHealFromBug = {
          resetCount: healAfterBug.resetCount,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          sidebarHdrTop: sidebarHdr.getBoundingClientRect().top,
          scrollerScrollTop: scroller.scrollTop
        };

        scroller.scrollTop = 0;
        const alreadyVisibleRes = window.__AGDomUtils.scrollTargetWithinLocalPaneScroller(topCard, {
          behavior: 'instant',
          block: 'nearest'
        });
        const localQuotaRes = window.__AGDomUtils.scrollTargetWithinLocalPaneScroller(quotaHdr, {
          behavior: 'instant',
          block: 'nearest'
        });
        const afterLocalQuota = {
          alreadyVisibleReason: alreadyVisibleRes.reason,
          alreadyVisibleScrolled: alreadyVisibleRes.scrolled,
          scrolled: localQuotaRes.scrolled,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          sidebarHdrTop: sidebarHdr.getBoundingClientRect().top,
          scrollerScrollTop: scroller.scrollTop
        };

        const localTopRes = window.__AGDomUtils.scrollTargetWithinLocalPaneScroller(topCard, {
          behavior: 'instant',
          block: 'start'
        });
        const afterLocalTop = {
          scrolled: localTopRes.scrolled,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          scrollerScrollTop: scroller.scrollTop
        };

        wb.scrollTop = 30;
        const preShiftedTopbarTop = topbar.getBoundingClientRect().top;
        const healPreShift = window.__AGDomUtils.resetHostWorkbenchOverflowHiddenScroll(document, cpRoot);
        const afterPreShiftHeal = {
          preShiftedTopbarTop,
          resetCount: healPreShift.resetCount,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top
        };

        scroller.style.overflowY = 'visible';
        const noLocalRes = window.__AGDomUtils.scrollTargetWithinLocalPaneScroller(quotaHdr, {
          behavior: 'instant',
          block: 'end'
        });
        const afterNoLocalScroller = {
          scrolled: noLocalRes.scrolled,
          reason: noLocalRes.reason,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top
        };

        return {
          initial,
          afterBeforeFixScrollIntoView,
          afterSelfHealFromBug,
          afterLocalQuota,
          afterLocalTop,
          afterPreShiftHeal,
          afterNoLocalScroller
        };
      })()`);

      assert.equal(
        browser.cdp.exceptions.length,
        0,
        `Page exceptions: ${browser.cdp.exceptions.join('; ')}`
      );
      assert.equal(res.initial.wbOverflowDelta, 35);
      assert.equal(res.initial.wbScrollTop, 0);
      assert.equal(res.initial.topbarTop, 0);
      assert.equal(res.initial.sidebarHdrTop, 32);

      assert.ok(
        res.afterBeforeFixScrollIntoView.wbScrollTop > 0,
        `Before-fix scrollIntoView must reproduce workbench shift, got ${res.afterBeforeFixScrollIntoView.wbScrollTop}`
      );
      assert.ok(
        res.afterBeforeFixScrollIntoView.topbarTop < 0,
        `Before-fix scrollIntoView must clip topbar upward, got ${res.afterBeforeFixScrollIntoView.topbarTop}`
      );

      assert.ok(res.afterSelfHealFromBug.resetCount >= 1);
      assert.equal(res.afterSelfHealFromBug.wbScrollTop, 0);
      assert.equal(res.afterSelfHealFromBug.docScrollTop, 0);
      assert.equal(res.afterSelfHealFromBug.topbarTop, 0);
      assert.equal(res.afterSelfHealFromBug.sidebarHdrTop, 32);
      assert.ok(res.afterSelfHealFromBug.scrollerScrollTop > 0);

      assert.equal(res.afterLocalQuota.alreadyVisibleScrolled, false);
      assert.equal(res.afterLocalQuota.alreadyVisibleReason, 'already_visible');
      assert.equal(res.afterLocalQuota.scrolled, true);
      assert.ok(res.afterLocalQuota.scrollerScrollTop > 0);
      assert.equal(res.afterLocalQuota.wbScrollTop, 0);
      assert.equal(res.afterLocalQuota.docScrollTop, 0);
      assert.equal(res.afterLocalQuota.topbarTop, 0);
      assert.equal(res.afterLocalQuota.sidebarHdrTop, 32);

      assert.equal(res.afterLocalTop.scrolled, true);
      assert.ok(res.afterLocalTop.scrollerScrollTop < res.afterLocalQuota.scrollerScrollTop);
      assert.equal(res.afterLocalTop.wbScrollTop, 0);
      assert.equal(res.afterLocalTop.docScrollTop, 0);
      assert.equal(res.afterLocalTop.topbarTop, 0);

      assert.equal(res.afterPreShiftHeal.preShiftedTopbarTop, -30);
      assert.ok(res.afterPreShiftHeal.resetCount >= 1);
      assert.equal(res.afterPreShiftHeal.wbScrollTop, 0);
      assert.equal(res.afterPreShiftHeal.docScrollTop, 0);
      assert.equal(res.afterPreShiftHeal.topbarTop, 0);

      assert.equal(res.afterNoLocalScroller.scrolled, false);
      assert.equal(res.afterNoLocalScroller.reason, 'no_local_scroller');
      assert.equal(res.afterNoLocalScroller.wbScrollTop, 0);
      assert.equal(res.afterNoLocalScroller.docScrollTop, 0);
      assert.equal(res.afterNoLocalScroller.topbarTop, 0);
    } finally {
      if (browser) await browser.close();
      await new Promise((r) => server.close(r));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
      } catch {}
    }
  }
);

test(
  'Issue #648-3: headless Chromium E2E with bundled meter-renderer verifies openModeAwareContextInRightPane, compact topbar clicks, and switchToFullModeAndReveal never shift workbench and self-heal pre-shifted scrollTop=30',
  { timeout: 90000 },
  async (t) => {
    const exe = findBrowserExecutable();
    if (!exe) {
      t.skip('No local Chromium executable available');
      return;
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue648-e2e-'));
    const rendererOutPath = path.join(tempDir, 'meter-renderer.test-build.js');
    buildRenderer({ rootDir: ROOT_DIR, targetFile: rendererOutPath });
    const rendererCode = fs.readFileSync(rendererOutPath, 'utf8');
    const coreCode = readRepoFile('lib/meter-core.js');
    const cid = 'issue648-session-0001-4000-8000-000000000648';

    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100vw; height: 100vh; overflow: hidden; background: #14161a; color: #e5e7eb; font-family: system-ui, sans-serif; }
  #host-workbench {
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    display: block;
    position: relative;
  }
  #host-topbar {
    height: 32px;
    width: 100%;
    background: #1f2430;
    border-bottom: 1px solid #303746;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    font-size: 12px;
  }
  #workbench-body {
    width: 100%;
    height: calc(100vh - 32px);
    display: flex;
  }
  #left-sidebar {
    width: 240px;
    flex: 0 0 240px;
    height: 100%;
    background: #181c24;
    border-right: 1px solid #2b3240;
  }
  [data-testid="aux-pane-split"] {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    height: 100%;
  }
  #chat-slot {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  [data-testid="conversation-view"] {
    flex: 1 1 auto;
    overflow-y: auto;
    padding: 16px;
  }
  #right-slot {
    width: 0px;
    flex: 0 0 auto;
    height: calc(100% + 35px);
    overflow: hidden;
    background: #1a1f28;
    border-left: 1px solid #2b3240;
  }
  #right-side-panel {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
  }
  [data-testid="overview-panel"] {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 0;
  }
  #ov-scroll-container {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
  .native-ov-filler {
    height: 620px;
    margin: 12px;
    border-radius: 8px;
    background: #232a36;
  }
</style>
<script>
  window.__ISSUE648_NATIVE_SIV_CALLS = 0;
  const __origSiv = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (...args) {
    window.__ISSUE648_NATIVE_SIV_CALLS += 1;
    return __origSiv.apply(this, args);
  };
  window.electronNative = { customWindowControls: true, getZoomLevel: () => 1 };
  window.history.replaceState({}, '', '/c/${cid}');
  localStorage.setItem('ag_display_mode', 'compact');
  localStorage.setItem('ag_dock_position', 'aux');
  localStorage.setItem('ag_aux_coexist_mode', 'native-tab');
  window.contextMeterAPI = {
    getRuntimeInfo: async () => ({ ok: true, backendVersion: '1.2.22', backendSource: 'electron-ipc' }),
    getSettings: async () => ({
      ok: true,
      displayMode: 'compact',
      dockPosition: 'aux',
      panelDockMode: 'aux',
      auxCoexistMode: 'native-tab',
      compactModeToggleGuideSeen: true,
      dualModeShowcaseV1017Seen: true,
      uiPreferences: {
        panelLanguage: 'zh-CN',
        themeMode: 'dark',
        displayMode: 'compact',
        dockPosition: 'aux',
        panelDockMode: 'aux',
        auxCoexistMode: 'native-tab',
        compactModeToggleGuideSeen: true,
        dualModeShowcaseV1017Seen: true
      }
    }),
    saveSettings: async () => ({ ok: true }),
    scan: async () => ({
      ok: true,
      data: {
        found: true,
        cascadeId: '${cid}',
        title: 'Issue 648 Session',
        model: 'gemini-3-pro',
        contextUsed: 48000,
        contextLimit: 200000,
        inputTokens: 48000,
        outputTokens: 3200,
        cacheReadTokens: 24000,
        turns: 3,
        steps: 6
      }
    }),
    getSessionTimeline: async () => ({
      ok: true,
      data: { cascadeId: '${cid}', revision: 1, turns: [], contextFromDb: { groups: [] } }
    }),
    getQuota: async () => ({
      ok: true,
      data: {
        email: 'tester@example.com',
        tier: 'pro',
        windows: [
          {
            windowKey: '5h',
            remainingFraction: 0.82,
            resetTime: new Date(Date.now() + 3600000).toISOString()
          }
        ]
      }
    }),
    getUnlockStatus: async () => ({ ok: true, supported: false }),
    getPricingConfig: async () => ({ ok: true, pricing: {} }),
    getUsageAnalytics: async () => ({ ok: true, totals: {}, daily: [] }),
    onUpdate: () => () => {}
  };
</script>
</head>
<body>
  <div id="host-workbench" class="monaco-workbench">
    <header id="host-topbar">
      <span>Antigravity Topbar (32px)</span>
      <div data-testid="pane-titlebar-toolbar">
        <button type="button" data-testid="toggle-overview-panel" id="btn-ov-toggle" aria-pressed="false">Overview</button>
        <button type="button" data-testid="toggle-aux-sidebar" id="btn-aux-toggle" aria-expanded="false">Aux</button>
      </div>
    </header>
    <div id="workbench-body">
      <aside id="left-sidebar" data-testid="left-sidebar">
        <div id="left-sidebar-header" style="height: 36px; padding: 8px 12px;">Left Sidebar Top</div>
      </aside>
      <div data-testid="aux-pane-split" id="aux-pane-split">
        <div id="chat-slot">
          <div data-testid="conversation-view" id="conv-view" data-cascade-id="${cid}">
            <div style="height: 1200px;">Chat content</div>
          </div>
        </div>
        <div id="right-slot">
          <div id="right-side-panel" data-side-panel-open="false">
            <div data-testid="overview-panel" id="ov-panel" hidden>
              <div id="ov-scroll-container" class="overflow-y-auto" data-ag-overview-scroll-container="true">
                <div class="native-ov-filler" data-testid="overview-panel-row-files">Native Overview Tail</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    (function wireHostToggle() {
      const rightSlot = document.getElementById('right-slot');
      const sidePanel = document.getElementById('right-side-panel');
      const ovPanel = document.getElementById('ov-panel');
      const ovBtn = document.getElementById('btn-ov-toggle');
      const auxBtn = document.getElementById('btn-aux-toggle');
      const setOpen = (open) => {
        rightSlot.style.width = open ? '360px' : '0px';
        sidePanel.setAttribute('data-side-panel-open', open ? 'true' : 'false');
        ovPanel.hidden = !open;
        ovBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
        auxBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      ovBtn.addEventListener('click', () => {
        const isOpen = sidePanel.getAttribute('data-side-panel-open') === 'true' && !ovPanel.hidden;
        setOpen(!isOpen);
      });
      auxBtn.addEventListener('click', () => {
        const isOpen = sidePanel.getAttribute('data-side-panel-open') === 'true';
        setOpen(!isOpen);
      });
    })();
  </script>
  <script src="/meter-core.js"></script>
  <script src="/meter-renderer.js"></script>
</body>
</html>`;

    const server = http.createServer((req, res) => {
      if (req.url === '/meter-core.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(coreCode);
        return;
      }
      if (req.url === '/meter-renderer.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(rendererCode);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    const userDataDir = path.join(tempDir, 'profile');
    fs.mkdirSync(userDataDir, { recursive: true });
    let browser = null;
    try {
      const port = server.address().port;
      browser = await launchHeadlessChrome(`http://127.0.0.1:${port}/`, userDataDir, {
        width: 1280,
        height: 800
      });

      const waitReadyDeadline = Date.now() + 12000;
      let hooksReady = false;
      while (Date.now() < waitReadyDeadline) {
        hooksReady = await browser.cdp.evaluate(
          'Boolean(window.__AGContextMeter && typeof window.__AGContextMeter.openModeAwareContextInRightPaneForTest === "function")'
        );
        if (hooksReady) break;
        await new Promise((r) => setTimeout(r, 80));
      }
      assert.equal(hooksReady, true, 'Renderer test hooks must initialize');

      const result = await browser.cdp.evaluate(`(async () => {
        const api = window.__AGContextMeter;
        const wb = document.getElementById('host-workbench');
        const topbar = document.getElementById('host-topbar');
        const leftSidebar = document.getElementById('left-sidebar');
        const ovScroll = document.getElementById('ov-scroll-container');

        const waitFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        wb.scrollTop = 30;
        const preOpenTopbarTop = topbar.getBoundingClientRect().top;
        window.__ISSUE648_NATIVE_SIV_CALLS = 0;

        const openRes = await api.openModeAwareContextInRightPaneForTest('${cid}');
        await waitFrames();

        const cpRoot = document.getElementById('ag-compact-right-pane-root');
        const afterOpen = {
          preOpenTopbarTop,
          openOk: Boolean(openRes?.ok),
          mounted: Boolean(cpRoot && cpRoot.isConnected),
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          leftSidebarTop: leftSidebar.getBoundingClientRect().top,
          nativeSivCalls: window.__ISSUE648_NATIVE_SIV_CALLS,
          ovScrollOverflow: ovScroll.scrollHeight > ovScroll.clientHeight + 1
        };

        const qHdr = cpRoot?.querySelector?.('[data-testid="ag-compact-quota-hdr"], [data-testid="ag-compact-part-bottom"]');
        if (cpRoot && qHdr) {
          const pad = document.createElement('div');
          pad.style.height = '650px';
          qHdr.parentElement.insertBefore(pad, qHdr);
        }
        ovScroll.scrollTop = 0;
        wb.scrollTop = 30;
        const quotaClickRes = api.triggerCompactTopbarClickForTest('quota');
        await waitFrames();
        const afterQuotaClick = {
          ok: Boolean(quotaClickRes?.ok),
          ovScrollTop: ovScroll.scrollTop,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          nativeSivCalls: window.__ISSUE648_NATIVE_SIV_CALLS
        };

        wb.scrollTop = 30;
        const ctxClickRes = api.triggerCompactTopbarClickForTest('context');
        await waitFrames();
        const afterCtxClick = {
          ok: Boolean(ctxClickRes?.ok),
          ovScrollTop: ovScroll.scrollTop,
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          nativeSivCalls: window.__ISSUE648_NATIVE_SIV_CALLS
        };

        wb.scrollTop = 30;
        api.switchToFullModeAndRevealForTest();
        await waitFrames();
        await new Promise((r) => setTimeout(r, 80));
        await waitFrames();
        const afterFullSwitch = {
          wbScrollTop: wb.scrollTop,
          docScrollTop: document.documentElement.scrollTop,
          topbarTop: topbar.getBoundingClientRect().top,
          leftSidebarTop: leftSidebar.getBoundingClientRect().top,
          nativeSivCalls: window.__ISSUE648_NATIVE_SIV_CALLS
        };

        return { afterOpen, afterQuotaClick, afterCtxClick, afterFullSwitch };
      })()`);

      assert.equal(
        browser.cdp.exceptions.length,
        0,
        `Page runtime exceptions: ${browser.cdp.exceptions.join('; ')}`
      );

      assert.equal(result.afterOpen.preOpenTopbarTop, -30);
      assert.equal(result.afterOpen.openOk, true);
      assert.equal(result.afterOpen.mounted, true);
      assert.equal(result.afterOpen.wbScrollTop, 0);
      assert.equal(result.afterOpen.docScrollTop, 0);
      assert.equal(result.afterOpen.topbarTop, 0);
      assert.equal(result.afterOpen.leftSidebarTop, 32);
      assert.equal(result.afterOpen.nativeSivCalls, 0);

      assert.equal(result.afterQuotaClick.ok, true);
      assert.ok(
        result.afterQuotaClick.ovScrollTop > 0,
        `Quota click must scroll right-pane inner scroller, got ${result.afterQuotaClick.ovScrollTop}`
      );
      assert.equal(result.afterQuotaClick.wbScrollTop, 0);
      assert.equal(result.afterQuotaClick.docScrollTop, 0);
      assert.equal(result.afterQuotaClick.topbarTop, 0);
      assert.equal(result.afterQuotaClick.nativeSivCalls, 0);

      assert.equal(result.afterCtxClick.ok, true);
      assert.ok(
        result.afterCtxClick.ovScrollTop < result.afterQuotaClick.ovScrollTop,
        `Context click must scroll right-pane back up, got ${result.afterCtxClick.ovScrollTop} vs ${result.afterQuotaClick.ovScrollTop}`
      );
      assert.equal(result.afterCtxClick.wbScrollTop, 0);
      assert.equal(result.afterCtxClick.docScrollTop, 0);
      assert.equal(result.afterCtxClick.topbarTop, 0);
      assert.equal(result.afterCtxClick.nativeSivCalls, 0);

      assert.equal(result.afterFullSwitch.wbScrollTop, 0);
      assert.equal(result.afterFullSwitch.docScrollTop, 0);
      assert.equal(result.afterFullSwitch.topbarTop, 0);
      assert.equal(result.afterFullSwitch.leftSidebarTop, 32);
      assert.equal(result.afterFullSwitch.nativeSivCalls, 0);
    } finally {
      if (browser) await browser.close();
      await new Promise((r) => server.close(r));
      try {
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
      } catch {}
    }
  }
);
