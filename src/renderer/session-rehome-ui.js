(function (rootScope) {
  'use strict';

  const SESSION_REHOME_I18N = Object.freeze({
    'zh-CN': {
      menuAction: '更改所属项目...',
      outsideBannerCta: '并入项目',
      modalTitle: '更改会话所属项目',
      selectTargetLabel: '目标项目',
      outsideProjectLabel: '无项目 (outside-of-project)',
      loadingProjects: '正在加载已注册项目...',
      noProjectsFound: '未找到可用的本地注册项目',
      preflightLoading: '正在检查会话状态与安全条件...',
      laneLabelA: '0 轮原生重建 (Lane A)',
      laneLabelB: '冷会话原地重绑 (Lane B)',
      laneLabelB2: '免重启克隆重键 (Lane B2)',
      laneLabelC1: '脱敏洁净交接 (Lane C1)',
      laneDescA: '该会话尚无对话轮次，将在目标项目创建空白会话并清理原空壳。',
      laneDescB: '保留全部历史消息、产物与会话 ID，原地更新所属项目。',
      laneDescB2: '当前会话活跃中：将完整克隆全部历史消息与标题至目标项目（免重启立即可用）并归档原会话。',
      laneDescC1: '注意：此模式不会迁移原对话记录，而是在目标项目新建空白对话并将脱敏交接简报填入输入框待您确认发送，同时归档原会话。',
      c1BlockedReasonPrefix: '受安全/环境限制仅可使用脱敏交接：',
      reasonTargetNoFolder: '目标虚拟项目未绑定本地目录',
      reasonUnsupportedEnv: '源会话处于远程/Worktree/外部 CLI 等受限环境',
      reasonTrustEscalation: '目标项目自动执行权限更高，已阻止直接迁移',
      reasonSchemaDrift: '检测到宿主数据结构变化，已启用安全降级',
      fenceAutoHint: '迁移后将自动开启旧工作区写拦截围栏，防止误改原项目文件。',
      fenceNotInstalledHint: '当前未启用 AutoGuard 护栏，旧目录写拦截未激活。',
      optUseCleanHandoff: '改为仅新建空白脱敏交接会话 (Lane C1，不保留完整历史)',
      riskLow: '低风险',
      riskMedium: '中风险',
      riskHigh: '高风险',
      closureCount: '共涉及 {count} 个关联会话',
      warmthCold: '冷态',
      warmthWarm: '热态',
      trustOk: '信任检查通过',
      trustBlocked: '目标权限更高，已切换为洁净交接',
      optInheritTags: '复制会话标签',
      optInheritBookmarks: '复制会话书签',
      optInheritStatus: '复制会话状态',
      optArchiveSource: '归档原会话',
      btnCancel: '取消',
      btnConfirm: '确认迁移',
      btnConfirmC1: '新建空白交接会话',
      btnSubmitting: '正在迁移...',
      undoBarTitle: '会话项目归属已更新 ({lane})',
      undoBarTitleB2: '已保留完整历史并迁至目标项目 (B2)',
      undoBarTitleC1: '已新建交接会话 (C1)：交接简报已填入输入框，原会话已归档',
      btnUndo: '撤销',
      btnLiftFence: '解除旧目录围栏',
      btnClose: '关闭',
      undoSuccess: '已撤销迁移 ({mode})',
      fenceLifted: '已解除旧工作区写拦截围栏',
      quarantineDraftTitle: '迁前草稿已只读暂存（未自动回填发送框）',
      copyLabel: '复制',
      dismissLabel: '收起',
      batchQueueProgress: '顺序迁移队列：第 {current} / {total} 个会话（提交后自动继续下一个，取消则结束队列）'
    },
    'zh-TW': {
      menuAction: '變更所屬專案...',
      outsideBannerCta: '併入專案',
      modalTitle: '變更工作階段所屬專案',
      selectTargetLabel: '目標專案',
      outsideProjectLabel: '無專案 (outside-of-project)',
      loadingProjects: '正在載入已註冊專案...',
      noProjectsFound: '找不到可用的本機註冊專案',
      preflightLoading: '正在檢查工作階段狀態與安全條件...',
      laneLabelA: '0 輪原生重建 (Lane A)',
      laneLabelB: '冷態原地重綁 (Lane B)',
      laneLabelB2: '免重啟複製重鍵 (Lane B2)',
      laneLabelC1: '脫敏潔淨交接 (Lane C1)',
      laneDescA: '該工作階段尚無對話輪次，將在目標專案建立空白對話並清理原空殼。',
      laneDescB: '保留全部歷史訊息、產物與工作階段 ID，原地更新所屬專案。',
      laneDescB2: '目前工作階段活躍中：將完整複製全部歷史訊息與標題至目標專案（免重啟立即可用）並封存原工作階段。',
      laneDescC1: '注意：此模式不會遷移原對話紀錄，而是在目標專案新建空白對話並將脫敏交接簡報填入輸入框待您確認送出，同時封存原工作階段。',
      c1BlockedReasonPrefix: '受安全/環境限制僅可使用脫敏交接：',
      reasonTargetNoFolder: '目標虛擬專案未綁定本機目錄',
      reasonUnsupportedEnv: '來源工作階段處於遠端/Worktree/外部 CLI 等受限環境',
      reasonTrustEscalation: '目標專案自動執行權限較高，已阻止直接遷移',
      reasonSchemaDrift: '偵測到宿主資料結構變化，已啟用安全降級',
      fenceAutoHint: '遷移後將自動開啟舊工作區寫入攔截圍欄，防止誤改原專案檔案。',
      fenceNotInstalledHint: '目前未啟用 AutoGuard 護欄，舊目錄寫入攔截未啟用。',
      optUseCleanHandoff: '改為僅新建空白脫敏交接對話 (Lane C1，不保留完整歷史)',
      riskLow: '低風險',
      riskMedium: '中風險',
      riskHigh: '高風險',
      closureCount: '共涉及 {count} 個關聯工作階段',
      warmthCold: '冷態',
      warmthWarm: '熱態',
      trustOk: '信任檢查通過',
      trustBlocked: '目標權限較高，已切換為潔淨交接',
      optInheritTags: '複製工作階段標籤',
      optInheritBookmarks: '複製工作階段書籤',
      optInheritStatus: '複製工作階段狀態',
      optArchiveSource: '封存原工作階段',
      btnCancel: '取消',
      btnConfirm: '確認遷移',
      btnConfirmC1: '新建空白交接對話',
      btnSubmitting: '正在遷移...',
      undoBarTitle: '工作階段專案歸屬已更新 ({lane})',
      undoBarTitleB2: '已保留完整歷史並遷至目標專案 (B2)',
      undoBarTitleC1: '已新建交接對話 (C1)：交接簡報已填入輸入框，原工作階段已封存',
      btnUndo: '復原',
      btnLiftFence: '解除舊目錄圍欄',
      btnClose: '關閉',
      undoSuccess: '已復原遷移 ({mode})',
      fenceLifted: '已解除舊工作區寫入攔截圍欄',
      quarantineDraftTitle: '遷前草稿已唯讀暫存（未自動回填傳送框）',
      copyLabel: '複製',
      dismissLabel: '收起',
      batchQueueProgress: '順序遷移佇列：第 {current} / {total} 個工作階段（提交後自動繼續下一個，取消則結束佇列）'
    },
    en: {
      menuAction: 'Move to project...',
      outsideBannerCta: 'Move to project',
      modalTitle: 'Change Session Project',
      selectTargetLabel: 'Target project',
      outsideProjectLabel: 'No project (outside-of-project)',
      loadingProjects: 'Loading registered projects...',
      noProjectsFound: 'No registered local projects found',
      preflightLoading: 'Checking session status and safety checks...',
      laneLabelA: '0-Turn Native Respawn (Lane A)',
      laneLabelB: 'Cold In-Place Rebind (Lane B)',
      laneLabelB2: 'Zero-Restart Clone Re-Key (Lane B2)',
      laneLabelC1: 'Sanitized Clean Handoff (Lane C1)',
      laneDescA: 'No turns recorded yet; creates a fresh session in the target project and removes the empty stub.',
      laneDescB: 'Preserves full history, artifacts, and session ID while rebinding the project in place.',
      laneDescB2: 'Active session: clones full history and title into the target project (zero restart) and archives the source.',
      laneDescC1: 'Note: this does NOT copy full conversation history. It opens a blank session in the target project with a sanitized handoff brief in the input box and archives the source.',
      c1BlockedReasonPrefix: 'Clean handoff only due to safety/environment guard: ',
      reasonTargetNoFolder: 'Target virtual project has no local folder',
      reasonUnsupportedEnv: 'Source session uses a remote, worktree, or external CLI environment',
      reasonTrustEscalation: 'Target project has higher auto-execution trust; in-place move blocked',
      reasonSchemaDrift: 'Host schema drift detected; downgraded safely to clean handoff',
      fenceAutoHint: 'A former-workspace write fence is enabled automatically after moving to prevent accidental edits to the old project.',
      fenceNotInstalledHint: 'AutoGuard hook is not enabled; former-workspace write fence is inactive.',
      optUseCleanHandoff: 'Use blank sanitized handoff session instead (Lane C1, drops full history)',
      riskLow: 'Low risk',
      riskMedium: 'Medium risk',
      riskHigh: 'High risk',
      closureCount: '{count} linked session(s) in closure',
      warmthCold: 'Cold',
      warmthWarm: 'Warm',
      trustOk: 'Trust check passed',
      trustBlocked: 'Higher target trust; switched to clean handoff',
      optInheritTags: 'Copy session tags',
      optInheritBookmarks: 'Copy session bookmarks',
      optInheritStatus: 'Copy session status',
      optArchiveSource: 'Archive source session',
      btnCancel: 'Cancel',
      btnConfirm: 'Move session',
      btnConfirmC1: 'Create blank handoff session',
      btnSubmitting: 'Moving...',
      undoBarTitle: 'Session project updated ({lane})',
      undoBarTitleB2: 'Full history moved to target project (B2)',
      undoBarTitleC1: 'Blank handoff session created (C1): brief placed in input box; source archived',
      btnUndo: 'Undo',
      btnLiftFence: 'Lift former-workspace fence',
      btnClose: 'Close',
      undoSuccess: 'Rehome undone ({mode})',
      fenceLifted: 'Former-workspace write fence lifted',
      quarantineDraftTitle: 'Pre-rehome draft quarantined (read-only)',
      copyLabel: 'Copy',
      dismissLabel: 'Dismiss',
      batchQueueProgress: 'Sequential rehome queue: session {current} of {total} (advances after move; cancel stops queue)'
    }
  });

  const REHOME_ICONS_SVG = Object.freeze({
    folderMove: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M10 13h6"/><path d="m13 10 3 3-3 3"/></svg>',
    undo: '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>',
    shield: '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
  });

  const STYLE_TAG_ID = 'ag-session-rehome-styles';
  const MODAL_TESTID = 'ag-session-rehome-modal';
  const UNDO_BAR_TESTID = 'ag-session-rehome-undo-bar';
  const CONTEXT_SESSION_TTL_MS = 2500;
  const SINGLE_SESSION_MENU_RE = /(?:rename|delete|archive|\u91cd\u547d\u540d|\u91cd\u65b0\u547d\u540d|\u5220\u9664|\u522a\u9664|\u5f52\u6863|\u6b78\u6a94|\u5c01\u5b58|\u540d\u524d\u3092\u5909\u66f4|\uc774\ub984\s*\ubcc0\uacbd)/i;
  const HOST_CUSTOMIZER_MENU_RE = /(?:group\s+by|sort\s+by|\u5206\u7ec4\u4f9d\u636e|\u5206\u7d44\u4f9d\u64da|\u5206\u7ec4\u65b9\u5f0f|\u6392\u5e8f\u65b9\u5f0f)/i;

  function markRehomeOwnedNode(node) {
    if (!node || typeof node.setAttribute !== 'function') return node;
    try { node.setAttribute('data-ag-ws-owned', 'true'); } catch { }
    try { node.setAttribute('data-ag-meter-ui', 'true'); } catch { }
    try { node.setAttribute('data-ag-plugin-i18n', 'true'); } catch { }
    try {
      if (typeof rootScope?.markPluginOwnedNode === 'function') {
        rootScope.markPluginOwnedNode(node);
      }
    } catch { }
    return node;
  }

  function resolveRehomeCopy(rawLang) {
    const normFn = rootScope && typeof rootScope.__AG_NORMALIZE_PANEL_LANG__ === 'function'
      ? rootScope.__AG_NORMALIZE_PANEL_LANG__
      : null;
    const lang = normFn ? normFn(rawLang) : (rawLang === 'en' ? 'en' : (rawLang === 'zh-TW' ? 'zh-TW' : 'zh-CN'));
    const localizeFn = rootScope && typeof rootScope.__AG_LOCALIZE_DICT__ === 'function'
      ? rootScope.__AG_LOCALIZE_DICT__
      : null;
    if (localizeFn) {
      try {
        const res = localizeFn(lang, SESSION_REHOME_I18N, 'sessionRehome');
        if (res && typeof res === 'object') return res;
      } catch { }
    }
    return SESSION_REHOME_I18N[lang] || SESSION_REHOME_I18N.en;
  }

  function formatTemplate(str, vars = {}) {
    return String(str || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
  }

  function buildSessionRehomeCss() {
    return [
      '.ag-rehome-backdrop{position:fixed;inset:0;z-index:2147483200;display:flex;align-items:center;justify-content:center;background:rgba(2,6,23,0.52);opacity:0;transition:opacity .16s ease;}',
      '.ag-rehome-backdrop[data-open="true"]{opacity:1;}',
      '.ag-rehome-dialog{width:460px;max-width:calc(100vw - 32px);border-radius:12px;padding:18px;background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,var(--ag-custom-panel-bg,#1d1e23)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#f4f4f6));border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.28)));box-shadow:0 20px 50px rgba(0,0,0,0.45);transform:translateY(6px);opacity:0;transition:transform .16s ease,opacity .16s ease;font-family:var(--ag-host-font-family,system-ui,-apple-system,sans-serif);font-size:13px;outline:none;}',
      '.ag-rehome-backdrop[data-open="true"] .ag-rehome-dialog{transform:translateY(0);opacity:1;}',
      '.ag-rehome-backdrop[data-panel-tone="light"] .ag-rehome-dialog,.ag-rehome-backdrop[data-theme="light"]:not([data-panel-tone="dark"]) .ag-rehome-dialog{background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,#ffffff));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#0f172a));border-color:var(--ag-host-control-border,var(--ag-host-border,rgba(15,23,42,0.16)));box-shadow:0 16px 40px rgba(15,23,42,0.16);}',
      '.ag-rehome-header{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:500;margin-bottom:12px;}',
      '.ag-rehome-field{display:flex;flex-direction:column;gap:6px;margin-bottom:12px;position:relative;}',
      '.ag-rehome-select-wrap{position:relative;width:100%;}',
      '.ag-rehome-select-native-proxy{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;pointer-events:none;opacity:0;}',
      '.ag-rehome-select-trigger{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.35)));background:var(--ag-panel-inset,var(--ag-panel-row-bg,rgba(128,128,128,0.12)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));font-size:13px;font-family:inherit;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;text-align:left;box-sizing:border-box;transition:background-color 110ms ease,border-color 110ms ease;}',
      '.ag-rehome-select-trigger:hover:not(:disabled){background:var(--ag-panel-row-bg,rgba(128,128,128,0.16));}',
      '.ag-rehome-select-trigger:focus-visible{outline:2px solid var(--ag-host-accent,#2563eb);outline-offset:2px;}',
      '.ag-rehome-select-trigger:disabled{opacity:0.6;cursor:not-allowed;}',
      '.ag-rehome-select-trigger-label{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.ag-rehome-select-trigger-caret{flex-shrink:0;opacity:0.8;display:inline-flex;align-items:center;}',
      '.ag-rehome-select-menu{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:2147483210;max-height:220px;overflow-y:auto;padding:4px;border-radius:9px;border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.35)));background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,var(--ag-custom-panel-bg,#1d1e23)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#f4f4f6));box-shadow:0 12px 30px rgba(0,0,0,0.4);display:flex;flex-direction:column;gap:2px;}',
      '.ag-rehome-select-menu[hidden]{display:none;}',
      '.ag-rehome-backdrop[data-panel-tone="light"] .ag-rehome-select-trigger,.ag-rehome-backdrop[data-theme="light"]:not([data-panel-tone="dark"]) .ag-rehome-select-trigger{background:var(--ag-panel-inset,var(--ag-panel-row-bg,#f8fafc));}',
      '.ag-rehome-backdrop[data-panel-tone="light"] .ag-rehome-select-menu,.ag-rehome-backdrop[data-theme="light"]:not([data-panel-tone="dark"]) .ag-rehome-select-menu{background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,#ffffff));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#0f172a));box-shadow:0 10px 26px rgba(15,23,42,0.16);}',
      '.ag-rehome-select-option{appearance:none;-webkit-appearance:none;width:100%;border:0;border-radius:6px;padding:7px 9px;background:transparent;color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));font-family:inherit;font-size:12.5px;text-align:left;cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;transition:background-color 90ms ease;}',
      '.ag-rehome-select-option:hover,.ag-rehome-select-option:focus-visible,.ag-rehome-select-option.is-active{background:var(--ag-panel-row-bg,rgba(128,128,128,0.16));outline:none;}',
      '.ag-rehome-select-option[aria-selected="true"]{background:var(--ag-host-accent-soft-bg,rgba(59,130,246,0.18));color:var(--ag-host-accent-on-soft,var(--ag-panel-popover-fg,var(--ag-host-fg,inherit)));font-weight:500;}',
      '.ag-rehome-card{padding:10px 12px;border-radius:8px;border:1px solid var(--ag-host-border,rgba(148,163,184,0.24));background:var(--ag-panel-row-bg,rgba(128,128,128,0.08));color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));margin-bottom:12px;display:flex;flex-direction:column;gap:6px;font-size:12px;}',
      '.ag-rehome-lane-desc{font-size:12px;line-height:1.45;color:var(--ag-panel-popover-fg-secondary,var(--ag-host-fg-secondary,var(--ag-panel-popover-fg,inherit)));}',
      '.ag-rehome-c1-warn{padding:8px 10px;border-radius:8px;border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(245,158,11,0.45)));background:var(--ag-panel-inset,var(--ag-panel-row-bg,rgba(245,158,11,0.1)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));font-size:12px;line-height:1.45;}',
      '.ag-rehome-fence-hint{font-size:11.5px;line-height:1.4;color:var(--ag-panel-popover-fg-secondary,var(--ag-host-fg-secondary,var(--ag-panel-popover-fg,inherit)));}',
      '.ag-rehome-fence-inactive{font-size:11.5px;line-height:1.4;color:#fbbf24;}',
      '.ag-rehome-backdrop[data-panel-tone="light"] .ag-rehome-fence-inactive,.ag-rehome-backdrop[data-theme="light"]:not([data-panel-tone="dark"]) .ag-rehome-fence-inactive{color:#92400e;}',
      '.ag-rehome-badges{display:flex;flex-wrap:wrap;gap:6px;}',
      '.ag-rehome-badge{padding:2px 8px;border-radius:999px;font-size:11px;border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.32)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));}',
      '.ag-rehome-options{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:12px;font-size:12px;}',
      '.ag-rehome-options label{display:inline-flex;align-items:center;gap:5px;cursor:pointer;}',
      '.ag-rehome-error{color:#fca5a5;font-size:12px;margin-bottom:10px;}',
      '.ag-rehome-backdrop[data-panel-tone="light"] .ag-rehome-error,.ag-rehome-backdrop[data-theme="light"]:not([data-panel-tone="dark"]) .ag-rehome-error{color:#b91c1c;}',
      '.ag-rehome-footer{display:flex;justify-content:flex-end;gap:8px;}',
      '.ag-rehome-btn{padding:7px 14px;border-radius:8px;border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.35)));background:transparent;color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));cursor:pointer;font-size:12px;display:inline-flex;align-items:center;gap:5px;transition:background-color 110ms ease,border-color 110ms ease;}',
      '.ag-rehome-btn:hover:not(:disabled){background:var(--ag-panel-row-bg,rgba(128,128,128,0.12));}',
      '.ag-rehome-btn:focus-visible{outline:2px solid var(--ag-host-accent,#2563eb);outline-offset:2px;}',
      '.ag-rehome-btn.is-primary{background:var(--ag-host-accent,#2563eb);border-color:var(--ag-host-accent,#2563eb);color:var(--ag-host-accent-fg,#ffffff);}',
      '.ag-rehome-btn:disabled{opacity:0.55;cursor:not-allowed;}',
      '.ag-rehome-undo-bar{position:fixed;right:18px;bottom:18px;z-index:2147483100;display:flex;align-items:center;gap:10px;padding:10px 14px;border-radius:10px;background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,var(--ag-custom-panel-bg,#1d1e23)));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#f4f4f6));border:1px solid var(--ag-host-control-border,var(--ag-host-border,rgba(148,163,184,0.3)));box-shadow:0 12px 32px rgba(0,0,0,0.36);font-size:12px;transform:translateY(0);opacity:1;transition:transform .16s ease,opacity .16s ease;}',
      '.ag-rehome-undo-bar[data-panel-tone="light"],.ag-rehome-undo-bar[data-theme="light"]:not([data-panel-tone="dark"]){background:var(--ag-panel-popover-bg,var(--ag-panel-elevated,#ffffff));color:var(--ag-panel-popover-fg,var(--ag-host-fg,#0f172a));border-color:var(--ag-host-control-border,var(--ag-host-border,rgba(15,23,42,0.16)));box-shadow:0 10px 26px rgba(15,23,42,0.14);}',
      '.ag-rehome-outside-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--ag-host-accent-border,var(--ag-host-control-border,rgba(148,163,184,0.35)));background:var(--ag-host-accent-soft-bg,rgba(59,130,246,0.14));color:var(--ag-host-accent-on-soft,var(--ag-host-fg,inherit));cursor:pointer;font-size:12px;line-height:1.2;-webkit-app-region:no-drag;app-region:no-drag;transition:transform .12s ease,opacity .12s ease;}',
      '.ag-rehome-outside-pill:hover{transform:translateY(-1px);}',
      '.ag-rehome-outside-pill:focus-visible{outline:2px solid var(--ag-host-accent,#2563eb);outline-offset:2px;}',
      '.ag-rehome-menu-sep{height:1px;margin:4px -4px;background:var(--ag-host-border,rgba(148,163,184,0.2));pointer-events:none;}',
      '.ag-rehome-menu-item{appearance:none;-webkit-appearance:none;display:flex;align-items:center;gap:8px;width:100%;margin:0;padding:6px 8px;border:0;background:transparent;color:var(--ag-panel-popover-fg,var(--ag-host-fg,inherit));cursor:default;font-family:inherit;font-size:inherit;font-weight:400;line-height:1.4;text-align:left;border-radius:6px;box-sizing:border-box;outline:none;user-select:none;transition:background-color 110ms ease,color 110ms ease;}',
      '.ag-rehome-menu-item:hover,.ag-rehome-menu-item:focus-visible,.ag-rehome-menu-item.is-highlighted,.ag-rehome-menu-item[data-highlighted]{background:var(--ag-panel-row-bg,rgba(128,128,128,0.16));}',
      '.ag-rehome-menu-item:focus-visible{outline:1.5px solid var(--ag-host-accent-border,var(--ag-host-control-border,rgba(148,163,184,0.5)));outline-offset:-1.5px;}',
      '.ag-rehome-menu-item-icon{display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;color:currentColor;}',
      '.ag-rehome-menu-item-icon svg{display:block;flex-shrink:0;}',
      '.ag-rehome-menu-item-label{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      'body[data-ag-lite-mode="true"] .ag-rehome-backdrop,body[data-ag-lite-mode="true"] .ag-rehome-dialog,body[data-ag-lite-mode="true"] .ag-rehome-btn,body[data-ag-lite-mode="true"] .ag-rehome-undo-bar,body[data-ag-lite-mode="true"] .ag-rehome-outside-pill,body[data-ag-lite-mode="true"] .ag-rehome-select-trigger,body[data-ag-lite-mode="true"] .ag-rehome-select-option,body[data-ag-lite-mode="true"] .ag-rehome-menu-item,[data-lite="true"] .ag-rehome-backdrop,[data-lite="true"] .ag-rehome-dialog,[data-lite="true"] .ag-rehome-btn,[data-lite="true"] .ag-rehome-undo-bar,[data-lite="true"] .ag-rehome-outside-pill,[data-lite="true"] .ag-rehome-select-trigger,[data-lite="true"] .ag-rehome-select-option,[data-lite="true"] .ag-rehome-menu-item{transition:none !important;animation:none !important;}',
      'body[data-ag-lite-mode="true"] .ag-rehome-dialog,body[data-ag-lite-mode="true"] .ag-rehome-undo-bar,body[data-ag-lite-mode="true"] .ag-rehome-select-menu,[data-lite="true"] .ag-rehome-dialog,[data-lite="true"] .ag-rehome-undo-bar,[data-lite="true"] .ag-rehome-select-menu{box-shadow:0 4px 12px rgba(0,0,0,0.22);}',
      '@media (prefers-reduced-motion:reduce){.ag-rehome-backdrop,.ag-rehome-dialog,.ag-rehome-btn,.ag-rehome-undo-bar,.ag-rehome-outside-pill,.ag-rehome-select-trigger,.ag-rehome-select-option,.ag-rehome-menu-item{transition:none !important;animation:none !important;}}'
    ].join('\n');
  }

  function createSessionRehomeController(options = {}) {
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const win = options.window || (typeof window !== 'undefined' ? window : null);
    let disposed = false;
    let started = false;
    let backdropEl = null;
    let undoBarEl = null;
    let outsidePillEl = null;
    let activeState = null;
    let modalOpenSeq = 0;
    let preflightSeq = 0;
    let lastContextSessionId = '';
    let lastContextSessionAt = 0;
    let contextMenuHandler = null;
    let kebabClickHandler = null;
    let modalKeydownHandler = null;
    let openerFocusEl = null;
    let activeSelectMenuOpen = false;
    let menuObserver = null;
    let pillSyncTimer = null;
    let routeSyncListener = null;
    let themeSyncListener = null;

    const getLang = () => (typeof options.getLang === 'function' ? options.getLang() : 'zh-CN');
    const getTheme = () => (typeof options.getTheme === 'function' ? options.getTheme() : 'dark');
    const getCopy = () => resolveRehomeCopy(getLang());

    function resolvePanelToneNow(fallbackTheme) {
      const docTone = doc?.documentElement?.getAttribute?.('data-ag-popover-tone')
        || doc?.getElementById?.('ag-context-meter')?.getAttribute?.('data-panel-tone')
        || doc?.documentElement?.getAttribute?.('data-panel-tone')
        || '';
      if (docTone === 'light' || docTone === 'dark') return docTone;
      return fallbackTheme === 'light' ? 'light' : 'dark';
    }

    function syncThemeToNode(targetNode) {
      if (!targetNode) return;
      const theme = getTheme() === 'light' ? 'light' : 'dark';
      const panelTone = resolvePanelToneNow(theme);
      try { targetNode.setAttribute?.('data-theme', theme); } catch { }
      try { targetNode.setAttribute?.('data-panel-tone', panelTone); } catch { }
      if (typeof options.syncThemeTarget === 'function') {
        try { options.syncThemeTarget(targetNode); } catch { }
      }
    }

    function syncActiveThemeNodes() {
      if (backdropEl) syncThemeToNode(backdropEl);
      if (undoBarEl) syncThemeToNode(undoBarEl);
      if (outsidePillEl) syncThemeToNode(outsidePillEl);
    }

    async function invokeAction(payload) {
      if (typeof options.invokeBatchAction === 'function') {
        return await options.invokeBatchAction(payload);
      }
      if (typeof options.invokeBackend === 'function') {
        return await options.invokeBackend(payload);
      }
      const ht = rootScope?.AGHostTransport || win?.AGHostTransport || null;
      if (ht && typeof ht.invoke === 'function') {
        return await ht.invoke('/session-batch-action', payload);
      }
      return { ok: false, error: 'transport_unavailable' };
    }

    function dispatchCustom(name, detail) {
      if (!win || typeof win.dispatchEvent !== 'function') return;
      try {
        const Ctor = typeof win.CustomEvent === 'function'
          ? win.CustomEvent
          : (typeof CustomEvent === 'function' ? CustomEvent : null);
        win.dispatchEvent(Ctor ? new Ctor(name, { detail }) : { type: name, detail });
      } catch { }
    }

    function resolveRouter() {
      if (typeof options.navigateTo === 'function') {
        return { navigate: ({ to }) => options.navigateTo(to) };
      }
      try {
        const sbr = rootScope?.AGSidebarRecent || win?.AGSidebarRecent || null;
        const services = sbr && typeof sbr.resolveRecentHostServices === 'function'
          ? sbr.resolveRecentHostServices(doc, win)
          : null;
        if (services?.router && typeof services.router.navigate === 'function') {
          return services.router;
        }
      } catch { }
      return null;
    }

    function ensureStyles() {
      if (!doc || !doc.head) return;
      if (doc.getElementById?.(STYLE_TAG_ID)) return;
      const st = doc.createElement('style');
      st.id = STYLE_TAG_ID;
      st.textContent = buildSessionRehomeCss();
      doc.head.appendChild(st);
    }

    async function flushComposerDraftsLosslessly(scopeKeys = []) {
      const waiters = [];
      const flushedSnapshots = [];
      dispatchCustom('ag:composer-drafts-flush', { scopeKeys, waiters, flushedSnapshots });
      if (waiters.length > 0) {
        await Promise.all(waiters.map((p) => Promise.resolve(p).catch(() => { })));
      }
      return flushedSnapshots;
    }

    function detachModalKeydown() {
      if (modalKeydownHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', modalKeydownHandler, true); } catch { }
      }
      modalKeydownHandler = null;
    }

    function listFocusableElementsInDialog() {
      if (!backdropEl) return [];
      const dialog = backdropEl.firstChild;
      if (!dialog || typeof dialog.querySelectorAll !== 'function') return [];
      const nodes = Array.from(dialog.querySelectorAll('button:not([disabled]), [tabindex="0"], input:not([disabled])') || []);
      return nodes.filter((el) => el && el.hidden !== true && el.getAttribute?.('aria-hidden') !== 'true');
    }

    function focusFirstModalControl() {
      if (!backdropEl || backdropEl.hidden) return;
      const focusables = listFocusableElementsInDialog();
      const target = focusables[0] || backdropEl.firstChild;
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch { try { target.focus(); } catch { } }
      }
    }

    function attachModalKeydown() {
      detachModalKeydown();
      if (!doc || typeof doc.addEventListener !== 'function') return;
      modalKeydownHandler = (ev) => {
        if (disposed || !activeState || !backdropEl || backdropEl.hidden) return;
        if (ev.key === 'Escape') {
          if (activeSelectMenuOpen) {
            activeSelectMenuOpen = false;
            try { ev.preventDefault?.(); ev.stopPropagation?.(); } catch { }
            renderModalContent();
            const trig = backdropEl?.querySelector?.('[data-testid="ag-rehome-project-trigger"]');
            try { trig?.focus?.({ preventScroll: true }); } catch { try { trig?.focus?.(); } catch { } }
            return;
          }
          try { ev.preventDefault?.(); ev.stopPropagation?.(); } catch { }
          closeModal();
          return;
        }
        if (ev.key === 'Tab') {
          const focusables = listFocusableElementsInDialog();
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const cur = doc.activeElement;
          if (ev.shiftKey) {
            if (!cur || cur === first || !backdropEl.contains?.(cur)) {
              try { ev.preventDefault?.(); } catch { }
              try { last.focus?.(); } catch { }
            }
          } else if (cur === last || !backdropEl.contains?.(cur)) {
            try { ev.preventDefault?.(); } catch { }
            try { first.focus?.(); } catch { }
          }
        }
      };
      try { doc.addEventListener('keydown', modalKeydownHandler, true); } catch { }
    }

    function closeModal() {
      modalOpenSeq += 1;
      preflightSeq += 1;
      activeState = null;
      activeSelectMenuOpen = false;
      detachModalKeydown();
      if (backdropEl) {
        backdropEl.setAttribute('data-open', 'false');
        backdropEl.hidden = true;
      }
      const prevOpener = openerFocusEl;
      openerFocusEl = null;
      if (prevOpener && prevOpener.isConnected !== false && typeof prevOpener.focus === 'function') {
        try { prevOpener.focus({ preventScroll: true }); } catch { try { prevOpener.focus(); } catch { } }
      }
    }

    function clearUndoBar() {
      if (undoBarEl && undoBarEl.parentNode) {
        undoBarEl.parentNode.removeChild(undoBarEl);
      }
      undoBarEl = null;
    }

    function showUndoBar({ txId, laneUsed, sessionId, hasFence, undoAvailable, autoGuardHookInstalled }) {
      if (disposed || !doc?.body) return;
      clearUndoBar();
      const copy = getCopy();
      const bar = doc.createElement('div');
      bar.className = 'ag-rehome-undo-bar';
      bar.setAttribute('data-testid', UNDO_BAR_TESTID);
      bar.setAttribute('role', 'status');
      markRehomeOwnedNode(bar);

      const title = doc.createElement('span');
      const resolvedLane = String(laneUsed || 'B').toUpperCase();
      title.textContent = resolvedLane === 'C1'
        ? (copy.undoBarTitleC1 || formatTemplate(copy.undoBarTitle, { lane: 'C1' }))
        : (resolvedLane === 'B2'
          ? (copy.undoBarTitleB2 || formatTemplate(copy.undoBarTitle, { lane: 'B2' }))
          : formatTemplate(copy.undoBarTitle, { lane: resolvedLane }));
      bar.appendChild(title);

      if (undoAvailable && txId) {
        const undoBtn = doc.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'ag-rehome-btn';
        undoBtn.setAttribute('data-testid', 'ag-rehome-undo-btn');
        undoBtn.innerHTML = `${REHOME_ICONS_SVG.undo}<span>${copy.btnUndo}</span>`;
        undoBtn.addEventListener('click', async () => {
          undoBtn.disabled = true;
          const res = await undoRehome(txId);
          if (res?.ok) {
            title.textContent = formatTemplate(copy.undoSuccess, { mode: res.undoMode || '' });
            undoBtn.hidden = true;
          } else {
            undoBtn.disabled = false;
          }
        });
        bar.appendChild(undoBtn);
      }

      if (hasFence && autoGuardHookInstalled !== false && sessionId) {
        const liftBtn = doc.createElement('button');
        liftBtn.type = 'button';
        liftBtn.className = 'ag-rehome-btn';
        liftBtn.setAttribute('data-testid', 'ag-rehome-lift-fence-btn');
        liftBtn.innerHTML = `${REHOME_ICONS_SVG.shield}<span>${copy.btnLiftFence}</span>`;
        liftBtn.addEventListener('click', async () => {
          liftBtn.disabled = true;
          const res = await liftQuarantine(sessionId);
          if (res?.ok) {
            title.textContent = copy.fenceLifted;
            liftBtn.hidden = true;
          } else {
            liftBtn.disabled = false;
          }
        });
        bar.appendChild(liftBtn);
      }

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ag-rehome-btn';
      closeBtn.setAttribute('data-testid', 'ag-rehome-undo-close-btn');
      closeBtn.textContent = copy.btnClose;
      closeBtn.addEventListener('click', clearUndoBar);
      bar.appendChild(closeBtn);

      doc.body.appendChild(bar);
      undoBarEl = bar;
      syncThemeToNode(bar);
    }

    async function undoRehome(txId) {
      const res = await invokeAction({ action: 'rehome_undo', txId });
      if (res && res.ok) {
        try {
          const st = rootScope?.AGSidebarStatus || win?.AGSidebarStatus || null;
          st?.invalidateHostSidebarContextCache?.(doc);
        } catch { }
        dispatchCustom('ag-sidebar-batch-mutated', {
          action: 'rehome_undo',
          restoredIds: res.restoredIds || [],
          undoMode: res.undoMode
        });
        dispatchCustom('ag:session-bookmarks-changed', {
          source: 'session-rehome',
          action: 'rehome_undo',
          cascadeIds: res.restoredIds || []
        });
        dispatchCustom('ag-session-status-changed', {
          source: 'session-rehome',
          action: 'rehome_undo',
          cascadeIds: res.restoredIds || []
        });
      }
      return res;
    }

    async function liftQuarantine(sessionId, reason = 'user_clicked_lift') {
      return await invokeAction({ action: 'rehome_quarantine_lift', sessionId, reason });
    }

    async function switchUninstantiatedDraftProject(sourceProjectId, targetProjectId) {
      const srcKey = `draft:new:${String(sourceProjectId || 'default').trim()}`;
      const dstKey = `draft:new:${String(targetProjectId || 'default').trim()}`;
      const flushed = await flushComposerDraftsLosslessly([srcKey]);
      const movedText = flushed.find((item) => item.scopeKey === srcKey)?.text || '';
      dispatchCustom('ag:composer-drafts-changed', {
        restored: true,
        scopeKeys: [dstKey],
        movedFrom: srcKey,
        text: movedText
      });
      return { ok: true, laneUsed: 'A1', sourceScopeKey: srcKey, targetScopeKey: dstKey, movedText };
    }

    function ensureModalDom() {
      if (backdropEl || !doc?.body) return;
      ensureStyles();
      const backdrop = doc.createElement('div');
      backdrop.className = 'ag-rehome-backdrop';
      backdrop.setAttribute('data-testid', MODAL_TESTID);
      backdrop.setAttribute('role', 'dialog');
      backdrop.setAttribute('aria-modal', 'true');
      markRehomeOwnedNode(backdrop);
      backdrop.hidden = true;

      const dialog = doc.createElement('div');
      dialog.className = 'ag-rehome-dialog';
      dialog.setAttribute('tabindex', '-1');
      backdrop.appendChild(dialog);
      backdrop.addEventListener('click', (ev) => {
        if (ev.target === backdrop) {
          closeModal();
          return;
        }
        if (activeSelectMenuOpen && !ev.target?.closest?.('.ag-rehome-select-wrap')) {
          activeSelectMenuOpen = false;
          renderModalContent();
        }
      });

      doc.body.appendChild(backdrop);
      backdropEl = backdrop;
    }

    function formatProjectOptionLabel(p, copy) {
      if (!p) return '';
      return p.isOutsideOfProject ? copy.outsideProjectLabel : `${p.name} (${p.workspacePaths?.[0] || p.id})`;
    }

    function renderModalContent() {
      if (!backdropEl || !activeState) return;
      const copy = getCopy();
      const dialog = backdropEl.firstChild;
      if (!dialog) return;
      const prevActiveEl = doc?.activeElement || null;
      const hadFocusInside = Boolean(prevActiveEl && backdropEl.contains?.(prevActiveEl));
      const prevFocusTestId = hadFocusInside ? (prevActiveEl.getAttribute?.('data-testid') || '') : '';
      dialog.innerHTML = '';

      const header = doc.createElement('div');
      header.className = 'ag-rehome-header';
      header.innerHTML = `${REHOME_ICONS_SVG.folderMove}<span>${copy.modalTitle}</span>`;
      dialog.appendChild(header);

      if (activeState.queueTotal > 1) {
        const queueBanner = doc.createElement('div');
        queueBanner.className = 'ag-rehome-badge';
        queueBanner.setAttribute('data-testid', 'ag-rehome-queue-banner');
        queueBanner.textContent = formatTemplate(copy.batchQueueProgress, {
          current: activeState.queueIndex || 1,
          total: activeState.queueTotal
        });
        dialog.appendChild(queueBanner);
      }

      const field = doc.createElement('div');
      field.className = 'ag-rehome-field';
      const label = doc.createElement('label');
      label.textContent = copy.selectTargetLabel;

      const selectWrap = doc.createElement('div');
      selectWrap.className = 'ag-rehome-select-wrap';
      const selectProxy = doc.createElement('select');
      selectProxy.className = 'ag-rehome-select-native-proxy';
      selectProxy.setAttribute('data-testid', 'ag-rehome-project-select');
      selectProxy.setAttribute('aria-hidden', 'true');
      selectProxy.setAttribute('tabindex', '-1');

      const triggerBtn = doc.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.className = 'ag-rehome-select-trigger';
      triggerBtn.setAttribute('data-testid', 'ag-rehome-project-trigger');
      triggerBtn.setAttribute('role', 'combobox');
      triggerBtn.setAttribute('aria-haspopup', 'listbox');
      triggerBtn.setAttribute('aria-expanded', activeSelectMenuOpen ? 'true' : 'false');
      triggerBtn.setAttribute('aria-label', copy.selectTargetLabel);

      const triggerLabel = doc.createElement('span');
      triggerLabel.className = 'ag-rehome-select-trigger-label';
      const triggerCaret = doc.createElement('span');
      triggerCaret.className = 'ag-rehome-select-trigger-caret';
      triggerCaret.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
      triggerBtn.appendChild(triggerLabel);
      triggerBtn.appendChild(triggerCaret);

      const menuEl = doc.createElement('div');
      menuEl.className = 'ag-rehome-select-menu';
      menuEl.setAttribute('role', 'listbox');
      menuEl.setAttribute('data-testid', 'ag-rehome-project-menu');
      markRehomeOwnedNode(menuEl);
      menuEl.hidden = !activeSelectMenuOpen;

      const applySelectedProject = (nextId) => {
        const cleanId = String(nextId || '').trim();
        activeSelectMenuOpen = false;
        if (!activeState) return;
        activeState.selectedProjectId = cleanId;
        selectProxy.value = cleanId;
        void runPreflightForSelected();
      };

      if (activeState.loadingProjects) {
        const opt = doc.createElement('option');
        opt.value = '';
        opt.textContent = copy.loadingProjects;
        selectProxy.appendChild(opt);
        selectProxy.disabled = true;
        triggerLabel.textContent = copy.loadingProjects;
        triggerBtn.disabled = true;
        menuEl.hidden = true;
      } else if (!activeState.projects || activeState.projects.length === 0) {
        const opt = doc.createElement('option');
        opt.value = '';
        opt.textContent = copy.noProjectsFound;
        selectProxy.appendChild(opt);
        selectProxy.disabled = true;
        triggerLabel.textContent = copy.noProjectsFound;
        triggerBtn.disabled = true;
        menuEl.hidden = true;
      } else {
        const projects = activeState.projects;
        const selectedProj = projects.find((p) => p.id === activeState.selectedProjectId) || projects[0];
        triggerLabel.textContent = formatProjectOptionLabel(selectedProj, copy);
        for (const p of projects) {
          const optText = formatProjectOptionLabel(p, copy);
          const opt = doc.createElement('option');
          opt.value = p.id;
          opt.textContent = optText;
          if (p.id === activeState.selectedProjectId) opt.selected = true;
          selectProxy.appendChild(opt);

          const optBtn = doc.createElement('button');
          optBtn.type = 'button';
          optBtn.className = 'ag-rehome-select-option';
          optBtn.setAttribute('role', 'option');
          optBtn.setAttribute('data-value', p.id);
          optBtn.setAttribute('aria-selected', p.id === activeState.selectedProjectId ? 'true' : 'false');
          optBtn.textContent = optText;
          optBtn.addEventListener('click', (ev) => {
            try { ev.stopPropagation?.(); } catch { }
            applySelectedProject(p.id);
          });
          menuEl.appendChild(optBtn);
        }
        selectProxy.value = activeState.selectedProjectId || '';
        selectProxy.addEventListener('change', () => {
          applySelectedProject(selectProxy.value);
        });
        triggerBtn.addEventListener('click', (ev) => {
          try { ev.stopPropagation?.(); } catch { }
          activeSelectMenuOpen = !activeSelectMenuOpen;
          renderModalContent();
          if (activeSelectMenuOpen) {
            const activeOpt = backdropEl?.querySelector?.('.ag-rehome-select-option[aria-selected="true"]')
              || backdropEl?.querySelector?.('.ag-rehome-select-option');
            try { activeOpt?.focus?.({ preventScroll: true }); } catch { try { activeOpt?.focus?.(); } catch { } }
          }
        });
        triggerBtn.addEventListener('keydown', (ev) => {
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Enter' || ev.key === ' ') {
            try { ev.preventDefault?.(); } catch { }
            activeSelectMenuOpen = true;
            renderModalContent();
            const activeOpt = backdropEl?.querySelector?.('.ag-rehome-select-option[aria-selected="true"]')
              || backdropEl?.querySelector?.('.ag-rehome-select-option');
            try { activeOpt?.focus?.({ preventScroll: true }); } catch { try { activeOpt?.focus?.(); } catch { } }
          }
        });
        menuEl.addEventListener('keydown', (ev) => {
          const opts = Array.from(menuEl.querySelectorAll?.('.ag-rehome-select-option') || []);
          if (opts.length === 0) return;
          const idx = opts.indexOf(doc.activeElement);
          if (ev.key === 'ArrowDown') {
            try { ev.preventDefault?.(); } catch { }
            opts[(idx + 1 + opts.length) % opts.length]?.focus?.();
          } else if (ev.key === 'ArrowUp') {
            try { ev.preventDefault?.(); } catch { }
            opts[(idx - 1 + opts.length) % opts.length]?.focus?.();
          } else if (ev.key === 'Home') {
            try { ev.preventDefault?.(); } catch { }
            opts[0]?.focus?.();
          } else if (ev.key === 'End') {
            try { ev.preventDefault?.(); } catch { }
            opts[opts.length - 1]?.focus?.();
          }
        });
      }

      selectWrap.appendChild(selectProxy);
      selectWrap.appendChild(triggerBtn);
      selectWrap.appendChild(menuEl);
      field.appendChild(label);
      field.appendChild(selectWrap);
      dialog.appendChild(field);

      const card = doc.createElement('div');
      card.className = 'ag-rehome-card';
      card.setAttribute('data-testid', 'ag-rehome-preflight-card');
      const pf = activeState.preflight && activeState.preflight.ok ? activeState.preflight : null;
      const effectiveLane = pf ? (activeState.selectedLane || pf.recommendedLane || 'B') : '';
      if (activeState.preflightLoading) {
        card.textContent = copy.preflightLoading;
      } else if (pf) {
        const laneKey = effectiveLane === 'A' ? 'laneLabelA'
          : (effectiveLane === 'B2' ? 'laneLabelB2' : (effectiveLane === 'C1' ? 'laneLabelC1' : 'laneLabelB'));
        const riskKey = pf.riskReport?.level === 'high' ? 'riskHigh'
          : (pf.riskReport?.level === 'medium' ? 'riskMedium' : 'riskLow');
        const badges = doc.createElement('div');
        badges.className = 'ag-rehome-badges';
        for (const txt of [
          copy[laneKey],
          copy[riskKey],
          pf.warmthHint === 'warm' ? copy.warmthWarm : copy.warmthCold,
          formatTemplate(copy.closureCount, { count: (pf.closureTree || []).length || 1 })
        ]) {
          const b = doc.createElement('span');
          b.className = 'ag-rehome-badge';
          b.textContent = txt;
          badges.appendChild(b);
        }
        card.appendChild(badges);

        const trustEl = doc.createElement('div');
        trustEl.textContent = pf.trustCheck?.allowedInPlace === false ? copy.trustBlocked : copy.trustOk;
        card.appendChild(trustEl);

        if (effectiveLane === 'C1') {
          const warnEl = doc.createElement('div');
          warnEl.className = 'ag-rehome-c1-warn';
          warnEl.setAttribute('data-testid', 'ag-rehome-c1-warning');
          const reasonMap = {
            ERR_REHOME_TARGET_NO_LOCAL_FOLDER: copy.reasonTargetNoFolder,
            ERR_REHOME_UNSUPPORTED_ENV: copy.reasonUnsupportedEnv,
            ERR_REHOME_TRUST_ESCALATION: copy.reasonTrustEscalation,
            ERR_HOST_SCHEMA_DRIFT: copy.reasonSchemaDrift
          };
          const reasonText = pf.blockedCode ? (reasonMap[pf.blockedCode] || pf.blockedCode) : '';
          warnEl.textContent = reasonText
            ? `${copy.c1BlockedReasonPrefix}${reasonText} - ${copy.laneDescC1}`
            : copy.laneDescC1;
          card.appendChild(warnEl);
        } else {
          const descEl = doc.createElement('div');
          descEl.className = 'ag-rehome-lane-desc';
          descEl.textContent = effectiveLane === 'A'
            ? copy.laneDescA
            : (effectiveLane === 'B2' ? copy.laneDescB2 : copy.laneDescB);
          card.appendChild(descEl);
          if ((effectiveLane === 'B' || effectiveLane === 'B2') && !pf.sourceProject?.isOutsideOfProject) {
            const fenceEl = doc.createElement('div');
            if (pf.autoGuardHookInstalled === false) {
              fenceEl.className = 'ag-rehome-fence-inactive';
              fenceEl.setAttribute('data-testid', 'ag-rehome-fence-inactive-hint');
              fenceEl.textContent = copy.fenceNotInstalledHint;
            } else {
              fenceEl.className = 'ag-rehome-fence-hint';
              fenceEl.textContent = copy.fenceAutoHint;
            }
            card.appendChild(fenceEl);
          }
        }
      }
      dialog.appendChild(card);

      if (pf) {
        const optsWrap = doc.createElement('div');
        optsWrap.className = 'ag-rehome-options';
        let hasAnyOpt = false;
        if (effectiveLane === 'C1' || effectiveLane === 'B2') {
          hasAnyOpt = true;
          for (const [key, labelText] of [
            ['inheritTags', copy.optInheritTags],
            ['inheritBookmarks', copy.optInheritBookmarks],
            ['inheritStatus', copy.optInheritStatus],
            ['archiveSource', copy.optArchiveSource]
          ]) {
            const lbl = doc.createElement('label');
            const cb = doc.createElement('input');
            cb.type = 'checkbox';
            cb.checked = activeState.commitOptions[key] !== false;
            cb.addEventListener('change', () => {
              activeState.commitOptions[key] = cb.checked;
            });
            lbl.appendChild(cb);
            lbl.appendChild(doc.createTextNode(labelText));
            optsWrap.appendChild(lbl);
          }
        }
        const allowed = Array.isArray(pf.allowedLanes) ? pf.allowedLanes : [];
        if (pf.recommendedLane !== 'C1' && allowed.includes('C1')) {
          hasAnyOpt = true;
          const lbl = doc.createElement('label');
          const cb = doc.createElement('input');
          cb.type = 'checkbox';
          cb.setAttribute('data-testid', 'ag-rehome-force-c1-checkbox');
          cb.checked = effectiveLane === 'C1';
          cb.addEventListener('change', () => {
            activeState.selectedLane = cb.checked ? 'C1' : pf.recommendedLane;
            renderModalContent();
          });
          lbl.appendChild(cb);
          lbl.appendChild(doc.createTextNode(copy.optUseCleanHandoff));
          optsWrap.appendChild(lbl);
        }
        if (hasAnyOpt) dialog.appendChild(optsWrap);
      }

      if (activeState.error) {
        const errEl = doc.createElement('div');
        errEl.className = 'ag-rehome-error';
        errEl.setAttribute('data-testid', 'ag-rehome-error');
        errEl.textContent = activeState.error;
        dialog.appendChild(errEl);
      }

      const footer = doc.createElement('div');
      footer.className = 'ag-rehome-footer';
      const cancelBtn = doc.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'ag-rehome-btn';
      cancelBtn.setAttribute('data-testid', 'ag-rehome-cancel-btn');
      cancelBtn.textContent = copy.btnCancel;
      cancelBtn.addEventListener('click', closeModal);

      const confirmBtn = doc.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'ag-rehome-btn is-primary';
      confirmBtn.setAttribute('data-testid', 'ag-rehome-confirm-btn');
      confirmBtn.textContent = activeState.submitting
        ? copy.btnSubmitting
        : (effectiveLane === 'C1' ? (copy.btnConfirmC1 || copy.btnConfirm) : copy.btnConfirm);
      confirmBtn.disabled = Boolean(activeState.submitting || activeState.preflightLoading || !pf);
      confirmBtn.addEventListener('click', () => { void submitActiveRehome(); });

      footer.appendChild(cancelBtn);
      footer.appendChild(confirmBtn);
      dialog.appendChild(footer);

      if (!backdropEl.hidden) {
        const curActive = doc?.activeElement || null;
        if (hadFocusInside || !curActive || curActive === doc?.body || !backdropEl.contains?.(curActive)) {
          const restoreTarget = prevFocusTestId
            ? dialog.querySelector?.(`[data-testid="${prevFocusTestId}"]:not([disabled])`)
            : null;
          if (restoreTarget && typeof restoreTarget.focus === 'function') {
            try { restoreTarget.focus({ preventScroll: true }); } catch { try { restoreTarget.focus(); } catch { } }
          } else {
            focusFirstModalControl();
          }
        }
      }
    }

    function readCurrentActiveSessionIdLower() {
      if (typeof options.getCurrentSessionId !== 'function') return '';
      const raw = String(options.getCurrentSessionId() || '').trim();
      if (!raw) return '';
      const m = raw.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
      return m ? m[1].toLowerCase() : raw.replace(/^\/c\//i, '').toLowerCase();
    }

    async function runPreflightForSelected() {
      if (!activeState || !activeState.selectedProjectId) return;
      const reqSeq = ++preflightSeq;
      const reqSessionId = activeState.sessionId;
      const reqTargetProjectId = activeState.selectedProjectId;
      const curId = readCurrentActiveSessionIdLower();
      const isActiveInRenderer = Boolean(curId && curId === reqSessionId.toLowerCase());
      activeState.preflightLoading = true;
      activeState.preflight = null;
      activeState.selectedLane = '';
      activeState.error = '';
      renderModalContent();

      const res = await invokeAction({
        action: 'rehome_preflight',
        sessionId: reqSessionId,
        targetProjectId: reqTargetProjectId,
        isActiveInRenderer
      });
      if (disposed || !activeState || reqSeq !== preflightSeq) return;
      activeState.preflightLoading = false;
      if (!res || !res.ok) {
        activeState.error = res?.error || res?.code || 'Preflight failed';
      } else {
        activeState.preflight = res;
        activeState.selectedLane = res.recommendedLane || '';
      }
      renderModalContent();
    }

    async function submitActiveRehome() {
      if (disposed || !activeState || !activeState.preflight?.ok || activeState.submitting) return null;
      const pf = activeState.preflight;
      const chosenLane = activeState.selectedLane || pf.recommendedLane;
      const sessionId = activeState.sessionId;
      const closureIds = (pf.closureTree || []).map((n) => n.cascadeId).filter(Boolean);
      const copy = getCopy();

      activeState.submitting = true;
      activeState.error = '';
      renderModalContent();

      let router = null;
      let navigatedAwayForCommit = false;
      const restoreOriginalSessionOnFailure = () => {
        if (!navigatedAwayForCommit) return;
        navigatedAwayForCommit = false;
        try { router?.navigate?.({ to: `/c/${sessionId}` }); } catch { }
      };

      try {
        const curId = readCurrentActiveSessionIdLower();
        const isViewingMigratedSession = Boolean(
          curId && (curId === sessionId.toLowerCase() || closureIds.some((id) => id.toLowerCase() === curId))
        );
        await flushComposerDraftsLosslessly(closureIds.length > 0 ? closureIds : [sessionId]);
        router = resolveRouter();
        if (isViewingMigratedSession) {
          try {
            router?.navigate?.({ to: '/c/_new' });
            navigatedAwayForCommit = true;
          } catch { }
        }

        const commitRes = await invokeAction({
          action: 'rehome_commit',
          confirmToken: pf.confirmToken,
          lane: chosenLane,
          options: { ...activeState.commitOptions }
        });
        if (disposed) {
          restoreOriginalSessionOnFailure();
          return null;
        }
        if (!commitRes || !commitRes.ok) {
          restoreOriginalSessionOnFailure();
          activeState.submitting = false;
          activeState.error = commitRes?.error || commitRes?.code || 'Rehome commit failed';
          renderModalContent();
          return commitRes;
        }

        if (commitRes.handoffDraft && commitRes.newSessionId) {
          dispatchCustom('ag:composer-drafts-changed', {
            restored: true,
            source: commitRes.laneUsed === 'C1' ? 'session-rehome-handoff' : 'session-rehome-carry',
            scopeKeys: [commitRes.newSessionId]
          });
        }

        if (commitRes.draftQuarantined && commitRes.quarantinedDraftText) {
          dispatchCustom('ag:composer-drafts-quarantine-rehome', {
            scopeKey: sessionId,
            text: commitRes.quarantinedDraftText,
            title: copy.quarantineDraftTitle,
            copyLabel: copy.copyLabel,
            dismissLabel: copy.dismissLabel
          });
        }

        try {
          const st = rootScope?.AGSidebarStatus || win?.AGSidebarStatus || null;
          st?.invalidateHostSidebarContextCache?.(doc);
        } catch { }

        dispatchCustom('ag-sidebar-batch-mutated', {
          action: 'rehome',
          laneUsed: commitRes.laneUsed || '',
          migratedIds: commitRes.migratedIds || [sessionId],
          newSessionId: commitRes.newSessionId || ''
        });
        if (commitRes.transferredMeta?.bookmarksTransferred > 0 || commitRes.newSessionId) {
          dispatchCustom('ag:session-bookmarks-changed', {
            source: 'session-rehome',
            action: 'rehome',
            cascadeIds: [sessionId, commitRes.newSessionId].filter(Boolean)
          });
        }
        if (commitRes.transferredMeta?.statusTransferred || commitRes.newSessionId) {
          dispatchCustom('ag-session-status-changed', {
            source: 'session-rehome',
            action: 'rehome',
            cascadeIds: [sessionId, commitRes.newSessionId].filter(Boolean)
          });
        }

        const migratedIds = commitRes.migratedIds || [sessionId];
        const chosenTargetProjectId = activeState.selectedProjectId || '';
        const nextQueue = Array.isArray(activeState.queueSessionIds) ? activeState.queueSessionIds.slice() : [];
        const nextIndex = (Number(activeState.queueIndex) || 1) + 1;
        const queueTotal = Number(activeState.queueTotal) || 1;
        const onSessionRehomed = typeof activeState.onSessionRehomed === 'function' ? activeState.onSessionRehomed : null;
        if (onSessionRehomed) {
          try { onSessionRehomed(migratedIds, commitRes); } catch { }
        }

        if (nextQueue.length === 0) {
          if (commitRes.newSessionId) {
            try { router?.navigate?.({ to: `/c/${commitRes.newSessionId}` }); } catch { }
          } else if (isViewingMigratedSession) {
            try { router?.navigate?.({ to: `/c/${sessionId}` }); } catch { }
          }
        }
        navigatedAwayForCommit = false;

        closeModal();
        syncActiveOutsidePillFromHost();
        const hookInstalledFlag = commitRes.autoGuardHookInstalled !== undefined
          ? commitRes.autoGuardHookInstalled
          : pf.autoGuardHookInstalled;
        showUndoBar({
          txId: commitRes.txId,
          laneUsed: commitRes.laneUsed,
          sessionId: commitRes.newSessionId || sessionId,
          hasFence: commitRes.laneUsed === 'B' || commitRes.laneUsed === 'B2',
          undoAvailable: commitRes.undoAvailable !== false,
          autoGuardHookInstalled: hookInstalledFlag
        });
        if (!disposed && nextQueue.length > 0) {
          void openRehomeModal(nextQueue[0], {
            targetProjectId: chosenTargetProjectId,
            queueSessionIds: nextQueue.slice(1),
            queueIndex: nextIndex,
            queueTotal,
            onSessionRehomed
          });
        }
        return commitRes;
      } catch (err) {
        restoreOriginalSessionOnFailure();
        if (!disposed && activeState) {
          activeState.submitting = false;
          activeState.error = err?.message || String(err);
          renderModalContent();
        }
        return { ok: false, error: err?.message || String(err) };
      }
    }

    async function openRehomeModal(sessionId, openOpts = {}) {
      if (disposed) return { ok: false, error: 'disposed' };
      const sid = String(sessionId || '').trim();
      if (!sid) return { ok: false, error: 'missing_session_id' };
      ensureModalDom();
      if (!backdropEl) return { ok: false, error: 'dom_unavailable' };

      const openSeq = ++modalOpenSeq;
      preflightSeq += 1;
      activeState = {
        sessionId: sid,
        loadingProjects: true,
        projects: [],
        selectedProjectId: String(openOpts.targetProjectId || ''),
        preflightLoading: false,
        preflight: null,
        submitting: false,
        error: '',
        queueSessionIds: Array.isArray(openOpts.queueSessionIds) ? openOpts.queueSessionIds.filter(Boolean) : [],
        queueIndex: Number(openOpts.queueIndex) || 1,
        queueTotal: Number(openOpts.queueTotal) || (Array.isArray(openOpts.queueSessionIds) && openOpts.queueSessionIds.length > 0 ? openOpts.queueSessionIds.length + 1 : 1),
        onSessionRehomed: typeof openOpts.onSessionRehomed === 'function' ? openOpts.onSessionRehomed : null,
        commitOptions: {
          inheritTags: true,
          inheritBookmarks: true,
          inheritStatus: true,
          archiveSource: true
        }
      };

      if (!openerFocusEl && doc?.activeElement && doc.activeElement !== doc.body) {
        openerFocusEl = doc.activeElement;
      }
      backdropEl.setAttribute('data-theme', getTheme());
      syncThemeToNode(backdropEl);
      backdropEl.hidden = false;
      backdropEl.setAttribute('data-open', 'true');
      activeSelectMenuOpen = false;
      attachModalKeydown();
      renderModalContent();
      focusFirstModalControl();

      const projRes = await invokeAction({ action: 'rehome_list_projects' });
      if (disposed || !activeState || openSeq !== modalOpenSeq) return { ok: false, error: 'disposed' };
      activeState.loadingProjects = false;
      activeState.projects = Array.isArray(projRes?.projects) ? projRes.projects : [];
      const explicitTargetRequested = Boolean(String(openOpts.targetProjectId || '').trim());
      if (activeState.selectedProjectId && !activeState.projects.some((p) => p.id === activeState.selectedProjectId)) {
        activeState.selectedProjectId = '';
        if (explicitTargetRequested) {
          activeState.error = 'Target project is unavailable for migration.';
        }
      }
      if (!explicitTargetRequested && !activeState.selectedProjectId && activeState.projects.length > 0) {
        const firstReal = activeState.projects.find((p) => !p.isOutsideOfProject) || activeState.projects[0];
        activeState.selectedProjectId = firstReal ? firstReal.id : '';
      }
      renderModalContent();
      focusFirstModalControl();
      if (activeState.selectedProjectId) {
        await runPreflightForSelected();
      }
      return { ok: true, preflight: activeState?.preflight || null };
    }

    async function openRehomeForSelection(sessionIds = [], openOpts = {}) {
      if (disposed) return { ok: false, error: 'disposed' };
      const cleanIds = [];
      const seen = new Set();
      for (const rawId of Array.isArray(sessionIds) ? sessionIds : [sessionIds]) {
        const clean = String(rawId || '').trim();
        if (!clean) continue;
        const low = clean.toLowerCase();
        if (seen.has(low)) continue;
        seen.add(low);
        cleanIds.push(clean);
      }
      if (cleanIds.length === 0) return { ok: false, error: 'missing_session_id' };
      return await openRehomeModal(cleanIds[0], {
        ...openOpts,
        queueSessionIds: cleanIds.slice(1),
        queueIndex: 1,
        queueTotal: cleanIds.length
      });
    }

    function removeOutsideProjectPill() {
      if (outsidePillEl && outsidePillEl.parentNode) {
        outsidePillEl.parentNode.removeChild(outsidePillEl);
      }
      outsidePillEl = null;
    }

    function syncOutsideProjectPill({ sessionId = '', isOutsideOfProject = false, anchorEl = null } = {}) {
      if (disposed || !doc) return null;
      const sid = String(sessionId || '').trim();
      if (!isOutsideOfProject || !sid) {
        removeOutsideProjectPill();
        return null;
      }
      ensureStyles();
      const copy = getCopy();
      const host = anchorEl
        || doc.querySelector?.('[data-testid="conversation-header"]')
        || doc.querySelector?.('header')
        || doc.body;
      if (!host) return null;
      if (!outsidePillEl) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'ag-rehome-outside-pill';
        btn.setAttribute('data-testid', 'ag-rehome-outside-pill');
        markRehomeOwnedNode(btn);
        btn.addEventListener('click', () => {
          const curSid = btn.getAttribute('data-session-id') || '';
          if (curSid) void openRehomeModal(curSid);
        });
        outsidePillEl = btn;
      }
      outsidePillEl.setAttribute('data-session-id', sid);
      outsidePillEl.innerHTML = `${REHOME_ICONS_SVG.folderMove}<span>${copy.outsideBannerCta}</span>`;
      syncThemeToNode(outsidePillEl);
      if (outsidePillEl.parentNode !== host) {
        host.appendChild(outsidePillEl);
      }
      return outsidePillEl;
    }

    function filterSafeNativeMenuClasses(rawClassName) {
      const tokens = String(rawClassName || '').trim().split(/\s+/).filter(Boolean);
      const safe = [];
      for (const tok of tokens) {
        if (/^(?:ag-rehome-|is-active$|is-highlighted$|active$|selected$)/i.test(tok)) continue;
        if (/(?:^|:)(?:bg-|text-red|text-rose|text-destructive|text-danger|destructive|danger|ring-|outline-)/i.test(tok)) continue;
        if (/^data-\[highlighted\]/i.test(tok)) continue;
        safe.push(tok);
      }
      return safe;
    }

    function pickNativeReferenceMenuItem(menuEl) {
      const rawItems = typeof menuEl?.querySelectorAll === 'function'
        ? Array.from(menuEl.querySelectorAll('[role="menuitem"]') || [])
        : [];
      const siblings = rawItems.filter((node) => node && node.getAttribute?.('data-testid') !== 'ag-rehome-menu-item');
      if (siblings.length === 0) return { siblings: [], refItem: null };
      const isDangerLike = (node) => {
        const cls = String(node.className || '');
        return /(?:destructive|danger|text-red|text-rose)/i.test(cls);
      };
      const isSubmenuTrigger = (node) => node.getAttribute?.('aria-haspopup') === 'menu';
      const refItem = siblings.find((n) => !isDangerLike(n) && !isSubmenuTrigger(n))
        || siblings.find((n) => !isDangerLike(n))
        || siblings[0];
      return { siblings, refItem };
    }

    function applyNativeMenuItemMetrics(item, refItem) {
      if (!item || !refItem) return;
      const safeClasses = filterSafeNativeMenuClasses(refItem.className);
      item.className = safeClasses.length > 0
        ? `${safeClasses.join(' ')} ag-rehome-menu-item`
        : 'ag-rehome-menu-item';

      const getCS = typeof win?.getComputedStyle === 'function'
        ? win.getComputedStyle.bind(win)
        : (typeof getComputedStyle === 'function' ? getComputedStyle : null);
      if (!getCS || !item.style) return;

      try {
        const cs = getCS(refItem);
        if (cs) {
          const copyStyleProps = [
            'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing',
            'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
            'marginLeft', 'marginRight', 'borderRadius', 'minHeight', 'gap', 'columnGap', 'cursor'
          ];
          for (const prop of copyStyleProps) {
            const val = cs[prop];
            if (val && val !== 'normal' && val !== 'auto' && val !== 'none') {
              item.style[prop] = val;
            }
          }
          if (cs.height && cs.height !== 'auto' && Number.parseFloat(cs.height) > 0) {
            item.style.minHeight = cs.height;
          }
          if (cs.color && cs.color !== 'rgba(0, 0, 0, 0)' && cs.color !== 'transparent') {
            item.style.color = cs.color;
          }
        }
      } catch { }

      try {
        const refSvg = refItem.querySelector?.('svg');
        const ourIconWrap = item.querySelector?.('.ag-rehome-menu-item-icon');
        const ourSvg = item.querySelector?.('svg');
        if (refSvg && ourSvg) {
          const svgCs = getCS(refSvg);
          const refW = (svgCs?.width && Number.parseFloat(svgCs.width) > 0)
            ? svgCs.width
            : (refSvg.getAttribute?.('width') ? `${refSvg.getAttribute('width')}px` : '');
          const refH = (svgCs?.height && Number.parseFloat(svgCs.height) > 0)
            ? svgCs.height
            : (refSvg.getAttribute?.('height') ? `${refSvg.getAttribute('height')}px` : '');
          if (refW) {
            ourSvg.setAttribute('width', String(Math.round(Number.parseFloat(refW))));
            if (ourSvg.style) ourSvg.style.width = refW;
            if (ourIconWrap?.style) ourIconWrap.style.width = refW;
          }
          if (refH) {
            ourSvg.setAttribute('height', String(Math.round(Number.parseFloat(refH))));
            if (ourSvg.style) ourSvg.style.height = refH;
            if (ourIconWrap?.style) ourIconWrap.style.height = refH;
          }
          const refStrokeW = svgCs?.strokeWidth || refSvg.getAttribute?.('stroke-width');
          if (refStrokeW && Number.parseFloat(refStrokeW) > 0) {
            ourSvg.setAttribute('stroke-width', String(Number.parseFloat(refStrokeW)));
          }
          if (svgCs?.color && svgCs.color !== 'rgba(0, 0, 0, 0)' && svgCs.color !== 'transparent') {
            if (ourIconWrap?.style) ourIconWrap.style.color = svgCs.color;
          }
          if (svgCs?.opacity && svgCs.opacity !== '1' && ourIconWrap?.style) {
            ourIconWrap.style.opacity = svgCs.opacity;
          }
          if (svgCs?.marginRight && Number.parseFloat(svgCs.marginRight) > 0 && ourIconWrap?.style) {
            ourIconWrap.style.marginRight = svgCs.marginRight;
          }
        }
      } catch { }
    }

    function dismissNativeMenuOverlay(menuEl) {
      try {
        const KeyEvtCtor = win?.KeyboardEvent || (typeof KeyboardEvent === 'function' ? KeyboardEvent : null);
        if (KeyEvtCtor) {
          const escEv = new KeyEvtCtor('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
          menuEl?.dispatchEvent?.(escEv);
          doc?.dispatchEvent?.(new KeyEvtCtor('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        }
      } catch { }
    }

    function injectRehomeMenuItem(menuEl, sessionId) {
      if (disposed || !doc || !menuEl || !sessionId) return null;
      if (menuEl.querySelector?.('[data-testid="ag-rehome-menu-item"]')) {
        return menuEl.querySelector('[data-testid="ag-rehome-menu-item"]');
      }
      ensureStyles();
      const copy = getCopy();
      const { siblings, refItem } = pickNativeReferenceMenuItem(menuEl);

      if (siblings.length > 0 && !menuEl.querySelector?.('[data-testid="ag-rehome-menu-sep"]')) {
        const nativeSep = menuEl.querySelector?.('[role="separator"]');
        const sep = (nativeSep && typeof nativeSep.cloneNode === 'function')
          ? nativeSep.cloneNode(false)
          : doc.createElement('div');
        sep.setAttribute?.('role', 'separator');
        sep.setAttribute?.('data-testid', 'ag-rehome-menu-sep');
        markRehomeOwnedNode(sep);
        if (!nativeSep) sep.className = 'ag-rehome-menu-sep';
        menuEl.appendChild(sep);
      }

      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'ag-rehome-menu-item';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('tabindex', '-1');
      item.setAttribute('data-testid', 'ag-rehome-menu-item');
      item.setAttribute('data-session-id', sessionId);
      markRehomeOwnedNode(item);
      item.innerHTML = `<span class="ag-rehome-menu-item-icon">${REHOME_ICONS_SVG.folderMove}</span><span class="ag-rehome-menu-item-label"></span>`;
      const lbl = item.querySelector?.('.ag-rehome-menu-item-label');
      if (lbl) lbl.textContent = copy.menuAction;

      if (refItem) {
        applyNativeMenuItemMetrics(item, refItem);
      }

      const setHighlighted = (on) => {
        try {
          if (on) {
            for (const sib of siblings) {
              sib?.removeAttribute?.('data-highlighted');
            }
            item.setAttribute?.('data-highlighted', '');
            item.classList?.add?.('is-highlighted');
          } else {
            item.removeAttribute?.('data-highlighted');
            item.classList?.remove?.('is-highlighted');
          }
        } catch { }
      };
      item.addEventListener('pointerenter', () => setHighlighted(true));
      item.addEventListener('mouseenter', () => setHighlighted(true));
      item.addEventListener('focus', () => setHighlighted(true));
      item.addEventListener('pointerleave', () => setHighlighted(false));
      item.addEventListener('mouseleave', () => setHighlighted(false));
      item.addEventListener('blur', () => setHighlighted(false));
      item.addEventListener('click', (ev) => {
        try { ev?.stopPropagation?.(); } catch { }
        dismissNativeMenuOverlay(menuEl);
        void openRehomeModal(sessionId);
      });
      menuEl.appendChild(item);
      return item;
    }

    function extractSessionIdFromNode(node) {
      let cur = node;
      for (let depth = 0; cur && depth < 10; depth += 1) {
        const href = cur.getAttribute?.('href') || '';
        const hrefMatch = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(href);
        if (hrefMatch) return hrefMatch[1];
        const attrCid = cur.getAttribute?.('data-cascade-id')
          || cur.getAttribute?.('data-session-id')
          || cur.getAttribute?.('data-conversation-id')
          || '';
        if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(attrCid)) return attrCid;
        cur = cur.parentElement || cur.parentNode || null;
      }
      return '';
    }

    function syncActiveOutsidePillFromHost() {
      if (disposed || !started) return null;
      const curSid = typeof options.getCurrentSessionId === 'function'
        ? String(options.getCurrentSessionId() || '').trim()
        : '';
      if (!curSid) {
        removeOutsideProjectPill();
        return null;
      }
      let projInfo = null;
      if (typeof options.resolveCurrentSessionProject === 'function') {
        try { projInfo = options.resolveCurrentSessionProject(curSid); } catch { }
      }
      if (!projInfo) {
        try {
          const sbr = rootScope?.AGSidebarRecent || win?.AGSidebarRecent || null;
          const services = sbr && typeof sbr.resolveRecentHostServices === 'function'
            ? sbr.resolveRecentHostServices(doc, win)
            : null;
          const summaries = services?.reduxStore?.getState?.()?.trajectorySummaries?.summaries || null;
          const rec = summaries ? (summaries[curSid] || summaries[curSid.toLowerCase()] || null) : null;
          if (rec && typeof rec === 'object') {
            const pid = String(rec.projectId || rec.project_id || '').trim();
            const wsUris = Array.isArray(rec.workspaceUris) ? rec.workspaceUris.filter(Boolean) : [];
            const isOutside = pid === 'outside-of-project' || (!pid && wsUris.length === 0);
            projInfo = { projectId: pid || 'outside-of-project', isOutsideOfProject: isOutside };
          }
        } catch { }
      }
      if (projInfo && projInfo.isOutsideOfProject === true) {
        return syncOutsideProjectPill({ sessionId: curSid, isOutsideOfProject: true });
      }
      removeOutsideProjectPill();
      return null;
    }

    let controllerApi = null;

    function isSidebarKebabTriggerTarget(target) {
      let cur = target;
      for (let depth = 0; cur && depth < 6; depth += 1) {
        const tid = String(cur.getAttribute?.('data-testid') || '').toLowerCase();
        if (tid === 'conversation-kebab' || tid.includes('kebab') || tid.includes('more-actions') || tid.includes('menu-trigger')) {
          return true;
        }
        if (cur.getAttribute?.('aria-haspopup') === 'menu') return true;
        cur = cur.parentElement || cur.parentNode || null;
      }
      return false;
    }

    let menuObserverTimer = null;

    function detachMenuObserver() {
      if (menuObserverTimer) {
        try { clearTimeout(menuObserverTimer); } catch { }
        menuObserverTimer = null;
      }
      if (menuObserver) {
        try { menuObserver.disconnect(); } catch { }
        menuObserver = null;
      }
    }

    function attachMenuObserverOnDemand() {
      if (disposed || !started || !doc?.body) return;
      const MutationObsCtor = win?.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
      if (!menuObserver) {
        try {
          const handleRehomeMenuMutations = (mutations) => {
            if (disposed || !started || !lastContextSessionId) {
              detachMenuObserver();
              return;
            }
            if ((Date.now() - lastContextSessionAt) > CONTEXT_SESSION_TTL_MS) {
              clearContextSessionTrigger();
              return;
            }
            for (const m of mutations || []) {
              for (const added of Array.from(m.addedNodes || [])) {
                if (!added || added.nodeType !== 1) continue;
                const menu = added.getAttribute?.('role') === 'menu'
                  ? added
                  : added.querySelector?.('[role="menu"]');
                if (!menu) continue;
                const txt = String(menu.textContent || '');
                if (SINGLE_SESSION_MENU_RE.test(txt) && !HOST_CUSTOMIZER_MENU_RE.test(txt)) {
                  const targetSid = lastContextSessionId;
                  clearContextSessionTrigger();
                  injectRehomeMenuItem(menu, targetSid);
                  return;
                }
              }
            }
          };
          const sharedBusRehome = (win || doc.defaultView || (typeof window !== 'undefined' ? window : null))?.__AGHostDomMutationBus;
          if (sharedBusRehome && sharedBusRehome.doc === doc && sharedBusRehome.bodyDomBus && typeof sharedBusRehome.bodyDomBus.subscribe === 'function') {
            const unsubRehome = sharedBusRehome.bodyDomBus.subscribe(handleRehomeMenuMutations);
            menuObserver = { disconnect: unsubRehome };
          } else if (MutationObsCtor) {
            menuObserver = new MutationObsCtor(handleRehomeMenuMutations);
            menuObserver.observe(doc.body, { childList: true, subtree: true });
          }
        } catch {
          menuObserver = null;
        }
      }
      if (menuObserverTimer) {
        try { clearTimeout(menuObserverTimer); } catch { }
      }
      menuObserverTimer = setTimeout(() => {
        menuObserverTimer = null;
        clearContextSessionTrigger();
      }, CONTEXT_SESSION_TTL_MS + 250);
      if (menuObserverTimer && typeof menuObserverTimer.unref === 'function') menuObserverTimer.unref();
    }

    function recordContextSessionTrigger(sid) {
      if (!sid) return;
      lastContextSessionId = sid;
      lastContextSessionAt = Date.now();
      attachMenuObserverOnDemand();
    }

    function clearContextSessionTrigger() {
      lastContextSessionId = '';
      lastContextSessionAt = 0;
      detachMenuObserver();
    }

    function start() {
      if (disposed || started) return;
      started = true;
      if (win && typeof win === 'object') {
        try { win.__agSessionRehomeCtrl = controllerApi; } catch { }
      }
      ensureStyles();
      if (doc && typeof doc.addEventListener === 'function') {
        contextMenuHandler = (ev) => {
          const sid = extractSessionIdFromNode(ev?.target);
          if (sid) recordContextSessionTrigger(sid);
          else clearContextSessionTrigger();
        };
        kebabClickHandler = (ev) => {
          if (ev && typeof ev.button === 'number' && ev.button === 2) {
            const sid = extractSessionIdFromNode(ev?.target);
            if (sid) recordContextSessionTrigger(sid);
            return;
          }
          if (!isSidebarKebabTriggerTarget(ev?.target)) return;
          const sid = extractSessionIdFromNode(ev?.target);
          if (sid) recordContextSessionTrigger(sid);
        };
        try { doc.addEventListener('contextmenu', contextMenuHandler, true); } catch { }
        try { doc.addEventListener('pointerdown', kebabClickHandler, true); } catch { }
      }
      if (win && typeof win.addEventListener === 'function') {
        routeSyncListener = () => {
          try { syncActiveOutsidePillFromHost(); } catch { }
        };
        themeSyncListener = () => {
          try { syncActiveThemeNodes(); } catch { }
        };
        try { win.addEventListener('popstate', routeSyncListener); } catch { }
        try { win.addEventListener('hashchange', routeSyncListener); } catch { }
        try { win.addEventListener('ag-sidebar-batch-mutated', routeSyncListener); } catch { }
        try { win.addEventListener('ag-host-theme-palette-change', themeSyncListener); } catch { }
        try { win.addEventListener('ag-host-theme-config-updated', themeSyncListener); } catch { }
      }
      if (options.enableOutsidePillAutoSync === true && typeof setInterval === 'function') {
        syncActiveOutsidePillFromHost();
        pillSyncTimer = setInterval(() => {
          if (doc?.hidden === true) return;
          try { syncActiveOutsidePillFromHost(); } catch { }
        }, Math.max(800, Number(options.outsidePillSyncMs) || 1800));
        if (pillSyncTimer && typeof pillSyncTimer.unref === 'function') pillSyncTimer.unref();
      } else {
        try { syncActiveOutsidePillFromHost(); } catch { }
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      started = false;
      clearContextSessionTrigger();
      if (win && typeof win === 'object' && win.__agSessionRehomeCtrl === controllerApi) {
        try { win.__agSessionRehomeCtrl = null; } catch { }
      }
      if (pillSyncTimer) {
        try { clearInterval(pillSyncTimer); } catch { }
        pillSyncTimer = null;
      }
      if (routeSyncListener && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('popstate', routeSyncListener); } catch { }
        try { win.removeEventListener('hashchange', routeSyncListener); } catch { }
        try { win.removeEventListener('ag-sidebar-batch-mutated', routeSyncListener); } catch { }
      }
      routeSyncListener = null;
      if (themeSyncListener && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag-host-theme-palette-change', themeSyncListener); } catch { }
        try { win.removeEventListener('ag-host-theme-config-updated', themeSyncListener); } catch { }
      }
      themeSyncListener = null;
      if (contextMenuHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('contextmenu', contextMenuHandler, true); } catch { }
      }
      contextMenuHandler = null;
      if (kebabClickHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('pointerdown', kebabClickHandler, true); } catch { }
      }
      kebabClickHandler = null;
      detachModalKeydown();
      detachMenuObserver();
      closeModal();
      clearUndoBar();
      removeOutsideProjectPill();
      if (backdropEl && backdropEl.parentNode) {
        backdropEl.parentNode.removeChild(backdropEl);
      }
      backdropEl = null;
    }

    controllerApi = {
      start,
      mount: start,
      dispose,
      unmount: dispose,
      openRehomeModal,
      openRehomeForSelection,
      closeModal,
      submitActiveRehome,
      undoRehome,
      liftQuarantine,
      switchUninstantiatedDraftProject,
      syncOutsideProjectPill,
      syncActiveOutsidePillFromHost,
      injectRehomeMenuItem,
      getState: () => ({
        started,
        disposed,
        modalOpen: Boolean(activeState),
        outsidePillMounted: Boolean(outsidePillEl && outsidePillEl.parentNode)
      })
    };
    return controllerApi;
  }

  const exported = {
    SESSION_REHOME_I18N,
    REHOME_ICONS_SVG,
    buildSessionRehomeCss,
    resolveRehomeCopy,
    createSessionRehomeController
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (rootScope && typeof rootScope === 'object') {
    rootScope.__AGSessionRehome = exported;
    rootScope.AGSessionRehome = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
