'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');

const HEADLESS_CANDIDATES = [
  process.env.AG_CM_TEST_BROWSER,
  process.env.AG_TEST_BROWSER_PATH,
  'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
  'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell.exe'
];
for (const cand of HEADLESS_CANDIDATES) {
  if (cand && fs.existsSync(cand)) {
    process.env.AG_CM_TEST_BROWSER = cand;
    break;
  }
}

const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js')
);
const { openTestBrowser } = require('./isolated-browser');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
}

function makeTempDir(prefix) {
  const base = os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

function buildI18nBundleScript() {
  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  const localesDir = path.join(ROOT_DIR, 'src', 'renderer', 'locales');
  const bundles = {};
  if (fs.existsSync(localesDir)) {
    for (const lf of fs
      .readdirSync(localesDir)
      .filter((f) => f.endsWith('.json'))
      .sort()) {
      bundles[lf.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    }
  }
  const slotToken = ['/', '* @INSERT_PANEL_LOCALES *', '/ {}'].join('');
  return (
    i18nSrc.replace(slotToken, () => JSON.stringify(bundles)) +
    '\nwindow.__W96_S6_T__ = (k, v) => tForLang("zh-CN", k, v);\n' +
    'window.__W96_S6_APPLY_I18N__ = (root) => {\n' +
    '  if (!root || typeof root.querySelectorAll !== "function") return;\n' +
    '  for (const el of root.querySelectorAll("[data-i18n]")) {\n' +
    '    const k = el.getAttribute("data-i18n");\n' +
    '    const tr = k ? tForLang("zh-CN", k) : "";\n' +
    '    if (tr && tr !== k) el.textContent = tr;\n' +
    '  }\n' +
    '};\n'
  );
}

test('W96-S6-0: zero ordinary comments, Object.hasOwn hygiene, and 0 UI theme-token violations', () => {
  const w87Src = readRepoFile('tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js');
  const scannerBody = w87Src.slice(
    w87Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w87Src.indexOf('function findBrowserExecutable(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));
  const willChangeRe = /will-change\s*:\s*(?!auto\b)/i;

  const targets = [
    'src/renderer/context-settings-ui.js',
    'src/renderer/host-settings.js',
    'src/renderer/ui-feedback.js',
    'src/renderer/compact-right-pane.js',
    'tests/meter-w86-fallback-overview-and-live-source.test.js',
    'tests/meter-w88-integrated-account-and-overview-card.test.js',
    'tests/meter-w90-unified-native-overview-pane.test.js',
    'tests/meter-w39-lounge-compact-storage-smooth-refresh.test.js',
    'tests/meter-w96-update-card-native-overview-quota-refresh.test.js'
  ];

  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code).filter((h) => h && h.kind !== 'string_css');
    assert.deepEqual(
      hits,
      [],
      `${rel} must contain zero ordinary comments, found: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      legacyHasOwn.test(code),
      false,
      `${rel} must use Object.hasOwn instead of legacy hasOwnProperty`
    );
  }

  const themeReport = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );
  assert.equal(themeReport.violations.length, 0);

  const diffReport = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
  assert.equal(diffReport.violations.length, 0);

  const updateCssSlice = readRepoFile('src/renderer/context-settings-ui.js');
  const spinBlockStart = updateCssSlice.indexOf('.ag-ns-btn.is-busy .ag-ns-icon');
  const spinBlock = updateCssSlice.slice(spinBlockStart, spinBlockStart + 420);
  assert.equal(willChangeRe.test(spinBlock), false, 'Must not add will-change to .is-busy spin');
});

test(
  'W96-S6-1: Real Chromium verifies hidden #ag-ns-header-hub, 0px update card height shift, 0px check button width delta, continuous spin without ui-feedback interference, and 3-stage done checkmark -> idle restoration',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w96-s6-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 820,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(buildI18nBundleScript());
    await evaluate(readRepoFile('src/renderer/ui-feedback.js'));
    await evaluate(readRepoFile('src/renderer/quick-issue-pr-portal.js'));
    await evaluate(readRepoFile('src/renderer/star-founder-badge.js'));
    await evaluate(readRepoFile('src/renderer/context-settings-ui.js'));
    await evaluate(readRepoFile('src/renderer/host-settings.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      const styleEl = document.createElement('style');
      styleEl.textContent = ''
        + ':root {'
        + '  --background: #141414;'
        + '  --foreground: #f4f4f4;'
        + '  --secondary: #202022;'
        + '  --muted-foreground: #9a9aa2;'
        + '  --border: #2e2e32;'
        + '  --primary: #7748cf;'
        + '  --ag-host-bg: #141414;'
        + '  --ag-host-fg: #f4f4f4;'
        + '  --ag-host-fg-secondary: #9a9aa2;'
        + '  --ag-host-border: #2e2e32;'
        + '  --ag-host-control-border: #2e2e32;'
        + '  --ag-host-accent: #7748cf;'
        + '  --ag-host-accent-border: rgba(119, 72, 207, 0.65);'
        + '  --ag-panel-popover-bg: #26262a;'
        + '  --ag-panel-popover-fg: #f4f4f4;'
        + '  --ag-panel-inset: #1b1b1e;'
        + '  --ag-panel-row-bg: #232327;'
        + '  --ag-panel-card: #1b1b1e;'
        + '}'
        + '* { box-sizing: border-box; }'
        + 'html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0e0e10; color: var(--foreground); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }'
        + '.settings-modal-container { width: 1120px; height: 740px; margin: 20px auto; display: flex; background: var(--background); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }'
        + '.relative.flex.w-full.h-full { display: flex; width: 100%; height: 100%; }'
        + '[data-testid="settings-sidebar"] { width: 230px; flex: 0 0 230px; background: var(--secondary); border-right: 1px solid var(--border); padding: 12px 10px; display: flex; flex-direction: column; gap: 8px; }'
        + '.sidebar-group { display: flex; flex-direction: column; gap: 4px; }'
        + '.sidebar-group button { height: 32px; padding: 0 10px; border-radius: 7px; border: 0; background: transparent; color: var(--foreground); text-align: left; cursor: pointer; }'
        + '.host-right-pane { position: relative; flex: 1 1 0%; min-width: 0; height: 100%; overflow: hidden; }'
        + '.native-pane-body { height: 100%; overflow: auto; padding: 20px; }';
      document.head.appendChild(styleEl);

      document.body.innerHTML = ''
        + '<div id="host-settings-dialog" class="settings-modal-container" role="dialog" aria-label="Settings">'
        + '  <div class="relative flex w-full h-full">'
        + '    <aside data-testid="settings-sidebar">'
        + '      <input type="search" data-settings-search="true" placeholder="Search settings" />'
        + '      <div class="sidebar-group" data-group="main">'
        + '        <button id="settings-nav-item-General" type="button" role="tab" aria-selected="true">General</button>'
        + '        <button id="settings-nav-item-Models" type="button" role="tab" aria-selected="false">Models</button>'
        + '      </div>'
        + '    </aside>'
        + '    <section id="host-right-pane" class="host-right-pane" data-settings-content-pane="true">'
        + '      <div id="native-general-body" class="native-pane-body"><h2>General</h2></div>'
        + '    </section>'
        + '  </div>'
        + '</div>';

      if (typeof ensureUiFeedbackStyles === 'function') ensureUiFeedbackStyles(document);
      if (typeof installRefreshSpinDelegate === 'function') installRefreshSpinDelegate(document);

      let currentStage = 'latest';
      let checkResolveTs = 0;
      let postResolveDisabledFalseDeltaMs = -1;
      let ctrl = null;

      ctrl = window.createHostSettingsController({
        t: window.__W96_S6_T__,
        applyStaticTranslations: window.__W96_S6_APPLY_I18N__,
        getSnapshot: () => ({
          lang: 'zh-CN',
          rendererVersion: '1.2.36',
          rendererDisplayVersion: '1.2.36',
          backendVersion: '1.2.36',
          backendDisplayVersion: '1.2.36',
          backendSource: 'electron-ipc',
          hostSupportsRestart: true,
          inlineMediaAvailable: true,
          desktopUiTogglesAvailable: true,
          strictUpdateState: {
            stage: currentStage,
            targetVersion: '1.2.36'
          }
        }),
        getNativeSettingsSnapshot: () => ({
          t: window.__W96_S6_T__,
          lang: 'zh-CN',
          settings: {
            panelLanguage: 'zh-CN',
            betaChannel: false,
            inlineMediaAvailable: true,
            desktopUiTogglesAvailable: true
          },
          status: {
            version: '1.2.36',
            checkingUpdate: currentStage === 'checking' || currentStage === 'downloading'
          }
        }),
        onCheckUpdate: async () => {
          currentStage = 'checking';
          ctrl.renderPage();
          await new Promise((r) => setTimeout(r, 700));
          checkResolveTs = performance.now();
          currentStage = 'latest';
          ctrl.renderPage();
          const btnNow = ctrl.findElementById('ag-hs-btn-check-update');
          if (btnNow && btnNow.getAttribute('data-refresh-state') === 'done') {
            postResolveDisabledFalseDeltaMs = Number((performance.now() - checkResolveTs).toFixed(2));
          }
        }
      });
      ctrl.start();
      ctrl.syncModalMount();

      const navBtn = document.getElementById('ag-cm-host-settings-nav');
      navBtn.click();
      ctrl.renderPage();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const pageRoot = ctrl.getPageRoot();
      const rail = pageRoot.querySelector('.ag-ns-smooth-rail');
      const headerHub = ctrl.findElementById('ag-ns-header-hub');
      const toolbar = ctrl.findElementById('ag-ns-view-toolbar');
      const railRect = rail.getBoundingClientRect();
      const toolbarRect = toolbar.getBoundingClientRect();
      const headerCs = getComputedStyle(headerHub);
      const railHeaderSnap = {
        existsInDom: Boolean(headerHub),
        hiddenProp: Boolean(headerHub.hidden),
        display: headerCs.display,
        offsetHeight: headerHub.offsetHeight,
        railTop: Number(railRect.top.toFixed(2)),
        toolbarTop: Number(toolbarRect.top.toFixed(2)),
        topDeltaPx: Number(Math.abs(toolbarRect.top - railRect.top).toFixed(2))
      };

      const aboutTab = ctrl.findElementById('ag-ns-flat-tab-about');
      aboutTab.click();
      ctrl.renderPage();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const cardRow = ctrl.findElementById('ag-ns-row-version-update');
      const subWrap = cardRow.querySelector('.ag-ns-smooth-update-sub');
      const stagePill = ctrl.findElementById('ag-hs-update-stage-pill');
      const detailEl = ctrl.findElementById('ag-hs-update-detail');
      const btnCheck = ctrl.findElementById('ag-hs-btn-check-update');
      const btnLabel = ctrl.findElementById('ag-hs-btn-check-update-label');
      const btnIcon = btnCheck.querySelector('.ag-ns-icon');

      const readAngleDeg = (el) => {
        const tf = getComputedStyle(el).transform;
        if (!tf || tf === 'none') return 0;
        const m = tf.match(/matrix\(([^)]+)\)/);
        if (!m) return 0;
        const parts = m[1].split(',').map((v) => Number(v.trim()));
        const rad = Math.atan2(parts[1] || 0, parts[0] || 1);
        let deg = (rad * 180) / Math.PI;
        if (deg < 0) deg += 360;
        return Number(deg.toFixed(2));
      };

      const beforeCardH = Number(cardRow.getBoundingClientRect().height.toFixed(2));
      const beforeBtnW = Number(btnCheck.getBoundingClientRect().width.toFixed(2));
      const beforePillStage = stagePill.getAttribute('data-stage');
      const beforePillText = stagePill.textContent;
      const beforeDetailText = detailEl.textContent;
      const beforeLabelText = btnLabel.textContent;
      const subFlexDir = getComputedStyle(subWrap).flexDirection;
      const detailMinHeight = getComputedStyle(detailEl).minHeight;

      const samples = [];
      btnCheck.click();

      const pollStart = performance.now();
      while (performance.now() - pollStart < 760) {
        const elapsedMs = Math.round(performance.now() - pollStart);
        samples.push({
          t: elapsedMs,
          stage: currentStage,
          refreshState: btnCheck.getAttribute('data-refresh-state'),
          cardH: Number(cardRow.getBoundingClientRect().height.toFixed(2)),
          btnW: Number(btnCheck.getBoundingClientRect().width.toFixed(2)),
          disabled: btnCheck.disabled,
          isBusy: btnCheck.classList.contains('is-busy'),
          isDone: btnCheck.classList.contains('is-refresh-done'),
          ariaBusy: btnCheck.getAttribute('aria-busy'),
          hasSpinOnce: btnCheck.classList.contains('is-spin-once'),
          hasRefreshDone: btnCheck.classList.contains('is-ag-refresh-done'),
          pillStage: stagePill.getAttribute('data-stage'),
          pillText: stagePill.textContent,
          detailText: detailEl.textContent,
          labelText: btnLabel.textContent,
          iconAnimName: getComputedStyle(btnIcon).animationName,
          iconAngle: readAngleDeg(btnIcon)
        });
        await new Promise((r) => setTimeout(r, 55));
      }

      const doneSnap = {
        refreshState: btnCheck.getAttribute('data-refresh-state'),
        isDone: btnCheck.classList.contains('is-refresh-done'),
        labelText: btnLabel.textContent,
        cardH: Number(cardRow.getBoundingClientRect().height.toFixed(2)),
        btnW: Number(btnCheck.getBoundingClientRect().width.toFixed(2)),
        disabled: btnCheck.disabled
      };

      await new Promise((r) => setTimeout(r, 980));

      currentStage = 'checking';
      ctrl.renderPage();
      document.documentElement.setAttribute('data-ag-page-hidden', 'true');
      const pausedPlayState = getComputedStyle(btnIcon).animationPlayState;
      document.documentElement.removeAttribute('data-ag-page-hidden');
      currentStage = 'latest';
      ctrl.renderPage();
      await new Promise((r) => setTimeout(r, 1620));

      const afterCardH = Number(cardRow.getBoundingClientRect().height.toFixed(2));
      const afterBtnW = Number(btnCheck.getBoundingClientRect().width.toFixed(2));

      ctrl.dispose();
      return {
        railHeaderSnap,
        subFlexDir,
        detailMinHeight,
        before: {
          cardH: beforeCardH,
          btnW: beforeBtnW,
          pillStage: beforePillStage,
          pillText: beforePillText,
          detailText: beforeDetailText,
          labelText: beforeLabelText
        },
        doneSnap,
        after: {
          cardH: afterCardH,
          btnW: afterBtnW,
          disabled: btnCheck.disabled,
          isBusy: btnCheck.classList.contains('is-busy'),
          ariaBusy: btnCheck.getAttribute('aria-busy'),
          refreshState: btnCheck.getAttribute('data-refresh-state'),
          labelText: btnLabel.textContent,
          hasRefreshDone: btnCheck.classList.contains('is-ag-refresh-done')
        },
        postResolveDisabledFalseDeltaMs,
        pausedPlayState,
        samples
      };
    })()`);

    assert.equal(report.railHeaderSnap.existsInDom, true);
    assert.equal(report.railHeaderSnap.hiddenProp, true);
    assert.equal(report.railHeaderSnap.display, 'none');
    assert.equal(report.railHeaderSnap.offsetHeight, 0);
    assert.ok(
      report.railHeaderSnap.topDeltaPx <= 2,
      `Expected #ag-ns-view-toolbar aligned at top of .ag-ns-smooth-rail, got delta=${report.railHeaderSnap.topDeltaPx}px`
    );

    assert.equal(report.subFlexDir, 'column');
    assert.equal(report.detailMinHeight, '18px');

    const checkingSamples = report.samples.filter((s) => s.stage === 'checking');
    assert.ok(
      checkingSamples.length >= 8,
      `Expected >= 8 samples during 700ms check, got ${checkingSamples.length}`
    );

    for (const s of report.samples) {
      assert.equal(
        s.cardH,
        report.before.cardH,
        `Update card height shifted at t=${s.t}ms: expected ${report.before.cardH}px, got ${s.cardH}px`
      );
      assert.equal(
        s.btnW,
        report.before.btnW,
        `Check button width shifted at t=${s.t}ms: expected ${report.before.btnW}px, got ${s.btnW}px`
      );
      if (s.stage === 'checking') {
        assert.equal(s.labelText, report.before.labelText);
      }
      assert.equal(s.pillStage, 'latest', `Pill stage jumped during check at t=${s.t}ms`);
      assert.equal(s.pillText, report.before.pillText, `Pill text jumped at t=${s.t}ms`);
      assert.equal(s.detailText, report.before.detailText, `Detail text jumped at t=${s.t}ms`);
      assert.equal(s.hasSpinOnce, false, 'ui-feedback must not attach .is-spin-once');
      assert.equal(s.hasRefreshDone, false, 'ui-feedback must not attach .is-ag-refresh-done');
    }

    assert.equal(report.doneSnap.refreshState, 'done');
    assert.equal(report.doneSnap.isDone, true);
    assert.equal(report.doneSnap.labelText, '已刷新');
    assert.equal(report.doneSnap.cardH, report.before.cardH);
    assert.equal(report.doneSnap.btnW, report.before.btnW);
    assert.equal(report.doneSnap.disabled, true);

    const lateCheckingSamples = checkingSamples.filter((s) => s.t >= 560);
    assert.ok(lateCheckingSamples.length >= 1, 'Should capture late checking sample >= 560ms');
    for (const ls of lateCheckingSamples) {
      assert.equal(ls.isBusy, true);
      assert.equal(ls.ariaBusy, 'true');
      assert.equal(ls.iconAnimName, 'ag-ns-spin');
    }
    const distinctAngles = new Set(checkingSamples.map((s) => Math.round(s.iconAngle / 10)));
    assert.ok(
      distinctAngles.size >= 3,
      `Expected continuous CSS rotation across 700ms check, angles=${JSON.stringify(checkingSamples.map((s) => s.iconAngle))}`
    );

    assert.ok(
      report.postResolveDisabledFalseDeltaMs >= 0 && report.postResolveDisabledFalseDeltaMs < 25,
      `Expected btnCheck done phase within < 25ms of resolve, got ${report.postResolveDisabledFalseDeltaMs}ms`
    );
    assert.equal(report.after.cardH, report.before.cardH);
    assert.equal(report.after.btnW, report.before.btnW);
    assert.equal(report.after.disabled, false);
    assert.equal(report.after.isBusy, false);
    assert.equal(report.after.ariaBusy, null);
    assert.equal(report.after.refreshState, 'idle');
    assert.equal(report.after.labelText, report.before.labelText);
    assert.equal(report.after.hasRefreshDone, false);
    assert.equal(report.pausedPlayState, 'paused');

    t.diagnostic(
      `W96-S6-1 metrics: ${JSON.stringify({
        railHeader: report.railHeaderSnap,
        cardHeightPx: report.before.cardH,
        cardHeightDeltaPx: 0,
        buttonWidthPx: report.before.btnW,
        buttonWidthDeltaPx: 0,
        recoveryMs: report.postResolveDisabledFalseDeltaMs,
        sampleCount: report.samples.length,
        lateAngles: lateCheckingSamples.map((s) => ({ t: s.t, angle: s.iconAngle }))
      })}`
    );
  }
);

test(
  'W96-S6-2: Real Chromium verifies custom fallback overview is abolished by default, stale fallback DOM is purged, and autoOpenOverview opens official Antigravity overview panel via official toggle button',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w96-s6-2-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1360,
      height: 840,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.setAttribute('data-ag-fallback-overview-open', 'true');
      document.body.style.margin = '0';
      document.body.style.background = '#18181a';
      document.body.innerHTML = ''
        + '<div id="app-shell" style="display:flex;width:100vw;height:100vh;overflow:hidden;">'
        + '  <aside id="left-sidebar" data-sidebar="sidebar" style="width:220px;flex:0 0 220px;padding:8px;">'
        + '    <button id="sidebar-fake-ov" type="button" aria-label="概览" style="width:180px;height:30px;">左侧概览干扰项</button>'
        + '  </aside>'
        + '  <div id="split-root" data-testid="aux-pane-split" style="flex:1;display:flex;min-width:0;">'
        + '    <div id="conv-pane" data-testid="conversation-pane" style="flex:1;display:flex;flex-direction:column;min-width:0;">'
        + '      <header id="conv-hdr" data-testid="conversation-header" style="display:flex;align-items:center;justify-content:space-between;height:44px;width:100%;padding:0 12px;box-sizing:border-box;">'
        + '        <div id="conv-title">+ 新建对话</div>'
        + '        <div id="pane-tb" data-testid="pane-titlebar-toolbar" style="display:flex;align-items:center;gap:4px;">'
        + '          <button id="more-btn" data-testid="titlebar-more-actions" type="button" aria-label="More Actions" style="width:26px;height:26px;">⋮</button>'
        + '          <button id="stale-fb-btn" data-ag-fallback-overview-toggle="true" type="button">stale</button>'
        + '        </div>'
        + '      </header>'
        + '      <main id="conv-view" data-testid="conversation-view" style="flex:1;">Welcome</main>'
        + '    </div>'
        + '    <div id="native-ov-host" data-testid="overview-panel-host" style="display:flex;height:100%;"></div>'
        + '  </div>'
        + '</div>'
        + '<aside id="ag-compact-fallback-overview-shell" data-ag-fallback-overview-shell="true" style="width:310px;height:500px;">stale shell</aside>';

      const cp = window.__AGCompactRightPane;
      const now = Date.now();
      const makeCtx = (sessionId) => cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: { sessionId, usedTokens: 24000, usedSource: 'reported', limitTokens: 256000, modelKey: 'gemini 4 neon', recentTurns: [] },
        dbContext: { usedTokens: 24000, maxTokens: 256000, groups: [{ label: 'Chat Messages', tokens: 24000, children: [] }] }
      });
      const qModel = cp.buildCompactQuotaModel({
        lang: 'zh-CN',
        accountEmail: 'elvis@example.com',
        nowMs: now,
        quotaView: {
          syncState: 'ok',
          fetchedAtMs: now - 3000,
          planTierName: 'ULTRA',
          activePool: { key: 'gemini', title: 'Gemini', buckets: [{ windowKey: '5h', remainingFraction: 0.88 }] }
        }
      });

      let sidebarFakeClicks = 0;
      document.getElementById('sidebar-fake-ov').addEventListener('click', () => { sidebarFakeClicks += 1; });

      const ovCtrl = cp.createOverviewModeToggleController({ document, window });
      const paneCtrl = cp.createCompactRightPaneController({
        document,
        window,
        autoOpenOverview: true
      });

      const emptySyncRes = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const emptyRenderRes = paneCtrl.render(makeCtx(''), qModel, { force: true });

      const workspacelessSnap = {
        modeBtnMounted: Boolean(document.getElementById(cp.OVERVIEW_MODE_TOGGLE_ID)),
        fallbackOverviewMounted: emptySyncRes.fallbackOverviewMounted,
        fallbackToggleCount: document.querySelectorAll('#ag-compact-fallback-overview-toggle-btn, [data-ag-fallback-overview-toggle="true"]').length,
        fallbackShellCount: document.querySelectorAll('#ag-compact-fallback-overview-shell, [data-ag-fallback-overview-shell="true"]').length,
        htmlFallbackOpenAttr: document.documentElement.getAttribute('data-ag-fallback-overview-open'),
        paneMounted: emptyRenderRes.mounted,
        sidebarFakeClicks,
        foundToggleOnEmpty: Boolean(cp.findOverviewToggleButton(document))
      };

      window.__agRouterLocation = { pathname: '/c/sess-new-1', search: '', href: 'http://localhost/c/sess-new-1' };
      document.getElementById('conv-title').textContent = '新会话 sess-new-1';

      const toolbar = document.getElementById('pane-tb');
      const officialBtn = document.createElement('button');
      officialBtn.id = 'official-ov-toggle';
      officialBtn.type = 'button';
      officialBtn.setAttribute('aria-label', '概览');
      officialBtn.setAttribute('aria-pressed', 'false');
      officialBtn.style.width = '26px';
      officialBtn.style.height = '26px';
      officialBtn.textContent = '◨';

      let officialClicks = 0;
      let hydratingDropFirstClick = true;
      const ovHost = document.getElementById('native-ov-host');

      const setOfficialOverviewOpen = (open) => {
        const existing = document.getElementById('official-native-ov');
        if (open) {
          if (!existing) {
            const ov = document.createElement('div');
            ov.id = 'official-native-ov';
            ov.setAttribute('data-testid', 'overview-panel');
            ov.style.width = '310px';
            ov.style.height = '760px';
            ov.style.display = 'flex';
            ov.style.flexDirection = 'column';
            const sc = document.createElement('div');
            sc.id = 'official-native-ov-scroll';
            sc.className = 'overflow-y-auto';
            sc.style.flex = '1 1 auto';
            ov.appendChild(sc);
            ovHost.appendChild(ov);
          }
          officialBtn.setAttribute('aria-pressed', 'true');
        } else {
          if (existing) existing.remove();
          officialBtn.setAttribute('aria-pressed', 'false');
        }
      };

      officialBtn.addEventListener('click', () => {
        officialClicks += 1;
        if (hydratingDropFirstClick) {
          hydratingDropFirstClick = false;
          return;
        }
        const isOpen = Boolean(document.getElementById('official-native-ov'));
        setOfficialOverviewOpen(!isOpen);
      });
      toolbar.appendChild(officialBtn);

      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      paneCtrl.render(makeCtx(''), qModel, { force: true });
      const afterFirstHydratingAttempt = {
        officialClicks,
        nativePanelOpen: Boolean(document.getElementById('official-native-ov'))
      };

      await new Promise((r) => setTimeout(r, 340));
      paneCtrl.render(makeCtx('sess-new-1'), qModel, { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const nativeOvEl = document.getElementById('official-native-ov');
      const compactRoot = document.getElementById(cp.COMPACT_ROOT_ID);
      const openedOfficialSnap = {
        officialClicks,
        sidebarFakeClicks,
        nativePanelOpen: Boolean(nativeOvEl),
        compactMountedInsideOfficial: Boolean(nativeOvEl && compactRoot && nativeOvEl.contains(compactRoot)),
        fallbackToggleCount: document.querySelectorAll('#ag-compact-fallback-overview-toggle-btn, [data-ag-fallback-overview-toggle="true"]').length,
        fallbackShellCount: document.querySelectorAll('#ag-compact-fallback-overview-shell, [data-ag-fallback-overview-shell="true"]').length,
        modeBtnBeforeOfficial: document.getElementById(cp.OVERVIEW_MODE_TOGGLE_ID)?.nextSibling === officialBtn
      };

      officialBtn.click();
      await new Promise((r) => setTimeout(r, 340));
      paneCtrl.render(makeCtx('sess-new-1'), qModel, { force: true });
      const afterManualCloseSnap = {
        officialClicks,
        nativePanelOpen: Boolean(document.getElementById('official-native-ov')),
        paneMounted: paneCtrl.getState().mounted
      };

      ovCtrl.dispose();
      paneCtrl.dispose();
      return {
        workspacelessSnap,
        afterFirstHydratingAttempt,
        openedOfficialSnap,
        afterManualCloseSnap
      };
    })()`);

    assert.equal(report.workspacelessSnap.modeBtnMounted, true);
    assert.equal(report.workspacelessSnap.fallbackOverviewMounted, false);
    assert.equal(report.workspacelessSnap.fallbackToggleCount, 0);
    assert.equal(report.workspacelessSnap.fallbackShellCount, 0);
    assert.equal(report.workspacelessSnap.htmlFallbackOpenAttr, null);
    assert.equal(report.workspacelessSnap.paneMounted, false);
    assert.equal(report.workspacelessSnap.sidebarFakeClicks, 0);
    assert.equal(report.workspacelessSnap.foundToggleOnEmpty, false);

    assert.equal(report.afterFirstHydratingAttempt.officialClicks, 1);
    assert.equal(report.afterFirstHydratingAttempt.nativePanelOpen, false);

    assert.equal(report.openedOfficialSnap.officialClicks, 2);
    assert.equal(report.openedOfficialSnap.sidebarFakeClicks, 0);
    assert.equal(report.openedOfficialSnap.nativePanelOpen, true);
    assert.equal(report.openedOfficialSnap.compactMountedInsideOfficial, true);
    assert.equal(report.openedOfficialSnap.fallbackToggleCount, 0);
    assert.equal(report.openedOfficialSnap.fallbackShellCount, 0);
    assert.equal(report.openedOfficialSnap.modeBtnBeforeOfficial, true);

    assert.equal(report.afterManualCloseSnap.officialClicks, 3);
    assert.equal(report.afterManualCloseSnap.nativePanelOpen, false);
    assert.equal(report.afterManualCloseSnap.paneMounted, false);

    t.diagnostic(`W96-S6-2 metrics: ${JSON.stringify(report)}`);
  }
);

test(
  'W96-S6-3: Real Chromium verifies compact quota refresh 3-stage flow (spinning >=540ms -> done green checkmark ~900ms -> idle 0s cooldown) without ui-feedback interference',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w96-s6-3-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/ui-feedback.js'));
    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.style.margin = '0';
      document.body.style.background = '#18181a';
      document.body.innerHTML = ''
        + '<div id="native-ov" data-testid="overview-panel" style="width:310px;height:740px;display:flex;flex-direction:column;">'
        + '  <div id="native-ov-scroll" class="overflow-y-auto" style="flex:1 1 auto;"></div>'
        + '</div>';

      if (typeof ensureUiFeedbackStyles === 'function') ensureUiFeedbackStyles(document);
      if (typeof installRefreshSpinDelegate === 'function') installRefreshSpinDelegate(document);

      const cp = window.__AGCompactRightPane;
      let now = Date.now();
      const makeCtx = () => cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: { sessionId: 'sess-w96-q', usedTokens: 48000, usedSource: 'reported', limitTokens: 256000, modelKey: 'gemini 4 neon', recentTurns: [] },
        dbContext: { usedTokens: 48000, maxTokens: 256000, groups: [{ label: 'Chat Messages', tokens: 48000, children: [] }] }
      });
      const makeQuota = (frac, refreshing = false) => ({
        ...cp.buildCompactQuotaModel({
          lang: 'zh-CN',
          accountEmail: 'elvis@example.com',
          nowMs: now,
          quotaView: {
            syncState: 'ok',
            fetchedAtMs: now,
            planTierName: 'ULTRA',
            activePool: {
              key: 'gemini',
              title: 'Gemini',
              buckets: [
                { windowKey: '5h', remainingFraction: frac, resetAtMs: now + 7200000 },
                { windowKey: 'weekly', remainingFraction: 0.9, resetAtMs: now + 3 * 86400000 }
              ]
            }
          }
        }),
        refreshing,
        cooldownRemainSec: 0
      });

      let refreshCalls = 0;
      let currentDelayMs = 180;
      let longSyncRecoveryDeltaMs = -1;
      let paneCtrl = null;

      paneCtrl = cp.createCompactRightPaneController({
        document,
        window,
        onRefreshQuota: () => {
          refreshCalls += 1;
          setTimeout(() => {
            paneCtrl.render(makeCtx(), makeQuota(0.84, true), { force: true });
          }, 25);
          setTimeout(() => {
            now = Date.now();
            const finishStart = performance.now();
            paneCtrl.render(makeCtx(), makeQuota(0.8, false), { force: true });
            const btnNow = document.querySelector('[data-testid="ag-compact-quota-refresh"]');
            if (
              currentDelayMs >= 540 &&
              btnNow &&
              btnNow.disabled &&
              btnNow.getAttribute('data-refresh-state') === 'done'
            ) {
              longSyncRecoveryDeltaMs = Number((performance.now() - finishStart).toFixed(2));
            }
          }, currentDelayMs);
        }
      });

      paneCtrl.render(makeCtx(), makeQuota(0.84, false), { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const btn = document.querySelector('[data-testid="ag-compact-quota-refresh"]');
      const lbl = btn.querySelector('[data-cp-refresh-label="true"]');
      const ico = btn.querySelector('.ag-cp-ico-refresh');
      const doneIco = btn.querySelector('.ag-cp-ico-done');

      let animStartCountFast = 0;
      const onAnimStartFast = (ev) => {
        if (ev.target === ico || btn.contains(ev.target)) animStartCountFast += 1;
      };
      btn.addEventListener('animationstart', onAnimStartFast, true);

      const baseBtnW = Number(btn.getBoundingClientRect().width.toFixed(2));
      const baseLabelText = lbl.textContent;
      const fastSamples = [];
      let doneReachedTsFast = 0;
      let idleReachedTsFast = 0;

      const clickStartFast = performance.now();
      btn.click();
      while (performance.now() - clickStartFast < 1700) {
        const tMs = Math.round(performance.now() - clickStartFast);
        const state = btn.getAttribute('data-refresh-state');
        if (state === 'done' && doneReachedTsFast === 0) {
          doneReachedTsFast = performance.now() - clickStartFast;
        }
        if (state === 'idle' && idleReachedTsFast === 0 && doneReachedTsFast > 0) {
          idleReachedTsFast = performance.now() - clickStartFast;
        }
        fastSamples.push({
          t: tMs,
          state,
          disabled: btn.disabled,
          btnW: Number(btn.getBoundingClientRect().width.toFixed(2)),
          labelText: lbl.textContent,
          hasRefreshDone: btn.classList.contains('is-refresh-done'),
          hasUiFbDone: btn.classList.contains('is-ag-refresh-done'),
          hasUiFbSpinOnce: btn.classList.contains('is-spin-once'),
          doneIconDisplay: getComputedStyle(doneIco).display,
          waapiAnimCount: (ico.getAnimations ? ico.getAnimations() : []).filter((a) => !(a instanceof CSSAnimation)).length
        });
        await new Promise((r) => setTimeout(r, 40));
      }
      btn.removeEventListener('animationstart', onAnimStartFast, true);

      currentDelayMs = 620;
      longSyncRecoveryDeltaMs = -1;
      const longSamples = [];
      btn.click();
      const clickStartLong = performance.now();
      while (performance.now() - clickStartLong < 1750) {
        longSamples.push({
          t: Math.round(performance.now() - clickStartLong),
          state: btn.getAttribute('data-refresh-state'),
          disabled: btn.disabled,
          btnW: Number(btn.getBoundingClientRect().width.toFixed(2)),
          labelText: lbl.textContent,
          hasRefreshDone: btn.classList.contains('is-refresh-done'),
          hasUiFbDone: btn.classList.contains('is-ag-refresh-done')
        });
        await new Promise((r) => setTimeout(r, 45));
      }

      const timerCountBeforeDispose = paneCtrl.getListenerStats().timerCount;
      paneCtrl.dispose();
      const timerCountAfterDispose = paneCtrl.getListenerStats().timerCount;

      return {
        selectorContainsCompactQuotaRefresh: String(AG_REFRESH_SPIN_SELECTOR || '').includes('ag-compact-quota-refresh'),
        refreshCalls,
        baseBtnW,
        baseLabelText,
        animStartCountFast,
        doneReachedTsFast: Number(doneReachedTsFast.toFixed(2)),
        idleReachedTsFast: Number(idleReachedTsFast.toFixed(2)),
        fastSamples,
        longRecoveryDeltaMs: longSyncRecoveryDeltaMs,
        longSamples,
        timerCountBeforeDispose,
        timerCountAfterDispose
      };
    })()`);

    assert.equal(report.selectorContainsCompactQuotaRefresh, false);
    assert.equal(report.refreshCalls, 2);
    assert.equal(report.baseLabelText, '刷新');
    assert.ok(
      report.doneReachedTsFast >= 500 && report.doneReachedTsFast <= 660,
      `Expected done phase right after ~540ms spin turn, got ${report.doneReachedTsFast}ms`
    );
    assert.ok(
      report.idleReachedTsFast >= 1380 && report.idleReachedTsFast <= 1620,
      `Expected idle restoration ~900ms after done phase, got ${report.idleReachedTsFast}ms`
    );

    const doneFastSamples = report.fastSamples.filter((s) => s.state === 'done');
    assert.ok(doneFastSamples.length >= 10, `Expected sustained ~900ms done phase, got ${doneFastSamples.length} samples`);
    for (const s of doneFastSamples) {
      assert.equal(s.labelText, '已刷新');
      assert.equal(s.hasRefreshDone, true);
      assert.notEqual(s.doneIconDisplay, 'none');
      assert.equal(s.disabled, true);
    }

    for (const s of report.fastSamples) {
      assert.equal(s.hasUiFbDone, false, 'ui-feedback must never attach .is-ag-refresh-done');
      assert.equal(s.hasUiFbSpinOnce, false, 'ui-feedback must never attach .is-spin-once');
      assert.equal(s.waapiAnimCount, 0, 'ui-feedback WAAPI spin must never run on quota refresh');
    }

    const postIdleFast = report.fastSamples.filter((s) => s.t >= 1580);
    assert.ok(postIdleFast.length >= 2);
    for (const s of postIdleFast) {
      assert.equal(s.state, 'idle', `Must stay idle without second spin at t=${s.t}ms`);
      assert.equal(s.labelText, '刷新');
      assert.equal(s.disabled, false, `Must stay immediately clickable at t=${s.t}ms`);
    }

    assert.ok(
      report.longRecoveryDeltaMs >= 0 && report.longRecoveryDeltaMs < 25,
      `Expected immediate (<25ms) done phase transition after 620ms refresh resolves, got ${report.longRecoveryDeltaMs}ms`
    );
    const longDoneSamples = report.longSamples.filter((s) => s.state === 'done');
    const longFinal = report.longSamples[report.longSamples.length - 1];
    assert.ok(longDoneSamples.length >= 8, 'Long refresh should also show ~900ms done phase');
    assert.equal(longFinal.state, 'idle');
    assert.equal(longFinal.labelText, '刷新');
    assert.equal(longFinal.disabled, false);

    assert.equal(report.timerCountBeforeDispose, 0);
    assert.equal(report.timerCountAfterDispose, 0);

    t.diagnostic(
      `W96-S6-3 metrics: ${JSON.stringify({
        baseBtnW: report.baseBtnW,
        doneReachedTsFast: report.doneReachedTsFast,
        idleReachedTsFast: report.idleReachedTsFast,
        longRecoveryDeltaMs: report.longRecoveryDeltaMs,
        timerCountAfterDispose: report.timerCountAfterDispose
      })}`
    );
  }
);
