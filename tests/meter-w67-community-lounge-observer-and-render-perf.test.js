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
const { setTimeout: delay } = require('node:timers/promises');

const {
  CdpClient,
  findBrowserExecutable,
  waitForPageReady
} = require('./host-settings-browser-fixture');
const communitySubmit = require('../lib/meter-community-submit');
const communityLounge = require('../src/renderer/community-lounge');

const ROOT = path.resolve(__dirname, '..');
const MAIN_SRC_PATH = path.join(ROOT, 'src', 'renderer', 'main.js');
const COMMUNITY_SRC_PATH = path.join(ROOT, 'src', 'renderer', 'community-lounge.js');

function resolveBrowserPath() {
  const info = findBrowserExecutable();
  if (typeof info === 'string') return info;
  return info && typeof info.path === 'string' ? info.path : null;
}

async function withHeadlessChromium(routes, runFn, opts = {}) {
  const browserPath = resolveBrowserPath();
  assert.ok(browserPath, 'Expected local Chrome/Edge executable for Chromium verification');

  const width = opts.width || 1440;
  const height = opts.height || 900;
  const dpr = opts.dpr || 1;
  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '/').split('?')[0];
    if (Object.hasOwn(routes, reqUrl)) {
      const route = routes[reqUrl];
      res.writeHead(200, { 'Content-Type': route.contentType || 'text/plain; charset=utf-8' });
      res.end(route.body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w67-lounge-'));
  let proc = null;
  let cdp = null;

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const chromeEnv = { ...process.env };
    if (process.platform === 'win32' && process.env.HOMEDRIVE && process.env.HOMEPATH) {
      const sysHome = `${process.env.HOMEDRIVE}${process.env.HOMEPATH}`;
      chromeEnv.USERPROFILE = sysHome;
      chromeEnv.HOME = sysHome;
    }

    proc = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-extensions',
        '--disable-sync',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        `--window-size=${width},${height}`,
        `${baseUrl}/`
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: chromeEnv }
    );

    const wsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => reject(new Error(`CDP startup timeout: ${stderrBuf}`)), 15000);
      const onData = (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      proc.stderr.on('data', onData);
      proc.stdout.on('data', onData);
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium exited early (${code}): ${stderrBuf}`));
      });
    });

    const listUrl = wsUrl
      .replace(/^ws:\/\//, 'http://')
      .replace(/\/devtools\/browser\/.*$/, '/json/list');
    let pageTarget = null;
    const deadline = Date.now() + 10000;
    while (!pageTarget && Date.now() < deadline) {
      try {
        const tabs = await (await fetch(listUrl, { signal: AbortSignal.timeout(1500) })).json();
        pageTarget = tabs.find((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
      } catch {}
      if (!pageTarget) await delay(50);
    }
    assert.ok(pageTarget, 'Expected DevTools page target');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: false
    });
    await waitForPageReady(cdp, opts.readyExpr || 'document.readyState === "complete"', 12000);

    return await runFn({
      cdp,
      evaluate: (expr) => cdp.evaluate(expr)
    });
  } finally {
    if (cdp) {
      try {
        await Promise.race([delay(800), cdp.send('Browser.close').catch(() => {})]);
      } catch {}
      try {
        cdp.close();
      } catch {}
    }
    if (proc && proc.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {}
    }
    if (proc) {
      try {
        proc.unref();
      } catch {}
    }
    try {
      server.closeAllConnections?.();
    } catch {}
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
    await delay(80);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

function buildFullObserverHarnessScript() {
  const mainSrc = fs.readFileSync(MAIN_SRC_PATH, 'utf8');
  const helperStart = mainSrc.indexOf('const PLUGIN_OWNED_EXTERNAL_IDS = new Set([');
  const helperEnd = mainSrc.indexOf('function isPluginGateModuleAllowed(', helperStart);
  assert.ok(
    helperStart > 0 && helperEnd > helperStart,
    'Expected observer and compaction helpers in src/renderer/main.js'
  );

  const obsStart = mainSrc.indexOf('hostTargetedAttrObserver = new MutationObserver(', helperEnd);
  const obsEnd = mainSrc.indexOf('syncTargetedClassStyleObservers();', obsStart);
  assert.ok(
    obsStart > 0 && obsEnd > obsStart,
    'Expected hostDomObserver block in src/renderer/main.js'
  );

  const helperSlice = mainSrc.slice(helperStart, helperEnd);
  const obsSlice = mainSrc.slice(obsStart, obsEnd + 'syncTargetedClassStyleObservers();'.length);

  return `(() => {
    const host = document.getElementById('ag-context-meter');
    const state = { disposed: false, pluginSuspended: false, compacting: false, lastDomCompactingActive: false, lastDomCompactedBannerCount: 0 };
    const pluginToggleGate = { isSuspended: () => false };
    const wsActiveDragging = false;
    const isThemeTransitionActive = false;
    const trackedAuxSizedNodes = new Set();
    const trackedWorkspaceAuxChains = new Set();
    const trackedHiddenNativeSplitters = new Set();
    const observedTargetedAttrNodes = new Set();
    const HOST_COMPACTION_FAST_HINT_RE = /(?:compacting|context compacted|conversation compacted|自动压缩|上下文压缩)/i;
    let cachedMaximizedCheckValid = true;
    let cachedConvViewEl = null;
    let layoutMeasurementDirty = false;
    let turnFooterDomMutated = false;
    let dockPosition = 'aux';
    let dockFallbackReason = '';
    let auxViewTab = 'plugin';
    let hostTargetedAttrObserver = null;
    let hostDomObserver = null;

    const metrics = {
      urgentScheduleCount: 0,
      totalScheduleCount: 0,
      externalChildListCount: 0,
      settingsModalMutationCount: 0,
      marketplaceRecheckForcedCount: 0,
      hostLayoutDomDirtyCount: 0,
      compactionUrgentCount: 0
    };

    let _hostLayoutDomDirty = false;
    let _hostSettingsModalMutated = false;
    let _marketplaceRecheckForced = false;
    let _hostTargetedResyncNeeded = false;
    let _compactionSignalUrgentPending = false;

    const counters = {};
    Object.defineProperties(counters, {
      hostLayoutDomDirty: {
        get: () => _hostLayoutDomDirty,
        set: (v) => { if (v) metrics.hostLayoutDomDirtyCount += 1; _hostLayoutDomDirty = Boolean(v); }
      },
      hostSettingsModalMutated: {
        get: () => _hostSettingsModalMutated,
        set: (v) => { if (v) metrics.settingsModalMutationCount += 1; _hostSettingsModalMutated = Boolean(v); }
      },
      marketplaceRecheckForced: {
        get: () => _marketplaceRecheckForced,
        set: (v) => { if (v) metrics.marketplaceRecheckForcedCount += 1; _marketplaceRecheckForced = Boolean(v); }
      },
      hostTargetedResyncNeeded: {
        get: () => _hostTargetedResyncNeeded,
        set: (v) => { if (v) metrics.externalChildListCount += 1; _hostTargetedResyncNeeded = Boolean(v); }
      },
      compactionSignalUrgentPending: {
        get: () => _compactionSignalUrgentPending,
        set: (v) => { if (v) metrics.compactionUrgentCount += 1; _compactionSignalUrgentPending = Boolean(v); }
      }
    });

    const isWindowMinimizedOrHidden = () => false;
    const isHostSidePanelMaximized = () => false;
    const isHostStreamingOrGeneratingActive = () => false;
    const markHiddenVisualSyncPending = () => {};
    const invalidateHostLayoutSignature = () => {};
    const restoreAllHostInlineLayoutStyles = () => {};
    const findAuxSidebarContainer = () => null;
    const ensureHostDocked = () => {};
    const scheduleAuxSelfHealIfNeeded = () => {};
    const seedConvViewCacheIfEmpty = () => {};
    const containsInCachedConvViewEls = () => false;
    const touchCachedConvViewEl = (el) => { cachedConvViewEl = el; };
    const cmdPaletteNavUiCtrl = null;
    const scheduleHostDomMutationFlush = (opts = {}) => {
      metrics.totalScheduleCount += 1;
      if (opts && opts.urgent) metrics.urgentScheduleCount += 1;
      syncTargetedClassStyleObservers();
    };

    const rawBody = ${JSON.stringify(helperSlice + '\n' + obsSlice)};
    const instrumented = rawBody
      .replace(/\\bhostLayoutDomDirty\\b/g, 'counters.hostLayoutDomDirty')
      .replace(/\\bhostSettingsModalMutated\\b/g, 'counters.hostSettingsModalMutated')
      .replace(/\\bmarketplaceRecheckForced\\b/g, 'counters.marketplaceRecheckForced')
      .replace(/\\bhostTargetedResyncNeeded\\b/g, 'counters.hostTargetedResyncNeeded')
      .replace(/\\bcompactionSignalUrgentPending\\b/g, 'counters.compactionSignalUrgentPending');

    const runFn = new Function(
      'host', 'state', 'pluginToggleGate', 'wsActiveDragging', 'isThemeTransitionActive',
      'trackedAuxSizedNodes', 'trackedWorkspaceAuxChains', 'trackedHiddenNativeSplitters',
      'observedTargetedAttrNodes', 'HOST_COMPACTION_FAST_HINT_RE', 'cachedMaximizedCheckValid',
      'cachedConvViewEl', 'layoutMeasurementDirty', 'turnFooterDomMutated', 'dockPosition',
      'dockFallbackReason', 'auxViewTab', 'counters', 'isWindowMinimizedOrHidden',
      'isHostSidePanelMaximized', 'isHostStreamingOrGeneratingActive', 'markHiddenVisualSyncPending',
      'invalidateHostLayoutSignature', 'restoreAllHostInlineLayoutStyles', 'findAuxSidebarContainer',
      'ensureHostDocked', 'scheduleAuxSelfHealIfNeeded', 'seedConvViewCacheIfEmpty',
      'containsInCachedConvViewEls', 'touchCachedConvViewEl', 'cmdPaletteNavUiCtrl',
      'scheduleHostDomMutationFlush',
      instrumented + '\\nreturn { isPluginOwnedExternalDomNode, hasCompactionRelatedMutation, syncTargetedClassStyleObservers };'
    );

    const api = runFn(
      host, state, pluginToggleGate, wsActiveDragging, isThemeTransitionActive,
      trackedAuxSizedNodes, trackedWorkspaceAuxChains, trackedHiddenNativeSplitters,
      observedTargetedAttrNodes, HOST_COMPACTION_FAST_HINT_RE, cachedMaximizedCheckValid,
      cachedConvViewEl, layoutMeasurementDirty, turnFooterDomMutated, dockPosition,
      dockFallbackReason, auxViewTab, counters, isWindowMinimizedOrHidden,
      isHostSidePanelMaximized, isHostStreamingOrGeneratingActive, markHiddenVisualSyncPending,
      invalidateHostLayoutSignature, restoreAllHostInlineLayoutStyles, findAuxSidebarContainer,
      ensureHostDocked, scheduleAuxSelfHealIfNeeded, seedConvViewCacheIfEmpty,
      containsInCachedConvViewEls, touchCachedConvViewEl, cmdPaletteNavUiCtrl,
      scheduleHostDomMutationFlush
    );

    window.__w67ObserverHarness = {
      metrics,
      resetMetrics: () => {
        for (const k of Object.keys(metrics)) metrics[k] = 0;
      },
      isPluginOwnedExternalDomNode: api.isPluginOwnedExternalDomNode,
      resync: () => api.syncTargetedClassStyleObservers()
    };
  })();`;
}

function buildLargeThreadsFixture(count, nowMs = Date.now(), opts = {}) {
  const threads = [];
  const largeBody =
    opts.largeBody || 'Issue benchmark body payload for bounded cache verification. '.repeat(20);
  threads.push({
    number: 161,
    kind: 'issue',
    state: 'open',
    rawState: 'open',
    title: 'Community Lounge #161 Auto Compacting Discussion',
    body:
      opts.loungeBody || 'Discussion about compacting context and automatic compaction thresholds.',
    author: 'elvisc06',
    authorAssociation: 'OWNER',
    labels: [{ name: 'pinned', color: '34d399' }],
    comments: 42,
    commentsCount: 42,
    reactions: { '+1': 15, total_count: 15 },
    created_at: new Date(nowMs - 86400000 * 60).toISOString(),
    updated_at: new Date(nowMs - 1000).toISOString(),
    html_url: 'https://github.com/elvisc06/antigravity-context-viewer/issues/161',
    isPinned: true
  });

  let num = 1;
  while (threads.length < count) {
    if (num === 161) {
      num += 1;
      continue;
    }
    const isPr = num % 3 === 0;
    const closed = num % 5 === 0;
    const author = `dev_${num % 29}`;
    threads.push({
      number: num,
      kind: isPr ? 'pr' : 'issue',
      state: closed ? 'closed' : 'open',
      rawState: closed ? 'closed' : 'open',
      draft: false,
      merged: isPr && closed,
      title: `${isPr ? 'PR' : 'Issue'} #${num} ${num % 2 === 0 ? 'Compacting context tuning' : 'Sidebar polish'}`,
      body: `Thread #${num} details. ${largeBody}`,
      author,
      authorAssociation: 'CONTRIBUTOR',
      labels: [{ name: isPr ? 'pr' : 'bug', color: isPr ? '5f8de8' : 'd73a4a' }],
      comments: num % 10,
      commentsCount: num % 10,
      reactions: { '+1': num % 5, total_count: num % 5 },
      created_at: new Date(nowMs - (num + 10) * 3600000).toISOString(),
      updated_at: new Date(nowMs - (num + 2) * 60000).toISOString(),
      html_url: `https://github.com/elvisc06/antigravity-context-viewer/${isPr ? 'pull' : 'issues'}/${num}`,
      headLabel: isPr ? `${author}:feat/item-${num}` : '',
      baseRef: isPr ? 'main' : ''
    });
    num += 1;
  }

  return threads;
}

