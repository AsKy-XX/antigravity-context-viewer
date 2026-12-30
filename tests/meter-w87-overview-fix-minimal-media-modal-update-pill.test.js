'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..');
const { auditUiThemeTokens } = require(path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js'));
const { openTestBrowser } = require('./isolated-browser');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

test('W87-S2-0: Squad 2 modified files maintain zero ordinary comments, Object.hasOwn hygiene, and 0 theme-token violations', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const targets = [
    'src/renderer/compact-right-pane.js',
    'src/renderer/main.js',
    'src/renderer/media-lightbox.js',
    'src/renderer/session-storage-ui.js',
    'src/renderer/skills-manager-ui.js',
    'src/renderer/session-export.js',
    'src/renderer/usage-report-studio.js',
    'tests/meter-w87-overview-fix-minimal-media-modal-update-pill.test.js'
  ];

  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter((h) => h && h.kind !== 'string_css');
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary JS comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b|\.hasOwnProperty\(/.test(code),
      false,
      `Legacy hasOwnProperty found in ${rel}`
    );
  }

  const themeReport = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );
});

test(
  'W87-S2-1: Real Chromium Antigravity 2.43.1 sidebar-wrapper + aux-pane-split + collapsed overview-panel mounts fallback overview cleanly and yields on native open',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w87-s2-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate } = page;

    const compactSrc = readRepoFile('src/renderer/compact-right-pane.js');
    await evaluate(compactSrc);

    const report = await evaluate(`(async () => {
      document.body.style.margin = '0';
      document.body.innerHTML = ''
        + '<div id="app-shell" class="group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar flex w-full h-screen" style="display:flex;width:100vw;height:100vh;">'
        + '  <aside id="left-aside" data-sidebar="sidebar" class="left-sidebar" style="width:220px;flex:0 0 220px;">'
        + '    <header id="aside-hdr"><button id="aside-btn" type="button">Sidebar</button></header>'
        + '  </aside>'
        + '  <nav id="left-nav" style="width:48px;flex:0 0 48px;"><button id="nav-btn" type="button">Nav</button></nav>'
        + '  <div id="split-root" data-testid="aux-pane-split" style="flex:1;display:flex;min-width:0;">'
        + '    <div id="conv-pane" data-testid="conversation-pane" style="flex:1;display:flex;flex-direction:column;min-width:0;">'
        + '      <header id="conv-hdr" class="@container/titlebar flex items-center justify-between" style="display:flex;align-items:center;justify-content:space-between;height:44px;width:100%;padding:0 12px;box-sizing:border-box;">'
        + '        <div id="title-left">Session Title</div>'
        + '        <div id="pane-tb" data-testid="pane-titlebar-toolbar" class="agy-layout-vars flex items-center justify-end shrink-0" style="display:flex;align-items:center;">'
        + '          <div id="inner-btn-row" class="flex items-center gap-1" style="display:flex;align-items:center;gap:4px;">'
        + '            <button id="more-btn" data-testid="titlebar-more-actions" type="button" aria-label="More Actions" style="width:26px;height:26px;">⋮</button>'
        + '            <button id="aux-btn" data-testid="toggle-aux-sidebar" type="button" aria-label="显示/隐藏侧边栏" style="width:26px;height:26px;">◫</button>'
        + '          </div>'
        + '        </div>'
        + '      </header>'
        + '      <main id="conv-view" data-testid="conversation-view" style="flex:1;">Chat body</main>'
        + '    </div>'
        + '    <div id="native-ov-host" data-testid="overview-panel-host">'
        + '      <div id="collapsed-ov" data-testid="overview-panel" style="width:0px;height:600px;overflow:hidden;">'
        + '        <div id="native-ov-scroll" class="overflow-y-auto"></div>'
        + '      </div>'
        + '    </div>'
        + '  </div>'
        + '</div>';

      const cp = window.__AGCompactRightPane;
      const paneTb = document.getElementById('pane-tb');
      const innerRow = document.getElementById('inner-btn-row');
      const auxBtn = document.getElementById('aux-btn');
      const asideEl = document.getElementById('left-aside');
      const asideBtn = document.getElementById('aside-btn');
      const navBtn = document.getElementById('nav-btn');

      const excludedChecks = {
        paneToolbar: cp.isExcludedToolbarAncestor(paneTb),
        innerRow: cp.isExcludedToolbarAncestor(innerRow),
        asideEl: cp.isExcludedToolbarAncestor(asideEl),
        asideBtn: cp.isExcludedToolbarAncestor(asideBtn),
        navBtn: cp.isExcludedToolbarAncestor(navBtn)
      };

      const fbAnchor = cp.findFallbackToolbarAnchor(document);
      const nativeWhenCollapsed = cp.findNativeOverviewPanel(document);

      const ovCtrl = cp.createOverviewModeToggleController({
        document,
        window,
        enableFallbackOverviewShell: true
      });
      const paneCtrl = cp.createCompactRightPaneController({ document, window });

      const ctxModel = cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: { sessionId: 'sess-w87-2431', usedTokens: 42000, usedSource: 'reported', limitTokens: 256000, modelKey: 'gemini 4 neon', recentTurns: [] },
        dbContext: { usedTokens: 42000, maxTokens: 256000, groups: [{ label: 'Chat Messages', tokens: 42000, children: [] }] }
      });
      const qModel = cp.buildCompactQuotaModel({
        lang: 'zh-CN',
        accountEmail: 'w87@example.com',
        quotaView: {
          syncState: 'ok',
          fetchedAtMs: Date.now() - 10000,
          planTierName: 'PRO',
          activePool: { key: 'gemini', title: 'Gemini', buckets: [{ windowKey: '5h', remainingFraction: 0.85 }] }
        }
      });

      const syncCollapsed = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const renderCollapsed = paneCtrl.render(ctxModel, qModel, { force: true });

      const modeBtn = document.getElementById(cp.OVERVIEW_MODE_TOGGLE_ID);
      const fbToggleBtn = document.getElementById(cp.FALLBACK_OVERVIEW_TOGGLE_ID);
      const fbShell = document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID);
      const compactRoot = document.getElementById(cp.COMPACT_ROOT_ID);
      const fbShellWidth = fbShell ? Math.round(fbShell.getBoundingClientRect().width) : 0;

      const collapsedSnapshot = {
        anchorParentIsInnerRow: Boolean(fbAnchor && fbAnchor.parent === innerRow),
        anchorBeforeIsAuxBtn: Boolean(fbAnchor && fbAnchor.beforeNode === auxBtn),
        nativeWhenCollapsedIsNull: nativeWhenCollapsed === null,
        syncMounted: Boolean(syncCollapsed.mounted),
        fallbackToggleMounted: Boolean(fbToggleBtn && fbToggleBtn.parentElement === innerRow),
        modeBtnMounted: Boolean(modeBtn && modeBtn.parentElement === innerRow),
        orderModeBeforeFbBeforeAux: Boolean(modeBtn && fbToggleBtn && modeBtn.nextSibling === fbToggleBtn && fbToggleBtn.nextSibling === auxBtn),
        fallbackShellMounted: Boolean(fbShell && fbShell.isConnected),
        fbShellWidth,
        compactMountedInFallbackShell: Boolean(renderCollapsed.mounted && compactRoot && fbShell && fbShell.contains(compactRoot))
      };

      const collapsedOv = document.getElementById('collapsed-ov');
      collapsedOv.style.width = '310px';
      const nativeWhenOpen = cp.findNativeOverviewPanel(document);
      const syncOpen = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const renderOpen = paneCtrl.render(ctxModel, qModel, { force: true });
      const compactRootAfterOpen = document.getElementById(cp.COMPACT_ROOT_ID);

      const openSnapshot = {
        nativeFoundWhenOpen: nativeWhenOpen === collapsedOv,
        fallbackShellUnmounted: document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID) === null,
        fallbackToggleUnmounted: document.getElementById(cp.FALLBACK_OVERVIEW_TOGGLE_ID) === null,
        compactMountedInNativePanel: Boolean(renderOpen.mounted && compactRootAfterOpen && collapsedOv.contains(compactRootAfterOpen)),
        syncOpenMounted: Boolean(syncOpen.mounted)
      };

      collapsedOv.style.width = '0px';
      const fakeNativeOvBtn = document.createElement('button');
      fakeNativeOvBtn.setAttribute('data-testid', 'toggle-overview-panel');
      fakeNativeOvBtn.setAttribute('aria-label', '切换概览面板');
      fakeNativeOvBtn.setAttribute('aria-pressed', 'true');
      fakeNativeOvBtn.style.width = '26px';
      fakeNativeOvBtn.style.height = '26px';
      innerRow.insertBefore(fakeNativeOvBtn, auxBtn);

      const syncWithStuckNativeBtn = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const stuckNativeSnapshot = {
        fallbackToggleMountedWithStuckOvBtn: Boolean(document.getElementById(cp.FALLBACK_OVERVIEW_TOGGLE_ID)),
        fallbackShellMountedWithStuckOvBtn: Boolean(document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID)),
        syncOk: Boolean(syncWithStuckNativeBtn.mounted)
      };

      ovCtrl.dispose();
      paneCtrl.dispose();

      return { excludedChecks, collapsedSnapshot, openSnapshot, stuckNativeSnapshot };
    })()`);

    assert.equal(
      report.excludedChecks.paneToolbar,
      false,
      'pane-titlebar-toolbar inside group/sidebar-wrapper must NOT be excluded'
    );
    assert.equal(
      report.excludedChecks.innerRow,
      false,
      'inner button row inside pane-titlebar-toolbar must NOT be excluded'
    );
    assert.equal(
      report.excludedChecks.asideEl,
      true,
      'real <aside data-sidebar="sidebar"> must remain excluded'
    );
    assert.equal(
      report.excludedChecks.asideBtn,
      true,
      'button inside <aside> must remain excluded'
    );
    assert.equal(report.excludedChecks.navBtn, true, 'button inside <nav> must remain excluded');

    assert.equal(
      report.collapsedSnapshot.anchorParentIsInnerRow,
      true,
      'anchor must resolve to inner gap-1 button row'
    );
    assert.equal(
      report.collapsedSnapshot.anchorBeforeIsAuxBtn,
      true,
      'anchor beforeNode must resolve to toggle-aux-sidebar'
    );
    assert.equal(
      report.collapsedSnapshot.nativeWhenCollapsedIsNull,
      true,
      '0px-wide collapsed overview-panel must NOT be treated as visible'
    );
    assert.equal(report.collapsedSnapshot.syncMounted, true);
    assert.equal(report.collapsedSnapshot.modeBtnMounted, true);
    assert.equal(report.collapsedSnapshot.fallbackToggleMounted, true);
    assert.equal(
      report.collapsedSnapshot.orderModeBeforeFbBeforeAux,
      true,
      'mode toggle + fallback overview toggle must sit right before toggle-aux-sidebar'
    );
    assert.equal(report.collapsedSnapshot.fallbackShellMounted, true);
    assert.equal(
      report.collapsedSnapshot.fbShellWidth,
      310,
      'fallback overview drawer must render 310px wide'
    );
    assert.equal(report.collapsedSnapshot.compactMountedInFallbackShell, true);

    assert.equal(
      report.openSnapshot.nativeFoundWhenOpen,
      true,
      '310px-wide native overview-panel must be detected'
    );
    assert.equal(
      report.openSnapshot.fallbackShellUnmounted,
      true,
      'fallback shell must yield immediately when native overview opens'
    );
    assert.equal(
      report.openSnapshot.fallbackToggleUnmounted,
      true,
      'fallback toggle must yield immediately when native overview opens'
    );
    assert.equal(
      report.openSnapshot.compactMountedInNativePanel,
      true,
      'compact pane must migrate seamlessly into open native overview-panel'
    );

    assert.equal(
      report.stuckNativeSnapshot.fallbackToggleMountedWithStuckOvBtn,
      true,
      'fallback toggle must still mount if native ovBtn failed to open any visible overview-panel'
    );
    assert.equal(
      report.stuckNativeSnapshot.fallbackShellMountedWithStuckOvBtn,
      true,
      'fallback overview shell must mount when overview-panel-host is collapsed'
    );
  }
);

