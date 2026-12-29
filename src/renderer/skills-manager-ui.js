(function initSkillsManagerUiModule(rootScope) {
  'use strict';

  const MODAL_ID = 'ag-skills-manager-modal';
  const STYLE_ID = 'ag-skills-manager-styles';
  const DORMANT_DAYS_THRESHOLD = 30;
  const VALID_FILTERS = new Set(['all', 'active', 'vaulted', 'dormant', 'plugins']);
  const VALID_SORTS = new Set(['dormant', 'tokens', 'usage', 'name']);

  const MIRRORED_THEME_VARS = Object.freeze([
    '--ag-panel-popover-bg',
    '--ag-panel-popover-fg',
    '--ag-panel-popover-fg-secondary',
    '--ag-panel-elevated',
    '--ag-panel-surface',
    '--ag-panel-card',
    '--ag-panel-row-bg',
    '--ag-panel-inset',
    '--ag-host-bg',
    '--ag-host-fg',
    '--ag-host-fg-secondary',
    '--ag-host-fg-muted',
    '--ag-host-muted',
    '--ag-host-border',
    '--ag-host-control-border',
    '--ag-host-placeholder',
    '--ag-host-accent',
    '--ag-host-accent-text',
    '--ag-host-accent-soft',
    '--ag-host-accent-soft-bg',
    '--ag-host-accent-border',
    '--ag-host-accent-on-soft',
    '--ag-host-surface-elevated',
    '--ag-host-surface-inset'
  ]);

  const EN_FALLBACK = Object.freeze({
    'skillsManager.title': 'Skills & Plugins Manager',
    'skillsManager.subtitle': 'Inspect local skills and plugins for purpose, activity, and context token footprint. Cold-vault unused skills or disable third-party plugins and restore anytime.',
    'skillsManager.closeAria': 'Close Skills & Plugins Manager',
    'skillsManager.refreshBtn': 'Refresh',
    'skillsManager.statActiveSkills': 'Active Skills',
    'skillsManager.statActiveTokens': '~{catalog} tok catalog · ~{full} tok full',
    'skillsManager.statVaultedSkills': 'Vaulted Skills',
    'skillsManager.statSavedTokens': 'Saved ~{catalog} tok catalog',
    'skillsManager.statPlugins': 'Installed Plugins',
    'skillsManager.statPluginsDetail': '{enabled} enabled · {disabled} disabled',
    'skillsManager.searchPlaceholder': 'Search skills, descriptions, or plugins…',
    'skillsManager.filterAll': 'All',
    'skillsManager.filterActive': 'Active',
    'skillsManager.filterVaulted': 'Vaulted',
    'skillsManager.filterDormant': 'Dormant (30d+)',
    'skillsManager.filterPlugins': 'Plugins',
    'skillsManager.sortLabel': 'Sort',
    'skillsManager.sortDormant': 'Dormant first',
    'skillsManager.sortTokens': 'Highest tokens',
    'skillsManager.sortUsage': 'Most used',
    'skillsManager.sortName': 'Name A-Z',
    'skillsManager.scopeUser': 'User',
    'skillsManager.scopeAgents': 'Agents',
    'skillsManager.scopeWorkspace': 'Workspace',
    'skillsManager.scopeBuiltin': 'Built-in',
    'skillsManager.scopePlugin': 'Plugin',
    'skillsManager.statusActive': 'Active',
    'skillsManager.statusVaulted': 'Vaulted',
    'skillsManager.statusDisabled': 'Disabled',
    'skillsManager.statusSelf': 'Current Plugin',
    'skillsManager.noDescription': 'No description provided',
    'skillsManager.metaTokens': '~{tokens} tok',
    'skillsManager.metaTokensTip': 'Catalog ~{catalog} tok · Full SKILL.md ~{full} tok',
    'skillsManager.metaRulesCount': '{count} rules',
    'skillsManager.metaUsageCount': 'Used {count}x',
    'skillsManager.metaUsageNone': 'No usage recorded',
    'skillsManager.metaActiveToday': 'Active today',
    'skillsManager.metaUsedDaysAgo': 'Used {days}d ago',
    'skillsManager.metaIdleDays': 'Idle {days}d',
    'skillsManager.btnVault': 'Vault',
    'skillsManager.btnRestore': 'Restore',
    'skillsManager.btnDisable': 'Disable',
    'skillsManager.btnEnable': 'Enable',
    'skillsManager.btnWorking': 'Working…',
    'skillsManager.badgeReadOnly': 'Read-only',
    'skillsManager.loading': 'Scanning local skills and plugins…',
    'skillsManager.emptyAll': 'No local skills or plugins detected',
    'skillsManager.emptyFiltered': 'No skills or plugins match the current filter',
    'skillsManager.reloadHint': 'Changes apply on new turns or session reload',
    'skillsManager.toastVaulted': 'Vaulted "{name}". Applies on new turns and can be restored anytime.',
    'skillsManager.toastRestored': 'Restored "{name}". Applies on new turns or session reload.',
    'skillsManager.toastPluginDisabled': 'Disabled plugin "{name}". Applies on new sessions or reload.',
    'skillsManager.toastPluginEnabled': 'Enabled plugin "{name}". Applies on new sessions or reload.',
    'skillsManager.errLoadFailed': 'Failed to load skills and plugins: {reason}',
    'skillsManager.errActionFailed': 'Action did not complete: {reason}'
  });

  const SVG_ICONS = Object.freeze({
    layers: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.3-6"/><polyline points="21 3 21 8.5 15.5 8.5"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    chevronDown: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    vault: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
    restore: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 16v-5"/><path d="m9.5 13.5 2.5-2.5 2.5 2.5"/></svg>',
    power: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
  });

  function formatParams(template, vars) {
    if (!vars || typeof vars !== 'object') return String(template || '');
    return String(template || '').replace(/\{(\w+)\}/g, (_, k) => (
      vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : `{${k}}`
    ));
  }

  function resolveTranslator(customT) {
    if (typeof customT === 'function') return customT;
    if (typeof t === 'function') return t;
    if (rootScope && typeof rootScope.__AG_T__ === 'function') return rootScope.__AG_T__;
    if (typeof window !== 'undefined' && typeof window.__AG_T__ === 'function') return window.__AG_T__;
    return null;
  }

  function tr(customT, key, vars) {
    const fn = resolveTranslator(customT);
    if (typeof fn === 'function') {
      try {
        const res = fn(key, vars);
        if (typeof res === 'string' && res && res !== key) {
          return formatParams(res, vars);
        }
      } catch { }
    }
    const fb = Object.hasOwn(EN_FALLBACK, key) ? EN_FALLBACK[key] : key;
    return formatParams(fb, vars);
  }

  function formatCompactInt(n) {
    const val = Math.max(0, Math.round(Number(n) || 0));
    if (val >= 10000) return `${(val / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return val.toLocaleString('en-US');
  }

  function escapeHtml(raw) {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getItemKey(item) {
    return `${item?.kind || 'skill'}:${item?.scope || 'user'}:${item?.id || ''}`;
  }

  function getScopeLabelKey(scope) {
    if (scope === 'user') return 'skillsManager.scopeUser';
    if (scope === 'agents') return 'skillsManager.scopeAgents';
    if (scope === 'workspace' || scope === 'workspace-gemini') return 'skillsManager.scopeWorkspace';
    if (scope === 'builtin') return 'skillsManager.scopeBuiltin';
    return 'skillsManager.scopePlugin';
  }

  function formatDormantLabel(item, customT) {
    const days = Math.max(0, Math.floor(Number(item?.dormantDays) || 0));
    const hasUsage = Number(item?.usageCount) > 0 && Number(item?.lastUsedAtMs) > 0;
    if (days <= 0) return tr(customT, 'skillsManager.metaActiveToday');
    if (hasUsage) return tr(customT, 'skillsManager.metaUsedDaysAgo', { days });
    return tr(customT, 'skillsManager.metaIdleDays', { days });
  }

  function filterAndSortSkillsManagerItems(items, opts = {}) {
    const list = Array.isArray(items) ? items.slice() : [];
    const filter = VALID_FILTERS.has(opts.filter) ? opts.filter : 'all';
    const sortBy = VALID_SORTS.has(opts.sortBy) ? opts.sortBy : 'dormant';
    const q = String(opts.query || '').trim().toLowerCase();

    const filtered = list.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      if (filter === 'active') {
        if (item.kind === 'skill' && item.status !== 'active') return false;
        if (item.kind === 'plugin' && item.enabled !== true) return false;
      } else if (filter === 'vaulted') {
        if (!(item.kind === 'skill' && item.status === 'vaulted')) return false;
      } else if (filter === 'dormant') {
        const days = Number(item.dormantDays) || 0;
        if (!(item.kind === 'skill' && item.status === 'active' && (item.isDormant === true || days >= DORMANT_DAYS_THRESHOLD))) {
          return false;
        }
      } else if (filter === 'plugins') {
        if (item.kind !== 'plugin') return false;
      }

      if (q) {
        const hay = `${item.name || ''} ${item.id || ''} ${item.description || ''} ${item.scope || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      if (sortBy === 'tokens') {
        const ta = Number(a.catalogTokens ?? a.estimatedTokens ?? 0);
        const tb = Number(b.catalogTokens ?? b.estimatedTokens ?? 0);
        if (tb !== ta) return tb - ta;
        const fa = Number(a.estimatedTokens ?? 0);
        const fb = Number(b.estimatedTokens ?? 0);
        if (fb !== fa) return fb - fa;
      } else if (sortBy === 'usage') {
        const ua = Number(a.usageCount ?? -1);
        const ub = Number(b.usageCount ?? -1);
        if (ub !== ua) return ub - ua;
      } else if (sortBy === 'name') {
        const cmp = String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''));
        if (cmp !== 0) return cmp;
      } else {
        const da = Number(a.dormantDays ?? 0);
        const db = Number(b.dormantDays ?? 0);
        if (db !== da) return db - da;
      }
      return String(a.name || a.id || '').localeCompare(String(b.name || b.id || ''));
    });

    return filtered;
  }

  function buildSkillsManagerCss() {
    return `
#${MODAL_ID} {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  pointer-events: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  box-sizing: border-box;
  background: rgba(8, 10, 16, 0.56);
  backdrop-filter: blur(4px);
  font-family: var(--ag-font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
}
#${MODAL_ID}[hidden] {
  display: none !important;
}
#${MODAL_ID} * {
  box-sizing: border-box;
}
#${MODAL_ID} .ag-sm-dialog {
  width: min(860px, calc(100vw - 32px));
  max-height: min(84vh, 760px);
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  border-radius: 14px;
  background: color-mix(in srgb, var(--ag-host-bg, #18181a) 72%, var(--ag-panel-popover-bg, #28282c) 28%);
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  border: 1px solid color-mix(in srgb, var(--ag-host-border, rgba(255, 255, 255, 0.1)) 76%, transparent);
  box-shadow: 0 32px 84px rgba(0, 0, 0, 0.62), 0 10px 28px rgba(0, 0, 0, 0.36);
  overflow: hidden;
}
#${MODAL_ID}[data-theme="light"] .ag-sm-dialog {
  background: color-mix(in srgb, var(--ag-host-bg, #f8fafc) 20%, var(--ag-panel-popover-bg, #ffffff) 80%);
  border-color: color-mix(in srgb, var(--ag-host-border, rgba(15, 23, 42, 0.1)) 82%, transparent);
  box-shadow: 0 24px 64px rgba(15, 23, 42, 0.18), 0 8px 24px rgba(15, 23, 42, 0.1);
}
#${MODAL_ID} .ag-sm-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 18px 12px;
  border-bottom: 1px solid var(--ag-host-border);
}
#${MODAL_ID} .ag-sm-title-block {
  min-width: 0;
  flex: 1;
}
#${MODAL_ID} .ag-sm-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
#${MODAL_ID} .ag-sm-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
}
#${MODAL_ID} .ag-sm-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
}
#${MODAL_ID} .ag-sm-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-icon-btn,
#${MODAL_ID} .ag-sm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
  color: var(--ag-host-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, transform 100ms ease;
}
#${MODAL_ID} .ag-sm-icon-btn {
  width: 30px;
  padding: 0;
}
#${MODAL_ID} .ag-sm-btn:hover:not(:disabled),
#${MODAL_ID} .ag-sm-icon-btn:hover:not(:disabled) {
  background: var(--ag-panel-row-bg, var(--ag-panel-elevated));
  border-color: var(--ag-host-accent-border, var(--ag-host-control-border));
}
#${MODAL_ID} .ag-sm-btn:active:not(:disabled),
#${MODAL_ID} .ag-sm-icon-btn:active:not(:disabled) {
  transform: scale(0.98);
}
#${MODAL_ID} .ag-sm-btn:focus-visible,
#${MODAL_ID} .ag-sm-icon-btn:focus-visible,
#${MODAL_ID} .ag-sm-tab:focus-visible,
#${MODAL_ID} .ag-sm-search:focus-visible,
#${MODAL_ID} .ag-sm-sort-trigger:focus-visible,
#${MODAL_ID} .ag-sm-sort-option:focus-visible {
  outline: 2px solid var(--ag-host-accent-border, var(--ag-host-accent, var(--ag-host-fg)));
  outline-offset: 2px;
}
#${MODAL_ID} .ag-sm-btn:disabled,
#${MODAL_ID} .ag-sm-icon-btn:disabled {
  cursor: not-allowed;
  color: var(--ag-host-muted, var(--ag-host-fg-muted));
  border-color: var(--ag-host-border);
  background: var(--ag-panel-inset, var(--ag-host-surface-inset));
}
#${MODAL_ID} .ag-sm-btn.is-accent {
  background: var(--ag-host-accent-soft-bg, var(--ag-host-accent-soft));
  color: var(--ag-host-accent-on-soft, var(--ag-host-accent-text, var(--ag-host-fg)));
  border-color: var(--ag-host-accent-border, var(--ag-host-accent));
}
#${MODAL_ID} .ag-sm-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  padding: 12px 18px 8px;
}
#${MODAL_ID} .ag-sm-stat {
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--ag-panel-row-bg, var(--ag-panel-card));
  border: 1px solid var(--ag-host-border);
  min-width: 0;
}
#${MODAL_ID} .ag-sm-stat-label {
  font-size: 11px;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  line-height: 1.3;
}
#${MODAL_ID} .ag-sm-stat-val {
  margin-top: 3px;
  font-size: 18px;
  font-weight: 650;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
}
#${MODAL_ID} .ag-sm-stat-sub {
  margin-top: 3px;
  font-size: 11px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${MODAL_ID} .ag-sm-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 18px 12px;
  border-bottom: 1px solid var(--ag-host-border);
}
#${MODAL_ID} .ag-sm-search-wrap {
  position: relative;
  flex: 1 1 200px;
  min-width: 170px;
}
#${MODAL_ID} .ag-sm-search-ico {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  pointer-events: none;
}
#${MODAL_ID} .ag-sm-search {
  width: 100%;
  height: 32px;
  padding: 0 10px 0 30px;
  border-radius: 8px;
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  background: var(--ag-panel-inset, var(--ag-host-surface-inset));
  color: var(--ag-host-fg);
  font-size: 12px;
}
#${MODAL_ID} .ag-sm-search::placeholder {
  color: var(--ag-host-placeholder, var(--ag-host-muted, var(--ag-host-fg-muted)));
  opacity: 1;
}
#${MODAL_ID} .ag-sm-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-inset, var(--ag-host-surface-inset));
  max-width: 100%;
  overflow-x: auto;
}
#${MODAL_ID} .ag-sm-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
#${MODAL_ID} .ag-sm-tab:hover {
  color: var(--ag-host-fg);
}
#${MODAL_ID} .ag-sm-tab[aria-selected="true"] {
  background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
  color: var(--ag-host-fg);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.16);
}
#${MODAL_ID} .ag-sm-tab-cnt {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
}
#${MODAL_ID} .ag-sm-sort-wrap {
  position: relative;
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-sort-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--ag-host-control-border, var(--ag-host-border));
  background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
  color: var(--ag-host-fg);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
#${MODAL_ID} .ag-sm-sort-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  min-width: 158px;
  padding: 4px;
  border-radius: 10px;
  background: var(--ag-panel-popover-bg, var(--ag-panel-surface));
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  border: 1px solid var(--ag-host-border);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.42), 0 4px 12px rgba(0, 0, 0, 0.24);
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
#${MODAL_ID} .ag-sm-sort-menu[hidden] {
  display: none !important;
}
#${MODAL_ID} .ag-sm-sort-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
#${MODAL_ID} .ag-sm-sort-option:hover {
  background: var(--ag-panel-row-bg, var(--ag-panel-elevated));
}
#${MODAL_ID} .ag-sm-sort-option[aria-selected="true"] {
  background: var(--ag-host-accent-soft-bg, var(--ag-host-accent-soft));
  color: var(--ag-host-accent-on-soft, var(--ag-host-accent-text, var(--ag-host-fg)));
  font-weight: 600;
}
#${MODAL_ID} .ag-sm-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 220px;
}
#${MODAL_ID} .ag-sm-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 13px;
  border-radius: 10px;
  background: var(--ag-panel-row-bg, var(--ag-panel-card));
  border: 1px solid var(--ag-host-border);
}
#${MODAL_ID} .ag-sm-row-main {
  min-width: 0;
  flex: 1;
}
#${MODAL_ID} .ag-sm-row-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
#${MODAL_ID} .ag-sm-row-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  overflow-wrap: anywhere;
}
#${MODAL_ID} .ag-sm-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--ag-host-border);
  background: var(--ag-panel-elevated, var(--ag-host-surface-elevated));
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  white-space: nowrap;
}
#${MODAL_ID} .ag-sm-badge.is-active {
  background: var(--ag-host-accent-soft-bg, var(--ag-host-accent-soft));
  color: var(--ag-host-accent-on-soft, var(--ag-host-accent-text, var(--ag-host-fg)));
  border-color: var(--ag-host-accent-border, var(--ag-host-accent));
}
#${MODAL_ID} .ag-sm-badge.is-vaulted {
  background: var(--ag-panel-inset, var(--ag-host-surface-inset));
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  border-color: var(--ag-host-control-border, var(--ag-host-border));
}
#${MODAL_ID} .ag-sm-row-desc {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
#${MODAL_ID} .ag-sm-meta {
  margin-top: 7px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
#${MODAL_ID} .ag-sm-pill {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  background: var(--ag-panel-inset, var(--ag-host-surface-inset));
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  border: 1px solid var(--ag-host-border);
  white-space: nowrap;
}
#${MODAL_ID} .ag-sm-row-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-top: 2px;
}
#${MODAL_ID} .ag-sm-empty {
  padding: 36px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
  border-radius: 10px;
  border: 1px dashed var(--ag-host-border);
  background: var(--ag-panel-row-bg, var(--ag-panel-card));
}
#${MODAL_ID} .ag-sm-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 18px;
  border-top: 1px solid var(--ag-host-border);
  background: var(--ag-panel-row-bg, var(--ag-panel-card));
  font-size: 11.5px;
  color: var(--ag-host-fg-secondary, var(--ag-host-muted));
}
#${MODAL_ID} .ag-sm-toast {
  min-width: 0;
  flex: 1;
  color: var(--ag-panel-popover-fg, var(--ag-host-fg));
  font-weight: 500;
}
#${MODAL_ID} .ag-sm-toast[data-tone="error"] {
  color: var(--ag-host-fg);
}
@media (max-width: 640px) {
  #${MODAL_ID} .ag-sm-stats {
    grid-template-columns: 1fr;
  }
  #${MODAL_ID} .ag-sm-row {
    flex-direction: column;
  }
}
@media (prefers-reduced-motion: reduce) {
  #${MODAL_ID} * {
    transition: none !important;
    animation: none !important;
  }
}
@media (forced-colors: active) {
  #${MODAL_ID} .ag-sm-dialog,
  #${MODAL_ID} .ag-sm-row,
  #${MODAL_ID} .ag-sm-btn,
  #${MODAL_ID} .ag-sm-tab[aria-selected="true"] {
    border: 1px solid CanvasText;
  }
}
`.trim();
  }

  function syncThemeTokensToElement(doc, targetEl) {
    if (!doc || !targetEl || !targetEl.style) return;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
    const htmlEl = doc.documentElement;
    if (!htmlEl || !win || typeof win.getComputedStyle !== 'function') return;
    try {
      const cs = win.getComputedStyle(htmlEl);
      for (let i = 0; i < MIRRORED_THEME_VARS.length; i += 1) {
        const name = MIRRORED_THEME_VARS[i];
        const val = cs.getPropertyValue(name).trim();
        if (val) {
          targetEl.style.setProperty(name, val);
        }
      }
      const themeAttr = htmlEl.getAttribute('data-theme');
      if (themeAttr) targetEl.setAttribute('data-theme', themeAttr);
    } catch { }
  }

  async function defaultInvokeSkillsManager(payload) {
    if (typeof invokeSkillsManagerAction === 'function') {
      return await invokeSkillsManagerAction(payload);
    }
    const apiObj = typeof window !== 'undefined' ? window.contextMeterAPI : null;
    if (apiObj && typeof apiObj.skillsManagerAction === 'function') {
      return await apiObj.skillsManagerAction(payload);
    }
    if (typeof invokeHostTransport === 'function') {
      return await invokeHostTransport('/skills-manager-action', payload);
    }
    return { ok: false, error: 'skills_manager_transport_unavailable' };
  }

  function createSkillsManagerModal(options = {}) {
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const win = options.window || (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    let customT = typeof options.t === 'function' ? options.t : null;
    let invokeAction = typeof options.invokeAction === 'function' ? options.invokeAction : defaultInvokeSkillsManager;
    let onMutated = typeof options.onMutated === 'function' ? options.onMutated : null;

    const state = {
      open: false,
      loading: false,
      error: '',
      filter: 'all',
      sortBy: 'dormant',
      query: '',
      sortMenuOpen: false,
      busyKeys: new Set(),
      toastText: '',
      toastTone: 'info',
      summary: {
        activeSkillsCount: 0,
        vaultedSkillsCount: 0,
        dormantSkillsCount: 0,
        activeCatalogTokens: 0,
        activeFullTokens: 0,
        savedCatalogTokens: 0,
        pluginsCount: 0,
        enabledPluginsCount: 0,
        disabledPluginsCount: 0
      },
      items: []
    };

    let overlayEl = null;
    let previousFocusEl = null;
    let keydownHandler = null;
    let themeChangeHandler = null;
    let docClickHandler = null;
    let toastTimer = null;

    function ensureStyleEl() {
      if (!doc) return;
      const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
      const css = buildSkillsManagerCss();
      if (existing) {
        if (existing.textContent !== css) existing.textContent = css;
        return;
      }
      const st = doc.createElement('style');
      st.id = STYLE_ID;
      st.setAttribute('data-ag-meter-ui', 'true');
      st.textContent = css;
      const host = doc.head || doc.documentElement || doc.body;
      if (host && typeof host.appendChild === 'function') {
        host.appendChild(st);
      }
    }

    function setToast(text, tone = 'info') {
      state.toastText = String(text || '');
      state.toastTone = tone;
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      if (state.toastText) {
        toastTimer = setTimeout(() => {
          toastTimer = null;
          state.toastText = '';
          renderFooterOnly();
        }, 6500);
      }
      renderFooterOnly();
    }

    function computeFilterCounts() {
      let all = 0;
      let active = 0;
      let vaulted = 0;
      let dormant = 0;
      let plugins = 0;
      for (const it of state.items) {
        if (!it) continue;
        all += 1;
        if (it.kind === 'plugin') {
          plugins += 1;
          if (it.enabled) active += 1;
        } else {
          if (it.status === 'vaulted') vaulted += 1;
          else {
            active += 1;
            if (it.isDormant || Number(it.dormantDays) >= DORMANT_DAYS_THRESHOLD) dormant += 1;
          }
        }
      }
      return { all, active, vaulted, dormant, plugins };
    }

    function renderFooterOnly() {
      if (!overlayEl) return;
      const toastNode = overlayEl.querySelector('[data-ag-sm-toast]');
      if (!toastNode) return;
      if (state.toastText) {
        toastNode.textContent = state.toastText;
        toastNode.setAttribute('data-tone', state.toastTone);
      } else {
        toastNode.textContent = tr(customT, 'skillsManager.reloadHint');
        toastNode.setAttribute('data-tone', 'hint');
      }
    }

    function renderStatsAndToolbar() {
      if (!overlayEl) return;
      const s = state.summary || {};
      const statsEl = overlayEl.querySelector('[data-ag-sm-stats]');
      if (statsEl) {
        statsEl.innerHTML =
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tr(customT, 'skillsManager.statActiveSkills'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.activeSkillsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tr(customT, 'skillsManager.statActiveTokens', { catalog: formatCompactInt(s.activeCatalogTokens), full: formatCompactInt(s.activeFullTokens) }))}</div>` +
          `</div>` +
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tr(customT, 'skillsManager.statVaultedSkills'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.vaultedSkillsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tr(customT, 'skillsManager.statSavedTokens', { catalog: formatCompactInt(s.savedCatalogTokens) }))}</div>` +
          `</div>` +
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tr(customT, 'skillsManager.statPlugins'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.pluginsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tr(customT, 'skillsManager.statPluginsDetail', { enabled: formatCompactInt(s.enabledPluginsCount), disabled: formatCompactInt(s.disabledPluginsCount) }))}</div>` +
          `</div>`;
      }

      const counts = computeFilterCounts();
      const tabDefs = [
        ['all', 'skillsManager.filterAll', counts.all],
        ['active', 'skillsManager.filterActive', counts.active],
        ['vaulted', 'skillsManager.filterVaulted', counts.vaulted],
        ['dormant', 'skillsManager.filterDormant', counts.dormant],
        ['plugins', 'skillsManager.filterPlugins', counts.plugins]
      ];
      const tabsEl = overlayEl.querySelector('[data-ag-sm-tabs]');
      if (tabsEl) {
        tabsEl.innerHTML = tabDefs.map(([key, i18nKey, cnt]) => {
          const sel = state.filter === key ? 'true' : 'false';
          return `<button type="button" class="ag-sm-tab" role="tab" aria-selected="${sel}" data-ag-sm-filter="${key}">` +
            `<span>${escapeHtml(tr(customT, i18nKey))}</span>` +
            `<span class="ag-sm-tab-cnt">${cnt}</span>` +
            `</button>`;
        }).join('');
      }

      const sortLabels = {
        dormant: tr(customT, 'skillsManager.sortDormant'),
        tokens: tr(customT, 'skillsManager.sortTokens'),
        usage: tr(customT, 'skillsManager.sortUsage'),
        name: tr(customT, 'skillsManager.sortName')
      };
      const sortBtn = overlayEl.querySelector('[data-ag-sm-sort-trigger]');
      if (sortBtn) {
        sortBtn.setAttribute('aria-expanded', state.sortMenuOpen ? 'true' : 'false');
        sortBtn.innerHTML = `<span>${escapeHtml(tr(customT, 'skillsManager.sortLabel'))}: ${escapeHtml(sortLabels[state.sortBy] || sortLabels.dormant)}</span>${SVG_ICONS.chevronDown}`;
      }
      const sortMenu = overlayEl.querySelector('[data-ag-sm-sort-menu]');
      if (sortMenu) {
        sortMenu.hidden = !state.sortMenuOpen;
        sortMenu.innerHTML = ['dormant', 'tokens', 'usage', 'name'].map((sk) => {
          const sel = state.sortBy === sk ? 'true' : 'false';
          return `<button type="button" class="ag-sm-sort-option" role="option" aria-selected="${sel}" data-ag-sm-sort="${sk}">${escapeHtml(sortLabels[sk])}</button>`;
        }).join('');
      }
    }

    function renderRows() {
      if (!overlayEl) return;
      const bodyEl = overlayEl.querySelector('[data-ag-sm-body]');
      if (!bodyEl) return;

      if (state.loading && state.items.length === 0) {
        bodyEl.innerHTML = `<div class="ag-sm-empty" role="status">${escapeHtml(tr(customT, 'skillsManager.loading'))}</div>`;
        return;
      }
      if (state.error && state.items.length === 0) {
        bodyEl.innerHTML = `<div class="ag-sm-empty" role="alert">${escapeHtml(tr(customT, 'skillsManager.errLoadFailed', { reason: state.error }))}</div>`;
        return;
      }
      const visible = filterAndSortSkillsManagerItems(state.items, {
        filter: state.filter,
        sortBy: state.sortBy,
        query: state.query
      });
      if (visible.length === 0) {
        const emptyKey = state.items.length === 0 ? 'skillsManager.emptyAll' : 'skillsManager.emptyFiltered';
        bodyEl.innerHTML = `<div class="ag-sm-empty">${escapeHtml(tr(customT, emptyKey))}</div>`;
        return;
      }

      bodyEl.innerHTML = visible.map((item) => {
        const key = getItemKey(item);
        const busy = state.busyKeys.has(key);
        const scopeLabel = tr(customT, getScopeLabelKey(item.scope));
        let statusLabel = tr(customT, 'skillsManager.statusActive');
        let statusClass = 'is-active';
        if (item.kind === 'plugin' && item.isSelf) {
          statusLabel = tr(customT, 'skillsManager.statusSelf');
          statusClass = 'is-active';
        } else if (item.kind === 'plugin' && !item.enabled) {
          statusLabel = tr(customT, 'skillsManager.statusDisabled');
          statusClass = 'is-vaulted';
        } else if (item.kind === 'skill' && item.status === 'vaulted') {
          statusLabel = tr(customT, 'skillsManager.statusVaulted');
          statusClass = 'is-vaulted';
        }

        const desc = item.description ? item.description : tr(customT, 'skillsManager.noDescription');
        const tokCount = Number(item.catalogTokens ?? item.estimatedTokens ?? 0);
        const tokPill = tr(customT, 'skillsManager.metaTokens', { tokens: formatCompactInt(tokCount) });
        const tokTip = item.kind === 'skill'
          ? tr(customT, 'skillsManager.metaTokensTip', { catalog: formatCompactInt(item.catalogTokens), full: formatCompactInt(item.estimatedTokens) })
          : tokPill;

        const metaPills = [`<span class="ag-sm-pill" title="${escapeHtml(tokTip)}">${escapeHtml(tokPill)}</span>`];
        if (item.kind === 'plugin') {
          if (item.version) {
            metaPills.push(`<span class="ag-sm-pill">v${escapeHtml(item.version)}</span>`);
          }
          if (Number(item.ruleFilesCount) > 0) {
            metaPills.push(`<span class="ag-sm-pill">${escapeHtml(tr(customT, 'skillsManager.metaRulesCount', { count: item.ruleFilesCount }))}</span>`);
          }
        } else {
          const usageTxt = Number(item.usageCount) > 0
            ? tr(customT, 'skillsManager.metaUsageCount', { count: item.usageCount })
            : tr(customT, 'skillsManager.metaUsageNone');
          metaPills.push(`<span class="ag-sm-pill">${escapeHtml(usageTxt)}</span>`);
          metaPills.push(`<span class="ag-sm-pill">${escapeHtml(formatDormantLabel(item, customT))}</span>`);
        }

        let actionHtml = '';
        if (item.kind === 'skill' && item.canVault) {
          const isVaulted = item.status === 'vaulted';
          const btnLabel = busy
            ? tr(customT, 'skillsManager.btnWorking')
            : tr(customT, isVaulted ? 'skillsManager.btnRestore' : 'skillsManager.btnVault');
          const icon = isVaulted ? SVG_ICONS.restore : SVG_ICONS.vault;
          const accentCls = isVaulted ? ' is-accent' : '';
          actionHtml = `<button type="button" class="ag-sm-btn${accentCls}" ${busy ? 'disabled aria-busy="true"' : ''} data-ag-sm-action="${isVaulted ? 'restore' : 'vault'}" data-ag-sm-scope="${escapeHtml(item.scope)}" data-ag-sm-id="${escapeHtml(item.id)}" data-ag-sm-name="${escapeHtml(item.name || item.id)}">${icon}<span>${escapeHtml(btnLabel)}</span></button>`;
        } else if (item.kind === 'plugin' && item.canToggle) {
          const isEnabled = item.enabled === true;
          const btnLabel = busy
            ? tr(customT, 'skillsManager.btnWorking')
            : tr(customT, isEnabled ? 'skillsManager.btnDisable' : 'skillsManager.btnEnable');
          const accentCls = isEnabled ? '' : ' is-accent';
          actionHtml = `<button type="button" class="ag-sm-btn${accentCls}" ${busy ? 'disabled aria-busy="true"' : ''} data-ag-sm-action="${isEnabled ? 'disable-plugin' : 'enable-plugin'}" data-ag-sm-scope="plugin" data-ag-sm-id="${escapeHtml(item.id)}" data-ag-sm-name="${escapeHtml(item.name || item.id)}">${SVG_ICONS.power}<span>${escapeHtml(btnLabel)}</span></button>`;
        } else {
          const roText = item.isSelf
            ? tr(customT, 'skillsManager.statusSelf')
            : tr(customT, 'skillsManager.badgeReadOnly');
          actionHtml = `<span class="ag-sm-badge" aria-disabled="true">${SVG_ICONS.lock}<span>${escapeHtml(roText)}</span></span>`;
        }

        return `<article class="ag-sm-row" data-ag-sm-row="${escapeHtml(key)}">` +
          `<div class="ag-sm-row-main">` +
            `<div class="ag-sm-row-head">` +
              `<span class="ag-sm-row-name">${escapeHtml(item.name || item.id)}</span>` +
              `<span class="ag-sm-badge">${escapeHtml(scopeLabel)}</span>` +
              `<span class="ag-sm-badge ${statusClass}">${escapeHtml(statusLabel)}</span>` +
            `</div>` +
            `<p class="ag-sm-row-desc" title="${escapeHtml(desc)}">${escapeHtml(desc)}</p>` +
            `<div class="ag-sm-meta">${metaPills.join('')}</div>` +
          `</div>` +
          `<div class="ag-sm-row-actions">${actionHtml}</div>` +
        `</article>`;
      }).join('');
    }

    function renderStaticChrome() {
      if (!overlayEl) return;
      const titleEl = overlayEl.querySelector('#ag-sm-dialog-title');
      if (titleEl) titleEl.textContent = tr(customT, 'skillsManager.title');
      const subEl = overlayEl.querySelector('.ag-sm-subtitle');
      if (subEl) subEl.textContent = tr(customT, 'skillsManager.subtitle');
      const refreshSpan = overlayEl.querySelector('[data-ag-sm-refresh] span');
      if (refreshSpan) refreshSpan.textContent = tr(customT, 'skillsManager.refreshBtn');
      const closeBtn = overlayEl.querySelector('[data-ag-sm-close]');
      if (closeBtn) {
        const lbl = tr(customT, 'skillsManager.closeAria');
        closeBtn.setAttribute('aria-label', lbl);
        closeBtn.setAttribute('title', lbl);
      }
      const searchEl = overlayEl.querySelector('[data-ag-sm-search]');
      if (searchEl) {
        const ph = tr(customT, 'skillsManager.searchPlaceholder');
        searchEl.setAttribute('placeholder', ph);
        searchEl.setAttribute('aria-label', ph);
      }
    }

    function renderAll() {
      renderStaticChrome();
      renderStatsAndToolbar();
      renderRows();
      renderFooterOnly();
    }

    function applyListPayload(res) {
      if (!res || res.ok === false) {
        state.error = String(res?.error || 'unknown_error');
        return false;
      }
      state.error = '';
      if (res.summary && typeof res.summary === 'object') {
        state.summary = { ...state.summary, ...res.summary };
      }
      if (Array.isArray(res.items)) {
        state.items = res.items.slice();
      } else {
        const sk = Array.isArray(res.skills) ? res.skills : [];
        const pl = Array.isArray(res.plugins) ? res.plugins : [];
        state.items = [...sk, ...pl];
      }
      return true;
    }

    async function refresh() {
      state.loading = true;
      renderAll();
      try {
        const res = await invokeAction({ action: 'list' });
        applyListPayload(res);
      } catch (err) {
        state.error = err?.message || 'request_failed';
      } finally {
        state.loading = false;
        renderAll();
      }
    }

    async function handleItemAction(act, scope, id, name) {
      const kind = act === 'disable-plugin' || act === 'enable-plugin' ? 'plugin' : 'skill';
      const key = `${kind}:${scope}:${id}`;
      if (state.busyKeys.has(key)) return;
      state.busyKeys.add(key);
      renderRows();
      try {
        let payload;
        if (act === 'vault') {
          payload = { action: 'set_skill_vault', scope, id, vaulted: true };
        } else if (act === 'restore') {
          payload = { action: 'set_skill_vault', scope, id, vaulted: false };
        } else if (act === 'disable-plugin') {
          payload = { action: 'set_plugin_enabled', id, enabled: false };
        } else if (act === 'enable-plugin') {
          payload = { action: 'set_plugin_enabled', id, enabled: true };
        } else {
          return;
        }
        const res = await invokeAction(payload);
        if (!res || res.ok === false) {
          setToast(tr(customT, 'skillsManager.errActionFailed', { reason: String(res?.error || res?.code || 'failed') }), 'error');
        } else {
          if (Array.isArray(res.items) || Array.isArray(res.skills)) {
            applyListPayload(res);
          } else {
            await refresh();
          }
          const toastKey = act === 'vault'
            ? 'skillsManager.toastVaulted'
            : (act === 'restore'
              ? 'skillsManager.toastRestored'
              : (act === 'disable-plugin' ? 'skillsManager.toastPluginDisabled' : 'skillsManager.toastPluginEnabled'));
          setToast(tr(customT, toastKey, { name: name || id }), 'info');
          if (typeof onMutated === 'function') {
            try { onMutated(res); } catch { }
          }
        }
      } catch (err) {
        setToast(tr(customT, 'skillsManager.errActionFailed', { reason: err?.message || 'failed' }), 'error');
      } finally {
        state.busyKeys.delete(key);
        renderAll();
      }
    }

    function buildModalElement() {
      const el = doc.createElement('div');
      el.id = MODAL_ID;
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-labelledby', 'ag-sm-dialog-title');
      el.setAttribute('data-ag-meter-ui', 'true');
      el.setAttribute('data-ag-plugin-i18n', 'true');
      if (typeof markPluginOwnedNode === 'function') {
        try { markPluginOwnedNode(el); } catch { }
      }
      el.innerHTML =
        `<div class="ag-sm-dialog">` +
          `<header class="ag-sm-header">` +
            `<div class="ag-sm-title-block">` +
              `<div class="ag-sm-title-row">${SVG_ICONS.layers}<h2 id="ag-sm-dialog-title" class="ag-sm-title">${escapeHtml(tr(customT, 'skillsManager.title'))}</h2></div>` +
              `<p class="ag-sm-subtitle">${escapeHtml(tr(customT, 'skillsManager.subtitle'))}</p>` +
            `</div>` +
            `<div class="ag-sm-header-actions">` +
              `<button type="button" class="ag-sm-btn" data-ag-sm-refresh="true">${SVG_ICONS.refresh}<span>${escapeHtml(tr(customT, 'skillsManager.refreshBtn'))}</span></button>` +
              `<button type="button" class="ag-sm-icon-btn" data-ag-sm-close="true" aria-label="${escapeHtml(tr(customT, 'skillsManager.closeAria'))}" title="${escapeHtml(tr(customT, 'skillsManager.closeAria'))}">${SVG_ICONS.close}</button>` +
            `</div>` +
          `</header>` +
          `<section class="ag-sm-stats" data-ag-sm-stats="true"></section>` +
          `<div class="ag-sm-toolbar">` +
            `<div class="ag-sm-search-wrap">` +
              `<span class="ag-sm-search-ico">${SVG_ICONS.search}</span>` +
              `<input type="search" class="ag-sm-search" data-ag-sm-search="true" placeholder="${escapeHtml(tr(customT, 'skillsManager.searchPlaceholder'))}" aria-label="${escapeHtml(tr(customT, 'skillsManager.searchPlaceholder'))}" autocomplete="off" spellcheck="false" />` +
            `</div>` +
            `<div class="ag-sm-tabs" role="tablist" data-ag-sm-tabs="true"></div>` +
            `<div class="ag-sm-sort-wrap">` +
              `<button type="button" class="ag-sm-sort-trigger" aria-haspopup="listbox" aria-expanded="false" data-ag-sm-sort-trigger="true"></button>` +
              `<div class="ag-sm-sort-menu" role="listbox" data-ag-sm-sort-menu="true" hidden></div>` +
            `</div>` +
          `</div>` +
          `<div class="ag-sm-body" data-ag-sm-body="true"></div>` +
          `<footer class="ag-sm-footer">` +
            `<div class="ag-sm-toast" role="status" aria-live="polite" data-ag-sm-toast="true"></div>` +
          `</footer>` +
        `</div>`;

      el.addEventListener('click', (ev) => {
        if (ev.target === el) {
          close();
          return;
        }
        const closeBtn = ev.target?.closest?.('[data-ag-sm-close]');
        if (closeBtn) {
          close();
          return;
        }
        const refreshBtn = ev.target?.closest?.('[data-ag-sm-refresh]');
        if (refreshBtn) {
          void refresh();
          return;
        }
        const filterBtn = ev.target?.closest?.('[data-ag-sm-filter]');
        if (filterBtn) {
          const next = filterBtn.getAttribute('data-ag-sm-filter');
          if (VALID_FILTERS.has(next)) {
            state.filter = next;
            state.sortMenuOpen = false;
            renderAll();
          }
          return;
        }
        const sortTrigger = ev.target?.closest?.('[data-ag-sm-sort-trigger]');
        if (sortTrigger) {
          ev.stopPropagation();
          state.sortMenuOpen = !state.sortMenuOpen;
          renderStatsAndToolbar();
          return;
        }
        const sortOpt = ev.target?.closest?.('[data-ag-sm-sort]');
        if (sortOpt) {
          const nextSort = sortOpt.getAttribute('data-ag-sm-sort');
          if (VALID_SORTS.has(nextSort)) {
            state.sortBy = nextSort;
            state.sortMenuOpen = false;
            renderAll();
          }
          return;
        }
        const actBtn = ev.target?.closest?.('[data-ag-sm-action]');
        if (actBtn && !actBtn.disabled) {
          const act = actBtn.getAttribute('data-ag-sm-action');
          const scope = actBtn.getAttribute('data-ag-sm-scope') || '';
          const id = actBtn.getAttribute('data-ag-sm-id') || '';
          const name = actBtn.getAttribute('data-ag-sm-name') || id;
          void handleItemAction(act, scope, id, name);
        }
      });

      const searchInput = el.querySelector('[data-ag-sm-search]');
      if (searchInput) {
        searchInput.addEventListener('input', () => {
          state.query = String(searchInput.value || '');
          renderRows();
        });
      }
      return el;
    }

    function detachGlobalListeners() {
      if (keydownHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', keydownHandler, true); } catch { }
      }
      if (docClickHandler && doc && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('click', docClickHandler); } catch { }
      }
      if (themeChangeHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('ag-host-theme-palette-change', themeChangeHandler); } catch { }
      }
      keydownHandler = null;
      docClickHandler = null;
      themeChangeHandler = null;
    }

    function open(openOpts = {}) {
      if (!doc || !doc.body) return false;
      if (typeof openOpts?.t === 'function') customT = openOpts.t;
      if (typeof openOpts?.invokeAction === 'function') invokeAction = openOpts.invokeAction;
      if (typeof openOpts?.onMutated === 'function') onMutated = openOpts.onMutated;
      if (VALID_FILTERS.has(openOpts?.initialFilter)) state.filter = openOpts.initialFilter;

      ensureStyleEl();
      previousFocusEl = doc.activeElement || null;

      const activePortal = typeof doc.querySelector === 'function'
        ? (doc.querySelector('[data-base-ui-portal] .settings-modal-container')?.closest?.('[data-base-ui-portal]')
          || doc.querySelector('.settings-modal-backdrop')?.closest?.('[data-base-ui-portal]')
          || doc.querySelector(`[role="dialog"][aria-modal="true"]:not(#${MODAL_ID})`)?.closest?.('[data-base-ui-portal]')
          || null)
        : null;
      const targetParent = activePortal || doc.body;

      if (!overlayEl || overlayEl.isConnected === false) {
        const stale = typeof doc.getElementById === 'function' ? doc.getElementById(MODAL_ID) : null;
        if (stale && typeof stale.remove === 'function') stale.remove();
        overlayEl = buildModalElement();
      }
      if (overlayEl.parentElement !== targetParent) {
        targetParent.appendChild(overlayEl);
      }
      try {
        overlayEl.inert = false;
        overlayEl.removeAttribute?.('inert');
        overlayEl.removeAttribute?.('aria-hidden');
      } catch { }
      overlayEl.hidden = false;
      state.open = true;
      state.sortMenuOpen = false;
      syncThemeTokensToElement(doc, overlayEl);

      detachGlobalListeners();
      keydownHandler = (ev) => {
        if (!state.open) return;
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          if (state.sortMenuOpen) {
            state.sortMenuOpen = false;
            renderStatsAndToolbar();
            return;
          }
          close();
        }
      };
      docClickHandler = (ev) => {
        if (!state.open || !state.sortMenuOpen) return;
        if (ev.target?.closest?.('.ag-sm-sort-wrap')) return;
        state.sortMenuOpen = false;
        renderStatsAndToolbar();
      };
      themeChangeHandler = () => {
        if (overlayEl) syncThemeTokensToElement(doc, overlayEl);
      };
      if (typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', keydownHandler, true);
        doc.addEventListener('click', docClickHandler);
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('ag-host-theme-palette-change', themeChangeHandler);
      }

      renderAll();
      const searchEl = overlayEl.querySelector('[data-ag-sm-search]');
      if (searchEl && typeof searchEl.focus === 'function') {
        try { searchEl.focus({ preventScroll: true }); } catch { }
      }
      void refresh();
      return true;
    }

    function close() {
      if (!state.open && !overlayEl) return false;
      state.open = false;
      state.sortMenuOpen = false;
      detachGlobalListeners();
      if (overlayEl) {
        overlayEl.hidden = true;
      }
      if (previousFocusEl && typeof previousFocusEl.focus === 'function') {
        try { previousFocusEl.focus({ preventScroll: true }); } catch { }
      }
      previousFocusEl = null;
      return true;
    }

    function dispose() {
      close();
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      if (overlayEl && typeof overlayEl.remove === 'function') {
        try { overlayEl.remove(); } catch { }
      }
      overlayEl = null;
    }

    return {
      open,
      close,
      isOpen: () => state.open === true,
      refresh,
      dispose,
      getState: () => ({
        open: state.open,
        loading: state.loading,
        error: state.error,
        filter: state.filter,
        sortBy: state.sortBy,
        query: state.query,
        summary: { ...state.summary },
        items: state.items.slice()
      })
    };
  }

  let sharedInstance = null;

  const AGSkillsManagerUI = {
    MODAL_ID,
    STYLE_ID,
    DORMANT_DAYS_THRESHOLD,
    buildSkillsManagerCss,
    filterAndSortSkillsManagerItems,
    formatDormantLabel,
    createSkillsManagerModal,
    open(opts = {}) {
      if (!sharedInstance) {
        sharedInstance = createSkillsManagerModal(opts);
      }
      return sharedInstance.open(opts);
    },
    close() {
      return sharedInstance ? sharedInstance.close() : false;
    },
    isOpen() {
      return sharedInstance ? sharedInstance.isOpen() : false;
    },
    dispose() {
      if (sharedInstance) {
        sharedInstance.dispose();
        sharedInstance = null;
      }
    }
  };

  if (rootScope && typeof rootScope === 'object') {
    rootScope.AGSkillsManagerUI = AGSkillsManagerUI;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AGSkillsManagerUI;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
