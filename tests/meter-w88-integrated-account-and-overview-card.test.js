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

function parseRgbChannels(cssColor) {
  const m = String(cssColor || '').match(
    /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i
  );
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] === undefined ? 1 : Number(m[4])
    };
  }
  const sm = String(cssColor || '').match(
    /color\(\s*srgb\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)(?:\s*\/\s*([-+\d.eE]+))?\s*\)/i
  );
  if (sm) {
    return {
      r: Math.round(Number(sm[1]) * 255),
      g: Math.round(Number(sm[2]) * 255),
      b: Math.round(Number(sm[3]) * 255),
      a: sm[4] === undefined ? 1 : Number(sm[4])
    };
  }
  return null;
}

test('W88-S1-0: zero ordinary comments, Object.hasOwn hygiene, and 0 UI theme-token violations', () => {
  const w87Src = readRepoFile('tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js');
  const scannerBody = w87Src.slice(
    w87Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w87Src.indexOf('function findBrowserExecutable(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const targets = [
    'src/renderer/sidebar-account.js',
    'src/renderer/compact-right-pane.js',
    'tests/meter-w88-integrated-account-and-overview-card.test.js'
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
});

test(
  'W88-S1-1: Real Chromium verifies seamless integrated equal-width upward sidebar account expansion, live resize tracking, and compact-rail floating fallback',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w88-s1-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate } = page;

    await evaluate(readRepoFile('src/renderer/plan-page-redesign.js'));
    await evaluate(readRepoFile('src/renderer/sidebar-account.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      const styleEl = document.createElement('style');
      styleEl.textContent = ''
        + ':root {'
        + '  --ag-host-bg: #181818;'
        + '  --ag-panel-popover-bg: #323232;'
        + '  --ag-host-border: rgba(255, 255, 255, 0.08);'
        + '  --ag-host-fg: #f4f4f6;'
        + '  --ag-host-accent: #10b981;'
        + '  --ag-host-accent-fg: #ffffff;'
        + '  --ag-host-accent-border: #10b981;'
        + '  --ag-host-accent-text: #34d399;'
        + '  --ag-panel-popover-fg: #f4f4f6;'
        + '  --ag-panel-popover-fg-secondary: #c8cad2;'
        + '  --ag-panel-popover-fg-muted: #b8bcc6;'
        + '  --ag-panel-row-bg: #26262a;'
        + '}'
        + 'html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #181818; color: #f4f4f6; font-family: system-ui, sans-serif; }'
        + '#left-sidebar { position: fixed; left: 0; top: 0; width: 240px; height: 760px; padding: 8px; box-sizing: border-box; display: flex; flex-direction: column; justify-content: flex-end; background: #181818; border-right: 1px solid rgba(255, 255, 255, 0.08); }'
        + '.native-footer-slot { width: 100%; }';
      document.head.appendChild(styleEl);

      document.body.innerHTML = ''
        + '<aside id="left-sidebar" data-sidebar="sidebar">'
        + '  <div id="sidebar-footer-slot" class="native-footer-slot">'
        + '    <button id="native-settings-btn" type="button" data-testid="settings-button">Settings</button>'
        + '  </div>'
        + '</aside>';

      const labels = {
        'sidebarAccount.quickSwitch': '快捷切号',
        'sidebarAccount.profileHomeMenu': '个人用量主页',
        'sidebarAccount.refreshActive': '刷新当前账号',
        'sidebarAccount.addAccount': '添加账号',
        'accountsPage.navLabel': '账号与额度',
        'sidebarAccount.language': '语言',
        'sidebarAccount.settings': '设置',
        'sidebarAccount.triggerAria': '切换账号'
      };
      let currentTheme = 'dark';
      const ctrl = window.createSidebarAccountController({
        t: (k) => (Object.hasOwn(labels, k) ? labels[k] : k),
        getTheme: () => currentTheme,
        getState: () => ({
          lang: 'zh-CN',
          theme: currentTheme,
          accountUsageByScope: {
            'elvis.primary@example.com': {
              rolling7dApiCostUsd: 1615.4,
              totalApiCostUsd: 4820.9,
              currentCycleApiCostUsd: 1615.4
            }
          },
          accounts: [
            {
              accountId: 'acc-1',
              name: 'Elvis Chen Primary',
              email: 'elvis.primary@example.com',
              isActive: true,
              tierCode: 'ULTRA20',
              planLabel: '20x ULTRA',
              hasRefreshToken: true,
              quotaSnapshot: {
                pools: [
                  {
                    poolKey: 'gemini_main',
                    title: 'Gemini Pro',
                    buckets: [
                      { windowKey: '5h', remainingFraction: 0.84, countdownText: '3h 15m' },
                      { windowKey: 'weekly', remainingFraction: 0.67, countdownText: '4d 2h' }
                    ]
                  }
                ]
              }
            },
            {
              accountId: 'acc-2',
              name: 'Secondary Studio Account',
              email: 'secondary.workspace@example.com',
              isActive: false,
              tierCode: 'PRO',
              planLabel: 'PRO',
              hasRefreshToken: true
            }
          ]
        }),
        onSelectLanguage: () => {}
      });
      ctrl.start({ watchDom: false });
      const slot = document.getElementById('sidebar-footer-slot');
      const hostEl = ctrl.getHostElement();
      if (hostEl && hostEl.parentElement !== slot) slot.appendChild(hostEl);
      ctrl.render(true);

      const snapRect = (el) => {
        const r = el.getBoundingClientRect();
        return {
          left: Number(r.left.toFixed(2)),
          top: Number(r.top.toFixed(2)),
          right: Number(r.right.toFixed(2)),
          bottom: Number(r.bottom.toFixed(2)),
          width: Number(r.width.toFixed(2)),
          height: Number(r.height.toFixed(2))
        };
      };

      const sr = ctrl.getShadowRoot();
      const popSr = ctrl.getPopoverShadowRoot();
      const pop = popSr.getElementById('ag-sa-popover');
      const popHost = ctrl.getPopoverHostElement();
      const anchor = sr.getElementById('ag-sa-anchor');
      const row = sr.querySelector('.sa-row');
      const popRing = popSr.querySelector('.sa-pop-ring');
      const apiVal = popSr.getElementById('ag-sa-pop-api-val');
      const sidebar = document.getElementById('left-sidebar');

      ctrl.openMenu();
      await new Promise((r) => setTimeout(r, 340));

      const popCs240 = getComputedStyle(pop);
      const rowCs240 = getComputedStyle(row);
      const ringCs240 = getComputedStyle(popRing);
      const apiCs240 = getComputedStyle(apiVal);
      const snap240 = {
        popDockedClass: pop.classList.contains('is-docked'),
        popHostDockedClass: popHost.classList.contains('is-docked'),
        anchorDockedClass: anchor.classList.contains('is-docked'),
        popDockedAttr: pop.getAttribute('data-docked'),
        popHostDockedAttr: popHost.getAttribute('data-docked'),
        anchorDockedAttr: anchor.getAttribute('data-docked'),
        popRect: snapRect(pop),
        rowRect: snapRect(row),
        popBg: popCs240.backgroundColor,
        rowBg: rowCs240.backgroundColor,
        popRadius: popCs240.borderRadius,
        rowRadius: rowCs240.borderRadius,
        popBorderLeft: popCs240.borderLeftColor,
        rowBorderLeft: rowCs240.borderLeftColor,
        rowBorderBottom: rowCs240.borderBottomColor,
        rowBoxShadow: rowCs240.boxShadow,
        popBoxShadow: popCs240.boxShadow,
        popClipPath: popCs240.clipPath,
        popRingDisplay: ringCs240.display,
        apiValMaxWidth: apiCs240.maxWidth
      };

      sidebar.style.width = '300px';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
      const snap300 = {
        popDockedClass: pop.classList.contains('is-docked'),
        popRect: snapRect(pop),
        rowRect: snapRect(row),
        apiValScrollWidth: apiVal.scrollWidth,
        apiValClientWidth: apiVal.clientWidth
      };

      currentTheme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.style.setProperty('--ag-host-bg', '#f8fafc');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(15, 23, 42, 0.08)');
      window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const snapLight = {
        popBg: getComputedStyle(pop).backgroundColor,
        rowBg: getComputedStyle(row).backgroundColor
      };

      ctrl.closeMenu(false, true);
      const afterClose = {
        popDockedClass: pop.classList.contains('is-docked'),
        popHostDockedClass: popHost.classList.contains('is-docked'),
        anchorDockedClass: anchor.classList.contains('is-docked'),
        popDockedAttr: pop.getAttribute('data-docked'),
        popHostDockedAttr: popHost.getAttribute('data-docked'),
        anchorDockedAttr: anchor.getAttribute('data-docked')
      };

      currentTheme = 'dark';
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#181818');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#323232');
      sidebar.style.width = '72px';
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))));
      ctrl.openMenu();
      await new Promise((r) => setTimeout(r, 340));
      const compactSnap = {
        hostCompactAttr: hostEl.getAttribute('data-compact'),
        popDockedClass: pop.classList.contains('is-docked'),
        popHostDockedClass: popHost.classList.contains('is-docked'),
        anchorDockedClass: anchor.classList.contains('is-docked'),
        popDockedAttr: pop.getAttribute('data-docked'),
        popRadius: getComputedStyle(pop).borderRadius,
        popRect: snapRect(pop),
        rowRect: snapRect(row)
      };

      ctrl.dispose();
      return { snap240, snap300, snapLight, afterClose, compactSnap };
    })()`);

    const s240 = report.snap240;
    assert.equal(s240.popDockedClass, true, '240px expanded popover must have .is-docked');
    assert.equal(s240.popHostDockedClass, true, '240px popoverHostEl must have .is-docked');
    assert.equal(s240.anchorDockedClass, true, '240px #ag-sa-anchor must have .is-docked');
    assert.equal(s240.popDockedAttr, 'true');
    assert.equal(s240.popHostDockedAttr, 'true');
    assert.equal(s240.anchorDockedAttr, 'true');
    assert.ok(
      Math.abs(s240.popRect.bottom - s240.rowRect.top) <= 1,
      `240px docked joint must be 0px flush: popBottom=${s240.popRect.bottom}, rowTop=${s240.rowRect.top}`
    );
    assert.ok(
      Math.abs(s240.popRect.left - s240.rowRect.left) <= 1,
      `240px docked left must align: popLeft=${s240.popRect.left}, rowLeft=${s240.rowRect.left}`
    );
    assert.ok(
      Math.abs(s240.popRect.width - s240.rowRect.width) <= 1,
      `240px docked width must match .sa-row: popW=${s240.popRect.width}, rowW=${s240.rowRect.width}`
    );
    assert.equal(
      s240.popBg,
      s240.rowBg,
      `Docked surface RGB must match identically: pop=${s240.popBg}, row=${s240.rowBg}`
    );
    const darkBg = parseRgbChannels(s240.popBg);
    assert.ok(darkBg && darkBg.a === 1, `Docked surface must be 100% opaque, got ${s240.popBg}`);
    assert.equal(s240.popRadius, '12px 12px 0px 0px');
    assert.equal(s240.rowRadius, '0px 0px 12px 12px');
    assert.equal(s240.popRingDisplay, 'none');
    assert.equal(s240.rowBoxShadow, 'none');
    assert.equal(s240.rowBorderLeft, s240.popBorderLeft);
    assert.equal(s240.rowBorderBottom, s240.popBorderLeft);
    const rowBorderRgb = parseRgbChannels(s240.rowBorderLeft);
    assert.ok(
      rowBorderRgb && Math.abs(rowBorderRgb.g - rowBorderRgb.r) <= 2,
      `Docked .sa-row must not carry green accent border, got ${s240.rowBorderLeft}`
    );
    assert.equal(s240.apiValMaxWidth, 'none');
    assert.ok(
      s240.popClipPath.includes('inset('),
      `Expected clip-path bottom mask on docked popover, got ${s240.popClipPath}`
    );

    const s300 = report.snap300;
    assert.equal(s300.popDockedClass, true);
    assert.ok(
      s300.rowRect.width >= 275 && s300.popRect.width >= 275,
      `300px sidebar resize must expand past old 236px cap: popW=${s300.popRect.width}, rowW=${s300.rowRect.width}`
    );
    assert.ok(
      Math.abs(s300.popRect.width - s300.rowRect.width) <= 1,
      `300px docked width must stay 1:1 with .sa-row: popW=${s300.popRect.width}, rowW=${s300.rowRect.width}`
    );
    assert.ok(
      Math.abs(s300.popRect.left - s300.rowRect.left) <= 1,
      `300px docked left must stay aligned: popLeft=${s300.popRect.left}, rowLeft=${s300.rowRect.left}`
    );
    assert.ok(
      Math.abs(s300.popRect.bottom - s300.rowRect.top) <= 1,
      `300px docked bottom must stay flush: popBottom=${s300.popRect.bottom}, rowTop=${s300.rowRect.top}`
    );
    assert.ok(
      s300.apiValScrollWidth <= s300.apiValClientWidth + 1,
      `300px header 7D cost must not truncate: scroll=${s300.apiValScrollWidth}, client=${s300.apiValClientWidth}`
    );

    assert.equal(report.snapLight.popBg, report.snapLight.rowBg);
    const lightBg = parseRgbChannels(report.snapLight.popBg);
    assert.ok(
      lightBg && lightBg.a === 1,
      `Light docked surface must be opaque, got ${report.snapLight.popBg}`
    );

    assert.equal(report.afterClose.popDockedClass, false);
    assert.equal(report.afterClose.popHostDockedClass, false);
    assert.equal(report.afterClose.anchorDockedClass, false);
    assert.equal(report.afterClose.popDockedAttr, null);
    assert.equal(report.afterClose.popHostDockedAttr, null);
    assert.equal(report.afterClose.anchorDockedAttr, null);

    assert.equal(report.compactSnap.hostCompactAttr, 'true');
    assert.equal(report.compactSnap.popDockedClass, false);
    assert.equal(report.compactSnap.popHostDockedClass, false);
    assert.equal(report.compactSnap.anchorDockedClass, false);
    assert.equal(report.compactSnap.popDockedAttr, null);
    assert.equal(report.compactSnap.popRadius, '12px');

    t.diagnostic(
      `W88-S1-1 metrics: ${JSON.stringify({
        at240: {
          popRect: s240.popRect,
          rowRect: s240.rowRect,
          popBg: s240.popBg,
          rowBg: s240.rowBg,
          popRadius: s240.popRadius,
          rowRadius: s240.rowRadius
        },
        at300: {
          popRect: s300.popRect,
          rowRect: s300.rowRect
        },
        lightBg: report.snapLight,
        compactFloating: {
          docked: report.compactSnap.popDockedClass,
          popRadius: report.compactSnap.popRadius,
          popRect: report.compactSnap.popRect
        }
      })}`
    );
  }
);

test(
  'W88-S1-2: Real Chromium verifies inset floating rounded overview card morphology, zero duplicate toggle when native button is unpressed, and untruncated 310px founder badge footer',
  { timeout: 45000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w88-s1-2-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { evaluate } = page;

    await evaluate(readRepoFile('src/renderer/star-founder-badge.js'));
    await evaluate(readRepoFile('src/renderer/quick-issue-pr-portal.js'));
    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181a');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#28282c');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(255, 255, 255, 0.08)');
      document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-host-fg-secondary', '#c8cad2');
      document.documentElement.style.setProperty('--ag-host-fg-muted', '#9ca3af');
      document.documentElement.style.setProperty('--ag-panel-row-bg', 'rgba(255, 255, 255, 0.05)');

      const starStyle = document.createElement('style');
      starStyle.textContent = window.AGStarFounderBadge.buildStarBadgeCss();
      document.head.appendChild(starStyle);

      const portalStyle = document.createElement('style');
      portalStyle.textContent = window.AGQuickIssuePrPortal.buildQuickPortalCss();
      document.head.appendChild(portalStyle);

      document.body.style.margin = '0';
      document.body.innerHTML = ''
        + '<div id="app-shell" class="group/sidebar-wrapper flex w-full h-screen" style="display:flex;width:100vw;height:100vh;">'
        + '  <div id="split-root" data-testid="aux-pane-split" style="flex:1;display:flex;min-width:0;">'
        + '    <div id="conv-pane" data-testid="conversation-pane" style="flex:1;display:flex;flex-direction:column;min-width:0;">'
        + '      <header id="conv-hdr" data-testid="conversation-header" style="display:flex;align-items:center;justify-content:space-between;height:44px;width:100%;padding:0 12px;box-sizing:border-box;">'
        + '        <div>Session Title</div>'
        + '        <div id="pane-tb" data-testid="pane-titlebar-toolbar" style="display:flex;align-items:center;">'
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
      const zhLabels = {
        'starBadge.badge.founder': '✦ 创世铭牌 NO.{num}',
        'starBadge.card.unlockedStatus': '赛博铭牌 NO.{num}',
        'quickPortal.issueTip': '提意见 Issue',
        'quickPortal.prTip': '加功能 PR'
      };
      const tFn = (k, vars = {}) => {
        const raw = Object.hasOwn(zhLabels, k) ? zhLabels[k] : k;
        return String(raw).replace(/\\{(\\w+)\\}/g, (_, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : ''));
      };

      const ovCtrl = cp.createOverviewModeToggleController({
        document,
        window,
        enableFallbackOverviewShell: true
      });
      const paneCtrl = cp.createCompactRightPaneController({
        document,
        window,
        translate: tFn,
        getStarBadgeState: () => ({
          username: 'elvisc06',
          claimed: true,
          verified: true,
          badgeNumber: 3278,
          tier: 'founder',
          cachedStars: 4800,
          cachedAt: Date.now()
        }),
        getQuickPortalRuntimeMeta: () => ({ version: '1.2.28', runtimeMode: 'asar/compact', platform: 'Win32' })
      });

      const now = Date.now();
      const ctxModel = cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: { sessionId: 'sess-w88-card', usedTokens: 42000, usedSource: 'reported', limitTokens: 256000, modelKey: 'gemini 4 neon', recentTurns: [] },
        dbContext: { usedTokens: 42000, maxTokens: 256000, groups: [{ label: 'Chat Messages', tokens: 42000, children: [] }] }
      });
      const qModel = cp.buildCompactQuotaModel({
        lang: 'zh-CN',
        accountEmail: 'w88@example.com',
        nowMs: now,
        quotaView: {
          syncState: 'ok',
          fetchedAtMs: now - 5000,
          planTierName: 'PRO',
          activePool: { key: 'gemini', title: 'Gemini', buckets: [{ windowKey: '5h', remainingFraction: 0.85 }] }
        }
      });

      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      paneCtrl.render(ctxModel, qModel, { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const fbShell = document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID);
      const fbRect = fbShell.getBoundingClientRect();
      const fbCs = getComputedStyle(fbShell);
      const foot = fbShell.querySelector('.ag-cp-foot');
      const statusEl = foot.querySelector('[data-testid="ag-compact-quota-status"]');
      const starBtnEl = foot.querySelector('[data-testid="ag-compact-star-badge-btn"]');
      const starTextEl = starBtnEl ? starBtnEl.querySelector(':scope > span') : null;
      const starGhLogo = starBtnEl ? starBtnEl.querySelector('.ag-star-gh-logo') : null;

      const floatingCardSnap = {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        fbShellRect: {
          left: Number(fbRect.left.toFixed(2)),
          top: Number(fbRect.top.toFixed(2)),
          right: Number(fbRect.right.toFixed(2)),
          bottom: Number(fbRect.bottom.toFixed(2)),
          width: Number(fbRect.width.toFixed(2)),
          height: Number(fbRect.height.toFixed(2))
        },
        rightInset: Number((window.innerWidth - fbRect.right).toFixed(2)),
        borderRadius: fbCs.borderRadius,
        borderTopWidth: fbCs.borderTopWidth,
        borderRightWidth: fbCs.borderRightWidth,
        borderBottomWidth: fbCs.borderBottomWidth,
        borderLeftWidth: fbCs.borderLeftWidth,
        boxShadow: fbCs.boxShadow,
        backgroundColor: fbCs.backgroundColor,
        statusText: statusEl ? statusEl.textContent : '',
        statusScrollW: statusEl ? statusEl.scrollWidth : -1,
        statusClientW: statusEl ? statusEl.clientWidth : -1,
        starText: starTextEl ? starTextEl.textContent : '',
        starTitle: starBtnEl ? starBtnEl.title : '',
        starAriaLabel: starBtnEl ? (starBtnEl.getAttribute('aria-label') || '') : '',
        starLogoColor: starGhLogo ? getComputedStyle(starGhLogo).color : '',
        starScrollW: starTextEl ? starTextEl.scrollWidth : -1,
        starClientW: starTextEl ? starTextEl.clientWidth : -1,
        footSepCount: foot.querySelectorAll('.ag-cp-foot-sep').length,
        footScrollW: foot.scrollWidth,
        footClientW: foot.clientWidth,
        footHeight: Number(foot.getBoundingClientRect().height.toFixed(2))
      };

      const staleQModel = cp.buildCompactQuotaModel({
        lang: 'zh-CN',
        accountEmail: 'w88@example.com',
        nowMs: now,
        quotaView: {
          syncState: 'stale',
          fetchedAtMs: now - 14 * 60000,
          planTierName: 'ULTRA',
          activePool: {
            key: 'gemini',
            title: 'Gemini Models',
            buckets: [
              { windowKey: '5h', remainingFraction: 0.98, resetAtMs: now + (4 * 3600 + 20 * 60) * 1000 },
              { windowKey: 'weekly', remainingFraction: 0.97, resetAtMs: now + (4 * 86400 + 8 * 3600) * 1000 }
            ]
          }
        }
      });
      paneCtrl.render(ctxModel, staleQModel, { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const staleFoot = fbShell.querySelector('.ag-cp-foot');
      const staleFootRect = staleFoot.getBoundingClientRect();
      const staleStatusEl = staleFoot.querySelector('[data-testid="ag-compact-quota-status"]');
      const staleRefBtn = staleFoot.querySelector('[data-testid="ag-compact-quota-refresh"]');
      const staleStarPill = staleFoot.querySelector('.ag-cp-star-pill');
      const staleStarSpan = staleFoot.querySelector('[data-testid="ag-compact-star-badge-btn"] > span');
      const staleIssueBtn = staleFoot.querySelector('[data-testid="acv-quick-issue-btn"]');
      const stalePrBtn = staleFoot.querySelector('[data-testid="acv-quick-pr-btn"]');
      const weeklySubText = fbShell.querySelector('[data-testid="ag-compact-quota-weekly"] .ag-cp-q-sub-text');
      const weeklySubRect = weeklySubText ? weeklySubText.getBoundingClientRect() : null;
      const rectTop = (el) => (el ? Number(el.getBoundingClientRect().top.toFixed(2)) : -1);
      const staleSnap = {
        statusText: staleStatusEl ? staleStatusEl.textContent : '',
        statusTitle: staleStatusEl ? staleStatusEl.title : '',
        footSepCount: staleFoot.querySelectorAll('.ag-cp-foot-sep').length,
        footHeight: Number(staleFootRect.height.toFixed(2)),
        footTop: Number(staleFootRect.top.toFixed(2)),
        footScrollW: staleFoot.scrollWidth,
        footClientW: staleFoot.clientWidth,
        starText: staleStarSpan ? staleStarSpan.textContent : '',
        starScrollW: staleStarSpan ? staleStarSpan.scrollWidth : -1,
        starClientW: staleStarSpan ? staleStarSpan.clientWidth : -1,
        refTop: rectTop(staleRefBtn),
        starTop: rectTop(staleStarPill),
        issueTop: rectTop(staleIssueBtn),
        prTop: rectTop(stalePrBtn),
        weeklySubText: weeklySubText ? weeklySubText.textContent : '',
        weeklySubBottom: weeklySubRect ? Number(weeklySubRect.bottom.toFixed(2)) : -1,
        weeklySubHeight: weeklySubRect ? Number(weeklySubRect.height.toFixed(2)) : -1,
        weeklySubScrollH: weeklySubText ? weeklySubText.scrollHeight : -1,
        weeklySubClientH: weeklySubText ? weeklySubText.clientHeight : -1
      };

      const innerRow = document.getElementById('inner-btn-row');
      const auxBtn = document.getElementById('aux-btn');
      const nativeOvBtn = document.createElement('button');
      nativeOvBtn.id = 'native-ov-toggle';
      nativeOvBtn.setAttribute('data-testid', 'toggle-overview-panel');
      nativeOvBtn.setAttribute('aria-label', '切换概览面板');
      nativeOvBtn.setAttribute('aria-pressed', 'false');
      nativeOvBtn.style.width = '26px';
      nativeOvBtn.style.height = '26px';
      innerRow.insertBefore(nativeOvBtn, auxBtn);

      const syncUnpressed = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const unpressedNativeSnap = {
        syncMounted: Boolean(syncUnpressed.mounted),
        fallbackToggleCount: document.querySelectorAll('#' + cp.FALLBACK_OVERVIEW_TOGGLE_ID).length,
        fallbackShellPresent: Boolean(document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID))
      };

      nativeOvBtn.setAttribute('aria-pressed', 'true');
      const syncStuck = ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      const stuckNativeSnap = {
        syncMounted: Boolean(syncStuck.mounted),
        fallbackToggleCount: document.querySelectorAll('#' + cp.FALLBACK_OVERVIEW_TOGGLE_ID).length,
        fallbackShellPresent: Boolean(document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID))
      };

      ovCtrl.dispose();
      paneCtrl.dispose();
      return { floatingCardSnap, staleSnap, unpressedNativeSnap, stuckNativeSnap };
    })()`);

    const card = report.floatingCardSnap;
    assert.equal(card.fbShellRect.width, 310, 'Inset overview pane must stay 310px wide');
    assert.ok(
      Math.abs(card.rightInset - 8) <= 1,
      `Inset overview pane must be inset 8px from right edge, got ${card.rightInset}`
    );
    assert.ok(
      card.fbShellRect.top >= 46 && card.fbShellRect.top <= 52,
      `Inset overview pane must sit 4px below 44px header, got top=${card.fbShellRect.top}`
    );
    assert.equal(card.borderRadius, '12px', 'Inset overview pane must have 12px border radius');
    assert.equal(card.borderTopWidth, '1px');
    assert.equal(card.borderRightWidth, '1px');
    assert.equal(card.borderBottomWidth, '1px');
    assert.equal(card.borderLeftWidth, '1px');
    assert.ok(
      Math.abs(card.viewportHeight - card.fbShellRect.bottom - 8) <= 1,
      `Inset overview pane must span full height with 8px bottom inset (bottom=${card.fbShellRect.bottom}, vh=${card.viewportHeight})`
    );
    assert.ok(
      card.boxShadow.includes('rgba('),
      `Inset overview pane must retain subtle shadow, got ${card.boxShadow}`
    );

    assert.equal(card.statusText, '刚刚更新');
    assert.ok(
      card.statusScrollW <= card.statusClientW + 1,
      `Compact quota timestamp must not truncate: scrollW=${card.statusScrollW}, clientW=${card.statusClientW}`
    );
    assert.equal(card.starText, 'NO.3278');
    assert.ok(
      card.starTitle.includes('创世铭牌') && card.starAriaLabel.includes('NO.3278'),
      `Tooltip and aria-label must preserve full badge info: title=${card.starTitle}, aria=${card.starAriaLabel}`
    );
    assert.equal(
      card.starLogoColor,
      'rgb(245, 196, 81)',
      `Founder badge GitHub icon must be golden #f5c451, got ${card.starLogoColor}`
    );
    assert.equal(card.footSepCount, 0, 'Footer must not render a stray middot before refresh');
    assert.ok(
      card.starScrollW <= card.starClientW + 1,
      `Founder badge NO.3278 must not truncate: scrollW=${card.starScrollW}, clientW=${card.starClientW}`
    );
    assert.ok(
      card.footScrollW <= card.footClientW + 1,
      `Footer must not overflow horizontally: scrollW=${card.footScrollW}, clientW=${card.footClientW}`
    );

    const stale = report.staleSnap;
    assert.equal(
      stale.footSepCount,
      0,
      'Stale footer must have zero middot separators before refresh'
    );
    assert.equal(stale.starText, 'NO.3278');
    assert.ok(
      stale.statusText.includes('数据陈旧') && stale.statusTitle === stale.statusText,
      `Stale status text and title must match: text=${stale.statusText}, title=${stale.statusTitle}`
    );
    assert.ok(
      stale.footHeight <= 36,
      `Stale footer must stay strictly on one row (<=36px), got ${stale.footHeight}`
    );
    assert.ok(
      stale.footScrollW <= stale.footClientW + 1,
      `Stale footer must not overflow horizontally: scrollW=${stale.footScrollW}, clientW=${stale.footClientW}`
    );
    assert.ok(
      stale.starScrollW <= stale.starClientW + 1,
      `Stale footer NO.3278 badge must not truncate: scrollW=${stale.starScrollW}, clientW=${stale.starClientW}`
    );
    assert.ok(
      Math.abs(stale.refTop - stale.starTop) <= 2 &&
        Math.abs(stale.starTop - stale.issueTop) <= 2 &&
        Math.abs(stale.issueTop - stale.prTop) <= 2,
      `All stale footer controls must stay vertically aligned on one row: ${JSON.stringify({
        refTop: stale.refTop,
        starTop: stale.starTop,
        issueTop: stale.issueTop,
        prTop: stale.prTop
      })}`
    );
    assert.ok(
      stale.weeklySubText.includes('重置') && stale.weeklySubHeight >= 13,
      `7D reset text must render unclipped height >=13px: ${JSON.stringify(stale)}`
    );
    assert.ok(
      stale.weeklySubScrollH <= stale.weeklySubClientH + 1,
      `7D reset text must not clip vertically: scrollH=${stale.weeklySubScrollH}, clientH=${stale.weeklySubClientH}`
    );
    assert.ok(
      stale.weeklySubBottom <= stale.footTop - 1,
      `7D reset text must sit cleanly above footer divider: subBottom=${stale.weeklySubBottom}, footTop=${stale.footTop}`
    );

    assert.equal(report.unpressedNativeSnap.syncMounted, true);
    assert.equal(
      report.unpressedNativeSnap.fallbackToggleCount,
      0,
      'Unpressed native toggle-overview-panel must NEVER trigger a duplicate fallback toggle button'
    );
    assert.equal(
      report.unpressedNativeSnap.fallbackShellPresent,
      false,
      'Unpressed native toggle-overview-panel must NEVER mount fallback shell'
    );

    assert.equal(report.stuckNativeSnap.syncMounted, true);
    assert.equal(
      report.stuckNativeSnap.fallbackToggleCount,
      1,
      'Stuck pressed native toggle-overview-panel with 0px panel must still mount fallback toggle'
    );
    assert.equal(report.stuckNativeSnap.fallbackShellPresent, true);

    t.diagnostic(
      `W88-S1-2 metrics: ${JSON.stringify({
        viewport: { width: card.viewportWidth, height: card.viewportHeight },
        fbShellRect: card.fbShellRect,
        rightInset: card.rightInset,
        borderRadius: card.borderRadius,
        backgroundColor: card.backgroundColor,
        footer: {
          statusText: card.statusText,
          statusScrollW: card.statusScrollW,
          statusClientW: card.statusClientW,
          starText: card.starText,
          starScrollW: card.starScrollW,
          starClientW: card.starClientW,
          footHeight: card.footHeight
        },
        unpressedNativeSnap: report.unpressedNativeSnap,
        stuckNativeSnap: report.stuckNativeSnap
      })}`
    );
  }
);