test(
  'W87-S2-2: Real Chromium top-right plugin update reminder pill renders distinct ACV badge, navigates to Settings updates, and dismisses per version',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w87-s2-2-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir, function setupHost() {
      window.__AGContextMeterSettings = {
        ok: true,
        panelLanguage: 'zh-CN',
        displayMode: 'compact',
        uiPreferences: { panelLanguage: 'zh-CN', displayMode: 'compact' }
      };
      window.addEventListener('DOMContentLoaded', () => {
        const shell = document.createElement('div');
        shell.className = 'group/sidebar-wrapper has-data-[variant=inset]:bg-sidebar';
        shell.innerHTML =
          '' +
          '<div data-testid="aux-pane-split">' +
          '  <header class="@container/titlebar" style="height:44px;display:flex;align-items:center;justify-content:flex-end;padding:0 12px;">' +
          '    <div data-testid="pane-titlebar-toolbar" class="agy-layout-vars flex items-center justify-end shrink-0" style="display:flex;align-items:center;">' +
          '      <div id="w87-toolbar-row" class="flex items-center gap-1" style="display:flex;align-items:center;gap:4px;">' +
          '        <button data-testid="titlebar-more-actions" type="button" aria-label="More Actions" style="width:26px;height:26px;">⋮</button>' +
          '        <button data-testid="toggle-aux-sidebar" type="button" aria-label="显示/隐藏侧边栏" style="width:26px;height:26px;">◫</button>' +
          '      </div>' +
          '    </div>' +
          '  </header>' +
          '  <main data-testid="conversation-view">Chat content</main>' +
          '</div>';
        document.body.prepend(shell);
      });
    });
    if (!page) return;
    const { evaluate, waitFor } = page;

    await waitFor(
      'window.__AGContextMeter && typeof window.__AGContextMeter.setLatestReleaseForTest === "function"'
    );

    const res = await evaluate(`(async () => {
      localStorage.removeItem('ag_dismissed_plugin_update_ver');
      const initialPill = document.getElementById('ag-topbar-plugin-update-pill');

      const syncOut = window.__AGContextMeter.setLatestReleaseForTest({
        ok: true,
        hasUpdate: true,
        latestVersion: '1.2.99',
        currentVersion: '1.2.26'
      });

      const pill = document.getElementById('ag-topbar-plugin-update-pill');
      const cs = pill ? getComputedStyle(pill) : null;
      const borderRadius = cs ? cs.borderRadius : '';
      const rect = pill ? pill.getBoundingClientRect() : null;
      const labelText = pill?.querySelector('.ag-tpup-label')?.textContent || '';
      const tipText = pill?.getAttribute('title') || '';
      const hasEmblemSvg = Boolean(pill?.querySelector('svg.ag-tpup-emblem'));
      const parentId = pill?.parentElement?.id || '';
      const insideToolbar = Boolean(pill && document.querySelector('[data-testid="pane-titlebar-toolbar"]')?.contains(pill));

      pill?.querySelector('[data-testid="ag-topbar-plugin-update-action"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      const meterHost = document.getElementById('ag-context-meter');
      const sr = meterHost?.shadowRoot || null;
      const hostSettingsPage = document.getElementById('ag-cm-host-settings-page');
      const hsSr = hostSettingsPage?.shadowRoot || null;
      const versionUpdateRow = hsSr?.getElementById?.('ag-ns-row-version-update') || hsSr?.querySelector?.('#ag-ns-row-version-update') || null;
      const settingsPanelOpened = Boolean(
        (hostSettingsPage && !hostSettingsPage.hidden)
        || (sr && sr.getElementById('panel') && !sr.getElementById('panel').hidden)
      );
      const navigatedToVersionUpdateRow = Boolean(versionUpdateRow);

      const dismissBtn = pill?.querySelector('[data-testid="ag-topbar-plugin-update-dismiss"]');
      dismissBtn?.click();
      const afterDismissPill = document.getElementById('ag-topbar-plugin-update-pill');
      const dismissedStored = localStorage.getItem('ag_dismissed_plugin_update_ver');

      const resyncSameVer = window.__AGContextMeter.syncTopbarPluginUpdatePill();
      const pillAfterResyncSame = document.getElementById('ag-topbar-plugin-update-pill');

      const syncNextVer = window.__AGContextMeter.setLatestReleaseForTest({
        ok: true,
        hasUpdate: true,
        latestVersion: '1.2.100',
        currentVersion: '1.2.26'
      });
      const pillNextVer = document.getElementById('ag-topbar-plugin-update-pill');
      const nextVerLabel = pillNextVer?.querySelector('.ag-tpup-label')?.textContent || '';

      return {
        initialNull: initialPill === null,
        syncMounted: Boolean(syncOut?.mounted),
        insideToolbar,
        parentId,
        height: rect ? Math.round(rect.height) : 0,
        borderRadius,
        labelText,
        tipText,
        hasEmblemSvg,
        settingsPanelOpened,
        navigatedToVersionUpdateRow,
        afterDismissNull: afterDismissPill === null,
        dismissedStored,
        resyncSameMounted: Boolean(resyncSameVer?.mounted),
        pillAfterResyncSameNull: pillAfterResyncSame === null,
        nextVerMounted: Boolean(syncNextVer?.mounted && pillNextVer),
        nextVerLabel
      };
    })()`);

    assert.equal(res.initialNull, true, 'update pill must stay hidden when no update is cached');
    assert.equal(res.syncMounted, true);
    assert.equal(
      res.insideToolbar,
      true,
      'update pill must mount inside top-right titlebar toolbar'
    );
    assert.equal(res.height, 22, 'update pill must be a compact 22px technical badge');
    assert.equal(
      res.borderRadius,
      '6px',
      'update pill must use 6px rectangular technical radius distinct from Antigravity rounded pill'
    );
    assert.equal(
      res.hasEmblemSvg,
      true,
      'update pill must render Context Viewer dual-ring mini SVG emblem'
    );
    assert.match(
      res.labelText,
      /(插件|外掛|ACV)\s*↑\s*1\.2\.99/,
      `Expected distinct plugin update label, got: ${res.labelText}`
    );
    assert.match(
      res.tipText,
      /Context Viewer/,
      `Tooltip must identify Context Viewer plugin, got: ${res.tipText}`
    );
    assert.equal(res.settingsPanelOpened, true, 'clicking update pill must navigate to Settings');
    assert.equal(
      res.navigatedToVersionUpdateRow,
      true,
      'clicking update pill must open updates subpage with version-update row'
    );
    assert.equal(
      res.afterDismissNull,
      true,
      'clicking dismiss button must immediately unmount pill'
    );
    assert.equal(res.dismissedStored, '1.2.99', 'dismissed version must persist in localStorage');
    assert.equal(res.resyncSameMounted, false);
    assert.equal(
      res.pillAfterResyncSameNull,
      true,
      're-syncing same dismissed version must keep pill hidden'
    );
    assert.equal(res.nextVerMounted, true, 'newer plugin version must re-display pill');
    assert.match(res.nextVerLabel, /1\.2\.100/);
  }
);

