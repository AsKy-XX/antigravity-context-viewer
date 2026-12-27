'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

function execFileAsync(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function buildI18nBundleScript() {
  const i18nSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'i18n.js'), 'utf8');
  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const bundles = {};
  for (const lf of fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    bundles[lf.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
  }
  return (
    i18nSrc.replace('/* @INSERT_PANEL_LOCALES */ {}', () => JSON.stringify(bundles)) +
    '\nwindow.__TEST_I18N__ = { tForLang, t, PANEL_I18N };\n'
  );
}

test('W78-1: static contract verifies vertical row promotion, class CSS fallbacks, cross-world owner guard, and cold-start heal loop', () => {
  const insightsSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'insights-and-views.js'),
    'utf8'
  );
  const communitySrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'community-lounge.js'),
    'utf8'
  );
  const mainSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'main.js'), 'utf8');
  const bundleSrc = fs.readFileSync(path.join(ROOT, 'lib', 'meter-renderer.js'), 'utf8');

  for (const [label, src] of [
    ['src/renderer/insights-and-views.js', insightsSrc],
    ['lib/meter-renderer.js', bundleSrc]
  ]) {
    assert.match(
      src,
      /\[data-ag-sidebar-insights-row="true"\]\s*\{[\s\S]*?flex-direction:\s*column\s*!important;/,
      `${label} must enforce single-column row CSS for insights`
    );
    assert.match(
      src,
      /\.ag-sidebar-insights-nav-btn,\s*#\$\{SIDEBAR_INSIGHTS_BTN_ID\}\s*\{/,
      `${label} must mirror insights button CSS on class selector`
    );
    assert.match(
      src,
      /data-ag-si-ctrl-owner/,
      `${label} must track cross-world insights owner attribute`
    );
    assert.match(
      src,
      /ag-context-meter:cross-world-supersede/,
      `${label} must listen for cross-world supersede event`
    );
    assert.match(
      src,
      /function sanitizeSidebarRowClass\(/,
      `${label} must sanitize horizontal flex classes on row wrapper`
    );
    assert.match(
      src,
      /function isInsightsBtnTrappedHorizontally\(/,
      `${label} must detect horizontally trapped insights button`
    );
  }

  for (const [label, src] of [
    ['src/renderer/community-lounge.js', communitySrc],
    ['lib/meter-renderer.js', bundleSrc]
  ]) {
    assert.match(
      src,
      /\[\$\{SIDEBAR_COMMUNITY_ROW_ATTR\}="true"\]\s*\{[\s\S]*?flex-direction:\s*column\s*!important;/,
      `${label} must enforce single-column row CSS for community`
    );
    assert.match(
      src,
      /\.ag-sidebar-community-nav-btn,\s*#\$\{SIDEBAR_COMMUNITY_BTN_ID\}\s*\{/,
      `${label} must mirror community button CSS on class selector`
    );
    assert.match(
      src,
      /data-ag-cl-ctrl-owner/,
      `${label} must track cross-world community owner attribute`
    );
    assert.match(
      src,
      /function isTrueOuterSidebarRoot\(/,
      `${label} must gate bodyAnchorObserver disconnect on outer sidebar root`
    );
    assert.match(
      src,
      /function isCommunitySidebarPositionHealthy\(/,
      `${label} must validate community row alignment and uniqueness`
    );
  }

  for (const [label, src] of [
    ['src/renderer/main.js', mainSrc],
    ['lib/meter-renderer.js', bundleSrc]
  ]) {
    assert.match(
      src,
      /\.ag-sidebar-insights-label/,
      `${label} must scan duplicate insights labels in ensureSidebarCustomNavEntriesMounted`
    );
    assert.match(
      src,
      /\.ag-sidebar-community-label/,
      `${label} must scan duplicate community labels in ensureSidebarCustomNavEntriesMounted`
    );
    assert.match(
      src,
      /\[120,\s*400,\s*1000,\s*2400,\s*5000\]/,
      `${label} must schedule bounded cold-start sidebar heal pulses`
    );
  }
});

test(
  'W78-2: headless browser E2E Scenario A verifies single-anchor flex-row cold start, hydration attribute stripping, zombie sweep, and strict vertical order',
  { timeout: 60000 },
  async (t) => {
    const browser = findBrowserExecutable();
    if (!browser) {
      t.skip('No local Chromium/Edge executable detected');
      return;
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w78-cold-start-a-'));
    try {
      const htmlFile = path.join(tmp, 'scenario-a.html');
      const i18nFile = path.join(tmp, 'i18n-bundle.js');
      fs.writeFileSync(i18nFile, buildI18nBundleScript(), 'utf8');
      const insightsPath = path.join(ROOT, 'src', 'renderer', 'insights-and-views.js');
      const communityPath = path.join(ROOT, 'src', 'renderer', 'community-lounge.js');

      fs.writeFileSync(
        htmlFile,
        `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; width: 1280px; height: 820px; background: #14161a; color: #e5e7eb; display: flex; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
    .bg-sidebar { width: 260px; flex: 0 0 260px; display: flex; flex-direction: column; padding: 8px; box-sizing: border-box; background: #18191d; }
    [data-testid="sidebar-navigation-items"] { display: flex; flex-direction: column; gap: 4px; width: 100%; }
    .nav-row { display: flex; flex-direction: row; align-items: center; width: 100%; }
    .nav-row > button, .new-chat-shell > button {
      width: 100%; height: 32px; display: flex; align-items: center; gap: 8px; padding: 0 10px;
      font-size: 13px; border: 0; border-radius: 8px; background: transparent; color: #a1a1aa; cursor: pointer;
      box-sizing: border-box;
    }
    .new-chat-shell { display: flex; flex-direction: row; align-items: center; width: 100%; margin-bottom: 2px; }
    .new-chat-shell > button { background: rgba(255,255,255,0.06); color: #f4f4f5; justify-content: center; }
    main { flex: 1; min-width: 0; }
  </style>
  <script src="${pathToFileURL(i18nFile).href}"></script>
  <script src="${pathToFileURL(insightsPath).href}"></script>
  <script src="${pathToFileURL(communityPath).href}"></script>
</head>
<body>
  <aside class="bg-sidebar">
    <div data-testid="sidebar-navigation-items" style="display:flex;flex-direction:column;gap:4px">
      <div class="nav-row flex items-center" style="display:flex;flex-direction:row;align-items:center">
        <button type="button" data-testid="plugins-button" class="flex items-center gap-2 px-2 py-1 rounded">
          <span>插件</span>
        </button>
      </div>
    </div>
  </aside>
  <main></main>
  <script>
    (async () => {
      const assert = (cond, msg) => {
        if (!cond) throw new Error('ASSERT FAILED: ' + msg);
      };
      const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
      const waitFrames = (n = 4) => new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(fb);
          resolve();
        };
        const fb = setTimeout(finish, Math.max(120, n * 40));
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) finish();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      const navItems = document.querySelector('[data-testid="sidebar-navigation-items"]');
      const pluginsRow = navItems.querySelector('.nav-row');
      const pluginsBtn = navItems.querySelector('[data-testid="plugins-button"]');

      const insightsCtrl = window.AGInsightsAndViews.createSidebarInsightsHostController({
        document,
        window,
        lang: 'zh-CN',
        getInsightsData: () => ({ summary: {}, dailyMap: {}, sessions: [] })
      });
      const communityCtrl = window.AGCommunityLounge.createCommunityLoungeController({
        document,
        window,
        lang: 'zh-CN',
        version: '1.2.18',
        t: (k, vars, l) => window.__TEST_I18N__.tForLang(l || 'zh-CN', k, vars)
      });

      assert(insightsCtrl.syncMount('zh-CN') === true, 'initial single-anchor insights mount should succeed');
      assert(communityCtrl.syncMount('zh-CN') === true, 'initial single-anchor community mount should succeed');

      const initialInsights = document.getElementById('ag-sidebar-insights-btn');
      const initialCommunity = document.getElementById('ag-sidebar-community-btn');
      assert(initialInsights && !pluginsRow.contains(initialInsights), 'initial insights must not drop into horizontal plugins nav-row');
      assert(initialCommunity && !pluginsRow.contains(initialCommunity), 'initial community must not drop into horizontal plugins nav-row');

      await waitMs(40);

      initialInsights.removeAttribute('id');
      initialInsights.removeAttribute('data-ag-sidebar-insights');

      const zombieClone = document.createElement('button');
      zombieClone.type = 'button';
      zombieClone.className = 'ag-sidebar-insights-nav-btn';
      zombieClone.innerHTML = '<span class="ag-sidebar-insights-icon-wrap"><svg class="ag-sidebar-insights-icon"></svg></span><span class="ag-sidebar-insights-label">上下文汇总</span>';
      pluginsRow.appendChild(zombieClone);

      const newChatShell = document.createElement('div');
      newChatShell.className = 'new-chat-shell';
      const newChatBtn = document.createElement('button');
      newChatBtn.type = 'button';
      newChatBtn.setAttribute('data-testid', 'new-conversation-button');
      newChatBtn.innerHTML = '<span>+ 新建对话</span>';
      newChatShell.appendChild(newChatBtn);

      const autoRow = document.createElement('div');
      autoRow.className = 'nav-row flex items-center';
      autoRow.style.cssText = 'display:flex;flex-direction:row;align-items:center';
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.setAttribute('data-testid', 'automations-button');
      autoBtn.className = 'flex items-center gap-2 px-2 py-1 rounded';
      autoBtn.innerHTML = '<span>自动化</span>';
      autoRow.appendChild(autoBtn);

      navItems.insertBefore(newChatShell, pluginsRow);
      navItems.insertBefore(autoRow, pluginsRow);

      const mkPluginItemRow = (name) => {
        const row = document.createElement('div');
        row.className = 'nav-row flex items-center';
        row.style.cssText = 'display:flex;flex-direction:row;align-items:center';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-testid', 'plugin-sidebar-item');
        btn.className = 'flex items-center gap-2 px-2 py-1 rounded';
        btn.innerHTML = '<span>' + name + '</span>';
        row.appendChild(btn);
        return { row, btn };
      };
      const agyItem = mkPluginItemRow('AGY-Context');
      const canvaItem = mkPluginItemRow('Canva');
      navItems.appendChild(agyItem.row);
      navItems.appendChild(canvaItem.row);

      await waitFrames(5);
      await waitMs(120);

      const insightsLabels = document.querySelectorAll('.ag-sidebar-insights-label');
      const insightsBtns = document.querySelectorAll('#ag-sidebar-insights-btn');
      const communityLabels = document.querySelectorAll('.ag-sidebar-community-label');
      const communityBtns = document.querySelectorAll('#ag-sidebar-community-btn');

      assert(insightsLabels.length === 1, 'expected strictly 1 .ag-sidebar-insights-label, got ' + insightsLabels.length);
      assert(insightsBtns.length === 1, 'expected strictly 1 #ag-sidebar-insights-btn, got ' + insightsBtns.length);
      assert(communityLabels.length === 1, 'expected strictly 1 .ag-sidebar-community-label, got ' + communityLabels.length);
      assert(communityBtns.length === 1, 'expected strictly 1 #ag-sidebar-community-btn, got ' + communityBtns.length);
      assert(!zombieClone.isConnected, 'hydration zombie clone inside pluginsRow must be removed');
      assert(!pluginsRow.contains(insightsBtns[0]), 'insights button must stay outside horizontal pluginsRow');
      assert(!pluginsRow.contains(communityBtns[0]), 'community button must stay outside horizontal pluginsRow');

      const orderedEntries = [
        { label: '新建对话', el: newChatBtn },
        { label: '自动化', el: autoBtn },
        { label: '插件', el: pluginsBtn },
        { label: '上下文汇总', el: insightsBtns[0] },
        { label: '社区讨论', el: communityBtns[0] },
        { label: 'AGY-Context', el: agyItem.btn },
        { label: 'Canva', el: canvaItem.btn }
      ];

      const rects = orderedEntries.map((item) => {
        const r = item.el.getBoundingClientRect();
        return { label: item.label, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      });

      for (const r of rects) {
        assert(r.width >= 220, 'entry ' + r.label + ' must occupy full single-column width >= 220, got ' + r.width);
        assert(r.height >= 24, 'entry ' + r.label + ' must have visible height, got ' + r.height);
      }
      for (let i = 1; i < rects.length; i += 1) {
        const prev = rects[i - 1];
        const next = rects[i];
        assert(
          next.top >= prev.bottom - 1,
          'vertical order broken between ' + prev.label + ' (bottom=' + prev.bottom + ') and ' + next.label + ' (top=' + next.top + ')'
        );
      }

      const insLabel = insightsLabels[0];
      const comLabel = communityLabels[0];
      assert(insLabel.scrollWidth <= insLabel.clientWidth + 1, 'insights label must not be clipped');
      assert(comLabel.scrollWidth <= comLabel.clientWidth + 1, 'community label must not be clipped');

      insightsCtrl.destroy();
      communityCtrl.destroy();
      document.body.textContent = 'PASS';
    })().catch((err) => {
      document.body.textContent = 'ERR:' + (err && err.stack ? err.stack : String(err));
    });
  </script>
</body>
</html>`,
        'utf8'
      );

      const dom = await execFileAsync(
        browser,
        [
          '--headless=new',
          '--no-first-run',
          '--disable-gpu',
          '--no-proxy-server',
          '--window-size=1280,820',
          '--user-data-dir=' + path.join(tmp, 'prof'),
          '--virtual-time-budget=15000',
          '--dump-dom',
          pathToFileURL(htmlFile).href
        ],
        { encoding: 'utf8', timeout: 45000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      );

      const bodyMatch = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/);
      const body = bodyMatch ? bodyMatch[1].trim() : dom.slice(-400);
      assert.equal(body, 'PASS', `Scenario A failed: ${body}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
);

test(
  'W78-3: headless browser E2E Scenario B verifies cross-world isolated takeover via DOM owner attributes and supersede event',
  { timeout: 60000 },
  async (t) => {
    const browser = findBrowserExecutable();
    if (!browser) {
      t.skip('No local Chromium/Edge executable detected');
      return;
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w78-cold-start-b-'));
    try {
      const htmlFile = path.join(tmp, 'scenario-b.html');
      const i18nFile = path.join(tmp, 'i18n-bundle.js');
      fs.writeFileSync(i18nFile, buildI18nBundleScript(), 'utf8');
      const insightsPath = path.join(ROOT, 'src', 'renderer', 'insights-and-views.js');
      const communityPath = path.join(ROOT, 'src', 'renderer', 'community-lounge.js');

      fs.writeFileSync(
        htmlFile,
        `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; width: 1280px; height: 820px; background: #14161a; color: #e5e7eb; display: flex; }
    .bg-sidebar { width: 260px; flex: 0 0 260px; display: flex; flex-direction: column; padding: 8px; box-sizing: border-box; }
    [data-testid="sidebar-navigation-items"] { display: flex; flex-direction: column; gap: 4px; width: 100%; }
    .nav-row { display: flex; flex-direction: row; align-items: center; width: 100%; }
    .nav-row > button { width: 100%; height: 32px; display: flex; align-items: center; gap: 8px; padding: 0 10px; font-size: 13px; border: 0; background: transparent; color: #a1a1aa; }
    main { flex: 1; }
  </style>
  <script src="${pathToFileURL(i18nFile).href}"></script>
  <script src="${pathToFileURL(insightsPath).href}"></script>
  <script src="${pathToFileURL(communityPath).href}"></script>
</head>
<body>
  <aside class="bg-sidebar">
    <div data-testid="sidebar-navigation-items" style="display:flex;flex-direction:column;gap:4px">
      <div class="nav-row" style="display:flex;flex-direction:row;align-items:center">
        <button type="button" data-testid="new-conversation-button"><span>+ 新建对话</span></button>
      </div>
      <div class="nav-row" style="display:flex;flex-direction:row;align-items:center">
        <button type="button" data-testid="automations-button"><span>自动化</span></button>
      </div>
      <div class="nav-row" style="display:flex;flex-direction:row;align-items:center">
        <button type="button" data-testid="plugins-button"><span>插件</span></button>
      </div>
    </div>
  </aside>
  <main></main>
  <script>
    (async () => {
      const assert = (cond, msg) => {
        if (!cond) throw new Error('ASSERT FAILED: ' + msg);
      };
      const waitFrames = (n = 4) => new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(fb);
          resolve();
        };
        const fb = setTimeout(finish, Math.max(120, n * 40));
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) finish();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      const mkInsights = () => window.AGInsightsAndViews.createSidebarInsightsHostController({
        document,
        window,
        lang: 'zh-CN',
        getInsightsData: () => ({ summary: {}, dailyMap: {}, sessions: [] })
      });
      const mkCommunity = () => window.AGCommunityLounge.createCommunityLoungeController({
        document,
        window,
        lang: 'zh-CN',
        version: '1.2.18',
        t: (k, vars, l) => window.__TEST_I18N__.tForLang(l || 'zh-CN', k, vars)
      });

      const insightsA = mkInsights();
      const communityA = mkCommunity();
      assert(insightsA.syncMount('zh-CN') === true, 'World A insights mount');
      assert(communityA.syncMount('zh-CN') === true, 'World A community mount');
      const ownerInsA = document.documentElement.getAttribute('data-ag-si-ctrl-owner');
      const ownerComA = document.documentElement.getAttribute('data-ag-cl-ctrl-owner');
      assert(Boolean(ownerInsA && ownerComA), 'World A must write DOM owner attributes');

      document.__agSidebarInsightsActiveCtrl = undefined;
      document.__agCommunityLoungeActiveCtrl = undefined;

      const insightsB = mkInsights();
      const communityB = mkCommunity();
      const ownerInsB = document.documentElement.getAttribute('data-ag-si-ctrl-owner');
      const ownerComB = document.documentElement.getAttribute('data-ag-cl-ctrl-owner');
      assert(ownerInsB && ownerInsB !== ownerInsA, 'World B must supersede insights DOM owner');
      assert(ownerComB && ownerComB !== ownerComA, 'World B must supersede community DOM owner');

      document.dispatchEvent(new CustomEvent('ag-context-meter:cross-world-supersede'));
      assert(insightsB.syncMount('zh-CN') === true, 'World B insights mount after supersede');
      assert(communityB.syncMount('zh-CN') === true, 'World B community mount after supersede');
      await waitFrames(3);

      assert(insightsA.syncMount('zh-CN') === false, 'World A insights controller must stay disposed after cross-world supersede');
      assert(communityA.syncMount('zh-CN') === false, 'World A community controller must stay disposed after cross-world supersede');
      assert(document.querySelectorAll('#ag-sidebar-insights-btn').length === 1, 'strictly 1 insights button after World B takeover');
      assert(document.querySelectorAll('.ag-sidebar-insights-label').length === 1, 'strictly 1 insights label after World B takeover');
      assert(document.querySelectorAll('#ag-sidebar-community-btn').length === 1, 'strictly 1 community button after World B takeover');
      assert(document.querySelectorAll('.ag-sidebar-community-label').length === 1, 'strictly 1 community label after World B takeover');

      document.__agSidebarInsightsActiveCtrl = undefined;
      document.__agCommunityLoungeActiveCtrl = undefined;
      const insightsC = mkInsights();
      const communityC = mkCommunity();
      assert(insightsC.syncMount('zh-CN') === true, 'World C mount before supersede event');
      assert(communityC.syncMount('zh-CN') === true, 'World C community mount before supersede event');
      document.dispatchEvent(new CustomEvent('ag-context-meter:cross-world-supersede'));
      await waitFrames(3);

      assert(insightsB.syncMount('zh-CN') === false, 'World B insights must self-dispose even when supersede fires after World C mount');
      assert(communityB.syncMount('zh-CN') === false, 'World B community must self-dispose even when supersede fires after World C mount');
      assert(document.querySelectorAll('#ag-sidebar-insights-btn').length === 1, 'World C insights button must remain intact');
      assert(document.querySelectorAll('#ag-sidebar-community-btn').length === 1, 'World C community button must remain intact');

      const insBtn = document.getElementById('ag-sidebar-insights-btn');
      const comBtn = document.getElementById('ag-sidebar-community-btn');
      assert(insBtn.getAttribute('data-ag-si-owner') === document.documentElement.getAttribute('data-ag-si-ctrl-owner'), 'insights button owner must match World C');
      assert(comBtn.getAttribute('data-ag-cl-owner') === document.documentElement.getAttribute('data-ag-cl-ctrl-owner'), 'community button owner must match World C');

      (insBtn.closest('[data-ag-sidebar-insights-row="true"]') || insBtn).remove();
      (comBtn.closest('[data-ag-sidebar-community-row="true"]') || comBtn).remove();
      await waitFrames(4);

      assert(document.querySelectorAll('#ag-sidebar-insights-btn').length === 1, 'only World C heals insights after detach');
      assert(document.querySelectorAll('#ag-sidebar-community-btn').length === 1, 'only World C heals community after detach');

      insightsC.destroy();
      communityC.destroy();
      document.body.textContent = 'PASS';
    })().catch((err) => {
      document.body.textContent = 'ERR:' + (err && err.stack ? err.stack : String(err));
    });
  </script>
</body>
</html>`,
        'utf8'
      );

      const dom = await execFileAsync(
        browser,
        [
          '--headless=new',
          '--no-first-run',
          '--disable-gpu',
          '--no-proxy-server',
          '--window-size=1280,820',
          '--user-data-dir=' + path.join(tmp, 'prof'),
          '--virtual-time-budget=15000',
          '--dump-dom',
          pathToFileURL(htmlFile).href
        ],
        { encoding: 'utf8', timeout: 45000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      );

      const bodyMatch = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/);
      const body = bodyMatch ? bodyMatch[1].trim() : dom.slice(-400);
      assert.equal(body, 'PASS', `Scenario B failed: ${body}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
);
