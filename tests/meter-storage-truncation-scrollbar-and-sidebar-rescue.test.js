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

test('1. 静态契约：存储清理中心状态卡与留存清理归属 cacheScroll，滚动躯干与底栏物理隔离，复选框独立类名，侧栏救援单列防误挂', () => {
  const storageSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js'),
    'utf8'
  );
  const cmhSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'context-menu-hub.js'), 'utf8');

  assert.match(
    storageSrc,
    /cacheScroll\.appendChild\(statusBar\);/,
    'statusBar 必须挂载在 cacheScroll 内'
  );
  assert.match(
    storageSrc,
    /cacheScroll\.appendChild\(retentionSection\);/,
    'retentionSection 必须挂载在 cacheScroll 内'
  );
  assert.doesNotMatch(
    storageSrc,
    /drawer\.appendChild\(statusBar\);/,
    'statusBar 不得直接挂载在 drawer 根容器下'
  );
  assert.doesNotMatch(
    storageSrc,
    /drawer\.appendChild\(retentionSection\);/,
    'retentionSection 不得直接挂载在 drawer 根容器下'
  );
  assert.match(
    storageSrc,
    /chk\.className\s*=\s*'ag-scc-retention-checkbox';/,
    '保留策略子项复选框必须使用独立语义类名 ag-scc-retention-checkbox'
  );
  assert.match(
    storageSrc,
    /\.ag-scc-retention-checkbox,\s*\.ag-scc-row-checkbox\s*\{/,
    'ag-scc-retention-checkbox 必须与 ag-scc-row-checkbox 共享复选框样式规则'
  );
  assert.doesNotMatch(
    storageSrc,
    /#ag-scc-panel-all\.ag-scc-tab-panel\s*\{[\s\S]*?overflow-y:\s*auto/,
    'allPanel 本身不得启用 overflow-y: auto'
  );
  assert.doesNotMatch(
    storageSrc,
    /\.ag-scc-footer\s*\{[^}]*position:\s*sticky/,
    'ag-scc-footer 不得使用 position: sticky 以免遮挡会话列表末行'
  );
  assert.match(
    storageSrc,
    /\.ag-scc-all-body-scroll\s*\{[^}]*overflow-y:\s*auto;[^}]*scrollbar-gutter:\s*stable;/,
    'Tab 2 滚动躯干容器 .ag-scc-all-body-scroll 必须具备纵滚与稳定滚动条槽'
  );

  for (const attrTarget of [
    "focusScroll.setAttribute('data-native-scrollbar', 'true')",
    "allBodyScroll.setAttribute('data-native-scrollbar', 'true')",
    "cacheScroll.setAttribute('data-native-scrollbar', 'true')",
    "listContainer.setAttribute('data-native-scrollbar', 'true')",
    "inspectorPane.setAttribute('data-native-scrollbar', 'true')",
    "dialog.setAttribute('data-native-scrollbar', 'true')"
  ]) {
    assert.ok(
      storageSrc.includes(attrTarget),
      `必须为滚动容器设置原生滚动条豁免属性: ${attrTarget}`
    );
  }
  assert.match(
    storageSrc,
    /#\$\{CLEANUP_MODAL_ID\}\s+\[data-native-scrollbar="true"\]::-webkit-scrollbar[\s\S]*?display:\s*block\s*!important;/,
    '必须以高权重 display: block !important 覆盖宿主 .overlay-scrollbars 隐藏规则'
  );
  assert.match(
    storageSrc,
    /rgba\(255,\s*255,\s*255,\s*0\.38\)/,
    '深色回退态控件边框透明度应提升至 0.38'
  );
  assert.match(
    storageSrc,
    /rgba\(15,\s*23,\s*42,\s*0\.38\)/,
    '浅色回退态控件边框透明度应提升至 0.38'
  );
  assert.doesNotMatch(
    storageSrc,
    /\.ag-scc-retention-section\s*\{[\s\S]*?rgba\(128,\s*128,\s*128,\s*0\.05\)/,
    'retentionSection 不得使用硬编码 rgba 灰底'
  );
  assert.doesNotMatch(
    storageSrc,
    /\.ag-scc-protected-bar\s*\{[\s\S]*?opacity:\s*0\.92/,
    'protectedCoreBar 不得使用裸 opacity'
  );

  assert.match(
    cmhSrc,
    /\[data-ag-rescue-row="true"\]\s*\{\s*display:\s*flex\s*!important;\s*flex-direction:\s*column\s*!important;/,
    '侧栏救援行容器必须强制单列纵向布局'
  );
  assert.match(
    cmhSrc,
    /\.ag-panel-rescue-dock-btn\[data-theme="dark"\],\s*#ag-panel-rescue-dock-btn\[data-theme="dark"\]/,
    '侧栏救援主题样式必须具备类选择器兜底'
  );
  assert.match(
    cmhSrc,
    /btn\.setAttribute\('data-ag-meter-ui',\s*'true'\)/,
    'rescueDockBtn 必须设置 data-ag-meter-ui 白名单属性'
  );
  assert.match(
    cmhSrc,
    /rescueDockRow\.setAttribute\('data-ag-meter-ui',\s*'true'\)/,
    'rescueDockRow 必须设置 data-ag-meter-ui 白名单属性'
  );
  assert.match(
    cmhSrc,
    /rescueDockRow\.setAttribute\('data-ag-plugin-i18n',\s*'true'\)/,
    'rescueDockRow 必须设置 data-ag-plugin-i18n 白名单属性'
  );
  assert.match(
    cmhSrc,
    /function sanitizeRescueRowClass\(/,
    '侧栏救援必须剥离宿主行容器的 flex-row / inline-flex 类'
  );
  assert.match(
    cmhSrc,
    /function dedupePanelRescueDockNodes\(/,
    '侧栏救援必须清理被剥离 id 的僵尸副本节点'
  );
  assert.match(
    cmhSrc,
    /function resolveRescueSidebarNavContainer\(/,
    '侧栏救援必须在缺少 sidebar-navigation-items 时能回退定位纵向导航容器'
  );
});

test('2. 真浏览器 E2E：1280×820 零双滚条、1020×520 矮视口零遮挡、保留复选框隔离与侧栏救援三类极端拓扑及清理', async (t) => {
  const browser = findBrowserExecutable();
  if (!browser) {
    t.skip('未检测到本机 Chromium/Edge 可执行文件');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-storage-sidebar-e2e-'));
  try {
    const storageUrl = pathToFileURL(
      path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js')
    ).href;
    const cmhUrl = pathToFileURL(path.join(ROOT, 'src', 'renderer', 'context-menu-hub.js')).href;

    const runHarness = async (name, width, height, bodyScript) => {
      const htmlFile = path.join(tmp, `${name}.html`);
      fs.writeFileSync(
        htmlFile,
        `<!doctype html>
<html lang="zh-CN" class="dark overlay-scrollbars" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: 100vw;
      height: 100vh;
      background: #14161a;
      color: #e5e7eb;
      font-family: system-ui, -apple-system, sans-serif;
      overflow: hidden;
    }
    .overlay-scrollbars *:not([data-native-scrollbar="true"])::-webkit-scrollbar {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
    [role="tablist"] { width: 100%; }
    [role="tab"] { flex: 1 1 0%; }
    .bg-sidebar {
      width: 256px;
      height: 100%;
      padding: 8px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .flex { display: flex; }
    .flex-col { flex-direction: column; }
    .flex-row { flex-direction: row; }
    .items-center { align-items: center; }
    .gap-1 { gap: 4px; }
    .w-full { width: 100%; }
    .nav-btn-native {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border: 0;
      background: transparent;
      color: #d4d7df;
      font-size: 13px;
    }
  </style>
  <script src="${storageUrl}"></script>
  <script src="${cmhUrl}"></script>
</head>
<body>
  <header data-testid="conversation-header" style="height:40px;display:flex;align-items:center;"></header>
  <div id="stage-root"></div>
  <script>
    (async () => {
      const assert = (cond, msg) => {
        if (!cond) throw new Error('ASSERT FAILED: ' + msg);
      };
      const buildSnapshot = () => {
        const MB = 1024 * 1024;
        const nowMs = Date.now();
        const cid0 = '11111111-1111-4111-8111-111111111111';
        const sessions = [];
        for (let i = 0; i < 60; i += 1) {
          const cid = i === 0
            ? cid0
            : ('22222222-2222-4222-8222-' + String(i).padStart(12, '0'));
          sessions.push({
            conversationId: cid,
            title: '测试会话 #' + i,
            workspaceLabel: 'antigravity-context-viewer',
            totalBytes: (250 - i) * MB,
            transcriptBytes: 40 * MB,
            mediaBytes: 20 * MB,
            tempSystemBytes: (i % 3 === 0 ? 12 : 0) * MB,
            artifactOtherBytes: 8 * MB,
            reclaimableBytes: (i % 3 === 0 ? 12 : 0) * MB,
            reclaimableFileCount: i % 3 === 0 ? 6 : 0,
            reclaimBreakdown: i === 0 ? {
              step_output: { count: 4, bytes: 8 * MB },
              task_log: { count: 2, bytes: 4 * MB }
            } : null,
            fileCount: 24,
            updatedAtMs: nowMs - i * 3600 * 1000,
            draftCount: i === 0 ? 1 : 0,
            draftBytes: i === 0 ? 2048 : 0,
            draftPreview: i === 0 ? '用于测试当前会话卡片高度的草稿内容' : '',
            bookmarkCount: i === 0 ? 3 : 0,
            bookmarkBytes: i === 0 ? 4096 : 0,
            bookmarksPreview: i === 0 ? [
              { id: 'b1', snippet: '书签条目 1' },
              { id: 'b2', snippet: '书签条目 2' },
              { id: 'b3', snippet: '书签条目 3' }
            ] : []
          });
        }
        return {
          cid0,
          snapshot: {
            sessions,
            pluginStorage: {
              totalBytes: 512 * MB,
              vaultBytes: 16 * MB,
              drafts: { totalCount: 12, bytes: 64 * 1024, orphanCount: 2, orphanBytes: 4096, attachmentCount: 1 },
              bookmarks: { totalCount: 18, bytes: 32 * 1024, orphanCount: 3, orphanBytes: 2048, exists: true },
              sidebarDecorations: { totalCount: 10, bytes: 8 * 1024, orphanCount: 1, orphanBytes: 1024, exists: true },
              statuses: { totalCount: 446, manualCount: 8, autoCount: 438, orphanCount: 13, bytes: 77 * 1024, bySession: { [cid0]: { status: 'running' } } },
              pluginStatsRetention: {
                subcategories: {
                  legacyAccountPartitions: { fileCount: 2, bytes: 80.7 * MB },
                  migratedLegacyLedgerJson: { fileCount: 2, bytes: 102.7 * MB },
                  legacyRepairJsonBackups: { fileCount: 1, bytes: 73.6 * MB },
                  expiredHostBackups: { fileCount: 7521, bytes: 145.9 * MB },
                  rebuildableCaches: { fileCount: 1, bytes: 1.1 * MB }
                },
                protectedCoreAssets: [
                  { label: 'pricing_ledger_v1.sqlite', bytes: 188.6 * MB },
                  { label: 'credentials_v1.vault', bytes: 2.8 * 1024 }
                ]
              }
            }
          }
        };
      };
      ${bodyScript}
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
          `--window-size=${width},${height}`,
          '--user-data-dir=' + path.join(tmp, `prof-${name}`),
          '--virtual-time-budget=15000',
          '--dump-dom',
          pathToFileURL(htmlFile).href
        ],
        { encoding: 'utf8', timeout: 45000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
      );

      const bodyMatch = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/);
      const body = bodyMatch ? bodyMatch[1].trim() : dom.slice(-400);
      assert.equal(body, 'PASS', `场景 ${name} (${width}x${height}) E2E 失败: ${body}`);
    };

    await runHarness(
      'desktop-1280x820-and-sidebar-topologies',
      1280,
      820,
      `
      const { cid0, snapshot } = buildSnapshot();
      const storageCtrl = window.__AGSessionStorageUi.createSessionStorageUiController({
        document,
        window,
        lang: 'zh-CN',
        activeConversationId: cid0,
        getActiveConversationId: () => cid0,
        getHeaderElement: () => document.querySelector('[data-testid="conversation-header"]'),
        initialSnapshot: snapshot,
        onReclaimStorage: async () => ({ ok: true })
      });
      storageCtrl.start();
      storageCtrl.openCleanupCenter({ initialTab: 'focus', focusSessionId: cid0, refreshOnOpen: false });

      const drawer = document.querySelector('#ag-storage-cleanup-modal .ag-scc-drawer');
      const tabsBar = document.getElementById('ag-scc-scope-tabs');
      const focusPanel = document.getElementById('ag-scc-panel-focus');
      const focusScroll = document.getElementById('ag-scc-focus-content');
      const allPanel = document.getElementById('ag-scc-panel-all');
      const allBodyScroll = document.getElementById('ag-scc-all-body-scroll');
      const cachePanel = document.getElementById('ag-scc-panel-cache');
      const cacheScroll = cachePanel.querySelector('.ag-scc-cache-scroll');
      const statusBar = document.getElementById('ag-scc-status-storage-bar');
      const retentionSec = document.getElementById('ag-scc-plugin-stats-retention-section');

      assert(cacheScroll.contains(statusBar) && statusBar.parentElement === cacheScroll, 'statusBar 必须位于 cacheScroll 内');
      assert(cacheScroll.contains(retentionSec) && retentionSec.parentElement === cacheScroll, 'retentionSection 必须位于 cacheScroll 内');
      assert(statusBar.getBoundingClientRect().height === 0, 'focus Tab 下 statusBar 不得占据高度');
      assert(retentionSec.getBoundingClientRect().height === 0, 'focus Tab 下 retentionSection 不得占据高度');

      const focusRect = focusScroll.getBoundingClientRect();
      const tabsRect = tabsBar.getBoundingClientRect();
      assert(focusScroll.firstElementChild.getBoundingClientRect().top >= tabsRect.bottom - 1, 'focus 首卡顶部不得被 tabsBar 截断');
      drawer.style.height = '460px';
      void drawer.offsetHeight;
      assert(focusScroll.scrollHeight > focusScroll.clientHeight, 'focusScroll 在 460px 下应可纵向滚动');
      assert((focusScroll.offsetWidth - focusScroll.clientWidth) >= 4, 'focusScroll 原生滚动条不得被隐藏');
      focusScroll.scrollTop = focusScroll.scrollHeight;
      assert(focusScroll.scrollTop > 20, 'focusScroll 应能实际滚到底部');

      drawer.style.height = '';
      document.getElementById('ag-scc-tab-all').click();
      void drawer.offsetHeight;
      assert(!allPanel.hidden && focusPanel.hidden && cachePanel.hidden, '切到全部会话 Tab 后仅 allPanel 可见');
      const anchorBar = document.getElementById('ag-scc-current-anchor-bar');
      assert(anchorBar && !anchorBar.hidden && anchorBar.getBoundingClientRect().height > 10, '1280x820 工况下应展示当前活跃会话锚点条');
      const listEl = document.getElementById('ag-scc-session-list');
      const splitBody = document.getElementById('ag-scc-split-body');
      const footerEl = allPanel.querySelector('.ag-scc-footer');
      const bodyScrollRect = allBodyScroll.getBoundingClientRect();
      const footerRect = footerEl.getBoundingClientRect();
      const drawerRect = drawer.getBoundingClientRect();
      assert(allBodyScroll.scrollHeight <= allBodyScroll.clientHeight + 1, '1280x820 标准桌面视口下 .ag-scc-all-body-scroll 不得出现多余外层纵滚，实际 ' + allBodyScroll.scrollHeight + ' > ' + allBodyScroll.clientHeight);
      assert(bodyScrollRect.bottom <= footerRect.top + 1, '滚动躯干底边必须严格位于底栏之上: ' + bodyScrollRect.bottom + ' > ' + footerRect.top);
      assert(footerRect.bottom <= drawerRect.bottom + 1, '底栏不得被 drawer 裁切: ' + footerRect.bottom + ' > ' + drawerRect.bottom);
      assert(splitBody.getBoundingClientRect().height >= 156, '分栏主体高度不得低于 156px，实际: ' + splitBody.getBoundingClientRect().height);
      assert(listEl.scrollHeight > listEl.clientHeight, '左栏会话列表必须可纵向滚动');
      assert((listEl.offsetWidth - listEl.clientWidth) >= 4, '左栏原生滚动条不得被隐藏');
      listEl.scrollTop = listEl.scrollHeight;
      void listEl.offsetHeight;
      const rows = Array.from(listEl.querySelectorAll('.ag-scc-row'));
      const lastRow = rows[rows.length - 1];
      assert(lastRow, '必须存在会话末行');
      const lastRowRect = lastRow.getBoundingClientRect();
      assert(lastRowRect.bottom <= footerRect.top + 1, '常态左栏滚到底后末行底边不得越过 footer 顶边: ' + lastRowRect.bottom + ' > ' + footerRect.top);
      const hitEl = document.elementFromPoint(lastRowRect.left + lastRowRect.width / 2, lastRowRect.top + lastRowRect.height / 2);
      assert(hitEl && lastRow.contains(hitEl), '常态左栏滚到底后末行中心点必须命中会话行而非 footer');

      drawer.style.height = '560px';
      document.getElementById('ag-scc-tab-cache').click();
      void drawer.offsetHeight;
      assert(!cachePanel.hidden && statusBar.getBoundingClientRect().height > 20 && retentionSec.getBoundingClientRect().height > 80, 'Tab 3 下 statusBar 与 retentionSection 应可见');
      assert((cacheScroll.offsetWidth - cacheScroll.clientWidth) >= 4, 'cacheScroll 原生滚动条不得被隐藏');
      const retChks = Array.from(retentionSec.querySelectorAll('input[type="checkbox"]'));
      assert(retChks.length === 5, '保留策略应有 5 个子项复选框');
      for (const rc of retChks) {
        assert(rc.classList.contains('ag-scc-retention-checkbox'), '保留策略复选框必须具备 ag-scc-retention-checkbox');
        assert(!rc.classList.contains('ag-scc-row-checkbox'), '保留策略复选框不得复用 ag-scc-row-checkbox');
      }
      assert(document.querySelectorAll('.ag-scc-row-checkbox').length === 60, 'ag-scc-row-checkbox 数量必须严格等于会话行数 60');
      storageCtrl.dispose();

      const stage = document.getElementById('stage-root');

      stage.innerHTML =
        '<aside class="bg-sidebar" data-testid="left-sidebar">' +
          '<div id="nav-col" class="flex flex-col gap-1">' +
            '<div class="flex flex-row items-center nav-row-wrap">' +
              '<button type="button" data-testid="automations-button" class="nav-btn-native">自动化</button>' +
            '</div>' +
            '<div class="flex flex-row items-center nav-row-wrap">' +
              '<button type="button" data-testid="plugins-button" class="nav-btn-native">插件</button>' +
            '</div>' +
            '<div class="flex flex-row items-center nav-row-wrap" id="zombie-rescue-wrap">' +
              '<button type="button" class="nav-btn-native ag-panel-rescue-dock-btn"><span class="ag-rescue-lbl">侧栏救援</span></button>' +
            '</div>' +
          '</div>' +
        '</aside>' +
        '<div id="ag-context-meter"><button id="overlay-guard-btn"><span class="ag-rescue-lbl">浮层占位</span></button></div>';

      const cmh1 = window.AGContextMenuHub.createContextMenuHub({
        document,
        window,
        getLang: () => 'zh-CN',
        getTheme: () => 'dark',
        panelRescueButtonPosition: 'sidebar-nav'
      });
      cmh1.start();
      const btns1 = Array.from(document.querySelectorAll('#ag-panel-rescue-dock-btn, .ag-panel-rescue-dock-btn'));
      assert(btns1.length === 1 && btns1[0].id === 'ag-panel-rescue-dock-btn', '去重后应仅保留唯一正式救援按钮');
      assert(document.getElementById('overlay-guard-btn'), '浮层域内包含 .ag-rescue-lbl 的按钮不得被误删');
      const row1 = btns1[0].closest('[data-ag-rescue-row="true"]');
      assert(row1 && row1.parentElement === document.getElementById('nav-col'), '应挂在 #nav-col 下');
      assert(!/\\bflex-row\\b/.test(row1.className), '救援行容器不得保留 flex-row 类');
      for (const attr of ['data-ag-ws-owned', 'data-ag-meter-ui', 'data-ag-plugin-i18n']) {
        assert(btns1[0].getAttribute(attr) === 'true', 'rescueDockBtn 必须包含 ' + attr);
        assert(row1.getAttribute(attr) === 'true', 'rescueDockRow 必须包含 ' + attr);
      }
      const pRect1 = document.querySelector('[data-testid="plugins-button"]').getBoundingClientRect();
      const rRect1 = btns1[0].getBoundingClientRect();
      assert(rRect1.top >= pRect1.bottom - 1 && Math.abs(rRect1.width - pRect1.width) <= 4, '应单列全宽位于插件按钮下方');
      cmh1.dispose();
      assert(!document.getElementById('ag-panel-rescue-dock-btn'), 'dispose 后 #ag-panel-rescue-dock-btn 必须完全移除');
      assert(!document.querySelector('[data-ag-rescue-row="true"]'), 'dispose 后 [data-ag-rescue-row="true"] 必须完全移除');

      stage.innerHTML =
        '<aside class="bg-sidebar" data-testid="left-sidebar">' +
          '<div id="nav-list-plain" class="flex flex-col gap-1">' +
            '<div id="tooltip-wrap-auto" class="w-full">' +
              '<button type="button" data-testid="automations-button" class="nav-btn-native">自动化</button>' +
            '</div>' +
            '<div id="tooltip-wrap-plugins" class="w-full">' +
              '<button type="button" data-testid="plugins-button" class="nav-btn-native">插件</button>' +
            '</div>' +
          '</div>' +
          '<div data-testid="conversation-list-sidebar"></div>' +
        '</aside>';
      const cmh2 = window.AGContextMenuHub.createContextMenuHub({
        document,
        window,
        getLang: () => 'zh-CN',
        getTheme: () => 'dark',
        panelRescueButtonPosition: 'sidebar-nav'
      });
      cmh2.start();
      const row2 = document.querySelector('[data-ag-rescue-row="true"]');
      assert(row2 && row2.parentElement === document.getElementById('nav-list-plain'), 'plainBlockTooltipWrapper 拓扑必须穿透单按钮包装层挂到 #nav-list-plain，实际: ' + row2?.parentElement?.id);
      assert(!document.getElementById('tooltip-wrap-plugins').contains(row2), '不得寄生进 #tooltip-wrap-plugins');
      cmh2.dispose();
      assert(!document.getElementById('ag-panel-rescue-dock-btn') && !document.querySelector('[data-ag-rescue-row="true"]'), 'plainBlockTooltipWrapper dispose 必须移除干净');

      stage.innerHTML =
        '<aside class="bg-sidebar" data-testid="left-sidebar">' +
          '<div id="nav-col-insights" class="flex flex-col gap-1">' +
            '<div id="insights-own-row" data-ag-sidebar-insights-row="true" style="display:flex;flex-direction:column;">' +
              '<button type="button" id="ag-sidebar-insights-btn" class="nav-btn-native">上下文汇总</button>' +
            '</div>' +
          '</div>' +
          '<div data-testid="conversation-list-sidebar"></div>' +
        '</aside>';
      const cmh3 = window.AGContextMenuHub.createContextMenuHub({
        document,
        window,
        getLang: () => 'zh-CN',
        getTheme: () => 'dark',
        panelRescueButtonPosition: 'sidebar-nav'
      });
      cmh3.start();
      const row3 = document.querySelector('[data-ag-rescue-row="true"]');
      assert(row3 && row3.parentElement === document.getElementById('nav-col-insights'), 'onlyInsightsRowFallback 拓扑必须跳过插件自有行挂到 #nav-col-insights，实际: ' + row3?.parentElement?.id);
      assert(!document.getElementById('insights-own-row').contains(row3), '不得寄生进 #insights-own-row 内部');
      cmh3.dispose();
      assert(!document.getElementById('ag-panel-rescue-dock-btn') && !document.querySelector('[data-ag-rescue-row="true"]'), 'onlyInsightsRowFallback dispose 必须移除干净');

      stage.innerHTML =
        '<aside id="left-sb-root" class="bg-sidebar flex flex-col" data-testid="left-sidebar">' +
          '<div id="top-nav-row" class="flex flex-row items-center">' +
            '<button type="button" data-testid="plugins-button" class="nav-btn-native">插件</button>' +
          '</div>' +
          '<div id="conv-list-box" data-testid="conversation-list-sidebar">' +
            '<div data-testid="conversation-row-sidebar" data-cascade-id="c-1"><button data-testid="plugins-button">干扰按钮</button></div>' +
          '</div>' +
          '<div id="account-footer">账号栏</div>' +
        '</aside>';
      const cmh4 = window.AGContextMenuHub.createContextMenuHub({
        document,
        window,
        getLang: () => 'zh-CN',
        getTheme: () => 'dark',
        panelRescueButtonPosition: 'sidebar-nav'
      });
      cmh4.start();
      const leftRoot = document.getElementById('left-sb-root');
      const row4 = document.querySelector('[data-ag-rescue-row="true"]');
      const childrenIds = Array.from(leftRoot.children).map((el) => el.id || el.getAttribute('data-ag-rescue-row'));
      assert(row4 && row4.parentElement === leftRoot, 'outerAsideRootBoundary 应挂在 #left-sb-root 下');
      assert(row4.previousElementSibling === document.getElementById('top-nav-row'), 'outerAsideRootBoundary 必须紧跟 #top-nav-row 之后，实际顺序: ' + JSON.stringify(childrenIds));
      assert(row4.nextElementSibling === document.getElementById('conv-list-box'), 'outerAsideRootBoundary 必须位于 conversation-list-sidebar 与 #account-footer 之前，实际顺序: ' + JSON.stringify(childrenIds));
      cmh4.syncPanelRescueDock();
      assert(row4.previousElementSibling === document.getElementById('top-nav-row') && row4.nextElementSibling === document.getElementById('conv-list-box'), '重复 syncPanelRescueDock 后顺序必须保持幂等稳定');
      cmh4.dispose();
      assert(!document.getElementById('ag-panel-rescue-dock-btn') && !document.querySelector('[data-ag-rescue-row="true"]'), 'outerAsideRootBoundary dispose 必须移除干净');
      `
    );

    await runHarness(
      'short-viewport-1020x520',
      1020,
      520,
      `
      const { cid0, snapshot } = buildSnapshot();
      const storageCtrl = window.__AGSessionStorageUi.createSessionStorageUiController({
        document,
        window,
        lang: 'zh-CN',
        activeConversationId: cid0,
        getActiveConversationId: () => cid0,
        getHeaderElement: () => document.querySelector('[data-testid="conversation-header"]'),
        initialSnapshot: snapshot,
        onReclaimStorage: async () => ({ ok: true })
      });
      storageCtrl.start();
      storageCtrl.openCleanupCenter({ initialTab: 'all', focusSessionId: cid0, refreshOnOpen: false });

      const drawer = document.querySelector('#ag-storage-cleanup-modal .ag-scc-drawer');
      const allPanel = document.getElementById('ag-scc-panel-all');
      const allBodyScroll = document.getElementById('ag-scc-all-body-scroll');
      const splitBody = document.getElementById('ag-scc-split-body');
      const listEl = document.getElementById('ag-scc-session-list');
      const footerEl = allPanel.querySelector('.ag-scc-footer');

      drawer.style.height = '395px';
      void drawer.offsetHeight;
      const bodyScrollRect0 = allBodyScroll.getBoundingClientRect();
      const footerRect0 = footerEl.getBoundingClientRect();
      const drawerRect0 = drawer.getBoundingClientRect();
      assert(splitBody.getBoundingClientRect().height >= 154, '矮视口下 splitBody 仍须保底 >= 154px，实际: ' + splitBody.getBoundingClientRect().height);
      assert(allBodyScroll.scrollHeight > allBodyScroll.clientHeight, '矮视口下 .ag-scc-all-body-scroll 必须平滑接管外层兜底纵滚');
      assert(bodyScrollRect0.bottom <= footerRect0.top + 1, '矮视口初始滚位下滚动躯干底边必须 <= footer 顶边: ' + bodyScrollRect0.bottom + ' > ' + footerRect0.top);
      assert(footerRect0.bottom <= drawerRect0.bottom + 1, '矮视口下 footer 必须完整贴底无裁切');

      allBodyScroll.scrollTop = allBodyScroll.scrollHeight;
      listEl.scrollTop = listEl.scrollHeight;
      void drawer.offsetHeight;
      const bodyScrollRect1 = allBodyScroll.getBoundingClientRect();
      const footerRect1 = footerEl.getBoundingClientRect();
      assert(bodyScrollRect1.bottom <= footerRect1.top + 1, '矮视口滚到底后滚动躯干底边仍须 <= footer 顶边');
      const rows = Array.from(listEl.querySelectorAll('.ag-scc-row'));
      const lastRow = rows[rows.length - 1];
      assert(lastRow, '矮视口下必须存在会话末行');
      const lastRowRect = lastRow.getBoundingClientRect();
      assert(lastRowRect.bottom <= footerRect1.top + 1, '矮视口滚到底后末行底边必须 <= footer 顶边: ' + lastRowRect.bottom + ' > ' + footerRect1.top);
      const hitEl = document.elementFromPoint(lastRowRect.left + lastRowRect.width / 2, lastRowRect.top + lastRowRect.height / 2);
      assert(hitEl && lastRow.contains(hitEl), '矮视口左栏滚到底后末行中心点必须命中会话行，绝不被 footer 遮挡');

      storageCtrl.dispose();
      `
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
