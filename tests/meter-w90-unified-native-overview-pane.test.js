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

test('W90-0: zero ordinary comments, Object.hasOwn hygiene, and 0 UI theme-token violations', () => {
  const w87Src = readRepoFile('tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js');
  const scannerBody = w87Src.slice(
    w87Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w87Src.indexOf('function findBrowserExecutable(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const targets = [
    'src/renderer/compact-right-pane.js',
    'tests/meter-w86-fallback-overview-and-live-source.test.js',
    'tests/meter-w88-integrated-account-and-overview-card.test.js',
    'tests/meter-w90-unified-native-overview-pane.test.js'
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

  const diffReport = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
});

test(
  'W90-1: Real Chromium verifies native-parity fallback Overview icon, full-height inset pane, action rows, nav capsule left-shift, and unclipped footer clearance in both fallback and native Overview panels',
  { timeout: 60000 },
  async (t) => {
    const homeDir = makeTempDir('acv-w90-s2-1-');
    t.after(() => {
      try {
        fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
      } catch {}
    });

    const page = await openTestBrowser(t, homeDir);
    if (!page) return;
    const { cdp, evaluate } = page;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/star-founder-badge.js'));
    await evaluate(readRepoFile('src/renderer/quick-issue-pr-portal.js'));
    await evaluate(readRepoFile('src/renderer/compact-right-pane.js'));
    await evaluate(readRepoFile('src/renderer/command-palette-and-nav.js'));

    const report = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181a');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#323232');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(255, 255, 255, 0.08)');
      document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f6');
      document.documentElement.style.setProperty('--ag-host-fg-secondary', '#c8cad2');
      document.documentElement.style.setProperty('--ag-host-fg-muted', '#8e8e96');
      document.documentElement.style.setProperty('--ag-panel-row-bg', 'rgba(255, 255, 255, 0.05)');

      const starStyle = document.createElement('style');
      starStyle.textContent = window.AGStarFounderBadge.buildStarBadgeCss();
      document.head.appendChild(starStyle);

      const portalStyle = document.createElement('style');
      portalStyle.textContent = window.AGQuickIssuePrPortal.buildQuickPortalCss();
      document.head.appendChild(portalStyle);

      document.body.style.margin = '0';
      document.body.style.background = '#18181a';
      document.body.innerHTML = ''
        + '<div id="app-shell" class="group/sidebar-wrapper flex w-full h-screen" style="display:flex;width:100vw;height:100vh;overflow:hidden;">'
        + '  <aside id="left-sidebar" data-sidebar="sidebar" style="width:210px;flex:0 0 210px;display:flex;flex-direction:column;gap:6px;padding:8px;box-sizing:border-box;">'
        + '    <button id="ag-sidebar-skills-btn" type="button">技能与插件</button>'
        + '    <button data-testid="plugins-button" type="button">插件</button>'
        + '  </aside>'
        + '  <div id="split-root" data-testid="aux-pane-split" style="flex:1;display:flex;min-width:0;position:relative;">'
        + '    <div id="conv-pane" data-testid="conversation-pane" style="flex:1;display:flex;flex-direction:column;min-width:0;">'
        + '      <header id="conv-hdr" data-testid="conversation-header" style="display:flex;align-items:center;justify-content:space-between;height:44px;width:100%;padding:0 12px;box-sizing:border-box;">'
        + '        <div>UU 远程麦克风排查</div>'
        + '        <div id="pane-tb" data-testid="pane-titlebar-toolbar" style="display:flex;align-items:center;gap:4px;">'
        + '          <button id="ag-topbar-storage-btn" data-testid="ag-topbar-storage-btn" type="button">4.3 MB</button>'
        + '          <div id="inner-btn-row" class="flex items-center gap-1" style="display:flex;align-items:center;gap:4px;">'
        + '            <button id="more-btn" data-testid="titlebar-more-actions" type="button" aria-label="More Actions" style="width:26px;height:26px;">⋮</button>'
        + '            <button id="aux-btn" data-testid="toggle-aux-sidebar" type="button" aria-label="显示/隐藏侧边栏" style="width:26px;height:26px;">◫</button>'
        + '          </div>'
        + '        </div>'
        + '      </header>'
        + '      <main id="conv-view" data-testid="conversation-view" style="flex:1;overflow-y:auto;padding:16px 24px;box-sizing:border-box;">'
        + '        <div data-testid="user-message" style="max-width:680px;margin:16px auto;">请排查 UU 远程麦克风无法使用问题</div>'
        + '        <div data-testid="agent-response" style="max-width:680px;margin:16px auto;height:360px;">已检查驱动与通道状态</div>'
        + '        <div data-testid="user-message" style="max-width:680px;margin:16px auto;">继续检查权限设置</div>'
        + '        <div data-testid="agent-response" style="max-width:680px;margin:16px auto;height:360px;">已确认隐私麦克风开关打开</div>'
        + '      </main>'
        + '    </div>'
        + '    <div id="native-ov-host" data-testid="overview-panel-host" style="flex:0 0 auto;display:flex;flex-direction:column;height:100%;box-sizing:border-box;">'
        + '      <div id="native-ov" data-testid="overview-panel" style="width:0px;height:520px;overflow:hidden;display:flex;flex-direction:column;box-sizing:border-box;border-radius:12px;">'
        + '        <div id="native-ov-scroll" class="overflow-y-auto" style="flex:1 1 auto;min-height:0;overflow-y:auto;">'
        + '          <div id="native-actions">'
        + '            <div style="padding:14px 16px 6px;">概览</div>'
        + '            <button data-testid="overview-panel-row-files" type="button">文件</button>'
        + '            <button data-testid="overview-panel-row-browser" type="button">浏览器</button>'
        + '            <button data-testid="overview-panel-row-plugins" type="button">插件</button>'
        + '          </div>'
        + '        </div>'
        + '      </div>'
        + '    </div>'
        + '  </div>'
        + '</div>';

      const clicks = { skills: 0, aux: 0, storage: 0, fallbackActions: [] };
      document.getElementById('ag-sidebar-skills-btn').addEventListener('click', () => { clicks.skills += 1; });
      document.getElementById('aux-btn').addEventListener('click', () => { clicks.aux += 1; });
      document.getElementById('ag-topbar-storage-btn').addEventListener('click', () => { clicks.storage += 1; });
      window.addEventListener('ag:fallback-overview-action', (ev) => {
        clicks.fallbackActions.push(ev?.detail?.action || '');
      });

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
        getQuickPortalRuntimeMeta: () => ({ version: '1.2.30', runtimeMode: 'asar/compact', platform: 'Win32' })
      });

      const now = Date.now();
      const ctxModel = cp.buildCompactContextModel({
        lang: 'zh-CN',
        theme: 'dark',
        rpDetail: {
          sessionId: 'sess-w90-uuremote',
          usedTokens: 178000,
          usedSource: 'reported',
          limitTokens: 512000,
          modelKey: 'gemini 4 neon',
          recentTurns: []
        },
        dbContext: {
          usedTokens: 178000,
          maxTokens: 512000,
          groups: [
            { label: 'Chat Messages', tokens: 116000, children: [{ label: 'USER_INPUT', tokens: 30000 }, { label: 'ASSISTANT', tokens: 86000 }] },
            { label: 'Skills', tokens: 21000, children: [] },
            { label: 'Memory Files', tokens: 18000, children: [] },
            { label: 'System Tools', tokens: 13000, children: [] },
            { label: 'System Prompt', tokens: 6000, children: [] },
            { label: 'MCP Tools', tokens: 4000, children: [] }
          ]
        }
      });
      const qModel = cp.buildCompactQuotaModel({
        lang: 'zh-CN',
        accountEmail: 'ech209@example.com',
        nowMs: now,
        quotaView: {
          syncState: 'ok',
          fetchedAtMs: now - 4000,
          planTierName: 'ULTRA',
          activePool: {
            key: 'gemini',
            title: 'Gemini Models',
            buckets: [
              { windowKey: '5h', remainingFraction: 0.97, resetAtMs: now + 3 * 3600 * 1000 },
              { windowKey: 'weekly', remainingFraction: 0.97, resetAtMs: now + 4 * 86400 * 1000 }
            ]
          }
        }
      });

      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      paneCtrl.render(ctxModel, qModel, { force: true });

      const navCtrl = window.__AGCommandPaletteAndNav.createCommandPaletteAndNavController({
        document,
        window,
        lang: 'zh-CN',
        observeChatDom: true,
        observeLayout: true,
        codeBlockActionsEnabled: false
      });
      navCtrl.start();
      if (typeof navCtrl.syncNavCapsuleGeometry === 'function') navCtrl.syncNavCapsuleGeometry();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))));
      if (typeof navCtrl.syncNavCapsuleGeometry === 'function') navCtrl.syncNavCapsuleGeometry();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const snapRect = (el) => {
        if (!el) return null;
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

      const fbToggle = document.getElementById(cp.FALLBACK_OVERVIEW_TOGGLE_ID);
      const fbSvgRect = fbToggle?.querySelector('rect');
      const fbSvgPath = fbToggle?.querySelector('path');
      const iconSnap = {
        rectCount: fbToggle ? fbToggle.querySelectorAll('rect').length : 0,
        pathCount: fbToggle ? fbToggle.querySelectorAll('path').length : 0,
        rectAttrs: fbSvgRect ? {
          x: fbSvgRect.getAttribute('x'),
          y: fbSvgRect.getAttribute('y'),
          width: fbSvgRect.getAttribute('width'),
          height: fbSvgRect.getAttribute('height'),
          rx: fbSvgRect.getAttribute('rx')
        } : null,
        pathD: fbSvgPath ? fbSvgPath.getAttribute('d') : '',
        pathLinecap: fbSvgPath ? fbSvgPath.getAttribute('stroke-linecap') : ''
      };

      const fbShell = document.getElementById(cp.FALLBACK_OVERVIEW_SHELL_ID);
      const fbCs = getComputedStyle(fbShell);
      const fbHdr = fbShell.querySelector('[data-testid="ag-compact-fallback-overview-hdr"]');
      const fbHdrCs = getComputedStyle(fbHdr);
      const fbTitle = fbShell.querySelector('[data-testid="ag-compact-fallback-overview-title"]');
      const fbActions = fbShell.querySelector('[data-ag-ov-slot="actions"]');
      const fbRowFiles = fbShell.querySelector('[data-testid="ag-fb-ov-row-files"]');
      const fbRowBrowser = fbShell.querySelector('[data-testid="ag-fb-ov-row-browser"]');
      const fbRowPlugins = fbShell.querySelector('[data-testid="ag-fb-ov-row-plugins"]');
      const fbScroll = fbShell.querySelector('[data-ag-overview-scroll-container="true"]');

      const shellRect = snapRect(fbShell);
      const shellBorderRadius = fbCs.borderRadius;
      const darkSurfaceBg = fbCs.backgroundColor;
      const hdrBorderBottomWidth = fbHdrCs.borderBottomWidth;
      const closeBtnCount = fbShell.querySelectorAll('[data-testid="ag-compact-fallback-overview-close"]').length;
      const hasActionsSlot = Boolean(fbActions);
      const initialTitleText = fbTitle.textContent;
      const initialRowTexts = [
        fbRowFiles.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        fbRowBrowser.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        fbRowPlugins.querySelector('.ag-fb-ov-row-label')?.textContent || ''
      ];
      const pluginsHasChevron = Boolean(fbRowPlugins.querySelector('.ag-fb-ov-row-chev svg'));

      const fbScrollClearanceCheck = (() => {
        const prevBottom = fbShell.style.bottom;
        const prevHeight = fbShell.style.height;
        fbShell.style.bottom = 'auto';
        fbShell.style.height = '440px';
        fbScroll.scrollTop = fbScroll.scrollHeight;
        const foot = fbShell.querySelector('.ag-cp-foot');
        const refreshBtn = fbShell.querySelector('[data-testid="ag-compact-quota-refresh"]');
        const starBtn = fbShell.querySelector('[data-testid="ag-compact-star-badge-btn"]');
        const issueBtn = fbShell.querySelector('[data-testid="acv-quick-issue-btn"]');
        const prBtn = fbShell.querySelector('[data-testid="acv-quick-pr-btn"]');
        const sRect = fbScroll.getBoundingClientRect();
        const fRect = foot.getBoundingClientRect();
        const maxBtnBottom = Math.max(
          fRect.bottom,
          refreshBtn ? refreshBtn.getBoundingClientRect().bottom : 0,
          starBtn ? starBtn.getBoundingClientRect().bottom : 0,
          issueBtn ? issueBtn.getBoundingClientRect().bottom : 0,
          prBtn ? prBtn.getBoundingClientRect().bottom : 0
        );
        const out = {
          scrollHeight: fbScroll.scrollHeight,
          clientHeight: fbScroll.clientHeight,
          scrollTop: Math.round(fbScroll.scrollTop),
          scrollBottom: Number(sRect.bottom.toFixed(2)),
          footBottom: Number(fRect.bottom.toFixed(2)),
          maxBtnBottom: Number(maxBtnBottom.toFixed(2)),
          bottomClearancePx: Number((sRect.bottom - maxBtnBottom).toFixed(2))
        };
        fbShell.style.bottom = prevBottom;
        fbShell.style.height = prevHeight;
        return out;
      })();

      const navCap = document.querySelector('.ag-nav-capsule');
      const navCapRect = snapRect(navCap);
      const navCapHidden = Boolean(!navCap || navCap.hidden);

      fbRowPlugins.click();
      fbRowBrowser.click();
      fbRowFiles.click();
      const storageEl = document.getElementById('ag-topbar-storage-btn');
      storageEl.remove();
      fbRowFiles.click();

      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.style.setProperty('--ag-host-bg', '#f8fafc');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(24, 24, 27, 0.10)');
      ovCtrl.sync({ displayMode: 'compact', lang: 'en', theme: 'light', force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const enSnap = {
        title: fbTitle.textContent,
        files: fbRowFiles.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        browser: fbRowBrowser.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        plugins: fbRowPlugins.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        lightBg: getComputedStyle(fbShell).backgroundColor
      };
      document.documentElement.setAttribute('data-theme', 'dark');
      document.documentElement.style.setProperty('--ag-host-bg', '#18181a');
      document.documentElement.style.setProperty('--ag-panel-popover-bg', '#323232');
      document.documentElement.style.setProperty('--ag-host-border', 'rgba(255, 255, 255, 0.08)');
      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-TW', theme: 'dark', force: true });
      const zhTwSnap = {
        title: fbTitle.textContent,
        files: fbRowFiles.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        browser: fbRowBrowser.querySelector('.ag-fb-ov-row-label')?.textContent || '',
        plugins: fbRowPlugins.querySelector('.ag-fb-ov-row-label')?.textContent || ''
      };
      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });

      const nativeOv = document.getElementById('native-ov');
      const nativeScroll = document.getElementById('native-ov-scroll');
      nativeOv.style.width = '310px';
      ovCtrl.sync({ displayMode: 'compact', lang: 'zh-CN', theme: 'dark', force: true });
      paneCtrl.render(ctxModel, qModel, { force: true });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      nativeScroll.scrollTop = nativeScroll.scrollHeight;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const nativeFoot = nativeOv.querySelector('.ag-cp-foot');
      const nativeRefreshBtn = nativeOv.querySelector('[data-testid="ag-compact-quota-refresh"]');
      const nativeStarBtn = nativeOv.querySelector('[data-testid="ag-compact-star-badge-btn"]');
      const nativeIssueBtn = nativeOv.querySelector('[data-testid="acv-quick-issue-btn"]');
      const nativePrBtn = nativeOv.querySelector('[data-testid="acv-quick-pr-btn"]');
      const nativeOvRect = nativeOv.getBoundingClientRect();
      const nativeScrollRect = nativeScroll.getBoundingClientRect();
      const nativeFootRect = nativeFoot.getBoundingClientRect();
      const nativeMaxBtnBottom = Math.max(
        nativeFootRect.bottom,
        nativeRefreshBtn ? nativeRefreshBtn.getBoundingClientRect().bottom : 0,
        nativeStarBtn ? nativeStarBtn.getBoundingClientRect().bottom : 0,
        nativeIssueBtn ? nativeIssueBtn.getBoundingClientRect().bottom : 0,
        nativePrBtn ? nativePrBtn.getBoundingClientRect().bottom : 0
      );
      const nativeFooterSnap = {
        mountedInNative: Boolean(nativeOv.contains(document.getElementById(cp.COMPACT_ROOT_ID))),
        scrollHeight: nativeScroll.scrollHeight,
        clientHeight: nativeScroll.clientHeight,
        scrollTop: Math.round(nativeScroll.scrollTop),
        nativeOvBottom: Number(nativeOvRect.bottom.toFixed(2)),
        nativeScrollBottom: Number(nativeScrollRect.bottom.toFixed(2)),
        nativeFootBottom: Number(nativeFootRect.bottom.toFixed(2)),
        nativeMaxBtnBottom: Number(nativeMaxBtnBottom.toFixed(2)),
        bottomClearancePx: Number((nativeScrollRect.bottom - nativeMaxBtnBottom).toFixed(2))
      };

      navCtrl.dispose();
      ovCtrl.dispose();
      paneCtrl.dispose();

      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        iconSnap,
        shellSnap: {
          rect: shellRect,
          rightInset: Number((window.innerWidth - shellRect.right).toFixed(2)),
          bottomInset: Number((window.innerHeight - shellRect.bottom).toFixed(2)),
          borderRadius: shellBorderRadius,
          darkSurfaceBg,
          hdrBorderBottomWidth,
          closeBtnCount,
          hasActionsSlot,
          titleText: initialTitleText,
          rowTexts: initialRowTexts,
          pluginsHasChevron
        },
        clicks,
        enSnap,
        zhTwSnap,
        navCapsuleSnap: { hidden: navCapHidden, rect: navCapRect },
        fbScrollClearanceCheck,
        nativeFooterSnap
      };
    })()`);

    assert.equal(report.iconSnap.rectCount, 1);
    assert.equal(report.iconSnap.pathCount, 1);
    assert.deepEqual(report.iconSnap.rectAttrs, {
      x: '2.5',
      y: '2',
      width: '11',
      height: '12',
      rx: '2.2'
    });
    assert.equal(report.iconSnap.pathD, 'M5.25 5.5H10.75M5.25 8H10.75M5.25 10.5H8.5');
    assert.equal(report.iconSnap.pathLinecap, 'round');
    assert.equal(report.iconSnap.pathD.includes('V'), false);

    const sh = report.shellSnap;
    assert.equal(sh.borderRadius, '12px');
    assert.ok(Math.abs(sh.rightInset - 8) <= 1, `Expected 8px right inset, got ${sh.rightInset}`);
    assert.ok(
      sh.rect.bottom >= report.viewport.height - 12 && Math.abs(sh.bottomInset - 8) <= 1,
      `Expected full-height 8px bottom inset: bottom=${sh.rect.bottom}, vh=${report.viewport.height}`
    );
    const darkRgb = parseRgbChannels(sh.darkSurfaceBg);
    assert.ok(
      darkRgb && darkRgb.r <= 28 && darkRgb.g <= 28 && darkRgb.b <= 28 && darkRgb.a === 1,
      `Expected native dark surface RGB <= 28 in #18181a host, got ${sh.darkSurfaceBg} (${JSON.stringify(darkRgb)})`
    );
    assert.equal(sh.hdrBorderBottomWidth, '0px', '概览 header must be borderless');
    assert.equal(sh.closeBtnCount, 0, 'Must NOT render visible × close button inside overview');
    assert.equal(sh.hasActionsSlot, true);
    assert.equal(sh.titleText, '概览');
    assert.deepEqual(sh.rowTexts, ['文件', '浏览器', '插件']);
    assert.equal(sh.pluginsHasChevron, true);

    assert.equal(report.clicks.plugins === undefined, true);
    assert.equal(report.clicks.skills, 1, 'Clicking 插件 > must click #ag-sidebar-skills-btn');
    assert.equal(report.clicks.aux, 1, 'Clicking 浏览器 must click toggle-aux-sidebar');
    assert.equal(report.clicks.storage, 1, 'Clicking 文件 must click #ag-topbar-storage-btn');
    assert.deepEqual(report.clicks.fallbackActions, ['files']);

    assert.equal(report.enSnap.title, 'Overview');
    assert.equal(report.enSnap.files, 'Files');
    assert.equal(report.enSnap.browser, 'Browser');
    assert.equal(report.enSnap.plugins, 'Plugins');
    const lightRgb = parseRgbChannels(report.enSnap.lightBg);
    assert.ok(
      lightRgb && lightRgb.r >= 240 && lightRgb.g >= 240 && lightRgb.b >= 240,
      `Expected clean light surface in light theme, got ${report.enSnap.lightBg}`
    );
    assert.equal(report.zhTwSnap.title, '概覽');
    assert.equal(report.zhTwSnap.files, '檔案');
    assert.equal(report.zhTwSnap.browser, '瀏覽器');
    assert.equal(report.zhTwSnap.plugins, '外掛');

    assert.equal(report.navCapsuleSnap.hidden, false, '.ag-nav-capsule must remain visible');
    assert.ok(
      report.navCapsuleSnap.rect && report.navCapsuleSnap.rect.right <= sh.rect.left - 6,
      `Expected .ag-nav-capsule shifted left of fallback overview shell: capRect=${JSON.stringify(report.navCapsuleSnap.rect)}, shellLeft=${sh.rect.left}`
    );

    assert.ok(
      report.fbScrollClearanceCheck.bottomClearancePx >= 6,
      `Fallback overview footer must have >= 6px bottom clearance, got ${JSON.stringify(report.fbScrollClearanceCheck)}`
    );
    assert.equal(report.nativeFooterSnap.mountedInNative, true);
    assert.ok(
      report.nativeFooterSnap.bottomClearancePx >= 6,
      `Native overview footer must have >= 6px bottom clearance after scrolling to bottom, got ${JSON.stringify(report.nativeFooterSnap)}`
    );

    t.diagnostic(
      `W90-1 metrics: ${JSON.stringify({
        viewport: report.viewport,
        shellRect: sh.rect,
        rightInset: sh.rightInset,
        bottomInset: sh.bottomInset,
        darkSurfaceBg: sh.darkSurfaceBg,
        darkRgb,
        lightSurfaceBg: report.enSnap.lightBg,
        navCapsuleRect: report.navCapsuleSnap.rect,
        fbFooterClearance: report.fbScrollClearanceCheck,
        nativeFooterClearance: report.nativeFooterSnap
      })}`
    );
  }
);
