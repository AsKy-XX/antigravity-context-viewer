(function initUsageReportStudioModule(globalScope) {
  'use strict';

  const STUDIO_HOST_ID = 'ag-usage-report-studio-host';
  const STUDIO_STYLE_ID = 'ag-usage-report-studio-style';
  const CONFIRM_HOST_ID = 'ag-usage-report-public-confirm-host';
  const EXPORT_DOCK_ID = 'ag-usage-report-export-dock';
  const FLOATING_TOAST_ID = 'ag-usage-report-toast';
  const HANDOFF_BANNER_ID = 'ag-usage-report-handoff-banner';
  const CUSTOM_PALETTE_STORAGE_KEY = 'ag_usage_report_custom_palette_v1';
  const BADGE_STYLE_STORAGE_KEY = 'ag_usage_report_badge_style_v2';
  const NEW_CHAT_LABEL_RE = /^(?:new conversation|new chat|\u65b0\u5efa\u4f1a\u8bdd|\u65b0\u5c0d\u8a71)$/i;

  const USAGE_REPORT_I18N = Object.freeze({
    'zh-CN': Object.freeze({
      studioTitle: '使用报告与分享工坊',
      closeBtn: '关闭',
      periodLabel: '统计周期',
      period7d: '近 7 天',
      period30d: '近 30 天',
      period90d: '近 90 天',
      period1y: '近一年',
      periodAll: '全部历史',
      themeLabel: '报告配色',
      themeHost: '跟随本地主题',
      themeCustom: '自定义配色',
      themeOnyx: '午夜流光',
      themeAurora: '霓虹极光',
      themeIvory: '艺术刊物',
      themeCobalt: '星海熔金',
      customPaletteLabel: '自定义专属色板',
      customAccent: '主氛围色',
      customAccent2: '渐变光晕',
      customBg: '画布底色',
      syncHostColorsBtn: '提取当前主题色',
      layoutLabel: '版式比例',
      layoutScroll: '沉浸长卷',
      layout16x9: '16:9 横卡',
      layout4x5: '4:5 竖卡',
      privacyLabel: '隐私保护设置',
      pathsLockedBadge: '本机绝对路径已永久屏蔽（不可关闭）',
      hideTitles: '隐藏会话标题（仅显示匿名序号）',
      hideEmail: '隐藏账号邮箱',
      hideProjects: '匿名化项目名称（Project A/B）',
      hideCosts: '隐藏 API 费用金额',
      hideTimestamps: '模糊精确日期与分钟作息',
      exportLabel: '本地导出',
      copyPngBtn: '复制高清图片',
      copySummaryCardBtn: '复制高清摘要卡 (4:5)',
      downloadPngBtn: '下载 PNG',
      exportHtmlBtn: '导出单文件 HTML',
      exportPdfBtn: '导出高清 PDF',
      exportMdBtn: '导出 Markdown',
      exportStageDialog: '请在系统对话框中选择保存位置…',
      exportStagePreparing: '正在准备报告数据…',
      exportStageComposing: '正在编排高保真静态画布…',
      exportStageRendering: '正在高精度渲染画面…',
      exportStageRenderingPage: '正在渲染第 {cur}/{total} 页…',
      exportStageWriting: '正在安全写入本地文件…',
      exportCancelBtn: '取消导出',
      exportRevealBtn: '打开所在文件夹',
      ghSectionTitle: '托管到 GitHub Pages',
      ghDeployBtn: '交给 AI 托管到 GitHub Pages (@{login})',
      ghLoginNeeded: '检测到 gh CLI 未登录，请先授权 GitHub CLI。',
      ghLoginBtn: '登录 GitHub CLI',
      ghMissingHint: '未检测到 gh CLI，可先复制 HTML 托管指令或直接导出单文件 HTML 手动托管。',
      copyPromptBtn: '复制 HTML 托管指令',
      loadingPreview: '正在生成使用报告预览…',
      retryBtn: '重试',
      previewIframeTitle: 'Antigravity 使用报告实时预览',
      confirmTitle: '公开发布前隐私确认',
      confirmIntro: '点击确认后，将按下方公开隐私基线导出本报告的单文件交互式 HTML，并由 AI 原样部署到 GitHub Pages 返回最终公开网址（不影响当前本地预览）。任何取消勾选的项目都会对外公开展示：',
      confirmExposedWarn: '本次将公开包含：{items}',
      confirmAllSafe: '已启用最高公开安全基线（隐藏邮箱、项目名、费用、标题与精确时间）。',
      confirmCancelBtn: '取消',
      confirmProceedBtn: '导出 HTML 并填入 AI 对话框',
      toastCopiedPng: '已将 2× 高清报告图片复制到剪贴板',
      toastCopiedSummaryCard: '已复制 4:5 高清摘要卡到剪贴板（完整长卷请点「下载 PNG」）',
      toastClipboardFallback: '剪贴板不可用，请改点「下载 PNG」',
      toastExportSaved: '已导出：{file}',
      toastExportCanceled: '已取消导出',
      toastExportLocked: '目标文件正被其他程序占用，请关闭后重试或另存为新文件名',
      toastPrintOpened: '已打开系统打印预览窗口',
      toastRenderBusy: '已有导出任务正在进行，请稍候再试',
      toastPromptPrefilled: '已导出报告单文件 HTML 并预填至空白新对话（不会自动发送），请核对后手动发送以获取公开网址',
      toastDraftPreserved: '已导出报告单文件 HTML；检测到当前输入框有未发送草稿，已保留草稿并将托管指令复制到剪贴板，请切至新对话手动粘贴',
      toastPromptCopied: '已导出报告单文件 HTML 并将托管指令复制到剪贴板，请在新对话输入框中按 Ctrl+V / ⌘+V 手动粘贴发送',
      toastAuthStarted: '已打开 GitHub CLI 浏览器登录，完成后将自动刷新状态',
      exposed_email: '账号邮箱',
      exposed_projectNames: '项目名称',
      exposed_costs: 'API 费用',
      exposed_sessionTitles: '会话标题',
      exposed_exactTimestamps: '精确时间戳',
      handoffRegionLabel: 'GitHub Pages 托管引导',
      handoffTitlePrefilled: '已导出报告 HTML 并填入新对话（不会自动发送）',
      handoffBodyPrefilled: '核对输入框中的部署指令后手动发送，AI 将直接原样部署 index.html 到 GitHub Pages 并返回最终公开访问网址。',
      handoffTitleClipboard: '已导出报告 HTML，请按 {shortcut} 手动粘贴部署指令',
      handoffBodyClipboard: '输入框暂未接受自动填入，GitHub Pages 托管指令已复制到剪贴板。请点击下方新对话输入框并按 {shortcut} 粘贴发送，AI 将原样部署 index.html 并返回公开网址。',
      handoffTitleDraft: '已保留未发送草稿，请切至新对话按 {shortcut} 粘贴',
      handoffBodyDraft: '检测到当前输入框有未发送内容，已为您保留原草稿并导出报告 HTML。托管指令已复制到剪贴板，请在空白新对话中按 {shortcut} 粘贴发送。',
      handoffTitleCopiedOnly: '已导出报告 HTML 并复制托管指令（请按 {shortcut} 粘贴）',
      handoffBodyCopiedOnly: '已生成脱敏单文件 index.html 并复制 GitHub Pages 托管指令。新建空白对话并按 {shortcut} 粘贴发送，AI 将原样部署并返回公开网址。',
      handoffTitlePasted: '检测到已粘贴部署指令，核对后即可发送',
      handoffRetryPrefillBtn: '再次尝试填入输入框',
      handoffCopyAgainBtn: '重新复制指令',
      handoffCopiedFeedback: '已重新复制',
      handoffOpenHtmlDirBtn: '打开已导出 HTML 目录',
      handoffCloseBtn: '关闭',
      handoffUrlHint: '预计公开网址：{url}',
      handoffRetrySuccess: '已成功填入新对话输入框（不会自动发送），核对后即可发送。',
      handoffRetryFailed: '仍未能自动填入，请直接点击下方聊天输入框并按 {shortcut} 手动粘贴。',
      confirmLockedFloorSummary: '本机路径、会话标题、项目名称与 API 费用已默认锁定隐藏（不写入公开 HTML）'
    }),
    'zh-TW': Object.freeze({
      studioTitle: '使用報告與分享工坊',
      closeBtn: '關閉',
      periodLabel: '統計週期',
      period7d: '近 7 天',
      period30d: '近 30 天',
      period90d: '近 90 天',
      period1y: '近一年',
      periodAll: '全部歷史',
      themeLabel: '報告配色',
      themeHost: '跟隨本機主題',
      themeCustom: '自訂配色',
      themeOnyx: '午夜流光',
      themeAurora: '霓虹極光',
      themeIvory: '藝術刊物',
      themeCobalt: '星海熔金',
      customPaletteLabel: '自訂專屬色板',
      customAccent: '主氛圍色',
      customAccent2: '漸層光暈',
      customBg: '畫布底色',
      syncHostColorsBtn: '擷取目前主題色',
      layoutLabel: '版式比例',
      layoutScroll: '沉浸長卷',
      layout16x9: '16:9 橫卡',
      layout4x5: '4:5 豎卡',
      privacyLabel: '隱私保護設定',
      pathsLockedBadge: '本機絕對路徑已永久屏蔽（不可關閉）',
      hideTitles: '隱藏工作階段標題（僅顯示匿名序號）',
      hideEmail: '隱藏帳號信箱',
      hideProjects: '匿名化專案名稱（Project A/B）',
      hideCosts: '隱藏 API 費用金額',
      hideTimestamps: '模糊精確日期與分鐘作息',
      exportLabel: '本機匯出',
      copyPngBtn: '複製高畫質圖片',
      copySummaryCardBtn: '複製高畫質摘要卡 (4:5)',
      downloadPngBtn: '下載 PNG',
      exportHtmlBtn: '匯出單檔 HTML',
      exportPdfBtn: '匯出高畫質 PDF',
      exportMdBtn: '匯出 Markdown',
      exportStageDialog: '請在系統對話框中選擇儲存位置…',
      exportStagePreparing: '正在準備報告資料…',
      exportStageComposing: '正在編排高保真靜態畫布…',
      exportStageRendering: '正在高精度渲染畫面…',
      exportStageRenderingPage: '正在渲染第 {cur}/{total} 頁…',
      exportStageWriting: '正在安全寫入本機檔案…',
      exportCancelBtn: '取消匯出',
      exportRevealBtn: '開啟所在資料夾',
      ghSectionTitle: '託管至 GitHub Pages',
      ghDeployBtn: '交給 AI 託管至 GitHub Pages (@{login})',
      ghLoginNeeded: '偵測到 gh CLI 尚未登入，請先授權 GitHub CLI。',
      ghLoginBtn: '登入 GitHub CLI',
      ghMissingHint: '未偵測到 gh CLI，可先複製 HTML 託管指令或匯出單檔 HTML 手動託管。',
      copyPromptBtn: '複製 HTML 託管指令',
      loadingPreview: '正在產生使用報告預覽…',
      retryBtn: '重試',
      previewIframeTitle: 'Antigravity 使用報告即時預覽',
      confirmTitle: '公開發佈前隱私確認',
      confirmIntro: '點擊確認後，將依下方公開隱私基線匯出本報告的單檔互動 HTML，並由 AI 原樣部署至 GitHub Pages 回傳最終公開網址（不影響目前本機預覽）。任何取消勾選的項目都會對外公開顯示：',
      confirmExposedWarn: '本次將公開包含：{items}',
      confirmAllSafe: '已啟用最高公開安全基線（隱藏信箱、專案名、費用、標題與精確時間）。',
      confirmCancelBtn: '取消',
      confirmProceedBtn: '匯出 HTML 並填入 AI 對話框',
      toastCopiedPng: '已將 2× 高畫質報告圖片複製到剪貼簿',
      toastCopiedSummaryCard: '已複製 4:5 高畫質摘要卡到剪貼簿（完整長卷請點「下載 PNG」）',
      toastClipboardFallback: '剪貼簿不可用，請改點「下載 PNG」',
      toastExportSaved: '已匯出：{file}',
      toastExportCanceled: '已取消匯出',
      toastExportLocked: '目標檔案正被其他程式佔用，請關閉後重試或另存為新檔名',
      toastPrintOpened: '已開啟系統列印預覽視窗',
      toastRenderBusy: '已有匯出任務進行中，請稍候再試',
      toastPromptPrefilled: '已匯出報告單檔 HTML 並預填至空白新對話（不會自動發送），請確認後手動發送以取得公開網址',
      toastDraftPreserved: '已匯出報告單檔 HTML；偵測到目前輸入框有未發送草稿，已保留草稿並將託管指令複製到剪貼簿，請切至新對話手動貼上',
      toastPromptCopied: '已匯出報告單檔 HTML 並將託管指令複製到剪貼簿，請在新對話輸入框按 Ctrl+V / ⌘+V 手動貼上發送',
      toastAuthStarted: '已開啟 GitHub CLI 瀏覽器登入，完成後將自動更新狀態',
      exposed_email: '帳號信箱',
      exposed_projectNames: '專案名稱',
      exposed_costs: 'API 費用',
      exposed_sessionTitles: '工作階段標題',
      exposed_exactTimestamps: '精確時間戳',
      handoffRegionLabel: 'GitHub Pages 託管引導',
      handoffTitlePrefilled: '已匯出報告 HTML 並填入新對話（不會自動發送）',
      handoffBodyPrefilled: '核對輸入框中的部署指令後手動發送，AI 將直接原樣部署 index.html 至 GitHub Pages 並回傳最終公開網址。',
      handoffTitleClipboard: '已匯出報告 HTML，請按 {shortcut} 手動貼上部署指令',
      handoffBodyClipboard: '輸入框暫未接受自動填入，GitHub Pages 託管指令已複製到剪貼簿。請點擊下方新對話輸入框並按 {shortcut} 貼上發送，AI 將原樣部署 index.html 並回傳公開網址。',
      handoffTitleDraft: '已保留未發送草稿，請切至新對話按 {shortcut} 貼上',
      handoffBodyDraft: '偵測到目前輸入框有未發送內容，已為您保留原草稿並匯出報告 HTML。託管指令已複製到剪貼簿，請在空白新對話中按 {shortcut} 貼上發送。',
      handoffTitleCopiedOnly: '已匯出報告 HTML 並複製託管指令（請按 {shortcut} 貼上）',
      handoffBodyCopiedOnly: '已產生脫敏單檔 index.html 並複製 GitHub Pages 託管指令。新建空白對話並按 {shortcut} 貼上發送，AI 將原樣部署並回傳公開網址。',
      handoffTitlePasted: '偵測到已貼上部署指令，核對後即可發送',
      handoffRetryPrefillBtn: '再次嘗試填入輸入框',
      handoffCopyAgainBtn: '重新複製指令',
      handoffCopiedFeedback: '已重新複製',
      handoffOpenHtmlDirBtn: '開啟已匯出 HTML 資料夾',
      handoffCloseBtn: '關閉',
      handoffUrlHint: '預計公開網址：{url}',
      handoffRetrySuccess: '已成功填入新對話輸入框（不會自動發送），核對後即可發送。',
      handoffRetryFailed: '仍未能自動填入，請直接點擊下方聊天輸入框並按 {shortcut} 手動貼上。',
      confirmLockedFloorSummary: '本機路徑、工作階段標題、專案名稱與 API 費用已預設鎖定隱藏（不寫入公開 HTML）'
    }),
    en: Object.freeze({
      studioTitle: 'Usage Report & Share Studio',
      closeBtn: 'Close',
      periodLabel: 'Time Period',
      period7d: '7D',
      period30d: '30D',
      period90d: '90D',
      period1y: '1Y',
      periodAll: 'All',
      themeLabel: 'Color Theme',
      themeHost: 'Match IDE Theme',
      themeCustom: 'Custom',
      themeOnyx: 'Noir Violet',
      themeAurora: 'Neon Aurora',
      themeIvory: 'Editorial',
      themeCobalt: 'Sunset Gold',
      customPaletteLabel: 'Custom Color Palette',
      customAccent: 'Accent',
      customAccent2: 'Glow',
      customBg: 'Canvas',
      syncHostColorsBtn: 'Sample Host Theme',
      layoutLabel: 'Layout',
      layoutScroll: 'Interactive Story',
      layout16x9: '16:9 Landscape',
      layout4x5: '4:5 Portrait',
      privacyLabel: 'Privacy Controls',
      pathsLockedBadge: 'Local absolute paths permanently stripped (locked)',
      hideTitles: 'Hide session titles (anonymous refs only)',
      hideEmail: 'Hide account email',
      hideProjects: 'Anonymize project names (Project A/B)',
      hideCosts: 'Hide API cost amounts',
      hideTimestamps: 'Coarsen exact dates & timestamps',
      exportLabel: 'Local Export',
      copyPngBtn: 'Copy HD PNG',
      copySummaryCardBtn: 'Copy Summary Card (4:5)',
      downloadPngBtn: 'Download PNG',
      exportHtmlBtn: 'Export Single-File HTML',
      exportPdfBtn: 'Export HD PDF',
      exportMdBtn: 'Export Markdown',
      exportStageDialog: 'Choose save location in system dialog…',
      exportStagePreparing: 'Preparing report data…',
      exportStageComposing: 'Composing high-fidelity layout…',
      exportStageRendering: 'Rendering high-DPI frames…',
      exportStageRenderingPage: 'Rendering page {cur}/{total}…',
      exportStageWriting: 'Writing file safely…',
      exportCancelBtn: 'Cancel',
      exportRevealBtn: 'Show in Folder',
      ghSectionTitle: 'Host on GitHub Pages',
      ghDeployBtn: 'Hand off to AI for GitHub Pages (@{login})',
      ghLoginNeeded: 'gh CLI is installed but not signed in. Authorize GitHub CLI first.',
      ghLoginBtn: 'Sign in to GitHub CLI',
      ghMissingHint: 'gh CLI was not detected. Copy the HTML deploy prompt or export single-file HTML manually.',
      copyPromptBtn: 'Copy HTML Deploy Prompt',
      loadingPreview: 'Building usage report preview…',
      retryBtn: 'Retry',
      previewIframeTitle: 'Antigravity Usage Report Live Preview',
      confirmTitle: 'Public Privacy Confirmation',
      confirmIntro: 'Confirming exports this report as a privacy-sanitized single-file interactive HTML and hands AI the exact deployment prompt to publish it as-is to GitHub Pages and return your live URL (without altering your local preview). Any unchecked item below will be included publicly:',
      confirmExposedWarn: 'Will publicly include: {items}',
      confirmAllSafe: 'Strict public privacy floor active (email, projects, costs, titles & exact timestamps hidden).',
      confirmCancelBtn: 'Cancel',
      confirmProceedBtn: 'Export HTML & Prefill AI Chat',
      toastCopiedPng: 'Copied 2× HD report image to clipboard',
      toastCopiedSummaryCard: 'Copied 4:5 HD summary card to clipboard (use Download PNG for the full scroll)',
      toastClipboardFallback: 'Clipboard unavailable; please use Download PNG instead',
      toastExportSaved: 'Exported: {file}',
      toastExportCanceled: 'Export canceled',
      toastExportLocked: 'Target file is open in another app. Close it or choose a different filename.',
      toastPrintOpened: 'Opened system print preview',
      toastRenderBusy: 'Another export is already in progress; please wait',
      toastPromptPrefilled: 'Exported single-file HTML and prefilled into a blank new chat (never auto-sent). Review and send to get your live URL.',
      toastDraftPreserved: 'Exported single-file HTML. Unsent draft detected in composer; preserved your draft and copied the deploy prompt to clipboard — switch to a blank chat and press Ctrl+V / ⌘+V to paste.',
      toastPromptCopied: 'Exported single-file HTML and copied the GitHub Pages deploy prompt to clipboard. Click the new chat input and press Ctrl+V / ⌘+V to paste.',
      toastAuthStarted: 'Opened GitHub CLI browser login; status will refresh once completed',
      exposed_email: 'Account email',
      exposed_projectNames: 'Project names',
      exposed_costs: 'API costs',
      exposed_sessionTitles: 'Session titles',
      exposed_exactTimestamps: 'Exact timestamps',
      handoffRegionLabel: 'GitHub Pages Deploy Guide',
      handoffTitlePrefilled: 'Exported report HTML & prefilled new chat (never auto-sent)',
      handoffBodyPrefilled: 'Review and send the prompt manually — AI will deploy your exported index.html as-is to GitHub Pages and return the live public URL.',
      handoffTitleClipboard: 'Exported report HTML — press {shortcut} to paste the deploy prompt',
      handoffBodyClipboard: 'Auto-fill did not stick in the new chat input, so the deploy prompt was copied to your clipboard. Click the chat input below and press {shortcut} to paste and send.',
      handoffTitleDraft: 'Unsent draft preserved — switch to a blank chat and press {shortcut}',
      handoffBodyDraft: 'Your unsent draft was kept untouched while the sanitized report HTML was exported. The deploy prompt is in your clipboard — open a blank chat and press {shortcut} to paste.',
      handoffTitleCopiedOnly: 'Exported report HTML & copied deploy prompt (press {shortcut} to paste)',
      handoffBodyCopiedOnly: 'Your sanitized single-file index.html is ready and the deploy prompt is on your clipboard. Paste it into a blank chat with {shortcut} to publish and receive the live URL.',
      handoffTitlePasted: 'Deploy prompt pasted — review and send when ready',
      handoffRetryPrefillBtn: 'Retry Auto-Fill',
      handoffCopyAgainBtn: 'Copy Prompt Again',
      handoffCopiedFeedback: 'Copied!',
      handoffOpenHtmlDirBtn: 'Show Exported HTML',
      handoffCloseBtn: 'Dismiss',
      handoffUrlHint: 'Target URL: {url}',
      handoffRetrySuccess: 'Prefilled into the chat input (never auto-sent). Review and send when ready.',
      handoffRetryFailed: 'Still could not auto-fill. Click the chat input below and press {shortcut} to paste manually.',
      confirmLockedFloorSummary: 'Local paths, session titles, project names & API costs are always hidden in the public HTML'
    })
  });

  function getUsageReportCopy(lang) {
    const norm = String(lang || 'en').trim() || 'en';
    if (globalScope && typeof globalScope.__AG_LOCALIZE_DICT__ === 'function') {
      try {
        return globalScope.__AG_LOCALIZE_DICT__(norm, USAGE_REPORT_I18N, 'usageReport');
      } catch { }
    }
    const low = norm.toLowerCase();
    if (low.includes('tw') || low.includes('hk') || low.includes('hant')) return USAGE_REPORT_I18N['zh-TW'];
    if (low.startsWith('zh')) return USAGE_REPORT_I18N['zh-CN'];
    return USAGE_REPORT_I18N[norm] || USAGE_REPORT_I18N.en;
  }

  function fallbackTriLangText(rawLocale, zhCn, zhTw, en) {
    const s = String(rawLocale || 'en').trim().toLowerCase();
    if (s.includes('tw') || s.includes('hk') || s.includes('hant')) return zhTw || zhCn || en;
    if (s.startsWith('zh')) return zhCn || en;
    return en || zhCn;
  }

  function getStudioExtraCopy(lang) {
    const copy = getUsageReportCopy(lang);
    const trFn = typeof globalScope?.__AG_TR__ === 'function'
      ? globalScope.__AG_TR__
      : fallbackTriLangText;
    const __AG_TR__ = (zhCn, zhTw, en) => trFn(lang, zhCn, zhTw, en);
    return {
      collapseControlsBtn: __AG_TR__('收起设置', '收合設定', 'Hide Settings'),
      expandControlsBtn: __AG_TR__('展开设置', '展開設定', 'Show Settings'),
      enterTheaterBtn: __AG_TR__('全屏剧场', '全螢幕劇場', 'Fullscreen'),
      exitTheaterBtn: __AG_TR__('退出全屏', '退出全螢幕', 'Exit Fullscreen'),
      fullscreenEscHint: __AG_TR__('按 Esc 退出全屏', '按 Esc 退出全螢幕', 'Press Esc to exit fullscreen'),
      themePersona: __AG_TR__('✦ 人格专属（自动）', '✦ 人格專屬（自動）', '✦ Persona Palette (Auto)'),
      themePersonaShort: __AG_TR__('✦ 人格专属', '✦ 人格專屬', '✦ Persona'),
      factionFT: __AG_TR__('紫晶星轨', '紫晶星軌', 'Amethyst Orbit'),
      factionFS: __AG_TR__('翡翠琉璃', '翡翠琉璃', 'Emerald Prism'),
      factionMT: __AG_TR__('极光湛蓝', '極光湛藍', 'Cobalt Aurora'),
      factionMS: __AG_TR__('炽阳熔金', '熾陽熔金', 'Solar Amber'),
      themeParchment: __AG_TR__('冰川瓷白', '冰川瓷白', 'Glacier Porcelain'),
      themeEmerald: __AG_TR__('翡翠黑金', '翡翠黑金', 'Emerald'),
      badgeStyleLabel: __AG_TR__('卡片风格', '卡片風格', 'Card Style'),
      badgeStyleHaidou: __AG_TR__('海斗藏卡', '海斗藏卡', 'Haidou Card'),
      badgeStyleClassic: __AG_TR__('经典浮雕', '經典浮雕', '3D Relief'),
      cpEyedropper: __AG_TR__('吸色', '吸色', 'Pick'),
      cpCopyHex: __AG_TR__('复制色值', '複製色值', 'Copy HEX'),
      cpCloseAria: __AG_TR__('关闭调色盘', '關閉調色盤', 'Close color picker'),
      stageLedger: __AG_TR__('1. 校验本地账本指纹', '1. 校驗本機帳本指紋', '1. Verify Ledger'),
      stageAggregate: __AG_TR__('2. 聚合周期与额度统计', '2. 聚合週期與額度統計', '2. Aggregate Metrics'),
      stageRender: __AG_TR__('3. 编排星域交互画布', '3. 編排星域互動畫布', '3. Compose Story'),
      stageReady: __AG_TR__('4. 影院就绪', '4. 劇院就緒', '4. Ready'),
      loadingTitleLedger: __AG_TR__('正在校验本地账本并读取调用索引…', '正在校驗本機帳本並讀取呼叫索引…', 'Reading local ledger index…'),
      loadingTitleAgg: __AG_TR__('正在聚合多维统计、会话纵深与额度周期…', '正在聚合多維統計、工作階段縱深與額度週期…', 'Aggregating depth & quota telemetry…'),
      loadingTitleRender: __AG_TR__('正在编排无界长卷与荣誉勋章图集…', '正在編排無界長卷與榮譽勳章圖集…', 'Rendering interactive story & crests…'),
      privacyGuardTitle: __AG_TR__('隐私防泄漏已默认启用', '隱私防洩漏已預設啟用', 'Privacy Shield Active'),
      privacyGuardItemPaths: __AG_TR__('本机路径、目录名与本地凭据已永久剔除', '本機路徑、目錄名與本機憑證已永久剔除', 'Local paths, directories & credentials permanently stripped'),
      privacyGuardItemTitles: __AG_TR__('会话真实标题默认隐匿，仅展示匿名编号', '工作階段真實標題預設隱匿，僅顯示匿名編號', 'Session titles hidden by default (anonymous refs only)'),
      privacyGuardItemEmail: __AG_TR__('账号邮箱自动打码脱敏，不输出明文', '帳號信箱自動打碼去識別化，不輸出明文', 'Account email auto-masked; no plain-text export'),
      privacyGuardItemNoCode: __AG_TR__('仅聚合统计指标，零源码正文与对话内容', '僅彙整統計指標，零原始碼正文與對話內容', 'Aggregate metrics only; zero source code or chat logs'),
      exportBackgroundBtn: __AG_TR__('后台继续', '背景繼續', 'Run in Background'),
      exportReturnStudioBtn: __AG_TR__('返回工坊', '返回工坊', 'Open Studio'),
      exportCloseBgTitle: __AG_TR__('关闭工坊（导出任务将在后台继续并在完成后提醒）', '關閉工坊（匯出任務將在背景繼續並在完成後提醒）', 'Hide Studio (export keeps running in background and notifies when done)'),
      handoffRegionLabel: copy.handoffRegionLabel,
      handoffTitlePrefilled: copy.handoffTitlePrefilled,
      handoffBodyPrefilled: copy.handoffBodyPrefilled,
      handoffTitleClipboard: copy.handoffTitleClipboard,
      handoffBodyClipboard: copy.handoffBodyClipboard,
      handoffTitleDraft: copy.handoffTitleDraft,
      handoffBodyDraft: copy.handoffBodyDraft,
      handoffTitleCopiedOnly: copy.handoffTitleCopiedOnly,
      handoffBodyCopiedOnly: copy.handoffBodyCopiedOnly,
      handoffTitlePasted: copy.handoffTitlePasted,
      handoffRetryPrefillBtn: copy.handoffRetryPrefillBtn,
      handoffCopyAgainBtn: copy.handoffCopyAgainBtn,
      handoffCopiedFeedback: copy.handoffCopiedFeedback,
      handoffOpenHtmlDirBtn: copy.handoffOpenHtmlDirBtn,
      handoffCloseBtn: copy.handoffCloseBtn,
      handoffUrlHint: copy.handoffUrlHint,
      handoffRetrySuccess: copy.handoffRetrySuccess,
      handoffRetryFailed: copy.handoffRetryFailed,
      confirmLockedFloorSummary: copy.confirmLockedFloorSummary
    };
  }

  const VALID_STUDIO_THEMES = new Set([
    'persona', 'host', 'custom', 'onyx', 'aurora', 'ivory', 'parchment', 'emerald', 'cobalt'
  ]);
  const VALID_STUDIO_LAYOUTS = new Set(['scroll', 'card-16x9', 'card-4x5']);
  const VALID_STUDIO_BADGE_STYLES = new Set(['classic', 'haidou']);
  const VALID_STUDIO_PERIODS = new Set(['7d', '30d', '90d', '1y', 'all']);

  function resolvePreviewIframeSandbox(layout) {
    return layout === 'scroll' ? 'allow-scripts' : '';
  }

  function toggleClassSafe(el, cls, force) {
    if (!el || !cls) return false;
    if (el.classList && typeof el.classList.toggle === 'function') {
      return el.classList.toggle(cls, force);
    }
    const parts = String(el.className || '').split(/\s+/).filter(Boolean);
    const has = parts.includes(cls);
    const next = force === undefined ? !has : Boolean(force);
    if (next && !has) parts.push(cls);
    else if (!next && has) parts.splice(parts.indexOf(cls), 1);
    el.className = parts.join(' ');
    return next;
  }

  function createHeaderIconSvg(doc, paths) {
    if (!doc || typeof doc.createElementNS !== 'function') return null;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = doc.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function fmtTpl(tpl, vars = {}) {
    return String(tpl || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function markOwned(el) {
    if (!el || typeof el.setAttribute !== 'function') return el;
    el.setAttribute('data-ag-ws-owned', 'true');
    el.setAttribute('data-ag-meter-ui', 'true');
    const markFn = (typeof markPluginOwnedNode === 'function' ? markPluginOwnedNode : null)
      || (typeof globalScope?.__AG_MARK_PLUGIN_NODE__ === 'function' ? globalScope.__AG_MARK_PLUGIN_NODE__ : null)
      || (typeof globalScope?.markPluginOwnedNode === 'function' ? globalScope.markPluginOwnedNode : null);
    if (markFn) {
      try { markFn(el); } catch { }
    }
    return el;
  }

  function isRtlLang(lang) {
    if (typeof globalScope?.isRtlPanelLanguage === 'function') {
      try { return Boolean(globalScope.isRtlPanelLanguage(lang)); } catch { }
    }
    return /^(?:ar|he|fa|ur)\b/i.test(String(lang || ''));
  }

  function readEditorTextSafe(editorEl) {
    if (!editorEl) return '';
    if (String(editorEl.tagName || '').toUpperCase() === 'TEXTAREA') {
      return String(editorEl.value || '').replace(/\r\n?/g, '\n');
    }
    const tp = globalScope?.AGTypingPredictor;
    if (tp && typeof tp.readEditorText === 'function') {
      try {
        return String(tp.readEditorText(editorEl) || '').replace(/\r\n?/g, '\n');
      } catch { }
    }
    const raw = typeof editorEl.innerText === 'string'
      ? editorEl.innerText
      : String(editorEl.textContent || '');
    return raw.replace(/\u200B/g, '').replace(/\r\n?/g, '\n');
  }

  function parseCssColorToHex(raw) {
    if (typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;
    const hex6 = /^#([0-9a-fA-F]{6})$/.exec(s);
    if (hex6) return `#${hex6[1].toUpperCase()}`;
    const hex3 = /^#([0-9a-fA-F]{3})$/.exec(s);
    if (hex3) {
      const h = hex3[1].toUpperCase();
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    }
    const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(s);
    if (rgb) {
      const toH = (v) => Math.max(0, Math.min(255, Math.round(Number(v) || 0))).toString(16).padStart(2, '0');
      return `#${toH(rgb[1])}${toH(rgb[2])}${toH(rgb[3])}`.toUpperCase();
    }
    return null;
  }

  const STUDIO_SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

  function normalizeStudioHex(raw, fallback) {
    if (typeof raw !== 'string') return fallback;
    const s = raw.trim();
    if (!STUDIO_SAFE_HEX_RE.test(s)) return fallback;
    return s.toUpperCase();
  }

  function studioHexToRgb(hex) {
    const clean = normalizeStudioHex(hex, '#0B0E14').slice(1);
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16)
    };
  }

  function studioRgbToHex(r, g, b) {
    const toH = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${toH(r)}${toH(g)}${toH(b)}`.toUpperCase();
  }

  function studioRgbToHsv(r, g, b) {
    const rn = Math.max(0, Math.min(255, r)) / 255;
    const gn = Math.max(0, Math.min(255, g)) / 255;
    const bn = Math.max(0, Math.min(255, b)) / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    if (d > 1e-6) {
      if (max === rn) h = ((gn - bn) / d) % 6;
      else if (max === gn) h = (bn - rn) / d + 2;
      else h = (rn - gn) / d + 4;
      h = Math.round(h * 60);
      if (h < 0) h += 360;
    }
    const s = max === 0 ? 0 : (d / max) * 100;
    const v = max * 100;
    return { h, s, v };
  }

  function studioHsvToRgb(h, s, v) {
    const hn = (((Number(h) || 0) % 360) + 360) % 360;
    const sn = Math.max(0, Math.min(100, Number(s) || 0)) / 100;
    const vn = Math.max(0, Math.min(100, Number(v) || 0)) / 100;
    const c = vn * sn;
    const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
    const m = vn - c;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hn < 60) { r1 = c; g1 = x; }
    else if (hn < 120) { r1 = x; g1 = c; }
    else if (hn < 180) { g1 = c; b1 = x; }
    else if (hn < 240) { g1 = x; b1 = c; }
    else if (hn < 300) { r1 = x; b1 = c; }
    else { r1 = c; b1 = x; }
    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255)
    };
  }

  function studioMixHex(hexA, hexB, ratioB) {
    const t = Math.max(0, Math.min(1, Number(ratioB) || 0));
    const a = studioHexToRgb(hexA);
    const b = studioHexToRgb(hexB);
    return studioRgbToHex(a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t);
  }

  function studioHexToRgba(hex, alpha) {
    const { r, g, b } = studioHexToRgb(hex);
    const a = Math.max(0, Math.min(1, Number(alpha) || 0));
    return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
  }

  function studioRgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
    return { h, s, l };
  }

  function studioHslToRgb(h, s, l) {
    const hn = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
    const m = l - c / 2;
    let r1 = 0;
    let g1 = 0;
    let b1 = 0;
    if (hn < 60) { r1 = c; g1 = x; }
    else if (hn < 120) { r1 = x; g1 = c; }
    else if (hn < 180) { g1 = c; b1 = x; }
    else if (hn < 240) { g1 = x; b1 = c; }
    else if (hn < 300) { r1 = x; b1 = c; }
    else { r1 = c; b1 = x; }
    return {
      r: Math.round((r1 + m) * 255),
      g: Math.round((g1 + m) * 255),
      b: Math.round((b1 + m) * 255)
    };
  }

  function studioRotateAccentHue(hex, deg = 38) {
    const { r, g, b } = studioHexToRgb(hex);
    const hsl = studioRgbToHsl(r, g, b);
    const nextS = Math.max(0.55, Math.min(0.92, hsl.s || 0.72));
    const nextL = Math.max(0.42, Math.min(0.68, hsl.l || 0.56));
    const rgb = studioHslToRgb(hsl.h + deg, nextS, nextL);
    return studioRgbToHex(rgb.r, rgb.g, rgb.b);
  }

  function studioRelativeLuminance(hex) {
    const { r, g, b } = studioHexToRgb(hex);
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function studioContrastRatio(hexA, hexB) {
    const l1 = studioRelativeLuminance(hexA);
    const l2 = studioRelativeLuminance(hexB);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }

  function studioEnsureReadableContrast(fgHex, bgHex, minRatio = 4.6, isLightBg = false) {
    if (studioContrastRatio(fgHex, bgHex) >= minRatio) return fgHex;
    const target = isLightBg ? '#0B0F17' : '#F8FAFC';
    let lo = 0;
    let hi = 1;
    let best = target;
    for (let i = 0; i < 12; i += 1) {
      const mid = (lo + hi) / 2;
      const candidate = studioMixHex(fgHex, target, mid);
      if (studioContrastRatio(candidate, bgHex) >= minRatio) {
        best = candidate;
        hi = mid;
      } else {
        lo = mid;
      }
    }
    return best;
  }

  function sanitizeStudioCustomPalette(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const bg = normalizeStudioHex(raw.bg, null);
    const card = normalizeStudioHex(raw.card, null) || normalizeStudioHex(raw.panel, null);
    const accent = normalizeStudioHex(raw.accent, null);
    const accent2 = normalizeStudioHex(raw.accent2, null);
    const fg = normalizeStudioHex(raw.fg, null);
    const muted = normalizeStudioHex(raw.muted, null);
    const border = normalizeStudioHex(raw.border, null);
    if (!bg && !card && !accent && !accent2 && !fg && !muted && !border) return null;
    return Object.freeze({
      ...(bg ? { bg } : {}),
      ...(card ? { card } : {}),
      ...(accent ? { accent } : {}),
      ...(accent2 ? { accent2 } : {}),
      ...(fg ? { fg } : {}),
      ...(muted ? { muted } : {}),
      ...(border ? { border } : {})
    });
  }

  function deriveStudioSkinFromPalette(id, rawPalette) {
    const baseBg = normalizeStudioHex(rawPalette?.bg, '#07080F');
    const isLight = studioRelativeLuminance(baseBg) > 0.34;
    const rawAccent = normalizeStudioHex(rawPalette?.accent, isLight ? '#C2410C' : '#8B5CF6');
    const rawAccent2 = normalizeStudioHex(rawPalette?.accent2, studioRotateAccentHue(rawAccent, 42));
    const bgTop = baseBg;
    const bgBottom = isLight ? studioMixHex(baseBg, rawAccent, 0.055) : studioMixHex(baseBg, rawAccent, 0.09);
    const cardBg = normalizeStudioHex(rawPalette?.card, null)
      || normalizeStudioHex(rawPalette?.panel, null)
      || (isLight ? studioMixHex(baseBg, '#FFFFFF', 0.82) : studioMixHex(baseBg, '#FFFFFF', 0.055));
    const cardBorder = normalizeStudioHex(rawPalette?.border, null)
      || (isLight ? studioMixHex(baseBg, rawAccent, 0.16) : studioMixHex(cardBg, '#FFFFFF', 0.14));
    const barTrack = isLight ? studioMixHex(baseBg, '#263042', 0.11) : studioMixHex(cardBg, '#FFFFFF', 0.09);

    const accent = studioEnsureReadableContrast(rawAccent, cardBg, 3.2, isLight);
    const accent2 = studioEnsureReadableContrast(rawAccent2, cardBg, 3.2, isLight);
    const accentStrong = studioEnsureReadableContrast(
      isLight ? studioMixHex(accent, '#0F172A', 0.18) : studioMixHex(accent, '#FFFFFF', 0.24),
      cardBg,
      4.6,
      isLight
    );
    const fg = studioEnsureReadableContrast(
      normalizeStudioHex(rawPalette?.fg, null) || (isLight ? '#151821' : '#F4F7FF'),
      cardBg,
      7.5,
      isLight
    );
    const secondary = studioEnsureReadableContrast(
      isLight ? studioMixHex(fg, cardBg, 0.24) : studioMixHex(fg, cardBg, 0.25),
      cardBg,
      5.0,
      isLight
    );
    const muted = studioEnsureReadableContrast(
      normalizeStudioHex(rawPalette?.muted, null) || (isLight ? studioMixHex(fg, cardBg, 0.34) : studioMixHex(fg, cardBg, 0.38)),
      cardBg,
      4.55,
      isLight
    );

    const heatLevels = isLight
      ? Object.freeze([
          barTrack,
          studioMixHex(barTrack, accent, 0.28),
          studioMixHex(barTrack, accent, 0.54),
          studioMixHex(accent, accent2, 0.35),
          studioMixHex(accent, '#111827', 0.26)
        ])
      : Object.freeze([
          barTrack,
          studioMixHex(barTrack, accent, 0.32),
          studioMixHex(barTrack, accent, 0.62),
          accent,
          studioMixHex(accent2, '#FFFFFF', 0.22)
        ]);

    return Object.freeze({
      id,
      isLight,
      bgTop,
      bgBottom,
      cardBg,
      cardSurface: studioHexToRgba(cardBg, isLight ? 0.94 : 0.86),
      cardBorder,
      fg,
      secondary,
      muted,
      accent,
      accent2,
      accentStrong,
      glowA: studioHexToRgba(accent, isLight ? 0.14 : 0.22),
      glowB: studioHexToRgba(accent2, isLight ? 0.12 : 0.19),
      gridDot: studioHexToRgba(fg, isLight ? 0.055 : 0.055),
      barTrack,
      heatLevels
    });
  }

  const STUDIO_REPORT_THEMES = Object.freeze({
    onyx: deriveStudioSkinFromPalette('onyx', {
      bg: '#07080F',
      card: '#121524',
      accent: '#8B5CF6',
      accent2: '#22D3EE'
    }),
    aurora: deriveStudioSkinFromPalette('aurora', {
      bg: '#040E1A',
      card: '#0B1D30',
      accent: '#06B6D4',
      accent2: '#60A5FA'
    }),
    emerald: deriveStudioSkinFromPalette('emerald', {
      bg: '#05130E',
      card: '#0C231A',
      accent: '#10B981',
      accent2: '#F59E0B'
    }),
    ivory: deriveStudioSkinFromPalette('ivory', {
      bg: '#F7F2E8',
      card: '#FFFDF9',
      accent: '#C2410C',
      accent2: '#D97706'
    }),
    parchment: deriveStudioSkinFromPalette('parchment', {
      bg: '#EEF4FB',
      card: '#FFFFFF',
      accent: '#2563EB',
      accent2: '#0891B2'
    }),
    cobalt: deriveStudioSkinFromPalette('cobalt', {
      bg: '#090E1E',
      card: '#131C3A',
      accent: '#F59E0B',
      accent2: '#FB7185'
    })
  });

  const STUDIO_PERSONA_FACTION_SKINS = Object.freeze({
    FT: deriveStudioSkinFromPalette('persona-ft', {
      bg: '#080614',
      card: '#14102A',
      accent: '#8B5CF6',
      accent2: '#38BDF8'
    }),
    FS: deriveStudioSkinFromPalette('persona-fs', {
      bg: '#04120E',
      card: '#0B231C',
      accent: '#10B981',
      accent2: '#67E8F9'
    }),
    MT: deriveStudioSkinFromPalette('persona-mt', {
      bg: '#050C1B',
      card: '#0D1B36',
      accent: '#38BDF8',
      accent2: '#F59E0B'
    }),
    MS: deriveStudioSkinFromPalette('persona-ms', {
      bg: '#130A07',
      card: '#23140E',
      accent: '#F59E0B',
      accent2: '#FB7185'
    })
  });

  const STUDIO_MBTI_FACTION_PALETTES = Object.freeze({
    FT: Object.freeze({
      primary: '#7C3AED',
      secondary: '#A78BFA',
      accent: '#38BDF8',
      badgeBg: 'linear-gradient(120deg, #6D28D9, #7C3AED)'
    }),
    FS: Object.freeze({
      primary: '#10B981',
      secondary: '#34D399',
      accent: '#67E8F9',
      badgeBg: 'linear-gradient(120deg, #047857, #059669)'
    }),
    MT: Object.freeze({
      primary: '#2563EB',
      secondary: '#38BDF8',
      accent: '#F59E0B',
      badgeBg: 'linear-gradient(120deg, #1D4ED8, #2563EB)'
    }),
    MS: Object.freeze({
      primary: '#F59E0B',
      secondary: '#FB7185',
      accent: '#FDE047',
      badgeBg: 'linear-gradient(120deg, #B45309, #D97706)'
    })
  });

  function resolveStudioReportSkin(themeId, customPalette = null, factionCode = null) {
    if (themeId === 'persona') {
      const fKey = String(factionCode || 'FT').trim().toUpperCase();
      return Object.hasOwn(STUDIO_PERSONA_FACTION_SKINS, fKey)
        ? STUDIO_PERSONA_FACTION_SKINS[fKey]
        : STUDIO_PERSONA_FACTION_SKINS.FT;
    }
    if ((themeId === 'host' || themeId === 'custom') && customPalette) {
      return deriveStudioSkinFromPalette(themeId, customPalette);
    }
    if (themeId === 'host' || themeId === 'custom') return STUDIO_REPORT_THEMES.onyx;
    return STUDIO_REPORT_THEMES[themeId] || STUDIO_REPORT_THEMES.onyx;
  }

  function buildStudioAtmosphericBands(skin) {
    const base = skin.bgTop;
    if (skin.isLight) {
      const surfaceBase = skin.cardBg || studioMixHex(base, '#FFFFFF', 0.82);
      const dialogBg = studioMixHex(base, surfaceBase, 0.58);
      const dialogStripBg = studioMixHex(base, skin.accent, 0.055);
      const bayTop = surfaceBase;
      const bayBot = studioMixHex(base, skin.accent, 0.065);
      const borderInk = studioMixHex(skin.fg, skin.accent, 0.24);
      return {
        act1Top: studioMixHex(base, surfaceBase, 0.42),
        act1Bot: studioMixHex(base, skin.accent, 0.035),
        act2Bot: studioMixHex(base, skin.accent, 0.048),
        act3Bot: studioMixHex(base, skin.accent2, 0.052),
        act4Bot: studioMixHex(base, skin.accent, 0.042),
        act5Night: studioMixHex(base, '#B8C4DA', 0.26),
        act5Dawn: studioMixHex(base, skin.accent2, 0.14),
        act6Bot: studioMixHex(base, skin.accent2, 0.038),
        act7Bot: studioMixHex(base, skin.accent, 0.042),
        act8Bot: studioMixHex(base, skin.accent2, 0.048),
        glassBg: studioHexToRgba(surfaceBase, 0.84),
        glassStrong: studioHexToRgba(surfaceBase, 0.96),
        glassBorder: studioHexToRgba(borderInk, 0.14),
        dialogBg,
        dialogStripBg,
        dialogCardBg: surfaceBase,
        dialogBackdrop: studioHexToRgba(studioMixHex(skin.fg, '#000000', 0.42), 0.50),
        bayBg: `linear-gradient(166deg, ${bayTop} 0%, ${bayBot} 100%)`,
        plinthBg: `radial-gradient(circle at 50% 34%, ${surfaceBase} 0%, ${studioMixHex(base, surfaceBase, 0.35)} 64%, ${studioMixHex(base, skin.accent, 0.07)} 100%)`,
        cubeBg: `linear-gradient(155deg, ${surfaceBase} 0%, ${studioMixHex(base, surfaceBase, 0.45)} 58%, ${studioMixHex(base, skin.accent, 0.08)} 100%)`,
        cubeBorder: studioHexToRgba(skin.accent, 0.38)
      };
    }
    const card = skin.cardBg || studioMixHex(base, '#FFFFFF', 0.06);
    const glassDark = studioHexToRgb(studioMixHex(base, '#FFFFFF', 0.04));
    const glassStrongDark = studioHexToRgb(studioMixHex(base, '#FFFFFF', 0.07));
    const dialogBg = studioMixHex(base, card, 0.40);
    const dialogStripBg = studioHexToRgba(studioMixHex(card, '#FFFFFF', 0.05), 0.72);
    const bayTop = studioMixHex(card, '#FFFFFF', 0.045);
    const bayBot = studioMixHex(base, card, 0.35);
    return {
      act1Top: studioMixHex(base, skin.accent, 0.08),
      act1Bot: studioMixHex(base, skin.accent2, 0.07),
      act2Bot: studioMixHex(base, skin.accent, 0.09),
      act3Bot: studioMixHex(base, skin.accent2, 0.08),
      act4Bot: studioMixHex(base, skin.accent, 0.07),
      act5Night: studioMixHex(base, '#03060E', 0.42),
      act5Dawn: studioMixHex(base, skin.accent2, 0.12),
      act6Bot: studioMixHex(base, '#04070D', 0.34),
      act7Bot: studioMixHex(base, skin.accent, 0.08),
      act8Bot: studioMixHex(base, skin.accent2, 0.075),
      glassBg: `rgba(${glassDark.r}, ${glassDark.g}, ${glassDark.b}, 0.68)`,
      glassStrong: `rgba(${glassStrongDark.r}, ${glassStrongDark.g}, ${glassStrongDark.b}, 0.90)`,
      glassBorder: studioHexToRgba(studioMixHex('#FFFFFF', skin.accent, 0.14), 0.12),
      dialogBg,
      dialogStripBg,
      dialogCardBg: studioHexToRgba(card, 0.86),
      dialogBackdrop: studioHexToRgba(studioMixHex(base, '#000000', 0.55), 0.78),
      bayBg: `linear-gradient(168deg, ${bayTop} 0%, ${bayBot} 100%)`,
      plinthBg: `radial-gradient(circle at 50% 34%, ${studioMixHex(base, '#FFFFFF', 0.09)} 0%, ${studioMixHex(base, '#FFFFFF', 0.03)} 65%, ${base} 100%)`,
      cubeBg: `linear-gradient(155deg, ${studioMixHex(base, '#FFFFFF', 0.08)} 0%, ${studioMixHex(base, '#FFFFFF', 0.03)} 58%, ${base} 100%)`,
      cubeBorder: studioHexToRgba(skin.accent, 0.32)
    };
  }

  function computeStudioThemeCssVars(themeId = 'persona', customPalette = null, factionCode = 'FT') {
    const safeThemeId = VALID_STUDIO_THEMES.has(themeId) ? themeId : 'persona';
    const safeFaction = String(factionCode || 'FT').trim().toUpperCase();
    const skin = resolveStudioReportSkin(safeThemeId, sanitizeStudioCustomPalette(customPalette), safeFaction);
    const bands = buildStudioAtmosphericBands(skin);
    const faction = Object.hasOwn(STUDIO_MBTI_FACTION_PALETTES, safeFaction)
      ? STUDIO_MBTI_FACTION_PALETTES[safeFaction]
      : STUDIO_MBTI_FACTION_PALETTES.FT;
    const useFactionAccent = safeThemeId === 'persona';
    const act1Primary = useFactionAccent ? faction.primary : skin.accent;
    const act1Secondary = useFactionAccent ? faction.secondary : skin.accent2;
    const act1Accent = useFactionAccent ? faction.accent : skin.accent2;
    const act1BadgeBg = useFactionAccent
      ? faction.badgeBg
      : `linear-gradient(120deg, ${skin.accent}, ${skin.accent2})`;
    const act1GlowA = studioHexToRgba(act1Primary, skin.isLight ? 0.14 : 0.26);
    const act1GlowB = studioHexToRgba(act1Accent, skin.isLight ? 0.12 : 0.20);
    const factionBorder = studioHexToRgba(act1Primary, skin.isLight ? 0.32 : 0.44);
    const factionInk = skin.isLight
      ? studioMixHex(act1Primary, '#0F172A', 0.22)
      : (useFactionAccent ? faction.secondary : skin.accentStrong);
    const vaultBtnFg = skin.isLight ? '#FFFFFF' : (studioRelativeLuminance(skin.accent) > 0.44 ? '#080C14' : '#FFFFFF');
    const artShadowBadge = skin.isLight
      ? 'drop-shadow(0 8px 14px rgba(15, 23, 42, 0.22))'
      : `drop-shadow(0 12px 22px rgba(0, 0, 0, 0.72)) drop-shadow(0 0 12px ${skin.glowA})`;
    const watermarkStroke = skin.isLight ? 'rgba(15, 23, 42, 0.055)' : 'rgba(255, 255, 255, 0.055)';
    const tarotSurface = skin.isLight
      ? (skin.id === 'ivory' ? '#FBF7EE' : '#F8FAFC')
      : '#080C18';

    const vars = {
      '--r-bg-top': skin.bgTop,
      '--r-bg-bottom': skin.bgBottom,
      '--r-card-bg': skin.cardBg,
      '--r-card-surface': skin.cardSurface,
      '--r-card-border': skin.cardBorder,
      '--r-fg': skin.fg,
      '--r-secondary': skin.secondary,
      '--r-muted': skin.muted,
      '--r-accent': skin.accent,
      '--r-accent2': skin.accent2,
      '--r-accent-strong': skin.accentStrong,
      '--r-glow-a': skin.glowA,
      '--r-glow-b': skin.glowB,
      '--r-grid-dot': skin.gridDot,
      '--r-bar-track': skin.barTrack,
      '--r-vault-btn-fg': vaultBtnFg,
      '--r-tarot-surface': tarotSurface,
      '--r-heat-0': skin.heatLevels[0],
      '--r-heat-1': skin.heatLevels[1],
      '--r-heat-2': skin.heatLevels[2],
      '--r-heat-3': skin.heatLevels[3],
      '--r-heat-4': skin.heatLevels[4],
      '--r-act1-top': bands.act1Top,
      '--r-act1-bot': bands.act1Bot,
      '--r-act2-bot': bands.act2Bot,
      '--r-act3-bot': bands.act3Bot,
      '--r-act4-bot': bands.act4Bot,
      '--r-act5-night': bands.act5Night,
      '--r-act5-dawn': bands.act5Dawn,
      '--r-act6-bot': bands.act6Bot,
      '--r-act7-bot': bands.act7Bot,
      '--r-act8-bot': bands.act8Bot,
      '--r-glass-bg': bands.glassBg,
      '--r-glass-strong': bands.glassStrong,
      '--r-glass-border': bands.glassBorder,
      '--r-dialog-bg': bands.dialogBg,
      '--r-dialog-strip-bg': bands.dialogStripBg,
      '--r-dialog-card-bg': bands.dialogCardBg,
      '--r-dialog-backdrop': bands.dialogBackdrop,
      '--r-bay-bg': bands.bayBg,
      '--r-plinth-bg': bands.plinthBg,
      '--r-cube-bg': bands.cubeBg,
      '--r-cube-border': bands.cubeBorder,
      '--r-act1-primary': act1Primary,
      '--r-act1-secondary': act1Secondary,
      '--r-act1-accent': act1Accent,
      '--r-act1-badge-bg': act1BadgeBg,
      '--r-act1-glow-a': act1GlowA,
      '--r-act1-glow-b': act1GlowB,
      '--r-faction-border': factionBorder,
      '--r-faction-ink': factionInk,
      '--r-art-shadow-badge': artShadowBadge,
      '--r-watermark-stroke': watermarkStroke,
      '--r-bg-veil': studioHexToRgba(skin.bgTop, skin.isLight ? 0.14 : 0.24),
      '--r-fg-tint-xs': studioHexToRgba(skin.fg, 0.06),
      '--r-fg-tint-sm': studioHexToRgba(skin.fg, 0.065),
      '--r-muted-soft': studioHexToRgba(skin.muted, 0.62),
      '--r-act1-tint-sm': studioHexToRgba(act1Primary, skin.isLight ? 0.10 : 0.20),
      '--r-act1-tint-hi': studioHexToRgba(act1Primary, skin.isLight ? 0.50 : 0.62),
      '--r-accent-0': studioHexToRgba(skin.accent, 0),
      '--r-accent-045': studioHexToRgba(skin.accent, skin.isLight ? 0.045 : 0.075),
      '--r-accent-06': studioHexToRgba(skin.accent, 0.06),
      '--r-accent-08': studioHexToRgba(skin.accent, skin.isLight ? 0.08 : 0.14),
      '--r-accent-10': studioHexToRgba(skin.accent, skin.isLight ? 0.10 : 0.18),
      '--r-accent-12': studioHexToRgba(skin.accent, skin.isLight ? 0.12 : 0.19),
      '--r-accent-14': studioHexToRgba(skin.accent, skin.isLight ? 0.14 : 0.24),
      '--r-accent-22': studioHexToRgba(skin.accent, skin.isLight ? 0.22 : 0.34),
      '--r-accent-28': studioHexToRgba(skin.accent, 0.28),
      '--r-accent-34': studioHexToRgba(skin.accent, 0.34),
      '--r-accent-36': studioHexToRgba(skin.accent, skin.isLight ? 0.36 : 0.55),
      '--r-accent-42': studioHexToRgba(skin.accent, skin.isLight ? 0.42 : 0.54),
      '--r-accent-42-solid': studioHexToRgba(skin.accent, 0.42),
      '--r-accent-45': studioHexToRgba(skin.accent, 0.45),
      '--r-accent-48': studioHexToRgba(skin.accent, skin.isLight ? 0.48 : 0.65),
      '--r-accent-50': studioHexToRgba(skin.accent, 0.50),
      '--r-accent-55': studioHexToRgba(skin.accent, skin.isLight ? 0.55 : 0.68),
      '--r-accent-72': studioHexToRgba(skin.accent, 0.72),
      '--r-accent2-08': studioHexToRgba(skin.accent2, skin.isLight ? 0.08 : 0.11),
      '--r-accent2-10': studioHexToRgba(skin.accent2, skin.isLight ? 0.10 : 0.16),
      '--r-accent2-12': studioHexToRgba(skin.accent2, skin.isLight ? 0.12 : 0.19),
      '--r-accent2-15': studioHexToRgba(skin.accent2, skin.isLight ? 0.15 : 0.22),
      '--r-accent2-24': studioHexToRgba(skin.accent2, skin.isLight ? 0.24 : 0.36),
      '--r-accent2-34': studioHexToRgba(skin.accent2, 0.34),
      '--r-accent2-45': studioHexToRgba(skin.accent2, skin.isLight ? 0.45 : 0.58),
      '--r-accent2-45-solid': studioHexToRgba(skin.accent2, 0.45),
      '--r-accent-strong-11': studioHexToRgba(skin.accentStrong, skin.isLight ? 0.11 : 0.18),
      '--r-accent-strong-22': studioHexToRgba(skin.accentStrong, skin.isLight ? 0.22 : 0.32),
      '--r-accent-strong-55': studioHexToRgba(skin.accentStrong, 0.55),
      '--r-svg-bg-halo': skin.isLight ? '#FFFFFF' : skin.bgTop,
      '--r-svg-card-halo': skin.isLight ? skin.cardBg : skin.bgTop,
      '--r-svg-accent-ink': skin.isLight ? skin.accentStrong : '#E2E8F0',
      '--r-svg-muted-alt': skin.isLight ? skin.muted : 'rgba(226, 232, 240, 0.72)',
      '--r-svg-fg-hi': skin.isLight ? '#FFFFFF' : skin.fg,
      '--r-cal-hi-fg': skin.isLight ? '#FFFFFF' : '#081018',
      '--r-cal-hi-sub': skin.isLight ? 'rgba(255,255,255,0.86)' : 'rgba(8,16,24,0.8)',
      '--r-stage5-title-grad': skin.isLight
        ? `linear-gradient(100deg, ${skin.accentStrong} 0%, #7E22CE 42%, #0369A1 76%, ${skin.accent} 100%)`
        : 'linear-gradient(100deg, #F5D0FE 0%, #A5F3FC 36%, #FDE68A 70%, #C4B5FD 100%)',
      '--r-stage5-val-grad': skin.isLight
        ? `linear-gradient(105deg, ${skin.accentStrong} 0%, #6D28D9 44%, #0284C7 80%, #B45309 100%)`
        : 'linear-gradient(105deg, #F5D0FE 0%, #67E8F9 40%, #FDE68A 75%, #C4B5FD 100%)',
      '--r-stage5-bar-grad': skin.isLight
        ? `linear-gradient(90deg, ${skin.accent} 0%, #7C3AED 36%, #0284C7 70%, ${skin.accent2} 100%)`
        : 'linear-gradient(90deg, #C084FC 0%, #38BDF8 36%, #FDE047 68%, #A78BFA 100%)',
      '--r-stage5-bd': skin.isLight ? studioHexToRgba(skin.accent, 0.42) : 'rgba(216, 180, 254, 0.52)',
      '--r-stage5-glow': skin.isLight ? studioHexToRgba(skin.accent, 0.24) : 'rgba(192, 132, 252, 0.54)',
      '--r-bay-shadow-dual': skin.isLight
        ? `inset 0 1px 0 rgba(255, 255, 255, 0.85), 0 8px 20px ${studioHexToRgba(skin.fg, 0.06)}`
        : 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 10px 24px rgba(0, 0, 0, 0.36)',
      '--r-bay-shadow-single': skin.isLight
        ? `inset 0 1px 0 rgba(255, 255, 255, 0.88), 0 10px 24px ${studioHexToRgba(skin.fg, 0.065)}`
        : 'inset 0 1px 0 rgba(255, 255, 255, 0.09), 0 12px 28px rgba(0, 0, 0, 0.40)',
      '--r-finale-title-grad': skin.isLight
        ? `linear-gradient(180deg, ${skin.fg} 0%, ${skin.muted} 100%)`
        : 'linear-gradient(180deg, #E2E8F0 0%, #94A3B8 100%)',
      '--r-svg-rose-bar-hi-fg': skin.isLight ? skin.fg : '#FFFFFF',
      '--r-tach-face': skin.isLight ? skin.cardBg : studioMixHex(skin.bgTop, '#000000', 0.24)
    };

    return {
      themeId: safeThemeId,
      factionCode: safeFaction,
      isLight: skin.isLight,
      vars
    };
  }

  function sampleHostThemePalette(doc, win) {
    const out = {};
    try {
      const root = doc?.documentElement;
      if (!root || typeof win?.getComputedStyle !== 'function') return null;
      const cs = win.getComputedStyle(root);
      const pick = (...vars) => {
        for (let i = 0; i < vars.length; i += 1) {
          const val = parseCssColorToHex(cs.getPropertyValue(vars[i]));
          if (val) return val;
        }
        return null;
      };
      const bg = pick('--ag-host-theme-bg', '--ag-host-bg', '--ag-panel-popover-bg');
      const card = pick('--ag-panel-card', '--ag-host-card', '--ag-panel-popover-bg');
      const accent = pick('--ag-host-accent', '--ag-host-accent-text');
      const accent2 = pick('--ag-host-accent-on-soft', '--ag-host-accent-border');
      if (bg) out.bg = bg;
      if (card) out.card = card;
      if (accent) out.accent = accent;
      if (accent2 && accent2 !== accent) out.accent2 = accent2;
    } catch { }
    return Object.keys(out).length > 0 ? out : null;
  }

  function loadStoredCustomPalette(win) {
    const fallback = { bg: '#090D18', accent: '#8B5CF6', accent2: '#22D3EE' };
    try {
      const raw = win?.localStorage?.getItem?.(CUSTOM_PALETTE_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        bg: parseCssColorToHex(parsed?.bg) || fallback.bg,
        accent: parseCssColorToHex(parsed?.accent) || fallback.accent,
        accent2: parseCssColorToHex(parsed?.accent2) || fallback.accent2
      };
    } catch {
      return fallback;
    }
  }

  function saveStoredCustomPalette(win, palette) {
    try {
      win?.localStorage?.setItem?.(CUSTOM_PALETTE_STORAGE_KEY, JSON.stringify({
        bg: palette.bg,
        accent: palette.accent,
        accent2: palette.accent2
      }));
    } catch { }
  }

  function loadStoredBadgeStyle(win) {
    try {
      const raw = String(win?.localStorage?.getItem?.(BADGE_STYLE_STORAGE_KEY) || '').trim().toLowerCase();
      if (VALID_STUDIO_BADGE_STYLES.has(raw)) return raw;
    } catch { }
    return 'classic';
  }

  function saveStoredBadgeStyle(win, badgeStyle) {
    try {
      const norm = String(badgeStyle || '').trim().toLowerCase();
      if (VALID_STUDIO_BADGE_STYLES.has(norm)) {
        win?.localStorage?.setItem?.(BADGE_STYLE_STORAGE_KEY, norm);
      }
    } catch { }
  }

  function isVisibleElement(el, win) {
    if (!el || el.hidden === true) return false;
    try {
      const style = win && typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      if (typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect();
        if (rect && rect.width === 0 && rect.height === 0) return false;
      }
    } catch { }
    return true;
  }

  function isUsableComposerCandidate(el, win) {
    if (!el || el.isConnected === false || !isVisibleElement(el, win)) return false;
    if (typeof el.closest === 'function') {
      if (el.closest('[inert]')) return false;
      if (el.closest('[data-ag-ws-owned="true"], [role="dialog"], [role="search"], #ag-context-meter')) return false;
    }
    const heuristics = globalScope?.__AGComposerDomHeuristics || null;
    if (heuristics && typeof heuristics.isInlineConversationToolCardInput === 'function') {
      try {
        if (heuristics.isInlineConversationToolCardInput(el, {
          excludeSideQuestionTab: true,
          extraStopTestIds: ['agent-input-box'],
          extraStopClasses: ['surface-composer'],
          requireParentElement: true
        })) {
          return false;
        }
      } catch { }
    }
    return true;
  }

  function findMainComposerEditor(doc, win) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const draftsApi = globalScope?.AGComposerDrafts || null;
    if (draftsApi && typeof draftsApi.findMainComposerEditor === 'function') {
      try {
        const fromDrafts = draftsApi.findMainComposerEditor(doc, { window: win });
        if (fromDrafts && isUsableComposerCandidate(fromDrafts, win)) {
          return fromDrafts;
        }
      } catch { }
    }
    const selector = [
      'div[data-lexical-editor="true"][contenteditable="true"]',
      '[data-lexical-editor="true"][contenteditable="true"]',
      '.surface-composer [role="textbox"][contenteditable="true"]',
      '[data-testid="agent-input-box"] [role="textbox"][contenteditable="true"]',
      '.surface-composer [contenteditable="true"]',
      '[data-testid="agent-input-box"] [contenteditable="true"]',
      '.surface-composer textarea',
      '[data-testid="agent-input-box"] textarea'
    ].join(', ');
    const nodes = Array.from(doc.querySelectorAll(selector));
    for (let i = 0; i < nodes.length; i += 1) {
      const el = nodes[i];
      if (!el || !isUsableComposerCandidate(el, win)) continue;
      if (typeof el.closest === 'function') {
        if (!el.closest('.surface-composer, [data-testid="agent-input-box"]')) continue;
      }
      return el;
    }
    return null;
  }

  function findNewConversationButton(doc, win) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    const byTestId = doc.querySelector('[data-testid="new-conversation-button"]');
    if (byTestId && isVisibleElement(byTestId, win) && !byTestId.closest?.('[inert]')) return byTestId;
    if (typeof doc.querySelectorAll !== 'function') return null;
    const btns = Array.from(doc.querySelectorAll('button, [role="button"]'));
    for (let i = 0; i < btns.length; i += 1) {
      const b = btns[i];
      if (!b || !isVisibleElement(b, win)) continue;
      if (typeof b.closest === 'function' && b.closest('[inert], [data-ag-ws-owned="true"], [role="dialog"]')) continue;
      const lbl = String(b.getAttribute?.('aria-label') || b.textContent || '').trim();
      if (lbl && NEW_CHAT_LABEL_RE.test(lbl)) return b;
    }
    return null;
  }

  function getSafeLocationHref(win) {
    try {
      return String(win?.location?.href || '');
    } catch {
      return '';
    }
  }

  function getPasteShortcutLabel(win) {
    try {
      const plat = String(win?.navigator?.userAgentData?.platform || win?.navigator?.platform || win?.navigator?.userAgent || '').toLowerCase();
      if (plat.includes('mac') || plat.includes('darwin')) return '\u2318+V';
    } catch { }
    return 'Ctrl+V';
  }

  function placeComposerCaretAtEnd(editorEl, doc, win) {
    if (!editorEl) return;
    try {
      if (String(editorEl.tagName || '').toUpperCase() === 'TEXTAREA') {
        const len = String(editorEl.value || '').length;
        editorEl.setSelectionRange?.(len, len);
        return;
      }
      if (doc && typeof doc.createRange === 'function' && win && typeof win.getSelection === 'function') {
        const r = doc.createRange();
        r.selectNodeContents(editorEl);
        r.collapse(false);
        const sel = win.getSelection();
        sel?.removeAllRanges?.();
        sel?.addRange?.(r);
      }
    } catch { }
  }

  async function copyTextToClipboardSafe(text, win, doc) {
    try {
      if (win?.navigator?.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        await win.navigator.clipboard.writeText(String(text || ''));
        return true;
      }
    } catch { }
    try {
      if (doc && typeof doc.createElement === 'function' && doc.body) {
        const ta = doc.createElement('textarea');
        ta.value = String(text || '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        ta.focus?.();
        ta.select?.();
        const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
        ta.remove?.();
        return Boolean(ok);
      }
    } catch { }
    return false;
  }

  async function insertPromptIntoComposerEditor(editorEl, prompt, nonceTag, doc, win, verifyWaitMs = 220) {
    if (!editorEl || !prompt) return { ok: false, channel: 'none' };
    const text = String(prompt);
    const probeToken = nonceTag ? String(nonceTag) : text.slice(0, Math.min(24, text.length));

    const hasLanded = () => {
      if (!editorEl || editorEl.isConnected === false) return false;
      const cur = readEditorTextSafe(editorEl);
      if (!cur.trim()) return false;
      if (probeToken && !cur.includes(probeToken)) return false;
      return true;
    };

    const waitUntilLanded = async (maxMs) => {
      if (hasLanded()) return true;
      const limit = Date.now() + Math.max(0, Number(maxMs) || 0);
      while (Date.now() < limit) {
        await new Promise((r) => setTimeout(r, 25));
        if (hasLanded()) return true;
      }
      return hasLanded();
    };

    const isTa = String(editorEl.tagName || '').toUpperCase() === 'TEXTAREA';
    try { editorEl.focus?.({ preventScroll: true }); } catch {
      try { editorEl.focus?.(); } catch { }
    }
    placeComposerCaretAtEnd(editorEl, doc, win);

    if (!isTa) {
      const draftsApi = globalScope?.AGComposerDrafts || null;
      if (draftsApi && typeof draftsApi.restoreDraftIntoEditor === 'function' && readEditorTextSafe(editorEl).trim() === '') {
        try {
          draftsApi.restoreDraftIntoEditor(editorEl, text, { document: doc, window: win });
        } catch { }
        if (await waitUntilLanded(verifyWaitMs)) {
          return { ok: true, channel: 'composer-drafts-restore' };
        }
      }
    }

    const tp = globalScope?.AGTypingPredictor;
    if (tp && typeof tp.insertTextAtomically === 'function' && readEditorTextSafe(editorEl).trim() === '') {
      try {
        tp.insertTextAtomically(editorEl, text, { document: doc, window: win });
      } catch { }
      if (await waitUntilLanded(verifyWaitMs)) {
        return { ok: true, channel: 'typing-predictor-atomic' };
      }
    }

    if (isTa) {
      let applied = false;
      if (doc && typeof doc.execCommand === 'function') {
        try {
          applied = Boolean(doc.execCommand('insertText', false, text));
        } catch { applied = false; }
      }
      if (!applied || !hasLanded()) {
        try {
          const proto = Object.getPrototypeOf(editorEl);
          const desc = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
          if (desc && typeof desc.set === 'function') desc.set.call(editorEl, text);
          else editorEl.value = text;
        } catch {
          editorEl.value = text;
        }
        try {
          const InputEv = win?.InputEvent || (typeof InputEvent === 'function' ? InputEvent : null);
          const Ev = win?.Event || (typeof Event === 'function' ? Event : null);
          if (InputEv && typeof editorEl.dispatchEvent === 'function') {
            editorEl.dispatchEvent(new InputEv('input', { bubbles: true, data: text, inputType: 'insertFromPaste' }));
          } else if (Ev && typeof editorEl.dispatchEvent === 'function') {
            editorEl.dispatchEvent(new Ev('input', { bubbles: true }));
          }
        } catch { }
      }
      if (await waitUntilLanded(40)) {
        return { ok: true, channel: 'textarea' };
      }
      return { ok: false, channel: 'textarea-failed' };
    }

    if (readEditorTextSafe(editorEl).trim() === '') {
      try {
        const ClipEv = win?.ClipboardEvent || (typeof ClipboardEvent === 'function' ? ClipboardEvent : null);
        const DT = win?.DataTransfer || (typeof DataTransfer === 'function' ? DataTransfer : null);
        if (ClipEv && DT && typeof editorEl.dispatchEvent === 'function') {
          editorEl.focus?.({ preventScroll: true });
          placeComposerCaretAtEnd(editorEl, doc, win);
          const dt = new DT();
          dt.setData('text/plain', text);
          const pasteEv = new ClipEv('paste', { bubbles: true, cancelable: true, clipboardData: dt });
          editorEl.dispatchEvent(pasteEv);
          if (await waitUntilLanded(verifyWaitMs)) {
            return { ok: true, channel: 'synthetic-paste' };
          }
        }
      } catch { }
    }

    if (readEditorTextSafe(editorEl).trim() === '' && doc && typeof doc.execCommand === 'function') {
      try {
        editorEl.focus?.({ preventScroll: true });
        placeComposerCaretAtEnd(editorEl, doc, win);
        doc.execCommand('insertText', false, text);
        if (await waitUntilLanded(Math.min(140, verifyWaitMs))) {
          return { ok: true, channel: 'execCommand-insertText' };
        }
      } catch { }
    }

    if (readEditorTextSafe(editorEl).trim() === '') {
      try {
        const InputEv = win?.InputEvent || (typeof InputEvent === 'function' ? InputEvent : null);
        if (InputEv && typeof editorEl.dispatchEvent === 'function') {
          editorEl.dispatchEvent(new InputEv('beforeinput', {
            bubbles: true,
            cancelable: true,
            data: text,
            inputType: 'insertFromPaste'
          }));
          if (await waitUntilLanded(Math.min(120, verifyWaitMs))) {
            return { ok: true, channel: 'beforeinput' };
          }
        }
      } catch { }
    }

    if (readEditorTextSafe(editorEl).trim() === '') {
      try {
        editorEl.textContent = text;
        const Ev = win?.Event || (typeof Event === 'function' ? Event : null);
        if (Ev && typeof editorEl.dispatchEvent === 'function') {
          editorEl.dispatchEvent(new Ev('input', { bubbles: true }));
        }
      } catch { }
      if (await waitUntilLanded(40)) {
        return { ok: true, channel: 'dom-textContent' };
      }
    }

    return { ok: false, channel: 'all-channels-failed' };
  }

  async function prefillPromptIntoBlankChat({
    prompt,
    nonceTag,
    doc,
    win,
    waitTimeoutMs = 3500,
    skipNewChatClick = false
  }) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    const targetWin = win || (typeof window !== 'undefined' ? window : globalScope);
    const effWaitMs = Math.max(50, Number(waitTimeoutMs) || 3500);
    const verifyWaitMs = effWaitMs <= 250 ? 60 : 220;

    const prevEditor = findMainComposerEditor(targetDoc, targetWin);
    const prevHref = getSafeLocationHref(targetWin);
    const prevInConversation = /\/c\/[^/?#]+/i.test(prevHref);

    let clickedNewBtn = false;
    if (!skipNewChatClick) {
      const newBtn = findNewConversationButton(targetDoc, targetWin);
      if (newBtn && typeof newBtn.click === 'function') {
        try {
          newBtn.click();
          clickedNewBtn = true;
        } catch { }
      }
    }

    const deadline = Date.now() + effWaitMs;
    let editorEl = null;

    if (clickedNewBtn && (prevEditor || prevInConversation)) {
      const baseSettleMs = prevInConversation ? 1200 : 480;
      const routeSettleMs = Math.min(baseSettleMs, Math.max(80, Math.floor(effWaitMs * 0.4)));
      const routeSettleDeadline = Math.min(deadline, Date.now() + routeSettleMs);
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 45));
        const cand = findMainComposerEditor(targetDoc, targetWin);
        const curHref = getSafeLocationHref(targetWin);
        const editorSwapped = Boolean(cand && (cand !== prevEditor || prevEditor?.isConnected === false));
        const routeChanged = Boolean(curHref && prevHref && curHref !== prevHref);
        if (cand && (editorSwapped || routeChanged)) {
          await new Promise((r) => setTimeout(r, 60));
          editorEl = findMainComposerEditor(targetDoc, targetWin) || cand;
          break;
        }
        if (Date.now() >= routeSettleDeadline && cand) {
          editorEl = cand;
          break;
        }
      }
      if (!editorEl) {
        editorEl = findMainComposerEditor(targetDoc, targetWin);
      }
    } else {
      editorEl = findMainComposerEditor(targetDoc, targetWin);
      while (!editorEl && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 45));
        editorEl = findMainComposerEditor(targetDoc, targetWin);
      }
    }

    if (!editorEl) {
      const copied = await copyTextToClipboardSafe(prompt, targetWin, targetDoc);
      return { ok: true, mode: 'clipboard_fallback', reason: 'editor_not_found', copied };
    }

    const existingText = readEditorTextSafe(editorEl).trim();
    if (existingText !== '') {
      const copied = await copyTextToClipboardSafe(prompt, targetWin, targetDoc);
      return { ok: true, mode: 'draft_preserved_clipboard', reason: 'non_empty_draft', copied };
    }

    let insertRes = await insertPromptIntoComposerEditor(editorEl, prompt, nonceTag, targetDoc, targetWin, verifyWaitMs);

    if (insertRes.ok && effWaitMs >= 500) {
      await new Promise((r) => setTimeout(r, 220));
      const liveEd = findMainComposerEditor(targetDoc, targetWin);
      const curText = readEditorTextSafe(editorEl);
      const probeToken = nonceTag ? String(nonceTag) : String(prompt || '').slice(0, 24);
      const prevStillIntact = editorEl.isConnected !== false && curText.trim() !== '' && (!probeToken || curText.includes(probeToken));
      if (liveEd && (liveEd !== editorEl || !prevStillIntact)) {
        const liveText = readEditorTextSafe(liveEd);
        if (liveText.trim() === '') {
          editorEl = liveEd;
          insertRes = await insertPromptIntoComposerEditor(editorEl, prompt, nonceTag, targetDoc, targetWin, verifyWaitMs);
        } else if (probeToken && liveText.includes(probeToken)) {
          editorEl = liveEd;
          insertRes = { ok: true, channel: insertRes.channel };
        }
      }
    }

    try { editorEl.focus?.({ preventScroll: true }); } catch {
      try { editorEl.focus?.(); } catch { }
    }
    const finalText = readEditorTextSafe(editorEl);
    if (!insertRes.ok || (nonceTag && !finalText.includes(nonceTag)) || !finalText.trim()) {
      const copied = await copyTextToClipboardSafe(prompt, targetWin, targetDoc);
      return { ok: true, mode: 'clipboard_fallback', reason: 'verify_failed', copied };
    }

    return { ok: true, mode: 'prefilled', autoSent: false, channel: insertRes.channel };
  }

  function measureHostTitlebarInset(doc, win) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
    let inset = 0;
    const considerRect = (rect, minH = 14) => {
      if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return;
      if (rect.height < minH || rect.height > 72) return;
      if (rect.top < -2 || rect.top > 24) return;
      const bottom = Math.ceil(rect.bottom);
      if (bottom > inset && bottom <= 72) inset = bottom;
    };
    try {
      const visibleSelectors = [
        '[data-testid="title-menu-bar"]',
        '.agy-shell > div.shrink-0',
        '[data-testid="custom-window-controls"]',
        '[data-testid="window-controls"]',
        '[data-testid="window-controls-reserve"]',
        '[data-testid*="window-control"]',
        '[class*="window-controls"]',
        'button[aria-label="Minimize"]',
        'button[aria-label="\u6700\u5c0f\u5316"]',
        'button[aria-label="Maximize"]',
        'button[aria-label="Close"]',
        'button[aria-label="\u5173\u95ed"]'
      ].join(', ');
      const nodes = doc.querySelectorAll(visibleSelectors);
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (!el || !isVisibleElement(el, win) || typeof el.getBoundingClientRect !== 'function') continue;
        if (el.closest?.(`#${STUDIO_HOST_ID}, #${CONFIRM_HOST_ID}, #${EXPORT_DOCK_ID}, #${HANDOFF_BANNER_ID}`)) continue;
        considerRect(el.getBoundingClientRect(), 14);
      }
      const hiddenLayoutBars = doc.querySelectorAll('[class*="@container/titlebar"], [data-testid="pane-titlebar-toolbar"]');
      for (let i = 0; i < hiddenLayoutBars.length; i += 1) {
        const el = hiddenLayoutBars[i];
        if (!el || el.hidden === true || typeof el.getBoundingClientRect !== 'function') continue;
        const st = win && typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
        if (st && st.display === 'none') continue;
        considerRect(el.getBoundingClientRect(), 20);
      }
      if (typeof doc.getElementById === 'function') {
        for (const pageId of ['ag-profile-home-page', 'ag-context-insights-page']) {
          const pg = doc.getElementById(pageId);
          if (!pg || pg.hidden === true || typeof pg.getBoundingClientRect !== 'function') continue;
          const r = pg.getBoundingClientRect();
          if (r && Number.isFinite(r.top) && r.top >= 24 && r.top <= 72) {
            inset = Math.max(inset, Math.ceil(r.top));
          }
        }
      }
      const isDesktopHost = Boolean(win?.contextMeterAPI || win?.electronAPI);
      const navStr = String(win?.navigator?.platform || win?.navigator?.userAgent || '');
      const isMac = /Mac|Darwin/i.test(navStr);
      const vw = Number(win?.innerWidth || doc?.documentElement?.clientWidth || 0);
      if (isDesktopHost && !isMac && (vw === 0 || vw >= 480) && inset < 42) {
        inset = 42;
      }
    } catch { }
    return inset;
  }

  function ensureStudioStyles(doc) {
    if (!doc || typeof doc.getElementById !== 'function') return;
    if (doc.getElementById(STUDIO_STYLE_ID)) return;
    const style = doc.createElement('style');
    style.id = STUDIO_STYLE_ID;
    markOwned(style);
    style.textContent = `
#${STUDIO_HOST_ID}, #${CONFIRM_HOST_ID} {
  position: fixed;
  top: var(--ag-urs-titlebar-inset, 0px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 2147483000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background: var(--ag-panel-backdrop, rgba(0, 0, 0, 0.56));
  overscroll-behavior: contain;
  font-family: inherit;
  -webkit-app-region: no-drag;
}
#${STUDIO_HOST_ID}.is-theater {
  top: 0 !important;
  padding: 0;
  --ag-urs-titlebar-inset: 0px !important;
  background: var(--ag-panel-popover-bg);
}
#${CONFIRM_HOST_ID} {
  z-index: 2147483010;
}
.ag-urs-modal, .ag-urs-confirm-dialog {
  width: min(1320px, 98vw);
  height: min(880px, calc(100vh - var(--ag-urs-titlebar-inset, 0px) - 24px));
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  border: 1px solid var(--ag-host-border);
  border-radius: 16px;
  box-shadow: 0 32px 88px rgba(0, 0, 0, 0.62), 0 12px 32px rgba(0, 0, 0, 0.36);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  -webkit-app-region: no-drag;
}
.ag-urs-modal.is-theater {
  width: 100vw;
  height: 100vh;
  max-width: 100vw;
  max-height: 100vh;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.ag-urs-modal.is-theater .ag-urs-header,
.ag-urs-modal.is-theater .ag-urs-controls {
  display: none !important;
}
.ag-urs-modal.is-theater .ag-urs-body {
  grid-template-columns: minmax(0, 1fr);
}
.ag-urs-modal.is-theater .ag-urs-preview-pane {
  border: 0;
}
.ag-urs-fs-hint {
  position: fixed;
  top: 18px;
  left: 50%;
  transform: translateX(-50%) translateY(-6px);
  z-index: 2147483008;
  padding: 7px 18px;
  border-radius: 999px;
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  border: 1px solid var(--ag-host-border);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  pointer-events: none;
  opacity: 0;
  transition: opacity 220ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ag-urs-fs-hint.is-visible {
  opacity: 0.94;
  transform: translateX(-50%) translateY(0);
}
.ag-urs-confirm-dialog {
  width: min(540px, 100%);
  height: auto;
  max-height: 88vh;
  padding: 20px 22px;
  gap: 14px;
  overflow-y: auto;
  scrollbar-color: var(--ag-host-control-border, var(--ag-host-border)) transparent;
  scrollbar-width: thin;
}
.ag-urs-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 18px;
  border-bottom: 1px solid var(--ag-host-border);
  background: var(--ag-panel-popover-bg);
}
.ag-urs-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ag-urs-header-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.ag-urs-header-btn[aria-pressed="true"] {
  background: var(--ag-host-accent-soft-bg, var(--ag-panel-row-bg));
  color: var(--ag-host-accent-on-soft, var(--ag-host-fg));
  border-color: var(--ag-host-accent-border, var(--ag-host-accent));
}
.ag-urs-title {
  margin: 0;
  min-width: 0;
  font-size: 16px;
  font-weight: 500;
  color: var(--ag-host-fg);
}
.ag-urs-body {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 296px;
}
.ag-urs-body.is-controls-collapsed {
  grid-template-columns: minmax(0, 1fr);
}
.ag-urs-body.is-controls-collapsed .ag-urs-controls {
  display: none;
}
.ag-urs-body.is-controls-collapsed .ag-urs-preview-pane {
  border-inline-end: 0;
  border-bottom: 0;
}
.ag-urs-preview-pane {
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  background: var(--ag-panel-row-bg);
  border-inline-end: 1px solid var(--ag-host-border);
  overflow: hidden;
}
.ag-urs-stage-wrap {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  position: relative;
  display: flex;
  align-items: stretch;
  justify-content: stretch;
  padding: 8px;
  overflow: hidden;
}
.ag-urs-modal.is-theater .ag-urs-stage-wrap:not(.is-poster) {
  padding: 0;
}
.ag-urs-stage-wrap.is-poster {
  align-items: center;
  justify-content: center;
  padding: 12px;
}
.ag-urs-iframe {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  border: 1px solid var(--ag-host-border);
  border-radius: 10px;
  background: transparent;
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.22);
}
.ag-urs-modal.is-theater .ag-urs-stage-wrap:not(.is-poster) .ag-urs-iframe {
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.ag-urs-stage-wrap.is-poster .ag-urs-iframe {
  flex: 0 0 auto;
  border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.36);
  transform-origin: center center;
}
.ag-urs-controls {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 15px;
  background: var(--ag-panel-popover-bg);
  scrollbar-color: var(--ag-host-control-border, var(--ag-host-border)) transparent;
  scrollbar-width: thin;
}
@supports not (scrollbar-color: auto) {
  .ag-urs-controls, .ag-urs-confirm-dialog { scrollbar-width: auto; }
  .ag-urs-controls::-webkit-scrollbar, .ag-urs-confirm-dialog::-webkit-scrollbar { width: 6px; }
  .ag-urs-controls::-webkit-scrollbar-track, .ag-urs-confirm-dialog::-webkit-scrollbar-track { background: transparent; }
  .ag-urs-controls::-webkit-scrollbar-thumb, .ag-urs-confirm-dialog::-webkit-scrollbar-thumb {
    background: var(--ag-host-control-border, var(--ag-host-border));
    border-radius: 999px;
  }
}
.ag-urs-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ag-urs-group-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--ag-host-fg-secondary);
}
.ag-urs-seg {
  display: flex;
  flex-wrap: nowrap;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-border);
}
.ag-urs-seg-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: 12px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-border);
}
.ag-urs-seg-grid.cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.ag-urs-seg-btn {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 28px;
  padding: 5px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ag-host-fg-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.ag-urs-seg-grid .ag-urs-seg-btn {
  border-radius: 8px;
}
.ag-urs-palette-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-border);
}
.ag-urs-palette-box[hidden] {
  display: none;
}
.ag-urs-palette-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.ag-urs-color-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
  color: var(--ag-host-fg-secondary);
}
.ag-urs-color-input {
  width: 100%;
  height: 30px;
  padding: 3px;
  border-radius: 8px;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-popover-bg);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.ag-urs-color-input:hover,
.ag-urs-color-input[aria-expanded="true"] {
  border-color: var(--ag-host-accent);
}
.ag-urs-color-input[aria-expanded="true"] {
  box-shadow: 0 0 0 1px var(--ag-host-accent-border, var(--ag-host-accent));
}
.ag-urs-color-swatch-fill {
  width: 100%;
  height: 100%;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
  pointer-events: none;
}
.ag-urs-cp-popover {
  position: fixed;
  z-index: 2147483025;
  width: 268px;
  padding: 12px;
  border-radius: 14px;
  background: var(--ag-panel-popover-bg);
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.44);
  display: flex;
  flex-direction: column;
  gap: 10px;
  user-select: none;
  font-family: inherit;
  -webkit-app-region: no-drag;
}
.ag-urs-cp-popover[hidden] {
  display: none !important;
}
.ag-urs-cp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ag-urs-cp-title-wrap {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.ag-urs-cp-live-dot {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22);
}
.ag-urs-cp-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-host-fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ag-urs-cp-head-actions {
  display: flex;
  align-items: center;
  gap: 5px;
}
.ag-urs-cp-icon-btn {
  height: 24px;
  min-width: 24px;
  padding: 0 7px;
  border-radius: 7px;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-row-bg);
  color: var(--ag-host-fg-secondary, var(--ag-host-fg));
  font-size: 11px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  cursor: pointer;
}
.ag-urs-cp-icon-btn:hover {
  color: var(--ag-host-fg);
  border-color: var(--ag-host-accent);
}
.ag-urs-cp-sv {
  position: relative;
  height: 136px;
  border-radius: 10px;
  overflow: hidden;
  cursor: crosshair;
  border: 1px solid var(--ag-host-border);
  background-color: #ff0000;
  background-image: linear-gradient(to top, #000000, transparent), linear-gradient(to right, #ffffff, transparent);
  touch-action: none;
}
.ag-urs-cp-sv-thumb {
  position: absolute;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid #ffffff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55), 0 2px 5px rgba(0, 0, 0, 0.55);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.ag-urs-cp-hue-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.ag-urs-cp-hue {
  position: relative;
  flex: 1 1 auto;
  height: 12px;
  border-radius: 999px;
  cursor: ew-resize;
  border: 1px solid var(--ag-host-border);
  background: linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%);
  touch-action: none;
}
.ag-urs-cp-hue-thumb {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid rgba(0, 0, 0, 0.42);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.ag-urs-cp-presets {
  display: grid;
  grid-template-columns: repeat(8, minmax(0, 1fr));
  gap: 6px;
}
.ag-urs-cp-preset {
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 6px;
  border: 1px solid var(--ag-host-border);
  padding: 0;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.10);
  transition: transform 120ms ease, border-color 120ms ease;
}
.ag-urs-cp-preset:hover {
  transform: scale(1.08);
  border-color: var(--ag-host-fg);
}
.ag-urs-cp-fields {
  display: grid;
  grid-template-columns: 1.55fr repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.ag-urs-cp-field-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.ag-urs-cp-input {
  width: 100%;
  height: 28px;
  padding: 0 6px;
  border-radius: 7px;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-row-bg);
  color: var(--ag-host-fg);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
  outline: none;
}
.ag-urs-cp-input:focus-visible,
.ag-urs-cp-input:focus {
  border-color: var(--ag-host-accent);
}
.ag-urs-cp-field-lbl {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--ag-host-fg-secondary, var(--ag-host-fg));
}
.ag-urs-seg-btn[aria-pressed="true"] {
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
}
.ag-urs-seg-btn[data-ag-urs-theme="persona"] {
  grid-column: 1 / -1;
  font-weight: 600;
}
.ag-urs-seg-btn[data-ag-urs-theme="persona"][aria-pressed="true"] {
  background: var(--ag-host-accent-soft-bg, var(--ag-panel-popover-bg));
  color: var(--ag-host-accent-on-soft, var(--ag-host-fg));
  box-shadow: inset 0 0 0 1px var(--ag-host-accent-border, var(--ag-host-accent)), 0 1px 3px rgba(0, 0, 0, 0.18);
}
.ag-urs-lock-badge {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  padding: 10px 11px;
  border-radius: 10px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-border);
  color: var(--ag-host-fg);
}
.ag-urs-privacy-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-host-accent-on-soft, var(--ag-host-fg));
}
.ag-urs-privacy-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--ag-host-fg-secondary, var(--ag-host-fg));
}
.ag-urs-privacy-list li {
  display: flex;
  align-items: flex-start;
  gap: 5px;
}
.ag-urs-privacy-tick {
  flex-shrink: 0;
  color: var(--ag-host-accent, var(--ag-host-fg));
  font-weight: 700;
}
.ag-urs-check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--ag-host-fg);
  cursor: pointer;
}
.ag-urs-check-row input[type="checkbox"] {
  accent-color: var(--ag-host-accent, #3274f6);
}
.ag-urs-actions {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.ag-urs-btn {
  min-width: 0;
  min-height: 32px;
  padding: 6px 12px;
  border-radius: 10px;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-row-bg);
  color: var(--ag-host-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.ag-urs-btn:hover:not(:disabled) {
  border-color: var(--ag-host-accent);
}
.ag-urs-btn-primary {
  background: var(--ag-host-accent);
  color: var(--ag-host-accent-fg, var(--ag-host-fg));
  border-color: var(--ag-host-accent);
}
.ag-urs-btn:focus-visible, .ag-urs-seg-btn:focus-visible {
  outline: 2px solid var(--ag-host-accent);
  outline-offset: 2px;
}
.ag-urs-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ag-urs-alert {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-accent);
  color: var(--ag-host-fg);
  font-size: 12px;
}
.ag-urs-status-live {
  font-size: 12px;
  color: var(--ag-host-fg-secondary);
  min-height: 18px;
}
.ag-urs-progress-overlay {
  position: absolute;
  inset: 0;
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--ag-panel-popover-bg);
}
.ag-urs-progress-overlay[hidden] {
  display: none;
}
.ag-urs-progress-card {
  width: min(520px, 100%);
  padding: 20px 22px;
  border-radius: 16px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ag-urs-progress-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
}
.ag-urs-progress-msg {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ag-host-fg);
}
.ag-urs-progress-pct {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ag-host-accent-on-soft, var(--ag-host-accent));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ag-urs-progress-track {
  height: 8px;
  width: 100%;
  border-radius: 999px;
  background: var(--ag-panel-popover-bg);
  border: 1px solid var(--ag-host-border);
  overflow: hidden;
}
.ag-urs-progress-fill {
  height: 100%;
  width: 16%;
  border-radius: 999px;
  background: var(--ag-host-accent);
  transition: width 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}
.ag-urs-progress-steps {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}
.ag-urs-progress-step {
  padding: 6px 6px;
  border-radius: 8px;
  text-align: center;
  font-size: 11px;
  font-weight: 500;
  color: var(--ag-host-fg-secondary);
  background: var(--ag-panel-popover-bg);
  border: 1px solid var(--ag-host-border);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-urs-progress-step.is-active {
  color: var(--ag-host-accent-on-soft, var(--ag-host-fg));
  background: var(--ag-host-accent-soft-bg, var(--ag-panel-popover-bg));
  border-color: var(--ag-host-accent-border, var(--ag-host-accent));
  font-weight: 600;
}
.ag-urs-progress-step.is-done {
  color: var(--ag-host-fg);
  border-color: var(--ag-host-accent-border, var(--ag-host-accent));
}
.ag-urs-skel {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 12px;
  align-items: center;
  padding: 12px;
  border-radius: 12px;
  border: 1px dashed var(--ag-host-border);
  background: var(--ag-panel-popover-bg);
}
.ag-urs-skel-box {
  height: 84px;
  border-radius: 10px;
  background: var(--ag-panel-row-bg);
  opacity: 0.72;
}
.ag-urs-skel-lines {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ag-urs-skel-line {
  height: 10px;
  border-radius: 999px;
  background: var(--ag-panel-row-bg);
  opacity: 0.78;
}
#${FLOATING_TOAST_ID} {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 2147483020;
  max-width: min(560px, calc(100vw - 32px));
  padding: 10px 16px;
  border-radius: 12px;
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  border: 1px solid var(--ag-host-accent, var(--ag-host-control-border, var(--ag-host-border)));
  font-size: 13px;
  font-weight: 500;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
}
.ag-urs-export-banner {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-accent-border, var(--ag-host-border));
  color: var(--ag-host-fg);
}
.ag-urs-export-banner[hidden] {
  display: none;
}
.ag-urs-export-banner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  font-weight: 600;
}
.ag-urs-export-banner-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-urs-export-banner-pct {
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
  color: var(--ag-host-accent-on-soft, var(--ag-host-accent));
}
.ag-urs-export-banner-track {
  height: 6px;
  width: 100%;
  border-radius: 999px;
  background: var(--ag-panel-popover-bg);
  border: 1px solid var(--ag-host-border);
  overflow: hidden;
}
.ag-urs-export-banner-fill {
  height: 100%;
  width: 10%;
  border-radius: 999px;
  background: var(--ag-host-accent);
  transition: width 0.22s ease;
}
.ag-urs-export-banner-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
}
.ag-urs-export-mini-btn {
  min-height: 26px;
  padding: 3px 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.ag-urs-export-mini-btn:hover {
  border-color: var(--ag-host-accent);
}
#${EXPORT_DOCK_ID} {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483015;
  width: min(340px, calc(100vw - 32px));
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  border: 1px solid var(--ag-host-accent-border, var(--ag-host-control-border, var(--ag-host-border)));
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.3);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-family: inherit;
  -webkit-app-region: no-drag;
}
#${EXPORT_DOCK_ID}[hidden] {
  display: none;
}
#${HANDOFF_BANNER_ID} {
  position: fixed;
  inset: auto;
  top: calc(var(--ag-urs-titlebar-inset, 42px) + 14px);
  left: 50%;
  transform: translateX(-50%);
  margin: 0;
  z-index: 2147483022;
  width: min(620px, calc(100vw - 28px));
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--ag-panel-popover-bg);
  color: var(--ag-host-fg);
  border: 1px solid var(--ag-host-accent-border, var(--ag-host-control-border, var(--ag-host-border)));
  border-inline-start: 4px solid var(--ag-host-accent);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.34);
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-family: inherit;
  -webkit-app-region: no-drag;
}
#${HANDOFF_BANNER_ID}[data-ag-handoff-tone="warn"] {
  border-color: var(--ag-viz-status-warn, var(--ag-host-accent));
  border-inline-start-color: var(--ag-viz-status-warn, var(--ag-host-accent));
}
#${HANDOFF_BANNER_ID}[data-ag-handoff-tone="ok"] {
  border-color: var(--ag-viz-status-ok, var(--ag-host-accent));
  border-inline-start-color: var(--ag-viz-status-ok, var(--ag-host-accent));
}
.ag-urs-handoff-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.ag-urs-handoff-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--ag-host-fg);
}
.ag-urs-handoff-body {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--ag-host-fg-secondary, var(--ag-host-fg));
}
.ag-urs-handoff-meta {
  font-size: 11.5px;
  line-height: 1.4;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--ag-panel-row-bg);
  border: 1px solid var(--ag-host-border);
  color: var(--ag-host-fg-secondary, var(--ag-host-fg));
  overflow-wrap: anywhere;
}
.ag-urs-handoff-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.ag-urs-handoff-btn {
  min-height: 28px;
  padding: 4px 12px;
  border-radius: 9px;
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  background: var(--ag-panel-row-bg);
  color: var(--ag-host-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.ag-urs-handoff-btn:hover:not(:disabled) {
  border-color: var(--ag-host-accent);
}
.ag-urs-handoff-btn-primary {
  background: var(--ag-host-accent);
  color: var(--ag-host-accent-fg, var(--ag-host-fg));
  border-color: var(--ag-host-accent);
}
.ag-urs-handoff-btn:focus-visible {
  outline: 2px solid var(--ag-host-accent);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  #${HANDOFF_BANNER_ID}, #${HANDOFF_BANNER_ID} * {
    transition: none !important;
    animation: none !important;
  }
}
.ag-urs-confirm-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
[data-ag-lite-mode="true"] .ag-urs-modal,
[data-ag-lite-mode="true"] .ag-urs-confirm-dialog {
  box-shadow: none;
  transition: none;
}
@media (max-width: 860px) {
  .ag-urs-body {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
  .ag-urs-preview-pane {
    min-height: 360px;
    border-inline-end: 0;
    border-bottom: 1px solid var(--ag-host-border);
  }
}
@media (prefers-reduced-motion: reduce) {
  #${STUDIO_HOST_ID} *, #${CONFIRM_HOST_ID} * {
    transition: none !important;
    animation: none !important;
  }
}
@media (forced-colors: active) {
  .ag-urs-modal, .ag-urs-confirm-dialog, .ag-urs-btn, .ag-urs-seg {
    border: 1px solid CanvasText;
  }
  .ag-urs-btn:focus-visible, .ag-urs-seg-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
    (doc.head || doc.documentElement || doc.body)?.appendChild(style);
  }

  function createUsageReportStudioController(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : globalScope);

    let hostEl = null;
    let exportDockEl = null;
    let handoffBannerEl = null;
    let handoffBannerTimer = null;
    let handoffPasteCleanup = null;
    let isOpen = false;
    let mountedLang = '';
    let lastRenderedQueryKey = '';
    let lastRenderedDataKey = '';
    let lastFactionCode = 'FT';
    let lastRenderedAtMs = 0;
    let lastPrewarmKey = '';
    let lastPrewarmAtMs = 0;
    let confirmHostEl = null;
    let previouslyFocusedEl = null;
    let confirmTriggerEl = null;
    let stageResizeObserver = null;
    let stageScaleRaf = null;
    let debounceTimer = null;
    let ghRefreshTimer = null;
    let floatingToastTimer = null;
    let exportPollTimer = null;
    let exportDockAutoHideTimer = null;
    const backgroundScrollLocks = [];
    const pendingBlobRevokeTimers = new Set();
    const pendingPrintIframes = new Set();
    let progressTimers = [];
    let pluginGateRegistered = false;
    let reqGen = 0;
    let busy = false;
    let exportJob = null;
    let controlsCollapsed = false;
    let theaterMode = false;
    let statusText = '';
    let errorText = '';
    let ghState = { loading: true, ghAvailable: false, ghAuthenticated: false, ghLogin: '' };
    let onBeforeAiHandoff = null;
    let onToastExternal = null;
    const PREVIEW_CACHE_MAX = 3;
    const PREVIEW_CACHE_TTL_MS = 45 * 1000;
    const previewCache = new Map();

    const ensureElementInteractive = (el) => {
      if (!el) return;
      try { el.inert = false; } catch { }
      try { el.removeAttribute?.('inert'); } catch { }
    };

    const lockUnderlyingPageScroll = () => {
      if (backgroundScrollLocks.length > 0 || !doc) return;
      const targets = [];
      if (typeof doc.getElementById === 'function') {
        for (const id of ['ag-profile-home-page', 'ag-context-insights-page', 'ag-community-lounge-page']) {
          const el = doc.getElementById(id);
          if (el && el.style) targets.push(el);
        }
      }
      for (const el of targets) {
        backgroundScrollLocks.push({
          el,
          prevOverflow: el.style.overflow || '',
          prevOverscroll: el.style.overscrollBehavior || ''
        });
        try {
          el.style.overflow = 'hidden';
          el.style.overscrollBehavior = 'none';
        } catch { }
      }
    };

    const unlockUnderlyingPageScroll = () => {
      while (backgroundScrollLocks.length > 0) {
        const rec = backgroundScrollLocks.pop();
        if (!rec || !rec.el || !rec.el.style) continue;
        try {
          rec.el.style.overflow = rec.prevOverflow;
          rec.el.style.overscrollBehavior = rec.prevOverscroll;
        } catch { }
      }
    };

    const bindModalWheelContainment = (overlayEl) => {
      if (!overlayEl || typeof overlayEl.addEventListener !== 'function') return;
      overlayEl.addEventListener('wheel', (ev) => {
        if (!ev) return;
        const target = ev.target;
        const scrollBox = target && typeof target.closest === 'function'
          ? target.closest('.ag-urs-controls, .ag-urs-confirm-dialog')
          : null;
        if (scrollBox && scrollBox.scrollHeight > scrollBox.clientHeight + 1) {
          const dy = Number(ev.deltaY || 0);
          const atTop = scrollBox.scrollTop <= 0;
          const atBottom = (scrollBox.scrollTop + scrollBox.clientHeight) >= (scrollBox.scrollHeight - 1);
          if ((dy < 0 && atTop) || (dy > 0 && atBottom)) {
            ev.preventDefault?.();
          }
          ev.stopPropagation?.();
          return;
        }
        ev.preventDefault?.();
        ev.stopPropagation?.();
      }, { passive: false });
    };

    const syncTitlebarInsetVars = () => {
      const inset = theaterMode ? 0 : measureHostTitlebarInset(doc, win);
      const val = `${inset}px`;
      if (hostEl && hostEl.style) {
        try { hostEl.style.setProperty('--ag-urs-titlebar-inset', val); } catch { }
      }
      if (confirmHostEl && confirmHostEl.style) {
        try { confirmHostEl.style.setProperty('--ag-urs-titlebar-inset', val); } catch { }
      }
      if (handoffBannerEl && handoffBannerEl.style) {
        try { handoffBannerEl.style.setProperty('--ag-urs-titlebar-inset', val); } catch { }
      }
      return inset;
    };

    const onWindowResize = () => {
      syncTitlebarInsetVars();
      scheduleStageScaleSync();
    };

    const clearProgressTimers = () => {
      for (let i = 0; i < progressTimers.length; i += 1) {
        clearTimeout(progressTimers[i]);
      }
      progressTimers = [];
    };

    const setProgressStage = (stageIdx, pct, msg) => {
      if (!hostEl) return;
      const fillEl = hostEl.querySelector?.('[data-ag-urs-prog-fill="true"]');
      const msgEl = hostEl.querySelector?.('[data-ag-urs-prog-msg="true"]');
      const pctEl = hostEl.querySelector?.('[data-ag-urs-prog-pct="true"]');
      if (fillEl) fillEl.style.width = `${Math.max(4, Math.min(100, pct))}%`;
      if (msgEl && msg) msgEl.textContent = msg;
      if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
      const steps = hostEl.querySelectorAll?.('[data-ag-urs-prog-step]') || [];
      for (let i = 0; i < steps.length; i += 1) {
        toggleClassSafe(steps[i], 'is-done', i < stageIdx || pct >= 100);
        toggleClassSafe(steps[i], 'is-active', i === stageIdx && pct < 100);
      }
    };

    const postIframeLifecycle = (type) => {
      try {
        const iframe = hostEl?.querySelector?.('iframe.ag-urs-iframe');
        iframe?.contentWindow?.postMessage?.({ type }, '*');
      } catch { }
    };

    const makeDataCacheKey = (q) => {
      try {
        return JSON.stringify({
          period: q.period,
          layout: q.layout,
          lang: q.lang,
          accountScope: q.accountScope,
          sourceFilter: q.sourceFilter,
          privacy: q.privacy
        });
      } catch {
        return `${q.period}|${q.layout}|dual|${q.lang}|${q.accountScope}|${q.sourceFilter}`;
      }
    };

    const makePreviewCacheKey = (q) => {
      if (q && q.layout === 'scroll') {
        return `scroll::${makeDataCacheKey(q)}`;
      }
      try {
        return JSON.stringify({
          period: q.period,
          theme: q.theme,
          customPalette: q.customPalette || null,
          layout: q.layout,
          lang: q.lang,
          accountScope: q.accountScope,
          sourceFilter: q.sourceFilter,
          privacy: q.privacy
        });
      } catch {
        return `${q.period}|${q.theme}|${q.layout}|${q.lang}|${q.accountScope}|${q.sourceFilter}`;
      }
    };

    const modalStack = [];

    const state = {
      period: '30d',
      accountScope: 'all',
      sourceFilter: 'all',
      lang: 'en',
      theme: 'persona',
      layout: 'scroll',
      badgeStyle: loadStoredBadgeStyle(win),
      customPalette: loadStoredCustomPalette(win),
      privacy: {
        hideLocalPaths: true,
        hideSessionTitles: true,
        hideEmail: false,
        hideProjectNames: false,
        hideCosts: false,
        hideExactTimestamps: false
      }
    };

    const resolveEffectivePalette = () => {
      if (state.theme === 'host') {
        return sampleHostThemePalette(doc, win);
      }
      if (state.theme === 'custom') {
        return { ...state.customPalette };
      }
      return null;
    };

    const buildActiveQuery = (privacyOverride = null) => {
      const palette = resolveEffectivePalette();
      return {
        period: state.period,
        accountScope: state.accountScope,
        sourceFilter: state.sourceFilter,
        lang: state.lang,
        theme: state.theme,
        layout: state.layout,
        badgeStyle: state.badgeStyle,
        ...(palette ? { customPalette: palette } : {}),
        privacy: { ...(privacyOverride || state.privacy), hideLocalPaths: true }
      };
    };

    const syncIframeStageScale = () => {
      if (!hostEl) return;
      const stageWrap = hostEl.querySelector?.('.ag-urs-stage-wrap');
      const iframe = hostEl.querySelector?.('iframe.ag-urs-iframe');
      if (!stageWrap || !iframe) return;
      const isPoster = state.layout === 'card-16x9' || state.layout === 'card-4x5';
      stageWrap.classList?.toggle?.('is-poster', isPoster);
      if (!isPoster) {
        iframe.style.width = '100%';
        iframe.style.height = '100%';
        iframe.style.transform = '';
        return;
      }
      const targetW = state.layout === 'card-16x9' ? 1600 : 1080;
      const targetH = state.layout === 'card-16x9' ? 900 : 1350;
      const rect = typeof stageWrap.getBoundingClientRect === 'function'
        ? stageWrap.getBoundingClientRect()
        : { width: 760, height: 640 };
      const availW = Math.max(240, (rect.width || 760) - 24);
      const availH = Math.max(240, (rect.height || 640) - 24);
      const scale = Math.min(availW / targetW, availH / targetH, 1);
      iframe.style.width = `${targetW}px`;
      iframe.style.height = `${targetH}px`;
      iframe.style.transform = `scale(${Number(scale.toFixed(4))})`;
    };

    const scheduleStageScaleSync = () => {
      if (stageScaleRaf != null) return;
      if (typeof win?.requestAnimationFrame === 'function') {
        let ran = false;
        const id = win.requestAnimationFrame(() => {
          ran = true;
          stageScaleRaf = null;
          syncIframeStageScale();
        });
        if (!ran) stageScaleRaf = id;
      } else {
        syncIframeStageScale();
      }
    };

    const transportInvoke = async (route, payload) => {
      if (typeof opts.invokeAction === 'function' && route === '/usage-report-action') {
        return await opts.invokeAction(payload);
      }
      if (typeof opts.getCommunityStatus === 'function' && route === '/community-submit-status') {
        return await opts.getCommunityStatus(payload);
      }
      if (typeof opts.startCommunityAuth === 'function' && route === '/community-auth-start') {
        return await opts.startCommunityAuth(payload);
      }
      const hasLexicalHT = typeof hasHostTransport === 'function' && hasHostTransport();
      const hasGlobalHT = typeof globalScope?.hasHostTransport === 'function' && globalScope.hasHostTransport();
      const rawHT = win?.__AGContextMeterHostTransport || globalScope?.__AGContextMeterHostTransport || null;
      const invokeViaHT = hasLexicalHT && typeof invokeHostTransport === 'function'
        ? (r, p) => invokeHostTransport(r, p)
        : (hasGlobalHT && typeof globalScope?.invokeHostTransport === 'function'
          ? (r, p) => globalScope.invokeHostTransport(r, p)
          : (rawHT && typeof rawHT.invoke === 'function' ? (r, p) => rawHT.invoke(r, p) : null));
      const api = win?.contextMeterAPI || globalScope?.contextMeterAPI;
      if (invokeViaHT) {
        try {
          return await invokeViaHT(route, payload);
        } catch (htErr) {
          if (htErr?.name === 'AbortError' || !api) throw htErr;
        }
      }
      if (route === '/usage-report-action' && typeof api?.usageReportAction === 'function') {
        return await api.usageReportAction(payload);
      }
      if (route === '/community-submit-status' && typeof api?.getCommunitySubmitStatus === 'function') {
        return await api.getCommunitySubmitStatus(payload);
      }
      if (route === '/community-auth-start' && typeof api?.startCommunityGithubAuth === 'function') {
        return await api.startCommunityGithubAuth(payload);
      }
      return { ok: false, code: 'UNSUPPORTED_IN_LIVE_HOST', error: 'Usage report transport unavailable' };
    };

    const getFocusableElements = (container) => {
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      return Array.from(
        container.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')
      ).filter((el) => isVisibleElement(el, win));
    };

    let setTheaterModeFn = null;
    let closeStudioColorPickerFn = null;
    let fsHintTimer = null;
    const onIframeMessage = (ev) => {
      if (!isOpen || !hostEl) return;
      const iframe = hostEl.querySelector?.('iframe.ag-urs-iframe');
      if (!iframe || ev?.source !== iframe.contentWindow) return;
      if (ev?.data?.type === 'ag-urs-escape' && theaterMode && typeof setTheaterModeFn === 'function') {
        setTheaterModeFn(false);
      }
    };
    const onFullscreenChange = () => {
      if (!isOpen || !hostEl) return;
      const fsEl = doc?.fullscreenElement || doc?.webkitFullscreenElement || null;
      if (!fsEl && theaterMode && typeof setTheaterModeFn === 'function') {
        setTheaterModeFn(false, { fromFsEvent: true });
      }
    };

    const onKeyDown = (ev) => {
      if (!ev || modalStack.length === 0) return;
      const top = modalStack[modalStack.length - 1];
      if (ev.key === 'Escape') {
        if (busy && top.id === 'public-confirm') {
          ev.preventDefault?.();
          return;
        }
        if (top.id === 'studio' && typeof closeStudioColorPickerFn === 'function' && closeStudioColorPickerFn(true)) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          return;
        }
        if (top.id === 'studio' && theaterMode && typeof setTheaterModeFn === 'function') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          setTheaterModeFn(false);
          return;
        }
        ev.preventDefault?.();
        ev.stopPropagation?.();
        top.close();
        return;
      }
      if (ev.key === 'Tab') {
        const focusables = getFocusableElements(top.root);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = doc?.activeElement;
        if (ev.shiftKey && (active === first || !top.root.contains?.(active))) {
          ev.preventDefault?.();
          last.focus?.();
        } else if (!ev.shiftKey && (active === last || !top.root.contains?.(active))) {
          ev.preventDefault?.();
          first.focus?.();
        }
      }
    };

    const postLiveBadgeStyleToIframe = (iframe) => {
      if (!iframe || state.layout !== 'scroll') return false;
      try {
        if (typeof iframe.contentWindow?.postMessage === 'function') {
          iframe.contentWindow.postMessage({
            type: 'ag-urs-badge-style',
            badgeStyle: state.badgeStyle
          }, '*');
          return true;
        }
      } catch { }
      return false;
    };

    const applyLiveBadgeStyleToScrollIframe = () => {
      if (!hostEl) return false;
      const iframe = hostEl.querySelector?.('iframe.ag-urs-iframe');
      if (!iframe || !iframe.srcdoc || !/<html\b[^>]*\bdata-badge-style=/i.test(iframe.srcdoc)) return false;
      const activeQuery = buildActiveQuery();
      const dataKey = makeDataCacheKey(activeQuery);
      if (lastRenderedDataKey !== dataKey) return false;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (state.layout === 'scroll') {
        const sent = postLiveBadgeStyleToIframe(iframe);
        if (sent) {
          lastRenderedQueryKey = makePreviewCacheKey(activeQuery);
        }
        return sent;
      }
      if (!iframe.srcdoc.includes('ag-badge-view-haidou')) return false;
      const nextSrcdoc = iframe.srcdoc.replace(
        /(<html\b[^>]*\bdata-badge-style=")[^"]*(")/i,
        `$1${state.badgeStyle}$2`
      );
      if (nextSrcdoc !== iframe.srcdoc) {
        iframe.srcdoc = nextSrcdoc;
      }
      lastRenderedQueryKey = makePreviewCacheKey(activeQuery);
      return true;
    };

    const ensureUpgradedScrollPreviewAsync = async (res, activeQuery) => {
      if (!res || typeof res.previewHtml !== 'string') return res;
      if (/<html\b[^>]*\bdata-badge-style=/i.test(res.previewHtml)) {
        const desiredStyle = activeQuery?.badgeStyle === 'haidou' ? 'haidou' : 'classic';
        const syncedHtml = res.previewHtml.replace(
          /(<html\b[^>]*\bdata-badge-style=")[^"]*(")/i,
          `$1${desiredStyle}$2`
        );
        return syncedHtml === res.previewHtml ? res : { ...res, previewHtml: syncedHtml };
      }
      const haidouApi = win?.__AGUsageReportHaidou || globalScope?.__AGUsageReportHaidou || null;
      if (!haidouApi || typeof haidouApi.upgradeLegacyUsageReportHtml !== 'function') return res;
      const up = haidouApi.upgradeLegacyUsageReportHtml(res.previewHtml, res.report, activeQuery.badgeStyle, activeQuery.lang);
      if (!up || !up.upgraded || !up.html) return res;
      let htmlOut = up.html;
      if (up.scriptBody) {
        let shaB64 = '';
        try {
          const subtle = win?.crypto?.subtle || globalScope?.crypto?.subtle;
          const Enc = win?.TextEncoder || globalScope?.TextEncoder || (typeof TextEncoder === 'function' ? TextEncoder : null);
          if (subtle && Enc) {
            const digest = await subtle.digest('SHA-256', new Enc().encode(up.scriptBody));
            const bytes = new Uint8Array(digest);
            let bin = '';
            for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
            shaB64 = typeof win?.btoa === 'function' ? win.btoa(bin) : Buffer.from(digest).toString('base64');
          }
        } catch { }
        if (shaB64) {
          htmlOut = htmlOut.replace(/script-src\s+'sha256-[^']+'/, () => `script-src 'sha256-${shaB64}'`);
        }
      }
      return { ...res, previewHtml: htmlOut };
    };

    const postLiveThemeVarsToIframe = (iframe) => {
      if (!iframe || state.layout !== 'scroll') return false;
      try {
        const bundle = computeStudioThemeCssVars(state.theme, resolveEffectivePalette(), lastFactionCode);
        if (typeof iframe.contentWindow?.postMessage === 'function') {
          iframe.contentWindow.postMessage({
            type: 'ag-urs-theme',
            isLight: bundle.isLight,
            vars: bundle.vars
          }, '*');
          return true;
        }
      } catch { }
      return false;
    };

    const applyLiveThemeToScrollIframe = () => {
      if (!hostEl || state.layout !== 'scroll') return false;
      const iframe = hostEl.querySelector?.('iframe.ag-urs-iframe');
      if (!iframe || !iframe.srcdoc) return false;
      const activeQuery = buildActiveQuery();
      const dataKey = makeDataCacheKey(activeQuery);
      if (lastRenderedDataKey !== dataKey) return false;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      const sent = postLiveThemeVarsToIframe(iframe);
      if (sent) {
        lastRenderedQueryKey = makePreviewCacheKey(activeQuery);
      }
      return sent;
    };

    const onThemePaletteChange = () => {
      if (!hostEl) return;
      try {
        const isLite = doc?.documentElement?.getAttribute?.('data-ag-lite-mode') === 'true';
        hostEl.setAttribute('data-ag-lite-mode', isLite ? 'true' : 'false');
      } catch { }
      if (state.theme === 'host') {
        if (!applyLiveThemeToScrollIframe()) {
          schedulePreviewRefresh();
        }
      }
    };

    const ensurePluginGateRegistered = () => {
      if (pluginGateRegistered) return;
      const gate = globalScope?.__AGContextMeterPluginGate || globalScope?.__AGPluginGate;
      if (gate && typeof gate.register === 'function') {
        try {
          gate.register('usage-report-studio', {
            dispose: () => close({ silent: true, destroy: true })
          });
          pluginGateRegistered = true;
        } catch { }
      }
    };

    const dismissHandoffBanner = () => {
      if (handoffBannerTimer) {
        clearTimeout(handoffBannerTimer);
        handoffBannerTimer = null;
      }
      if (typeof handoffPasteCleanup === 'function') {
        try { handoffPasteCleanup(); } catch { }
        handoffPasteCleanup = null;
      }
      if (handoffBannerEl) {
        try {
          if (typeof handoffBannerEl.hidePopover === 'function') {
            handoffBannerEl.hidePopover();
          }
        } catch { }
        try { handoffBannerEl.remove?.(); } catch { }
        handoffBannerEl = null;
      }
    };

    const showHandoffGuideBanner = ({
      mode = 'clipboard_fallback',
      prompt = '',
      nonceTag = '',
      revealToken = '',
      expectedPagesUrl = ''
    } = {}) => {
      if (!doc || !doc.body) return null;
      dismissHandoffBanner();
      ensureStudioStyles(doc);

      const extra = getStudioExtraCopy(state.lang);
      const shortcut = getPasteShortcutLabel(win);
      const isOkMode = mode === 'prefilled';
      const tone = isOkMode ? 'ok' : 'warn';

      const banner = markOwned(doc.createElement('div'));
      banner.id = HANDOFF_BANNER_ID;
      banner.setAttribute('dir', isRtlLang(state.lang) ? 'rtl' : 'ltr');
      banner.setAttribute('role', 'region');
      banner.setAttribute('aria-label', extra.handoffRegionLabel);
      banner.setAttribute('data-ag-handoff-mode', mode);
      banner.setAttribute('data-ag-handoff-tone', tone);
      if (typeof banner.showPopover === 'function') {
        try { banner.setAttribute('popover', 'manual'); } catch { }
      }
      ensureElementInteractive(banner);

      const head = doc.createElement('div');
      head.className = 'ag-urs-handoff-head';
      const titleEl = doc.createElement('div');
      titleEl.className = 'ag-urs-handoff-title';
      titleEl.setAttribute('role', isOkMode ? 'status' : 'alert');
      titleEl.setAttribute('aria-live', isOkMode ? 'polite' : 'assertive');
      const titleTemplate = mode === 'prefilled'
        ? extra.handoffTitlePrefilled
        : (mode === 'draft_preserved_clipboard'
          ? extra.handoffTitleDraft
          : (mode === 'copied_only' ? extra.handoffTitleCopiedOnly : extra.handoffTitleClipboard));
      titleEl.textContent = fmtTpl(titleTemplate, { shortcut });
      head.appendChild(titleEl);
      banner.appendChild(head);

      const bodyEl = doc.createElement('p');
      bodyEl.className = 'ag-urs-handoff-body';
      const bodyTemplate = mode === 'prefilled'
        ? extra.handoffBodyPrefilled
        : (mode === 'draft_preserved_clipboard'
          ? extra.handoffBodyDraft
          : (mode === 'copied_only' ? extra.handoffBodyCopiedOnly : extra.handoffBodyClipboard));
      bodyEl.textContent = fmtTpl(bodyTemplate, { shortcut });
      banner.appendChild(bodyEl);

      if (expectedPagesUrl) {
        const metaEl = doc.createElement('div');
        metaEl.className = 'ag-urs-handoff-meta';
        metaEl.textContent = fmtTpl(extra.handoffUrlHint, { url: expectedPagesUrl });
        banner.appendChild(metaEl);
      }

      const actions = doc.createElement('div');
      actions.className = 'ag-urs-handoff-actions';

      const scheduleAutoDismiss = (delayMs) => {
        if (handoffBannerTimer) {
          clearTimeout(handoffBannerTimer);
          handoffBannerTimer = null;
        }
        if (!(delayMs > 0)) return;
        handoffBannerTimer = setTimeout(() => {
          handoffBannerTimer = null;
          try {
            if (doc.activeElement && banner.contains?.(doc.activeElement)) {
              scheduleAutoDismiss(4000);
              return;
            }
          } catch { }
          dismissHandoffBanner();
        }, delayMs);
      };

      let retryBtn = null;
      if (!isOkMode && prompt) {
        retryBtn = doc.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'ag-urs-handoff-btn ag-urs-handoff-btn-primary';
        retryBtn.setAttribute('data-ag-urs-handoff-action', 'retry-prefill');
        retryBtn.textContent = extra.handoffRetryPrefillBtn;
        retryBtn.addEventListener('click', async () => {
          retryBtn.disabled = true;
          try {
            if (isOpen) {
              close({ silent: true });
              if (typeof onBeforeAiHandoff === 'function') {
                try { onBeforeAiHandoff(); } catch { }
              }
            }
            const retryRes = await prefillPromptIntoBlankChat({
              prompt,
              nonceTag,
              doc,
              win,
              waitTimeoutMs: opts.handoffWaitTimeoutMs || 1500,
              skipNewChatClick: mode === 'clipboard_fallback'
            });
            if (retryRes && retryRes.mode === 'prefilled') {
              banner.setAttribute('data-ag-handoff-mode', 'prefilled');
              banner.setAttribute('data-ag-handoff-tone', 'ok');
              titleEl.textContent = extra.handoffTitlePrefilled;
              bodyEl.textContent = extra.handoffRetrySuccess;
              retryBtn.hidden = true;
              scheduleAutoDismiss(12000);
              return;
            }
            bodyEl.textContent = fmtTpl(extra.handoffRetryFailed, { shortcut });
          } finally {
            retryBtn.disabled = false;
          }
        });
        actions.appendChild(retryBtn);
      }

      if (prompt) {
        const copyAgainBtn = doc.createElement('button');
        copyAgainBtn.type = 'button';
        copyAgainBtn.className = 'ag-urs-handoff-btn';
        copyAgainBtn.setAttribute('data-ag-urs-handoff-action', 'copy-prompt');
        copyAgainBtn.textContent = extra.handoffCopyAgainBtn;
        copyAgainBtn.addEventListener('click', async () => {
          await copyTextToClipboardSafe(prompt, win, doc);
          copyAgainBtn.textContent = extra.handoffCopiedFeedback;
          setTimeout(() => {
            if (copyAgainBtn.isConnected !== false) {
              copyAgainBtn.textContent = extra.handoffCopyAgainBtn;
            }
          }, 2200);
        });
        actions.appendChild(copyAgainBtn);
      }

      if (revealToken) {
        const openDirBtn = doc.createElement('button');
        openDirBtn.type = 'button';
        openDirBtn.className = 'ag-urs-handoff-btn';
        openDirBtn.setAttribute('data-ag-urs-handoff-action', 'open-html-dir');
        openDirBtn.textContent = extra.handoffOpenHtmlDirBtn;
        openDirBtn.addEventListener('click', () => {
          void transportInvoke('/usage-report-action', {
            action: 'reveal-export',
            revealToken
          }).catch(() => { });
        });
        actions.appendChild(openDirBtn);
      }

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ag-urs-handoff-btn';
      closeBtn.setAttribute('data-ag-urs-handoff-action', 'close');
      closeBtn.textContent = extra.handoffCloseBtn;
      closeBtn.addEventListener('click', () => dismissHandoffBanner());
      actions.appendChild(closeBtn);

      banner.appendChild(actions);
      doc.body.appendChild(banner);
      handoffBannerEl = banner;
      syncTitlebarInsetVars();

      if (typeof banner.showPopover === 'function') {
        try { banner.showPopover(); } catch { }
      }

      if (isOkMode) {
        scheduleAutoDismiss(16000);
        if (typeof banner.addEventListener === 'function') {
          banner.addEventListener('mouseenter', () => {
            if (handoffBannerTimer) {
              clearTimeout(handoffBannerTimer);
              handoffBannerTimer = null;
            }
          });
          banner.addEventListener('mouseleave', () => {
            if (handoffBannerEl === banner && banner.getAttribute('data-ag-handoff-mode') === 'prefilled') {
              scheduleAutoDismiss(8000);
            }
          });
        }
      } else if (typeof doc.addEventListener === 'function') {
        const onDocPaste = (ev) => {
          if (handoffBannerEl !== banner) return;
          try {
            const target = ev?.target;
            if (target && typeof target.closest === 'function' && target.closest(`#${HANDOFF_BANNER_ID}`)) return;
            const pastedText = String(ev?.clipboardData?.getData?.('text/plain') || '');
            const matchesTag = Boolean(nonceTag && pastedText.includes(nonceTag));
            if (!matchesTag && pastedText.trim()) return;
            setTimeout(() => {
              if (handoffBannerEl !== banner) return;
              const liveEd = findMainComposerEditor(doc, win);
              const edText = liveEd ? readEditorTextSafe(liveEd) : '';
              if (matchesTag || (nonceTag && edText.includes(nonceTag))) {
                banner.setAttribute('data-ag-handoff-mode', 'pasted');
                banner.setAttribute('data-ag-handoff-tone', 'ok');
                titleEl.textContent = extra.handoffTitlePasted;
                bodyEl.textContent = extra.handoffBodyPrefilled;
                if (retryBtn) retryBtn.hidden = true;
                scheduleAutoDismiss(4500);
              }
            }, 60);
          } catch { }
        };
        doc.addEventListener('paste', onDocPaste, true);
        handoffPasteCleanup = () => {
          try { doc.removeEventListener('paste', onDocPaste, true); } catch { }
        };
      }

      return banner;
    };

    const showFloatingNotice = (msg) => {
      if (!msg) return;
      if (typeof showFeedbackToast === 'function') {
        try {
          showFeedbackToast(msg, { document: doc, tone: 'ok', durationMs: 6000 });
          return;
        } catch { }
      }
      if (!doc || !doc.body) return;
      ensureStudioStyles(doc);
      try {
        if (floatingToastTimer) {
          clearTimeout(floatingToastTimer);
          floatingToastTimer = null;
        }
        let toastEl = typeof doc.getElementById === 'function' ? doc.getElementById(FLOATING_TOAST_ID) : null;
        if (!toastEl) {
          toastEl = markOwned(doc.createElement('div'));
          toastEl.id = FLOATING_TOAST_ID;
          toastEl.setAttribute('role', 'status');
          toastEl.setAttribute('aria-live', 'polite');
          doc.body.appendChild(toastEl);
        }
        ensureElementInteractive(toastEl);
        toastEl.textContent = msg;
        floatingToastTimer = setTimeout(() => {
          floatingToastTimer = null;
          try { toastEl?.remove?.(); } catch { }
        }, 6000);
      } catch { }
    };

    const announceStatus = (msg) => {
      statusText = String(msg || '');
      const liveEl = isOpen ? hostEl?.querySelector?.('[data-ag-urs-live="true"]') : null;
      if (liveEl) liveEl.textContent = statusText;
      if (statusText && typeof onToastExternal === 'function') {
        try { onToastExternal(statusText); } catch { }
      } else if (statusText && !liveEl) {
        showFloatingNotice(statusText);
      }
    };

    const setError = (msg) => {
      errorText = String(msg || '');
      const alertEl = hostEl?.querySelector?.('[data-ag-urs-alert="true"]');
      if (alertEl) {
        alertEl.hidden = !errorText;
        const span = alertEl.querySelector?.('[data-ag-urs-alert-text="true"]');
        if (span) span.textContent = errorText;
      }
    };

    const triggerBlobDownload = async (content, filename, mimeType) => {
      try {
        if (typeof win?.showSaveFilePicker === 'function') {
          try {
            const extMatch = /\.([a-z0-9]+)$/i.exec(String(filename || ''));
            const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : '.html';
            const cleanMime = String(mimeType || 'text/html').split(';')[0].trim();
            const handle = await win.showSaveFilePicker({
              suggestedName: filename,
              types: [{ description: 'Usage Report', accept: { [cleanMime]: [ext] } }]
            });
            const writable = await handle.createWritable();
            await writable.write(content);
            await writable.close();
            return { ok: true, canceled: false, method: 'file-picker' };
          } catch (pickerErr) {
            if (pickerErr && pickerErr.name === 'AbortError') {
              return { ok: true, canceled: true, method: 'file-picker' };
            }
          }
        }
        const BlobCtor = win?.Blob || globalScope?.Blob;
        const URLImpl = win?.URL || globalScope?.URL;
        if (!BlobCtor || !URLImpl || typeof URLImpl.createObjectURL !== 'function' || !doc) {
          return { ok: false, canceled: false };
        }
        const blob = new BlobCtor([content], { type: mimeType });
        const url = URLImpl.createObjectURL(blob);
        const a = doc.createElement('a');
        a.href = url;
        a.download = filename;
        doc.body?.appendChild(a);
        a.click?.();
        a.remove?.();
        const revokeEntry = {
          url,
          timer: null,
          revoke: () => {
            try { URLImpl.revokeObjectURL(url); } catch { }
          }
        };
        revokeEntry.timer = setTimeout(() => {
          pendingBlobRevokeTimers.delete(revokeEntry);
          revokeEntry.revoke();
        }, 60000);
        pendingBlobRevokeTimers.add(revokeEntry);
        return { ok: true, canceled: false, method: 'blob-url' };
      } catch {
        return { ok: false, canceled: false };
      }
    };

    const triggerHiddenIframePrint = (html) => {
      try {
        if (!doc || !doc.body) return false;
        if (typeof html !== 'string' || /<script\b/i.test(html) || !html.includes("script-src 'none'")) return false;
        const iframe = doc.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
        iframe.style.position = 'fixed';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        iframe.style.opacity = '0';
        iframe.style.pointerEvents = 'none';
        let cleaned = false;
        let fallbackTimer = null;
        const cleanupIframe = () => {
          if (cleaned) return;
          cleaned = true;
          if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
          }
          pendingPrintIframes.delete(cleanupIframe);
          try { iframe.remove?.(); } catch { }
        };
        pendingPrintIframes.add(cleanupIframe);
        iframe.srcdoc = html;
        iframe.onload = () => {
          try {
            const cw = iframe.contentWindow;
            if (cw && typeof cw.addEventListener === 'function') {
              cw.addEventListener('afterprint', cleanupIframe, { once: true });
            }
            cw?.focus?.();
            cw?.print?.();
          } catch { }
          fallbackTimer = setTimeout(cleanupIframe, 60000);
        };
        doc.body.appendChild(iframe);
        return true;
      } catch {
        return false;
      }
    };

    const applyBuiltPreviewToDom = (res, activeQuery, queryKey) => {
      if (!hostEl) return;
      const copy = getUsageReportCopy(state.lang);
      const factionCode = String(
        res.report?.mbti?.factionCode
        || res.report?.persona?.factionCode
        || res.factionCode
        || ''
      ).trim().toUpperCase();
      if (Object.hasOwn(STUDIO_MBTI_FACTION_PALETTES, factionCode)) {
        lastFactionCode = factionCode;
      }
      const personaBtn = hostEl.querySelector?.('[data-ag-urs-theme="persona"]');
      if (personaBtn) {
        const extra = getStudioExtraCopy(state.lang);
        const factionNames = {
          FT: extra.factionFT,
          FS: extra.factionFS,
          MT: extra.factionMT,
          MS: extra.factionMS
        };
        personaBtn.textContent = factionNames[factionCode]
          ? `${extra.themePersonaShort} · ${factionNames[factionCode]}`
          : extra.themePersona;
      }
      const nextDataKey = makeDataCacheKey(activeQuery);
      const iframe = hostEl.querySelector?.('iframe.ag-urs-iframe');
      let effectiveHtml = res.previewHtml;
      if (activeQuery.layout !== 'scroll' && typeof effectiveHtml === 'string' && /<html\b[^>]*\bdata-badge-style=/i.test(effectiveHtml)) {
        effectiveHtml = effectiveHtml.replace(
          /(<html\b[^>]*\bdata-badge-style=")[^"]*(")/i,
          `$1${state.badgeStyle}$2`
        );
      }
      if (iframe) {
        iframe.setAttribute('sandbox', resolvePreviewIframeSandbox(activeQuery.layout));
        iframe.setAttribute('title', copy.previewIframeTitle);
        const needsSrcdocWrite = activeQuery.layout === 'scroll'
          ? (lastRenderedDataKey !== nextDataKey || !iframe.srcdoc)
          : (lastRenderedQueryKey !== queryKey || !iframe.srcdoc || iframe.srcdoc !== effectiveHtml);
        if (needsSrcdocWrite) {
          iframe.onload = () => {
            if (!isOpen) {
              postIframeLifecycle('ag-urs-suspend');
              return;
            }
            if (hostEl && state.layout === 'scroll') {
              postLiveThemeVarsToIframe(iframe);
              postLiveBadgeStyleToIframe(iframe);
            }
          };
          iframe.srcdoc = effectiveHtml;
        } else if (activeQuery.layout === 'scroll') {
          postLiveThemeVarsToIframe(iframe);
          postLiveBadgeStyleToIframe(iframe);
        }
        syncIframeStageScale();
      }
      lastRenderedDataKey = nextDataKey;
      lastRenderedQueryKey = queryKey;
      lastRenderedAtMs = Date.now();
    };

    const refreshPreview = async (refreshOpts = {}) => {
      if (!hostEl) return;
      const myGen = ++reqGen;
      const extra = getStudioExtraCopy(state.lang);
      const activeQuery = buildActiveQuery();
      const queryKey = makePreviewCacheKey(activeQuery);
      const now = Date.now();
      setError('');

      const loadingEl = hostEl.querySelector?.('[data-ag-urs-loading="true"]');
      if (!refreshOpts.bypassCache) {
        const hit = previewCache.get(queryKey);
        if (hit && (now - hit.cachedAtMs) <= PREVIEW_CACHE_TTL_MS) {
          previewCache.delete(queryKey);
          previewCache.set(queryKey, hit);
          clearProgressTimers();
          if (loadingEl) loadingEl.hidden = true;
          applyBuiltPreviewToDom(hit.res, activeQuery, queryKey);
          return;
        }
      }

      clearProgressTimers();
      const isSilent = Boolean(refreshOpts.silentBackground);
      if (!isSilent && loadingEl) {
        loadingEl.hidden = false;
        setProgressStage(0, 18, extra.loadingTitleLedger);
        progressTimers.push(setTimeout(() => {
          if (myGen === reqGen && hostEl) setProgressStage(1, 56, extra.loadingTitleAgg);
        }, 160));
        progressTimers.push(setTimeout(() => {
          if (myGen === reqGen && hostEl) setProgressStage(2, 86, extra.loadingTitleRender);
        }, 420));
        for (const [creepMs, creepPct] of [[820, 89], [1280, 92], [1820, 95], [2480, 97]]) {
          progressTimers.push(setTimeout(() => {
            if (myGen === reqGen && hostEl) setProgressStage(2, creepPct, extra.loadingTitleRender);
          }, creepMs));
        }
      }
      try {
        const rawRes = await transportInvoke('/usage-report-action', {
          action: 'build',
          query: activeQuery
        });
        if (myGen !== reqGen || !hostEl) return;
        clearProgressTimers();
        if (!rawRes || !rawRes.ok || typeof rawRes.previewHtml !== 'string') {
          if (loadingEl) loadingEl.hidden = true;
          if (!isSilent) setError(rawRes?.error || 'Failed to build report preview');
          return;
        }
        const res = await ensureUpgradedScrollPreviewAsync(rawRes, activeQuery);
        if (myGen !== reqGen || !hostEl) return;
        setProgressStage(3, 100, extra.stageReady);
        if (loadingEl) loadingEl.hidden = true;
        previewCache.set(queryKey, { res, cachedAtMs: Date.now() });
        while (previewCache.size > PREVIEW_CACHE_MAX) {
          const oldestKey = previewCache.keys().next().value;
          if (!oldestKey) break;
          previewCache.delete(oldestKey);
        }
        applyBuiltPreviewToDom(res, activeQuery, queryKey);
        if (isOpen && activeQuery.period !== 'all') {
          const allPrewarmKey = `all|${activeQuery.accountScope}|${activeQuery.sourceFilter}`;
          if (allPrewarmKey !== lastPrewarmKey || (Date.now() - lastPrewarmAtMs) >= 60000) {
            lastPrewarmKey = allPrewarmKey;
            lastPrewarmAtMs = Date.now();
            setTimeout(() => {
              if (!isOpen || !hostEl) return;
              void transportInvoke('/usage-report-action', {
                action: 'prewarm',
                query: {
                  period: 'all',
                  accountScope: activeQuery.accountScope,
                  sourceFilter: activeQuery.sourceFilter
                }
              }).catch(() => { });
            }, 180);
          }
        }
      } catch (err) {
        if (myGen !== reqGen || !hostEl) return;
        clearProgressTimers();
        if (loadingEl) loadingEl.hidden = true;
        if (!isSilent) setError(err?.message || 'Failed to build report preview');
      }
    };

    const schedulePreviewRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void refreshPreview();
      }, 150);
    };

    const refreshGithubStatus = async () => {
      ghState = { loading: true, ghAvailable: false, ghAuthenticated: false, ghLogin: '' };
      renderGhSection();
      try {
        const res = await transportInvoke('/community-submit-status', { force: false });
        ghState = {
          loading: false,
          ghAvailable: Boolean(res?.ghAvailable),
          ghAuthenticated: Boolean(res?.ghAuthenticated),
          ghLogin: typeof res?.ghLogin === 'string' ? res.ghLogin.trim() : ''
        };
      } catch {
        ghState = { loading: false, ghAvailable: false, ghAuthenticated: false, ghLogin: '' };
      }
      renderGhSection();
    };

    const setBusyAction = (btn, nextBusy) => {
      busy = Boolean(nextBusy);
      if (btn) {
        btn.disabled = busy;
        btn.setAttribute('aria-busy', busy ? 'true' : 'false');
      }
    };

    const stopExportPolling = () => {
      if (exportPollTimer) {
        clearTimeout(exportPollTimer);
        exportPollTimer = null;
      }
    };

    const clearExportDockAutoHide = () => {
      if (exportDockAutoHideTimer) {
        clearTimeout(exportDockAutoHideTimer);
        exportDockAutoHideTimer = null;
      }
    };

    const formatExportStageLabel = (job, copy) => {
      if (!job) return '';
      if (job.status === 'done') {
        if (job.format === 'copy-png') {
          return job.copiedSummaryCard ? copy.toastCopiedSummaryCard : copy.toastCopiedPng;
        }
        return fmtTpl(copy.toastExportSaved, { file: job.savedFilename || job.suggestedFilename || '' });
      }
      if (job.status === 'canceled') return copy.toastExportCanceled;
      if (job.status === 'error') {
        return job.errorCode === 'ERR_TARGET_FILE_LOCKED' ? copy.toastExportLocked : (job.error || 'Export failed');
      }
      if (job.stage === 'dialog') return copy.exportStageDialog;
      if (job.stage === 'preparing') return copy.exportStagePreparing;
      if (job.stage === 'composing') return copy.exportStageComposing;
      if (job.stage === 'writing') return copy.exportStageWriting;
      if (job.stage === 'rendering') {
        if (job.pageTotal > 1 && job.pageIndex > 0) {
          return fmtTpl(copy.exportStageRenderingPage, { cur: job.pageIndex, total: job.pageTotal });
        }
        return copy.exportStageRendering;
      }
      return copy.exportStagePreparing;
    };

    const syncExportButtonsDisabled = () => {
      if (!hostEl) return;
      const isRunning = Boolean(exportJob && (exportJob.status === 'running' || exportJob.status === 'dialog_open'));
      const btns = hostEl.querySelectorAll?.('[data-ag-urs-export]') || [];
      for (let i = 0; i < btns.length; i += 1) {
        const b = btns[i];
        b.disabled = isRunning;
        b.setAttribute('aria-busy', isRunning && b.getAttribute('data-ag-urs-export') === exportJob?.format ? 'true' : 'false');
      }
    };

    const syncCopyPngButtonLabel = () => {
      if (!hostEl) return;
      const copy = getUsageReportCopy(state.lang);
      const copyBtn = hostEl.querySelector?.('[data-ag-urs-export="copy-png"]');
      if (copyBtn) {
        copyBtn.textContent = state.layout === 'scroll' ? copy.copySummaryCardBtn : copy.copyPngBtn;
      }
    };

    const ensureExportDock = () => {
      if (!doc || !doc.body) return null;
      if (exportDockEl && (!doc.body.contains || doc.body.contains(exportDockEl))) {
        ensureElementInteractive(exportDockEl);
        return exportDockEl;
      }
      ensureStudioStyles(doc);
      exportDockEl = markOwned(doc.createElement('div'));
      exportDockEl.id = EXPORT_DOCK_ID;
      exportDockEl.setAttribute('role', 'status');
      exportDockEl.setAttribute('aria-live', 'polite');
      exportDockEl.hidden = true;
      ensureElementInteractive(exportDockEl);
      doc.body.appendChild(exportDockEl);
      return exportDockEl;
    };

    const populateExportBannerContent = (container, job, copy, isFloatingDock = false) => {
      const extra = getStudioExtraCopy(state.lang);
      while (container.firstChild) container.removeChild(container.firstChild);
      const head = doc.createElement('div');
      head.className = 'ag-urs-export-banner-head';
      const msgEl = doc.createElement('span');
      msgEl.className = 'ag-urs-export-banner-msg';
      msgEl.setAttribute('data-ag-urs-exp-msg', 'true');
      msgEl.textContent = formatExportStageLabel(job, copy);
      const pctEl = doc.createElement('span');
      pctEl.className = 'ag-urs-export-banner-pct';
      pctEl.setAttribute('data-ag-urs-exp-pct', 'true');
      const clampedPct = Math.max(0, Math.min(100, Math.round(Number(job.percent || 0))));
      pctEl.textContent = job.status === 'error' ? '!' : `${clampedPct}%`;
      head.appendChild(msgEl);
      head.appendChild(pctEl);
      container.appendChild(head);

      const track = doc.createElement('div');
      track.className = 'ag-urs-export-banner-track';
      const fill = doc.createElement('div');
      fill.className = 'ag-urs-export-banner-fill';
      fill.setAttribute('data-ag-urs-exp-fill', 'true');
      fill.style.width = `${Math.max(6, clampedPct)}%`;
      track.appendChild(fill);
      container.appendChild(track);

      const actions = doc.createElement('div');
      actions.className = 'ag-urs-export-banner-actions';
      if (job.status === 'running' || job.status === 'dialog_open') {
        if (!isFloatingDock && isOpen) {
          const bgBtn = doc.createElement('button');
          bgBtn.type = 'button';
          bgBtn.className = 'ag-urs-export-mini-btn';
          bgBtn.setAttribute('data-ag-urs-export-background', 'true');
          bgBtn.textContent = extra.exportBackgroundBtn;
          bgBtn.addEventListener('click', () => { close(); });
          actions.appendChild(bgBtn);
        } else if (isFloatingDock && !isOpen) {
          const reopenBtn = doc.createElement('button');
          reopenBtn.type = 'button';
          reopenBtn.className = 'ag-urs-export-mini-btn';
          reopenBtn.setAttribute('data-ag-urs-export-reopen', 'true');
          reopenBtn.textContent = extra.exportReturnStudioBtn;
          reopenBtn.addEventListener('click', () => { open(); });
          actions.appendChild(reopenBtn);
        }
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ag-urs-export-mini-btn';
        cancelBtn.setAttribute('data-ag-urs-export-cancel', 'true');
        cancelBtn.textContent = copy.exportCancelBtn;
        cancelBtn.addEventListener('click', () => { void cancelActiveExport(); });
        actions.appendChild(cancelBtn);
      } else {
        if (job.status === 'done' && job.revealToken) {
          const revealBtn = doc.createElement('button');
          revealBtn.type = 'button';
          revealBtn.className = 'ag-urs-export-mini-btn';
          revealBtn.setAttribute('data-ag-urs-export-reveal', 'true');
          revealBtn.textContent = copy.exportRevealBtn;
          revealBtn.addEventListener('click', () => {
            void transportInvoke('/usage-report-action', {
              action: 'reveal-export',
              revealToken: job.revealToken
            });
          });
          actions.appendChild(revealBtn);
        }
        if (isFloatingDock && !isOpen) {
          const reopenBtn = doc.createElement('button');
          reopenBtn.type = 'button';
          reopenBtn.className = 'ag-urs-export-mini-btn';
          reopenBtn.setAttribute('data-ag-urs-export-reopen', 'true');
          reopenBtn.textContent = extra.exportReturnStudioBtn;
          reopenBtn.addEventListener('click', () => { open(); });
          actions.appendChild(reopenBtn);
        }
        const dismissBtn = doc.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'ag-urs-export-mini-btn';
        dismissBtn.setAttribute('data-ag-urs-export-dismiss', 'true');
        dismissBtn.textContent = copy.closeBtn;
        dismissBtn.addEventListener('click', () => {
          clearExportDockAutoHide();
          exportJob = null;
          renderExportProgressUi();
        });
        actions.appendChild(dismissBtn);
      }
      container.appendChild(actions);
    };

    const renderExportProgressUi = () => {
      syncExportButtonsDisabled();
      const copy = getUsageReportCopy(state.lang);
      const extra = getStudioExtraCopy(state.lang);
      const closeBtnEl = hostEl?.querySelector?.('[data-ag-urs-action="close"]') || null;
      if (closeBtnEl) {
        const runningBg = Boolean(exportJob && (exportJob.status === 'running' || exportJob.status === 'dialog_open'));
        closeBtnEl.title = runningBg ? extra.exportCloseBgTitle : copy.closeBtn;
      }
      const inlineBanner = hostEl?.querySelector?.('[data-ag-urs-export-banner="true"]') || null;
      const shouldShowFloatingDock = Boolean(exportJob && (!isOpen || controlsCollapsed || theaterMode));
      if (inlineBanner) {
        if (exportJob && isOpen && !controlsCollapsed && !theaterMode) {
          inlineBanner.hidden = false;
          populateExportBannerContent(inlineBanner, exportJob, copy, false);
        } else {
          inlineBanner.hidden = true;
        }
      }
      if (shouldShowFloatingDock) {
        const dock = ensureExportDock();
        if (dock) {
          dock.hidden = false;
          ensureElementInteractive(dock);
          dock.setAttribute('dir', isRtlLang(state.lang) ? 'rtl' : 'ltr');
          populateExportBannerContent(dock, exportJob, copy, true);
        }
      } else if (exportDockEl) {
        exportDockEl.hidden = true;
      }
    };

    const scheduleExportBannerAutoDismiss = (delayMs = 12000) => {
      clearExportDockAutoHide();
      const targetJobId = exportJob?.jobId;
      if (!targetJobId) return;
      exportDockAutoHideTimer = setTimeout(() => {
        exportDockAutoHideTimer = null;
        if (exportJob && exportJob.jobId === targetJobId && exportJob.status !== 'running' && exportJob.status !== 'dialog_open') {
          exportJob = null;
          renderExportProgressUi();
        }
      }, delayMs);
    };

    const cancelActiveExport = async () => {
      if (!exportJob) return;
      const targetId = exportJob.jobId;
      stopExportPolling();
      exportJob.status = 'canceled';
      exportJob.stage = 'canceled';
      exportJob.canceled = true;
      renderExportProgressUi();
      const copy = getUsageReportCopy(state.lang);
      announceStatus(copy.toastExportCanceled);
      scheduleExportBannerAutoDismiss(3000);
      try {
        await transportInvoke('/usage-report-action', {
          action: 'export-cancel',
          jobId: targetId
        });
      } catch { }
    };

    const finalizeExportSuccess = (job, copy) => {
      stopExportPolling();
      job.status = 'done';
      job.stage = 'done';
      job.percent = 100;
      renderExportProgressUi();
      if (job.format === 'copy-png') {
        announceStatus(job.copiedSummaryCard ? copy.toastCopiedSummaryCard : copy.toastCopiedPng);
      } else {
        announceStatus(fmtTpl(copy.toastExportSaved, { file: job.savedFilename || job.suggestedFilename || '' }));
      }
      scheduleExportBannerAutoDismiss(isOpen ? 15000 : 25000);
    };

    const pollExportStatus = async (jobId) => {
      if (!exportJob || exportJob.jobId !== jobId) return;
      if (exportJob.status !== 'running' && exportJob.status !== 'dialog_open') return;
      const copy = getUsageReportCopy(state.lang);
      try {
        const res = await transportInvoke('/usage-report-action', {
          action: 'export-status',
          jobId
        });
        if (!exportJob || exportJob.jobId !== jobId) return;
        if (!res || !res.ok) {
          exportPollTimer = setTimeout(() => { void pollExportStatus(jobId); }, 400);
          return;
        }
        if (res.stage) exportJob.stage = res.stage;
        if (Number.isFinite(res.percent)) exportJob.percent = res.percent;
        if (Number.isFinite(res.pageIndex)) exportJob.pageIndex = res.pageIndex;
        if (Number.isFinite(res.pageTotal)) exportJob.pageTotal = res.pageTotal;
        if (res.savedFilename) exportJob.savedFilename = res.savedFilename;
        if (res.suggestedFilename) exportJob.suggestedFilename = res.suggestedFilename;
        if (res.revealToken) exportJob.revealToken = res.revealToken;
        if (res.copiedSummaryCard) exportJob.copiedSummaryCard = true;

        if (res.status === 'done') {
          finalizeExportSuccess(exportJob, copy);
          return;
        }
        if (res.status === 'canceled' || res.canceled) {
          stopExportPolling();
          exportJob.status = 'canceled';
          exportJob.stage = 'canceled';
          renderExportProgressUi();
          announceStatus(copy.toastExportCanceled);
          scheduleExportBannerAutoDismiss(3000);
          return;
        }
        if (res.status === 'error') {
          stopExportPolling();
          exportJob.status = 'error';
          exportJob.stage = 'error';
          exportJob.errorCode = res.errorCode || '';
          exportJob.error = res.error || 'Export failed';
          renderExportProgressUi();
          if (res.errorCode === 'ERR_CLIPBOARD_UNAVAILABLE') {
            announceStatus(copy.toastClipboardFallback);
          } else if (res.errorCode === 'ERR_TARGET_FILE_LOCKED') {
            setError(copy.toastExportLocked);
          } else {
            setError(exportJob.error);
          }
          scheduleExportBannerAutoDismiss(10000);
          return;
        }
        renderExportProgressUi();
        exportPollTimer = setTimeout(() => { void pollExportStatus(jobId); }, 250);
      } catch {
        if (exportJob && exportJob.jobId === jobId && exportJob.status === 'running') {
          exportPollTimer = setTimeout(() => { void pollExportStatus(jobId); }, 450);
        }
      }
    };

    const runLegacyOrLiveHostExport = async (format, frozenQuery, job, copy) => {
      if (format === 'html') {
        const cacheKey = makePreviewCacheKey(frozenQuery);
        const cached = previewCache.get(cacheKey);
        if (cached && cached.res && typeof cached.res.previewHtml === 'string' && cached.res.previewHtml) {
          const periodTag = frozenQuery.period || '30d';
          const layoutTag = frozenQuery.layout || 'scroll';
          const suggested = `antigravity-usage-report-${periodTag}-${layoutTag}.html`;
          job.stage = 'writing';
          job.percent = 85;
          renderExportProgressUi();
          const dlRes = await triggerBlobDownload(cached.res.previewHtml, suggested, 'text/html;charset=utf-8');
          if (dlRes.canceled) {
            job.status = 'canceled';
            job.stage = 'canceled';
            renderExportProgressUi();
            announceStatus(copy.toastExportCanceled);
            scheduleExportBannerAutoDismiss(3000);
            return;
          }
          if (dlRes.ok) {
            job.savedFilename = suggested;
            finalizeExportSuccess(job, copy);
            return;
          }
        }
      }

      job.stage = 'rendering';
      job.percent = 45;
      renderExportProgressUi();
      const actionPayload = format === 'copy-png'
        ? { action: 'copy-png', query: frozenQuery }
        : { action: 'export', format, query: frozenQuery };
      const res = await transportInvoke('/usage-report-action', actionPayload);
      if (!exportJob || exportJob.jobId !== job.jobId || exportJob.canceled) return;
      if (!res || !res.ok) {
        job.status = 'error';
        job.stage = 'error';
        job.errorCode = res?.code || '';
        job.error = res?.error || 'Export failed';
        renderExportProgressUi();
        if (res?.code === 'ERR_RENDER_BUSY' || res?.code === 'ERR_EXPORT_IN_PROGRESS') {
          announceStatus(copy.toastRenderBusy);
        } else if (res?.code === 'ERR_CLIPBOARD_UNAVAILABLE') {
          announceStatus(copy.toastClipboardFallback);
        } else if (res?.code === 'ERR_TARGET_FILE_LOCKED') {
          setError(copy.toastExportLocked);
        } else {
          setError(job.error);
        }
        scheduleExportBannerAutoDismiss(8000);
        return;
      }
      if (format === 'copy-png') {
        job.copiedSummaryCard = Boolean(res.copiedSummaryCard);
        finalizeExportSuccess(job, copy);
      } else if (res.canceled) {
        job.status = 'canceled';
        job.stage = 'canceled';
        renderExportProgressUi();
        announceStatus(copy.toastExportCanceled);
        scheduleExportBannerAutoDismiss(3000);
      } else if (res.savedFilename) {
        job.savedFilename = res.savedFilename;
        job.revealToken = res.revealToken || '';
        finalizeExportSuccess(job, copy);
      } else if (typeof res.content === 'string') {
        const mime = format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
        const fname = res.suggestedFilename || `usage-report.${format}`;
        const dlRes = await triggerBlobDownload(res.content, fname, mime);
        if (dlRes.canceled) {
          job.status = 'canceled';
          job.stage = 'canceled';
          renderExportProgressUi();
          announceStatus(copy.toastExportCanceled);
          scheduleExportBannerAutoDismiss(3000);
        } else {
          job.savedFilename = fname;
          finalizeExportSuccess(job, copy);
        }
      } else if (typeof res.printHtml === 'string') {
        triggerHiddenIframePrint(res.printHtml);
        job.status = 'done';
        job.stage = 'done';
        job.percent = 100;
        job.savedFilename = res.suggestedFilename || 'usage-report.pdf';
        renderExportProgressUi();
        announceStatus(copy.toastPrintOpened);
        scheduleExportBannerAutoDismiss(6000);
      }
    };

    const handleExport = async (format) => {
      if (exportJob && (exportJob.status === 'running' || exportJob.status === 'dialog_open')) {
        announceStatus(getUsageReportCopy(state.lang).toastRenderBusy);
        return;
      }
      const copy = getUsageReportCopy(state.lang);
      const frozenQuery = buildActiveQuery();
      const jobId = `exp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const isLiveHost = typeof globalScope?.hasHostTransport === 'function' && globalScope.hasHostTransport();
      clearExportDockAutoHide();
      stopExportPolling();
      setError('');

      exportJob = {
        jobId,
        format,
        status: (!isLiveHost && format !== 'copy-png') ? 'dialog_open' : 'running',
        stage: (!isLiveHost && format !== 'copy-png') ? 'dialog' : 'preparing',
        percent: (!isLiveHost && format !== 'copy-png') ? 10 : 14,
        pageIndex: 0,
        pageTotal: 0,
        savedFilename: '',
        suggestedFilename: '',
        copiedSummaryCard: format === 'copy-png' && frozenQuery.layout === 'scroll',
        revealToken: '',
        errorCode: '',
        error: '',
        canceled: false
      };
      renderExportProgressUi();

      try {
        if (isLiveHost) {
          await runLegacyOrLiveHostExport(format, frozenQuery, exportJob, copy);
          return;
        }
        const startRes = await transportInvoke('/usage-report-action', {
          action: 'export-start',
          jobId,
          format,
          query: frozenQuery
        });
        if (!exportJob || exportJob.jobId !== jobId || exportJob.canceled) return;
        if (startRes && startRes.ok === false && (startRes.code === 'INVALID_ACTION' || startRes.code === 'UNSUPPORTED_IN_LIVE_HOST')) {
          await runLegacyOrLiveHostExport(format, frozenQuery, exportJob, copy);
          return;
        }
        if (!startRes || !startRes.ok) {
          exportJob.status = 'error';
          exportJob.stage = 'error';
          exportJob.errorCode = startRes?.code || '';
          exportJob.error = startRes?.error || 'Export failed';
          renderExportProgressUi();
          if (startRes?.code === 'ERR_EXPORT_IN_PROGRESS' || startRes?.code === 'ERR_RENDER_BUSY') {
            announceStatus(copy.toastRenderBusy);
          } else {
            setError(exportJob.error);
          }
          scheduleExportBannerAutoDismiss(8000);
          return;
        }
        if (startRes.canceled) {
          exportJob.status = 'canceled';
          exportJob.stage = 'canceled';
          renderExportProgressUi();
          announceStatus(copy.toastExportCanceled);
          scheduleExportBannerAutoDismiss(3000);
          return;
        }
        if (startRes.started) {
          exportJob.status = 'running';
          exportJob.stage = startRes.stage || 'preparing';
          exportJob.percent = Number.isFinite(startRes.percent) ? startRes.percent : 12;
          exportJob.savedFilename = startRes.savedFilename || '';
          exportJob.suggestedFilename = startRes.suggestedFilename || '';
          renderExportProgressUi();
          exportPollTimer = setTimeout(() => { void pollExportStatus(jobId); }, 200);
          return;
        }
        if (startRes.savedFilename || startRes.copied) {
          exportJob.savedFilename = startRes.savedFilename || '';
          exportJob.revealToken = startRes.revealToken || '';
          exportJob.copiedSummaryCard = Boolean(startRes.copiedSummaryCard);
          finalizeExportSuccess(exportJob, copy);
        }
      } catch (err) {
        if (!exportJob || exportJob.jobId !== jobId) return;
        exportJob.status = 'error';
        exportJob.stage = 'error';
        exportJob.error = err?.message || 'Export failed';
        renderExportProgressUi();
        setError(exportJob.error);
        scheduleExportBannerAutoDismiss(8000);
      }
    };

    const closePublicConfirm = () => {
      if (!confirmHostEl) return;
      const idx = modalStack.findIndex((m) => m.id === 'public-confirm');
      if (idx >= 0) modalStack.splice(idx, 1);
      confirmHostEl.remove?.();
      confirmHostEl = null;
      try { confirmTriggerEl?.focus?.(); } catch { }
      confirmTriggerEl = null;
    };

    const openPublicConfirmModal = (triggerEl, { clipboardOnly = false } = {}) => {
      if (!doc || !doc.body || confirmHostEl) return;
      confirmTriggerEl = triggerEl || doc.activeElement;
      const copy = getUsageReportCopy(state.lang);
      const extra = getStudioExtraCopy(state.lang);

      const publicPrivacy = {
        hideLocalPaths: true,
        hideSessionTitles: true,
        hideEmail: true,
        hideProjectNames: true,
        hideCosts: true,
        hideExactTimestamps: true
      };

      confirmHostEl = markOwned(doc.createElement('div'));
      confirmHostEl.id = CONFIRM_HOST_ID;
      confirmHostEl.setAttribute('dir', isRtlLang(state.lang) ? 'rtl' : 'ltr');
      ensureElementInteractive(confirmHostEl);
      bindModalWheelContainment(confirmHostEl);
      syncTitlebarInsetVars();

      const dlg = doc.createElement('div');
      dlg.className = 'ag-urs-confirm-dialog';
      dlg.setAttribute('role', 'dialog');
      dlg.setAttribute('aria-modal', 'true');
      dlg.setAttribute('aria-labelledby', 'ag-urs-confirm-title');

      const h1 = doc.createElement('h1');
      h1.id = 'ag-urs-confirm-title';
      h1.className = 'ag-urs-title';
      h1.textContent = copy.confirmTitle;
      dlg.appendChild(h1);

      const intro = doc.createElement('p');
      intro.style.margin = '0';
      intro.style.fontSize = '13px';
      intro.textContent = copy.confirmIntro;
      dlg.appendChild(intro);

      const lockRow = doc.createElement('div');
      lockRow.className = 'ag-urs-lock-badge';
      lockRow.textContent = extra.confirmLockedFloorSummary || copy.pathsLockedBadge;
      dlg.appendChild(lockRow);

      const warnBox = doc.createElement('div');
      warnBox.className = 'ag-urs-alert';
      const syncWarn = () => {
        const exposed = [];
        if (!publicPrivacy.hideEmail) exposed.push(copy.exposed_email);
        if (!publicPrivacy.hideExactTimestamps) exposed.push(copy.exposed_exactTimestamps);
        warnBox.textContent = exposed.length > 0
          ? fmtTpl(copy.confirmExposedWarn, { items: exposed.join(', ') })
          : copy.confirmAllSafe;
      };

      const checkDefs = [
        ['hideEmail', copy.hideEmail],
        ['hideExactTimestamps', copy.hideTimestamps]
      ];
      for (const [k, labelText] of checkDefs) {
        const row = doc.createElement('label');
        row.className = 'ag-urs-check-row';
        const inputId = `ag-urs-pub-${k}`;
        row.setAttribute('for', inputId);
        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.id = inputId;
        cb.checked = publicPrivacy[k];
        cb.setAttribute('data-ag-urs-pub-toggle', k);
        cb.addEventListener('change', () => {
          publicPrivacy[k] = Boolean(cb.checked);
          syncWarn();
        });
        const sp = doc.createElement('span');
        sp.textContent = labelText;
        row.appendChild(cb);
        row.appendChild(sp);
        dlg.appendChild(row);
      }

      syncWarn();
      dlg.appendChild(warnBox);

      const footer = doc.createElement('div');
      footer.className = 'ag-urs-confirm-footer';
      const cancelBtn = doc.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ag-urs-btn';
      cancelBtn.setAttribute('data-ag-urs-confirm-action', 'cancel');
      cancelBtn.textContent = copy.confirmCancelBtn;
      cancelBtn.addEventListener('click', () => {
        if (!busy) closePublicConfirm();
      });

      const proceedBtn = doc.createElement('button');
      proceedBtn.type = 'button';
      proceedBtn.className = 'ag-urs-btn ag-urs-btn-primary';
      proceedBtn.setAttribute('data-ag-urs-confirm-action', 'proceed');
      proceedBtn.textContent = clipboardOnly ? copy.copyPromptBtn : copy.confirmProceedBtn;
      proceedBtn.addEventListener('click', async () => {
        if (busy) return;
        setBusyAction(proceedBtn, true);
        try {
          const res = await transportInvoke('/usage-report-action', {
            action: 'stage-ai-handoff',
            publicConfirmed: true,
            ghLogin: ghState.ghLogin || undefined,
            query: buildActiveQuery(publicPrivacy)
          });
          if (!res || !res.ok || typeof res.handoffPrompt !== 'string') {
            warnBox.textContent = res?.error || 'Failed to stage AI handoff prompt';
            setBusyAction(proceedBtn, false);
            return;
          }
          setBusyAction(proceedBtn, false);
          if (clipboardOnly) {
            await copyTextToClipboardSafe(res.handoffPrompt, win, doc);
            closePublicConfirm();
            announceStatus(copy.toastPromptCopied);
            showHandoffGuideBanner({
              mode: 'copied_only',
              prompt: res.handoffPrompt,
              nonceTag: res.nonceTag || '',
              revealToken: res.revealToken || '',
              expectedPagesUrl: res.expectedPagesUrl || ''
            });
            return;
          }
          closePublicConfirm();
          close({ silent: true });
          if (typeof onBeforeAiHandoff === 'function') {
            try { onBeforeAiHandoff(); } catch { }
          }
          const prefillRes = await prefillPromptIntoBlankChat({
            prompt: res.handoffPrompt,
            nonceTag: res.nonceTag || '',
            doc,
            win,
            waitTimeoutMs: opts.handoffWaitTimeoutMs || 3500
          });
          if (prefillRes.mode === 'prefilled') {
            announceStatus(copy.toastPromptPrefilled);
          } else if (prefillRes.mode === 'draft_preserved_clipboard') {
            announceStatus(copy.toastDraftPreserved);
          } else {
            announceStatus(copy.toastPromptCopied);
          }
          showHandoffGuideBanner({
            mode: prefillRes.mode || 'clipboard_fallback',
            prompt: res.handoffPrompt,
            nonceTag: res.nonceTag || '',
            revealToken: res.revealToken || '',
            expectedPagesUrl: res.expectedPagesUrl || ''
          });
        } catch (err) {
          warnBox.textContent = err?.message || 'Handoff failed';
          setBusyAction(proceedBtn, false);
        }
      });

      footer.appendChild(cancelBtn);
      footer.appendChild(proceedBtn);
      dlg.appendChild(footer);
      confirmHostEl.appendChild(dlg);
      doc.body.appendChild(confirmHostEl);

      modalStack.push({ id: 'public-confirm', root: dlg, close: closePublicConfirm });
      cancelBtn.focus?.();
    };

    const renderGhSection = () => {
      if (!hostEl || !doc) return;
      const box = hostEl.querySelector?.('[data-ag-urs-gh-box="true"]');
      if (!box) return;
      const copy = getUsageReportCopy(state.lang);
      while (box.firstChild) box.removeChild(box.firstChild);

      if (ghState.ghAvailable && ghState.ghAuthenticated) {
        const deployBtn = doc.createElement('button');
        deployBtn.type = 'button';
        deployBtn.className = 'ag-urs-btn ag-urs-btn-primary';
        deployBtn.setAttribute('data-ag-urs-action', 'gh-deploy');
        deployBtn.textContent = fmtTpl(copy.ghDeployBtn, { login: ghState.ghLogin || 'github' });
        deployBtn.addEventListener('click', () => openPublicConfirmModal(deployBtn, { clipboardOnly: false }));
        box.appendChild(deployBtn);
        return;
      }

      if (ghState.ghAvailable && !ghState.ghAuthenticated) {
        const hint = doc.createElement('div');
        hint.className = 'ag-urs-status-live';
        hint.textContent = copy.ghLoginNeeded;
        box.appendChild(hint);

        const loginBtn = doc.createElement('button');
        loginBtn.type = 'button';
        loginBtn.className = 'ag-urs-btn ag-urs-btn-primary';
        loginBtn.setAttribute('data-ag-urs-action', 'gh-login');
        loginBtn.textContent = copy.ghLoginBtn;
        loginBtn.addEventListener('click', async () => {
          if (busy) return;
          setBusyAction(loginBtn, true);
          try {
            await transportInvoke('/community-auth-start', {
              preferEngine: 'gh-web',
              force: true,
              autoOpenBrowser: true
            });
            announceStatus(copy.toastAuthStarted);
          } catch (err) {
            setError(err?.message || 'GitHub CLI auth start failed');
          } finally {
            setBusyAction(loginBtn, false);
            if (ghRefreshTimer) clearTimeout(ghRefreshTimer);
            ghRefreshTimer = setTimeout(() => {
              ghRefreshTimer = null;
              if (hostEl) void refreshGithubStatus();
            }, 2500);
          }
        });
        box.appendChild(loginBtn);
        return;
      }

      const hint = doc.createElement('div');
      hint.className = 'ag-urs-status-live';
      hint.textContent = copy.ghMissingHint;
      box.appendChild(hint);

      const copyPromptBtn = doc.createElement('button');
      copyPromptBtn.type = 'button';
      copyPromptBtn.className = 'ag-urs-btn';
      copyPromptBtn.setAttribute('data-ag-urs-action', 'copy-ai-prompt');
      copyPromptBtn.textContent = copy.copyPromptBtn;
      copyPromptBtn.addEventListener('click', () => openPublicConfirmModal(copyPromptBtn, { clipboardOnly: true }));
      box.appendChild(copyPromptBtn);
    };

    const close = (closeOpts = {}) => {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (ghRefreshTimer) {
        clearTimeout(ghRefreshTimer);
        ghRefreshTimer = null;
      }
      clearProgressTimers();
      if (stageScaleRaf != null && typeof win?.cancelAnimationFrame === 'function') {
        try { win.cancelAnimationFrame(stageScaleRaf); } catch { }
        stageScaleRaf = null;
      }
      if (typeof closeStudioColorPickerFn === 'function') {
        closeStudioColorPickerFn();
      }
      if (theaterMode && typeof setTheaterModeFn === 'function') {
        setTheaterModeFn(false);
      }
      if (fsHintTimer) {
        clearTimeout(fsHintTimer);
        fsHintTimer = null;
      }
      if (confirmHostEl) {
        closePublicConfirm();
      }
      const idx = modalStack.findIndex((m) => m.id === 'studio');
      if (idx >= 0) modalStack.splice(idx, 1);
      if (doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', onKeyDown, true); } catch { }
        try { doc.removeEventListener('fullscreenchange', onFullscreenChange); } catch { }
        try { doc.removeEventListener('webkitfullscreenchange', onFullscreenChange); } catch { }
      }
      if (win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag-host-theme-palette-change', onThemePaletteChange); } catch { }
        try { win.removeEventListener('resize', onWindowResize); } catch { }
        try { win.removeEventListener('message', onIframeMessage); } catch { }
      }
      isOpen = false;
      unlockUnderlyingPageScroll();
      postIframeLifecycle('ag-urs-suspend');
      if (closeOpts.destroy) {
        stopExportPolling();
        clearExportDockAutoHide();
        if (exportJob && (exportJob.status === 'running' || exportJob.status === 'dialog_open')) {
          void transportInvoke('/usage-report-action', { action: 'export-cancel', jobId: exportJob.jobId }).catch(() => { });
        }
        exportJob = null;
        if (exportDockEl) {
          try { exportDockEl.remove?.(); } catch { }
          exportDockEl = null;
        }
        dismissHandoffBanner();
        for (const entry of Array.from(pendingBlobRevokeTimers)) {
          try { clearTimeout(entry.timer); } catch { }
          try { entry.revoke(); } catch { }
          pendingBlobRevokeTimers.delete(entry);
        }
        for (const cleanupFn of Array.from(pendingPrintIframes)) {
          try { cleanupFn(); } catch { }
        }
        if (stageResizeObserver) {
          try { stageResizeObserver.disconnect(); } catch { }
          stageResizeObserver = null;
        }
        if (hostEl) {
          hostEl.remove?.();
          hostEl = null;
        }
        mountedLang = '';
        lastRenderedQueryKey = '';
        lastRenderedDataKey = '';
        lastRenderedAtMs = 0;
        previewCache.clear();
      } else if (hostEl) {
        hostEl.hidden = true;
        if (hostEl.style) hostEl.style.display = 'none';
        while (previewCache.size > 1) {
          const oldestKey = previewCache.keys().next().value;
          if (!oldestKey || oldestKey === lastRenderedQueryKey) break;
          previewCache.delete(oldestKey);
        }
        renderExportProgressUi();
      }
      if (!closeOpts.silent) {
        try { previouslyFocusedEl?.focus?.(); } catch { }
      }
      previouslyFocusedEl = null;
    };

    const syncControlButtonStates = () => {
      if (!hostEl) return;
      for (const btn of hostEl.querySelectorAll?.('[data-ag-urs-period]') || []) {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-ag-urs-period') === state.period ? 'true' : 'false');
      }
      for (const btn of hostEl.querySelectorAll?.('[data-ag-urs-theme]') || []) {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-ag-urs-theme') === state.theme ? 'true' : 'false');
      }
      for (const btn of hostEl.querySelectorAll?.('[data-ag-urs-layout]') || []) {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-ag-urs-layout') === state.layout ? 'true' : 'false');
      }
      for (const btn of hostEl.querySelectorAll?.('[data-ag-urs-badge-style]') || []) {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-ag-urs-badge-style') === state.badgeStyle ? 'true' : 'false');
      }
    };

    const open = (openOpts = {}) => {
      if (!doc || !doc.body) return { ok: false };

      previouslyFocusedEl = openOpts.triggerEl || doc.activeElement || null;
      if (openOpts.accountScope) state.accountScope = String(openOpts.accountScope);
      if (openOpts.sourceFilter) state.sourceFilter = String(openOpts.sourceFilter);
      if (openOpts.lang) state.lang = String(openOpts.lang);
      if (openOpts.period) {
        const nextPeriod = String(openOpts.period).trim();
        if (VALID_STUDIO_PERIODS.has(nextPeriod)) state.period = nextPeriod;
      }
      if (openOpts.theme) {
        const nextTheme = String(openOpts.theme).trim();
        if (VALID_STUDIO_THEMES.has(nextTheme)) state.theme = nextTheme;
      }
      if (openOpts.layout) {
        const nextLayout = String(openOpts.layout).trim();
        if (VALID_STUDIO_LAYOUTS.has(nextLayout)) state.layout = nextLayout;
      }
      if (openOpts.badgeStyle) {
        const nextBadgeStyle = String(openOpts.badgeStyle).trim().toLowerCase();
        if (VALID_STUDIO_BADGE_STYLES.has(nextBadgeStyle)) {
          state.badgeStyle = nextBadgeStyle;
          saveStoredBadgeStyle(win, nextBadgeStyle);
        }
      }
      onBeforeAiHandoff = typeof openOpts.onBeforeAiHandoff === 'function' ? openOpts.onBeforeAiHandoff : null;
      onToastExternal = typeof openOpts.onToast === 'function' ? openOpts.onToast : null;
      ensurePluginGateRegistered();

      const hostStillMounted = Boolean(
        hostEl
        && (!doc.body.contains || doc.body.contains(hostEl))
        && mountedLang === state.lang
      );
      if (hostStillMounted) {
        hostEl.hidden = false;
        if (hostEl.style) hostEl.style.display = '';
        ensureElementInteractive(hostEl);
        isOpen = true;
        lockUnderlyingPageScroll();
        syncTitlebarInsetVars();
        onThemePaletteChange();
        syncControlButtonStates();
        syncCopyPngButtonLabel();
        renderExportProgressUi();
        const modal = hostEl.querySelector?.('.ag-urs-modal') || hostEl;
        if (modalStack.findIndex((m) => m.id === 'studio') < 0) {
          modalStack.push({ id: 'studio', root: modal, close });
        }
        if (doc && typeof doc.addEventListener === 'function') {
          doc.addEventListener('keydown', onKeyDown, true);
          doc.addEventListener('fullscreenchange', onFullscreenChange);
          doc.addEventListener('webkitfullscreenchange', onFullscreenChange);
        }
        if (win && typeof win.addEventListener === 'function') {
          win.addEventListener('ag-host-theme-palette-change', onThemePaletteChange);
          win.addEventListener('resize', onWindowResize);
          win.addEventListener('message', onIframeMessage);
        }
        hostEl.querySelector?.('[data-ag-urs-action="close"]')?.focus?.();
        scheduleStageScaleSync();
        postIframeLifecycle('ag-urs-resume');
        const activeQuery = buildActiveQuery();
        const desiredKey = makePreviewCacheKey(activeQuery);
        const ageMs = Date.now() - lastRenderedAtMs;
        if (desiredKey !== lastRenderedQueryKey) {
          void refreshPreview();
        } else {
          if (state.layout === 'scroll') {
            applyLiveThemeToScrollIframe();
          }
          if (ageMs > PREVIEW_CACHE_TTL_MS) {
            void refreshPreview({ bypassCache: true, silentBackground: true });
          }
        }
        return { ok: true, warmReopen: true };
      }

      if (hostEl) close({ silent: true, destroy: true });

      ensureStudioStyles(doc);
      const copy = getUsageReportCopy(state.lang);
      const extraCopy = getStudioExtraCopy(state.lang);
      mountedLang = state.lang;
      isOpen = true;
      controlsCollapsed = false;
      theaterMode = false;

      hostEl = markOwned(doc.createElement('div'));
      hostEl.id = STUDIO_HOST_ID;
      hostEl.setAttribute('dir', isRtlLang(state.lang) ? 'rtl' : 'ltr');
      ensureElementInteractive(hostEl);
      bindModalWheelContainment(hostEl);
      hostEl.addEventListener?.('click', (ev) => {
        if (ev && ev.target === hostEl) close();
      });
      lockUnderlyingPageScroll();
      syncTitlebarInsetVars();
      onThemePaletteChange();

      const modal = doc.createElement('div');
      modal.className = 'ag-urs-modal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'ag-urs-studio-title');

      const header = doc.createElement('div');
      header.className = 'ag-urs-header';
      const titleEl = doc.createElement('h1');
      titleEl.id = 'ag-urs-studio-title';
      titleEl.className = 'ag-urs-title';
      titleEl.textContent = copy.studioTitle;

      const headerActions = doc.createElement('div');
      headerActions.className = 'ag-urs-header-actions';

      const body = doc.createElement('div');
      body.className = 'ag-urs-body';

      const toggleControlsBtn = doc.createElement('button');
      toggleControlsBtn.type = 'button';
      toggleControlsBtn.className = 'ag-urs-btn ag-urs-header-btn';
      toggleControlsBtn.setAttribute('data-ag-urs-action', 'toggle-controls');
      const syncToggleControlsBtn = () => {
        const lbl = controlsCollapsed ? extraCopy.expandControlsBtn : extraCopy.collapseControlsBtn;
        toggleControlsBtn.setAttribute('aria-pressed', controlsCollapsed ? 'true' : 'false');
        toggleControlsBtn.setAttribute('aria-label', lbl);
        toggleControlsBtn.setAttribute('title', lbl);
        while (toggleControlsBtn.firstChild) toggleControlsBtn.removeChild(toggleControlsBtn.firstChild);
        const icon = createHeaderIconSvg(
          doc,
          controlsCollapsed
            ? ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M10 3v10', 'M7.5 6.2 5.7 8l1.8 1.8']
            : ['M2.5 3h11a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z', 'M10 3v10', 'M5.7 6.2 7.5 8 5.7 9.8']
        );
        if (icon) toggleControlsBtn.appendChild(icon);
        const sp = doc.createElement('span');
        sp.textContent = lbl;
        toggleControlsBtn.appendChild(sp);
      };
      syncToggleControlsBtn();
      toggleControlsBtn.addEventListener('click', () => {
        controlsCollapsed = !controlsCollapsed;
        toggleClassSafe(body, 'is-controls-collapsed', controlsCollapsed);
        syncToggleControlsBtn();
        renderExportProgressUi();
        scheduleStageScaleSync();
      });

      const fsHintEl = doc.createElement('div');
      fsHintEl.className = 'ag-urs-fs-hint';
      fsHintEl.setAttribute('data-ag-urs-fs-hint', 'true');
      fsHintEl.setAttribute('role', 'status');
      fsHintEl.setAttribute('aria-live', 'polite');
      fsHintEl.textContent = extraCopy.fullscreenEscHint;
      const showFullscreenEscHint = () => {
        if (fsHintTimer) {
          clearTimeout(fsHintTimer);
          fsHintTimer = null;
        }
        fsHintEl.textContent = getStudioExtraCopy(state.lang).fullscreenEscHint;
        toggleClassSafe(fsHintEl, 'is-visible', true);
        fsHintTimer = setTimeout(() => {
          fsHintTimer = null;
          toggleClassSafe(fsHintEl, 'is-visible', false);
        }, 2500);
      };
      const hideFullscreenEscHint = () => {
        if (fsHintTimer) {
          clearTimeout(fsHintTimer);
          fsHintTimer = null;
        }
        toggleClassSafe(fsHintEl, 'is-visible', false);
      };

      const toggleTheaterBtn = doc.createElement('button');
      toggleTheaterBtn.type = 'button';
      toggleTheaterBtn.className = 'ag-urs-btn ag-urs-header-btn';
      toggleTheaterBtn.setAttribute('data-ag-urs-action', 'toggle-theater');
      const syncToggleTheaterBtn = () => {
        const lbl = theaterMode ? extraCopy.exitTheaterBtn : extraCopy.enterTheaterBtn;
        toggleTheaterBtn.setAttribute('aria-pressed', theaterMode ? 'true' : 'false');
        toggleTheaterBtn.setAttribute('aria-label', lbl);
        toggleTheaterBtn.setAttribute('title', lbl);
        while (toggleTheaterBtn.firstChild) toggleTheaterBtn.removeChild(toggleTheaterBtn.firstChild);
        const icon = createHeaderIconSvg(
          doc,
          theaterMode
            ? ['M6 2.5v3.5H2.5', 'M10 2.5v3.5h3.5', 'M6 13.5V10H2.5', 'M10 13.5V10h3.5']
            : ['M2.5 6V2.5H6', 'M13.5 6V2.5H10', 'M2.5 10v3.5H6', 'M13.5 10v3.5H10']
        );
        if (icon) toggleTheaterBtn.appendChild(icon);
        const sp = doc.createElement('span');
        sp.textContent = lbl;
        toggleTheaterBtn.appendChild(sp);
      };
      setTheaterModeFn = (nextVal, fsOpts = {}) => {
        const target = Boolean(nextVal);
        if (theaterMode === target && !fsOpts.force) return;
        theaterMode = target;
        toggleClassSafe(modal, 'is-theater', theaterMode);
        toggleClassSafe(hostEl, 'is-theater', theaterMode);
        if (theaterMode) {
          showFullscreenEscHint();
          if (!fsOpts.fromFsEvent) {
            try {
              const reqFs = hostEl.requestFullscreen || hostEl.webkitRequestFullscreen;
              if (typeof reqFs === 'function') {
                const p = reqFs.call(hostEl);
                if (p && typeof p.catch === 'function') p.catch(() => {});
              }
            } catch { }
          }
        } else {
          hideFullscreenEscHint();
          if (!fsOpts.fromFsEvent) {
            try {
              const activeFs = doc?.fullscreenElement || doc?.webkitFullscreenElement;
              if (activeFs) {
                const exitFs = doc.exitFullscreen || doc.webkitExitFullscreen;
                if (typeof exitFs === 'function') {
                  const p = exitFs.call(doc);
                  if (p && typeof p.catch === 'function') p.catch(() => {});
                }
              }
            } catch { }
          }
        }
        syncToggleTheaterBtn();
        syncTitlebarInsetVars();
        renderExportProgressUi();
        scheduleStageScaleSync();
      };
      syncToggleTheaterBtn();
      toggleTheaterBtn.addEventListener('click', () => {
        setTheaterModeFn(!theaterMode);
      });

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ag-urs-btn';
      closeBtn.setAttribute('data-ag-urs-action', 'close');
      closeBtn.textContent = copy.closeBtn;
      closeBtn.addEventListener('click', () => {
        close();
      });
      headerActions.appendChild(toggleControlsBtn);
      headerActions.appendChild(toggleTheaterBtn);
      headerActions.appendChild(closeBtn);
      header.appendChild(titleEl);
      header.appendChild(headerActions);
      modal.appendChild(header);

      const previewPane = doc.createElement('div');
      previewPane.className = 'ag-urs-preview-pane';

      const loadingEl = doc.createElement('div');
      loadingEl.className = 'ag-urs-progress-overlay';
      loadingEl.setAttribute('data-ag-urs-loading', 'true');
      loadingEl.setAttribute('role', 'status');
      loadingEl.setAttribute('aria-live', 'polite');

      const progCard = doc.createElement('div');
      progCard.className = 'ag-urs-progress-card';

      const progHead = doc.createElement('div');
      progHead.className = 'ag-urs-progress-head';
      const progMsg = doc.createElement('span');
      progMsg.className = 'ag-urs-progress-msg';
      progMsg.setAttribute('data-ag-urs-prog-msg', 'true');
      progMsg.textContent = copy.loadingPreview;
      const progPct = doc.createElement('span');
      progPct.className = 'ag-urs-progress-pct';
      progPct.setAttribute('data-ag-urs-prog-pct', 'true');
      progPct.textContent = '18%';
      progHead.appendChild(progMsg);
      progHead.appendChild(progPct);
      progCard.appendChild(progHead);

      const progTrack = doc.createElement('div');
      progTrack.className = 'ag-urs-progress-track';
      const progFill = doc.createElement('div');
      progFill.className = 'ag-urs-progress-fill';
      progFill.setAttribute('data-ag-urs-prog-fill', 'true');
      progTrack.appendChild(progFill);
      progCard.appendChild(progTrack);

      const progSteps = doc.createElement('div');
      progSteps.className = 'ag-urs-progress-steps';
      const stepLabels = [
        extraCopy.stageLedger,
        extraCopy.stageAggregate,
        extraCopy.stageRender,
        extraCopy.stageReady
      ];
      for (let si = 0; si < stepLabels.length; si += 1) {
        const stEl = doc.createElement('div');
        stEl.className = si === 0 ? 'ag-urs-progress-step is-active' : 'ag-urs-progress-step';
        stEl.setAttribute('data-ag-urs-prog-step', String(si));
        stEl.textContent = stepLabels[si];
        progSteps.appendChild(stEl);
      }
      progCard.appendChild(progSteps);

      const skel = doc.createElement('div');
      skel.className = 'ag-urs-skel';
      const skelBox = doc.createElement('div');
      skelBox.className = 'ag-urs-skel-box';
      const skelLines = doc.createElement('div');
      skelLines.className = 'ag-urs-skel-lines';
      for (const wPct of ['66%', '92%', '54%']) {
        const sl = doc.createElement('div');
        sl.className = 'ag-urs-skel-line';
        sl.style.width = wPct;
        skelLines.appendChild(sl);
      }
      skel.appendChild(skelBox);
      skel.appendChild(skelLines);
      progCard.appendChild(skel);

      loadingEl.appendChild(progCard);
      previewPane.appendChild(loadingEl);

      const alertEl = doc.createElement('div');
      alertEl.className = 'ag-urs-alert';
      alertEl.style.margin = '12px';
      alertEl.setAttribute('role', 'alert');
      alertEl.setAttribute('data-ag-urs-alert', 'true');
      alertEl.hidden = true;
      const alertText = doc.createElement('span');
      alertText.setAttribute('data-ag-urs-alert-text', 'true');
      const retryBtn = doc.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'ag-urs-btn';
      retryBtn.style.marginInlineStart = '10px';
      retryBtn.textContent = copy.retryBtn;
      retryBtn.addEventListener('click', () => { void refreshPreview(); });
      alertEl.appendChild(alertText);
      alertEl.appendChild(retryBtn);
      previewPane.appendChild(alertEl);

      const stageWrap = doc.createElement('div');
      stageWrap.className = 'ag-urs-stage-wrap';
      const iframe = doc.createElement('iframe');
      iframe.className = 'ag-urs-iframe';
      iframe.setAttribute('sandbox', resolvePreviewIframeSandbox(state.layout));
      iframe.setAttribute('allow', 'autoplay');
      iframe.setAttribute('title', copy.previewIframeTitle);
      stageWrap.appendChild(iframe);
      previewPane.appendChild(stageWrap);
      body.appendChild(previewPane);
      if (typeof win?.ResizeObserver === 'function') {
        try {
          stageResizeObserver = new win.ResizeObserver(() => { scheduleStageScaleSync(); });
          stageResizeObserver.observe(stageWrap);
        } catch { }
      }

      const controls = doc.createElement('div');
      controls.className = 'ag-urs-controls';

      const buildSegGroup = (labelText, items, activeKey, onPick, dataAttr, segOpts = {}) => {
        const g = doc.createElement('div');
        g.className = 'ag-urs-group';
        const l = doc.createElement('div');
        l.className = 'ag-urs-group-label';
        l.textContent = labelText;
        const seg = doc.createElement('div');
        seg.className = segOpts.gridCols === 2
          ? 'ag-urs-seg-grid cols-2'
          : (segOpts.gridCols ? 'ag-urs-seg-grid' : 'ag-urs-seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', labelText);
        const btns = [];
        for (const [k, txt] of items) {
          const b = doc.createElement('button');
          b.type = 'button';
          b.className = 'ag-urs-seg-btn';
          b.setAttribute(dataAttr, k);
          b.setAttribute('aria-pressed', activeKey === k ? 'true' : 'false');
          b.textContent = txt;
          b.addEventListener('click', () => {
            for (const ob of btns) ob.setAttribute('aria-pressed', ob === b ? 'true' : 'false');
            onPick(k);
            if (!segOpts.skipAutoRefresh) {
              schedulePreviewRefresh();
            }
          });
          seg.appendChild(b);
          btns.push(b);
        }
        g.appendChild(l);
        g.appendChild(seg);
        controls.appendChild(g);
        return g;
      };

      buildSegGroup(
        copy.periodLabel,
        [['7d', copy.period7d], ['30d', copy.period30d], ['90d', copy.period90d], ['1y', copy.period1y], ['all', copy.periodAll]],
        state.period,
        (k) => { state.period = k; },
        'data-ag-urs-period',
        { gridCols: 3 }
      );

      let customPaletteBox = null;
      const syncCustomBoxVisibility = () => {
        if (customPaletteBox) customPaletteBox.hidden = state.theme !== 'custom';
      };

      const themeGroupEl = buildSegGroup(
        copy.themeLabel,
        [
          ['persona', extraCopy.themePersona],
          ['host', copy.themeHost],
          ['custom', copy.themeCustom],
          ['onyx', copy.themeOnyx],
          ['aurora', copy.themeAurora],
          ['ivory', copy.themeIvory],
          ['parchment', extraCopy.themeParchment],
          ['emerald', extraCopy.themeEmerald],
          ['cobalt', copy.themeCobalt]
        ],
        state.theme,
        (k) => {
          state.theme = k;
          if (k !== 'custom' && typeof closeStudioColorPickerFn === 'function') {
            closeStudioColorPickerFn(false);
          }
          syncCustomBoxVisibility();
          if (!applyLiveThemeToScrollIframe()) {
            schedulePreviewRefresh();
          }
        },
        'data-ag-urs-theme',
        { gridCols: 2, skipAutoRefresh: true }
      );

      customPaletteBox = doc.createElement('div');
      customPaletteBox.className = 'ag-urs-palette-box';
      customPaletteBox.setAttribute('data-ag-urs-custom-palette', 'true');
      customPaletteBox.hidden = state.theme !== 'custom';
      const palRow = doc.createElement('div');
      palRow.className = 'ag-urs-palette-row';
      const colorInputs = Object.create(null);
      const colorFills = Object.create(null);
      const colorDefs = [
        ['accent', copy.customAccent],
        ['accent2', copy.customAccent2],
        ['bg', copy.customBg]
      ];
      const cpPresetsBySlot = {
        accent: ['#8B5CF6', '#7849D1', '#3B82F6', '#22D3EE', '#14B8A6', '#10B981', '#F59E0B', '#EC4899'],
        accent2: ['#22D3EE', '#38BDF8', '#A78BFA', '#34D399', '#FBBF24', '#FB7185', '#60A5FA', '#E879F9'],
        bg: ['#090D18', '#121212', '#181818', '#1A1625', '#0B192C', '#0D1F1A', '#F8FAFC', '#FBF7EE']
      };

      const applyCustomSlotHex = (slotKey, nextHex) => {
        const parsed = parseCssColorToHex(nextHex);
        if (!parsed) return null;
        state.customPalette[slotKey] = parsed;
        if (colorInputs[slotKey]) colorInputs[slotKey].value = parsed;
        if (colorFills[slotKey] && colorFills[slotKey].style) {
          colorFills[slotKey].style.backgroundColor = parsed;
        }
        saveStoredCustomPalette(win, state.customPalette);
        if (state.theme === 'custom' && !applyLiveThemeToScrollIframe()) {
          schedulePreviewRefresh();
        }
        return parsed;
      };

      const cpPop = doc.createElement('div');
      cpPop.className = 'ag-urs-cp-popover';
      cpPop.setAttribute('data-ag-urs-color-picker', 'true');
      cpPop.setAttribute('role', 'dialog');
      cpPop.hidden = true;
      markOwned(cpPop);

      const cpHead = doc.createElement('div');
      cpHead.className = 'ag-urs-cp-head';
      const cpTitleWrap = doc.createElement('div');
      cpTitleWrap.className = 'ag-urs-cp-title-wrap';
      const cpLiveDot = doc.createElement('span');
      cpLiveDot.className = 'ag-urs-cp-live-dot';
      const cpTitleEl = doc.createElement('span');
      cpTitleEl.className = 'ag-urs-cp-title';
      cpTitleWrap.appendChild(cpLiveDot);
      cpTitleWrap.appendChild(cpTitleEl);

      const cpHeadActions = doc.createElement('div');
      cpHeadActions.className = 'ag-urs-cp-head-actions';
      if (typeof win?.EyeDropper === 'function') {
        const eyeBtn = doc.createElement('button');
        eyeBtn.type = 'button';
        eyeBtn.className = 'ag-urs-cp-icon-btn';
        eyeBtn.setAttribute('data-ag-urs-cp-eyedropper', 'true');
        const eyeIcon = createHeaderIconSvg(doc, ['M11.2 2.5l2.3 2.3a1.1 1.1 0 0 1 0 1.6l-1.2 1.2-2.3-2.3 1.2-1.2a1.1 1.1 0 0 1 1.6 0Z', 'M8.8 4.9L3.4 10.3l-.7 3 3-.7 5.4-5.4']);
        if (eyeIcon) eyeBtn.appendChild(eyeIcon);
        const eyeTxt = doc.createElement('span');
        eyeTxt.textContent = extraCopy.cpEyedropper;
        eyeBtn.appendChild(eyeTxt);
        eyeBtn.addEventListener('click', async () => {
          try {
            const res = await new win.EyeDropper().open();
            if (res?.sRGBHex && activeCpSlot) {
              setPickerFromHex(res.sRGBHex);
            }
          } catch { }
        });
        cpHeadActions.appendChild(eyeBtn);
      }
      const cpCloseBtn = doc.createElement('button');
      cpCloseBtn.type = 'button';
      cpCloseBtn.className = 'ag-urs-cp-icon-btn';
      cpCloseBtn.setAttribute('aria-label', extraCopy.cpCloseAria);
      cpCloseBtn.textContent = '×';
      cpHeadActions.appendChild(cpCloseBtn);
      cpHead.appendChild(cpTitleWrap);
      cpHead.appendChild(cpHeadActions);
      cpPop.appendChild(cpHead);

      const cpSv = doc.createElement('div');
      cpSv.className = 'ag-urs-cp-sv';
      cpSv.setAttribute('data-ag-urs-cp-sv', 'true');
      const cpSvThumb = doc.createElement('div');
      cpSvThumb.className = 'ag-urs-cp-sv-thumb';
      cpSv.appendChild(cpSvThumb);
      cpPop.appendChild(cpSv);

      const cpHueRow = doc.createElement('div');
      cpHueRow.className = 'ag-urs-cp-hue-row';
      const cpHue = doc.createElement('div');
      cpHue.className = 'ag-urs-cp-hue';
      cpHue.setAttribute('data-ag-urs-cp-hue', 'true');
      const cpHueThumb = doc.createElement('div');
      cpHueThumb.className = 'ag-urs-cp-hue-thumb';
      cpHue.appendChild(cpHueThumb);
      cpHueRow.appendChild(cpHue);
      cpPop.appendChild(cpHueRow);

      const cpPresetsEl = doc.createElement('div');
      cpPresetsEl.className = 'ag-urs-cp-presets';
      cpPop.appendChild(cpPresetsEl);

      const cpFields = doc.createElement('div');
      cpFields.className = 'ag-urs-cp-fields';
      const makeCpField = (lblTxt, attrName, maxLen) => {
        const col = doc.createElement('div');
        col.className = 'ag-urs-cp-field-col';
        const fieldInp = doc.createElement('input');
        fieldInp.type = 'text';
        fieldInp.className = 'ag-urs-cp-input';
        fieldInp.setAttribute('data-ag-urs-cp-input', attrName);
        fieldInp.setAttribute('aria-label', lblTxt);
        fieldInp.spellcheck = false;
        if (maxLen) fieldInp.maxLength = maxLen;
        const fLbl = doc.createElement('span');
        fLbl.className = 'ag-urs-cp-field-lbl';
        fLbl.textContent = lblTxt;
        col.appendChild(fieldInp);
        col.appendChild(fLbl);
        cpFields.appendChild(col);
        return fieldInp;
      };
      const cpHexInp = makeCpField('HEX', 'hex', 7);
      const cpRInp = makeCpField('R', 'r', 3);
      const cpGInp = makeCpField('G', 'g', 3);
      const cpBInp = makeCpField('B', 'b', 3);
      cpPop.appendChild(cpFields);
      hostEl.appendChild(cpPop);

      let activeCpSlot = '';
      let activeCpAnchor = null;
      let cpHsv = { h: 200, s: 80, v: 90 };

      const syncCpDom = (skipField = '', exactRgb = null) => {
        const rgb = exactRgb || studioHsvToRgb(cpHsv.h, cpHsv.s, cpHsv.v);
        const hex = studioRgbToHex(rgb.r, rgb.g, rgb.b);
        if (cpSv.style) cpSv.style.backgroundColor = `hsl(${cpHsv.h}, 100%, 50%)`;
        if (cpSvThumb.style) {
          cpSvThumb.style.left = `${cpHsv.s}%`;
          cpSvThumb.style.top = `${100 - cpHsv.v}%`;
        }
        if (cpHueThumb.style) {
          cpHueThumb.style.left = `${(cpHsv.h / 360) * 100}%`;
        }
        if (cpLiveDot.style) cpLiveDot.style.backgroundColor = hex;
        if (skipField !== 'hex') cpHexInp.value = hex;
        if (skipField !== 'rgb') {
          cpRInp.value = String(rgb.r);
          cpGInp.value = String(rgb.g);
          cpBInp.value = String(rgb.b);
        }
        return hex;
      };

      const setPickerFromHex = (rawHex, skipField = '') => {
        const parsed = parseCssColorToHex(rawHex);
        if (!parsed) return;
        const rgb = studioHexToRgb(parsed);
        cpHsv = studioRgbToHsv(rgb.r, rgb.g, rgb.b);
        const applied = syncCpDom(skipField, rgb);
        if (activeCpSlot) applyCustomSlotHex(activeCpSlot, applied);
      };

      const positionCpPopover = () => {
        if (cpPop.hidden || !activeCpAnchor || typeof activeCpAnchor.getBoundingClientRect !== 'function') return;
        const ar = activeCpAnchor.getBoundingClientRect();
        const vw = Number(win?.innerWidth || doc?.documentElement?.clientWidth || 1280);
        const vh = Number(win?.innerHeight || doc?.documentElement?.clientHeight || 860);
        const popW = 268;
        const popH = cpPop.offsetHeight > 0 ? cpPop.offsetHeight : 284;
        let left = Math.round(ar.right - popW);
        if (left < 12) left = Math.round(ar.left);
        left = Math.max(12, Math.min(vw - popW - 12, left));
        let top = Math.round(ar.bottom + 6);
        if (top + popH > vh - 12 && ar.top > popH + 12) {
          top = Math.round(ar.top - popH - 6);
        }
        top = Math.max(12, Math.min(vh - popH - 12, top));
        cpPop.style.left = `${left}px`;
        cpPop.style.top = `${top}px`;
      };

      const closeStudioColorPicker = (onlyIfOpen = false) => {
        if (cpPop.hidden) return false;
        cpPop.hidden = true;
        if (activeCpAnchor) activeCpAnchor.setAttribute('aria-expanded', 'false');
        const prevAnchor = activeCpAnchor;
        activeCpSlot = '';
        activeCpAnchor = null;
        if (onlyIfOpen && prevAnchor && typeof prevAnchor.focus === 'function') {
          try { prevAnchor.focus({ preventScroll: true }); } catch { }
        }
        return true;
      };
      closeStudioColorPickerFn = closeStudioColorPicker;
      cpCloseBtn.addEventListener('click', () => closeStudioColorPicker(true));

      const openStudioColorPicker = (slotKey, anchorBtn, slotLabel) => {
        if (!cpPop.hidden && activeCpSlot === slotKey) {
          closeStudioColorPicker(false);
          return;
        }
        if (activeCpAnchor) activeCpAnchor.setAttribute('aria-expanded', 'false');
        activeCpSlot = slotKey;
        activeCpAnchor = anchorBtn;
        anchorBtn.setAttribute('aria-expanded', 'true');
        cpTitleEl.textContent = slotLabel;
        while (cpPresetsEl.firstChild) cpPresetsEl.removeChild(cpPresetsEl.firstChild);
        for (const pHex of cpPresetsBySlot[slotKey] || cpPresetsBySlot.accent) {
          const pBtn = doc.createElement('button');
          pBtn.type = 'button';
          pBtn.className = 'ag-urs-cp-preset';
          pBtn.setAttribute('data-ag-urs-cp-preset', pHex);
          pBtn.setAttribute('title', pHex);
          pBtn.setAttribute('aria-label', pHex);
          if (pBtn.style) pBtn.style.backgroundColor = pHex;
          pBtn.addEventListener('click', () => setPickerFromHex(pHex));
          cpPresetsEl.appendChild(pBtn);
        }
        const startHex = state.customPalette[slotKey] || '#8B5CF6';
        const rgb = studioHexToRgb(startHex);
        cpHsv = studioRgbToHsv(rgb.r, rgb.g, rgb.b);
        syncCpDom('', rgb);
        cpPop.hidden = false;
        positionCpPopover();
      };

      const bindDragSurface = (elTarget, onPoint) => {
        if (!elTarget || typeof elTarget.addEventListener !== 'function') return;
        let dragging = false;
        const handleEv = (ev) => {
          if (!ev || typeof elTarget.getBoundingClientRect !== 'function') return;
          const r = elTarget.getBoundingClientRect();
          if (!r.width || !r.height) return;
          const rx = Math.max(0, Math.min(1, ((ev.clientX || 0) - r.left) / r.width));
          const ry = Math.max(0, Math.min(1, ((ev.clientY || 0) - r.top) / r.height));
          onPoint(rx, ry);
        };
        elTarget.addEventListener('pointerdown', (ev) => {
          dragging = true;
          ev.preventDefault?.();
          try { elTarget.setPointerCapture?.(ev.pointerId); } catch { }
          handleEv(ev);
        });
        elTarget.addEventListener('pointermove', (ev) => {
          if (!dragging) return;
          ev.preventDefault?.();
          handleEv(ev);
        });
        const stopDrag = (ev) => {
          if (!dragging) return;
          dragging = false;
          try { elTarget.releasePointerCapture?.(ev.pointerId); } catch { }
        };
        elTarget.addEventListener('pointerup', stopDrag);
        elTarget.addEventListener('pointercancel', stopDrag);
      };

      bindDragSurface(cpSv, (rx, ry) => {
        cpHsv = { h: cpHsv.h, s: Math.round(rx * 1000) / 10, v: Math.round((1 - ry) * 1000) / 10 };
        const hex = syncCpDom();
        if (activeCpSlot) applyCustomSlotHex(activeCpSlot, hex);
      });
      bindDragSurface(cpHue, (rx) => {
        cpHsv = { h: Math.min(359, Math.round(rx * 360)), s: cpHsv.s, v: cpHsv.v };
        const hex = syncCpDom();
        if (activeCpSlot) applyCustomSlotHex(activeCpSlot, hex);
      });

      cpHexInp.addEventListener('input', () => {
        const v = String(cpHexInp.value || '').trim();
        const norm = v.startsWith('#') ? v : `#${v}`;
        if (/^#[0-9a-fA-F]{6}$/.test(norm)) {
          setPickerFromHex(norm, 'hex');
        }
      });
      const onRgbInput = () => {
        const r = Math.max(0, Math.min(255, parseInt(cpRInp.value, 10) || 0));
        const g = Math.max(0, Math.min(255, parseInt(cpGInp.value, 10) || 0));
        const b = Math.max(0, Math.min(255, parseInt(cpBInp.value, 10) || 0));
        cpHsv = studioRgbToHsv(r, g, b);
        const hex = syncCpDom('rgb', { r, g, b });
        if (activeCpSlot) applyCustomSlotHex(activeCpSlot, hex);
      };
      cpRInp.addEventListener('input', onRgbInput);
      cpGInp.addEventListener('input', onRgbInput);
      cpBInp.addEventListener('input', onRgbInput);

      hostEl.addEventListener('pointerdown', (ev) => {
        if (cpPop.hidden) return;
        const t = ev?.target;
        if (!t) return;
        if (cpPop.contains?.(t)) return;
        if (activeCpAnchor && activeCpAnchor.contains?.(t)) return;
        closeStudioColorPicker(false);
      });
      controls.addEventListener('scroll', () => {
        if (!cpPop.hidden) positionCpPopover();
      }, { passive: true });

      for (const [ck, cLbl] of colorDefs) {
        const item = doc.createElement('div');
        item.className = 'ag-urs-color-item';
        const cap = doc.createElement('span');
        cap.textContent = cLbl;
        const inp = doc.createElement('button');
        inp.type = 'button';
        inp.className = 'ag-urs-color-input';
        inp.setAttribute('data-ag-urs-color', ck);
        inp.setAttribute('aria-label', cLbl);
        inp.setAttribute('aria-haspopup', 'dialog');
        inp.setAttribute('aria-expanded', 'false');
        inp.value = state.customPalette[ck];
        const swatchFill = doc.createElement('span');
        swatchFill.className = 'ag-urs-color-swatch-fill';
        if (swatchFill.style) swatchFill.style.backgroundColor = state.customPalette[ck];
        inp.appendChild(swatchFill);
        inp.addEventListener('click', () => {
          openStudioColorPicker(ck, inp, cLbl);
        });
        inp.addEventListener('input', () => {
          applyCustomSlotHex(ck, inp.value);
        });
        item.appendChild(cap);
        item.appendChild(inp);
        palRow.appendChild(item);
        colorInputs[ck] = inp;
        colorFills[ck] = swatchFill;
      }
      customPaletteBox.appendChild(palRow);
      const syncHostBtn = doc.createElement('button');
      syncHostBtn.type = 'button';
      syncHostBtn.className = 'ag-urs-btn';
      syncHostBtn.textContent = copy.syncHostColorsBtn;
      syncHostBtn.addEventListener('click', () => {
        const sampled = sampleHostThemePalette(doc, win);
        if (!sampled) return;
        if (sampled.bg) state.customPalette.bg = sampled.bg;
        if (sampled.accent) state.customPalette.accent = sampled.accent;
        if (sampled.accent2) state.customPalette.accent2 = sampled.accent2;
        for (const ck of ['accent', 'accent2', 'bg']) {
          if (colorInputs[ck]) colorInputs[ck].value = state.customPalette[ck];
          if (colorFills[ck] && colorFills[ck].style) colorFills[ck].style.backgroundColor = state.customPalette[ck];
        }
        if (activeCpSlot && state.customPalette[activeCpSlot]) {
          const rgb = studioHexToRgb(state.customPalette[activeCpSlot]);
          cpHsv = studioRgbToHsv(rgb.r, rgb.g, rgb.b);
          syncCpDom('', rgb);
        }
        saveStoredCustomPalette(win, state.customPalette);
        if (state.theme === 'custom' && !applyLiveThemeToScrollIframe()) {
          schedulePreviewRefresh();
        }
      });
      customPaletteBox.appendChild(syncHostBtn);
      themeGroupEl.appendChild(customPaletteBox);

      buildSegGroup(
        copy.layoutLabel,
        [['scroll', copy.layoutScroll], ['card-16x9', copy.layout16x9], ['card-4x5', copy.layout4x5]],
        state.layout,
        (k) => {
          state.layout = k;
          syncCopyPngButtonLabel();
          syncIframeStageScale();
        },
        'data-ag-urs-layout'
      );

      buildSegGroup(
        extraCopy.badgeStyleLabel,
        [['classic', extraCopy.badgeStyleClassic], ['haidou', extraCopy.badgeStyleHaidou]],
        state.badgeStyle,
        (k) => {
          state.badgeStyle = k;
          saveStoredBadgeStyle(win, k);
          if (!applyLiveBadgeStyleToScrollIframe()) {
            schedulePreviewRefresh();
          }
        },
        'data-ag-urs-badge-style',
        { skipAutoRefresh: true }
      );

      const privGroup = doc.createElement('div');
      privGroup.className = 'ag-urs-group';
      const privLbl = doc.createElement('div');
      privLbl.className = 'ag-urs-group-label';
      privLbl.textContent = copy.privacyLabel;
      privGroup.appendChild(privLbl);

      const lockedBadge = doc.createElement('div');
      lockedBadge.className = 'ag-urs-lock-badge';
      lockedBadge.setAttribute('data-ag-urs-paths-locked', 'true');
      lockedBadge.setAttribute('data-ag-urs-privacy-shield', 'true');

      const shieldHead = doc.createElement('div');
      shieldHead.className = 'ag-urs-privacy-head';
      if (typeof doc.createElementNS === 'function') {
        const svgNs = 'http://www.w3.org/2000/svg';
        const shieldSvg = doc.createElementNS(svgNs, 'svg');
        shieldSvg.setAttribute('viewBox', '0 0 24 24');
        shieldSvg.setAttribute('width', '14');
        shieldSvg.setAttribute('height', '14');
        shieldSvg.setAttribute('fill', 'none');
        shieldSvg.setAttribute('stroke', 'currentColor');
        shieldSvg.setAttribute('stroke-width', '1.9');
        shieldSvg.setAttribute('stroke-linecap', 'round');
        shieldSvg.setAttribute('stroke-linejoin', 'round');
        shieldSvg.setAttribute('aria-hidden', 'true');
        const shieldBody = doc.createElementNS(svgNs, 'path');
        shieldBody.setAttribute('d', 'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z');
        const shieldTick = doc.createElementNS(svgNs, 'path');
        shieldTick.setAttribute('d', 'm9 12 2 2 4-4');
        shieldSvg.appendChild(shieldBody);
        shieldSvg.appendChild(shieldTick);
        shieldHead.appendChild(shieldSvg);
      }
      const shieldTxt = doc.createElement('span');
      shieldTxt.textContent = extraCopy.privacyGuardTitle;
      shieldHead.appendChild(shieldTxt);
      lockedBadge.appendChild(shieldHead);

      const shieldList = doc.createElement('ul');
      shieldList.className = 'ag-urs-privacy-list';
      for (const line of [
        extraCopy.privacyGuardItemPaths,
        extraCopy.privacyGuardItemTitles,
        extraCopy.privacyGuardItemEmail,
        extraCopy.privacyGuardItemNoCode
      ]) {
        const li = doc.createElement('li');
        const tick = doc.createElement('span');
        tick.className = 'ag-urs-privacy-tick';
        tick.setAttribute('aria-hidden', 'true');
        tick.textContent = '✓';
        const txt = doc.createElement('span');
        txt.textContent = line;
        li.appendChild(tick);
        li.appendChild(txt);
        shieldList.appendChild(li);
      }
      lockedBadge.appendChild(shieldList);
      privGroup.appendChild(lockedBadge);
      controls.appendChild(privGroup);

      const expGroup = doc.createElement('div');
      expGroup.className = 'ag-urs-group';
      const expLbl = doc.createElement('div');
      expLbl.className = 'ag-urs-group-label';
      expLbl.textContent = copy.exportLabel;
      expGroup.appendChild(expLbl);

      const expGrid = doc.createElement('div');
      expGrid.className = 'ag-urs-actions';
      const exportButtons = [
        ['copy-png', state.layout === 'scroll' ? copy.copySummaryCardBtn : copy.copyPngBtn, true],
        ['png', copy.downloadPngBtn, false],
        ['html', copy.exportHtmlBtn, false],
        ['pdf', copy.exportPdfBtn, false],
        ['md', copy.exportMdBtn, false]
      ];
      for (const [fmt, labelText, isPrimary] of exportButtons) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = isPrimary ? 'ag-urs-btn ag-urs-btn-primary' : 'ag-urs-btn';
        b.setAttribute('data-ag-urs-export', fmt);
        b.textContent = labelText;
        b.addEventListener('click', () => { void handleExport(fmt); });
        expGrid.appendChild(b);
      }
      expGroup.appendChild(expGrid);
      const exportBanner = doc.createElement('div');
      exportBanner.className = 'ag-urs-export-banner';
      exportBanner.setAttribute('data-ag-urs-export-banner', 'true');
      exportBanner.setAttribute('role', 'status');
      exportBanner.setAttribute('aria-live', 'polite');
      exportBanner.hidden = true;
      expGroup.appendChild(exportBanner);
      controls.appendChild(expGroup);

      const ghGroup = doc.createElement('div');
      ghGroup.className = 'ag-urs-group';
      const ghLbl = doc.createElement('div');
      ghLbl.className = 'ag-urs-group-label';
      ghLbl.textContent = copy.ghSectionTitle;
      ghGroup.appendChild(ghLbl);
      const ghBox = doc.createElement('div');
      ghBox.className = 'ag-urs-group';
      ghBox.setAttribute('data-ag-urs-gh-box', 'true');
      ghGroup.appendChild(ghBox);
      controls.appendChild(ghGroup);

      const liveRegion = doc.createElement('div');
      liveRegion.className = 'ag-urs-status-live';
      liveRegion.setAttribute('aria-live', 'polite');
      liveRegion.setAttribute('data-ag-urs-live', 'true');
      controls.appendChild(liveRegion);

      body.appendChild(controls);
      modal.appendChild(body);
      hostEl.appendChild(fsHintEl);
      hostEl.appendChild(modal);
      doc.body.appendChild(hostEl);

      modalStack.push({ id: 'studio', root: modal, close });
      if (doc && typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', onKeyDown, true);
        doc.addEventListener('fullscreenchange', onFullscreenChange);
        doc.addEventListener('webkitfullscreenchange', onFullscreenChange);
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('ag-host-theme-palette-change', onThemePaletteChange);
        win.addEventListener('resize', onWindowResize);
        win.addEventListener('message', onIframeMessage);
      }
      renderExportProgressUi();
      closeBtn.focus?.();
      void refreshPreview();
      void refreshGithubStatus();
      return { ok: true };
    };

    const prewarm = async (openOpts = {}) => {
      if (isOpen) return { ok: true, skipped: true };
      const nextPeriod = openOpts.period && VALID_STUDIO_PERIODS.has(String(openOpts.period).trim())
        ? String(openOpts.period).trim()
        : state.period;
      const nextAccountScope = openOpts.accountScope ? String(openOpts.accountScope) : state.accountScope;
      const nextSourceFilter = openOpts.sourceFilter ? String(openOpts.sourceFilter) : state.sourceFilter;
      const prewarmKey = `${nextPeriod}|${nextAccountScope}|${nextSourceFilter}`;
      const now = Date.now();
      if (prewarmKey === lastPrewarmKey && (now - lastPrewarmAtMs) < 60000) {
        return { ok: true, skipped: true };
      }
      lastPrewarmKey = prewarmKey;
      lastPrewarmAtMs = now;
      try {
        return await transportInvoke('/usage-report-action', {
          action: 'prewarm',
          query: {
            period: nextPeriod,
            accountScope: nextAccountScope,
            sourceFilter: nextSourceFilter
          }
        });
      } catch {
        return { ok: false };
      }
    };

    const getState = () => ({
      open: Boolean(isOpen && hostEl),
      warmCached: Boolean(!isOpen && hostEl),
      previewCacheSize: previewCache.size,
      confirmOpen: Boolean(confirmHostEl),
      modalDepth: modalStack.length,
      busy,
      exporting: Boolean(exportJob && (exportJob.status === 'running' || exportJob.status === 'dialog_open')),
      exportJob: exportJob ? {
        jobId: exportJob.jobId,
        format: exportJob.format,
        status: exportJob.status,
        stage: exportJob.stage,
        percent: exportJob.percent,
        savedFilename: exportJob.savedFilename
      } : null,
      controlsCollapsed,
      theaterMode,
      state: { ...state, privacy: { ...state.privacy } },
      ghState: { ...ghState }
    });

    ensurePluginGateRegistered();

    return {
      open,
      close,
      prewarm,
      openPublicConfirmModal,
      closePublicConfirm,
      refreshPreview,
      getState
    };
  }

  let defaultController = null;
  function getDefaultStudioController() {
    if (!defaultController) {
      defaultController = createUsageReportStudioController();
    }
    return defaultController;
  }

  const exported = {
    USAGE_REPORT_I18N,
    getUsageReportCopy,
    computeStudioThemeCssVars,
    measureHostTitlebarInset,
    createUsageReportStudioController,
    prefillPromptIntoBlankChat,
    findMainComposerEditor,
    readEditorTextSafe,
    open: (opts) => getDefaultStudioController().open(opts),
    close: (opts) => getDefaultStudioController().close(opts),
    prewarm: (opts) => getDefaultStudioController().prewarm(opts)
  };

  if (globalScope && typeof globalScope === 'object') {
    globalScope.AGUsageReportStudio = exported;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