test(
  'W87-S2-3: Real Chromium ultra-minimal media preview trigger & softened modal frames avoid harsh #8b8b8b border',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w87-s2-3-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const imgA = path.join(homeDir, 'latency_chart.png');
    const imgB = path.join(homeDir, 'pipeline_diagram.png');
    const vidA = path.join(homeDir, 'demo.mp4');
    fs.writeFileSync(imgA, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(imgB, Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(vidA, Buffer.from([0, 0, 0, 24]));

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate } = page;

    const mediaSrc = readRepoFile('src/renderer/media-lightbox.js');
    const storageSrc = readRepoFile('src/renderer/session-storage-ui.js');
    const skillsSrc = readRepoFile('src/renderer/skills-manager-ui.js');
    const exportSrc = readRepoFile('src/renderer/session-export.js');
    const reportSrc = readRepoFile('src/renderer/usage-report-studio.js');

    await evaluate(mediaSrc);
    await evaluate(storageSrc);
    await evaluate(skillsSrc);
    await evaluate(exportSrc);
    await evaluate(reportSrc);

    const urls = {
      imgA: pathToFileURL(imgA).href,
      imgB: pathToFileURL(imgB).href,
      vidA: pathToFileURL(vidA).href
    };

    const report = await evaluate(`(async () => {
      const urls = ${JSON.stringify(urls)};
      document.documentElement.setAttribute('data-ag-popover-tone', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181b');
      document.documentElement.style.setProperty('--ag-panel-card', '#222227');
      document.documentElement.style.setProperty('--ag-panel-surface', '#26262c');
      document.documentElement.style.setProperty('--ag-panel-inset', '#151518');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#1e1e23');
      document.documentElement.style.setProperty('--ag-panel-row-bg', '#25252b');
      document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-host-fg-secondary', '#b4b8c3');
      document.documentElement.style.setProperty('--ag-host-fg-muted', '#8f95a3');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(255, 255, 255, 0.08)');
      document.documentElement.style.setProperty('--ag-host-control-border', '#8b8b8b');
      document.documentElement.style.setProperty('--ag-host-accent', '#10b981');
      document.documentElement.style.setProperty('--ag-host-accent-fg', '#ffffff');

      document.body.innerHTML = ''
        + '<main data-testid="agent-response" style="width:680px;">'
        + '  <table><tbody><tr><td id="cell-single"><p><a href="' + urls.imgA + '">latency_chart.png</a></p></td></tr></tbody></table>'
        + '  <p id="p-multi"><a href="' + urls.imgA + '">a.png</a> <a href="' + urls.imgB + '">b.png</a></p>'
        + '  <p id="p-video"><a href="' + urls.vidA + '">demo.mp4</a></p>'
        + '</main>';

      const viewer = window.AGMediaLightbox.createMediaLightbox({
        t: (k) => (k === 'media.gallery' ? '本地图片' : k),
        mode: 'collapsed',
        readMedia: async () => ({ ok: true, kind: 'image', mime: 'image/png', base64: '', bytes: 4 }),
        listSiblings: async () => ({ ok: false })
      });
      viewer.start();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 90))));

      const singleHost = document.querySelector('#cell-single [data-ag-media-gallery]');
      const singleSr = singleHost?.shadowRoot || null;
      const singleSummary = singleSr?.querySelector('summary') || null;
      const singleRect = singleSummary ? singleSummary.getBoundingClientRect() : null;
      const singleCs = singleSummary ? getComputedStyle(singleSummary) : null;
      const singleBorderColor = singleCs ? singleCs.borderTopColor : '';
      const singleIcoKind = singleSummary?.querySelector('.ag-gal-ico')?.getAttribute('data-kind') || '';
      const singleRawSvgCount = singleSr ? singleSr.querySelectorAll('svg').length : -1;

      const multiHost = document.getElementById('p-multi')?.nextElementSibling;
      const multiSummary = multiHost?.shadowRoot?.querySelector('summary') || null;
      const multiText = (multiSummary?.textContent || '').trim();
      const multiAria = multiSummary?.getAttribute('aria-label') || '';
      const videoHost = document.getElementById('p-video')?.nextElementSibling;
      const videoSummary = videoHost?.shadowRoot?.querySelector('summary') || null;
      const videoText = (videoSummary?.textContent || '').trim();
      const videoIcoKind = videoSummary?.querySelector('.ag-gal-ico')?.getAttribute('data-kind') || '';
      const singleText = (singleSummary?.textContent || '').trim();
      const singleAria = singleSummary?.getAttribute('aria-label') || '';
      const singleTitle = singleSummary?.getAttribute('title') || '';

      const storageCtrl = window.__AGSessionStorageUi.createSessionStorageUiController({
        document,
        window,
        lang: 'zh-CN',
        showTopbarPill: false,
        showSidebarBadges: false,
        initialSnapshot: { sessions: [] }
      });
      storageCtrl.start();
      storageCtrl.openCleanupCenter({ refreshOnOpen: false });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const drawer = document.querySelector('.ag-scc-drawer');
      const drawerCs = drawer ? getComputedStyle(drawer) : null;
      const drawerBorderColor = drawerCs ? drawerCs.borderTopColor : '';
      const drawerBoxShadow = drawerCs ? drawerCs.boxShadow : '';
      const refreshBtn = document.getElementById('ag-scc-refresh-btn');
      const refreshBtnCs = refreshBtn ? getComputedStyle(refreshBtn) : null;
      const refreshBtnBorderColor = refreshBtnCs ? refreshBtnCs.borderTopColor : '';

      const skillsCss = window.AGSkillsManagerUI.buildSkillsManagerCss();
      const exportCtrl = window.__AGSessionExport?.createSessionExportController;
      const reportCssCheck = {
        skillsDialogUsesHostBorder:
          (/\\.ag-sm-dialog\\s*\\{[^}]*border:\\s*1px solid (?:var\\(--ag-host-border|color-mix\\([^;]*var\\(--ag-host-border)/.test(
            skillsCss
          ) ||
            (/\\.ag-sm-dialog\\s*\\{[^}]*border:\\s*1px solid var\\(--sm-border\\)/.test(
              skillsCss
            ) &&
              /--sm-border:\\s*var\\(--ag-host-border\\b/.test(skillsCss))) &&
          !/\\.ag-sm-dialog\\s*\\{[^}]*border:[^;]*--ag-host-control-border/.test(skillsCss),
        exportAvailable: typeof exportCtrl === 'function'
      };

      storageCtrl.dispose();
      viewer.dispose();

      return {
        singleHeight: singleRect ? Math.round(singleRect.height) : -1,
        singleText,
        singleAria,
        singleTitle,
        singleBorderColor,
        singleIcoKind,
        singleRawSvgCount,
        multiText,
        multiAria,
        videoText,
        videoIcoKind,
        drawerBorderColor,
        drawerBoxShadow,
        refreshBtnBorderColor,
        reportCssCheck
      };
    })()`);

    assert.equal(
      report.singleHeight,
      20,
      'single-image summary trigger must be 20px slim ghost icon'
    );
    assert.equal(
      report.singleText,
      '',
      'single-image summary trigger must contain zero visible text'
    );
    assert.equal(
      report.singleAria,
      '本地图片 · 1',
      'single-image summary must preserve localized aria-label'
    );
    assert.equal(
      report.singleTitle,
      '本地图片 · 1',
      'single-image summary must preserve localized tooltip'
    );
    assert.equal(
      report.singleBorderColor,
      'rgba(0, 0, 0, 0)',
      'collapsed single-image trigger must be borderless ghost'
    );
    assert.equal(report.singleIcoKind, 'image');
    assert.equal(
      report.singleRawSvgCount,
      0,
      'gallery shadowRoot must keep zero raw <svg> DOM nodes'
    );

    assert.equal(
      report.multiText,
      '2',
      'multi-image summary must show only minimalist tabular count'
    );
    assert.equal(report.multiAria, '本地图片 · 2');
    assert.equal(
      report.videoText,
      '',
      'single-video summary trigger must contain zero visible text'
    );
    assert.equal(report.videoIcoKind, 'video');

    assert.notEqual(
      report.drawerBorderColor,
      'rgb(139, 139, 139)',
      'Storage Cleanup Center outer drawer border must NEVER resolve to harsh #8b8b8b'
    );
    assert.notEqual(
      report.refreshBtnBorderColor,
      'rgb(139, 139, 139)',
      'Storage Cleanup Center inner control border must soften away from raw #8b8b8b'
    );
    assert.ok(
      (report.drawerBoxShadow.match(/rgba?\(/g) || []).length >= 2,
      `Storage Cleanup Center drawer must have layered floating shadow, got: ${report.drawerBoxShadow}`
    );
    assert.equal(report.reportCssCheck.skillsDialogUsesHostBorder, true);
  }
);
