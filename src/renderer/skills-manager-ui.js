(function initSkillsManagerUiModule(rootScope) {
  'use strict';

  const MODAL_ID = 'ag-skills-manager-modal';
  const SIDEBAR_SKILLS_BTN_ID = 'ag-sidebar-skills-btn';
  const SIDEBAR_SKILLS_ROW_ATTR = 'data-ag-sidebar-skills-row';
  const SKILLS_FULLPAGE_ID = 'ag-skills-manager-page';
  const SKILLS_CTRL_OWNER_ATTR = 'data-ag-sm-ctrl-owner';
  const STYLE_ID = 'ag-skills-manager-styles';
  const DORMANT_DAYS_THRESHOLD = 30;
  const LIST_TIMEOUT_MS = 6000;
  const FULLPAGE_Z_INDEX = 40;
  const NARROW_SIDEBAR_PX = 126;
  const PROGRESSIVE_THRESHOLD = 28;
  const INITIAL_SYNC_BATCH = 28;
  const RAF_CHUNK_SIZE = 64;
  const RAF_BUDGET_MS = 5;
  const SCROLL_PREFETCH_PX = 520;
  const SCROLL_PREFETCH_BATCH = 48;
  const SEARCH_DEBOUNCE_MS = 48;
  const REFRESH_SPIN_CYCLE_MS = 560;
  const REFRESH_DONE_HOLD_MS = 900;
  const MAX_ROW_CACHE_SIZE = 2000;
  const VALID_FILTERS = new Set(['all', 'active', 'vaulted', 'dormant', 'plugins']);
  const VALID_SORTS = new Set(['dormant', 'tokens', 'usage', 'name']);
  const NAME_COLLATOR = typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator()
    : null;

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
    '--ag-host-theme-bg',
    '--ag-host-card',
    '--ag-host-surface',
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
    'skillsManager.navLabel': 'Skills & Plugins',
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
    'skillsManager.errActionFailed': 'Action did not complete: {reason}',
    'profileHome.backToChat': 'Back to Chat',
    'quota.refresh.done': 'Refreshed',
    'quota.retry': 'Retry'
  });

  const SVG_ICONS = Object.freeze({
    layers: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    refresh: '<svg class="ag-sm-ico-refresh" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.3-6"/><polyline points="21 3 21 8.5 15.5 8.5"/></svg>',
    done: '<svg class="ag-sm-ico-done" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    back: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    chevronDown: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
    vault: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><line x1="10" y1="12" x2="14" y2="12"/></svg>',
    restore: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M12 16v-5"/><path d="m9.5 13.5 2.5-2.5 2.5 2.5"/></svg>',
    power: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/></svg>',
    lock: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
  });

  let nextCtrlUid = 1;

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

  function tr(customT, key, vars, lang) {
    const fn = resolveTranslator(customT);
    if (typeof fn === 'function') {
      try {
        const res = lang ? fn(key, vars, lang) : fn(key, vars);
        if (typeof res === 'string' && res && res !== key) {
          return formatParams(res, vars);
        }
      } catch { }
    }
    const fb = Object.hasOwn(EN_FALLBACK, key) ? EN_FALLBACK[key] : key;
    return formatParams(fb, vars);
  }

  function resolveRefreshDoneLabel(customT, lang, doc) {
    const fn = resolveTranslator(customT);
    if (typeof fn === 'function') {
      try {
        const raw = lang ? fn('quota.refresh.done', null, lang) : fn('quota.refresh.done');
        if (typeof raw === 'string' && raw && raw !== 'quota.refresh.done') {
          const cleaned = raw.replace(/^✓\s*/, '').trim();
          if (cleaned) return cleaned;
        }
      } catch { }
    }
    const effLang = String(lang || doc?.documentElement?.getAttribute?.('lang') || '').trim().toLowerCase();
    if (effLang.startsWith('zh-tw') || effLang.startsWith('zh-hk') || effLang.startsWith('zh-hant')) {
      return '\u5df2\u66f4\u65b0';
    }
    if (effLang.startsWith('zh')) {
      return '\u5df2\u5237\u65b0';
    }
    return tr(customT, 'quota.refresh.done', null, lang).replace(/^✓\s*/, '').trim() || 'Refreshed';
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

  function formatDormantLabel(item, customT, lang) {
    const days = Math.max(0, Math.floor(Number(item?.dormantDays) || 0));
    const hasUsage = Number(item?.usageCount) > 0 && Number(item?.lastUsedAtMs) > 0;
    if (days <= 0) return tr(customT, 'skillsManager.metaActiveToday', null, lang);
    if (hasUsage) return tr(customT, 'skillsManager.metaUsedDaysAgo', { days }, lang);
    return tr(customT, 'skillsManager.metaIdleDays', { days }, lang);
  }

  function parseCssLuminance(colorStr) {
    const s = String(colorStr || '').trim().toLowerCase();
    if (!s || s === 'transparent' || s === 'none' || s === 'inherit') return null;
    let r = 0;
    let g = 0;
    let b = 0;
    const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      const raw = hex[1];
      if (raw.length === 3) {
        r = parseInt(raw[0] + raw[0], 16);
        g = parseInt(raw[1] + raw[1], 16);
        b = parseInt(raw[2] + raw[2], 16);
      } else {
        r = parseInt(raw.slice(0, 2), 16);
        g = parseInt(raw.slice(2, 4), 16);
        b = parseInt(raw.slice(4, 6), 16);
      }
    } else {
      const rgb = s.match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/);
      if (!rgb) return null;
      r = Number(rgb[1]);
      g = Number(rgb[2]);
      b = Number(rgb[3]);
    }
    const toLin = (c) => {
      const v = Math.max(0, Math.min(255, c)) / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
  }

  function createSvgLayersNode(doc, size, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const mk = (tag) => (typeof doc.createElementNS === 'function' ? doc.createElementNS(ns, tag) : doc.createElement(tag));
    const svg = mk('svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size || 16));
    svg.setAttribute('height', String(size || 16));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (cls) svg.setAttribute('class', cls);
    const poly = mk('polygon');
    poly.setAttribute('points', '12 2 2 7 12 12 22 7 12 2');
    const p1 = mk('polyline');
    p1.setAttribute('points', '2 17 12 22 22 17');
    const p2 = mk('polyline');
    p2.setAttribute('points', '2 12 12 17 22 12');
    svg.appendChild(poly);
    svg.appendChild(p1);
    svg.appendChild(p2);
    return svg;
  }

  function invokeWithTimeout(fn, payload, timeoutMs) {
    let timer = null;
    const reqPromise = Promise.resolve().then(() => fn(payload));
    reqPromise.catch(() => { });
    const limit = Math.max(100, Number(timeoutMs) || LIST_TIMEOUT_MS);
    return Promise.race([
      reqPromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('timeout'));
        }, limit);
      })
    ]).finally(() => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    });
  }

  function compareItemNames(a, b) {
    const na = String(a?.name || a?.id || '');
    const nb = String(b?.name || b?.id || '');
    if (na === nb) return 0;
    return NAME_COLLATOR ? NAME_COLLATOR.compare(na, nb) : na.localeCompare(nb);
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
        const cmp = compareItemNames(a, b);
        if (cmp !== 0) return cmp;
      } else {
        const da = Number(a.dormantDays ?? 0);
        const db = Number(b.dormantDays ?? 0);
        if (db !== da) return db - da;
      }
      return compareItemNames(a, b);
    });

    return filtered;
  }

  function buildSkillsManagerCss() {
    const scope = `#${SKILLS_FULLPAGE_ID}, #${MODAL_ID}`;
    return `
html[data-ag-skills-fullpage="true"] #ag-om-main-capsule-host,
html[data-ag-skills-fullpage="true"] #ag-context-meter-radial-host,
html[data-ag-skills-fullpage="true"] #ag-context-meter-csb-float-host,
html[data-ag-skills-fullpage="true"] #ctx-radial-orb,
html[data-ag-skills-fullpage="true"] #composer-status-bar,
html[data-ag-skills-fullpage="true"] .ag-csb-pane-clone,
html[data-ag-skills-fullpage="true"] #ag-composer-status-bar,
html[data-ag-skills-fullpage="true"] #ag-classic-topbar-strip-host,
html[data-ag-skills-fullpage="true"] #ag-compact-topbar-strip-host,
html[data-ag-skills-fullpage="true"] #ag-compact-right-pane-root,
html[data-ag-skills-fullpage="true"] [data-testid="aux-pane-floating-composer-host"],
html[data-ag-skills-fullpage="true"] [data-testid="aux-pane-floating-composer"] {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
html[data-ag-skills-fullpage="true"] #ag-dynamic-bg-canvas,
html[data-ag-skills-fullpage="true"] canvas[data-ag-dynamic-bg-fallback="2d"],
html[data-ag-skills-fullpage="true"] .ag-composer-glow-canvas {
  opacity: 0 !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
html[data-ag-skills-fullpage="true"] [data-ag-dynbg-header="true"],
html[data-ag-skills-fullpage="true"] [data-ag-dynbg-chrome="topbar"] {
  background-image: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

[${SIDEBAR_SKILLS_ROW_ATTR}="true"] {
  display: flex !important;
  flex-direction: column !important;
  align-items: stretch !important;
  width: 100% !important;
  box-sizing: border-box !important;
  flex: 0 0 auto !important;
}

.ag-sidebar-skills-nav-btn,
#${SIDEBAR_SKILLS_BTN_ID} {
  position: relative !important;
  display: flex !important;
  flex-direction: row !important;
  flex: 0 0 auto !important;
  align-items: center !important;
  justify-content: flex-start !important;
  width: 100% !important;
  min-width: 0 !important;
  box-sizing: border-box !important;
  border: none !important;
  text-align: left !important;
  cursor: pointer !important;
  outline: none !important;
  background: transparent !important;
  color: var(--ag-sm-nav-inactive-color, var(--secondary-foreground, var(--foreground, #a1a1aa))) !important;
  gap: var(--ag-sm-nav-gap, 8px) !important;
  opacity: 1 !important;
  transition: none !important;
  user-select: none !important;
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
}
.ag-sidebar-skills-nav-btn[data-ag-sm-theme="light"],
#${SIDEBAR_SKILLS_BTN_ID}[data-ag-sm-theme="light"] {
  --ag-sm-nav-fallback-inactive: #3f3f46;
  --ag-sm-nav-fallback-active: #0a0a0c;
  --ag-sm-nav-fallback-active-bg: rgba(10, 10, 12, 0.08);
  --ag-sm-nav-fallback-hover-bg: rgba(10, 10, 12, 0.045);
}
.ag-sidebar-skills-nav-btn[data-ag-sm-theme="dark"],
#${SIDEBAR_SKILLS_BTN_ID}[data-ag-sm-theme="dark"] {
  --ag-sm-nav-fallback-inactive: #a1a1aa;
  --ag-sm-nav-fallback-active: #f4f4f5;
  --ag-sm-nav-fallback-active-bg: rgba(255, 255, 255, 0.09);
  --ag-sm-nav-fallback-hover-bg: rgba(255, 255, 255, 0.055);
}
.ag-sidebar-skills-nav-btn:hover,
#${SIDEBAR_SKILLS_BTN_ID}:hover {
  background: var(--ag-sm-nav-hover-bg, var(--sidebar-muted, var(--ag-sm-nav-fallback-hover-bg, rgba(128, 128, 128, 0.10)))) !important;
  color: var(--ag-sm-nav-active-color, var(--foreground, var(--ag-sm-nav-fallback-active, inherit))) !important;
}
.ag-sidebar-skills-nav-btn:focus-visible,
#${SIDEBAR_SKILLS_BTN_ID}:focus-visible {
  outline: 1px solid var(--ag-sm-nav-active-color, rgba(128, 128, 128, 0.45)) !important;
  outline-offset: -1px !important;
}
.ag-sidebar-skills-nav-btn[data-active="true"],
.ag-sidebar-skills-nav-btn[aria-current="page"],
#${SIDEBAR_SKILLS_BTN_ID}[data-active="true"],
#${SIDEBAR_SKILLS_BTN_ID}[aria-current="page"] {
  background: var(--ag-sm-nav-active-bg, var(--sidebar-secondary, var(--secondary, var(--ag-sm-nav-fallback-active-bg, rgba(128, 128, 128, 0.16))))) !important;
  color: var(--ag-sm-nav-active-color, var(--foreground, var(--ag-sm-nav-fallback-active, inherit))) !important;
  opacity: 1 !important;
}
#${SIDEBAR_SKILLS_BTN_ID}[data-ag-sm-narrow="true"] {
  justify-content: center !important;
  padding-left: 0 !important;
  padding-right: 0 !important;
  gap: 0 !important;
}
#${SIDEBAR_SKILLS_BTN_ID}[data-ag-sm-narrow="true"] .ag-sidebar-skills-label {
  display: none !important;
}
.ag-sidebar-skills-nav-btn .ag-sidebar-skills-icon-wrap,
#${SIDEBAR_SKILLS_BTN_ID} .ag-sidebar-skills-icon-wrap {
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
  flex: 0 0 auto !important;
  margin: 0 !important;
  padding: 0 !important;
  pointer-events: none !important;
}
.ag-sidebar-skills-nav-btn .ag-sidebar-skills-icon,
#${SIDEBAR_SKILLS_BTN_ID} .ag-sidebar-skills-icon {
  display: block !important;
  flex: 0 0 auto !important;
  margin: 0 !important;
  pointer-events: none !important;
}
.ag-sidebar-skills-nav-btn .ag-sidebar-skills-label,
#${SIDEBAR_SKILLS_BTN_ID} .ag-sidebar-skills-label {
  flex: 0 1 auto !important;
  min-width: 0 !important;
  margin: 0 !important;
  padding: 0 !important;
  text-align: left !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
  pointer-events: none !important;
  font: inherit !important;
  line-height: inherit !important;
  letter-spacing: inherit !important;
  color: inherit !important;
}
[data-ag-skills-active="true"] [data-ag-sm-muted="true"] {
  background: transparent !important;
  background-color: transparent !important;
  box-shadow: none !important;
}

#${SKILLS_FULLPAGE_ID},
#${MODAL_ID} {
  --sm-page-bg: var(--ag-host-bg, #181818);
  --sm-card-bg: color-mix(in srgb, var(--ag-host-bg, #18181a) 93%, #ffffff);
  --sm-card-hover-bg: color-mix(in srgb, var(--ag-host-bg, #18181a) 89%, #ffffff);
  --sm-inset-bg: color-mix(in srgb, var(--ag-host-bg, #18181a) 96%, #000000);
  --sm-elev-bg: color-mix(in srgb, var(--ag-host-bg, #18181a) 90%, #ffffff);
  --sm-border: var(--ag-host-border, rgba(255, 255, 255, 0.08));
  --sm-border-hover: color-mix(in srgb, var(--ag-host-border, rgba(255, 255, 255, 0.14)) 100%, rgba(255, 255, 255, 0.14));
  --sm-control-border: color-mix(in srgb, var(--ag-host-control-border, var(--ag-host-border, rgba(255, 255, 255, 0.12))) 58%, transparent);
  --sm-fg: var(--ag-host-fg, #f4f4f5);
  --sm-fg-sec: var(--ag-host-fg-secondary, #a1a1aa);
  --sm-fg-muted: var(--ag-host-fg-muted, #8e8e98);
  --sm-accent: var(--ag-host-accent, #7c3aed);
  --sm-accent-soft-bg: var(--ag-host-accent-soft-bg, var(--ag-host-accent-soft, color-mix(in srgb, var(--sm-accent) 16%, transparent)));
  --sm-accent-on-soft: var(--ag-host-accent-on-soft, var(--ag-host-accent-text, var(--sm-fg)));
  --sm-accent-border: var(--ag-host-accent-border, color-mix(in srgb, var(--sm-accent) 42%, transparent));
  --sm-popover-bg: color-mix(in srgb, var(--ag-host-bg, #18181a) 78%, var(--ag-panel-popover-bg, #28282c) 22%);
  --sm-row-hover-fallback: var(--ag-panel-row-bg, var(--sm-card-hover-bg));
  font-family: var(--ag-host-font-family, var(--ag-font-sans, "Google Sans Flex", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif));
  color: var(--sm-fg);
}
#${SKILLS_FULLPAGE_ID}[data-theme="light"],
#${MODAL_ID}[data-theme="light"] {
  --sm-page-bg: var(--ag-host-bg, #f9fafb);
  --sm-card-bg: var(--ag-host-card, #ffffff);
  --sm-card-hover-bg: color-mix(in srgb, var(--ag-host-bg, #f9fafb) 95%, #000000);
  --sm-inset-bg: color-mix(in srgb, var(--ag-host-bg, #f9fafb) 94%, #000000);
  --sm-elev-bg: var(--ag-host-card, #ffffff);
  --sm-border: var(--ag-host-border, rgba(15, 23, 42, 0.09));
  --sm-border-hover: color-mix(in srgb, var(--ag-host-border, rgba(15, 23, 42, 0.16)) 100%, rgba(15, 23, 42, 0.10));
  --sm-control-border: color-mix(in srgb, var(--ag-host-control-border, var(--ag-host-border, rgba(15, 23, 42, 0.14))) 72%, transparent);
  --sm-fg: var(--ag-host-fg, #18181b);
  --sm-fg-sec: var(--ag-host-fg-secondary, #52525b);
  --sm-fg-muted: var(--ag-host-fg-muted, #71717a);
  --sm-popover-bg: var(--ag-panel-popover-bg, #ffffff);
}

#${SKILLS_FULLPAGE_ID} {
  position: fixed !important;
  z-index: ${FULLPAGE_Z_INDEX} !important;
  display: flex !important;
  flex-direction: column !important;
  box-sizing: border-box !important;
  overflow: hidden !important;
  background: var(--sm-page-bg) !important;
  color: var(--sm-fg) !important;
  pointer-events: auto;
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
}
#${SKILLS_FULLPAGE_ID}[hidden] {
  display: none !important;
}
#${SKILLS_FULLPAGE_ID} *,
#${MODAL_ID} * {
  box-sizing: border-box;
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
}
#${SKILLS_FULLPAGE_ID} .ag-sm-page-inner {
  max-width: 1080px;
  width: 100%;
  margin: 0 auto;
  padding: 20px 28px;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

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
}
#${MODAL_ID}[hidden] {
  display: none !important;
}
#${MODAL_ID} .ag-sm-dialog {
  width: min(880px, calc(100vw - 32px));
  max-height: min(84vh, 760px);
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  border-radius: 14px;
  background: var(--sm-popover-bg);
  color: var(--sm-fg);
  border: 1px solid var(--sm-border);
  box-shadow: 0 32px 84px rgba(0, 0, 0, 0.62), 0 10px 28px rgba(0, 0, 0, 0.36);
  overflow: hidden;
}
#${MODAL_ID}[data-theme="light"] .ag-sm-dialog {
  background: color-mix(in srgb, var(--ag-host-bg, #f8fafc) 20%, var(--ag-panel-popover-bg, #ffffff) 80%);
  box-shadow: 0 24px 64px rgba(15, 23, 42, 0.18), 0 8px 24px rgba(15, 23, 42, 0.1);
}

:is(${scope}) .ag-sm-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 0 0 16px;
  border-bottom: 1px solid var(--sm-border);
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-header {
  padding: 16px 20px 14px;
}
:is(${scope}) .ag-sm-title-block {
  min-width: 0;
  flex: 1;
}
:is(${scope}) .ag-sm-title-row {
  display: flex;
  align-items: center;
  gap: 9px;
}
:is(${scope}) .ag-sm-title-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--sm-accent-soft-bg);
  color: var(--sm-accent-on-soft);
  border: 1px solid var(--sm-accent-border);
  flex-shrink: 0;
}
:is(${scope}) .ag-sm-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--sm-fg);
}
#${MODAL_ID} .ag-sm-title {
  font-size: 15px;
}
:is(${scope}) .ag-sm-subtitle {
  margin: 6px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--sm-fg-sec);
}
:is(${scope}) .ag-sm-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
:is(${scope}) .ag-sm-icon-btn,
:is(${scope}) .ag-sm-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 31px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--sm-border);
  background: var(--sm-elev-bg);
  color: var(--sm-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, transform 100ms ease;
}
:is(${scope}) .ag-sm-btn.is-ghost {
  background: transparent;
  border-color: var(--sm-border);
  color: var(--sm-fg-sec);
}
:is(${scope}) .ag-sm-btn.is-ghost:hover:not(:disabled) {
  background: var(--sm-card-bg);
  color: var(--sm-fg);
  border-color: var(--sm-border-hover);
}
:is(${scope}) .ag-sm-icon-btn {
  width: 31px;
  padding: 0;
}
:is(${scope}) .ag-sm-btn:hover:not(:disabled),
:is(${scope}) .ag-sm-icon-btn:hover:not(:disabled) {
  background: var(--sm-card-hover-bg);
  border-color: var(--sm-accent-border);
}
:is(${scope}) .ag-sm-btn:active:not(:disabled),
:is(${scope}) .ag-sm-icon-btn:active:not(:disabled) {
  transform: scale(0.98);
}
:is(${scope}) .ag-sm-btn:focus-visible,
:is(${scope}) .ag-sm-icon-btn:focus-visible,
:is(${scope}) .ag-sm-tab:focus-visible,
:is(${scope}) .ag-sm-search:focus-visible,
:is(${scope}) .ag-sm-sort-trigger:focus-visible,
:is(${scope}) .ag-sm-sort-option:focus-visible {
  outline: 2px solid var(--sm-accent-border);
  outline-offset: 2px;
}
:is(${scope}) .ag-sm-btn:disabled,
:is(${scope}) .ag-sm-icon-btn:disabled {
  cursor: not-allowed;
  color: var(--sm-fg-muted);
  border-color: var(--sm-border);
  background: var(--sm-inset-bg);
}
:is(${scope}) .ag-sm-btn.is-accent {
  background: var(--sm-accent-soft-bg);
  color: var(--sm-accent-on-soft);
  border-color: var(--sm-accent-border);
}
:is(${scope}) .ag-sm-btn.is-accent:hover:not(:disabled) {
  background: color-mix(in srgb, var(--sm-accent) 24%, var(--sm-page-bg));
  border-color: var(--sm-accent-border);
}
@keyframes ag-sm-refresh-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
@keyframes ag-sm-done-pop {
  0% {
    opacity: 0;
    transform: scale(0.62);
  }
  60% {
    opacity: 1;
    transform: scale(1.1);
  }
  100% {
    opacity: 1;
    transform: scale(1);
  }
}
:is(${scope}) [data-ag-sm-refresh] svg {
  display: block;
  flex-shrink: 0;
  transform-origin: 50% 50%;
}
:is(${scope}) [data-ag-sm-refresh] svg[hidden],
:is(${scope}) [data-ag-sm-refresh].is-refresh-done .ag-sm-ico-refresh,
:is(${scope}) [data-ag-sm-refresh]:not(.is-refresh-done) .ag-sm-ico-done {
  display: none !important;
}
:is(${scope}) [data-ag-sm-refresh] .ag-sm-ico-done {
  color: var(--ag-viz-status-ok, #22c55e);
}
:is(${scope}) [data-ag-sm-refresh].is-refreshing,
:is(${scope}) [data-ag-sm-refresh].is-refreshing:disabled {
  cursor: default;
  background: var(--sm-elev-bg);
  border-color: var(--sm-accent-border);
  color: var(--sm-fg);
}
:is(${scope}) [data-ag-sm-refresh].is-refreshing .ag-sm-ico-refresh {
  animation: ag-sm-refresh-spin ${REFRESH_SPIN_CYCLE_MS}ms cubic-bezier(0.36, 0, 0.24, 1) infinite;
  transform-origin: 50% 50%;
}
:is(${scope}) [data-ag-sm-refresh].is-refresh-done,
:is(${scope}) [data-ag-sm-refresh].is-refresh-done:disabled {
  cursor: default;
  background: color-mix(in srgb, var(--ag-viz-status-ok, #22c55e) 10%, var(--sm-elev-bg));
  border-color: color-mix(in srgb, var(--ag-viz-status-ok, #22c55e) 42%, var(--sm-border));
  color: var(--sm-fg);
}
:is(${scope}) [data-ag-sm-refresh].is-refresh-done .ag-sm-ico-done {
  animation: ag-sm-done-pop 360ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
html[data-ag-page-hidden="true"] :is(${scope}) [data-ag-sm-refresh].is-refreshing .ag-sm-ico-refresh {
  animation-play-state: paused !important;
}

:is(${scope}) .ag-sm-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  padding: 16px 0 12px;
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-stats {
  padding: 12px 20px 8px;
  gap: 10px;
}
:is(${scope}) .ag-sm-stat {
  padding: 13px 15px;
  border-radius: 12px;
  background: var(--sm-card-bg);
  border: 1px solid var(--sm-border);
  min-width: 0;
}
:is(${scope}) .ag-sm-stat-label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--sm-fg-sec);
  line-height: 1.3;
}
:is(${scope}) .ag-sm-stat-val {
  margin-top: 5px;
  font-size: 22px;
  font-weight: 650;
  line-height: 1.18;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--sm-fg);
}
#${MODAL_ID} .ag-sm-stat-val {
  font-size: 18px;
}
:is(${scope}) .ag-sm-stat-sub {
  margin-top: 5px;
  font-size: 11.5px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  color: var(--sm-fg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:is(${scope}) .ag-sm-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 4px 0 14px;
  border-bottom: 1px solid var(--sm-border);
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-toolbar {
  padding: 8px 20px 12px;
  gap: 8px;
}
:is(${scope}) .ag-sm-search-wrap {
  position: relative;
  flex: 1 1 220px;
  min-width: 180px;
}
:is(${scope}) .ag-sm-search-ico {
  position: absolute;
  left: 11px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  color: var(--sm-fg-muted);
  pointer-events: none;
}
:is(${scope}) .ag-sm-search {
  width: 100%;
  height: 34px;
  padding: 0 12px 0 32px;
  border-radius: 9px;
  border: 1px solid var(--sm-border);
  background: var(--sm-inset-bg);
  color: var(--sm-fg);
  font-size: 12.5px;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
:is(${scope}) .ag-sm-search:hover {
  border-color: var(--sm-border-hover);
}
:is(${scope}) .ag-sm-search:focus {
  border-color: var(--sm-accent-border);
  box-shadow: 0 0 0 2px var(--sm-accent-soft-bg);
}
:is(${scope}) .ag-sm-search::placeholder {
  color: var(--ag-host-placeholder, var(--sm-fg-muted));
  opacity: 1;
}

:is(${scope}) .ag-sm-tabs {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px;
  border-radius: 999px;
  border: 1px solid var(--sm-border);
  background: var(--sm-inset-bg);
  max-width: 100%;
  overflow-x: auto;
}
:is(${scope}) .ag-sm-tab-indicator {
  position: absolute;
  top: 3px;
  bottom: 3px;
  left: 0;
  width: var(--sm-tab-w, 0px);
  transform: translate3d(var(--sm-tab-x, 0px), 0, 0);
  border-radius: 999px;
  background: var(--sm-accent-soft-bg);
  border: 1px solid var(--sm-accent-border);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.14);
  pointer-events: none;
  z-index: 0;
  opacity: 0;
}
:is(${scope}) .ag-sm-tabs[data-ag-sm-glider-ready="true"] .ag-sm-tab-indicator {
  opacity: 1;
}
:is(${scope}) .ag-sm-tabs[data-ag-sm-glider-anim="true"] .ag-sm-tab-indicator {
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease;
}
:is(${scope}) .ag-sm-tab {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 27px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--sm-fg-sec);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: color 170ms ease, background-color 140ms ease;
}
:is(${scope}) .ag-sm-tab:hover:not([aria-selected="true"]) {
  color: var(--sm-fg);
  background: color-mix(in srgb, var(--sm-card-bg) 72%, transparent);
}
:is(${scope}) .ag-sm-tab[aria-selected="true"] {
  color: var(--sm-accent-on-soft);
  font-weight: 500;
  text-shadow: 0 0 0.35px currentColor;
}
:is(${scope}) .ag-sm-tabs:not([data-ag-sm-glider-ready="true"]) .ag-sm-tab[aria-selected="true"] {
  background: var(--sm-accent-soft-bg);
  border-color: var(--sm-accent-border);
}
:is(${scope}) .ag-sm-tabs[data-ag-sm-glider-ready="true"] .ag-sm-tab[aria-selected="true"] {
  background: transparent;
  border-color: transparent;
}
:is(${scope}) .ag-sm-tab-cnt {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--sm-fg-muted);
  transition: color 170ms ease;
}
:is(${scope}) .ag-sm-tab[aria-selected="true"] .ag-sm-tab-cnt {
  color: var(--sm-accent-on-soft);
}

:is(${scope}) .ag-sm-sort-wrap {
  position: relative;
  flex-shrink: 0;
}
:is(${scope}) .ag-sm-sort-trigger {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid var(--sm-border);
  background: var(--sm-card-bg);
  color: var(--sm-fg);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease;
}
:is(${scope}) .ag-sm-sort-trigger:hover {
  background: var(--sm-card-hover-bg);
  border-color: var(--sm-accent-border);
}
:is(${scope}) .ag-sm-sort-menu {
  position: absolute;
  top: calc(100% + 5px);
  right: 0;
  min-width: 164px;
  padding: 4px;
  border-radius: 10px;
  background: var(--sm-popover-bg);
  color: var(--sm-fg);
  border: 1px solid var(--sm-border);
  box-shadow: 0 16px 36px rgba(0, 0, 0, 0.42), 0 4px 12px rgba(0, 0, 0, 0.24);
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
:is(${scope}) .ag-sm-sort-menu[hidden] {
  display: none !important;
}
:is(${scope}) .ag-sm-sort-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 7px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--sm-fg);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
:is(${scope}) .ag-sm-sort-option:hover {
  background: var(--sm-row-hover-fallback);
}
:is(${scope}) .ag-sm-sort-option[aria-selected="true"] {
  background: var(--sm-accent-soft-bg);
  color: var(--sm-accent-on-soft);
  font-weight: 600;
}

:is(${scope}) .ag-sm-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 14px 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 180px;
}
@keyframes ag-sm-list-enter-a {
  from {
    opacity: 0.9;
  }
  to {
    opacity: 1;
  }
}
@keyframes ag-sm-list-enter-b {
  from {
    opacity: 0.9;
  }
  to {
    opacity: 1;
  }
}
:is(${scope}) .ag-sm-body[data-ag-sm-switch-phase="a"] {
  animation: ag-sm-list-enter-a 115ms ease-out;
}
:is(${scope}) .ag-sm-body[data-ag-sm-switch-phase="b"] {
  animation: ag-sm-list-enter-b 115ms ease-out;
}
#${MODAL_ID} .ag-sm-body {
  padding: 12px 20px;
}
:is(${scope}) .ag-sm-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--sm-card-bg);
  border: 1px solid var(--sm-border);
  content-visibility: auto;
  contain-intrinsic-size: auto 86px;
  contain: layout style paint;
}
:is(${scope}) .ag-sm-row:hover {
  background: var(--sm-card-hover-bg);
  border-color: var(--sm-border-hover);
}
:is(${scope}) .ag-sm-row-main {
  min-width: 0;
  flex: 1;
}
:is(${scope}) .ag-sm-row-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
:is(${scope}) .ag-sm-row-name {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--sm-fg);
  overflow-wrap: anywhere;
}
:is(${scope}) .ag-sm-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--sm-border);
  background: var(--sm-elev-bg);
  color: var(--sm-fg-sec);
  white-space: nowrap;
}
:is(${scope}) .ag-sm-badge.is-active {
  background: var(--sm-accent-soft-bg);
  color: var(--sm-accent-on-soft);
  border-color: var(--sm-accent-border);
}
:is(${scope}) .ag-sm-badge.is-vaulted {
  background: var(--sm-inset-bg);
  color: var(--sm-fg-muted);
  border-color: var(--sm-border);
}
:is(${scope}) .ag-sm-row-desc {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.48;
  color: var(--sm-fg-sec);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
:is(${scope}) .ag-sm-meta {
  margin-top: 8px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
:is(${scope}) .ag-sm-pill {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  background: var(--sm-inset-bg);
  color: var(--sm-fg-muted);
  border: 1px solid var(--sm-border);
  white-space: nowrap;
}
:is(${scope}) .ag-sm-row-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-top: 2px;
}
:is(${scope}) .ag-sm-empty {
  padding: 40px 20px;
  text-align: center;
  font-size: 13px;
  color: var(--sm-fg-sec);
  border-radius: 12px;
  border: 1px dashed var(--sm-border);
  background: var(--sm-card-bg);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
:is(${scope}) .ag-sm-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 0 0;
  border-top: 1px solid var(--sm-border);
  font-size: 11.5px;
  color: var(--sm-fg-muted);
  flex-shrink: 0;
}
#${MODAL_ID} .ag-sm-footer {
  padding: 10px 20px;
  background: var(--sm-card-bg);
}
:is(${scope}) .ag-sm-toast {
  min-width: 0;
  flex: 1;
  color: var(--sm-fg-sec);
  font-weight: 500;
}
:is(${scope}) .ag-sm-toast[data-tone="info"],
:is(${scope}) .ag-sm-toast[data-tone="error"] {
  color: var(--sm-fg);
}
@media (max-width: 680px) {
  #${SKILLS_FULLPAGE_ID} .ag-sm-page-inner {
    padding: 14px 16px;
  }
  :is(${scope}) .ag-sm-stats {
    grid-template-columns: 1fr;
  }
  :is(${scope}) .ag-sm-row {
    flex-direction: column;
  }
}
html[data-ag-lite-mode="true"] :is(${scope}) *,
html[data-ag-lite-mode="true"] :is(${scope}) *::before,
html[data-ag-lite-mode="true"] :is(${scope}) *::after {
  transition: none !important;
  animation: none !important;
}
@media (prefers-reduced-motion: reduce) {
  #${SKILLS_FULLPAGE_ID} *,
  #${MODAL_ID} *,
  :is(${scope}) *::before,
  :is(${scope}) *::after {
    transition: none !important;
    animation: none !important;
  }
}
@media (forced-colors: active) {
  #${SKILLS_FULLPAGE_ID} .ag-sm-stat,
  #${MODAL_ID} .ag-sm-dialog,
  :is(${scope}) .ag-sm-row,
  :is(${scope}) .ag-sm-btn,
  :is(${scope}) .ag-sm-tab[aria-selected="true"] {
    border: 1px solid CanvasText;
  }
  :is(${scope}) .ag-sm-tab-indicator {
    display: none;
  }
}
`.trim();
  }

  function ensureSkillsStyleInjected(doc) {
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
    st.setAttribute('data-ag-ws-owned', 'true');
    st.textContent = css;
    const host = doc.head || doc.documentElement || doc.body;
    if (host && typeof host.appendChild === 'function') {
      host.appendChild(st);
    }
  }

  function detectLightTheme(doc, win, resolveTheme) {
    if (typeof resolveTheme === 'function') {
      try {
        const res = String(resolveTheme() || '').toLowerCase();
        if (res === 'light') return true;
        if (res === 'dark') return false;
      } catch { }
    }
    const htmlEl = doc?.documentElement;
    const bodyEl = doc?.body;
    const meterEl = doc?.getElementById?.('ag-context-meter');
    const explicit = String(
      meterEl?.getAttribute?.('data-theme')
      || htmlEl?.getAttribute?.('data-theme')
      || bodyEl?.getAttribute?.('data-theme')
      || bodyEl?.getAttribute?.('data-host-theme')
      || ''
    ).toLowerCase();
    if (explicit === 'light') return true;
    if (explicit === 'dark') return false;
    const cls = `${htmlEl?.className || ''} ${bodyEl?.className || ''}`;
    if (/\blight\b/i.test(cls) && !/\bdark\b/i.test(cls)) return true;
    if (/\bdark\b/i.test(cls)) return false;
    try {
      const bg = win?.getComputedStyle?.(bodyEl || htmlEl)?.backgroundColor || '';
      const lum = parseCssLuminance(bg);
      if (lum !== null) return lum > 0.52;
    } catch { }
    return false;
  }

  function syncThemeTokensToElement(doc, targetEl, resolveTheme) {
    if (!doc || !targetEl || !targetEl.style) return;
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
    const htmlEl = doc.documentElement;
    const meterEl = doc.getElementById?.('ag-context-meter') || null;
    if (!htmlEl || !win || typeof win.getComputedStyle !== 'function') return;
    try {
      const htmlCs = win.getComputedStyle(htmlEl);
      const meterCs = meterEl ? win.getComputedStyle(meterEl) : null;
      for (let i = 0; i < MIRRORED_THEME_VARS.length; i += 1) {
        const name = MIRRORED_THEME_VARS[i];
        const val = (htmlCs?.getPropertyValue?.(name) || '').trim()
          || (meterCs?.getPropertyValue?.(name) || '').trim();
        if (val) {
          targetEl.style.setProperty(name, val);
        }
      }
      const isLight = detectLightTheme(doc, win, resolveTheme);
      targetEl.setAttribute('data-theme', isLight ? 'light' : 'dark');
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

  function isCenteredCapsuleNavBtn(btn) {
    if (!btn) return false;
    const tid = String(btn.getAttribute?.('data-testid') || '').toLowerCase();
    if (tid === 'new-conversation-button') return true;
    return /\b(justify-center|text-center|new-chat-capsule)\b/.test(String(btn.className || ''));
  }

  function isNavBtnSelected(btn) {
    if (!btn) return false;
    if (btn.getAttribute?.('aria-current') === 'page' || btn.getAttribute?.('aria-selected') === 'true' || btn.getAttribute?.('data-active') === 'true') {
      return true;
    }
    return /\b(bg-sidebar-secondary|bg-sidebar-accent|bg-accent|is-active|active|selected)\b/.test(String(btn.className || ''));
  }

  function sanitizeSkillsRowClass(rawClass) {
    return String(rawClass || '')
      .replace(/\b(flex-row|flex-row-reverse|inline-flex|inline-grid)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sanitizeNavClass(refBtn) {
    return String(refBtn?.className || '')
      .replace(/\b(bg-sidebar-secondary|bg-sidebar-accent|bg-accent|bg-card|bg-background|border|border-border|shadow|text-foreground|text-secondary-foreground|text-muted-foreground|text-white|text-black|is-active|active|selected|font-semibold|font-bold|justify-center|text-center|ag-sidebar-insights-nav-btn|ag-sidebar-community-nav-btn|ag-sidebar-skills-nav-btn|ag-i18n-skip-editor-instance)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function resolveSidebarContainer(anchorNode, doc) {
    let cur = anchorNode?.parentElement || null;
    let firstSidebar = null;
    let outerSidebar = null;
    let depth = 0;
    while (cur && cur !== doc?.body && cur !== doc?.documentElement && depth < 12) {
      const tag = String(cur.tagName || '').toUpperCase();
      const rect = typeof cur.getBoundingClientRect === 'function' ? cur.getBoundingClientRect() : null;
      if (rect && rect.width > 480) break;
      if (cur.querySelector?.('main, [data-testid="conversation-view"], [contenteditable="true"]')) break;
      const tid = String(cur.getAttribute?.('data-testid') || '').toLowerCase();
      const cls = String(cur.className || '');
      const isOuterSidebarCandidate = tag === 'ASIDE'
        || tid === 'left-sidebar'
        || /\bbg-sidebar\b/.test(cls);
      if (isOuterSidebarCandidate || tid.includes('sidebar')) {
        if (!firstSidebar) firstSidebar = cur;
        if (
          isOuterSidebarCandidate
          || cur.querySelector?.('[data-sidebar-section-drop-id], [data-session-id], [data-cascade-id], [data-testid="conversation-list-sidebar"]')
        ) {
          outerSidebar = cur;
          if (tag === 'ASIDE') break;
        }
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return outerSidebar || firstSidebar || anchorNode?.parentElement || null;
  }

  function findSidebarSkillsAnchor(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    const communityRow = doc.querySelector('[data-ag-sidebar-community-row="true"]');
    const communityBtn = doc.getElementById?.('ag-sidebar-community-btn') || doc.querySelector('[data-ag-sidebar-community="true"]');
    const insightsRow = doc.querySelector('[data-ag-sidebar-insights-row="true"]');
    const insightsBtn = doc.getElementById?.('ag-sidebar-insights-btn') || doc.querySelector('[data-ag-sidebar-insights="true"]');
    let pluginsBtn = doc.querySelector('[data-testid="plugins-button"]');
    let automationsBtn = doc.querySelector('[data-testid="automations-button"]');
    let newChatBtn = doc.querySelector('[data-testid="new-conversation-button"]');
    let pluginItemBtn = doc.querySelector('[data-testid="plugin-sidebar-item"]');

    const isExcludedNavNode = (n) => {
      if (!n) return true;
      if (
        n.id === SIDEBAR_SKILLS_BTN_ID
        || n.getAttribute?.('data-ag-sidebar-skills') === 'true'
        || n.id === 'ag-sidebar-community-btn'
        || n.getAttribute?.('data-ag-sidebar-community') === 'true'
        || n.id === 'ag-sidebar-insights-btn'
        || n.getAttribute?.('data-ag-sidebar-insights') === 'true'
        || n.getAttribute?.('data-ag-ws-owned') === 'true'
      ) return true;
      const tid = String(n.getAttribute?.('data-testid') || '').toLowerCase();
      if (tid === 'customize-sidebar-button' || tid === 'conversation-row-sidebar') return true;
      const href = String(n.getAttribute?.('href') || '');
      if (/^\/c\//.test(href)) return true;
      if (typeof n.closest === 'function' && n.closest('#ag-cmdk-nav-root, #ag-topbar-storage-wrap, #ag-storage-cleanup-modal, #ag-context-meter, #ag-skills-manager-page, #ag-skills-manager-modal, #ag-community-lounge-page, #ag-context-insights-page, #ag-profile-home-page, .ag-sbm-dock, [data-ag-ws-owned="true"], [data-testid="conversation-row-sidebar"], [data-cascade-id], [data-session-id], [data-sidebar-section-drop-id], [data-sidebar-row-id]')) {
        return true;
      }
      return false;
    };

    if (pluginItemBtn && isExcludedNavNode(pluginItemBtn)) pluginItemBtn = null;

    if ((!pluginsBtn || !automationsBtn || !newChatBtn || !pluginItemBtn) && typeof doc.querySelectorAll === 'function') {
      const pluginsLabelRe = /^(?:plugins?|\u63d2\u4ef6|\u5916\u639b|customizations?|\u81ea\u5b9a\u4e49\u6269\u5c55|\u81ea\u5b9a\u4e49|\u81ea\u8a02\u64f4\u5c55|\u81ea\u8a02)$/i;
      const automationsLabelRe = /^(?:automations?|\u81ea\u52a8\u5316|\u81ea\u52d5\u5316)$/i;
      const newChatLabelRe = /^(?:new conversation|new chat|\u65b0\u5efa\u4f1a\u8bdd|\u65b0\u5efa\u5bf9\u8bdd|\u65b0\u5c0d\u8a71|\u65b0\u589e\u5c0d\u8a71)$/i;
      const candidates = Array.from(doc.querySelectorAll('button, a, [role="button"], [role="listitem"]') || []);
      for (const node of candidates) {
        if (isExcludedNavNode(node)) continue;
        const rawTxt = String(node.textContent || node.getAttribute?.('aria-label') || '').trim();
        const txt = rawTxt.replace(/^[+\s]+/, '').trim().toLowerCase();
        if (!pluginsBtn && pluginsLabelRe.test(txt)) pluginsBtn = node;
        if (!automationsBtn && automationsLabelRe.test(txt)) automationsBtn = node;
        if (!newChatBtn && newChatLabelRe.test(txt)) newChatBtn = node;
        if (!pluginItemBtn && String(node.getAttribute?.('data-testid') || '').toLowerCase() === 'plugin-sidebar-item') pluginItemBtn = node;
      }
    }

    const ordinaryOfficialBtns = [automationsBtn, pluginsBtn].filter((b) => b && !isCenteredCapsuleNavBtn(b));
    const pickReferenceBtn = () => {
      const unselected = ordinaryOfficialBtns.find((b) => !isNavBtnSelected(b));
      if (unselected) return unselected;
      if (communityBtn && !isNavBtnSelected(communityBtn)) return communityBtn;
      if (insightsBtn && !isNavBtnSelected(insightsBtn)) return insightsBtn;
      return ordinaryOfficialBtns[0] || communityBtn || insightsBtn || pluginItemBtn || null;
    };
    const refBtn = pickReferenceBtn();

    const viewRef = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    const readComputed = (el) => {
      if (!el || typeof viewRef?.getComputedStyle !== 'function') return null;
      try { return viewRef.getComputedStyle(el); } catch { return null; }
    };
    const isSidebarRootBoundary = (el) => {
      if (!el || el === doc || el === doc?.body || el === doc?.documentElement) return true;
      const tag = String(el.tagName || '').toUpperCase();
      if (tag === 'ASIDE' || tag === 'NAV') return true;
      const tid = String(el.getAttribute?.('data-testid') || '').toLowerCase();
      if (tid === 'left-sidebar' || tid === 'sidebar-navigation-items') return true;
      const cls = String(el.className || '');
      if (/\bbg-sidebar\b/.test(cls)) return true;
      return false;
    };
    const isVerticalListEl = (el) => {
      if (!el || el === doc?.body || el === doc?.documentElement) return false;
      const tid = String(el.getAttribute?.('data-testid') || '').toLowerCase();
      if (tid === 'sidebar-navigation-items') return true;
      const cls = String(el.className || '');
      if (/\b(flex-col|nav-list)\b/.test(cls)) return true;
      if (el.style?.flexDirection === 'column' || el.style?.flexDirection === 'column-reverse') return true;
      const cs = readComputed(el);
      if (cs && String(cs.display || '').includes('flex') && (cs.flexDirection === 'column' || cs.flexDirection === 'column-reverse')) {
        return true;
      }
      return false;
    };
    const isHorizontalRowEl = (el) => {
      if (!el || isSidebarRootBoundary(el)) return false;
      if (isVerticalListEl(el)) return false;
      const cls = String(el.className || '');
      if (/\b(flex-row|flex-row-reverse|items-center|nav-row)\b/.test(cls) && !/\bflex-col\b/.test(cls)) return true;
      if (el.style?.flexDirection === 'row' || el.style?.flexDirection === 'row-reverse') return true;
      const cs = readComputed(el);
      if (cs && String(cs.display || '').includes('flex') && (cs.flexDirection === 'row' || cs.flexDirection === 'row-reverse')) {
        return true;
      }
      return false;
    };
    const officialBtns = [pluginsBtn, automationsBtn, newChatBtn, pluginItemBtn].filter(Boolean);
    const countOfficialIn = (containerEl, extraList = officialBtns) => extraList.filter((b) => (
      typeof containerEl.contains === 'function' ? containerEl.contains(b) : b.parentElement === containerEl
    )).length;

    const promoteToVerticalParent = (targetNode, isBefore, rowKind, btnKind, refTargetBtn) => {
      const directParent = targetNode.parentElement;
      if (!directParent) return null;
      let useRowWrapper = false;
      let parent = directParent;
      let referenceRow = targetNode;
      let insertBefore = isBefore ? targetNode : (targetNode.nextSibling || null);

      let rowCandidate = directParent;
      let hops = 0;
      while (
        rowCandidate
        && hops < 3
        && !isSidebarRootBoundary(rowCandidate)
        && !isVerticalListEl(rowCandidate)
      ) {
        const listCandidate = rowCandidate.parentElement;
        if (!listCandidate || listCandidate === doc?.body || listCandidate === doc?.documentElement) break;
        const rowOfficialCount = countOfficialIn(rowCandidate);
        if (rowOfficialCount > 1) break;
        const grandContainsAll = officialBtns.length >= 2 && officialBtns.every((b) => (
          typeof listCandidate.contains === 'function' ? listCandidate.contains(b) : b.parentElement?.parentElement === listCandidate
        ));
        const listIsVertical = isVerticalListEl(listCandidate);
        const rowIsHorizontal = isHorizontalRowEl(rowCandidate);
        const listHasOtherOfficial = countOfficialIn(listCandidate) >= 2;
        const peerWrappedSibling = Boolean(
          (targetNode === communityBtn || targetNode === insightsBtn)
          && officialBtns.length >= 1
          && !officialBtns.some((b) => b.parentElement === rowCandidate)
          && officialBtns.some((b) => (typeof listCandidate.contains === 'function' ? listCandidate.contains(b) : false))
        );
        if (
          (rowOfficialCount === 1 && grandContainsAll)
          || peerWrappedSibling
          || rowIsHorizontal
          || (listIsVertical && rowOfficialCount <= 1)
        ) {
          useRowWrapper = true;
          parent = listCandidate;
          referenceRow = rowCandidate;
          insertBefore = isBefore ? rowCandidate : (rowCandidate.nextSibling || null);
          if (listIsVertical || listHasOtherOfficial || isSidebarRootBoundary(listCandidate)) {
            break;
          }
          rowCandidate = listCandidate;
          hops += 1;
          continue;
        }
        rowCandidate = listCandidate;
        hops += 1;
      }

      return {
        parent,
        insertBefore,
        useRowWrapper,
        referenceRow,
        referenceBtn: refBtn || refTargetBtn,
        sidebarContainer: resolveSidebarContainer(useRowWrapper ? referenceRow : targetNode, doc),
        anchorKind: useRowWrapper ? rowKind : btnKind
      };
    };

    if (communityRow && communityRow.parentElement) {
      if (!isHorizontalRowEl(communityRow.parentElement)) {
        return {
          parent: communityRow.parentElement,
          insertBefore: communityRow.nextSibling || null,
          useRowWrapper: true,
          referenceRow: communityRow,
          referenceBtn: refBtn || communityBtn,
          sidebarContainer: resolveSidebarContainer(communityRow, doc),
          anchorKind: 'after-community-row'
        };
      }
      const promotedRow = promoteToVerticalParent(communityRow, false, 'after-community-row', 'after-community-row', communityBtn);
      if (promotedRow) {
        promotedRow.useRowWrapper = true;
        return promotedRow;
      }
    }
    if (communityBtn && communityBtn.parentElement) {
      return promoteToVerticalParent(communityBtn, false, 'after-community-wrapped', 'after-community-btn', communityBtn);
    }

    if (insightsRow && insightsRow.parentElement) {
      if (!isHorizontalRowEl(insightsRow.parentElement)) {
        return {
          parent: insightsRow.parentElement,
          insertBefore: insightsRow.nextSibling || null,
          useRowWrapper: true,
          referenceRow: insightsRow,
          referenceBtn: refBtn || insightsBtn,
          sidebarContainer: resolveSidebarContainer(insightsRow, doc),
          anchorKind: 'after-insights-row'
        };
      }
      const promotedInsRow = promoteToVerticalParent(insightsRow, false, 'after-insights-row', 'after-insights-row', insightsBtn);
      if (promotedInsRow) {
        promotedInsRow.useRowWrapper = true;
        return promotedInsRow;
      }
    }
    if (insightsBtn && insightsBtn.parentElement) {
      return promoteToVerticalParent(insightsBtn, false, 'after-insights-wrapped', 'after-insights-btn', insightsBtn);
    }

    const fallbackTarget = pluginsBtn || automationsBtn || newChatBtn || pluginItemBtn;
    if (!fallbackTarget || !fallbackTarget.parentElement) return null;
    const isBeforePluginItem = fallbackTarget === pluginItemBtn && !pluginsBtn && !automationsBtn && !newChatBtn;
    return promoteToVerticalParent(
      fallbackTarget,
      isBeforePluginItem,
      isBeforePluginItem ? 'before-plugin-item-row' : 'after-official-row',
      isBeforePluginItem ? 'before-plugin-item' : 'after-official-btn',
      fallbackTarget
    );
  }

  function computeFallbackMainRect(doc, win, sidebarContainer) {
    const safeRect = (el) => {
      if (!el || typeof el.getBoundingClientRect !== 'function') return null;
      try {
        const r = el.getBoundingClientRect();
        return r && Number.isFinite(r.left) && Number.isFinite(r.top) ? r : null;
      } catch {
        return null;
      }
    };
    const vw = Math.max(0, Math.round(Number(win?.innerWidth || doc?.documentElement?.clientWidth || 0) || 0));
    const vh = Math.max(0, Math.round(Number(win?.innerHeight || doc?.documentElement?.clientHeight || 0) || 0));

    let titleBottom = 0;
    const titleEl = doc?.querySelector?.('[data-testid="title-menu-bar"], .agy-shell > div.shrink-0');
    const trRect = safeRect(titleEl);
    if (trRect && trRect.top <= 4 && trRect.height >= 18 && trRect.height <= 72) {
      titleBottom = Math.round(trRect.bottom);
    }

    const sbNode = sidebarContainer || doc?.querySelector?.('aside, [data-testid="left-sidebar"], .bg-sidebar');
    const sbRect = safeRect(sbNode);
    const sbRight = (sbRect && sbRect.width > 20 && (vw === 0 || sbRect.right < vw - 120))
      ? Math.round(sbRect.right)
      : 0;

    const sheet = doc?.querySelector?.('.agy-sheet, [data-testid="aux-pane-split"], main');
    const sr = safeRect(sheet);
    if (sr && sr.width >= 160 && sr.height >= 120) {
      const left = Math.max(sbRight, Math.round(sr.left));
      const top = Math.max(titleBottom, Math.round(sr.top));
      const right = vw > 0 ? vw : Math.round(sr.right);
      const bottom = vh > 0 ? vh : Math.round(sr.bottom);
      return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
        titleBarBottom: titleBottom
      };
    }

    const left = sbRight;
    const top = titleBottom;
    const right = vw;
    const bottom = vh;
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      titleBarBottom: titleBottom
    };
  }

  function createSkillsManagerSurfaceEngine(config) {
    const {
      doc,
      getRootEl,
      getCustomT,
      getLang,
      getInvokeAction,
      getOnMutated,
      isModalMode,
      onCloseRequest
    } = config;

    const state = {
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

    let toastTimer = null;
    let refreshSeq = 0;
    let refreshStage = 'idle';
    let refreshSpinStartMs = 0;
    let refreshSpinLastClickMs = 0;
    let refreshStageTimer = null;
    let searchDebounceTimer = null;
    let tabGliderRafId = 0;
    let bodySwitchPhase = '';
    const rowCacheByKey = new Map();
    let rowCacheLangSig = '';
    let rowTemplateHost = null;
    let pendingVisible = null;
    let pendingCursor = 0;
    let pendingBodyEl = null;
    let pendingRenderLangSig = '';
    let progressiveRafId = 0;
    let progressiveFallbackTimer = null;
    let renderedRowCount = 0;
    let totalVisibleCount = 0;

    function tx(key, vars) {
      return tr(getCustomT(), key, vars, getLang());
    }

    function nowMs() {
      const w = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
      if (w && w.performance && typeof w.performance.now === 'function') {
        return w.performance.now();
      }
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
      }
      return Date.now();
    }

    function resolveRowLangSig() {
      const lang = String(getLang() || '');
      return `${lang}|${tx('skillsManager.statusActive')}|${tx('skillsManager.btnVault')}|${tx('skillsManager.btnRestore')}`;
    }

    function cancelProgressiveRender() {
      if (progressiveRafId) {
        const cancelRaf = doc?.defaultView?.cancelAnimationFrame;
        if (typeof cancelRaf === 'function') {
          try { cancelRaf.call(doc.defaultView, progressiveRafId); } catch { }
        }
        progressiveRafId = 0;
      }
      if (progressiveFallbackTimer) {
        clearTimeout(progressiveFallbackTimer);
        progressiveFallbackTimer = null;
      }
      pendingVisible = null;
      pendingCursor = 0;
      pendingBodyEl = null;
      pendingRenderLangSig = '';
    }

    function cancelSearchDebounce() {
      if (searchDebounceTimer) {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = null;
      }
    }

    function isInstantRefreshMotion() {
      try {
        if (doc?.documentElement?.getAttribute?.('data-ag-lite-mode') === 'true') return true;
        const mql = doc?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)');
        if (mql && mql.matches === true) return true;
      } catch { }
      return false;
    }

    function lockRefreshButtonStableWidth(btn, idleLabel, doneLabel, currentLabel) {
      if (!btn || !btn.style || btn.closest?.('.ag-sm-empty')) return;
      const sig = `${idleLabel}|${doneLabel}`;
      if (btn.getAttribute?.('data-ag-sm-width-sig') === sig && btn.style.minWidth) return;
      const span = typeof btn.querySelector === 'function' ? btn.querySelector('span') : null;
      const measure = () => {
        if (typeof btn.getBoundingClientRect === 'function') {
          const r = btn.getBoundingClientRect();
          if (r && Number.isFinite(r.width) && r.width > 0) return r.width;
        }
        return Number(btn.offsetWidth) || 0;
      };
      const curW = measure();
      if (!span || curW <= 0) return;
      btn.style.minWidth = '';
      span.textContent = idleLabel;
      const wIdle = measure();
      span.textContent = doneLabel;
      const wDone = measure();
      span.textContent = currentLabel;
      const stablePx = Math.ceil(Math.max(wIdle, wDone));
      if (stablePx > 0) {
        btn.style.minWidth = `${stablePx}px`;
        btn.setAttribute?.('data-ag-sm-width-sig', sig);
      }
    }

    function syncRefreshButtonsInPlace(rootEl) {
      if (!rootEl) return;
      let btns = [];
      if (typeof rootEl.querySelectorAll === 'function') {
        btns = rootEl.querySelectorAll('[data-ag-sm-refresh]');
      } else if (typeof rootEl.querySelector === 'function') {
        const single = rootEl.querySelector('[data-ag-sm-refresh]');
        if (single) btns = [single];
      }
      const idleLabel = tx('skillsManager.refreshBtn');
      const doneLabel = resolveRefreshDoneLabel(getCustomT(), getLang(), doc);
      const isSpinning = refreshStage === 'spinning';
      const isDone = refreshStage === 'done';
      const targetLabel = isDone ? doneLabel : idleLabel;

      for (let i = 0; i < btns.length; i += 1) {
        const btn = btns[i];
        if (!btn) continue;
        const isRetryBtn = Boolean(btn.closest?.('.ag-sm-empty'));
        if (!isRetryBtn) {
          lockRefreshButtonStableWidth(btn, idleLabel, doneLabel, targetLabel);
          const icoRefresh = typeof btn.querySelector === 'function' ? btn.querySelector('.ag-sm-ico-refresh') : null;
          const icoDone = typeof btn.querySelector === 'function' ? btn.querySelector('.ag-sm-ico-done') : null;
          if (icoRefresh) {
            icoRefresh.hidden = isDone;
            if (isDone) icoRefresh.setAttribute?.('hidden', '');
            else icoRefresh.removeAttribute?.('hidden');
          }
          if (icoDone) {
            icoDone.hidden = !isDone;
            if (!isDone) icoDone.setAttribute?.('hidden', '');
            else icoDone.removeAttribute?.('hidden');
          }
          const span = typeof btn.querySelector === 'function' ? btn.querySelector('span') : null;
          if (span && span.textContent !== targetLabel) {
            span.textContent = targetLabel;
          }
        }
        btn.setAttribute?.('data-refresh-state', refreshStage);
        if (isSpinning) {
          btn.disabled = true;
          btn.classList?.remove?.('is-refresh-done');
          btn.classList?.add?.('is-refreshing');
          btn.setAttribute?.('data-ag-sm-spinning', 'true');
          btn.setAttribute?.('aria-busy', 'true');
        } else if (isDone && !isRetryBtn) {
          btn.disabled = true;
          btn.classList?.remove?.('is-refreshing');
          btn.classList?.add?.('is-refresh-done');
          btn.removeAttribute?.('data-ag-sm-spinning');
          btn.removeAttribute?.('aria-busy');
        } else {
          btn.disabled = false;
          btn.classList?.remove?.('is-refreshing');
          btn.classList?.remove?.('is-refresh-done');
          btn.removeAttribute?.('data-ag-sm-spinning');
          btn.removeAttribute?.('aria-busy');
        }
      }
    }

    function startRefreshSpin() {
      if (refreshStageTimer) {
        clearTimeout(refreshStageTimer);
        refreshStageTimer = null;
      }
      const now = nowMs();
      if (refreshStage !== 'spinning') {
        refreshStage = 'spinning';
        refreshSpinStartMs = now;
      }
      refreshSpinLastClickMs = now;
      syncRefreshButtonsInPlace(getRootEl());
    }

    function transitionRefreshAfterSpin() {
      if (refreshStageTimer) {
        clearTimeout(refreshStageTimer);
        refreshStageTimer = null;
      }
      if (state.error || isInstantRefreshMotion()) {
        refreshStage = 'idle';
        syncRefreshButtonsInPlace(getRootEl());
        return;
      }
      refreshStage = 'done';
      syncRefreshButtonsInPlace(getRootEl());
      refreshStageTimer = setTimeout(() => {
        refreshStageTimer = null;
        refreshStage = 'idle';
        syncRefreshButtonsInPlace(getRootEl());
      }, REFRESH_DONE_HOLD_MS);
      refreshStageTimer.unref?.();
    }

    function finishRefreshSpinCycle() {
      if (refreshStage !== 'spinning') return;
      if (refreshStageTimer) {
        clearTimeout(refreshStageTimer);
        refreshStageTimer = null;
      }
      if (state.error || isInstantRefreshMotion()) {
        refreshStage = 'idle';
        syncRefreshButtonsInPlace(getRootEl());
        return;
      }
      const now = nowMs();
      const elapsed = Math.max(0, now - refreshSpinStartMs);
      const clickElapsed = Math.max(0, now - refreshSpinLastClickMs);
      let rem = elapsed < REFRESH_SPIN_CYCLE_MS
        ? (REFRESH_SPIN_CYCLE_MS - elapsed)
        : ((REFRESH_SPIN_CYCLE_MS - (elapsed % REFRESH_SPIN_CYCLE_MS)) % REFRESH_SPIN_CYCLE_MS);
      if (clickElapsed + rem < REFRESH_SPIN_CYCLE_MS) {
        rem += REFRESH_SPIN_CYCLE_MS;
      }
      if (rem <= 16) {
        transitionRefreshAfterSpin();
        return;
      }
      refreshStageTimer = setTimeout(() => {
        refreshStageTimer = null;
        transitionRefreshAfterSpin();
      }, Math.ceil(rem));
      refreshStageTimer.unref?.();
    }

    function cancelRefreshSpin() {
      if (refreshStageTimer) {
        clearTimeout(refreshStageTimer);
        refreshStageTimer = null;
      }
      if (refreshStage !== 'idle') {
        refreshStage = 'idle';
        syncRefreshButtonsInPlace(getRootEl());
      }
    }

    function cancelTabGliderSync() {
      if (tabGliderRafId) {
        const cancelRaf = doc?.defaultView?.cancelAnimationFrame;
        if (typeof cancelRaf === 'function') {
          try { cancelRaf.call(doc.defaultView, tabGliderRafId); } catch { }
        }
        tabGliderRafId = 0;
      }
    }

    function syncTabGliderGeometry(tabsEl, activeBtn, animate) {
      if (!tabsEl || !tabsEl.style || !activeBtn) return false;
      const w = Number(activeBtn.offsetWidth) || 0;
      if (w <= 0) return false;
      const x = Number(activeBtn.offsetLeft) || 0;
      tabsEl.style.setProperty?.('--sm-tab-x', `${x}px`);
      tabsEl.style.setProperty?.('--sm-tab-w', `${w}px`);
      if (animate) {
        tabsEl.setAttribute?.('data-ag-sm-glider-anim', 'true');
      } else {
        tabsEl.removeAttribute?.('data-ag-sm-glider-anim');
      }
      tabsEl.setAttribute?.('data-ag-sm-glider-ready', 'true');
      return true;
    }

    function scheduleTabGliderSync(rootEl, animate) {
      cancelTabGliderSync();
      const raf = doc?.defaultView?.requestAnimationFrame;
      if (typeof raf !== 'function') return;
      const shouldAnimate = Boolean(animate);
      tabGliderRafId = raf.call(doc.defaultView, () => {
        tabGliderRafId = 0;
        const host = rootEl || getRootEl();
        if (!host || host.hidden) return;
        const tabsEl = host.querySelector?.('[data-ag-sm-tabs]');
        if (!tabsEl || typeof tabsEl.querySelector !== 'function') return;
        const activeBtn = tabsEl.querySelector('[data-ag-sm-filter][aria-selected="true"]')
          || tabsEl.querySelector(`[data-ag-sm-filter="${state.filter}"]`);
        syncTabGliderGeometry(tabsEl, activeBtn, shouldAnimate);
      });
    }

    function advanceBodySwitchPhase(bodyEl) {
      if (!bodyEl || typeof bodyEl.setAttribute !== 'function') return;
      bodySwitchPhase = bodySwitchPhase === 'a' ? 'b' : 'a';
      bodyEl.setAttribute('data-ag-sm-switch-phase', bodySwitchPhase);
    }

    function resetSurfaceMotionOnOpen() {
      const rootEl = getRootEl();
      if (!rootEl) return;
      const tabsEl = rootEl.querySelector?.('[data-ag-sm-tabs]');
      if (tabsEl) {
        tabsEl.removeAttribute?.('data-ag-sm-glider-anim');
      }
      const bodyEl = rootEl.querySelector?.('[data-ag-sm-body]');
      if (bodyEl) {
        bodyEl.removeAttribute?.('data-ag-sm-switch-phase');
      }
      bodySwitchPhase = '';
    }

    function cancelPendingWork() {
      cancelProgressiveRender();
      cancelSearchDebounce();
      cancelTabGliderSync();
      cancelRefreshSpin();
    }

    function hydrateFromCacheIfEmpty() {
      return state.items.length > 0;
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
        } else if (it.status === 'vaulted') {
          vaulted += 1;
        } else {
          active += 1;
          if (it.isDormant || Number(it.dormantDays) >= DORMANT_DAYS_THRESHOLD) dormant += 1;
        }
      }
      return { all, active, vaulted, dormant, plugins };
    }

    function renderFooterOnly() {
      const rootEl = getRootEl();
      if (!rootEl) return;
      const toastNode = rootEl.querySelector('[data-ag-sm-toast]');
      if (!toastNode) return;
      if (state.toastText) {
        toastNode.textContent = state.toastText;
        toastNode.setAttribute('data-tone', state.toastTone);
      } else {
        toastNode.textContent = tx('skillsManager.reloadHint');
        toastNode.setAttribute('data-tone', 'hint');
      }
    }

    function syncTabSelectionInPlace(rootEl) {
      if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
      const btns = rootEl.querySelectorAll('[data-ag-sm-filter]');
      for (let i = 0; i < btns.length; i += 1) {
        const btn = btns[i];
        btn.setAttribute('aria-selected', btn.getAttribute('data-ag-sm-filter') === state.filter ? 'true' : 'false');
      }
    }

    function syncSortMenuVisibilityInPlace(rootEl) {
      if (!rootEl) return;
      const sortBtn = rootEl.querySelector('[data-ag-sm-sort-trigger]');
      if (sortBtn) {
        sortBtn.setAttribute('aria-expanded', state.sortMenuOpen ? 'true' : 'false');
      }
      const sortMenu = rootEl.querySelector('[data-ag-sm-sort-menu]');
      if (sortMenu) {
        sortMenu.hidden = !state.sortMenuOpen;
      }
    }

    function closeSortMenuInPlace() {
      if (!state.sortMenuOpen) return;
      state.sortMenuOpen = false;
      syncSortMenuVisibilityInPlace(getRootEl());
    }

    function renderSortControlsOnly(rootEl) {
      if (!rootEl) return;
      const sortLabels = {
        dormant: tx('skillsManager.sortDormant'),
        tokens: tx('skillsManager.sortTokens'),
        usage: tx('skillsManager.sortUsage'),
        name: tx('skillsManager.sortName')
      };
      const sortBtn = rootEl.querySelector('[data-ag-sm-sort-trigger]');
      if (sortBtn) {
        sortBtn.setAttribute('aria-expanded', state.sortMenuOpen ? 'true' : 'false');
        sortBtn.innerHTML = `<span>${escapeHtml(tx('skillsManager.sortLabel'))}: ${escapeHtml(sortLabels[state.sortBy] || sortLabels.dormant)}</span>${SVG_ICONS.chevronDown}`;
      }
      const sortMenu = rootEl.querySelector('[data-ag-sm-sort-menu]');
      if (sortMenu) {
        sortMenu.hidden = !state.sortMenuOpen;
        sortMenu.innerHTML = ['dormant', 'tokens', 'usage', 'name'].map((sk) => {
          const sel = state.sortBy === sk ? 'true' : 'false';
          return `<button type="button" class="ag-sm-sort-option" role="option" aria-selected="${sel}" data-ag-sm-sort="${sk}">${escapeHtml(sortLabels[sk])}</button>`;
        }).join('');
      }
    }

    function renderStatsAndToolbar() {
      const rootEl = getRootEl();
      if (!rootEl) return;
      const s = state.summary || {};
      const statsEl = rootEl.querySelector('[data-ag-sm-stats]');
      if (statsEl) {
        statsEl.innerHTML =
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tx('skillsManager.statActiveSkills'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.activeSkillsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tx('skillsManager.statActiveTokens', { catalog: formatCompactInt(s.activeCatalogTokens), full: formatCompactInt(s.activeFullTokens) }))}</div>` +
          `</div>` +
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tx('skillsManager.statVaultedSkills'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.vaultedSkillsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tx('skillsManager.statSavedTokens', { catalog: formatCompactInt(s.savedCatalogTokens) }))}</div>` +
          `</div>` +
          `<div class="ag-sm-stat">` +
            `<div class="ag-sm-stat-label">${escapeHtml(tx('skillsManager.statPlugins'))}</div>` +
            `<div class="ag-sm-stat-val">${formatCompactInt(s.pluginsCount)}</div>` +
            `<div class="ag-sm-stat-sub">${escapeHtml(tx('skillsManager.statPluginsDetail', { enabled: formatCompactInt(s.enabledPluginsCount), disabled: formatCompactInt(s.disabledPluginsCount) }))}</div>` +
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
      const tabsEl = rootEl.querySelector('[data-ag-sm-tabs]');
      if (tabsEl) {
        const langKey = resolveRowLangSig();
        const existingTabs = typeof tabsEl.querySelectorAll === 'function'
          ? tabsEl.querySelectorAll('[data-ag-sm-filter]')
          : [];
        let updatedInPlace = false;
        if (
          existingTabs.length === tabDefs.length
          && tabsEl.getAttribute?.('data-ag-sm-tabs-lang') === langKey
        ) {
          let allMatch = true;
          for (let i = 0; i < tabDefs.length; i += 1) {
            const btn = existingTabs[i];
            if (!btn || btn.getAttribute?.('data-ag-sm-filter') !== tabDefs[i][0]) {
              allMatch = false;
              break;
            }
          }
          if (allMatch) {
            for (let i = 0; i < tabDefs.length; i += 1) {
              const [key, , cnt] = tabDefs[i];
              const btn = existingTabs[i];
              btn.setAttribute('aria-selected', state.filter === key ? 'true' : 'false');
              const cntEl = btn.querySelector?.('.ag-sm-tab-cnt');
              const cntStr = String(cnt);
              if (cntEl && cntEl.textContent !== cntStr) {
                cntEl.textContent = cntStr;
              }
            }
            updatedInPlace = true;
          }
        }
        if (!updatedInPlace) {
          tabsEl.innerHTML =
            `<span class="ag-sm-tab-indicator" data-ag-sm-tab-indicator="true" aria-hidden="true"></span>` +
            tabDefs.map(([key, i18nKey, cnt]) => {
              const sel = state.filter === key ? 'true' : 'false';
              return `<button type="button" class="ag-sm-tab" role="tab" aria-selected="${sel}" data-ag-sm-filter="${key}">` +
                `<span>${escapeHtml(tx(i18nKey))}</span>` +
                `<span class="ag-sm-tab-cnt">${cnt}</span>` +
                `</button>`;
            }).join('');
          tabsEl.setAttribute?.('data-ag-sm-tabs-lang', langKey);
        }
        const gliderReady = tabsEl.getAttribute?.('data-ag-sm-glider-ready') === 'true';
        scheduleTabGliderSync(rootEl, gliderReady);
      }

      renderSortControlsOnly(rootEl);
    }

    function computeRowSig(item, busy, langSig) {
      return `${item.kind}|${item.scope}|${item.id}|${item.name}|${item.status}|${item.enabled}|${item.isSelf}|${item.canVault}|${item.canToggle}|${item.catalogTokens}|${item.estimatedTokens}|${item.usageCount}|${item.dormantDays}|${item.isDormant}|${Number(item.lastUsedAtMs) > 0 ? 1 : 0}|${item.version}|${item.ruleFilesCount}|${item.description}|${busy ? 1 : 0}|${langSig}`;
    }

    function buildRowHtml(item, key, busy, customT, lang) {
      const scopeLabel = tx(getScopeLabelKey(item.scope));
      let statusLabel = tx('skillsManager.statusActive');
      let statusClass = 'is-active';
      if (item.kind === 'plugin' && item.isSelf) {
        statusLabel = tx('skillsManager.statusSelf');
        statusClass = 'is-active';
      } else if (item.kind === 'plugin' && !item.enabled) {
        statusLabel = tx('skillsManager.statusDisabled');
        statusClass = 'is-vaulted';
      } else if (item.kind === 'skill' && item.status === 'vaulted') {
        statusLabel = tx('skillsManager.statusVaulted');
        statusClass = 'is-vaulted';
      }

      const desc = item.description ? item.description : tx('skillsManager.noDescription');
      const tokCount = Number(item.catalogTokens ?? item.estimatedTokens ?? 0);
      const tokPill = tx('skillsManager.metaTokens', { tokens: formatCompactInt(tokCount) });
      const tokTip = item.kind === 'skill'
        ? tx('skillsManager.metaTokensTip', { catalog: formatCompactInt(item.catalogTokens), full: formatCompactInt(item.estimatedTokens) })
        : tokPill;

      const metaPills = [`<span class="ag-sm-pill" title="${escapeHtml(tokTip)}">${escapeHtml(tokPill)}</span>`];
      if (item.kind === 'plugin') {
        if (item.version) {
          metaPills.push(`<span class="ag-sm-pill">v${escapeHtml(item.version)}</span>`);
        }
        if (Number(item.ruleFilesCount) > 0) {
          metaPills.push(`<span class="ag-sm-pill">${escapeHtml(tx('skillsManager.metaRulesCount', { count: item.ruleFilesCount }))}</span>`);
        }
      } else {
        const usageTxt = Number(item.usageCount) > 0
          ? tx('skillsManager.metaUsageCount', { count: item.usageCount })
          : tx('skillsManager.metaUsageNone');
        metaPills.push(`<span class="ag-sm-pill">${escapeHtml(usageTxt)}</span>`);
        metaPills.push(`<span class="ag-sm-pill">${escapeHtml(formatDormantLabel(item, customT, lang))}</span>`);
      }

      let actionHtml = '';
      if (item.kind === 'skill' && item.canVault) {
        const isVaulted = item.status === 'vaulted';
        const btnLabel = busy
          ? tx('skillsManager.btnWorking')
          : tx(isVaulted ? 'skillsManager.btnRestore' : 'skillsManager.btnVault');
        const icon = isVaulted ? SVG_ICONS.restore : SVG_ICONS.vault;
        const accentCls = isVaulted ? ' is-accent' : '';
        actionHtml = `<button type="button" class="ag-sm-btn${accentCls}" ${busy ? 'disabled aria-busy="true"' : ''} data-ag-sm-action="${isVaulted ? 'restore' : 'vault'}" data-ag-sm-scope="${escapeHtml(item.scope)}" data-ag-sm-id="${escapeHtml(item.id)}" data-ag-sm-name="${escapeHtml(item.name || item.id)}">${icon}<span>${escapeHtml(btnLabel)}</span></button>`;
      } else if (item.kind === 'plugin' && item.canToggle) {
        const isEnabled = item.enabled === true;
        const btnLabel = busy
          ? tx('skillsManager.btnWorking')
          : tx(isEnabled ? 'skillsManager.btnDisable' : 'skillsManager.btnEnable');
        const accentCls = isEnabled ? '' : ' is-accent';
        actionHtml = `<button type="button" class="ag-sm-btn${accentCls}" ${busy ? 'disabled aria-busy="true"' : ''} data-ag-sm-action="${isEnabled ? 'disable-plugin' : 'enable-plugin'}" data-ag-sm-scope="plugin" data-ag-sm-id="${escapeHtml(item.id)}" data-ag-sm-name="${escapeHtml(item.name || item.id)}">${SVG_ICONS.power}<span>${escapeHtml(btnLabel)}</span></button>`;
      } else {
        const roText = item.isSelf
          ? tx('skillsManager.statusSelf')
          : tx('skillsManager.badgeReadOnly');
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
    }

    function parseSingleRowElement(html) {
      if (!doc || typeof doc.createElement !== 'function') return null;
      if (!rowTemplateHost) {
        const tmpl = doc.createElement('template');
        if (tmpl && tmpl.content && typeof tmpl.content === 'object') {
          rowTemplateHost = tmpl;
        } else {
          rowTemplateHost = doc.createElement('div');
        }
      }
      rowTemplateHost.innerHTML = html;
      const container = rowTemplateHost.content || rowTemplateHost;
      const el = container.firstElementChild
        || (container.children && container.children[0])
        || (container.childNodes && container.childNodes[0])
        || null;
      if (el && el.parentNode && typeof el.parentNode.removeChild === 'function') {
        try { el.parentNode.removeChild(el); } catch { }
      }
      return el;
    }

    function getOrCreateRowElement(item, langSig, customT, lang) {
      const key = getItemKey(item);
      const busy = state.busyKeys.has(key);
      const sig = computeRowSig(item, busy, langSig);
      const cached = rowCacheByKey.get(key);
      if (cached && cached.sig === sig && cached.el) {
        return cached.el;
      }
      const html = buildRowHtml(item, key, busy, customT, lang);
      const el = parseSingleRowElement(html);
      if (!el) return null;
      if (!rowCacheByKey.has(key) && rowCacheByKey.size >= MAX_ROW_CACHE_SIZE) {
        const oldestKey = rowCacheByKey.keys().next().value;
        if (oldestKey !== undefined) rowCacheByKey.delete(oldestKey);
      }
      rowCacheByKey.set(key, { sig, el });
      return el;
    }

    function replaceBodyWithFragment(bodyEl, frag) {
      if (typeof bodyEl.replaceChildren === 'function') {
        bodyEl.replaceChildren(frag);
        return;
      }
      bodyEl.textContent = '';
      bodyEl.appendChild(frag);
    }

    function appendPendingBatch(maxItems, budgetMs) {
      if (!pendingVisible || !pendingBodyEl || pendingCursor >= pendingVisible.length) {
        cancelProgressiveRender();
        return false;
      }
      if (pendingBodyEl.isConnected === false) {
        cancelProgressiveRender();
        return false;
      }
      const customT = getCustomT();
      const lang = getLang();
      const startMs = budgetMs > 0 ? nowMs() : 0;
      const chunkSize = maxItems > 0 ? maxItems : (pendingVisible.length - pendingCursor);
      const limitEnd = budgetMs > 0
        ? pendingVisible.length
        : Math.min(pendingVisible.length, pendingCursor + chunkSize);

      while (pendingCursor < limitEnd) {
        const frag = doc.createDocumentFragment();
        const stepEnd = Math.min(limitEnd, pendingCursor + chunkSize);
        let added = 0;
        while (pendingCursor < stepEnd) {
          const rowEl = getOrCreateRowElement(pendingVisible[pendingCursor], pendingRenderLangSig, customT, lang);
          if (rowEl) {
            frag.appendChild(rowEl);
            added += 1;
          }
          pendingCursor += 1;
        }
        if (added > 0) {
          pendingBodyEl.appendChild(frag);
          renderedRowCount = pendingCursor;
        }
        if (budgetMs <= 0) break;
        if ((nowMs() - startMs) >= budgetMs) break;
      }

      if (pendingCursor >= pendingVisible.length) {
        renderedRowCount = pendingVisible.length;
        pendingVisible = null;
        pendingBodyEl = null;
        pendingRenderLangSig = '';
        return false;
      }
      return true;
    }

    function reconcileBodyRowsInPlace(bodyEl, desiredRows) {
      if (
        !bodyEl
        || !bodyEl.children
        || typeof bodyEl.insertBefore !== 'function'
        || typeof bodyEl.removeChild !== 'function'
      ) {
        const frag = doc.createDocumentFragment();
        for (let i = 0; i < desiredRows.length; i += 1) {
          frag.appendChild(desiredRows[i]);
        }
        replaceBodyWithFragment(bodyEl, frag);
        return { topVisualChanged: true };
      }

      const initialChildren = bodyEl.children;
      if (initialChildren.length > 0 && !initialChildren[0]?.hasAttribute?.('data-ag-sm-row')) {
        const frag = doc.createDocumentFragment();
        for (let i = 0; i < desiredRows.length; i += 1) {
          frag.appendChild(desiredRows[i]);
        }
        replaceBodyWithFragment(bodyEl, frag);
        return { topVisualChanged: true };
      }

      if (initialChildren.length === 0) {
        const frag = doc.createDocumentFragment();
        for (let i = 0; i < desiredRows.length; i += 1) {
          frag.appendChild(desiredRows[i]);
        }
        bodyEl.appendChild(frag);
        return { topVisualChanged: true };
      }

      let topVisualChanged = initialChildren.length !== desiredRows.length;
      for (let i = 0; i < desiredRows.length; i += 1) {
        const want = desiredRows[i];
        const cur = bodyEl.children[i] || null;
        if (cur === want) continue;
        topVisualChanged = true;
        if (cur && cur.nextElementSibling === want) {
          bodyEl.removeChild(cur);
          continue;
        }
        if (cur) {
          bodyEl.insertBefore(want, cur);
        } else {
          bodyEl.appendChild(want);
        }
      }
      while (bodyEl.children.length > desiredRows.length) {
        const tail = bodyEl.lastElementChild || bodyEl.children[bodyEl.children.length - 1];
        if (!tail) break;
        bodyEl.removeChild(tail);
      }
      return { topVisualChanged };
    }

    function scheduleNextProgressiveChunk() {
      if (!pendingVisible || !pendingBodyEl || pendingCursor >= pendingVisible.length) {
        cancelProgressiveRender();
        return;
      }
      const raf = doc?.defaultView?.requestAnimationFrame;
      if (typeof raf !== 'function') {
        appendPendingBatch(0, 0);
        return;
      }
      const runStep = () => {
        progressiveRafId = 0;
        if (progressiveFallbackTimer) {
          clearTimeout(progressiveFallbackTimer);
          progressiveFallbackTimer = null;
        }
        const hasMore = appendPendingBatch(RAF_CHUNK_SIZE, RAF_BUDGET_MS);
        if (hasMore) {
          scheduleNextProgressiveChunk();
        }
      };
      progressiveRafId = raf.call(doc.defaultView, runStep);
      progressiveFallbackTimer = setTimeout(() => {
        progressiveFallbackTimer = null;
        if (progressiveRafId) {
          const cancelRaf = doc?.defaultView?.cancelAnimationFrame;
          if (typeof cancelRaf === 'function') {
            try { cancelRaf.call(doc.defaultView, progressiveRafId); } catch { }
          }
          progressiveRafId = 0;
        }
        runStep();
      }, 48);
    }

    function updateSingleRowInPlace(key) {
      const rootEl = getRootEl();
      if (!rootEl) return false;
      const bodyEl = rootEl.querySelector('[data-ag-sm-body]');
      if (!bodyEl) return false;
      const item = state.items.find((it) => it && getItemKey(it) === key);
      if (!item) return false;
      const cached = rowCacheByKey.get(key);
      const oldEl = cached && cached.el && cached.el.parentNode === bodyEl ? cached.el : null;
      if (!oldEl || typeof bodyEl.replaceChild !== 'function') return false;
      const langSig = resolveRowLangSig();
      if (langSig !== rowCacheLangSig) return false;
      const newEl = getOrCreateRowElement(item, langSig, getCustomT(), getLang());
      if (!newEl || newEl === oldEl) return false;
      bodyEl.replaceChild(newEl, oldEl);
      return true;
    }

    function renderRows(opts = {}) {
      cancelProgressiveRender();
      const rootEl = getRootEl();
      if (!rootEl) return;
      const bodyEl = rootEl.querySelector('[data-ag-sm-body]');
      if (!bodyEl) return;

      try {
        if (state.loading && state.items.length === 0) {
          renderedRowCount = 0;
          totalVisibleCount = 0;
          bodyEl.innerHTML = `<div class="ag-sm-empty" role="status">${escapeHtml(tx('skillsManager.loading'))}</div>`;
          return;
        }
        if (state.error && state.items.length === 0) {
          renderedRowCount = 0;
          totalVisibleCount = 0;
          bodyEl.innerHTML =
            `<div class="ag-sm-empty" role="alert">` +
              `<div>${escapeHtml(tx('skillsManager.errLoadFailed', { reason: state.error }))}</div>` +
              `<button type="button" class="ag-sm-btn is-accent" data-ag-sm-refresh="true">${SVG_ICONS.refresh}<span>${escapeHtml(tx('quota.retry'))}</span></button>` +
            `</div>`;
          return;
        }
        const visible = filterAndSortSkillsManagerItems(state.items, {
          filter: state.filter,
          sortBy: state.sortBy,
          query: state.query
        });
        totalVisibleCount = visible.length;
        if (visible.length === 0) {
          renderedRowCount = 0;
          const emptyKey = state.items.length === 0 ? 'skillsManager.emptyAll' : 'skillsManager.emptyFiltered';
          bodyEl.innerHTML = `<div class="ag-sm-empty">${escapeHtml(tx(emptyKey))}</div>`;
          return { topVisualChanged: true };
        }

        const langSig = resolveRowLangSig();
        if (langSig !== rowCacheLangSig) {
          rowCacheByKey.clear();
          rowCacheLangSig = langSig;
        }

        const customT = getCustomT();
        const lang = getLang();
        const canUseDomPool = typeof doc?.createDocumentFragment === 'function';
        const firstRowEl = canUseDomPool ? getOrCreateRowElement(visible[0], langSig, customT, lang) : null;
        if (!firstRowEl) {
          bodyEl.innerHTML = visible.map((item) => {
            const key = getItemKey(item);
            return buildRowHtml(item, key, state.busyKeys.has(key), customT, lang);
          }).join('');
          renderedRowCount = visible.length;
          return { topVisualChanged: true };
        }

        let allCached = visible.length <= MAX_ROW_CACHE_SIZE;
        for (let i = 0; allCached && i < visible.length; i += 1) {
          if (!rowCacheByKey.has(getItemKey(visible[i]))) {
            allCached = false;
          }
        }
        const hasRaf = typeof doc?.defaultView?.requestAnimationFrame === 'function';
        const useProgressive = !allCached && visible.length > PROGRESSIVE_THRESHOLD && opts?.progressive !== false && hasRaf;
        const syncCount = useProgressive ? Math.min(INITIAL_SYNC_BATCH, visible.length) : visible.length;

        const desiredRows = [firstRowEl];
        for (let i = 1; i < syncCount; i += 1) {
          const rowEl = getOrCreateRowElement(visible[i], langSig, customT, lang);
          if (rowEl) desiredRows.push(rowEl);
        }
        const rec = reconcileBodyRowsInPlace(bodyEl, desiredRows);
        renderedRowCount = desiredRows.length;

        if (useProgressive && syncCount < visible.length) {
          pendingVisible = visible;
          pendingCursor = syncCount;
          pendingBodyEl = bodyEl;
          pendingRenderLangSig = langSig;
          scheduleNextProgressiveChunk();
        }
        return rec;
      } finally {
        syncRefreshButtonsInPlace(rootEl);
      }
    }

    function flushPendingRows() {
      if (searchDebounceTimer) {
        cancelSearchDebounce();
        const rootEl = getRootEl();
        const searchInput = rootEl?.querySelector?.('[data-ag-sm-search]');
        if (searchInput) state.query = String(searchInput.value || '');
        renderRows({ progressive: false });
        return renderedRowCount;
      }
      if (pendingVisible && pendingBodyEl && pendingCursor < pendingVisible.length) {
        const savedVisible = pendingVisible;
        const savedBodyEl = pendingBodyEl;
        const savedCursor = pendingCursor;
        const savedLangSig = pendingRenderLangSig;
        cancelProgressiveRender();
        pendingVisible = savedVisible;
        pendingBodyEl = savedBodyEl;
        pendingCursor = savedCursor;
        pendingRenderLangSig = savedLangSig;
        appendPendingBatch(0, 0);
        cancelProgressiveRender();
      }
      return renderedRowCount;
    }

    function renderStaticChrome() {
      const rootEl = getRootEl();
      if (!rootEl) return;
      const titleEl = rootEl.querySelector('#ag-sm-dialog-title, #ag-sm-page-title');
      if (titleEl) titleEl.textContent = tx('skillsManager.title');
      const subEl = rootEl.querySelector('.ag-sm-subtitle');
      if (subEl) subEl.textContent = tx('skillsManager.subtitle');
      const refreshSpan = rootEl.querySelector('[data-ag-sm-refresh] span');
      if (refreshSpan) refreshSpan.textContent = tx('skillsManager.refreshBtn');
      const backSpan = rootEl.querySelector('[data-ag-sm-back] span');
      if (backSpan) backSpan.textContent = tx('profileHome.backToChat');
      const closeBtn = rootEl.querySelector('[data-ag-sm-close]');
      if (closeBtn) {
        const lbl = tx('skillsManager.closeAria');
        closeBtn.setAttribute('aria-label', lbl);
        closeBtn.setAttribute('title', lbl);
      }
      const searchEl = rootEl.querySelector('[data-ag-sm-search]');
      if (searchEl) {
        const ph = tx('skillsManager.searchPlaceholder');
        searchEl.setAttribute('placeholder', ph);
        searchEl.setAttribute('aria-label', ph);
      }
      syncRefreshButtonsInPlace(rootEl);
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

    async function refresh(opts = {}) {
      const seq = ++refreshSeq;
      if (opts?.animate) {
        startRefreshSpin();
      }
      const silent = Boolean(opts?.silent && state.items.length > 0);
      if (!silent) {
        state.loading = true;
        renderAll();
      }
      try {
        const invokeFn = getInvokeAction();
        const res = await invokeWithTimeout(invokeFn, { action: 'list' }, opts?.timeoutMs || LIST_TIMEOUT_MS);
        if (seq !== refreshSeq) return;
        applyListPayload(res);
      } catch (err) {
        if (seq !== refreshSeq) return;
        state.error = err?.message || 'request_failed';
        if (state.items.length > 0) {
          setToast(tx('skillsManager.errLoadFailed', { reason: state.error }), 'error');
        }
      } finally {
        if (seq === refreshSeq) {
          state.loading = false;
          finishRefreshSpinCycle();
          renderAll();
        }
      }
    }

    async function handleItemAction(act, scope, id, name) {
      const kind = act === 'disable-plugin' || act === 'enable-plugin' ? 'plugin' : 'skill';
      const key = `${kind}:${scope}:${id}`;
      if (state.busyKeys.has(key)) return;
      state.busyKeys.add(key);
      if (!updateSingleRowInPlace(key)) {
        renderRows();
      }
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
        const res = await getInvokeAction()(payload);
        if (!res || res.ok === false) {
          setToast(tx('skillsManager.errActionFailed', { reason: String(res?.error || res?.code || 'failed') }), 'error');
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
          setToast(tx(toastKey, { name: name || id }), 'info');
          const mutatedCb = getOnMutated();
          if (typeof mutatedCb === 'function') {
            try { mutatedCb(res); } catch { }
          }
        }
      } catch (err) {
        setToast(tx('skillsManager.errActionFailed', { reason: err?.message || 'failed' }), 'error');
      } finally {
        state.busyKeys.delete(key);
        renderAll();
      }
    }

    function buildInnerHtml() {
      const titleId = isModalMode ? 'ag-sm-dialog-title' : 'ag-sm-page-title';
      const doneSvgHidden = SVG_ICONS.done.replace('<svg ', '<svg hidden ');
      const refreshBtnHtml = `<button type="button" class="ag-sm-btn" data-ag-sm-refresh="true" data-refresh-state="idle">${SVG_ICONS.refresh}${doneSvgHidden}<span>${escapeHtml(tx('skillsManager.refreshBtn'))}</span></button>`;
      const rightActions = isModalMode
        ? refreshBtnHtml +
          `<button type="button" class="ag-sm-icon-btn" data-ag-sm-close="true" aria-label="${escapeHtml(tx('skillsManager.closeAria'))}" title="${escapeHtml(tx('skillsManager.closeAria'))}">${SVG_ICONS.close}</button>`
        : `<button type="button" class="ag-sm-btn is-ghost" data-ag-sm-back="true">${SVG_ICONS.back}<span>${escapeHtml(tx('profileHome.backToChat'))}</span></button>` +
          refreshBtnHtml;

      return `<header class="ag-sm-header">` +
        `<div class="ag-sm-title-block">` +
          `<div class="ag-sm-title-row"><span class="ag-sm-title-icon">${SVG_ICONS.layers}</span><h2 id="${titleId}" class="ag-sm-title">${escapeHtml(tx('skillsManager.title'))}</h2></div>` +
          `<p class="ag-sm-subtitle">${escapeHtml(tx('skillsManager.subtitle'))}</p>` +
        `</div>` +
        `<div class="ag-sm-header-actions">${rightActions}</div>` +
      `</header>` +
      `<section class="ag-sm-stats" data-ag-sm-stats="true"></section>` +
      `<div class="ag-sm-toolbar">` +
        `<div class="ag-sm-search-wrap">` +
          `<span class="ag-sm-search-ico">${SVG_ICONS.search}</span>` +
          `<input type="search" class="ag-sm-search" data-ag-sm-search="true" placeholder="${escapeHtml(tx('skillsManager.searchPlaceholder'))}" aria-label="${escapeHtml(tx('skillsManager.searchPlaceholder'))}" autocomplete="off" spellcheck="false" />` +
        `</div>` +
        `<div class="ag-sm-tabs" role="tablist" data-ag-sm-tabs="true"><span class="ag-sm-tab-indicator" data-ag-sm-tab-indicator="true" aria-hidden="true"></span></div>` +
        `<div class="ag-sm-sort-wrap">` +
          `<button type="button" class="ag-sm-sort-trigger" aria-haspopup="listbox" aria-expanded="false" data-ag-sm-sort-trigger="true"></button>` +
          `<div class="ag-sm-sort-menu" role="listbox" data-ag-sm-sort-menu="true" hidden></div>` +
        `</div>` +
      `</div>` +
      `<div class="ag-sm-body" data-ag-sm-body="true"></div>` +
      `<footer class="ag-sm-footer">` +
        `<div class="ag-sm-toast" role="status" aria-live="polite" data-ag-sm-toast="true"></div>` +
      `</footer>`;
    }

    function bindSurfaceInteractions(rootEl) {
      rootEl.addEventListener('click', (ev) => {
        if (isModalMode && ev.target === rootEl) {
          onCloseRequest();
          return;
        }
        const closeBtn = ev.target?.closest?.('[data-ag-sm-close], [data-ag-sm-back]');
        if (closeBtn) {
          onCloseRequest();
          return;
        }
        const refreshBtn = ev.target?.closest?.('[data-ag-sm-refresh]');
        if (refreshBtn) {
          if (refreshBtn.disabled) return;
          void refresh({ silent: false, animate: true });
          return;
        }
        const filterBtn = ev.target?.closest?.('[data-ag-sm-filter]');
        if (filterBtn) {
          const next = filterBtn.getAttribute('data-ag-sm-filter');
          if (VALID_FILTERS.has(next)) {
            if (next === state.filter && !state.sortMenuOpen) return;
            const filterChanged = next !== state.filter;
            state.filter = next;
            if (state.sortMenuOpen) {
              state.sortMenuOpen = false;
              syncSortMenuVisibilityInPlace(rootEl);
            }
            if (filterChanged) {
              syncTabSelectionInPlace(rootEl);
              const tabsEl = filterBtn.parentElement?.getAttribute?.('data-ag-sm-tabs') === 'true'
                ? filterBtn.parentElement
                : rootEl.querySelector?.('[data-ag-sm-tabs]');
              cancelTabGliderSync();
              const wasReady = tabsEl?.getAttribute?.('data-ag-sm-glider-ready') === 'true';
              syncTabGliderGeometry(tabsEl, filterBtn, wasReady);
              const bodyEl = rootEl.querySelector('[data-ag-sm-body]');
              if (bodyEl) {
                bodyEl.scrollTop = 0;
              }
              const rec = renderRows({ progressive: true });
              if (bodyEl) {
                if (rec && rec.topVisualChanged) {
                  advanceBodySwitchPhase(bodyEl);
                } else {
                  bodyEl.removeAttribute?.('data-ag-sm-switch-phase');
                }
              }
            }
          }
          return;
        }
        const sortTrigger = ev.target?.closest?.('[data-ag-sm-sort-trigger]');
        if (sortTrigger) {
          ev.stopPropagation?.();
          state.sortMenuOpen = !state.sortMenuOpen;
          const sortMenu = rootEl.querySelector('[data-ag-sm-sort-menu]');
          if (sortMenu && sortMenu.children && sortMenu.children.length > 0) {
            syncSortMenuVisibilityInPlace(rootEl);
          } else {
            renderSortControlsOnly(rootEl);
          }
          return;
        }
        const sortOpt = ev.target?.closest?.('[data-ag-sm-sort]');
        if (sortOpt) {
          const nextSort = sortOpt.getAttribute('data-ag-sm-sort');
          if (VALID_SORTS.has(nextSort)) {
            const sortChanged = nextSort !== state.sortBy;
            state.sortBy = nextSort;
            state.sortMenuOpen = false;
            renderSortControlsOnly(rootEl);
            if (sortChanged) {
              const bodyEl = rootEl.querySelector('[data-ag-sm-body]');
              if (bodyEl) {
                bodyEl.scrollTop = 0;
                advanceBodySwitchPhase(bodyEl);
              }
              renderRows({ progressive: true });
            }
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

      const bodyEl = rootEl.querySelector('[data-ag-sm-body]');
      if (bodyEl && typeof bodyEl.addEventListener === 'function') {
        bodyEl.addEventListener('scroll', () => {
          if (!pendingVisible || pendingBodyEl !== bodyEl || pendingCursor >= pendingVisible.length) return;
          const remainingPx = (bodyEl.scrollHeight || 0) - (bodyEl.scrollTop || 0) - (bodyEl.clientHeight || 0);
          if (remainingPx <= SCROLL_PREFETCH_PX) {
            appendPendingBatch(SCROLL_PREFETCH_BATCH, 0);
            if (!pendingVisible || pendingCursor >= pendingVisible.length) {
              cancelProgressiveRender();
            }
          }
        }, { passive: true });
      }

      const searchInput = rootEl.querySelector('[data-ag-sm-search]');
      if (searchInput) {
        searchInput.addEventListener('input', () => {
          state.query = String(searchInput.value || '');
          cancelSearchDebounce();
          if (state.items.length <= PROGRESSIVE_THRESHOLD) {
            if (bodyEl) bodyEl.scrollTop = 0;
            renderRows({ progressive: false });
            return;
          }
          searchDebounceTimer = setTimeout(() => {
            searchDebounceTimer = null;
            if (bodyEl) bodyEl.scrollTop = 0;
            renderRows({ progressive: true });
          }, SEARCH_DEBOUNCE_MS);
        });
      }
    }

    function disposeTimer() {
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      cancelPendingWork();
      rowCacheByKey.clear();
      rowCacheLangSig = '';
      rowTemplateHost = null;
      renderedRowCount = 0;
      totalVisibleCount = 0;
    }

    return {
      state,
      tx,
      hydrateFromCacheIfEmpty,
      renderAll,
      renderStatsAndToolbar,
      renderRows,
      flushPendingRows,
      cancelPendingWork,
      closeSortMenuInPlace,
      scheduleTabGliderSync: (animate) => scheduleTabGliderSync(getRootEl(), animate),
      resetSurfaceMotionOnOpen,
      syncRefreshButtons: () => syncRefreshButtonsInPlace(getRootEl()),
      isRefreshSpinning: () => refreshStage === 'spinning',
      getRefreshStage: () => refreshStage,
      getRenderedRowCount: () => renderedRowCount,
      getTotalVisibleCount: () => totalVisibleCount,
      renderStaticChrome,
      renderFooterOnly,
      refresh,
      buildInnerHtml,
      bindSurfaceInteractions,
      disposeTimer
    };
  }

  function createSkillsManagerModal(options = {}) {
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const win = options.window || (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    let customT = typeof options.t === 'function' ? options.t : null;
    let invokeAction = typeof options.invokeAction === 'function' ? options.invokeAction : defaultInvokeSkillsManager;
    let onMutated = typeof options.onMutated === 'function' ? options.onMutated : null;
    let resolveTheme = typeof options.resolveTheme === 'function' ? options.resolveTheme : null;

    let isOpenFlag = false;
    let overlayEl = null;
    let previousFocusEl = null;
    let keydownHandler = null;
    let themeChangeHandler = null;
    let docClickHandler = null;
    let modalResizeHandler = null;

    const engine = createSkillsManagerSurfaceEngine({
      doc,
      getRootEl: () => overlayEl,
      getCustomT: () => customT,
      getLang: () => '',
      getInvokeAction: () => invokeAction,
      getOnMutated: () => onMutated,
      isModalMode: true,
      onCloseRequest: () => close()
    });

    function buildModalElement() {
      const el = doc.createElement('div');
      el.id = MODAL_ID;
      el.className = 'ag-i18n-skip-editor-instance';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-labelledby', 'ag-sm-dialog-title');
      el.setAttribute('data-ag-meter-ui', 'true');
      el.setAttribute('data-ag-plugin-i18n', 'true');
      if (typeof markPluginOwnedNode === 'function') {
        try { markPluginOwnedNode(el); } catch { }
      }
      el.innerHTML = `<div class="ag-sm-dialog">${engine.buildInnerHtml()}</div>`;
      engine.bindSurfaceInteractions(el);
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
      if (modalResizeHandler && win && typeof win.removeEventListener === 'function') {
        try { win.removeEventListener('resize', modalResizeHandler); } catch { }
      }
      keydownHandler = null;
      docClickHandler = null;
      themeChangeHandler = null;
      modalResizeHandler = null;
    }

    function open(openOpts = {}) {
      if (!doc || !doc.body) return false;
      if (typeof openOpts?.t === 'function') customT = openOpts.t;
      if (typeof openOpts?.invokeAction === 'function') invokeAction = openOpts.invokeAction;
      if (typeof openOpts?.onMutated === 'function') onMutated = openOpts.onMutated;
      if (typeof openOpts?.resolveTheme === 'function') resolveTheme = openOpts.resolveTheme;
      if (VALID_FILTERS.has(openOpts?.initialFilter)) engine.state.filter = openOpts.initialFilter;

      ensureSkillsStyleInjected(doc);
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
      const wasOpen = isOpenFlag;
      overlayEl.hidden = false;
      isOpenFlag = true;
      engine.state.sortMenuOpen = false;
      if (!wasOpen) {
        engine.resetSurfaceMotionOnOpen();
      }
      engine.hydrateFromCacheIfEmpty();
      syncThemeTokensToElement(doc, overlayEl, resolveTheme);

      detachGlobalListeners();
      keydownHandler = (ev) => {
        if (!isOpenFlag) return;
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          if (engine.state.sortMenuOpen) {
            engine.closeSortMenuInPlace();
            return;
          }
          close();
        }
      };
      docClickHandler = (ev) => {
        if (!isOpenFlag || !engine.state.sortMenuOpen) return;
        if (ev.target?.closest?.('.ag-sm-sort-wrap')) return;
        engine.closeSortMenuInPlace();
      };
      themeChangeHandler = () => {
        if (overlayEl) syncThemeTokensToElement(doc, overlayEl, resolveTheme);
      };
      modalResizeHandler = () => {
        if (isOpenFlag) engine.scheduleTabGliderSync(false);
      };
      if (typeof doc.addEventListener === 'function') {
        doc.addEventListener('keydown', keydownHandler, true);
        doc.addEventListener('click', docClickHandler);
      }
      if (win && typeof win.addEventListener === 'function') {
        win.addEventListener('ag-host-theme-palette-change', themeChangeHandler);
        win.addEventListener('resize', modalResizeHandler);
      }

      engine.renderAll();
      engine.scheduleTabGliderSync(wasOpen);
      const searchEl = overlayEl.querySelector('[data-ag-sm-search]');
      if (searchEl && typeof searchEl.focus === 'function') {
        try { searchEl.focus({ preventScroll: true }); } catch { }
      }
      void engine.refresh({ silent: engine.state.items.length > 0 });
      return true;
    }

    function close() {
      if (!isOpenFlag && !overlayEl) return false;
      isOpenFlag = false;
      engine.state.sortMenuOpen = false;
      engine.cancelPendingWork();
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
      engine.disposeTimer();
      if (overlayEl && typeof overlayEl.remove === 'function') {
        try { overlayEl.remove(); } catch { }
      }
      overlayEl = null;
    }

    return {
      open,
      close,
      isOpen: () => isOpenFlag === true,
      refresh: (opts) => engine.refresh(opts),
      flushPendingRows: () => engine.flushPendingRows(),
      dispose,
      getState: () => ({
        open: isOpenFlag,
        loading: engine.state.loading,
        refreshSpinning: engine.isRefreshSpinning(),
        refreshState: engine.getRefreshStage(),
        error: engine.state.error,
        filter: engine.state.filter,
        sortBy: engine.state.sortBy,
        query: engine.state.query,
        renderedRowCount: engine.getRenderedRowCount(),
        summary: { ...engine.state.summary },
        items: engine.state.items.slice()
      })
    };
  }

  function createSidebarSkillsManagerController(deps = {}) {
    const doc = deps.document || (typeof document !== 'undefined' ? document : null);
    const win = deps.window || (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : null);
    let lang = String(deps.lang || 'zh-CN');
    let customT = typeof deps.t === 'function' ? deps.t : null;
    let invokeAction = typeof deps.invokeAction === 'function' ? deps.invokeAction : defaultInvokeSkillsManager;
    let onMutated = typeof deps.onMutated === 'function' ? deps.onMutated : null;
    let resolveTheme = typeof deps.resolveTheme === 'function' ? deps.resolveTheme : null;

    const controllerInstanceId = `sm_${Date.now().toString(36)}_${nextCtrlUid++}`;
    let activeSingletonToken = null;
    let disposed = false;
    let isInternalMount = false;
    let fullPageOpen = false;
    let sidebarBtnEl = null;
    let sidebarRowEl = null;
    let boundClickBtnEl = null;
    let adoptedExistingBtn = false;
    let boundSidebarContainer = null;
    let pageEl = null;
    let savedFocusEl = null;
    let listenersBound = false;
    let sidebarObserver = null;
    let bodyAnchorObserver = null;
    let sidebarResizeObserver = null;
    let sidebarMutationRafId = 0;
    let sidebarMutationFallbackTimer = null;
    const handledClickEvents = typeof WeakSet === 'function' ? new WeakSet() : null;

    const engine = createSkillsManagerSurfaceEngine({
      doc,
      getRootEl: () => pageEl,
      getCustomT: () => customT,
      getLang: () => lang,
      getInvokeAction: () => invokeAction,
      getOnMutated: () => onMutated,
      isModalMode: false,
      onCloseRequest: () => closeFullPage({ viaNativeNav: false })
    });

    function tx(key, vars) {
      return tr(customT, key, vars, lang);
    }

    function isSupersededInstance() {
      if (!doc || !doc.documentElement) return false;
      const domOwner = doc.documentElement.getAttribute?.(SKILLS_CTRL_OWNER_ATTR) || '';
      return Boolean(domOwner && domOwner !== controllerInstanceId);
    }

    function syncSidebarNarrowState() {
      if (!sidebarBtnEl || !doc) return;
      let isNarrow = false;
      try {
        const sb = boundSidebarContainer || sidebarBtnEl.closest?.('aside, [data-testid="left-sidebar"], .bg-sidebar');
        const rect = sb?.getBoundingClientRect?.();
        if (rect && rect.width > 0 && rect.width < NARROW_SIDEBAR_PX) {
          isNarrow = true;
        }
      } catch { }
      const navLbl = tx('skillsManager.navLabel');
      if (isNarrow) {
        sidebarBtnEl.setAttribute('data-ag-sm-narrow', 'true');
        sidebarBtnEl.setAttribute('title', navLbl);
        sidebarBtnEl.setAttribute('aria-label', navLbl);
      } else {
        sidebarBtnEl.removeAttribute('data-ag-sm-narrow');
        sidebarBtnEl.removeAttribute('title');
        sidebarBtnEl.removeAttribute('aria-label');
      }
    }

    function syncSidebarBtnGeometryAndTheme(btn, refBtn, isLight) {
      if (!btn || !btn.style) return;
      btn.setAttribute('data-ag-sm-theme', isLight ? 'light' : 'dark');
      const getCS = typeof win?.getComputedStyle === 'function'
        ? (el) => { try { return el ? win.getComputedStyle(el) : null; } catch { return null; } }
        : () => null;

      if (refBtn) {
        const cs = getCS(refBtn);
        const refLabel = refBtn.querySelector?.('span.truncate, span:last-of-type') || null;
        const refLabelCs = refLabel ? getCS(refLabel) : null;
        const refSvg = refBtn.querySelector?.('svg') || null;
        const refSvgCs = refSvg ? getCS(refSvg) : null;
        const pickText = (k) => (refLabelCs && refLabelCs[k]) || (cs && cs[k]) || '';
        const pickBox = (k) => (cs && cs[k]) || '';
        const fwNum = Number.parseInt(pickText('fontWeight'), 10);
        const rawGap = Number.parseFloat(pickBox('gap') || pickBox('columnGap') || '');
        const hVal = Number.parseFloat(pickBox('height') || '');
        const iconSz = Math.max(14, Math.min(18, Math.round(Number.parseFloat(refSvgCs?.width || refSvg?.getAttribute?.('width') || '16') || 16)));
        const setImp = (kebab, val) => {
          if (!val) return;
          try { btn.style.setProperty(kebab, String(val), 'important'); } catch { }
        };
        setImp('font-family', pickText('fontFamily'));
        setImp('font-size', pickText('fontSize'));
        setImp('font-weight', Number.isFinite(fwNum) ? String(Math.min(500, fwNum)) : '400');
        setImp('line-height', pickText('lineHeight'));
        setImp('letter-spacing', pickText('letterSpacing'));
        setImp('padding-top', pickBox('paddingTop'));
        setImp('padding-right', pickBox('paddingRight'));
        setImp('padding-bottom', pickBox('paddingBottom'));
        setImp('padding-left', pickBox('paddingLeft'));
        setImp('border-radius', pickBox('borderRadius'));
        btn.style.setProperty('--ag-sm-nav-gap', (Number.isFinite(rawGap) && rawGap >= 6 && rawGap <= 12) ? `${rawGap}px` : '8px');
        if (Number.isFinite(hVal) && hVal >= 24) setImp('min-height', `${Math.round(hVal)}px`);
        const svgEl = btn.querySelector?.('.ag-sidebar-skills-icon');
        if (svgEl) {
          svgEl.setAttribute('width', String(iconSz));
          svgEl.setAttribute('height', String(iconSz));
        }
      }

      const btnCs = getCS(btn);
      const hostFg = btnCs?.getPropertyValue?.('--foreground')?.trim() || '';
      const hostSecFg = btnCs?.getPropertyValue?.('--secondary-foreground')?.trim() || '';
      const hostSbSec = btnCs?.getPropertyValue?.('--sidebar-secondary')?.trim() || '';
      const hostSbMuted = btnCs?.getPropertyValue?.('--sidebar-muted')?.trim() || '';
      const fgLum = parseCssLuminance(hostFg);
      const secLum = parseCssLuminance(hostSecFg);
      const fgValid = Boolean(hostFg) && (fgLum == null ? true : (isLight ? fgLum < 0.45 : fgLum > 0.45));
      const secValid = Boolean(hostSecFg) && (secLum == null ? true : (isLight ? secLum < 0.55 : secLum > 0.35));
      const hasSbSec = Boolean(hostSbSec && hostSbSec !== 'transparent' && hostSbSec !== 'rgba(0, 0, 0, 0)');
      const hasSbMuted = Boolean(hostSbMuted && hostSbMuted !== 'transparent' && hostSbMuted !== 'rgba(0, 0, 0, 0)');

      if (fgValid) btn.style.removeProperty('--ag-sm-nav-active-color');
      else btn.style.setProperty('--ag-sm-nav-active-color', isLight ? '#0a0a0c' : '#f4f4f5');
      if (secValid) btn.style.removeProperty('--ag-sm-nav-inactive-color');
      else btn.style.setProperty('--ag-sm-nav-inactive-color', isLight ? '#3f3f46' : '#a1a1aa');
      if (hasSbSec) btn.style.removeProperty('--ag-sm-nav-active-bg');
      else btn.style.setProperty('--ag-sm-nav-active-bg', isLight ? 'rgba(10, 10, 12, 0.08)' : 'rgba(255, 255, 255, 0.09)');
      if (hasSbMuted) btn.style.removeProperty('--ag-sm-nav-hover-bg');
      else btn.style.setProperty('--ag-sm-nav-hover-bg', isLight ? 'rgba(10, 10, 12, 0.045)' : 'rgba(255, 255, 255, 0.055)');

      syncSidebarNarrowState();
    }

    function syncAllThemes() {
      if (disposed || !doc) return;
      const isLight = detectLightTheme(doc, win, resolveTheme);
      if (sidebarBtnEl) {
        const anchor = findSidebarSkillsAnchor(doc);
        syncSidebarBtnGeometryAndTheme(sidebarBtnEl, anchor?.referenceBtn || null, isLight);
      }
      if (pageEl) {
        syncThemeTokensToElement(doc, pageEl, resolveTheme);
      }
    }

    function muteOtherSidebarItems() {
      if (!boundSidebarContainer) return;
      boundSidebarContainer.setAttribute?.('data-ag-skills-active', 'true');
      const items = Array.from(boundSidebarContainer.querySelectorAll?.(
        'button, a, [role="button"], [role="listitem"], [data-session-id], [data-cascade-id], [data-testid*="conversation"], a[href*="/c/"], .left-nav-item'
      ) || []);
      for (const item of items) {
        if (!item || item === sidebarBtnEl || item.id === 'ag-sidebar-community-btn' || item.id === 'ag-sidebar-insights-btn') continue;
        const hadCur = item.getAttribute?.('aria-current');
        const hadSel = item.getAttribute?.('aria-selected');
        const hadAct = item.getAttribute?.('data-active');
        const activeClasses = ['bg-sidebar-secondary', 'bg-sidebar-accent', 'bg-accent', 'bg-secondary', 'active', 'is-active', 'selected']
          .filter((c) => item.classList?.contains?.(c));
        if (hadCur === 'page' || hadSel === 'true' || hadAct === 'true' || activeClasses.length > 0) {
          item.setAttribute?.('data-ag-sm-muted', 'true');
          if (hadCur) item.setAttribute?.('data-ag-sm-prev-current', hadCur);
          if (hadSel) item.setAttribute?.('data-ag-sm-prev-selected', hadSel);
          if (hadAct) item.setAttribute?.('data-ag-sm-prev-active', hadAct);
          if (activeClasses.length > 0) {
            item.setAttribute?.('data-ag-sm-prev-cls', activeClasses.join(' '));
            for (const c of activeClasses) item.classList?.remove?.(c);
          }
          if (hadCur === 'page') item.setAttribute?.('aria-current', 'false');
          if (hadSel === 'true') item.setAttribute?.('aria-selected', 'false');
          if (hadAct === 'true') item.setAttribute?.('data-active', 'false');
        }
      }
    }

    function restoreMutedSidebarItems(restoreHighlight) {
      if (!boundSidebarContainer) return;
      boundSidebarContainer.removeAttribute?.('data-ag-skills-active');
      const muted = Array.from(boundSidebarContainer.querySelectorAll?.('[data-ag-sm-muted="true"]') || []);
      for (const item of muted) {
        const prevCur = item.getAttribute?.('data-ag-sm-prev-current');
        const prevSel = item.getAttribute?.('data-ag-sm-prev-selected');
        const prevAct = item.getAttribute?.('data-ag-sm-prev-active');
        const prevCls = item.getAttribute?.('data-ag-sm-prev-cls') || '';
        item.removeAttribute?.('data-ag-sm-muted');
        item.removeAttribute?.('data-ag-sm-prev-current');
        item.removeAttribute?.('data-ag-sm-prev-selected');
        item.removeAttribute?.('data-ag-sm-prev-active');
        item.removeAttribute?.('data-ag-sm-prev-cls');
        if (restoreHighlight) {
          if (prevCur) item.setAttribute?.('aria-current', prevCur);
          if (prevSel) item.setAttribute?.('aria-selected', prevSel);
          if (prevAct) item.setAttribute?.('data-active', prevAct);
          for (const c of prevCls.split(/\s+/).filter(Boolean)) item.classList?.add?.(c);
        }
      }
    }

    function syncTitlebarAndFullpageAttrs() {
      let anyOpen = fullPageOpen;
      try {
        const insightsOpen = Boolean(doc?.getElementById?.('ag-context-insights-page') && !doc.getElementById('ag-context-insights-page').hidden);
        const profileOpen = Boolean(doc?.getElementById?.('ag-profile-home-page') && !doc.getElementById('ag-profile-home-page').hidden);
        const communityOpen = Boolean(doc?.getElementById?.('ag-community-lounge-page') && !doc.getElementById('ag-community-lounge-page').hidden);
        anyOpen = Boolean(fullPageOpen || insightsOpen || profileOpen || communityOpen);
        doc?.documentElement?.setAttribute?.('data-om-fullpage-active', anyOpen ? 'true' : 'false');
        if (fullPageOpen) {
          doc?.documentElement?.setAttribute?.('data-ag-skills-fullpage', 'true');
        } else {
          doc?.documentElement?.removeAttribute?.('data-ag-skills-fullpage');
        }
      } catch { }
      try {
        const insMod = win?.AGInsightsAndViews || globalThis?.AGInsightsAndViews;
        if (insMod && typeof insMod.syncStandaloneTitlebarMask === 'function') {
          insMod.syncStandaloneTitlebarMask(doc, win, {
            active: anyOpen,
            sidebarContainer: boundSidebarContainer
          });
        }
      } catch { }
    }

    function closeSiblingFullPages() {
      try {
        if (win && typeof win.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent('ag-open-skills-manager'));
        }
      } catch { }
      try { win?.__agContextMeterViews?.closeContextDetails?.({ viaNativeNav: true }); } catch { }
      try { win?.__agContextMeterViews?.closeProfileHome?.({ viaNativeNav: true }); } catch { }
      try { deps.onBeforeOpenFullPage?.(); } catch { }
      try {
        const ins = doc?.getElementById?.('ag-context-insights-page');
        if (ins && !ins.hidden) ins.hidden = true;
        const prof = doc?.getElementById?.('ag-profile-home-page');
        if (prof && !prof.hidden) prof.hidden = true;
        const comm = doc?.getElementById?.('ag-community-lounge-page');
        if (comm && !comm.hidden) comm.hidden = true;
        for (const peerId of ['ag-sidebar-insights-btn', 'ag-sidebar-community-btn']) {
          const peerBtn = doc?.getElementById?.(peerId);
          if (peerBtn) {
            peerBtn.setAttribute('data-active', 'false');
            peerBtn.setAttribute('aria-current', 'false');
          }
        }
      } catch { }
    }

    function positionFullPage() {
      if (!pageEl || !doc) return;
      const vw = Math.max(0, Math.round(Number(win?.innerWidth || doc?.documentElement?.clientWidth || 0) || 0));
      const vh = Math.max(0, Math.round(Number(win?.innerHeight || doc?.documentElement?.clientHeight || 0) || 0));
      let rect = null;
      try {
        const insMod = win?.AGInsightsAndViews || globalThis?.AGInsightsAndViews;
        if (insMod && typeof insMod.computeMainContentRect === 'function') {
          rect = insMod.computeMainContentRect(doc, win, boundSidebarContainer);
        }
      } catch { }
      if (!rect || !(rect.width > 0 && rect.height > 0)) {
        rect = computeFallbackMainRect(doc, win, boundSidebarContainer);
      }
      const left = Math.max(0, Math.round(Number(rect?.left) || 0));
      const top = Math.max(0, Math.round(Number(rect?.top) || 0));
      const width = vw > 0 ? Math.max(0, vw - left) : Math.max(0, Math.round(Number(rect?.width) || 0));
      const height = vh > 0 ? Math.max(0, vh - top) : Math.max(0, Math.round(Number(rect?.height) || 0));
      if (width > 0 && height > 0) {
        pageEl.style.setProperty('left', `${left}px`, 'important');
        pageEl.style.setProperty('top', `${top}px`, 'important');
        pageEl.style.setProperty('width', `${width}px`, 'important');
        pageEl.style.setProperty('height', `${height}px`, 'important');
        pageEl.style.setProperty('right', 'auto', 'important');
        pageEl.style.setProperty('bottom', 'auto', 'important');
      } else {
        pageEl.style.setProperty('left', `${left}px`, 'important');
        pageEl.style.setProperty('top', `${top}px`, 'important');
        pageEl.style.setProperty('right', '0px', 'important');
        pageEl.style.setProperty('bottom', '0px', 'important');
        pageEl.style.setProperty('width', 'auto', 'important');
        pageEl.style.setProperty('height', 'auto', 'important');
      }
    }

    function ensureFullPageEl() {
      if (!doc || !doc.body) return null;
      if (pageEl && pageEl.isConnected !== false) return pageEl;
      const stale = typeof doc.getElementById === 'function' ? doc.getElementById(SKILLS_FULLPAGE_ID) : null;
      if (stale && typeof stale.remove === 'function') stale.remove();
      const el = doc.createElement('section');
      el.id = SKILLS_FULLPAGE_ID;
      el.className = 'ag-sm-page-scope ag-i18n-skip-editor-instance';
      el.setAttribute('role', 'region');
      el.setAttribute('aria-labelledby', 'ag-sm-page-title');
      el.setAttribute('data-ag-skills-page', 'true');
      el.setAttribute('data-ag-ws-owned', 'true');
      el.setAttribute('data-ag-meter-ui', 'true');
      el.setAttribute('data-ag-plugin-i18n', 'true');
      el.setAttribute('data-ag-no-drag-surface', 'true');
      el.hidden = true;
      if (typeof markPluginOwnedNode === 'function') {
        try { markPluginOwnedNode(el); } catch { }
      }
      el.innerHTML = `<div class="ag-sm-page-inner">${engine.buildInnerHtml()}</div>`;
      engine.bindSurfaceInteractions(el);
      doc.body.appendChild(el);
      pageEl = el;
      return pageEl;
    }

    function openFullPage(openOpts = {}) {
      if (disposed || !doc) return { active: false };
      if (typeof openOpts?.t === 'function') customT = openOpts.t;
      if (typeof openOpts?.invokeAction === 'function') invokeAction = openOpts.invokeAction;
      if (typeof openOpts?.onMutated === 'function') onMutated = openOpts.onMutated;
      if (VALID_FILTERS.has(openOpts?.initialFilter)) engine.state.filter = openOpts.initialFilter;

      ensureGlobalListeners();
      closeSiblingFullPages();
      ensureSkillsStyleInjected(doc);
      const pg = ensureFullPageEl();
      if (!pg) return { active: false };

      const wasFullPageOpen = fullPageOpen;
      if (!fullPageOpen) {
        const activeEl = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
        savedFocusEl = activeEl || sidebarBtnEl || null;
      }
      fullPageOpen = true;
      engine.state.sortMenuOpen = false;
      if (!wasFullPageOpen) {
        engine.resetSurfaceMotionOnOpen();
      }
      engine.hydrateFromCacheIfEmpty();
      muteOtherSidebarItems();
      if (sidebarBtnEl) {
        sidebarBtnEl.setAttribute('data-active', 'true');
        sidebarBtnEl.setAttribute('aria-current', 'page');
      }
      syncThemeTokensToElement(doc, pg, resolveTheme);
      positionFullPage();
      engine.renderAll();
      pg.hidden = false;
      engine.syncRefreshButtons();
      engine.scheduleTabGliderSync(wasFullPageOpen);
      syncTitlebarAndFullpageAttrs();
      void engine.refresh({ silent: engine.state.items.length > 0 });
      deps.onRouteChange?.({ route: 'skills-manager', active: true });
      return { active: true };
    }

    function closeFullPage(opts = {}) {
      engine.state.sortMenuOpen = false;
      engine.cancelPendingWork();
      if (!fullPageOpen) {
        if (pageEl) pageEl.hidden = true;
        if (sidebarBtnEl) {
          sidebarBtnEl.setAttribute('data-active', 'false');
          sidebarBtnEl.setAttribute('aria-current', 'false');
        }
        syncTitlebarAndFullpageAttrs();
        return { active: false };
      }
      fullPageOpen = false;
      if (pageEl) pageEl.hidden = true;
      if (sidebarBtnEl) {
        sidebarBtnEl.setAttribute('data-active', 'false');
        sidebarBtnEl.setAttribute('aria-current', 'false');
      }
      restoreMutedSidebarItems(!opts.viaNativeNav);
      const focusBack = savedFocusEl;
      savedFocusEl = null;
      if (!opts.viaNativeNav && !disposed) {
        const target = (focusBack && focusBack.isConnected !== false) ? focusBack : sidebarBtnEl;
        if (target && typeof target.focus === 'function') {
          try { target.focus({ preventScroll: true }); } catch { }
        }
      }
      syncTitlebarAndFullpageAttrs();
      deps.onRouteChange?.({ route: 'conversation', active: false, viaNativeNav: Boolean(opts.viaNativeNav) });
      return { active: false };
    }

    function isSidebarAccountOverlay(ev, target) {
      const check = (n) => {
        if (!n) return false;
        const id = String(n.id || '');
        if (id === 'ag-sidebar-account-host' || id === 'ag-sidebar-account-popover-host' || id === 'host-account-pill') return true;
        if (n.getAttribute?.('data-ag-sidebar-account') === 'true' || n.getAttribute?.('data-ag-sidebar-account-popover') === 'true') return true;
        return Boolean(n.closest?.('#ag-sidebar-account-host, #ag-sidebar-account-popover-host, #host-account-pill, [data-testid="sidebar-account-button"]'));
      };
      if (check(target)) return true;
      const path = typeof ev?.composedPath === 'function' ? ev.composedPath() : [];
      return path.some(check);
    }

    function shouldCloseFullPageOnClick(target, ev) {
      if (!target || !fullPageOpen) return false;
      if (target === sidebarBtnEl || sidebarBtnEl?.contains?.(target)) return false;
      if (pageEl?.contains?.(target)) return false;
      if (isSidebarAccountOverlay(ev, target)) return false;
      const tag = String(target.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target.isContentEditable) return false;
      const closest = typeof target.closest === 'function' ? (sel) => target.closest(sel) : () => null;
      if (closest('input, textarea, [contenteditable="true"]')) return false;

      const btn = closest('button, a, [role="button"], [role="listitem"], [role="treeitem"]');
      if (btn) {
        const tid = String(btn.getAttribute?.('data-testid') || '').toLowerCase();
        if (tid === 'sidebar-toggle') return false;
        if (
          btn.id === 'ag-sidebar-community-btn'
          || btn.getAttribute?.('data-ag-sidebar-community') === 'true'
          || btn.id === 'ag-sidebar-insights-btn'
          || btn.getAttribute?.('data-ag-sidebar-insights') === 'true'
          || tid === 'new-conversation-button'
          || tid === 'automations-button'
          || tid === 'plugins-button'
          || tid.includes('settings')
        ) {
          return true;
        }
      }

      const sessionNode = closest('[data-session-id], [data-cascade-id], [data-testid*="conversation-row"], a[href*="/c/"]');
      if (sessionNode) return true;

      const sidebarRoot = boundSidebarContainer || closest('aside, [data-testid*="sidebar"], .bg-sidebar');
      if (sidebarRoot && (sidebarRoot === target || sidebarRoot.contains?.(target))) {
        const hit = closest('button, a, [role="button"], [role="listitem"], [role="treeitem"], [role="option"], .left-nav-item, .cursor-pointer');
        if (hit && hit !== sidebarRoot && hit !== sidebarBtnEl && !sidebarBtnEl?.contains?.(hit) && !hit.closest?.('[data-project-label]')) {
          return true;
        }
      }
      return false;
    }

    const onSidebarBtnClick = (ev) => {
      if (disposed) return;
      const owner = sidebarBtnEl?.getAttribute?.('data-ag-sm-owner') || '';
      if (owner && owner !== controllerInstanceId) return;
      if (ev && handledClickEvents) {
        if (handledClickEvents.has(ev)) return;
        handledClickEvents.add(ev);
      }
      ev?.stopImmediatePropagation?.();
      ev?.stopPropagation?.();
      ev?.preventDefault?.();
      if (fullPageOpen) closeFullPage({ viaNativeNav: false });
      else openFullPage();
    };

    function bindSidebarBtnOwnership(btn) {
      if (!btn) return;
      if (boundClickBtnEl && boundClickBtnEl !== btn) {
        try { boundClickBtnEl.removeEventListener?.('click', onSidebarBtnClick, true); } catch { }
        boundClickBtnEl = null;
      }
      const prevOwner = btn.getAttribute?.('data-ag-sm-owner') || '';
      if (prevOwner !== controllerInstanceId || boundClickBtnEl !== btn) {
        btn.setAttribute?.('data-ag-sm-owner', controllerInstanceId);
        try { btn.removeEventListener?.('click', onSidebarBtnClick, true); } catch { }
        btn.addEventListener?.('click', onSidebarBtnClick, true);
        boundClickBtnEl = btn;
      }
    }

    const onGlobalClickCapture = (ev) => {
      if (disposed) return;
      const target = ev?.target;
      if (
        adoptedExistingBtn
        && sidebarBtnEl
        && sidebarBtnEl.isConnected !== false
        && sidebarBtnEl.getAttribute?.('data-ag-sm-owner') === controllerInstanceId
        && (target === sidebarBtnEl || sidebarBtnEl.contains?.(target))
      ) {
        onSidebarBtnClick(ev);
        return;
      }
      if (fullPageOpen && engine.state.sortMenuOpen && !target?.closest?.('.ag-sm-sort-wrap')) {
        engine.closeSortMenuInPlace();
      }
      if (fullPageOpen && shouldCloseFullPageOnClick(target, ev)) {
        closeFullPage({ viaNativeNav: true });
      }
    };

    const onKeyDown = (ev) => {
      if (disposed || !fullPageOpen) return;
      if (ev?.key === 'Escape' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        if (engine.state.sortMenuOpen) {
          engine.closeSortMenuInPlace();
          return;
        }
        closeFullPage({ viaNativeNav: false });
      }
    };

    const onSiblingOpenEvent = () => {
      if (disposed || !fullPageOpen) return;
      closeFullPage({ viaNativeNav: true });
    };

    const onWindowResize = () => {
      if (disposed) return;
      syncSidebarNarrowState();
      if (fullPageOpen) {
        positionFullPage();
        syncTitlebarAndFullpageAttrs();
        engine.scheduleTabGliderSync(false);
      }
    };

    const onPeerNavMounted = () => {
      if (disposed || isInternalMount) return;
      if (isSupersededInstance()) { destroy(); return; }
      if (!isSkillsSidebarPositionHealthy()) {
        scheduleSidebarMountHeal();
      }
    };

    const onCrossWorldSupersede = () => {
      if (!disposed && isSupersededInstance()) destroy();
    };

    function ensureGlobalListeners() {
      if (listenersBound || !doc || !win) return;
      listenersBound = true;
      doc.addEventListener('click', onGlobalClickCapture, true);
      doc.addEventListener('keydown', onKeyDown, true);
      win.addEventListener('resize', onWindowResize);
      win.addEventListener('ag-open-context-details', onSiblingOpenEvent);
      win.addEventListener('ag-open-profile-home', onSiblingOpenEvent);
      win.addEventListener('ag-open-community-lounge', onSiblingOpenEvent);
      win.addEventListener('ag-sidebar-insights-mounted', onPeerNavMounted);
      win.addEventListener('ag-sidebar-community-mounted', onPeerNavMounted);
      win.addEventListener('ag-host-theme-palette-change', syncAllThemes);
    }

    function cancelScheduledSidebarMount() {
      if (sidebarMutationRafId && typeof win?.cancelAnimationFrame === 'function') {
        try { win.cancelAnimationFrame(sidebarMutationRafId); } catch { }
      }
      sidebarMutationRafId = 0;
      if (sidebarMutationFallbackTimer) {
        try { clearTimeout(sidebarMutationFallbackTimer); } catch { }
        sidebarMutationFallbackTimer = null;
      }
    }

    function scheduleSidebarMountHeal() {
      if (disposed || isInternalMount) return;
      if (isSupersededInstance()) { destroy(); return; }
      if (sidebarMutationRafId || sidebarMutationFallbackTimer) return;
      const runHeal = () => {
        cancelScheduledSidebarMount();
        if (disposed || isInternalMount) return;
        if (isSupersededInstance()) { destroy(); return; }
        syncMount();
      };
      if (typeof win?.requestAnimationFrame === 'function') {
        sidebarMutationRafId = win.requestAnimationFrame(runHeal);
        sidebarMutationFallbackTimer = setTimeout(runHeal, 50);
      } else {
        sidebarMutationFallbackTimer = setTimeout(runHeal, 16);
      }
    }

    function collectAllSidebarSkillsButtons() {
      const nodes = [];
      const seen = new Set();
      const overlayExcludeSelector = '#ag-context-insights-page, #ag-profile-home-page, #ag-community-lounge-page, #ag-skills-manager-page, #ag-skills-manager-modal, #ag-context-meter, #ag-cmdk-nav-root';
      const pushUnique = (n) => {
        if (!n || seen.has(n)) return;
        if (n.getAttribute?.('data-ag-sm-retired') === '1') return;
        if (typeof n.closest === 'function' && n.closest(overlayExcludeSelector)) return;
        seen.add(n);
        nodes.push(n);
      };
      try {
        if (typeof doc?.querySelectorAll === 'function') {
          for (const n of Array.from(doc.querySelectorAll(`#${SIDEBAR_SKILLS_BTN_ID}, [data-ag-sidebar-skills="true"], .ag-sidebar-skills-nav-btn`) || [])) {
            pushUnique(n);
          }
        }
        const byId = doc?.getElementById?.(SIDEBAR_SKILLS_BTN_ID);
        if (byId) pushUnique(byId);
      } catch { }
      return nodes;
    }

    function isSkillsSidebarPositionHealthy() {
      if (!sidebarBtnEl || sidebarBtnEl.isConnected === false) return false;
      if (sidebarBtnEl.id !== SIDEBAR_SKILLS_BTN_ID) return false;
      if (sidebarBtnEl.getAttribute?.('data-ag-sidebar-skills') !== 'true') return false;
      if (!boundSidebarContainer || boundSidebarContainer.isConnected === false || !boundSidebarContainer.contains?.(sidebarBtnEl)) {
        return false;
      }
      const allBtns = collectAllSidebarSkillsButtons();
      if (allBtns.length !== 1 || allBtns[0] !== sidebarBtnEl) return false;
      const hasRowWrap = Boolean(
        sidebarRowEl
        && sidebarRowEl !== sidebarBtnEl
        && sidebarRowEl.isConnected !== false
        && sidebarRowEl.getAttribute?.(SIDEBAR_SKILLS_ROW_ATTR) === 'true'
        && sidebarBtnEl.parentElement === sidebarRowEl
      );
      const mountNode = hasRowWrap ? sidebarRowEl : sidebarBtnEl;
      const mountParent = mountNode.parentElement;
      if (!mountParent) return false;

      const peerRow = doc.querySelector?.('[data-ag-sidebar-community-row="true"]')
        || doc.querySelector?.('[data-ag-sidebar-insights-row="true"]')
        || null;
      const peerBtn = doc.getElementById?.('ag-sidebar-community-btn')
        || doc.querySelector?.('[data-ag-sidebar-community="true"]')
        || doc.getElementById?.('ag-sidebar-insights-btn')
        || doc.querySelector?.('[data-ag-sidebar-insights="true"]')
        || null;

      if (peerRow && peerRow.isConnected !== false && peerRow.parentElement) {
        if (mountParent !== peerRow.parentElement || peerRow.nextSibling !== mountNode) return false;
      } else if (peerBtn && peerBtn.isConnected !== false && peerBtn.parentElement) {
        const peerParent = peerBtn.parentElement;
        if (mountParent === peerParent) {
          if (peerBtn.nextSibling !== mountNode) return false;
        } else if (mountParent === peerParent.parentElement) {
          if (peerParent.nextSibling !== mountNode) return false;
        } else {
          return false;
        }
      }
      return true;
    }

    function dedupeSidebarNodes(keepBtn, keepRow) {
      if (!doc || typeof doc.querySelectorAll !== 'function') return;
      for (const n of collectAllSidebarSkillsButtons()) {
        if (n === keepBtn) continue;
        const p = n.parentElement;
        const rowWrap = p && p !== keepRow && p.getAttribute?.(SIDEBAR_SKILLS_ROW_ATTR) === 'true' ? p : null;
        try { n.remove(); } catch { }
        if (rowWrap && !rowWrap.children?.length) {
          try { rowWrap.remove(); } catch { }
        }
      }
      for (const row of Array.from(doc.querySelectorAll(`[${SIDEBAR_SKILLS_ROW_ATTR}="true"]`) || [])) {
        if (row === keepRow) continue;
        if (!keepBtn || !row.contains?.(keepBtn)) {
          try { row.remove(); } catch { }
        }
      }
    }

    function ensureObservers() {
      const Obs = win?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
      if (!Obs || !doc) return;
      if (boundSidebarContainer && boundSidebarContainer.isConnected === false) {
        try { sidebarObserver?.disconnect?.(); } catch { }
        try { sidebarResizeObserver?.disconnect?.(); } catch { }
        sidebarObserver = null;
        sidebarResizeObserver = null;
        boundSidebarContainer = null;
      }
      if (!sidebarObserver && boundSidebarContainer && boundSidebarContainer.isConnected !== false) {
        sidebarObserver = new Obs(() => {
          if (disposed || isInternalMount) return;
          if (isSupersededInstance()) { destroy(); return; }
          if (isSkillsSidebarPositionHealthy()) return;
          scheduleSidebarMountHeal();
        });
        sidebarObserver.observe(boundSidebarContainer, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['id', 'data-ag-sidebar-skills', SIDEBAR_SKILLS_ROW_ATTR, 'data-ag-sidebar-community', 'data-ag-sidebar-community-row', 'data-ag-sidebar-insights', 'data-ag-sidebar-insights-row']
        });
      }
      if (!sidebarResizeObserver && boundSidebarContainer && boundSidebarContainer.isConnected !== false) {
        const RO = win?.ResizeObserver || (typeof ResizeObserver !== 'undefined' ? ResizeObserver : null);
        if (RO) {
          try {
            sidebarResizeObserver = new RO(() => {
              if (disposed) return;
              syncSidebarNarrowState();
              if (fullPageOpen) {
                positionFullPage();
                syncTitlebarAndFullpageAttrs();
                engine.scheduleTabGliderSync(false);
              }
            });
            sidebarResizeObserver.observe(boundSidebarContainer);
          } catch { }
        }
      }
      if (isSkillsSidebarPositionHealthy() && sidebarObserver) {
        if (bodyAnchorObserver) {
          try { bodyAnchorObserver.disconnect?.(); } catch { }
          bodyAnchorObserver = null;
        }
        return;
      }
      const bodyTarget = doc.body || doc.documentElement || null;
      if (!bodyAnchorObserver && bodyTarget) {
        bodyAnchorObserver = new Obs(() => {
          if (disposed || isInternalMount) return;
          if (isSupersededInstance()) { destroy(); return; }
          if (isSkillsSidebarPositionHealthy()) {
            try { bodyAnchorObserver?.disconnect?.(); } catch { }
            bodyAnchorObserver = null;
            return;
          }
          if (findSidebarSkillsAnchor(doc)) {
            scheduleSidebarMountHeal();
          }
        });
        bodyAnchorObserver.observe(bodyTarget, { childList: true, subtree: true });
      }
    }

    function syncMount(nextLang) {
      if (disposed || !doc) return false;
      if (isSupersededInstance()) { destroy(); return false; }
      const langChanged = Boolean(nextLang && String(nextLang) !== lang);
      if (nextLang) lang = String(nextLang);
      ensureSkillsStyleInjected(doc);
      ensureGlobalListeners();

      const anchor = findSidebarSkillsAnchor(doc);
      if (!anchor || !anchor.parent) {
        ensureObservers();
        if (langChanged && fullPageOpen) engine.renderAll();
        return false;
      }

      if (anchor.sidebarContainer && anchor.sidebarContainer !== boundSidebarContainer) {
        boundSidebarContainer = anchor.sidebarContainer;
        try { sidebarObserver?.disconnect?.(); } catch { }
        try { sidebarResizeObserver?.disconnect?.(); } catch { }
        sidebarObserver = null;
        sidebarResizeObserver = null;
      }

      const refBtn = anchor.referenceBtn || null;
      const baseCls = sanitizeNavClass(refBtn);
      const navText = tx('skillsManager.navLabel');

      isInternalMount = true;
      try {
        if (!sidebarBtnEl || sidebarBtnEl.isConnected === false) {
          const existingLiveBtn = doc.getElementById?.(SIDEBAR_SKILLS_BTN_ID) || null;
          if (
            existingLiveBtn
            && existingLiveBtn.isConnected !== false
            && existingLiveBtn.getAttribute?.('data-ag-sm-retired') !== '1'
            && anchor.parent.contains?.(existingLiveBtn)
          ) {
            sidebarBtnEl = existingLiveBtn;
            const existingRow = existingLiveBtn.closest?.(`[${SIDEBAR_SKILLS_ROW_ATTR}="true"]`) || null;
            sidebarRowEl = (existingRow && anchor.parent.contains?.(existingRow)) ? existingRow : existingLiveBtn;
            adoptedExistingBtn = true;
          } else {
            adoptedExistingBtn = false;
            dedupeSidebarNodes(null, null);
            const btn = doc.createElement('button');
            btn.id = SIDEBAR_SKILLS_BTN_ID;
            btn.type = 'button';
            btn.className = baseCls
              ? `${baseCls} ag-sidebar-skills-nav-btn ag-i18n-skip-editor-instance`
              : 'ag-sidebar-skills-nav-btn ag-i18n-skip-editor-instance';
            const iconWrap = doc.createElement('span');
            iconWrap.className = 'flex shrink-0 ag-sidebar-skills-icon-wrap';
            iconWrap.setAttribute('aria-hidden', 'true');
            iconWrap.appendChild(createSvgLayersNode(doc, 16, 'ag-sidebar-skills-icon'));
            const labelSpan = doc.createElement('span');
            labelSpan.className = 'truncate ag-sidebar-skills-label';
            labelSpan.textContent = navText;
            btn.appendChild(iconWrap);
            btn.appendChild(labelSpan);
            sidebarBtnEl = btn;
          }
        }

        sidebarBtnEl.id = SIDEBAR_SKILLS_BTN_ID;
        sidebarBtnEl.setAttribute('data-ag-sidebar-skills', 'true');
        sidebarBtnEl.setAttribute('data-ag-sm-managed', 'v129');
        sidebarBtnEl.setAttribute('data-ag-ws-owned', 'true');
        sidebarBtnEl.setAttribute('data-ag-meter-ui', 'true');
        sidebarBtnEl.setAttribute('data-ag-plugin-i18n', 'true');
        sidebarBtnEl.setAttribute('data-active', fullPageOpen ? 'true' : 'false');
        sidebarBtnEl.setAttribute('aria-current', fullPageOpen ? 'page' : 'false');
        const desiredCls = baseCls
          ? `${baseCls} ag-sidebar-skills-nav-btn ag-i18n-skip-editor-instance`
          : 'ag-sidebar-skills-nav-btn ag-i18n-skip-editor-instance';
        if (sidebarBtnEl.className !== desiredCls) sidebarBtnEl.className = desiredCls;
        const lbl = sidebarBtnEl.querySelector?.('.ag-sidebar-skills-label');
        if (lbl) {
          if (lbl.textContent !== navText) lbl.textContent = navText;
        } else {
          const labelSpan = doc.createElement('span');
          labelSpan.className = 'truncate ag-sidebar-skills-label';
          labelSpan.textContent = navText;
          sidebarBtnEl.appendChild(labelSpan);
        }
        bindSidebarBtnOwnership(sidebarBtnEl);

        let mountNode = sidebarBtnEl;
        if (anchor.useRowWrapper) {
          if (!sidebarRowEl || sidebarRowEl === sidebarBtnEl) {
            sidebarRowEl = doc.createElement('div');
            sidebarRowEl.setAttribute(SIDEBAR_SKILLS_ROW_ATTR, 'true');
          } else if (sidebarRowEl.getAttribute?.(SIDEBAR_SKILLS_ROW_ATTR) !== 'true') {
            sidebarRowEl.setAttribute(SIDEBAR_SKILLS_ROW_ATTR, 'true');
          }
          sidebarRowEl.setAttribute('data-ag-ws-owned', 'true');
          sidebarRowEl.setAttribute('data-ag-meter-ui', 'true');
          sidebarRowEl.setAttribute('data-ag-plugin-i18n', 'true');
          const rowCls = sanitizeSkillsRowClass(anchor.referenceRow?.className);
          if (sidebarRowEl.className !== rowCls) sidebarRowEl.className = rowCls;
          if (sidebarBtnEl.parentElement !== sidebarRowEl) sidebarRowEl.appendChild(sidebarBtnEl);
          mountNode = sidebarRowEl;
        } else {
          if (sidebarRowEl && sidebarRowEl !== sidebarBtnEl) {
            try { sidebarRowEl.remove(); } catch { }
          }
          sidebarRowEl = sidebarBtnEl;
        }

        const expectedNext = anchor.insertBefore || null;
        const needsInsert = mountNode.parentElement !== anchor.parent
          || (expectedNext !== mountNode && mountNode.nextSibling !== expectedNext);
        if (needsInsert) {
          if (typeof anchor.parent.insertBefore === 'function') {
            anchor.parent.insertBefore(mountNode, expectedNext);
          } else {
            anchor.parent.appendChild?.(mountNode);
          }
        }

        dedupeSidebarNodes(sidebarBtnEl, anchor.useRowWrapper ? sidebarRowEl : null);
        syncSidebarBtnGeometryAndTheme(sidebarBtnEl, refBtn, detectLightTheme(doc, win, resolveTheme));
      } finally {
        isInternalMount = false;
      }

      ensureObservers();
      if (langChanged && fullPageOpen) engine.renderAll();
      return true;
    }

    function setLang(nextLang) {
      return syncMount(nextLang);
    }

    function notifyHostRouteChanged() {
      if (fullPageOpen) closeFullPage({ viaNativeNav: true });
    }

    function destroy() {
      const superseded = isSupersededInstance();
      disposed = true;
      savedFocusEl = null;
      engine.disposeTimer();
      if (activeSingletonToken && doc && doc.__agSkillsManagerActiveCtrl === activeSingletonToken) {
        try { doc.__agSkillsManagerActiveCtrl = null; } catch { }
      }
      if (doc?.documentElement?.getAttribute?.(SKILLS_CTRL_OWNER_ATTR) === controllerInstanceId) {
        try { doc.documentElement.removeAttribute(SKILLS_CTRL_OWNER_ATTR); } catch { }
      }
      try { doc?.removeEventListener?.('ag-context-meter:cross-world-supersede', onCrossWorldSupersede); } catch { }
      try { closeFullPage({ viaNativeNav: true }); } catch { }
      if (listenersBound && doc && win) {
        doc.removeEventListener('click', onGlobalClickCapture, true);
        doc.removeEventListener('keydown', onKeyDown, true);
        win.removeEventListener('resize', onWindowResize);
        win.removeEventListener('ag-open-context-details', onSiblingOpenEvent);
        win.removeEventListener('ag-open-profile-home', onSiblingOpenEvent);
        win.removeEventListener('ag-open-community-lounge', onSiblingOpenEvent);
        win.removeEventListener('ag-sidebar-insights-mounted', onPeerNavMounted);
        win.removeEventListener('ag-sidebar-community-mounted', onPeerNavMounted);
        win.removeEventListener('ag-host-theme-palette-change', syncAllThemes);
        listenersBound = false;
      }
      cancelScheduledSidebarMount();
      try { sidebarObserver?.disconnect?.(); } catch { }
      try { bodyAnchorObserver?.disconnect?.(); } catch { }
      try { sidebarResizeObserver?.disconnect?.(); } catch { }
      sidebarObserver = null;
      bodyAnchorObserver = null;
      sidebarResizeObserver = null;
      if (boundClickBtnEl) {
        try { boundClickBtnEl.removeEventListener?.('click', onSidebarBtnClick, true); } catch { }
        boundClickBtnEl = null;
      }
      adoptedExistingBtn = false;
      if (!superseded) {
        try { (sidebarRowEl || sidebarBtnEl)?.remove?.(); } catch { }
        try { sidebarBtnEl?.remove?.(); } catch { }
        dedupeSidebarNodes(null, null);
      }
      try { pageEl?.remove?.(); } catch { }
      sidebarBtnEl = null;
      sidebarRowEl = null;
      pageEl = null;
      boundSidebarContainer = null;
    }

    if (doc && typeof doc === 'object') {
      try {
        const prevActive = doc.__agSkillsManagerActiveCtrl;
        if (prevActive && typeof prevActive.destroy === 'function') {
          prevActive.destroy();
        }
      } catch { }
      activeSingletonToken = { destroy };
      try { doc.__agSkillsManagerActiveCtrl = activeSingletonToken; } catch { }
      try { doc.documentElement?.setAttribute?.(SKILLS_CTRL_OWNER_ATTR, controllerInstanceId); } catch { }
      try { doc.addEventListener?.('ag-context-meter:cross-world-supersede', onCrossWorldSupersede); } catch { }
    }

    return {
      syncMount,
      setLang,
      syncTheme: syncAllThemes,
      openFullPage,
      closeFullPage,
      refresh: (opts) => engine.refresh(opts),
      flushPendingRows: () => engine.flushPendingRows(),
      notifyHostRouteChanged,
      destroy,
      getState: () => ({
        fullPageOpen,
        loading: engine.state.loading,
        refreshSpinning: engine.isRefreshSpinning(),
        refreshState: engine.getRefreshStage(),
        error: engine.state.error,
        filter: engine.state.filter,
        sortBy: engine.state.sortBy,
        query: engine.state.query,
        renderedRowCount: engine.getRenderedRowCount(),
        summary: { ...engine.state.summary },
        items: engine.state.items.slice()
      })
    };
  }

  let sharedInstance = null;

  const AGSkillsManagerUI = {
    MODAL_ID,
    SIDEBAR_SKILLS_BTN_ID,
    SIDEBAR_SKILLS_ROW_ATTR,
    SKILLS_FULLPAGE_ID,
    STYLE_ID,
    DORMANT_DAYS_THRESHOLD,
    buildSkillsManagerCss,
    filterAndSortSkillsManagerItems,
    formatDormantLabel,
    findSidebarSkillsAnchor,
    createSkillsManagerModal,
    createSidebarSkillsManagerController,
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
