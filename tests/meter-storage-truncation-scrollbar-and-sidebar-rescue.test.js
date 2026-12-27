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

test('1. 静态契约：存储清理中心状态卡与留存清理归属 cacheScroll，滚动容器豁免 overlay-scrollbars，侧栏救援强制单列与僵尸清理', () => {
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

  for (const attrTarget of [
    "focusScroll.setAttribute('data-native-scrollbar', 'true')",
    "allPanel.setAttribute('data-native-scrollbar', 'true')",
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

test('2. 真浏览器 E2E：宿主 overlay-scrollbars 下存储清理中心三 Tab 零截断、滚动条可见可滚，及矮视口兜底与侧栏救援单列防重', async (t) => {
  const browser = findBrowserExecutable();
  if (!browser) {
    t.skip('未检测到本机 Chromium/Edge 可执行文件');
    return;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-storage-sidebar-e2e-'));
  try {
    const htmlFile = path.join(tmp, 'harness.html');
    const storagePath = path.join(ROOT, 'src', 'renderer', 'session-storage-ui.js');
    const cmhPath = path.join(ROOT, 'src', 'renderer', 'context-menu-hub.js');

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
      width: 1280px;
      height: 860px;
      background: #14161a;
      color: #e5e7eb;
      font-family: system-ui, -apple-system, sans-serif;
      overflow: hidden;
    }
    /* 模拟 Antigravity 2.43.1 宿主 .overlay-scrollbars 隐藏所有未声明 data-native-scrollbar="true" 的原生滚动条 */
    .overlay-scrollbars *:not([data-native-scrollbar="true"])::-webkit-scrollbar {
      display: none !important;
      width: 0 !important;
      height: 0 !important;
    }
    /* 模拟宿主全局 [role="tablist"] / [role="tab"] 干扰 */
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
  <script src="${pathToFileURL(storagePath).href}"></script>
  <script src="${pathToFileURL(cmhPath).href}"></script>
</head>
<body>
  <header data-testid="conversation-header" style="height:40px;display:flex;align-items:center;"></header>
  <aside class="bg-sidebar" data-testid="left-sidebar">
    <div id="nav-col" class="flex flex-col gap-1">
      <div class="flex flex-row items-center nav-row-wrap">
        <button type="button" data-testid="automations-button" class="nav-btn-native">自动化</button>
      </div>
      <div class="flex flex-row items-center nav-row-wrap">
        <button type="button" data-testid="plugins-button" class="nav-btn-native">插件</button>
      </div>
      <!-- 模拟 React hydration 剥离 id 后残留的侧栏救援僵尸按钮 -->
      <div class="flex flex-row items-center nav-row-wrap" id="zombie-rescue-wrap">
        <button type="button" class="nav-btn-native ag-panel-rescue-dock-btn">
          <span class="ag-rescue-lbl">侧栏救援</span>
        </button>
      </div>
    </div>
  </aside>
  <script>
    (async () => {
      const assert = (cond, msg) => {
        if (!cond) throw new Error('ASSERT FAILED: ' + msg);
      };

      const MB = 1024 * 1024;
      const nowMs = Date.now();
      const cid0 = '11111111-1111-4111-8111-111111111111';
      const sessions = [];
      for (let i = 0; i < 240; i += 1) {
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
          draftPreview: i === 0 ? '这是一段用于测试当前会话卡片高度的草稿内容' : '',
          bookmarkCount: i === 0 ? 3 : 0,
          bookmarkBytes: i === 0 ? 4096 : 0,
          bookmarksPreview: i === 0 ? [
            { id: 'b1', snippet: '书签条目 1' },
            { id: 'b2', snippet: '书签条目 2' },
            { id: 'b3', snippet: '书签条目 3' }
          ] : []
        });
      }

      const storageCtrl = window.__AGSessionStorageUi.createSessionStorageUiController({
        document,
        window,
        lang: 'zh-CN',
        activeConversationId: cid0,
        getActiveConversationId: () => cid0,
        getHeaderElement: () => document.querySelector('[data-testid="conversation-header"]'),
        initialSnapshot: {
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
        },
        onReclaimStorage: async () => ({ ok: true })
      });

      storageCtrl.start();
      storageCtrl.openCleanupCenter({ initialTab: 'focus', focusSessionId: cid0, refreshOnOpen: false });

      const drawer = document.querySelector('#ag-storage-cleanup-modal .ag-scc-drawer');
      const tabsBar = document.getElementById('ag-scc-scope-tabs');
      const focusPanel = document.getElementById('ag-scc-panel-focus');
      const focusScroll = document.getElementById('ag-scc-focus-content');
      const allPanel = document.getElementById('ag-scc-panel-all');
      const cachePanel = document.getElementById('ag-scc-panel-cache');
      const cacheScroll = cachePanel.querySelector('.ag-scc-cache-scroll');
      const statusBar = document.getElementById('ag-scc-status-storage-bar');
      const retentionSec = document.getElementById('ag-scc-plugin-stats-retention-section');

      assert(cacheScroll.contains(statusBar), 'statusBar 必须位于 cacheScroll 内');
      assert(cacheScroll.contains(retentionSec), 'retentionSection 必须位于 cacheScroll 内');
      assert(statusBar.parentElement === cacheScroll, 'statusBar 直接父节点应为 cacheScroll');
      assert(retentionSec.parentElement === cacheScroll, 'retentionSection 直接父节点应为 cacheScroll');

      // Tab 1 (focus): statusBar / retentionSection 不可见，不挤压 focusPanel，顶部概览卡无截断
      assert(statusBar.getBoundingClientRect().height === 0, 'focus Tab 下 statusBar 不得占据高度');
      assert(retentionSec.getBoundingClientRect().height === 0, 'focus Tab 下 retentionSection 不得占据高度');
      const drawerRect = drawer.getBoundingClientRect();
      const tabsRect = tabsBar.getBoundingClientRect();
      const focusRect = focusScroll.getBoundingClientRect();
      const firstCardRect = focusScroll.firstElementChild.getBoundingClientRect();
      assert(focusRect.height >= drawerRect.height - 160, 'focusScroll 应占据弹窗主体高度，实际 ' + focusRect.height + ' / ' + drawerRect.height);
      assert(firstCardRect.top >= tabsRect.bottom - 1, 'focus 首卡顶部不得被 tabsBar 截断: ' + firstCardRect.top + ' < ' + tabsRect.bottom);
      // 强制小高度检验 focusScroll 原生滚动条（不被 .overlay-scrollbars 吞没）且可滚动
      drawer.style.height = '460px';
      void drawer.offsetHeight;
      assert(focusScroll.scrollHeight > focusScroll.clientHeight, 'focusScroll 在 460px 下应可纵向滚动');
      const focusSbWidth = focusScroll.offsetWidth - focusScroll.clientWidth;
      assert(focusSbWidth >= 4, 'focusScroll 原生滚动条不得被 .overlay-scrollbars 隐藏，实际宽度: ' + focusSbWidth);
      focusScroll.scrollTop = focusScroll.scrollHeight;
      assert(focusScroll.scrollTop > 20, 'focusScroll 应能实际滚动到底部');

      // 恢复标准高度并切到 Tab 2 (all)
      drawer.style.height = '';
      document.getElementById('ag-scc-tab-all').click();
      void drawer.offsetHeight;
      assert(!allPanel.hidden && focusPanel.hidden && cachePanel.hidden, '切到全部会话 Tab 后仅 allPanel 可见');
      const listEl = document.getElementById('ag-scc-session-list');
      const splitBody = document.getElementById('ag-scc-split-body');
      const footerEl = allPanel.querySelector('.ag-scc-footer');
      const listRect = listEl.getBoundingClientRect();
      const footerRect = footerEl.getBoundingClientRect();
      const drawerRect2 = drawer.getBoundingClientRect();
      assert(listRect.height >= 180, '全部会话列表高度不得被压扁截断，实际: ' + listRect.height);
      assert(footerRect.bottom <= drawerRect2.bottom + 1, '底部操作栏不得被 drawer overflow:hidden 截断: ' + footerRect.bottom + ' > ' + drawerRect2.bottom);
      assert(listEl.scrollHeight > listEl.clientHeight, '240 条会话列表必须可纵向滚动');
      const listSbWidth = listEl.offsetWidth - listEl.clientWidth;
      assert(listSbWidth >= 4, '全部会话列表滚动条不得被 .overlay-scrollbars 隐藏，实际宽度: ' + listSbWidth);
      listEl.scrollTop = 600;
      assert(listEl.scrollTop >= 400, '全部会话列表必须能正常滚动');

      // 极端矮弹窗（440px）兜底检验：splitBody 保底 >= 180px 且 allPanel 可滚动到达 footer
      drawer.style.height = '440px';
      void drawer.offsetHeight;
      assert(splitBody.getBoundingClientRect().height >= 178, '440px 矮弹窗下 splitBody 仍须保底高度，实际: ' + splitBody.getBoundingClientRect().height);
      assert(allPanel.scrollHeight > allPanel.clientHeight, '440px 矮弹窗下 allPanel 应开启兜底纵滚');
      allPanel.scrollTop = allPanel.scrollHeight;
      const footerAfterScroll = footerEl.getBoundingClientRect();
      const allPanelRect = allPanel.getBoundingClientRect();
      assert(footerAfterScroll.bottom <= allPanelRect.bottom + 2, '440px 矮弹窗滚到底部后 footer 应完整可见');

      // 切到 Tab 3 (cache)：statusBar、retentionSection 与 vaultCard 均在 cacheScroll 内且可滚
      drawer.style.height = '560px';
      document.getElementById('ag-scc-tab-cache').click();
      void drawer.offsetHeight;
      assert(!cachePanel.hidden, '全局缓存与保险箱 Tab 应可见');
      assert(statusBar.getBoundingClientRect().height > 20, 'cache Tab 下 statusBar 应可见');
      assert(retentionSec.getBoundingClientRect().height > 80, 'cache Tab 下 retentionSection 应可见');
      assert(cacheScroll.scrollHeight > cacheScroll.clientHeight, 'cacheScroll 在 560px 高度下应可纵向滚动');
      const cacheSbWidth = cacheScroll.offsetWidth - cacheScroll.clientWidth;
      assert(cacheSbWidth >= 4, 'cacheScroll 原生滚动条不得被 .overlay-scrollbars 隐藏，实际宽度: ' + cacheSbWidth);
      cacheScroll.scrollTop = cacheScroll.scrollHeight;
      assert(cacheScroll.scrollTop > 20, 'cacheScroll 应可顺利滚动到底部查看保险箱与受保护资产');
      const retChk = retentionSec.querySelector('input[type="checkbox"]');
      assert(retChk && retChk.classList.contains('ag-scc-row-checkbox'), 'retention 复选框应使用统一主题样式类');

      // 场景 4：侧栏救援在 Antigravity 2.43.1（无 sidebar-navigation-items、flex-row 行包裹、存在无 id 僵尸节点）下的单列挂载与去重
      const cmhCtrl = window.AGContextMenuHub.createContextMenuHub({
        document,
        window,
        getLang: () => 'zh-CN',
        getTheme: () => 'dark',
        panelRescueButtonPosition: 'sidebar-nav'
      });
      cmhCtrl.start();
      const rescueBtns = Array.from(document.querySelectorAll('#ag-panel-rescue-dock-btn, .ag-panel-rescue-dock-btn'));
      assert(rescueBtns.length === 1, '侧栏救援必须清理僵尸节点后仅保留唯一入口，实际: ' + rescueBtns.length);
      const rescueBtn = rescueBtns[0];
      assert(rescueBtn.id === 'ag-panel-rescue-dock-btn', '保留节点必须具有正式 ID');
      const navCol = document.getElementById('nav-col');
      assert(navCol.contains(rescueBtn), '缺少 sidebar-navigation-items 时必须回退挂载到外层纵向导航列 #nav-col');
      const rescueRow = rescueBtn.closest('[data-ag-rescue-row="true"]');
      assert(rescueRow && rescueRow.parentElement === navCol, '侧栏救援行容器必须直接位于纵向导航列下');
      assert(!/\\bflex-row\\b/.test(rescueRow.className), '侧栏救援行容器不得保留 flex-row 类: ' + rescueRow.className);
      const pluginsRect = document.querySelector('[data-testid="plugins-button"]').getBoundingClientRect();
      const rescueRect = rescueBtn.getBoundingClientRect();
      assert(rescueRect.top >= pluginsRect.bottom - 1, '侧栏救援必须位于插件按钮下方而非横向并排: ' + rescueRect.top + ' vs ' + pluginsRect.bottom);
      assert(Math.abs(rescueRect.width - pluginsRect.width) <= 4, '侧栏救援宽度应与上方原生导航按钮一致，不被横向挤压: ' + rescueRect.width + ' vs ' + pluginsRect.width);

      cmhCtrl.stop?.();
      storageCtrl.dispose?.();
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
        '--window-size=1280,860',
        '--user-data-dir=' + path.join(tmp, 'prof'),
        '--virtual-time-budget=15000',
        '--dump-dom',
        pathToFileURL(htmlFile).href
      ],
      { encoding: 'utf8', timeout: 45000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
    );

    const bodyMatch = dom.match(/<body[^>]*>([\s\S]*?)<\/body>/);
    const body = bodyMatch ? bodyMatch[1].trim() : dom.slice(-400);
    assert.equal(body, 'PASS', `存储清理中心防截断/滚动条与侧栏救援 E2E 失败: ${body}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
