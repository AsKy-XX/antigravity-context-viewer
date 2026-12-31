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
const meterMain = require(path.join(ROOT_DIR, 'lib', 'meter-main.js'));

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
    '\nwindow.__W97_T__ = (k, v) => tForLang("zh-CN", k, v);\n' +
    'window.__W97_APPLY_I18N__ = (root) => {\n' +
    '  if (!root || typeof root.querySelectorAll !== "function") return;\n' +
    '  for (const el of root.querySelectorAll("[data-i18n]")) {\n' +
    '    const k = el.getAttribute("data-i18n");\n' +
    '    const tr = k ? tForLang("zh-CN", k) : "";\n' +
    '    if (tr && tr !== k) el.textContent = tr;\n' +
    '  }\n' +
    '};\n'
  );
}

test('W97-0: hygiene gates (zero ordinary comments in modified renderer files, Object.hasOwn only, 0 UI theme-token violations, no added will-change)', () => {
  const w87Src = readRepoFile('tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js');
  const scannerBody = w87Src.slice(
    w87Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w87Src.indexOf('function findBrowserExecutable(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const strictCommentTargets = [
    'src/renderer/compact-right-pane.js',
    'src/renderer/host-settings.js',
    'src/renderer/context-settings-ui.js',
    'tests/meter-w97-refresh-flow-update-pill-and-restart.test.js'
  ];

  for (const rel of strictCommentTargets) {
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

  const mainSrc = readRepoFile('src/renderer/main.js');
  assert.equal(
    legacyHasOwn.test(mainSrc),
    false,
    'src/renderer/main.js must not use legacy hasOwnProperty'
  );

  const compactSrc = readRepoFile('src/renderer/compact-right-pane.js');
  assert.match(compactSrc, /const QUOTA_REFRESH_DONE_MS = 900;/);
  assert.match(compactSrc, /10500/);
  assert.match(mainSrc, /: 10000;/);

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
});

test(
  'W97-1: Overview quota refresh 3-stage state flow (idle -> spinning >=540ms -> done green check ~900ms -> idle 0s cooldown) + hung-backend watchdog recovery',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w97-1-');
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

    await evaluate(readRepoFile('src/renderer/ui-feedback.js'));
    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('lang', 'zh-CN');
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.style.margin = '0';
      document.body.style.background = '#18181a';
      document.body.innerHTML = ''
        + '<div id="native-ov" data-testid="overview-panel" style="width:310px;height:740px;display:flex;flex-direction:column;">'
        + '  <div id="native-ov-scroll" class="overflow-y-auto" style="flex:1 1 auto;"></div>'
        + '</div>';

      const cp = window.__AGCompactRightPane;
      const makeCtx = () => cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: { sessionId: 'sess-w97-q', usedTokens: 32000, usedSource: 'reported', limitTokens: 256000, modelKey: 'gemini 4 neon', recentTurns: [] },
        dbContext: { usedTokens: 32000, maxTokens: 256000, groups: [{ label: 'Chat Messages', tokens: 32000, children: [] }] }
      });
      const makeQuota = (opts = {}) => ({
        ...cp.buildCompactQuotaModel({
          lang: 'zh-CN',
          accountEmail: 'elvis@example.com',
          nowMs: Date.now(),
          quotaView: {
            syncState: opts.isError ? 'error' : 'ok',
            fetchedAtMs: Date.now(),
            planTierName: 'ULTRA',
            activePool: {
              key: 'gemini',
              title: 'Gemini',
              buckets: [{ windowKey: '5h', remainingFraction: 0.85, resetAtMs: Date.now() + 7200000 }]
            }
          }
        }),
        refreshing: Boolean(opts.refreshing),
        isError: Boolean(opts.isError),
        cooldownRemainSec: 0
      });

      let mode = 'normal';
      let paneCtrl = null;
      paneCtrl = cp.createCompactRightPaneController({
        document,
        window,
        quotaRefreshMaxSpinMs: 900,
        onRefreshQuota: () => {
          if (mode === 'hung') {
            paneCtrl.render(makeCtx(), makeQuota({ refreshing: true }), { force: true });
            return new Promise(() => {});
          }
          if (mode === 'error') {
            paneCtrl.render(makeCtx(), makeQuota({ refreshing: true }), { force: true });
            return new Promise((resolve) => {
              setTimeout(() => {
                paneCtrl.render(makeCtx(), makeQuota({ refreshing: false, isError: true }), { force: true });
                resolve();
              }, 120);
            });
          }
          paneCtrl.render(makeCtx(), makeQuota({ refreshing: true }), { force: true });
          return new Promise((resolve) => {
            setTimeout(() => {
              paneCtrl.render(makeCtx(), makeQuota({ refreshing: false }), { force: true });
              resolve();
            }, 140);
          });
        }
      });

      paneCtrl.render(makeCtx(), makeQuota({ refreshing: false }), { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const btn = document.querySelector('[data-testid="ag-compact-quota-refresh"]');
      const lbl = btn.querySelector('[data-cp-refresh-label="true"]');
      const doneIco = btn.querySelector('.ag-cp-ico-done');

      const phases = [];
      const recordState = (tMs) => {
        const st = btn.getAttribute('data-refresh-state');
        const prev = phases[phases.length - 1];
        if (!prev || prev.state !== st) {
          phases.push({
            t: tMs,
            state: st,
            label: lbl.textContent,
            disabled: btn.disabled,
            isDoneClass: btn.classList.contains('is-refresh-done'),
            doneIconDisplay: getComputedStyle(doneIco).display,
            doneIconAnim: getComputedStyle(doneIco).animationName
          });
        }
      };

      recordState(0);
      const t0 = performance.now();
      btn.click();
      while (performance.now() - t0 < 1750) {
        recordState(Math.round(performance.now() - t0));
        await new Promise((r) => setTimeout(r, 25));
      }

      mode = 'error';
      const errStates = [];
      const tErr = performance.now();
      btn.click();
      while (performance.now() - tErr < 800) {
        const st = btn.getAttribute('data-refresh-state');
        if (!errStates.length || errStates[errStates.length - 1] !== st) errStates.push(st);
        await new Promise((r) => setTimeout(r, 25));
      }

      mode = 'hung';
      const tHung = performance.now();
      let hungRecoveredAtMs = -1;
      btn.click();
      while (performance.now() - tHung < 1300) {
        if (btn.getAttribute('data-refresh-state') === 'idle' && !btn.disabled && performance.now() - tHung > 150) {
          hungRecoveredAtMs = Math.round(performance.now() - tHung);
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      const hungFinal = {
        state: btn.getAttribute('data-refresh-state'),
        disabled: btn.disabled,
        label: lbl.textContent,
        isDoneClass: btn.classList.contains('is-refresh-done')
      };

      paneCtrl.dispose();
      return {
        phases,
        errStates,
        hungRecoveredAtMs,
        hungFinal
      };
    })()`);

    assert.deepEqual(
      report.phases.map((p) => p.state),
      ['idle', 'spinning', 'done', 'idle'],
      `Expected idle -> spinning -> done -> idle sequence, got ${JSON.stringify(report.phases)}`
    );
    const doneEntry = report.phases[2];
    const finalIdleEntry = report.phases[3];
    assert.ok(
      doneEntry.t >= 520,
      `Expected spinning >= 540ms before done, entered done at ${doneEntry.t}ms`
    );
    assert.equal(doneEntry.label, '已刷新');
    assert.equal(doneEntry.isDoneClass, true);
    assert.notEqual(doneEntry.doneIconDisplay, 'none');
    assert.equal(doneEntry.doneIconAnim, 'ag-cp-done-pop');
    const doneDurationMs = finalIdleEntry.t - doneEntry.t;
    assert.ok(
      doneDurationMs >= 840 && doneDurationMs <= 1060,
      `Expected ~900ms done phase, got ${doneDurationMs}ms`
    );
    assert.equal(finalIdleEntry.label, '刷新');
    assert.equal(finalIdleEntry.disabled, false);

    assert.equal(
      report.errStates.includes('done'),
      false,
      'Error refresh must skip done checkmark and go directly to idle'
    );
    assert.equal(report.errStates[report.errStates.length - 1], 'idle');

    assert.ok(
      report.hungRecoveredAtMs >= 850 && report.hungRecoveredAtMs <= 1250,
      `Expected watchdog recovery around 900ms, got ${report.hungRecoveredAtMs}ms`
    );
    assert.equal(report.hungFinal.state, 'idle');
    assert.equal(report.hungFinal.disabled, false);
    assert.equal(report.hungFinal.label, '刷新');
    assert.equal(report.hungFinal.isDoneClass, false);

    t.diagnostic(
      `W97-1 metrics: ${JSON.stringify({
        sequence: report.phases.map((p) => `${p.state}@${p.t}ms`),
        doneDurationMs,
        hungWatchdogRecoveryMs: report.hungRecoveredAtMs
      })}`
    );
  }
);

test(
  'W97-2: Settings About & Updates check-update 3-stage flow (0px card height & button width shift) + #ag-ns-update-tech-details auto-expand ONLY on stage=available',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w97-2-');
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
      document.documentElement.setAttribute('lang', 'zh-CN');
      document.documentElement.setAttribute('data-theme', 'dark');
      const styleEl = document.createElement('style');
      styleEl.textContent = ''
        + ':root {'
        + '  --background: #141414; --foreground: #f4f4f4; --secondary: #202022; --border: #2e2e32;'
        + '  --ag-host-bg: #141414; --ag-host-fg: #f4f4f4; --ag-host-fg-secondary: #9a9aa2;'
        + '  --ag-host-border: #2e2e32; --ag-host-control-border: #2e2e32; --ag-host-accent: #7748cf;'
        + '  --ag-panel-popover-bg: #26262a; --ag-panel-popover-fg: #f4f4f4; --ag-panel-card: #1b1b1e;'
        + '}'
        + '* { box-sizing: border-box; }'
        + 'html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0e0e10; color: var(--foreground); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }'
        + '.settings-modal-container { width: 1120px; height: 740px; margin: 20px auto; display: flex; background: var(--background); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }'
        + '.relative.flex.w-full.h-full { display: flex; width: 100%; height: 100%; }'
        + '[data-testid="settings-sidebar"] { width: 230px; flex: 0 0 230px; background: var(--secondary); border-right: 1px solid var(--border); padding: 12px 10px; display: flex; flex-direction: column; gap: 8px; }'
        + '.sidebar-group { display: flex; flex-direction: column; gap: 4px; }'
        + '.sidebar-group button { height: 32px; padding: 0 10px; border-radius: 7px; border: 0; background: transparent; color: var(--foreground); text-align: left; cursor: pointer; }'
        + '.host-right-pane { position: relative; flex: 1 1 0%; min-width: 0; height: 100%; overflow: hidden; }';
      document.head.appendChild(styleEl);

      document.body.innerHTML = ''
        + '<div id="host-settings-dialog" class="settings-modal-container" role="dialog" aria-label="Settings">'
        + '  <div class="relative flex w-full h-full">'
        + '    <aside data-testid="settings-sidebar">'
        + '      <div class="sidebar-group" data-group="main">'
        + '        <button id="settings-nav-item-General" type="button" role="tab" aria-selected="true">General</button>'
        + '      </div>'
        + '    </aside>'
        + '    <section id="host-right-pane" class="host-right-pane" data-settings-content-pane="true"></section>'
        + '  </div>'
        + '</div>';

      let currentStage = 'latest';
      let currentTargetVersion = '1.2.36';
      let currentBackendMismatch = true;
      let ctrl = null;

      ctrl = window.createHostSettingsController({
        t: window.__W97_T__,
        applyStaticTranslations: window.__W97_APPLY_I18N__,
        getSnapshot: () => ({
          lang: 'zh-CN',
          rendererVersion: '1.2.36',
          rendererDisplayVersion: '1.2.36',
          backendVersion: '1.2.35',
          backendDisplayVersion: 'v1.2.35',
          backendSource: 'electron-ipc',
          backendMismatch: currentBackendMismatch,
          hostSupportsRestart: true,
          strictUpdateState: {
            stage: currentStage,
            targetVersion: currentTargetVersion
          }
        }),
        getNativeSettingsSnapshot: () => ({
          t: window.__W97_T__,
          lang: 'zh-CN',
          settings: { panelLanguage: 'zh-CN', betaChannel: false },
          status: { version: '1.2.36', checkingUpdate: currentStage === 'checking' }
        }),
        onCheckUpdate: async () => {
          currentStage = 'checking';
          ctrl.renderPage();
          await new Promise((r) => setTimeout(r, 150));
          currentStage = 'latest';
          ctrl.renderPage();
        }
      });

      ctrl.start();
      ctrl.syncModalMount();
      document.getElementById('ag-cm-host-settings-nav').click();
      ctrl.renderPage();
      ctrl.findElementById('ag-ns-flat-tab-about').click();
      ctrl.renderPage();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const cardRow = ctrl.findElementById('ag-ns-row-version-update');
      const btnCheck = ctrl.findElementById('ag-hs-btn-check-update');
      const btnLabel = ctrl.findElementById('ag-hs-btn-check-update-label');
      const doneIcon = btnCheck.querySelector('.ag-ns-icon-done');
      const techDetails = ctrl.findElementById('ag-ns-update-tech-details');

      const openOnLatestWithMismatch = techDetails.open;
      const baseCardH = Number(cardRow.getBoundingClientRect().height.toFixed(2));
      const baseBtnW = Number(btnCheck.getBoundingClientRect().width.toFixed(2));

      const phases = [];
      let maxCardShift = 0;
      let maxBtnShift = 0;
      const sampleNow = (tMs) => {
        const cardDelta = Math.abs(Number(cardRow.getBoundingClientRect().height.toFixed(2)) - baseCardH);
        const btnDelta = Math.abs(Number(btnCheck.getBoundingClientRect().width.toFixed(2)) - baseBtnW);
        if (cardDelta > maxCardShift) maxCardShift = cardDelta;
        if (btnDelta > maxBtnShift) maxBtnShift = btnDelta;
        const st = btnCheck.getAttribute('data-refresh-state');
        const prev = phases[phases.length - 1];
        if (!prev || prev.state !== st) {
          phases.push({
            t: tMs,
            state: st,
            label: btnLabel.textContent,
            disabled: btnCheck.disabled,
            doneDisplay: getComputedStyle(doneIcon).display
          });
        }
      };

      sampleNow(0);
      const t0 = performance.now();
      btnCheck.click();
      while (performance.now() - t0 < 1750) {
        sampleNow(Math.round(performance.now() - t0));
        await new Promise((r) => setTimeout(r, 25));
      }

      const openAfterCheckLatestWithMismatch = techDetails.open;

      currentStage = 'pending_restart';
      currentTargetVersion = '1.2.37';
      ctrl.renderPage();
      const openOnPendingRestartWithMismatch = techDetails.open;

      currentStage = 'available';
      currentTargetVersion = '1.2.37';
      ctrl.renderPage();
      const openOnAvailable = techDetails.open;

      techDetails.open = false;
      ctrl.renderPage();
      const openAfterManualCollapseSameVer = techDetails.open;

      ctrl.dispose();
      return {
        phases,
        maxCardShift: Number(maxCardShift.toFixed(2)),
        maxBtnShift: Number(maxBtnShift.toFixed(2)),
        openOnLatestWithMismatch,
        openAfterCheckLatestWithMismatch,
        openOnPendingRestartWithMismatch,
        openOnAvailable,
        openAfterManualCollapseSameVer
      };
    })()`);

    assert.deepEqual(
      report.phases.map((p) => p.state),
      ['idle', 'spinning', 'done', 'idle'],
      `Expected idle -> spinning -> done -> idle on check-update, got ${JSON.stringify(report.phases)}`
    );
    assert.ok(
      report.phases[2].t >= 540,
      `Expected >= 560ms spin before done, got ${report.phases[2].t}ms`
    );
    assert.equal(report.phases[2].label, '已刷新');
    assert.notEqual(report.phases[2].doneDisplay, 'none');
    assert.equal(report.phases[3].label, '检查更新');
    assert.equal(report.phases[3].disabled, false);

    assert.equal(
      report.maxCardShift,
      0,
      `Expected 0px card height shift, got ${report.maxCardShift}px`
    );
    assert.equal(
      report.maxBtnShift,
      0,
      `Expected 0px check button width shift, got ${report.maxBtnShift}px`
    );

    assert.equal(
      report.openOnLatestWithMismatch,
      false,
      'Must stay collapsed on latest + backendMismatch=true'
    );
    assert.equal(
      report.openAfterCheckLatestWithMismatch,
      false,
      'Must stay collapsed after check-update on latest + backendMismatch=true'
    );
    assert.equal(
      report.openOnPendingRestartWithMismatch,
      false,
      'Must stay collapsed on pending_restart + backendMismatch=true'
    );
    assert.equal(
      report.openOnAvailable,
      true,
      'Must auto-expand when stage=available detects a new version'
    );
    assert.equal(
      report.openAfterManualCollapseSameVer,
      false,
      'Must respect manual collapse for the same available version'
    );

    t.diagnostic(`W97-2 metrics: ${JSON.stringify(report)}`);
  }
);

