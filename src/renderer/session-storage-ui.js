(function (rootScope) {
  'use strict';

  const STYLE_ID = 'ag-session-storage-ui-styles';
  const SAFE_DELETE_MODAL_STYLE_ID = 'ag-safe-delete-modal-styles';
  const LITE_MODE_ATTR = 'data-ag-lite-mode';
  const LITE_MODE_EVENT_NAMES = Object.freeze(['ag:lite-mode-changed', 'ag-lite-mode-change']);
  const NATIVE_SIDEBAR_ROW_SELECTOR = '[data-testid="conversation-row-sidebar"]';

  function readDomLiteModeFlag(doc) {
    if (!doc) return null;
    try {
      const rootAttr = doc.documentElement && typeof doc.documentElement.getAttribute === 'function'
        ? doc.documentElement.getAttribute(LITE_MODE_ATTR)
        : null;
      const bodyAttr = doc.body && typeof doc.body.getAttribute === 'function'
        ? doc.body.getAttribute(LITE_MODE_ATTR)
        : null;
      if (rootAttr === 'true' || bodyAttr === 'true') return true;
      if (rootAttr === 'false' || bodyAttr === 'false') return false;
    } catch { }
    return null;
  }

  function extractLiteModeEventFlag(ev) {
    if (!ev || typeof ev !== 'object') return null;
    const detail = ev.detail;
    if (typeof detail === 'boolean') return detail;
    if (detail && typeof detail === 'object') {
      if (typeof detail.enabled === 'boolean') return detail.enabled;
      if (typeof detail.active === 'boolean') return detail.active;
      if (typeof detail.liteMode === 'boolean') return detail.liteMode;
      if (typeof detail.lite === 'boolean') return detail.lite;
    }
    return null;
  }

  function applyElementLiteModeAttr(el, active) {
    if (!el) return;
    if (active) {
      if (typeof el.setAttribute === 'function' && (typeof el.getAttribute !== 'function' || el.getAttribute(LITE_MODE_ATTR) !== 'true')) {
        el.setAttribute(LITE_MODE_ATTR, 'true');
      }
    } else if (typeof el.removeAttribute === 'function' && (typeof el.getAttribute !== 'function' || el.getAttribute(LITE_MODE_ATTR) !== null)) {
      el.removeAttribute(LITE_MODE_ATTR);
    }
  }
  const RECENT_SIDEBAR_ROW_SELECTOR = '[data-ag-recent-row="true"]';
  const SIDEBAR_ROW_SELECTOR = `${NATIVE_SIDEBAR_ROW_SELECTOR}, ${RECENT_SIDEBAR_ROW_SELECTOR}`;
  const SIDEBAR_BADGE_ATTR = 'data-ag-session-storage-badge';
  const SIDEBAR_BADGE_THEME_ATTR = 'data-ag-storage-theme';
  const SIDEBAR_ROW_MOUNT_ATTR = 'data-ag-has-storage-badge';
  const TOPBAR_WRAP_ID = 'ag-topbar-storage-wrap';
  const TOPBAR_PILL_ID = 'ag-topbar-storage-pill';
  const TOPBAR_POPOVER_ID = 'ag-topbar-storage-popover';
  const CLEANUP_MODAL_ID = 'ag-storage-cleanup-modal';
  const DRAFTS_CHANGED_EVENT = 'ag:composer-drafts-changed';
  const DRAFTS_WILL_RECLAIM_EVENT = 'ag:composer-drafts-will-reclaim';
  const COMPOSER_DRAFTS_LOCAL_CACHE_KEY = 'ag_composer_drafts_cache_v1';
  const BOOKMARKS_CHANGED_EVENT = 'ag:session-bookmarks-changed';
  const SIDEBAR_DECORATIONS_CHANGED_EVENT = 'ag:sidebar-decorations-changed';

  const KB_BYTES = 1024;
  const MB_BYTES = 1024 * 1024;
  const GB_BYTES = 1024 * 1024 * 1024;
  const LARGE_SESSION_WARN_BYTES = 50 * MB_BYTES;
  const HEAVY_MEDIA_RATIO_THRESHOLD = 0.60;
  const HEAVY_MEDIA_MIN_BYTES = 10 * MB_BYTES;
  const MODERATE_TOTAL_BYTES = 150 * MB_BYTES;
  const BLOATED_TOTAL_BYTES = 500 * MB_BYTES;
  const MODERATE_RECLAIM_BYTES = 15 * MB_BYTES;
  const BLOATED_RECLAIM_BYTES = 80 * MB_BYTES;
  const MAX_KNOWN_TITLES = 1000;
  const MUTATION_SYNC_DEBOUNCE_MS = 120;
  const PASSIVE_REFRESH_COOLDOWN_MS = 30000;
  const MINIMIZED_SCREEN_COORD_THRESHOLD = -30000;
  const SEARCH_INPUT_DEBOUNCE_MS = 80;
  const REFRESH_SPIN_TURN_MS = 570;
  const REFRESH_DONE_FEEDBACK_MS = 400;

  const VALID_SORT_KEYS = new Set(['time', 'total', 'media', 'reclaimable']);
  const VALID_AGE_FILTERS = new Set(['all', '7d', '30d', '90d', 'archived']);
  const MODAL_LAYOUT_STORAGE_KEY = 'ag_storage_modal_layout_v2';
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const VALID_CATEGORY_FILTERS = Object.freeze({
    transcript: 'transcriptBytes',
    media: 'mediaBytes',
    temp: 'tempSystemBytes',
    artifact: 'artifactOtherBytes'
  });

  const SVG_ICONS = Object.freeze({
    drive: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    cleanup: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    undo: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    pulse: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 20 9 4 6 12 2 12"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    filter: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.3-6"/><polyline points="21 3 21 8.5 15.5 8.5"/></svg>',
    draft: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>',
    bookmark: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
    prBadge: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/></svg>',
    archive: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
    unarchive: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 16v-5"/><path d="m9.5 13.5 2.5-2.5 2.5 2.5"/></svg>',
    folder: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    maximize: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>',
    shield: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    alert: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10.29 3.86-8.48 14.7A2 2 0 0 0 3.53 21h16.94a2 2 0 0 0 1.72-2.44l-8.48-14.7a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    chevronDown: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    arrowUp: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
    arrowDown: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
    external: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>'
  });

  const PSEUDO_CONVERSATION_IDS = new Set(['default', '_new', 'new', 'home', 'null', 'undefined', '.', '..']);
  const PANE_SLOT_ID_RE = /^(?:main[-_:]?pane|pane[-_:]?\d+|split[-_:]?pane[-_:]?\d*)$/i;

  function normalizeCleanSessionId(raw) {
    const val = String(raw == null ? '' : raw).trim();
    if (!val) return '';
    const lower = val.toLowerCase();
    if (PSEUDO_CONVERSATION_IDS.has(lower) || PANE_SLOT_ID_RE.test(val)) return '';
    if (val.includes('+') || val.includes('..') || /[/?#\\\s]/.test(val)) return '';
    return val.length <= 160 ? val : '';
  }

  function formatTemplate(str, vars) {
    if (!vars || typeof vars !== 'object') return String(str || '');
    return String(str || '').replace(/\{(\w+)\}/g, (_, key) => (
      vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : `{${key}}`
    ));
  }

  const SESSION_STORAGE_UI_I18N = Object.freeze({
    'zh-CN': Object.freeze({
      pillAria: '当前会话本地磁盘占用 {size}',
      popoverTitle: '当前会话磁盘占用明细',
      filesCount: '{count} 个文件',
      catTranscript: '对话记录',
      catMedia: '附件图片视频',
      catTemp: '系统临时日志',
      catArtifact: '产物与其他',
      protectedTag: '受保护',
      reclaimableTag: '可回收 {size}',
      openCenterBtn: '打开存储清理中心',
      modalTitle: '存储清理中心',
      modalSubtitle: '按四分类统计全部本地会话磁盘空间，仅回收过期临时日志与草稿，保留全部核心对话记录与产物',
      rescanBtn: '重新扫描',
      rescanAria: '重新扫描本地会话存储',
      closeAria: '关闭存储清理中心',
      overviewTotalLabel: '本地全部会话总占用',
      overviewSessionCount: '共 {count} 个会话 · {files} 个文件',
      overviewReclaimLabel: '可安全无损回收的临时空间',
      overviewReclaimHint: '过期截断命令输出与 scratch 草稿',
      overviewProtectedLabel: '核心对话与产物保护空间',
      overviewProtectedHint: '对话账本、媒体附件与产物文档均受保护',
      rankHeading: '会话存储排行榜',
      sortByTotal: '按总占用',
      sortByMedia: '按附件大小',
      sortByReclaimable: '按可回收大小',
      searchPlaceholder: '搜索会话标题或 ID...',
      selectAllReclaimable: '全选可回收会话',
      deselectAll: '取消全选',
      rowMediaMeta: '附件 {size}',
      rowReclaimMeta: '可回收 {size}',
      rowCleanMeta: '无临时缓存可清理',
      emptySessions: '暂无匹配的本地会话存储记录',
      selectedSummary: '已勾选 {count} 个会话 · 预计可安全释放 {size}',
      reclaimActionBtn: '安全回收选中会话的临时缓存（保留全部对话与产物，自动备份可撤销）',
      reclaimDisabledTip: '请先勾选包含可回收临时缓存的会话',
      reclaimingBusy: '正在备份至回收保险箱并释放临时缓存...',
      reclaimDoneMsg: '已安全释放 {size}（{files} 个临时文件），核心对话与产物完整保留',
      reclaimZeroMsg: '所选会话当前没有符合过期条件的临时缓存文件',
      reclaimErrorMsg: '清理未完成：{reason}',
      undoRestoreBtn: '撤销并还原备份',
      restoringBusy: '正在校验哈希并原位还原备份文件...',
      restoreDoneMsg: '已从备份保险箱原位还原 {size}（{files} 个文件）',
      restoreErrorMsg: '还原未完成：{reason}',
      largeWarnTip: '该会话磁盘占用超过 50 MB（{size}）',
      healthBarLabel: '空间健康快诊',
      healthGradeHealthy: '清爽健康',
      healthGradeModerate: '轻度膨胀',
      healthGradeBloated: '空间膨胀',
      healthDiagMetrics: '巨型 {huge} 个 · 重度附件 {media} 个 · 可回收 {reclaim}',
      healthTopPrefix: '前排大户: {items}',
      filterHugeChip: '仅看巨型会话 (>50MB)',
      filterHugeChipWithCount: '仅看巨型会话 (>50MB) · {count}',
      copyHealthBtn: '复制体检摘要',
      copiedHealthBtn: '已复制体检摘要',
      copiedHealthFeedback: '已复制 Markdown 空间体检摘要（{count} 个会话，总占用 {size}）',
      heavyMediaTag: '重度附件 {pct}%',
      emptyHugeSessions: '当前没有超过 50 MB 的巨型会话',
      mdTitle: '# 会话存储与空间膨胀体检摘要',
      mdGradeLine: '- 健康分级: {grade} ({score}/100)',
      mdTotalLine: '- 本地会话总占用: {size}（{count} 个会话，{files} 个文件）',
      mdReclaimLine: '- 可无损回收临时日志: {size}（{sessions} 个会话）',
      mdHugeLine: '- 巨型会话 (>50MB): {count} 个（合计 {size}）',
      mdHeavyMediaLine: '- 重度附件会话 (>=60% & >=10MB): {count} 个（附件合计 {size}）',
      mdTopHeading: '## Top 3 空间占用会话',
      mdTopItem: '- #{rank} {title}: {total}（附件 {media}，可回收 {reclaim}）',
      copySessionSummaryTip: '复制当前会话磁盘占用摘要',
      copiedSessionSummaryTip: '已复制当前会话占用摘要',
      popoverDraftRow: '输入框草稿备份',
      popoverDraftVal: '{size}',
      popoverDraftValWithFiles: '{files} 附件 · {size}',
      popoverClearDraftBtn: '清理备份',
      popoverClearingDraftBtn: '清理中...',
      pluginDraftsLabel: '输入框备份',
      pluginDraftsSummaryWithOrphans: '{count} 条（{size}，含 {files} 个附件；失效孤儿 {orphans} 条 {orphanSize}）',
      pluginDraftsSummaryWithOrphansNoFiles: '{count} 条（{size}；失效孤儿 {orphans} 条 {orphanSize}）',
      pluginDraftsSummaryClean: '{count} 条（{size}，含 {files} 个附件）',
      pluginDraftsSummaryTextOnly: '{count} 条（{size}）',
      pluginDraftsSummaryEmpty: '暂无输入框备份',
      pluginDraftsUnavailable: '自选草稿目录当前不可用',
      pluginDraftsCustomTag: '自选目录',
      clearCurrentDraftBtn: '清理当前会话草稿 ({size})',
      clearCurrentDraftEmptyBtn: '当前会话无草稿',
      clearCurrentDraftDisabledTip: '当前会话暂无已保存的输入框草稿备份',
      pruneOrphanDraftsBtn: '清理孤儿草稿 ({count})',
      pruneOrphanDraftsEmptyBtn: '无孤儿草稿',
      pruneOrphanDraftsTip: '清理已删除会话遗留的失效孤儿草稿与未引用碎片',
      pruneOrphanDraftsDisabledTip: '当前没有可清理的失效孤儿草稿',
      pruneOrphanDraftsUnavailableTip: '当前无法可靠枚举全部活跃会话，已暂停孤儿草稿清理以保护数据',
      clearAllDraftsBtn: '清空全部草稿',
      clearAllDraftsConfirmBtn: '再次点击确认清空',
      clearAllDraftsTip: '清空全部输入框草稿备份（需二次点击确认）',
      clearAllDraftsDisabledTip: '当前没有任何可清空的输入框草稿备份',
      reclaimDraftsBusy: '正在清理输入框备份并释放磁盘空间...',
      reclaimCurrentDraftDoneMsg: '已释放当前会话输入框备份（{size}），已自动备份可一键还原',
      reclaimCurrentDraftDirectDoneMsg: '已直接释放当前会话输入框备份（{size}，含大体积内容已跳过保险箱）',
      reclaimSessionDraftDoneMsg: '已释放该会话输入框备份（{size}），已自动备份可一键还原',
      reclaimSessionDraftDirectDoneMsg: '已直接释放该会话输入框备份（{size}，含大体积内容已跳过保险箱）',
      reclaimOrphanDraftsDoneMsg: '已清理 {count} 条失效孤儿草稿（释放 {size}），已自动备份可一键还原',
      reclaimOrphanDraftsDirectDoneMsg: '已直接清理 {count} 条失效孤儿草稿（释放 {size}）',
      reclaimAllDraftsDoneMsg: '已清空全部 {count} 条输入框草稿（释放 {size}），已自动备份可一键还原',
      reclaimAllDraftsDirectDoneMsg: '已直接清空全部 {count} 条输入框草稿（释放 {size}）',
      reclaimDraftsZeroMsg: '当前没有需要清理的输入框备份',
      restoreDraftsDoneMsg: '已从备份保险箱还原 {count} 条输入框草稿（{size}）',
      rowDraftPill: '草稿 {size}',
      rowDraftPillWithFiles: '草稿 {size} · {files} 附件',
      rowClearDraftBtn: '清草稿',
      sessionSwitchedAbortMsg: '检测到活跃会话已切换，已取消本次清理并刷新为当前会话',
      currentDraftTargetTitle: '仅清理当前会话（{target}）的输入框草稿备份',
      newChatTargetLabel: '新建对话',
      errDraftConcurrentModification: '检测到草稿在清理期间发生新编辑，已中止本次清理以保护最新草稿',
      errDraftLocationChanged: '检测到草稿存储目录在清理期间发生迁移，已中止本次清理以保护数据',
      errDraftLocationUnavailable: '当前自选草稿目录不可用，请检查目录状态后再试',
      errDraftLockBusy: '草稿存储正在被其他写入或迁移任务占用，请稍候重试',
      errDraftSnapshotReadFailed: '读取草稿备份快照失败，已中止清理以保护原数据',
      errDraftReclaimFailed: '输入框草稿清理操作未成功完成，请稍后重试',
      errDraftRestorePathMismatch: '草稿还原目标不在当前受管草稿目录下，已拒绝还原',
      errDraftRestoreFailed: '草稿快照还原未完成，请稍后重试',
      errReclaimInProgress: '当前已有存储清理任务正在执行，请稍候重试',
      errVaultOperationInProgress: '当前备份保险箱正在执行其他清理或还原任务，请稍候重试',
      errTxRestoreInProgress: '该备份事务正在还原中，请勿重复提交',
      errActiveSessionsDiscoveryFailed: '无法可靠枚举全部活跃会话，已中止孤儿清理以防误删',
      errActiveSessionsRequired: '缺少受管活跃会话列表，已拒绝执行孤儿清理以防误删',
      errScopeConversationMismatch: '目标会话标识与草稿范围不一致，已拦截清理',
      errInvalidScopeKeys: '未提供有效的目标会话或草稿标识',
      errInvalidReclaimMode: '不支持的清理模式请求',
      errConfirmationRequired: '执行存储清理需要显式确认',
      errInvalidConversationIds: '未提供有效的目标会话标识',
      errInvalidTxId: '无效的备份还原事务编号',
      errVaultPathUnsafe: '备份保险箱路径安全校验未通过，已拦截操作',
      errSymlinkPathBlocked: '检测到软链接或目录重解析点路径，已拦截操作',
      errTxNotFound: '未找到对应的备份保险箱清单',
      errManifestHashMismatch: '备份保险箱清单完整性校验未通过',
      errTxStateStagingNotRestorable: '该事务处于未提交残留状态，原文件未删除，无需还原',
      errTxStateNotRestorable: '当前事务状态不允许执行还原',
      errTxAlreadyRestored: '该备份事务已完成还原，无需重复操作',
      errBlobDecompressLimitExceeded: '备份数据块体积超过安全解压上限，已中止操作',
      errSessionDirOutsideManagedBrain: '还原目标不在当前受管会话目录下，已拦截操作',
      errBusyOrUnavailable: '存储清理服务当前正忙或暂不可用',
      errOperationFailed: '存储操作未完成，请稍后重试',
      pluginBarLabel: '插件写入与书签管控',
      pluginSummaryWithOrphans: '插件磁盘写入 {total} · 书签 {count} 条（{bmSize}，含 {orphans} 条失效孤儿书签 {orphanSize}）',
      pluginSummaryClean: '插件磁盘写入 {total} · 书签 {count} 条（{bmSize}，全部有效）',
      pluginSummaryEmpty: '插件磁盘写入 {total} · 暂无持久化书签',
      pruneOrphanBookmarksBtn: '清理孤儿书签 ({count})',
      pruneOrphanBookmarksEmptyBtn: '无孤儿书签',
      pruneOrphanBookmarksTip: '清理已删除会话遗留的失效孤儿书签',
      pruneOrphanBookmarksDisabledTip: '当前没有可清理的失效孤儿书签',
      pruneOrphanBookmarksUnavailableTip: '当前无法可靠枚举全部活跃会话，已暂停孤儿书签清理以保护数据',
      clearAllBookmarksBtn: '清空全部书签',
      clearAllBookmarksConfirmBtn: '再次点击确认清空',
      clearAllBookmarksTip: '清空全部持久化书签（需二次点击确认）',
      clearAllBookmarksDisabledTip: '当前没有任何可清空的持久化书签',
      reclaimBookmarksBusy: '正在备份至回收保险箱并清理书签...',
      reclaimOrphanDoneMsg: '已清理 {count} 条失效孤儿书签（释放 {size}），已自动备份可一键还原',
      reclaimAllBookmarksDoneMsg: '已清空全部 {count} 条持久化书签（释放 {size}），已自动备份可一键还原',
      reclaimBookmarksZeroMsg: '当前没有需要清理的持久化书签',
      restoreBookmarksDoneMsg: '已从备份保险箱还原 {count} 条持久化书签（{size}）',
      popoverBookmarkRow: '持久化书签',
      popoverBookmarkVal: '{count} 条 · {size}',
      errBookmarksStoreReadFailed: '无法安全读取书签文件，已中止操作以防数据丢失',
      errBookmarksStoreCorrupted: '书签文件损坏且未能完成隔离备份，已中止写入以保护原文件',
      errBookmarksReclaimFailed: '书签清理操作未成功完成，请稍后重试',
      errBookmarkRestorePathMismatch: '书签还原目标不在当前受管书签目录下，已拒绝还原',
      decorBarLabel: '侧栏 PR 徽章缓存',
      decorSummaryWithOrphans: '共 {count} 条缓存（{size}，含 {orphans} 条失效孤儿 {orphanSize}）',
      decorSummaryClean: '共 {count} 条缓存（{size}，全部有效）',
      decorSummaryEmpty: '暂无持久化 PR 徽章缓存',
      pruneOrphanDecorBtn: '清理孤儿缓存 ({count})',
      pruneOrphanDecorEmptyBtn: '无孤儿缓存',
      pruneOrphanDecorTip: '清理已删除会话遗留的失效 PR 徽章缓存',
      pruneOrphanDecorDisabledTip: '当前没有可清理的失效 PR 徽章缓存',
      pruneOrphanDecorUnavailableTip: '当前无法可靠枚举全部活跃会话，已暂停孤儿缓存清理以保护数据',
      clearAllDecorBtn: '清空全部缓存',
      clearAllDecorConfirmBtn: '再次点击确认清空',
      clearAllDecorTip: '清空全部持久化 PR 徽章缓存（需二次点击确认）',
      clearAllDecorDisabledTip: '当前没有任何可清空的 PR 徽章缓存',
      reclaimDecorBusy: '正在备份至回收保险箱并清理 PR 徽章缓存...',
      reclaimOrphanDecorDoneMsg: '已清理 {count} 条失效孤儿 PR 徽章缓存（释放 {size}），已自动备份可一键还原',
      reclaimAllDecorDoneMsg: '已清空全部 {count} 条 PR 徽章缓存（释放 {size}），已自动备份可一键还原',
      reclaimDecorZeroMsg: '当前没有需要清理的 PR 徽章缓存',
      restoreDecorDoneMsg: '已从备份保险箱还原 {count} 条 PR 徽章缓存（{size}）',
      popoverDecorRow: 'PR 徽章缓存',
      popoverDecorVal: '{count} 条 · {size}',
      errDecorStoreReadFailed: '无法安全读取 PR 徽章缓存文件，已中止操作以防数据丢失',
      errDecorStoreCorrupted: 'PR 徽章缓存文件损坏且未隔离，已中止写入以保护原文件',
      errDecorReclaimFailed: 'PR 徽章缓存清理未完成，请稍后重试',
      errDecorRestorePathMismatch: 'PR 徽章缓存还原目标不在当前受管状态下，已拒绝还原',
      tabFocusSession: '当前会话',
      tabAllSessions: '全部会话',
      tabGlobalCache: '全局缓存与保险箱',
      maximizeAria: '展开/还原窗口尺寸',
      collapseOverviewBtn: '折叠总览',
      expandOverviewBtn: '展开总览',
      sortByTime: '按时间',
      sortDirAscTitle: '正序（最久未用 / 最小优先）',
      sortDirDescTitle: '降序（最近活跃 / 最大优先）',
      sortDirTimeAsc: '最久未用',
      sortDirTimeDesc: '最近活跃',
      filterAgeAll: '全部',
      filterAge7d: '> 7 天',
      filterAge30d: '> 30 天',
      filterAge90d: '> 90 天',
      filterArchivedBox: '已归档 ({count})',
      protectRecentLabel: '保护近 7 天新会话与置顶',
      currentAnchorPrefix: '当前所在会话',
      currentAnchorLocateBtn: '定位高亮',
      currentAnchorFocusBtn: '切回当前会话',
      switchToGlobalBtn: '查看全部会话',
      promptFallbackBadge: '首句预览',
      archivedBadge: '已归档',
      pinnedBadge: '已置顶',
      currentSessionBadge: '当前会话',
      runningBadge: '运行中',
      rankLabel: '体积排名 #{rank} / {total}',
      focusNoSessionHint: '当前未定位到活跃会话，请从左侧栏或「全部会话」选择一个会话查看。',
      focusReclaimCardTitle: 'L1 可安全回收的临时文件明细',
      focusReclaimActionBtn: '仅清理本会话临时缓存 ({size})',
      focusReclaimNoneBtn: '本会话无需清理临时缓存',
      focusOpenDirBtn: '打开本地目录',
      focusOpenConvBtn: '打开会话',
      focusCompanionCardTitle: '本会话附属数据（就地管理）',
      focusDraftRowLabel: '输入框草稿',
      focusDraftEmpty: '当前会话无输入框草稿',
      focusClearDraftBtn: '清空本会话草稿',
      focusBookmarkRowLabel: '持久化书签',
      focusBookmarkEmpty: '当前会话无持久化书签',
      focusBookmarkExpand: '展开查看 {count} 条书签摘要',
      focusClearBookmarkBtn: '清空本会话书签',
      focusLifecycleTitle: 'L2 / L3 会话生命周期管理',
      actionArchiveBtn: '归档会话',
      actionUnarchiveBtn: '取消归档',
      actionDeleteBtn: '删除会话...',
      batchArchiveBtn: '批量归档 ({count})',
      batchUnarchiveBtn: '批量取消归档 ({count})',
      batchDeleteBtn: '删除 ({count})...',
      reclaimKindStepOutput: '截断命令输出',
      reclaimKindTaskLog: '后台任务日志',
      reclaimKindScratch: '临时草稿 (scratch)',
      reclaimKindSystemTemp: '其他系统临时文件',
      reclaimKindCountSize: '{count} 个文件 · {size}',
      inspectorSelectHint: '点击左侧任意会话即可在此就地查看详情、管理草稿与书签，或执行归档与删除。',
      vaultCardTitle: '安全回收保险箱（7 天内可无损撤销）',
      vaultSummaryText: '当前备份占用 {size} · 共 {count} 条可还原事务',
      vaultEmptyText: '当前回收保险箱为空，无需释放额外备份空间',
      vaultRestoreItemBtn: '一键还原',
      vaultEmptyAllBtn: '清空保险箱释放磁盘',
      vaultEmptyAllConfirmBtn: '再次点击确认清空保险箱',
      vaultEmptiedMsg: '已清空保险箱内 {count} 条备份事务，立即释放 {size} 物理磁盘空间',
      confirmArchiveTitle: '确认归档会话（接入软件原生归档）',
      confirmArchiveDesc: '即将通过 Antigravity 原生协议归档以下 {count} 个会话。归档后随时可在左侧栏「归档箱」或本中心「已归档」筛选中查看并一键取消归档。',
      confirmArchiveSlimCheck: '归档同时顺便瘦身（安全清理可回收临时日志 {size}）',
      confirmArchiveSubmitBtn: '确认归档',
      confirmDeleteTitle: '删除会话（六道安全边界校验）',
      confirmDeleteRunningWarn: '已硬拦截 {count} 个正在运行或刚写入的活跃会话，将自动跳过以防数据损坏。',
      confirmDeleteActiveWarn: '目标包含当前正在查看的会话，删除前将自动安全跳转新建对话并排空输入框草稿锁。',
      confirmDeleteTokenLabel: '防串台冻结校验码',
      confirmDeleteCascadeTitle: '将执行五位一体全链路联动清除：',
      confirmDeleteCascadeItems: '1) 软件原生会话记录 · 2) brain/<id>/ 目录 · 3) conversations/*.pb 与 .sqlite* · 4) annotations/*.pbtxt · 5) 关联草稿 ({drafts})、书签 ({bookmarks}) 与标签状态。共享媒体池 media_cas/ 严格隔离不受影响。',
      confirmDeleteModeVault: '移入安全保险箱（默认推荐 · 7 天内支持 SHA-256 一键无损还原）',
      confirmDeleteModePermanent: '永久删除并立即释放物理硬盘空间（跳过备份，不可撤销）',
      confirmDeletePhraseLabel: '永久删除需手动输入 DELETE 解锁：',
      confirmDeleteSubmitVault: '安全删除并备份 ({count})',
      confirmDeleteSubmitPermanent: '永久删除 ({count})',
      confirmCancelBtn: '取消',
      archiveDoneMsg: '已通过原生协议归档 {count} 个会话',
      archiveSlimDoneMsg: '已归档 {count} 个会话并安全瘦身 {size}',
      unarchiveDoneMsg: '已取消归档 {count} 个会话，现已回到活跃列表',
      deleteVaultDoneMsg: '已安全删除 {count} 个会话（释放 {size}），备份已存入保险箱可一键撤销',
      deletePermanentDoneMsg: '已永久删除 {count} 个会话，立即释放 {size} 物理磁盘空间',
      reclaimSessionBookmarksDoneMsg: '已清理本会话 {count} 条书签（释放 {size}），已备份至保险箱可一键还原',
      openDirDoneMsg: '已在系统文件管理器中打开会话目录',
      resizeHeightAria: '上下拖拽调整磁盘管理中心高度',
      resizeSplitAria: '左右拖拽调整列表与检查器宽度',
      ageJustNow: '刚刚活跃',
      ageHoursAgo: '{n} 小时前',
      ageDaysAgo: '{n} 天前',
      ageUnknown: '时间未知'
    }),
    'zh-TW': Object.freeze({
      pillAria: '目前對話本機磁碟佔用 {size}',
      popoverTitle: '目前對話磁碟佔用明細',
      filesCount: '{count} 個檔案',
      catTranscript: '對話紀錄',
      catMedia: '附件圖片與影片',
      catTemp: '系統暫存日誌',
      catArtifact: '產物與其他',
      protectedTag: '受保護',
      reclaimableTag: '可回收 {size}',
      openCenterBtn: '開啟儲存空間清理中心',
      modalTitle: '儲存空間清理中心',
      modalSubtitle: '依四分類統計全部本機對話磁碟空間，僅回收過期暫存日誌與草稿，保留全部核心對話紀錄與產物',
      rescanBtn: '重新掃描',
      rescanAria: '重新掃描本機對話儲存空間',
      closeAria: '關閉儲存空間清理中心',
      overviewTotalLabel: '本機全部對話總佔用',
      overviewSessionCount: '共 {count} 個對話 · {files} 個檔案',
      overviewReclaimLabel: '可安全無損回收的暫存空間',
      overviewReclaimHint: '過期截斷命令輸出與 scratch 草稿',
      overviewProtectedLabel: '核心對話與產物保護空間',
      overviewProtectedHint: '對話帳本、媒體附件與產物文件均受保護',
      rankHeading: '對話儲存空間排行榜',
      sortByTotal: '依總佔用',
      sortByMedia: '依附件大小',
      sortByReclaimable: '依可回收大小',
      searchPlaceholder: '搜尋對話標題或 ID...',
      selectAllReclaimable: '全選可回收對話',
      deselectAll: '取消全選',
      rowMediaMeta: '附件 {size}',
      rowReclaimMeta: '可回收 {size}',
      rowCleanMeta: '無暫存快取可清理',
      emptySessions: '暫無符合的本機對話儲存紀錄',
      selectedSummary: '已勾選 {count} 個對話 · 預計可安全釋放 {size}',
      reclaimActionBtn: '安全回收所選對話的暫存快取（保留全部對話與產物，自動備份可復原）',
      reclaimDisabledTip: '請先勾選包含可回收暫存快取的對話',
      reclaimingBusy: '正在備份至回收保險箱並釋放暫存快取...',
      reclaimDoneMsg: '已安全釋放 {size}（{files} 個暫存檔案），核心對話與產物完整保留',
      reclaimZeroMsg: '所選對話目前沒有符合過期條件的暫存快取檔案',
      reclaimErrorMsg: '清理未完成：{reason}',
      undoRestoreBtn: '復原並還原備份',
      restoringBusy: '正在校驗雜湊並原位還原備份檔案...',
      restoreDoneMsg: '已從備份保險箱原位還原 {size}（{files} 個檔案）',
      restoreErrorMsg: '還原未完成：{reason}',
      largeWarnTip: '此對話磁碟佔用超過 50 MB（{size}）',
      healthBarLabel: '空間健康快診',
      healthGradeHealthy: '清爽健康',
      healthGradeModerate: '輕度膨脹',
      healthGradeBloated: '空間膨脹',
      healthDiagMetrics: '巨型 {huge} 個 · 重度附件 {media} 個 · 可回收 {reclaim}',
      healthTopPrefix: '前排大戶: {items}',
      filterHugeChip: '僅看巨型對話 (>50MB)',
      filterHugeChipWithCount: '僅看巨型對話 (>50MB) · {count}',
      copyHealthBtn: '複製健檢摘要',
      copiedHealthBtn: '已複製健檢摘要',
      copiedHealthFeedback: '已複製 Markdown 空間健檢摘要（{count} 個對話，總佔用 {size}）',
      heavyMediaTag: '重度附件 {pct}%',
      emptyHugeSessions: '目前沒有超過 50 MB 的巨型對話',
      mdTitle: '# 對話儲存空間與膨脹健檢摘要',
      mdGradeLine: '- 健康分級: {grade} ({score}/100)',
      mdTotalLine: '- 本機對話總佔用: {size}（{count} 個對話，{files} 個檔案）',
      mdReclaimLine: '- 可無損回收暫存日誌: {size}（{sessions} 個對話）',
      mdHugeLine: '- 巨型對話 (>50MB): {count} 個（合計 {size}）',
      mdHeavyMediaLine: '- 重度附件對話 (>=60% & >=10MB): {count} 個（附件合計 {size}）',
      mdTopHeading: '## Top 3 空間佔用對話',
      mdTopItem: '- #{rank} {title}: {total}（附件 {media}，可回收 {reclaim}）',
      copySessionSummaryTip: '複製目前對話磁碟佔用摘要',
      copiedSessionSummaryTip: '已複製目前對話佔用摘要',
      popoverDraftRow: '輸入框草稿備份',
      popoverDraftVal: '{size}',
      popoverDraftValWithFiles: '{files} 附件 · {size}',
      popoverClearDraftBtn: '清理備份',
      popoverClearingDraftBtn: '清理中...',
      pluginDraftsLabel: '輸入框備份',
      pluginDraftsSummaryWithOrphans: '{count} 則（{size}，含 {files} 個附件；失效孤兒 {orphans} 則 {orphanSize}）',
      pluginDraftsSummaryWithOrphansNoFiles: '{count} 則（{size}；失效孤兒 {orphans} 則 {orphanSize}）',
      pluginDraftsSummaryClean: '{count} 則（{size}，含 {files} 個附件）',
      pluginDraftsSummaryTextOnly: '{count} 則（{size}）',
      pluginDraftsSummaryEmpty: '暫無輸入框備份',
      pluginDraftsUnavailable: '自選草稿目錄目前無法使用',
      pluginDraftsCustomTag: '自選目錄',
      clearCurrentDraftBtn: '清理目前對話草稿 ({size})',
      clearCurrentDraftEmptyBtn: '目前對話無草稿',
      clearCurrentDraftDisabledTip: '目前對話暫無已儲存的輸入框草稿備份',
      pruneOrphanDraftsBtn: '清理孤兒草稿 ({count})',
      pruneOrphanDraftsEmptyBtn: '無孤兒草稿',
      pruneOrphanDraftsTip: '清理已刪除對話遺留的失效孤兒草稿與未引用碎片',
      pruneOrphanDraftsDisabledTip: '目前沒有可清理的失效孤兒草稿',
      pruneOrphanDraftsUnavailableTip: '目前無法可靠列舉全部活躍對話，已暫停孤兒草稿清理以保護資料',
      clearAllDraftsBtn: '清空全部草稿',
      clearAllDraftsConfirmBtn: '再次點擊確認清空',
      clearAllDraftsTip: '清空全部輸入框草稿備份（需二次點擊確認）',
      clearAllDraftsDisabledTip: '目前沒有任何可清空的輸入框草稿備份',
      reclaimDraftsBusy: '正在清理輸入框備份並釋放磁碟空間...',
      reclaimCurrentDraftDoneMsg: '已釋放目前對話輸入框備份（{size}），已自動備份可一鍵還原',
      reclaimCurrentDraftDirectDoneMsg: '已直接釋放目前對話輸入框備份（{size}，含大體積內容已略過保險箱）',
      reclaimSessionDraftDoneMsg: '已釋放該對話輸入框備份（{size}），已自動備份可一鍵還原',
      reclaimSessionDraftDirectDoneMsg: '已直接釋放該對話輸入框備份（{size}，含大體積內容已略過保險箱）',
      reclaimOrphanDraftsDoneMsg: '已清理 {count} 則失效孤兒草稿（釋放 {size}），已自動備份可一鍵還原',
      reclaimOrphanDraftsDirectDoneMsg: '已直接清理 {count} 則失效孤兒草稿（釋放 {size}）',
      reclaimAllDraftsDoneMsg: '已清空全部 {count} 則輸入框草稿（釋放 {size}），已自動備份可一鍵還原',
      reclaimAllDraftsDirectDoneMsg: '已直接清空全部 {count} 則輸入框草稿（釋放 {size}）',
      reclaimDraftsZeroMsg: '目前沒有需要清理的輸入框備份',
      restoreDraftsDoneMsg: '已從備份保險箱還原 {count} 則輸入框草稿（{size}）',
      rowDraftPill: '草稿 {size}',
      rowDraftPillWithFiles: '草稿 {size} · {files} 附件',
      rowClearDraftBtn: '清草稿',
      sessionSwitchedAbortMsg: '偵測到活躍對話已切換，已取消本次清理並更新為目前對話',
      currentDraftTargetTitle: '僅清理目前對話（{target}）的輸入框草稿備份',
      newChatTargetLabel: '新增對話',
      errDraftConcurrentModification: '偵測到草稿在清理期間發生新編輯，已中止本次清理以保護最新草稿',
      errDraftLocationChanged: '偵測到草稿儲存目錄在清理期間發生遷移，已中止本次清理以保護資料',
      errDraftLocationUnavailable: '目前自選草稿目錄無法使用，請檢查目錄狀態後再試',
      errDraftLockBusy: '草稿儲存正在被其他寫入或遷移工作佔用，請稍候重試',
      errDraftSnapshotReadFailed: '讀取草稿備份快照失敗，已中止清理以保護原資料',
      errDraftReclaimFailed: '輸入框草稿清理操作未完成，請稍後重試',
      errDraftRestorePathMismatch: '草稿還原目標不在目前受管草稿目錄下，已拒絕還原',
      errDraftRestoreFailed: '草稿快照還原未完成，請稍後重試',
      errReclaimInProgress: '目前已有儲存空間清理工作正在執行，請稍候重試',
      errVaultOperationInProgress: '目前備份保險箱正在執行其他清理或還原工作，請稍候重試',
      errTxRestoreInProgress: '此備份交易正在還原中，請勿重複送出',
      errActiveSessionsDiscoveryFailed: '無法可靠列舉全部活躍對話，已中止孤兒清理以防誤刪',
      errActiveSessionsRequired: '缺少受管活躍對話清單，已拒絕執行孤兒清理以防誤刪',
      errScopeConversationMismatch: '目標對話識別與草稿範圍不一致，已攔截清理',
      errInvalidScopeKeys: '未提供有效的目標對話或草稿識別',
      errInvalidReclaimMode: '不支援的清理模式請求',
      errConfirmationRequired: '執行儲存空間清理需要明確確認',
      errInvalidConversationIds: '未提供有效的目標對話識別',
      errInvalidTxId: '無效的備份還原交易編號',
      errVaultPathUnsafe: '備份保險箱路徑安全校驗未通過，已攔截操作',
      errSymlinkPathBlocked: '偵測到符號連結或目錄重解析點路徑，已攔截操作',
      errTxNotFound: '找不到對應的備份保險箱清單',
      errManifestHashMismatch: '備份保險箱清單完整性校驗未通過',
      errTxStateStagingNotRestorable: '此交易處於未提交殘留狀態，原檔案未刪除，無需還原',
      errTxStateNotRestorable: '目前交易狀態不允許執行還原',
      errTxAlreadyRestored: '此備份交易已完成還原，無需重複操作',
      errBlobDecompressLimitExceeded: '備份資料區塊體積超過安全解壓上限，已中止操作',
      errSessionDirOutsideManagedBrain: '還原目標不在目前受管對話目錄下，已攔截操作',
      errBusyOrUnavailable: '儲存空間清理服務目前忙碌中或暫時無法使用',
      errOperationFailed: '儲存空間操作未完成，請稍後重試',
      pluginBarLabel: '外掛寫入與書籤管控',
      pluginSummaryWithOrphans: '外掛磁碟寫入 {total} · 書籤 {count} 則（{bmSize}，含 {orphans} 則失效孤兒書籤 {orphanSize}）',
      pluginSummaryClean: '外掛磁碟寫入 {total} · 書籤 {count} 則（{bmSize}，全部有效）',
      pluginSummaryEmpty: '外掛磁碟寫入 {total} · 暫無持久化書籤',
      pruneOrphanBookmarksBtn: '清理孤兒書籤 ({count})',
      pruneOrphanBookmarksEmptyBtn: '無孤兒書籤',
      pruneOrphanBookmarksTip: '清理已刪除對話遺留的失效孤兒書籤',
      pruneOrphanBookmarksDisabledTip: '目前沒有可清理的失效孤兒書籤',
      pruneOrphanBookmarksUnavailableTip: '目前無法可靠列舉全部活躍對話，已暫停孤兒書籤清理以保護資料',
      clearAllBookmarksBtn: '清空全部書籤',
      clearAllBookmarksConfirmBtn: '再次點擊確認清空',
      clearAllBookmarksTip: '清空全部持久化書籤（需二次點擊確認）',
      clearAllBookmarksDisabledTip: '目前沒有任何可清空的持久化書籤',
      reclaimBookmarksBusy: '正在備份至回收保險箱並清理書籤...',
      reclaimOrphanDoneMsg: '已清理 {count} 則失效孤兒書籤（釋放 {size}），已自動備份可一鍵還原',
      reclaimAllBookmarksDoneMsg: '已清空全部 {count} 則持久化書籤（釋放 {size}），已自動備份可一鍵還原',
      reclaimBookmarksZeroMsg: '目前沒有需要清理的持久化書籤',
      restoreBookmarksDoneMsg: '已從備份保險箱還原 {count} 則持久化書籤（{size}）',
      popoverBookmarkRow: '持久化書籤',
      popoverBookmarkVal: '{count} 則 · {size}',
      errBookmarksStoreReadFailed: '無法安全讀取書籤檔案，已中止操作以防資料遺失',
      errBookmarksStoreCorrupted: '書籤檔案格式損毀且未能完成隔離備份，已中止寫入以保護原檔案',
      errBookmarksReclaimFailed: '書籤清理操作未完成，請稍後重試',
      errBookmarkRestorePathMismatch: '書籤還原目標不在目前受管書籤目錄下，已拒絕還原',
      decorBarLabel: '側欄 PR 徽章快取',
      decorSummaryWithOrphans: '共 {count} 筆快取（{size}，含 {orphans} 筆失效孤兒 {orphanSize}）',
      decorSummaryClean: '共 {count} 筆快取（{size}，全部有效）',
      decorSummaryEmpty: '暫無持久化 PR 徽章快取',
      pruneOrphanDecorBtn: '清理孤兒快取 ({count})',
      pruneOrphanDecorEmptyBtn: '無孤兒快取',
      pruneOrphanDecorTip: '清理已刪除工作階段遺留的失效 PR 徽章快取',
      pruneOrphanDecorDisabledTip: '目前沒有可清理的失效 PR 徽章快取',
      pruneOrphanDecorUnavailableTip: '目前無法可靠列舉全部活躍工作階段，已暫停孤兒快取清理以保護資料',
      clearAllDecorBtn: '清空全部快取',
      clearAllDecorConfirmBtn: '再次點擊確認清空',
      clearAllDecorTip: '清空全部持久化 PR 徽章快取（需二次點擊確認）',
      clearAllDecorDisabledTip: '目前沒有任何可清空的 PR 徽章快取',
      reclaimDecorBusy: '正在備份至回收保險箱並清理 PR 徽章快取...',
      reclaimOrphanDecorDoneMsg: '已清理 {count} 筆失效孤兒 PR 徽章快取（釋放 {size}），已自動備份可一鍵還原',
      reclaimAllDecorDoneMsg: '已清空全部 {count} 筆 PR 徽章快取（釋放 {size}），已自動備份可一鍵還原',
      reclaimDecorZeroMsg: '目前沒有需要清理的 PR 徽章快取',
      restoreDecorDoneMsg: '已從備份保險箱還原 {count} 筆 PR 徽章快取（{size}）',
      popoverDecorRow: 'PR 徽章快取',
      popoverDecorVal: '{count} 筆 · {size}',
      errDecorStoreReadFailed: '無法安全讀取 PR 徽章快取檔案，已中止操作以防資料遺失',
      errDecorStoreCorrupted: 'PR 徽章快取檔案損毀且未隔離，已中止寫入以保護原檔案',
      errDecorReclaimFailed: 'PR 徽章快取清理未完成，請稍後重試',
      errDecorRestorePathMismatch: 'PR 徽章快取還原目標不在目前受管目錄下，已拒絕還原',
      tabFocusSession: '目前對話',
      tabAllSessions: '全部對話',
      tabGlobalCache: '全域快取與保險箱',
      maximizeAria: '展開/還原視窗尺寸',
      collapseOverviewBtn: '摺疊總覽',
      expandOverviewBtn: '展開總覽',
      sortByTime: '按時間',
      sortDirAscTitle: '正序（最久未用 / 最小優先）',
      sortDirDescTitle: '降序（最近活躍 / 最大優先）',
      sortDirTimeAsc: '最久未用',
      sortDirTimeDesc: '最近活躍',
      filterAgeAll: '全部',
      filterAge7d: '> 7 天',
      filterAge30d: '> 30 天',
      filterAge90d: '> 90 天',
      filterArchivedBox: '已封存 ({count})',
      protectRecentLabel: '保護近 7 天新對話與置頂',
      currentAnchorPrefix: '目前所在對話',
      currentAnchorLocateBtn: '定位高亮',
      currentAnchorFocusBtn: '切回目前對話',
      switchToGlobalBtn: '檢視全部對話',
      promptFallbackBadge: '首句預覽',
      archivedBadge: '已封存',
      pinnedBadge: '已置頂',
      currentSessionBadge: '目前對話',
      runningBadge: '執行中',
      rankLabel: '體積排名 #{rank} / {total}',
      focusNoSessionHint: '目前未定位到活躍對話，請從左側欄或「全部對話」選擇一個對話檢視。',
      focusReclaimCardTitle: 'L1 可安全回收的暫存檔案明細',
      focusReclaimActionBtn: '僅清理本對話暫存快取 ({size})',
      focusReclaimNoneBtn: '本對話無需清理暫存快取',
      focusOpenDirBtn: '開啟本機目錄',
      focusOpenConvBtn: '開啟對話',
      focusCompanionCardTitle: '本對話附屬資料（就地管理）',
      focusDraftRowLabel: '輸入框草稿',
      focusDraftEmpty: '目前對話無輸入框草稿',
      focusClearDraftBtn: '清空本對話草稿',
      focusBookmarkRowLabel: '持久化書籤',
      focusBookmarkEmpty: '目前對話無持久化書籤',
      focusBookmarkExpand: '展開檢視 {count} 則書籤摘要',
      focusClearBookmarkBtn: '清空本對話書籤',
      focusLifecycleTitle: 'L2 / L3 對話生命週期管理',
      actionArchiveBtn: '封存對話',
      actionUnarchiveBtn: '取消封存',
      actionDeleteBtn: '徹底刪除...',
      batchArchiveBtn: '批次封存 ({count})',
      batchUnarchiveBtn: '批次取消封存 ({count})',
      batchDeleteBtn: '徹底刪除 ({count})...',
      reclaimKindStepOutput: '截斷命令輸出',
      reclaimKindTaskLog: '背景工作日誌',
      reclaimKindScratch: '暫存草稿 (scratch)',
      reclaimKindSystemTemp: '其他系統暫存檔案',
      reclaimKindCountSize: '{count} 個檔案 · {size}',
      inspectorSelectHint: '點擊左側任意對話即可在此就地檢視詳情、管理草稿與書籤，或執行封存與刪除。',
      vaultCardTitle: '安全回收保險箱（7 天內可無損復原）',
      vaultSummaryText: '目前備份佔用 {size} · 共 {count} 筆可還原交易',
      vaultEmptyText: '目前回收保險箱為空，無需釋放額外備份空間',
      vaultRestoreItemBtn: '一鍵還原',
      vaultEmptyAllBtn: '清空保險箱釋放磁碟',
      vaultEmptyAllConfirmBtn: '再次點擊確認清空保險箱',
      vaultEmptiedMsg: '已清空保險箱內 {count} 筆備份交易，立即釋放 {size} 實體磁碟空間',
      confirmArchiveTitle: '確認封存對話（接入軟體原生封存）',
      confirmArchiveDesc: '即將透過 Antigravity 原生協定封存以下 {count} 個對話。封存後隨時可在左側欄「封存箱」或本中心「已封存」篩選中檢視並一鍵取消封存。',
      confirmArchiveSlimCheck: '封存同時順便瘦身（安全清理可回收暫存日誌 {size}）',
      confirmArchiveSubmitBtn: '確認封存',
      confirmDeleteTitle: '徹底刪除對話（六道安全邊界校驗）',
      confirmDeleteRunningWarn: '已硬攔截 {count} 個正在執行或剛寫入的活躍對話，將自動跳過以防資料損毀。',
      confirmDeleteActiveWarn: '目標包含目前正在檢視的對話，刪除前將自動安全跳轉新建對話並排空輸入框草稿鎖。',
      confirmDeleteTokenLabel: '防串台凍結校驗碼',
      confirmDeleteCascadeTitle: '將執行五位一體全鏈路連動清除：',
      confirmDeleteCascadeItems: '1) 軟體原生對話紀錄 · 2) brain/<id>/ 目錄 · 3) conversations/*.pb 與 .sqlite* · 4) annotations/*.pbtxt · 5) 關聯草稿 ({drafts})、書籤 ({bookmarks}) 與標籤狀態。共享媒體池 media_cas/ 嚴格隔離不受影響。',
      confirmDeleteModeVault: '移入安全保險箱（預設推薦 · 7 天內支援 SHA-256 一鍵無損還原）',
      confirmDeleteModePermanent: '永久刪除並立即釋放實體硬碟空間（跳過備份，不可復原）',
      confirmDeletePhraseLabel: '永久刪除需手動輸入 DELETE 解鎖：',
      confirmDeleteSubmitVault: '安全刪除並備份 ({count})',
      confirmDeleteSubmitPermanent: '永久徹底刪除 ({count})',
      confirmCancelBtn: '取消',
      archiveDoneMsg: '已透過原生協定封存 {count} 個對話',
      archiveSlimDoneMsg: '已封存 {count} 個對話並安全瘦身 {size}',
      unarchiveDoneMsg: '已取消封存 {count} 個對話，現已回到活躍清單',
      deleteVaultDoneMsg: '已安全刪除 {count} 個對話（釋放 {size}），備份已存入保險箱可一鍵復原',
      deletePermanentDoneMsg: '已永久刪除 {count} 個對話，立即釋放 {size} 實體磁碟空間',
      reclaimSessionBookmarksDoneMsg: '已清理本對話 {count} 則書籤（釋放 {size}），已備份至保險箱可一鍵還原',
      openDirDoneMsg: '已在系統檔案總管開啟對話目錄',
      resizeHeightAria: '上下拖曳調整磁碟管理中心高度',
      resizeSplitAria: '左右拖曳調整清單與檢查器寬度',
      ageJustNow: '剛剛活躍',
      ageHoursAgo: '{n} 小時前',
      ageDaysAgo: '{n} 天前',
      ageUnknown: '時間未知'
    }),
    en: Object.freeze({
      pillAria: 'Current session local storage {size}',
      popoverTitle: 'Session Disk Usage Breakdown',
      filesCount: '{count} files',
      catTranscript: 'Transcripts',
      catMedia: 'Media & Attachments',
      catTemp: 'System Temp Logs',
      catArtifact: 'Artifacts & Others',
      protectedTag: 'Protected',
      reclaimableTag: 'Reclaimable {size}',
      openCenterBtn: 'Open Storage Cleanup Center',
      modalTitle: 'Storage Cleanup Center',
      modalSubtitle: 'Inspect local disk usage across all sessions and safely reclaim expired temp logs & scratch files while keeping all transcripts and artifacts',
      rescanBtn: 'Rescan',
      rescanAria: 'Rescan local session storage',
      closeAria: 'Close Storage Cleanup Center',
      overviewTotalLabel: 'Total Session Storage',
      overviewSessionCount: '{count} sessions · {files} files',
      overviewReclaimLabel: 'Safely Reclaimable Temp Space',
      overviewReclaimHint: 'Expired command spill logs & scratch files',
      overviewProtectedLabel: 'Protected Core & Artifacts',
      overviewProtectedHint: 'Transcripts, media attachments, and artifacts stay untouched',
      rankHeading: 'Session Storage Leaderboard',
      sortByTotal: 'Total Size',
      sortByMedia: 'Media Size',
      sortByReclaimable: 'Reclaimable',
      searchPlaceholder: 'Filter by session title or ID...',
      selectAllReclaimable: 'Select all reclaimable',
      deselectAll: 'Clear selection',
      rowMediaMeta: 'Media {size}',
      rowReclaimMeta: 'Reclaimable {size}',
      rowCleanMeta: 'No temp cache to clean',
      emptySessions: 'No matching local session storage records',
      selectedSummary: '{count} selected · Estimated {size} reclaimable',
      reclaimActionBtn: 'Safely Reclaim Temp Cache of Selected Sessions (Keeps Transcripts & Artifacts, Undoable Backup)',
      reclaimDisabledTip: 'Select at least one session with reclaimable temp cache first',
      reclaimingBusy: 'Backing up to vault and reclaiming temp cache...',
      reclaimDoneMsg: 'Safely reclaimed {size} ({files} temp files); all transcripts and artifacts preserved',
      reclaimZeroMsg: 'No expired temp cache files matched in selected sessions',
      reclaimErrorMsg: 'Cleanup did not finish: {reason}',
      undoRestoreBtn: 'Undo & Restore Backup',
      restoringBusy: 'Verifying SHA-256 and restoring backup files...',
      restoreDoneMsg: 'Restored {size} ({files} files) from backup vault',
      restoreErrorMsg: 'Restore did not finish: {reason}',
      largeWarnTip: 'Session storage exceeds 50 MB ({size})',
      healthBarLabel: 'Storage Health Quick-Advisor',
      healthGradeHealthy: 'Healthy',
      healthGradeModerate: 'Moderate',
      healthGradeBloated: 'Bloated',
      healthDiagMetrics: '{huge} huge · {media} media-heavy · {reclaim} reclaimable',
      healthTopPrefix: 'Top sessions: {items}',
      filterHugeChip: 'Huge Only (>50MB)',
      filterHugeChipWithCount: 'Huge Only (>50MB) · {count}',
      copyHealthBtn: 'Copy Health Summary',
      copiedHealthBtn: 'Copied Summary',
      copiedHealthFeedback: 'Copied Markdown storage health summary ({count} sessions, {size} total)',
      heavyMediaTag: 'Heavy Media {pct}%',
      emptyHugeSessions: 'No huge sessions over 50 MB found',
      mdTitle: '# Session Storage & Bloat Health Summary',
      mdGradeLine: '- Health Grade: {grade} ({score}/100)',
      mdTotalLine: '- Total Disk Usage: {size} ({count} sessions, {files} files)',
      mdReclaimLine: '- Safely Reclaimable Temp Space: {size} ({sessions} sessions)',
      mdHugeLine: '- Huge Sessions (>50MB): {count} ({size} total)',
      mdHeavyMediaLine: '- Media-Heavy Sessions (>=60% & >=10MB): {count} ({size} media)',
      mdTopHeading: '## Top 3 Largest Sessions',
      mdTopItem: '- #{rank} {title}: {total} (Media {media}, Reclaimable {reclaim})',
      copySessionSummaryTip: 'Copy current session storage summary',
      copiedSessionSummaryTip: 'Copied session storage summary',
      popoverDraftRow: 'Composer Draft Backup',
      popoverDraftVal: '{size}',
      popoverDraftValWithFiles: '{files} files · {size}',
      popoverClearDraftBtn: 'Clear Draft',
      popoverClearingDraftBtn: 'Clearing...',
      pluginDraftsLabel: 'Composer Drafts',
      pluginDraftsSummaryWithOrphans: '{count} drafts ({size}, {files} files; {orphans} orphans {orphanSize})',
      pluginDraftsSummaryWithOrphansNoFiles: '{count} drafts ({size}; {orphans} orphans {orphanSize})',
      pluginDraftsSummaryClean: '{count} drafts ({size}, {files} files)',
      pluginDraftsSummaryTextOnly: '{count} drafts ({size})',
      pluginDraftsSummaryEmpty: 'No backed-up drafts',
      pluginDraftsUnavailable: 'Custom draft folder unavailable',
      pluginDraftsCustomTag: 'Custom folder',
      clearCurrentDraftBtn: 'Clear Current Draft ({size})',
      clearCurrentDraftEmptyBtn: 'No Current Draft',
      clearCurrentDraftDisabledTip: 'No saved composer draft backup in the current session',
      pruneOrphanDraftsBtn: 'Prune Orphan Drafts ({count})',
      pruneOrphanDraftsEmptyBtn: 'No Orphan Drafts',
      pruneOrphanDraftsTip: 'Clean stale orphan drafts and unreferenced fragments from deleted sessions',
      pruneOrphanDraftsDisabledTip: 'No stale orphan composer drafts to clean',
      pruneOrphanDraftsUnavailableTip: 'Cannot reliably enumerate all active sessions; orphan draft cleanup paused to protect data',
      clearAllDraftsBtn: 'Clear All Drafts',
      clearAllDraftsConfirmBtn: 'Click Again to Clear',
      clearAllDraftsTip: 'Clear all composer draft backups (requires a second click to confirm)',
      clearAllDraftsDisabledTip: 'No composer draft backups to clear',
      reclaimDraftsBusy: 'Cleaning composer draft backups and freeing disk space...',
      reclaimCurrentDraftDoneMsg: 'Reclaimed current session draft backup ({size}); undoable backup saved',
      reclaimCurrentDraftDirectDoneMsg: 'Directly freed current session draft backup ({size}; large backup skipped vault)',
      reclaimSessionDraftDoneMsg: 'Reclaimed session draft backup ({size}); undoable backup saved',
      reclaimSessionDraftDirectDoneMsg: 'Directly freed session draft backup ({size}; large backup skipped vault)',
      reclaimOrphanDraftsDoneMsg: 'Pruned {count} orphan drafts ({size} reclaimed); undoable backup saved',
      reclaimOrphanDraftsDirectDoneMsg: 'Directly pruned {count} orphan drafts ({size} reclaimed)',
      reclaimAllDraftsDoneMsg: 'Cleared all {count} composer drafts ({size} reclaimed); undoable backup saved',
      reclaimAllDraftsDirectDoneMsg: 'Directly cleared all {count} composer drafts ({size} reclaimed)',
      reclaimDraftsZeroMsg: 'No composer draft backups needed cleanup',
      restoreDraftsDoneMsg: 'Restored {count} composer drafts ({size}) from backup vault',
      rowDraftPill: 'Draft {size}',
      rowDraftPillWithFiles: 'Draft {size} · {files} files',
      rowClearDraftBtn: 'Clear Draft',
      sessionSwitchedAbortMsg: 'Active session switched; cleanup cancelled and refreshed to current session',
      currentDraftTargetTitle: 'Clear backed-up composer draft for current session ({target}) only',
      newChatTargetLabel: 'New Chat',
      errDraftConcurrentModification: 'Draft was edited during cleanup; aborted to protect the latest content',
      errDraftLocationChanged: 'Draft storage location changed during cleanup; aborted to protect data',
      errDraftLocationUnavailable: 'Custom draft folder is currently unavailable; check the folder and retry',
      errDraftLockBusy: 'Draft store is busy with another write or migration; please retry shortly',
      errDraftSnapshotReadFailed: 'Could not read draft backup snapshot; cleanup aborted to protect data',
      errDraftReclaimFailed: 'Composer draft cleanup did not complete; please retry later',
      errDraftRestorePathMismatch: 'Draft restore target is outside the active managed draft folder',
      errDraftRestoreFailed: 'Composer draft snapshot restore did not complete; please retry later',
      errReclaimInProgress: 'Another storage cleanup task is already running; please retry shortly',
      errVaultOperationInProgress: 'Backup vault is busy with another cleanup or restore operation',
      errTxRestoreInProgress: 'This backup transaction is already being restored',
      errActiveSessionsDiscoveryFailed: 'Could not reliably enumerate all active sessions; orphan cleanup aborted for safety',
      errActiveSessionsRequired: 'Active managed session list is required before orphan cleanup',
      errScopeConversationMismatch: 'Target conversation ID does not match draft scope; cleanup blocked',
      errInvalidScopeKeys: 'No valid target session or draft scope identifier provided',
      errInvalidReclaimMode: 'Unsupported cleanup mode requested',
      errConfirmationRequired: 'Explicit confirmation is required to run storage cleanup',
      errInvalidConversationIds: 'No valid target conversation identifier provided',
      errInvalidTxId: 'Invalid backup restore transaction ID',
      errVaultPathUnsafe: 'Backup vault path failed safety verification; operation blocked',
      errSymlinkPathBlocked: 'Symbolic link or reparse point detected; operation blocked',
      errTxNotFound: 'Backup transaction manifest was not found',
      errManifestHashMismatch: 'Backup manifest integrity check failed',
      errTxStateStagingNotRestorable: 'Transaction is an uncommitted staging residual; original files are intact',
      errTxStateNotRestorable: 'Transaction state does not allow restore',
      errTxAlreadyRestored: 'This backup transaction has already been restored',
      errBlobDecompressLimitExceeded: 'Backup archive exceeds safe decompression size limit',
      errSessionDirOutsideManagedBrain: 'Restore target is outside the managed session directory',
      errBusyOrUnavailable: 'Storage cleanup service is busy or unavailable',
      errOperationFailed: 'Storage operation could not be completed',
      pluginBarLabel: 'Plugin Storage & Bookmarks',
      pluginSummaryWithOrphans: 'Plugin writes {total} · {count} bookmarks ({bmSize}, {orphans} orphans {orphanSize})',
      pluginSummaryClean: 'Plugin writes {total} · {count} bookmarks ({bmSize}, all active)',
      pluginSummaryEmpty: 'Plugin writes {total} · No persisted bookmarks',
      pruneOrphanBookmarksBtn: 'Prune Orphans ({count})',
      pruneOrphanBookmarksEmptyBtn: 'No Orphans',
      pruneOrphanBookmarksTip: 'Clean stale orphan bookmarks left over from deleted sessions',
      pruneOrphanBookmarksDisabledTip: 'No stale orphan bookmarks to clean',
      pruneOrphanBookmarksUnavailableTip: 'Cannot reliably enumerate all active sessions; orphan bookmark cleanup paused to protect data',
      clearAllBookmarksBtn: 'Clear All Bookmarks',
      clearAllBookmarksConfirmBtn: 'Click Again to Clear',
      clearAllBookmarksTip: 'Clear all persisted bookmarks (requires a second click to confirm)',
      clearAllBookmarksDisabledTip: 'No persisted bookmarks to clear',
      reclaimBookmarksBusy: 'Backing up to vault and cleaning bookmarks...',
      reclaimOrphanDoneMsg: 'Pruned {count} orphan bookmarks ({size} reclaimed); undoable backup saved',
      reclaimAllBookmarksDoneMsg: 'Cleared all {count} persisted bookmarks ({size} reclaimed); undoable backup saved',
      reclaimBookmarksZeroMsg: 'No persisted bookmarks needed cleanup',
      restoreBookmarksDoneMsg: 'Restored {count} persisted bookmarks ({size}) from backup vault',
      popoverBookmarkRow: 'Persisted Bookmarks',
      popoverBookmarkVal: '{count} items · {size}',
      errBookmarksStoreReadFailed: 'Could not safely read bookmarks store; operation aborted to prevent data loss',
      errBookmarksStoreCorrupted: 'Bookmarks file is corrupted and unquarantined; write aborted to protect original file',
      errBookmarksReclaimFailed: 'Bookmarks cleanup did not complete; please retry later',
      errBookmarkRestorePathMismatch: 'Bookmark restore target is outside the active managed state folder',
      decorBarLabel: 'Sidebar PR Badge Cache',
      decorSummaryWithOrphans: '{count} cached ({size}, {orphans} orphans {orphanSize})',
      decorSummaryClean: '{count} cached ({size}, all active)',
      decorSummaryEmpty: 'No persisted PR badge cache',
      pruneOrphanDecorBtn: 'Prune Orphans ({count})',
      pruneOrphanDecorEmptyBtn: 'No Orphans',
      pruneOrphanDecorTip: 'Clean stale PR badge cache left over from deleted sessions',
      pruneOrphanDecorDisabledTip: 'No stale PR badge cache to clean',
      pruneOrphanDecorUnavailableTip: 'Cannot reliably enumerate all active sessions; orphan cache cleanup paused to protect data',
      clearAllDecorBtn: 'Clear All Cache',
      clearAllDecorConfirmBtn: 'Click Again to Clear',
      clearAllDecorTip: 'Clear all persisted PR badge cache (requires a second click to confirm)',
      clearAllDecorDisabledTip: 'No persisted PR badge cache to clear',
      reclaimDecorBusy: 'Backing up to vault and cleaning PR badge cache...',
      reclaimOrphanDecorDoneMsg: 'Pruned {count} orphan PR badge cache entries ({size} reclaimed); undoable backup saved',
      reclaimAllDecorDoneMsg: 'Cleared all {count} PR badge cache entries ({size} reclaimed); undoable backup saved',
      reclaimDecorZeroMsg: 'No PR badge cache needed cleanup',
      restoreDecorDoneMsg: 'Restored {count} PR badge cache entries ({size}) from backup vault',
      popoverDecorRow: 'PR Badge Cache',
      popoverDecorVal: '{count} items · {size}',
      errDecorStoreReadFailed: 'Could not safely read PR badge cache store; operation aborted to prevent data loss',
      errDecorStoreCorrupted: 'PR badge cache file is corrupted and unquarantined; write aborted to protect original file',
      errDecorReclaimFailed: 'PR badge cache cleanup did not complete; please retry later',
      errDecorRestorePathMismatch: 'PR badge cache restore target is outside the active managed state folder',
      tabFocusSession: 'Current Session',
      tabAllSessions: 'All Sessions',
      tabGlobalCache: 'Global Cache & Vault',
      maximizeAria: 'Toggle expanded size',
      collapseOverviewBtn: 'Collapse Overview',
      expandOverviewBtn: 'Expand Overview',
      sortByTime: 'By Time',
      sortDirAscTitle: 'Ascending (oldest / smallest first)',
      sortDirDescTitle: 'Descending (newest / largest first)',
      sortDirTimeAsc: 'Oldest First',
      sortDirTimeDesc: 'Newest First',
      filterAgeAll: 'All',
      filterAge7d: '> 7d',
      filterAge30d: '> 30d',
      filterAge90d: '> 90d',
      filterArchivedBox: 'Archived ({count})',
      protectRecentLabel: 'Protect < 7d & Pinned',
      currentAnchorPrefix: 'Current Session',
      currentAnchorLocateBtn: 'Locate',
      currentAnchorFocusBtn: 'Back to Current',
      switchToGlobalBtn: 'View All Sessions',
      promptFallbackBadge: 'Prompt Preview',
      archivedBadge: 'Archived',
      pinnedBadge: 'Pinned',
      currentSessionBadge: 'Current',
      runningBadge: 'Running',
      rankLabel: 'Size Rank #{rank} / {total}',
      focusNoSessionHint: 'No active session detected. Choose a session from the sidebar or All Sessions tab.',
      focusReclaimCardTitle: 'L1 Safe Reclaimable Temp Files',
      focusReclaimActionBtn: 'Clean This Session Temp ({size})',
      focusReclaimNoneBtn: 'No Temp Cache to Clean',
      focusOpenDirBtn: 'Open Folder',
      focusOpenConvBtn: 'Open Chat',
      focusCompanionCardTitle: 'Session Companion Data (In-Place)',
      focusDraftRowLabel: 'Composer Draft',
      focusDraftEmpty: 'No composer draft for this session',
      focusClearDraftBtn: 'Clear Session Draft',
      focusBookmarkRowLabel: 'Persisted Bookmarks',
      focusBookmarkEmpty: 'No bookmarks for this session',
      focusBookmarkExpand: 'Preview {count} bookmarked snippets',
      focusClearBookmarkBtn: 'Clear Session Bookmarks',
      focusLifecycleTitle: 'L2 / L3 Session Lifecycle',
      actionArchiveBtn: 'Archive',
      actionUnarchiveBtn: 'Unarchive',
      actionDeleteBtn: 'Delete...',
      batchArchiveBtn: 'Archive ({count})',
      batchUnarchiveBtn: 'Unarchive ({count})',
      batchDeleteBtn: 'Delete ({count})...',
      reclaimKindStepOutput: 'Truncated Step Outputs',
      reclaimKindTaskLog: 'Background Task Logs',
      reclaimKindScratch: 'Scratch Temp Files',
      reclaimKindSystemTemp: 'Other System Temp',
      reclaimKindCountSize: '{count} files · {size}',
      inspectorSelectHint: 'Click any session on the left to inspect breakdown, manage drafts/bookmarks in place, or archive/delete.',
      vaultCardTitle: 'Safety Backup Vault (7-Day Lossless Undo)',
      vaultSummaryText: 'Vault usage {size} · {count} restorable transactions',
      vaultEmptyText: 'Safety vault is empty; no backup disk overhead',
      vaultRestoreItemBtn: 'Restore',
      vaultEmptyAllBtn: 'Empty Vault to Free Disk',
      vaultEmptyAllConfirmBtn: 'Click Again to Empty Vault',
      vaultEmptiedMsg: 'Emptied {count} vault backup(s), freeing {size} physical disk space immediately',
      confirmArchiveTitle: 'Confirm Native Archive',
      confirmArchiveDesc: 'Archive {count} session(s) via Antigravity native protocol. You can view and unarchive them anytime in the Sidebar Archive Box or Archived filter.',
      confirmArchiveSlimCheck: 'Also reclaim safe temp logs during archive ({size})',
      confirmArchiveSubmitBtn: 'Confirm Archive',
      confirmDeleteTitle: 'Delete Sessions (6 Safety Boundaries)',
      confirmDeleteRunningWarn: 'Hard-blocked {count} running or actively writing session(s); they will be skipped.',
      confirmDeleteActiveWarn: 'Target includes the currently open session; will safely navigate away and drain drafts before deletion.',
      confirmDeleteTokenLabel: 'Frozen Confirmation Token',
      confirmDeleteCascadeTitle: 'Full 5-part cascading cleanup:',
      confirmDeleteCascadeItems: '1) Native conversation record · 2) brain/<id>/ · 3) conversations/*.pb & .sqlite* · 4) annotations/*.pbtxt · 5) Linked drafts ({drafts}), bookmarks ({bookmarks}) & tags. Shared media_cas/ pool stays strictly isolated.',
      confirmDeleteModeVault: 'Move to Safety Vault (Recommended · 7-day SHA-256 lossless undo)',
      confirmDeleteModePermanent: 'Permanent Delete (Skip backup, free physical disk immediately, irreversible)',
      confirmDeletePhraseLabel: 'Type DELETE to unlock permanent deletion:',
      confirmDeleteSubmitVault: 'Safe Delete with Vault ({count})',
      confirmDeleteSubmitPermanent: 'Permanently Delete ({count})',
      confirmCancelBtn: 'Cancel',
      archiveDoneMsg: 'Archived {count} session(s) via native protocol',
      archiveSlimDoneMsg: 'Archived {count} session(s) and reclaimed {size} temp logs',
      unarchiveDoneMsg: 'Unarchived {count} session(s) back to active list',
      deleteVaultDoneMsg: 'Safely deleted {count} session(s) ({size}); backup saved in vault for 1-click undo',
      deletePermanentDoneMsg: 'Permanently deleted {count} session(s), freeing {size} physical disk space',
      reclaimSessionBookmarksDoneMsg: 'Cleared {count} bookmark(s) for this session ({size}); undoable backup saved',
      openDirDoneMsg: 'Opened session folder in system file manager',
      resizeHeightAria: 'Drag vertically to resize Disk Management Center height',
      resizeSplitAria: 'Drag horizontally to resize list and inspector panes',
      ageJustNow: 'Active just now',
      ageHoursAgo: '{n}h ago',
      ageDaysAgo: '{n}d ago',
      ageUnknown: 'Unknown time'
    })
  });

  const STORAGE_ERROR_CODE_COPY_MAP = Object.freeze({
    DRAFT_CONCURRENT_MODIFICATION: 'errDraftConcurrentModification',
    DRAFT_LOCATION_CHANGED: 'errDraftLocationChanged',
    DRAFT_LOCATION_UNAVAILABLE: 'errDraftLocationUnavailable',
    DRAFT_LOCK_BUSY: 'errDraftLockBusy',
    DRAFT_SNAPSHOT_READ_FAILED: 'errDraftSnapshotReadFailed',
    DRAFT_RECLAIM_FAILED: 'errDraftReclaimFailed',
    DRAFT_RESTORE_PATH_MISMATCH: 'errDraftRestorePathMismatch',
    DRAFT_RESTORE_FAILED: 'errDraftRestoreFailed',
    BOOKMARKS_STORE_READ_FAILED: 'errBookmarksStoreReadFailed',
    BOOKMARKS_STORE_CORRUPTED_UNQUARANTINED: 'errBookmarksStoreCorrupted',
    BOOKMARKS_RECLAIM_FAILED: 'errBookmarksReclaimFailed',
    BOOKMARKS_PRUNE_FAILED: 'errBookmarksReclaimFailed',
    BOOKMARK_RESTORE_PATH_MISMATCH: 'errBookmarkRestorePathMismatch',
    DECORATIONS_STORE_READ_FAILED: 'errDecorStoreReadFailed',
    DECORATIONS_STORE_CORRUPTED_UNQUARANTINED: 'errDecorStoreCorrupted',
    DECORATIONS_RECLAIM_FAILED: 'errDecorReclaimFailed',
    DECORATIONS_RESTORE_PATH_MISMATCH: 'errDecorRestorePathMismatch',
    RECLAIM_IN_PROGRESS: 'errReclaimInProgress',
    VAULT_OPERATION_IN_PROGRESS: 'errVaultOperationInProgress',
    TX_RESTORE_IN_PROGRESS: 'errTxRestoreInProgress',
    ACTIVE_SESSIONS_DISCOVERY_FAILED: 'errActiveSessionsDiscoveryFailed',
    ACTIVE_SESSIONS_REQUIRED: 'errActiveSessionsRequired',
    ACTIVE_SESSION_IDS_REQUIRED: 'errActiveSessionsRequired',
    SCOPE_CONVERSATION_MISMATCH: 'errScopeConversationMismatch',
    INVALID_SCOPE_KEYS: 'errInvalidScopeKeys',
    INVALID_RECLAIM_MODE: 'errInvalidReclaimMode',
    CONFIRMATION_REQUIRED: 'errConfirmationRequired',
    INVALID_CONVERSATION_IDS: 'errInvalidConversationIds',
    INVALID_CONVERSATION_ID: 'errInvalidConversationIds',
    INVALID_TX_ID: 'errInvalidTxId',
    VAULT_PATH_UNSAFE: 'errVaultPathUnsafe',
    PATH_OUTSIDE_ROOT: 'errVaultPathUnsafe',
    SYMLINK_PATH_BLOCKED: 'errSymlinkPathBlocked',
    TARGET_NOT_FILE: 'errVaultPathUnsafe',
    TX_NOT_FOUND: 'errTxNotFound',
    MANIFEST_HASH_MISMATCH: 'errManifestHashMismatch',
    INVALID_MANIFEST_ENTRY: 'errManifestHashMismatch',
    TX_STATE_STAGING_NOT_RESTORABLE: 'errTxStateStagingNotRestorable',
    TX_STATE_NOT_RESTORABLE: 'errTxStateNotRestorable',
    TX_ALREADY_RESTORED: 'errTxAlreadyRestored',
    BLOB_DECOMPRESS_LIMIT_EXCEEDED: 'errBlobDecompressLimitExceeded',
    SESSION_DIR_OUTSIDE_MANAGED_BRAIN: 'errSessionDirOutsideManagedBrain',
    BUSY_OR_UNAVAILABLE: 'errBusyOrUnavailable',
    SESSION_SWITCHED: 'sessionSwitchedAbortMsg'
  });

  const RAW_BACKEND_TOKEN_COPY_MAP = Object.freeze({
    draft_lock_failed: 'errDraftLockBusy',
    draft_location_changed: 'errDraftLocationChanged',
    draft_location_unavailable: 'errDraftLocationUnavailable',
    draft_snapshot_read_failed: 'errDraftSnapshotReadFailed',
    draft_reclaim_failed: 'errDraftReclaimFailed',
    draft_restore_failed: 'errDraftRestoreFailed',
    draft_write_failed: 'errDraftReclaimFailed',
    draft_read_failed: 'errDraftSnapshotReadFailed',
    bookmarks_read_failed: 'errBookmarksStoreReadFailed',
    session_bookmarks_failed: 'errBookmarksReclaimFailed',
    sidebar_decorations_read_failed: 'errDecorStoreReadFailed',
    sidebar_decorations_failed: 'errDecorReclaimFailed',
    session_storage_operation_failed: 'errOperationFailed',
    session_storage_reclaim_failed: 'errOperationFailed',
    session_storage_stats_failed: 'errOperationFailed'
  });

  function normalizeStorageUiLang(localeHint) {
    const exactFn = (rootScope && typeof rootScope.__AG_NORMALIZE_PANEL_LANG_EXACT__ === 'function')
      ? rootScope.__AG_NORMALIZE_PANEL_LANG_EXACT__
      : (typeof globalThis !== 'undefined' && typeof globalThis.__AG_NORMALIZE_PANEL_LANG_EXACT__ === 'function'
        ? globalThis.__AG_NORMALIZE_PANEL_LANG_EXACT__
        : null);
    if (exactFn) {
      const exact = exactFn(localeHint);
      if (exact) return exact;
    }
    const normFn = (rootScope && typeof rootScope.__AG_NORMALIZE_PANEL_LANG__ === 'function')
      ? rootScope.__AG_NORMALIZE_PANEL_LANG__
      : (typeof globalThis !== 'undefined' && typeof globalThis.__AG_NORMALIZE_PANEL_LANG__ === 'function'
        ? globalThis.__AG_NORMALIZE_PANEL_LANG__
        : null);
    if (normFn) {
      return normFn(localeHint);
    }
    const raw = String(localeHint || 'zh-CN').trim();
    const lower = raw.toLowerCase();
    if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-mo' || lower.includes('hant')) return 'zh-TW';
    if (!lower || lower.startsWith('zh')) return 'zh-CN';
    return raw;
  }

  function buildStorageUiCopy(localeHint, externalTr) {
    const normLang = normalizeStorageUiLang(localeHint);
    const __AG_LOCALIZE_DICT__ = (rootScope && typeof rootScope.__AG_LOCALIZE_DICT__ === 'function')
      ? rootScope.__AG_LOCALIZE_DICT__
      : (typeof globalThis !== 'undefined' && typeof globalThis.__AG_LOCALIZE_DICT__ === 'function'
        ? globalThis.__AG_LOCALIZE_DICT__
        : undefined);
    const localized = typeof __AG_LOCALIZE_DICT__ === 'function'
      ? __AG_LOCALIZE_DICT__(normLang, SESSION_STORAGE_UI_I18N, 'sessionStorageUi')
      : (SESSION_STORAGE_UI_I18N[normLang] || SESSION_STORAGE_UI_I18N.en);
    if (typeof externalTr !== 'function') {
      return localized;
    }
    const zhDict = SESSION_STORAGE_UI_I18N['zh-CN'];
    const customCopy = {};
    for (const [k, val] of Object.entries(localized)) {
      let nextVal = val;
      try {
        const hit = externalTr(zhDict[k] || val, val);
        if (typeof hit === 'string' && hit && hit !== zhDict[k]) nextVal = hit;
      } catch { }
      customCopy[k] = nextVal;
    }
    return customCopy;
  }

  function resolveLocalizedStorageErrorReason(resOrErr, copy, localeHint) {
    const activeCopy = copy || buildStorageUiCopy(localeHint);
    const normLang = normalizeStorageUiLang(localeHint);
    const rawCode = (resOrErr && typeof resOrErr === 'object' && typeof resOrErr.errorCode === 'string')
      ? resOrErr.errorCode.trim().toUpperCase()
      : '';
    if (rawCode && Object.hasOwn(STORAGE_ERROR_CODE_COPY_MAP, rawCode)) {
      const copyKey = STORAGE_ERROR_CODE_COPY_MAP[rawCode];
      if (activeCopy[copyKey]) return activeCopy[copyKey];
    }
    const rawText = typeof resOrErr === 'string'
      ? resOrErr.trim()
      : String(resOrErr?.error || resOrErr?.message || rawCode || '').trim();
    if (!rawText) {
      return activeCopy.errOperationFailed || 'unknown';
    }
    const lowerToken = rawText.toLowerCase();
    if (Object.hasOwn(RAW_BACKEND_TOKEN_COPY_MAP, lowerToken)) {
      const tokenCopyKey = RAW_BACKEND_TOKEN_COPY_MAP[lowerToken];
      if (activeCopy[tokenCopyKey]) return activeCopy[tokenCopyKey];
    }
    const upperToken = rawText.toUpperCase();
    if (Object.hasOwn(STORAGE_ERROR_CODE_COPY_MAP, upperToken)) {
      const codeKey = STORAGE_ERROR_CODE_COPY_MAP[upperToken];
      if (activeCopy[codeKey]) return activeCopy[codeKey];
    }
    const backendTr = (rootScope && typeof rootScope.__AG_TRANSLATE_BACKEND_TEXT__ === 'function')
      ? rootScope.__AG_TRANSLATE_BACKEND_TEXT__
      : (typeof globalThis !== 'undefined' && typeof globalThis.__AG_TRANSLATE_BACKEND_TEXT__ === 'function'
        ? globalThis.__AG_TRANSLATE_BACKEND_TEXT__
        : null);
    if (backendTr) {
      try {
        const translated = backendTr(rawText, normLang);
        if (typeof translated === 'string' && translated.trim()) {
          if (normLang.startsWith('zh') || !/[\u4e00-\u9fff]/.test(translated)) {
            return translated.trim();
          }
        }
      } catch { }
    }
    if (!normLang.startsWith('zh') && /[\u4e00-\u9fff]/.test(rawText)) {
      const baseFallback = activeCopy.errOperationFailed || 'Storage operation could not be completed';
      return rawCode ? `${baseFallback} (${rawCode})` : baseFallback;
    }
    return rawText;
  }

  function trimTrailingZero(numStr) {
    return String(numStr).replace(/\.0$/, '');
  }

  function formatCompactBytes(bytes, options = {}) {
    const fullUnit = Boolean(options && options.fullUnit === true);
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) {
      return fullUnit ? '0 B' : '0B';
    }
    if (n < KB_BYTES) {
      const b = Math.round(n);
      return fullUnit ? `${b} B` : `${b}B`;
    }
    if (n < MB_BYTES) {
      const kb = n / KB_BYTES;
      if (fullUnit) {
        const val = kb < 100 ? trimTrailingZero(kb.toFixed(1)) : String(Math.round(kb));
        return `${val} KB`;
      }
      const val = kb < 10 ? trimTrailingZero(kb.toFixed(1)) : String(Math.round(kb));
      return `${val}K`;
    }
    if (n < GB_BYTES) {
      const mb = n / MB_BYTES;
      if (fullUnit) {
        return `${mb.toFixed(1)} MB`;
      }
      const val = mb < 100 ? trimTrailingZero(mb.toFixed(1)) : String(Math.round(mb));
      return `${val}M`;
    }
    const gb = n / GB_BYTES;
    if (fullUnit) {
      return `${gb.toFixed(2)} GB`;
    }
    return `${trimTrailingZero(gb.toFixed(1))}G`;
  }

  function formatFullBytes(bytes) {
    return formatCompactBytes(bytes, { fullUnit: true });
  }

  function computeCategoryPercentages(stats = {}) {
    const transcript = Math.max(0, Number(stats.transcriptBytes) || 0);
    const media = Math.max(0, Number(stats.mediaBytes) || 0);
    const temp = Math.max(0, Number(stats.tempSystemBytes) || 0);
    const artifact = Math.max(0, Number(stats.artifactOtherBytes) || 0);
    const sum = transcript + media + temp + artifact;
    if (sum <= 0) {
      return { transcriptPct: 0, mediaPct: 0, tempPct: 0, artifactPct: 0 };
    }
    return {
      transcriptPct: Number(((transcript / sum) * 100).toFixed(1)),
      mediaPct: Number(((media / sum) * 100).toFixed(1)),
      tempPct: Number(((temp / sum) * 100).toFixed(1)),
      artifactPct: Number(((artifact / sum) * 100).toFixed(1))
    };
  }

  function sortCleanupSessions(sessions, sortBy = 'total', query = '', filterOptions = {}) {
    const key = VALID_SORT_KEYS.has(sortBy) ? sortBy : 'total';
    const rawDir = String(filterOptions?.sortDir || '').toLowerCase();
    const dir = (rawDir === 'asc' || rawDir === 'desc')
      ? rawDir
      : (key === 'time' ? 'asc' : 'desc');
    const q = String(query || '').trim().toLowerCase();
    const onlyHuge = Boolean(filterOptions && filterOptions.onlyHuge === true);
    const catField = VALID_CATEGORY_FILTERS[String(filterOptions?.categoryFilter || '')] || '';
    const ageFilter = VALID_AGE_FILTERS.has(String(filterOptions?.ageFilter || ''))
      ? String(filterOptions.ageFilter)
      : 'all';
    const nowMs = Number.isFinite(Number(filterOptions?.nowMs)) ? Number(filterOptions.nowMs) : Date.now();
    const resolveTitleFn = typeof filterOptions?.resolveTitle === 'function' ? filterOptions.resolveTitle : null;
    const hugeThreshold = Number.isFinite(Number(filterOptions?.hugeThresholdBytes)) && Number(filterOptions.hugeThresholdBytes) > 0
      ? Number(filterOptions.hugeThresholdBytes)
      : LARGE_SESSION_WARN_BYTES;

    let filtered = Array.isArray(sessions) ? sessions.slice() : [];
    if (ageFilter === 'archived') {
      filtered = filtered.filter((s) => s?.archived === true);
    } else if (ageFilter === '7d' || ageFilter === '30d' || ageFilter === '90d') {
      const days = ageFilter === '90d' ? 90 : (ageFilter === '30d' ? 30 : 7);
      const minAgeMs = days * 24 * 60 * 60 * 1000;
      filtered = filtered.filter((s) => {
        const ts = Number(s?.updatedAtMs) || 0;
        return ts > 0 && (nowMs - ts) >= minAgeMs;
      });
    }
    if (onlyHuge) {
      filtered = filtered.filter((s) => (Number(s?.totalBytes) || 0) >= hugeThreshold);
    }
    if (catField) {
      filtered = filtered.filter((s) => (Number(s?.[catField]) || 0) > 0);
    }
    if (q) {
      filtered = filtered.filter((s) => {
        const cid = String(s?.conversationId || '').toLowerCase();
        const title = String((resolveTitleFn ? resolveTitleFn(s) : s?.title) || '').toLowerCase();
        const rawTitle = String(s?.title || '').toLowerCase();
        const prompt = String(s?.promptSnippet || '').toLowerCase();
        const ws = String(s?.workspaceLabel || '').toLowerCase();
        return cid.includes(q) || title.includes(q) || rawTitle.includes(q) || prompt.includes(q) || ws.includes(q);
      });
    }

    const mult = dir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      if (key === 'time') {
        const ta = Number(a.updatedAtMs) || 0;
        const tb = Number(b.updatedAtMs) || 0;
        if (ta !== tb) {
          if (dir === 'asc' && (ta === 0 || tb === 0)) return ta === 0 ? 1 : -1;
          return (ta - tb) * mult;
        }
      } else if (key === 'media') {
        const diff = (Number(a.mediaBytes) || 0) - (Number(b.mediaBytes) || 0);
        if (diff !== 0) return diff * mult;
      } else if (key === 'reclaimable') {
        const diff = (Number(a.reclaimableBytes) || 0) - (Number(b.reclaimableBytes) || 0);
        if (diff !== 0) return diff * mult;
      } else {
        const totalDiff = (Number(a.totalBytes) || 0) - (Number(b.totalBytes) || 0);
        if (totalDiff !== 0) return totalDiff * mult;
      }
      const fallbackTotalDiff = (Number(b.totalBytes) || 0) - (Number(a.totalBytes) || 0);
      if (fallbackTotalDiff !== 0) return fallbackTotalDiff;
      return String(a.conversationId || '').localeCompare(String(b.conversationId || ''));
    });

    return filtered;
  }

  function isHeavyMediaSession(sess) {
    const total = Math.max(0, Number(sess?.totalBytes) || 0);
    const media = Math.max(0, Number(sess?.mediaBytes) || 0);
    if (total <= 0 || media < HEAVY_MEDIA_MIN_BYTES) return false;
    return (media / total) >= HEAVY_MEDIA_RATIO_THRESHOLD;
  }

  function buildFrontendHealthReport(snapshot = {}, options = {}) {
    const copy = options.copy || buildStorageUiCopy(options.lang || 'zh-CN', options.tr);
    const sessions = Array.isArray(snapshot?.sessions) ? snapshot.sessions : [];
    const hugeThreshold = Number.isFinite(Number(options.hugeSessionThresholdBytes)) && Number(options.hugeSessionThresholdBytes) > 0
      ? Number(options.hugeSessionThresholdBytes)
      : LARGE_SESSION_WARN_BYTES;

    let sumTotal = 0;
    let sumReclaim = 0;
    let sumFiles = 0;
    for (const s of sessions) {
      sumTotal += Math.max(0, Number(s?.totalBytes) || 0);
      sumReclaim += Math.max(0, Number(s?.reclaimableBytes) || 0);
      sumFiles += Math.max(0, Number(s?.fileCount) || 0);
    }
    const incomingTotals = snapshot?.totals && typeof snapshot.totals === 'object' ? snapshot.totals : null;
    const totalBytes = incomingTotals && Number.isFinite(Number(incomingTotals.totalBytes))
      ? Math.max(0, Number(incomingTotals.totalBytes))
      : sumTotal;
    const reclaimableBytes = incomingTotals && Number.isFinite(Number(incomingTotals.reclaimableBytes))
      ? Math.max(0, Number(incomingTotals.reclaimableBytes))
      : sumReclaim;
    const fileCount = incomingTotals && Number.isFinite(Number(incomingTotals.fileCount))
      ? Math.max(0, Number(incomingTotals.fileCount))
      : sumFiles;

    const byTotal = sessions
      .slice()
      .sort((a, b) => ((Number(b?.totalBytes) || 0) - (Number(a?.totalBytes) || 0)) || String(a?.conversationId || '').localeCompare(String(b?.conversationId || '')));

    const topSessions = byTotal.filter((s) => (Number(s?.totalBytes) || 0) > 0).slice(0, 3);
    const hugeSessions = byTotal.filter((s) => (Number(s?.totalBytes) || 0) >= hugeThreshold);
    const topHugeSessions = hugeSessions.slice(0, 3);
    const hugeSessionsTotalBytes = hugeSessions.reduce((acc, s) => acc + (Number(s?.totalBytes) || 0), 0);

    const heavyMediaSessions = sessions
      .filter((s) => isHeavyMediaSession(s))
      .sort((a, b) => ((Number(b?.mediaBytes) || 0) - (Number(a?.mediaBytes) || 0)));
    const heavyMediaTotalBytes = heavyMediaSessions.reduce((acc, s) => acc + (Number(s?.mediaBytes) || 0), 0);
    const reclaimableSessions = sessions.filter((s) => (Number(s?.reclaimableBytes) || 0) > 0);

    const maxSingle = Number(byTotal[0]?.totalBytes) || 0;
    let grade = 'healthy';
    if (
      totalBytes >= BLOATED_TOTAL_BYTES
      || reclaimableBytes >= BLOATED_RECLAIM_BYTES
      || hugeSessions.length >= 3
      || maxSingle >= hugeThreshold * 4
      || (hugeSessions.length >= 1 && reclaimableBytes >= MODERATE_RECLAIM_BYTES && totalBytes >= MODERATE_TOTAL_BYTES)
    ) {
      grade = 'bloated';
    } else if (
      totalBytes >= MODERATE_TOTAL_BYTES
      || reclaimableBytes >= MODERATE_RECLAIM_BYTES
      || hugeSessions.length >= 1
      || heavyMediaSessions.length >= 1
    ) {
      grade = 'moderate';
    }

    let penalty = 0;
    if (totalBytes > 0) penalty += Math.min(30, Math.round((totalBytes / BLOATED_TOTAL_BYTES) * 28));
    if (reclaimableBytes > 0) penalty += Math.min(28, Math.round((reclaimableBytes / BLOATED_RECLAIM_BYTES) * 26));
    penalty += Math.min(24, hugeSessions.length * 8);
    penalty += Math.min(18, heavyMediaSessions.length * 6);
    let score = Math.max(10, Math.min(100, 100 - penalty));
    if (grade === 'healthy' && score < 82) score = 85;
    if (grade === 'moderate' && (score >= 85 || score < 50)) score = Math.max(55, Math.min(82, score));
    if (grade === 'bloated' && score >= 55) score = Math.min(52, score);

    const gradeLabel = grade === 'bloated'
      ? copy.healthGradeBloated
      : (grade === 'moderate' ? copy.healthGradeModerate : copy.healthGradeHealthy);

    const mdLines = [
      copy.mdTitle,
      '',
      formatTemplate(copy.mdGradeLine, { grade: `${gradeLabel} (${grade})`, score }),
      formatTemplate(copy.mdTotalLine, { size: formatFullBytes(totalBytes), count: sessions.length, files: fileCount }),
      formatTemplate(copy.mdReclaimLine, { size: formatFullBytes(reclaimableBytes), sessions: reclaimableSessions.length }),
      formatTemplate(copy.mdHugeLine, { count: hugeSessions.length, size: formatFullBytes(hugeSessionsTotalBytes) }),
      formatTemplate(copy.mdHeavyMediaLine, { count: heavyMediaSessions.length, size: formatFullBytes(heavyMediaTotalBytes) })
    ];
    if (topSessions.length > 0) {
      mdLines.push('');
      mdLines.push(copy.mdTopHeading);
      topSessions.forEach((s, idx) => {
        const title = String(s.title || s.conversationId || '');
        mdLines.push(formatTemplate(copy.mdTopItem, {
          rank: idx + 1,
          title,
          total: formatFullBytes(s.totalBytes),
          media: formatFullBytes(s.mediaBytes),
          reclaim: formatFullBytes(s.reclaimableBytes)
        }));
      });
    }

    return {
      grade,
      gradeLabel,
      score,
      totalBytes,
      reclaimableBytes,
      reclaimableSessionCount: reclaimableSessions.length,
      hugeSessions,
      topHugeSessions,
      hugeSessionCount: hugeSessions.length,
      hugeSessionsTotalBytes,
      heavyMediaSessions,
      heavyMediaSessionCount: heavyMediaSessions.length,
      heavyMediaTotalBytes,
      topSessions,
      markdownSummary: mdLines.join('\n')
    };
  }

  function buildSessionStorageCss() {
    return `
      span[${SIDEBAR_BADGE_ATTR}="true"] {
        --ag-sb-storage-fg: rgba(161, 161, 170, 0.72);
        --ag-sb-storage-warn-fg: var(--ag-viz-status-warn, #fbbf24);
        --ag-sb-storage-warn-bg: color-mix(in srgb, var(--ag-viz-status-warn, #f59e0b) 13%, transparent);
        --ag-sb-storage-warn-border: color-mix(in srgb, var(--ag-viz-status-warn, #f59e0b) 26%, transparent);
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        flex-shrink: 0;
        margin-inline-start: 6px;
        padding: 1px 4px;
        border-radius: 4px;
        border: 1px solid transparent;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 10px;
        font-weight: 400;
        line-height: 1.35;
        letter-spacing: -0.01em;
        font-variant-numeric: tabular-nums;
        color: var(--ag-sb-storage-fg);
        background: transparent;
        white-space: nowrap;
        pointer-events: none;
        user-select: none;
        opacity: 1;
        transform: translate3d(0, 0, 0);
        transition:
          opacity 130ms ease,
          transform 140ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      html.light span[${SIDEBAR_BADGE_ATTR}="true"],
      html[data-theme="light"] span[${SIDEBAR_BADGE_ATTR}="true"],
      span[${SIDEBAR_BADGE_ATTR}="true"][${SIDEBAR_BADGE_THEME_ATTR}="light"] {
        --ag-sb-storage-fg: rgba(100, 116, 139, 0.78);
        --ag-sb-storage-warn-fg: #b45309;
        --ag-sb-storage-warn-bg: rgba(217, 119, 6, 0.10);
        --ag-sb-storage-warn-border: rgba(217, 119, 6, 0.24);
      }
      span[${SIDEBAR_BADGE_ATTR}="true"][data-storage-warn="amber"] {
        color: var(--ag-sb-storage-warn-fg);
        background: var(--ag-sb-storage-warn-bg);
        border-color: var(--ag-sb-storage-warn-border);
      }
      ${RECENT_SIDEBAR_ROW_SELECTOR} span[${SIDEBAR_BADGE_ATTR}="true"] {
        margin-inline-start: 0;
        transform: none;
        will-change: auto;
      }
      ${NATIVE_SIDEBAR_ROW_SELECTOR}:hover span[${SIDEBAR_BADGE_ATTR}="true"],
      ${NATIVE_SIDEBAR_ROW_SELECTOR}:focus-within span[${SIDEBAR_BADGE_ATTR}="true"],
      ${RECENT_SIDEBAR_ROW_SELECTOR}:hover span[${SIDEBAR_BADGE_ATTR}="true"],
      ${RECENT_SIDEBAR_ROW_SELECTOR}:focus-within span[${SIDEBAR_BADGE_ATTR}="true"],
      ${RECENT_SIDEBAR_ROW_SELECTOR}[data-menu-open="true"] span[${SIDEBAR_BADGE_ATTR}="true"] {
        opacity: 0;
        transform: translate3d(6px, 0, 0);
        width: 0;
        padding-inline: 0;
        margin-inline: 0;
        border-width: 0;
        overflow: hidden;
      }
      .ag-sbr-section[data-ag-batch-mode="true"] ${RECENT_SIDEBAR_ROW_SELECTOR}:hover span[${SIDEBAR_BADGE_ATTR}="true"],
      .ag-sbr-section[data-ag-batch-mode="true"] ${RECENT_SIDEBAR_ROW_SELECTOR}:focus-within span[${SIDEBAR_BADGE_ATTR}="true"],
      [data-ag-batch-mode="true"] .ag-sbr-section ${RECENT_SIDEBAR_ROW_SELECTOR}:hover span[${SIDEBAR_BADGE_ATTR}="true"],
      [data-ag-batch-mode="true"] .ag-sbr-section ${RECENT_SIDEBAR_ROW_SELECTOR}:focus-within span[${SIDEBAR_BADGE_ATTR}="true"] {
        opacity: 1;
        transform: none;
        width: auto;
        padding-inline: 4px;
        margin-inline: 0;
        border-width: 1px;
        overflow: visible;
      }
      html.ag-dynbg-active.ag-dynbg-full-immersive ${RECENT_SIDEBAR_ROW_SELECTOR} span[${SIDEBAR_BADGE_ATTR}="true"] {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        transform: none !important;
        will-change: auto !important;
      }

      #${TOPBAR_WRAP_ID},
      #${TOPBAR_POPOVER_ID} {
        --ag-st-bg: var(--ag-panel-popover-bg, var(--ag-panel-elevated, var(--ag-host-card, #18191e)));
        --ag-st-pill-bg: var(--ag-panel-row-bg, var(--ag-panel-surface, rgba(255, 255, 255, 0.05)));
        --ag-st-pill-hover: color-mix(in srgb, var(--ag-st-pill-bg) 86%, var(--ag-st-fg) 14%);
        --ag-st-border: var(--ag-host-border, rgba(255, 255, 255, 0.12));
        --ag-st-control-border: var(--ag-host-control-border, var(--ag-host-border, rgba(255, 255, 255, 0.16)));
        --ag-st-fg: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
        --ag-st-muted: var(--ag-panel-popover-fg-muted, var(--ag-host-fg-muted, #a1a1aa));
        --ag-st-shadow: 0 22px 54px rgba(0, 0, 0, 0.56), 0 8px 20px rgba(0, 0, 0, 0.34);
        --ag-st-accent: var(--ag-host-accent, var(--primary, #3b82f6));
        --ag-st-accent-border: var(--ag-host-accent-border, var(--ag-st-accent));
        --ag-st-cat-transcript: var(--ag-viz-status-info, #3b82f6);
        --ag-st-cat-media: #0ea5e9;
        --ag-st-cat-temp: var(--ag-viz-status-warn, #f59e0b);
        --ag-st-cat-artifact: var(--ag-viz-status-ok, #10b981);
        --ag-st-warn-fg: var(--ag-viz-status-warn, #fbbf24);
        --ag-st-warn-bg: color-mix(in srgb, var(--ag-st-warn-fg) 14%, var(--ag-st-bg));
        --ag-st-warn-border: color-mix(in srgb, var(--ag-st-warn-fg) 34%, transparent);
      }
      #${TOPBAR_WRAP_ID}[data-theme="light"],
      #${TOPBAR_POPOVER_ID}[data-theme="light"] {
        --ag-st-bg: var(--ag-panel-popover-bg, var(--ag-panel-elevated, #ffffff));
        --ag-st-pill-bg: var(--ag-panel-row-bg, var(--ag-panel-surface, rgba(15, 23, 42, 0.04)));
        --ag-st-pill-hover: color-mix(in srgb, var(--ag-st-pill-bg) 88%, var(--ag-st-fg) 12%);
        --ag-st-border: var(--ag-host-border, rgba(15, 23, 42, 0.11));
        --ag-st-control-border: var(--ag-host-control-border, var(--ag-host-border, rgba(15, 23, 42, 0.16)));
        --ag-st-fg: var(--ag-panel-popover-fg, var(--ag-host-fg, #18181b));
        --ag-st-muted: var(--ag-panel-popover-fg-muted, var(--ag-host-fg-muted, #64748b));
        --ag-st-shadow: 0 20px 48px rgba(15, 23, 42, 0.18), 0 6px 16px rgba(15, 23, 42, 0.08);
        --ag-st-warn-fg: #b45309;
        --ag-st-warn-bg: color-mix(in srgb, var(--ag-st-warn-fg) 11%, var(--ag-st-bg));
        --ag-st-warn-border: color-mix(in srgb, var(--ag-st-warn-fg) 30%, transparent);
      }
      #${TOPBAR_WRAP_ID} {
        position: relative;
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
        margin: 0 6px 0 4px;
        -webkit-app-region: no-drag !important;
      }
      #${TOPBAR_PILL_ID} {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 8px;
        border-radius: 999px;
        border: 1px solid var(--ag-st-border);
        background: var(--ag-st-pill-bg);
        color: var(--ag-st-muted);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 450;
        font-variant-numeric: tabular-nums;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        outline: none;
        transition:
          background-color 140ms ease,
          color 140ms ease,
          border-color 140ms ease,
          transform 120ms ease;
      }
      #${TOPBAR_PILL_ID}:hover,
      #${TOPBAR_PILL_ID}:focus-visible {
        background: var(--ag-st-pill-hover);
        color: var(--ag-st-fg);
      }
      #${TOPBAR_PILL_ID}:focus-visible {
        outline: 2px solid var(--ag-st-accent);
        outline-offset: 2px;
      }
      #${TOPBAR_PILL_ID}:active {
        transform: scale(0.97);
      }
      #${TOPBAR_PILL_ID}[data-storage-warn="amber"] {
        color: var(--ag-st-warn-fg);
        background: var(--ag-st-warn-bg);
        border-color: var(--ag-st-warn-border);
      }
      #${TOPBAR_POPOVER_ID} {
        position: fixed;
        top: 42px;
        right: 148px;
        z-index: 2147483636;
        width: min(300px, calc(100vw - 24px));
        padding: 12px 13px;
        border-radius: 12px;
        border: 1px solid var(--ag-st-border);
        background: var(--ag-st-bg);
        color: var(--ag-st-fg);
        box-shadow: var(--ag-st-shadow);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        font-family: var(--ag-host-font-family, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
        opacity: 0;
        pointer-events: none;
        transform: translate3d(0, -6px, 0) scale(0.98);
        transform-origin: top right;
        will-change: auto;
        -webkit-app-region: no-drag !important;
        transition:
          opacity 140ms ease,
          transform 160ms cubic-bezier(0.2, 0.9, 0.25, 1);
      }
      #${TOPBAR_POPOVER_ID}[data-open="true"] {
        opacity: 1;
        pointer-events: auto;
        transform: translate3d(0, 0, 0) scale(1);
      }
      .ag-st-pop-head-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .ag-st-pop-copy-btn {
        appearance: none;
        width: 22px;
        height: 22px;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 6px;
        border: 1px solid var(--ag-st-border);
        background: transparent;
        color: var(--ag-st-muted);
        cursor: pointer;
        transition: opacity 120ms ease, transform 120ms ease;
      }
      .ag-st-pop-copy-btn:hover {
        color: var(--ag-st-fg);
        background: var(--ag-st-pill-hover);
      }
      .ag-st-pop-copy-btn:focus-visible {
        outline: 2px solid var(--ag-st-accent);
        outline-offset: 2px;
      }
      .ag-st-pop-copy-btn:active {
        transform: scale(0.97);
      }
      .ag-st-pop-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 9px;
        min-width: 0;
      }
      .ag-st-pop-title {
        font-size: 12px;
        font-weight: 500;
        color: var(--ag-st-fg);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ag-st-pop-total {
        font-size: 12px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--ag-st-fg);
      }
      .ag-st-seg-bar {
        display: flex;
        width: 100%;
        height: 7px;
        border-radius: 999px;
        overflow: hidden;
        background: rgba(128, 128, 128, 0.16);
        gap: 1.5px;
        margin-bottom: 10px;
      }
      .ag-st-seg-part {
        height: 100%;
        min-width: 3px;
        transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .ag-st-seg-part[data-cat="transcript"] { background: var(--ag-st-cat-transcript); }
      .ag-st-seg-part[data-cat="media"] { background: var(--ag-st-cat-media); }
      .ag-st-seg-part[data-cat="temp"] { background: var(--ag-st-cat-temp); }
      .ag-st-seg-part[data-cat="artifact"] { background: var(--ag-st-cat-artifact); }
      .ag-st-cat-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-bottom: 11px;
      }
      .ag-st-cat-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-size: 11.5px;
        line-height: 1.35;
      }
      .ag-st-cat-left {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        color: var(--ag-st-muted);
      }
      .ag-st-dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        flex-shrink: 0;
      }
      .ag-st-dot[data-cat="transcript"] { background: var(--ag-st-cat-transcript); }
      .ag-st-dot[data-cat="media"] { background: var(--ag-st-cat-media); }
      .ag-st-dot[data-cat="temp"] { background: var(--ag-st-cat-temp); }
      .ag-st-dot[data-cat="artifact"] { background: var(--ag-st-cat-artifact); }
      .ag-st-mini-tag {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 10px;
        background: rgba(128, 128, 128, 0.14);
        color: var(--ag-st-muted);
      }
      .ag-st-mini-tag[data-tone="amber"] {
        color: var(--ag-st-warn-fg);
        background: var(--ag-st-warn-bg);
      }
      .ag-st-cat-val {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
        color: var(--ag-st-fg);
        flex-shrink: 0;
      }
      .ag-st-plugin-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding-top: 7px;
        margin-bottom: 10px;
        border-top: 1px dashed var(--ag-st-border);
        font-size: 11px;
        line-height: 1.35;
        color: var(--ag-st-muted);
      }
      .ag-st-plugin-row-left {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
      }
      .ag-st-plugin-row-right {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .ag-st-inline-clear-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 20px;
        padding: 0 7px;
        border-radius: 6px;
        border: 1px solid var(--ag-st-border);
        background: var(--ag-st-pill-bg);
        color: var(--ag-st-fg);
        font-family: inherit;
        font-size: 10.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        transform: translate3d(0, 0, 0);
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-st-inline-clear-btn:hover:not(:disabled),
      .ag-st-inline-clear-btn:focus-visible {
        background: var(--ag-st-warn-bg);
        border-color: var(--ag-st-warn-fg);
        color: var(--ag-st-warn-fg);
      }
      .ag-st-inline-clear-btn:focus-visible {
        outline: 2px solid var(--ag-st-accent);
        outline-offset: 1px;
      }
      .ag-st-inline-clear-btn:active:not(:disabled) {
        transform: translate3d(0, 0, 0) scale(0.97);
      }
      .ag-st-inline-clear-btn:disabled {
        background: transparent;
        border-color: var(--ag-st-border);
        color: var(--ag-st-muted);
        cursor: not-allowed;
      }
      .ag-st-open-center-btn {
        appearance: none;
        width: 100%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--ag-st-border);
        background: var(--ag-st-pill-bg);
        color: var(--ag-st-fg);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease, transform 120ms ease;
      }
      .ag-st-open-center-btn:hover,
      .ag-st-open-center-btn:focus-visible {
        background: var(--ag-st-pill-hover);
        border-color: var(--ag-st-accent);
      }
      .ag-st-open-center-btn:focus-visible {
        outline: 2px solid var(--ag-st-accent);
        outline-offset: 2px;
      }
      .ag-st-open-center-btn:active {
        transform: scale(0.97);
      }

      #${CLEANUP_MODAL_ID} {
        --ag-scc-bg: var(--ag-custom-panel-bg, var(--ag-host-bg, var(--ag-panel-popover-bg, #18191e)));
        --ag-scc-surface: var(--ag-panel-card, var(--ag-host-card, var(--ag-panel-surface, #22262e)));
        --ag-scc-surface-hover: var(--ag-panel-surface, var(--ag-host-surface, color-mix(in srgb, var(--ag-scc-surface) 88%, var(--ag-scc-fg) 12%)));
        --ag-scc-inset: var(--ag-panel-inset, var(--ag-host-surface-inset, color-mix(in srgb, var(--ag-scc-bg) 84%, #000000)));
        --ag-scc-elevated: var(--ag-panel-elevated, var(--ag-host-surface-elevated, var(--ag-panel-row-bg, #333945)));
        --ag-scc-border: var(--ag-host-border, rgba(255, 255, 255, 0.11));
        --ag-scc-control-border: color-mix(in srgb, var(--ag-host-fg, #ffffff) 14%, var(--ag-host-border, transparent));
        --ag-scc-frame-border: color-mix(in srgb, var(--ag-host-fg, #ffffff) 7%, transparent);
        --ag-scc-drawer-shadow: 0 32px 88px rgba(0, 0, 0, 0.68), 0 12px 32px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(0, 0, 0, 0.28);
        --ag-scc-fg: var(--ag-host-fg, #f4f4f6);
        --ag-scc-fg-secondary: var(--ag-host-fg-secondary, #d4d7df);
        --ag-scc-muted: var(--ag-host-fg-muted, #aeb4c0);
        --ag-scc-placeholder: var(--ag-host-placeholder, var(--ag-scc-muted));
        --ag-scc-accent: var(--ag-host-accent, var(--primary, #3b82f6));
        --ag-scc-accent-fg: var(--ag-host-accent-fg, #ffffff);
        --ag-scc-accent-soft-bg: var(--ag-host-accent-soft-bg, color-mix(in srgb, var(--ag-scc-accent) 18%, var(--ag-scc-bg)));
        --ag-scc-accent-on-soft: var(--ag-host-accent-on-soft, var(--ag-host-accent-text, var(--ag-scc-fg)));
        --ag-scc-accent-border: var(--ag-host-accent-border, color-mix(in srgb, var(--ag-scc-accent) 48%, transparent));
        --ag-scc-amber-fg: color-mix(in srgb, var(--ag-viz-status-warn, #fde68a) 84%, var(--ag-scc-fg, #f4f4f6));
        --ag-scc-amber-bg: color-mix(in srgb, var(--ag-viz-status-warn, #f59e0b) 14%, var(--ag-scc-inset));
        --ag-scc-amber-border: color-mix(in srgb, var(--ag-viz-status-warn, #f59e0b) 42%, transparent);
        --ag-scc-ok-fg: color-mix(in srgb, var(--ag-viz-status-ok, #a7f3d0) 84%, var(--ag-scc-fg, #f4f4f6));
        --ag-scc-ok-bg: color-mix(in srgb, var(--ag-viz-status-ok, #10b981) 14%, var(--ag-scc-inset));
        --ag-scc-ok-border: color-mix(in srgb, var(--ag-viz-status-ok, #10b981) 42%, transparent);
        --ag-scc-danger-fg: color-mix(in srgb, var(--ag-viz-status-error, #fecaca) 84%, var(--ag-scc-fg, #f4f4f6));
        --ag-scc-danger-bg: color-mix(in srgb, var(--ag-viz-status-error, #ef4444) 14%, var(--ag-scc-inset));
        --ag-scc-danger-border: color-mix(in srgb, var(--ag-viz-status-error, #ef4444) 44%, transparent);
        --ag-scc-heavy-media-fg: #bae6fd;
        --ag-scc-heavy-media-bg: color-mix(in srgb, #0ea5e9 16%, var(--ag-scc-inset));
        --ag-scc-cat-transcript: var(--ag-viz-status-info, #3b82f6);
        --ag-scc-cat-media: #0ea5e9;
        --ag-scc-cat-temp: var(--ag-viz-status-warn, #f59e0b);
        --ag-scc-cat-artifact: var(--ag-viz-status-ok, #10b981);
        --ag-st-cat-transcript: var(--ag-scc-cat-transcript);
        --ag-st-cat-media: var(--ag-scc-cat-media);
        --ag-st-cat-temp: var(--ag-scc-cat-temp);
        --ag-st-cat-artifact: var(--ag-scc-cat-artifact);
        position: fixed;
        inset: 0;
        z-index: 2147483645;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.56);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        overscroll-behavior: contain;
        -webkit-app-region: no-drag;
        color-scheme: dark;
        font-family: var(--ag-host-font-family, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      }
      #${CLEANUP_MODAL_ID}[data-theme="light"] {
        --ag-scc-bg: var(--ag-custom-panel-bg, var(--ag-host-bg, var(--ag-panel-popover-bg, #ffffff)));
        --ag-scc-surface: var(--ag-panel-card, var(--ag-host-card, var(--ag-panel-surface, #f6f7f9)));
        --ag-scc-surface-hover: var(--ag-panel-surface, var(--ag-host-surface, color-mix(in srgb, var(--ag-scc-surface) 90%, var(--ag-scc-fg) 10%)));
        --ag-scc-inset: var(--ag-panel-inset, var(--ag-host-surface-inset, #eef0f4));
        --ag-scc-elevated: var(--ag-panel-elevated, var(--ag-host-surface-elevated, #ffffff));
        --ag-scc-border: var(--ag-host-border, rgba(15, 23, 42, 0.11));
        --ag-scc-control-border: color-mix(in srgb, var(--ag-host-fg, #0f172a) 14%, var(--ag-host-border, transparent));
        --ag-scc-frame-border: color-mix(in srgb, var(--ag-host-fg, #0f172a) 9%, transparent);
        --ag-scc-drawer-shadow: 0 28px 72px rgba(15, 23, 42, 0.20), 0 8px 24px rgba(15, 23, 42, 0.10);
        --ag-scc-fg: var(--ag-host-fg, #18181b);
        --ag-scc-fg-secondary: var(--ag-host-fg-secondary, #3f3f46);
        --ag-scc-muted: var(--ag-host-fg-muted, #52525b);
        --ag-scc-placeholder: var(--ag-host-placeholder, var(--ag-scc-muted));
        --ag-scc-amber-fg: #92400e;
        --ag-scc-amber-bg: color-mix(in srgb, var(--ag-scc-amber-fg) 11%, var(--ag-scc-bg));
        --ag-scc-amber-border: color-mix(in srgb, var(--ag-scc-amber-fg) 34%, transparent);
        --ag-scc-ok-fg: #065f46;
        --ag-scc-ok-bg: color-mix(in srgb, var(--ag-scc-ok-fg) 11%, var(--ag-scc-bg));
        --ag-scc-ok-border: color-mix(in srgb, var(--ag-scc-ok-fg) 34%, transparent);
        --ag-scc-danger-fg: #991b1b;
        --ag-scc-danger-bg: color-mix(in srgb, var(--ag-scc-danger-fg) 10%, var(--ag-scc-bg));
        --ag-scc-danger-border: color-mix(in srgb, var(--ag-scc-danger-fg) 36%, transparent);
        --ag-scc-heavy-media-fg: #075985;
        --ag-scc-heavy-media-bg: color-mix(in srgb, #0284c7 11%, var(--ag-scc-bg));
        --ag-scc-cat-transcript: #2563eb;
        --ag-scc-cat-media: #0284c7;
        --ag-scc-cat-temp: #d97706;
        --ag-scc-cat-artifact: #059669;
        --ag-st-cat-transcript: var(--ag-scc-cat-transcript);
        --ag-st-cat-media: var(--ag-scc-cat-media);
        --ag-st-cat-temp: var(--ag-scc-cat-temp);
        --ag-st-cat-artifact: var(--ag-scc-cat-artifact);
        color-scheme: light;
      }
      #${CLEANUP_MODAL_ID} * {
        box-sizing: border-box;
      }
      #${CLEANUP_MODAL_ID} [hidden] {
        display: none !important;
      }
      #${CLEANUP_MODAL_ID} button svg,
      #${CLEANUP_MODAL_ID} .ag-scc-card-title svg,
      #${CLEANUP_MODAL_ID} .ag-scc-plugin-title svg,
      #${CLEANUP_MODAL_ID} .ag-scc-title-row svg,
      #${CLEANUP_MODAL_ID} .ag-scc-health-title svg {
        display: block;
        flex-shrink: 0;
      }
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar,
      .ag-sdm-backdrop ::-webkit-scrollbar,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar {
        display: block !important;
        width: 6px !important;
        height: 6px !important;
      }
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar-button,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar-button,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar-button,
      .ag-sdm-backdrop ::-webkit-scrollbar-button,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar-button {
        display: none !important;
        width: 0 !important;
        height: 0 !important;
      }
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar-track,
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar-corner,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar-track,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar-corner,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar-track,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar-corner,
      .ag-sdm-backdrop ::-webkit-scrollbar-track,
      .ag-sdm-backdrop ::-webkit-scrollbar-corner,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar-track,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar-corner {
        background: transparent !important;
      }
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar-thumb,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar-thumb,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar-thumb,
      .ag-sdm-backdrop ::-webkit-scrollbar-thumb,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar-thumb {
        background: color-mix(in srgb, var(--ag-scc-fg, var(--ag-host-fg, #cbd5e1)) 35%, transparent) !important;
        border-radius: 999px !important;
      }
      #${CLEANUP_MODAL_ID} ::-webkit-scrollbar-thumb:hover,
      #${CLEANUP_MODAL_ID} [data-native-scrollbar="true"]::-webkit-scrollbar-thumb:hover,
      #${CLEANUP_MODAL_ID} .ag-scc-all-body-scroll::-webkit-scrollbar-thumb:hover,
      .ag-sdm-backdrop ::-webkit-scrollbar-thumb:hover,
      .ag-sdm-backdrop [data-native-scrollbar="true"]::-webkit-scrollbar-thumb:hover {
        background: color-mix(in srgb, var(--ag-scc-fg, var(--ag-host-fg, #cbd5e1)) 50%, transparent) !important;
      }
      .ag-scc-drawer {
        position: relative;
        width: min(708px, 100%);
        height: min(90vh, 760px);
        min-height: min(440px, calc(100vh - 32px));
        max-height: min(94vh, calc(100vh - 32px));
        display: flex;
        flex-direction: column;
        border-radius: 16px;
        border: 1px solid var(--ag-scc-frame-border, var(--ag-scc-border));
        background: var(--ag-scc-bg);
        color: var(--ag-scc-fg);
        box-shadow: var(--ag-scc-drawer-shadow, 0 32px 88px rgba(0, 0, 0, 0.68), 0 12px 32px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(0, 0, 0, 0.28));
        overflow: hidden;
        container-type: inline-size;
        container-name: scc-drawer;
        transform: translate3d(0, 0, 0);
      }
      @media (min-width: 980px) {
        .ag-scc-drawer {
          width: min(940px, 95vw);
        }
      }
      #ag-scc-refresh-btn { order: 1; }
      #ag-scc-maximize-btn { order: 2; }
      #ag-scc-close-btn { order: 3; }
      .ag-scc-drawer[data-maximized="true"] {
        width: min(1240px, 97vw);
        height: min(93vh, calc(100vh - 32px)) !important;
      }
      .ag-scc-tabs-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 7px 20px;
        border-bottom: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
      }
      .ag-scc-tabs-list {
        display: inline-flex;
        align-items: center;
        width: fit-content;
        max-width: 100%;
        gap: 3px;
        padding: 3px;
        border-radius: 999px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-inset);
      }
      .ag-scc-tab-btn {
        appearance: none;
        position: relative;
        display: inline-flex;
        flex: 0 0 auto;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 28px;
        padding: 0 13px;
        border: 1px solid transparent;
        border-radius: 999px;
        background: transparent;
        color: var(--ag-scc-fg-secondary);
        font-family: inherit;
        font-size: 12px;
        font-weight: 450;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
      }
      .ag-scc-tab-btn:hover {
        color: var(--ag-scc-fg);
        background: var(--ag-scc-surface);
      }
      .ag-scc-tab-btn[aria-selected="true"] {
        background: var(--ag-scc-accent-soft-bg);
        border-color: var(--ag-scc-accent-border);
        color: var(--ag-scc-accent-on-soft);
        font-weight: 500;
      }
      .ag-scc-tab-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-tab-count {
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      .ag-scc-tab-dot {
        width: 6px;
        height: 6px;
        margin-inline-start: 2px;
        border-radius: 999px;
        background: var(--ag-scc-amber-fg);
        flex-shrink: 0;
      }
      .ag-scc-tab-panel {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .ag-scc-all-body-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
        overscroll-behavior: contain;
        display: flex;
        flex-direction: column;
      }
      .ag-scc-tab-panel[hidden] {
        display: none !important;
      }
      .ag-scc-focus-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
        overscroll-behavior: contain;
        padding: 16px 20px 18px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .ag-scc-card {
        flex-shrink: 0;
        padding: 14px 16px;
        border-radius: 12px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        display: flex;
        flex-direction: column;
        gap: 11px;
      }
      .ag-scc-card.ag-scc-card-inline {
        flex-direction: row;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 12px 16px;
      }
      .ag-scc-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .ag-scc-card-title {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.3;
        color: var(--ag-scc-fg);
      }
      .ag-scc-focus-title {
        font-size: 15.5px;
        font-weight: 500;
        line-height: 1.35;
        color: var(--ag-scc-fg);
        word-break: break-word;
      }
      .ag-scc-focus-meta-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px 8px;
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        height: 22px;
        padding: 0 9px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 450;
        line-height: 1;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-inset);
        color: var(--ag-scc-fg-secondary);
        white-space: nowrap;
      }
      .ag-scc-badge[data-tone="accent"] {
        color: var(--ag-scc-accent-on-soft);
        border-color: var(--ag-scc-accent-border);
        background: var(--ag-scc-accent-soft-bg);
      }
      .ag-scc-badge[data-tone="amber"] {
        color: var(--ag-scc-amber-fg);
        border-color: var(--ag-scc-amber-border);
        background: var(--ag-scc-amber-bg);
      }
      .ag-scc-badge[data-tone="danger"] {
        color: var(--ag-scc-danger-fg);
        border-color: var(--ag-scc-danger-border);
        background: var(--ag-scc-danger-bg);
      }
      .ag-scc-cat-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 10px;
      }
      .ag-scc-cat-box {
        padding: 10px 12px;
        border-radius: 9px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-inset);
        display: flex;
        flex-direction: column;
        gap: 5px;
        transition: border-color 120ms ease, background-color 120ms ease;
      }
      .ag-scc-cat-box[data-highlighted="true"] {
        border-color: var(--ag-scc-accent-border);
        background: color-mix(in srgb, var(--ag-scc-accent) 9%, var(--ag-scc-inset));
      }
      .ag-scc-cat-box-top {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-cat-box-val {
        font-size: 15px;
        font-weight: 500;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-fg);
      }
      .ag-scc-cat-box-pct {
        font-size: 11px;
        color: var(--ag-scc-muted);
        font-variant-numeric: tabular-nums;
      }
      .ag-scc-seg-readout {
        min-height: 17px;
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
        font-variant-numeric: tabular-nums;
      }
      .ag-st-seg-part[data-interactive="true"] {
        cursor: pointer;
      }
      .ag-st-seg-part[data-interactive="true"]:hover {
        filter: brightness(1.15);
      }
      .ag-scc-breakdown-list {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px 10px;
        font-size: 11.5px;
      }
      .ag-scc-breakdown-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 7px 10px;
        border-radius: 8px;
        background: var(--ag-scc-inset);
        border: 1px solid var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-companion-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 11px 13px;
        border-radius: 9px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-inset);
      }
      .ag-scc-companion-info {
        min-width: 0;
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 3px;
      }
      .ag-scc-companion-title {
        font-size: 12.5px;
        font-weight: 500;
        line-height: 1.35;
        color: var(--ag-scc-fg);
      }
      .ag-scc-preview-text {
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
        line-height: 1.45;
        word-break: break-word;
      }
      .ag-scc-bm-details {
        margin-top: 2px;
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-bm-details summary {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        list-style: none;
        padding: 2px 5px;
        border-radius: 6px;
        cursor: pointer;
        color: var(--ag-scc-accent-on-soft);
        user-select: none;
        transition: background-color 120ms ease, color 120ms ease;
      }
      .ag-scc-bm-details summary::-webkit-details-marker {
        display: none;
      }
      .ag-scc-bm-details summary::before {
        content: "";
        width: 5px;
        height: 5px;
        border-right: 1.5px solid currentColor;
        border-bottom: 1.5px solid currentColor;
        transform: rotate(-45deg);
        transition: transform 140ms ease;
        flex-shrink: 0;
      }
      .ag-scc-bm-details[open] > summary::before {
        transform: rotate(45deg);
      }
      .ag-scc-bm-details summary:hover {
        background: var(--ag-scc-surface-hover);
      }
      .ag-scc-bm-details summary:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: 2px;
      }
      .ag-scc-bm-snippet-list {
        margin: 6px 0 0;
        padding-inline-start: 16px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ag-scc-action-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .ag-scc-card-sub {
        font-size: 11.5px;
        line-height: 1.4;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-card-inline-left {
        display: flex;
        flex-direction: column;
        justify-content: center;
        gap: 3px;
        min-width: 0;
        flex: 1 1 240px;
      }
      .ag-scc-anchor-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 18px;
        border-bottom: 1px solid var(--ag-scc-border);
        background: color-mix(in srgb, var(--ag-scc-accent) 7%, var(--ag-scc-bg));
        font-size: 11.5px;
        flex-shrink: 0;
      }
      .ag-scc-anchor-bar[hidden] {
        display: none !important;
      }
      .ag-scc-anchor-left {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .ag-scc-anchor-title {
        font-weight: 500;
        color: var(--ag-scc-fg);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ag-scc-filter-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 10px;
        padding: 5px 18px;
        border-bottom: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
      }
      .ag-scc-filter-chips {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
      }
      .ag-scc-switch-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 25px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg-secondary);
        font-family: inherit;
        font-size: 11px;
        cursor: pointer;
        white-space: nowrap;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
      }
      .ag-scc-switch-btn:hover {
        color: var(--ag-scc-fg);
        background: var(--ag-scc-surface-hover);
      }
      .ag-scc-switch-btn[aria-checked="true"] {
        color: var(--ag-scc-ok-fg);
        background: var(--ag-scc-ok-bg);
        border-color: var(--ag-scc-ok-border);
      }
      .ag-scc-switch-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-split-body {
        flex: 1 1 auto;
        min-height: 156px;
        display: flex;
        overflow: hidden;
        background: var(--ag-scc-bg);
      }
      .ag-scc-v-splitter {
        display: none;
        width: 5px;
        flex: 0 0 5px;
        cursor: col-resize;
        background: transparent;
        border-inline: 1px solid var(--ag-scc-border);
        transition: background-color 120ms ease;
      }
      .ag-scc-v-splitter:hover,
      .ag-scc-v-splitter[data-dragging="true"] {
        background: var(--ag-scc-accent-soft-bg);
      }
      .ag-scc-v-splitter:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: -1px;
        background: var(--ag-scc-accent-soft-bg);
      }
      .ag-scc-inspector {
        display: none;
        flex: 0 0 var(--ag-scc-inspector-width, 320px);
        min-width: 240px;
        max-width: 55%;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
        overscroll-behavior: auto;
        padding: 12px 14px;
        background: var(--ag-scc-bg);
        flex-direction: column;
        gap: 10px;
      }
      @container scc-drawer (min-width: 720px) {
        .ag-scc-v-splitter {
          display: block;
        }
        .ag-scc-inspector {
          display: flex;
        }
      }
      .ag-scc-row[data-inspected="true"] {
        border-color: var(--ag-scc-accent-border);
        background: color-mix(in srgb, var(--ag-scc-accent) 9%, var(--ag-scc-surface));
      }
      .ag-scc-row[data-current-session="true"] {
        border-inline-start: 3px solid var(--ag-scc-accent);
      }
      .ag-scc-overview-collapsed .ag-scc-kpi-grid,
      .ag-scc-overview-collapsed .ag-scc-legend {
        display: none;
      }
      .ag-scc-overview-collapsed {
        padding: 8px 18px;
      }
      .ag-scc-footer-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }
      .ag-scc-footer-actions .ag-scc-primary-btn {
        flex: 1 1 220px;
        width: auto;
        height: 34px;
      }
      .ag-scc-footer-actions .ag-scc-secondary-btn {
        height: 34px;
      }
      .ag-scc-secondary-btn {
        appearance: none;
        height: 34px;
        padding: 0 13px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-inset);
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        white-space: nowrap;
        flex-shrink: 0;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
      }
      .ag-scc-secondary-btn:hover:not(:disabled) {
        background: var(--ag-scc-surface-hover);
        border-color: var(--ag-scc-accent-border);
      }
      .ag-scc-secondary-btn[data-tone="danger"] {
        color: var(--ag-scc-danger-fg);
        border-color: var(--ag-scc-danger-border);
        background: var(--ag-scc-danger-bg);
      }
      .ag-scc-secondary-btn[data-tone="danger"]:hover:not(:disabled) {
        background: color-mix(in srgb, var(--ag-scc-danger-fg) 22%, var(--ag-scc-inset));
        border-color: var(--ag-scc-danger-fg);
      }
      .ag-scc-secondary-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-secondary-btn:disabled {
        background: var(--ag-scc-inset);
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
        cursor: not-allowed;
      }
      .ag-scc-height-resizer {
        height: 10px;
        flex: 0 0 10px;
        cursor: ns-resize;
        display: flex;
        align-items: center;
        justify-content: center;
        background: var(--ag-scc-bg);
        border-top: 1px solid var(--ag-scc-border);
        user-select: none;
      }
      .ag-scc-height-resizer::before {
        content: "";
        width: 40px;
        height: 3px;
        border-radius: 999px;
        background: var(--ag-scc-control-border);
      }
      .ag-scc-height-resizer:hover::before {
        background: var(--ag-scc-accent);
      }
      .ag-scc-height-resizer:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: -2px;
      }
      .ag-scc-height-resizer:focus-visible::before {
        background: var(--ag-scc-accent);
      }
      .ag-scc-cache-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
        overscroll-behavior: contain;
        padding: 16px 20px 18px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ag-scc-vault-tx-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 9px 12px;
        border-radius: 9px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-inset);
        color: var(--ag-scc-fg-secondary);
        font-size: 11.5px;
      }
      .ag-scc-confirm-overlay {
        position: absolute;
        inset: 0;
        z-index: 20;
        background: rgba(0, 0, 0, 0.56);
        backdrop-filter: blur(3px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 18px;
      }
      .ag-scc-confirm-overlay[hidden] {
        display: none !important;
      }
      .ag-scc-confirm-card {
        width: min(520px, 100%);
        max-height: 90%;
        overflow-y: auto;
        padding: 16px 18px;
        border-radius: 14px;
        border: 1px solid var(--ag-scc-frame-border, var(--ag-scc-border));
        background: var(--ag-scc-bg);
        color: var(--ag-scc-fg);
        box-shadow: var(--ag-scc-drawer-shadow, 0 28px 72px rgba(0, 0, 0, 0.62), 0 10px 28px rgba(0, 0, 0, 0.38));
        display: flex;
        flex-direction: column;
        gap: 11px;
      }
      .ag-scc-confirm-list {
        max-height: 140px;
        overflow-y: auto;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        display: flex;
        flex-direction: column;
        gap: 5px;
        font-size: 11.5px;
      }
      .ag-scc-confirm-notice {
        padding: 8px 10px;
        border-radius: 8px;
        font-size: 11.5px;
        line-height: 1.45;
      }
      .ag-scc-confirm-notice[data-tone="warn"] {
        background: var(--ag-scc-amber-bg);
        color: var(--ag-scc-amber-fg);
        border: 1px solid var(--ag-scc-amber-border);
      }
      .ag-scc-confirm-notice[data-tone="danger"] {
        background: var(--ag-scc-danger-bg);
        color: var(--ag-scc-danger-fg);
        border: 1px solid var(--ag-scc-danger-border);
      }
      .ag-scc-confirm-mode-label {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        font-size: 11.5px;
        cursor: pointer;
      }
      .ag-scc-confirm-phrase-input {
        width: 100%;
        height: 32px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
      }
      .ag-scc-confirm-phrase-input::placeholder {
        color: var(--ag-scc-placeholder);
        opacity: 1;
      }
      .ag-scc-confirm-phrase-input:focus-visible {
        outline: 2px solid var(--ag-scc-danger-fg);
        outline-offset: 1px;
      }
      .ag-scc-confirm-actions {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
      .ag-scc-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        padding: 10px 20px;
        border-bottom: 1px solid var(--ag-scc-border);
        min-width: 0;
        flex-shrink: 0;
      }
      .ag-scc-title-wrap {
        min-width: 0;
        flex: 1 1 auto;
      }
      .ag-scc-title-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 15px;
        font-weight: 500;
        line-height: 1.3;
        color: var(--ag-scc-fg);
        min-width: 0;
      }
      .ag-scc-title-row > span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ag-scc-subtitle {
        margin-top: 3px;
        font-size: 12px;
        line-height: 1.45;
        color: var(--ag-scc-fg-secondary);
        word-break: break-word;
      }
      @keyframes ag-scc-refresh-turn {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      @keyframes ag-scc-refresh-turn-alt {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      @keyframes ag-scc-subtle-breathe {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.78; }
      }
      .ag-scc-header-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .ag-scc-refresh-btn {
        appearance: none;
        height: 30px;
        padding: 0 11px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 12px;
        font-weight: 450;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-scc-refresh-btn:hover:not(:disabled) {
        background: var(--ag-scc-surface-hover);
        border-color: var(--ag-scc-accent-border);
        color: var(--ag-scc-fg);
      }
      .ag-scc-refresh-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-refresh-btn:active:not(:disabled) {
        transform: scale(0.97);
      }
      .ag-scc-refresh-btn:disabled {
        background: var(--ag-scc-inset);
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
        cursor: not-allowed;
      }
      .ag-scc-refresh-icon-wrap {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .ag-scc-ico-refresh-slot,
      .ag-scc-ico-done-slot {
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .ag-scc-ico-done-slot {
        display: none;
        color: var(--ag-scc-ok-fg);
      }
      .ag-scc-refresh-btn.is-refreshing .ag-scc-ico-refresh-slot {
        transform-origin: 50% 50%;
        animation: ag-scc-refresh-turn 540ms cubic-bezier(0.22, 1, 0.36, 1) 1 both;
      }
      .ag-scc-refresh-btn.is-refreshing.is-spin-alt .ag-scc-ico-refresh-slot {
        transform-origin: 50% 50%;
        animation: ag-scc-refresh-turn-alt 540ms cubic-bezier(0.22, 1, 0.36, 1) 1 both;
      }
      .ag-scc-refresh-btn.is-refresh-done .ag-scc-ico-refresh-slot {
        display: none;
      }
      .ag-scc-refresh-btn.is-refresh-done .ag-scc-ico-done-slot {
        display: inline-flex;
      }
      .ag-scc-list.is-syncing-subtle {
        animation: ag-scc-subtle-breathe 960ms cubic-bezier(0.22, 1, 0.36, 1) 2;
        transition: opacity 180ms ease;
      }
      .ag-scc-close-btn {
        appearance: none;
        width: 30px;
        height: 30px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        border-radius: 8px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--ag-scc-fg-secondary);
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-scc-close-btn:hover {
        background: var(--ag-scc-surface);
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg);
      }
      .ag-scc-close-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: 2px;
      }
      .ag-scc-close-btn:active {
        transform: scale(0.97);
      }
      .ag-scc-overview {
        padding: 7px 18px;
        border-bottom: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
      }
      .ag-scc-kpi-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
        margin-bottom: 6px;
      }
      .ag-scc-kpi-card {
        min-width: 0;
        padding: 10px 10px;
        border-radius: 10px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
      }
      .ag-scc-kpi-label {
        font-size: 11px;
        color: var(--ag-scc-fg-secondary);
        margin-bottom: 2px;
      }
      .ag-scc-kpi-val {
        font-size: 16px;
        font-weight: 500;
        line-height: 1.2;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-fg);
      }
      .ag-scc-kpi-val[data-tone="amber"] {
        color: var(--ag-scc-amber-fg);
      }
      .ag-scc-kpi-sub {
        margin-top: 2px;
        font-size: 11px;
        line-height: 1.4;
        text-wrap: pretty;
        color: var(--ag-scc-muted);
      }
      .ag-scc-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 5px;
        font-size: 11.5px;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-legend-item {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 7px;
        border-radius: 999px;
        border: 1px solid transparent;
        background: transparent;
        color: inherit;
        font: inherit;
        font-variant-numeric: tabular-nums;
        cursor: pointer;
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-scc-legend-item:hover {
        background: var(--ag-scc-surface-hover);
        color: var(--ag-scc-fg);
      }
      .ag-scc-legend-item[aria-pressed="true"] {
        background: var(--ag-scc-surface-hover);
        border-color: var(--ag-scc-accent);
        color: var(--ag-scc-fg);
      }
      .ag-scc-legend-item:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: 2px;
      }
      .ag-scc-legend-item:active {
        transform: scale(0.97);
      }
      .ag-scc-toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 18px;
        border-bottom: 1px solid var(--ag-scc-border);
        min-width: 0;
        flex-shrink: 0;
      }
      .ag-scc-toolbar-right {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        min-width: 0;
        flex: 1 1 200px;
        justify-content: flex-end;
      }
      .ag-scc-sort-group {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 3px;
        padding: 3px;
        border-radius: 999px;
        background: var(--ag-scc-inset);
        border: 1px solid var(--ag-scc-border);
        max-width: 100%;
      }
      .ag-scc-sort-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 24px;
        padding: 0 10px;
        border: 1px solid transparent;
        border-radius: 999px;
        background: transparent;
        color: var(--ag-scc-fg-secondary);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 450;
        line-height: 1;
        cursor: pointer;
        transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease, transform 120ms ease;
      }
      .ag-scc-sort-btn:hover {
        color: var(--ag-scc-fg);
        background: var(--ag-scc-surface);
      }
      .ag-scc-sort-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-sort-btn:active {
        transform: scale(0.97);
      }
      .ag-scc-sort-btn[data-active="true"] {
        background: var(--ag-scc-surface);
        border-color: var(--ag-scc-control-border);
        color: var(--ag-scc-fg);
        font-weight: 500;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
      }
      .ag-scc-search-box {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-inset);
        color: var(--ag-scc-muted);
        min-width: 0;
        flex: 1 1 150px;
        max-width: 100%;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .ag-scc-search-box:focus-within {
        outline: none;
        border-color: var(--ag-scc-accent-border);
        box-shadow: 0 0 0 2px var(--ag-scc-accent-soft-bg);
      }
      .ag-scc-search-input {
        border: 0;
        outline: none;
        box-shadow: none;
        background: transparent;
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 11.5px;
        width: 100%;
      }
      .ag-scc-search-input::placeholder {
        color: var(--ag-scc-placeholder);
        opacity: 1;
      }
      .ag-scc-search-input:focus,
      .ag-scc-search-input:focus-visible {
        border: 0;
        outline: none;
        box-shadow: none;
      }
      .ag-scc-health-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 6px 12px;
        padding: 5px 18px;
        border-bottom: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
      }
      .ag-scc-health-left {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1 1 240px;
      }
      .ag-scc-health-title {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--ag-scc-fg);
        white-space: nowrap;
      }
      .ag-scc-health-badge {
        display: inline-flex;
        align-items: center;
        padding: 1.5px 7px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        color: var(--ag-scc-ok-fg);
        background: var(--ag-scc-ok-bg);
      }
      .ag-scc-health-badge[data-grade="moderate"] {
        color: var(--ag-scc-amber-fg);
        background: var(--ag-scc-amber-bg);
      }
      .ag-scc-health-badge[data-grade="bloated"] {
        color: var(--ag-scc-danger-fg);
        background: var(--ag-scc-danger-bg);
      }
      .ag-scc-health-meta {
        font-size: 11px;
        font-weight: 400;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-muted);
        flex: 1 1 auto;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 100%;
      }
      .ag-scc-health-actions {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .ag-scc-chip-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 28px;
        padding: 0 11px;
        border-radius: 7px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 11.5px;
        font-weight: 450;
        line-height: 1;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        outline: none;
        transform: translate3d(0, 0, 0);
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-scc-filter-chips .ag-scc-chip-btn,
      .ag-scc-health-actions .ag-scc-chip-btn,
      #ag-scc-toggle-overview-btn {
        height: 26px;
        border-radius: 999px;
      }
      .ag-scc-chip-btn:hover:not(:disabled) {
        color: var(--ag-scc-fg);
        background: var(--ag-scc-surface-hover);
        border-color: var(--ag-scc-accent-border);
      }
      .ag-scc-chip-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-chip-btn:active:not(:disabled) {
        transform: translate3d(0, 0, 0) scale(0.97);
      }
      .ag-scc-chip-btn[data-active="true"],
      .ag-scc-chip-btn[data-tone="accent"] {
        color: var(--ag-scc-accent-on-soft);
        background: var(--ag-scc-accent-soft-bg);
        border-color: var(--ag-scc-accent-border);
        font-weight: 500;
      }
      .ag-scc-chip-btn[data-active="true"][data-tone="amber"] {
        color: var(--ag-scc-amber-fg);
        background: var(--ag-scc-amber-bg);
        border-color: var(--ag-scc-amber-border);
      }
      .ag-scc-chip-btn[data-copied="true"] {
        color: var(--ag-scc-ok-fg);
        background: var(--ag-scc-ok-bg);
        border-color: var(--ag-scc-ok-border);
      }
      .ag-scc-chip-btn[data-tone="danger"]:hover:not(:disabled) {
        color: var(--ag-scc-danger-fg);
        border-color: var(--ag-scc-danger-border);
        background: var(--ag-scc-danger-bg);
      }
      .ag-scc-chip-btn[data-armed="true"] {
        color: var(--ag-scc-danger-fg);
        background: var(--ag-scc-danger-bg);
        border-color: var(--ag-scc-danger-fg);
        font-weight: 500;
      }
      .ag-scc-chip-btn:disabled {
        background: transparent;
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
        cursor: not-allowed;
        transform: none;
      }
      .ag-scc-plugin-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px 14px;
        padding: 13px 15px;
        border-radius: 12px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        flex-shrink: 0;
      }
      .ag-scc-plugin-left {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex: 1 1 260px;
      }
      .ag-scc-plugin-title {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--ag-scc-fg);
        white-space: nowrap;
      }
      .ag-scc-plugin-meta {
        font-size: 11px;
        font-weight: 400;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-muted);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 100%;
      }
      .ag-scc-plugin-actions {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .ag-scc-heavy-media-pill {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-heavy-media-fg);
        background: var(--ag-scc-heavy-media-bg);
        margin-inline-start: 6px;
      }
      .ag-scc-draft-pill {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10.5px;
        font-weight: 450;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-accent-on-soft);
        background: var(--ag-scc-accent-soft-bg);
        margin-inline-start: 6px;
      }
      .ag-scc-row-right-meta {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .ag-scc-row-draft-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 20px;
        padding: 0 7px;
        border-radius: 6px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 10.5px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
        transform: translate3d(0, 0, 0);
        transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, transform 120ms ease;
      }
      .ag-scc-row-draft-btn:hover:not(:disabled),
      .ag-scc-row-draft-btn:focus-visible {
        border-color: var(--ag-scc-warn-fg, var(--ag-scc-amber-fg));
        color: var(--ag-scc-warn-fg, var(--ag-scc-amber-fg));
        background: var(--ag-scc-warn-bg, var(--ag-scc-amber-bg));
      }
      .ag-scc-row-draft-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: 1px;
      }
      .ag-scc-row-draft-btn:active:not(:disabled) {
        transform: translate3d(0, 0, 0) scale(0.97);
      }
      .ag-scc-row-draft-btn:disabled {
        background: transparent;
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
        cursor: not-allowed;
      }
      .ag-scc-select-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 30px;
        padding: 0 11px;
        border-radius: 8px;
        border: 1px solid var(--ag-scc-control-border);
        background: var(--ag-scc-surface);
        color: var(--ag-scc-fg);
        font-family: inherit;
        font-size: 11.5px;
        line-height: 1;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        transition: background-color 120ms ease, border-color 120ms ease, transform 120ms ease;
      }
      .ag-scc-select-btn:hover {
        background: var(--ag-scc-surface-hover);
        border-color: var(--ag-scc-accent-border);
      }
      .ag-scc-select-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-select-btn:active {
        transform: scale(0.97);
      }
      .ag-scc-list {
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        overflow-y: auto;
        scrollbar-gutter: stable;
        overscroll-behavior: auto;
        padding: 10px 18px;
        display: flex;
        flex-direction: column;
        gap: 7px;
        background: var(--ag-scc-bg);
      }
      .ag-scc-row {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        gap: 10px;
        padding: 9px 11px;
        border-radius: 10px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        transition: background-color 120ms ease, border-color 120ms ease;
      }
      .ag-scc-row:hover {
        background: var(--ag-scc-surface-hover);
      }
      .ag-scc-retention-checkbox,
      .ag-scc-row-checkbox {
        appearance: none;
        -webkit-appearance: none;
        width: 16px;
        height: 16px;
        margin: 0;
        padding: 0;
        border-radius: 5px;
        border: 1.5px solid var(--ag-scc-control-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition:
          background-color 140ms ease,
          border-color 140ms ease,
          transform 130ms cubic-bezier(0.22, 1, 0.36, 1),
          opacity 140ms ease;
      }
      .ag-scc-retention-checkbox::after,
      .ag-scc-row-checkbox::after {
        content: "";
        position: absolute;
        left: 50%;
        top: 45%;
        width: 4.5px;
        height: 8.5px;
        border-right: 2px solid var(--ag-scc-accent-fg, #ffffff);
        border-bottom: 2px solid var(--ag-scc-accent-fg, #ffffff);
        opacity: 0;
        transform: translate(-50%, -50%) rotate(42deg) scale(0.55);
        transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease;
      }
      .ag-scc-retention-checkbox:hover:not(:disabled),
      .ag-scc-row-checkbox:hover:not(:disabled) {
        border-color: var(--ag-scc-accent);
        background: var(--ag-scc-accent-soft-bg);
      }
      .ag-scc-retention-checkbox:active:not(:disabled),
      .ag-scc-row-checkbox:active:not(:disabled) {
        transform: scale(0.95);
      }
      .ag-scc-retention-checkbox:checked,
      .ag-scc-row-checkbox:checked {
        background: var(--ag-scc-accent);
        border-color: var(--ag-scc-accent);
      }
      .ag-scc-retention-checkbox:checked:hover:not(:disabled),
      .ag-scc-row-checkbox:checked:hover:not(:disabled) {
        background: var(--ag-scc-accent);
        border-color: var(--ag-scc-accent);
        opacity: 0.92;
      }
      .ag-scc-retention-checkbox:checked::after,
      .ag-scc-row-checkbox:checked::after {
        opacity: 1;
        transform: translate(-50%, -50%) rotate(42deg) scale(1);
      }
      .ag-scc-retention-checkbox:focus-visible,
      .ag-scc-row-checkbox:focus-visible {
        outline: 2px solid var(--ag-scc-accent);
        outline-offset: 2px;
      }
      .ag-scc-retention-checkbox:disabled,
      .ag-scc-row-checkbox:disabled {
        opacity: 0.38;
        cursor: not-allowed;
        border-color: var(--ag-scc-border);
        background: var(--ag-scc-inset);
      }
      #${CLEANUP_MODAL_ID}[data-theme="light"] .ag-scc-retention-checkbox,
      #${CLEANUP_MODAL_ID}[data-theme="light"] .ag-scc-row-checkbox {
        border-color: var(--ag-scc-control-border);
        background: var(--ag-scc-bg);
      }
      #${CLEANUP_MODAL_ID}[data-theme="light"] .ag-scc-retention-checkbox:disabled,
      #${CLEANUP_MODAL_ID}[data-theme="light"] .ag-scc-row-checkbox:disabled {
        opacity: 0.42;
        border-color: var(--ag-scc-border);
        background: var(--ag-scc-inset);
      }
      .ag-scc-row-main {
        flex: 1 1 auto;
        min-width: 0;
      }
      .ag-scc-row-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 5px;
        min-width: 0;
      }
      .ag-scc-row-title {
        flex: 1 1 auto;
        min-width: 0;
        font-size: 12.5px;
        font-weight: 500;
        color: var(--ag-scc-fg);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ag-scc-row-size {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-fg);
        flex-shrink: 0;
      }
      .ag-scc-row-size[data-storage-warn="amber"] {
        color: var(--ag-scc-amber-fg);
      }
      .ag-scc-row-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 8px;
        margin-top: 5px;
        font-size: 11px;
        color: var(--ag-scc-muted);
        min-width: 0;
      }
      .ag-scc-row-meta > span:first-child {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ag-scc-reclaim-pill {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10.5px;
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-amber-fg);
        background: var(--ag-scc-amber-bg);
      }
      .ag-scc-empty {
        padding: 28px 12px;
        text-align: center;
        font-size: 12px;
        color: var(--ag-scc-muted);
      }
      .ag-scc-feedback {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 18px;
        font-size: 11.5px;
        border-top: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-ok-bg);
        color: var(--ag-scc-ok-fg);
        flex-shrink: 0;
      }
      .ag-scc-feedback[hidden] {
        display: none !important;
      }
      .ag-scc-undo-btn {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid currentColor;
        background: transparent;
        color: inherit;
        font-family: inherit;
        font-size: 11px;
        font-weight: 500;
        cursor: pointer;
        flex-shrink: 0;
        transition: opacity 120ms ease, transform 120ms ease;
      }
      .ag-scc-undo-btn:hover {
        opacity: 0.85;
      }
      .ag-scc-undo-btn:focus-visible {
        outline: 2px solid currentColor;
        outline-offset: 2px;
      }
      .ag-scc-undo-btn:active {
        transform: scale(0.97);
      }
      .ag-scc-footer {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 8px 18px 10px;
        border-top: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-bg);
        flex-shrink: 0;
      }
      .ag-scc-selected-info {
        font-size: 11.5px;
        color: var(--ag-scc-muted);
        font-variant-numeric: tabular-nums;
      }
      .ag-scc-primary-btn {
        appearance: none;
        width: 100%;
        height: 34px;
        padding: 0 15px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        border-radius: 8px;
        border: 1px solid transparent;
        background: var(--ag-scc-accent);
        color: var(--ag-scc-accent-fg);
        font-family: inherit;
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        cursor: pointer;
        transition: filter 120ms ease, background-color 120ms ease, border-color 120ms ease, transform 120ms ease;
      }
      .ag-scc-primary-btn:hover:not(:disabled) {
        filter: brightness(1.06);
      }
      .ag-scc-primary-btn:focus-visible {
        outline: 2px solid var(--ag-scc-accent-border);
        outline-offset: 2px;
      }
      .ag-scc-primary-btn:active:not(:disabled) {
        transform: scale(0.97);
      }
      .ag-scc-primary-btn:disabled {
        background: var(--ag-scc-inset);
        border-color: var(--ag-scc-border);
        color: var(--ag-scc-fg-secondary);
        filter: none;
        cursor: not-allowed;
      }
      @media (max-width: 560px) {
        .ag-scc-kpi-grid {
          grid-template-columns: 1fr;
        }
        .ag-scc-toolbar-right {
          width: 100%;
          justify-content: stretch;
        }
        .ag-scc-feedback {
          flex-wrap: wrap;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        span[${SIDEBAR_BADGE_ATTR}="true"],
        #${TOPBAR_PILL_ID},
        #${TOPBAR_POPOVER_ID},
        .ag-st-seg-part,
        .ag-st-pop-copy-btn,
        .ag-st-inline-clear-btn,
        .ag-st-open-center-btn,
        .ag-scc-refresh-btn,
        .ag-scc-close-btn,
        .ag-scc-legend-item,
        .ag-scc-sort-btn,
        .ag-scc-chip-btn,
        .ag-scc-row-draft-btn,
        .ag-scc-select-btn,
        .ag-scc-retention-checkbox,
        .ag-scc-retention-checkbox::after,
        .ag-scc-row-checkbox,
        .ag-scc-row-checkbox::after,
        .ag-scc-undo-btn,
        .ag-scc-primary-btn {
          transition: none !important;
        }
        .ag-scc-refresh-btn.is-refreshing .ag-scc-ico-refresh-slot,
        .ag-scc-refresh-btn.is-refreshing.is-spin-alt .ag-scc-ico-refresh-slot,
        .ag-scc-list.is-syncing-subtle {
          animation: none !important;
        }
        #${TOPBAR_PILL_ID}:active,
        .ag-st-pop-copy-btn:active,
        .ag-st-inline-clear-btn:active:not(:disabled),
        .ag-st-open-center-btn:active,
        .ag-scc-refresh-btn:active:not(:disabled),
        .ag-scc-close-btn:active,
        .ag-scc-legend-item:active,
        .ag-scc-sort-btn:active,
        .ag-scc-chip-btn:active,
        .ag-scc-row-draft-btn:active:not(:disabled),
        .ag-scc-select-btn:active,
        .ag-scc-retention-checkbox:active:not(:disabled),
        .ag-scc-row-checkbox:active:not(:disabled),
        .ag-scc-undo-btn:active,
        .ag-scc-primary-btn:active {
          transform: none !important;
        }
      }
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_WRAP_ID},
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_WRAP_ID} *,
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID},
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID} *,
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID},
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *,
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *::before,
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *::after,
      :root[${LITE_MODE_ATTR}="true"] span[${SIDEBAR_BADGE_ATTR}="true"],
      :root[${LITE_MODE_ATTR}="true"] .ag-sdm-backdrop,
      :root[${LITE_MODE_ATTR}="true"] .ag-sdm-backdrop *,
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_WRAP_ID},
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_WRAP_ID} *,
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID},
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID} *,
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID},
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *,
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *::before,
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} *::after,
      body[${LITE_MODE_ATTR}="true"] span[${SIDEBAR_BADGE_ATTR}="true"],
      body[${LITE_MODE_ATTR}="true"] .ag-sdm-backdrop,
      body[${LITE_MODE_ATTR}="true"] .ag-sdm-backdrop *,
      #${TOPBAR_WRAP_ID}[${LITE_MODE_ATTR}="true"],
      #${TOPBAR_WRAP_ID}[${LITE_MODE_ATTR}="true"] *,
      #${TOPBAR_POPOVER_ID}[${LITE_MODE_ATTR}="true"],
      #${TOPBAR_POPOVER_ID}[${LITE_MODE_ATTR}="true"] *,
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"],
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"] *,
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"] *::before,
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"] *::after {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        transition: none !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        animation: none !important;
        will-change: auto !important;
      }
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID},
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID},
      #${TOPBAR_POPOVER_ID}[${LITE_MODE_ATTR}="true"] {
        background: var(--ag-st-bg) !important;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.36) !important;
      }
      :root[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID}[data-theme="light"],
      body[${LITE_MODE_ATTR}="true"] #${TOPBAR_POPOVER_ID}[data-theme="light"],
      #${TOPBAR_POPOVER_ID}[${LITE_MODE_ATTR}="true"][data-theme="light"] {
        background: var(--ag-st-bg) !important;
        box-shadow: 0 10px 24px rgba(15, 23, 42, 0.14) !important;
      }
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID},
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID},
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"] {
        background: rgba(9, 10, 14, 0.78) !important;
      }
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID}[data-theme="light"],
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID}[data-theme="light"],
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"][data-theme="light"] {
        background: rgba(15, 23, 42, 0.42) !important;
      }
      :root[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} .ag-scc-drawer,
      body[${LITE_MODE_ATTR}="true"] #${CLEANUP_MODAL_ID} .ag-scc-drawer,
      #${CLEANUP_MODAL_ID}[${LITE_MODE_ATTR}="true"] .ag-scc-drawer {
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.36) !important;
      }
      .ag-scc-retention-section {
        flex-shrink: 0;
        padding: 13px 15px;
        border-radius: 12px;
        border: 1px solid var(--ag-scc-border);
        background: var(--ag-scc-surface);
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .ag-scc-retention-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .ag-scc-retention-rows {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .ag-scc-retention-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 11px;
        border-radius: 9px;
        background: var(--ag-scc-inset);
        border: 1px solid var(--ag-scc-border);
        font-size: 12px;
        color: var(--ag-scc-fg-secondary);
      }
      .ag-scc-retention-row label {
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        min-width: 0;
      }
      .ag-scc-retention-row > span {
        font-variant-numeric: tabular-nums;
        color: var(--ag-scc-muted);
        flex-shrink: 0;
      }
      .ag-scc-protected-bar {
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--ag-scc-ok-bg);
        border: 1px dashed var(--ag-scc-ok-border);
        color: var(--ag-scc-fg-secondary);
        font-size: 11px;
        line-height: 1.45;
      }
      ${buildSafeDeleteModalCss()}
    `;
  }

  function buildSafeDeleteModalCss() {
    return `
      .ag-sdm-backdrop {
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        background: rgba(8, 10, 16, 0.56);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        color-scheme: dark;
        font-family: var(--ag-host-font-family, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      }
      .ag-sdm-backdrop[data-theme="light"] {
        background: rgba(15, 23, 42, 0.36);
        color-scheme: light;
      }
      .ag-sdm-dialog {
        width: min(520px, 100%);
        max-height: 84vh;
        overflow-y: auto;
        border-radius: 14px;
        background: var(--ag-panel-popover-bg, var(--ag-host-bg, #181b22));
        color: var(--ag-panel-popover-fg, var(--ag-host-fg, #f4f4f6));
        border: 1px solid color-mix(in srgb, var(--ag-host-fg, #ffffff) 7%, transparent);
        box-shadow: 0 32px 88px rgba(0, 0, 0, 0.68), 0 12px 32px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(0, 0, 0, 0.28);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        font-size: 13px;
        box-sizing: border-box;
      }
      .ag-sdm-backdrop[data-theme="light"] .ag-sdm-dialog {
        border-color: color-mix(in srgb, var(--ag-host-fg, #0f172a) 9%, transparent);
        box-shadow: 0 28px 72px rgba(15, 23, 42, 0.20), 0 8px 24px rgba(15, 23, 42, 0.10);
      }
      .ag-sdm-title {
        font-size: 15px;
        font-weight: 500;
        margin: 0;
        color: var(--ag-panel-popover-fg, var(--ag-host-fg, inherit));
      }
      .ag-sdm-warn-banner {
        padding: 9px 11px;
        border-radius: 8px;
        background: color-mix(in srgb, #7f1d1d 78%, var(--ag-panel-popover-bg, var(--ag-host-bg, #181b22)));
        border: 1px solid rgba(248, 113, 113, 0.58);
        color: #fef2f2;
        font-size: 12px;
        font-weight: 500;
        line-height: 1.45;
      }
      .ag-sdm-backdrop[data-theme="light"] .ag-sdm-warn-banner {
        background: color-mix(in srgb, #fee2e2 86%, var(--ag-panel-popover-bg, var(--ag-host-bg, #f8fafc)));
        border-color: rgba(185, 28, 28, 0.48);
        color: #7f1d1d;
      }
      .ag-sdm-kv {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        padding: 10px 12px;
        border-radius: 10px;
        background: var(--ag-panel-row-bg, var(--ag-panel-surface, rgba(128, 128, 128, 0.12)));
        border: 1px solid var(--ag-host-border, rgba(128, 128, 128, 0.2));
        color: var(--ag-panel-popover-fg, var(--ag-host-fg, inherit));
      }
      .ag-sdm-list {
        margin: 0;
        padding-left: 18px;
        font-size: 12px;
        max-height: 140px;
        overflow-y: auto;
        color: inherit;
      }
      .ag-sdm-safe-box {
        padding: 9px 11px;
        border-radius: 8px;
        background: color-mix(in srgb, #064e3b 54%, var(--ag-panel-popover-bg, var(--ag-host-bg, #181b22)));
        border: 1px solid rgba(52, 211, 153, 0.44);
        color: #ecfdf5;
        font-size: 12px;
        line-height: 1.45;
      }
      .ag-sdm-backdrop[data-theme="light"] .ag-sdm-safe-box {
        background: color-mix(in srgb, #d1fae5 74%, var(--ag-panel-popover-bg, var(--ag-host-bg, #f8fafc)));
        border-color: rgba(5, 150, 105, 0.44);
        color: #064e3b;
      }
      .ag-sdm-footer {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
        margin-top: 4px;
      }
      .ag-sdm-btn {
        padding: 7px 14px;
        border-radius: 8px;
        border: 1px solid var(--ag-host-control-border, var(--ag-host-border, rgba(128, 128, 128, 0.34)));
        background: var(--ag-panel-row-bg, transparent);
        color: var(--ag-panel-popover-fg, var(--ag-host-fg, inherit));
        cursor: pointer;
        font-size: 12px;
        font-weight: 500;
      }
      .ag-sdm-btn:focus-visible {
        outline: 2px solid var(--ag-host-accent, #3b82f6);
        outline-offset: 2px;
      }
      .ag-sdm-btn.is-danger {
        background: #b91c1c;
        border-color: #b91c1c;
        color: #ffffff;
      }
      .ag-sdm-btn.is-primary {
        background: var(--ag-host-accent, #2563eb);
        border-color: var(--ag-host-accent, #2563eb);
        color: var(--ag-host-accent-fg, #ffffff);
      }
      .ag-sdm-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
    `;
  }

  function ensureSafeDeleteModalStyles(doc) {
    if (!doc || !doc.head || typeof doc.createElement !== 'function') return;
    if (doc.getElementById?.(SAFE_DELETE_MODAL_STYLE_ID)) return;
    const st = doc.createElement('style');
    st.id = SAFE_DELETE_MODAL_STYLE_ID;
    st.setAttribute('data-ag-ws-owned', 'true');
    st.setAttribute('data-ag-meter-ui', 'true');
    st.textContent = buildSafeDeleteModalCss();
    doc.head.appendChild(st);
  }

  function resolveSafeDeleteModalTheme(doc, preferredTheme) {
    const docEl = doc?.documentElement;
    const rootTone = docEl?.getAttribute?.('data-ag-popover-tone')
      || docEl?.getAttribute?.('data-panel-tone')
      || docEl?.getAttribute?.('data-theme');
    if (rootTone === 'light' || rootTone === 'dark') return rootTone;
    if (preferredTheme === 'light' || preferredTheme === 'dark') return preferredTheme;
    return 'dark';
  }

  function resolveSafeDeleteModalCopy(langRaw) {
    const lang = String(langRaw || 'zh-CN');
    const tr = (key, fallback) => {
      try {
        if (typeof globalThis !== 'undefined' && typeof globalThis.__AG_T_FOR_LANG__ === 'function') {
          const val = globalThis.__AG_T_FOR_LANG__(lang, key);
          if (val && val !== key) return val;
        }
      } catch { }
      return fallback;
    };
    return {
      defaultTitle: tr('safeDeleteModal.title', 'Confirm Safe Cleanup Impact'),
      cancelBtn: tr('safeDeleteModal.cancel', 'Cancel'),
      confirmBtn: tr('safeDeleteModal.confirm', 'Confirm Cleanup'),
      itemsLabel: tr('safeDeleteModal.items', 'Affected items'),
      sizeLabel: tr('safeDeleteModal.size', 'Estimated space reclaimed'),
      reversibleYes: tr('safeDeleteModal.reversibleYes', 'Reversible via backup vault'),
      reversibleNo: tr('safeDeleteModal.reversibleNo', 'Removes redundant copies (primary ledger untouched)'),
      driftWarn: tr('safeDeleteModal.sessionDriftWarn', 'Active session changed while this dialog was open. Confirmation invalidated to prevent cross-session deletion.'),
      elevatedWarn: tr('safeDeleteModal.elevatedRatioWarn', 'High-risk warning: This orphan cleanup targets over 80% of stored entries. Please verify carefully!'),
      untouchedHeading: tr('safeDeleteModal.untouchedHeading', 'Strictly protected & untouched:'),
      cascadeHeading: tr('safeDeleteModal.cascadeHeading', 'Scoped items removed with selected sessions:'),
      zeroCascadeNote: tr('safeDeleteModal.zeroCascadeNote', 'Zero implicit cross-category cascade.'),
      statusCardTitle: tr('safeDeleteModal.statusCardTitle', 'Persisted Session Statuses'),
      clearCurrentStatusBtn: tr('safeDeleteModal.clearCurrentStatusBtn', 'Clear Current Status'),
      pruneOrphanStatusBtn: tr('safeDeleteModal.pruneOrphanStatusBtn', 'Prune Orphan Statuses'),
      clearAllStatusBtn: tr('safeDeleteModal.clearAllStatusBtn', 'Clear All Statuses'),
      clearCurrentBookmarksBtn: tr('safeDeleteModal.clearCurrentBookmarksBtn', 'Clear Current Bookmarks'),
      statusReclaimDone: tr('safeDeleteModal.statusReclaimDone', 'Cleared {count} session statuses ({size} reclaimed). Undo available.'),
      statusRestoreDone: tr('safeDeleteModal.statusRestoreDone', 'Restored {count} session statuses ({size}) from backup vault.'),
      retentionTitle: tr('safeDeleteModal.retentionTitle', 'Plugin Stats Caches & Legacy Backups'),
      retentionReclaimBtn: tr('safeDeleteModal.retentionReclaimBtn', 'Clean Selected Items'),
      protectedCoreTitle: tr('safeDeleteModal.protectedCoreTitle', 'Protected Core Assets (Locked, Undeletable)'),
      subcatLabels: {
        legacyAccountPartitions: tr('safeDeleteModal.subcat.legacyAccountPartitions', 'Legacy account JSON mirrors (account_ledgers/)'),
        migratedLegacyLedgerJson: tr('safeDeleteModal.subcat.migratedLegacyLedgerJson', 'Migrated legacy ledger JSON (pricing_ledger_v1.json)'),
        legacyRepairJsonBackups: tr('safeDeleteModal.subcat.legacyRepairJsonBackups', 'Legacy repair JSON backups (*.bak-pre-elv89-*)'),
        expiredHostBackups: tr('safeDeleteModal.subcat.expiredHostBackups', 'Expired host backups (retains latest 2 versions)'),
        rebuildableCaches: tr('safeDeleteModal.subcat.rebuildableCaches', 'Rebuildable derived caches (zero data loss)')
      }
    };
  }

  function createSafeDeleteConfirmModal(cfg = {}) {
    const doc = cfg.document || (typeof document !== 'undefined' ? document : null);
    const win = cfg.window || (typeof window !== 'undefined' ? window : null);
    if (!doc || !doc.body) {
      return Promise.resolve({ confirmed: false, canceled: true, reason: 'no_dom' });
    }
    ensureSafeDeleteModalStyles(doc);
    const preview = cfg.preview && typeof cfg.preview === 'object' ? cfg.preview : {};
    const copy = resolveSafeDeleteModalCopy(cfg.lang);
    const prevFocusEl = doc.activeElement || null;
    const initialActiveCid = typeof preview.activeSessionId === 'string' && preview.activeSessionId.trim()
      ? preview.activeSessionId.trim()
      : (typeof cfg.getActiveSessionId === 'function' ? String(cfg.getActiveSessionId() || '').trim() : '');

    return new Promise((resolve) => {
      let settled = false;
      let drifted = false;
      let driftTimer = null;

      const existing = doc.getElementById('ag-safe-delete-confirm-modal');
      if (existing) {
        try { existing.remove(); } catch { }
      }

      const backdrop = doc.createElement('div');
      backdrop.id = 'ag-safe-delete-confirm-modal';
      backdrop.className = 'ag-sdm-backdrop';
      backdrop.setAttribute('data-testid', 'ag-safe-delete-confirm-modal');
      backdrop.setAttribute('data-ag-ws-owned', 'true');
      backdrop.setAttribute('data-ag-meter-ui', 'true');
      backdrop.setAttribute('data-ag-plugin-i18n', 'true');
      backdrop.setAttribute('data-category', String(preview.category || ''));
      backdrop.setAttribute('data-theme', resolveSafeDeleteModalTheme(doc, cfg.theme));
      backdrop.setAttribute('data-session-drift', 'false');

      const syncModalTheme = () => {
        try {
          backdrop.setAttribute('data-theme', resolveSafeDeleteModalTheme(doc, cfg.theme));
        } catch { }
      };

      const dialog = doc.createElement('div');
      dialog.className = 'ag-sdm-dialog';
      dialog.setAttribute('data-native-scrollbar', 'true');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'ag-safe-delete-title');

      const titleEl = doc.createElement('h3');
      titleEl.id = 'ag-safe-delete-title';
      titleEl.className = 'ag-sdm-title';
      titleEl.textContent = String(cfg.title || copy.defaultTitle);
      dialog.appendChild(titleEl);

      const driftBanner = doc.createElement('div');
      driftBanner.id = 'ag-safe-delete-drift-banner';
      driftBanner.className = 'ag-sdm-warn-banner';
      driftBanner.hidden = true;
      driftBanner.textContent = copy.driftWarn;
      dialog.appendChild(driftBanner);

      if (preview.requiresElevatedWarning) {
        const elevBanner = doc.createElement('div');
        elevBanner.className = 'ag-sdm-warn-banner';
        elevBanner.setAttribute('data-testid', 'ag-safe-delete-elevated-warn');
        elevBanner.textContent = copy.elevatedWarn;
        dialog.appendChild(elevBanner);
      }

      const kv = doc.createElement('div');
      kv.className = 'ag-sdm-kv';
      const kvItems = doc.createElement('div');
      kvItems.textContent = `${copy.itemsLabel}: ${Math.max(0, Number(preview.itemCount) || 0)}`;
      const kvSize = doc.createElement('div');
      kvSize.textContent = `${copy.sizeLabel}: ${formatFullBytes(Number(preview.reclaimableBytes) || 0)}`;
      kv.appendChild(kvItems);
      kv.appendChild(kvSize);
      dialog.appendChild(kv);

      const revNote = doc.createElement('div');
      revNote.style.fontSize = '12px';
      revNote.style.opacity = '0.9';
      revNote.textContent = preview.undoWindowHint || (preview.reversible ? copy.reversibleYes : copy.reversibleNo);
      dialog.appendChild(revNote);

      const sessionsList = Array.isArray(preview.affectedSessions) ? preview.affectedSessions : [];
      const subBreakdown = Array.isArray(preview.subcategoryBreakdown) ? preview.subcategoryBreakdown : [];
      if (subBreakdown.length > 0) {
        const ul = doc.createElement('ul');
        ul.className = 'ag-sdm-list';
        ul.setAttribute('data-native-scrollbar', 'true');
        for (const sb of subBreakdown) {
          const li = doc.createElement('li');
          const lbl = copy.subcatLabels[sb.id] || sb.id;
          li.textContent = `${lbl} · ${sb.fileCount || 0} (${formatFullBytes(sb.bytes || 0)})`;
          ul.appendChild(li);
        }
        dialog.appendChild(ul);
      } else if (sessionsList.length > 0) {
        const ul = doc.createElement('ul');
        ul.className = 'ag-sdm-list';
        ul.setAttribute('data-native-scrollbar', 'true');
        const cap = Math.min(10, sessionsList.length);
        for (let i = 0; i < cap; i += 1) {
          const s = sessionsList[i];
          const li = doc.createElement('li');
          li.textContent = `${s.title || s.id}${s.bytes ? ` (${formatFullBytes(s.bytes)})` : ''}`;
          ul.appendChild(li);
        }
        if (sessionsList.length > cap) {
          const moreLi = doc.createElement('li');
          moreLi.textContent = `... +${sessionsList.length - cap}`;
          ul.appendChild(moreLi);
        }
        dialog.appendChild(ul);
      }

      const cascades = Array.isArray(preview.cascadeEffects) ? preview.cascadeEffects : [];
      const cascadeEl = doc.createElement('div');
      cascadeEl.style.fontSize = '12px';
      if (cascades.length > 0) {
        cascadeEl.textContent = `${copy.cascadeHeading} ${cascades.map((c) => `${c.kind}: ${c.count}`).join(' · ')}`;
      } else {
        cascadeEl.textContent = copy.zeroCascadeNote;
      }
      dialog.appendChild(cascadeEl);

      const untouched = Array.isArray(preview.untouchedGuarantees) ? preview.untouchedGuarantees : [];
      if (untouched.length > 0) {
        const safeBox = doc.createElement('div');
        safeBox.className = 'ag-sdm-safe-box';
        const heading = doc.createElement('div');
        heading.style.fontWeight = '500';
        heading.textContent = copy.untouchedHeading;
        safeBox.appendChild(heading);
        const uList = doc.createElement('ul');
        uList.className = 'ag-sdm-list';
        uList.setAttribute('data-native-scrollbar', 'true');
        for (const u of untouched) {
          const li = doc.createElement('li');
          li.textContent = String(u);
          uList.appendChild(li);
        }
        safeBox.appendChild(uList);
        dialog.appendChild(safeBox);
      }

      const footer = doc.createElement('div');
      footer.className = 'ag-sdm-footer';

      const cancelBtn = doc.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.id = 'ag-safe-delete-cancel-btn';
      cancelBtn.className = 'ag-sdm-btn';
      cancelBtn.textContent = copy.cancelBtn;

      const confirmBtn = doc.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.id = 'ag-safe-delete-confirm-btn';
      confirmBtn.className = cfg.confirmTone === 'primary' ? 'ag-sdm-btn is-primary' : 'ag-sdm-btn is-danger';
      confirmBtn.textContent = String(cfg.confirmLabel || copy.confirmBtn);
      if (Number(preview.itemCount || 0) === 0 && preview.allowZeroConfirm !== true) {
        confirmBtn.disabled = true;
      }

      footer.appendChild(cancelBtn);
      footer.appendChild(confirmBtn);
      dialog.appendChild(footer);
      backdrop.appendChild(dialog);
      doc.body.appendChild(backdrop);

      const getFocusableElements = () => {
        if (typeof dialog.querySelectorAll !== 'function') {
          return [cancelBtn, confirmBtn].filter((b) => b && !b.disabled);
        }
        return Array.from(
          dialog.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
        ).filter((node) => node && !node.hidden);
      };

      const checkSessionDrift = () => {
        if (settled || drifted || !initialActiveCid || typeof cfg.getActiveSessionId !== 'function') return;
        let cur = '';
        try { cur = String(cfg.getActiveSessionId() || '').trim(); } catch { cur = ''; }
        if (cur && cur.toLowerCase() !== initialActiveCid.toLowerCase()) {
          drifted = true;
          backdrop.setAttribute('data-session-drift', 'true');
          driftBanner.hidden = false;
          confirmBtn.disabled = true;
        }
      };

      const cleanupAndResolve = (outcome) => {
        if (settled) return;
        settled = true;
        if (driftTimer) {
          clearInterval(driftTimer);
          driftTimer = null;
        }
        try { doc.removeEventListener('keydown', onKeyDown, true); } catch { }
        try { win?.removeEventListener?.('popstate', checkSessionDrift); } catch { }
        try { win?.removeEventListener?.('hashchange', checkSessionDrift); } catch { }
        try { win?.removeEventListener?.('ag-route-change', checkSessionDrift); } catch { }
        try { win?.removeEventListener?.('ag-host-theme-palette-change', syncModalTheme); } catch { }
        try { backdrop.remove(); } catch { }
        try {
          if (prevFocusEl && prevFocusEl.isConnected !== false && typeof prevFocusEl.focus === 'function') {
            prevFocusEl.focus({ preventScroll: true });
          }
        } catch {
          try { prevFocusEl?.focus?.(); } catch { }
        }
        if (outcome.confirmed) {
          try { cfg.onConfirm?.(outcome); } catch { }
        } else {
          try { cfg.onCancel?.(outcome); } catch { }
        }
        resolve(outcome);
      };

      const onKeyDown = (ev) => {
        if (!ev) return;
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          cleanupAndResolve({ confirmed: false, canceled: true, drifted, reason: 'escape' });
          return;
        }
        if (ev.key === 'Tab') {
          const focusables = getFocusableElements();
          if (focusables.length === 0) {
            ev.preventDefault?.();
            return;
          }
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const curActive = doc.activeElement;
          const inside = curActive && (curActive === dialog || (typeof dialog.contains === 'function' && dialog.contains(curActive)));
          if (ev.shiftKey) {
            if (!inside || curActive === first) {
              ev.preventDefault?.();
              try { last.focus?.(); } catch { }
            }
          } else if (!inside || curActive === last) {
            ev.preventDefault?.();
            try { first.focus?.(); } catch { }
          }
        }
      };

      cancelBtn.addEventListener('click', () => {
        cleanupAndResolve({ confirmed: false, canceled: true, drifted, reason: 'cancel_button' });
      });
      backdrop.addEventListener('click', (ev) => {
        if (ev && ev.target === backdrop) {
          cleanupAndResolve({ confirmed: false, canceled: true, drifted, reason: 'backdrop' });
        }
      });
      confirmBtn.addEventListener('click', () => {
        checkSessionDrift();
        if (drifted || confirmBtn.disabled) {
          cleanupAndResolve({ confirmed: false, canceled: true, drifted: true, reason: 'session_drifted' });
          return;
        }
        const liveCid = typeof cfg.getActiveSessionId === 'function' ? String(cfg.getActiveSessionId() || '').trim() : initialActiveCid;
        cleanupAndResolve({
          confirmed: true,
          canceled: false,
          confirmToken: preview.confirmToken || '',
          expectedFingerprint: preview.fingerprint || '',
          expectedActiveSessionId: initialActiveCid || null,
          currentActiveSessionId: liveCid || null
        });
      });

      try { doc.addEventListener('keydown', onKeyDown, true); } catch { }
      try { win?.addEventListener?.('popstate', checkSessionDrift); } catch { }
      try { win?.addEventListener?.('hashchange', checkSessionDrift); } catch { }
      try { win?.addEventListener?.('ag-route-change', checkSessionDrift); } catch { }
      try { win?.addEventListener?.('ag-host-theme-palette-change', syncModalTheme); } catch { }
      if (initialActiveCid && typeof cfg.getActiveSessionId === 'function') {
        driftTimer = setInterval(checkSessionDrift, 250);
        driftTimer?.unref?.();
      }
      try { cancelBtn.focus?.(); } catch { }
    });
  }

  function extractRowConversationId(row) {
    if (!row || typeof row.getAttribute !== 'function') return '';
    const directAttrs = ['data-cascade-id', 'data-conversation-id', 'data-session-id', 'data-id'];
    for (const attr of directAttrs) {
      const val = String(row.getAttribute(attr) || '').trim();
      if (val) return val;
    }
    if (typeof row.querySelector === 'function') {
      const childWithId = row.querySelector('[data-cascade-id], [data-conversation-id], [data-session-id]');
      if (childWithId) {
        for (const attr of directAttrs) {
          const val = String(childWithId.getAttribute?.(attr) || '').trim();
          if (val) return val;
        }
      }
      const link = row.querySelector('a[href*="/c/"]');
      const href = String(link?.getAttribute?.('href') || '');
      const m = href.match(/\/c\/([a-zA-Z0-9_-]+)/);
      if (m) return m[1];
    }
    try {
      const keys = Object.keys(row);
      const fiberKey = keys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (fiberKey) {
        let cur = row[fiberKey];
        for (let d = 0; d < 12 && cur; d += 1, cur = cur.return) {
          const p = cur.memoizedProps || cur.pendingProps;
          const cand = p?.conversationId || p?.cascadeId || p?.sessionId || p?.conversation?.id || p?.item?.id || (typeof cur.key === 'string' && /^[0-9a-f-]{20,}$/i.test(cur.key) ? cur.key : '');
          if (typeof cand === 'string' && cand.trim()) return cand.trim();
        }
      }
    } catch { }
    return '';
  }

  function extractRowTitle(row, fallbackId = '') {
    if (!row) return fallbackId;
    if (typeof row.querySelector === 'function') {
      const titleEl = row.querySelector('span.truncate, [data-testid="conversation-title"], .conv-title');
      const txt = String(titleEl?.textContent || '').trim();
      if (txt) return txt;
    }
    const aria = String(row.getAttribute?.('aria-label') || '').trim();
    if (aria) return aria;
    return fallbackId;
  }

  function renderSegmentedBarParts(doc, container, stats) {
    if (!doc || !container) return;
    const pcts = computeCategoryPercentages(stats);
    const items = [
      ['transcript', pcts.transcriptPct, Number(stats?.transcriptBytes) || 0],
      ['media', pcts.mediaPct, Number(stats?.mediaBytes) || 0],
      ['temp', pcts.tempPct, Number(stats?.tempSystemBytes) || 0],
      ['artifact', pcts.artifactPct, Number(stats?.artifactOtherBytes) || 0]
    ];
    const existingByCat = new Map();
    for (const ch of Array.from(container.children || [])) {
      const cat = ch?.getAttribute?.('data-cat');
      if (cat) existingByCat.set(cat, ch);
    }
    const wantedCats = new Set();
    let idx = 0;
    for (const [cat, pct, rawBytes] of items) {
      if (rawBytes <= 0) continue;
      wantedCats.add(cat);
      let seg = existingByCat.get(cat) || null;
      if (!seg) {
        seg = doc.createElement('span');
        seg.className = 'ag-st-seg-part';
        seg.setAttribute('data-cat', cat);
      }
      const nextW = `${Math.max(2, pct)}%`;
      if (seg.style.width !== nextW) seg.style.width = nextW;
      const curAtIdx = container.children?.[idx] || null;
      if (curAtIdx !== seg) {
        if (curAtIdx && typeof container.insertBefore === 'function') {
          container.insertBefore(seg, curAtIdx);
        } else {
          container.appendChild(seg);
        }
      }
      idx += 1;
    }
    for (const [cat, staleSeg] of existingByCat.entries()) {
      if (!wantedCats.has(cat)) {
        try { staleSeg.remove(); } catch { container.removeChild?.(staleSeg); }
      }
    }
  }

  function createSessionStorageUiController(options = {}) {
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const win = options.window || (typeof window !== 'undefined' ? window : null);

    let currentLang = options.lang || 'zh-CN';
    let currentTheme = options.theme === 'light' ? 'light' : 'dark';
    let activeConversationId = String(options.activeConversationId || '').trim();
    let showTopbarPill = options.showTopbarPill !== false;
    let showSidebarBadges = options.showSidebarBadges !== false;
    let hasFetchedStatsOnce = Boolean(options.initialSnapshot);
    let started = false;
    let disposed = false;

    let storageSnapshot = {
      totals: {
        totalBytes: 0,
        transcriptBytes: 0,
        mediaBytes: 0,
        tempSystemBytes: 0,
        artifactOtherBytes: 0,
        reclaimableBytes: 0,
        reclaimableFileCount: 0,
        fileCount: 0,
        sessionCount: 0
      },
      sessions: [],
      sessionById: {}
    };

    const knownTitlesById = new Map();
    function rememberKnownTitle(cid, title) {
      const k = String(cid || '').trim();
      const v = String(title || '').trim();
      if (!k || !v) return;
      if (knownTitlesById.has(k)) knownTitlesById.delete(k);
      knownTitlesById.set(k, v);
      while (knownTitlesById.size > MAX_KNOWN_TITLES) {
        const oldest = knownTitlesById.keys().next().value;
        if (oldest === undefined) break;
        knownTitlesById.delete(oldest);
      }
    }
    if (options.titlesById && typeof options.titlesById === 'object') {
      for (const [k, v] of Object.entries(options.titlesById)) {
        if (k && v) rememberKnownTitle(k, v);
      }
    }

    let topbarWrap = null;
    let topbarPill = null;
    let topbarPopover = null;
    let modalRoot = null;
    let modalRefs = null;
    let searchComposing = false;
    let searchDebounceTimer = null;
    let searchPendingTrailing = false;
    let rescanVisualPhase = 'idle';
    let rescanTurnTimer = null;
    let rescanDoneTimer = null;
    let isManualRescanning = false;
    let keydownHandler = null;
    let popoverKeydownHandler = null;
    let docClickHandler = null;
    let visibilityChangeHandler = null;
    let recentRenderedHandler = null;
    let routeChangeHandler = null;
    let externalDraftsSyncHandler = null;
    let paletteChangeHandler = null;
    let externalRehomeSyncHandler = null;
    let liteModeEventState = null;
    let liteModeListener = null;
    let liteModeTargets = [];
    let liteModeAttrObserver = null;
    let lastRenderedTopbarSessionId = '';
    let observer = null;
    let mutationSyncTimer = null;
    let mutationSyncRaf = null;
    let pendingSidebarSync = false;
    let pendingTopbarSync = false;
    let dirtyWhileHidden = false;
    let dirtyHiddenSidebar = false;
    let dirtyHiddenTopbar = false;
    let refreshInFlightPromise = null;
    let statsRequestSeq = 0;
    let lastRefreshAtMs = 0;
    let cleanupReturnFocusEl = null;
    let popoverReturnFocusEl = null;

    function loadSavedModalLayout() {
      const def = { heightPx: 0, inspectorWidthPx: 320, overviewCollapsed: false };
      try {
        const raw = win?.localStorage?.getItem?.(MODAL_LAYOUT_STORAGE_KEY);
        if (!raw) return def;
        const obj = JSON.parse(raw);
        if (!obj || typeof obj !== 'object') return def;
        const h = Number(obj.heightPx);
        const w = Number(obj.inspectorWidthPx);
        return {
          heightPx: Number.isFinite(h) && h >= 440 && h <= 1400 ? Math.round(h) : 0,
          inspectorWidthPx: Number.isFinite(w) && w >= 240 && w <= 560 ? Math.round(w) : 320,
          overviewCollapsed: obj.overviewCollapsed === true
        };
      } catch {
        return def;
      }
    }

    function saveModalLayout(patch = {}) {
      try {
        const next = {
          heightPx: Number.isFinite(Number(patch.heightPx)) ? Math.round(Number(patch.heightPx)) : modalState.modalHeightPx,
          inspectorWidthPx: Number.isFinite(Number(patch.inspectorWidthPx)) ? Math.round(Number(patch.inspectorWidthPx)) : modalState.inspectorWidthPx,
          overviewCollapsed: typeof patch.overviewCollapsed === 'boolean' ? patch.overviewCollapsed : modalState.overviewCollapsed
        };
        win?.localStorage?.setItem?.(MODAL_LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch { }
    }

    const savedLayout = loadSavedModalLayout();

    const modalState = {
      activeTab: 'all',
      focusedSessionId: '',
      inspectedSessionId: '',
      sortBy: 'reclaimable',
      sortDir: 'desc',
      ageFilter: 'all',
      protectRecent7d: true,
      overviewCollapsed: savedLayout.overviewCollapsed,
      maximized: false,
      modalHeightPx: savedLayout.heightPx,
      inspectorWidthPx: savedLayout.inspectorWidthPx,
      searchQuery: '',
      onlyHugeSessions: false,
      categoryFilter: '',
      copiedRecently: false,
      lastCopiedHealthMarkdown: '',
      selectedIds: new Set(),
      pendingAutoSelectOnFirstFetch: false,
      busy: false,
      popoverDraftBusy: false,
      clearDraftsArmed: false,
      clearBookmarksArmed: false,
      clearDecorArmed: false,
      emptyVaultArmed: false,
      renderedCurrentDraftSig: '',
      renderedCurrentDraftKind: '',
      lastTxId: '',
      lastUndoKind: 'reclaim',
      lastDraftReclaimTxId: '',
      lastBookmarkReclaimTxId: '',
      vaultTransactions: [],
      confirmModal: null,
      feedbackText: '',
      feedbackTone: 'ok'
    };
    let copiedResetTimer = null;
    let clearDraftsArmTimer = null;
    let clearBookmarksArmTimer = null;
    let clearDecorArmTimer = null;
    let emptyVaultArmTimer = null;

    let snapshotSeq = 0;
    let cachedRankSeq = -1;
    let cachedRankById = new Map();
    let cachedHealthKey = '';
    let cachedHealthReport = null;
    let activeRenderHostMetaMap = null;
    let activeRenderDisplayMetaCache = null;
    let confirmReturnFocusEl = null;
    let confirmOverlayWasOpen = false;
    const activeDragCleanupFns = new Set();
    const tabDirty = { focus: true, all: true, cache: true };
    let listScrollEl = null;
    let listScrollHandler = null;
    let listScrollRafId = null;
    let lastVirtualSorted = null;
    let cachedSortedListKey = '';
    let cachedSortedListFilterKey = '';
    let cachedSortedSessions = null;

    function markAllTabsDirty() {
      tabDirty.focus = true;
      tabDirty.all = true;
      tabDirty.cache = true;
    }

    function cleanupActiveDragListeners() {
      for (const fn of Array.from(activeDragCleanupFns)) {
        try { fn(); } catch { }
      }
      activeDragCleanupFns.clear();
    }

    function detachListVirtualScroll() {
      if (listScrollRafId !== null) {
        try {
          if (win && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(listScrollRafId);
          else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(listScrollRafId);
        } catch { }
        listScrollRafId = null;
      }
      if (listScrollEl && listScrollHandler && typeof listScrollEl.removeEventListener === 'function') {
        try { listScrollEl.removeEventListener('scroll', listScrollHandler); } catch { }
      }
      listScrollEl = null;
      listScrollHandler = null;
      lastVirtualSorted = null;
      cachedSortedListKey = '';
      cachedSortedListFilterKey = '';
      cachedSortedSessions = null;
    }

    function emitSidebarBatchMutated(detail = {}) {
      try {
        if (!win || typeof win.dispatchEvent !== 'function') return;
        const EvtCtor = typeof win.CustomEvent === 'function'
          ? win.CustomEvent
          : (typeof CustomEvent === 'function' ? CustomEvent : null);
        win.dispatchEvent(
          EvtCtor
            ? new EvtCtor('ag-sidebar-batch-mutated', { detail })
            : { type: 'ag-sidebar-batch-mutated', detail }
        );
      } catch { }
    }

    function closeConfirmModalSafely({ restoreFocus = true } = {}) {
      const hadConfirm = Boolean(modalState.confirmModal);
      modalState.confirmModal = null;
      confirmOverlayWasOpen = false;
      const retEl = confirmReturnFocusEl;
      confirmReturnFocusEl = null;
      if (hadConfirm && restoreFocus && !disposed) {
        restoreFocusSafely(retEl, modalRefs?.closeBtn || null);
      }
    }

    function getSessionSizeRank(cid) {
      if (!cid) return { rank: -1, total: storageSnapshot.sessions.length };
      if (cachedRankSeq !== snapshotSeq) {
        cachedRankSeq = snapshotSeq;
        cachedRankById = new Map();
        const bySize = storageSnapshot.sessions.slice().sort((a, b) => (Number(b.totalBytes) || 0) - (Number(a.totalBytes) || 0));
        for (let i = 0; i < bySize.length; i += 1) {
          if (bySize[i]?.conversationId) {
            cachedRankById.set(bySize[i].conversationId, i);
          }
        }
      }
      const idx = cachedRankById.has(cid) ? cachedRankById.get(cid) : -1;
      return { rank: idx, total: cachedRankById.size };
    }

    function getMemoizedHealthReport(copy) {
      const key = `${snapshotSeq}|${resolveLangNow()}`;
      if (cachedHealthReport && cachedHealthKey === key) {
        return cachedHealthReport;
      }
      cachedHealthKey = key;
      cachedHealthReport = buildFrontendHealthReport(storageSnapshot, { copy });
      return cachedHealthReport;
    }

    function resetEmptyVaultArm() {
      modalState.emptyVaultArmed = false;
      if (emptyVaultArmTimer) {
        clearTimeout(emptyVaultArmTimer);
        emptyVaultArmTimer = null;
      }
    }

    function resolveSessionDisplayMeta(sess) {
      const cid = String(sess?.conversationId || '').trim();
      if (cid && activeRenderDisplayMetaCache && activeRenderDisplayMetaCache.has(cid)) {
        return activeRenderDisplayMetaCache.get(cid);
      }
      let hostMeta = null;
      if (cid) {
        if (activeRenderHostMetaMap instanceof Map) {
          hostMeta = activeRenderHostMetaMap.get(cid) || activeRenderHostMetaMap.get(cid.toLowerCase()) || null;
        } else if (typeof options.resolveSessionMeta === 'function') {
          try {
            hostMeta = options.resolveSessionMeta(cid) || null;
          } catch { }
        }
      }
      const hostTitle = String(hostMeta?.title || '').trim();
      const rawSessTitle = String(sess?.title || '').trim();
      const isAuthoritativeSessTitle = Boolean(rawSessTitle && sess?.titleSource !== 'fallback_prompt');
      const knownTitle = cid ? String(knownTitlesById.get(cid) || '').trim() : '';
      const promptSnippet = String(sess?.promptSnippet || hostMeta?.promptSnippet || '').trim();

      let title = '';
      let isPromptFallback = false;
      if (hostTitle) {
        title = hostTitle;
      } else if (isAuthoritativeSessTitle) {
        title = rawSessTitle;
      } else if (knownTitle) {
        title = knownTitle;
      } else if (promptSnippet) {
        title = promptSnippet;
        isPromptFallback = true;
      } else if (rawSessTitle) {
        title = rawSessTitle;
        isPromptFallback = sess?.titleSource === 'fallback_prompt';
      } else {
        title = cid;
      }

      const archived = typeof hostMeta?.archived === 'boolean'
        ? hostMeta.archived
        : Boolean(sess?.archived === true);
      const pinned = typeof hostMeta?.pinned === 'boolean'
        ? hostMeta.pinned
        : Boolean(sess?.pinned === true);
      const isRunning = Boolean(hostMeta?.isRunning === true);
      const workspaceLabel = String(hostMeta?.workspaceLabel || sess?.workspaceLabel || '').trim();
      const updatedAtMs = Math.max(Number(sess?.updatedAtMs) || 0, Number(hostMeta?.updatedAtMs) || 0);

      const result = {
        cid,
        title,
        isPromptFallback,
        promptSnippet,
        archived,
        pinned,
        isRunning,
        workspaceLabel,
        updatedAtMs
      };
      if (cid && activeRenderDisplayMetaCache) {
        activeRenderDisplayMetaCache.set(cid, result);
      }
      return result;
    }

    function isSessionProtectedFromBatch(sess, nowMs = Date.now()) {
      if (!modalState.protectRecent7d || !sess) return false;
      const meta = resolveSessionDisplayMeta(sess);
      if (meta.pinned) return true;
      if (meta.updatedAtMs > 0 && (nowMs - meta.updatedAtMs) >= 0 && (nowMs - meta.updatedAtMs) < SEVEN_DAYS_MS) {
        return true;
      }
      return false;
    }

    function formatRelativeAgeText(updatedAtMs, copy, nowMs = Date.now()) {
      const ts = Number(updatedAtMs) || 0;
      if (ts <= 0) return copy.ageUnknown;
      const diffMs = Math.max(0, nowMs - ts);
      const hours = Math.floor(diffMs / (60 * 60 * 1000));
      if (hours < 1) return copy.ageJustNow;
      if (hours < 24) return formatTemplate(copy.ageHoursAgo, { n: hours });
      const days = Math.floor(hours / 24);
      return formatTemplate(copy.ageDaysAgo, { n: days });
    }

    function resetClearDraftsArm() {
      modalState.clearDraftsArmed = false;
      if (clearDraftsArmTimer) {
        clearTimeout(clearDraftsArmTimer);
        clearDraftsArmTimer = null;
      }
    }

    function resetClearBookmarksArm() {
      modalState.clearBookmarksArmed = false;
      if (clearBookmarksArmTimer) {
        clearTimeout(clearBookmarksArmTimer);
        clearBookmarksArmTimer = null;
      }
    }

    function resetClearDecorArm() {
      modalState.clearDecorArmed = false;
      if (clearDecorArmTimer) {
        clearTimeout(clearDecorArmTimer);
        clearDecorArmTimer = null;
      }
    }

    function purgeLocalComposerDraftCacheKeys(mode, scopeKeys = []) {
      try {
        const ls = win?.localStorage;
        if (!ls || typeof ls.getItem !== 'function') return;
        if (mode === 'all') {
          ls.removeItem?.(COMPOSER_DRAFTS_LOCAL_CACHE_KEY);
          return;
        }
        if (!Array.isArray(scopeKeys) || scopeKeys.length === 0) return;
        const raw = ls.getItem(COMPOSER_DRAFTS_LOCAL_CACHE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const targetLower = new Set(scopeKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean));
        if (targetLower.size === 0) return;
        let mutated = false;
        const next = Object.create(null);
        for (const [k, v] of Object.entries(parsed)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          if (targetLower.has(k.toLowerCase())) {
            mutated = true;
            continue;
          }
          next[k] = v;
        }
        if (mutated) {
          if (Object.keys(next).length === 0) ls.removeItem?.(COMPOSER_DRAFTS_LOCAL_CACHE_KEY);
          else ls.setItem?.(COMPOSER_DRAFTS_LOCAL_CACHE_KEY, JSON.stringify(next));
        }
      } catch { }
    }

    function emitDraftsChanged(detailPayload = {}) {
      try {
        if (!win || typeof win.dispatchEvent !== 'function') return;
        const detail = { ...(detailPayload && typeof detailPayload === 'object' ? detailPayload : {}) };
        if (typeof win.CustomEvent === 'function') {
          win.dispatchEvent(new win.CustomEvent(DRAFTS_CHANGED_EVENT, { detail }));
        } else if (typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent(DRAFTS_CHANGED_EVENT, { detail }));
        } else {
          win.dispatchEvent({ type: DRAFTS_CHANGED_EVENT, detail });
        }
      } catch { }
    }

    async function emitDraftsWillReclaimAndDrainAsync(detailPayload = {}) {
      const waiters = [];
      try {
        if (win && typeof win.dispatchEvent === 'function') {
          const detail = {
            ...(detailPayload && typeof detailPayload === 'object' ? detailPayload : {}),
            waiters
          };
          if (typeof win.CustomEvent === 'function') {
            win.dispatchEvent(new win.CustomEvent(DRAFTS_WILL_RECLAIM_EVENT, { detail }));
          } else if (typeof CustomEvent === 'function') {
            win.dispatchEvent(new CustomEvent(DRAFTS_WILL_RECLAIM_EVENT, { detail }));
          } else {
            win.dispatchEvent({ type: DRAFTS_WILL_RECLAIM_EVENT, detail });
          }
        }
      } catch { }
      if (waiters.length > 0) {
        let timerId = null;
        try {
          await Promise.race([
            Promise.allSettled(waiters),
            new Promise((resolve) => {
              timerId = setTimeout(resolve, 1200);
              timerId?.unref?.();
            })
          ]);
        } catch { } finally {
          if (timerId !== null) clearTimeout(timerId);
        }
      }
    }

    function emitBookmarksChanged(bookmarks, reason) {
      try {
        if (!win || typeof win.dispatchEvent !== 'function') return;
        const detail = {
          ...(Array.isArray(bookmarks) ? { bookmarks } : {}),
          ...(reason ? { reason } : {})
        };
        if (typeof win.CustomEvent === 'function') {
          win.dispatchEvent(new win.CustomEvent(BOOKMARKS_CHANGED_EVENT, { detail }));
        } else if (typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent(BOOKMARKS_CHANGED_EVENT, { detail }));
        } else {
          win.dispatchEvent({ type: BOOKMARKS_CHANGED_EVENT, detail });
        }
      } catch { }
    }

    function emitDecorationsChanged(detail = {}) {
      try {
        if (!win || typeof win.dispatchEvent !== 'function') return;
        const payload = detail && typeof detail === 'object' ? { ...detail } : {};
        if (typeof win.CustomEvent === 'function') {
          win.dispatchEvent(new win.CustomEvent(SIDEBAR_DECORATIONS_CHANGED_EVENT, { detail: payload }));
        } else if (typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent(SIDEBAR_DECORATIONS_CHANGED_EVENT, { detail: payload }));
        } else {
          win.dispatchEvent({ type: SIDEBAR_DECORATIONS_CHANGED_EVENT, detail: payload });
        }
      } catch { }
    }

    function emitStatusesChanged(detail = {}) {
      try {
        if (typeof options.onStatusesChanged === 'function') {
          options.onStatusesChanged(detail);
        }
      } catch { }
      try {
        if (!win || typeof win.dispatchEvent !== 'function') return;
        if (typeof win.CustomEvent === 'function') {
          win.dispatchEvent(new win.CustomEvent('ag:session-statuses-changed', { detail }));
        } else if (typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent('ag:session-statuses-changed', { detail }));
        } else {
          win.dispatchEvent({ type: 'ag:session-statuses-changed', detail });
        }
      } catch { }
    }

    function resolveThemeNow() {
      const popTone = String(doc?.documentElement?.getAttribute?.('data-ag-popover-tone') || '').trim().toLowerCase();
      if (popTone === 'light' || popTone === 'dark') {
        return popTone;
      }
      if (typeof options.getTheme === 'function') {
        try { return options.getTheme() === 'light' ? 'light' : 'dark'; } catch { }
      }
      if (doc?.documentElement?.classList?.contains?.('light') || doc?.documentElement?.getAttribute?.('data-theme') === 'light') {
        return 'light';
      }
      return currentTheme;
    }

    function isLiteModeActive() {
      const domFlag = readDomLiteModeFlag(doc);
      if (domFlag !== null) return domFlag;
      return liteModeEventState === true;
    }

    function syncLiteModeAttrs() {
      const active = isLiteModeActive();
      applyElementLiteModeAttr(topbarWrap, active);
      applyElementLiteModeAttr(topbarPopover, active);
      applyElementLiteModeAttr(modalRoot, active);
    }

    function handleLiteModeEvent(ev) {
      if (disposed) return;
      const domFlag = readDomLiteModeFlag(doc);
      const evFlag = extractLiteModeEventFlag(ev);
      if (domFlag !== null) {
        liteModeEventState = null;
      } else if (evFlag !== null) {
        liteModeEventState = evFlag;
      } else {
        liteModeEventState = null;
      }
      syncLiteModeAttrs();
    }

    function markStoragePluginOwnedNode(node) {
      if (!node) return;
      if (typeof markPluginOwnedNode === 'function') {
        try { markPluginOwnedNode(node); } catch { }
      } else if (typeof globalThis.__AG_MARK_PLUGIN_NODE__ === 'function') {
        try { globalThis.__AG_MARK_PLUGIN_NODE__(node); } catch { }
      }
      try { node.setAttribute?.('data-ag-ws-owned', 'true'); } catch { }
      try { node.setAttribute?.('data-ag-meter-ui', 'true'); } catch { }
      try { node.setAttribute?.('data-ag-plugin-i18n', 'true'); } catch { }
    }

    function isAnyOverlaySurfaceOpen() {
      const modalOpen = Boolean(modalRoot && modalRoot.isConnected !== false);
      const popoverOpen = Boolean(
        topbarPopover
        && topbarPopover.isConnected !== false
        && topbarPopover.getAttribute?.('data-open') === 'true'
      );
      return modalOpen || popoverOpen;
    }

    let liteModeAttrUnsub = null;
    function attachLiteModeAttrObserver() {
      if (disposed || liteModeAttrObserver || liteModeAttrUnsub || !doc) return;
      const sharedBus = win?.__AGSharedDomBus;
      if (sharedBus && sharedBus.doc === doc && sharedBus.rootAttrBus && typeof sharedBus.rootAttrBus.subscribe === 'function') {
        try {
          liteModeAttrUnsub = sharedBus.rootAttrBus.subscribe((muts) => {
            if (disposed) return;
            if (Array.isArray(muts) && muts.length > 0 && !muts.some((m) => m && m.attributeName === LITE_MODE_ATTR)) {
              return;
            }
            const domFlag = readDomLiteModeFlag(doc);
            if (domFlag !== null) liteModeEventState = null;
            syncLiteModeAttrs();
          });
          return;
        } catch {
          liteModeAttrUnsub = null;
        }
      }
      const MutationObs = win?.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
      if (!MutationObs) return;
      const obsTargets = [];
      if (doc.documentElement) obsTargets.push(doc.documentElement);
      if (doc.body && doc.body !== doc.documentElement) obsTargets.push(doc.body);
      if (obsTargets.length === 0) return;
      try {
        liteModeAttrObserver = new MutationObs(() => {
          if (disposed) return;
          const domFlag = readDomLiteModeFlag(doc);
          if (domFlag !== null) liteModeEventState = null;
          syncLiteModeAttrs();
        });
        for (let i = 0; i < obsTargets.length; i += 1) {
          liteModeAttrObserver.observe(obsTargets[i], { attributes: true, attributeFilter: [LITE_MODE_ATTR] });
        }
      } catch {
        liteModeAttrObserver = null;
      }
    }

    function detachLiteModeAttrObserver() {
      if (liteModeAttrUnsub) {
        try { liteModeAttrUnsub(); } catch { }
        liteModeAttrUnsub = null;
      }
      if (liteModeAttrObserver) {
        try { liteModeAttrObserver.disconnect(); } catch { }
        liteModeAttrObserver = null;
      }
    }

    function attachLiteModeWatchers({ observeDom = false } = {}) {
      if (disposed) return;
      if (!liteModeListener) {
        liteModeListener = handleLiteModeEvent;
        const candidateTargets = [];
        if (win && typeof win.addEventListener === 'function') candidateTargets.push(win);
        if (doc && doc !== win && typeof doc.addEventListener === 'function') candidateTargets.push(doc);
        for (let tIdx = 0; tIdx < candidateTargets.length; tIdx += 1) {
          const tgt = candidateTargets[tIdx];
          for (let eIdx = 0; eIdx < LITE_MODE_EVENT_NAMES.length; eIdx += 1) {
            try { tgt.addEventListener(LITE_MODE_EVENT_NAMES[eIdx], liteModeListener); } catch { }
          }
          liteModeTargets.push(tgt);
        }
      }
      if (observeDom || isAnyOverlaySurfaceOpen()) {
        attachLiteModeAttrObserver();
      }
      syncLiteModeAttrs();
    }

    function detachLiteModeWatchers() {
      if (liteModeListener) {
        for (let tIdx = 0; tIdx < liteModeTargets.length; tIdx += 1) {
          const tgt = liteModeTargets[tIdx];
          if (!tgt || typeof tgt.removeEventListener !== 'function') continue;
          for (let eIdx = 0; eIdx < LITE_MODE_EVENT_NAMES.length; eIdx += 1) {
            try { tgt.removeEventListener(LITE_MODE_EVENT_NAMES[eIdx], liteModeListener); } catch { }
          }
        }
      }
      liteModeTargets = [];
      liteModeListener = null;
      liteModeEventState = null;
      detachLiteModeAttrObserver();
    }

    function resolveLangNow() {
      if (typeof options.getLang === 'function') {
        try { return options.getLang() || currentLang; } catch { }
      }
      return currentLang;
    }

    function unwrapRouteParamValue(raw) {
      if (raw == null) return '';
      let val = String(raw).trim();
      for (let i = 0; i < 2; i += 1) {
        if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
          try {
            const parsed = JSON.parse(val);
            if (typeof parsed === 'string') {
              val = parsed.trim();
              continue;
            }
          } catch {
            break;
          }
        }
        break;
      }
      return val;
    }

    function extractFocusedParamFromSearch(searchSource) {
      if (searchSource == null) return '';
      if (typeof searchSource === 'string') {
        const str = searchSource.trim();
        if (!str) return '';
        try {
          const queryPart = str.startsWith('?') ? str.slice(1) : str;
          const params = new URLSearchParams(queryPart);
          return unwrapRouteParamValue(params.get('focused'));
        } catch {
          return '';
        }
      }
      if (typeof searchSource === 'object') {
        return unwrapRouteParamValue(searchSource.focused);
      }
      return '';
    }

    function extractQuerySegment(rawUrl) {
      const text = String(rawUrl || '');
      const qIdx = text.indexOf('?');
      if (qIdx < 0) return '';
      const hashIdx = text.indexOf('#', qIdx);
      return hashIdx >= 0 ? text.slice(qIdx, hashIdx) : text.slice(qIdx);
    }

    function getLiveRouterLocation(targetWin) {
      try {
        const router = targetWin?.__TSR_ROUTER__;
        if (!router || typeof router !== 'object') return null;
        const st = (router.state && typeof router.state === 'object') ? router.state : null;
        const candidates = [
          router.pendingBuiltLocation,
          st?.pendingBuiltLocation,
          st?.pendingLocation,
          st?.location,
          st?.resolvedLocation
        ];
        for (const loc of candidates) {
          if (loc && typeof loc === 'object') return loc;
        }
        return null;
      } catch {
        return null;
      }
    }

    function safeDecodeRouteSegment(raw) {
      const text = unwrapRouteParamValue(raw);
      if (!text) return '';
      try {
        return decodeURIComponent(text).trim();
      } catch {
        return text;
      }
    }

    function parseSplitSlotsFromPathname(pathname) {
      const p = String(pathname || '').trim();
      if (!p) return { explicitBlank: false, slots: [], isSplit: false };
      if (/^\/(?:c\/_new|new)(?:\/|$|\?|#)/i.test(p)) {
        return { explicitBlank: true, slots: ['_new'], isSplit: false };
      }
      const match = p.match(/\/(?:c|conversations?)\/([^/?#]+)/i);
      if (!match || !match[1]) return { explicitBlank: false, slots: [], isSplit: false };
      const rawSeg = safeDecodeRouteSegment(match[1]);
      if (!rawSeg) return { explicitBlank: false, slots: [], isSplit: false };
      const parts = rawSeg.includes('+')
        ? rawSeg.split('+').map((s) => safeDecodeRouteSegment(s)).filter(Boolean)
        : [rawSeg];
      if (parts.length === 0) return { explicitBlank: false, slots: [], isSplit: false };
      const isSplit = parts.length >= 2;
      if (!isSplit && parts[0] === '_new') {
        return { explicitBlank: true, slots: ['_new'], isSplit: false };
      }
      return { explicitBlank: false, slots: parts, isSplit };
    }

    function extractConversationRouteState(targetWin) {
      const routerLoc = getLiveRouterLocation(targetWin);
      const pathSources = [
        routerLoc?.pathname,
        targetWin?.location?.pathname,
        typeof targetWin?.location?.hash === 'string' ? targetWin.location.hash.replace(/^#/, '') : ''
      ];
      let parsedPath = { explicitBlank: false, slots: [], isSplit: false };
      for (const p of pathSources) {
        const res = parseSplitSlotsFromPathname(p);
        if (res.explicitBlank || res.slots.length > 0) {
          parsedPath = res;
          break;
        }
      }

      const searchSources = [
        routerLoc?.search,
        routerLoc?.searchStr,
        extractQuerySegment(routerLoc?.href),
        targetWin?.location?.search,
        extractQuerySegment(targetWin?.location?.hash)
      ];
      let focusedRaw = '';
      for (const src of searchSources) {
        const raw = extractFocusedParamFromSearch(src);
        if (!raw) continue;
        const decoded = safeDecodeRouteSegment(raw);
        if (decoded) {
          focusedRaw = decoded;
          break;
        }
      }

      const slots = parsedPath.slots;
      const isSplit = parsedPath.isSplit;
      if (focusedRaw) {
        const targetSlotIndex = slots.indexOf(focusedRaw);
        if (focusedRaw === '_new') {
          return {
            explicitBlank: true,
            conversationId: '',
            focusedId: '_new',
            hasExplicitFocus: true,
            slots,
            isSplit,
            targetSlotIndex
          };
        }
        return {
          explicitBlank: false,
          conversationId: focusedRaw,
          focusedId: focusedRaw,
          hasExplicitFocus: true,
          slots,
          isSplit,
          targetSlotIndex
        };
      }

      const firstRealSlot = slots.find((s) => s && s !== '_new') || '';
      const targetSlotIndex = firstRealSlot ? slots.indexOf(firstRealSlot) : (slots.length > 0 ? 0 : -1);
      return {
        explicitBlank: parsedPath.explicitBlank || (slots.length > 0 && !firstRealSlot),
        conversationId: firstRealSlot,
        focusedId: '',
        hasExplicitFocus: false,
        slots,
        isSplit,
        targetSlotIndex
      };
    }

    function readElementConversationId(el, validSlots = null) {
      if (!el || typeof el.getAttribute !== 'function') return '';
      for (const attr of ['data-cascade-id', 'data-conversation-id', 'data-session-id']) {
        const val = String(el.getAttribute(attr) || '').trim();
        if (val) return val;
      }
      const paneId = String(el.getAttribute('data-pane-id') || '').trim();
      if (paneId) {
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(paneId)) {
          return paneId;
        }
        if (Array.isArray(validSlots) && validSlots.includes(paneId)) {
          return paneId;
        }
      }
      return '';
    }

    function readPaneSessionId(pane, validSlots = null) {
      if (!pane) return '';
      const direct = readElementConversationId(pane, validSlots);
      if (direct) return direct;
      if (typeof pane.querySelector === 'function') {
        const tagged = pane.querySelector('[data-cascade-id], [data-conversation-id], [data-session-id]');
        const nested = readElementConversationId(tagged, validSlots);
        if (nested) return nested;
      }
      return '';
    }

    function findSessionStatsById(cid) {
      const clean = String(cid || '').trim();
      if (!clean) return null;
      if (Object.hasOwn(storageSnapshot.sessionById, clean)) {
        return storageSnapshot.sessionById[clean];
      }
      const lower = clean.toLowerCase();
      for (const [k, v] of Object.entries(storageSnapshot.sessionById)) {
        if (k.toLowerCase() === lower) return v;
      }
      return null;
    }

    function resolveActiveConversationIdNow() {
      const routeState = extractConversationRouteState(win);
      if (routeState.hasExplicitFocus) {
        if (routeState.explicitBlank) return '';
        const focusedNorm = normalizeCleanSessionId(routeState.conversationId);
        if (focusedNorm) return focusedNorm;
      }
      if (routeState.isSplit && doc && typeof doc.querySelector === 'function') {
        const focusedPane = doc.querySelector('[data-pane-id][data-focused="true"], [data-testid="conversation-view"][data-focused="true"]');
        if (focusedPane) {
          const paneCid = readPaneSessionId(focusedPane, routeState.slots);
          if (paneCid === '_new') return '';
          const normPane = normalizeCleanSessionId(paneCid);
          if (normPane) return normPane;
          return '';
        }
      }
      if (routeState.explicitBlank) return '';
      const routeNorm = normalizeCleanSessionId(routeState.conversationId);
      if (routeNorm) return routeNorm;

      if (typeof options.getActiveConversationId === 'function') {
        let cbResolved = false;
        let rawId = '';
        try {
          rawId = String(options.getActiveConversationId() || '').trim();
          cbResolved = true;
        } catch {
          cbResolved = false;
        }
        if (cbResolved) {
          if (!rawId || rawId === '_new') return '';
          const normId = normalizeCleanSessionId(rawId);
          return normId || '';
        }
      }
      const normActive = normalizeCleanSessionId(activeConversationId);
      if (normActive) return normActive;
      if (doc && typeof doc.querySelector === 'function') {
        const focusedPane = doc.querySelector('[data-pane-id][data-focused="true"], [data-testid="conversation-view"][data-focused="true"]');
        if (focusedPane) {
          const paneCid = readPaneSessionId(focusedPane, routeState.slots);
          if (paneCid === '_new') return '';
          const normPane = normalizeCleanSessionId(paneCid);
          if (normPane) return normPane;
        }
      }
      if (doc && typeof doc.querySelectorAll === 'function') {
        const rows = Array.from(doc.querySelectorAll(SIDEBAR_ROW_SELECTOR));
        const activeRow = rows.find((r) => (
          r.getAttribute?.('aria-selected') === 'true'
          || r.getAttribute?.('aria-current') === 'page'
          || r.getAttribute?.('data-active') === 'true'
        ));
        if (activeRow) {
          const cid = normalizeCleanSessionId(extractRowConversationId(activeRow));
          if (cid) return cid;
        }
      }
      return '';
    }

    function isWindowMinimizedOffscreen(targetWin) {
      if (!targetWin) return false;
      try {
        const coords = [targetWin.screenX, targetWin.screenY, targetWin.screenLeft, targetWin.screenTop];
        for (let i = 0; i < coords.length; i += 1) {
          const val = coords[i];
          if (val !== undefined && val !== null && val !== '') {
            const num = Number(val);
            if (Number.isFinite(num) && num <= MINIMIZED_SCREEN_COORD_THRESHOLD) return true;
          }
        }
      } catch { }
      return false;
    }

    function isDocumentHidden() {
      if (doc && (doc.hidden === true || doc.visibilityState === 'hidden')) return true;
      const targetWin = win || doc?.defaultView || null;
      if (isWindowMinimizedOffscreen(targetWin)) return true;
      return false;
    }

    function isReducedMotionPreferred() {
      try {
        const targetWin = win || doc?.defaultView || null;
        return Boolean(targetWin?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      } catch {
        return false;
      }
    }

    function isImeComposingEvent(ev) {
      if (!ev) return false;
      return Boolean(
        ev.isComposing === true
        || ev.keyCode === 229
        || ev.which === 229
        || ev.key === 'Process'
        || ev.inputType === 'insertCompositionText'
      );
    }

    function cancelSearchDebounce() {
      if (searchDebounceTimer !== null) {
        try {
          if (win && typeof win.clearTimeout === 'function') win.clearTimeout(searchDebounceTimer);
          else clearTimeout(searchDebounceTimer);
        } catch { }
        searchDebounceTimer = null;
      }
      searchPendingTrailing = false;
    }

    function clearRescanVisualTimers() {
      if (rescanTurnTimer !== null) {
        try { clearTimeout(rescanTurnTimer); } catch { }
        rescanTurnTimer = null;
      }
      if (rescanDoneTimer !== null) {
        try { clearTimeout(rescanDoneTimer); } catch { }
        rescanDoneTimer = null;
      }
      rescanVisualPhase = 'idle';
      isManualRescanning = false;
    }

    function syncModalListSubtleState() {
      const listEl = modalRefs?.listContainer;
      if (!listEl) return;
      const hasRows = Boolean(listEl.querySelector?.('.ag-scc-row'));
      const active = hasRows && Boolean(isManualRescanning || refreshInFlightPromise);
      if (typeof listEl.classList?.toggle === 'function') {
        listEl.classList.toggle('is-syncing-subtle', active);
      } else if (active) {
        listEl.classList?.add?.('is-syncing-subtle');
      } else {
        listEl.classList?.remove?.('is-syncing-subtle');
      }
    }

    function triggerManualRescanCycle() {
      const btn = modalRefs?.refreshBtn;
      if (disposed || modalState.busy) return Promise.resolve(null);
      if (rescanVisualPhase === 'spinning' && refreshInFlightPromise) {
        return refreshInFlightPromise;
      }
      if (rescanTurnTimer !== null) {
        clearTimeout(rescanTurnTimer);
        rescanTurnTimer = null;
      }
      if (rescanDoneTimer !== null) {
        clearTimeout(rescanDoneTimer);
        rescanDoneTimer = null;
      }

      const reduced = isReducedMotionPreferred();
      rescanVisualPhase = 'spinning';
      isManualRescanning = true;
      if (btn) {
        btn.classList.remove('is-refresh-done', 'is-spin-alt');
        if (!reduced) btn.classList.add('is-refreshing');
        btn.setAttribute('data-refresh-state', 'spinning');
      }
      syncModalListSubtleState();

      let settled = false;
      let succeeded = true;

      const enterDoneOrIdle = () => {
        isManualRescanning = false;
        const curBtn = modalRefs?.refreshBtn;
        if (curBtn) {
          curBtn.classList.remove('is-refreshing', 'is-spin-alt');
        }
        syncModalListSubtleState();
        if (disposed) return;
        if (!succeeded) {
          rescanVisualPhase = 'idle';
          if (curBtn) {
            curBtn.classList.remove('is-refresh-done');
            curBtn.setAttribute('data-refresh-state', 'idle');
          }
          return;
        }
        rescanVisualPhase = 'done';
        if (curBtn) {
          curBtn.classList.add('is-refresh-done');
          curBtn.setAttribute('data-refresh-state', 'done');
        }
        rescanDoneTimer = setTimeout(() => {
          rescanDoneTimer = null;
          if (disposed || rescanVisualPhase !== 'done') return;
          rescanVisualPhase = 'idle';
          const b = modalRefs?.refreshBtn;
          if (b) {
            b.classList.remove('is-refresh-done');
            b.setAttribute('data-refresh-state', 'idle');
          }
        }, REFRESH_DONE_FEEDBACK_MS);
        rescanDoneTimer?.unref?.();
      };

      const scheduleNextTurn = () => {
        rescanTurnTimer = setTimeout(() => {
          rescanTurnTimer = null;
          if (disposed || rescanVisualPhase !== 'spinning') return;
          const curBtn = modalRefs?.refreshBtn;
          if (!settled) {
            if (curBtn) {
              if (typeof curBtn.classList?.toggle === 'function') {
                curBtn.classList.toggle('is-spin-alt');
              } else if (curBtn.classList?.contains?.('is-spin-alt')) {
                curBtn.classList?.remove?.('is-spin-alt');
              } else {
                curBtn.classList?.add?.('is-spin-alt');
              }
            }
            scheduleNextTurn();
            return;
          }
          enterDoneOrIdle();
        }, REFRESH_SPIN_TURN_MS);
        rescanTurnTimer?.unref?.();
      };

      if (!reduced) {
        scheduleNextTurn();
      }

      return Promise.resolve(refreshStatsFromProvider({ force: true }))
        .then((res) => {
          if (res && typeof res === 'object' && res.ok === false) succeeded = false;
          return res;
        })
        .catch(() => {
          succeeded = false;
          return null;
        })
        .finally(() => {
          settled = true;
          isManualRescanning = false;
          if (reduced && !disposed && rescanVisualPhase === 'spinning') {
            enterDoneOrIdle();
          } else {
            syncModalListSubtleState();
          }
        });
    }

    async function writeTextToClipboard(text) {
      if (typeof options.writeClipboard === 'function') {
        const res = await options.writeClipboard(text);
        return res !== false;
      }
      const clipboard = win?.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') {
        return false;
      }
      await clipboard.writeText(text);
      return true;
    }

    function getCopy() {
      return buildStorageUiCopy(resolveLangNow(), options.tr || options.translatePhrase);
    }

    function ensureStyles() {
      if (!doc || !doc.head || typeof doc.createElement !== 'function') return;
      if (typeof __agMountSplitHeadStyle === 'function') {
        __agMountSplitHeadStyle(
          doc,
          STYLE_ID,
          buildSessionStorageCss(),
          /data-ag-session-storage-badge|ag-topbar-storage-wrap|ag-topbar-storage-pill|ag-topbar-storage-text|ag-topbar-storage-popover/,
          'storage',
          { 'data-ag-ws-owned': 'true' }
        );
        return;
      }
      if (doc.getElementById?.(STYLE_ID)) return;
      const st = doc.createElement('style');
      st.id = STYLE_ID;
      st.setAttribute('data-ag-ws-owned', 'true');
      st.textContent = buildSessionStorageCss();
      doc.head.appendChild(st);
    }

    function removeStyles() {
      try { doc?.getElementById?.(STYLE_ID)?.remove?.(); } catch { }
    }

    function normalizeIncomingSnapshot(raw) {
      if (!raw || typeof raw !== 'object') return;
      const sessions = Array.isArray(raw.sessions) ? raw.sessions.map((s) => ({ ...s })) : [];
      const sessionById = {};
      const computedTotals = {
        totalBytes: 0,
        transcriptBytes: 0,
        mediaBytes: 0,
        tempSystemBytes: 0,
        artifactOtherBytes: 0,
        reclaimableBytes: 0,
        reclaimableFileCount: 0,
        fileCount: 0,
        sessionCount: 0
      };

      for (const s of sessions) {
        if (!s || !s.conversationId) continue;
        const cid = String(s.conversationId).trim();
        if (s.title && s.titleSource !== 'fallback_prompt') rememberKnownTitle(cid, s.title);
        else if (!s.title && knownTitlesById.has(cid)) s.title = knownTitlesById.get(cid);
        sessionById[cid] = s;
        computedTotals.totalBytes += Number(s.totalBytes) || 0;
        computedTotals.transcriptBytes += Number(s.transcriptBytes) || 0;
        computedTotals.mediaBytes += Number(s.mediaBytes) || 0;
        computedTotals.tempSystemBytes += Number(s.tempSystemBytes) || 0;
        computedTotals.artifactOtherBytes += Number(s.artifactOtherBytes) || 0;
        computedTotals.reclaimableBytes += Number(s.reclaimableBytes) || 0;
        computedTotals.reclaimableFileCount += Number(s.reclaimableFileCount) || 0;
        computedTotals.fileCount += Number(s.fileCount) || 0;
      }

      if (raw.sessionById && typeof raw.sessionById === 'object') {
        for (const [cid, s] of Object.entries(raw.sessionById)) {
          if (!sessionById[cid] && s && typeof s === 'object') {
            const copyItem = { ...s, conversationId: cid };
            if (copyItem.title && copyItem.titleSource !== 'fallback_prompt') rememberKnownTitle(cid, copyItem.title);
            else if (!copyItem.title && knownTitlesById.has(cid)) copyItem.title = knownTitlesById.get(cid);
            sessionById[cid] = copyItem;
            sessions.push(copyItem);
            computedTotals.totalBytes += Number(copyItem.totalBytes) || 0;
            computedTotals.transcriptBytes += Number(copyItem.transcriptBytes) || 0;
            computedTotals.mediaBytes += Number(copyItem.mediaBytes) || 0;
            computedTotals.tempSystemBytes += Number(copyItem.tempSystemBytes) || 0;
            computedTotals.artifactOtherBytes += Number(copyItem.artifactOtherBytes) || 0;
            computedTotals.reclaimableBytes += Number(copyItem.reclaimableBytes) || 0;
            computedTotals.reclaimableFileCount += Number(copyItem.reclaimableFileCount) || 0;
            computedTotals.fileCount += Number(copyItem.fileCount) || 0;
          }
        }
      }

      computedTotals.sessionCount = sessions.length;
      const incomingTotals = raw.totals && typeof raw.totals === 'object' ? raw.totals : null;
      const incomingPluginStorage = raw.pluginStorage && typeof raw.pluginStorage === 'object'
        ? normalizePluginStorageSnapshot(raw.pluginStorage)
        : (storageSnapshot.pluginStorage || null);
      const hasQuarantinedList = Array.isArray(raw.quarantinedSessionIds);
      const nextQuarantinedIds = hasQuarantinedList
        ? Array.from(new Set(raw.quarantinedSessionIds.map((id) => String(id || '').trim()).filter(Boolean)))
        : (Array.isArray(storageSnapshot.quarantinedSessionIds) ? storageSnapshot.quarantinedSessionIds.slice() : []);
      storageSnapshot = {
        totals: incomingTotals
          ? { ...computedTotals, ...incomingTotals, sessionCount: incomingTotals.sessionCount ?? sessions.length }
          : computedTotals,
        sessions,
        sessionById,
        quarantinedSessionIds: nextQuarantinedIds,
        pluginStorage: incomingPluginStorage
      };
      if (hasQuarantinedList && typeof options.onQuarantinedSessionIdsSync === 'function') {
        try { options.onQuarantinedSessionIdsSync(nextQuarantinedIds.slice(), { source: 'storage_stats' }); } catch { }
      }
      snapshotSeq += 1;
      markAllTabsDirty();
    }

    const setAttrIfChangedStorage = (el, name, val) => {
      if (!el || typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') return;
      const next = String(val);
      if (el.getAttribute(name) !== next) el.setAttribute(name, next);
    };
    let cachedTitleToCidSessionsRef = null;
    let cachedTitleToCidSessionsLen = -1;
    let cachedTitleToCidMap = null;
    const getTitleToCidMap = () => {
      const list = Array.isArray(storageSnapshot.sessions) ? storageSnapshot.sessions : [];
      if (list === cachedTitleToCidSessionsRef && list.length === cachedTitleToCidSessionsLen && cachedTitleToCidMap) {
        return cachedTitleToCidMap;
      }
      const m = new Map();
      for (let i = 0; i < list.length; i += 1) {
        const s = list[i];
        if (!s || !s.conversationId) continue;
        const t = String(s.title || '').trim();
        if (t && !m.has(t)) m.set(t, String(s.conversationId).trim());
      }
      cachedTitleToCidSessionsRef = list;
      cachedTitleToCidSessionsLen = list.length;
      cachedTitleToCidMap = m;
      return m;
    };
    let isSyncingStorageDom = false;
    function syncSidebarBadges() {
      if (!doc || typeof doc.querySelectorAll !== 'function' || disposed) return 0;
      if (!showSidebarBadges) {
        removeAllSidebarBadges();
        return 0;
      }
      const prevSyncing = isSyncingStorageDom;
      isSyncingStorageDom = true;
      try {
      const rows = Array.from(doc.querySelectorAll(SIDEBAR_ROW_SELECTOR));
      const copy = getCopy();
      const theme = resolveThemeNow();
      const titleToCidMap = getTitleToCidMap();
      let mountedCount = 0;

      for (const row of rows) {
        const rowTitle = extractRowTitle(row, '');
        let cid = extractRowConversationId(row);
        if (!cid && rowTitle && titleToCidMap.size > 0) {
          cid = titleToCidMap.get(rowTitle) || '';
        }
        if (!cid) continue;
        if (rowTitle) {
          rememberKnownTitle(cid, rowTitle);
          if (storageSnapshot.sessionById[cid] && !storageSnapshot.sessionById[cid].title) {
            storageSnapshot.sessionById[cid].title = rowTitle;
          }
        }

        const sessStats = storageSnapshot.sessionById[cid];
        let badge = typeof row.querySelector === 'function'
          ? row.querySelector(`span[${SIDEBAR_BADGE_ATTR}="true"]`)
          : null;

        if (!sessStats) {
          if (badge) {
            try { badge.remove(); } catch { }
          }
          try { row.removeAttribute?.(SIDEBAR_ROW_MOUNT_ATTR); } catch { }
          continue;
        }

        const totalBytes = Math.max(0, Number(sessStats.totalBytes) || 0);
        const compactLabel = formatCompactBytes(totalBytes);
        const isLarge = totalBytes >= LARGE_SESSION_WARN_BYTES;

        const sbrStatusEl = typeof row.querySelector === 'function'
          ? row.querySelector('.ag-sbr-row-status')
          : null;
        if (!badge) {
          badge = doc.createElement('span');
          badge.className = 'ag-sb-storage-badge';
          badge.setAttribute(SIDEBAR_BADGE_ATTR, 'true');
          markStoragePluginOwnedNode(badge);
          if (sbrStatusEl) {
            sbrStatusEl.appendChild(badge);
          } else {
            const actionsEl = typeof row.querySelector === 'function'
              ? row.querySelector('.agy-row-actions')
              : null;
            if (actionsEl && actionsEl.parentElement === row) {
              row.insertBefore(badge, actionsEl);
            } else {
              row.appendChild(badge);
            }
          }
        } else if (sbrStatusEl && badge.parentElement !== sbrStatusEl) {
          sbrStatusEl.appendChild(badge);
        }

        setAttrIfChangedStorage(row, SIDEBAR_ROW_MOUNT_ATTR, 'true');
        setAttrIfChangedStorage(badge, SIDEBAR_BADGE_THEME_ATTR, theme);
        setAttrIfChangedStorage(badge, 'data-session-id', cid);
        if (badge.textContent !== compactLabel) {
          badge.textContent = compactLabel;
        }
        if (isLarge) {
          setAttrIfChangedStorage(badge, 'data-storage-warn', 'amber');
          setAttrIfChangedStorage(badge, 'title', formatTemplate(copy.largeWarnTip, { size: formatFullBytes(totalBytes) }));
        } else {
          if (badge.hasAttribute?.('data-storage-warn')) badge.removeAttribute?.('data-storage-warn');
          setAttrIfChangedStorage(badge, 'title', formatFullBytes(totalBytes));
        }
        mountedCount += 1;
      }

      return mountedCount;
      } finally {
        isSyncingStorageDom = prevSyncing;
      }
    }

    function removeAllSidebarBadges() {
      if (!doc || typeof doc.querySelectorAll !== 'function') return;
      for (const badge of Array.from(doc.querySelectorAll(`span[${SIDEBAR_BADGE_ATTR}="true"]`))) {
        try { badge.remove(); } catch { }
      }
      for (const row of Array.from(doc.querySelectorAll(`${NATIVE_SIDEBAR_ROW_SELECTOR}[${SIDEBAR_ROW_MOUNT_ATTR}], ${RECENT_SIDEBAR_ROW_SELECTOR}[${SIDEBAR_ROW_MOUNT_ATTR}]`))) {
        try { row.removeAttribute(SIDEBAR_ROW_MOUNT_ATTR); } catch { }
      }
    }

    function isPluginOwnedHeaderCandidate(el) {
      if (!el) return true;
      if (el.isConnected === false || el.hidden === true) return true;
      if (el.style && el.style.display === 'none') return true;
      if (el.getAttribute?.('data-ag-ws-owned') === 'true') return true;
      if (typeof el.closest === 'function' && el.closest('#ag-context-meter, #ag-storage-cleanup-modal, #ag-topbar-storage-popover, #ag-cmdk-nav-root, #ag-community-lounge-page, #ag-context-insights-page, [data-ag-ws-owned="true"]')) {
        return true;
      }
      return false;
    }

    function nodeContainsSafe(parent, child) {
      if (!parent || !child) return false;
      if (parent === child) return true;
      if (typeof parent.contains === 'function') {
        try { return parent.contains(child); } catch { }
      }
      let cur = child.parentElement || child.parentNode || null;
      while (cur) {
        if (cur === parent) return true;
        cur = cur.parentElement || cur.parentNode || null;
      }
      return false;
    }

    function findHeaderInsideScope(scope) {
      if (!scope || typeof scope.querySelector !== 'function') return null;
      const direct = scope.querySelector('[class*="@container/titlebar"], [data-testid="conversation-header"], .conv-header');
      if (direct && !isPluginOwnedHeaderCandidate(direct)) return direct;
      const toolbar = scope.querySelector('[data-testid="pane-titlebar-toolbar"]');
      if (toolbar && !isPluginOwnedHeaderCandidate(toolbar)) {
        const host = toolbar.parentElement || toolbar;
        if (host && !isPluginOwnedHeaderCandidate(host)) return host;
      }
      const crumb = scope.querySelector('[data-testid="breadcrumb-segment"]');
      if (crumb && typeof crumb.closest === 'function') {
        const host = crumb.closest('header, div.flex');
        if (host && !isPluginOwnedHeaderCandidate(host)) return host;
      }
      return null;
    }

    function isNodeOrAncestorFocused(node, pane) {
      const checkEl = (el) => Boolean(
        el
        && typeof el.getAttribute === 'function'
        && el.getAttribute('data-focused') === 'true'
      );
      if (checkEl(node) || checkEl(pane)) return true;
      if (node && typeof node.closest === 'function') {
        const focusedHost = node.closest('[data-focused="true"]');
        if (focusedHost && !isPluginOwnedHeaderCandidate(focusedHost)) return true;
      }
      return false;
    }

    function resolveCandidateSessionId(header, pane, validSlots) {
      const fromHeader = readElementConversationId(header, validSlots);
      if (fromHeader) return fromHeader;
      if (header && typeof header.closest === 'function') {
        const anc = header.closest('[data-cascade-id], [data-conversation-id], [data-session-id], [data-pane-id]');
        const fromAnc = readElementConversationId(anc, validSlots);
        if (fromAnc) return fromAnc;
      }
      if (pane) {
        const fromPane = readPaneSessionId(pane, validSlots);
        if (fromPane) return fromPane;
      }
      return '';
    }

    function collectTopbarHeaderCandidates(validSlots) {
      if (!doc) return [];
      const results = [];
      const addCandidate = (header, pane = null) => {
        if (!header || isPluginOwnedHeaderCandidate(header)) return;
        for (const existing of results) {
          if (existing.header === header) {
            if (!existing.pane && pane) existing.pane = pane;
            return;
          }
          if (nodeContainsSafe(existing.header, header) || nodeContainsSafe(header, existing.header)) {
            return;
          }
        }
        const resolvedPane = pane || (typeof header.closest === 'function'
          ? header.closest('[data-pane-id], [data-testid="conversation-view"]')
          : null);
        const toolbar = header.getAttribute?.('data-testid') === 'pane-titlebar-toolbar'
          ? header
          : (typeof header.querySelector === 'function' ? header.querySelector('[data-testid="pane-titlebar-toolbar"]') : null);
        const sessionId = resolveCandidateSessionId(header, resolvedPane, validSlots);
        const focused = isNodeOrAncestorFocused(header, resolvedPane);
        const activeEl = doc.activeElement || null;
        const containsActiveElement = Boolean(
          activeEl
          && activeEl !== doc.body
          && activeEl !== doc.documentElement
          && ((resolvedPane && nodeContainsSafe(resolvedPane, activeEl)) || nodeContainsSafe(header, activeEl))
        );
        results.push({
          header,
          pane: resolvedPane,
          toolbar,
          sessionId,
          focused,
          containsActiveElement,
          domIndex: results.length
        });
      };

      if (typeof doc.querySelectorAll === 'function') {
        const rawPanes = Array.from(doc.querySelectorAll('[data-pane-id], [data-testid="conversation-view"]') || [])
          .filter((el) => el && !isPluginOwnedHeaderCandidate(el));
        const topPanes = rawPanes.filter((pane) => !rawPanes.some((other) => other !== pane && nodeContainsSafe(other, pane)));
        for (const pane of topPanes) {
          const paneHeader = findHeaderInsideScope(pane);
          if (paneHeader) addCandidate(paneHeader, pane);
        }

        const directHeaders = Array.from(doc.querySelectorAll('[class*="@container/titlebar"], [data-testid="conversation-header"], .conv-header') || []);
        for (const h of directHeaders) {
          addCandidate(h, null);
        }

        const toolbars = Array.from(doc.querySelectorAll('[data-testid="pane-titlebar-toolbar"]') || []);
        for (const tb of toolbars) {
          if (!tb || isPluginOwnedHeaderCandidate(tb)) continue;
          addCandidate(tb.parentElement || tb, null);
        }

        const crumbs = Array.from(doc.querySelectorAll('[data-testid="breadcrumb-segment"]') || []);
        for (const crumb of crumbs) {
          if (!crumb || typeof crumb.closest !== 'function') continue;
          const host = crumb.closest('header, div.flex');
          if (host) addCandidate(host, null);
        }
      } else {
        const fallback = doc.querySelector?.('[class*="@container/titlebar"], [data-testid="conversation-header"], .conv-header')
          || doc.querySelector?.('[data-testid="pane-titlebar-toolbar"]')?.parentElement
          || doc.querySelector?.('[data-testid="breadcrumb-segment"]')?.closest?.('header, div.flex')
          || null;
        if (fallback) addCandidate(fallback, null);
      }

      return results;
    }

    function findTopbarHeaderHost(targetSessionId = '', routeStateOverride = null) {
      if (!doc) return null;
      if (typeof options.getHeaderElement === 'function') {
        try {
          const custom = options.getHeaderElement();
          if (custom && custom.isConnected !== false) return custom;
        } catch { }
      }
      const routeState = routeStateOverride || extractConversationRouteState(win);
      const candidates = collectTopbarHeaderCandidates(routeState.slots);
      if (candidates.length === 0) return null;
      if (candidates.length === 1) return candidates[0].header;

      const wantedId = String(targetSessionId || routeState.focusedId || routeState.conversationId || '').trim();
      const targetSlotIndex = Number.isInteger(routeState.targetSlotIndex)
        ? routeState.targetSlotIndex
        : (wantedId && Array.isArray(routeState.slots) ? routeState.slots.indexOf(wantedId) : -1);

      if (wantedId && wantedId !== '_new') {
        const exactFocused = candidates.find((c) => c.sessionId === wantedId && c.focused);
        if (exactFocused) return exactFocused.header;

        const exactMatches = candidates.filter((c) => c.sessionId === wantedId);
        if (exactMatches.length === 1) return exactMatches[0].header;
        if (exactMatches.length > 1) {
          if (targetSlotIndex >= 0) {
            const slotExact = exactMatches.find((c) => c.domIndex === targetSlotIndex);
            if (slotExact) return slotExact.header;
          }
          return exactMatches[0].header;
        }
      }

      const focusedCandidate = candidates.find((c) => c.focused);
      if (focusedCandidate) return focusedCandidate.header;

      if (targetSlotIndex >= 0 && targetSlotIndex < candidates.length) {
        return candidates[targetSlotIndex].header;
      }

      const activeElemCandidate = candidates.find((c) => c.containsActiveElement);
      if (activeElemCandidate) return activeElemCandidate.header;

      if (wantedId && storageSnapshot.sessionById[wantedId]?.title) {
        const wantedTitle = String(storageSnapshot.sessionById[wantedId].title).trim();
        if (wantedTitle) {
          const titleMatch = candidates.find((c) => {
            const txt = String(c.header.querySelector?.('[data-testid="breadcrumb-segment"], [data-testid*="title" i], .conv-title, h1, h2')?.textContent || '').trim();
            return txt === wantedTitle;
          });
          if (titleMatch) return titleMatch.header;
        }
      }

      return candidates[0].header;
    }

    function normalizePluginStorageSnapshot(rawPluginStorage) {
      if (!rawPluginStorage || typeof rawPluginStorage !== 'object') return null;
      return {
        ...rawPluginStorage,
        drafts: rawPluginStorage.drafts && typeof rawPluginStorage.drafts === 'object'
          ? {
              ...rawPluginStorage.drafts,
              bySession: rawPluginStorage.drafts.bySession && typeof rawPluginStorage.drafts.bySession === 'object'
                ? { ...rawPluginStorage.drafts.bySession }
                : {},
              byScope: rawPluginStorage.drafts.byScope && typeof rawPluginStorage.drafts.byScope === 'object'
                ? { ...rawPluginStorage.drafts.byScope }
                : {},
              orphanScopeKeys: Array.isArray(rawPluginStorage.drafts.orphanScopeKeys)
                ? rawPluginStorage.drafts.orphanScopeKeys.slice()
                : [],
              newChatScopeKeys: Array.isArray(rawPluginStorage.drafts.newChatScopeKeys)
                ? rawPluginStorage.drafts.newChatScopeKeys.slice()
                : []
            }
          : (storageSnapshot.pluginStorage?.drafts || null),
        bookmarks: rawPluginStorage.bookmarks && typeof rawPluginStorage.bookmarks === 'object'
          ? {
              ...rawPluginStorage.bookmarks,
              bySession: rawPluginStorage.bookmarks.bySession && typeof rawPluginStorage.bookmarks.bySession === 'object'
                ? { ...rawPluginStorage.bookmarks.bySession }
                : {},
              orphanSessionIds: Array.isArray(rawPluginStorage.bookmarks.orphanSessionIds)
                ? rawPluginStorage.bookmarks.orphanSessionIds.slice()
                : []
            }
          : (storageSnapshot.pluginStorage?.bookmarks || null),
        sidebarDecorations: rawPluginStorage.sidebarDecorations && typeof rawPluginStorage.sidebarDecorations === 'object'
          ? {
              ...rawPluginStorage.sidebarDecorations,
              bySession: rawPluginStorage.sidebarDecorations.bySession && typeof rawPluginStorage.sidebarDecorations.bySession === 'object'
                ? { ...rawPluginStorage.sidebarDecorations.bySession }
                : {},
              orphanSessionIds: Array.isArray(rawPluginStorage.sidebarDecorations.orphanSessionIds)
                ? rawPluginStorage.sidebarDecorations.orphanSessionIds.slice()
                : []
            }
          : (storageSnapshot.pluginStorage?.sidebarDecorations || null),
        files: Array.isArray(rawPluginStorage.files)
          ? rawPluginStorage.files.map((f) => ({ ...f }))
          : (Array.isArray(storageSnapshot.pluginStorage?.files) ? storageSnapshot.pluginStorage.files.map((f) => ({ ...f })) : [])
      };
    }

    function applyPluginStorageToSnapshot(nextPluginStorage) {
      const normalized = normalizePluginStorageSnapshot(nextPluginStorage);
      if (!normalized) return false;
      const draftsBySession = normalized.drafts?.bySession || {};
      const draftsByLower = new Map();
      for (const [k, v] of Object.entries(draftsBySession)) {
        draftsByLower.set(k.toLowerCase(), v);
      }
      const bookmarksBySession = normalized.bookmarks?.bySession || {};
      const bookmarksByLower = new Map();
      for (const [k, v] of Object.entries(bookmarksBySession)) {
        bookmarksByLower.set(k.toLowerCase(), v);
      }
      const decorBySession = normalized.sidebarDecorations?.bySession || {};
      const decorByLower = new Map();
      for (const [k, v] of Object.entries(decorBySession)) {
        decorByLower.set(k.toLowerCase(), v);
      }
      const nextSessions = storageSnapshot.sessions.map((s) => {
        if (!s || !s.conversationId) return s;
        const cid = String(s.conversationId);
        const lower = cid.toLowerCase();
        const drEntry = draftsBySession[cid] || draftsByLower.get(lower) || null;
        const bmEntry = bookmarksBySession[cid] || bookmarksByLower.get(lower) || null;
        const decEntry = decorBySession[cid] || decorByLower.get(lower) || null;
        return {
          ...s,
          ...(normalized.drafts ? {
            draftCount: Number(drEntry?.count) || 0,
            draftBytes: Number(drEntry?.bytes) || 0,
            draftTextBytes: Number(drEntry?.textBytes) || 0,
            draftAttachmentCount: Number(drEntry?.attachmentCount) || 0,
            draftAttachmentBytes: Number(drEntry?.attachmentBytes) || 0,
            draftScopeKeys: Array.isArray(drEntry?.scopeKeys) ? drEntry.scopeKeys.slice() : [],
            draftUpdatedAt: Number(drEntry?.updatedAt) || 0
          } : {}),
          ...(normalized.bookmarks ? {
            bookmarkCount: Number(bmEntry?.count) || 0,
            bookmarkBytes: Number(bmEntry?.bytes) || 0
          } : {}),
          ...(normalized.sidebarDecorations ? {
            decorationCount: Number(decEntry?.count) || 0,
            decorationBytes: Number(decEntry?.bytes) || 0
          } : {})
        };
      });
      const nextSessionById = {};
      for (const s of nextSessions) {
        if (s && s.conversationId) nextSessionById[s.conversationId] = s;
      }
      storageSnapshot = {
        ...storageSnapshot,
        sessions: nextSessions,
        sessionById: nextSessionById,
        pluginStorage: normalized
      };
      snapshotSeq += 1;
      markAllTabsDirty();
      return true;
    }

    function buildPopoverContent(popoverEl, sessStats, copy, popoverOpts = {}) {
      while (popoverEl.firstChild) {
        popoverEl.removeChild(popoverEl.firstChild);
      }

      const head = doc.createElement('div');
      head.className = 'ag-st-pop-head';
      const titleEl = doc.createElement('span');
      titleEl.className = 'ag-st-pop-title';
      titleEl.textContent = copy.popoverTitle;
      const headRight = doc.createElement('span');
      headRight.className = 'ag-st-pop-head-right';
      const totalEl = doc.createElement('span');
      totalEl.className = 'ag-st-pop-total';
      totalEl.textContent = `${formatFullBytes(sessStats.totalBytes)} · ${formatTemplate(copy.filesCount, { count: Number(sessStats.fileCount) || 0 })}`;
      const copyQuickBtn = doc.createElement('button');
      copyQuickBtn.type = 'button';
      copyQuickBtn.id = 'ag-topbar-copy-session-storage-btn';
      copyQuickBtn.className = 'ag-st-pop-copy-btn';
      copyQuickBtn.setAttribute('title', copy.copySessionSummaryTip);
      copyQuickBtn.setAttribute('aria-label', copy.copySessionSummaryTip);
      copyQuickBtn.innerHTML = SVG_ICONS.copy;
      copyQuickBtn.addEventListener('click', async (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        const pctLocal = computeCategoryPercentages(sessStats);
        const summaryMd = [
          `**${copy.popoverTitle}** (${formatFullBytes(sessStats.totalBytes)} · ${formatTemplate(copy.filesCount, { count: Number(sessStats.fileCount) || 0 })})`,
          `- ${copy.catTranscript}: ${formatFullBytes(sessStats.transcriptBytes)} (${pctLocal.transcriptPct}%)`,
          `- ${copy.catMedia}: ${formatFullBytes(sessStats.mediaBytes)} (${pctLocal.mediaPct}%)`,
          `- ${copy.catTemp}: ${formatFullBytes(sessStats.tempSystemBytes)} (${pctLocal.tempPct}%)`,
          `- ${copy.catArtifact}: ${formatFullBytes(sessStats.artifactOtherBytes)} (${pctLocal.artifactPct}%)`
        ].join('\n');
        let copiedOk = false;
        try {
          copiedOk = await writeTextToClipboard(summaryMd);
        } catch {
          copiedOk = false;
        }
        if (disposed || !copiedOk) return;
        modalState.lastCopiedSessionMarkdown = summaryMd;
        copyQuickBtn.setAttribute('data-copied', 'true');
        copyQuickBtn.innerHTML = SVG_ICONS.check;
        copyQuickBtn.setAttribute('title', copy.copiedSessionSummaryTip);
      });
      headRight.appendChild(totalEl);
      headRight.appendChild(copyQuickBtn);
      head.appendChild(titleEl);
      head.appendChild(headRight);
      popoverEl.appendChild(head);

      const segBar = doc.createElement('div');
      segBar.className = 'ag-st-seg-bar';
      segBar.setAttribute('data-testid', 'ag-topbar-storage-seg-bar');
      renderSegmentedBarParts(doc, segBar, sessStats);
      popoverEl.appendChild(segBar);

      const list = doc.createElement('div');
      list.className = 'ag-st-cat-list';
      const pcts = computeCategoryPercentages(sessStats);
      const rowsSpec = [
        {
          cat: 'transcript',
          label: copy.catTranscript,
          bytes: Number(sessStats.transcriptBytes) || 0,
          pct: pcts.transcriptPct,
          tagHtml: `${SVG_ICONS.lock}<span>${copy.protectedTag}</span>`,
          tagTone: 'neutral'
        },
        {
          cat: 'media',
          label: copy.catMedia,
          bytes: Number(sessStats.mediaBytes) || 0,
          pct: pcts.mediaPct,
          tagHtml: '',
          tagTone: ''
        },
        {
          cat: 'temp',
          label: copy.catTemp,
          bytes: Number(sessStats.tempSystemBytes) || 0,
          pct: pcts.tempPct,
          tagHtml: (Number(sessStats.reclaimableBytes) || 0) > 0
            ? `<span>${formatTemplate(copy.reclaimableTag, { size: formatFullBytes(sessStats.reclaimableBytes) })}</span>`
            : '',
          tagTone: 'amber'
        },
        {
          cat: 'artifact',
          label: copy.catArtifact,
          bytes: Number(sessStats.artifactOtherBytes) || 0,
          pct: pcts.artifactPct,
          tagHtml: '',
          tagTone: ''
        }
      ];

      for (const spec of rowsSpec) {
        const row = doc.createElement('div');
        row.className = 'ag-st-cat-row';
        row.setAttribute('data-storage-cat', spec.cat);

        const left = doc.createElement('span');
        left.className = 'ag-st-cat-left';
        const dot = doc.createElement('span');
        dot.className = 'ag-st-dot';
        dot.setAttribute('data-cat', spec.cat);
        const nameSpan = doc.createElement('span');
        nameSpan.textContent = spec.label;
        left.appendChild(dot);
        left.appendChild(nameSpan);

        if (spec.tagHtml) {
          const miniTag = doc.createElement('span');
          miniTag.className = 'ag-st-mini-tag';
          if (spec.tagTone) miniTag.setAttribute('data-tone', spec.tagTone);
          miniTag.innerHTML = spec.tagHtml;
          left.appendChild(miniTag);
        }

        const val = doc.createElement('span');
        val.className = 'ag-st-cat-val';
        val.textContent = `${formatFullBytes(spec.bytes)} (${spec.pct}%)`;

        row.appendChild(left);
        row.appendChild(val);
        list.appendChild(row);
      }
      popoverEl.appendChild(list);

      const sessDraftCount = Math.max(0, Number(sessStats.draftCount) || 0);
      const sessDraftBytes = Math.max(0, Number(sessStats.draftBytes) || 0);
      const sessDraftFiles = Math.max(0, Number(sessStats.draftAttachmentCount) || 0);
      if (sessDraftCount > 0 || sessDraftBytes > 0) {
        const draftRow = doc.createElement('div');
        draftRow.className = 'ag-st-plugin-row';
        draftRow.setAttribute('data-testid', 'ag-topbar-storage-draft-row');
        const draftLeft = doc.createElement('span');
        draftLeft.className = 'ag-st-plugin-row-left';
        draftLeft.innerHTML = `${SVG_ICONS.draft}<span></span>`;
        const draftLeftLabel = draftLeft.querySelector('span');
        if (draftLeftLabel) draftLeftLabel.textContent = copy.popoverDraftRow;
        const draftRight = doc.createElement('span');
        draftRight.className = 'ag-st-plugin-row-right';
        const draftVal = doc.createElement('span');
        draftVal.className = 'ag-st-cat-val';
        draftVal.textContent = sessDraftFiles > 0
          ? formatTemplate(copy.popoverDraftValWithFiles, { files: sessDraftFiles, size: formatFullBytes(sessDraftBytes) })
          : formatTemplate(copy.popoverDraftVal, { size: formatFullBytes(sessDraftBytes) });
        draftRight.appendChild(draftVal);
        if (typeof options.onReclaimStorage === 'function' && popoverOpts.allowDraftQuickClear !== false && sessStats.conversationId) {
          const expectedCid = String(sessStats.conversationId).trim();
          const expectedLower = expectedCid.toLowerCase();
          const ownedScopeKeys = (Array.isArray(sessStats.draftScopeKeys) ? sessStats.draftScopeKeys : [])
            .map((k) => String(k || '').trim())
            .filter((k) => k && k.toLowerCase() === expectedLower);
          const clearDraftBtn = doc.createElement('button');
          clearDraftBtn.type = 'button';
          clearDraftBtn.id = 'ag-topbar-clear-current-draft-btn';
          clearDraftBtn.className = 'ag-st-inline-clear-btn';
          clearDraftBtn.setAttribute('data-testid', 'ag-topbar-clear-current-draft-btn');
          clearDraftBtn.setAttribute('data-ag-expected-session-id', expectedCid);
          clearDraftBtn.disabled = modalState.busy || modalState.popoverDraftBusy;
          clearDraftBtn.textContent = modalState.popoverDraftBusy ? copy.popoverClearingDraftBtn : copy.popoverClearDraftBtn;
          clearDraftBtn.setAttribute('title', clearDraftBtn.disabled ? copy.popoverClearingDraftBtn : copy.popoverClearDraftBtn);
          clearDraftBtn.addEventListener('click', (ev) => {
            ev?.preventDefault?.();
            ev?.stopPropagation?.();
            const liveCid = resolveActiveConversationIdNow();
            if (!liveCid || liveCid.toLowerCase() !== expectedLower) {
              closeTopbarPopover({ restoreFocus: false });
              syncTopbarPill();
              try { options.onToast?.(getCopy().sessionSwitchedAbortMsg, 'warn'); } catch { }
              return;
            }
            handleReclaimDrafts('sessions', {
              conversationIds: [expectedCid],
              scopeKeys: ownedScopeKeys.length ? ownedScopeKeys : [expectedCid],
              expectedSessionId: expectedCid,
              isCurrentSession: true,
              fromTopbar: true
            });
          });
          draftRight.appendChild(clearDraftBtn);
        }
        draftRow.appendChild(draftLeft);
        draftRow.appendChild(draftRight);
        popoverEl.appendChild(draftRow);
      }

      const sessBmCount = Math.max(0, Number(sessStats.bookmarkCount) || 0);
      if (sessBmCount > 0) {
        const bmRow = doc.createElement('div');
        bmRow.className = 'ag-st-plugin-row';
        bmRow.setAttribute('data-testid', 'ag-topbar-storage-bookmark-row');
        const bmLeft = doc.createElement('span');
        bmLeft.className = 'ag-st-plugin-row-left';
        bmLeft.innerHTML = `${SVG_ICONS.bookmark}<span></span>`;
        const bmLeftLabel = bmLeft.querySelector('span');
        if (bmLeftLabel) bmLeftLabel.textContent = copy.popoverBookmarkRow;
        const bmVal = doc.createElement('span');
        bmVal.className = 'ag-st-cat-val';
        bmVal.textContent = formatTemplate(copy.popoverBookmarkVal, {
          count: sessBmCount,
          size: formatFullBytes(Number(sessStats.bookmarkBytes) || 0)
        });
        bmRow.appendChild(bmLeft);
        bmRow.appendChild(bmVal);
        popoverEl.appendChild(bmRow);
      }

      const sessDecorCount = Math.max(0, Number(sessStats.decorationCount) || 0);
      if (sessDecorCount > 0) {
        const decRow = doc.createElement('div');
        decRow.className = 'ag-st-plugin-row';
        decRow.setAttribute('data-testid', 'ag-topbar-storage-decor-row');
        const decLeft = doc.createElement('span');
        decLeft.className = 'ag-st-plugin-row-left';
        decLeft.innerHTML = `${SVG_ICONS.prBadge}<span></span>`;
        const decLeftLabel = decLeft.querySelector('span');
        if (decLeftLabel) decLeftLabel.textContent = copy.popoverDecorRow;
        const decVal = doc.createElement('span');
        decVal.className = 'ag-st-cat-val';
        decVal.textContent = formatTemplate(copy.popoverDecorVal, {
          count: sessDecorCount,
          size: formatFullBytes(Number(sessStats.decorationBytes) || 0)
        });
        decRow.appendChild(decLeft);
        decRow.appendChild(decVal);
        popoverEl.appendChild(decRow);
      }

      const openBtn = doc.createElement('button');
      openBtn.type = 'button';
      openBtn.id = 'ag-topbar-open-cleanup-btn';
      openBtn.className = 'ag-st-open-center-btn';
      openBtn.innerHTML = `${SVG_ICONS.cleanup}<span></span>`;
      const btnLabel = openBtn.querySelector('span');
      if (btnLabel) btnLabel.textContent = copy.openCenterBtn;
      openBtn.addEventListener('click', (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        closeTopbarPopover({ restoreFocus: false });
        const focusCid = resolveActiveConversationIdNow();
        openCleanupCenter({
          triggerEl: topbarPill || openBtn,
          ...(focusCid ? { focusSessionId: focusCid } : {})
        });
      });
      popoverEl.appendChild(openBtn);
    }

    let popoverHoverCloseTimer = null;
    function clearPopoverHoverTimer() {
      if (popoverHoverCloseTimer) {
        clearTimeout(popoverHoverCloseTimer);
        popoverHoverCloseTimer = null;
      }
    }

    function positionTopbarPopover() {
      if (!topbarPill || !topbarPopover || typeof topbarPill.getBoundingClientRect !== 'function') return null;
      const rect = topbarPill.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return null;
      const winW = Number(win?.innerWidth || doc?.documentElement?.clientWidth || 1280) || 1280;
      const popW = Math.min(300, Math.max(220, winW - 24));
      const topPx = Math.max(34, Math.round(rect.bottom + 8));
      const idealLeft = Math.round(rect.right - popW);
      const leftPx = Math.max(12, Math.min(Math.max(12, winW - popW - 12), idealLeft));
      if (topbarPopover.style) {
        topbarPopover.style.top = `${topPx}px`;
        topbarPopover.style.left = `${leftPx}px`;
        topbarPopover.style.right = 'auto';
      }
      return { top: topPx, left: leftPx, width: popW };
    }

    function restoreFocusSafely(el, fallbackEl = null) {
      const candidates = [el, fallbackEl];
      for (const node of candidates) {
        if (!node || typeof node.focus !== 'function' || node.isConnected === false) continue;
        if (topbarPopover && topbarPopover.contains?.(node) && topbarPopover.getAttribute?.('data-open') !== 'true') {
          continue;
        }
        try {
          node.focus();
          return true;
        } catch { }
      }
      return false;
    }

    function collectModalFocusableElements(container) {
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      const candidates = Array.from(container.querySelectorAll('button, a, input, select, textarea, [tabindex]') || []);
      const result = [];
      for (const el of candidates) {
        if (!el || el.disabled === true) continue;
        if (el.getAttribute?.('aria-disabled') === 'true') continue;
        const tabIdx = el.getAttribute?.('tabindex');
        if (tabIdx === '-1') continue;
        if (String(el.tagName || '').toUpperCase() === 'A' && !el.getAttribute?.('href') && tabIdx === null) continue;
        let hiddenInTree = false;
        let cur = el;
        while (cur) {
          if (cur.hidden === true || cur.style?.display === 'none' || cur.style?.visibility === 'hidden') {
            hiddenInTree = true;
            break;
          }
          if (cur === container) break;
          cur = cur.parentElement;
        }
        if (hiddenInTree) continue;
        result.push(el);
      }
      return result;
    }

    function openTopbarPopover() {
      if (!topbarPopover || disposed) return null;
      clearPopoverHoverTimer();
      if (topbarPopover.getAttribute('data-open') !== 'true') {
        popoverReturnFocusEl = (doc?.activeElement && doc.activeElement !== doc.body) ? doc.activeElement : topbarPill;
      }
      try { __agSetHeadStyleGate('storage', true, doc); } catch { }
      topbarPopover.hidden = false;
      const coords = positionTopbarPopover();
      topbarPopover.setAttribute('data-open', 'true');
      topbarPill?.setAttribute?.('aria-expanded', 'true');
      attachLiteModeAttrObserver();
      syncLiteModeAttrs();
      return coords;
    }

    function closeTopbarPopover(closeOpts = {}) {
      clearPopoverHoverTimer();
      const wasOpen = topbarPopover?.getAttribute?.('data-open') === 'true';
      topbarPopover?.removeAttribute?.('data-open');
      if (topbarPopover) topbarPopover.hidden = true;
      topbarPill?.setAttribute?.('aria-expanded', 'false');
      if (!(modalRoot && modalRoot.isConnected !== false)) {
        try { __agSetHeadStyleGate('storage', false, doc); } catch { }
      }
      if (!isAnyOverlaySurfaceOpen()) {
        detachLiteModeAttrObserver();
      }
      const targetFocus = popoverReturnFocusEl;
      popoverReturnFocusEl = null;
      if (wasOpen && closeOpts?.restoreFocus === true) {
        restoreFocusSafely(targetFocus, topbarPill);
      }
    }

    function isStandaloneFullpageOpenNow() {
      if (!doc || typeof doc.getElementById !== 'function') return false;
      for (const pageId of ['ag-community-lounge-page', 'ag-context-insights-page', 'ag-profile-home-page']) {
        const el = doc.getElementById(pageId);
        if (!el || el.hidden === true) continue;
        if (el.style && el.style.display === 'none') continue;
        if (typeof el.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          if (r && r.width > 80 && r.height > 80) return true;
        } else if (el.style && el.style.display && el.style.display !== 'none') {
          return true;
        }
      }
      return false;
    }

    function syncTopbarPill() {
      if (!doc || disposed) return null;
      if (!showTopbarPill) {
        removeTopbarPill();
        return null;
      }
      const prevSyncing = isSyncingStorageDom;
      isSyncingStorageDom = true;
      try {
      if (isStandaloneFullpageOpenNow()) {
        removeTopbarPill();
        return null;
      }
      const routeState = extractConversationRouteState(win);
      const cid = resolveActiveConversationIdNow();
      const header = findTopbarHeaderHost(cid, routeState);
      let sessStats = cid ? findSessionStatsById(cid) : null;
      let matchedByTitleFallback = false;
      if (!cid && !sessStats && !routeState.explicitBlank && header && Array.isArray(storageSnapshot.sessions) && storageSnapshot.sessions.length > 0) {
        const hdrTitle = String(header.querySelector?.('[data-testid="breadcrumb-segment"], [data-testid*="title" i], .conv-title, h1, h2')?.textContent || '').trim();
        if (hdrTitle) {
          sessStats = storageSnapshot.sessions.find((s) => s && String(s.title || '').trim() === hdrTitle) || null;
          if (sessStats) matchedByTitleFallback = true;
        }
      }

      if (!header || !sessStats) {
        if (lastRenderedTopbarSessionId) {
          lastRenderedTopbarSessionId = '';
          resetClearDraftsArm();
          resetClearBookmarksArm();
        }
        removeTopbarPill();
        return null;
      }

      const copy = getCopy();
      const theme = resolveThemeNow();
      const totalBytes = Math.max(0, Number(sessStats.totalBytes) || 0);
      const sizeText = formatFullBytes(totalBytes);
      const isLarge = totalBytes >= LARGE_SESSION_WARN_BYTES;
      const effectiveCid = cid || sessStats.conversationId || '';
      const sessionChanged = Boolean(
        lastRenderedTopbarSessionId
        && effectiveCid.toLowerCase() !== lastRenderedTopbarSessionId.toLowerCase()
      );
      if (sessionChanged) {
        if (topbarPopover && topbarPopover.getAttribute?.('data-open') === 'true') {
          closeTopbarPopover({ restoreFocus: false });
        }
        resetClearDraftsArm();
        resetClearBookmarksArm();
        resetClearDecorArm();
      }
      lastRenderedTopbarSessionId = effectiveCid;
      const allowDraftQuickClear = Boolean(
        !matchedByTitleFallback
        && cid
        && sessStats.conversationId
        && cid.toLowerCase() === String(sessStats.conversationId).toLowerCase()
      );
      const paneToolbar = header.getAttribute?.('data-testid') === 'pane-titlebar-toolbar'
        ? header
        : (typeof header.querySelector === 'function' ? header.querySelector('[data-testid="pane-titlebar-toolbar"]') : null);
      const alreadyInTargetHost = Boolean(
        topbarWrap
        && topbarWrap.isConnected !== false
        && (paneToolbar ? topbarWrap.parentElement === paneToolbar : (topbarWrap.parentElement === header || nodeContainsSafe(header, topbarWrap)))
      );
      const pillSig = `${effectiveCid}|${theme}|${currentLang}|${totalBytes}|${Number(sessStats.fileCount) || 0}|${Number(sessStats.transcriptBytes) || 0}|${Number(sessStats.mediaBytes) || 0}|${Number(sessStats.tempSystemBytes) || 0}|${Number(sessStats.artifactOtherBytes) || 0}|${Number(sessStats.reclaimableBytes) || 0}|${Number(sessStats.draftCount) || 0}|${Number(sessStats.draftBytes) || 0}|${Number(sessStats.draftAttachmentCount) || 0}|${Number(sessStats.bookmarkCount) || 0}|${Number(sessStats.bookmarkBytes) || 0}|${Number(sessStats.decorationCount) || 0}|${Number(sessStats.decorationBytes) || 0}|${allowDraftQuickClear ? 1 : 0}|${modalState.popoverDraftBusy ? 1 : 0}|${modalState.busy ? 1 : 0}`;
      if (alreadyInTargetHost && topbarPopover && topbarPopover.isConnected !== false && topbarWrap._lastPillSig === pillSig) {
        if (topbarPopover.getAttribute('data-open') === 'true') positionTopbarPopover();
        return topbarWrap;
      }

      if (!topbarWrap || topbarWrap.isConnected === false || !topbarPopover || topbarPopover.isConnected === false) {
        if (topbarWrap) { try { topbarWrap.remove(); } catch { } }
        if (topbarPopover) { try { topbarPopover.remove(); } catch { } }

        topbarWrap = doc.createElement('div');
        topbarWrap.id = TOPBAR_WRAP_ID;
        markStoragePluginOwnedNode(topbarWrap);

        topbarPill = doc.createElement('button');
        topbarPill.type = 'button';
        topbarPill.id = TOPBAR_PILL_ID;
        markStoragePluginOwnedNode(topbarPill);
        topbarPill.setAttribute('aria-haspopup', 'true');
        topbarPill.setAttribute('aria-controls', TOPBAR_POPOVER_ID);
        topbarPill.setAttribute('aria-expanded', 'false');
        topbarPill.innerHTML = `${SVG_ICONS.drive}<span class="ag-topbar-storage-text"></span>`;

        topbarPopover = doc.createElement('div');
        topbarPopover.id = TOPBAR_POPOVER_ID;
        topbarPopover.hidden = true;
        topbarPopover.setAttribute('role', 'region');
        markStoragePluginOwnedNode(topbarPopover);

        topbarPill.addEventListener('click', (ev) => {
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          const isOpen = topbarPopover.getAttribute('data-open') === 'true';
          if (isOpen) closeTopbarPopover();
          else openTopbarPopover();
        });

        const scheduleHoverClose = () => {
          clearPopoverHoverTimer();
          popoverHoverCloseTimer = setTimeout(() => {
            closeTopbarPopover({ restoreFocus: false });
          }, 160);
        };

        topbarWrap.addEventListener('mouseenter', () => openTopbarPopover());
        topbarWrap.addEventListener('mouseleave', scheduleHoverClose);
        topbarPopover.addEventListener('mouseenter', () => clearPopoverHoverTimer());
        topbarPopover.addEventListener('mouseleave', scheduleHoverClose);

        topbarWrap.appendChild(topbarPill);
        (doc.body || header).appendChild(topbarPopover);
      }

      const needsMountMigration = paneToolbar
        ? topbarWrap.parentElement !== paneToolbar
        : (topbarWrap.parentElement !== header && !nodeContainsSafe(header, topbarWrap));
      if (needsMountMigration) {
        if (topbarPopover && topbarPopover.getAttribute?.('data-open') === 'true') {
          closeTopbarPopover({ restoreFocus: false });
        }
        const titleEl = header.querySelector?.('[data-testid="breadcrumb-segment"], [data-testid="conversation-title"], .conv-title, h1, h2');
        const moreBtn = header.querySelector?.('[data-testid="titlebar-more-actions"]');
        const winControls = header.querySelector?.('[data-testid="custom-window-controls"]');
        if (paneToolbar && typeof paneToolbar.insertBefore === 'function') {
          paneToolbar.insertBefore(topbarWrap, paneToolbar.firstChild || null);
        } else if (titleEl && titleEl.parentElement && typeof titleEl.parentElement.insertBefore === 'function') {
          titleEl.parentElement.insertBefore(topbarWrap, titleEl.nextElementSibling || null);
        } else if (moreBtn && moreBtn.parentElement && typeof moreBtn.parentElement.insertBefore === 'function') {
          moreBtn.parentElement.insertBefore(topbarWrap, moreBtn);
        } else if (winControls && winControls.parentElement && typeof winControls.parentElement.insertBefore === 'function') {
          winControls.parentElement.insertBefore(topbarWrap, winControls);
        } else {
          header.appendChild(topbarWrap);
        }
      }

      topbarWrap.setAttribute('data-theme', theme);
      topbarPopover.setAttribute('data-theme', theme);
      syncLiteModeAttrs();
      topbarWrap.setAttribute('data-session-id', effectiveCid);
      topbarPill.setAttribute('aria-label', formatTemplate(copy.pillAria, { size: sizeText }));
      topbarPill.setAttribute('aria-expanded', topbarPopover.getAttribute('data-open') === 'true' ? 'true' : 'false');
      if (isLarge) {
        topbarPill.setAttribute('data-storage-warn', 'amber');
      } else {
        topbarPill.removeAttribute('data-storage-warn');
      }
      const textSpan = topbarPill.querySelector('.ag-topbar-storage-text');
      if (textSpan && textSpan.textContent !== sizeText) textSpan.textContent = sizeText;

      buildPopoverContent(topbarPopover, sessStats, copy, { allowDraftQuickClear });
      if (topbarPopover.getAttribute('data-open') === 'true') positionTopbarPopover();
      topbarWrap._lastPillSig = pillSig;
      if (sessionChanged && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
      return topbarWrap;
      } finally {
        isSyncingStorageDom = prevSyncing;
      }
    }

    function removeTopbarPill() {
      clearPopoverHoverTimer();
      if (topbarWrap) {
        try { topbarWrap.remove(); } catch { }
      }
      if (topbarPopover) {
        try { topbarPopover.remove(); } catch { }
      }
      topbarWrap = null;
      topbarPill = null;
      topbarPopover = null;
      try { doc?.getElementById?.(TOPBAR_WRAP_ID)?.remove?.(); } catch { }
      try { doc?.getElementById?.(TOPBAR_POPOVER_ID)?.remove?.(); } catch { }
    }

    function computeSelectedReclaimSummary() {
      let selectedCount = 0;
      let estimatedBytes = 0;
      for (const cid of modalState.selectedIds) {
        const item = findSessionStatsById(cid);
        if (!item) continue;
        const rBytes = Math.max(0, Number(item.reclaimableBytes) || 0);
        if (rBytes > 0) {
          selectedCount += 1;
          estimatedBytes += rBytes;
        }
      }
      return { selectedCount, estimatedBytes };
    }

    function buildCleanupModalShell() {
      if (!modalRoot || !doc) return null;
      while (modalRoot.firstChild) {
        modalRoot.removeChild(modalRoot.firstChild);
      }

      const drawer = doc.createElement('div');
      drawer.className = 'ag-scc-drawer';
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
      drawer.setAttribute('tabindex', '-1');
      drawer.addEventListener('click', (ev) => ev?.stopPropagation?.());

      const header = doc.createElement('div');
      header.className = 'ag-scc-header';
      const titleBox = doc.createElement('div');
      titleBox.className = 'ag-scc-title-wrap';
      const titleRow = doc.createElement('div');
      titleRow.className = 'ag-scc-title-row';
      titleRow.innerHTML = `${SVG_ICONS.drive}<span></span>`;
      const titleSpan = titleRow.querySelector('span');
      const subRow = doc.createElement('div');
      subRow.className = 'ag-scc-subtitle';
      titleBox.appendChild(titleRow);
      titleBox.appendChild(subRow);

      const headerActions = doc.createElement('div');
      headerActions.className = 'ag-scc-header-actions';

      const refreshBtn = doc.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.id = 'ag-scc-refresh-btn';
      refreshBtn.className = 'ag-scc-refresh-btn';
      refreshBtn.setAttribute('data-testid', 'ag-scc-refresh-btn');
      refreshBtn.setAttribute('data-action', 'refresh-storage');
      refreshBtn.setAttribute('data-ag-scc-action', 'refresh');
      refreshBtn.setAttribute('data-refresh-state', 'idle');
      const refreshIconWrap = doc.createElement('span');
      refreshIconWrap.className = 'ag-scc-refresh-icon-wrap';
      refreshIconWrap.setAttribute('aria-hidden', 'true');
      const refreshIcoSlot = doc.createElement('span');
      refreshIcoSlot.className = 'ag-scc-ico-refresh-slot';
      refreshIcoSlot.innerHTML = SVG_ICONS.refresh;
      const doneIcoSlot = doc.createElement('span');
      doneIcoSlot.className = 'ag-scc-ico-done-slot';
      doneIcoSlot.innerHTML = SVG_ICONS.check;
      refreshIconWrap.appendChild(refreshIcoSlot);
      refreshIconWrap.appendChild(doneIcoSlot);
      const refreshBtnLabel = doc.createElement('span');
      refreshBtnLabel.className = 'ag-scc-refresh-label';
      refreshBtn.appendChild(refreshIconWrap);
      refreshBtn.appendChild(refreshBtnLabel);
      refreshBtn.addEventListener('click', (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        if (!modalState.busy) {
          void triggerManualRescanCycle();
        }
      });

      const maximizeBtn = doc.createElement('button');
      maximizeBtn.type = 'button';
      maximizeBtn.id = 'ag-scc-maximize-btn';
      maximizeBtn.className = 'ag-scc-close-btn';
      maximizeBtn.innerHTML = SVG_ICONS.maximize;
      maximizeBtn.addEventListener('click', (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        modalState.maximized = !modalState.maximized;
        if (modalRefs?.drawer) {
          modalRefs.drawer.setAttribute('data-maximized', modalState.maximized ? 'true' : 'false');
        }
      });

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.id = 'ag-scc-close-btn';
      closeBtn.className = 'ag-scc-close-btn';
      closeBtn.innerHTML = SVG_ICONS.close;
      closeBtn.addEventListener('click', () => {
        if (!modalState.busy) closeCleanupCenter();
      });
      headerActions.appendChild(refreshBtn);
      headerActions.appendChild(maximizeBtn);
      headerActions.appendChild(closeBtn);
      header.appendChild(titleBox);
      header.appendChild(headerActions);
      drawer.appendChild(header);

      const tabsBar = doc.createElement('div');
      tabsBar.id = 'ag-scc-scope-tabs';
      tabsBar.className = 'ag-scc-tabs-bar';
      const tabsList = doc.createElement('div');
      tabsList.className = 'ag-scc-tabs-list';
      tabsList.setAttribute('role', 'tablist');

      const tabButtons = new Map();
      const makeTabBtn = (tabKey, id) => {
        const tb = doc.createElement('button');
        tb.type = 'button';
        tb.id = id;
        tb.className = 'ag-scc-tab-btn';
        tb.setAttribute('role', 'tab');
        tb.setAttribute('data-ag-scc-tab', tabKey);
        const lb = doc.createElement('span');
        lb.className = 'ag-scc-tab-label';
        const cnt = doc.createElement('span');
        cnt.className = 'ag-scc-tab-count';
        tb.appendChild(lb);
        tb.appendChild(cnt);
        tb.addEventListener('click', () => {
          modalState.activeTab = tabKey;
          if (tabKey === 'cache') {
            void refreshVaultTransactions();
          }
          renderCleanupModalContents();
        });
        tabButtons.set(tabKey, { btn: tb, label: lb, count: cnt });
        tabsList.appendChild(tb);
        return tb;
      };
      makeTabBtn('focus', 'ag-scc-tab-focus');
      makeTabBtn('all', 'ag-scc-tab-all');
      const cacheTabBtn = makeTabBtn('cache', 'ag-scc-tab-cache');
      const cacheTabDot = doc.createElement('span');
      cacheTabDot.id = 'ag-scc-tab-cache-dot';
      cacheTabDot.className = 'ag-scc-tab-dot';
      cacheTabDot.hidden = true;
      cacheTabBtn.appendChild(cacheTabDot);
      tabsBar.appendChild(tabsList);

      const toggleOverviewBtn = doc.createElement('button');
      toggleOverviewBtn.type = 'button';
      toggleOverviewBtn.id = 'ag-scc-toggle-overview-btn';
      toggleOverviewBtn.className = 'ag-scc-chip-btn';
      toggleOverviewBtn.innerHTML = `${SVG_ICONS.chevronDown}<span></span>`;
      toggleOverviewBtn.addEventListener('click', () => {
        modalState.overviewCollapsed = !modalState.overviewCollapsed;
        saveModalLayout({ overviewCollapsed: modalState.overviewCollapsed });
        renderCleanupModalContents();
      });
      tabsBar.appendChild(toggleOverviewBtn);
      drawer.appendChild(tabsBar);

      const focusPanel = doc.createElement('div');
      focusPanel.id = 'ag-scc-panel-focus';
      focusPanel.className = 'ag-scc-tab-panel';
      focusPanel.setAttribute('role', 'tabpanel');
      const focusScroll = doc.createElement('div');
      focusScroll.id = 'ag-scc-focus-content';
      focusScroll.className = 'ag-scc-focus-scroll';
      focusScroll.setAttribute('data-native-scrollbar', 'true');
      focusPanel.appendChild(focusScroll);
      drawer.appendChild(focusPanel);

      const allPanel = doc.createElement('div');
      allPanel.id = 'ag-scc-panel-all';
      allPanel.className = 'ag-scc-tab-panel';
      allPanel.setAttribute('role', 'tabpanel');

      const allBodyScroll = doc.createElement('div');
      allBodyScroll.id = 'ag-scc-all-body-scroll';
      allBodyScroll.className = 'ag-scc-all-body-scroll';
      allBodyScroll.setAttribute('data-native-scrollbar', 'true');
      allPanel.appendChild(allBodyScroll);

      const overview = doc.createElement('div');
      overview.id = 'ag-scc-overview-wrap';
      overview.className = 'ag-scc-overview';
      const kpiGrid = doc.createElement('div');
      kpiGrid.className = 'ag-scc-kpi-grid';

      const makeKpi = (id, tone = '') => {
        const card = doc.createElement('div');
        card.className = 'ag-scc-kpi-card';
        const lb = doc.createElement('div');
        lb.className = 'ag-scc-kpi-label';
        const vl = doc.createElement('div');
        vl.id = id;
        vl.className = 'ag-scc-kpi-val';
        if (tone) vl.setAttribute('data-tone', tone);
        const sb = doc.createElement('div');
        sb.className = 'ag-scc-kpi-sub';
        card.appendChild(lb);
        card.appendChild(vl);
        card.appendChild(sb);
        return { card, lb, vl, sb };
      };

      const totalKpi = makeKpi('ag-scc-total-bytes');
      const reclaimKpi = makeKpi('ag-scc-reclaimable-bytes', 'amber');
      const protectedKpi = makeKpi('ag-scc-protected-bytes');
      kpiGrid.appendChild(totalKpi.card);
      kpiGrid.appendChild(reclaimKpi.card);
      kpiGrid.appendChild(protectedKpi.card);
      overview.appendChild(kpiGrid);

      const globalSegBar = doc.createElement('div');
      globalSegBar.id = 'ag-scc-global-seg-bar';
      globalSegBar.className = 'ag-st-seg-bar';
      overview.appendChild(globalSegBar);

      const legend = doc.createElement('div');
      legend.className = 'ag-scc-legend';
      overview.appendChild(legend);
      allBodyScroll.appendChild(overview);

      const healthBar = doc.createElement('div');
      healthBar.id = 'ag-scc-health-advisor-bar';
      healthBar.className = 'ag-scc-health-bar';

      const healthLeft = doc.createElement('div');
      healthLeft.className = 'ag-scc-health-left';

      const healthTitle = doc.createElement('span');
      healthTitle.className = 'ag-scc-health-title';
      healthTitle.innerHTML = `${SVG_ICONS.pulse}<span></span>`;
      const healthTitleSpan = healthTitle.querySelector('span');

      const gradeBadge = doc.createElement('span');
      gradeBadge.id = 'ag-scc-health-grade-badge';
      gradeBadge.className = 'ag-scc-health-badge';

      const healthMeta = doc.createElement('span');
      healthMeta.id = 'ag-scc-health-summary-text';
      healthMeta.className = 'ag-scc-health-meta';

      healthLeft.appendChild(healthTitle);
      healthLeft.appendChild(gradeBadge);
      healthLeft.appendChild(healthMeta);
      healthBar.appendChild(healthLeft);

      const healthActions = doc.createElement('div');
      healthActions.className = 'ag-scc-health-actions';

      const hugeChipBtn = doc.createElement('button');
      hugeChipBtn.type = 'button';
      hugeChipBtn.id = 'ag-scc-filter-huge-chip';
      hugeChipBtn.className = 'ag-scc-chip-btn';
      hugeChipBtn.setAttribute('data-tone', 'amber');
      hugeChipBtn.innerHTML = `${SVG_ICONS.filter}<span></span>`;
      hugeChipBtn.addEventListener('click', () => {
        modalState.onlyHugeSessions = !modalState.onlyHugeSessions;
        if (modalState.onlyHugeSessions && modalState.sortBy !== 'total') {
          modalState.sortBy = 'total';
          modalState.sortDir = 'desc';
        }
        renderCleanupModalContents();
      });
      healthActions.appendChild(hugeChipBtn);

      const copyHealthBtn = doc.createElement('button');
      copyHealthBtn.type = 'button';
      copyHealthBtn.id = 'ag-scc-copy-health-btn';
      copyHealthBtn.className = 'ag-scc-chip-btn';
      copyHealthBtn.innerHTML = `${SVG_ICONS.copy}<span></span>`;
      copyHealthBtn.addEventListener('click', async () => {
        const copyNow = getCopy();
        const freshReport = buildFrontendHealthReport(storageSnapshot, { copy: copyNow });
        const mdText = freshReport.markdownSummary;
        const feedbackMsg = formatTemplate(copyNow.copiedHealthFeedback, {
          count: storageSnapshot.sessions.length,
          size: formatFullBytes(freshReport.totalBytes)
        });

        const applyCopiedState = () => {
          modalState.lastCopiedHealthMarkdown = mdText;
          modalState.copiedRecently = true;
          modalState.feedbackText = feedbackMsg;
          if (copiedResetTimer) clearTimeout(copiedResetTimer);
          copiedResetTimer = setTimeout(() => {
            copiedResetTimer = null;
            modalState.copiedRecently = false;
            if (!disposed && modalRoot && modalRoot.isConnected !== false) {
              renderCleanupModalContents();
            }
          }, 1800);
          copiedResetTimer?.unref?.();
          if (!disposed && modalRoot && modalRoot.isConnected !== false) {
            renderCleanupModalContents();
          }
        };

        const revertCopiedState = () => {
          if (copiedResetTimer) {
            clearTimeout(copiedResetTimer);
            copiedResetTimer = null;
          }
          modalState.copiedRecently = false;
          if (modalState.feedbackText === feedbackMsg) {
            modalState.feedbackText = '';
          }
          if (!disposed && modalRoot && modalRoot.isConnected !== false) {
            renderCleanupModalContents();
          }
        };

        if (typeof options.onCopyHealthReport === 'function' && typeof options.writeClipboard !== 'function') {
          let syncCallbackOk = false;
          let callbackResult = null;
          try {
            callbackResult = options.onCopyHealthReport(mdText, freshReport);
            syncCallbackOk = callbackResult !== false;
          } catch {
            syncCallbackOk = false;
          }
          const clipPromise = writeTextToClipboard(mdText).catch(() => false);
          if (syncCallbackOk && !(callbackResult && typeof callbackResult.then === 'function')) {
            applyCopiedState();
            const clipOk = await clipPromise;
            if (!disposed && !clipOk) {
              revertCopiedState();
            }
            return;
          }
          let asyncCallbackOk = syncCallbackOk;
          if (callbackResult && typeof callbackResult.then === 'function') {
            try {
              asyncCallbackOk = (await callbackResult) !== false;
            } catch {
              asyncCallbackOk = false;
            }
          }
          const clipOk = await clipPromise;
          if (disposed || !asyncCallbackOk || !clipOk) return;
          applyCopiedState();
          return;
        }

        let copiedOk = false;
        try {
          copiedOk = await writeTextToClipboard(mdText);
        } catch {
          copiedOk = false;
        }
        if (disposed || !copiedOk) return;
        try {
          if (typeof options.onCopyHealthReport === 'function') {
            options.onCopyHealthReport(mdText, freshReport);
          }
        } catch { }
        applyCopiedState();
      });
      healthActions.appendChild(copyHealthBtn);

      healthBar.appendChild(healthActions);
      allBodyScroll.appendChild(healthBar);

      const currentAnchorBar = doc.createElement('div');
      currentAnchorBar.id = 'ag-scc-current-anchor-bar';
      currentAnchorBar.className = 'ag-scc-anchor-bar';
      currentAnchorBar.hidden = true;
      const anchorLeft = doc.createElement('div');
      anchorLeft.className = 'ag-scc-anchor-left';
      const anchorBadge = doc.createElement('span');
      anchorBadge.className = 'ag-scc-badge';
      anchorBadge.setAttribute('data-tone', 'accent');
      const anchorTitle = doc.createElement('span');
      anchorTitle.className = 'ag-scc-anchor-title';
      const anchorSize = doc.createElement('span');
      anchorSize.className = 'ag-scc-row-size';
      anchorLeft.appendChild(anchorBadge);
      anchorLeft.appendChild(anchorTitle);
      anchorLeft.appendChild(anchorSize);
      const anchorActions = doc.createElement('div');
      anchorActions.className = 'ag-scc-plugin-actions';
      const anchorLocateBtn = doc.createElement('button');
      anchorLocateBtn.type = 'button';
      anchorLocateBtn.id = 'ag-scc-anchor-locate-btn';
      anchorLocateBtn.className = 'ag-scc-chip-btn';
      anchorLocateBtn.addEventListener('click', () => {
        const curCid = resolveActiveConversationIdNow();
        if (!curCid) return;
        modalState.ageFilter = 'all';
        modalState.onlyHugeSessions = false;
        modalState.categoryFilter = '';
        modalState.searchQuery = '';
        modalState.inspectedSessionId = curCid;
        renderCleanupModalContents();
        try {
          const rowEl = modalRefs?.listContainer?.querySelector?.(`[data-session-row-id="${curCid}"]`);
          rowEl?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
        } catch { }
      });
      const anchorFocusBtn = doc.createElement('button');
      anchorFocusBtn.type = 'button';
      anchorFocusBtn.id = 'ag-scc-anchor-focus-btn';
      anchorFocusBtn.className = 'ag-scc-chip-btn';
      anchorFocusBtn.setAttribute('data-tone', 'accent');
      anchorFocusBtn.addEventListener('click', () => {
        const curCid = resolveActiveConversationIdNow();
        if (curCid) modalState.focusedSessionId = curCid;
        modalState.activeTab = 'focus';
        renderCleanupModalContents();
      });
      anchorActions.appendChild(anchorLocateBtn);
      anchorActions.appendChild(anchorFocusBtn);
      currentAnchorBar.appendChild(anchorLeft);
      currentAnchorBar.appendChild(anchorActions);
      allBodyScroll.appendChild(currentAnchorBar);

      const cachePanel = doc.createElement('div');
      cachePanel.id = 'ag-scc-panel-cache';
      cachePanel.className = 'ag-scc-tab-panel';
      cachePanel.setAttribute('role', 'tabpanel');
      const cacheScroll = doc.createElement('div');
      cacheScroll.className = 'ag-scc-cache-scroll';
      cacheScroll.setAttribute('data-native-scrollbar', 'true');

      const draftsBar = doc.createElement('div');
      draftsBar.id = 'ag-scc-plugin-drafts-bar';
      draftsBar.className = 'ag-scc-plugin-bar ag-scc-plugin-drafts-bar';

      const draftsLeft = doc.createElement('div');
      draftsLeft.className = 'ag-scc-plugin-left';
      const draftsTitle = doc.createElement('span');
      draftsTitle.className = 'ag-scc-plugin-title';
      draftsTitle.innerHTML = `${SVG_ICONS.draft}<span></span>`;
      const draftsTitleSpan = draftsTitle.querySelector('span');
      const draftsMeta = doc.createElement('span');
      draftsMeta.id = 'ag-scc-plugin-drafts-summary';
      draftsMeta.className = 'ag-scc-plugin-meta';
      draftsLeft.appendChild(draftsTitle);
      draftsLeft.appendChild(draftsMeta);
      draftsBar.appendChild(draftsLeft);

      const draftsActions = doc.createElement('div');
      draftsActions.className = 'ag-scc-plugin-actions';

      const clearCurrentDraftBtn = doc.createElement('button');
      clearCurrentDraftBtn.type = 'button';
      clearCurrentDraftBtn.id = 'ag-scc-clear-current-draft-btn';
      clearCurrentDraftBtn.className = 'ag-scc-chip-btn';
      clearCurrentDraftBtn.addEventListener('click', () => {
        resetClearDraftsArm();
        resetClearBookmarksArm();
        resetClearDecorArm();
        const target = resolveActiveDraftTarget();
        if (!target) {
          if (modalState.renderedCurrentDraftSig) {
            modalState.feedbackText = getCopy().sessionSwitchedAbortMsg;
            renderCleanupModalContents();
          }
          return;
        }
        if (modalState.renderedCurrentDraftSig && target.targetKeySig !== modalState.renderedCurrentDraftSig) {
          modalState.feedbackText = getCopy().sessionSwitchedAbortMsg;
          renderCleanupModalContents();
          return;
        }
        handleReclaimDrafts(target.kind === 'scope' ? 'scopes' : 'sessions', {
          conversationIds: target.kind === 'session' && target.conversationId ? [target.conversationId] : [],
          scopeKeys: target.scopeKeys,
          expectedSessionId: target.kind === 'session' ? target.conversationId : '',
          expectedScopeKeys: target.scopeKeys,
          isCurrentSession: true
        });
      });
      draftsActions.appendChild(clearCurrentDraftBtn);

      const pruneOrphanDraftsBtn = doc.createElement('button');
      pruneOrphanDraftsBtn.type = 'button';
      pruneOrphanDraftsBtn.id = 'ag-scc-prune-orphan-drafts-btn';
      pruneOrphanDraftsBtn.className = 'ag-scc-chip-btn';
      pruneOrphanDraftsBtn.addEventListener('click', () => {
        resetClearDraftsArm();
        resetClearBookmarksArm();
        resetClearDecorArm();
        handleReclaimDrafts('orphans');
      });
      draftsActions.appendChild(pruneOrphanDraftsBtn);

      const clearAllDraftsBtn = doc.createElement('button');
      clearAllDraftsBtn.type = 'button';
      clearAllDraftsBtn.id = 'ag-scc-clear-all-drafts-btn';
      clearAllDraftsBtn.className = 'ag-scc-chip-btn';
      clearAllDraftsBtn.setAttribute('data-tone', 'danger');
      clearAllDraftsBtn.addEventListener('click', () => {
        if (modalState.busy) return;
        resetClearBookmarksArm();
        resetClearDecorArm();
        if (isSafeConfirmModalEnabled()) {
          resetClearDraftsArm();
          handleReclaimDrafts('all');
          return;
        }
        if (!modalState.clearDraftsArmed) {
          modalState.clearDraftsArmed = true;
          if (clearDraftsArmTimer) clearTimeout(clearDraftsArmTimer);
          clearDraftsArmTimer = setTimeout(() => {
            clearDraftsArmTimer = null;
            modalState.clearDraftsArmed = false;
            if (!disposed && modalRoot && modalRoot.isConnected !== false) {
              renderCleanupModalContents();
            }
          }, 5000);
          clearDraftsArmTimer?.unref?.();
          renderCleanupModalContents();
          return;
        }
        resetClearDraftsArm();
        handleReclaimDrafts('all');
      });
      draftsActions.appendChild(clearAllDraftsBtn);

      draftsBar.appendChild(draftsActions);
      cacheScroll.appendChild(draftsBar);

      const pluginBar = doc.createElement('div');
      pluginBar.id = 'ag-scc-plugin-storage-bar';
      pluginBar.className = 'ag-scc-plugin-bar';

      const pluginLeft = doc.createElement('div');
      pluginLeft.className = 'ag-scc-plugin-left';
      const pluginTitle = doc.createElement('span');
      pluginTitle.className = 'ag-scc-plugin-title';
      pluginTitle.innerHTML = `${SVG_ICONS.bookmark}<span></span>`;
      const pluginTitleSpan = pluginTitle.querySelector('span');
      const pluginMeta = doc.createElement('span');
      pluginMeta.id = 'ag-scc-plugin-storage-summary';
      pluginMeta.className = 'ag-scc-plugin-meta';
      pluginLeft.appendChild(pluginTitle);
      pluginLeft.appendChild(pluginMeta);
      pluginBar.appendChild(pluginLeft);

      const pluginActions = doc.createElement('div');
      pluginActions.className = 'ag-scc-plugin-actions';

      const clearCurrentBookmarksBtn = doc.createElement('button');
      clearCurrentBookmarksBtn.type = 'button';
      clearCurrentBookmarksBtn.id = 'ag-scc-clear-current-bookmarks-btn';
      clearCurrentBookmarksBtn.className = 'ag-scc-chip-btn';
      clearCurrentBookmarksBtn.addEventListener('click', () => {
        resetClearDraftsArm();
        resetClearBookmarksArm();
        const curCid = resolveActiveConversationIdNow();
        if (!curCid) return;
        handleReclaimBookmarks('sessions', { sessionIds: [curCid], expectedSessionId: curCid });
      });
      pluginActions.appendChild(clearCurrentBookmarksBtn);

      const pruneOrphansBtn = doc.createElement('button');
      pruneOrphansBtn.type = 'button';
      pruneOrphansBtn.id = 'ag-scc-prune-orphan-bookmarks-btn';
      pruneOrphansBtn.className = 'ag-scc-chip-btn';
      pruneOrphansBtn.addEventListener('click', () => {
        resetClearDraftsArm();
        resetClearBookmarksArm();
        resetClearDecorArm();
        handleReclaimBookmarks('orphans');
      });
      pluginActions.appendChild(pruneOrphansBtn);

      const clearAllBookmarksBtn = doc.createElement('button');
      clearAllBookmarksBtn.type = 'button';
      clearAllBookmarksBtn.id = 'ag-scc-clear-all-bookmarks-btn';
      clearAllBookmarksBtn.className = 'ag-scc-chip-btn';
      clearAllBookmarksBtn.setAttribute('data-tone', 'danger');
      clearAllBookmarksBtn.addEventListener('click', () => {
        if (modalState.busy) return;
        resetClearDraftsArm();
        resetClearDecorArm();
        if (isSafeConfirmModalEnabled()) {
          resetClearBookmarksArm();
          handleReclaimBookmarks('all');
          return;
        }
        if (!modalState.clearBookmarksArmed) {
          modalState.clearBookmarksArmed = true;
          if (clearBookmarksArmTimer) clearTimeout(clearBookmarksArmTimer);
          clearBookmarksArmTimer = setTimeout(() => {
            clearBookmarksArmTimer = null;
            modalState.clearBookmarksArmed = false;
            if (!disposed && modalRoot && modalRoot.isConnected !== false) {
              renderCleanupModalContents();
            }
          }, 5000);
          clearBookmarksArmTimer?.unref?.();
          renderCleanupModalContents();
          return;
        }
        resetClearBookmarksArm();
        handleReclaimBookmarks('all');
      });
      pluginActions.appendChild(clearAllBookmarksBtn);

      pluginBar.appendChild(pluginActions);
      cacheScroll.appendChild(pluginBar);

      const decorBar = doc.createElement('div');
      decorBar.id = 'ag-scc-plugin-decorations-bar';
      decorBar.className = 'ag-scc-plugin-bar ag-scc-plugin-decorations-bar';

      const decorLeft = doc.createElement('div');
      decorLeft.className = 'ag-scc-plugin-left';
      const decorTitle = doc.createElement('span');
      decorTitle.className = 'ag-scc-plugin-title';
      decorTitle.innerHTML = `${SVG_ICONS.prBadge}<span></span>`;
      const decorTitleSpan = decorTitle.querySelector('span');
      const decorMeta = doc.createElement('span');
      decorMeta.id = 'ag-scc-plugin-decorations-summary';
      decorMeta.className = 'ag-scc-plugin-meta';
      decorLeft.appendChild(decorTitle);
      decorLeft.appendChild(decorMeta);
      decorBar.appendChild(decorLeft);

      const decorActions = doc.createElement('div');
      decorActions.className = 'ag-scc-plugin-actions';

      const pruneOrphanDecorBtn = doc.createElement('button');
      pruneOrphanDecorBtn.type = 'button';
      pruneOrphanDecorBtn.id = 'ag-scc-prune-orphan-decorations-btn';
      pruneOrphanDecorBtn.className = 'ag-scc-chip-btn';
      pruneOrphanDecorBtn.addEventListener('click', () => {
        resetClearDraftsArm();
        resetClearBookmarksArm();
        resetClearDecorArm();
        handleReclaimDecorations('orphans');
      });
      decorActions.appendChild(pruneOrphanDecorBtn);

      const clearAllDecorBtn = doc.createElement('button');
      clearAllDecorBtn.type = 'button';
      clearAllDecorBtn.id = 'ag-scc-clear-all-decorations-btn';
      clearAllDecorBtn.className = 'ag-scc-chip-btn';
      clearAllDecorBtn.setAttribute('data-tone', 'danger');
      clearAllDecorBtn.addEventListener('click', () => {
        if (modalState.busy) return;
        resetClearDraftsArm();
        resetClearBookmarksArm();
        if (!modalState.clearDecorArmed) {
          modalState.clearDecorArmed = true;
          if (clearDecorArmTimer) clearTimeout(clearDecorArmTimer);
          clearDecorArmTimer = setTimeout(() => {
            clearDecorArmTimer = null;
            modalState.clearDecorArmed = false;
            if (!disposed && modalRoot && modalRoot.isConnected !== false) {
              renderCleanupModalContents();
            }
          }, 5000);
          clearDecorArmTimer?.unref?.();
          renderCleanupModalContents();
          return;
        }
        resetClearDecorArm();
        handleReclaimDecorations('all');
      });
      decorActions.appendChild(clearAllDecorBtn);

      decorBar.appendChild(decorActions);
      cacheScroll.appendChild(decorBar);

      const statusBar = doc.createElement('div');
      statusBar.id = 'ag-scc-status-storage-bar';
      statusBar.className = 'ag-scc-plugin-bar';
      const statusLeft = doc.createElement('div');
      statusLeft.className = 'ag-scc-plugin-left';
      const statusTitle = doc.createElement('span');
      statusTitle.className = 'ag-scc-plugin-title';
      const statusTitleSpan = doc.createElement('span');
      statusTitle.appendChild(statusTitleSpan);
      const statusMeta = doc.createElement('span');
      statusMeta.id = 'ag-scc-status-storage-summary';
      statusMeta.className = 'ag-scc-plugin-meta';
      statusLeft.appendChild(statusTitle);
      statusLeft.appendChild(statusMeta);
      statusBar.appendChild(statusLeft);

      const statusActions = doc.createElement('div');
      statusActions.className = 'ag-scc-plugin-actions';
      const clearCurrentStatusBtn = doc.createElement('button');
      clearCurrentStatusBtn.type = 'button';
      clearCurrentStatusBtn.id = 'ag-scc-clear-current-status-btn';
      clearCurrentStatusBtn.className = 'ag-scc-chip-btn';
      clearCurrentStatusBtn.addEventListener('click', () => {
        const curCid = resolveActiveConversationIdNow();
        if (!curCid) return;
        handleReclaimStatuses('sessions', { sessionIds: [curCid], expectedSessionId: curCid });
      });
      const pruneOrphanStatusBtn = doc.createElement('button');
      pruneOrphanStatusBtn.type = 'button';
      pruneOrphanStatusBtn.id = 'ag-scc-prune-orphan-status-btn';
      pruneOrphanStatusBtn.className = 'ag-scc-chip-btn';
      pruneOrphanStatusBtn.addEventListener('click', () => {
        handleReclaimStatuses('orphans');
      });
      const clearAllStatusBtn = doc.createElement('button');
      clearAllStatusBtn.type = 'button';
      clearAllStatusBtn.id = 'ag-scc-clear-all-status-btn';
      clearAllStatusBtn.className = 'ag-scc-chip-btn';
      clearAllStatusBtn.setAttribute('data-tone', 'danger');
      clearAllStatusBtn.addEventListener('click', () => {
        handleReclaimStatuses('all');
      });
      statusActions.appendChild(clearCurrentStatusBtn);
      statusActions.appendChild(pruneOrphanStatusBtn);
      statusActions.appendChild(clearAllStatusBtn);
      statusBar.appendChild(statusActions);
      cacheScroll.appendChild(statusBar);

      const retentionSection = doc.createElement('div');
      retentionSection.id = 'ag-scc-plugin-stats-retention-section';
      retentionSection.className = 'ag-scc-retention-section';
      const retentionHead = doc.createElement('div');
      retentionHead.className = 'ag-scc-retention-head';
      const retentionTitleEl = doc.createElement('span');
      retentionTitleEl.className = 'ag-scc-plugin-title';
      const retentionReclaimBtn = doc.createElement('button');
      retentionReclaimBtn.type = 'button';
      retentionReclaimBtn.id = 'ag-scc-reclaim-plugin-stats-btn';
      retentionReclaimBtn.className = 'ag-scc-chip-btn';
      retentionReclaimBtn.setAttribute('data-tone', 'danger');
      retentionReclaimBtn.addEventListener('click', () => {
        handleReclaimPluginStatsRetention();
      });
      retentionHead.appendChild(retentionTitleEl);
      retentionHead.appendChild(retentionReclaimBtn);
      retentionSection.appendChild(retentionHead);

      const retentionRowsWrap = doc.createElement('div');
      retentionRowsWrap.id = 'ag-scc-retention-rows';
      retentionRowsWrap.className = 'ag-scc-retention-rows';
      retentionSection.appendChild(retentionRowsWrap);

      const protectedCoreBar = doc.createElement('div');
      protectedCoreBar.id = 'ag-scc-protected-core-assets-bar';
      protectedCoreBar.className = 'ag-scc-protected-bar';
      protectedCoreBar.setAttribute('data-readonly-locked', 'true');
      retentionSection.appendChild(protectedCoreBar);
      cacheScroll.appendChild(retentionSection);

      const vaultCard = doc.createElement('div');
      vaultCard.id = 'ag-scc-vault-card';
      vaultCard.className = 'ag-scc-card';
      const vaultHead = doc.createElement('div');
      vaultHead.className = 'ag-scc-card-head';
      const vaultTitle = doc.createElement('span');
      vaultTitle.className = 'ag-scc-card-title';
      vaultTitle.innerHTML = `${SVG_ICONS.shield}<span></span>`;
      const vaultTitleSpan = vaultTitle.querySelector('span');
      const vaultEmptyBtn = doc.createElement('button');
      vaultEmptyBtn.type = 'button';
      vaultEmptyBtn.id = 'ag-scc-vault-empty-btn';
      vaultEmptyBtn.className = 'ag-scc-chip-btn';
      vaultEmptyBtn.setAttribute('data-tone', 'danger');
      vaultEmptyBtn.addEventListener('click', () => {
        if (modalState.busy) return;
        if (!modalState.emptyVaultArmed) {
          modalState.emptyVaultArmed = true;
          if (emptyVaultArmTimer) clearTimeout(emptyVaultArmTimer);
          emptyVaultArmTimer = setTimeout(() => {
            emptyVaultArmTimer = null;
            modalState.emptyVaultArmed = false;
            if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
          }, 5000);
          emptyVaultArmTimer?.unref?.();
          renderCleanupModalContents();
          return;
        }
        resetEmptyVaultArm();
        void handleEmptyVault();
      });
      vaultHead.appendChild(vaultTitle);
      vaultHead.appendChild(vaultEmptyBtn);
      const vaultMeta = doc.createElement('div');
      vaultMeta.id = 'ag-scc-vault-summary';
      vaultMeta.className = 'ag-scc-preview-text';
      const vaultList = doc.createElement('div');
      vaultList.id = 'ag-scc-vault-tx-list';
      vaultList.style.display = 'flex';
      vaultList.style.flexDirection = 'column';
      vaultList.style.gap = '6px';
      vaultCard.appendChild(vaultHead);
      vaultCard.appendChild(vaultMeta);
      vaultCard.appendChild(vaultList);
      cacheScroll.appendChild(vaultCard);
      cachePanel.appendChild(cacheScroll);

      const toolbar = doc.createElement('div');
      toolbar.className = 'ag-scc-toolbar';

      const sortGroup = doc.createElement('div');
      sortGroup.className = 'ag-scc-sort-group';
      const sortButtons = new Map();
      for (const sortKey of ['time', 'total', 'media', 'reclaimable']) {
        const sBtn = doc.createElement('button');
        sBtn.type = 'button';
        sBtn.className = 'ag-scc-sort-btn';
        sBtn.setAttribute('data-ag-scc-sort', sortKey);
        sBtn.setAttribute('aria-pressed', modalState.sortBy === sortKey ? 'true' : 'false');
        sBtn.addEventListener('click', () => {
          if (sortKey === 'time') {
            if (modalState.sortBy === 'time') {
              modalState.sortDir = modalState.sortDir === 'asc' ? 'desc' : 'asc';
            } else {
              modalState.sortBy = 'time';
              modalState.sortDir = 'asc';
            }
          } else {
            if (sortKey !== 'total' && modalState.sortBy === sortKey) {
              modalState.sortBy = 'total';
              modalState.sortDir = 'desc';
            } else {
              modalState.sortBy = sortKey;
              modalState.sortDir = 'desc';
            }
          }
          renderCleanupModalContents();
        });
        sortGroup.appendChild(sBtn);
        sortButtons.set(sortKey, sBtn);
      }
      const sortDirBtn = doc.createElement('button');
      sortDirBtn.type = 'button';
      sortDirBtn.id = 'ag-scc-sort-dir-btn';
      sortDirBtn.className = 'ag-scc-sort-btn';
      sortDirBtn.setAttribute('data-sort-dir', modalState.sortDir);
      sortDirBtn.addEventListener('click', () => {
        modalState.sortDir = modalState.sortDir === 'asc' ? 'desc' : 'asc';
        renderCleanupModalContents();
      });
      sortGroup.appendChild(sortDirBtn);
      toolbar.appendChild(sortGroup);

      const rightControls = doc.createElement('div');
      rightControls.className = 'ag-scc-toolbar-right';

      const searchBox = doc.createElement('div');
      searchBox.className = 'ag-scc-search-box';
      searchBox.innerHTML = SVG_ICONS.search;
      const searchInput = doc.createElement('input');
      searchInput.type = 'search';
      searchInput.id = 'ag-scc-search-input';
      searchInput.className = 'ag-scc-search-input';
      searchInput.value = modalState.searchQuery;
      const applySearchQueryNow = (nextQuery) => {
        cancelSearchDebounce();
        if (disposed) return;
        const nextStr = String(nextQuery ?? '');
        if (nextStr === modalState.searchQuery) return;
        modalState.searchQuery = nextStr;
        if (modalRefs) {
          renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
        }
      };

      const scheduleSearchDebounceWindow = (hasPendingTrailing) => {
        const setT = (win && typeof win.setTimeout === 'function') ? win.setTimeout.bind(win) : setTimeout;
        if (searchDebounceTimer !== null) {
          try {
            if (win && typeof win.clearTimeout === 'function') win.clearTimeout(searchDebounceTimer);
            else clearTimeout(searchDebounceTimer);
          } catch { }
          searchDebounceTimer = null;
        }
        searchPendingTrailing = Boolean(hasPendingTrailing);
        searchDebounceTimer = setT(() => {
          const shouldFlush = searchPendingTrailing;
          searchDebounceTimer = null;
          searchPendingTrailing = false;
          if (disposed || searchComposing) return;
          if (shouldFlush) {
            applySearchQueryNow(searchInput.value);
          }
        }, SEARCH_INPUT_DEBOUNCE_MS);
        searchDebounceTimer?.unref?.();
      };

      searchInput.addEventListener('compositionstart', () => {
        searchComposing = true;
        cancelSearchDebounce();
      });
      searchInput.addEventListener('compositionend', () => {
        searchComposing = false;
        applySearchQueryNow(searchInput.value);
      });
      searchInput.addEventListener('keydown', (ev) => {
        if (isImeComposingEvent(ev) || searchComposing) return;
        if (ev?.key === 'Enter') {
          ev.preventDefault?.();
          applySearchQueryNow(searchInput.value);
        }
      });
      searchInput.addEventListener('blur', () => {
        const hadPending = searchPendingTrailing;
        searchComposing = false;
        if (hadPending) {
          applySearchQueryNow(searchInput.value);
        }
      });
      searchInput.addEventListener('input', (ev) => {
        if (searchComposing || isImeComposingEvent(ev)) {
          cancelSearchDebounce();
          return;
        }
        const curVal = String(searchInput.value ?? '');
        if (!curVal) {
          applySearchQueryNow('');
          return;
        }
        if (searchDebounceTimer === null) {
          if (curVal !== modalState.searchQuery) {
            modalState.searchQuery = curVal;
            if (modalRefs) {
              renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
            }
          }
          scheduleSearchDebounceWindow(false);
          return;
        }
        scheduleSearchDebounceWindow(true);
      });
      searchBox.appendChild(searchInput);
      rightControls.appendChild(searchBox);

      const selectAllBtn = doc.createElement('button');
      selectAllBtn.type = 'button';
      selectAllBtn.id = 'ag-scc-select-all-btn';
      selectAllBtn.className = 'ag-scc-select-btn';
      selectAllBtn.addEventListener('click', () => {
        const nowMs = Date.now();
        const eligibleIds = storageSnapshot.sessions
          .filter((s) => (Number(s.reclaimableBytes) || 0) > 0 && !isSessionProtectedFromBatch(s, nowMs))
          .map((s) => s.conversationId);
        const allSelected = eligibleIds.length > 0
          && eligibleIds.every((id) => modalState.selectedIds.has(id));
        if (allSelected) {
          modalState.selectedIds.clear();
        } else {
          for (const id of eligibleIds) modalState.selectedIds.add(id);
        }
        renderCleanupModalContents();
      });
      rightControls.appendChild(selectAllBtn);

      toolbar.appendChild(rightControls);
      allBodyScroll.appendChild(toolbar);

      const filterRow = doc.createElement('div');
      filterRow.id = 'ag-scc-age-filter-bar';
      filterRow.className = 'ag-scc-filter-row';
      const ageChipsWrap = doc.createElement('div');
      ageChipsWrap.className = 'ag-scc-filter-chips';
      const ageButtons = new Map();
      for (const ageKey of ['all', '7d', '30d', '90d', 'archived']) {
        const ab = doc.createElement('button');
        ab.type = 'button';
        ab.className = 'ag-scc-chip-btn';
        ab.setAttribute('data-ag-scc-age', ageKey);
        ab.addEventListener('click', () => {
          modalState.ageFilter = (ageKey !== 'all' && modalState.ageFilter === ageKey) ? 'all' : ageKey;
          renderCleanupModalContents();
        });
        ageChipsWrap.appendChild(ab);
        ageButtons.set(ageKey, ab);
      }
      filterRow.appendChild(ageChipsWrap);

      const protectRecentBtn = doc.createElement('button');
      protectRecentBtn.type = 'button';
      protectRecentBtn.id = 'ag-scc-protect-recent-btn';
      protectRecentBtn.className = 'ag-scc-switch-btn';
      protectRecentBtn.setAttribute('role', 'switch');
      protectRecentBtn.setAttribute('aria-checked', modalState.protectRecent7d ? 'true' : 'false');
      protectRecentBtn.innerHTML = `${SVG_ICONS.shield}<span></span>`;
      protectRecentBtn.addEventListener('click', () => {
        modalState.protectRecent7d = !modalState.protectRecent7d;
        if (modalState.protectRecent7d) {
          const nowMs = Date.now();
          for (const id of Array.from(modalState.selectedIds)) {
            const s = findSessionStatsById(id);
            if (s && isSessionProtectedFromBatch(s, nowMs)) {
              modalState.selectedIds.delete(id);
            }
          }
        }
        renderCleanupModalContents();
      });
      filterRow.appendChild(protectRecentBtn);
      allBodyScroll.appendChild(filterRow);

      const splitBody = doc.createElement('div');
      splitBody.id = 'ag-scc-split-body';
      splitBody.className = 'ag-scc-split-body';

      const listContainer = doc.createElement('div');
      listContainer.id = 'ag-scc-session-list';
      listContainer.className = 'ag-scc-list';
      listContainer.setAttribute('data-native-scrollbar', 'true');
      splitBody.appendChild(listContainer);

      const vSplitter = doc.createElement('div');
      vSplitter.id = 'ag-scc-v-splitter';
      vSplitter.className = 'ag-scc-v-splitter';
      vSplitter.setAttribute('role', 'separator');
      vSplitter.setAttribute('aria-orientation', 'vertical');
      vSplitter.setAttribute('tabindex', '0');
      vSplitter.setAttribute('aria-valuemin', '240');
      vSplitter.setAttribute('aria-valuemax', '540');
      vSplitter.setAttribute('aria-valuenow', String(modalState.inspectorWidthPx || 320));
      const applyInspectorWidth = (nextW, persist = false) => {
        const clamped = Math.max(240, Math.min(540, Math.round(nextW)));
        modalState.inspectorWidthPx = clamped;
        vSplitter.setAttribute('aria-valuenow', String(clamped));
        if (modalRefs?.inspectorPane?.style) {
          if (typeof modalRefs.inspectorPane.style.setProperty === 'function') {
            modalRefs.inspectorPane.style.setProperty('--ag-scc-inspector-width', `${clamped}px`);
          } else {
            modalRefs.inspectorPane.style['--ag-scc-inspector-width'] = `${clamped}px`;
          }
        }
        if (persist) saveModalLayout({ inspectorWidthPx: clamped });
      };
      vSplitter.addEventListener('keydown', (ev) => {
        if (!ev) return;
        const step = ev.shiftKey ? 40 : 16;
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault?.();
          applyInspectorWidth((modalState.inspectorWidthPx || 320) + step, true);
        } else if (ev.key === 'ArrowRight') {
          ev.preventDefault?.();
          applyInspectorWidth((modalState.inspectorWidthPx || 320) - step, true);
        } else if (ev.key === 'Home') {
          ev.preventDefault?.();
          applyInspectorWidth(240, true);
        } else if (ev.key === 'End') {
          ev.preventDefault?.();
          applyInspectorWidth(540, true);
        }
      });
      vSplitter.addEventListener('pointerdown', (ev) => {
        if (!ev || !win || !modalRefs?.inspectorPane) return;
        ev.preventDefault?.();
        const startX = Number(ev.clientX) || 0;
        const startW = modalState.inspectorWidthPx || 320;
        vSplitter.setAttribute('data-dragging', 'true');
        const onMove = (moveEv) => {
          const dx = startX - (Number(moveEv?.clientX) || startX);
          applyInspectorWidth(startW + dx, false);
        };
        let cleaned = false;
        const onEnd = () => {
          if (cleaned) return;
          cleaned = true;
          activeDragCleanupFns.delete(onEnd);
          vSplitter.removeAttribute('data-dragging');
          try { win.removeEventListener('pointermove', onMove); } catch { }
          try { win.removeEventListener('pointerup', onEnd); } catch { }
          try { win.removeEventListener('pointercancel', onEnd); } catch { }
          try { win.removeEventListener('blur', onEnd); } catch { }
          saveModalLayout({ inspectorWidthPx: modalState.inspectorWidthPx });
        };
        activeDragCleanupFns.add(onEnd);
        try { win.addEventListener('pointermove', onMove); } catch { }
        try { win.addEventListener('pointerup', onEnd); } catch { }
        try { win.addEventListener('pointercancel', onEnd); } catch { }
        try { win.addEventListener('blur', onEnd); } catch { }
      });
      splitBody.appendChild(vSplitter);

      const inspectorPane = doc.createElement('div');
      inspectorPane.id = 'ag-scc-inspector-pane';
      inspectorPane.className = 'ag-scc-inspector';
      inspectorPane.setAttribute('data-native-scrollbar', 'true');
      if (inspectorPane.style && modalState.inspectorWidthPx) {
        if (typeof inspectorPane.style.setProperty === 'function') {
          inspectorPane.style.setProperty('--ag-scc-inspector-width', `${modalState.inspectorWidthPx}px`);
        } else {
          inspectorPane.style['--ag-scc-inspector-width'] = `${modalState.inspectorWidthPx}px`;
        }
      }
      splitBody.appendChild(inspectorPane);
      allBodyScroll.appendChild(splitBody);

      const footer = doc.createElement('div');
      footer.className = 'ag-scc-footer';
      const selectedInfoEl = doc.createElement('div');
      selectedInfoEl.id = 'ag-scc-selected-info';
      selectedInfoEl.className = 'ag-scc-selected-info';

      const footerActions = doc.createElement('div');
      footerActions.className = 'ag-scc-footer-actions';

      const reclaimBtn = doc.createElement('button');
      reclaimBtn.type = 'button';
      reclaimBtn.id = 'ag-scc-reclaim-btn';
      reclaimBtn.className = 'ag-scc-primary-btn';
      reclaimBtn.innerHTML = `${SVG_ICONS.cleanup}<span></span>`;
      reclaimBtn.addEventListener('click', () => {
        handleExecuteReclaim();
      });

      const batchArchiveBtn = doc.createElement('button');
      batchArchiveBtn.type = 'button';
      batchArchiveBtn.id = 'ag-scc-batch-archive-btn';
      batchArchiveBtn.className = 'ag-scc-secondary-btn';
      batchArchiveBtn.innerHTML = `${SVG_ICONS.archive}<span></span>`;
      batchArchiveBtn.addEventListener('click', () => {
        const ids = Array.from(modalState.selectedIds);
        if (ids.length === 0) return;
        const allArchived = ids.every((id) => resolveSessionDisplayMeta(findSessionStatsById(id) || { conversationId: id }).archived);
        if (allArchived) {
          void handleExecuteArchiveSessions(ids, false, false);
        } else {
          openArchiveConfirmModal(ids);
        }
      });

      const batchDeleteBtn = doc.createElement('button');
      batchDeleteBtn.type = 'button';
      batchDeleteBtn.id = 'ag-scc-batch-delete-btn';
      batchDeleteBtn.className = 'ag-scc-secondary-btn';
      batchDeleteBtn.setAttribute('data-tone', 'danger');
      batchDeleteBtn.innerHTML = `${SVG_ICONS.cleanup}<span></span>`;
      batchDeleteBtn.addEventListener('click', () => {
        const ids = Array.from(modalState.selectedIds);
        if (ids.length === 0) return;
        void openDeleteConfirmModal(ids);
      });

      footerActions.appendChild(reclaimBtn);
      footerActions.appendChild(batchArchiveBtn);
      footerActions.appendChild(batchDeleteBtn);
      footer.appendChild(selectedInfoEl);
      footer.appendChild(footerActions);
      allPanel.appendChild(footer);

      drawer.appendChild(allPanel);
      drawer.appendChild(cachePanel);

      const feedbackBar = doc.createElement('div');
      feedbackBar.id = 'ag-scc-feedback-bar';
      feedbackBar.className = 'ag-scc-feedback';
      const fbMsg = doc.createElement('span');
      fbMsg.id = 'ag-scc-feedback-msg';
      feedbackBar.appendChild(fbMsg);
      drawer.appendChild(feedbackBar);

      const heightResizer = doc.createElement('div');
      heightResizer.id = 'ag-scc-height-resizer';
      heightResizer.className = 'ag-scc-height-resizer';
      heightResizer.setAttribute('role', 'separator');
      heightResizer.setAttribute('aria-orientation', 'horizontal');
      heightResizer.setAttribute('tabindex', '0');
      heightResizer.setAttribute('aria-valuemin', '440');
      const resolveMaxDrawerHeight = () => Math.max(520, Math.round((Number(win?.innerHeight) || 820) * 0.92));
      heightResizer.setAttribute('aria-valuemax', String(resolveMaxDrawerHeight()));
      heightResizer.setAttribute('aria-valuenow', String(modalState.modalHeightPx || 640));
      const applyDrawerHeight = (nextH, persist = false) => {
        const maxH = resolveMaxDrawerHeight();
        const clamped = Math.max(440, Math.min(maxH, Math.round(nextH)));
        modalState.maximized = false;
        modalState.modalHeightPx = clamped;
        heightResizer.setAttribute('aria-valuemax', String(maxH));
        heightResizer.setAttribute('aria-valuenow', String(clamped));
        if (modalRefs?.drawer) {
          modalRefs.drawer.setAttribute('data-maximized', 'false');
          if (modalRefs.drawer.style) {
            modalRefs.drawer.style.height = `${clamped}px`;
          }
        }
        if (persist) saveModalLayout({ heightPx: clamped });
      };
      heightResizer.addEventListener('keydown', (ev) => {
        if (!ev) return;
        const step = ev.shiftKey ? 48 : 20;
        const curH = Number(modalRefs?.drawer?.getBoundingClientRect?.()?.height) || modalState.modalHeightPx || 640;
        if (ev.key === 'ArrowDown') {
          ev.preventDefault?.();
          applyDrawerHeight(curH + step, true);
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault?.();
          applyDrawerHeight(curH - step, true);
        } else if (ev.key === 'Home') {
          ev.preventDefault?.();
          applyDrawerHeight(440, true);
        } else if (ev.key === 'End') {
          ev.preventDefault?.();
          applyDrawerHeight(resolveMaxDrawerHeight(), true);
        }
      });
      heightResizer.addEventListener('pointerdown', (ev) => {
        if (!ev || !win || !modalRefs?.drawer) return;
        ev.preventDefault?.();
        modalState.maximized = false;
        modalRefs.drawer.setAttribute('data-maximized', 'false');
        const startY = Number(ev.clientY) || 0;
        const rect = modalRefs.drawer.getBoundingClientRect?.();
        const startH = Number(rect?.height) || modalState.modalHeightPx || 640;
        const onMove = (moveEv) => {
          const dy = (Number(moveEv?.clientY) || startY) - startY;
          applyDrawerHeight(startH + dy, false);
        };
        let cleaned = false;
        const onEnd = () => {
          if (cleaned) return;
          cleaned = true;
          activeDragCleanupFns.delete(onEnd);
          try { win.removeEventListener('pointermove', onMove); } catch { }
          try { win.removeEventListener('pointerup', onEnd); } catch { }
          try { win.removeEventListener('pointercancel', onEnd); } catch { }
          try { win.removeEventListener('blur', onEnd); } catch { }
          saveModalLayout({ heightPx: modalState.modalHeightPx });
        };
        activeDragCleanupFns.add(onEnd);
        try { win.addEventListener('pointermove', onMove); } catch { }
        try { win.addEventListener('pointerup', onEnd); } catch { }
        try { win.addEventListener('pointercancel', onEnd); } catch { }
        try { win.addEventListener('blur', onEnd); } catch { }
      });
      drawer.appendChild(heightResizer);

      const confirmOverlay = doc.createElement('div');
      confirmOverlay.id = 'ag-scc-confirm-overlay';
      confirmOverlay.className = 'ag-scc-confirm-overlay';
      confirmOverlay.hidden = true;
      confirmOverlay.addEventListener('click', (ev) => {
        if (ev?.target === confirmOverlay && !modalState.busy) {
          closeConfirmModalSafely({ restoreFocus: true });
          renderCleanupModalContents();
        }
      });
      drawer.appendChild(confirmOverlay);

      if (drawer.style && modalState.modalHeightPx >= 440) {
        drawer.style.height = `${modalState.modalHeightPx}px`;
      }
      if (modalState.maximized) {
        drawer.setAttribute('data-maximized', 'true');
      }

      modalRoot.appendChild(drawer);
      modalRefs = {
        drawer,
        titleSpan,
        subRow,
        refreshBtn,
        refreshBtnLabel,
        maximizeBtn,
        closeBtn,
        tabButtons,
        cacheTabDot,
        toggleOverviewBtn,
        focusPanel,
        focusScroll,
        allPanel,
        allBodyScroll,
        cachePanel,
        overview,
        totalKpi,
        reclaimKpi,
        protectedKpi,
        globalSegBar,
        legend,
        legendButtons: new Map(),
        healthBar,
        healthTitleSpan,
        gradeBadge,
        healthMeta,
        hugeChipBtn,
        copyHealthBtn,
        currentAnchorBar,
        anchorBadge,
        anchorTitle,
        anchorSize,
        anchorLocateBtn,
        anchorFocusBtn,
        draftsBar,
        draftsTitleSpan,
        draftsMeta,
        clearCurrentDraftBtn,
        pruneOrphanDraftsBtn,
        clearAllDraftsBtn,
        pluginBar,
        pluginTitleSpan,
        pluginMeta,
        clearCurrentBookmarksBtn,
        pruneOrphansBtn,
        clearAllBookmarksBtn,
        decorBar,
        decorTitleSpan,
        decorMeta,
        pruneOrphanDecorBtn,
        clearAllDecorBtn,
        vaultTitleSpan,
        vaultEmptyBtn,
        vaultMeta,
        vaultList,
        statusBar,
        statusTitleSpan,
        statusMeta,
        clearCurrentStatusBtn,
        pruneOrphanStatusBtn,
        clearAllStatusBtn,
        retentionSection,
        retentionTitleEl,
        retentionReclaimBtn,
        retentionRowsWrap,
        protectedCoreBar,
        sortButtons,
        sortDirBtn,
        ageButtons,
        protectRecentBtn,
        searchInput,
        selectAllBtn,
        listContainer,
        vSplitter,
        inspectorPane,
        feedbackBar,
        fbMsg,
        undoBtn: null,
        selectedInfoEl,
        reclaimBtn,
        batchArchiveBtn,
        batchDeleteBtn,
        heightResizer,
        confirmOverlay
      };
      return modalRefs;
    }

    function renderCleanupModalContents() {
      if (!modalRoot || !doc) return;
      activeRenderDisplayMetaCache = new Map();
      activeRenderHostMetaMap = null;
      if (typeof options.resolveAllHostSessionMetaMap === 'function') {
        try {
          const m = options.resolveAllHostSessionMetaMap();
          if (m instanceof Map) activeRenderHostMetaMap = m;
        } catch { }
      }
      try {
        renderCleanupModalContentsInner();
      } finally {
        activeRenderDisplayMetaCache = null;
        activeRenderHostMetaMap = null;
      }
    }

    function renderCleanupModalContentsInner() {
      const copy = getCopy();
      const theme = resolveThemeNow();
      modalRoot.setAttribute('data-theme', theme);
      syncLiteModeAttrs();

      const hasMountedShell = Boolean(
        modalRefs
        && modalRefs.drawer
        && modalRefs.drawer.isConnected !== false
        && modalRefs.searchInput
        && modalRefs.searchInput.isConnected !== false
        && (typeof modalRoot.contains !== 'function' || modalRoot.contains(modalRefs.searchInput))
      );
      if (!hasMountedShell) {
        buildCleanupModalShell();
      }
      if (!modalRefs) return;

      const wasSearchFocused = Boolean(doc.activeElement && doc.activeElement === modalRefs.searchInput);
      const prevSearchSelStart = wasSearchFocused ? modalRefs.searchInput.selectionStart : null;
      const prevSearchSelEnd = wasSearchFocused ? modalRefs.searchInput.selectionEnd : null;

      if (modalRefs.titleSpan) modalRefs.titleSpan.textContent = copy.modalTitle;
      modalRefs.subRow.textContent = copy.modalSubtitle;
      if (modalRefs.refreshBtn) {
        modalRefs.refreshBtn.disabled = modalState.busy;
        modalRefs.refreshBtn.setAttribute('aria-label', copy.rescanAria);
        modalRefs.refreshBtn.setAttribute('title', copy.rescanAria);
      }
      if (modalRefs.refreshBtnLabel) {
        modalRefs.refreshBtnLabel.textContent = copy.rescanBtn;
      }
      if (modalRefs.maximizeBtn) {
        modalRefs.maximizeBtn.setAttribute('aria-label', copy.maximizeAria);
        modalRefs.maximizeBtn.setAttribute('title', copy.maximizeAria);
      }
      modalRefs.closeBtn.setAttribute('aria-label', copy.closeAria);
      if (modalRefs.heightResizer) {
        modalRefs.heightResizer.setAttribute('aria-label', copy.resizeHeightAria);
      }
      if (modalRefs.vSplitter) {
        modalRefs.vSplitter.setAttribute('aria-label', copy.resizeSplitAria);
      }

      const ps = storageSnapshot.pluginStorage || null;
      const archivedSessionsCount = storageSnapshot.sessions.filter((s) => resolveSessionDisplayMeta(s).archived).length;
      const orphanDraftCnt = Math.max(0, Number(ps?.drafts?.orphanCount) || 0);
      const orphanBmCnt = Math.max(0, Number(ps?.bookmarks?.orphanCount) || 0);
      const vaultBytesNow = Math.max(0, Number(ps?.vaultBytes) || 0);
      const restorableVaultCount = modalState.vaultTransactions.filter((tx) => tx && tx.restorable !== false).length;
      const hasCacheAttention = orphanDraftCnt > 0 || orphanBmCnt > 0 || vaultBytesNow > 0 || restorableVaultCount > 0;

      if (modalRefs.tabButtons) {
        const tabLabels = {
          focus: copy.tabFocusSession,
          all: copy.tabAllSessions,
          cache: copy.tabGlobalCache
        };
        const tabCounts = {
          focus: '',
          all: `(${storageSnapshot.sessions.length})`,
          cache: ''
        };
        for (const [tKey, ref] of modalRefs.tabButtons.entries()) {
          const isSel = modalState.activeTab === tKey;
          ref.btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
          ref.btn.setAttribute('data-active', isSel ? 'true' : 'false');
          ref.label.textContent = tabLabels[tKey] || tKey;
          ref.count.textContent = tabCounts[tKey] || '';
        }
      }
      if (modalRefs.cacheTabDot) {
        modalRefs.cacheTabDot.hidden = !hasCacheAttention;
      }
      if (modalRefs.focusPanel) modalRefs.focusPanel.hidden = modalState.activeTab !== 'focus';
      if (modalRefs.allPanel) modalRefs.allPanel.hidden = modalState.activeTab !== 'all';
      if (modalRefs.cachePanel) modalRefs.cachePanel.hidden = modalState.activeTab !== 'cache';

      if (modalRefs.toggleOverviewBtn) {
        modalRefs.toggleOverviewBtn.hidden = modalState.activeTab !== 'all';
        const ovLabel = modalRefs.toggleOverviewBtn.querySelector('span');
        if (ovLabel) {
          ovLabel.textContent = modalState.overviewCollapsed ? copy.expandOverviewBtn : copy.collapseOverviewBtn;
        }
      }
      if (modalRefs.overview) {
        modalRefs.overview.className = modalState.overviewCollapsed
          ? 'ag-scc-overview ag-scc-overview-collapsed'
          : 'ag-scc-overview';
      }

      const liveCurCid = resolveActiveConversationIdNow();
      const liveCurSess = liveCurCid ? findSessionStatsById(liveCurCid) : null;
      if (modalRefs.currentAnchorBar) {
        if (liveCurSess) {
          const curMeta = resolveSessionDisplayMeta(liveCurSess);
          modalRefs.currentAnchorBar.hidden = false;
          modalRefs.anchorBadge.textContent = copy.currentAnchorPrefix;
          modalRefs.anchorTitle.textContent = curMeta.title;
          modalRefs.anchorSize.textContent = formatFullBytes(liveCurSess.totalBytes);
          modalRefs.anchorLocateBtn.textContent = copy.currentAnchorLocateBtn;
          modalRefs.anchorFocusBtn.textContent = copy.currentAnchorFocusBtn;
        } else {
          modalRefs.currentAnchorBar.hidden = true;
        }
      }

      const totals = storageSnapshot.totals;
      const protectedAndArtifactBytes = (Number(totals.transcriptBytes) || 0)
        + (Number(totals.mediaBytes) || 0)
        + (Number(totals.artifactOtherBytes) || 0);

      modalRefs.totalKpi.lb.textContent = copy.overviewTotalLabel;
      modalRefs.totalKpi.vl.textContent = formatFullBytes(totals.totalBytes);
      modalRefs.totalKpi.sb.textContent = formatTemplate(copy.overviewSessionCount, {
        count: Number(totals.sessionCount) || storageSnapshot.sessions.length,
        files: Number(totals.fileCount) || 0
      });

      modalRefs.reclaimKpi.lb.textContent = copy.overviewReclaimLabel;
      modalRefs.reclaimKpi.vl.textContent = formatFullBytes(totals.reclaimableBytes);
      modalRefs.reclaimKpi.sb.textContent = copy.overviewReclaimHint;

      modalRefs.protectedKpi.lb.textContent = copy.overviewProtectedLabel;
      modalRefs.protectedKpi.vl.textContent = formatFullBytes(protectedAndArtifactBytes);
      modalRefs.protectedKpi.sb.textContent = copy.overviewProtectedHint;

      renderSegmentedBarParts(doc, modalRefs.globalSegBar, totals);

      const globalPcts = computeCategoryPercentages(totals);
      const legendItems = [
        ['transcript', copy.catTranscript, totals.transcriptBytes, globalPcts.transcriptPct],
        ['media', copy.catMedia, totals.mediaBytes, globalPcts.mediaPct],
        ['temp', copy.catTemp, totals.tempSystemBytes, globalPcts.tempPct],
        ['artifact', copy.catArtifact, totals.artifactOtherBytes, globalPcts.artifactPct]
      ];
      if (!modalRefs.legendButtons) modalRefs.legendButtons = new Map();
      for (const [cat, lb, bytes, pct] of legendItems) {
        const isPressed = modalState.categoryFilter === cat;
        let entry = modalRefs.legendButtons.get(cat) || null;
        if (!entry || entry.item.isConnected === false || entry.item.parentElement !== modalRefs.legend) {
          const item = doc.createElement('button');
          item.type = 'button';
          item.className = 'ag-scc-legend-item';
          item.setAttribute('data-ag-scc-legend-cat', cat);
          const dot = doc.createElement('span');
          dot.className = 'ag-st-dot';
          dot.setAttribute('data-cat', cat);
          const text = doc.createElement('span');
          item.appendChild(dot);
          item.appendChild(text);
          item.addEventListener('click', () => {
            modalState.categoryFilter = modalState.categoryFilter === cat ? '' : cat;
            renderCleanupModalContents();
          });
          modalRefs.legend.appendChild(item);
          entry = { item, text };
          modalRefs.legendButtons.set(cat, entry);
        }
        entry.item.setAttribute('data-active', isPressed ? 'true' : 'false');
        entry.item.setAttribute('aria-pressed', isPressed ? 'true' : 'false');
        const nextLegendText = `${lb}: ${formatFullBytes(bytes)} (${pct}%)`;
        if (entry.text.textContent !== nextLegendText) entry.text.textContent = nextLegendText;
      }

      const healthReport = getMemoizedHealthReport(copy);
      modalRefs.healthBar.setAttribute('data-health-grade', healthReport.grade);
      if (modalRefs.healthTitleSpan) modalRefs.healthTitleSpan.textContent = copy.healthBarLabel;
      modalRefs.gradeBadge.setAttribute('data-grade', healthReport.grade);
      modalRefs.gradeBadge.textContent = healthReport.gradeLabel;

      const diagBase = formatTemplate(copy.healthDiagMetrics, {
        huge: healthReport.hugeSessionCount,
        media: healthReport.heavyMediaSessionCount,
        reclaim: formatFullBytes(healthReport.reclaimableBytes)
      });
      if (healthReport.topHugeSessions.length > 0) {
        const topSummary = healthReport.topHugeSessions
          .slice(0, 2)
          .map((s) => `${s.title || knownTitlesById.get(s.conversationId) || s.conversationId} (${formatCompactBytes(s.totalBytes)})`)
          .join(' / ');
        modalRefs.healthMeta.textContent = `${diagBase} · ${formatTemplate(copy.healthTopPrefix, { items: topSummary })}`;
      } else {
        modalRefs.healthMeta.textContent = diagBase;
      }

      modalRefs.hugeChipBtn.setAttribute('data-active', modalState.onlyHugeSessions ? 'true' : 'false');
      modalRefs.hugeChipBtn.setAttribute('aria-pressed', modalState.onlyHugeSessions ? 'true' : 'false');
      const hugeChipLabel = modalRefs.hugeChipBtn.querySelector('span');
      if (hugeChipLabel) {
        hugeChipLabel.textContent = healthReport.hugeSessionCount > 0
          ? formatTemplate(copy.filterHugeChipWithCount, { count: healthReport.hugeSessionCount })
          : copy.filterHugeChip;
      }

      if (modalState.copiedRecently) modalRefs.copyHealthBtn.setAttribute('data-copied', 'true');
      else modalRefs.copyHealthBtn.removeAttribute('data-copied');
      modalRefs.copyHealthBtn.innerHTML = `${modalState.copiedRecently ? SVG_ICONS.check : SVG_ICONS.copy}<span></span>`;
      const copyBtnLabel = modalRefs.copyHealthBtn.querySelector('span');
      if (copyBtnLabel) {
        copyBtnLabel.textContent = modalState.copiedRecently ? copy.copiedHealthBtn : copy.copyHealthBtn;
      }

      if (modalRefs.draftsBar) {
        const ps = storageSnapshot.pluginStorage || null;
        const drInfo = ps && ps.drafts ? ps.drafts : null;
        const drCount = Math.max(0, Number(drInfo?.totalCount) || 0);
        const drBytes = Math.max(0, Number(drInfo?.bytes) || 0);
        const drFiles = Math.max(0, Number(drInfo?.attachmentCount) || 0);
        const drOrphanCount = Math.max(0, Number(drInfo?.orphanCount) || 0);
        const drOrphanBytes = Math.max(0, Number(drInfo?.orphanBytes) || 0);
        const drUnrefBytes = Math.max(0, Number(drInfo?.unreferencedBytes) || 0);
        const drUnavailable = Boolean(drInfo?.unavailable);
        const drIsCustom = Boolean(drInfo?.isCustom);
        const canReclaimBackend = typeof options.onReclaimStorage === 'function';
        const activeDraftTarget = resolveActiveDraftTarget();

        if (modalRefs.draftsTitleSpan) modalRefs.draftsTitleSpan.textContent = copy.pluginDraftsLabel;
        if (modalRefs.draftsMeta) {
          let summaryText = '';
          if (drUnavailable) {
            summaryText = copy.pluginDraftsUnavailable;
          } else if (drOrphanCount > 0) {
            summaryText = drFiles > 0
              ? formatTemplate(copy.pluginDraftsSummaryWithOrphans, {
                  count: drCount,
                  size: formatFullBytes(drBytes),
                  files: drFiles,
                  orphans: drOrphanCount,
                  orphanSize: formatFullBytes(drOrphanBytes)
                })
              : formatTemplate(copy.pluginDraftsSummaryWithOrphansNoFiles, {
                  count: drCount,
                  size: formatFullBytes(drBytes),
                  orphans: drOrphanCount,
                  orphanSize: formatFullBytes(drOrphanBytes)
                });
          } else if (drCount > 0) {
            summaryText = drFiles > 0
              ? formatTemplate(copy.pluginDraftsSummaryClean, {
                  count: drCount,
                  size: formatFullBytes(drBytes),
                  files: drFiles
                })
              : formatTemplate(copy.pluginDraftsSummaryTextOnly, {
                  count: drCount,
                  size: formatFullBytes(drBytes)
                });
          } else if (drUnrefBytes > 0) {
            summaryText = formatTemplate(copy.pluginDraftsSummaryTextOnly, {
              count: 0,
              size: formatFullBytes(drBytes)
            });
          } else {
            summaryText = copy.pluginDraftsSummaryEmpty;
          }
          if (drIsCustom && !drUnavailable) {
            summaryText += ` · ${copy.pluginDraftsCustomTag}`;
          }
          modalRefs.draftsMeta.textContent = summaryText;
          modalRefs.draftsMeta.setAttribute('title', summaryText);
        }
        if (modalRefs.clearCurrentDraftBtn) {
          const hasCurrentDraft = Boolean(activeDraftTarget && !drUnavailable);
          modalState.renderedCurrentDraftSig = hasCurrentDraft ? String(activeDraftTarget.targetKeySig || '') : '';
          modalState.renderedCurrentDraftKind = hasCurrentDraft ? String(activeDraftTarget.kind || '') : '';
          modalRefs.clearCurrentDraftBtn.disabled = modalState.busy || !canReclaimBackend || !hasCurrentDraft;
          modalRefs.clearCurrentDraftBtn.textContent = hasCurrentDraft
            ? formatTemplate(copy.clearCurrentDraftBtn, { size: formatFullBytes(activeDraftTarget.bytes) })
            : copy.clearCurrentDraftEmptyBtn;
          if (hasCurrentDraft) {
            const targetDisplay = activeDraftTarget.targetLabel
              || (activeDraftTarget.kind === 'scope' ? copy.newChatTargetLabel : activeDraftTarget.conversationId);
            modalRefs.clearCurrentDraftBtn.setAttribute('data-active', 'true');
            modalRefs.clearCurrentDraftBtn.setAttribute('data-ag-target-scope-sig', modalState.renderedCurrentDraftSig);
            modalRefs.clearCurrentDraftBtn.setAttribute(
              'title',
              modalState.busy
                ? copy.reclaimDraftsBusy
                : (!canReclaimBackend
                  ? copy.errBusyOrUnavailable
                  : formatTemplate(copy.currentDraftTargetTitle, { target: targetDisplay }))
            );
          } else {
            modalRefs.clearCurrentDraftBtn.removeAttribute('data-active');
            modalRefs.clearCurrentDraftBtn.removeAttribute('data-ag-target-scope-sig');
            const disabledReason = modalState.busy
              ? copy.reclaimDraftsBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (drUnavailable ? copy.pluginDraftsUnavailable : copy.clearCurrentDraftDisabledTip));
            modalRefs.clearCurrentDraftBtn.setAttribute('title', disabledReason);
          }
        }
        if (modalRefs.pruneOrphanDraftsBtn) {
          const orphanUnavailable = Boolean(drInfo?.orphanDetectionUnavailable);
          const hasOrphanWork = !drUnavailable && !orphanUnavailable && (drOrphanCount > 0 || drUnrefBytes > 0);
          modalRefs.pruneOrphanDraftsBtn.disabled = modalState.busy || !canReclaimBackend || !hasOrphanWork;
          modalRefs.pruneOrphanDraftsBtn.textContent = drOrphanCount > 0
            ? formatTemplate(copy.pruneOrphanDraftsBtn, { count: drOrphanCount })
            : (drUnrefBytes > 0
              ? formatTemplate(copy.pruneOrphanDraftsBtn, { count: formatFullBytes(drUnrefBytes) })
              : copy.pruneOrphanDraftsEmptyBtn);
          if (hasOrphanWork) {
            modalRefs.pruneOrphanDraftsBtn.setAttribute('data-active', 'true');
            modalRefs.pruneOrphanDraftsBtn.setAttribute(
              'title',
              modalState.busy
                ? copy.reclaimDraftsBusy
                : (!canReclaimBackend ? copy.errBusyOrUnavailable : copy.pruneOrphanDraftsTip)
            );
          } else {
            modalRefs.pruneOrphanDraftsBtn.removeAttribute('data-active');
            const orphanDisabledTip = modalState.busy
              ? copy.reclaimDraftsBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (drUnavailable
                  ? copy.pluginDraftsUnavailable
                  : (orphanUnavailable ? copy.pruneOrphanDraftsUnavailableTip : copy.pruneOrphanDraftsDisabledTip)));
            modalRefs.pruneOrphanDraftsBtn.setAttribute('title', orphanDisabledTip);
          }
        }
        if (modalRefs.clearAllDraftsBtn) {
          const hasAnyDrafts = drCount > 0 || Math.max(0, Number(drInfo?.dataDirBytes) || 0) > 0 || drUnavailable;
          if (!hasAnyDrafts && modalState.clearDraftsArmed) {
            resetClearDraftsArm();
          }
          modalRefs.clearAllDraftsBtn.disabled = modalState.busy || !canReclaimBackend || !hasAnyDrafts;
          modalRefs.clearAllDraftsBtn.textContent = modalState.clearDraftsArmed
            ? copy.clearAllDraftsConfirmBtn
            : copy.clearAllDraftsBtn;
          if (modalState.clearDraftsArmed) {
            modalRefs.clearAllDraftsBtn.setAttribute('data-armed', 'true');
            modalRefs.clearAllDraftsBtn.setAttribute('title', copy.clearAllDraftsConfirmBtn);
          } else {
            modalRefs.clearAllDraftsBtn.removeAttribute('data-armed');
            const clearAllTip = modalState.busy
              ? copy.reclaimDraftsBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (hasAnyDrafts ? copy.clearAllDraftsTip : copy.clearAllDraftsDisabledTip));
            modalRefs.clearAllDraftsBtn.setAttribute('title', clearAllTip);
          }
        }
      }

      if (modalRefs.pluginBar) {
        const ps = storageSnapshot.pluginStorage || null;
        const bmInfo = ps && ps.bookmarks ? ps.bookmarks : null;
        const pluginTotalBytes = Math.max(0, Number(ps?.totalBytes) || 0);
        const bmCount = Math.max(0, Number(bmInfo?.totalCount) || 0);
        const bmBytes = Math.max(0, Number(bmInfo?.bytes) || 0);
        const bmExists = Boolean(bmInfo?.exists);
        const orphanCount = Math.max(0, Number(bmInfo?.orphanCount) || 0);
        const orphanBytes = Math.max(0, Number(bmInfo?.orphanBytes) || 0);
        const bmOrphanUnavailable = Boolean(bmInfo?.orphanDetectionUnavailable);
        const canReclaimBackend = typeof options.onReclaimStorage === 'function';

        if (modalRefs.pluginTitleSpan) modalRefs.pluginTitleSpan.textContent = copy.pluginBarLabel;
        if (modalRefs.pluginMeta) {
          if (orphanCount > 0) {
            modalRefs.pluginMeta.textContent = formatTemplate(copy.pluginSummaryWithOrphans, {
              total: formatFullBytes(pluginTotalBytes),
              count: bmCount,
              bmSize: formatFullBytes(bmBytes),
              orphans: orphanCount,
              orphanSize: formatFullBytes(orphanBytes)
            });
          } else if (bmCount > 0) {
            modalRefs.pluginMeta.textContent = formatTemplate(copy.pluginSummaryClean, {
              total: formatFullBytes(pluginTotalBytes),
              count: bmCount,
              bmSize: formatFullBytes(bmBytes)
            });
          } else {
            modalRefs.pluginMeta.textContent = formatTemplate(copy.pluginSummaryEmpty, {
              total: formatFullBytes(pluginTotalBytes)
            });
          }
          modalRefs.pluginMeta.setAttribute('title', modalRefs.pluginMeta.textContent);
        }
        if (modalRefs.pruneOrphansBtn) {
          const hasOrphanBmWork = !bmOrphanUnavailable && orphanCount > 0;
          modalRefs.pruneOrphansBtn.disabled = modalState.busy || !canReclaimBackend || !hasOrphanBmWork;
          modalRefs.pruneOrphansBtn.textContent = orphanCount > 0
            ? formatTemplate(copy.pruneOrphanBookmarksBtn, { count: orphanCount })
            : copy.pruneOrphanBookmarksEmptyBtn;
          if (hasOrphanBmWork) {
            modalRefs.pruneOrphansBtn.setAttribute('data-active', 'true');
            modalRefs.pruneOrphansBtn.setAttribute(
              'title',
              modalState.busy
                ? copy.reclaimBookmarksBusy
                : (!canReclaimBackend ? copy.errBusyOrUnavailable : copy.pruneOrphanBookmarksTip)
            );
          } else {
            modalRefs.pruneOrphansBtn.removeAttribute('data-active');
            const bmOrphanTip = modalState.busy
              ? copy.reclaimBookmarksBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (bmOrphanUnavailable ? copy.pruneOrphanBookmarksUnavailableTip : copy.pruneOrphanBookmarksDisabledTip));
            modalRefs.pruneOrphansBtn.setAttribute('title', bmOrphanTip);
          }
        }
        if (modalRefs.clearCurrentBookmarksBtn) {
          const sdmCopy = resolveSafeDeleteModalCopy(resolveLangNow());
          const curCid = resolveActiveConversationIdNow();
          const curBmCount = curCid ? Math.max(0, Number(bmInfo?.bySession?.[curCid.toLowerCase()]?.count ?? bmInfo?.bySession?.[curCid]?.count) || 0) : 0;
          modalRefs.clearCurrentBookmarksBtn.textContent = sdmCopy.clearCurrentBookmarksBtn;
          modalRefs.clearCurrentBookmarksBtn.disabled = modalState.busy || !canReclaimBackend || curBmCount === 0;
        }
        if (modalRefs.clearAllBookmarksBtn) {
          const hasAnyBookmarks = bmCount > 0 || bmExists;
          if (!hasAnyBookmarks && modalState.clearBookmarksArmed) {
            resetClearBookmarksArm();
          }
          modalRefs.clearAllBookmarksBtn.disabled = modalState.busy || !canReclaimBackend || !hasAnyBookmarks;
          modalRefs.clearAllBookmarksBtn.textContent = modalState.clearBookmarksArmed
            ? copy.clearAllBookmarksConfirmBtn
            : copy.clearAllBookmarksBtn;
          if (modalState.clearBookmarksArmed) {
            modalRefs.clearAllBookmarksBtn.setAttribute('data-armed', 'true');
            modalRefs.clearAllBookmarksBtn.setAttribute('title', copy.clearAllBookmarksConfirmBtn);
          } else {
            modalRefs.clearAllBookmarksBtn.removeAttribute('data-armed');
            const bmClearTip = modalState.busy
              ? copy.reclaimBookmarksBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (hasAnyBookmarks ? copy.clearAllBookmarksTip : copy.clearAllBookmarksDisabledTip));
            modalRefs.clearAllBookmarksBtn.setAttribute('title', bmClearTip);
          }
        }
      }

      if (modalRefs.decorBar) {
        const ps = storageSnapshot.pluginStorage || null;
        const decInfo = ps && ps.sidebarDecorations ? ps.sidebarDecorations : null;
        const decCount = Math.max(0, Number(decInfo?.totalCount) || 0);
        const decBytes = Math.max(0, Number(decInfo?.bytes) || 0);
        const decExists = Boolean(decInfo?.exists);
        const decOrphanCount = Math.max(0, Number(decInfo?.orphanCount) || 0);
        const decOrphanBytes = Math.max(0, Number(decInfo?.orphanBytes) || 0);
        const decOrphanUnavailable = Boolean(decInfo?.orphanDetectionUnavailable);
        const canReclaimBackend = typeof options.onReclaimStorage === 'function';

        if (modalRefs.decorTitleSpan) modalRefs.decorTitleSpan.textContent = copy.decorBarLabel;
        if (modalRefs.decorMeta) {
          if (decOrphanCount > 0) {
            modalRefs.decorMeta.textContent = formatTemplate(copy.decorSummaryWithOrphans, {
              count: decCount,
              size: formatFullBytes(decBytes),
              orphans: decOrphanCount,
              orphanSize: formatFullBytes(decOrphanBytes)
            });
          } else if (decCount > 0) {
            modalRefs.decorMeta.textContent = formatTemplate(copy.decorSummaryClean, {
              count: decCount,
              size: formatFullBytes(decBytes)
            });
          } else {
            modalRefs.decorMeta.textContent = copy.decorSummaryEmpty;
          }
          modalRefs.decorMeta.setAttribute('title', modalRefs.decorMeta.textContent);
        }
        if (modalRefs.pruneOrphanDecorBtn) {
          const hasOrphanDecWork = !decOrphanUnavailable && decOrphanCount > 0;
          modalRefs.pruneOrphanDecorBtn.disabled = modalState.busy || !canReclaimBackend || !hasOrphanDecWork;
          modalRefs.pruneOrphanDecorBtn.textContent = decOrphanCount > 0
            ? formatTemplate(copy.pruneOrphanDecorBtn, { count: decOrphanCount })
            : copy.pruneOrphanDecorEmptyBtn;
          if (hasOrphanDecWork) {
            modalRefs.pruneOrphanDecorBtn.setAttribute('data-active', 'true');
            modalRefs.pruneOrphanDecorBtn.setAttribute(
              'title',
              modalState.busy
                ? copy.reclaimDecorBusy
                : (!canReclaimBackend ? copy.errBusyOrUnavailable : copy.pruneOrphanDecorTip)
            );
          } else {
            modalRefs.pruneOrphanDecorBtn.removeAttribute('data-active');
            const decOrphanTip = modalState.busy
              ? copy.reclaimDecorBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (decOrphanUnavailable ? copy.pruneOrphanDecorUnavailableTip : copy.pruneOrphanDecorDisabledTip));
            modalRefs.pruneOrphanDecorBtn.setAttribute('title', decOrphanTip);
          }
        }
        if (modalRefs.clearAllDecorBtn) {
          const hasAnyDecor = decCount > 0 || decExists;
          if (!hasAnyDecor && modalState.clearDecorArmed) {
            resetClearDecorArm();
          }
          modalRefs.clearAllDecorBtn.disabled = modalState.busy || !canReclaimBackend || !hasAnyDecor;
          modalRefs.clearAllDecorBtn.textContent = modalState.clearDecorArmed
            ? copy.clearAllDecorConfirmBtn
            : copy.clearAllDecorBtn;
          if (modalState.clearDecorArmed) {
            modalRefs.clearAllDecorBtn.setAttribute('data-armed', 'true');
            modalRefs.clearAllDecorBtn.setAttribute('title', copy.clearAllDecorConfirmBtn);
          } else {
            modalRefs.clearAllDecorBtn.removeAttribute('data-armed');
            const decClearTip = modalState.busy
              ? copy.reclaimDecorBusy
              : (!canReclaimBackend
                ? copy.errBusyOrUnavailable
                : (hasAnyDecor ? copy.clearAllDecorTip : copy.clearAllDecorDisabledTip));
            modalRefs.clearAllDecorBtn.setAttribute('title', decClearTip);
          }
        }
      }

      if (modalRefs.statusBar) {
        const sdmCopy = resolveSafeDeleteModalCopy(resolveLangNow());
        const stInfo = storageSnapshot.pluginStorage?.statuses || null;
        const stTotal = Math.max(0, Number(stInfo?.totalCount) || 0);
        const stManual = Math.max(0, Number(stInfo?.manualCount) || 0);
        const stAuto = Math.max(0, Number(stInfo?.autoCount) || 0);
        const stOrphans = Math.max(0, Number(stInfo?.orphanCount) || 0);
        const stBytes = Math.max(0, Number(stInfo?.bytes) || 0);
        const stOrphanUnavail = Boolean(stInfo?.orphanDetectionUnavailable);
        const canReclaimBackend = typeof options.onReclaimStorage === 'function';
        const curCid = resolveActiveConversationIdNow();
        const curHasStatus = Boolean(curCid && (stInfo?.bySession?.[curCid.toLowerCase()] || stInfo?.bySession?.[curCid]));

        if (modalRefs.statusTitleSpan) modalRefs.statusTitleSpan.textContent = sdmCopy.statusCardTitle;
        if (modalRefs.statusMeta) {
          modalRefs.statusMeta.textContent = `${stTotal} (${stManual} / ${stAuto}) · ${stOrphans} · ${formatFullBytes(stBytes)}`;
        }
        if (modalRefs.clearCurrentStatusBtn) {
          modalRefs.clearCurrentStatusBtn.textContent = sdmCopy.clearCurrentStatusBtn;
          modalRefs.clearCurrentStatusBtn.disabled = modalState.busy || !canReclaimBackend || !curHasStatus;
        }
        if (modalRefs.pruneOrphanStatusBtn) {
          modalRefs.pruneOrphanStatusBtn.textContent = stOrphans > 0 ? `${sdmCopy.pruneOrphanStatusBtn} (${stOrphans})` : sdmCopy.pruneOrphanStatusBtn;
          modalRefs.pruneOrphanStatusBtn.disabled = modalState.busy || !canReclaimBackend || stOrphanUnavail || stOrphans === 0;
        }
        if (modalRefs.clearAllStatusBtn) {
          modalRefs.clearAllStatusBtn.textContent = sdmCopy.clearAllStatusBtn;
          modalRefs.clearAllStatusBtn.disabled = modalState.busy || !canReclaimBackend || stTotal === 0;
        }
      }

      if (modalRefs.retentionSection) {
        const sdmCopy = resolveSafeDeleteModalCopy(resolveLangNow());
        const ret = storageSnapshot.pluginStorage?.pluginStatsRetention || null;
        if (modalRefs.retentionTitleEl) modalRefs.retentionTitleEl.textContent = sdmCopy.retentionTitle;
        if (modalRefs.retentionReclaimBtn) modalRefs.retentionReclaimBtn.textContent = sdmCopy.retentionReclaimBtn;
        if (!modalState.selectedRetentionSubcats) {
          modalState.selectedRetentionSubcats = new Set();
        }
        if (modalRefs.retentionRowsWrap) {
          while (modalRefs.retentionRowsWrap.firstChild) modalRefs.retentionRowsWrap.removeChild(modalRefs.retentionRowsWrap.firstChild);
          const subMap = ret && ret.subcategories ? ret.subcategories : {};
          const subIds = ['legacyAccountPartitions', 'migratedLegacyLedgerJson', 'legacyRepairJsonBackups', 'expiredHostBackups', 'rebuildableCaches'];
          let anySelectedWithBytes = false;
          for (const subId of subIds) {
            const bucket = subMap[subId] || { fileCount: 0, bytes: 0, safetyLevel: 'safe', blockedReason: null };
            const row = doc.createElement('div');
            row.className = 'ag-scc-retention-row';
            row.setAttribute('data-retention-subcat', subId);
            const lbl = doc.createElement('label');
            const chk = doc.createElement('input');
            chk.type = 'checkbox';
            chk.className = 'ag-scc-retention-checkbox';
            chk.setAttribute('data-retention-check', subId);
            const hasFiles = (Number(bucket.fileCount) || 0) > 0 && !bucket.blockedReason;
            chk.disabled = modalState.busy || !hasFiles;
            chk.checked = hasFiles && modalState.selectedRetentionSubcats.has(subId);
            if (chk.checked) anySelectedWithBytes = true;
            chk.addEventListener('change', () => {
              if (chk.checked) modalState.selectedRetentionSubcats.add(subId);
              else modalState.selectedRetentionSubcats.delete(subId);
              if (modalRefs.retentionReclaimBtn) {
                modalRefs.retentionReclaimBtn.disabled = modalState.busy || modalState.selectedRetentionSubcats.size === 0;
              }
            });
            const nameSpan = doc.createElement('span');
            nameSpan.textContent = sdmCopy.subcatLabels[subId] || subId;
            lbl.appendChild(chk);
            lbl.appendChild(nameSpan);
            const valSpan = doc.createElement('span');
            valSpan.textContent = bucket.blockedReason
              ? bucket.blockedReason
              : `${bucket.fileCount || 0} · ${formatFullBytes(bucket.bytes || 0)}`;
            row.appendChild(lbl);
            row.appendChild(valSpan);
            modalRefs.retentionRowsWrap.appendChild(row);
          }
          if (modalRefs.retentionReclaimBtn) {
            modalRefs.retentionReclaimBtn.disabled = modalState.busy || !anySelectedWithBytes;
          }
        }
        if (modalRefs.protectedCoreBar) {
          const coreList = Array.isArray(ret?.protectedCoreAssets) ? ret.protectedCoreAssets : [];
          const summaryStr = coreList.length > 0
            ? coreList.slice(0, 6).map((a) => `${a.label} (${formatFullBytes(a.bytes || 0)})`).join(' · ')
            : 'pricing_ledger_v1.sqlite · credentials_v1.vault · accounts_state_v1.json · base.asar';
          modalRefs.protectedCoreBar.textContent = `${sdmCopy.protectedCoreTitle}: ${summaryStr}`;
        }
      }

      const sortLabels = {
        time: modalState.sortBy === 'time'
          ? `${copy.sortByTime} (${modalState.sortDir === 'asc' ? copy.sortDirTimeAsc : copy.sortDirTimeDesc})`
          : copy.sortByTime,
        total: copy.sortByTotal,
        media: copy.sortByMedia,
        reclaimable: copy.sortByReclaimable
      };
      for (const [sortKey, sBtn] of modalRefs.sortButtons.entries()) {
        const isActive = modalState.sortBy === sortKey;
        sBtn.setAttribute('data-active', isActive ? 'true' : 'false');
        sBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        sBtn.textContent = sortLabels[sortKey];
      }
      if (modalRefs.sortDirBtn) {
        modalRefs.sortDirBtn.setAttribute('data-sort-dir', modalState.sortDir);
        modalRefs.sortDirBtn.setAttribute('aria-label', modalState.sortDir === 'asc' ? copy.sortDirAscTitle : copy.sortDirDescTitle);
        modalRefs.sortDirBtn.setAttribute('title', modalState.sortDir === 'asc' ? copy.sortDirAscTitle : copy.sortDirDescTitle);
        modalRefs.sortDirBtn.innerHTML = modalState.sortDir === 'asc' ? SVG_ICONS.arrowUp : SVG_ICONS.arrowDown;
      }

      if (modalRefs.ageButtons) {
        const ageLabels = {
          all: copy.filterAgeAll,
          '7d': copy.filterAge7d,
          '30d': copy.filterAge30d,
          '90d': copy.filterAge90d,
          archived: formatTemplate(copy.filterArchivedBox, { count: archivedSessionsCount })
        };
        for (const [aKey, aBtn] of modalRefs.ageButtons.entries()) {
          const isActive = modalState.ageFilter === aKey;
          aBtn.setAttribute('data-active', isActive ? 'true' : 'false');
          aBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
          aBtn.textContent = ageLabels[aKey] || aKey;
        }
      }
      if (modalRefs.protectRecentBtn) {
        modalRefs.protectRecentBtn.setAttribute('aria-checked', modalState.protectRecent7d ? 'true' : 'false');
        const pSpan = modalRefs.protectRecentBtn.querySelector('span');
        if (pSpan) pSpan.textContent = copy.protectRecentLabel;
      }

      if (modalRefs.searchInput.placeholder !== copy.searchPlaceholder) {
        modalRefs.searchInput.placeholder = copy.searchPlaceholder;
      }
      if (doc.activeElement === modalRefs.searchInput || searchComposing || searchPendingTrailing) {
        if (!searchComposing && !searchPendingTrailing) {
          modalState.searchQuery = String(modalRefs.searchInput.value || '');
        }
      } else if (modalRefs.searchInput.value !== modalState.searchQuery) {
        modalRefs.searchInput.value = modalState.searchQuery;
      }

      const nowMsForSel = Date.now();
      const reclaimableIds = storageSnapshot.sessions
        .filter((s) => (Number(s.reclaimableBytes) || 0) > 0 && !isSessionProtectedFromBatch(s, nowMsForSel))
        .map((s) => s.conversationId);
      const allReclaimableSelected = reclaimableIds.length > 0
        && reclaimableIds.every((id) => modalState.selectedIds.has(id));
      modalRefs.selectAllBtn.textContent = allReclaimableSelected ? copy.deselectAll : copy.selectAllReclaimable;

      modalRefs.feedbackBar.hidden = !modalState.feedbackText;
      modalRefs.fbMsg.textContent = modalState.feedbackText;

      if (modalState.lastTxId) {
        if (!modalRefs.undoBtn || modalRefs.undoBtn.isConnected === false) {
          const undoBtn = doc.createElement('button');
          undoBtn.type = 'button';
          undoBtn.id = 'ag-scc-undo-restore-btn';
          undoBtn.className = 'ag-scc-undo-btn';
          undoBtn.innerHTML = `${SVG_ICONS.undo}<span></span>`;
          undoBtn.addEventListener('click', () => {
            if (modalState.lastTxId) {
              handleRestoreTransaction(modalState.lastTxId);
            }
          });
          modalRefs.feedbackBar.appendChild(undoBtn);
          modalRefs.undoBtn = undoBtn;
        }
        modalRefs.undoBtn.disabled = modalState.busy;
        modalRefs.undoBtn.setAttribute('title', modalState.busy ? copy.restoringBusy : copy.undoRestoreBtn);
        const undoLabel = modalRefs.undoBtn.querySelector('span');
        if (undoLabel) undoLabel.textContent = copy.undoRestoreBtn;
      } else if (modalRefs.undoBtn) {
        try { modalRefs.undoBtn.remove(); } catch { }
        modalRefs.undoBtn = null;
      }

      const isLargeDataset = storageSnapshot.sessions.length > 80;
      if (modalState.activeTab === 'focus') {
        renderFocusSessionPanel();
        tabDirty.focus = false;
        if (!isLargeDataset && tabDirty.all) {
          renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
          tabDirty.all = false;
        }
      } else if (modalState.activeTab === 'all') {
        renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
        renderInspectorPane();
        tabDirty.all = false;
      } else if (modalState.activeTab === 'cache') {
        renderVaultCard();
        tabDirty.cache = false;
        if (!isLargeDataset && tabDirty.all) {
          renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
          tabDirty.all = false;
        }
      }
      if (!modalState.confirmModal && wasSearchFocused && modalRefs.searchInput && modalRefs.searchInput.isConnected !== false) {
        if (doc.activeElement !== modalRefs.searchInput) {
          try { modalRefs.searchInput.focus?.(); } catch { }
        }
        if (
          typeof prevSearchSelStart === 'number'
          && typeof prevSearchSelEnd === 'number'
          && (modalRefs.searchInput.selectionStart !== prevSearchSelStart || modalRefs.searchInput.selectionEnd !== prevSearchSelEnd)
          && typeof modalRefs.searchInput.setSelectionRange === 'function'
        ) {
          try { modalRefs.searchInput.setSelectionRange(prevSearchSelStart, prevSearchSelEnd); } catch { }
        }
      }
      renderConfirmOverlay();
    }

    function renderSessionDetailIntoContainer(container, sess, { isFocusTab = false } = {}) {
      if (!container || !doc) return;
      const copy = getCopy();
      while (container.firstChild) container.removeChild(container.firstChild);

      if (!sess) {
        const empty = doc.createElement('div');
        empty.className = 'ag-scc-empty';
        empty.textContent = isFocusTab ? copy.focusNoSessionHint : copy.inspectorSelectHint;
        container.appendChild(empty);
        return;
      }

      const meta = resolveSessionDisplayMeta(sess);
      const cid = meta.cid;
      const activeCid = resolveActiveConversationIdNow();
      const isCurrent = Boolean(activeCid && activeCid.toLowerCase() === cid.toLowerCase());
      const { rank: rankIdx, total: rankedTotal } = getSessionSizeRank(cid);
      const pcts = computeCategoryPercentages(sess);
      const canReclaimBackend = typeof options.onReclaimStorage === 'function';

      const idCard = doc.createElement('div');
      idCard.className = 'ag-scc-card';

      const idHead = doc.createElement('div');
      idHead.className = 'ag-scc-card-head';
      const titleEl = doc.createElement('div');
      titleEl.className = 'ag-scc-focus-title';
      titleEl.setAttribute('data-testid', isFocusTab ? 'ag-scc-focus-title' : 'ag-scc-inspector-title');
      titleEl.textContent = meta.title;
      idHead.appendChild(titleEl);

      const headBtns = doc.createElement('div');
      headBtns.className = 'ag-scc-action-row';
      if (isFocusTab) {
        const toGlobalBtn = doc.createElement('button');
        toGlobalBtn.type = 'button';
        toGlobalBtn.id = 'ag-scc-focus-switch-all-btn';
        toGlobalBtn.className = 'ag-scc-chip-btn';
        toGlobalBtn.textContent = copy.switchToGlobalBtn;
        toGlobalBtn.addEventListener('click', () => {
          modalState.activeTab = 'all';
          modalState.inspectedSessionId = cid;
          renderCleanupModalContents();
        });
        headBtns.appendChild(toGlobalBtn);
      }
      if (typeof options.onOpenConversation === 'function') {
        const openConvBtn = doc.createElement('button');
        openConvBtn.type = 'button';
        openConvBtn.className = 'ag-scc-chip-btn';
        openConvBtn.innerHTML = SVG_ICONS.external;
        { const sp = doc.createElement('span'); sp.textContent = copy.focusOpenConvBtn; openConvBtn.appendChild(sp); }
        openConvBtn.addEventListener('click', () => {
          try { options.onOpenConversation(cid); } catch { }
        });
        headBtns.appendChild(openConvBtn);
      }
      idHead.appendChild(headBtns);
      idCard.appendChild(idHead);

      const metaRow = doc.createElement('div');
      metaRow.className = 'ag-scc-focus-meta-row';
      const addBadge = (txt, tone = '') => {
        const b = doc.createElement('span');
        b.className = 'ag-scc-badge';
        if (tone) b.setAttribute('data-tone', tone);
        b.textContent = txt;
        metaRow.appendChild(b);
      };
      if (isCurrent) addBadge(copy.currentSessionBadge, 'accent');
      if (meta.archived) addBadge(copy.archivedBadge, 'amber');
      if (meta.pinned) addBadge(copy.pinnedBadge, 'accent');
      if (meta.isRunning) addBadge(copy.runningBadge, 'danger');
      if (meta.isPromptFallback) addBadge(copy.promptFallbackBadge);
      if (meta.workspaceLabel) addBadge(meta.workspaceLabel);
      addBadge(formatRelativeAgeText(meta.updatedAtMs, copy));
      if (rankIdx >= 0) {
        addBadge(formatTemplate(copy.rankLabel, { rank: rankIdx + 1, total: rankedTotal }));
      }
      idCard.appendChild(metaRow);

      const bar = doc.createElement('div');
      bar.className = 'ag-st-seg-bar';
      bar.style.height = '10px';
      bar.style.marginBottom = '4px';
      renderSegmentedBarParts(doc, bar, sess);
      const readout = doc.createElement('div');
      readout.className = 'ag-scc-seg-readout';
      readout.textContent = `${formatFullBytes(sess.totalBytes)} · ${formatTemplate(copy.filesCount, { count: Number(sess.fileCount) || 0 })}`;
      const catBoxes = new Map();
      const catDefs = [
        ['transcript', copy.catTranscript, Number(sess.transcriptBytes) || 0, pcts.transcriptPct],
        ['media', copy.catMedia, Number(sess.mediaBytes) || 0, pcts.mediaPct],
        ['temp', copy.catTemp, Number(sess.tempSystemBytes) || 0, pcts.tempPct],
        ['artifact', copy.catArtifact, Number(sess.artifactOtherBytes) || 0, pcts.artifactPct]
      ];
      for (const seg of Array.from(bar.children || [])) {
        const cat = seg.getAttribute?.('data-cat');
        const hit = catDefs.find((d) => d[0] === cat);
        if (!hit) continue;
        seg.setAttribute('data-interactive', 'true');
        seg.addEventListener('mouseenter', () => {
          readout.textContent = `${hit[1]}: ${formatFullBytes(hit[2])} (${hit[3]}%)`;
          for (const [k, box] of catBoxes.entries()) {
            box.setAttribute('data-highlighted', k === cat ? 'true' : 'false');
          }
        });
        seg.addEventListener('mouseleave', () => {
          readout.textContent = `${formatFullBytes(sess.totalBytes)} · ${formatTemplate(copy.filesCount, { count: Number(sess.fileCount) || 0 })}`;
          for (const box of catBoxes.values()) box.removeAttribute('data-highlighted');
        });
      }
      idCard.appendChild(bar);
      idCard.appendChild(readout);

      const catGrid = doc.createElement('div');
      catGrid.className = 'ag-scc-cat-grid';
      if (!isFocusTab) catGrid.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))';
      for (const [cat, label, bytes, pct] of catDefs) {
        const box = doc.createElement('div');
        box.className = 'ag-scc-cat-box';
        const top = doc.createElement('div');
        top.className = 'ag-scc-cat-box-top';
        const dot = doc.createElement('span');
        dot.className = 'ag-st-dot';
        dot.setAttribute('data-cat', cat);
        const lb = doc.createElement('span');
        lb.textContent = label;
        top.appendChild(dot);
        top.appendChild(lb);
        const vl = doc.createElement('div');
        vl.className = 'ag-scc-cat-box-val';
        vl.textContent = formatFullBytes(bytes);
        const pc = doc.createElement('div');
        pc.className = 'ag-scc-cat-box-pct';
        pc.textContent = `${pct}%`;
        box.appendChild(top);
        box.appendChild(vl);
        box.appendChild(pc);
        catGrid.appendChild(box);
        catBoxes.set(cat, box);
      }
      idCard.appendChild(catGrid);
      container.appendChild(idCard);

      const rb = sess.reclaimBreakdown && typeof sess.reclaimBreakdown === 'object' ? sess.reclaimBreakdown : null;
      const reclaimBytes = Math.max(0, Number(sess.reclaimableBytes) || 0);
      let anyBreakdownRow = false;
      let rbListEl = null;
      if (rb) {
        const rbList = doc.createElement('div');
        rbList.className = 'ag-scc-breakdown-list';
        const kindPairs = [
          ['step_output', copy.reclaimKindStepOutput],
          ['task_log', copy.reclaimKindTaskLog],
          ['scratch', copy.reclaimKindScratch],
          ['system_temp', copy.reclaimKindSystemTemp]
        ];
        for (const [k, kLabel] of kindPairs) {
          const item = rb[k];
          if (!item || (Number(item.count) <= 0 && Number(item.bytes) <= 0)) continue;
          anyBreakdownRow = true;
          const r = doc.createElement('div');
          r.className = 'ag-scc-breakdown-row';
          const n = doc.createElement('span');
          n.textContent = kLabel;
          const v = doc.createElement('span');
          v.className = 'ag-scc-row-size';
          v.textContent = formatTemplate(copy.reclaimKindCountSize, {
            count: Number(item.count) || 0,
            size: formatFullBytes(Number(item.bytes) || 0)
          });
          r.appendChild(n);
          r.appendChild(v);
          rbList.appendChild(r);
        }
        if (anyBreakdownRow) rbListEl = rbList;
      }

      const compactEmptyL1 = Boolean(isFocusTab && reclaimBytes <= 0 && !anyBreakdownRow);
      const l1Card = doc.createElement('div');
      l1Card.className = compactEmptyL1 ? 'ag-scc-card ag-scc-card-inline' : 'ag-scc-card';
      const l1Head = doc.createElement('div');
      l1Head.className = compactEmptyL1 ? 'ag-scc-card-inline-left' : 'ag-scc-card-head';
      const l1Title = doc.createElement('span');
      l1Title.className = 'ag-scc-card-title';
      l1Title.innerHTML = SVG_ICONS.cleanup;
      {
        const sp = doc.createElement('span');
        sp.textContent = copy.focusReclaimCardTitle;
        l1Title.appendChild(sp);
      }
      l1Head.appendChild(l1Title);
      l1Card.appendChild(l1Head);
      if (rbListEl) l1Card.appendChild(rbListEl);

      const l1Actions = doc.createElement('div');
      l1Actions.className = 'ag-scc-action-row';
      const l1Btn = doc.createElement('button');
      l1Btn.type = 'button';
      if (isFocusTab) l1Btn.id = 'ag-scc-focus-reclaim-btn';
      l1Btn.className = 'ag-scc-primary-btn';
      l1Btn.style.width = 'auto';
      if (!compactEmptyL1) l1Btn.style.flex = '1 1 200px';
      l1Btn.disabled = modalState.busy || !canReclaimBackend || reclaimBytes <= 0;
      l1Btn.innerHTML = SVG_ICONS.cleanup;
      {
        const sp = doc.createElement('span');
        sp.textContent = reclaimBytes > 0
          ? formatTemplate(copy.focusReclaimActionBtn, { size: formatFullBytes(reclaimBytes) })
          : copy.focusReclaimNoneBtn;
        l1Btn.appendChild(sp);
      }
      l1Btn.addEventListener('click', () => {
        void handleExecuteReclaimForIds([cid]);
      });
      l1Actions.appendChild(l1Btn);

      const openDirBtn = doc.createElement('button');
      openDirBtn.type = 'button';
      if (isFocusTab) openDirBtn.id = 'ag-scc-focus-open-dir-btn';
      openDirBtn.className = 'ag-scc-secondary-btn';
      openDirBtn.disabled = modalState.busy || !canReclaimBackend;
      openDirBtn.innerHTML = SVG_ICONS.folder;
      { const sp = doc.createElement('span'); sp.textContent = copy.focusOpenDirBtn; openDirBtn.appendChild(sp); }
      openDirBtn.addEventListener('click', () => {
        void handleOpenSessionDir(cid);
      });
      l1Actions.appendChild(openDirBtn);
      l1Card.appendChild(l1Actions);
      container.appendChild(l1Card);

      const compCard = doc.createElement('div');
      compCard.className = 'ag-scc-card';
      const compHead = doc.createElement('div');
      compHead.className = 'ag-scc-card-head';
      const compTitle = doc.createElement('span');
      compTitle.className = 'ag-scc-card-title';
      compTitle.innerHTML = SVG_ICONS.draft;
      { const sp = doc.createElement('span'); sp.textContent = copy.focusCompanionCardTitle; compTitle.appendChild(sp); }
      compHead.appendChild(compTitle);
      compCard.appendChild(compHead);

      const dCount = Math.max(0, Number(sess.draftCount) || 0);
      const dBytes = Math.max(0, Number(sess.draftBytes) || 0);
      const hasDraft = dCount > 0 || dBytes > 0;
      const draftRow = doc.createElement('div');
      draftRow.className = 'ag-scc-companion-row';
      const draftInfo = doc.createElement('div');
      draftInfo.className = 'ag-scc-companion-info';
      const draftTitleLine = doc.createElement('div');
      draftTitleLine.className = 'ag-scc-companion-title';
      draftTitleLine.textContent = hasDraft
        ? `${copy.focusDraftRowLabel} · ${formatFullBytes(dBytes)}`
        : copy.focusDraftRowLabel;
      const draftDesc = doc.createElement('div');
      draftDesc.className = 'ag-scc-preview-text';
      draftDesc.textContent = hasDraft
        ? (sess.draftPreview || formatTemplate(copy.rowDraftPill, { size: formatFullBytes(dBytes) }))
        : copy.focusDraftEmpty;
      draftInfo.appendChild(draftTitleLine);
      draftInfo.appendChild(draftDesc);
      const clearDraftBtn = doc.createElement('button');
      clearDraftBtn.type = 'button';
      if (isFocusTab) clearDraftBtn.id = 'ag-scc-focus-clear-draft-btn';
      clearDraftBtn.className = 'ag-scc-chip-btn';
      clearDraftBtn.disabled = modalState.busy || !canReclaimBackend || !hasDraft;
      clearDraftBtn.textContent = copy.focusClearDraftBtn;
      clearDraftBtn.addEventListener('click', () => {
        const ownedScopes = (Array.isArray(sess.draftScopeKeys) ? sess.draftScopeKeys : []).filter(Boolean);
        void handleReclaimDrafts('sessions', {
          conversationIds: [cid],
          scopeKeys: ownedScopes.length ? ownedScopes : [cid],
          isCurrentSession: isCurrent
        });
      });
      draftRow.appendChild(draftInfo);
      draftRow.appendChild(clearDraftBtn);
      compCard.appendChild(draftRow);

      const bmCount = Math.max(0, Number(sess.bookmarkCount) || 0);
      const bmBytes = Math.max(0, Number(sess.bookmarkBytes) || 0);
      const hasBm = bmCount > 0;
      const bmRow = doc.createElement('div');
      bmRow.className = 'ag-scc-companion-row';
      const bmInfo = doc.createElement('div');
      bmInfo.className = 'ag-scc-companion-info';
      const bmTitleLine = doc.createElement('div');
      bmTitleLine.className = 'ag-scc-companion-title';
      bmTitleLine.textContent = hasBm
        ? `${copy.focusBookmarkRowLabel} · ${bmCount} (${formatFullBytes(bmBytes)})`
        : copy.focusBookmarkRowLabel;
      bmInfo.appendChild(bmTitleLine);
      if (hasBm && Array.isArray(sess.bookmarksPreview) && sess.bookmarksPreview.length > 0) {
        const det = doc.createElement('details');
        det.className = 'ag-scc-bm-details';
        const sum = doc.createElement('summary');
        sum.textContent = formatTemplate(copy.focusBookmarkExpand, { count: sess.bookmarksPreview.length });
        det.appendChild(sum);
        const ul = doc.createElement('ul');
        ul.className = 'ag-scc-bm-snippet-list';
        for (const item of sess.bookmarksPreview) {
          const li = doc.createElement('li');
          li.textContent = item.snippet || item.id || cid;
          ul.appendChild(li);
        }
        det.appendChild(ul);
        bmInfo.appendChild(det);
      } else {
        const bmDesc = doc.createElement('div');
        bmDesc.className = 'ag-scc-preview-text';
        bmDesc.textContent = hasBm
          ? formatTemplate(copy.popoverBookmarkVal, { count: bmCount, size: formatFullBytes(bmBytes) })
          : copy.focusBookmarkEmpty;
        bmInfo.appendChild(bmDesc);
      }
      const clearBmBtn = doc.createElement('button');
      clearBmBtn.type = 'button';
      if (isFocusTab) clearBmBtn.id = 'ag-scc-focus-clear-bookmarks-btn';
      clearBmBtn.className = 'ag-scc-chip-btn';
      clearBmBtn.disabled = modalState.busy || !canReclaimBackend || !hasBm;
      clearBmBtn.textContent = copy.focusClearBookmarkBtn;
      clearBmBtn.addEventListener('click', () => {
        void handleReclaimBookmarks('sessions', { conversationIds: [cid] });
      });
      bmRow.appendChild(bmInfo);
      bmRow.appendChild(clearBmBtn);
      compCard.appendChild(bmRow);
      container.appendChild(compCard);

      const lifeCard = doc.createElement('div');
      lifeCard.className = isFocusTab ? 'ag-scc-card ag-scc-card-inline' : 'ag-scc-card';
      const lifeHead = doc.createElement('div');
      lifeHead.className = isFocusTab ? 'ag-scc-card-inline-left' : 'ag-scc-card-head';
      const lifeTitle = doc.createElement('span');
      lifeTitle.className = 'ag-scc-card-title';
      lifeTitle.innerHTML = SVG_ICONS.archive;
      { const sp = doc.createElement('span'); sp.textContent = copy.focusLifecycleTitle; lifeTitle.appendChild(sp); }
      lifeHead.appendChild(lifeTitle);
      lifeCard.appendChild(lifeHead);

      const lifeActions = doc.createElement('div');
      lifeActions.className = 'ag-scc-action-row';
      const archBtn = doc.createElement('button');
      archBtn.type = 'button';
      if (isFocusTab) archBtn.id = 'ag-scc-focus-archive-btn';
      archBtn.className = 'ag-scc-secondary-btn';
      archBtn.disabled = modalState.busy || !canReclaimBackend;
      archBtn.innerHTML = meta.archived ? SVG_ICONS.unarchive : SVG_ICONS.archive;
      { const sp = doc.createElement('span'); sp.textContent = meta.archived ? copy.actionUnarchiveBtn : copy.actionArchiveBtn; archBtn.appendChild(sp); }
      archBtn.addEventListener('click', () => {
        if (meta.archived) {
          void handleExecuteArchiveSessions([cid], false, false);
        } else {
          openArchiveConfirmModal([cid]);
        }
      });

      const delBtn = doc.createElement('button');
      delBtn.type = 'button';
      if (isFocusTab) delBtn.id = 'ag-scc-focus-delete-btn';
      delBtn.className = 'ag-scc-secondary-btn';
      delBtn.setAttribute('data-tone', 'danger');
      delBtn.disabled = modalState.busy || !canReclaimBackend;
      delBtn.innerHTML = SVG_ICONS.cleanup;
      { const sp = doc.createElement('span'); sp.textContent = copy.actionDeleteBtn; delBtn.appendChild(sp); }
      delBtn.addEventListener('click', () => {
        void openDeleteConfirmModal([cid]);
      });

      lifeActions.appendChild(archBtn);
      lifeActions.appendChild(delBtn);
      lifeCard.appendChild(lifeActions);
      container.appendChild(lifeCard);
    }

    function renderFocusSessionPanel() {
      if (!modalRefs?.focusScroll) return;
      const targetCid = modalState.focusedSessionId || resolveActiveConversationIdNow();
      const sess = targetCid ? findSessionStatsById(targetCid) : null;
      renderSessionDetailIntoContainer(modalRefs.focusScroll, sess, { isFocusTab: true });
    }

    function renderInspectorPane() {
      if (!modalRefs?.inspectorPane) return;
      const targetCid = modalState.inspectedSessionId || modalState.focusedSessionId || resolveActiveConversationIdNow();
      const sess = targetCid ? findSessionStatsById(targetCid) : null;
      renderSessionDetailIntoContainer(modalRefs.inspectorPane, sess, { isFocusTab: false });
    }

    function renderVaultCard() {
      if (!modalRefs?.vaultList || !modalRefs?.vaultMeta) return;
      const copy = getCopy();
      const ps = storageSnapshot.pluginStorage || null;
      const vaultBytes = Math.max(0, Number(ps?.vaultBytes) || 0);
      const txs = Array.isArray(modalState.vaultTransactions) ? modalState.vaultTransactions : [];
      const restorableTxs = txs.filter((tx) => tx && tx.restorable !== false);
      const canReclaimBackend = typeof options.onReclaimStorage === 'function';

      if (modalRefs.vaultTitleSpan) modalRefs.vaultTitleSpan.textContent = copy.vaultCardTitle;
      modalRefs.vaultMeta.textContent = (vaultBytes > 0 || restorableTxs.length > 0)
        ? formatTemplate(copy.vaultSummaryText, { size: formatFullBytes(vaultBytes), count: restorableTxs.length })
        : copy.vaultEmptyText;

      if (modalRefs.vaultEmptyBtn) {
        const hasVaultData = vaultBytes > 0 || txs.length > 0;
        if (!hasVaultData && modalState.emptyVaultArmed) resetEmptyVaultArm();
        modalRefs.vaultEmptyBtn.disabled = modalState.busy || !canReclaimBackend || !hasVaultData;
        modalRefs.vaultEmptyBtn.textContent = modalState.emptyVaultArmed ? copy.vaultEmptyAllConfirmBtn : copy.vaultEmptyAllBtn;
        if (modalState.emptyVaultArmed) modalRefs.vaultEmptyBtn.setAttribute('data-armed', 'true');
        else modalRefs.vaultEmptyBtn.removeAttribute('data-armed');
      }

      while (modalRefs.vaultList.firstChild) modalRefs.vaultList.removeChild(modalRefs.vaultList.firstChild);
      for (const tx of restorableTxs.slice(0, 12)) {
        const row = doc.createElement('div');
        row.className = 'ag-scc-vault-tx-row';
        const info = doc.createElement('span');
        const kindTag = tx.txKind === 'session_delete' && Number(tx.sessionCount) > 0
          ? `[${tx.sessionCount}s] `
          : '';
        info.textContent = `${kindTag}${tx.txId} · ${formatFullBytes(tx.totalReclaimedBytes || 0)} (${formatRelativeAgeText(tx.createdAt, copy)})`;
        const rBtn = doc.createElement('button');
        rBtn.type = 'button';
        rBtn.className = 'ag-scc-chip-btn';
        rBtn.disabled = modalState.busy;
        rBtn.textContent = copy.vaultRestoreItemBtn;
        rBtn.addEventListener('click', () => {
          void handleRestoreTransaction(tx.txId, {
            txKind: tx.txKind === 'session_delete' ? 'session_delete' : 'reclaim',
            draftReclaimTxId: String(tx.draftReclaimTxId || ''),
            bookmarkReclaimTxId: String(tx.bookmarkReclaimTxId || ''),
            fromVaultTab: true
          });
        });
        row.appendChild(info);
        row.appendChild(rBtn);
        modalRefs.vaultList.appendChild(row);
      }
    }

    function renderConfirmOverlay() {
      const overlay = modalRefs?.confirmOverlay;
      if (!overlay || !doc) return;
      const cm = modalState.confirmModal;
      if (!cm) {
        const wasOpen = confirmOverlayWasOpen;
        confirmOverlayWasOpen = false;
        overlay.hidden = true;
        while (overlay.firstChild) overlay.removeChild(overlay.firstChild);
        if (wasOpen && confirmReturnFocusEl) {
          const retEl = confirmReturnFocusEl;
          confirmReturnFocusEl = null;
          restoreFocusSafely(retEl, modalRefs?.closeBtn || null);
        }
        return;
      }
      const justOpened = !confirmOverlayWasOpen;
      if (justOpened) {
        const curActive = doc.activeElement;
        if (curActive && curActive !== doc.body && !(typeof overlay.contains === 'function' && overlay.contains(curActive))) {
          confirmReturnFocusEl = curActive;
        }
        confirmOverlayWasOpen = true;
      }
      const copy = getCopy();
      overlay.hidden = false;
      while (overlay.firstChild) overlay.removeChild(overlay.firstChild);

      const card = doc.createElement('div');
      card.className = 'ag-scc-confirm-card';
      card.setAttribute('data-native-scrollbar', 'true');
      card.setAttribute('role', 'alertdialog');
      card.setAttribute('aria-modal', 'true');
      card.setAttribute('tabindex', '-1');
      card.addEventListener('click', (ev) => ev?.stopPropagation?.());

      const head = doc.createElement('div');
      head.className = 'ag-scc-card-title';
      head.innerHTML = cm.kind === 'delete' ? SVG_ICONS.alert : SVG_ICONS.archive;
      { const sp = doc.createElement('span'); sp.textContent = cm.kind === 'delete' ? copy.confirmDeleteTitle : copy.confirmArchiveTitle; head.appendChild(sp); }
      card.appendChild(head);

      if (cm.kind === 'archive') {
        const ids = cm.sessionIds || [];
        const totalReclaim = ids.reduce((acc, id) => acc + Math.max(0, Number(findSessionStatsById(id)?.reclaimableBytes) || 0), 0);
        const desc = doc.createElement('div');
        desc.className = 'ag-scc-preview-text';
        desc.textContent = formatTemplate(copy.confirmArchiveDesc, { count: ids.length });
        card.appendChild(desc);

        const list = doc.createElement('div');
        list.className = 'ag-scc-confirm-list';
        list.setAttribute('data-native-scrollbar', 'true');
        for (const id of ids.slice(0, 12)) {
          const s = findSessionStatsById(id) || { conversationId: id };
          const m = resolveSessionDisplayMeta(s);
          const item = doc.createElement('div');
          item.textContent = `${m.title} (${formatFullBytes(s.totalBytes || 0)})`;
          list.appendChild(item);
        }
        card.appendChild(list);

        if (totalReclaim > 0) {
          const slimLabel = doc.createElement('label');
          slimLabel.className = 'ag-scc-confirm-mode-label';
          const slimCheck = doc.createElement('input');
          slimCheck.type = 'checkbox';
          slimCheck.id = 'ag-scc-confirm-archive-slim';
          slimCheck.checked = Boolean(cm.slimTemp);
          slimCheck.addEventListener('change', () => {
            cm.slimTemp = Boolean(slimCheck.checked);
          });
          const slimTxt = doc.createElement('span');
          slimTxt.textContent = formatTemplate(copy.confirmArchiveSlimCheck, { size: formatFullBytes(totalReclaim) });
          slimLabel.appendChild(slimCheck);
          slimLabel.appendChild(slimTxt);
          card.appendChild(slimLabel);
        }

        const actions = doc.createElement('div');
        actions.className = 'ag-scc-confirm-actions';
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.id = 'ag-scc-confirm-cancel-btn';
        cancelBtn.className = 'ag-scc-secondary-btn';
        cancelBtn.textContent = copy.confirmCancelBtn;
        cancelBtn.addEventListener('click', () => {
          closeConfirmModalSafely({ restoreFocus: true });
          renderCleanupModalContents();
        });
        const submitBtn = doc.createElement('button');
        submitBtn.type = 'button';
        submitBtn.id = 'ag-scc-confirm-submit-btn';
        submitBtn.className = 'ag-scc-primary-btn';
        submitBtn.style.width = 'auto';
        submitBtn.disabled = modalState.busy;
        submitBtn.textContent = copy.confirmArchiveSubmitBtn;
        submitBtn.addEventListener('click', () => {
          const slim = Boolean(cm.slimTemp);
          closeConfirmModalSafely({ restoreFocus: false });
          void handleExecuteArchiveSessions(ids, true, slim);
        });
        actions.appendChild(cancelBtn);
        actions.appendChild(submitBtn);
        card.appendChild(actions);
      } else if (cm.kind === 'delete') {
        const preview = cm.preview || {};
        const eligibleIds = Array.isArray(preview.eligibleIds) ? preview.eligibleIds : [];
        const blockedIds = Array.isArray(preview.blockedRunningIds) ? preview.blockedRunningIds : [];
        const activeCid = resolveActiveConversationIdNow();
        const includesActive = Boolean(activeCid && eligibleIds.some((id) => id.toLowerCase() === activeCid.toLowerCase()));
        const confirmNowMs = Date.now();
        const protectedEligibleIds = modalState.protectRecent7d
          ? eligibleIds.filter((id) => {
              const targetSess = findSessionStatsById(id)
                || (Array.isArray(preview.frozenTargets) ? preview.frozenTargets.find((x) => x && x.conversationId === id) : null);
              return Boolean(targetSess && isSessionProtectedFromBatch(targetSess, confirmNowMs));
            })
          : [];
        const needsShieldOverride = protectedEligibleIds.length > 0;

        if (blockedIds.length > 0) {
          const runWarn = doc.createElement('div');
          runWarn.className = 'ag-scc-confirm-notice';
          runWarn.setAttribute('data-tone', 'danger');
          runWarn.textContent = formatTemplate(copy.confirmDeleteRunningWarn, { count: blockedIds.length });
          card.appendChild(runWarn);
        }
        if (includesActive) {
          const actWarn = doc.createElement('div');
          actWarn.className = 'ag-scc-confirm-notice';
          actWarn.setAttribute('data-tone', 'warn');
          actWarn.textContent = copy.confirmDeleteActiveWarn;
          card.appendChild(actWarn);
        }
        if (needsShieldOverride) {
          const shieldWarn = doc.createElement('div');
          shieldWarn.id = 'ag-scc-confirm-shield-warn';
          shieldWarn.className = 'ag-scc-confirm-notice';
          shieldWarn.setAttribute('data-tone', 'warn');
          shieldWarn.textContent = `${copy.protectRecentLabel} (${protectedEligibleIds.length})`;
          card.appendChild(shieldWarn);
        }

        const tokenRow = doc.createElement('div');
        tokenRow.className = 'ag-scc-preview-text';
        tokenRow.textContent = `${copy.confirmDeleteTokenLabel}: #${preview.tokenDigest || 'locked'}`;
        card.appendChild(tokenRow);

        const list = doc.createElement('div');
        list.className = 'ag-scc-confirm-list';
        list.setAttribute('data-native-scrollbar', 'true');
        for (const t of (Array.isArray(preview.frozenTargets) ? preview.frozenTargets : []).slice(0, 12)) {
          const m = resolveSessionDisplayMeta(findSessionStatsById(t.conversationId) || t);
          const item = doc.createElement('div');
          item.textContent = `${m.title} · ${formatFullBytes(t.totalBytes || 0)}${t.isRunning ? ` [${copy.runningBadge}]` : ''}`;
          list.appendChild(item);
        }
        card.appendChild(list);

        const cascadeBox = doc.createElement('div');
        cascadeBox.className = 'ag-scc-preview-text';
        cascadeBox.textContent = `${copy.confirmDeleteCascadeTitle} ${formatTemplate(copy.confirmDeleteCascadeItems, {
          drafts: Number(preview.draftCount) || 0,
          bookmarks: Number(preview.bookmarkCount) || 0
        })}`;
        card.appendChild(cascadeBox);

        const mkRadio = (val, labelText) => {
          const lb = doc.createElement('label');
          lb.className = 'ag-scc-confirm-mode-label';
          const inp = doc.createElement('input');
          inp.type = 'radio';
          inp.name = 'ag-scc-delete-mode';
          inp.value = val;
          inp.checked = cm.mode === val;
          inp.addEventListener('change', () => {
            cm.mode = val;
            renderConfirmOverlay();
          });
          const sp = doc.createElement('span');
          sp.textContent = labelText;
          lb.appendChild(inp);
          lb.appendChild(sp);
          return lb;
        };
        card.appendChild(mkRadio('vault', copy.confirmDeleteModeVault));
        card.appendChild(mkRadio('permanent', copy.confirmDeleteModePermanent));

        let submitBtn = null;
        const canSubmitDeleteNow = () => {
          const phraseOk = cm.mode !== 'permanent' || String(cm.phrase || '').trim().toUpperCase() === 'DELETE';
          const shieldOk = !needsShieldOverride || cm.overrideProtection === true;
          return !modalState.busy && eligibleIds.length > 0 && phraseOk && shieldOk;
        };
        if (needsShieldOverride) {
          const shieldLabel = doc.createElement('label');
          shieldLabel.className = 'ag-scc-confirm-mode-label';
          const shieldCheck = doc.createElement('input');
          shieldCheck.type = 'checkbox';
          shieldCheck.id = 'ag-scc-confirm-override-protection';
          shieldCheck.checked = cm.overrideProtection === true;
          shieldCheck.addEventListener('change', () => {
            cm.overrideProtection = Boolean(shieldCheck.checked);
            if (submitBtn) submitBtn.disabled = !canSubmitDeleteNow();
          });
          const shieldTxt = doc.createElement('span');
          shieldTxt.textContent = `${copy.protectRecentLabel} · ${copy.actionDeleteBtn} (${protectedEligibleIds.length})`;
          shieldLabel.appendChild(shieldCheck);
          shieldLabel.appendChild(shieldTxt);
          card.appendChild(shieldLabel);
        }
        if (cm.mode === 'permanent') {
          const pLabel = doc.createElement('div');
          pLabel.className = 'ag-scc-preview-text';
          pLabel.textContent = copy.confirmDeletePhraseLabel;
          const pInput = doc.createElement('input');
          pInput.type = 'text';
          pInput.id = 'ag-scc-confirm-phrase-input';
          pInput.className = 'ag-scc-confirm-phrase-input';
          pInput.placeholder = 'DELETE';
          pInput.value = cm.phrase || '';
          pInput.addEventListener('input', () => {
            cm.phrase = String(pInput.value || '');
            if (submitBtn) {
              submitBtn.disabled = !canSubmitDeleteNow();
            }
          });
          card.appendChild(pLabel);
          card.appendChild(pInput);
        }

        const actions = doc.createElement('div');
        actions.className = 'ag-scc-confirm-actions';
        const cancelBtn = doc.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.id = 'ag-scc-confirm-cancel-btn';
        cancelBtn.className = 'ag-scc-secondary-btn';
        cancelBtn.textContent = copy.confirmCancelBtn;
        cancelBtn.addEventListener('click', () => {
          closeConfirmModalSafely({ restoreFocus: true });
          renderCleanupModalContents();
        });
        submitBtn = doc.createElement('button');
        submitBtn.type = 'button';
        submitBtn.id = 'ag-scc-confirm-submit-btn';
        submitBtn.className = 'ag-scc-secondary-btn';
        submitBtn.setAttribute('data-tone', 'danger');
        submitBtn.disabled = !canSubmitDeleteNow();
        submitBtn.textContent = cm.mode === 'permanent'
          ? formatTemplate(copy.confirmDeleteSubmitPermanent, { count: eligibleIds.length })
          : formatTemplate(copy.confirmDeleteSubmitVault, { count: eligibleIds.length });
        submitBtn.addEventListener('click', () => {
          const modeToken = cm.mode === 'permanent'
            ? (preview.permanentConfirmToken || preview.confirmToken)
            : (preview.vaultConfirmToken || preview.confirmToken);
          const execPayload = {
            eligibleIds,
            confirmToken: modeToken,
            mode: cm.mode,
            phrase: cm.phrase,
            blockedRunningIds: blockedIds,
            overrideProtection: Boolean(cm.overrideProtection)
          };
          closeConfirmModalSafely({ restoreFocus: false });
          void handleExecuteDeleteSessions(execPayload);
        });
        actions.appendChild(cancelBtn);
        actions.appendChild(submitBtn);
        card.appendChild(actions);
      }

      overlay.appendChild(card);
      if (justOpened || (cm.kind === 'delete' && cm.mode === 'permanent')) {
        const focusTarget = overlay.querySelector?.('#ag-scc-confirm-phrase-input')
          || overlay.querySelector?.('#ag-scc-confirm-cancel-btn')
          || card;
        try { focusTarget?.focus?.(); } catch { }
      }
    }

    function renderSessionListAndFooter(listContainer, selectedInfoEl, reclaimBtn, renderOpts = {}) {
      if (!listContainer || !doc) return;
      const ownsRenderHostScope = activeRenderDisplayMetaCache === null;
      if (ownsRenderHostScope) {
        activeRenderDisplayMetaCache = new Map();
        if (typeof options.resolveAllHostSessionMetaMap === 'function') {
          try {
            const m = options.resolveAllHostSessionMetaMap();
            if (m instanceof Map) activeRenderHostMetaMap = m;
          } catch { }
        }
      }
      try {
        renderSessionListAndFooterInner(listContainer, selectedInfoEl, reclaimBtn, renderOpts);
      } finally {
        if (ownsRenderHostScope) {
          activeRenderDisplayMetaCache = null;
          activeRenderHostMetaMap = null;
        }
      }
    }

    function renderSessionListAndFooterInner(listContainer, selectedInfoEl, reclaimBtn, renderOpts = {}) {
      if (!listContainer || !doc) return;
      const copy = getCopy();
      const activeCid = resolveActiveConversationIdNow();
      const nowMs = Date.now();

      const filterKey = [
        modalState.sortBy,
        modalState.sortDir,
        modalState.searchQuery,
        modalState.ageFilter,
        modalState.onlyHugeSessions ? '1' : '0',
        modalState.categoryFilter
      ].join('|');
      const fullSortKey = `${snapshotSeq}|${filterKey}`;
      if (cachedSortedListFilterKey && cachedSortedListFilterKey !== filterKey) {
        try { listContainer.scrollTop = 0; } catch { }
      }
      cachedSortedListFilterKey = filterKey;

      let sorted;
      if (renderOpts.fromScroll === true && cachedSortedSessions && cachedSortedListKey === fullSortKey) {
        sorted = cachedSortedSessions;
      } else {
        const enrichedSessions = storageSnapshot.sessions.map((s) => {
          const meta = resolveSessionDisplayMeta(s);
          return {
            ...s,
            archived: meta.archived,
            pinned: meta.pinned,
            workspaceLabel: meta.workspaceLabel || s.workspaceLabel || '',
            updatedAtMs: meta.updatedAtMs
          };
        });

        sorted = sortCleanupSessions(
          enrichedSessions,
          modalState.sortBy,
          modalState.searchQuery,
          {
            sortDir: modalState.sortDir,
            ageFilter: modalState.ageFilter,
            nowMs,
            onlyHuge: modalState.onlyHugeSessions,
            categoryFilter: modalState.categoryFilter,
            hugeThresholdBytes: LARGE_SESSION_WARN_BYTES,
            resolveTitle: (s) => resolveSessionDisplayMeta(s).title
          }
        );
        cachedSortedListKey = fullSortKey;
        cachedSortedSessions = sorted;
      }

      const existingRowMap = new Map();
      for (const ch of Array.from(listContainer.children || [])) {
        const rid = ch?.getAttribute?.('data-session-row-id');
        if (rid) existingRowMap.set(rid, ch);
      }

      if (sorted.length === 0) {
        if ((isManualRescanning || refreshInFlightPromise) && existingRowMap.size > 0 && !modalState.searchQuery && !modalState.onlyHugeSessions && !modalState.categoryFilter && modalState.ageFilter === 'all') {
          syncModalListSubtleState();
          updateFooterControls(selectedInfoEl, reclaimBtn);
          return;
        }
        while (listContainer.firstChild) {
          listContainer.removeChild(listContainer.firstChild);
        }
        const emptyEl = doc.createElement('div');
        emptyEl.className = 'ag-scc-empty';
        emptyEl.textContent = modalState.onlyHugeSessions && !modalState.searchQuery
          ? copy.emptyHugeSessions
          : copy.emptySessions;
        listContainer.appendChild(emptyEl);
      } else {
        for (const emp of Array.from(listContainer.querySelectorAll?.('.ag-scc-empty') || [])) {
          try { emp.remove(); } catch { listContainer.removeChild?.(emp); }
        }

        const useVirtualWindow = sorted.length > 80 && Number(listContainer.clientHeight) > 0;
        lastVirtualSorted = useVirtualWindow ? sorted : null;
        if (useVirtualWindow && listScrollEl !== listContainer && typeof listContainer.addEventListener === 'function') {
          detachListVirtualScroll();
          listScrollEl = listContainer;
          lastVirtualSorted = sorted;
          listScrollHandler = () => {
            if (disposed || !lastVirtualSorted || modalState.activeTab !== 'all') return;
            if (listScrollRafId !== null) return;
            const raf = (win && typeof win.requestAnimationFrame === 'function')
              ? win.requestAnimationFrame.bind(win)
              : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
            const run = () => {
              listScrollRafId = null;
              if (!disposed && modalRefs?.listContainer && modalState.activeTab === 'all') {
                renderSessionListAndFooter(modalRefs.listContainer, modalRefs.selectedInfoEl, modalRefs.reclaimBtn, { fromScroll: true });
              }
            };
            if (raf) listScrollRafId = raf(run);
            else run();
          };
          listContainer.addEventListener('scroll', listScrollHandler, { passive: true });
        }

        const VIRTUAL_ROW_EST_PX = 72;
        const VIRTUAL_OVERSCAN = 8;
        let sliceStart = 0;
        let sliceEnd = sorted.length;
        let topSpacerPx = 0;
        let bottomSpacerPx = 0;
        if (useVirtualWindow) {
          const viewH = Math.max(200, Number(listContainer.clientHeight) || 400);
          const visibleCount = Math.ceil(viewH / VIRTUAL_ROW_EST_PX) + VIRTUAL_OVERSCAN * 2;
          const maxScrollTop = Math.max(0, sorted.length * VIRTUAL_ROW_EST_PX - viewH);
          const rawScrollTop = Math.max(0, Number(listContainer.scrollTop) || 0);
          const clampedScrollTop = Math.min(rawScrollTop, maxScrollTop);
          if (clampedScrollTop !== rawScrollTop) {
            try { listContainer.scrollTop = clampedScrollTop; } catch { }
          }
          const maxStart = Math.max(0, sorted.length - Math.min(sorted.length, visibleCount));
          sliceStart = Math.min(maxStart, Math.max(0, Math.floor(clampedScrollTop / VIRTUAL_ROW_EST_PX) - VIRTUAL_OVERSCAN));
          sliceEnd = Math.min(sorted.length, sliceStart + visibleCount);
          topSpacerPx = sliceStart * VIRTUAL_ROW_EST_PX;
          bottomSpacerPx = Math.max(0, (sorted.length - sliceEnd) * VIRTUAL_ROW_EST_PX);
        }

        const ensureSpacer = (role, px) => {
          let sp = listContainer.querySelector?.(`[data-scc-virt-spacer="${role}"]`) || null;
          if (px <= 0) {
            if (sp) { try { sp.remove(); } catch { listContainer.removeChild?.(sp); } }
            return null;
          }
          if (!sp) {
            sp = doc.createElement('div');
            sp.setAttribute('data-scc-virt-spacer', role);
            sp.setAttribute('aria-hidden', 'true');
            sp.style.flexShrink = '0';
          }
          sp.style.height = `${px}px`;
          return sp;
        };

        const topSpacer = useVirtualWindow ? ensureSpacer('top', topSpacerPx) : ensureSpacer('top', 0);
        const wantedIds = new Set();
        let rowIdx = 0;
        if (topSpacer) {
          if (listContainer.children?.[0] !== topSpacer) {
            if (listContainer.firstChild && typeof listContainer.insertBefore === 'function') {
              listContainer.insertBefore(topSpacer, listContainer.firstChild);
            } else {
              listContainer.appendChild(topSpacer);
            }
          }
          rowIdx = 1;
        }
        const renderSlice = useVirtualWindow ? sorted.slice(sliceStart, sliceEnd) : sorted;
        for (const sess of renderSlice) {
          const cid = sess.conversationId;
          wantedIds.add(cid);
          const reclaimBytes = Math.max(0, Number(sess.reclaimableBytes) || 0);
          const totalBytes = Math.max(0, Number(sess.totalBytes) || 0);
          const isLarge = totalBytes >= LARGE_SESSION_WARN_BYTES;
          const meta = resolveSessionDisplayMeta(sess);
          const displayTitle = meta.title;
          const isCurrent = Boolean(activeCid && activeCid.toLowerCase() === cid.toLowerCase());
          const isInspected = modalState.inspectedSessionId === cid;

          let row = existingRowMap.get(cid) || null;
          if (!row) {
            row = doc.createElement('label');
            row.className = 'ag-scc-row';
            row.setAttribute('data-session-row-id', cid);

            const checkbox = doc.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'ag-scc-row-checkbox';
            checkbox.setAttribute('data-session-id', cid);
            checkbox.addEventListener('change', () => {
              if (checkbox.checked) modalState.selectedIds.add(cid);
              else modalState.selectedIds.delete(cid);
              if (modalRefs) {
                updateFooterControls(modalRefs.selectedInfoEl, modalRefs.reclaimBtn);
              } else {
                updateFooterControls(selectedInfoEl, reclaimBtn);
              }
            });
            row.appendChild(checkbox);

            const main = doc.createElement('div');
            main.className = 'ag-scc-row-main';
            main.addEventListener('click', (ev) => {
              const target = ev?.target;
              if (target && target.closest?.('button, input')) return;
              ev?.preventDefault?.();
              modalState.inspectedSessionId = cid;
              for (const rEl of Array.from(listContainer.children || [])) {
                const rId = rEl?.getAttribute?.('data-session-row-id');
                if (rId) rEl.setAttribute('data-inspected', rId === cid ? 'true' : 'false');
              }
              renderInspectorPane();
            });
            main.addEventListener('dblclick', (ev) => {
              ev?.preventDefault?.();
              modalState.focusedSessionId = cid;
              modalState.inspectedSessionId = cid;
              modalState.activeTab = 'focus';
              renderCleanupModalContents();
            });

            const top = doc.createElement('div');
            top.className = 'ag-scc-row-top';
            const titleSpan = doc.createElement('span');
            titleSpan.className = 'ag-scc-row-title';
            const badgesSlot = doc.createElement('span');
            badgesSlot.setAttribute('data-scc-row-badges', 'true');
            badgesSlot.style.display = 'inline-flex';
            badgesSlot.style.gap = '4px';
            badgesSlot.style.flexShrink = '0';
            const sizeSpan = doc.createElement('span');
            sizeSpan.className = 'ag-scc-row-size';
            top.appendChild(titleSpan);
            top.appendChild(badgesSlot);
            top.appendChild(sizeSpan);
            main.appendChild(top);

            const miniBar = doc.createElement('div');
            miniBar.className = 'ag-st-seg-bar';
            miniBar.style.height = '5px';
            miniBar.style.marginBottom = '4px';
            main.appendChild(miniBar);

            const metaDiv = doc.createElement('div');
            metaDiv.className = 'ag-scc-row-meta';
            const leftMetaWrap = doc.createElement('span');
            leftMetaWrap.setAttribute('data-scc-meta-left', 'true');
            const mediaSpan = doc.createElement('span');
            mediaSpan.setAttribute('data-scc-meta-media', 'true');
            leftMetaWrap.appendChild(mediaSpan);
            const rightMetaSlot = doc.createElement('span');
            rightMetaSlot.className = 'ag-scc-row-right-meta';
            rightMetaSlot.setAttribute('data-scc-meta-right', 'true');
            const reclaimStatusSpan = doc.createElement('span');
            reclaimStatusSpan.setAttribute('data-scc-reclaim-status', 'true');
            rightMetaSlot.appendChild(reclaimStatusSpan);
            metaDiv.appendChild(leftMetaWrap);
            metaDiv.appendChild(rightMetaSlot);
            main.appendChild(metaDiv);

            row.appendChild(main);
          }

          const isShieldProtected = isSessionProtectedFromBatch(sess, nowMs);
          if (isShieldProtected && modalState.selectedIds.has(cid)) {
            modalState.selectedIds.delete(cid);
          }
          row.setAttribute('data-current-session', isCurrent ? 'true' : 'false');
          row.setAttribute('data-inspected', isInspected ? 'true' : 'false');
          row.setAttribute('data-archived', meta.archived ? 'true' : 'false');
          row.setAttribute('data-shield-protected', isShieldProtected ? 'true' : 'false');

          const checkbox = row.querySelector?.('.ag-scc-row-checkbox');
          if (checkbox) {
            const allowLifecycleSelection = typeof options.onReclaimStorage === 'function'
              || modalState.sortBy === 'time'
              || modalState.ageFilter !== 'all';
            checkbox.checked = !isShieldProtected && modalState.selectedIds.has(cid);
            checkbox.disabled = modalState.busy || isShieldProtected || (!allowLifecycleSelection && reclaimBytes <= 0);
            if (isShieldProtected) {
              checkbox.setAttribute('data-shield-locked', 'true');
              checkbox.setAttribute('title', copy.protectRecentLabel);
            } else {
              checkbox.removeAttribute('data-shield-locked');
              if (checkbox.disabled) {
                checkbox.setAttribute('title', modalState.busy ? copy.reclaimingBusy : copy.rowCleanMeta);
              } else {
                checkbox.removeAttribute('title');
              }
            }
          }
          const titleSpan = row.querySelector?.('.ag-scc-row-title');
          if (titleSpan && titleSpan.textContent !== displayTitle) {
            titleSpan.textContent = displayTitle;
          }
          const badgesSlot = row.querySelector?.('[data-scc-row-badges="true"]');
          if (badgesSlot) {
            while (badgesSlot.firstChild) badgesSlot.removeChild(badgesSlot.firstChild);
            const pushTinyBadge = (txt, tone = '') => {
              const b = doc.createElement('span');
              b.className = 'ag-scc-badge';
              if (tone) b.setAttribute('data-tone', tone);
              b.textContent = txt;
              badgesSlot.appendChild(b);
            };
            if (isCurrent) pushTinyBadge(copy.currentSessionBadge, 'accent');
            if (meta.archived) pushTinyBadge(copy.archivedBadge, 'amber');
            if (meta.pinned) pushTinyBadge(copy.pinnedBadge, 'accent');
            if (meta.isPromptFallback) pushTinyBadge(copy.promptFallbackBadge);
          }
          const sizeSpan = row.querySelector?.('.ag-scc-row-size');
          if (sizeSpan) {
            if (isLarge) sizeSpan.setAttribute('data-storage-warn', 'amber');
            else sizeSpan.removeAttribute('data-storage-warn');
            const nextSizeTxt = formatFullBytes(totalBytes);
            if (sizeSpan.textContent !== nextSizeTxt) sizeSpan.textContent = nextSizeTxt;
          }
          const miniBar = row.querySelector?.('.ag-st-seg-bar');
          if (miniBar) renderSegmentedBarParts(doc, miniBar, sess);

          const rowDraftCount = Math.max(0, Number(sess.draftCount) || 0);
          const rowDraftBytes = Math.max(0, Number(sess.draftBytes) || 0);
          const rowDraftFiles = Math.max(0, Number(sess.draftAttachmentCount) || 0);
          const hasRowDraft = rowDraftCount > 0 || rowDraftBytes > 0;

          const leftMetaWrap = row.querySelector?.('[data-scc-meta-left="true"]');
          const mediaSpan = row.querySelector?.('[data-scc-meta-media="true"]');
          if (mediaSpan) {
            const agePiece = meta.updatedAtMs > 0 ? ` · ${formatRelativeAgeText(meta.updatedAtMs, copy, nowMs)}` : '';
            const wsPiece = meta.workspaceLabel ? ` · ${meta.workspaceLabel}` : '';
            const nextMediaMeta = `${copy.catTranscript}: ${formatFullBytes(sess.transcriptBytes)} · ${formatTemplate(copy.rowMediaMeta, { size: formatFullBytes(sess.mediaBytes) })}${agePiece}${wsPiece}`;
            if (mediaSpan.textContent !== nextMediaMeta) mediaSpan.textContent = nextMediaMeta;
          }
          if (leftMetaWrap) {
            let heavyPill = leftMetaWrap.querySelector?.('[data-ag-heavy-media="true"]');
            if (isHeavyMediaSession(sess)) {
              const mediaPct = Math.round(((Number(sess.mediaBytes) || 0) / Math.max(1, totalBytes)) * 100);
              if (!heavyPill) {
                heavyPill = doc.createElement('span');
                heavyPill.className = 'ag-scc-heavy-media-pill';
                heavyPill.setAttribute('data-ag-heavy-media', 'true');
                const existingDraftPill = leftMetaWrap.querySelector?.('[data-ag-session-draft-pill="true"]');
                if (existingDraftPill && typeof leftMetaWrap.insertBefore === 'function') {
                  leftMetaWrap.insertBefore(heavyPill, existingDraftPill);
                } else {
                  leftMetaWrap.appendChild(heavyPill);
                }
              }
              const nextHeavyTxt = formatTemplate(copy.heavyMediaTag, { pct: mediaPct });
              if (heavyPill.textContent !== nextHeavyTxt) heavyPill.textContent = nextHeavyTxt;
            } else if (heavyPill) {
              try { heavyPill.remove(); } catch { leftMetaWrap.removeChild?.(heavyPill); }
            }

            let draftPill = leftMetaWrap.querySelector?.('[data-ag-session-draft-pill="true"]');
            if (hasRowDraft) {
              if (!draftPill) {
                draftPill = doc.createElement('span');
                draftPill.className = 'ag-scc-draft-pill';
                draftPill.setAttribute('data-ag-session-draft-pill', 'true');
                leftMetaWrap.appendChild(draftPill);
              }
              const nextDraftTxt = rowDraftFiles > 0
                ? formatTemplate(copy.rowDraftPillWithFiles, { size: formatFullBytes(rowDraftBytes), files: rowDraftFiles })
                : formatTemplate(copy.rowDraftPill, { size: formatFullBytes(rowDraftBytes) });
              if (draftPill.textContent !== nextDraftTxt) draftPill.textContent = nextDraftTxt;
            } else if (draftPill) {
              try { draftPill.remove(); } catch { leftMetaWrap.removeChild?.(draftPill); }
            }
          }

          const rightMetaSlot = row.querySelector?.('[data-scc-meta-right="true"]');
          if (rightMetaSlot) {
            if (!rightMetaSlot.classList?.contains?.('ag-scc-row-right-meta')) {
              rightMetaSlot.className = 'ag-scc-row-right-meta';
            }
            let reclaimStatusSpan = rightMetaSlot.querySelector?.('[data-scc-reclaim-status="true"]');
            if (!reclaimStatusSpan) {
              reclaimStatusSpan = doc.createElement('span');
              reclaimStatusSpan.setAttribute('data-scc-reclaim-status', 'true');
              rightMetaSlot.appendChild(reclaimStatusSpan);
            }
            let unarchRowBtn = rightMetaSlot.querySelector?.('[data-ag-unarchive-session-id]');
            if (meta.archived && typeof options.onReclaimStorage === 'function') {
              if (!unarchRowBtn) {
                unarchRowBtn = doc.createElement('button');
                unarchRowBtn.type = 'button';
                unarchRowBtn.className = 'ag-scc-row-draft-btn';
                unarchRowBtn.setAttribute('data-ag-unarchive-session-id', cid);
                unarchRowBtn.addEventListener('click', (ev) => {
                  ev?.preventDefault?.();
                  ev?.stopPropagation?.();
                  void handleExecuteArchiveSessions([cid], false, false);
                });
                if (typeof rightMetaSlot.insertBefore === 'function') {
                  rightMetaSlot.insertBefore(unarchRowBtn, reclaimStatusSpan);
                } else {
                  rightMetaSlot.appendChild(unarchRowBtn);
                }
              }
              unarchRowBtn.disabled = modalState.busy;
              if (unarchRowBtn.textContent !== copy.actionUnarchiveBtn) {
                unarchRowBtn.textContent = copy.actionUnarchiveBtn;
              }
            } else if (unarchRowBtn) {
              try { unarchRowBtn.remove(); } catch { rightMetaSlot.removeChild?.(unarchRowBtn); }
            }

            let clearRowDraftBtn = rightMetaSlot.querySelector?.('[data-ag-clear-session-draft-id]');
            if (hasRowDraft && typeof options.onReclaimStorage === 'function') {
              if (!clearRowDraftBtn) {
                clearRowDraftBtn = doc.createElement('button');
                clearRowDraftBtn.type = 'button';
                clearRowDraftBtn.className = 'ag-scc-row-draft-btn';
                clearRowDraftBtn.setAttribute('data-ag-clear-session-draft-id', cid);
                clearRowDraftBtn.addEventListener('click', (ev) => {
                  ev?.preventDefault?.();
                  ev?.stopPropagation?.();
                  resetClearDraftsArm();
                  const activeCidNow = resolveActiveConversationIdNow();
                  const latestSess = findSessionStatsById(cid);
                  const ownedRowScopes = (Array.isArray(latestSess?.draftScopeKeys) ? latestSess.draftScopeKeys : [])
                    .map((k) => String(k || '').trim())
                    .filter((k) => k && k.toLowerCase() === cid.toLowerCase());
                  handleReclaimDrafts('sessions', {
                    conversationIds: [cid],
                    scopeKeys: ownedRowScopes.length ? ownedRowScopes : [cid],
                    isCurrentSession: Boolean(activeCidNow && activeCidNow.toLowerCase() === cid.toLowerCase())
                  });
                });
                if (typeof rightMetaSlot.insertBefore === 'function') {
                  rightMetaSlot.insertBefore(clearRowDraftBtn, reclaimStatusSpan);
                } else {
                  rightMetaSlot.appendChild(clearRowDraftBtn);
                }
              }
              clearRowDraftBtn.disabled = modalState.busy;
              if (clearRowDraftBtn.textContent !== copy.rowClearDraftBtn) {
                clearRowDraftBtn.textContent = copy.rowClearDraftBtn;
              }
              clearRowDraftBtn.setAttribute('title', modalState.busy ? copy.reclaimDraftsBusy : copy.rowClearDraftBtn);
            } else if (clearRowDraftBtn) {
              try { clearRowDraftBtn.remove(); } catch { rightMetaSlot.removeChild?.(clearRowDraftBtn); }
            }

            if (reclaimBytes > 0) {
              reclaimStatusSpan.className = 'ag-scc-reclaim-pill';
              const nextRecTxt = formatTemplate(copy.rowReclaimMeta, { size: formatFullBytes(reclaimBytes) });
              if (reclaimStatusSpan.textContent !== nextRecTxt) reclaimStatusSpan.textContent = nextRecTxt;
            } else {
              reclaimStatusSpan.className = '';
              if (reclaimStatusSpan.textContent !== copy.rowCleanMeta) reclaimStatusSpan.textContent = copy.rowCleanMeta;
            }
          }

          const curAtIdx = listContainer.children?.[rowIdx] || null;
          if (curAtIdx !== row) {
            if (curAtIdx && typeof listContainer.insertBefore === 'function') {
              listContainer.insertBefore(row, curAtIdx);
            } else {
              listContainer.appendChild(row);
            }
          }
          rowIdx += 1;
        }

        for (const [oldId, staleRow] of existingRowMap.entries()) {
          if (!wantedIds.has(oldId)) {
            try { staleRow.remove(); } catch { listContainer.removeChild?.(staleRow); }
          }
        }
        const bottomSpacer = useVirtualWindow ? ensureSpacer('bottom', bottomSpacerPx) : ensureSpacer('bottom', 0);
        if (bottomSpacer) {
          listContainer.appendChild(bottomSpacer);
        }
      }

      syncModalListSubtleState();
      updateFooterControls(selectedInfoEl, reclaimBtn);
    }

    function updateFooterControls(selectedInfoEl, reclaimBtn) {
      const copy = getCopy();
      const { selectedCount, estimatedBytes } = computeSelectedReclaimSummary();
      const totalSelected = modalState.selectedIds.size;
      if (selectedInfoEl) {
        selectedInfoEl.textContent = formatTemplate(copy.selectedSummary, {
          count: totalSelected,
          size: formatFullBytes(estimatedBytes)
        });
      }
      if (reclaimBtn) {
        reclaimBtn.disabled = modalState.busy || selectedCount === 0 || estimatedBytes <= 0;
        reclaimBtn.setAttribute(
          'title',
          reclaimBtn.disabled
            ? (modalState.busy ? copy.reclaimingBusy : copy.reclaimDisabledTip)
            : copy.reclaimActionBtn
        );
        const labelEl = reclaimBtn.querySelector('span');
        if (labelEl) {
          labelEl.textContent = modalState.busy ? copy.reclaimingBusy : copy.reclaimActionBtn;
        }
      }
      if (modalRefs?.batchArchiveBtn) {
        const ids = Array.from(modalState.selectedIds);
        const allArchived = ids.length > 0 && ids.every((id) => resolveSessionDisplayMeta(findSessionStatsById(id) || { conversationId: id }).archived);
        modalRefs.batchArchiveBtn.disabled = modalState.busy || ids.length === 0 || typeof options.onReclaimStorage !== 'function';
        const aLabel = modalRefs.batchArchiveBtn.querySelector('span');
        if (aLabel) {
          aLabel.textContent = allArchived
            ? formatTemplate(copy.batchUnarchiveBtn, { count: ids.length })
            : formatTemplate(copy.batchArchiveBtn, { count: ids.length });
        }
      }
      if (modalRefs?.batchDeleteBtn) {
        const ids = Array.from(modalState.selectedIds);
        modalRefs.batchDeleteBtn.disabled = modalState.busy || ids.length === 0 || typeof options.onReclaimStorage !== 'function';
        const dLabel = modalRefs.batchDeleteBtn.querySelector('span');
        if (dLabel) {
          dLabel.textContent = formatTemplate(copy.batchDeleteBtn, { count: ids.length });
        }
      }
    }

    async function refreshStatsFromProvider(refreshOpts = {}) {
      if (disposed || typeof options.fetchStorageStats !== 'function') return null;
      if (refreshInFlightPromise && refreshOpts?.force !== true) return refreshInFlightPromise;
      const nowMs = Date.now();
      if (
        refreshOpts && refreshOpts.passive === true && refreshOpts.force !== true
        && lastRefreshAtMs > 0
        && (nowMs - lastRefreshAtMs) < PASSIVE_REFRESH_COOLDOWN_MS
      ) {
        return storageSnapshot;
      }
      const mySeq = ++statsRequestSeq;
      const task = (async () => {
        try {
          syncModalListSubtleState();
          const fresh = await Promise.resolve(options.fetchStorageStats());
          if (disposed || mySeq !== statsRequestSeq) return null;
          lastRefreshAtMs = Date.now();
          hasFetchedStatsOnce = true;
          if (fresh && typeof fresh === 'object') {
            normalizeIncomingSnapshot(fresh);
            if (modalState.pendingAutoSelectOnFirstFetch) {
              modalState.pendingAutoSelectOnFirstFetch = false;
              if (modalState.selectedIds.size === 0 && modalRoot && modalRoot.isConnected !== false) {
                const autoNowMs = Date.now();
                for (const sess of storageSnapshot.sessions) {
                  if ((Number(sess.reclaimableBytes) || 0) > 0 && !isSessionProtectedFromBatch(sess, autoNowMs)) {
                    modalState.selectedIds.add(sess.conversationId);
                  }
                }
              }
            }
            syncAllUi();
          }
          return fresh;
        } finally {
          if (refreshInFlightPromise === task) refreshInFlightPromise = null;
          syncModalListSubtleState();
        }
      })();
      refreshInFlightPromise = task;
      syncModalListSubtleState();
      return task;
    }

    function resolveActiveDraftTarget() {
      const drInfo = storageSnapshot.pluginStorage?.drafts || null;
      const routeState = extractConversationRouteState(win);
      const cid = resolveActiveConversationIdNow();
      if (cid) {
        const lowerCid = cid.toLowerCase();
        const filterOwnedScopes = (rawList) => {
          const list = Array.isArray(rawList)
            ? rawList.map((k) => String(k || '').trim()).filter((k) => k && k.toLowerCase() === lowerCid)
            : [];
          return list.length ? list : [cid];
        };
        const sess = findSessionStatsById(cid);
        const canonicalCid = sess?.conversationId || cid;
        const targetLabel = String(sess?.title || knownTitlesById.get(canonicalCid) || canonicalCid).trim();
        const sessBytes = Math.max(0, Number(sess?.draftBytes) || 0);
        const sessCount = Math.max(0, Number(sess?.draftCount) || 0);
        if (sessCount > 0 || sessBytes > 0) {
          const scopeKeys = filterOwnedScopes(sess.draftScopeKeys);
          return {
            kind: 'session',
            conversationId: canonicalCid,
            scopeKeys,
            targetKeySig: scopeKeys.map((k) => k.toLowerCase()).sort().join('|'),
            targetLabel,
            bytes: sessBytes,
            attachmentCount: Math.max(0, Number(sess?.draftAttachmentCount) || 0),
            count: Math.max(1, sessCount)
          };
        }
        const bySessionObj = drInfo?.bySession || null;
        let bySess = null;
        if (bySessionObj) {
          bySess = bySessionObj[canonicalCid] || bySessionObj[cid] || null;
          if (!bySess) {
            const matchedSessKey = Object.keys(bySessionObj).find((k) => k.toLowerCase() === lowerCid);
            if (matchedSessKey) bySess = bySessionObj[matchedSessKey];
          }
        }
        if (bySess && ((Number(bySess.count) || 0) > 0 || (Number(bySess.bytes) || 0) > 0)) {
          const scopeKeys = filterOwnedScopes(bySess.scopeKeys);
          return {
            kind: 'session',
            conversationId: canonicalCid,
            scopeKeys,
            targetKeySig: scopeKeys.map((k) => k.toLowerCase()).sort().join('|'),
            targetLabel,
            bytes: Math.max(0, Number(bySess.bytes) || 0),
            attachmentCount: Math.max(0, Number(bySess.attachmentCount) || 0),
            count: Math.max(1, Number(bySess.count) || 1)
          };
        }
        const byScope = drInfo?.byScope || null;
        if (byScope) {
          const matchedKey = Object.keys(byScope).find((k) => k.toLowerCase() === lowerCid);
          if (matchedKey) {
            const item = byScope[matchedKey];
            return {
              kind: 'session',
              conversationId: canonicalCid,
              scopeKeys: [matchedKey],
              targetKeySig: matchedKey.toLowerCase(),
              targetLabel,
              bytes: Math.max(0, Number(item?.bytes) || 0),
              attachmentCount: Math.max(0, Number(item?.attachmentCount) || 0),
              count: 1
            };
          }
        }
        return null;
      }

      if (routeState.conversationId && routeState.conversationId !== '_new') {
        return null;
      }

      if (typeof options.getActiveDraftScopeKey === 'function') {
        try {
          const rawScope = String(options.getActiveDraftScopeKey() || '').trim();
          if (!rawScope || !rawScope.startsWith('draft:new:')) {
            return null;
          }
          const byScope = drInfo?.byScope || null;
          if (byScope) {
            const matchedKey = byScope[rawScope]
              ? rawScope
              : Object.keys(byScope).find((k) => k.toLowerCase() === rawScope.toLowerCase());
            if (matchedKey && matchedKey.startsWith('draft:new:') && byScope[matchedKey]) {
              const item = byScope[matchedKey];
              return {
                kind: 'scope',
                conversationId: '',
                scopeKeys: [matchedKey],
                targetKeySig: matchedKey.toLowerCase(),
                targetLabel: '',
                bytes: Math.max(0, Number(item.bytes) || 0),
                attachmentCount: Math.max(0, Number(item.attachmentCount) || 0),
                count: 1
              };
            }
          }
        } catch { }
      }
      return null;
    }

    async function handleReclaimDrafts(mode = 'sessions', extra = {}) {
      if (disposed || modalState.busy || modalState.popoverDraftBusy || typeof options.onReclaimStorage !== 'function') {
        return { ok: false, errorCode: 'BUSY_OR_UNAVAILABLE' };
      }
      const copy = getCopy();
      const fromTopbar = Boolean(extra && extra.fromTopbar === true);
      const isCurrentSession = Boolean(extra && extra.isCurrentSession === true);

      const expectedSessionId = String(extra?.expectedSessionId || '').trim();
      const expectedScopeKeys = Array.isArray(extra?.expectedScopeKeys)
        ? extra.expectedScopeKeys.map((x) => String(x || '').trim()).filter(Boolean)
        : [];

      const isCurrentDraftTargetStillActive = () => {
        if (!isCurrentSession || (mode !== 'sessions' && mode !== 'scopes')) return true;
        if (mode === 'sessions' && expectedSessionId) {
          const liveCid = resolveActiveConversationIdNow();
          return Boolean(liveCid && liveCid.toLowerCase() === expectedSessionId.toLowerCase());
        }
        if (mode === 'scopes' && expectedScopeKeys.length > 0) {
          if (resolveActiveConversationIdNow()) return false;
          if (typeof options.getActiveDraftScopeKey === 'function') {
            try {
              const liveScope = String(options.getActiveDraftScopeKey() || '').trim();
              if (!liveScope) return false;
              const liveLower = liveScope.toLowerCase();
              return expectedScopeKeys.some((k) => k.toLowerCase() === liveLower);
            } catch {
              return false;
            }
          }
        }
        return true;
      };

      const abortForSessionSwitch = () => {
        modalState.busy = false;
        modalState.popoverDraftBusy = false;
        if (fromTopbar) {
          closeTopbarPopover({ restoreFocus: false });
          try { options.onToast?.(copy.sessionSwitchedAbortMsg, 'warn'); } catch { }
        } else {
          modalState.feedbackText = copy.sessionSwitchedAbortMsg;
        }
        syncTopbarPill();
        if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        return { ok: false, errorCode: 'SESSION_SWITCHED', error: copy.sessionSwitchedAbortMsg };
      };

      if (!isCurrentDraftTargetStillActive()) {
        return abortForSessionSwitch();
      }

      const targetConvIds = Array.isArray(extra?.conversationIds)
        ? extra.conversationIds.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const targetScopeKeys = Array.isArray(extra?.scopeKeys)
        ? extra.scopeKeys.map((x) => String(x || '').trim()).filter(Boolean)
        : [];

      if (fromTopbar) {
        modalState.popoverDraftBusy = true;
        syncTopbarPill();
      } else {
        modalState.busy = true;
        modalState.feedbackText = copy.reclaimDraftsBusy;
        renderCleanupModalContents();
      }

      let resultOut = null;
      try {
        const protectedScopeKeys = [];
        if (mode === 'orphans') {
          const liveCid = resolveActiveConversationIdNow();
          if (liveCid) protectedScopeKeys.push(liveCid);
          const liveRouteForOrphans = extractConversationRouteState(win);
          if (Array.isArray(liveRouteForOrphans?.slots)) {
            for (const slot of liveRouteForOrphans.slots) {
              const normSlot = normalizeCleanSessionId(slot);
              if (normSlot) protectedScopeKeys.push(normSlot);
            }
          }
          if (typeof options.getActiveDraftScopeKey === 'function') {
            try {
              const liveScope = String(options.getActiveDraftScopeKey() || '').trim();
              if (liveScope) protectedScopeKeys.push(liveScope);
            } catch { }
          }
        }
        const protectedLowerSet = new Set(protectedScopeKeys.map((k) => k.toLowerCase()));
        let drainScopes = [];
        if (mode === 'orphans') {
          const knownOrphans = Array.isArray(storageSnapshot.pluginStorage?.drafts?.orphanScopeKeys)
            ? storageSnapshot.pluginStorage.drafts.orphanScopeKeys
            : [];
          drainScopes = knownOrphans
            .map((k) => String(k || '').trim())
            .filter((k) => k && !protectedLowerSet.has(k.toLowerCase()));
        } else if (mode !== 'all') {
          drainScopes = targetScopeKeys.length ? targetScopeKeys : targetConvIds;
        }
        if (mode === 'all' || drainScopes.length > 0) {
          await emitDraftsWillReclaimAndDrainAsync({
            mode,
            scopeKeys: drainScopes,
            clearedAll: mode === 'all'
          });
          if (disposed) return { ok: false, errorCode: 'DISPOSED' };
        }

        if (!isCurrentDraftTargetStillActive()) {
          return abortForSessionSwitch();
        }

        let confirmPayloadFields = {};
        if (isSafeConfirmModalEnabled()) {
          const prevRes = await requestCleanupPreview({
            category: 'composerDrafts',
            mode,
            ...(targetConvIds.length ? { conversationIds: targetConvIds } : {}),
            ...(targetScopeKeys.length ? { scopeKeys: targetScopeKeys } : {}),
            ...(protectedScopeKeys.length ? { protectedScopeKeys } : {}),
            activeSessionId: isCurrentSession ? (expectedSessionId || resolveActiveConversationIdNow()) : null
          });
          if (!prevRes || !prevRes.ok) {
            modalState.busy = false;
            modalState.popoverDraftBusy = false;
            modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
              reason: resolveLocalizedStorageErrorReason(prevRes, copy, resolveLangNow())
            });
            if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
            return prevRes || { ok: false, errorCode: 'PREVIEW_FAILED' };
          }
          modalState.busy = false;
          modalState.popoverDraftBusy = false;
          const modalRes = await createSafeDeleteConfirmModal({
            document: doc,
            window: win,
            theme: resolveThemeNow(),
            lang: resolveLangNow(),
            preview: prevRes,
            getActiveSessionId: isCurrentSession ? resolveActiveConversationIdNow : null
          });
          if (!modalRes || !modalRes.confirmed) {
            return { ok: false, canceled: true, drifted: Boolean(modalRes?.drifted) };
          }
          modalState.busy = true;
          if (fromTopbar) modalState.popoverDraftBusy = true;
          confirmPayloadFields = {
            confirmToken: modalRes.confirmToken,
            expectedFingerprint: modalRes.expectedFingerprint,
            expectedActiveSessionId: modalRes.expectedActiveSessionId,
            currentActiveSessionId: modalRes.currentActiveSessionId
          };
        }

        const reqPayload = {
          action: 'reclaimComposerDrafts',
          mode,
          confirmed: true,
          ...(targetConvIds.length ? { conversationIds: targetConvIds } : {}),
          ...(targetScopeKeys.length ? { scopeKeys: targetScopeKeys } : {}),
          ...(protectedScopeKeys.length ? { protectedScopeKeys } : {}),
          ...(extra?.skipVault === true ? { skipVault: true } : {}),
          ...confirmPayloadFields
        };
        const res = await Promise.resolve(options.onReclaimStorage(reqPayload));
        resultOut = res;
        if (disposed) return res;
        modalState.busy = false;
        modalState.popoverDraftBusy = false;

        if (res && res.ok) {
          const removedCount = Math.max(0, Number(res.removedCount) || 0);
          const reclaimedBytes = Math.max(0, Number(res.reclaimedBytes) || 0);
          const removedScopeKeys = Array.isArray(res.removedScopeKeys) ? res.removedScopeKeys : [];
          const hasVaultBackup = Boolean(res.txId && res.vaultBackedUp !== false);
          modalState.lastTxId = hasVaultBackup ? String(res.txId) : '';
          const appliedInPlace = Boolean(
            res.pluginStorage
            && typeof res.pluginStorage === 'object'
            && applyPluginStorageToSnapshot(res.pluginStorage)
          );
          let msgText = copy.reclaimDraftsZeroMsg;
          if (removedCount > 0 || reclaimedBytes > 0 || res.resetToDefault === true) {
            if (mode === 'all') {
              msgText = formatTemplate(
                hasVaultBackup ? copy.reclaimAllDraftsDoneMsg : copy.reclaimAllDraftsDirectDoneMsg,
                { count: removedCount, size: formatFullBytes(reclaimedBytes) }
              );
            } else if (mode === 'orphans') {
              msgText = formatTemplate(
                hasVaultBackup ? copy.reclaimOrphanDraftsDoneMsg : copy.reclaimOrphanDraftsDirectDoneMsg,
                { count: removedCount, size: formatFullBytes(reclaimedBytes) }
              );
            } else if (isCurrentSession) {
              msgText = formatTemplate(
                hasVaultBackup ? copy.reclaimCurrentDraftDoneMsg : copy.reclaimCurrentDraftDirectDoneMsg,
                { size: formatFullBytes(reclaimedBytes) }
              );
            } else {
              msgText = formatTemplate(
                hasVaultBackup ? copy.reclaimSessionDraftDoneMsg : copy.reclaimSessionDraftDirectDoneMsg,
                { size: formatFullBytes(reclaimedBytes) }
              );
            }
            purgeLocalComposerDraftCacheKeys(mode, removedScopeKeys);
            emitDraftsChanged({
              mode,
              scopeKeys: removedScopeKeys,
              clearedAll: mode === 'all',
              restored: false,
              removedCount,
              reclaimedBytes,
              reason: fromTopbar ? 'topbar-clear-current-draft' : `storage-reclaim-drafts-${mode}`
            });
          }
          if (fromTopbar) {
            if (hasVaultBackup) {
              modalState.feedbackText = msgText;
            }
            try { options.onToast?.(msgText, 'ok'); } catch { }
          } else {
            modalState.feedbackText = msgText;
          }
          if (!appliedInPlace || storageSnapshot.sessions.length === 0) {
            await refreshStatsFromProvider({ force: true });
            if (disposed) return res;
          }
        } else {
          const errMsg = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
          if (fromTopbar) {
            try { options.onToast?.(errMsg, 'err'); } catch { }
          } else {
            modalState.lastTxId = '';
            modalState.feedbackText = errMsg;
          }
        }
      } catch (err) {
        if (disposed) return { ok: false, error: String(err?.message || err) };
        modalState.busy = false;
        modalState.popoverDraftBusy = false;
        const errMsg = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
        if (fromTopbar) {
          try { options.onToast?.(errMsg, 'err'); } catch { }
        } else {
          modalState.lastTxId = '';
          modalState.feedbackText = errMsg;
        }
        resultOut = { ok: false, error: String(err?.message || err) };
      }

      if (!disposed) {
        syncTopbarPill();
        if (modalRoot && modalRoot.isConnected !== false) {
          renderCleanupModalContents();
        }
      }
      return resultOut;
    }

    async function clearCurrentSessionDraft() {
      const target = resolveActiveDraftTarget();
      if (!target) return { ok: true, removedCount: 0, reclaimedBytes: 0, draftsChanged: false };
      return handleReclaimDrafts(target.kind === 'scope' ? 'scopes' : 'sessions', {
        conversationIds: target.kind === 'session' && target.conversationId ? [target.conversationId] : [],
        scopeKeys: target.scopeKeys,
        expectedSessionId: target.kind === 'session' ? target.conversationId : '',
        expectedScopeKeys: target.scopeKeys,
        isCurrentSession: true,
        fromTopbar: !(modalRoot && modalRoot.isConnected !== false)
      });
    }

    function isSafeConfirmModalEnabled() {
      return Boolean(options.confirmModalEnabled === true || typeof options.onPreviewCleanupImpact === 'function');
    }

    async function requestCleanupPreview(previewReq) {
      if (typeof options.onPreviewCleanupImpact === 'function') {
        return Promise.resolve(options.onPreviewCleanupImpact(previewReq));
      }
      if (typeof options.onReclaimStorage === 'function') {
        return Promise.resolve(options.onReclaimStorage({ action: 'previewImpact', ...previewReq }));
      }
      return { ok: false, errorCode: 'PREVIEW_UNAVAILABLE', error: 'Preview provider unavailable' };
    }

    async function handleReclaimBookmarks(mode = 'orphans', extra = {}) {
      if (disposed || modalState.busy || modalState.popoverDraftBusy || typeof options.onReclaimStorage !== 'function') return;
      const copy = getCopy();
      const normMode = (mode === 'all' || mode === 'sessions') ? mode : 'orphans';
      const targetIds = Array.isArray(extra?.conversationIds)
        ? extra.conversationIds.map((x) => String(x || '').trim()).filter(Boolean)
        : (Array.isArray(extra?.sessionIds) ? extra.sessionIds.map((x) => String(x || '').trim()).filter(Boolean) : []);
      let confirmFields = {};

      if (isSafeConfirmModalEnabled()) {
        const prevRes = await requestCleanupPreview({
          category: 'sessionBookmarks',
          mode: normMode,
          ...(targetIds.length ? { sessionIds: targetIds, conversationIds: targetIds } : {}),
          activeSessionId: extra?.expectedSessionId || (normMode === 'sessions' ? resolveActiveConversationIdNow() : null)
        });
        if (!prevRes || !prevRes.ok) {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(prevRes, copy, resolveLangNow())
          });
          if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
          return;
        }
        const modalRes = await createSafeDeleteConfirmModal({
          document: doc,
          window: win,
          theme: resolveThemeNow(),
          lang: resolveLangNow(),
          preview: prevRes,
          getActiveSessionId: normMode === 'sessions' ? resolveActiveConversationIdNow : null
        });
        if (!modalRes || !modalRes.confirmed) return;
        confirmFields = {
          confirmToken: modalRes.confirmToken,
          expectedFingerprint: modalRes.expectedFingerprint,
          expectedActiveSessionId: modalRes.expectedActiveSessionId,
          currentActiveSessionId: modalRes.currentActiveSessionId
        };
      }
      modalState.busy = true;
      modalState.feedbackText = copy.reclaimBookmarksBusy;
      renderCleanupModalContents();

      try {
        const res = await Promise.resolve(options.onReclaimStorage({
          action: 'reclaimBookmarks',
          mode: normMode,
          ...(targetIds.length ? { conversationIds: targetIds, sessionIds: targetIds } : {}),
          confirmed: true,
          ...confirmFields
        }));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          const removedCount = Math.max(0, Number(res.removedCount) || 0);
          const reclaimedBytes = Math.max(0, Number(res.reclaimedBytes) || 0);
          modalState.lastTxId = String(res.txId || '');
          modalState.lastUndoKind = 'reclaim';
          const appliedInPlace = Boolean(
            res.pluginStorage
            && typeof res.pluginStorage === 'object'
            && applyPluginStorageToSnapshot(res.pluginStorage)
          );
          if (removedCount > 0 || reclaimedBytes > 0) {
            const tpl = normMode === 'all'
              ? copy.reclaimAllBookmarksDoneMsg
              : (normMode === 'sessions' && copy.reclaimSessionBookmarksDoneMsg ? copy.reclaimSessionBookmarksDoneMsg : copy.reclaimOrphanDoneMsg);
            modalState.feedbackText = formatTemplate(tpl, { count: removedCount, size: formatFullBytes(reclaimedBytes) });
            emitBookmarksChanged(res.bookmarks, normMode === 'all' ? 'storage-clear-all' : (normMode === 'sessions' ? 'storage-reclaim-sessions' : 'storage-prune-orphans'));
          } else {
            modalState.feedbackText = copy.reclaimBookmarksZeroMsg;
          }
          if (!appliedInPlace || storageSnapshot.sessions.length === 0) {
            await refreshStatsFromProvider({ force: true });
            if (disposed) return;
          } else {
            syncTopbarPill();
          }
        } else {
          modalState.lastTxId = '';
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.lastTxId = '';
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }

      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    async function handleReclaimDecorations(mode = 'orphans') {
      if (disposed || modalState.busy || modalState.popoverDraftBusy || typeof options.onReclaimStorage !== 'function') return;
      const copy = getCopy();
      const normMode = mode === 'all' ? 'all' : 'orphans';
      let confirmFields = {};
      try {
        const prevRes = await requestCleanupPreview({
          category: 'sidebarDecorations',
          mode: normMode
        });
        if (prevRes && prevRes.ok && prevRes.confirmToken) {
          confirmFields = {
            confirmToken: prevRes.confirmToken,
            expectedFingerprint: prevRes.fingerprint
          };
        }
      } catch { }
      modalState.busy = true;
      modalState.feedbackText = copy.reclaimDecorBusy;
      renderCleanupModalContents();

      try {
        const res = await Promise.resolve(options.onReclaimStorage({
          action: 'reclaimSidebarDecorations',
          mode: normMode,
          confirmed: true,
          ...confirmFields
        }));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          const removedCount = Math.max(0, Number(res.removedCount) || 0);
          const reclaimedBytes = Math.max(0, Number(res.reclaimedBytes) || 0);
          const removedSessionIds = Array.isArray(res.removedSessionIds) ? res.removedSessionIds : [];
          modalState.lastTxId = String(res.txId || '');
          modalState.lastUndoKind = 'reclaim';
          const appliedInPlace = Boolean(
            res.pluginStorage
            && typeof res.pluginStorage === 'object'
            && applyPluginStorageToSnapshot(res.pluginStorage)
          );
          if (removedCount > 0 || reclaimedBytes > 0 || res.sidebarDecorationsChanged === true) {
            modalState.feedbackText = formatTemplate(
              mode === 'all' ? copy.reclaimAllDecorDoneMsg : copy.reclaimOrphanDecorDoneMsg,
              { count: removedCount, size: formatFullBytes(reclaimedBytes) }
            );
            emitDecorationsChanged({
              mode: mode === 'all' ? 'all' : 'orphans',
              clearedAll: mode === 'all',
              restored: false,
              removedCount,
              removedSessionIds,
              clearedAt: Number(res.clearedAt) || Date.now(),
              reason: mode === 'all' ? 'storage-clear-all' : 'storage-prune-orphans'
            });
          } else {
            modalState.feedbackText = copy.reclaimDecorZeroMsg;
          }
          if (!appliedInPlace || storageSnapshot.sessions.length === 0) {
            await refreshStatsFromProvider({ force: true });
            if (disposed) return;
          } else {
            syncTopbarPill();
          }
        } else {
          modalState.lastTxId = '';
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.lastTxId = '';
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }

      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    async function handleReclaimStatuses(mode = 'orphans', extra = {}) {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return;
      const copy = getCopy();
      const normMode = (mode === 'all' || mode === 'sessions') ? mode : 'orphans';
      const sessionIds = Array.isArray(extra?.sessionIds) ? extra.sessionIds.filter(Boolean) : [];
      const prevRes = await requestCleanupPreview({
        category: 'sessionStatus',
        mode: normMode,
        ...(sessionIds.length ? { sessionIds } : {}),
        activeSessionId: extra?.expectedSessionId || (normMode === 'sessions' ? resolveActiveConversationIdNow() : null)
      });
      if (!prevRes || !prevRes.ok) {
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(prevRes, copy, resolveLangNow())
        });
        if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        return;
      }
      const modalRes = await createSafeDeleteConfirmModal({
        document: doc,
        window: win,
        theme: resolveThemeNow(),
        lang: resolveLangNow(),
        preview: prevRes,
        getActiveSessionId: normMode === 'sessions' ? resolveActiveConversationIdNow : null
      });
      if (!modalRes || !modalRes.confirmed) return;

      modalState.busy = true;
      renderCleanupModalContents();
      try {
        const res = await Promise.resolve(options.onReclaimStorage({
          action: 'reclaimSessionStatuses',
          mode: normMode,
          ...(sessionIds.length ? { sessionIds } : {}),
          confirmed: true,
          confirmToken: modalRes.confirmToken,
          expectedFingerprint: modalRes.expectedFingerprint,
          expectedActiveSessionId: modalRes.expectedActiveSessionId,
          currentActiveSessionId: modalRes.currentActiveSessionId
        }));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          modalState.lastTxId = String(res.txId || '');
          modalState.lastUndoKind = 'reclaim';
          if (res.pluginStorage) applyPluginStorageToSnapshot(res.pluginStorage);
          const sdmCopy = resolveSafeDeleteModalCopy(resolveLangNow());
          modalState.feedbackText = formatTemplate(sdmCopy.statusReclaimDone, {
            count: Number(res.removedCount || 0),
            size: formatFullBytes(res.reclaimedBytes || 0)
          });
          if (res.statusesChanged || Number(res.removedCount || 0) > 0) {
            emitStatusesChanged({
              mode: normMode,
              removedSessionIds: Array.isArray(res.removedSessionIds) ? res.removedSessionIds : [],
              reason: normMode === 'all' ? 'storage-clear-all' : (normMode === 'sessions' ? 'storage-clear-sessions' : 'storage-prune-orphans')
            });
          }
          try { options.onToast?.(modalState.feedbackText, 'ok'); } catch { }
        } else {
          modalState.lastTxId = '';
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.lastTxId = '';
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
    }

    async function handleReclaimPluginStatsRetention() {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return;
      const copy = getCopy();
      const subcats = Array.from(modalState.selectedRetentionSubcats || []);
      if (subcats.length === 0) return;

      const prevRes = await requestCleanupPreview({
        category: 'pluginStatsAndBackups',
        subcategories: subcats
      });
      if (!prevRes || !prevRes.ok) {
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(prevRes, copy, resolveLangNow())
        });
        if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        return;
      }
      const modalRes = await createSafeDeleteConfirmModal({
        document: doc,
        window: win,
        theme: resolveThemeNow(),
        lang: resolveLangNow(),
        preview: prevRes
      });
      if (!modalRes || !modalRes.confirmed) return;

      modalState.busy = true;
      renderCleanupModalContents();
      try {
        const res = await Promise.resolve(options.onReclaimStorage({
          action: 'reclaimPluginStatsAndBackups',
          subcategories: subcats,
          confirmed: true,
          confirmToken: modalRes.confirmToken,
          expectedFingerprint: modalRes.expectedFingerprint
        }));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          modalState.selectedRetentionSubcats.clear();
          modalState.lastTxId = '';
          if (res.pluginStorage) applyPluginStorageToSnapshot(res.pluginStorage);
          modalState.feedbackText = formatTemplate(copy.reclaimDoneMsg, {
            size: formatFullBytes(res.reclaimedBytes || 0),
            files: Number(res.deletedCount || 0)
          });
        } else {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
    }

    async function handleExecuteReclaimForIds(ids) {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return;
      const list = Array.isArray(ids) ? ids.filter(Boolean) : Array.from(modalState.selectedIds || []).filter(Boolean);
      if (list.length === 0) return;

      const copy = getCopy();
      let confirmFields = {};
      if (isSafeConfirmModalEnabled()) {
        const prevRes = await requestCleanupPreview({
          category: 'sessionTemp',
          conversationIds: list,
          activeSessionId: resolveActiveConversationIdNow()
        });
        if (!prevRes || !prevRes.ok) {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(prevRes, copy, resolveLangNow())
          });
          if (!disposed && modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
          return;
        }
        const modalRes = await createSafeDeleteConfirmModal({
          document: doc,
          window: win,
          theme: resolveThemeNow(),
          lang: resolveLangNow(),
          preview: prevRes,
          getActiveSessionId: resolveActiveConversationIdNow
        });
        if (!modalRes || !modalRes.confirmed) return;
        confirmFields = {
          confirmToken: modalRes.confirmToken,
          expectedFingerprint: modalRes.expectedFingerprint,
          expectedActiveSessionId: modalRes.expectedActiveSessionId,
          currentActiveSessionId: modalRes.currentActiveSessionId
        };
      }

      modalState.busy = true;
      renderCleanupModalContents();

      try {
        const res = await Promise.resolve(options.onReclaimStorage({
          confirmed: true,
          conversationIds: list,
          ...confirmFields
        }));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          const reclaimedBytes = Number(res.reclaimedBytes) || 0;
          const deletedFiles = Number(res.deletedFileCount) || 0;
          modalState.lastTxId = String(res.txId || '');
          modalState.lastUndoKind = 'reclaim';
          for (const id of list) modalState.selectedIds.delete(id);
          modalState.feedbackText = reclaimedBytes > 0
            ? formatTemplate(copy.reclaimDoneMsg, {
                size: formatFullBytes(reclaimedBytes),
                files: deletedFiles
              })
            : copy.reclaimZeroMsg;
          await refreshStatsFromProvider({ force: true });
          if (disposed) return;
        } else {
          modalState.lastTxId = '';
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.lastTxId = '';
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }

      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    async function handleExecuteReclaim() {
      const ids = Array.from(modalState.selectedIds);
      return handleExecuteReclaimForIds(ids);
    }

    function openArchiveConfirmModal(sessionIds) {
      const list = Array.isArray(sessionIds) ? sessionIds.filter(Boolean) : [];
      if (list.length === 0 || modalState.busy) return;
      modalState.confirmModal = {
        kind: 'archive',
        sessionIds: list,
        slimTemp: true
      };
      renderCleanupModalContents();
    }

    async function handleExecuteArchiveSessions(sessionIds, archived = true, slimTemp = false) {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return null;
      const list = Array.isArray(sessionIds) ? sessionIds.filter(Boolean) : [];
      if (list.length === 0) return null;
      const copy = getCopy();
      modalState.busy = true;
      renderCleanupModalContents();
      let res = null;
      try {
        res = await Promise.resolve(options.onReclaimStorage({
          action: archived ? 'archiveSessions' : 'unarchiveSessions',
          conversationIds: list,
          archived: Boolean(archived),
          reclaimTemp: Boolean(archived && slimTemp),
          confirmed: true
        }));
        if (disposed) return res;
        modalState.busy = false;
        if (res && res.ok) {
          for (const cid of list) {
            const s = findSessionStatsById(cid);
            if (s) s.archived = Boolean(archived);
            modalState.selectedIds.delete(cid);
          }
          try {
            if (typeof options.onNativeArchiveChange === 'function') {
              await Promise.resolve(options.onNativeArchiveChange({ sessionIds: list, archived: Boolean(archived) }));
            }
          } catch { }
          emitSidebarBatchMutated({
            action: 'set_archived',
            archived: Boolean(archived),
            sessionIds: list
          });
          modalState.lastTxId = (archived && slimTemp && res.txId) ? String(res.txId) : '';
          modalState.lastUndoKind = 'reclaim';
          if (archived) {
            modalState.feedbackText = Number(res.reclaimedBytes) > 0
              ? formatTemplate(copy.archiveSlimDoneMsg, { count: list.length, size: formatFullBytes(res.reclaimedBytes) })
              : formatTemplate(copy.archiveDoneMsg, { count: list.length });
          } else {
            modalState.feedbackText = formatTemplate(copy.unarchiveDoneMsg, { count: list.length });
          }
          await refreshStatsFromProvider({ force: true });
          if (disposed) return res;
        } else {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return null;
        modalState.busy = false;
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
      return res;
    }

    async function openDeleteConfirmModal(sessionIds) {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return null;
      const list = Array.isArray(sessionIds) ? sessionIds.filter(Boolean) : [];
      if (list.length === 0) return null;
      const runningIds = list.filter((id) => resolveSessionDisplayMeta(findSessionStatsById(id) || { conversationId: id }).isRunning);
      modalState.busy = true;
      renderCleanupModalContents();
      try {
        const preview = await Promise.resolve(options.onReclaimStorage({
          action: 'previewDeleteSessions',
          conversationIds: list,
          runningSessionIds: runningIds
        }));
        if (disposed) return preview;
        modalState.busy = false;
        if (preview && preview.ok) {
          modalState.confirmModal = {
            kind: 'delete',
            sessionIds: list,
            preview,
            mode: 'vault',
            phrase: ''
          };
        } else {
          const copy = getCopy();
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(preview, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return null;
        modalState.busy = false;
        const copy = getCopy();
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
      return modalState.confirmModal;
    }

    async function handleExecuteDeleteSessions(execPayload = {}) {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return null;
      const eligibleIds = Array.isArray(execPayload.eligibleIds) ? execPayload.eligibleIds.filter(Boolean) : [];
      if (eligibleIds.length === 0) return null;
      const copy = getCopy();
      const mode = execPayload.mode === 'permanent' ? 'permanent' : 'vault';
      modalState.busy = true;
      renderCleanupModalContents();
      let res = null;
      try {
        const activeCid = resolveActiveConversationIdNow();
        if (activeCid && eligibleIds.some((id) => id.toLowerCase() === activeCid.toLowerCase())) {
          try {
            if (typeof options.onNavigateAwayFromSessions === 'function') {
              await Promise.resolve(options.onNavigateAwayFromSessions(eligibleIds));
            }
          } catch { }
        }
        await emitDraftsWillReclaimAndDrainAsync({ mode: 'sessions', scopeKeys: eligibleIds, clearedAll: false });
        if (disposed) return null;

        res = await Promise.resolve(options.onReclaimStorage({
          action: 'deleteSessions',
          conversationIds: eligibleIds,
          runningSessionIds: Array.isArray(execPayload.blockedRunningIds) ? execPayload.blockedRunningIds : [],
          skipRunning: true,
          confirmed: true,
          confirmToken: execPayload.confirmToken,
          mode,
          permanentConfirmed: mode === 'permanent',
          permanentPhrase: mode === 'permanent' ? String(execPayload.phrase || '') : '',
          respectProtection: Boolean(modalState.protectRecent7d),
          overrideProtection: Boolean(execPayload.overrideProtection)
        }));
        if (disposed) return res;
        modalState.busy = false;
        if (res && res.ok) {
          const deletedIds = Array.isArray(res.deletedIds) ? res.deletedIds : eligibleIds;
          for (const cid of deletedIds) {
            modalState.selectedIds.delete(cid);
            if (modalState.focusedSessionId === cid) modalState.focusedSessionId = '';
            if (modalState.inspectedSessionId === cid) modalState.inspectedSessionId = '';
          }
          const isQuarantined = mode !== 'permanent' && (typeof res.quarantined === 'boolean' ? res.quarantined : true);
          if (mode === 'permanent') {
            emitSidebarBatchMutated({
              action: 'delete',
              mode,
              quarantined: false,
              sessionIds: deletedIds
            });
          }
          try {
            if (typeof options.onNativeDeleteSessions === 'function') {
              await Promise.resolve(options.onNativeDeleteSessions({
                sessionIds: deletedIds,
                mode,
                quarantined: isQuarantined
              }));
            }
          } catch { }
          if (mode !== 'permanent') {
            emitSidebarBatchMutated({
              action: 'delete',
              mode,
              quarantined: isQuarantined,
              sessionIds: deletedIds
            });
          }
          purgeLocalComposerDraftCacheKeys('sessions', deletedIds);
          if (res.draftsChanged) {
            emitDraftsChanged({ mode: 'sessions', scopeKeys: deletedIds, clearedAll: false, restored: false, reason: 'storage-delete-sessions' });
          }
          if (res.bookmarksChanged || Array.isArray(res.bookmarks)) {
            emitBookmarksChanged(Array.isArray(res.bookmarks) ? res.bookmarks : undefined, 'storage-delete-sessions');
          }
          if (mode === 'vault' && res.txId) {
            modalState.lastTxId = String(res.txId);
            modalState.lastUndoKind = 'delete';
            modalState.lastDraftReclaimTxId = String(res.draftReclaimTxId || '');
            modalState.lastBookmarkReclaimTxId = String(res.bookmarkReclaimTxId || '');
            modalState.feedbackText = formatTemplate(copy.deleteVaultDoneMsg, {
              count: deletedIds.length,
              size: formatFullBytes(res.freedBytes || 0)
            });
          } else {
            modalState.lastTxId = '';
            modalState.lastUndoKind = 'reclaim';
            modalState.feedbackText = formatTemplate(copy.deletePermanentDoneMsg, {
              count: deletedIds.length,
              size: formatFullBytes(res.freedBytes || 0)
            });
          }
          if (modalState.activeTab === 'focus' && !modalState.focusedSessionId) {
            modalState.activeTab = 'all';
          }
          await refreshStatsFromProvider({ force: true });
          if (disposed) return res;
        } else {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return null;
        modalState.busy = false;
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
      return res;
    }

    async function refreshVaultTransactions() {
      if (disposed || typeof options.onReclaimStorage !== 'function') return [];
      try {
        const res = await Promise.resolve(options.onReclaimStorage({ action: 'listTransactions' }));
        if (!disposed && res && Array.isArray(res.transactions)) {
          modalState.vaultTransactions = res.transactions;
          if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
          return res.transactions;
        }
      } catch { }
      return [];
    }

    async function handleEmptyVault() {
      if (disposed || modalState.busy || typeof options.onReclaimStorage !== 'function') return null;
      const copy = getCopy();
      modalState.busy = true;
      renderCleanupModalContents();
      let res = null;
      try {
        const prevRes = await Promise.resolve(options.onReclaimStorage({ action: 'previewEmptyVault' }));
        if (disposed) return prevRes;
        if (!prevRes || prevRes.ok === false || !prevRes.confirmToken) {
          modalState.busy = false;
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(
              prevRes || { errorCode: 'CONFIRM_TOKEN_REQUIRED' },
              copy,
              resolveLangNow()
            )
          });
          if (!disposed && modalRoot && modalRoot.isConnected !== false) {
            renderCleanupModalContents();
          }
          return prevRes || { ok: false, errorCode: 'CONFIRM_TOKEN_REQUIRED' };
        }
        res = await Promise.resolve(options.onReclaimStorage({
          action: 'emptyVault',
          confirmed: true,
          confirmToken: prevRes.confirmToken,
          permanentPhrase: 'DELETE'
        }));
        if (disposed) return res;
        modalState.busy = false;
        if (res && res.ok) {
          modalState.vaultTransactions = [];
          modalState.lastTxId = '';
          if (res.pluginStorage) applyPluginStorageToSnapshot(res.pluginStorage);
          const prevSnapQIds = Array.isArray(storageSnapshot.quarantinedSessionIds)
            ? storageSnapshot.quarantinedSessionIds.map((id) => String(id || '').trim()).filter(Boolean)
            : [];
          const purgedIds = Array.isArray(res.purgedQuarantinedSessionIds)
            ? res.purgedQuarantinedSessionIds.map((id) => String(id || '').trim()).filter(Boolean)
            : [];
          const effectivePurgedIds = purgedIds.length > 0 ? purgedIds : prevSnapQIds;
          storageSnapshot.quarantinedSessionIds = [];
          emitSidebarBatchMutated({
            action: 'empty_vault',
            mode: 'permanent',
            sessionIds: effectivePurgedIds
          });
          try {
            if (typeof options.onVaultEmptied === 'function') {
              await Promise.resolve(options.onVaultEmptied({ purgedSessionIds: effectivePurgedIds, res }));
            }
          } catch { }
          modalState.feedbackText = formatTemplate(copy.vaultEmptiedMsg, {
            count: Number(res.removedCount) || 0,
            size: formatFullBytes(res.freedBytes || 0)
          });
        } else {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return null;
        modalState.busy = false;
        modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }
      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
      return res;
    }

    async function handleOpenSessionDir(cid) {
      if (disposed || !cid || typeof options.onReclaimStorage !== 'function') return null;
      const copy = getCopy();
      try {
        const res = await Promise.resolve(options.onReclaimStorage({ action: 'openSessionDir', conversationId: cid }));
        if (disposed) return res;
        if (res && res.ok) {
          modalState.feedbackText = copy.openDirDoneMsg;
        } else {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
        if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        return res;
      } catch (err) {
        if (!disposed) {
          modalState.feedbackText = formatTemplate(copy.reclaimErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
          });
          if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        }
        return { ok: false, error: err?.message || 'open_dir_failed' };
      }
    }

    async function handleRestoreTransaction(txId, txOpts = {}) {
      if (disposed || !txId || modalState.busy) return;
      const explicitKind = typeof txOpts?.txKind === 'string' ? txOpts.txKind : '';
      const matchedVaultTx = !explicitKind
        ? (Array.isArray(modalState.vaultTransactions) ? modalState.vaultTransactions.find((tx) => tx && tx.txId === txId) : null)
        : null;
      const isDeleteUndo = explicitKind
        ? (explicitKind === 'session_delete' || explicitKind === 'delete')
        : (matchedVaultTx ? matchedVaultTx.txKind === 'session_delete' : modalState.lastUndoKind === 'delete');
      const draftReclaimTxId = String(
        txOpts?.draftReclaimTxId
        || matchedVaultTx?.draftReclaimTxId
        || (!txOpts?.fromVaultTab ? modalState.lastDraftReclaimTxId : '')
        || ''
      );
      const bookmarkReclaimTxId = String(
        txOpts?.bookmarkReclaimTxId
        || matchedVaultTx?.bookmarkReclaimTxId
        || (!txOpts?.fromVaultTab ? modalState.lastBookmarkReclaimTxId : '')
        || ''
      );
      if (!isDeleteUndo && typeof options.onRestoreStorage !== 'function') return;
      if (isDeleteUndo && typeof options.onReclaimStorage !== 'function') return;
      const copy = getCopy();
      modalState.busy = true;
      modalState.feedbackText = copy.restoringBusy;
      renderCleanupModalContents();

      try {
        const res = isDeleteUndo
          ? await Promise.resolve(options.onReclaimStorage({
              action: 'restoreDeletedSessions',
              txId,
              draftReclaimTxId: draftReclaimTxId || undefined,
              bookmarkReclaimTxId: bookmarkReclaimTxId || undefined
            }))
          : await Promise.resolve(options.onRestoreStorage(txId));
        if (disposed) return;
        modalState.busy = false;
        if (res && res.ok) {
          if (modalState.lastTxId === txId || !txOpts?.fromVaultTab) {
            modalState.lastTxId = '';
            modalState.lastUndoKind = 'reclaim';
            modalState.lastDraftReclaimTxId = '';
            modalState.lastBookmarkReclaimTxId = '';
          }
          if (Array.isArray(modalState.vaultTransactions) && modalState.vaultTransactions.length > 0) {
            modalState.vaultTransactions = modalState.vaultTransactions.map((tx) => (
              tx && tx.txId === txId ? { ...tx, restorable: false, state: 'restored', restoredAt: Date.now() } : tx
            ));
          }
          const restoredDraftScopeKeys = Array.isArray(res.restoredDraftScopeKeys) ? res.restoredDraftScopeKeys : null;
          const restoredBookmarks = Array.isArray(res.restoredBookmarks) ? res.restoredBookmarks : null;
          const restoredDecorations = res.sidebarDecorationsChanged === true;
          const restoredStatuses = (res.restoredStatuses && typeof res.restoredStatuses === 'object' && !Array.isArray(res.restoredStatuses)) ? res.restoredStatuses : null;
          const restoredSessionsCount = Array.isArray(res.restoredSessions)
            ? res.restoredSessions.length
            : (Array.isArray(res.restoredSessionIds)
              ? res.restoredSessionIds.length
              : (Array.isArray(res.restoredIds) ? res.restoredIds.length : 0));
          if (restoredDraftScopeKeys && !restoredBookmarks && !restoredDecorations && !restoredStatuses && restoredSessionsCount === 0) {
            modalState.feedbackText = formatTemplate(copy.restoreDraftsDoneMsg, {
              count: Number(res.restoredDraftCount) || restoredDraftScopeKeys.length,
              size: formatFullBytes(res.restoredBytes || 0)
            });
          } else if (restoredBookmarks && !restoredDraftScopeKeys && !restoredDecorations && !restoredStatuses && restoredSessionsCount === 0) {
            modalState.feedbackText = formatTemplate(copy.restoreBookmarksDoneMsg, {
              count: Number(res.restoredBookmarkCount) || restoredBookmarks.length,
              size: formatFullBytes(res.restoredBytes || 0)
            });
          } else if (restoredDecorations && !restoredDraftScopeKeys && !restoredBookmarks && !restoredStatuses && restoredSessionsCount === 0) {
            modalState.feedbackText = formatTemplate(copy.restoreDecorDoneMsg, {
              count: Number(res.restoredDecorationCount) || 0,
              size: formatFullBytes(res.restoredBytes || 0)
            });
          } else if (restoredStatuses && !restoredDraftScopeKeys && !restoredBookmarks && !restoredDecorations && restoredSessionsCount === 0) {
            const sdmCopy = resolveSafeDeleteModalCopy(resolveLangNow());
            modalState.feedbackText = formatTemplate(sdmCopy.statusRestoreDone, {
              count: Number(res.restoredStatusCount) || Object.keys(restoredStatuses).length,
              size: formatFullBytes(res.restoredBytes || 0)
            });
          } else {
            modalState.feedbackText = formatTemplate(copy.restoreDoneMsg, {
              size: formatFullBytes(res.restoredBytes || 0),
              files: Number(res.restoredFileCount) || restoredSessionsCount
            });
          }
          if (restoredDraftScopeKeys) {
            emitDraftsChanged({
              mode: 'restore',
              scopeKeys: restoredDraftScopeKeys,
              clearedAll: false,
              restored: true,
              restoredCount: Number(res.restoredDraftCount) || restoredDraftScopeKeys.length,
              reason: 'storage-restore'
            });
          }
          if (restoredBookmarks || res.bookmarksChanged) {
            emitBookmarksChanged(restoredBookmarks || undefined, 'storage-restore');
          }
          if (isDeleteUndo && restoredSessionsCount > 0) {
            const restoredIdList = Array.isArray(res.restoredIds)
              ? res.restoredIds
              : (Array.isArray(res.restoredSessionIds)
                ? res.restoredSessionIds
                : (Array.isArray(res.restoredSessions) ? res.restoredSessions : []));
            try {
              if (typeof options.onNativeRestoreSessions === 'function') {
                await Promise.resolve(options.onNativeRestoreSessions({
                  sessionIds: restoredIdList,
                  annotationsById: res.restoredAnnotationsById || {}
                }));
              }
            } catch { }
            emitSidebarBatchMutated({
              action: 'restore',
              restoredIds: restoredIdList,
              restoredAnnotationsById: res.restoredAnnotationsById || {}
            });
          }
          if (restoredDecorations) {
            emitDecorationsChanged({
              mode: 'restore',
              clearedAll: false,
              restored: true,
              restoredCount: Number(res.restoredDecorationCount) || 0,
              reason: 'storage-restore'
            });
          }
          if (restoredStatuses || res.statusesChanged === true) {
            emitStatusesChanged({
              restored: true,
              restoredStatuses: restoredStatuses || {},
              restoredStatusCount: Number(res.restoredStatusCount) || Object.keys(restoredStatuses || {}).length,
              reason: 'storage-restore'
            });
          }
          const appliedPluginInPlace = Boolean(
            !isDeleteUndo
            && restoredSessionsCount === 0
            && res.pluginStorage
            && typeof res.pluginStorage === 'object'
            && applyPluginStorageToSnapshot(res.pluginStorage)
          );
          if (!appliedPluginInPlace || storageSnapshot.sessions.length === 0) {
            await refreshStatsFromProvider({ force: true });
            if (disposed) return;
          } else {
            syncTopbarPill();
          }
        } else {
          modalState.feedbackText = formatTemplate(copy.restoreErrorMsg, {
            reason: resolveLocalizedStorageErrorReason(res, copy, resolveLangNow())
          });
        }
      } catch (err) {
        if (disposed) return;
        modalState.busy = false;
        modalState.feedbackText = formatTemplate(copy.restoreErrorMsg, {
          reason: resolveLocalizedStorageErrorReason(err, copy, resolveLangNow())
        });
      }

      if (!disposed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    function openCleanupCenter(openOpts = {}) {
      if (!doc || !doc.body || disposed) return null;
      ensureStyles();
      try { __agSetHeadStyleGate('storage', true, doc); } catch { }

      const alreadyOpen = Boolean(modalRoot && modalRoot.isConnected !== false);
      if (!alreadyOpen) {
        const explicitTrigger = openOpts?.triggerEl || null;
        const activeEl = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
        cleanupReturnFocusEl = explicitTrigger || activeEl || topbarPill || null;
      }

      const explicitFocusCid = normalizeCleanSessionId(openOpts?.focusSessionId || '');
      if (explicitFocusCid) {
        modalState.focusedSessionId = explicitFocusCid;
        modalState.inspectedSessionId = explicitFocusCid;
      } else if (!alreadyOpen) {
        const curCid = resolveActiveConversationIdNow();
        if (curCid) {
          modalState.focusedSessionId = curCid;
          if (!modalState.inspectedSessionId) modalState.inspectedSessionId = curCid;
        }
      }

      if (openOpts?.initialTab === 'focus' || openOpts?.initialTab === 'all' || openOpts?.initialTab === 'cache') {
        modalState.activeTab = openOpts.initialTab;
      } else if (explicitFocusCid) {
        modalState.activeTab = 'focus';
      } else if (!alreadyOpen) {
        modalState.activeTab = 'all';
      }

      if (openOpts && VALID_SORT_KEYS.has(openOpts.sortBy)) {
        modalState.sortBy = openOpts.sortBy;
        modalState.sortDir = openOpts.sortBy === 'time' ? 'asc' : 'desc';
      }
      if (openOpts && VALID_AGE_FILTERS.has(openOpts.ageFilter)) {
        modalState.ageFilter = openOpts.ageFilter;
      }

      modalState.pendingAutoSelectOnFirstFetch = false;
      if (modalState.selectedIds.size === 0 && openOpts?.autoSelectReclaimable !== false) {
        const nowMs = Date.now();
        for (const sess of storageSnapshot.sessions) {
          if ((Number(sess.reclaimableBytes) || 0) > 0 && !isSessionProtectedFromBatch(sess, nowMs)) {
            modalState.selectedIds.add(sess.conversationId);
          }
        }
        if (storageSnapshot.sessions.length === 0 && openOpts?.refreshOnOpen !== false && typeof options.fetchStorageStats === 'function') {
          modalState.pendingAutoSelectOnFirstFetch = true;
        }
      }

      if (!modalRoot || modalRoot.isConnected === false) {
        modalRoot = doc.createElement('div');
        modalRoot.id = CLEANUP_MODAL_ID;
        markStoragePluginOwnedNode(modalRoot);
        modalRoot.addEventListener('click', () => {
          if (modalState.busy) return;
          if (modalState.confirmModal) {
            closeConfirmModalSafely({ restoreFocus: true });
            renderCleanupModalContents();
            return;
          }
          closeCleanupCenter();
        });
        doc.body.appendChild(modalRoot);
      }

      if (!keydownHandler && typeof doc.addEventListener === 'function') {
        keydownHandler = (ev) => {
          if (!ev || ev.isComposing === true || ev.keyCode === 229 || ev.which === 229) return;
          if (!modalRoot || modalRoot.isConnected === false) return;
          if (ev.key === 'Escape') {
            if (searchComposing && modalRefs?.searchInput && (ev.target === modalRefs.searchInput || doc.activeElement === modalRefs.searchInput)) {
              return;
            }
            ev.preventDefault?.();
            ev.stopPropagation?.();
            if (modalState.confirmModal && !modalState.busy) {
              closeConfirmModalSafely({ restoreFocus: true });
              renderCleanupModalContents();
              return;
            }
            if (!modalState.busy) closeCleanupCenter();
            return;
          }
          if (ev.key === 'Tab') {
            const trapContainer = (modalState.confirmModal && modalRefs?.confirmOverlay && !modalRefs.confirmOverlay.hidden)
              ? (modalRefs.confirmOverlay.querySelector?.('.ag-scc-confirm-card') || modalRefs.confirmOverlay)
              : (modalRefs?.drawer || modalRoot.querySelector?.('.ag-scc-drawer') || modalRoot);
            const focusables = collectModalFocusableElements(trapContainer);
            if (focusables.length === 0) {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              try { trapContainer.focus?.(); } catch { }
              return;
            }
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            const active = doc.activeElement;
            const inTrap = Boolean(active && typeof trapContainer.contains === 'function' && trapContainer.contains(active));
            if (ev.shiftKey) {
              if (!inTrap || active === first || active === trapContainer) {
                ev.preventDefault?.();
                ev.stopPropagation?.();
                try { last.focus?.(); } catch { }
              }
            } else if (!inTrap || active === last || active === trapContainer) {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              try { first.focus?.(); } catch { }
            }
          }
        };
        doc.addEventListener('keydown', keydownHandler, true);
      }

      ensureSharedModalWatchers({ observeDom: true });
      renderCleanupModalContents();
      if (!alreadyOpen) {
        try { modalRoot.querySelector?.('#ag-scc-close-btn')?.focus?.(); } catch { }
      }

      if (openOpts?.refreshOnOpen !== false && typeof options.fetchStorageStats === 'function') {
        refreshStatsFromProvider().catch(() => {});
      }
      return modalRoot;
    }

    function closeCleanupCenter(closeOpts = {}) {
      modalState.pendingAutoSelectOnFirstFetch = false;
      closeConfirmModalSafely({ restoreFocus: false });
      cleanupActiveDragListeners();
      detachListVirtualScroll();
      cancelSearchDebounce();
      clearRescanVisualTimers();
      resetClearDraftsArm();
      resetClearBookmarksArm();
      resetClearDecorArm();
      resetEmptyVaultArm();
      if (keydownHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', keydownHandler, true); } catch { }
      }
      keydownHandler = null;
      const wasOpen = Boolean(modalRoot && modalRoot.isConnected !== false);
      if (modalRoot) {
        try { modalRoot.remove(); } catch { }
      }
      modalRoot = null;
      modalRefs = null;
      searchComposing = false;
      if (topbarPopover?.getAttribute?.('data-open') !== 'true') {
        try { __agSetHeadStyleGate('storage', false, doc); } catch { }
      }
      try { doc?.getElementById?.(CLEANUP_MODAL_ID)?.remove?.(); } catch { }
      if (!isAnyOverlaySurfaceOpen()) {
        detachLiteModeAttrObserver();
      }
      if (!showTopbarPill && !showSidebarBadges) {
        detachSharedModalWatchers();
      }
      const returnFocusTarget = cleanupReturnFocusEl;
      cleanupReturnFocusEl = null;
      if (wasOpen && !disposed && closeOpts?.restoreFocus !== false) {
        restoreFocusSafely(returnFocusTarget, topbarPill);
      }
    }

    function syncAllUi() {
      if (disposed) return;
      if (!started) {
        if (modalRoot && modalRoot.isConnected !== false) {
          ensureStyles();
          renderCleanupModalContents();
        }
        return;
      }
      if (showTopbarPill || showSidebarBadges || (modalRoot && modalRoot.isConnected !== false)) {
        ensureStyles();
      }
      syncSidebarBadges();
      syncTopbarPill();
      if (modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    function updateStorageSnapshot(nextSnapshot) {
      normalizeIncomingSnapshot(nextSnapshot);
      syncAllUi();
    }

    function setActiveConversationId(nextId) {
      const normalizedNext = normalizeCleanSessionId(nextId);
      const changed = normalizedNext.toLowerCase() !== activeConversationId.toLowerCase();
      activeConversationId = normalizedNext;
      if (changed) {
        closeTopbarPopover({ restoreFocus: false });
        resetClearDraftsArm();
        resetClearBookmarksArm();
      }
      syncTopbarPill();
      if (changed && modalRoot && modalRoot.isConnected !== false) {
        renderCleanupModalContents();
      }
    }

    function setTheme(nextTheme) {
      if (nextTheme === 'light' || nextTheme === 'dark') {
        currentTheme = nextTheme;
        syncAllUi();
      }
    }

    function setLang(nextLang) {
      if (nextLang) {
        currentLang = String(nextLang);
        syncAllUi();
      }
    }

    function cancelPendingMutationSync() {
      if (mutationSyncTimer !== null) {
        try {
          if (win && typeof win.clearTimeout === 'function') win.clearTimeout(mutationSyncTimer);
          else clearTimeout(mutationSyncTimer);
        } catch { }
        mutationSyncTimer = null;
      }
      if (mutationSyncRaf !== null) {
        try {
          if (win && typeof win.cancelAnimationFrame === 'function') win.cancelAnimationFrame(mutationSyncRaf);
          else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(mutationSyncRaf);
        } catch { }
        mutationSyncRaf = null;
      }
      pendingSidebarSync = false;
      pendingTopbarSync = false;
    }

    function flushScheduledMutationSync() {
      mutationSyncTimer = null;
      mutationSyncRaf = null;
      if (!started || disposed) {
        pendingSidebarSync = false;
        pendingTopbarSync = false;
        return;
      }
      if (isDocumentHidden()) {
        dirtyWhileHidden = true;
        if (pendingSidebarSync) dirtyHiddenSidebar = true;
        if (pendingTopbarSync) dirtyHiddenTopbar = true;
        return;
      }
      const doSidebar = pendingSidebarSync;
      const doTopbar = pendingTopbarSync;
      pendingSidebarSync = false;
      pendingTopbarSync = false;
      if (doSidebar) syncSidebarBadges();
      if (doTopbar) syncTopbarPill();
    }

    function scheduleMutationSync({ sidebar = false, topbar = false } = {}) {
      if (!started || disposed) return;
      if (sidebar) pendingSidebarSync = true;
      if (topbar) pendingTopbarSync = true;
      if (!pendingSidebarSync && !pendingTopbarSync) return;
      if (isDocumentHidden()) {
        dirtyWhileHidden = true;
        if (pendingSidebarSync) dirtyHiddenSidebar = true;
        if (pendingTopbarSync) dirtyHiddenTopbar = true;
        return;
      }
      if (mutationSyncTimer !== null || mutationSyncRaf !== null) return;
      const setT = (win && typeof win.setTimeout === 'function') ? win.setTimeout.bind(win) : setTimeout;
      mutationSyncTimer = setT(() => {
        mutationSyncTimer = null;
        if (!started || disposed) return;
        const raf = (win && typeof win.requestAnimationFrame === 'function')
          ? win.requestAnimationFrame.bind(win)
          : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
        if (raf) {
          mutationSyncRaf = raf(flushScheduledMutationSync);
        } else {
          flushScheduledMutationSync();
        }
      }, MUTATION_SYNC_DEBOUNCE_MS);
      mutationSyncTimer?.unref?.();
    }

    function detachSharedModalWatchers() {
      detachLiteModeWatchers();
      if (routeChangeHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('popstate', routeChangeHandler); } catch { }
        try { win.removeEventListener('hashchange', routeChangeHandler); } catch { }
      }
      routeChangeHandler = null;
      if (externalDraftsSyncHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener(DRAFTS_CHANGED_EVENT, externalDraftsSyncHandler); } catch { }
      }
      externalDraftsSyncHandler = null;
      if (paletteChangeHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag-host-theme-palette-change', paletteChangeHandler); } catch { }
      }
      paletteChangeHandler = null;
      if (externalRehomeSyncHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag-sidebar-batch-mutated', externalRehomeSyncHandler); } catch { }
      }
      externalRehomeSyncHandler = null;
    }

    function syncActiveThemeAttrsOnly() {
      if (disposed) return;
      const theme = resolveThemeNow();
      if (topbarWrap && topbarWrap.isConnected !== false) {
        topbarWrap.setAttribute('data-theme', theme);
      }
      if (topbarPopover && topbarPopover.isConnected !== false) {
        topbarPopover.setAttribute('data-theme', theme);
      }
      if (modalRoot && modalRoot.isConnected !== false) {
        modalRoot.setAttribute('data-theme', theme);
      }
    }

    function ensureSharedModalWatchers(watcherOpts = {}) {
      if (disposed) return;
      attachLiteModeWatchers({ observeDom: watcherOpts.observeDom === true });
      if (!win || typeof win.addEventListener !== 'function') return;
      if (!paletteChangeHandler) {
        paletteChangeHandler = () => {
          syncActiveThemeAttrsOnly();
        };
        try { win.addEventListener('ag-host-theme-palette-change', paletteChangeHandler); } catch { }
      }
      if (!routeChangeHandler) {
        routeChangeHandler = () => {
          if (disposed) return;
          closeTopbarPopover({ restoreFocus: false });
          resetClearDraftsArm();
          resetClearBookmarksArm();
          if (started && showTopbarPill) syncTopbarPill();
          if (modalRoot && modalRoot.isConnected !== false) {
            renderCleanupModalContents();
          }
        };
        try { win.addEventListener('popstate', routeChangeHandler); } catch { }
        try { win.addEventListener('hashchange', routeChangeHandler); } catch { }
      }
      if (!externalDraftsSyncHandler) {
        externalDraftsSyncHandler = (ev) => {
          if (disposed) return;
          const detail = ev && typeof ev === 'object' ? (ev.detail || ev) : null;
          if (!detail || detail.source !== 'composer-drafts') return;
          if (detail.clearedAll === true || detail.mode === 'all') {
            if (storageSnapshot.pluginStorage?.drafts) {
              applyPluginStorageToSnapshot({
                ...storageSnapshot.pluginStorage,
                drafts: {
                  ...storageSnapshot.pluginStorage.drafts,
                  totalCount: 0,
                  attachmentCount: 0,
                  attachmentBytes: 0,
                  activeCount: 0,
                  activeBytes: 0,
                  newChatCount: 0,
                  newChatBytes: 0,
                  newChatAttachmentCount: 0,
                  newChatScopeKeys: [],
                  orphanCount: 0,
                  orphanBytes: 0,
                  orphanAttachmentCount: 0,
                  orphanScopeKeys: [],
                  unreferencedBytes: 0,
                  reclaimableBytes: 0,
                  dataDirBytes: 0,
                  bySession: {},
                  byScope: {}
                }
              });
              if (started) syncAllUi();
              else if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
            }
          }
        };
        try { win.addEventListener(DRAFTS_CHANGED_EVENT, externalDraftsSyncHandler); } catch { }
      }
      if (!externalRehomeSyncHandler) {
        externalRehomeSyncHandler = (ev) => {
          if (disposed) return;
          const detail = ev && typeof ev === 'object' ? (ev.detail || ev) : null;
          const act = String(detail?.action || '').trim().toLowerCase();
          if (act !== 'rehome' && act !== 'rehome_undo') return;
          if ((modalRoot && modalRoot.isConnected !== false) || (started && (showTopbarPill || showSidebarBadges))) {
            void refreshStatsFromProvider({ force: true });
          }
        };
        try { win.addEventListener('ag-sidebar-batch-mutated', externalRehomeSyncHandler); } catch { }
      }
    }

    function detachLiveWatchers() {
      cancelPendingMutationSync();
      dirtyWhileHidden = false;
      dirtyHiddenSidebar = false;
      dirtyHiddenTopbar = false;
      if (observer) {
        try { observer.disconnect(); } catch { }
        observer = null;
      }
      if (docClickHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('click', docClickHandler, true); } catch { }
      }
      docClickHandler = null;
      if (popoverKeydownHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', popoverKeydownHandler, true); } catch { }
      }
      popoverKeydownHandler = null;
      if (visibilityChangeHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('visibilitychange', visibilityChangeHandler); } catch { }
      }
      if (visibilityChangeHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('focus', visibilityChangeHandler); } catch { }
      }
      visibilityChangeHandler = null;
      if (recentRenderedHandler) {
        const evtTarget = (win && typeof win.removeEventListener === 'function')
          ? win
          : (doc && typeof doc.removeEventListener === 'function' ? doc : null);
        if (evtTarget) {
          try { evtTarget.removeEventListener('ag-sidebar-recent-rendered', recentRenderedHandler); } catch { }
        }
      }
      recentRenderedHandler = null;
      if (disposed || !modalRoot || modalRoot.isConnected === false) {
        detachSharedModalWatchers();
      }
    }

    function ensureLiveWatchers() {
      if (disposed || !started || !doc) return;
      if (!showTopbarPill && !showSidebarBadges) {
        detachLiveWatchers();
        if (modalRoot && modalRoot.isConnected !== false) ensureSharedModalWatchers();
        return;
      }
      ensureSharedModalWatchers();
      if (showSidebarBadges) {
        if (!recentRenderedHandler) {
          const evtTarget = (win && typeof win.addEventListener === 'function')
            ? win
            : (doc && typeof doc.addEventListener === 'function' ? doc : null);
          if (evtTarget) {
            recentRenderedHandler = () => {
              if (disposed || !started || !showSidebarBadges) return;
              if (isDocumentHidden()) {
                dirtyWhileHidden = true;
                dirtyHiddenSidebar = true;
                return;
              }
              syncSidebarBadges();
            };
            evtTarget.addEventListener('ag-sidebar-recent-rendered', recentRenderedHandler);
          }
        }
      } else if (recentRenderedHandler) {
        const evtTarget = (win && typeof win.removeEventListener === 'function')
          ? win
          : (doc && typeof doc.removeEventListener === 'function' ? doc : null);
        if (evtTarget) {
          try { evtTarget.removeEventListener('ag-sidebar-recent-rendered', recentRenderedHandler); } catch { }
        }
        recentRenderedHandler = null;
      }
      if (!visibilityChangeHandler && typeof doc.addEventListener === 'function') {
        visibilityChangeHandler = () => {
          if (disposed || !started || isDocumentHidden()) return;
          if (!dirtyWhileHidden && !pendingSidebarSync && !pendingTopbarSync) return;
          const needSidebar = (dirtyHiddenSidebar || pendingSidebarSync) && showSidebarBadges;
          const needTopbar = (dirtyHiddenTopbar || pendingTopbarSync) && showTopbarPill;
          dirtyWhileHidden = false;
          dirtyHiddenSidebar = false;
          dirtyHiddenTopbar = false;
          pendingSidebarSync = false;
          pendingTopbarSync = false;
          if (needSidebar) syncSidebarBadges();
          if (needTopbar) syncTopbarPill();
          if (modalRoot && modalRoot.isConnected !== false) {
            renderCleanupModalContents();
          }
        };
        doc.addEventListener('visibilitychange', visibilityChangeHandler);
        if (win && typeof win.addEventListener === 'function') {
          try { win.addEventListener('focus', visibilityChangeHandler); } catch { }
        }
      }
      if (showTopbarPill) {
        if (!docClickHandler && typeof doc.addEventListener === 'function') {
          docClickHandler = (ev) => {
            if (!topbarPopover || !topbarWrap) return;
            if (topbarPopover.getAttribute('data-open') === 'true') {
              const target = ev?.target;
              const inWrap = target && typeof topbarWrap.contains === 'function' && topbarWrap.contains(target);
              const inPop = target && typeof topbarPopover.contains === 'function' && topbarPopover.contains(target);
              if (target && !inWrap && !inPop) {
                closeTopbarPopover();
              }
            }
          };
          doc.addEventListener('click', docClickHandler, true);
        }
        if (!popoverKeydownHandler && typeof doc.addEventListener === 'function') {
          popoverKeydownHandler = (ev) => {
            if (disposed || !ev || ev.key !== 'Escape' || ev.isComposing === true || ev.keyCode === 229 || ev.which === 229) return;
            if (modalRoot && modalRoot.isConnected !== false) return;
            if (topbarPopover && topbarPopover.getAttribute('data-open') === 'true') {
              ev.preventDefault?.();
              ev.stopPropagation?.();
              closeTopbarPopover({ restoreFocus: true });
            }
          };
          doc.addEventListener('keydown', popoverKeydownHandler, true);
        }
      } else {
        if (docClickHandler && typeof doc.removeEventListener === 'function') {
          try { doc.removeEventListener('click', docClickHandler, true); } catch { }
          docClickHandler = null;
        }
        if (popoverKeydownHandler && typeof doc.removeEventListener === 'function') {
          try { doc.removeEventListener('keydown', popoverKeydownHandler, true); } catch { }
          popoverKeydownHandler = null;
        }
      }

      const isPluginOwnedMutationNode = (n) => {
        if (!n) return true;
        if (n.nodeType !== 1 && typeof n.getAttribute !== 'function') return true;
        if (n.id === TOPBAR_WRAP_ID || n.id === TOPBAR_POPOVER_ID || n.id === CLEANUP_MODAL_ID || n.id === STYLE_ID || n.id === SAFE_DELETE_MODAL_STYLE_ID || n.id === 'ag-safe-delete-confirm-modal') return true;
        if (n.getAttribute?.('data-ag-ws-owned') === 'true') return true;
        if (n.getAttribute?.(SIDEBAR_BADGE_ATTR) === 'true') return true;
        if (n.getAttribute?.('data-ag-batch-checkbox') !== null) return true;
        if (typeof n.closest === 'function' && n.closest('#ag-topbar-storage-wrap, #ag-topbar-storage-popover, #ag-storage-cleanup-modal, #ag-context-meter, #ag-cmdk-nav-root, #ag-community-lounge-page, #ag-context-insights-page, [data-ag-ws-owned="true"], [data-ag-session-storage-badge="true"]')) {
          return true;
        }
        return false;
      };
      const isChatMessageAreaMutationTarget = (n) => {
        if (!n || n.nodeType !== 1) return false;
        const tid = typeof n.getAttribute === 'function' ? String(n.getAttribute('data-testid') || '') : '';
        if (tid === 'conversation-view' || tid === 'chat-messages' || tid === 'conversation-messages' || tid === 'agent-response' || tid === 'user-message' || tid === 'cascade-system-message-toolbar') {
          return true;
        }
        if (typeof n.closest === 'function') {
          if (n.closest('[data-testid="conversation-header"], [data-testid="pane-titlebar-toolbar"], [data-testid="conversation-list-sidebar"], [data-testid="conversation-row-sidebar"], [class*="@container/titlebar"]')) {
            return false;
          }
          if (n.closest('[data-testid="conversation-view"], [data-testid="chat-messages"], [data-testid="conversation-messages"], [data-testid="agent-response"], [data-testid="user-message"]')) {
            return true;
          }
        }
        return false;
      };
      const isSidebarOrHeaderNode = (n) => {
        if (!n || n.nodeType !== 1) return false;
        const tid = typeof n.getAttribute === 'function' ? String(n.getAttribute('data-testid') || '') : '';
        if (tid === 'conversation-row-sidebar' || tid === 'conversation-list-sidebar' || tid === 'left-sidebar') return 'sidebar';
        if (tid === 'conversation-header' || tid === 'pane-titlebar-toolbar' || tid === 'breadcrumb-segment') return 'topbar';
        const cls = typeof n.className === 'string' ? n.className : '';
        if (cls.includes('@container/titlebar') || cls.includes('conv-header')) return 'topbar';
        if (typeof n.closest === 'function') {
          if (n.closest('[data-testid="conversation-list-sidebar"], [data-testid="conversation-row-sidebar"], [data-testid="left-sidebar"]')) return 'sidebar';
          if (n.closest('[class*="@container/titlebar"], [data-testid="conversation-header"], [data-testid="pane-titlebar-toolbar"], .conv-header')) return 'topbar';
        }
        return '';
      };
      const MutationObs = win?.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
      if (!observer && doc?.body && options.observeMutations !== false) {
        const handleStorageMutations = (mutations) => {
          if (!started || disposed || isSyncingStorageDom) return;
          if (!showTopbarPill && !showSidebarBadges) return;
          if (isDocumentHidden()) {
            dirtyWhileHidden = true;
            if (showSidebarBadges) dirtyHiddenSidebar = true;
            if (showTopbarPill) dirtyHiddenTopbar = true;
            return;
          }
          let needSidebar = false;
          let needTopbar = false;
          for (let i = 0; i < mutations.length; i += 1) {
            const m = mutations[i];
            const t = m?.target;
            if (!t || isPluginOwnedMutationNode(t)) continue;
            if (m?.type === 'attributes') {
              if (showTopbarPill && (m.attributeName === 'data-focused' || m.attributeName === 'data-active' || m.attributeName === 'data-cascade-id')) {
                needTopbar = true;
              }
              continue;
            }
            if (isChatMessageAreaMutationTarget(t)) continue;
            const zone = isSidebarOrHeaderNode(t);
            if (zone === 'sidebar') {
              if (showSidebarBadges) needSidebar = true;
            } else if (zone === 'topbar') {
              if (showTopbarPill) needTopbar = true;
            } else {
              const added = m?.addedNodes || [];
              for (let j = 0; j < added.length; j += 1) {
                const an = added[j];
                if (!an || isPluginOwnedMutationNode(an) || isChatMessageAreaMutationTarget(an)) continue;
                const az = isSidebarOrHeaderNode(an);
                if (az === 'sidebar' && showSidebarBadges) needSidebar = true;
                else if (az === 'topbar' && showTopbarPill) needTopbar = true;
              }
              if (showTopbarPill && (!topbarWrap || topbarWrap.isConnected === false)) needTopbar = true;
            }
            if ((needSidebar || !showSidebarBadges) && (needTopbar || !showTopbarPill)) break;
          }
          if (needSidebar || needTopbar) {
            scheduleMutationSync({ sidebar: needSidebar, topbar: needTopbar });
          }
        };
        const sharedBusSsu = (win || doc.defaultView || (typeof window !== 'undefined' ? window : null))?.__AGHostDomMutationBus;
        if (sharedBusSsu && sharedBusSsu.doc === doc && sharedBusSsu.bodyAttrDomBus && typeof sharedBusSsu.bodyAttrDomBus.subscribe === 'function') {
          const unsubSsu = sharedBusSsu.bodyAttrDomBus.subscribe(handleStorageMutations);
          observer = { disconnect: unsubSsu };
        } else if (MutationObs) {
          observer = new MutationObs(handleStorageMutations);
          try {
            observer.observe(doc.body, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['data-focused', 'data-active', 'data-cascade-id']
            });
          } catch { }
        }
      }
    }

    function setDisplayOptions(nextOpts = {}) {
      const wasAnyVisible = showTopbarPill || showSidebarBadges;
      if (nextOpts && typeof nextOpts.showTopbarPill === 'boolean') {
        showTopbarPill = nextOpts.showTopbarPill;
      }
      if (nextOpts && typeof nextOpts.showSidebarBadges === 'boolean') {
        showSidebarBadges = nextOpts.showSidebarBadges;
      }
      if (disposed) return { showTopbarPill, showSidebarBadges };
      if (!showTopbarPill) removeTopbarPill();
      if (!showSidebarBadges) removeAllSidebarBadges();
      const isAnyVisible = showTopbarPill || showSidebarBadges;
      if (!isAnyVisible) {
        detachLiveWatchers();
        return { showTopbarPill, showSidebarBadges };
      }
      if (started) {
        ensureStyles();
        ensureLiveWatchers();
        syncAllUi();
        if (!wasAnyVisible && !hasFetchedStatsOnce && !refreshInFlightPromise && storageSnapshot.sessions.length === 0 && typeof options.fetchStorageStats === 'function') {
          refreshStatsFromProvider().catch(() => {});
        }
      }
      return { showTopbarPill, showSidebarBadges };
    }

    function start() {
      if (disposed) return;
      if (options.initialSnapshot && storageSnapshot.sessions.length === 0) {
        normalizeIncomingSnapshot(options.initialSnapshot);
      }
      if (started) {
        if (!showTopbarPill && !showSidebarBadges) {
          removeTopbarPill();
          removeAllSidebarBadges();
          detachLiveWatchers();
          return;
        }
        ensureStyles();
        ensureLiveWatchers();
        syncAllUi();
        return;
      }
      started = true;
      if (!showTopbarPill && !showSidebarBadges) {
        removeTopbarPill();
        removeAllSidebarBadges();
        detachLiveWatchers();
        return;
      }
      ensureStyles();
      ensureLiveWatchers();
      syncAllUi();
      if (typeof options.fetchStorageStats === 'function') {
        refreshStatsFromProvider().catch(() => {});
      }
    }

    function dispose() {
      disposed = true;
      started = false;
      statsRequestSeq += 1;
      cleanupReturnFocusEl = null;
      popoverReturnFocusEl = null;
      if (copiedResetTimer) {
        clearTimeout(copiedResetTimer);
        copiedResetTimer = null;
      }
      cancelSearchDebounce();
      clearRescanVisualTimers();
      resetClearDraftsArm();
      resetClearBookmarksArm();
      resetClearDecorArm();
      resetEmptyVaultArm();
      cleanupActiveDragListeners();
      detachListVirtualScroll();
      closeCleanupCenter({ restoreFocus: false });
      removeTopbarPill();
      removeAllSidebarBadges();
      removeStyles();
      detachLiveWatchers();
      detachLiteModeWatchers();
      knownTitlesById.clear();
    }

    return {
      start,
      mount: start,
      dispose,
      syncAllUi,
      syncSidebarBadges,
      syncTopbarPill,
      setDisplayOptions,
      getDisplayOptions: () => ({ showTopbarPill, showSidebarBadges }),
      hasStatsSnapshot: () => hasFetchedStatsOnce || storageSnapshot.sessions.length > 0,
      updateStorageSnapshot,
      refreshStatsFromProvider,
      setActiveConversationId,
      setTheme,
      setLang,
      openCleanupCenter,
      closeCleanupCenter,
      openTopbarPopover,
      closeTopbarPopover,
      positionTopbarPopover,
      clearCurrentSessionDraft,
      isCleanupCenterOpen: () => Boolean(modalRoot && modalRoot.isConnected !== false),
      getSnapshot: () => storageSnapshot,
      getHealthReport: () => buildFrontendHealthReport(storageSnapshot, { copy: getCopy() }),
      getLastCopiedHealthMarkdown: () => modalState.lastCopiedHealthMarkdown,
      getLastCopiedSessionMarkdown: () => modalState.lastCopiedSessionMarkdown || '',
      getStats: () => ({
        started,
        disposed,
        observerActive: Boolean(observer),
        visibilityListenerActive: Boolean(visibilityChangeHandler),
        dirtyWhileHidden,
        knownTitlesCount: knownTitlesById.size,
        hasPendingSync: Boolean(mutationSyncTimer !== null || mutationSyncRaf !== null),
        liteModeActive: isLiteModeActive()
      }),
      setOnlyHugeFilter: (flag) => {
        modalState.onlyHugeSessions = Boolean(flag);
        if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
      },
      setActiveTab: (tab) => {
        if (tab === 'focus' || tab === 'all' || tab === 'cache') {
          modalState.activeTab = tab;
          if (tab === 'cache') void refreshVaultTransactions();
          if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        }
      },
      getActiveTab: () => modalState.activeTab,
      getFocusedSessionId: () => modalState.focusedSessionId,
      setSortDirection: (dir) => {
        if (dir === 'asc' || dir === 'desc') {
          modalState.sortDir = dir;
          if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        }
      },
      setAgeFilter: (filter) => {
        if (VALID_AGE_FILTERS.has(filter)) {
          modalState.ageFilter = filter;
          if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
        }
      },
      setProtectRecent: (flag) => {
        modalState.protectRecent7d = Boolean(flag);
        if (modalRoot && modalRoot.isConnected !== false) renderCleanupModalContents();
      },
      getLayoutState: () => ({
        heightPx: modalState.modalHeightPx,
        inspectorWidthPx: modalState.inspectorWidthPx,
        overviewCollapsed: modalState.overviewCollapsed,
        maximized: modalState.maximized
      })
    };
  }

  const exportedApi = {
    STYLE_ID,
    SAFE_DELETE_MODAL_STYLE_ID,
    ensureSafeDeleteModalStyles,
    LITE_MODE_ATTR,
    LITE_MODE_EVENT_NAMES,
    LARGE_SESSION_WARN_BYTES,
    HEAVY_MEDIA_RATIO_THRESHOLD,
    HEAVY_MEDIA_MIN_BYTES,
    SVG_ICONS,
    SESSION_STORAGE_UI_I18N,
    normalizeCleanSessionId,
    resolveLocalizedStorageErrorReason,
    formatCompactBytes,
    formatFullBytes,
    computeCategoryPercentages,
    sortCleanupSessions,
    isHeavyMediaSession,
    buildStorageHealthReport: buildFrontendHealthReport,
    buildSessionStorageCss,
    createSafeDeleteConfirmModal,
    createSessionStorageUiController
  };

  if (rootScope && typeof rootScope === 'object') {
    rootScope.__AGSessionStorageUi = exportedApi;
  }
  if (typeof globalThis !== 'undefined' && globalThis && typeof globalThis === 'object') {
    globalThis.__AGSessionStorageUi = exportedApi;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
