(function (rootScope) {
  'use strict';

  const ACTIVITY_STYLE_ID = 'ag-activity-v2-style';
  const ACTIVITY_ROOT_ATTR = 'data-ag-activity-v2';
  const SHARE_MODAL_ID = 'ag-activity-share-modal';
  const WINDOW_KEYS = Object.freeze(['1Y', '90D', '30D', '7D']);
  const METRIC_KEYS = Object.freeze(['sessions', 'tokens', 'value']);
  const BREAKDOWN_TABS = Object.freeze(['surfaces', 'models', 'workflows']);
  const SHARE_HEADLINES = Object.freeze(['days', 'sessions', 'streak', 'saved']);
  const SHARE_FORMATS = Object.freeze(['landscape', 'portrait']);
  const SHARE_FINISHES = Object.freeze(['onyx', 'paper', 'phosphor', 'amber']);
  const WARM_CACHE_TTL_MS = 5 * 60 * 1000;

  const ACTIVITY_V2_I18N = Object.freeze({
    'zh-CN': Object.freeze({
      title: '个人统计',
      shareBtn: '分享战报',
      window1Y: '1Y',
      window90D: '90D',
      window30D: '30D',
      window7D: '7D',
      metricSessions: '会话',
      metricTokens: 'Token',
      metricValue: 'API 等价价值',
      scopeAllAccounts: '全账号总账',
      scopeAllCount: '全账号 · {n}',
      scopeExternal: '外部模型',
      scopeUnattributed: '未归属历史',
      scopeSingleTag: '单账号',
      kpiActiveDays: '活跃天数',
      kpiActiveSub: '{avg}/周 · 始于 {since}',
      kpiActiveSubNoSince: '{avg}/周',
      kpiStreak: '连续活跃',
      kpiStreakSub: '{wk}周 3+天/周 · 最佳 {best}天',
      kpiSessions: '会话总数',
      kpiSessionsSub: '+{n} 子代理',
      kpiTokens: 'Token 消耗',
      kpiValue: '等价 API 价值',
      kpiCacheSub: '{pct}% 缓存命中 · {tok}',
      kpiSavedSub: 'API {api} · 缓存省 {saved}',
      kpiWarmDiag: '5 分钟保温 {warm}% · 静置冷启重传 {cold}%',
      kpiWarmSampleNote: '{n} 次连续对话转移样本',
      kpiWarmFallback: '缓存命中 {warm}% · 新增重传 {cold}%',
      hintHeatmap: '点击单日、月份或按住拖拽跨周框选区间',
      hintBars: '点击单日柱条或按住拖拽框选任意日期区间',
      legendLess: '少',
      legendMore: '多',
      rangeChipLabel: '区间 {start} 至 {end}',
      filterChipLabel: '已筛选 {label}',
      clearFilters: '清除筛选',
      tabSurfaces: '客户端来源',
      tabModels: '模型分布',
      tabWorkflows: '工作流特征',
      periodLast1Y: '近 1 年',
      periodLast90D: '近 90 天',
      periodLast30D: '近 30 天',
      periodLast7D: '近 7 天',
      clickRowToFilter: '点击任意行反向过滤图表',
      filteredPrefix: '已过滤 {label}',
      modelsFootLeft: '{pct}% 缓存命中 · {tok}',
      modelsFootRight: '{tok} 输出',
      surfacesFootTop: '主力模型 {model} {pct}%',
      workflowsFootLeft: '占会话比例',
      workflowsFootRight: '平均 {avg} 子代理/会话',
      surfaceDesktop: 'Desktop App',
      surfaceIde: 'VS Code IDE',
      surfaceCli: 'CLI',
      surfaceProxy: 'Custom Proxy',
      wfSubagents: 'Subagents',
      wfWorkflows: 'Workflows',
      wfBrowser: 'Browser',
      wfMcp: 'Plugins & MCP',
      wfSwarm: 'Swarm',
      wfRehydrate: 'Rehydrate',
      emptyBreakdown: '当前筛选条件下暂无样本',
      rhythmTitle: '开发作息律动',
      rhythmPeak: '峰值 {start}–{end}',
      rhythmPeakEmpty: '峰值待采集',
      rhythmWeekdays: '工作日占比 {pct}%',
      rhythmTopWorkspace: '最高产项目 {name}',
      rhythmLongestRun: '最长沉浸 {dur}',
      rhythmAvgSpeed: '均速 {tps} tok/s',
      rhythmNoWorkspace: '未记录',
      weekdayShort0: '一',
      weekdayShort1: '二',
      weekdayShort2: '三',
      weekdayShort3: '四',
      weekdayShort4: '五',
      weekdayShort5: '六',
      weekdayShort6: '日',
      dayUnit: '天',
      weekUnit: '周',
      shareTitle: '分享个人统计战报',
      shareCloseAria: '关闭分享弹窗',
      shareHeadline: '主打指标',
      shareHeadlineDays: '活跃天数',
      shareHeadlineSessions: '会话数',
      shareHeadlineStreak: '连胜记录',
      shareHeadlineSaved: 'API 节省额',
      shareFormat: '画幅比例',
      shareFormatLandscape: '横屏 16:9',
      shareFormatPortrait: '竖屏 4:5',
      shareFinish: '材质主题',
      shareFinishOnyx: 'Onyx',
      shareFinishPaper: 'Paper',
      shareFinishPhosphor: 'Phosphor',
      shareFinishAmber: 'Amber',
      shareOptTokenCache: '显示 Token 与缓存',
      shareOptApiSaved: '显示 API 节省价值',
      shareOptTopModel: '显示主力模型',
      shareOptPeakHours: '显示峰值时段',
      shareOptHidePrivacy: '隐藏账号与项目名',
      shareDownloadPng: '下载 PNG',
      shareCopyPng: '复制 PNG',
      shareCopyText: '复制文本',
      shareCopiedPng: '已复制 PNG',
      shareCopiedText: '已复制文本',
      shareDownloaded: '已下载 PNG',
      shareCopyUnsupported: '当前环境不支持复制图片，已改用下载',
      shareCanvasActiveDays: '活跃天数',
      shareCanvasSessions: '主会话数',
      shareCanvasStreak: '连续活跃',
      shareCanvasSaved: '缓存省下 API 价值',
      shareCanvasLongestRun: '最长沉浸',
      shareCanvasTopModel: '主力模型',
      shareCanvasTokensCache: 'Token · {pct}% 缓存',
      shareCanvasApiSavedLbl: 'API 节省',
      shareCanvasAnon: '隐私模式',
      shareCanvasFooterBrand: 'Antigravity Context Viewer',
      sharePreviewMeta: '{w} × {h} PNG · {period}',
      accountMenuAria: '选择账号范围',
      chartAria: '个人活动趋势图'
    }),
    'zh-TW': Object.freeze({
      title: '個人統計',
      shareBtn: '分享戰報',
      window1Y: '1Y',
      window90D: '90D',
      window30D: '30D',
      window7D: '7D',
      metricSessions: '工作階段',
      metricTokens: 'Token',
      metricValue: 'API 等價價值',
      scopeAllAccounts: '全帳號總帳',
      scopeAllCount: '全帳號 · {n}',
      scopeExternal: '外部模型',
      scopeUnattributed: '未歸屬歷史',
      scopeSingleTag: '單帳號',
      kpiActiveDays: '活躍天數',
      kpiActiveSub: '{avg}/週 · 始於 {since}',
      kpiActiveSubNoSince: '{avg}/週',
      kpiStreak: '連續活躍',
      kpiStreakSub: '{wk}週 3+天/週 · 最佳 {best}天',
      kpiSessions: '工作階段數',
      kpiSessionsSub: '+{n} 子代理',
      kpiTokens: 'Token 消耗',
      kpiValue: '等價 API 價值',
      kpiCacheSub: '{pct}% 快取命中 · {tok}',
      kpiSavedSub: 'API {api} · 快取省 {saved}',
      kpiWarmDiag: '5 分鐘保溫 {warm}% · 靜置冷啟重傳 {cold}%',
      kpiWarmSampleNote: '{n} 次連續對話轉移樣本',
      kpiWarmFallback: '快取命中 {warm}% · 新增重傳 {cold}%',
      hintHeatmap: '點擊單日、月份或按住拖曳跨週框選區間',
      hintBars: '點擊單日柱條或按住拖曳框選任意日期區間',
      legendLess: '少',
      legendMore: '多',
      rangeChipLabel: '區間 {start} 至 {end}',
      filterChipLabel: '已篩選 {label}',
      clearFilters: '清除篩選',
      tabSurfaces: '用戶端來源',
      tabModels: '模型分佈',
      tabWorkflows: '工作流特徵',
      periodLast1Y: '近 1 年',
      periodLast90D: '近 90 天',
      periodLast30D: '近 30 天',
      periodLast7D: '近 7 天',
      clickRowToFilter: '點擊任意列反向過濾圖表',
      filteredPrefix: '已過濾 {label}',
      modelsFootLeft: '{pct}% 快取命中 · {tok}',
      modelsFootRight: '{tok} 輸出',
      surfacesFootTop: '主力模型 {model} {pct}%',
      workflowsFootLeft: '佔工作階段比例',
      workflowsFootRight: '平均 {avg} 子代理/工作階段',
      surfaceDesktop: 'Desktop App',
      surfaceIde: 'VS Code IDE',
      surfaceCli: 'CLI',
      surfaceProxy: 'Custom Proxy',
      wfSubagents: 'Subagents',
      wfWorkflows: 'Workflows',
      wfBrowser: 'Browser',
      wfMcp: 'Plugins & MCP',
      wfSwarm: 'Swarm',
      wfRehydrate: 'Rehydrate',
      emptyBreakdown: '目前篩選條件下暫無樣本',
      rhythmTitle: '開發作息律動',
      rhythmPeak: '峰值 {start}–{end}',
      rhythmPeakEmpty: '峰值待採集',
      rhythmWeekdays: '工作日佔比 {pct}%',
      rhythmTopWorkspace: '最高產專案 {name}',
      rhythmLongestRun: '最長沉浸 {dur}',
      rhythmAvgSpeed: '均速 {tps} tok/s',
      rhythmNoWorkspace: '未記錄',
      weekdayShort0: '一',
      weekdayShort1: '二',
      weekdayShort2: '三',
      weekdayShort3: '四',
      weekdayShort4: '五',
      weekdayShort5: '六',
      weekdayShort6: '日',
      dayUnit: '天',
      weekUnit: '週',
      shareTitle: '分享個人統計戰報',
      shareCloseAria: '關閉分享彈窗',
      shareHeadline: '主打指標',
      shareHeadlineDays: '活躍天數',
      shareHeadlineSessions: '工作階段數',
      shareHeadlineStreak: '連勝記錄',
      shareHeadlineSaved: 'API 節省額',
      shareFormat: '畫幅比例',
      shareFormatLandscape: '橫屏 16:9',
      shareFormatPortrait: '豎屏 4:5',
      shareFinish: '材質主題',
      shareFinishOnyx: 'Onyx',
      shareFinishPaper: 'Paper',
      shareFinishPhosphor: 'Phosphor',
      shareFinishAmber: 'Amber',
      shareOptTokenCache: '顯示 Token 與快取',
      shareOptApiSaved: '顯示 API 節省價值',
      shareOptTopModel: '顯示主力模型',
      shareOptPeakHours: '顯示峰值時段',
      shareOptHidePrivacy: '隱藏帳號與專案名',
      shareDownloadPng: '下載 PNG',
      shareCopyPng: '複製 PNG',
      shareCopyText: '複製文字',
      shareCopiedPng: '已複製 PNG',
      shareCopiedText: '已複製文字',
      shareDownloaded: '已下載 PNG',
      shareCopyUnsupported: '目前環境不支援複製圖片，已改用下載',
      shareCanvasActiveDays: '活躍天數',
      shareCanvasSessions: '主工作階段',
      shareCanvasStreak: '連續活躍',
      shareCanvasSaved: '快取省下 API 價值',
      shareCanvasLongestRun: '最長沉浸',
      shareCanvasTopModel: '主力模型',
      shareCanvasTokensCache: 'Token · {pct}% 快取',
      shareCanvasApiSavedLbl: 'API 節省',
      shareCanvasAnon: '隱私模式',
      shareCanvasFooterBrand: 'Antigravity Context Viewer',
      sharePreviewMeta: '{w} × {h} PNG · {period}',
      accountMenuAria: '選擇帳號範圍',
      chartAria: '個人活動趨勢圖'
    }),
    en: Object.freeze({
      title: 'Activity',
      shareBtn: 'Share Activity',
      window1Y: '1Y',
      window90D: '90D',
      window30D: '30D',
      window7D: '7D',
      metricSessions: 'Sessions',
      metricTokens: 'Tokens',
      metricValue: 'Est. API Value',
      scopeAllAccounts: 'All Accounts',
      scopeAllCount: 'All Accounts · {n}',
      scopeExternal: 'External Models',
      scopeUnattributed: 'Unattributed',
      scopeSingleTag: 'Single Account',
      kpiActiveDays: 'Active days',
      kpiActiveSub: '{avg}/week · Since {since}',
      kpiActiveSubNoSince: '{avg}/week',
      kpiStreak: 'Streak',
      kpiStreakSub: '{wk}w 3+d/wk · Best {best}d',
      kpiSessions: 'Sessions',
      kpiSessionsSub: '+{n} subagents',
      kpiTokens: 'Tokens',
      kpiValue: 'Est. API Value',
      kpiCacheSub: '{pct}% cached · {tok}',
      kpiSavedSub: 'API {api} · Saved {saved}',
      kpiWarmDiag: '5m warm {warm}% · Cold resend {cold}%',
      kpiWarmSampleNote: '{n} follow-up turns',
      kpiWarmFallback: 'Cache hit {warm}% · Uncached {cold}%',
      hintHeatmap: 'Click a day, a month, or drag across weeks',
      hintBars: 'Click a bar or drag to compare a range',
      legendLess: 'Less',
      legendMore: 'More',
      rangeChipLabel: 'Range {start} to {end}',
      filterChipLabel: 'Filtered {label}',
      clearFilters: 'Clear filter',
      tabSurfaces: 'Surfaces',
      tabModels: 'Models',
      tabWorkflows: 'Workflows',
      periodLast1Y: 'Last 52 weeks',
      periodLast90D: 'Last 90 days',
      periodLast30D: 'Last 30 days',
      periodLast7D: 'Last 7 days',
      clickRowToFilter: 'Click row to filter',
      filteredPrefix: 'Filtered {label}',
      modelsFootLeft: '{pct}% cache hit · {tok}',
      modelsFootRight: '{tok} output',
      surfacesFootTop: 'Top {model} {pct}%',
      workflowsFootLeft: 'Share of sessions',
      workflowsFootRight: '{avg} subagents / session',
      surfaceDesktop: 'Desktop App',
      surfaceIde: 'VS Code IDE',
      surfaceCli: 'CLI',
      surfaceProxy: 'Custom Proxy',
      wfSubagents: 'Subagents',
      wfWorkflows: 'Workflows',
      wfBrowser: 'Browser',
      wfMcp: 'Plugins & MCP',
      wfSwarm: 'Swarm',
      wfRehydrate: 'Rehydrate',
      emptyBreakdown: 'No records in current filter',
      rhythmTitle: 'Build Rhythm',
      rhythmPeak: 'Peak {start}–{end}',
      rhythmPeakEmpty: 'Peak pending',
      rhythmWeekdays: 'Weekdays {pct}%',
      rhythmTopWorkspace: 'Top {name}',
      rhythmLongestRun: 'Longest run {dur}',
      rhythmAvgSpeed: 'Avg {tps} tok/s',
      rhythmNoWorkspace: 'None',
      weekdayShort0: 'M',
      weekdayShort1: 'T',
      weekdayShort2: 'W',
      weekdayShort3: 'T',
      weekdayShort4: 'F',
      weekdayShort5: 'S',
      weekdayShort6: 'S',
      dayUnit: 'd',
      weekUnit: 'w',
      shareTitle: 'Share Activity',
      shareCloseAria: 'Close share dialog',
      shareHeadline: 'Headline',
      shareHeadlineDays: 'Days',
      shareHeadlineSessions: 'Sessions',
      shareHeadlineStreak: 'Streak',
      shareHeadlineSaved: 'API Value Saved',
      shareFormat: 'Format',
      shareFormatLandscape: 'Landscape 16:9',
      shareFormatPortrait: 'Portrait 4:5',
      shareFinish: 'Finish',
      shareFinishOnyx: 'Onyx',
      shareFinishPaper: 'Paper',
      shareFinishPhosphor: 'Phosphor',
      shareFinishAmber: 'Amber',
      shareOptTokenCache: 'Show token & cache',
      shareOptApiSaved: 'Show API value saved',
      shareOptTopModel: 'Show top model',
      shareOptPeakHours: 'Show peak hours',
      shareOptHidePrivacy: 'Hide handle & project',
      shareDownloadPng: 'Download PNG',
      shareCopyPng: 'Copy PNG',
      shareCopyText: 'Copy Text',
      shareCopiedPng: 'PNG copied',
      shareCopiedText: 'Text copied',
      shareDownloaded: 'PNG downloaded',
      shareCopyUnsupported: 'Clipboard image unsupported, downloaded instead',
      shareCanvasActiveDays: 'active days',
      shareCanvasSessions: 'sessions',
      shareCanvasStreak: 'day streak',
      shareCanvasSaved: 'API value saved',
      shareCanvasLongestRun: 'Longest run',
      shareCanvasTopModel: 'Top model',
      shareCanvasTokensCache: 'Tokens · {pct}% cached',
      shareCanvasApiSavedLbl: 'API saved',
      shareCanvasAnon: 'Private summary',
      shareCanvasFooterBrand: 'Antigravity Context Viewer',
      sharePreviewMeta: '{w} × {h} PNG · {period}',
      accountMenuAria: 'Select account scope',
      chartAria: 'Personal activity chart'
    })
  });

  const MODEL_RATE_TABLE = Object.freeze([
    { match: /gemini-4-neon-s/i, label: 'Gemini 4 Neon S', inPerM: 3.0, cachePerM: 0.15, outPerM: 15.0 },
    { match: /gemini-4-neon/i, label: 'Gemini 4 Neon', inPerM: 3.0, cachePerM: 0.15, outPerM: 15.0 },
    { match: /gemini-4-hydrogen/i, label: 'Gemini 4 Hydrogen', inPerM: 1.5, cachePerM: 0.075, outPerM: 7.5 },
    { match: /gemini-4-carbon/i, label: 'Gemini 4 Carbon', inPerM: 4.0, cachePerM: 0.2, outPerM: 20.0 },
    { match: /gemini-4-argon/i, label: 'Gemini 4 Argon', inPerM: 4.0, cachePerM: 0.2, outPerM: 20.0 },
    { match: /gemini-4-helium|gemini-helium/i, label: 'Gemini 4 Helium', inPerM: 2.0, cachePerM: 0.1, outPerM: 10.0 },
    { match: /gemini-3\.8-flash/i, label: 'Gemini 3.8 Flash', inPerM: 0.75, cachePerM: 0.075, outPerM: 3.75 },
    { match: /gemini-3\.5-pro|gemini-3\.1-pro/i, label: 'Gemini 3 Pro', inPerM: 2.0, cachePerM: 0.2, outPerM: 12.0 },
    { match: /claude-opus-5/i, label: 'Claude Opus 5', inPerM: 5.0, cachePerM: 0.2, outPerM: 25.0 },
    { match: /claude-opus-4/i, label: 'Claude Opus 4', inPerM: 5.0, cachePerM: 0.5, outPerM: 25.0 },
    { match: /claude-sonnet-5/i, label: 'Claude Sonnet 5', inPerM: 2.0, cachePerM: 0.1, outPerM: 10.0 },
    { match: /claude-sonnet-4/i, label: 'Claude Sonnet 4', inPerM: 3.0, cachePerM: 0.3, outPerM: 15.0 },
    { match: /gpt-5\.4/i, label: 'GPT-5.4', inPerM: 2.5, cachePerM: 0.25, outPerM: 15.0 },
    { match: /gpt-5/i, label: 'GPT-5', inPerM: 1.25, cachePerM: 0.125, outPerM: 10.0 }
  ]);

  const SHARE_THEMES = Object.freeze({
    onyx: Object.freeze({
      bgTop: '#121218',
      bgBottom: '#191726',
      glowA: 'rgba(139, 92, 246, 0.24)',
      glowB: 'rgba(99, 102, 241, 0.14)',
      cardBg: 'rgba(255, 255, 255, 0.045)',
      cardBorder: 'rgba(255, 255, 255, 0.12)',
      fg: '#f6f6fa',
      secondary: '#b4b2c8',
      muted: '#85829d',
      accent: '#a78bfa',
      accentStrong: '#c4b5fd',
      gridDot: 'rgba(255, 255, 255, 0.06)',
      barDim: 'rgba(167, 139, 250, 0.28)',
      barPeak: '#c4b5fd',
      heatLevels: ['#232131', '#4c3882', '#6d4ec0', '#8b6df0', '#c4b5fd'],
      swatch: '#7c5ce6'
    }),
    paper: Object.freeze({
      bgTop: '#faf8f4',
      bgBottom: '#f2ede4',
      glowA: 'rgba(180, 152, 110, 0.10)',
      glowB: 'rgba(71, 85, 105, 0.06)',
      cardBg: 'rgba(20, 20, 22, 0.035)',
      cardBorder: 'rgba(24, 24, 27, 0.12)',
      fg: '#16161a',
      secondary: '#4b4b55',
      muted: '#6e6e7a',
      accent: '#27272a',
      accentStrong: '#18181b',
      gridDot: 'rgba(24, 24, 27, 0.08)',
      barDim: 'rgba(39, 39, 42, 0.22)',
      barPeak: '#18181b',
      heatLevels: ['#e6e0d4', '#cfc7b8', '#9f9789', '#57534e', '#18181b'],
      swatch: '#ebe6dc'
    }),
    phosphor: Object.freeze({
      bgTop: '#07120c',
      bgBottom: '#0b1b12',
      glowA: 'rgba(34, 197, 94, 0.22)',
      glowB: 'rgba(16, 185, 129, 0.10)',
      cardBg: 'rgba(34, 197, 94, 0.06)',
      cardBorder: 'rgba(74, 222, 128, 0.22)',
      fg: '#e6ffef',
      secondary: '#93e5b3',
      muted: '#5aa678',
      accent: '#4ade80',
      accentStrong: '#86efac',
      gridDot: 'rgba(74, 222, 128, 0.10)',
      barDim: 'rgba(74, 222, 128, 0.26)',
      barPeak: '#86efac',
      heatLevels: ['#102619', '#14532d', '#15803d', '#22c55e', '#86efac'],
      swatch: '#22c55e'
    }),
    amber: Object.freeze({
      bgTop: '#14100b',
      bgBottom: '#1f170d',
      glowA: 'rgba(245, 158, 11, 0.22)',
      glowB: 'rgba(217, 119, 6, 0.12)',
      cardBg: 'rgba(245, 158, 11, 0.06)',
      cardBorder: 'rgba(251, 191, 36, 0.22)',
      fg: '#fff7e6',
      secondary: '#e5c58d',
      muted: '#a68857',
      accent: '#f59e0b',
      accentStrong: '#fcd34d',
      gridDot: 'rgba(251, 191, 36, 0.09)',
      barDim: 'rgba(245, 158, 11, 0.28)',
      barPeak: '#fcd34d',
      heatLevels: ['#261d12', '#6b4212', '#b4690e', '#f59e0b', '#fcd34d'],
      swatch: '#f59e0b'
    })
  });

  function resolveLangCode(lang) {
    const raw = String(lang || 'en').trim();
    if (!raw) return 'en';
    const low = raw.toLowerCase();
    if (low === 'zh-cn' || low === 'zh') return 'zh-CN';
    if (low === 'zh-tw' || low === 'zh-hk') return 'zh-TW';
    if (low === 'en' || low.startsWith('en-')) return 'en';
    return raw;
  }

  function getActivityV2Copy(lang) {
    const norm = resolveLangCode(lang);
    if (typeof globalThis !== 'undefined' && typeof globalThis.__AG_LOCALIZE_DICT__ === 'function') {
      return globalThis.__AG_LOCALIZE_DICT__(norm, ACTIVITY_V2_I18N, 'activityV2');
    }
    return ACTIVITY_V2_I18N[norm] || ACTIVITY_V2_I18N.en;
  }

  function fmtTpl(tpl, vars) {
    let out = String(tpl || '');
    if (!vars || typeof vars !== 'object') return out;
    for (const [k, v] of Object.entries(vars)) {
      out = out.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v ?? ''));
    }
    return out;
  }

  function safeNum(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function formatYmd(dt) {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseYmd(str) {
    const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function addDays(dt, delta) {
    return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate() + delta);
  }

  function getIsoMondayKey(dt) {
    const dow = (dt.getDay() + 6) % 7;
    return formatYmd(addDays(dt, -dow));
  }

  function formatCompactTok(n) {
    const v = Math.max(0, safeNum(n, 0));
    if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e8 ? 1 : 2).replace(/\.00$/, '')}M`;
    if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e5 ? 0 : 1).replace(/\.0$/, '')}K`;
    return String(Math.round(v));
  }

  function formatUsd(n) {
    const v = Math.max(0, safeNum(n, 0));
    if (v === 0) return '$0.00';
    if (v >= 1000) return `$${(v / 1000).toFixed(2)}K`;
    if (v >= 10) return `$${v.toFixed(1)}`;
    if (v >= 0.01) return `$${v.toFixed(2)}`;
    return `$${v.toFixed(3)}`;
  }

  function formatDurationShort(ms) {
    const v = Math.max(0, safeNum(ms, 0));
    if (v <= 0) return '--';
    const sec = Math.round(v / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    const remSec = sec % 60;
    if (min < 60) return remSec > 0 && min < 10 ? `${min}m ${remSec}s` : `${min}m`;
    const hr = Math.floor(min / 60);
    const remMin = min % 60;
    return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
  }

  function formatMonthShort(ym, lang) {
    const m = String(ym || '').match(/^(\d{4})-(\d{2})/);
    if (!m) return ym || '';
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, 1);
    try {
      return new Intl.DateTimeFormat(resolveLangCode(lang), { month: 'short' }).format(dt);
    } catch {
      const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return names[Number(m[2]) - 1] || m[2];
    }
  }

  function formatShortMonthDay(ymd, lang) {
    const dt = parseYmd(ymd);
    if (!dt) return ymd || '';
    try {
      return new Intl.DateTimeFormat(resolveLangCode(lang), { month: 'short', day: 'numeric' }).format(dt);
    } catch {
      return `${formatMonthShort(ymd, 'en')} ${dt.getDate()}`;
    }
  }

  function lookupModelRate(rawModel) {
    const s = String(rawModel || '').trim();
    for (const item of MODEL_RATE_TABLE) {
      if (item.match.test(s)) return item;
    }
    return { label: '', inPerM: 2.0, cachePerM: 0.2, outPerM: 10.0 };
  }

  function normalizeModelDisplayName(rawModel, modelMetaByKey) {
    const raw = String(rawModel || '').trim();
    if (!raw) return 'Other Model';
    const meta = modelMetaByKey && Object.hasOwn(modelMetaByKey, raw) ? modelMetaByKey[raw] : null;
    const candidate = String(meta?.displayName || meta?.variantLabel || meta?.modelLabel || meta?.label || raw).trim();
    const low = candidate.toLowerCase();
    if (low === '__unattributed__' || low === 'unattributed') return 'Other Model';
    const neonSMatch = candidate.match(/^gemini[-_\s]*4[-_\s]*neon[-_\s]*s(?:\b|[-_\s].*)/i);
    if (neonSMatch) return 'Gemini 4 Neon S';
    for (const item of MODEL_RATE_TABLE) {
      if (item.match.test(candidate)) return item.label;
    }
    return candidate
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\b(gemini|claude|gpt|deepseek|neon|hydrogen|carbon|argon|helium|flash|pro|opus|sonnet|haiku)\b/gi, (w) => {
        const lw = w.toLowerCase();
        if (lw === 'gpt') return 'GPT';
        return lw[0].toUpperCase() + lw.slice(1);
      });
  }

  function estimateTokensApiValue(inputTok, cacheWriteTok, cacheReadTok, outputTok, modelHint) {
    const rate = lookupModelRate(modelHint);
    const inp = Math.max(0, safeNum(inputTok, 0));
    const cw = Math.max(0, safeNum(cacheWriteTok, 0));
    const cr = Math.max(0, safeNum(cacheReadTok, 0));
    const out = Math.max(0, safeNum(outputTok, 0));
    const actualCost = (inp / 1e6) * rate.inPerM
      + (cw / 1e6) * (rate.inPerM * 1.25)
      + (cr / 1e6) * rate.cachePerM
      + (out / 1e6) * rate.outPerM;
    const savedUsd = (cr / 1e6) * Math.max(0, rate.inPerM - rate.cachePerM);
    const listEquivalentUsd = actualCost + savedUsd;
    return {
      actualCostUSD: actualCost,
      savedUSD: savedUsd,
      listValueUSD: listEquivalentUsd
    };
  }

  function classifySurface(raw) {
    if (!raw || typeof raw !== 'object') return 'desktop';
    if (raw.externalModel || raw.group === 'external' || raw.isCustomProxy) return 'proxy';
    const s = String(raw.surface || raw.source || raw.clientSurface || '').trim().toLowerCase();
    if (s === 'proxy' || s === 'custom_proxy' || s === 'custom-proxy' || s === 'external') return 'proxy';
    if (s === 'ide' || s === 'vscode' || s === 'vs-code' || s === 'cursor') return 'ide';
    if (s === 'cli' || s === 'terminal' || s === 'agy-cli') return 'cli';
    return 'desktop';
  }

  function extractWorkflowTags(sess, sessLogs) {
    const tags = new Set();
    const tools = Array.isArray(sess?.toolNames) ? sess.toolNames.map((x) => String(x || '').toLowerCase()) : [];
    const skills = Array.isArray(sess?.skillNames) ? sess.skillNames.map((x) => String(x || '').toLowerCase()) : [];
    const cmds = Array.isArray(sess?.commandPrograms) ? sess.commandPrograms.map((x) => String(x || '').toLowerCase()) : [];
    const subTypes = Array.isArray(sess?.subagentTypes) ? sess.subagentTypes.map((x) => String(x || '').toLowerCase()) : [];
    const allNames = tools.concat(skills, cmds, subTypes);
    const hasSub = Boolean(
      sess?.agentRole === 'subagent'
      || sess?.parentCascadeId
      || safeNum(sess?.subagentCount, 0) > 0
      || safeNum(sess?.subagentCalls, 0) > 0
      || (Array.isArray(sessLogs) && sessLogs.some((l) => l && (l.agentRole === 'subagent' || l.subagentType)))
      || allNames.some((n) => /subagent|delegate_task|invoke_subagent/.test(n))
    );
    if (hasSub) tags.add('subagents');
    if (
      skills.length > 0
      || allNames.some((n) => /workflow|run_workflow|schedule|pipeline/.test(n))
      || (Array.isArray(sess?.workflowTags) && sess.workflowTags.includes('workflows'))
    ) {
      tags.add('workflows');
    }
    if (
      allNames.some((n) => /browser|playwright|puppeteer|devtools|preview_|navigate_page|screenshot|click_element/.test(n))
      || (Array.isArray(sess?.workflowTags) && sess.workflowTags.includes('browser'))
    ) {
      tags.add('browser');
    }
    if (
      allNames.some((n) => /^mcp|mcp_|__|call_mcp|list_resources|read_resource|plugin/.test(n))
      || (Array.isArray(sess?.workflowTags) && sess.workflowTags.includes('mcp'))
    ) {
      tags.add('mcp');
    }
    if (
      allNames.some((n) => /swarm|coordinator|teamwork|send_message/.test(n))
      || (Array.isArray(sess?.workflowTags) && sess.workflowTags.includes('swarm'))
    ) {
      tags.add('swarm');
    }
    if (
      allNames.some((n) => /rehydrate|compact|silent_turn_nudge|empty_response_guard/.test(n))
      || safeNum(sess?.rehydrateCount, 0) > 0
      || (Array.isArray(sess?.workflowTags) && sess.workflowTags.includes('rehydrate'))
    ) {
      tags.add('rehydrate');
    }
    return tags;
  }

  function resolveAccountMatches(scope, itemScopeKeys, itemScope, isExternal) {
    const norm = String(scope || 'all').trim().toLowerCase();
    if (!norm || norm === 'all') return true;
    if (norm === 'external') return Boolean(isExternal || String(itemScope || '').trim().toLowerCase() === 'external');
    if (Array.isArray(itemScopeKeys) && itemScopeKeys.length > 0) {
      return itemScopeKeys.some((k) => String(k || '').trim().toLowerCase() === norm);
    }
    if (itemScope) {
      return String(itemScope).trim().toLowerCase() === norm;
    }
    return norm === 'unattributed';
  }

  function extractLogTimestampMs(rec) {
    if (!rec || typeof rec !== 'object') return 0;
    const direct = safeNum(rec.timestamp ?? rec.ts ?? rec.updatedAt ?? rec.createdAt, 0);
    if (direct > 1e11) return direct;
    if (direct > 1e9) return direct * 1000;
    const iso = rec.created_at || rec.createdAtIso || '';
    if (iso) {
      const parsed = Date.parse(iso);
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }

  function extractLogDateKey(rec, fallbackToday) {
    if (rec && typeof rec.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rec.date)) return rec.date;
    const ts = extractLogTimestampMs(rec);
    if (ts > 0) return formatYmd(new Date(ts));
    return fallbackToday;
  }

  function computeStreaks(activeDayKeys, todayStr) {
    const sorted = Array.from(new Set(activeDayKeys.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort();
    let bestDays = 0;
    let run = 0;
    let prev = null;
    for (const dk of sorted) {
      const dt = parseYmd(dk);
      if (!dt) continue;
      if (prev) {
        const diff = Math.round((dt.getTime() - prev.getTime()) / 86400000);
        run = diff === 1 ? run + 1 : 1;
      } else {
        run = 1;
      }
      if (run > bestDays) bestDays = run;
      prev = dt;
    }
    const activeSet = new Set(sorted);
    const todayDt = parseYmd(todayStr) || new Date();
    const yestStr = formatYmd(addDays(todayDt, -1));
    let curDt = activeSet.has(todayStr) ? todayDt : (activeSet.has(yestStr) ? addDays(todayDt, -1) : null);
    let currentDays = 0;
    while (curDt) {
      const k = formatYmd(curDt);
      if (!activeSet.has(k)) break;
      currentDays += 1;
      curDt = addDays(curDt, -1);
    }

    const weekCounts = new Map();
    for (const dk of sorted) {
      const dt = parseYmd(dk);
      if (!dt) continue;
      const mon = getIsoMondayKey(dt);
      weekCounts.set(mon, (weekCounts.get(mon) || 0) + 1);
    }
    const thisMon = getIsoMondayKey(todayDt);
    const lastMon = getIsoMondayKey(addDays(todayDt, -7));
    let startMonDt = (weekCounts.get(thisMon) || 0) >= 3
      ? parseYmd(thisMon)
      : ((weekCounts.get(lastMon) || 0) >= 3 ? parseYmd(lastMon) : null);
    let tolerantWeeks = 0;
    while (startMonDt) {
      const mk = formatYmd(startMonDt);
      if ((weekCounts.get(mk) || 0) < 3) break;
      tolerantWeeks += 1;
      startMonDt = addDays(startMonDt, -7);
    }
    let bestTolerantWeeks = 0;
    const qualWeeks = Array.from(weekCounts.entries())
      .filter(([, cnt]) => cnt >= 3)
      .map(([mk]) => mk)
      .sort();
    let wRun = 0;
    let prevW = null;
    for (const mk of qualWeeks) {
      const dt = parseYmd(mk);
      if (!dt) continue;
      if (prevW) {
        const diff = Math.round((dt.getTime() - prevW.getTime()) / 86400000);
        wRun = diff === 7 ? wRun + 1 : 1;
      } else {
        wRun = 1;
      }
      if (wRun > bestTolerantWeeks) bestTolerantWeeks = wRun;
      prevW = dt;
    }

    return {
      currentDays,
      bestDays,
      tolerantWeeks,
      bestTolerantWeeks
    };
  }

  function findPeak3hWindow(hourlyValues) {
    const arr = Array.isArray(hourlyValues) && hourlyValues.length === 24 ? hourlyValues : new Array(24).fill(0);
    const total = arr.reduce((s, v) => s + safeNum(v, 0), 0);
    if (!(total > 0)) {
      return { hasPeak: false, startHour: 0, endHour: 3, hours: [], sharePct: 0 };
    }
    let bestStart = 0;
    let bestSum = -1;
    for (let h = 0; h < 24; h += 1) {
      const sum3 = safeNum(arr[h], 0) + safeNum(arr[(h + 1) % 24], 0) + safeNum(arr[(h + 2) % 24], 0);
      if (sum3 > bestSum) {
        bestSum = sum3;
        bestStart = h;
      }
    }
    return {
      hasPeak: true,
      startHour: bestStart,
      endHour: (bestStart + 3) % 24,
      hours: [bestStart, (bestStart + 1) % 24, (bestStart + 2) % 24],
      sharePct: Math.round((bestSum / total) * 100)
    };
  }

  function computeActivityV2Snapshot(ledger, opts = {}) {
    const lang = resolveLangCode(opts.lang || 'en');
    const copy = getActivityV2Copy(lang);
    const windowKey = WINDOW_KEYS.includes(opts.windowKey) ? opts.windowKey : '1Y';
    const metric = METRIC_KEYS.includes(opts.metric) ? opts.metric : 'tokens';
    const accountScope = String(opts.accountScope || 'all').trim() || 'all';
    const crossFilter = opts.crossFilter && opts.crossFilter.dimension && opts.crossFilter.key
      ? { dimension: String(opts.crossFilter.dimension), key: String(opts.crossFilter.key), label: String(opts.crossFilter.label || opts.crossFilter.key) }
      : null;

    const todayStr = String(opts.todayStr || ledger?.todayStr || formatYmd(new Date()));
    const todayDt = parseYmd(todayStr) || new Date();
    const windowDays = windowKey === '1Y' ? 364 : (windowKey === '90D' ? 90 : (windowKey === '30D' ? 30 : 7));
    const windowStartDt = addDays(todayDt, -(windowDays - 1));
    const windowStartStr = formatYmd(windowStartDt);

    let selStart = opts.selectedRange && /^\d{4}-\d{2}-\d{2}$/.test(String(opts.selectedRange.startDate || ''))
      ? String(opts.selectedRange.startDate)
      : '';
    let selEnd = opts.selectedRange && /^\d{4}-\d{2}-\d{2}$/.test(String(opts.selectedRange.endDate || ''))
      ? String(opts.selectedRange.endDate)
      : '';
    if (selStart && !selEnd) selEnd = selStart;
    if (selEnd && !selStart) selStart = selEnd;
    if (selStart && selEnd && selStart > selEnd) {
      const tmp = selStart;
      selStart = selEnd;
      selEnd = tmp;
    }
    const activeStartStr = selStart || windowStartStr;
    const activeEndStr = selEnd || todayStr;
    const activeStartDt = parseYmd(activeStartStr) || windowStartDt;
    const activeEndDt = parseYmd(activeEndStr) || todayDt;
    const activeSpanDays = Math.max(1, Math.round((activeEndDt.getTime() - activeStartDt.getTime()) / 86400000) + 1);
    const prevEndDt = addDays(activeStartDt, -1);
    const prevStartDt = addDays(prevEndDt, -(activeSpanDays - 1));
    const prevStartStr = formatYmd(prevStartDt);
    const prevEndStr = formatYmd(prevEndDt);

    const modelMetaByKey = ledger?.modelMetaByKey || {};
    const rawLogs = Array.isArray(ledger?.recentRequestLogs) ? ledger.recentRequestLogs : [];
    const rawSessions = Array.isArray(ledger?.sessions) ? ledger.sessions : [];
    const rawDaily = ledger?.allDailyMap || {};
    const rawDailyModels = ledger?.dailyModelMap || {};
    const rawSpeeds = Array.isArray(ledger?.speedRecords) ? ledger.speedRecords : [];

    const scopedLogs = rawLogs.filter((l) => l && resolveAccountMatches(accountScope, null, l.accountScopeKey, l.externalModel));
    const scopedSessions = rawSessions.filter((s) => s && resolveAccountMatches(accountScope, s.accountScopeKeys, s.accountScopeKey, s.externalModel));

    const logsBySession = new Map();
    for (const l of scopedLogs) {
      const cid = String(l.cascadeId || l.sessionId || '').trim().toLowerCase();
      if (!cid) continue;
      let list = logsBySession.get(cid);
      if (!list) {
        list = [];
        logsBySession.set(cid, list);
      }
      list.push(l);
    }

    const enrichedSessions = scopedSessions.map((s) => {
      const cidLower = String(s.cascadeId || s.sessionId || '').trim().toLowerCase();
      const sLogs = logsBySession.get(cidLower) || [];
      const surface = classifySurface(s);
      const modelName = normalizeModelDisplayName(s.modelLabel || s.model || sLogs[0]?.modelLabel || sLogs[0]?.model || '', modelMetaByKey);
      const wfTags = extractWorkflowTags(s, sLogs);
      const inp = safeNum(s.inputTokens, 0);
      const cw = safeNum(s.cacheWriteTokens ?? s.cacheCreationTokens, 0);
      const cr = safeNum(s.cacheReadTokens, 0);
      const out = safeNum(s.outputTokens, 0);
      const tot = Math.max(safeNum(s.totalTokens, 0), inp + cw + cr + out);
      const est = estimateTokensApiValue(inp, cw, cr, out, s.modelLabel || s.model || modelName);
      const costUSD = safeNum(s.costUSD, 0) > 0 ? safeNum(s.costUSD, 0) : est.actualCostUSD;
      const savedUSD = est.savedUSD;
      const apiValueUSD = Math.max(costUSD + savedUSD, est.listValueUSD);
      const isSubagentSession = Boolean(s.agentRole === 'subagent' || s.parentCascadeId);
      const derivedSubCount = Math.max(
        safeNum(s.subagentCount, 0),
        safeNum(s.subagentCalls, 0),
        sLogs.filter((l) => l.agentRole === 'subagent' || l.subagentType).length
      );
      const workspaceName = String(s.workspaceTag || s.project || '').trim();
      const startMs = safeNum(s.createdAt, 0);
      const endMs = safeNum(s.updatedAt, 0);
      const spanRunMs = (startMs > 0 && endMs > startMs && (endMs - startMs) <= 8 * 3600000)
        ? (endMs - startMs)
        : 0;
      const runMs = Math.max(safeNum(s.durationMs, 0), spanRunMs);
      const dayKeys = Array.isArray(s.dayKeys) && s.dayKeys.length > 0
        ? s.dayKeys.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        : (s.date && /^\d{4}-\d{2}-\d{2}$/.test(s.date) ? [s.date] : []);
      const primaryDate = dayKeys[dayKeys.length - 1] || (s.date || todayStr);
      return {
        raw: s,
        cidLower,
        date: primaryDate,
        dayKeys: dayKeys.length ? dayKeys : [primaryDate],
        surface,
        modelName,
        wfTags,
        isSubagentSession,
        derivedSubCount,
        workspaceName,
        tokens: tot,
        inputTokens: inp,
        cacheWriteTokens: cw,
        cacheReadTokens: cr,
        outputTokens: out,
        costUSD,
        savedUSD,
        apiValueUSD,
        callCount: Math.max(1, safeNum(s.callCount, sLogs.length || 1)),
        runMs,
        logs: sLogs
      };
    });

    const sessionByCid = new Map();
    for (const es of enrichedSessions) {
      if (es.cidLower) sessionByCid.set(es.cidLower, es);
    }

    const sessionMatchesCross = (es) => {
      if (!crossFilter) return true;
      if (crossFilter.dimension === 'surface') return es.surface === crossFilter.key;
      if (crossFilter.dimension === 'model') return es.modelName === crossFilter.key;
      if (crossFilter.dimension === 'workflow') return es.wfTags.has(crossFilter.key);
      return true;
    };

    const logMatchesCross = (l) => {
      if (!crossFilter) return true;
      const cidLower = String(l.cascadeId || l.sessionId || '').trim().toLowerCase();
      const linkedSess = cidLower ? sessionByCid.get(cidLower) : null;
      if (crossFilter.dimension === 'surface') return classifySurface(l) === crossFilter.key;
      if (crossFilter.dimension === 'model') {
        const mn = normalizeModelDisplayName(l.modelLabel || l.model || '', modelMetaByKey);
        return mn === crossFilter.key;
      }
      if (crossFilter.dimension === 'workflow') {
        if (linkedSess) return linkedSess.wfTags.has(crossFilter.key);
        if (crossFilter.key === 'subagents') return Boolean(l.agentRole === 'subagent' || l.subagentType);
        return false;
      }
      return true;
    };

    const dailyAggMap = Object.create(null);
    const ensureDay = (dk) => {
      if (!Object.hasOwn(dailyAggMap, dk)) {
        dailyAggMap[dk] = {
          date: dk,
          tokens: 0,
          input: 0,
          cacheWrite: 0,
          cache: 0,
          output: 0,
          calls: 0,
          sessions: 0,
          valueUSD: 0,
          savedUSD: 0,
          costUSD: 0,
          sessionSet: new Set()
        };
      }
      return dailyAggMap[dk];
    };

    if (!crossFilter) {
      for (const [dk, rec] of Object.entries(rawDaily)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !rec) continue;
        const d = ensureDay(dk);
        const inp = safeNum(rec.input, 0);
        const cw = safeNum(rec.cacheWrite ?? rec.cacheCreation, 0);
        const cr = safeNum(rec.cache, 0);
        const out = safeNum(rec.output, 0);
        const tot = Math.max(safeNum(rec.total ?? rec.tokens, 0), inp + cw + cr + out);
        const est = estimateTokensApiValue(inp, cw, cr, out, '');
        const cUsd = safeNum(rec.costUSD, 0) > 0 ? safeNum(rec.costUSD, 0) : est.actualCostUSD;
        d.tokens = tot;
        d.input = inp;
        d.cacheWrite = cw;
        d.cache = cr;
        d.output = out;
        d.calls = safeNum(rec.calls ?? rec.steps, 0);
        d.sessions = safeNum(rec.sessions, 0);
        d.costUSD = cUsd;
        d.savedUSD = est.savedUSD;
        d.valueUSD = Math.max(cUsd + est.savedUSD, est.listValueUSD);
      }
      for (const es of enrichedSessions) {
        for (const dk of es.dayKeys) {
          const d = ensureDay(dk);
          if (es.cidLower) d.sessionSet.add(es.cidLower);
          if (d.tokens === 0 && es.tokens > 0 && es.dayKeys.length === 1) {
            d.tokens += es.tokens;
            d.input += es.inputTokens;
            d.cacheWrite += es.cacheWriteTokens;
            d.cache += es.cacheReadTokens;
            d.output += es.outputTokens;
            d.costUSD += es.costUSD;
            d.savedUSD += es.savedUSD;
            d.valueUSD += es.apiValueUSD;
            d.calls += es.callCount;
          }
        }
      }
      for (const d of Object.values(dailyAggMap)) {
        if (d.sessionSet.size > d.sessions) d.sessions = d.sessionSet.size;
        if (d.tokens > 0 && d.sessions === 0) d.sessions = 1;
      }
    } else if (crossFilter.dimension === 'model' && Object.keys(rawDailyModels).length > 0) {
      for (const [dk, dayModels] of Object.entries(rawDailyModels)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dk) || !dayModels || typeof dayModels !== 'object') continue;
        for (const [mk, rec] of Object.entries(dayModels)) {
          if (!rec || typeof rec !== 'object') continue;
          const mLabel = normalizeModelDisplayName(mk, modelMetaByKey);
          if (mLabel !== crossFilter.key) continue;
          const d = ensureDay(dk);
          const inp = safeNum(rec.input, 0);
          const cw = safeNum(rec.cacheWrite ?? rec.cacheCreation, 0);
          const cr = safeNum(rec.cache, 0);
          const out = safeNum(rec.output, 0);
          const tot = Math.max(safeNum(rec.total, 0), inp + cw + cr + out);
          const est = estimateTokensApiValue(inp, cw, cr, out, mk);
          d.tokens += tot;
          d.input += inp;
          d.cacheWrite += cw;
          d.cache += cr;
          d.output += out;
          d.calls += Math.max(1, safeNum(rec.calls ?? rec.steps, 1));
          d.costUSD += est.actualCostUSD;
          d.savedUSD += est.savedUSD;
          d.valueUSD += est.listValueUSD;
        }
      }
      for (const es of enrichedSessions) {
        if (!sessionMatchesCross(es)) continue;
        for (const dk of es.dayKeys) {
          const d = ensureDay(dk);
          if (es.cidLower) d.sessionSet.add(es.cidLower);
          if (d.tokens === 0 && es.tokens > 0 && es.dayKeys.length === 1) {
            d.tokens += es.tokens;
            d.input += es.inputTokens;
            d.cacheWrite += es.cacheWriteTokens;
            d.cache += es.cacheReadTokens;
            d.output += es.outputTokens;
            d.costUSD += es.costUSD;
            d.savedUSD += es.savedUSD;
            d.valueUSD += es.apiValueUSD;
            d.calls += es.callCount;
          }
        }
      }
      for (const d of Object.values(dailyAggMap)) {
        d.sessions = d.sessionSet.size || (d.tokens > 0 ? 1 : 0);
      }
    } else {
      for (const es of enrichedSessions) {
        if (!sessionMatchesCross(es)) continue;
        const shareDiv = Math.max(1, es.dayKeys.length);
        for (const dk of es.dayKeys) {
          const d = ensureDay(dk);
          if (es.cidLower) d.sessionSet.add(es.cidLower);
          d.tokens += Math.round(es.tokens / shareDiv);
          d.input += Math.round(es.inputTokens / shareDiv);
          d.cacheWrite += Math.round(es.cacheWriteTokens / shareDiv);
          d.cache += Math.round(es.cacheReadTokens / shareDiv);
          d.output += Math.round(es.outputTokens / shareDiv);
          d.costUSD += es.costUSD / shareDiv;
          d.savedUSD += es.savedUSD / shareDiv;
          d.valueUSD += es.apiValueUSD / shareDiv;
          d.calls += Math.max(1, Math.round(es.callCount / shareDiv));
        }
      }
      for (const l of scopedLogs) {
        if (!logMatchesCross(l)) continue;
        const dk = extractLogDateKey(l, todayStr);
        const d = ensureDay(dk);
        const cidLower = String(l.cascadeId || l.sessionId || '').trim().toLowerCase();
        if (cidLower && sessionByCid.has(cidLower)) continue;
        if (cidLower) d.sessionSet.add(cidLower);
        const inp = safeNum(l.inputTokens ?? l.input, 0);
        const cw = safeNum(l.cacheCreationInputTokens ?? l.cacheWriteTokens, 0);
        const cr = safeNum(l.cacheReadTokens ?? l.cache, 0);
        const out = safeNum(l.outputTokens ?? l.output, 0);
        const tot = Math.max(safeNum(l.totalTokens ?? l.total, 0), inp + cw + cr + out);
        const est = estimateTokensApiValue(inp, cw, cr, out, l.modelLabel || l.model || '');
        d.tokens += tot;
        d.input += inp;
        d.cacheWrite += cw;
        d.cache += cr;
        d.output += out;
        d.costUSD += safeNum(l.costUSD, 0) > 0 ? safeNum(l.costUSD, 0) : est.actualCostUSD;
        d.savedUSD += est.savedUSD;
        d.valueUSD += Math.max(safeNum(l.costUSD, 0) + est.savedUSD, est.listValueUSD);
        d.calls += 1;
      }
      for (const d of Object.values(dailyAggMap)) {
        d.sessions = d.sessionSet.size || (d.tokens > 0 ? 1 : 0);
      }
    }

    const metricValueOf = (d) => {
      if (!d) return 0;
      if (metric === 'sessions') return safeNum(d.sessions, 0);
      if (metric === 'value') return safeNum(d.valueUSD, 0);
      return safeNum(d.tokens, 0);
    };

    const windowSeries = [];
    for (let i = 0; i < windowDays; i += 1) {
      const dt = addDays(windowStartDt, i);
      const dk = formatYmd(dt);
      const d = Object.hasOwn(dailyAggMap, dk) ? dailyAggMap[dk] : null;
      const val = metricValueOf(d);
      const inSelected = !selStart || (dk >= activeStartStr && dk <= activeEndStr);
      windowSeries.push({
        date: dk,
        tokens: d ? d.tokens : 0,
        sessions: d ? d.sessions : 0,
        valueUSD: d ? d.valueUSD : 0,
        savedUSD: d ? d.savedUSD : 0,
        calls: d ? d.calls : 0,
        value: val,
        inSelected,
        level: 0
      });
    }

    const positiveVals = windowSeries.map((x) => x.value).filter((v) => v > 0).sort((a, b) => a - b);
    const maxSeriesVal = positiveVals.length ? positiveVals[positiveVals.length - 1] : 0;
    const q1 = positiveVals.length ? positiveVals[Math.floor(positiveVals.length * 0.25)] : 0;
    const q2 = positiveVals.length ? positiveVals[Math.floor(positiveVals.length * 0.50)] : 0;
    const q3 = positiveVals.length ? positiveVals[Math.floor(positiveVals.length * 0.78)] : 0;
    for (const pt of windowSeries) {
      if (!(pt.value > 0)) pt.level = 0;
      else if (pt.value <= q1) pt.level = 1;
      else if (pt.value <= q2) pt.level = 2;
      else if (pt.value <= q3) pt.level = 3;
      else pt.level = 4;
    }

    const heatmapWeeks = [];
    if (windowKey === '1Y') {
      const firstDt = parseYmd(windowSeries[0].date) || windowStartDt;
      const startDow = (firstDt.getDay() + 6) % 7;
      const gridStart = addDays(firstDt, -startDow);
      const seriesMap = new Map(windowSeries.map((pt) => [pt.date, pt]));
      const totalGridDays = Math.ceil((Math.round((todayDt.getTime() - gridStart.getTime()) / 86400000) + 1) / 7) * 7;
      const weekCount = Math.min(54, Math.max(52, Math.ceil(totalGridDays / 7)));
      for (let w = 0; w < weekCount; w += 1) {
        const days = [];
        for (let dIdx = 0; dIdx < 7; dIdx += 1) {
          const dt = addDays(gridStart, w * 7 + dIdx);
          const dk = formatYmd(dt);
          const isFuture = dk > todayStr;
          const pt = seriesMap.get(dk);
          days.push({
            date: dk,
            value: pt ? pt.value : 0,
            tokens: pt ? pt.tokens : 0,
            sessions: pt ? pt.sessions : 0,
            valueUSD: pt ? pt.valueUSD : 0,
            level: pt ? pt.level : 0,
            inRange: Boolean(pt),
            inSelected: pt ? pt.inSelected : false,
            isFuture
          });
        }
        heatmapWeeks.push({
          weekIndex: w,
          startDate: days[0].date,
          endDate: days[6].date,
          days
        });
      }
    }

    const summarizePeriod = (startKey, endKey) => {
      let activeDays = 0;
      let tokens = 0;
      let input = 0;
      let cacheWrite = 0;
      let cacheRead = 0;
      let output = 0;
      let valueUSD = 0;
      let savedUSD = 0;
      let costUSD = 0;
      let calls = 0;
      let daySessions = 0;
      const activeDateList = [];
      for (const [dk, d] of Object.entries(dailyAggMap)) {
        if (dk < startKey || dk > endKey) continue;
        if (d.tokens > 0 || d.sessions > 0) {
          activeDays += 1;
          activeDateList.push(dk);
        }
        tokens += d.tokens;
        input += d.input;
        cacheWrite += d.cacheWrite;
        cacheRead += d.cache;
        output += d.output;
        valueUSD += d.valueUSD;
        savedUSD += d.savedUSD;
        costUSD += d.costUSD;
        calls += d.calls;
        daySessions += d.sessions;
      }
      const periodSessions = enrichedSessions.filter((es) => (
        sessionMatchesCross(es)
        && es.dayKeys.some((dk) => dk >= startKey && dk <= endKey)
      ));
      let mainSessionCount = 0;
      let subagentCount = 0;
      for (const es of periodSessions) {
        if (es.isSubagentSession) {
          subagentCount += 1;
        } else {
          mainSessionCount += 1;
          subagentCount += es.derivedSubCount;
        }
      }
      if (mainSessionCount === 0 && daySessions > 0) {
        mainSessionCount = daySessions;
      }
      const periodLogs = scopedLogs.filter((l) => {
        const dk = extractLogDateKey(l, todayStr);
        return dk >= startKey && dk <= endKey && logMatchesCross(l);
      });
      if (subagentCount === 0) {
        subagentCount = periodLogs.filter((l) => l.agentRole === 'subagent' || l.subagentType).length;
      }
      const cacheDenom = input + cacheWrite + cacheRead;
      const cacheHitPct = cacheDenom > 0 ? Number(((cacheRead / cacheDenom) * 100).toFixed(1)) : 0;
      return {
        activeDays,
        activeDateList,
        tokens,
        input,
        cacheWrite,
        cacheRead,
        output,
        valueUSD,
        savedUSD,
        costUSD,
        calls,
        mainSessions: mainSessionCount,
        subagents: subagentCount,
        cacheHitPct,
        sessions: periodSessions,
        logs: periodLogs
      };
    };

    const cur = summarizePeriod(activeStartStr, activeEndStr);
    const prev = summarizePeriod(prevStartStr, prevEndStr);

    const allActiveDates = Object.entries(dailyAggMap)
      .filter(([, d]) => d.tokens > 0 || d.sessions > 0)
      .map(([dk]) => dk)
      .sort();
    const firstActiveDate = allActiveDates[0] || ledger?.firstUseDate || '';
    const streaks = computeStreaks(allActiveDates, activeEndStr);
    const spanWeeks = Math.max(1, activeSpanDays / 7);
    const avgDaysPerWeek = Number((cur.activeDays / spanWeeks).toFixed(1));

    const pctDelta = (curVal, prevVal) => {
      if (!(prevVal > 0)) return null;
      return Math.round(((curVal - prevVal) / prevVal) * 100);
    };
    const daysDelta = (prev.activeDays > 0 || prev.tokens > 0) ? (cur.activeDays - prev.activeDays) : null;
    const sessionsDeltaPct = pctDelta(cur.mainSessions, prev.mainSessions);
    const tokensDeltaPct = pctDelta(cur.tokens, prev.tokens);
    const valueDeltaPct = pctDelta(cur.valueUSD, prev.valueUSD);

    let warmHits = 0;
    let coldStarts = 0;
    let coldInputTokens = 0;
    let totalTransitionInput = 0;
    let transitionSamples = 0;

    for (const es of cur.sessions) {
      warmHits += safeNum(es.raw?.warmCacheHits, 0);
      coldStarts += safeNum(es.raw?.coldStartCalls, 0);
      coldInputTokens += safeNum(es.raw?.coldStartInputTokens, 0);
      transitionSamples += safeNum(es.raw?.cacheEligibleTransitions, 0);
    }

    if (transitionSamples === 0 && cur.logs.length > 1) {
      const grouped = new Map();
      for (const l of cur.logs) {
        const cid = String(l.cascadeId || l.sessionId || 'default').toLowerCase();
        const ts = extractLogTimestampMs(l);
        if (!(ts > 0)) continue;
        let arr = grouped.get(cid);
        if (!arr) {
          arr = [];
          grouped.set(cid, arr);
        }
        arr.push({ l, ts });
      }
      for (const arr of grouped.values()) {
        arr.sort((a, b) => a.ts - b.ts);
        for (let i = 1; i < arr.length; i += 1) {
          const gapMs = arr[i].ts - arr[i - 1].ts;
          if (!(gapMs > 0)) continue;
          const l = arr[i].l;
          const inp = safeNum(l.inputTokens ?? l.input, 0);
          const cw = safeNum(l.cacheCreationInputTokens ?? l.cacheWriteTokens, 0);
          const cr = safeNum(l.cacheReadTokens ?? l.cache, 0);
          const freshIn = inp + cw;
          transitionSamples += 1;
          totalTransitionInput += freshIn + cr;
          if (gapMs <= WARM_CACHE_TTL_MS && cr > 0) {
            warmHits += 1;
          } else if (gapMs > WARM_CACHE_TTL_MS && freshIn > 0) {
            coldStarts += 1;
            coldInputTokens += freshIn;
          } else if (cr > 0) {
            warmHits += 1;
          } else {
            coldStarts += 1;
            coldInputTokens += freshIn;
          }
        }
      }
    }

    const warmMeasured = transitionSamples > 0;
    const warmRatePct = warmMeasured
      ? Math.round((warmHits / Math.max(1, warmHits + coldStarts)) * 100)
      : Math.round(cur.cacheHitPct);
    const coldLossPct = warmMeasured
      ? (totalTransitionInput > 0 && coldInputTokens > 0
        ? Math.min(100, Math.round((coldInputTokens / totalTransitionInput) * 100))
        : Math.max(0, 100 - warmRatePct))
      : Math.max(0, 100 - Math.round(cur.cacheHitPct));

    const rangeSessionsAll = enrichedSessions.filter((es) => es.dayKeys.some((dk) => dk >= activeStartStr && dk <= activeEndStr));
    const rangeLogsAll = scopedLogs.filter((l) => {
      const dk = extractLogDateKey(l, todayStr);
      return dk >= activeStartStr && dk <= activeEndStr;
    });

    const surfaceLabels = {
      desktop: copy.surfaceDesktop,
      ide: copy.surfaceIde,
      cli: copy.surfaceCli,
      proxy: copy.surfaceProxy
    };
    const surfaceMap = new Map();
    const ingestSurface = (key, sCount, tok, valUsd, calls) => {
      const prevS = surfaceMap.get(key) || { key, label: surfaceLabels[key] || key, sessions: 0, tokens: 0, valueUSD: 0, calls: 0 };
      prevS.sessions += sCount;
      prevS.tokens += tok;
      prevS.valueUSD += valUsd;
      prevS.calls += calls;
      surfaceMap.set(key, prevS);
    };
    for (const es of rangeSessionsAll) {
      ingestSurface(es.surface, 1, es.tokens, es.apiValueUSD, es.callCount);
    }
    if (surfaceMap.size === 0) {
      const dTok = safeNum(ledger?.sourceSplit?.desktopTokens, 0);
      const cTok = safeNum(ledger?.sourceSplit?.cliTokens, 0);
      if (dTok > 0) ingestSurface('desktop', Math.max(1, cur.mainSessions), dTok, cur.valueUSD * (dTok / Math.max(1, dTok + cTok)), Math.max(1, cur.calls));
      if (cTok > 0) ingestSurface('cli', 1, cTok, cur.valueUSD * (cTok / Math.max(1, dTok + cTok)), 1);
      if (surfaceMap.size === 0 && cur.tokens > 0) {
        ingestSurface('desktop', Math.max(1, cur.mainSessions), cur.tokens, cur.valueUSD, Math.max(1, cur.calls));
      }
    }
    const pickRowScore = (item) => (metric === 'sessions' ? item.sessions : (metric === 'value' ? item.valueUSD : item.tokens));
    const surfaceRowsRaw = Array.from(surfaceMap.values()).filter((x) => x.tokens > 0 || x.sessions > 0);
    const surfaceTotalScore = Math.max(1e-9, surfaceRowsRaw.reduce((s, x) => s + pickRowScore(x), 0));
    const surfacesRows = surfaceRowsRaw
      .map((x) => ({
        ...x,
        score: pickRowScore(x),
        sharePct: Math.round((pickRowScore(x) / surfaceTotalScore) * 100)
      }))
      .sort((a, b) => b.score - a.score);

    const modelMap = new Map();
    const ingestModel = (name, calls, sessions, tok, inp, cw, cr, out, valUsd) => {
      const prevM = modelMap.get(name) || {
        key: name,
        label: name,
        calls: 0,
        sessions: 0,
        tokens: 0,
        input: 0,
        cacheWrite: 0,
        cacheRead: 0,
        output: 0,
        valueUSD: 0
      };
      prevM.calls += calls;
      prevM.sessions += sessions;
      prevM.tokens += tok;
      prevM.input += inp;
      prevM.cacheWrite += cw;
      prevM.cacheRead += cr;
      prevM.output += out;
      prevM.valueUSD += valUsd;
      modelMap.set(name, prevM);
    };
    let hasDailyModelHits = false;
    for (const [dk, dayModels] of Object.entries(rawDailyModels)) {
      if (dk < activeStartStr || dk > activeEndStr || !dayModels || typeof dayModels !== 'object') continue;
      for (const [mk, rec] of Object.entries(dayModels)) {
        if (!rec || typeof rec !== 'object') continue;
        const mLabel = normalizeModelDisplayName(mk, modelMetaByKey);
        const inp = safeNum(rec.input, 0);
        const cw = safeNum(rec.cacheWrite ?? rec.cacheCreation, 0);
        const cr = safeNum(rec.cache, 0);
        const out = safeNum(rec.output, 0);
        const tot = Math.max(safeNum(rec.total, 0), inp + cw + cr + out);
        if (!(tot > 0)) continue;
        hasDailyModelHits = true;
        const est = estimateTokensApiValue(inp, cw, cr, out, mk);
        const cCnt = Math.max(1, safeNum(rec.calls ?? rec.steps, 1));
        ingestModel(mLabel, cCnt, 0, tot, inp, cw, cr, out, est.listValueUSD);
      }
    }
    if (!hasDailyModelHits) {
      for (const es of rangeSessionsAll) {
        ingestModel(es.modelName, es.callCount, 1, es.tokens, es.inputTokens, es.cacheWriteTokens, es.cacheReadTokens, es.outputTokens, es.apiValueUSD);
      }
      if (modelMap.size === 0) {
        for (const l of rangeLogsAll) {
          const mLabel = normalizeModelDisplayName(l.modelLabel || l.model || '', modelMetaByKey);
          const inp = safeNum(l.inputTokens ?? l.input, 0);
          const cw = safeNum(l.cacheCreationInputTokens ?? l.cacheWriteTokens, 0);
          const cr = safeNum(l.cacheReadTokens ?? l.cache, 0);
          const out = safeNum(l.outputTokens ?? l.output, 0);
          const tot = Math.max(safeNum(l.totalTokens ?? l.total, 0), inp + cw + cr + out);
          const est = estimateTokensApiValue(inp, cw, cr, out, mLabel);
          ingestModel(mLabel, 1, 1, tot, inp, cw, cr, out, est.listValueUSD);
        }
      }
    } else {
      for (const es of rangeSessionsAll) {
        const hit = modelMap.get(es.modelName);
        if (hit) hit.sessions += 1;
      }
    }
    const modelRowsRaw = Array.from(modelMap.values()).filter((x) => x.tokens > 0 || x.calls > 0);
    const pickModelScore = (item) => (metric === 'sessions' ? (item.calls || item.sessions) : (metric === 'value' ? item.valueUSD : item.tokens));
    const modelTotalScore = Math.max(1e-9, modelRowsRaw.reduce((s, x) => s + pickModelScore(x), 0));
    const modelsRows = modelRowsRaw
      .map((x) => ({
        ...x,
        score: pickModelScore(x),
        sharePct: Math.round((pickModelScore(x) / modelTotalScore) * 100)
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 7);

    const wfCatalog = [
      ['subagents', copy.wfSubagents],
      ['workflows', copy.wfWorkflows],
      ['browser', copy.wfBrowser],
      ['mcp', copy.wfMcp],
      ['swarm', copy.wfSwarm],
      ['rehydrate', copy.wfRehydrate]
    ];
    const wfDenom = Math.max(1, rangeSessionsAll.length);
    let totalRangeSubagents = 0;
    for (const es of rangeSessionsAll) {
      totalRangeSubagents += es.isSubagentSession ? 1 : es.derivedSubCount;
    }
    const workflowsRows = wfCatalog.map(([k, lbl]) => {
      let count = 0;
      let tok = 0;
      for (const es of rangeSessionsAll) {
        if (es.wfTags.has(k)) {
          count += 1;
          tok += es.tokens;
        }
      }
      return {
        key: k,
        label: lbl,
        sessions: count,
        tokens: tok,
        sharePct: rangeSessionsAll.length > 0 ? Math.round((count / wfDenom) * 100) : 0
      };
    });
    const avgSubagentsPerSession = rangeSessionsAll.length > 0
      ? Number((totalRangeSubagents / rangeSessionsAll.length).toFixed(2))
      : 0;

    const hourlyDist = new Array(24).fill(0);
    const weekdayDist = new Array(7).fill(0);
    for (const l of cur.logs) {
      const ts = extractLogTimestampMs(l);
      if (!(ts > 0)) continue;
      const dt = new Date(ts);
      const hr = dt.getHours();
      const weight = metric === 'tokens'
        ? Math.max(1, safeNum(l.totalTokens ?? l.total, 1))
        : (metric === 'value' ? Math.max(0.001, safeNum(l.costUSD, 0.01)) : 1);
      hourlyDist[hr] += weight;
    }
    const hourlyFromLogsSum = hourlyDist.reduce((s, v) => s + v, 0);
    if (!(hourlyFromLogsSum > 0)) {
      for (const es of cur.sessions) {
        const sHours = es.raw?.hourlyCalls || es.raw?.hourlyTokens;
        if (Array.isArray(sHours) && sHours.length === 24) {
          for (let h = 0; h < 24; h += 1) hourlyDist[h] += safeNum(sHours[h], 0);
        } else if (safeNum(es.raw?.updatedAt, 0) > 1e11) {
          const dt = new Date(safeNum(es.raw.updatedAt, 0));
          hourlyDist[dt.getHours()] += metric === 'tokens' ? Math.max(1, es.tokens) : 1;
        }
      }
    }

    for (const [dk, d] of Object.entries(dailyAggMap)) {
      if (dk < activeStartStr || dk > activeEndStr) continue;
      const dt = parseYmd(dk);
      if (!dt) continue;
      const wd = (dt.getDay() + 6) % 7;
      const weight = metricValueOf(d);
      if (weight > 0) weekdayDist[wd] += weight;
    }
    const wdTotal = weekdayDist.reduce((s, v) => s + v, 0);
    const weekdaySum = weekdayDist[0] + weekdayDist[1] + weekdayDist[2] + weekdayDist[3] + weekdayDist[4];
    const weekdayPct = wdTotal > 0 ? Math.round((weekdaySum / wdTotal) * 100) : 0;
    const wdMax = Math.max(1e-9, ...weekdayDist);
    const weekdayLevels = weekdayDist.map((v) => {
      if (!(v > 0)) return 0;
      const r = v / wdMax;
      if (r >= 0.78) return 4;
      if (r >= 0.5) return 3;
      if (r >= 0.24) return 2;
      return 1;
    });

    const peak3h = findPeak3hWindow(hourlyDist);
    const workspaceMap = new Map();
    let longestRunMs = 0;
    for (const es of cur.sessions) {
      if (es.runMs > longestRunMs) longestRunMs = es.runMs;
      if (es.workspaceName) {
        const prevW = workspaceMap.get(es.workspaceName) || { name: es.workspaceName, tokens: 0, sessions: 0 };
        prevW.tokens += es.tokens;
        prevW.sessions += 1;
        workspaceMap.set(es.workspaceName, prevW);
      }
    }
    if (longestRunMs === 0) {
      longestRunMs = safeNum(ledger?.summary?.maxLatencyMs, 0);
    }
    let topWorkspace = '';
    const sortedWorkspaces = Array.from(workspaceMap.values()).sort((a, b) => (b.tokens - a.tokens) || (b.sessions - a.sessions));
    if (sortedWorkspaces.length > 0) {
      topWorkspace = sortedWorkspaces[0].name;
    } else if (Array.isArray(ledger?.topProjects) && ledger.topProjects.length > 0) {
      topWorkspace = String(ledger.topProjects[0]?.name || '');
    }

    let tpsSum = 0;
    let tpsCount = 0;
    for (const l of cur.logs) {
      const t = safeNum(l.tps ?? l.streamingTps, 0);
      if (t > 0 && t < 5000) {
        tpsSum += t;
        tpsCount += 1;
      }
    }
    if (tpsCount === 0) {
      for (const sr of rawSpeeds) {
        const dk = extractLogDateKey(sr, todayStr);
        if (dk < activeStartStr || dk > activeEndStr) continue;
        const t = safeNum(sr.tps ?? sr.streamingTps, 0);
        if (t > 0 && t < 5000) {
          tpsSum += t;
          tpsCount += 1;
        }
      }
    }
    const avgTps = tpsCount > 0
      ? Number((tpsSum / tpsCount).toFixed(1))
      : Number(safeNum(ledger?.summary?.avgTps, 0).toFixed(1));

    const accounts = Array.isArray(ledger?.accounts) ? ledger.accounts : [];
    const activeAccount = ledger?.account || accounts.find((a) => a && a.isActive) || accounts[0] || null;
    const handleRaw = accountScope === 'all'
      ? (activeAccount?.email || activeAccount?.name || '')
      : (accounts.find((a) => {
        const k = String(a?.accountScopeKey || a?.accountId || a?.email || '').trim().toLowerCase();
        return k === accountScope.toLowerCase();
      })?.email || accountScope);

    return {
      lang,
      windowKey,
      metric,
      accountScope,
      todayStr,
      windowStartStr,
      activeStartStr,
      activeEndStr,
      hasCustomRange: Boolean(selStart && selEnd),
      crossFilter,
      series: windowSeries,
      maxSeriesVal,
      heatmapWeeks,
      kpis: {
        activeDays: cur.activeDays,
        daysDelta,
        avgDaysPerWeek,
        firstActiveDate,
        currentStreakDays: streaks.currentDays,
        bestStreakDays: streaks.bestDays,
        tolerantWeeks: streaks.tolerantWeeks,
        bestTolerantWeeks: streaks.bestTolerantWeeks,
        mainSessions: cur.mainSessions,
        sessionsDeltaPct,
        subagents: cur.subagents,
        tokens: cur.tokens,
        tokensDeltaPct,
        inputTokens: cur.input,
        cacheWriteTokens: cur.cacheWrite,
        cacheReadTokens: cur.cacheRead,
        outputTokens: cur.output,
        cacheHitPct: cur.cacheHitPct,
        apiValueUSD: cur.valueUSD,
        valueDeltaPct,
        apiCostUSD: cur.costUSD,
        cacheSavedUSD: cur.savedUSD,
        warmCacheMeasured: warmMeasured,
        warmCacheRatePct: warmRatePct,
        coldResendLossPct: coldLossPct,
        warmCacheHits: warmHits,
        coldStartCalls: coldStarts,
        coldStartInputTokens: coldInputTokens,
        transitionSamples
      },
      breakdowns: {
        surfaces: surfacesRows,
        models: modelsRows,
        workflows: workflowsRows,
        avgSubagentsPerSession,
        topModel: modelsRows[0] || null
      },
      rhythm: {
        weekdayPct,
        weekdayDist,
        weekdayLevels,
        hourlyDist,
        peak3h,
        topWorkspace,
        longestRunMs,
        longestRunLabel: formatDurationShort(longestRunMs),
        avgTps
      },
      meta: {
        accountCount: accounts.length,
        handle: String(handleRaw || ''),
        displayName: String(activeAccount?.name || ''),
        topSurface: surfacesRows[0]?.label || copy.surfaceDesktop
      }
    };
  }

  function formatPeakClock(hour) {
    return `${String(((hour % 24) + 24) % 24).padStart(2, '0')}:00`;
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function buildShareCardPeriodLabel(snapshot, copy) {
    if (snapshot.hasCustomRange) {
      return `${snapshot.activeStartStr} – ${snapshot.activeEndStr}`;
    }
    if (snapshot.windowKey === '1Y') return copy.periodLast1Y;
    if (snapshot.windowKey === '90D') return copy.periodLast90D;
    if (snapshot.windowKey === '30D') return copy.periodLast30D;
    return copy.periodLast7D;
  }

  function renderShareCardToCanvas(canvas, snapshot, options = {}) {
    if (!canvas || !snapshot) return null;
    const format = SHARE_FORMATS.includes(options.format) ? options.format : 'landscape';
    const finish = SHARE_FINISHES.includes(options.finish) && Object.hasOwn(SHARE_THEMES, options.finish) ? options.finish : 'onyx';
    const headline = SHARE_HEADLINES.includes(options.headline) ? options.headline : 'days';
    const showTokenCache = options.showTokenCache !== false;
    const showApiSaved = options.showApiSaved !== false;
    const showTopModel = options.showTopModel !== false;
    const showPeakHours = options.showPeakHours !== false;
    const hideHandleProject = Boolean(options.hideHandleProject);

    const width = format === 'portrait' ? 1080 : 1600;
    const height = format === 'portrait' ? 1350 : 900;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const pal = SHARE_THEMES[finish];
    const copy = getActivityV2Copy(snapshot.lang);
    const fontFamily = '"Google Sans Flex", "Google Sans", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    const monoFamily = '"JetBrains Mono", "Cascadia Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

    const bgGrad = ctx.createLinearGradient(0, 0, width, height);
    bgGrad.addColorStop(0, pal.bgTop);
    bgGrad.addColorStop(1, pal.bgBottom);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, width, height);

    const radA = ctx.createRadialGradient(width * 0.84, height * 0.16, 20, width * 0.84, height * 0.16, width * 0.56);
    radA.addColorStop(0, pal.glowA);
    radA.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = radA;
    ctx.fillRect(0, 0, width, height);

    const radB = ctx.createRadialGradient(width * 0.16, height * 0.88, 20, width * 0.16, height * 0.88, width * 0.52);
    radB.addColorStop(0, pal.glowB);
    radB.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = radB;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = pal.gridDot;
    const step = 36;
    for (let gx = 28; gx < width; gx += step) {
      for (let gy = 28; gy < height; gy += step) {
        ctx.fillRect(gx, gy, 2, 2);
      }
    }

    const pad = format === 'portrait' ? 76 : 84;
    drawRoundedRect(ctx, 24, 24, width - 48, height - 48, 34);
    ctx.strokeStyle = pal.cardBorder;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = pal.accent;
    drawRoundedRect(ctx, pad, pad, 16, 16, 4);
    ctx.fill();

    ctx.fillStyle = pal.fg;
    ctx.font = `600 28px ${fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.fillText(copy.shareCanvasFooterBrand, pad + 30, pad + 9);

    const periodText = buildShareCardPeriodLabel(snapshot, copy);
    ctx.fillStyle = pal.secondary;
    ctx.font = `500 24px ${fontFamily}`;
    ctx.textAlign = 'right';
    ctx.fillText(periodText, width - pad, pad + 9);
    ctx.textAlign = 'left';

    let bigNumber = '';
    let bigUnit = '';
    if (headline === 'sessions') {
      bigNumber = String(snapshot.kpis.mainSessions);
      bigUnit = copy.shareCanvasSessions;
    } else if (headline === 'streak') {
      bigNumber = `${snapshot.kpis.currentStreakDays}${copy.dayUnit}`;
      bigUnit = copy.shareCanvasStreak;
    } else if (headline === 'saved') {
      bigNumber = formatUsd(snapshot.kpis.cacheSavedUSD);
      bigUnit = copy.shareCanvasSaved;
    } else {
      bigNumber = String(snapshot.kpis.activeDays);
      bigUnit = copy.shareCanvasActiveDays;
    }

    const heroTop = format === 'portrait' ? pad + 115 : pad + 96;
    ctx.fillStyle = pal.fg;
    ctx.font = `700 ${format === 'portrait' ? 116 : 124}px ${fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(bigNumber, pad, heroTop + 92);
    const numW = ctx.measureText(bigNumber).width;
    ctx.fillStyle = pal.secondary;
    ctx.font = `500 ${format === 'portrait' ? 38 : 42}px ${fontFamily}`;
    ctx.fillText(bigUnit, pad + numW + 24, heroTop + 90);

    const subLineParts = [];
    if (snapshot.accountScope === 'all' && snapshot.meta.accountCount > 1) {
      subLineParts.push(fmtTpl(copy.scopeAllCount, { n: snapshot.meta.accountCount }));
    }
    if (snapshot.kpis.tolerantWeeks > 0) {
      subLineParts.push(fmtTpl(copy.kpiStreakSub, { wk: snapshot.kpis.tolerantWeeks, best: snapshot.kpis.bestStreakDays }));
    } else {
      subLineParts.push(fmtTpl(copy.kpiSessionsSub, { n: snapshot.kpis.subagents }));
    }
    ctx.fillStyle = pal.muted;
    ctx.font = `500 24px ${fontFamily}`;
    ctx.fillText(subLineParts.join(' · '), pad, heroTop + 144);

    const vizX = format === 'portrait' ? pad : width - pad - 540;
    const vizY = format === 'portrait' ? heroTop + 195 : heroTop + 6;
    const vizW = format === 'portrait' ? width - pad * 2 : 540;
    const vizH = format === 'portrait' ? 250 : 210;

    drawRoundedRect(ctx, vizX, vizY, vizW, vizH, 22);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.cardBorder;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    if (showPeakHours) {
      const peakStr = snapshot.rhythm.peak3h.hasPeak
        ? fmtTpl(copy.rhythmPeak, {
          start: formatPeakClock(snapshot.rhythm.peak3h.startHour),
          end: formatPeakClock(snapshot.rhythm.peak3h.endHour)
        })
        : copy.rhythmPeakEmpty;
      ctx.fillStyle = pal.secondary;
      ctx.font = `600 20px ${fontFamily}`;
      ctx.fillText(copy.rhythmTitle, vizX + 24, vizY + 38);
      ctx.textAlign = 'right';
      ctx.fillStyle = pal.accentStrong;
      ctx.font = `600 20px ${monoFamily}`;
      ctx.fillText(peakStr, vizX + vizW - 24, vizY + 38);
      ctx.textAlign = 'left';

      const hourly = snapshot.rhythm.hourlyDist || new Array(24).fill(0);
      const maxH = Math.max(1e-9, ...hourly);
      const chartPadX = 24;
      const chartBottom = vizY + vizH - 40;
      const chartMaxH = vizH - 98;
      const slotW = (vizW - chartPadX * 2) / 24;
      const barW = Math.max(6, slotW - 5);
      const peakSet = new Set(snapshot.rhythm.peak3h.hours || []);
      for (let h = 0; h < 24; h += 1) {
        const val = safeNum(hourly[h], 0);
        const bh = val > 0 ? Math.max(8, Math.round((val / maxH) * chartMaxH)) : 4;
        const bx = vizX + chartPadX + h * slotW + 2;
        const by = chartBottom - bh;
        drawRoundedRect(ctx, bx, by, barW, bh, 4);
        ctx.fillStyle = peakSet.has(h) ? pal.barPeak : pal.barDim;
        ctx.fill();
      }
      ctx.fillStyle = pal.muted;
      ctx.font = `500 16px ${monoFamily}`;
      for (const tick of [0, 6, 12, 18, 23]) {
        const tx = vizX + chartPadX + tick * slotW;
        ctx.fillText(String(tick).padStart(2, '0'), tx, vizY + vizH - 16);
      }
    } else {
      const cells = snapshot.series.slice(-98);
      const cols = 14;
      const rows = 7;
      const gap = 8;
      const cellSize = Math.min(24, Math.floor((vizW - 48 - (cols - 1) * gap) / cols), Math.floor((vizH - 48 - (rows - 1) * gap) / rows));
      const gridW = cols * cellSize + (cols - 1) * gap;
      const gridH = rows * cellSize + (rows - 1) * gap;
      const startX = vizX + Math.floor((vizW - gridW) / 2);
      const startY = vizY + Math.floor((vizH - gridH) / 2);
      for (let idx = 0; idx < cols * rows; idx += 1) {
        const col = Math.floor(idx / rows);
        const row = idx % rows;
        const item = cells[idx];
        const lvl = item ? item.level : 0;
        drawRoundedRect(ctx, startX + col * (cellSize + gap), startY + row * (cellSize + gap), cellSize, cellSize, 5);
        ctx.fillStyle = pal.heatLevels[Math.max(0, Math.min(4, lvl))];
        ctx.fill();
      }
    }

    const statCards = [
      {
        label: copy.kpiSessions,
        val: String(snapshot.kpis.mainSessions),
        sub: fmtTpl(copy.kpiSessionsSub, { n: snapshot.kpis.subagents })
      },
      {
        label: copy.kpiStreak,
        val: `${snapshot.kpis.currentStreakDays}${copy.dayUnit} · ${snapshot.kpis.tolerantWeeks}${copy.weekUnit}`,
        sub: fmtTpl(copy.rhythmLongestRun, { dur: snapshot.rhythm.longestRunLabel })
      }
    ];
    if (showTokenCache) {
      statCards.push({
        label: fmtTpl(copy.shareCanvasTokensCache, { pct: snapshot.kpis.cacheHitPct }),
        val: formatCompactTok(snapshot.kpis.tokens),
        sub: fmtTpl(copy.kpiWarmDiag, { warm: snapshot.kpis.warmCacheRatePct, cold: snapshot.kpis.coldResendLossPct })
      });
    }
    if (showApiSaved) {
      statCards.push({
        label: copy.shareCanvasApiSavedLbl,
        val: formatUsd(snapshot.kpis.cacheSavedUSD),
        sub: `${copy.kpiValue} ${formatUsd(snapshot.kpis.apiValueUSD)}`
      });
    }
    if (showTopModel && snapshot.breakdowns.topModel) {
      statCards.push({
        label: copy.shareCanvasTopModel,
        val: snapshot.breakdowns.topModel.label,
        sub: `${snapshot.breakdowns.topModel.sharePct}%`
      });
    }
    const visibleCards = statCards.slice(0, 4);

    const gridTop = format === 'portrait' ? vizY + vizH + 46 : heroTop + 266;
    const gridCols = format === 'portrait' ? 2 : Math.max(2, visibleCards.length);
    const gridGap = 24;
    const cardW = (width - pad * 2 - gridGap * (gridCols - 1)) / gridCols;
    const cardH = format === 'portrait' ? 196 : 196;

    for (let i = 0; i < visibleCards.length; i += 1) {
      const c = visibleCards[i];
      const col = i % gridCols;
      const row = Math.floor(i / gridCols);
      const cx = pad + col * (cardW + gridGap);
      const cy = gridTop + row * (cardH + gridGap);
      drawRoundedRect(ctx, cx, cy, cardW, cardH, 20);
      ctx.fillStyle = pal.cardBg;
      ctx.fill();
      ctx.strokeStyle = pal.cardBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = pal.muted;
      ctx.font = `500 20px ${fontFamily}`;
      ctx.fillText(String(c.label).slice(0, 28), cx + 26, cy + 44);

      ctx.fillStyle = pal.fg;
      const valText = String(c.val);
      const valFontSize = valText.length > 14 ? 32 : 42;
      ctx.font = `700 ${valFontSize}px ${fontFamily}`;
      ctx.fillText(valText.slice(0, 22), cx + 26, cy + 110);

      ctx.fillStyle = pal.secondary;
      ctx.font = `500 18px ${fontFamily}`;
      ctx.fillText(String(c.sub).slice(0, 34), cx + 26, cy + 158);
    }

    const footerY = height - pad + 4;
    ctx.strokeStyle = pal.cardBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, footerY - 46);
    ctx.lineTo(width - pad, footerY - 46);
    ctx.stroke();

    const leftFootParts = [];
    if (hideHandleProject) {
      leftFootParts.push(copy.shareCanvasAnon);
    } else {
      if (snapshot.meta.handle) leftFootParts.push(snapshot.meta.handle);
      if (snapshot.rhythm.topWorkspace) leftFootParts.push(snapshot.rhythm.topWorkspace);
      if (leftFootParts.length === 0) leftFootParts.push(copy.shareCanvasFooterBrand);
    }
    ctx.fillStyle = pal.secondary;
    ctx.font = `500 22px ${monoFamily}`;
    ctx.fillText(leftFootParts.join(' · ').slice(0, 56), pad, footerY);

    ctx.textAlign = 'right';
    ctx.fillStyle = pal.accentStrong;
    ctx.font = `600 22px ${fontFamily}`;
    const rightFoot = snapshot.rhythm.avgTps > 0
      ? `${snapshot.meta.topSurface} · ${snapshot.rhythm.avgTps} tok/s`
      : snapshot.meta.topSurface;
    ctx.fillText(rightFoot, width - pad, footerY);
    ctx.textAlign = 'left';

    return { width, height, format, finish };
  }

  function buildSharePlainText(snapshot, options = {}) {
    const copy = getActivityV2Copy(snapshot.lang);
    const periodText = buildShareCardPeriodLabel(snapshot, copy);
    const hideHandleProject = Boolean(options.hideHandleProject);
    const parts = [
      `${copy.shareCanvasFooterBrand} · ${periodText}`,
      `${copy.kpiActiveDays} ${snapshot.kpis.activeDays}`,
      `${copy.kpiSessions} ${snapshot.kpis.mainSessions} +${snapshot.kpis.subagents}`,
      `${copy.kpiStreak} ${snapshot.kpis.currentStreakDays}${copy.dayUnit}`
    ];
    if (options.showTokenCache !== false) {
      parts.push(`${copy.kpiTokens} ${formatCompactTok(snapshot.kpis.tokens)} · ${snapshot.kpis.cacheHitPct}%`);
    }
    if (options.showApiSaved !== false) {
      parts.push(`${copy.shareCanvasApiSavedLbl} ${formatUsd(snapshot.kpis.cacheSavedUSD)}`);
    }
    if (options.showTopModel !== false && snapshot.breakdowns.topModel) {
      parts.push(`${copy.shareCanvasTopModel} ${snapshot.breakdowns.topModel.label} ${snapshot.breakdowns.topModel.sharePct}%`);
    }
    if (options.showPeakHours !== false && snapshot.rhythm.peak3h.hasPeak) {
      parts.push(fmtTpl(copy.rhythmPeak, {
        start: formatPeakClock(snapshot.rhythm.peak3h.startHour),
        end: formatPeakClock(snapshot.rhythm.peak3h.endHour)
      }));
    }
    if (!hideHandleProject) {
      if (snapshot.meta.handle) parts.push(snapshot.meta.handle);
      if (snapshot.rhythm.topWorkspace) parts.push(snapshot.rhythm.topWorkspace);
    }
    return `${parts.join('. ')}.`;
  }

  const ACTIVITY_V2_CSS = `
    [${ACTIVITY_ROOT_ATTR}="true"] {
      display: flex;
      flex-direction: column;
      gap: 14px;
      padding: 16px;
      border-radius: 14px;
      border: 1px solid var(--ag-host-border, var(--border, rgba(128, 128, 128, 0.24)));
      background: var(--ag-panel-card, var(--ag-host-card, var(--card, rgba(24, 26, 32, 0.96))));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg, var(--foreground, #f4f4f6)));
      font-family: var(--ag-host-font-family, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      box-sizing: border-box;
      min-width: 0;
      container-type: inline-size;
      container-name: ag-act-v2;
    }
    [${ACTIVITY_ROOT_ATTR}="true"] *,
    [${ACTIVITY_ROOT_ATTR}="true"] *::before,
    [${ACTIVITY_ROOT_ATTR}="true"] *::after {
      box-sizing: border-box;
    }
    [${ACTIVITY_ROOT_ATTR}="true"] button:focus-visible,
    #${SHARE_MODAL_ID} button:focus-visible,
    #${SHARE_MODAL_ID} input:focus-visible {
      outline: 2px solid var(--ag-host-accent-border, var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6)));
      outline-offset: 2px;
    }
    .ag-act-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ag-act-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      letter-spacing: -0.01em;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
    }
    .ag-act-share-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      padding: 0 12px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border, rgba(128, 128, 128, 0.3)));
      background: var(--ag-panel-elevated, var(--ag-host-surface-elevated, var(--ag-panel-row-bg)));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 140ms ease, transform 140ms ease;
    }
    .ag-act-share-btn:hover {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-row-bg));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-share-btn:active {
      transform: scale(0.98);
    }
    .ag-act-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ag-act-toolbar-left,
    .ag-act-toolbar-right {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .ag-act-seg {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border, rgba(128, 128, 128, 0.28)));
      background: var(--ag-panel-inset, var(--ag-host-surface-inset, var(--ag-panel-row-bg)));
    }
    .ag-act-seg-btn {
      appearance: none;
      border: 1px solid transparent;
      border-radius: 999px;
      height: 26px;
      padding: 0 11px;
      background: transparent;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary, #b0b3c0));
      font: inherit;
      font-size: 12px;
      font-weight: 450;
      cursor: pointer;
      white-space: nowrap;
      transition: border-color 140ms ease;
    }
    .ag-act-seg-btn:hover {
      color: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
    }
    .ag-act-seg-btn[aria-pressed="true"],
    .ag-act-seg-btn[aria-selected="true"] {
      background: var(--ag-panel-elevated, var(--ag-host-surface-elevated, var(--ag-panel-card)));
      border-color: var(--ag-host-control-border, var(--ag-host-border));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.14);
    }
    .ag-act-scope-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .ag-act-scope-trigger {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 30px;
      max-width: 220px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: border-color 140ms ease;
    }
    .ag-act-scope-trigger:hover {
      background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
    }
    .ag-act-scope-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ag-act-scope-menu {
      position: fixed;
      z-index: 2147483635;
      min-width: 196px;
      max-width: 280px;
      max-height: 280px;
      overflow-y: auto;
      padding: 4px;
      border-radius: 10px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-popover-bg, var(--ag-panel-elevated, var(--ag-host-card)));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.34);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .ag-act-scope-opt {
      appearance: none;
      width: 100%;
      border: 1px solid transparent;
      border-radius: 7px;
      padding: 7px 10px;
      background: transparent;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 12px;
      text-align: left;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ag-act-scope-opt:hover {
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
    }
    .ag-act-scope-opt[aria-selected="true"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-row-bg));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
      font-weight: 600;
    }
    .ag-act-kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    @container ag-act-v2 (max-width: 720px) {
      .ag-act-kpi-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .ag-act-kpi-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 12px 13px;
      border-radius: 10px;
      border: 1px solid var(--ag-host-border, rgba(128, 128, 128, 0.22));
      background: var(--ag-panel-row-bg, var(--ag-host-surface, var(--ag-panel-card)));
      min-width: 0;
    }
    .ag-act-kpi-lbl {
      font-size: 11.5px;
      font-weight: 500;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ag-act-kpi-val-row {
      display: flex;
      align-items: baseline;
      gap: 7px;
      flex-wrap: wrap;
    }
    .ag-act-kpi-val {
      font-size: 22px;
      font-weight: 650;
      line-height: 1.18;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-delta {
      display: inline-flex;
      align-items: center;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-delta[data-trend="up"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-kpi-sub {
      font-size: 11.5px;
      line-height: 1.38;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      overflow-wrap: anywhere;
    }
    .ag-act-moat-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      padding: 9px 12px;
      border-radius: 10px;
      border: 1px solid var(--ag-host-border);
      background: var(--ag-panel-inset, var(--ag-host-surface-inset, var(--ag-panel-row-bg)));
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-moat-left,
    .ag-act-moat-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .ag-act-moat-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-accent-border, var(--ag-host-control-border));
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
      font-size: 11.5px;
      font-weight: 600;
    }
    .ag-act-warm-bar {
      width: 110px;
      height: 7px;
      border-radius: 999px;
      overflow: hidden;
      display: flex;
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      border: 1px solid var(--ag-host-border);
    }
    .ag-act-warm-seg {
      height: 100%;
      background: var(--ag-host-accent, var(--primary, #6366f1));
    }
    .ag-act-chart-box {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid var(--ag-host-border);
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      user-select: none;
    }
    .ag-act-filter-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ag-act-filter-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 24px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-accent-border, var(--ag-host-control-border));
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
      font-size: 11.5px;
      font-weight: 500;
    }
    .ag-act-clear-btn {
      appearance: none;
      height: 24px;
      padding: 0 10px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
    }
    .ag-act-clear-btn:hover {
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
    }
    .ag-act-hm-scroll {
      overflow-x: auto;
      padding-bottom: 4px;
    }
    .ag-act-hm-months {
      display: grid;
      grid-auto-flow: column;
      grid-auto-columns: 13px;
      gap: 3px;
      margin-bottom: 5px;
      min-height: 16px;
    }
    .ag-act-hm-month-btn {
      appearance: none;
      border: 0;
      padding: 0;
      background: transparent;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      font: inherit;
      font-size: 10.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      white-space: nowrap;
    }
    .ag-act-hm-month-btn:hover {
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-hm-grid {
      display: inline-flex;
      gap: 3px;
    }
    .ag-act-hm-col {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .ag-act-hm-cell {
      appearance: none;
      border: 1px solid var(--ag-host-border);
      padding: 0;
      width: 13px;
      height: 13px;
      border-radius: 3px;
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
      cursor: pointer;
      transition: transform 100ms ease, border-color 100ms ease;
    }
    .ag-act-hm-cell[data-level="1"] {
      background: var(--ag-heat-lvl-1, color-mix(in srgb, var(--ag-host-accent, #6366f1) 28%, var(--ag-panel-inset)));
    }
    .ag-act-hm-cell[data-level="2"] {
      background: var(--ag-heat-lvl-2, color-mix(in srgb, var(--ag-host-accent, #6366f1) 52%, var(--ag-panel-inset)));
    }
    .ag-act-hm-cell[data-level="3"] {
      background: var(--ag-heat-lvl-3, color-mix(in srgb, var(--ag-host-accent, #6366f1) 76%, var(--ag-panel-inset)));
    }
    .ag-act-hm-cell[data-level="4"] {
      background: var(--ag-heat-lvl-4, var(--ag-host-accent, #6366f1));
    }
    .ag-act-hm-cell[data-selected="true"] {
      border-color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      box-shadow: 0 0 0 1px var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-hm-cell[data-dimmed="true"] {
      filter: saturate(0.25) brightness(0.7);
    }
    .ag-act-hm-cell[data-future="true"] {
      pointer-events: none;
      border-color: transparent;
      background: transparent;
    }
    .ag-act-bars-wrap {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ag-act-bars-plot {
      display: flex;
      align-items: flex-end;
      gap: 2px;
      height: 124px;
      padding: 6px 2px 2px;
      border-bottom: 1px solid var(--ag-host-border);
      cursor: crosshair;
    }
    .ag-act-bar-slot {
      appearance: none;
      border: 0;
      padding: 0;
      margin: 0;
      flex: 1 1 0;
      min-width: 2px;
      height: 100%;
      background: transparent;
      display: flex;
      align-items: flex-end;
      justify-content: center;
      cursor: pointer;
    }
    .ag-act-bar-fill {
      display: block;
      width: 100%;
      max-width: 14px;
      border-radius: 3px 3px 1px 1px;
      background: var(--ag-host-accent, var(--primary, #6366f1));
      min-height: 2px;
      transition: height 140ms ease, filter 120ms ease;
    }
    .ag-act-bar-slot[data-zero="true"] .ag-act-bar-fill {
      background: var(--ag-host-border);
      height: 2px;
    }
    .ag-act-bar-slot[data-dimmed="true"] .ag-act-bar-fill {
      filter: saturate(0.22) brightness(0.68);
    }
    .ag-act-bar-slot[data-selected="true"] .ag-act-bar-fill {
      box-shadow: 0 0 0 1px var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-bars-axis {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-chart-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11.5px;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-legend {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .ag-act-legend-dot {
      width: 10px;
      height: 10px;
      border-radius: 2.5px;
      border: 1px solid var(--ag-host-border);
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
    }
    .ag-act-legend-dot[data-level="1"] { background: var(--ag-heat-lvl-1, color-mix(in srgb, var(--ag-host-accent, #6366f1) 28%, var(--ag-panel-inset))); }
    .ag-act-legend-dot[data-level="2"] { background: var(--ag-heat-lvl-2, color-mix(in srgb, var(--ag-host-accent, #6366f1) 52%, var(--ag-panel-inset))); }
    .ag-act-legend-dot[data-level="3"] { background: var(--ag-heat-lvl-3, color-mix(in srgb, var(--ag-host-accent, #6366f1) 76%, var(--ag-panel-inset))); }
    .ag-act-legend-dot[data-level="4"] { background: var(--ag-heat-lvl-4, var(--ag-host-accent, #6366f1)); }
    .ag-act-bottom-grid {
      display: grid;
      grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
      gap: 12px;
    }
    @container ag-act-v2 (max-width: 720px) {
      .ag-act-bottom-grid {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .ag-act-subcard {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 13px 14px;
      border-radius: 12px;
      border: 1px solid var(--ag-host-border);
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      min-width: 0;
    }
    .ag-act-subcard-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ag-act-subcard-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-subcard-meta {
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-rank-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ag-act-rank-row {
      appearance: none;
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 7px 9px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      text-align: left;
      cursor: pointer;
      transition: border-color 120ms ease;
    }
    .ag-act-rank-row:hover {
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
      border-color: var(--ag-host-border);
    }
    .ag-act-rank-row[aria-pressed="true"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-rank-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12.5px;
    }
    .ag-act-rank-name {
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .ag-act-rank-val {
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      white-space: nowrap;
      font-size: 12px;
    }
    .ag-act-rank-row[aria-pressed="true"] .ag-act-rank-val {
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-rank-track {
      width: 100%;
      height: 5px;
      border-radius: 999px;
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
      overflow: hidden;
    }
    .ag-act-rank-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--ag-host-accent, var(--primary, #6366f1));
    }
    .ag-act-subcard-foot {
      margin-top: auto;
      padding-top: 8px;
      border-top: 1px solid var(--ag-host-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-wd-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .ag-act-wd-strip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .ag-act-wd-pill {
      width: 24px;
      height: 22px;
      border-radius: 5px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font-size: 11px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .ag-act-wd-pill[data-intensity="3"],
    .ag-act-wd-pill[data-intensity="4"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-hourly-bars {
      display: grid;
      grid-template-columns: repeat(24, minmax(0, 1fr));
      align-items: end;
      gap: 3px;
      height: 112px;
      padding: 6px 2px 2px;
      border-bottom: 1px solid var(--ag-host-border);
    }
    .ag-act-hour-bar {
      width: 100%;
      border-radius: 3px 3px 1px 1px;
      background: var(--ag-host-control-border, var(--ag-host-border));
      min-height: 3px;
    }
    .ag-act-hour-bar[data-active="true"] {
      background: color-mix(in srgb, var(--ag-host-accent, #6366f1) 48%, var(--ag-panel-inset));
    }
    .ag-act-hour-bar[data-peak="true"] {
      background: var(--ag-host-accent, var(--primary, #6366f1));
    }
    .ag-act-hourly-axis {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-empty {
      padding: 18px 8px;
      font-size: 12px;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      text-align: center;
    }
    .ag-act-share-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483642;
      background: rgba(8, 10, 14, 0.64);
      backdrop-filter: blur(6px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      box-sizing: border-box;
    }
    .ag-act-share-dialog {
      position: relative;
      width: min(1040px, calc(100vw - 32px));
      max-height: calc(100vh - 36px);
      overflow: auto;
      display: grid;
      grid-template-columns: minmax(0, 1.45fr) minmax(280px, 340px);
      gap: 0;
      border-radius: 16px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-popover-bg, var(--ag-panel-elevated, var(--ag-host-card)));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.48);
      font-family: var(--ag-host-font-family, "Google Sans Flex", "Google Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    }
    @media (max-width: 820px) {
      .ag-act-share-dialog {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .ag-act-share-preview-pane {
      padding: 22px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 12px;
      background: var(--ag-panel-inset, var(--ag-host-surface-inset, var(--ag-panel-row-bg)));
      border-right: 1px solid var(--ag-host-border);
      min-width: 0;
    }
    .ag-act-share-canvas {
      display: block;
      max-width: 100%;
      max-height: 480px;
      width: auto;
      height: auto;
      border-radius: 12px;
      border: 1px solid var(--ag-host-border);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    }
    .ag-act-share-preview-meta {
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-share-ctrl-pane {
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      background: var(--ag-panel-popover-bg, var(--ag-panel-elevated));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      min-width: 0;
    }
    .ag-act-share-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ag-act-share-title {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
    }
    .ag-act-share-close {
      appearance: none;
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 15px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    .ag-act-share-group {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ag-act-share-lbl {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
    }
    .ag-act-share-grid-btns {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .ag-act-share-grid-4 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .ag-act-share-opt-btn {
      appearance: none;
      min-height: 30px;
      padding: 4px 10px;
      border-radius: 8px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: border-color 120ms ease;
    }
    .ag-act-share-opt-btn[aria-pressed="true"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
      font-weight: 600;
    }
    .ag-act-share-toggles {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-top: 4px;
    }
    .ag-act-toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 12.5px;
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      cursor: pointer;
    }
    .ag-act-toggle-btn {
      appearance: none;
      width: 36px;
      height: 20px;
      border-radius: 999px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-inset, var(--ag-host-surface-inset));
      position: relative;
      cursor: pointer;
      flex: 0 0 36px;
      padding: 0;
      transition: border-color 140ms ease;
    }
    .ag-act-toggle-btn::after {
      content: '';
      position: absolute;
      top: 2px;
      left: 2px;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--ag-panel-popover-fg, var(--ag-host-fg));
      transition: transform 140ms ease;
    }
    .ag-act-toggle-btn[aria-checked="true"] {
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
    }
    .ag-act-toggle-btn[aria-checked="true"]::after {
      transform: translateX(16px);
      background: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
    }
    .ag-act-share-actions {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: auto;
      padding-top: 6px;
    }
    .ag-act-share-primary {
      appearance: none;
      width: 100%;
      height: 36px;
      border-radius: 10px;
      border: 1px solid var(--ag-host-accent-border, var(--ag-host-control-border));
      background: var(--ag-host-accent-soft-bg, var(--ag-panel-elevated));
      color: var(--ag-host-accent-on-soft, var(--ag-panel-popover-fg, var(--ag-host-fg)));
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: filter 120ms ease, transform 120ms ease;
    }
    .ag-act-share-primary:hover {
      filter: brightness(1.06);
    }
    .ag-act-share-sub-actions {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .ag-act-share-secondary {
      appearance: none;
      height: 32px;
      border-radius: 9px;
      border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
      background: var(--ag-panel-row-bg, var(--ag-host-surface));
      color: var(--ag-panel-popover-fg, var(--ag-host-fg));
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }
    .ag-act-share-status {
      min-height: 16px;
      font-size: 11.5px;
      color: var(--ag-panel-popover-fg-secondary, var(--ag-host-fg-secondary));
      text-align: center;
    }
    [data-ag-lite-mode="true"] [${ACTIVITY_ROOT_ATTR}="true"],
    [data-ag-lite-mode="true"] [${ACTIVITY_ROOT_ATTR}="true"] *,
    [data-ag-lite-mode="true"] [${ACTIVITY_ROOT_ATTR}="true"] *::before,
    [data-ag-lite-mode="true"] [${ACTIVITY_ROOT_ATTR}="true"] *::after,
    [data-ag-lite-mode="true"] .ag-act-share-backdrop,
    [data-ag-lite-mode="true"] .ag-act-share-dialog,
    [data-ag-lite-mode="true"] .ag-act-share-dialog *,
    [data-ag-lite-mode="true"] .ag-act-share-dialog *::before,
    [data-ag-lite-mode="true"] .ag-act-share-dialog *::after {
      transition: none !important;
      transition-duration: 0s !important;
      animation: none !important;
      backdrop-filter: none !important;
    }
    @media (prefers-reduced-motion: reduce) {
      [${ACTIVITY_ROOT_ATTR}="true"] *,
      .ag-act-share-backdrop,
      .ag-act-share-dialog,
      .ag-act-share-dialog * {
        transition: none !important;
        transition-duration: 0s !important;
        animation: none !important;
      }
    }
  `;

  function ensureActivityStyles(doc) {
    if (!doc || !doc.head) return null;
    let st = doc.getElementById(ACTIVITY_STYLE_ID);
    if (!st) {
      st = doc.createElement('style');
      st.id = ACTIVITY_STYLE_ID;
      st.setAttribute('data-ag-ws-owned', 'true');
      st.setAttribute('data-ag-meter-ui', 'true');
      st.textContent = ACTIVITY_V2_CSS;
      doc.head.appendChild(st);
    }
    return st;
  }

  function markOwned(el) {
    if (!el || typeof el.setAttribute !== 'function') return el;
    el.setAttribute('data-ag-ws-owned', 'true');
    el.setAttribute('data-ag-meter-ui', 'true');
    return el;
  }

  function createShareIconSvg(doc) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M10.5 3.5a2 2 0 1 0 3.4 1.4M5.5 7l5-2.7M5.5 9l5 2.7M10.5 12.5a2 2 0 1 0 3.4-1.4M4 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  function createSwatchDotSvg(doc, hex) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '10');
    svg.setAttribute('height', '10');
    svg.setAttribute('viewBox', '0 0 10 10');
    svg.setAttribute('aria-hidden', 'true');
    const c = doc.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('cx', '5');
    c.setAttribute('cy', '5');
    c.setAttribute('r', '4');
    c.setAttribute('fill', hex);
    c.setAttribute('stroke', 'currentColor');
    c.setAttribute('stroke-width', '0.8');
    svg.appendChild(c);
    return svg;
  }

  function openShareActivityModal(snapshot, opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    if (!doc || !doc.body) return null;
    ensureActivityStyles(doc);

    const existing = doc.getElementById(SHARE_MODAL_ID);
    if (existing && typeof existing.__agCloseShare === 'function') {
      existing.__agCloseShare();
    } else if (existing) {
      existing.remove();
    }

    const triggerEl = opts.triggerEl || doc.activeElement || null;
    const copy = getActivityV2Copy(snapshot.lang);
    const state = {
      headline: 'days',
      format: 'landscape',
      finish: 'onyx',
      showTokenCache: true,
      showApiSaved: true,
      showTopModel: true,
      showPeakHours: true,
      hideHandleProject: false
    };

    const backdrop = markOwned(doc.createElement('div'));
    backdrop.id = SHARE_MODAL_ID;
    backdrop.className = 'ag-act-share-backdrop';
    backdrop.setAttribute('data-ag-activity-share-modal', 'true');

    const dialog = markOwned(doc.createElement('div'));
    dialog.className = 'ag-act-share-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', copy.shareTitle);

    const previewPane = doc.createElement('div');
    previewPane.className = 'ag-act-share-preview-pane';
    const canvas = doc.createElement('canvas');
    canvas.className = 'ag-act-share-canvas';
    canvas.setAttribute('data-ag-share-canvas', 'true');
    const metaEl = doc.createElement('div');
    metaEl.className = 'ag-act-share-preview-meta';
    metaEl.setAttribute('data-ag-share-meta', 'true');
    previewPane.appendChild(canvas);
    previewPane.appendChild(metaEl);

    const ctrlPane = doc.createElement('div');
    ctrlPane.className = 'ag-act-share-ctrl-pane';

    const head = doc.createElement('div');
    head.className = 'ag-act-share-head';
    const title = doc.createElement('h3');
    title.className = 'ag-act-share-title';
    title.textContent = copy.shareTitle;
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'ag-act-share-close';
    closeBtn.setAttribute('aria-label', copy.shareCloseAria);
    closeBtn.setAttribute('data-ag-share-close', 'true');
    closeBtn.textContent = '×';
    head.appendChild(title);
    head.appendChild(closeBtn);
    ctrlPane.appendChild(head);

    const statusEl = doc.createElement('div');
    statusEl.className = 'ag-act-share-status';
    statusEl.setAttribute('aria-live', 'polite');

    const redraw = () => {
      const info = renderShareCardToCanvas(canvas, snapshot, state);
      const w = info ? info.width : (state.format === 'portrait' ? 1080 : 1600);
      const h = info ? info.height : (state.format === 'portrait' ? 1350 : 900);
      metaEl.textContent = fmtTpl(copy.sharePreviewMeta, {
        w,
        h,
        period: snapshot.hasCustomRange ? `${snapshot.activeStartStr}–${snapshot.activeEndStr}` : snapshot.windowKey
      });
      dialog.setAttribute('data-share-finish', state.finish);
      dialog.setAttribute('data-share-format', state.format);
      dialog.setAttribute('data-share-headline', state.headline);
      dialog.setAttribute('data-share-privacy', state.hideHandleProject ? 'true' : 'false');
    };

    const makeOptionGroup = (labelText, items, activeGetter, onPick, dataAttr, withSwatch) => {
      const grp = doc.createElement('div');
      grp.className = 'ag-act-share-group';
      const lbl = doc.createElement('div');
      lbl.className = 'ag-act-share-lbl';
      lbl.textContent = labelText;
      const grid = doc.createElement('div');
      grid.className = items.length > 2 ? 'ag-act-share-grid-4' : 'ag-act-share-grid-btns';
      const btns = [];
      for (const [val, txt] of items) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'ag-act-share-opt-btn';
        b.setAttribute(dataAttr, val);
        b.setAttribute('aria-pressed', activeGetter() === val ? 'true' : 'false');
        if (withSwatch && Object.hasOwn(SHARE_THEMES, val)) {
          b.appendChild(createSwatchDotSvg(doc, SHARE_THEMES[val].swatch));
        }
        const sp = doc.createElement('span');
        sp.textContent = txt;
        b.appendChild(sp);
        b.addEventListener('click', () => {
          onPick(val);
          for (const itemBtn of btns) {
            itemBtn.setAttribute('aria-pressed', itemBtn.getAttribute(dataAttr) === val ? 'true' : 'false');
          }
          redraw();
        });
        grid.appendChild(b);
        btns.push(b);
      }
      grp.appendChild(lbl);
      grp.appendChild(grid);
      ctrlPane.appendChild(grp);
    };

    makeOptionGroup(
      copy.shareHeadline,
      [
        ['days', copy.shareHeadlineDays],
        ['sessions', copy.shareHeadlineSessions],
        ['streak', copy.shareHeadlineStreak],
        ['saved', copy.shareHeadlineSaved]
      ],
      () => state.headline,
      (v) => { state.headline = v; },
      'data-share-headline-opt',
      false
    );

    makeOptionGroup(
      copy.shareFormat,
      [
        ['landscape', copy.shareFormatLandscape],
        ['portrait', copy.shareFormatPortrait]
      ],
      () => state.format,
      (v) => { state.format = v; },
      'data-share-format-opt',
      false
    );

    makeOptionGroup(
      copy.shareFinish,
      [
        ['onyx', copy.shareFinishOnyx],
        ['paper', copy.shareFinishPaper],
        ['phosphor', copy.shareFinishPhosphor],
        ['amber', copy.shareFinishAmber]
      ],
      () => state.finish,
      (v) => { state.finish = v; },
      'data-share-finish-opt',
      true
    );

    const toggleWrap = doc.createElement('div');
    toggleWrap.className = 'ag-act-share-toggles';
    const toggleSpecs = [
      ['showTokenCache', copy.shareOptTokenCache],
      ['showApiSaved', copy.shareOptApiSaved],
      ['showTopModel', copy.shareOptTopModel],
      ['showPeakHours', copy.shareOptPeakHours],
      ['hideHandleProject', copy.shareOptHidePrivacy]
    ];
    for (const [k, labelText] of toggleSpecs) {
      const row = doc.createElement('div');
      row.className = 'ag-act-toggle-row';
      const lbl = doc.createElement('span');
      lbl.textContent = labelText;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'ag-act-toggle-btn';
      btn.setAttribute('role', 'switch');
      btn.setAttribute('aria-label', labelText);
      btn.setAttribute('aria-checked', state[k] ? 'true' : 'false');
      btn.setAttribute('data-share-toggle', k);
      const flip = () => {
        state[k] = !state[k];
        btn.setAttribute('aria-checked', state[k] ? 'true' : 'false');
        redraw();
      };
      btn.addEventListener('click', flip);
      lbl.addEventListener('click', flip);
      row.appendChild(lbl);
      row.appendChild(btn);
      toggleWrap.appendChild(row);
    }
    ctrlPane.appendChild(toggleWrap);

    const actions = doc.createElement('div');
    actions.className = 'ag-act-share-actions';

    const triggerDownload = () => {
      const dataUrl = canvas.toDataURL('image/png');
      const link = doc.createElement('a');
      link.download = `antigravity-activity-${snapshot.windowKey.toLowerCase()}-${state.finish}-${state.format}.png`;
      link.href = dataUrl;
      doc.body.appendChild(link);
      link.click();
      link.remove();
      statusEl.textContent = copy.shareDownloaded;
      return dataUrl;
    };

    const dlBtn = doc.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'ag-act-share-primary';
    dlBtn.setAttribute('data-ag-share-action', 'download-png');
    dlBtn.textContent = copy.shareDownloadPng;
    dlBtn.addEventListener('click', () => {
      triggerDownload();
    });

    const subRow = doc.createElement('div');
    subRow.className = 'ag-act-share-sub-actions';

    const copyPngBtn = doc.createElement('button');
    copyPngBtn.type = 'button';
    copyPngBtn.className = 'ag-act-share-secondary';
    copyPngBtn.setAttribute('data-ag-share-action', 'copy-png');
    copyPngBtn.textContent = copy.shareCopyPng;
    copyPngBtn.addEventListener('click', async () => {
      try {
        const blob = await new Promise((resolve) => {
          if (typeof canvas.toBlob === 'function') canvas.toBlob(resolve, 'image/png');
          else resolve(null);
        });
        if (blob && win?.navigator?.clipboard && typeof win.navigator.clipboard.write === 'function' && typeof win.ClipboardItem === 'function') {
          await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': blob })]);
          statusEl.textContent = copy.shareCopiedPng;
          return;
        }
      } catch { }
      triggerDownload();
      statusEl.textContent = copy.shareCopyUnsupported;
    });

    const copyTextBtn = doc.createElement('button');
    copyTextBtn.type = 'button';
    copyTextBtn.className = 'ag-act-share-secondary';
    copyTextBtn.setAttribute('data-ag-share-action', 'copy-text');
    copyTextBtn.textContent = copy.shareCopyText;
    copyTextBtn.addEventListener('click', async () => {
      const txt = buildSharePlainText(snapshot, state);
      let ok = false;
      try {
        if (win?.navigator?.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
          await win.navigator.clipboard.writeText(txt);
          ok = true;
        }
      } catch { }
      if (!ok) {
        try {
          const ta = doc.createElement('textarea');
          ta.value = txt;
          ta.style.position = 'fixed';
          ta.style.left = '-9999px';
          doc.body.appendChild(ta);
          ta.select();
          doc.execCommand('copy');
          ta.remove();
        } catch { }
      }
      statusEl.textContent = copy.shareCopiedText;
    });

    subRow.appendChild(copyPngBtn);
    subRow.appendChild(copyTextBtn);
    actions.appendChild(dlBtn);
    actions.appendChild(subRow);
    actions.appendChild(statusEl);
    ctrlPane.appendChild(actions);

    dialog.appendChild(previewPane);
    dialog.appendChild(ctrlPane);
    backdrop.appendChild(dialog);
    (opts.mountRoot || doc.body).appendChild(backdrop);

    const getFocusable = () => Array.from(dialog.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])'));

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeModal();
        return;
      }
      if (ev.key === 'Tab') {
        const list = getFocusable();
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (ev.shiftKey && doc.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && doc.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    };

    const onBackdropClick = (ev) => {
      if (ev.target === backdrop) closeModal();
    };

    const onThemeChange = () => {
      redraw();
    };

    const closeModal = () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      backdrop.removeEventListener('click', onBackdropClick);
      win?.removeEventListener?.('ag-host-theme-palette-change', onThemeChange);
      backdrop.remove();
      const targetFocus = (triggerEl && triggerEl.isConnected !== false)
        ? triggerEl
        : (typeof opts.resolveReturnFocusEl === 'function' ? opts.resolveReturnFocusEl() : null);
      if (targetFocus && typeof targetFocus.focus === 'function' && targetFocus.isConnected !== false) {
        try { targetFocus.focus(); } catch { }
      }
    };

    backdrop.__agCloseShare = closeModal;
    closeBtn.addEventListener('click', closeModal);
    backdrop.addEventListener('click', onBackdropClick);
    doc.addEventListener('keydown', onKeyDown, true);
    win?.addEventListener?.('ag-host-theme-palette-change', onThemeChange);

    redraw();
    try { closeBtn.focus(); } catch { }

    return {
      close: closeModal,
      getCanvas: () => canvas,
      getState: () => ({ ...state }),
      getShareText: () => buildSharePlainText(snapshot, state)
    };
  }

  function createActivityDashboardController(container, deps = {}) {
    const doc = deps.document || container?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = deps.window || doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    if (!container || !doc) return null;
    ensureActivityStyles(doc);

    let currentLedger = deps.ledger || {};
    let currentLang = resolveLangCode(deps.lang || 'en');
    let state = {
      windowKey: WINDOW_KEYS.includes(deps.initialWindow) ? deps.initialWindow : '1Y',
      metric: METRIC_KEYS.includes(deps.initialMetric) ? deps.initialMetric : 'tokens',
      accountScope: String(deps.accountScope || 'all'),
      breakdownTab: BREAKDOWN_TABS.includes(deps.initialTab) ? deps.initialTab : 'models',
      selectedRange: null,
      crossFilter: null
    };
    let activeScopeMenu = null;
    let activeShareModal = null;
    let dragStartDate = null;
    let dragActive = false;
    let destroyed = false;
    let lastSnapshot = null;

    const root = markOwned(doc.createElement('section'));
    root.id = 'ag-activity-v2-root';
    root.setAttribute(ACTIVITY_ROOT_ATTR, 'true');
    container.appendChild(root);

    const closeScopeMenu = () => {
      if (activeScopeMenu) {
        activeScopeMenu.cleanup();
        activeScopeMenu = null;
      }
    };

    const getAccountOptions = (copy) => {
      const accounts = Array.isArray(currentLedger?.accounts) ? currentLedger.accounts : [];
      const opts = [
        {
          value: 'all',
          label: accounts.length > 1
            ? fmtTpl(copy.scopeAllCount, { n: accounts.length })
            : copy.scopeAllAccounts
        }
      ];
      const seen = new Set(['all']);
      for (const ac of accounts) {
        const k = String(ac?.accountScopeKey || ac?.accountId || ac?.email || '').trim();
        if (!k || seen.has(k.toLowerCase())) continue;
        seen.add(k.toLowerCase());
        opts.push({ value: k, label: String(ac?.email || ac?.name || k) });
      }
      for (const k of (Array.isArray(currentLedger?.accountScopeKeys) ? currentLedger.accountScopeKeys : [])) {
        const clean = String(k || '').trim();
        if (!clean || seen.has(clean.toLowerCase())) continue;
        seen.add(clean.toLowerCase());
        opts.push({
          value: clean,
          label: clean === 'unattributed'
            ? copy.scopeUnattributed
            : (clean === 'external' ? copy.scopeExternal : clean)
        });
      }
      if (!seen.has('external')) {
        opts.push({ value: 'external', label: copy.scopeExternal });
      }
      return opts;
    };

    const formatRowPrimaryVal = (row, tab) => {
      if (tab === 'workflows') {
        return row.sessions > 0 ? `${row.sessions} · ${row.sharePct}%` : '–';
      }
      if (state.metric === 'sessions') {
        const cnt = tab === 'models' ? (row.calls || row.sessions) : row.sessions;
        return `${cnt} · ${row.sharePct}%`;
      }
      if (state.metric === 'value') {
        return `${formatUsd(row.valueUSD)} · ${row.sharePct}%`;
      }
      return `${formatCompactTok(row.tokens)} · ${row.sharePct}%`;
    };

    const applyRangeSelection = (d1, d2) => {
      if (!d1) return;
      const start = d2 && d2 < d1 ? d2 : d1;
      const end = d2 && d2 < d1 ? d1 : (d2 || d1);
      if (
        state.selectedRange
        && state.selectedRange.startDate === start
        && state.selectedRange.endDate === end
      ) {
        state.selectedRange = null;
      } else {
        state.selectedRange = { startDate: start, endDate: end };
      }
      render();
    };

    const onWindowPointerUp = () => {
      if (!dragActive) return;
      dragActive = false;
      dragStartDate = null;
    };
    win?.addEventListener?.('pointerup', onWindowPointerUp);
    win?.addEventListener?.('mouseup', onWindowPointerUp);

    const render = () => {
      if (destroyed) return;
      closeScopeMenu();
      const copy = getActivityV2Copy(currentLang);
      const isRtl = typeof globalThis !== 'undefined' && typeof globalThis.__AG_IS_RTL_PANEL_LANG__ === 'function'
        ? Boolean(globalThis.__AG_IS_RTL_PANEL_LANG__(currentLang))
        : currentLang.toLowerCase().startsWith('ar');
      root.setAttribute('dir', isRtl ? 'rtl' : 'ltr');
      root.setAttribute('data-window', state.windowKey);
      root.setAttribute('data-metric', state.metric);
      root.setAttribute('data-account-scope', state.accountScope);

      const snapshot = computeActivityV2Snapshot(currentLedger, {
        lang: currentLang,
        windowKey: state.windowKey,
        metric: state.metric,
        accountScope: state.accountScope,
        selectedRange: state.selectedRange,
        crossFilter: state.crossFilter,
        todayStr: deps.todayStr
      });
      lastSnapshot = snapshot;

      while (root.firstChild) root.removeChild(root.firstChild);

      const head = doc.createElement('div');
      head.className = 'ag-act-head';
      const titleEl = doc.createElement('h2');
      titleEl.className = 'ag-act-title';
      titleEl.textContent = copy.title;
      const shareBtn = doc.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'ag-act-share-btn';
      shareBtn.setAttribute('data-ag-act-share', 'true');
      shareBtn.appendChild(createShareIconSvg(doc));
      const shareTxt = doc.createElement('span');
      shareTxt.textContent = copy.shareBtn;
      shareBtn.appendChild(shareTxt);
      shareBtn.addEventListener('click', () => {
        activeShareModal = openShareActivityModal(snapshot, {
          document: doc,
          window: win,
          triggerEl: shareBtn,
          resolveReturnFocusEl: () => root.querySelector('[data-ag-act-share="true"]'),
          mountRoot: deps.modalMountRoot || doc.body
        });
      });
      head.appendChild(titleEl);
      head.appendChild(shareBtn);
      root.appendChild(head);

      const toolbar = doc.createElement('div');
      toolbar.className = 'ag-act-toolbar';
      const leftGrp = doc.createElement('div');
      leftGrp.className = 'ag-act-toolbar-left';

      const winSeg = doc.createElement('div');
      winSeg.className = 'ag-act-seg';
      winSeg.setAttribute('role', 'group');
      winSeg.setAttribute('data-ag-act-windows', 'true');
      for (const wk of WINDOW_KEYS) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'ag-act-seg-btn';
        b.setAttribute('data-act-window', wk);
        b.setAttribute('aria-pressed', state.windowKey === wk ? 'true' : 'false');
        b.textContent = copy[`window${wk}`] || wk;
        b.addEventListener('click', () => {
          if (state.windowKey === wk) return;
          state.windowKey = wk;
          state.selectedRange = null;
          render();
        });
        winSeg.appendChild(b);
      }
      leftGrp.appendChild(winSeg);

      const scopeWrap = doc.createElement('div');
      scopeWrap.className = 'ag-act-scope-wrap';
      const accountOpts = getAccountOptions(copy);
      const curScopeOpt = accountOpts.find((o) => o.value.toLowerCase() === state.accountScope.toLowerCase()) || accountOpts[0];
      const scopeBtn = doc.createElement('button');
      scopeBtn.type = 'button';
      scopeBtn.className = 'ag-act-scope-trigger';
      scopeBtn.setAttribute('data-ag-act-account-trigger', 'true');
      scopeBtn.setAttribute('aria-haspopup', 'listbox');
      scopeBtn.setAttribute('aria-expanded', 'false');
      scopeBtn.setAttribute('aria-label', copy.accountMenuAria);
      const scopeLbl = doc.createElement('span');
      scopeLbl.className = 'ag-act-scope-label';
      scopeLbl.textContent = curScopeOpt.label;
      const scopeCaret = doc.createElement('span');
      scopeCaret.setAttribute('aria-hidden', 'true');
      scopeCaret.textContent = '▾';
      scopeBtn.appendChild(scopeLbl);
      scopeBtn.appendChild(scopeCaret);
      scopeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (activeScopeMenu) {
          closeScopeMenu();
          return;
        }
        const menu = markOwned(doc.createElement('div'));
        menu.className = 'ag-act-scope-menu';
        menu.setAttribute('role', 'listbox');
        menu.setAttribute('data-ag-act-account-menu', 'true');
        const rect = typeof scopeBtn.getBoundingClientRect === 'function'
          ? scopeBtn.getBoundingClientRect()
          : { left: 20, bottom: 80 };
        menu.style.left = `${Math.max(8, Math.round(rect.left))}px`;
        menu.style.top = `${Math.max(8, Math.round(rect.bottom + 6))}px`;
        for (const opt of accountOpts) {
          const ob = doc.createElement('button');
          ob.type = 'button';
          ob.className = 'ag-act-scope-opt';
          ob.setAttribute('role', 'option');
          ob.setAttribute('data-act-scope-val', opt.value);
          ob.setAttribute('aria-selected', opt.value.toLowerCase() === state.accountScope.toLowerCase() ? 'true' : 'false');
          const txtSp = doc.createElement('span');
          txtSp.textContent = opt.label;
          ob.appendChild(txtSp);
          ob.addEventListener('click', () => {
            const nextScope = opt.value;
            closeScopeMenu();
            if (state.accountScope !== nextScope) {
              state.accountScope = nextScope;
              state.selectedRange = null;
              if (typeof deps.onAccountScopeChange === 'function') {
                deps.onAccountScopeChange(nextScope);
              }
              render();
            }
          });
          menu.appendChild(ob);
        }
        doc.body.appendChild(menu);
        scopeBtn.setAttribute('aria-expanded', 'true');
        const onDocClick = (e) => {
          if (!menu.contains(e.target) && e.target !== scopeBtn) closeScopeMenu();
        };
        const onDocKey = (e) => {
          if (e.key === 'Escape') {
            closeScopeMenu();
            try { scopeBtn.focus(); } catch { }
          }
        };
        doc.addEventListener('click', onDocClick, true);
        doc.addEventListener('keydown', onDocKey, true);
        activeScopeMenu = {
          menu,
          cleanup: () => {
            doc.removeEventListener('click', onDocClick, true);
            doc.removeEventListener('keydown', onDocKey, true);
            scopeBtn.setAttribute('aria-expanded', 'false');
            menu.remove();
          }
        };
      });
      scopeWrap.appendChild(scopeBtn);
      leftGrp.appendChild(scopeWrap);

      const rightGrp = doc.createElement('div');
      rightGrp.className = 'ag-act-toolbar-right';
      const metSeg = doc.createElement('div');
      metSeg.className = 'ag-act-seg';
      metSeg.setAttribute('role', 'group');
      metSeg.setAttribute('data-ag-act-metrics', 'true');
      const metSpecs = [
        ['sessions', copy.metricSessions],
        ['tokens', copy.metricTokens],
        ['value', copy.metricValue]
      ];
      for (const [mk, mLbl] of metSpecs) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.className = 'ag-act-seg-btn';
        b.setAttribute('data-act-metric', mk);
        b.setAttribute('aria-pressed', state.metric === mk ? 'true' : 'false');
        b.textContent = mLbl;
        b.addEventListener('click', () => {
          if (state.metric === mk) return;
          state.metric = mk;
          render();
        });
        metSeg.appendChild(b);
      }
      rightGrp.appendChild(metSeg);

      toolbar.appendChild(leftGrp);
      toolbar.appendChild(rightGrp);
      root.appendChild(toolbar);

      const kpiGrid = doc.createElement('div');
      kpiGrid.className = 'ag-act-kpi-grid';
      kpiGrid.setAttribute('data-ag-act-kpis', 'true');
      const k = snapshot.kpis;
      const sinceStr = k.firstActiveDate ? formatShortMonthDay(k.firstActiveDate, currentLang) : '';
      const isValueMetric = state.metric === 'value';
      const fourthDelta = isValueMetric ? k.valueDeltaPct : k.tokensDeltaPct;
      const kpiItems = [
        {
          key: 'activeDays',
          label: copy.kpiActiveDays,
          val: String(k.activeDays),
          delta: k.daysDelta !== null ? `${k.daysDelta >= 0 ? '+' : ''}${k.daysDelta}${copy.dayUnit}` : '',
          trend: k.daysDelta !== null && k.daysDelta >= 0 ? 'up' : 'down',
          sub: sinceStr
            ? fmtTpl(copy.kpiActiveSub, { avg: k.avgDaysPerWeek, since: sinceStr })
            : fmtTpl(copy.kpiActiveSubNoSince, { avg: k.avgDaysPerWeek })
        },
        {
          key: 'streak',
          label: copy.kpiStreak,
          val: `${k.currentStreakDays}${copy.dayUnit}`,
          delta: '',
          trend: 'neutral',
          sub: fmtTpl(copy.kpiStreakSub, { wk: k.tolerantWeeks, best: k.bestStreakDays })
        },
        {
          key: 'sessions',
          label: copy.kpiSessions,
          val: String(k.mainSessions),
          delta: k.sessionsDeltaPct !== null ? `${k.sessionsDeltaPct >= 0 ? '+' : ''}${k.sessionsDeltaPct}%` : '',
          trend: k.sessionsDeltaPct !== null && k.sessionsDeltaPct >= 0 ? 'up' : 'down',
          sub: fmtTpl(copy.kpiSessionsSub, { n: k.subagents })
        },
        {
          key: 'tokensValue',
          label: isValueMetric ? copy.kpiValue : copy.kpiTokens,
          val: isValueMetric ? formatUsd(k.apiValueUSD) : formatCompactTok(k.tokens),
          delta: fourthDelta !== null ? `${fourthDelta >= 0 ? '+' : ''}${fourthDelta}%` : '',
          trend: fourthDelta !== null && fourthDelta >= 0 ? 'up' : 'down',
          sub: fmtTpl(copy.kpiCacheSub, { pct: k.cacheHitPct, tok: formatCompactTok(k.cacheReadTokens) })
        }
      ];
      for (const item of kpiItems) {
        const card = doc.createElement('div');
        card.className = 'ag-act-kpi-card';
        card.setAttribute('data-act-kpi', item.key);
        const lbl = doc.createElement('div');
        lbl.className = 'ag-act-kpi-lbl';
        lbl.textContent = item.label;
        const valRow = doc.createElement('div');
        valRow.className = 'ag-act-kpi-val-row';
        const valEl = doc.createElement('span');
        valEl.className = 'ag-act-kpi-val';
        valEl.textContent = item.val;
        valRow.appendChild(valEl);
        if (item.delta) {
          const dEl = doc.createElement('span');
          dEl.className = 'ag-act-delta';
          dEl.setAttribute('data-trend', item.trend);
          dEl.textContent = item.delta;
          valRow.appendChild(dEl);
        }
        const subEl = doc.createElement('div');
        subEl.className = 'ag-act-kpi-sub';
        subEl.textContent = item.sub;
        card.appendChild(lbl);
        card.appendChild(valRow);
        card.appendChild(subEl);
        kpiGrid.appendChild(card);
      }
      root.appendChild(kpiGrid);

      const moatStrip = doc.createElement('div');
      moatStrip.className = 'ag-act-moat-strip';
      moatStrip.setAttribute('data-ag-act-moat', 'true');
      const moatLeft = doc.createElement('div');
      moatLeft.className = 'ag-act-moat-left';
      const savedPill = doc.createElement('span');
      savedPill.className = 'ag-act-moat-pill';
      savedPill.setAttribute('data-ag-act-saved-pill', 'true');
      savedPill.textContent = fmtTpl(copy.kpiSavedSub, {
        api: formatUsd(k.apiValueUSD),
        saved: formatUsd(k.cacheSavedUSD)
      });
      moatLeft.appendChild(savedPill);

      const moatRight = doc.createElement('div');
      moatRight.className = 'ag-act-moat-right';
      const warmText = doc.createElement('span');
      warmText.setAttribute('data-ag-act-warm-diag', 'true');
      warmText.textContent = k.warmCacheMeasured
        ? fmtTpl(copy.kpiWarmDiag, { warm: k.warmCacheRatePct, cold: k.coldResendLossPct })
        : fmtTpl(copy.kpiWarmFallback, { warm: k.warmCacheRatePct, cold: k.coldResendLossPct });
      const warmBar = doc.createElement('div');
      warmBar.className = 'ag-act-warm-bar';
      const warmSeg = doc.createElement('span');
      warmSeg.className = 'ag-act-warm-seg';
      warmSeg.style.width = `${Math.max(0, Math.min(100, k.warmCacheRatePct))}%`;
      warmBar.appendChild(warmSeg);
      moatRight.appendChild(warmText);
      moatRight.appendChild(warmBar);
      moatStrip.appendChild(moatLeft);
      moatStrip.appendChild(moatRight);
      root.appendChild(moatStrip);

      const chartBox = doc.createElement('div');
      chartBox.className = 'ag-act-chart-box';
      chartBox.setAttribute('role', 'region');
      chartBox.setAttribute('aria-label', copy.chartAria);
      chartBox.setAttribute('data-ag-act-chart', state.windowKey === '1Y' ? 'heatmap' : 'bars');

      if (snapshot.hasCustomRange || snapshot.crossFilter) {
        const fBar = doc.createElement('div');
        fBar.className = 'ag-act-filter-bar';
        fBar.setAttribute('data-ag-act-filter-bar', 'true');
        if (snapshot.hasCustomRange) {
          const rChip = doc.createElement('span');
          rChip.className = 'ag-act-filter-chip';
          rChip.setAttribute('data-ag-act-range-chip', 'true');
          rChip.textContent = fmtTpl(copy.rangeChipLabel, {
            start: snapshot.activeStartStr,
            end: snapshot.activeEndStr
          });
          fBar.appendChild(rChip);
        }
        if (snapshot.crossFilter) {
          const cChip = doc.createElement('span');
          cChip.className = 'ag-act-filter-chip';
          cChip.setAttribute('data-ag-act-cross-chip', 'true');
          cChip.textContent = fmtTpl(copy.filterChipLabel, { label: snapshot.crossFilter.label });
          fBar.appendChild(cChip);
        }
        const clearBtn = doc.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'ag-act-clear-btn';
        clearBtn.setAttribute('data-ag-act-clear-filters', 'true');
        clearBtn.textContent = copy.clearFilters;
        clearBtn.addEventListener('click', () => {
          state.selectedRange = null;
          state.crossFilter = null;
          render();
        });
        fBar.appendChild(clearBtn);
        chartBox.appendChild(fBar);
      }

      if (state.windowKey === '1Y') {
        const scroll = doc.createElement('div');
        scroll.className = 'ag-act-hm-scroll';
        const monthsRow = doc.createElement('div');
        monthsRow.className = 'ag-act-hm-months';
        let lastMonth = '';
        let lastMonthCol = -99;
        for (let wi = 0; wi < snapshot.heatmapWeeks.length; wi += 1) {
          const wk = snapshot.heatmapWeeks[wi];
          const ym = wk.startDate.slice(0, 7);
          const nextWk = snapshot.heatmapWeeks[wi + 1];
          const isShortLeadingMonth = wi === 0 && nextWk && nextWk.startDate.slice(0, 7) !== ym;
          if (ym !== lastMonth && wk.days.some((d) => d.inRange) && !isShortLeadingMonth && wi - lastMonthCol >= 2) {
            lastMonth = ym;
            lastMonthCol = wi;
            const mBtn = doc.createElement('button');
            mBtn.type = 'button';
            mBtn.className = 'ag-act-hm-month-btn';
            mBtn.setAttribute('data-act-month', ym);
            mBtn.textContent = formatMonthShort(ym, currentLang);
            mBtn.addEventListener('click', () => {
              const dtStart = parseYmd(`${ym}-01`);
              if (!dtStart) return;
              const dtEnd = new Date(dtStart.getFullYear(), dtStart.getMonth() + 1, 0);
              const endStr = formatYmd(dtEnd) > snapshot.todayStr ? snapshot.todayStr : formatYmd(dtEnd);
              applyRangeSelection(`${ym}-01`, endStr);
            });
            monthsRow.appendChild(mBtn);
          } else {
            const sp = doc.createElement('span');
            monthsRow.appendChild(sp);
          }
        }
        scroll.appendChild(monthsRow);

        const hmGrid = doc.createElement('div');
        hmGrid.className = 'ag-act-hm-grid';
        hmGrid.setAttribute('data-ag-act-hm-grid', 'true');
        for (const wk of snapshot.heatmapWeeks) {
          const col = doc.createElement('div');
          col.className = 'ag-act-hm-col';
          for (const d of wk.days) {
            const cell = doc.createElement('button');
            cell.type = 'button';
            cell.className = 'ag-act-hm-cell';
            cell.setAttribute('data-act-date', d.date);
            cell.setAttribute('data-level', String(d.level));
            if (d.isFuture || !d.inRange) {
              cell.setAttribute('data-future', 'true');
              cell.disabled = true;
            } else {
              if (snapshot.hasCustomRange) {
                cell.setAttribute('data-selected', d.inSelected ? 'true' : 'false');
                if (!d.inSelected) cell.setAttribute('data-dimmed', 'true');
              }
              cell.title = `${d.date} · ${formatCompactTok(d.tokens)} tok · ${d.sessions} ${copy.metricSessions}`;
              cell.setAttribute('aria-label', cell.title);
              cell.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0) return;
                dragActive = true;
                dragStartDate = d.date;
              });
              cell.addEventListener('pointerenter', () => {
                if (dragActive && dragStartDate && dragStartDate !== d.date) {
                  const s = dragStartDate < d.date ? dragStartDate : d.date;
                  const e = dragStartDate < d.date ? d.date : dragStartDate;
                  state.selectedRange = { startDate: s, endDate: e };
                }
              });
              cell.addEventListener('pointerup', () => {
                if (dragActive && dragStartDate) {
                  const sDate = dragStartDate;
                  dragActive = false;
                  dragStartDate = null;
                  if (sDate === d.date) {
                    applyRangeSelection(d.date, d.date);
                  } else {
                    const s = sDate < d.date ? sDate : d.date;
                    const e = sDate < d.date ? d.date : sDate;
                    state.selectedRange = { startDate: s, endDate: e };
                    render();
                  }
                }
              });
              cell.addEventListener('click', (ev) => {
                if (ev.detail === 0) applyRangeSelection(d.date, d.date);
              });
            }
            col.appendChild(cell);
          }
          hmGrid.appendChild(col);
        }
        scroll.appendChild(hmGrid);
        chartBox.appendChild(scroll);
      } else {
        const barsWrap = doc.createElement('div');
        barsWrap.className = 'ag-act-bars-wrap';
        const plot = doc.createElement('div');
        plot.className = 'ag-act-bars-plot';
        plot.setAttribute('data-ag-act-bars-plot', 'true');
        const maxV = Math.max(1e-9, snapshot.maxSeriesVal);
        for (const pt of snapshot.series) {
          const slot = doc.createElement('button');
          slot.type = 'button';
          slot.className = 'ag-act-bar-slot';
          slot.setAttribute('data-act-date', pt.date);
          slot.setAttribute('data-act-bar', 'true');
          if (!(pt.value > 0)) slot.setAttribute('data-zero', 'true');
          if (snapshot.hasCustomRange) {
            slot.setAttribute('data-selected', pt.inSelected ? 'true' : 'false');
            if (!pt.inSelected) slot.setAttribute('data-dimmed', 'true');
          }
          slot.title = `${pt.date} · ${formatCompactTok(pt.tokens)} tok · ${pt.sessions} ${copy.metricSessions} · ${formatUsd(pt.valueUSD)}`;
          slot.setAttribute('aria-label', slot.title);
          const fill = doc.createElement('span');
          fill.className = 'ag-act-bar-fill';
          const pctH = pt.value > 0 ? Math.max(8, Math.round((pt.value / maxV) * 100)) : 2;
          fill.style.height = `${pctH}%`;
          slot.appendChild(fill);
          slot.addEventListener('pointerdown', (ev) => {
            if (ev.button !== 0) return;
            dragActive = true;
            dragStartDate = pt.date;
          });
          slot.addEventListener('pointerenter', () => {
            if (dragActive && dragStartDate && dragStartDate !== pt.date) {
              const s = dragStartDate < pt.date ? dragStartDate : pt.date;
              const e = dragStartDate < pt.date ? pt.date : dragStartDate;
              state.selectedRange = { startDate: s, endDate: e };
            }
          });
          slot.addEventListener('pointerup', () => {
            if (dragActive && dragStartDate) {
              const sDate = dragStartDate;
              dragActive = false;
              dragStartDate = null;
              if (sDate === pt.date) {
                applyRangeSelection(pt.date, pt.date);
              } else {
                const s = sDate < pt.date ? sDate : pt.date;
                const e = sDate < pt.date ? pt.date : sDate;
                state.selectedRange = { startDate: s, endDate: e };
                render();
              }
            }
          });
          slot.addEventListener('click', (ev) => {
            if (ev.detail === 0) applyRangeSelection(pt.date, pt.date);
          });
          plot.appendChild(slot);
        }
        barsWrap.appendChild(plot);

        const axis = doc.createElement('div');
        axis.className = 'ag-act-bars-axis';
        const len = snapshot.series.length;
        const tickIdxs = len > 4
          ? [0, Math.floor(len * 0.33), Math.floor(len * 0.66), len - 1]
          : (len > 0 ? [0, len - 1] : []);
        for (const ti of tickIdxs) {
          const sp = doc.createElement('span');
          sp.textContent = formatShortMonthDay(snapshot.series[ti]?.date || '', currentLang);
          axis.appendChild(sp);
        }
        barsWrap.appendChild(axis);
        chartBox.appendChild(barsWrap);
      }

      const chartFoot = doc.createElement('div');
      chartFoot.className = 'ag-act-chart-foot';
      const hintEl = doc.createElement('span');
      hintEl.textContent = state.windowKey === '1Y' ? copy.hintHeatmap : copy.hintBars;
      chartFoot.appendChild(hintEl);
      if (state.windowKey === '1Y') {
        const leg = doc.createElement('span');
        leg.className = 'ag-act-legend';
        const lessSp = doc.createElement('span');
        lessSp.textContent = copy.legendLess;
        leg.appendChild(lessSp);
        for (let lv = 0; lv <= 4; lv += 1) {
          const dot = doc.createElement('span');
          dot.className = 'ag-act-legend-dot';
          dot.setAttribute('data-level', String(lv));
          leg.appendChild(dot);
        }
        const moreSp = doc.createElement('span');
        moreSp.textContent = copy.legendMore;
        leg.appendChild(moreSp);
        chartFoot.appendChild(leg);
      }
      chartBox.appendChild(chartFoot);
      root.appendChild(chartBox);

      const bottomGrid = doc.createElement('div');
      bottomGrid.className = 'ag-act-bottom-grid';

      const bdCard = doc.createElement('div');
      bdCard.className = 'ag-act-subcard';
      bdCard.setAttribute('data-ag-act-breakdown', 'true');
      const bdHead = doc.createElement('div');
      bdHead.className = 'ag-act-subcard-head';
      const bdSeg = doc.createElement('div');
      bdSeg.className = 'ag-act-seg';
      bdSeg.setAttribute('role', 'tablist');
      const bdSpecs = [
        ['surfaces', copy.tabSurfaces],
        ['models', copy.tabModels],
        ['workflows', copy.tabWorkflows]
      ];
      for (const [tk, tLbl] of bdSpecs) {
        const tb = doc.createElement('button');
        tb.type = 'button';
        tb.className = 'ag-act-seg-btn';
        tb.setAttribute('role', 'tab');
        tb.setAttribute('data-act-tab', tk);
        tb.setAttribute('aria-selected', state.breakdownTab === tk ? 'true' : 'false');
        tb.textContent = tLbl;
        tb.addEventListener('click', () => {
          if (state.breakdownTab === tk) return;
          state.breakdownTab = tk;
          render();
        });
        bdSeg.appendChild(tb);
      }
      const bdPeriod = doc.createElement('span');
      bdPeriod.className = 'ag-act-subcard-meta';
      bdPeriod.textContent = buildShareCardPeriodLabel(snapshot, copy);
      bdHead.appendChild(bdSeg);
      bdHead.appendChild(bdPeriod);
      bdCard.appendChild(bdHead);

      const bdList = doc.createElement('div');
      bdList.className = 'ag-act-rank-list';
      bdList.setAttribute('data-ag-act-rank-list', state.breakdownTab);
      const curRows = snapshot.breakdowns[state.breakdownTab] || [];
      const dimKey = state.breakdownTab === 'surfaces' ? 'surface' : (state.breakdownTab === 'models' ? 'model' : 'workflow');
      if (!curRows.length) {
        const em = doc.createElement('div');
        em.className = 'ag-act-empty';
        em.textContent = copy.emptyBreakdown;
        bdList.appendChild(em);
      } else {
        for (const row of curRows) {
          const isPressed = Boolean(state.crossFilter && state.crossFilter.dimension === dimKey && state.crossFilter.key === row.key);
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'ag-act-rank-row';
          btn.setAttribute('data-act-row-dim', dimKey);
          btn.setAttribute('data-act-row-key', row.key);
          btn.setAttribute('aria-pressed', isPressed ? 'true' : 'false');
          const top = doc.createElement('div');
          top.className = 'ag-act-rank-top';
          const nameSp = doc.createElement('span');
          nameSp.className = 'ag-act-rank-name';
          nameSp.textContent = row.label;
          const valSp = doc.createElement('span');
          valSp.className = 'ag-act-rank-val';
          valSp.textContent = formatRowPrimaryVal(row, state.breakdownTab);
          top.appendChild(nameSp);
          top.appendChild(valSp);
          const track = doc.createElement('div');
          track.className = 'ag-act-rank-track';
          const fill = doc.createElement('div');
          fill.className = 'ag-act-rank-fill';
          fill.style.width = `${Math.max(row.sharePct > 0 ? 4 : 0, Math.min(100, row.sharePct))}%`;
          track.appendChild(fill);
          btn.appendChild(top);
          btn.appendChild(track);
          btn.addEventListener('click', () => {
            if (isPressed) {
              state.crossFilter = null;
            } else {
              state.crossFilter = { dimension: dimKey, key: row.key, label: row.label };
            }
            render();
          });
          bdList.appendChild(btn);
        }
      }
      bdCard.appendChild(bdList);

      const bdFoot = doc.createElement('div');
      bdFoot.className = 'ag-act-subcard-foot';
      const bdFootL = doc.createElement('span');
      const bdFootR = doc.createElement('span');
      if (state.breakdownTab === 'models') {
        bdFootL.textContent = fmtTpl(copy.modelsFootLeft, { pct: k.cacheHitPct, tok: formatCompactTok(k.cacheReadTokens) });
        bdFootR.textContent = fmtTpl(copy.modelsFootRight, { tok: formatCompactTok(k.outputTokens) });
      } else if (state.breakdownTab === 'surfaces') {
        bdFootL.textContent = state.crossFilter
          ? fmtTpl(copy.filteredPrefix, { label: state.crossFilter.label })
          : copy.clickRowToFilter;
        bdFootR.textContent = snapshot.breakdowns.topModel
          ? fmtTpl(copy.surfacesFootTop, { model: snapshot.breakdowns.topModel.label, pct: snapshot.breakdowns.topModel.sharePct })
          : '';
      } else {
        bdFootL.textContent = copy.workflowsFootLeft;
        bdFootR.textContent = fmtTpl(copy.workflowsFootRight, { avg: snapshot.breakdowns.avgSubagentsPerSession });
      }
      bdFoot.appendChild(bdFootL);
      bdFoot.appendChild(bdFootR);
      bdCard.appendChild(bdFoot);
      bottomGrid.appendChild(bdCard);

      const rhCard = doc.createElement('div');
      rhCard.className = 'ag-act-subcard';
      rhCard.setAttribute('data-ag-act-rhythm', 'true');
      const rhHead = doc.createElement('div');
      rhHead.className = 'ag-act-subcard-head';
      const rhTitle = doc.createElement('span');
      rhTitle.className = 'ag-act-subcard-title';
      rhTitle.textContent = copy.rhythmTitle;
      const rhPeak = doc.createElement('span');
      rhPeak.className = 'ag-act-subcard-meta';
      rhPeak.setAttribute('data-ag-act-peak', 'true');
      rhPeak.textContent = snapshot.rhythm.peak3h.hasPeak
        ? fmtTpl(copy.rhythmPeak, {
          start: formatPeakClock(snapshot.rhythm.peak3h.startHour),
          end: formatPeakClock(snapshot.rhythm.peak3h.endHour)
        })
        : copy.rhythmPeakEmpty;
      rhHead.appendChild(rhTitle);
      rhHead.appendChild(rhPeak);
      rhCard.appendChild(rhHead);

      const wdRow = doc.createElement('div');
      wdRow.className = 'ag-act-wd-row';
      const wdLbl = doc.createElement('span');
      wdLbl.className = 'ag-act-subcard-meta';
      wdLbl.setAttribute('data-ag-act-weekdays-pct', 'true');
      wdLbl.textContent = fmtTpl(copy.rhythmWeekdays, { pct: snapshot.rhythm.weekdayPct });
      const wdStrip = doc.createElement('div');
      wdStrip.className = 'ag-act-wd-strip';
      for (let i = 0; i < 7; i += 1) {
        const pill = doc.createElement('span');
        pill.className = 'ag-act-wd-pill';
        pill.setAttribute('data-weekday', String(i));
        pill.setAttribute('data-intensity', String(snapshot.rhythm.weekdayLevels[i] || 0));
        pill.textContent = copy[`weekdayShort${i}`] || '';
        wdStrip.appendChild(pill);
      }
      wdRow.appendChild(wdLbl);
      wdRow.appendChild(wdStrip);
      rhCard.appendChild(wdRow);

      const hrBars = doc.createElement('div');
      hrBars.className = 'ag-act-hourly-bars';
      hrBars.setAttribute('data-ag-act-hourly-bars', 'true');
      const maxHr = Math.max(1e-9, ...snapshot.rhythm.hourlyDist);
      const peakSet = new Set(snapshot.rhythm.peak3h.hours || []);
      for (let h = 0; h < 24; h += 1) {
        const v = safeNum(snapshot.rhythm.hourlyDist[h], 0);
        const bar = doc.createElement('span');
        bar.className = 'ag-act-hour-bar';
        bar.setAttribute('data-hour', String(h));
        if (v > 0) bar.setAttribute('data-active', 'true');
        if (peakSet.has(h) && snapshot.rhythm.peak3h.hasPeak) bar.setAttribute('data-peak', 'true');
        bar.style.height = `${v > 0 ? Math.max(10, Math.round((v / maxHr) * 100)) : 3}%`;
        bar.title = `${formatPeakClock(h)} · ${state.metric === 'tokens' ? formatCompactTok(v) : (state.metric === 'value' ? formatUsd(v) : Math.round(v))}`;
        hrBars.appendChild(bar);
      }
      rhCard.appendChild(hrBars);

      const hrAxis = doc.createElement('div');
      hrAxis.className = 'ag-act-hourly-axis';
      for (const lbl of ['00', '06', '12', '18', '23']) {
        const sp = doc.createElement('span');
        sp.textContent = lbl;
        hrAxis.appendChild(sp);
      }
      rhCard.appendChild(hrAxis);

      const rhFoot = doc.createElement('div');
      rhFoot.className = 'ag-act-subcard-foot';
      const wsEl = doc.createElement('span');
      wsEl.setAttribute('data-ag-act-top-ws', 'true');
      wsEl.textContent = fmtTpl(copy.rhythmTopWorkspace, {
        name: snapshot.rhythm.topWorkspace || copy.rhythmNoWorkspace
      });
      const runEl = doc.createElement('span');
      runEl.setAttribute('data-ag-act-longest-run', 'true');
      const runParts = [fmtTpl(copy.rhythmLongestRun, { dur: snapshot.rhythm.longestRunLabel })];
      if (snapshot.rhythm.avgTps > 0) {
        runParts.push(fmtTpl(copy.rhythmAvgSpeed, { tps: snapshot.rhythm.avgTps }));
      }
      runEl.textContent = runParts.join(' · ');
      rhFoot.appendChild(wsEl);
      rhFoot.appendChild(runEl);
      rhCard.appendChild(rhFoot);

      bottomGrid.appendChild(rhCard);
      root.appendChild(bottomGrid);
    };

    const onThemePaletteChange = () => {
      if (destroyed) return;
      root.setAttribute('data-theme-sync', String(Date.now()));
    };
    win?.addEventListener?.('ag-host-theme-palette-change', onThemePaletteChange);

    render();

    return {
      update(next = {}) {
        if (destroyed) return;
        if (next.ledger) currentLedger = next.ledger;
        if (next.lang) currentLang = resolveLangCode(next.lang);
        if (typeof next.accountScope === 'string' && next.accountScope !== state.accountScope) {
          state.accountScope = next.accountScope;
          state.selectedRange = null;
        }
        render();
      },
      setRange(startDate, endDate) {
        state.selectedRange = startDate ? { startDate, endDate: endDate || startDate } : null;
        render();
      },
      getSnapshot: () => lastSnapshot,
      getState: () => ({ ...state }),
      openShareModal: () => {
        if (!lastSnapshot) return null;
        activeShareModal = openShareActivityModal(lastSnapshot, {
          document: doc,
          window: win,
          triggerEl: root.querySelector('[data-ag-act-share="true"]'),
          resolveReturnFocusEl: () => root.querySelector('[data-ag-act-share="true"]'),
          mountRoot: deps.modalMountRoot || doc.body
        });
        return activeShareModal;
      },
      destroy() {
        destroyed = true;
        closeScopeMenu();
        try { activeShareModal?.close?.(); } catch { }
        activeShareModal = null;
        win?.removeEventListener?.('pointerup', onWindowPointerUp);
        win?.removeEventListener?.('mouseup', onWindowPointerUp);
        win?.removeEventListener?.('ag-host-theme-palette-change', onThemePaletteChange);
        root.remove();
      }
    };
  }

  const exported = {
    ACTIVITY_STYLE_ID,
    ACTIVITY_ROOT_ATTR,
    SHARE_MODAL_ID,
    ACTIVITY_V2_I18N,
    ACTIVITY_V2_CSS,
    SHARE_THEMES,
    getActivityV2Copy,
    normalizeModelDisplayName,
    computeActivityV2Snapshot,
    renderShareCardToCanvas,
    buildSharePlainText,
    openShareActivityModal,
    createActivityDashboardController
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (rootScope && typeof rootScope === 'object') {
    rootScope.AGActivityDashboard = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