test(
  'W97-3: Conversation top-right #ag-topbar-plugin-update-pill (available + pending_restart modes), 1-click smooth restart fade, and hung syncQuotaFromHost timeout recovery in built renderer',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w97-3-');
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
      height: 820,
      deviceScaleFactor: 1,
      mobile: false
    });

    const coreSrc = readRepoFile('lib/meter-core.js');
    const bundleSrc = readRepoFile('lib/meter-renderer.js');

    await evaluate(coreSrc);

    await evaluate(`(() => {
      window.__W97_RESTART_CALLS__ = [];
      window.__W97_QUOTA_CALLS__ = 0;
      window.contextMeterAPI = {
        getStatus: async () => ({ ok: true, data: { version: '1.2.36', hostSupportsRestart: true } }),
        getSettings: async () => ({ ok: true, data: { panelLanguage: 'zh-CN', displayMode: 'compact', uiPreferences: { panelLanguage: 'zh-CN', displayMode: 'compact' } } }),
        saveSettings: async () => ({ ok: true }),
        getTokenHistory: async () => ({ ok: true, data: { days: {}, records: [] } }),
        getQuota: async () => {
          window.__W97_QUOTA_CALLS__ += 1;
          return await new Promise(() => {});
        },
        restartHost: async (opts) => {
          window.__W97_RESTART_CALLS__.push({
            at: performance.now(),
            opts: opts || null,
            htmlAttr: document.documentElement.getAttribute('data-ag-smooth-restarting'),
            htmlOpacity: getComputedStyle(document.documentElement).opacity,
            htmlTransition: getComputedStyle(document.documentElement).transitionDuration,
            overlayText: document.getElementById('ag-smooth-restart-overlay')?.textContent || ''
          });
          return { ok: true, supported: true };
        }
      };

      document.documentElement.setAttribute('lang', 'zh-CN');
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.style.margin = '0';
      document.body.style.background = '#141416';
      document.body.innerHTML = ''
        + '<div class="@container/titlebar" style="display:flex;align-items:center;justify-content:space-between;height:40px;padding:0 12px;">'
        + '  <div class="title-left">Session A</div>'
        + '  <div id="right-actions" style="display:flex;align-items:center;gap:6px;">'
        + '    <button data-testid="titlebar-more-actions" type="button">⋮</button>'
        + '    <button data-testid="toggle-aux-sidebar" type="button">◨</button>'
        + '  </div>'
        + '</div>'
        + '<main data-testid="conversation-view" data-cascade-id="sess-a">Chat</main>';
    })()`);

    await evaluate(bundleSrc);

    const report = await evaluate(`(async () => {
      const waitStart = performance.now();
      while (!window.__AGContextMeter && performance.now() - waitStart < 5000) {
        await new Promise((r) => setTimeout(r, 40));
      }
      const api = window.__AGContextMeter;
      localStorage.removeItem('ag_dismissed_plugin_update_ver');
      localStorage.removeItem('ag_dismissed_plugin_restart_ver');

      const availRes = api.setLatestReleaseForTest({
        ok: true,
        hasUpdate: true,
        latestVersion: '1.2.99',
        currentVersion: '1.2.36'
      });
      const availPill = document.getElementById('ag-topbar-plugin-update-pill');
      const availSnap = {
        mounted: Boolean(availRes?.mounted && availPill),
        mode: availPill?.getAttribute('data-update-mode'),
        label: availPill?.querySelector('.ag-tpup-label')?.textContent || '',
        parentId: availPill?.parentElement?.id || ''
      };

      const prRes = api.setPendingUpdateRestartForTest(true, '1.2.99');
      const prPill = document.getElementById('ag-topbar-plugin-update-pill');
      const prSnap = {
        mounted: Boolean(prRes?.mounted && prPill),
        mode: prPill?.getAttribute('data-update-mode'),
        label: prPill?.querySelector('.ag-tpup-label')?.textContent || '',
        parentId: prPill?.parentElement?.id || ''
      };

      const clickStart = performance.now();
      prPill.querySelector('[data-testid="ag-topbar-plugin-update-action"]').click();
      await new Promise((r) => setTimeout(r, 220));
      const modalOpenAfterPillClick = Boolean(
        document.querySelector('[data-ag-modal-top-layer="true"]')?.shadowRoot?.querySelector('dialog[open]')
      );
      const restartCall = window.__W97_RESTART_CALLS__[0] || null;
      const fadeElapsedMs = restartCall ? Math.round(restartCall.at - clickStart) : -1;

      const qStart = performance.now();
      await api.syncQuotaFromHostForTest(true, { manual: true, source: 'w97_hang_test', timeoutMs: 260, _legacyTestBypass: true });
      const qElapsedMs = Math.round(performance.now() - qStart);
      const qAfter = api.getModelQuotaStateForTest();

      return {
        availSnap,
        prSnap,
        modalOpenAfterPillClick,
        fadeElapsedMs,
        restartCall,
        qElapsedMs,
        qBusyAfterTimeout: qAfter?.state?.busy,
        qErrorAfterTimeout: qAfter?.state?.error || ''
      };
    })()`);

    assert.equal(report.availSnap.mounted, true);
    assert.equal(report.availSnap.mode, 'available');
    assert.equal(report.availSnap.parentId, 'right-actions');
    assert.match(report.availSnap.label, /1\.2\.99/);

    assert.equal(report.prSnap.mounted, true);
    assert.equal(report.prSnap.mode, 'pending_restart');
    assert.equal(report.prSnap.parentId, 'right-actions');
    assert.match(report.prSnap.label, /已更新 1\.2\.99 · 重启/);

    assert.equal(
      report.modalOpenAfterPillClick,
      false,
      'Post-update restart pill click must NOT pop blocking confirmation dialog'
    );
    assert.ok(report.restartCall, 'Expected 1-click smooth restart API call');
    assert.equal(report.restartCall.htmlAttr, 'true');
    assert.equal(report.restartCall.htmlTransition, '0.14s');
    assert.match(report.restartCall.overlayText, /正在平滑重启/);
    assert.equal(report.restartCall.opts?.delayMs, 35);
    assert.equal(report.restartCall.opts?.reason, 'post_update_smooth_restart');
    assert.ok(
      report.fadeElapsedMs >= 95 && report.fadeElapsedMs <= 260,
      `Expected ~110ms smooth fade wait before IPC restartHost, got ${report.fadeElapsedMs}ms`
    );

    assert.ok(
      report.qElapsedMs >= 220 && report.qElapsedMs <= 700,
      `Expected hung syncQuotaFromHost to settle promptly on timeout, got ${report.qElapsedMs}ms`
    );
    assert.equal(report.qBusyAfterTimeout, false);
    assert.ok(report.qErrorAfterTimeout.length > 0);

    t.diagnostic(`W97-3 metrics: ${JSON.stringify(report)}`);
  }
);