function buildHeavyComments(threadNumber, count, bodyRepeat = 45, nowMs = Date.now()) {
  const chunk =
    'Compacting context trace sample line with stack frames and telemetry details. '.repeat(
      bodyRepeat
    );
  return Array.from({ length: count }, (_, idx) => {
    const floor = idx + 1;
    const cid = threadNumber * 1000 + floor;
    const body = `### Floor ${floor} on #${threadNumber}\n${chunk}\n\n| Key | Value |\n| --- | --- |\n| Floor | #${floor} |`;
    return {
      id: `gh-${cid}`,
      commentId: cid,
      threadNumber,
      floor,
      author: `member_${(idx % 12) + 1}`,
      authorAssociation: 'CONTRIBUTOR',
      createdMs: nowMs - (count - idx) * 30000,
      createdAt: new Date(nowMs - (count - idx) * 30000).toISOString(),
      body,
      markdownBody: body,
      htmlUrl: `https://github.com/elvisc06/antigravity-context-viewer/issues/${threadNumber}#issuecomment-${cid}`,
      reactions: { '+1': (idx % 3) + 1 },
      reactionsCount: (idx % 3) + 1
    };
  });
}

test(
  'W67-01: hostDomObserver 对社区讨论页含压缩关键词内容、深层节点与悬浮卡变更保持 0 误触发风暴，且跨模块白名单全覆盖',
  { timeout: 90000 },
  async (t) => {
    const communitySrc = fs.readFileSync(COMMUNITY_SRC_PATH, 'utf8');
    const observerHarnessSrc = buildFullObserverHarnessScript();
    const nowMs = Date.now();
    const threads = buildLargeThreadsFixture(48, nowMs, {
      loungeBody: 'Compacting context and 上下文压缩 discussion body in pinned #161.'
    });
    const comments = buildHeavyComments(161, 20, 4, nowMs);

    const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>W67 Observer Storm Guard</title>
<style>
  html, body { margin: 0; padding: 0; width: 1440px; height: 900px; background: #18181c; color: #ececef; font-family: system-ui, sans-serif; }
  aside[data-testid="left-sidebar"] { width: 240px; height: 900px; }
</style>
</head>
<body data-theme="dark">
  <div id="ag-context-meter" data-theme="dark"></div>
  <aside data-testid="left-sidebar">
    <div class="sidebar-row"><button type="button" data-testid="new-conversation-button" aria-current="page">Chat</button></div>
    <div class="sidebar-row"><button type="button" data-testid="plugins-button"><span>Plugins</span></button></div>
  </aside>
  <main data-testid="conversation-view"></main>
  <script src="/observer-harness.js"></script>
  <script src="/community-lounge.js"></script>
</body>
</html>`;

    const report = await withHeadlessChromium(
      {
        '/': { contentType: 'text/html; charset=utf-8', body: html },
        '/observer-harness.js': {
          contentType: 'application/javascript; charset=utf-8',
          body: observerHarnessSrc
        },
        '/community-lounge.js': {
          contentType: 'application/javascript; charset=utf-8',
          body: communitySrc
        }
      },
      async ({ evaluate }) => {
        return await evaluate(`(async () => {
        const waitFrames = (n = 3) => new Promise((resolve) => {
          let left = n;
          const step = () => { if (--left <= 0) resolve(); else requestAnimationFrame(step); };
          requestAnimationFrame(step);
        });
        const h = window.__w67ObserverHarness;
        h.resetMetrics();

        const threads = ${JSON.stringify(threads)};
        const comments = ${JSON.stringify(comments)};

        const ctrl = window.AGCommunityLounge.createCommunityLoungeController({
          document,
          window,
          lang: 'zh-CN',
          resolveTheme: () => 'dark',
          fetchLoungeFeed: async (payload) => {
            if (payload.mode === 'thread') {
              return { ok: true, status: 200, authReady: true, thread: threads[0], comments, totalComments: comments.length, syncedAt: Date.now() };
            }
            return { ok: true, status: 200, authReady: true, threads, recentComments: comments.slice(0, 12), openIssuesCount: 30, openPrsCount: 12, syncedAt: Date.now() };
          }
        });

        ctrl.syncMount();
        ctrl.openFullPage();
        await ctrl.syncHubIndex({ force: true });
        await ctrl.loadThread(161, { force: true });
        await waitFrames(5);

        const pageEl = document.getElementById('ag-community-lounge-page');
        const styleEl = document.getElementById('ag-community-lounge-style');
        const toastEl = pageEl.querySelector('.ag-cl-toast');
        const lightboxEl = pageEl.querySelector('.ag-cl-lightbox');

        let deepParent = pageEl.querySelector('.ag-cl-comments-list');
        for (let d = 0; d < 22; d += 1) {
          const wrap = document.createElement('div');
          wrap.className = 'nested-level-' + d;
          deepParent.appendChild(wrap);
          deepParent = wrap;
        }
        const deepLeaf = document.createElement('span');
        deepLeaf.textContent = 'Compacting context in deep GFM node';
        deepParent.appendChild(deepLeaf);
        const deepOwned = h.isPluginOwnedExternalDomNode(deepLeaf);
        deepLeaf.firstChild.data = 'Context compacted finished in community thread';
        await waitFrames(3);

        ctrl.showToastOn(pageEl, 'Context compacted notice');
        ctrl.detachToFloatingCard({ collapsed: false });
        await waitFrames(3);
        const floatingEl = document.getElementById('ag-community-floating-card');
        floatingEl.classList.add('is-dragging');
        for (let i = 0; i < 15; i += 1) {
          floatingEl.style.transform = 'translate3d(' + (i * 4) + 'px, ' + (i * 2) + 'px, 0px)';
          await new Promise((r) => requestAnimationFrame(r));
        }
        floatingEl.style.transform = '';
        floatingEl.classList.remove('is-dragging');
        h.resync();
        await waitFrames(3);

        const metricsAfterCommunity = { ...h.metrics };

        const convEl = document.querySelector('[data-testid="conversation-view"]');
        const realCompactBanner = document.createElement('div');
        realCompactBanner.textContent = 'Context compacted';
        convEl.appendChild(realCompactBanner);
        await waitFrames(2);
        const metricsAfterRealCompact = { ...h.metrics };
        realCompactBanner.remove();

        const realDialog = document.createElement('div');
        realDialog.setAttribute('role', 'dialog');
        realDialog.className = 'settings-modal-container';
        document.body.appendChild(realDialog);
        await waitFrames(2);
        const metricsAfterRealDialog = { ...h.metrics };
        realDialog.remove();

        const attrs = {
          page: [pageEl.getAttribute('data-ag-ws-owned'), pageEl.getAttribute('data-ag-meter-ui'), pageEl.getAttribute('data-ag-plugin-i18n')],
          floating: [floatingEl.getAttribute('data-ag-ws-owned'), floatingEl.getAttribute('data-ag-meter-ui'), floatingEl.getAttribute('data-ag-plugin-i18n')],
          style: [styleEl.getAttribute('data-ag-ws-owned'), styleEl.getAttribute('data-ag-meter-ui'), styleEl.getAttribute('data-ag-plugin-i18n')],
          toast: [toastEl.getAttribute('data-ag-ws-owned'), toastEl.getAttribute('data-ag-meter-ui'), toastEl.getAttribute('data-ag-plugin-i18n')],
          lightbox: [lightboxEl.getAttribute('data-ag-ws-owned'), lightboxEl.getAttribute('data-ag-meter-ui'), lightboxEl.getAttribute('data-ag-plugin-i18n')]
        };

        ctrl.destroy();
        return { attrs, deepOwned, metricsAfterCommunity, metricsAfterRealCompact, metricsAfterRealDialog };
      })()`);
      },
      { readyExpr: 'Boolean(window.__w67ObserverHarness && window.AGCommunityLounge)' }
    );

    t.diagnostic(JSON.stringify(report));

    for (const [name, vals] of Object.entries(report.attrs)) {
      assert.deepEqual(
        vals,
        ['true', 'true', 'true'],
        `${name} must carry full plugin ownership attributes`
      );
    }
    assert.equal(
      report.deepOwned,
      true,
      '22-level nested community DOM node must be recognized as plugin-owned'
    );
    assert.equal(
      report.metricsAfterCommunity.compactionUrgentCount,
      0,
      'Community text with compaction keywords must not set compactionSignalUrgentPending'
    );
    assert.equal(
      report.metricsAfterCommunity.urgentScheduleCount,
      0,
      'Community lifecycle must produce 0 urgent observer flushes'
    );
    assert.equal(
      report.metricsAfterCommunity.externalChildListCount,
      0,
      'Community lifecycle must produce 0 external childList resyncs'
    );
    assert.equal(
      report.metricsAfterCommunity.settingsModalMutationCount,
      0,
      'Community dialogs must produce 0 settings modal mutations'
    );
    assert.ok(
      report.metricsAfterRealCompact.compactionUrgentCount >= 1,
      'Real conversation compaction banner must still trigger compaction urgent check'
    );
    assert.ok(
      report.metricsAfterRealDialog.settingsModalMutationCount >= 1,
      'Real host settings dialog must still trigger settings modal mutation'
    );

    const crossObserverChecks = [
      [
        'src/renderer/sidebar-account.js',
        /ag-community-lounge-page[\s\S]{0,200}ag-community-floating-card/
      ],
      ['src/renderer/media-lightbox.js', /ag-community-floating-card/],
      ['src/renderer/composer-glow.js', /ag-community-floating-card/],
      ['src/renderer/host-settings.js', /ag-community-floating-card/],
      ['src/renderer/compact-right-pane.js', /ag-community-floating-card/],
      ['src/renderer/plugin-gate.js', /ag-community-floating-card/]
    ];
    for (const [relPath, re] of crossObserverChecks) {
      const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
      assert.match(
        src,
        re,
        `${relPath} observer whitelist must include community lounge floating card`
      );
    }
  }
);

test('W67-02: localStorage 线程/索引缓存严格有界防阻塞、重复写去重、磁盘 1.2 MB 字节预算硬保护', async (t) => {
  const nowMs = Date.now();
  const memStore = new Map();
  let setItemCalls = 0;
  const mockStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => {
      setItemCalls += 1;
      memStore.set(k, String(v));
    },
    removeItem: (k) => {
      memStore.delete(k);
    }
  };

  const hugeLoungeBody = 'Pinned lounge mega specification block for index budget test. '.repeat(
    5500
  );
  const threads = buildLargeThreadsFixture(200, nowMs, { loungeBody: hugeLoungeBody });
  const heavyCommentsByNum = new Map();
  for (let i = 0; i < 30; i += 1) {
    const num = threads[i].number;
    heavyCommentsByNum.set(num, buildHeavyComments(num, 120, 40, nowMs - i * 1000));
  }

  const ctrl = communityLounge.createCommunityLoungeController({
    document: null,
    window: null,
    storage: mockStorage,
    lang: 'en',
    fetchLoungeFeed: async (payload) => {
      if (payload.mode === 'thread') {
        const num = Number(payload.number);
        const th = threads.find((item) => item.number === num) || threads[0];
        const list = heavyCommentsByNum.get(num) || [];
        return {
          ok: true,
          status: 200,
          thread: { ...th, body: 'Full OP body '.repeat(900) },
          comments: list,
          totalComments: list.length,
          syncedAt: nowMs + num
        };
      }
      return {
        ok: true,
        status: 200,
        threads,
        recentComments: heavyCommentsByNum.get(161).slice(0, 30),
        openIssuesCount: 120,
        openPrsCount: 40,
        syncedAt: nowMs
      };
    }
  });

  const idxRes = await ctrl.syncHubIndex({ force: true });
  assert.equal(idxRes.ok, true);

  const rawIndex = mockStorage.getItem('ag_community_hub_index_cache_v4') || '';
  const indexBytes = Buffer.byteLength(rawIndex, 'utf8');
  assert.ok(
    indexBytes > 0 && indexBytes <= 240 * 1024,
    `Index cache (${indexBytes} bytes) must stay within 240 KB`
  );
  const parsedIndex = JSON.parse(rawIndex);
  assert.equal(
    parsedIndex.threads.length,
    120,
    'Index cache must keep 120 compact thread summaries'
  );

  for (let i = 0; i < 12; i += 1) {
    const num = threads[i].number;
    ctrl.selectThread(num, { force: true });
    const tRes = await ctrl.loadThread(num, { force: true });
    assert.equal(tRes.ok, true);
    assert.ok(tRes.thread.body.length > 5000, 'In-memory thread OP body must stay intact');
    assert.equal(tRes.comments.length, 120, 'In-memory comments must stay intact');
  }

  const rawThreadsCache = mockStorage.getItem('ag_community_hub_threads_cache_v4') || '';
  const threadsCacheBytes = Buffer.byteLength(rawThreadsCache, 'utf8');
  assert.ok(
    threadsCacheBytes > 0 && threadsCacheBytes <= 256 * 1024,
    `Persisted thread cache (${threadsCacheBytes} bytes) must stay within 256 KB`
  );
  const parsedThreadsCache = JSON.parse(rawThreadsCache);
  const storedNums = Object.keys(parsedThreadsCache);
  assert.ok(
    storedNums.length >= 1 && storedNums.length <= 6,
    `Persisted thread entries (${storedNums.length}) must be bounded to <= 6`
  );
  assert.ok(
    Object.hasOwn(parsedThreadsCache, String(threads[11].number)),
    'Active thread must be retained in persisted thread cache'
  );

  await ctrl.syncHubIndex({ force: false });
  const callsBeforeNoopSync = setItemCalls;
  await ctrl.syncHubIndex({ force: false });
  assert.equal(
    setItemCalls,
    callsBeforeNoopSync,
    'Identical index cache payload must skip redundant localStorage writes'
  );
  ctrl.destroy();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w67-disk-'));
  const cachePath = path.join(tmpDir, communitySubmit.COMMUNITY_HUB_THREADS_CACHE_FILENAME);
  try {
    communitySubmit.clearCommunityLoungeFeedCache();
    const giantThreads = buildLargeThreadsFixture(1600, nowMs, {
      largeBody: 'Heavy body text for 1600-thread disk budget verification. '.repeat(30)
    });

    const makeSnap = (fp, offset) => {
      const threadsMap = new Map();
      const prMetaMap = new Map();
      for (const raw of giantThreads) {
        const norm = communitySubmit.normalizeLoungeThreadRecord(
          { ...raw, title: `${raw.title} slot_${fp}_${offset}` },
          raw.kind === 'pr'
            ? {
                isPr: true,
                draft: false,
                merged: Boolean(raw.merged),
                headLabel: raw.headLabel,
                baseRef: raw.baseRef
              }
            : null
        );
        threadsMap.set(norm.number, norm);
        if (norm.kind === 'pr') {
          prMetaMap.set(norm.number, {
            isPr: true,
            draft: false,
            merged: norm.merged,
            headLabel: norm.headLabel,
            baseRef: norm.baseRef
          });
        }
      }
      return {
        version: 1,
        repo: communitySubmit.COMMUNITY_REPO_FULL,
        authCacheFingerprint: fp,
        lastFullSyncIso: new Date(nowMs - 60000).toISOString(),
        lastSyncedAt: nowMs + offset,
        issuesEtag: `"etag-${fp}"`,
        issuesEtagUrl: '',
        pullsEtag: '',
        pullsEtagUrl: '',
        recentCommentsEtag: '',
        recentComments: [],
        threadsMap,
        prMetaMap
      };
    };

    assert.equal(
      await communitySubmit.writeHubThreadsDiskSnapshotAsync(cachePath, makeSnap('slot_a', 1)),
      true
    );
    assert.equal(
      await communitySubmit.writeHubThreadsDiskSnapshotAsync(cachePath, makeSnap('slot_b', 2)),
      true
    );
    assert.equal(
      await communitySubmit.writeHubThreadsDiskSnapshotAsync(cachePath, makeSnap('slot_c', 3)),
      true
    );
    assert.equal(
      await communitySubmit.writeHubThreadsDiskSnapshotAsync(cachePath, makeSnap('slot_d', 4)),
      true
    );

    const stat = fs.statSync(cachePath);
    assert.ok(
      stat.size <= communitySubmit.COMMUNITY_HUB_DISK_MAX_BYTES,
      `1600-thread 4-slot disk cache (${stat.size} bytes) must stay <= ${communitySubmit.COMMUNITY_HUB_DISK_MAX_BYTES}`
    );

    communitySubmit.clearCommunityLoungeFeedCache();
    const hydrated = communitySubmit.readHubThreadsDiskSnapshot(cachePath, 'slot_d');
    assert.ok(
      hydrated && hydrated.threadsMap.has(161),
      'Active slot must hydrate with pinned #161 after budget trimming'
    );
    const leftoverTmps = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftoverTmps, [], 'No stale .tmp files should remain');

    t.diagnostic(
      JSON.stringify({
        indexBytes,
        threadsCacheBytes,
        diskBytes: stat.size,
        hydratedThreads: hydrated.threadsMap.size
      })
    );
  } finally {
    communitySubmit.clearCommunityLoungeFeedCache();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test(
  'W67-03: 588 帖大列表首屏 24 张有界同步构建、rAF 增量补齐至 80 张、分类往返卡片 DOM 复用与滚动/点击增量加载',
  { timeout: 90000 },
  async (t) => {
    const communitySrc = fs.readFileSync(COMMUNITY_SRC_PATH, 'utf8');
    const nowMs = Date.now();
    const threads588 = buildLargeThreadsFixture(588, nowMs, {
      largeBody: 'Concise thread summary for list render perf.'
    });
    const comments161 = buildHeavyComments(161, 15, 2, nowMs);

    const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>W67 Bounded List Progressive Render</title>
<style>
  html, body { margin: 0; padding: 0; width: 1440px; height: 900px; background: #18181c; color: #ececef; font-family: system-ui, sans-serif; overflow: hidden; }
  aside[data-testid="left-sidebar"] { width: 240px; height: 900px; }
</style>
</head>
<body data-theme="dark">
  <div id="ag-context-meter" data-theme="dark"></div>
  <aside data-testid="left-sidebar">
    <button type="button" data-testid="plugins-button"><span>Plugins</span></button>
  </aside>
  <script src="/community-lounge.js"></script>
</body>
</html>`;

    const report = await withHeadlessChromium(
      {
        '/': { contentType: 'text/html; charset=utf-8', body: html },
        '/community-lounge.js': {
          contentType: 'application/javascript; charset=utf-8',
          body: communitySrc
        }
      },
      async ({ evaluate }) => {
        return await evaluate(`(async () => {
        const threads = ${JSON.stringify(threads588)};
        const comments161 = ${JSON.stringify(comments161)};
        const ctrl = window.AGCommunityLounge.createCommunityLoungeController({
          document,
          window,
          lang: 'en',
          resolveTheme: () => 'dark',
          fetchLoungeFeed: async (payload) => {
            if (payload.mode === 'thread') {
              return { ok: true, status: 200, authReady: true, thread: threads[0], comments: comments161, totalComments: comments161.length, syncedAt: Date.now() };
            }
            return {
              ok: true,
              status: 200,
              authReady: true,
              threads,
              recentComments: comments161.slice(0, 10),
              openIssuesCount: 310,
              openPrsCount: 150,
              syncedAt: Date.now()
            };
          }
        });

        ctrl.syncMount();
        ctrl.openFullPage();
        await ctrl.syncHubIndex({ force: true });

        const listEl = document.querySelector('#ag-community-lounge-page .ag-cl-thread-list');
        const firstSyncCards = listEl.querySelectorAll('.ag-cl-thread-card').length;

        let frames = 0;
        while (listEl.querySelectorAll('.ag-cl-thread-card').length < 80 && frames < 40) {
          await new Promise((r) => requestAnimationFrame(r));
          frames += 1;
        }
        const settledPage1Cards = listEl.querySelectorAll('.ag-cl-thread-card').length;
        const moreBtnBefore = listEl.querySelector('[data-action="load-more-threads"]')?.textContent || '';
        const initialAllCardsByNum = new Map(
          Array.from(listEl.querySelectorAll('.ag-cl-thread-card')).map((el) => [el.getAttribute('data-thread-number'), el])
        );

        const segBtns = Array.from(document.querySelectorAll('#ag-community-lounge-page .ag-cl-channel-bar .ag-cl-seg-btn'));
        const prTabBtn = segBtns.find((b) => b.getAttribute('data-seg-id') === 'prs') || segBtns[2];
        const allTabBtn = segBtns.find((b) => b.getAttribute('data-seg-id') === 'all') || segBtns[0];

        prTabBtn.click();
        const prFirstSyncCards = listEl.querySelectorAll('.ag-cl-thread-card').length;
        let prFrames = 0;
        while (listEl.querySelectorAll('.ag-cl-thread-card').length < 80 && prFrames < 40) {
          await new Promise((r) => requestAnimationFrame(r));
          prFrames += 1;
        }
        const prSettledCards = listEl.querySelectorAll('.ag-cl-thread-card').length;

        allTabBtn.click();
        const backAllFirstSyncCards = listEl.querySelectorAll('.ag-cl-thread-card').length;
        let reusedFirstBatch = 0;
        for (const el of Array.from(listEl.querySelectorAll('.ag-cl-thread-card'))) {
          const num = el.getAttribute('data-thread-number');
          if (initialAllCardsByNum.get(num) === el) reusedFirstBatch += 1;
        }
        let backFrames = 0;
        while (listEl.querySelectorAll('.ag-cl-thread-card').length < 80 && backFrames < 40) {
          await new Promise((r) => requestAnimationFrame(r));
          backFrames += 1;
        }

        const searchInput = document.querySelector('#ag-community-lounge-page [data-action="search-threads"]');
        searchInput.value = '#250';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        const searchHitCount = listEl.querySelectorAll('.ag-cl-thread-card').length;
        const searchHitNum = listEl.querySelector('.ag-cl-thread-card')?.getAttribute('data-thread-number') || '';
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        let restoreFrames = 0;
        while (listEl.querySelectorAll('.ag-cl-thread-card').length < 80 && restoreFrames < 40) {
          await new Promise((r) => requestAnimationFrame(r));
          restoreFrames += 1;
        }

        listEl.scrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
        listEl.dispatchEvent(new Event('scroll'));
        const afterScrollCards = listEl.querySelectorAll('.ag-cl-thread-card').length;

        const moreBtn = listEl.querySelector('[data-action="load-more-threads"]');
        moreBtn.click();
        const afterClickMoreCards = listEl.querySelectorAll('.ag-cl-thread-card').length;

        ctrl.destroy();
        return {
          firstSyncCards,
          frames,
          settledPage1Cards,
          moreBtnBefore,
          prFirstSyncCards,
          prSettledCards,
          backAllFirstSyncCards,
          reusedFirstBatch,
          searchHitCount,
          searchHitNum,
          afterScrollCards,
          afterClickMoreCards
        };
      })()`);
      },
      { readyExpr: 'Boolean(window.AGCommunityLounge)' }
    );

    t.diagnostic(JSON.stringify(report));

    assert.equal(
      report.firstSyncCards,
      24,
      'Initial synchronous thread list render must be bounded to 24 cards'
    );
    assert.ok(
      report.frames >= 2,
      'Remaining cards up to page size must append progressively across multiple rAF frames'
    );
    assert.equal(
      report.settledPage1Cards,
      80,
      'Page 1 must settle at bounded 80 cards out of 588 threads'
    );
    assert.ok(
      report.moreBtnBefore.includes('80') && report.moreBtnBefore.includes('588'),
      'Load-more button must show bounded 80 / 588 progress'
    );
    assert.equal(
      report.prFirstSyncCards,
      24,
      'Switching to PR category must bound synchronous first batch to 24 cards'
    );
    assert.equal(report.prSettledCards, 80, 'PR category must progressively settle at 80 cards');
    assert.equal(
      report.backAllFirstSyncCards,
      24,
      'Switching back to All must bound first batch to 24 cards'
    );
    assert.equal(
      report.reusedFirstBatch,
      24,
      'Switching back to All must reuse cached thread card DOM instances'
    );
    assert.equal(report.searchHitCount, 1, 'Search #250 must match 1 card');
    assert.equal(report.searchHitNum, '250', 'Search #250 must target thread #250');
    assert.equal(
      report.afterScrollCards,
      160,
      'Scrolling near bottom must incrementally append next 80 cards'
    );
    assert.equal(
      report.afterClickMoreCards,
      240,
      'Clicking load-more must append another 80 cards'
    );
  }
);

test(
  'W67-04: 跨极性深浅与自定义面板主题令牌合规及 ag-host-theme-palette-change 实时同步',
  { timeout: 90000 },
  async (t) => {
    const communitySrc = fs.readFileSync(COMMUNITY_SRC_PATH, 'utf8');
    assert.equal(
      /var\(\s*--popover(?:-foreground)?\s*[,)]/.test(communitySrc),
      false,
      'Community lounge must not bypass colors.js with bare var(--popover)'
    );

    const nowMs = Date.now();
    const threads = buildLargeThreadsFixture(6, nowMs);

    const html = `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8" />
<title>W67 Cross-Polarity Theme Sync</title>
<style>
  :root {
    --ag-host-bg: #18181c;
    --ag-host-card: #202026;
    --ag-host-surface: #25252d;
    --ag-host-surface-elevated: #2c2c36;
    --ag-host-border: rgba(255, 255, 255, 0.14);
    --ag-host-control-border: rgba(255, 255, 255, 0.24);
    --ag-host-fg: #f4f4f5;
    --ag-host-fg-secondary: #d4d4d8;
    --ag-host-fg-muted: #a1a1aa;
    --ag-host-accent: #5f8de8;
    --ag-panel-popover-bg: #222229;
    --ag-panel-popover-fg: #f4f4f5;
    --ag-panel-row-bg: #282830;
  }
  html, body { margin: 0; padding: 0; width: 1280px; height: 820px; background: var(--ag-host-bg); color: var(--ag-host-fg); }
  aside[data-testid="left-sidebar"] { width: 220px; height: 820px; }
</style>
</head>
<body data-theme="dark">
  <div id="ag-context-meter" data-theme="dark"></div>
  <aside data-testid="left-sidebar">
    <button type="button" data-testid="plugins-button"><span>Plugins</span></button>
  </aside>
  <script src="/community-lounge.js"></script>
</body>
</html>`;

    const report = await withHeadlessChromium(
      {
        '/': { contentType: 'text/html; charset=utf-8', body: html },
        '/community-lounge.js': {
          contentType: 'application/javascript; charset=utf-8',
          body: communitySrc
        }
      },
      async ({ evaluate }) => {
        return await evaluate(`(async () => {
        let curTheme = 'dark';
        const threads = ${JSON.stringify(threads)};
        const ctrl = window.AGCommunityLounge.createCommunityLoungeController({
          document,
          window,
          lang: 'en',
          resolveTheme: () => curTheme,
          fetchLoungeFeed: async (payload) => {
            if (payload.mode === 'thread') {
              return { ok: true, status: 200, thread: threads[0], comments: [], totalComments: 0, syncedAt: Date.now() };
            }
            return { ok: true, status: 200, threads, recentComments: [], openIssuesCount: 4, openPrsCount: 2, syncedAt: Date.now() };
          }
        });

        ctrl.syncMount();
        ctrl.openFullPage();
        await ctrl.syncHubIndex({ force: true });
        ctrl.detachToFloatingCard({ collapsed: false });
        ctrl.openFullPage();

        const readSurfaceState = (el) => {
          const cs = getComputedStyle(el);
          return {
            themeAttr: el.getAttribute('data-ag-theme'),
            overrideAttr: el.getAttribute('data-ag-panel-override'),
            popoverBg: el.style.getPropertyValue('--ag-panel-popover-bg').trim(),
            popoverFg: el.style.getPropertyValue('--ag-panel-popover-fg').trim(),
            controlBorder: el.style.getPropertyValue('--ag-host-control-border').trim(),
            hostFg: el.style.getPropertyValue('--ag-host-fg').trim(),
            computedBg: cs.backgroundColor,
            computedColor: cs.color
          };
        };

        const pageEl = document.getElementById('ag-community-lounge-page');
        const darkState = readSurfaceState(pageEl);

        curTheme = 'light';
        document.documentElement.setAttribute('data-theme', 'light');
        document.body.setAttribute('data-theme', 'light');
        document.documentElement.style.setProperty('--ag-host-bg', '#f8fafc');
        document.documentElement.style.setProperty('--ag-host-card', '#ffffff');
        document.documentElement.style.setProperty('--ag-host-surface', '#f1f5f9');
        document.documentElement.style.setProperty('--ag-host-surface-elevated', '#e2e8f0');
        document.documentElement.style.setProperty('--ag-host-border', 'rgba(15, 23, 42, 0.14)');
        document.documentElement.style.setProperty('--ag-host-control-border', 'rgba(15, 23, 42, 0.28)');
        document.documentElement.style.setProperty('--ag-host-fg', '#0f172a');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
        document.documentElement.style.setProperty('--ag-panel-popover-fg', '#0f172a');
        document.documentElement.style.setProperty('--ag-panel-row-bg', '#f1f5f9');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const lightState = readSurfaceState(pageEl);

        document.documentElement.style.setProperty('--ag-custom-panel-bg', '#242936');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#242936');
        document.documentElement.style.setProperty('--ag-panel-popover-fg', '#f1f5f9');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const customDarkOnLightHost = readSurfaceState(pageEl);

        ctrl.destroy();
        return { darkState, lightState, customDarkOnLightHost };
      })()`);
      },
      { readyExpr: 'Boolean(window.AGCommunityLounge)' }
    );

    t.diagnostic(JSON.stringify(report));

    assert.equal(report.darkState.themeAttr, 'dark');
    assert.ok(report.darkState.popoverBg.length > 0 && report.darkState.popoverFg.length > 0);
    assert.ok(report.darkState.controlBorder.length > 0);

    assert.equal(report.lightState.themeAttr, 'light');
    assert.ok(report.lightState.popoverBg.length > 0 && report.lightState.popoverFg.length > 0);
    assert.notEqual(
      report.lightState.computedBg,
      report.darkState.computedBg,
      'Light polarity must update computed surface background'
    );

    assert.equal(
      report.customDarkOnLightHost.themeAttr,
      'dark',
      'Custom dark panel bg on light host must flip polarity cleanly'
    );
    assert.equal(report.customDarkOnLightHost.overrideAttr, 'true');
  }
);