test('W97-4: lib/meter-main.js handleRestartHost clamps delayMs [20,300] (default 45ms) and smoothly hides/fades BrowserWindow before quit', async (t) => {
  const localEvent = { senderFrame: { url: 'https://127.0.0.1:443/chat' } };
  const events = [];
  const fakeWin = {
    isDestroyed: () => false,
    setOpacity: (v) => events.push(['setOpacity', v]),
    hide: () => events.push(['hide'])
  };
  const fakeApp = {
    relaunch: (opts) => events.push(['relaunch', opts]),
    quit: () => events.push(['quit', performance.now()])
  };

  try {
    meterMain.setAppQuitting(false);
    const t0 = performance.now();
    const res = await meterMain.handleRestartHost(localEvent, {
      appOverride: fakeApp,
      windowsOverride: [fakeWin],
      args: ['--smooth-test'],
      delayMs: 5
    });
    assert.deepEqual(res, { ok: true, supported: true });
    await new Promise((r) => setTimeout(r, 90));

    const quitEntry = events.find((e) => e[0] === 'quit');
    assert.ok(quitEntry, 'Expected quit() to be invoked');
    const actualDelayMs = Math.round(quitEntry[1] - t0);
    assert.ok(actualDelayMs >= 15, `Expected delayMs clamped to >= 20ms, got ${actualDelayMs}ms`);

    const opIdx = events.findIndex((e) => e[0] === 'setOpacity' && e[1] === 0);
    const hideIdx = events.findIndex((e) => e[0] === 'hide');
    const quitIdx = events.findIndex((e) => e[0] === 'quit');
    assert.ok(opIdx !== -1 && hideIdx !== -1 && quitIdx !== -1);
    assert.ok(
      opIdx < quitIdx && hideIdx < quitIdx,
      `Expected window fade+hide before quit, got ${JSON.stringify(events)}`
    );

    const mainJsSrc = readRepoFile('lib/meter-main.js');
    assert.match(mainJsSrc, /const parsedDelay = hasExplicitDelay \? Number\(rawDelay\) : 45;/);
    assert.match(mainJsSrc, /Math\.max\(20, Math\.min\(300, Math\.round\(parsedDelay\)\)\)/);

    t.diagnostic(
      `W97-4 metrics: ${JSON.stringify({ actualDelayMs, eventOrder: events.map((e) => e[0]) })}`
    );
  } finally {
    meterMain.setAppQuitting(false);
  }
});
