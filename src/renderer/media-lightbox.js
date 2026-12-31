(function (rootScope) {
  'use strict';

  const ASSISTANT = '[data-testid="agent-response"],[data-testid="assistant-message"],[data-role="assistant"],'
    + '[data-message-author-role="assistant"],[data-bubble-side="assistant"],[data-markdown-root]';
  const USER = '[data-testid="user-message"],[data-testid="user-input-step"],[data-testid="user-message-content"],'
    + '[data-testid="user-message-bubble"],[data-message-author-role="user"],[data-role="user"],[data-bubble-side="user"]';
  const CHAT = ASSISTANT + ',' + USER + ',[data-testid="conversation-view"],[data-testid="cascade-message"],[data-testid="message-list"]';
  const COMPOSER = '.surface-composer,[data-testid="agent-input-box"],[data-testid="composer"],[data-testid="chat-input"],[data-testid="chat-composer-attachments"]';
  const QUEUED_MSG = '[data-queued-msg-id]';
  const ATTACHMENT_CARD = '[data-testid="chat-composer-attachment"],[data-testid="user-message-media-scroll"],[data-testid="input-attachment"],[data-testid="user-message-video-preview"],[data-attachment-id],.composer-attachment';
  const ATTACHMENT_ACTION_IGNORE = '[data-testid="input-attachment-remove"],[data-testid="chat-composer-attachment-remove"],[data-testid="chat-composer-attachment-retry"],'
    + '[data-testid*="remove" i],[data-testid*="delete" i],[data-testid*="retry" i],'
    + '[aria-label*="Remove" i],[aria-label*="Delete" i],[aria-label*="Retry" i],'
    + '[title*="Remove" i],[title*="Delete" i],[title*="Retry" i],'
    + '[aria-label*="\u79fb\u9664"],[aria-label*="\u5220\u9664"],[aria-label*="\u522a\u9664"],[aria-label*="\u91cd\u8bd5"],[aria-label*="\u91cd\u8a66"],'
    + '[title*="\u79fb\u9664"],[title*="\u5220\u9664"],[title*="\u522a\u9664"],[title*="\u91cd\u8bd5"],[title*="\u91cd\u8a66"]';
  const USER_ATTACHMENT_ITEM_SEL = '[data-testid="input-attachment"],[data-testid="chat-composer-attachment"],[data-attachment-id],.composer-attachment,[data-testid="user-message-media-scroll"] button,[data-testid="user-message-video-preview"]';
  const GENERIC_ALT_RE = /^(?:(?:(?:view|open|preview|uploaded?|attached?|user(?:\s+uploaded?)?)\s+)*)(?:(?:image|img|photo|picture|video|movie|clip|media)\s+)?(?:image|img|photo|picture|video|movie|clip|media|attachment|upload(?:ed)?(?:\s+(?:image|video|media))?|thumbnail|preview|\u7528\u6237\u4e0a\u4f20\u7684\u5a92\u4f53|(?:(?:\u67e5\u770b|\u6253\u5f00|\u9884\u89c8)\s*)?(?:\u56fe\u7247\u9644\u4ef6|\u89c6\u9891\u9644\u4ef6|\u5a92\u4f53\u9644\u4ef6|\u6587\u4ef6\u9644\u4ef6|\u56fe\u7247|\u89c6\u9891|\u5a92\u4f53|\u9644\u4ef6|\u7f29\u7565\u56fe|\u9884\u89c8(?:\u56fe\u7247)?))(?:\s*#?\d+)?$/i;
  const QUOTED_ACTION_LABEL_RE = /^(?:(?:open|view|preview)\s+|\u6253\u5f00\s*|\u67e5\u770b\s*|\u9884\u89c8\s*)(?:["'\u201c\u300c])(.+?)(?:["'\u201d\u300d])$/i;
  const SPACED_ACTION_LABEL_RE = /^(?:open|view|preview|\u6253\u5f00|\u67e5\u770b|\u9884\u89c8)\s+(.+)$/i;
  const FILE_EXT_HINT_RE = /\.[a-z0-9]{1,8}$/i;
  const AMBIGUOUS_CLIPBOARD_IMG_RE = /^image\.(?:png|jpe?g|webp|gif)$/i;
  const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9._-]{4,128}$/;
  const REMOTE_CONTROL_CID_RE = /^rc~[A-Za-z0-9._-]{1,96}~[A-Za-z0-9._-]{4,96}$/;
  const FULL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const HEX_32_RE = /^[0-9a-f]{32}$/i;
  const HEX_OR_DASH_ONLY_RE = /^[0-9a-f-]+$/i;
  const LINK = 'a[href^="file:" i],[data-uri^="file:" i],[data-file-path],[data-local-path]';
  const INLINE = LINK + ',img[src^="file:" i]';
  const PREVIEW_PANEL = '[data-testid="file-preview"],[data-testid="file-viewer"],[data-file-preview]';
  const PREVIEW_HEADER = '[data-testid="file-preview-header"],[data-testid="artifact-preview-header"],[data-testid="preview-header"],[data-file-preview-header="true"]';
  const PREVIEW = PREVIEW_PANEL + ',' + PREVIEW_HEADER;
  const TOOLBAR = PREVIEW_HEADER + ',[data-testid="file-preview-toolbar"],[role="toolbar"],header';
  const WORKSPACE_TREE = '[data-testid="tab-file-tree-sidebar"]';
  const GALLERY_BLOCK_STOP = ASSISTANT + ',' + USER + ',' + COMPOSER
    + ',[data-testid="conversation-view"],[data-testid="cascade-message"],[data-testid="message-list"]'
    + ',[data-step-rows],table,thead,tbody,tfoot,tr,td,th';
  const INLINE_OR_CONTROL_TAGS = new Set([
    'SPAN', 'A', 'BUTTON', 'SUMMARY', 'LABEL', 'STRONG', 'EM', 'CODE',
    'SMALL', 'B', 'I', 'U', 'MARK', 'SUB', 'SUP', 'TIME', 'BDI', 'BDO',
    'KBD', 'SAMP', 'ABBR', 'CITE', 'Q'
  ]);
  const INTERACTIVE_ROW_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'option']);
  const UNSAFE_GALLERY_CLASS_RE = /(?:^|\s)(?:inline|inline-block|inline-flex|inline-grid|truncate|whitespace-nowrap|flex-row|flex-row-reverse)(?=\s|$)/;
  const FLEX_CLASS_RE = /(?:^|\s)flex(?=\s|$)/;
  const FLEX_COL_CLASS_RE = /(?:^|\s)flex-col(?:-reverse)?(?=\s|$)/;
  const GALLERY_BLOCK_MAX_HOPS = 12;
  const IGNORE = '[data-ag-ws-owned="true"],[data-ag-meter-ui="true"],[data-ag-plugin-i18n="true"],[data-ag-media-gallery],[data-ag-media-lightbox],[data-ag-code-collapse-bar="true"],[data-ag-composer-glow],#ag-context-meter,#ag-meter-root,#ag-context-meter-panel,#ag-community-lounge-page,#ag-context-insights-page,#ag-profile-home-page,#ag-compact-right-pane-root,#ag-sidebar-account-host,#ag-sidebar-account-popover-host,#ag-sidebar-quota-portal-host,#ag-cm-host-settings-nav,#ag-cm-host-settings-page,#ag-cm-host-accounts-page,#ag-context-meter-radial-host,#ag-context-meter-csb-float-host,#ag-context-meter-modal-host,[contenteditable="true"],[data-lexical-editor="true"],pre,textarea,input';
  const PLUGIN_PANEL_ROOT_IDS = new Set([
    'ag-context-meter',
    'context-meter-root',
    'ag-meter-root',
    'ag-context-meter-panel',
    'ag-community-lounge-page',
    'ag-community-floating-card',
    'ag-community-lounge-style',
    'acv-quick-submit-modal',
    'ag-context-insights-page',
    'ag-profile-home-page',
    'ag-compact-right-pane-root',
    'ag-sidebar-account-host',
    'ag-sidebar-account-popover-host',
    'ag-sidebar-quota-portal-host',
    'ag-context-meter-radial-host',
    'ag-context-meter-csb-float-host',
    'ag-context-meter-modal-host',
    'ag-ns-root'
  ]);
  const MEDIA_OR_PREVIEW_QUICK_SELECTOR = 'img,video,' + INLINE + ',' + PREVIEW + ',' + ATTACHMENT_CARD;

  function isPluginOwnPanelNode(node) {
    if (!node) return false;
    let cur = node.nodeType === 1 ? node : (node.parentElement || node.parentNode);
    let guard = 0;
    while (cur && guard < 28) {
      if (cur.nodeType === 1) {
        const id = cur.id;
        if (id && (PLUGIN_PANEL_ROOT_IDS.has(id) || id.startsWith('ag-cm-host-') || id.startsWith('ag-sidebar-account-') || id.startsWith('ag-sidebar-quota-'))) {
          return true;
        }
        if (typeof cur.getAttribute === 'function') {
          if (cur.getAttribute('data-ag-ws-owned') === 'true') return true;
          if (cur.getAttribute('data-ag-meter-ui') === 'true') return true;
          if (cur.getAttribute('data-ag-plugin-i18n') === 'true') return true;
          if (cur.getAttribute('data-ag-media-gallery') !== null) return true;
          if (cur.getAttribute('data-ag-media-lightbox') !== null) return true;
          if (cur.getAttribute('data-ag-code-collapse-bar') === 'true') return true;
          if (cur.getAttribute('data-ag-composer-glow') !== null) return true;
        }
      }
      cur = cur.parentElement || cur.parentNode;
      guard += 1;
    }
    if (cur && cur.nodeType === 1 && typeof cur.closest === 'function') {
      try {
        if (cur.closest('[data-ag-ws-owned="true"], [data-ag-meter-ui="true"], [data-ag-plugin-i18n="true"], #ag-community-lounge-page, #ag-community-floating-card, #ag-context-meter')) {
          return true;
        }
      } catch { }
    }
    return false;
  }

  function isPluginOwnStyleNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag !== 'STYLE' && tag !== 'LINK') return false;
    const id = String(el.id || '');
    if (id.startsWith('ag-')) return true;
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('data-ag-plugin-i18n') !== null || el.getAttribute('data-ag-ws-owned') === 'true' || el.getAttribute('data-ag-meter-ui') === 'true') {
        return true;
      }
    }
    return false;
  }
  const IMAGE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
  const PLAYABLE_VIDEO = /\.(?:mp4|webm|og[gv])$/i;
  const USER_VIDEO_EXT = /\.(?:mp4|webm|og[gv]|mov|m4v|mkv)$/i;
  const OTHER = /\.(?:mp4|webm|og[gv]|heic|heif|tiff?|psd|raw|dng|cr[23]|nef|arw|raf|orf|rw2|mkv|avi|mov|m4v|wmv|flv)$/i;
  const IMAGE_MIME = /^image\/(?:png|jpeg|webp|gif|svg\+xml|bmp|avif|x-icon)$/;
  const VIDEO_MIME = /^video\/(?:mp4|webm|ogg|quicktime|x-m4v|x-matroska)$/;
  const SVG_UNSAFE_RE = /<script\b|javascript:|vbscript:|data:text\/html|\bon[a-z]+\s*=|<foreignObject\b/i;
  const MAX_BYTES = 20 * 1024 * 1024;
  const MAX_REMOTE_MEDIA_CACHE = 32;
  const REMOTE_READ_TIMEOUT_MS = 8000;
  const REMOTE_READ_DIR_TIMEOUT_MS = 5000;
  const REMOTE_READ_MAX_CHUNKS = 64;
  const MAX_REMOTE_SIBLINGS = 200;
  const MAX_VIDEO_FILE_BYTES = 500 * 1024 * 1024;
  const MAX_INLINE_VIDEO_BYTES = 100 * 1024 * 1024;
  const MAX_INLINE_URL_BYTES = 256 * 1024 * 1024;
  const MAX_DATA = 4 * Math.ceil(MAX_BYTES / 3);
  const MAX_CAPTURED_FILES = 24;
  const MAX_THUMB_CACHE = 48;
  const MAX_THUMB_CACHE_BYTES = 64 * 1024 * 1024;
  const MAX_POSTER_CACHE = 32;
  const MAX_THUMB_HD_ENTRIES = 24;
  const MAX_THUMB_HD_BYTES = 48 * 1024 * 1024;
  const MAX_THUMB_KEY_LEN = 512 * 1024;
  const FIBER_WALK_MAX_DEPTH = 40;
  const STEP_FIBER_CID_MAX_DEPTH = 48;
  const HD_UPGRADE_BACKOFF_MS = [1200, 2500, 5000, 8000];
  const MAX_FAILED_MEMORY_URLS = 32;
  const PERMANENT_DISK_REASONS = new Set([
    'image_too_large',
    'permission_denied',
    'symlink_unsafe',
    'unsafe_path',
    'unc_blocked',
    'invalid_media',
    'not_a_file'
  ]);
  const MUTATION_SLICE_BUDGET_MS = 6;
  const MAX_PENDING_MUTATION_NODES = 1200;

  function readThumbCache(cache, key) {
    if (!cache || !key) return '';
    const val = cache.get(key);
    if (!val) return '';
    cache.delete(key);
    cache.set(key, val);
    return val;
  }

  function writeThumbCache(cache, key, val) {
    if (!cache || !key || typeof val !== 'string' || !val) return;
    if (val.length > MAX_THUMB_CACHE_BYTES) return;
    const prev = cache.get(key);
    let total = Number(cache._totalBytes || 0);
    if (prev) {
      total -= prev.length;
      cache.delete(key);
    }
    while (cache.size >= MAX_THUMB_CACHE || (cache.size > 0 && total + val.length > MAX_THUMB_CACHE_BYTES)) {
      const oldestKey = cache.keys().next().value;
      const oldestVal = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldestVal) total -= oldestVal.length;
    }
    cache.set(key, val);
    cache._totalBytes = Math.max(0, total + val.length);
  }
  const GALLERY_INITIAL_VISIBLE = 12;
  const LARGE_GALLERY_OFFSCREEN_THRESHOLD = 40;
  const MERMAID_CENTER_STYLE_ID = 'ag-mermaid-center-style';
  const LITE_MODE_ATTR = 'data-ag-lite-mode';
  const LITE_MODE_EVENT_NAMES = Object.freeze(['ag:lite-mode-changed', 'ag-lite-mode-change']);
  const CHROME_IDLE_MS = 2400;
  const GIF_RE = /\.gif$/i;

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

  function applyHostLiteModeAttr(hostEl, active) {
    if (!hostEl) return;
    if (active) {
      if (typeof hostEl.setAttribute === 'function' && (typeof hostEl.getAttribute !== 'function' || hostEl.getAttribute(LITE_MODE_ATTR) !== 'true')) {
        hostEl.setAttribute(LITE_MODE_ATTR, 'true');
      }
    } else if (typeof hostEl.removeAttribute === 'function' && (typeof hostEl.getAttribute !== 'function' || hostEl.getAttribute(LITE_MODE_ATTR) !== null)) {
      hostEl.removeAttribute(LITE_MODE_ATTR);
    }
  }

  const HOST_CONVERSATION_WIDTH_REM = Object.freeze({
    narrow: 40,
    default: 48,
    wide: 60,
    full: Infinity
  });

  function normalizeConversationWidthPreset(raw) {
    if (raw === 2 || raw === '2') return 'narrow';
    if (raw === 1 || raw === '1') return 'default';
    if (raw === 3 || raw === '3') return 'wide';
    if (raw === 4 || raw === '4') return 'full';
    const s = String(raw || '').trim().toUpperCase();
    if (s === 'CONVERSATION_WIDTH_NARROW' || s === 'NARROW') return 'narrow';
    if (s === 'CONVERSATION_WIDTH_WIDE' || s === 'WIDE') return 'wide';
    if (s === 'CONVERSATION_WIDTH_FULL' || s === 'FULL') return 'full';
    if (s === 'CONVERSATION_WIDTH_DEFAULT' || s === 'DEFAULT') return 'default';
    return null;
  }

  function parseCssLengthToPx(rawVal, rootFontPx = 16, viewportW = 1280) {
    const s = String(rawVal || '').trim().toLowerCase();
    if (!s) return null;
    if (s === 'none' || s === '100%' || s === '100vw') return Infinity;
    const remM = s.match(/^([0-9]+(?:\.[0-9]+)?)rem$/);
    if (remM) return parseFloat(remM[1]) * rootFontPx;
    const pxM = s.match(/^([0-9]+(?:\.[0-9]+)?)px$/);
    if (pxM) return parseFloat(pxM[1]);
    const vwM = s.match(/^([0-9]+(?:\.[0-9]+)?)vw$/);
    if (vwM) return (parseFloat(vwM[1]) / 100) * viewportW;
    return null;
  }

  function resolveHostConversationWidthSpec(configPreset, doc = (typeof document !== 'undefined' ? document : null), win = (typeof window !== 'undefined' ? window : null), cachedRootStyle = null) {
    const viewportW = (win && Number.isFinite(win.innerWidth) && win.innerWidth > 0) ? win.innerWidth : 1280;
    let rootFontPx = 16;
    let cssMaxVar = '';
    if (cachedRootStyle && typeof cachedRootStyle === 'object') {
      if (Number.isFinite(cachedRootStyle.rootFontPx) && cachedRootStyle.rootFontPx >= 10 && cachedRootStyle.rootFontPx <= 32) {
        rootFontPx = cachedRootStyle.rootFontPx;
      }
      cssMaxVar = String(cachedRootStyle.cssMaxVar || '').trim();
    } else {
      try {
        if (doc?.documentElement && typeof win?.getComputedStyle === 'function') {
          const cs = win.getComputedStyle(doc.documentElement);
          const fsPx = parseFloat(cs.fontSize);
          if (Number.isFinite(fsPx) && fsPx >= 10 && fsPx <= 32) rootFontPx = fsPx;
          cssMaxVar = String(cs.getPropertyValue('--max-conversation-width') || '').trim();
        }
      } catch { }
    }
    const fromConfig = normalizeConversationWidthPreset(configPreset);
    let tier = fromConfig || 'default';
    let capPx = null;
    let hasExplicitCap = false;
    if (cssMaxVar) {
      const parsedCss = parseCssLengthToPx(cssMaxVar, rootFontPx, viewportW);
      if (parsedCss != null) {
        if (!Number.isFinite(parsedCss)) {
          tier = 'full';
          capPx = Infinity;
          hasExplicitCap = false;
        } else {
          capPx = Math.max(viewportW * 0.3, parsedCss);
          const remEquiv = parsedCss / rootFontPx;
          tier = remEquiv <= 43 ? 'narrow' : (remEquiv <= 53 ? 'default' : 'wide');
          hasExplicitCap = true;
        }
      }
    }
    if (capPx == null) {
      const rem = HOST_CONVERSATION_WIDTH_REM[tier] ?? 48;
      capPx = Number.isFinite(rem) ? Math.max(viewportW * 0.3, rem * rootFontPx) : Infinity;
      hasExplicitCap = Boolean(fromConfig && Number.isFinite(rem));
    }
    return { tier, capPx, hasExplicitCap, rootFontPx, cssMaxVar };
  }

  function assignMasonryColumns(count, aspects, cols, colW) {
    const safeCols = Math.max(1, Math.min(count, Math.round(Number(cols) || 2)));
    const safeColW = Math.max(120, Number(colW) || 260);
    const colHeights = new Array(safeCols).fill(0);
    const columns = Array.from({ length: safeCols }, () => []);
    const boxHeights = new Array(count);
    for (let i = 0; i < count; i++) {
      const rawA = Number(aspects?.[i]);
      const a = Number.isFinite(rawA) && rawA > 0 ? rawA : 0.66;
      const boxH = Math.max(160, Math.min(460, Math.round(safeColW / a)));
      boxHeights[i] = boxH;
      let bestCol = 0;
      for (let c = 1; c < safeCols; c++) {
        if (colHeights[c] < colHeights[bestCol]) bestCol = c;
      }
      columns[bestCol].push(i);
      colHeights[bestCol] += boxH + 46;
    }
    return { columns, boxHeights };
  }

  function ensureMermaidCenterStyle() {
    if (typeof document === 'undefined' || !document.head) return;
    const css = `
      [data-testid="conversation-view"] .mermaid-wrapper,
      [data-markdown-root] .mermaid-wrapper {
        margin-inline: auto !important;
      }
      [data-testid="conversation-view"] .mermaid-wrapper:focus-visible,
      [data-markdown-root] .mermaid-wrapper:focus-visible {
        outline: 2px solid var(--ag-host-accent, var(--primary, #3274f6));
        outline-offset: 2px;
      }
      [data-testid="conversation-view"] > div > div.pointer-events-none.bottom-0[style*="linear-gradient"][style*="--background"] {
        left: 0 !important;
        right: 0 !important;
      }
    `;
    const existing = document.getElementById?.(MERMAID_CENTER_STYLE_ID);
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return;
    }
    const st = document.createElement('style');
    st.id = MERMAID_CENTER_STYLE_ID;
    st.textContent = css;
    document.head.appendChild(st);
  }

  function isDynamicMediaItem(item) {
    return Boolean(item && (item.mediaKind === 'video' || GIF_RE.test(item.name || '')));
  }

  function partitionBalanced(n, maxCols) {
    if (!Number.isInteger(n) || n <= 0) return [];
    const cap = Math.max(1, Number(maxCols) || 1);
    if (cap === 1) return Array(n).fill(1);
    if (n <= 2) return [Math.min(n, cap)];
    if (n === 4 && cap >= 2) return [2, 2];
    if (n === 6 && cap >= 3) return [3, 3];
    if (n === 9 && cap >= 3) return [3, 3, 3];
    if (n <= cap) return [n];
    const rows = Math.ceil(n / cap);
    const base = Math.floor(n / rows);
    const rem = n % rows;
    const out = [];
    for (let r = 0; r < rows; r++) out.push(r < rem ? base + 1 : base);
    return out;
  }

  function planGalleryLayout(items, containerWidth, aspects = []) {
    const count = Array.isArray(items) ? items.length : 0;
    const w = Number.isFinite(Number(containerWidth)) && Number(containerWidth) > 0 ? Number(containerWidth) : 720;

    const maxStaticCols = w >= 680 ? 4 : (w >= 480 ? 3 : (w >= 320 ? 2 : 1));
    const maxDynamicCols = w >= 380 ? 2 : 1;
    if (count === 0) return { mode: 'grid', masonryCols: 0, rows: [] };

    const getAspect = i => {
      const a = Number(aspects[i]);
      return Number.isFinite(a) && a > 0 ? a : null;
    };
    const hasAnyDynamic = items.some(isDynamicMediaItem);
    const allStatic = !hasAnyDynamic;

    if (allStatic && count >= 4 && w >= 420) {
      const known = [];
      for (let i = 0; i < count; i++) {
        const a = getAspect(i);
        if (a !== null) known.push(a);
      }
      if (known.length >= 4 && known.filter(a => a < 0.85).length / known.length >= 0.75) {
        const masonryCols = count === 4
          ? 2
          : Math.min(count, w >= 880 && count >= 8 ? 4 : (w >= 540 ? 3 : 2));
        return {
          mode: 'masonry',
          masonryCols,
          rows: [items.map((_, i) => ({ index: i, span: 12 / masonryCols, rowCols: masonryCols }))]
        };
      }
    }

    if (count === 1) {
      return { mode: 'single', masonryCols: 0, rows: [[{ index: 0, span: 12, rowCols: 1 }]] };
    }
    if (count === 2 && allStatic) {
      const hasWide = getAspect(0) >= 2.2 || getAspect(1) >= 2.2;
      if (hasWide || maxStaticCols === 1) {
        return {
          mode: 'pair', masonryCols: 0, stacked: true,
          rows: [[{ index: 0, span: 12, rowCols: 1 }], [{ index: 1, span: 12, rowCols: 1 }]]
        };
      }
      return { mode: 'pair', masonryCols: 0, rows: [[{ index: 0, span: 6, rowCols: 2 }, { index: 1, span: 6, rowCols: 2 }]] };
    }
    if (count === 3 && allStatic) {
      if (maxStaticCols === 1) {
        return { mode: 'bento', masonryCols: 0, rows: [[{ index: 0, span: 12, rowCols: 1 }], [{ index: 1, span: 12, rowCols: 1 }], [{ index: 2, span: 12, rowCols: 1 }]] };
      }
      const subWide = getAspect(1) >= 2.2 || getAspect(2) >= 2.2;
      if (subWide) {
        return { mode: 'bento', masonryCols: 0, rows: [[{ index: 0, span: 12, rowCols: 1 }], [{ index: 1, span: 12, rowCols: 1 }], [{ index: 2, span: 12, rowCols: 1 }]] };
      }
      return {
        mode: 'bento', masonryCols: 0,
        rows: [
          [{ index: 0, span: 12, rowCols: 1 }],
          [{ index: 1, span: 6, rowCols: 2 }, { index: 2, span: 6, rowCols: 2 }]
        ]
      };
    }

    const runs = [];
    for (let i = 0; i < count; i++) {
      const dyn = isDynamicMediaItem(items[i]);
      const wide = !dyn && getAspect(i) >= 2.2;
      const runKind = wide ? 'wide' : (dyn ? 'dynamic' : 'static');
      const last = runs[runs.length - 1];
      if (last && last.kind === runKind && runKind !== 'wide') {
        last.indices.push(i);
      } else {
        runs.push({ kind: runKind, indices: [i] });
      }
    }
    const mixedTiers = runs.length > 1;
    const rows = [];
    const emitBalancedRun = (indices, cap, opts = {}) => {
      const { isDynamic = false, keepFour = false, orientation = 'auto' } = opts;
      const rowCounts = (keepFour && indices.length === 4 && cap >= 4)
        ? [4]
        : partitionBalanced(indices.length, cap);
      let cursor = 0;
      for (const rc of rowCounts) {
        const span = Math.max(1, Math.round(12 / rc));
        const row = [];
        for (let k = 0; k < rc && cursor < indices.length; k++, cursor++) {
          row.push({ index: indices[cursor], span, rowCols: rc, isDynamic, orientation });
        }
        if (row.length) rows.push(row);
      }
    };
    for (const run of runs) {
      if (run.kind === 'wide') {
        rows.push([{ index: run.indices[0], span: 12, rowCols: 1, orientation: 'wide' }]);
        continue;
      }
      const cap = run.kind === 'dynamic' ? maxDynamicCols : maxStaticCols;
      if (run.kind === 'static' && run.indices.length >= 4) {
        const landscape = [];
        const portrait = [];
        let unknown = 0;
        for (const idx of run.indices) {
          const a = getAspect(idx);
          if (a === null) unknown++;
          else if (a < 0.85) portrait.push(idx);
          else landscape.push(idx);
        }
        if (unknown === 0 && landscape.length >= 2 && portrait.length >= 2) {
          emitBalancedRun(landscape, cap, { keepFour: mixedTiers, orientation: 'landscape' });
          emitBalancedRun(portrait, cap, { keepFour: false, orientation: 'portrait' });
          continue;
        }
      }
      emitBalancedRun(run.indices, cap, {
        isDynamic: run.kind === 'dynamic',
        keepFour: run.kind === 'static' && mixedTiers
      });
    }
    return { mode: 'grid', masonryCols: 0, rows };
  }

  function element(tag, text) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    return el;
  }

  function button(action, label, text = label, svgHtml = '') {
    const el = element('button', svgHtml ? null : text);
    el.type = 'button';
    el.dataset.action = action;
    el.setAttribute('aria-label', label);
    el.title = label;
    if (svgHtml) {
      el.innerHTML = svgHtml;
      if (text && text !== label) {
        const span = element('span', text);
        span.className = 'ag-lb-btn-lbl';
        el.append(span);
      }
    }
    return el;
  }

  const LB_ICONS = Object.freeze({
    prev: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5L5.5 8L10 12.5"/></svg>',
    next: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5L10.5 8L6 12.5"/></svg>',
    edgePrev: '<svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor" aria-hidden="true"><path d="M8.5 2.5Q8.5 1.2 7.41 1.91L2.19 5.29Q1.1 6 2.19 6.71L7.41 10.09Q8.5 10.8 8.5 9.5Z"/></svg>',
    edgeNext: '<svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor" aria-hidden="true"><path d="M1.5 2.5Q1.5 1.2 2.59 1.91L7.81 5.29Q8.9 6 7.81 6.71L2.59 10.09Q1.5 10.8 1.5 9.5Z"/></svg>',
    copy: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/><path d="M10.5 5.5V3.9A1.4 1.4 0 0 0 9.1 2.5H3.9A1.4 1.4 0 0 0 2.5 3.9v5.2a1.4 1.4 0 0 0 1.4 1.4h1.6"/></svg>',
    copied: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4l3.1 3.1 6.5-6.8"/></svg>',
    close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
    zoomOut: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.6"/><path d="M5.2 7.2h4M10.7 10.7L14 14"/></svg>',
    zoomIn: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.6"/><path d="M5.2 7.2h4M7.2 5.2v4M10.7 10.7L14 14"/></svg>',
    reset: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3"/></svg>',
    rotate: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 7.8A5 5 0 1 1 11.4 4.1"/><path d="M13 3v2.8h-2.8"/></svg>',
    play: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4.5 3.1a.6.6 0 0 1 .9-.52l8.1 4.9a.6.6 0 0 1 0 1.04l-8.1 4.9a.6.6 0 0 1-.9-.52V3.1z"/></svg>',
    pause: '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3" width="3.2" height="10" rx="1"/><rect x="9.3" y="3" width="3.2" height="10" rx="1"/></svg>',
    mute: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2h2.6l3.4-2.9v9.4L5.1 9.8H2.5z"/><path d="M11 6l3 4M14 6l-3 4"/></svg>',
    volume: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2h2.6l3.4-2.9v9.4L5.1 9.8H2.5z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>',
    back: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.2L3.5 8l4 3.8M12.5 4.2L8.5 8l4 3.8"/></svg>',
    forward: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 4.2L7.5 8l-4 3.8M8.5 4.2L12.5 8l-4 3.8"/></svg>',
    prevFrame: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3.5v9M11.8 4L6.8 8l5 4z"/></svg>',
    nextFrame: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5v9M4.2 4l5 4-5 4z"/></svg>',
    pip: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.8"/><rect x="7.8" y="7.4" width="4.4" height="3.6" rx=".8" fill="currentColor" stroke="none"/></svg>',
    snapshot: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.4 5.2h2.1l1.1-1.6h4.8l1.1 1.6h2.1a1.2 1.2 0 0 1 1.2 1.2v5.4a1.2 1.2 0 0 1-1.2 1.2H2.4a1.2 1.2 0 0 1-1.2-1.2V6.4a1.2 1.2 0 0 1 1.2-1.2z"/><circle cx="8" cy="8.9" r="2.2"/></svg>',
    open: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M13.3 2.7L7.5 8.5M12.5 9.2v3.3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3.3"/></svg>',
    folder: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.2 4.5a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.5h4.9a1.2 1.2 0 0 1 1.2 1.2v5.6a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2z"/></svg>',
    backdropBlur: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="2.3" width="12.4" height="11.4" rx="2.2" opacity=".55"/><rect x="4.5" y="4.8" width="7" height="6.4" rx="1.2"/><path d="M3.1 4.2h.01M12.9 4.2h.01M3.1 11.8h.01M12.9 11.8h.01" stroke-width="1.9"/></svg>',
    backdropTransparent: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="2.3" width="12.4" height="11.4" rx="2.2" stroke-dasharray="2.1 2.1"/><rect x="4.6" y="4.9" width="6.8" height="6.2" rx="1.2"/></svg>',
    fullscreenEnter: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6.2V2.5h3.7M9.8 2.5h3.7v3.7M2.5 9.8v3.7h3.7M13.5 9.8v3.7H9.8"/></svg>',
    fullscreenExit: '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 2.5v3.7H2.5M9.8 2.5v3.7h3.7M2.5 9.8h3.7v3.7M13.5 9.8H9.8v3.7"/></svg>'
  });

  const BACKDROP_MODE_STORAGE_KEY = 'ag_media_lightbox_backdrop_mode';

  function normalizeBackdropMode(raw) {
    return raw === 'transparent' ? 'transparent' : 'blur';
  }

  function readStoredBackdropMode() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        return normalizeBackdropMode(localStorage.getItem(BACKDROP_MODE_STORAGE_KEY));
      }
    } catch { }
    return 'blur';
  }

  function writeStoredBackdropMode(nextMode) {
    const modeVal = normalizeBackdropMode(nextMode);
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(BACKDROP_MODE_STORAGE_KEY, modeVal);
      }
    } catch { }
    return modeVal;
  }

  function resolveLbText(rawVal, key, fallback) {
    return (typeof rawVal === 'string' && rawVal && rawVal !== key) ? rawVal : fallback;
  }

  function formatDuration(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = n => (n < 10 ? '0' + n : String(n));
    return hrs > 0 ? hrs + ':' + pad(mins) + ':' + pad(secs) : mins + ':' + pad(secs);
  }

  function markOwned(host) {
    host.dataset.agWsOwned = 'true';
    if (typeof markPluginOwnedNode === 'function') markPluginOwnedNode(host);
    else {
      host.dataset.agPluginI18n = 'true';
      host.classList.add('ag-i18n-skip-editor-instance');
    }
  }

  function mountShadow(host, css) {
    markOwned(host);
    const root = host.attachShadow({ mode: 'open' });
    if (!(typeof globalThis !== 'undefined' && typeof globalThis.__AGAdoptSharedShadowCss === 'function' && globalThis.__AGAdoptSharedShadowCss(root, `ag-media-lightbox-${css.length}`, css))) {
      root.append(element('style', css));
    }
    return root;
  }

  function localItem(raw, fileUrlOnly = false) {
    if (!raw || typeof raw !== 'string' || raw.length > 32768 || /[\0-\x1f\x7f]/.test(raw)) return null;
    let file = raw;
    if (/^file:/i.test(raw)) {
      if (!/^file:\/\/\/[^/\\]/i.test(raw) || /\\|%(?:5c|2f)/i.test(raw)) return null;
      try { file = decodeURIComponent(new URL(raw).pathname); } catch { return null; }
    } else if (fileUrlOnly || !/^(?:[a-z]:[\\/]|\/[^/\\])/i.test(raw)) return null;
    const name = file.split(/[\\/]/).pop();
    if (!name || /^[.$]|^~\$/.test(name) || (!IMAGE.test(name) && !OTHER.test(name))) return null;
    return {
      name,
      path: raw,
      mediaKind: IMAGE.test(name) ? 'image' : (PLAYABLE_VIDEO.test(name) ? 'video' : 'metadata')
    };
  }

  function itemForLink(el, fileUrlOnly) {
    if (!el || el.closest(IGNORE)) return null;
    return localItem(el.getAttribute('href') || el.dataset.uri || el.dataset.filePath || el.dataset.localPath, fileUrlOnly);
  }

  function assistantImage(img) {
    if (!img.closest(ASSISTANT) || img.closest(IGNORE + ',' + USER + ',' + COMPOSER + ',' + PREVIEW)) return null;
    const anchor = img.closest('a[href]');
    if (anchor && !/^file:/i.test(anchor.getAttribute('href'))) return null;
    const item = localItem(img.getAttribute('src'), true);
    return item && IMAGE.test(item.name) ? item : null;
  }

  function resolveCurrentFiber(fiber) {
    if (!fiber || typeof fiber !== 'object') return null;
    const alt = fiber.alternate;
    if (!alt || typeof alt !== 'object') return fiber;

    try {
      let a = fiber;
      let b = alt;
      let guard = 0;
      while (guard++ < 4096) {
        const parentA = a.return;
        if (!parentA) break;
        const parentB = parentA.alternate;
        if (!parentB) {
          const next = parentA.return;
          if (next) {
            a = b = next;
            continue;
          }
          break;
        }
        if (parentA.child === parentB.child) {
          let child = parentA.child;
          let childGuard = 0;
          while (child && childGuard++ < 4096) {
            if (child === a) return fiber;
            if (child === b) return alt;
            child = child.sibling;
          }
          return fiber;
        }
        if (a.return !== b.return) {
          a = parentA;
          b = parentB;
        } else {
          let matched = false;
          let child = parentA.child;
          let childGuard = 0;
          while (child && childGuard++ < 4096) {
            if (child === a) {
              matched = true;
              a = parentA;
              b = parentB;
              break;
            }
            if (child === b) {
              matched = true;
              a = parentB;
              b = parentA;
              break;
            }
            child = child.sibling;
          }
          if (!matched) {
            child = parentB.child;
            childGuard = 0;
            while (child && childGuard++ < 4096) {
              if (child === a) {
                matched = true;
                a = parentB;
                b = parentA;
                break;
              }
              if (child === b) {
                matched = true;
                a = parentA;
                b = parentB;
                break;
              }
              child = child.sibling;
            }
            if (!matched) return fiber;
          }
        }
        if (a.alternate !== b) return fiber;
      }
      if (a.tag === 3 && a.stateNode && a.stateNode.current) {
        return a.stateNode.current === a ? fiber : alt;
      }
    } catch {  }
    return fiber;
  }

  function safeReadFiber(node) {
    if (!node || typeof node !== 'object') return null;
    try {
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
          return resolveCurrentFiber(node[k] || null);
        }
      }
    } catch {  }
    return null;
  }

  function safeReadReactProps(node) {
    if (!node || typeof node !== 'object') return null;
    try {
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i].startsWith('__reactProps$')) return node[keys[i]] || null;
      }
    } catch {  }
    return null;
  }

  function unwrapActionLabel(val, allowSpacedPrefix = true) {
    const raw = String(val || '').trim();
    if (!raw) return '';

    const qm = raw.match(QUOTED_ACTION_LABEL_RE);
    if (qm) return qm[1].trim();
    if (allowSpacedPrefix) {
      const sm = raw.match(SPACED_ACTION_LABEL_RE);
      if (sm) {
        let inner = sm[1].trim();
        if ((inner.startsWith('"') && inner.endsWith('"'))
          || (inner.startsWith("'") && inner.endsWith("'"))
          || (inner.startsWith('\u201c') && inner.endsWith('\u201d'))
          || (inner.startsWith('\u300c') && inner.endsWith('\u300d'))) {
          inner = inner.slice(1, -1).trim();
        }
        return inner;
      }
    }
    return raw;
  }

  function isMeaningfulAlt(val) {
    const raw = String(val || '').trim();
    if (!raw || GENERIC_ALT_RE.test(raw)) return false;
    const qm = raw.match(QUOTED_ACTION_LABEL_RE);
    if (qm && GENERIC_ALT_RE.test(qm[1].trim())) return false;
    const sm = raw.match(SPACED_ACTION_LABEL_RE);
    if (sm) {
      let inner = sm[1].trim();
      if ((inner.startsWith('"') && inner.endsWith('"'))
        || (inner.startsWith("'") && inner.endsWith("'"))
        || (inner.startsWith('\u201c') && inner.endsWith('\u201d'))
        || (inner.startsWith('\u300c') && inner.endsWith('\u300d'))) {
        inner = inner.slice(1, -1).trim();
      }
      if (!inner || GENERIC_ALT_RE.test(inner)) return false;
    }
    return true;
  }

  function normalizeAttachmentNameForCompare(val) {
    const raw = String(val || '').trim();
    return isMeaningfulAlt(raw) ? raw.toLowerCase() : '';
  }

  function decodeCidCandidate(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.includes('%')) {
      try {
        const decoded = decodeURIComponent(trimmed).trim();
        if (decoded) return decoded;
      } catch { }
    }
    return trimmed;
  }

  function isRemoteControlConversationId(raw) {
    const s = String(raw || '').trim();
    return Boolean(s && !s.includes('..') && REMOTE_CONTROL_CID_RE.test(s));
  }

  function isSafeConversationId(val) {
    if (typeof val !== 'string') return false;
    const s = val.trim();
    if (!s || s.includes('..')) return false;
    return SAFE_CONVERSATION_ID_RE.test(s) || REMOTE_CONTROL_CID_RE.test(s);
  }

  function isTruncatedHexConversationId(val) {
    if (typeof val !== 'string') return false;
    const s = val.trim();
    if (!s) return false;
    if (FULL_UUID_RE.test(s) || HEX_32_RE.test(s) || REMOTE_CONTROL_CID_RE.test(s)) return false;
    return HEX_OR_DASH_ONLY_RE.test(s);
  }

  function isUsableConversationId(val, fromUrl = false) {
    if (!isSafeConversationId(val)) return false;
    const s = val.trim();
    if (isRemoteControlConversationId(s)) return true;
    if (isTruncatedHexConversationId(s)) return false;
    if (fromUrl && !FULL_UUID_RE.test(s) && !HEX_32_RE.test(s) && s.length < 10) return false;
    return true;
  }

  function isPermanentDiskError(data) {
    if (!data || data.ok !== false) return false;
    const code = String(data.reason || data.errorCode || '').trim();
    return Boolean(code && PERMANENT_DISK_REASONS.has(code));
  }

  function shouldTryMigratedDiskPath(data) {
    if (!data) return true;
    if (data.ok === false) return !isPermanentDiskError(data);
    return Boolean(data.kind === 'metadata' && !imageSource(data));
  }

  function extractShortUrlHexPrefix() {
    try {
      if (typeof location !== 'undefined' && typeof location.pathname === 'string') {
        const pm = location.pathname.match(/\/(?:c|conversation|cascade)\/([0-9a-f-]{6,24})(?:\/|$)/i);
        if (pm && isTruncatedHexConversationId(pm[1])) return pm[1].trim().toLowerCase();
      }
    } catch {  }
    return '';
  }

  function extractConversationIdFromObject(obj) {
    if (!obj || typeof obj !== 'object') return '';
    try {
      const candidates = [
        obj.cascadeId,
        obj.conversationId,
        obj.activeConversationId,
        obj.currentConversationId,
        obj.activeCascadeId,
        obj.currentCascadeId,
        obj.value?.cascadeId,
        obj.value?.conversationId,
        obj.value?.activeConversationId,
        obj.value?.currentConversationId,
        obj.value?.activeCascadeId,
        obj.value?.currentCascadeId,
        obj.conversation?.cascadeId,
        obj.conversation?.conversationId,
        obj.activeConversation?.cascadeId,
        obj.activeConversation?.conversationId,
        obj.currentConversation?.cascadeId,
        obj.currentConversation?.conversationId,
        obj.state?.cascadeId,
        obj.state?.conversationId,
        obj.data?.cascadeId,
        obj.data?.conversationId,
        obj.params?.cascadeId,
        obj.params?.conversationId,
        obj.routeParams?.cascadeId,
        obj.routeParams?.conversationId
      ];
      for (let i = 0; i < candidates.length; i++) {
        const c = decodeCidCandidate(candidates[i]);
        if (c && isUsableConversationId(c, false)) return c;
      }
      const strictUuidCandidates = [
        obj.conversation?.id,
        obj.activeConversation?.id,
        obj.currentConversation?.id,
        obj.value?.conversation?.id,
        obj.params?.id,
        obj.routeParams?.id,
        obj.sessionId,
        obj.value?.sessionId
      ];
      for (let i = 0; i < strictUuidCandidates.length; i++) {
        const u = decodeCidCandidate(strictUuidCandidates[i]);
        if (u && (FULL_UUID_RE.test(u) || isRemoteControlConversationId(u))) return u;
      }
      const locPath = typeof obj.location === 'string'
        ? obj.location
        : (typeof obj.location?.pathname === 'string' ? obj.location.pathname : '');
      if (locPath) {
        const lm = locPath.match(/\/(?:c|conversation|cascade)\/([^/?#]+)(?:\/|$)/i);
        if (lm) {
          let seg = lm[1];
          try { seg = decodeURIComponent(seg); } catch { }
          const parts = seg.split('+');
          for (let i = 0; i < parts.length; i++) {
            const part = parts[i].trim();
            if (FULL_UUID_RE.test(part) || HEX_32_RE.test(part) || isRemoteControlConversationId(part)) return part;
          }
        }
      }
      const locSearch = typeof obj.location === 'string'
        ? (obj.location.includes('?') ? obj.location.slice(obj.location.indexOf('?')).split('#')[0] : '')
        : (typeof obj.location?.search === 'string' ? obj.location.search : '');
      if (locSearch) {
        try {
          const sp = new URLSearchParams(locSearch);
          const qKeys = ['conversationId', 'cascadeId', 'sessionId', 'focused', 'cid'];
          for (let i = 0; i < qKeys.length; i++) {
            const qv = decodeCidCandidate(sp.get(qKeys[i]) || '');
            if (qv && (FULL_UUID_RE.test(qv) || HEX_32_RE.test(qv) || isRemoteControlConversationId(qv))) return qv;
          }
        } catch { }
      }
    } catch {  }
    return '';
  }

  function extractConversationIdFromFiber(fiber, urlHexPrefix = '') {
    if (!fiber || typeof fiber !== 'object') return null;
    let bareUuid = '';
    const considerBareString = (raw) => {
      if (typeof raw !== 'string') return '';
      const trimmed = decodeCidCandidate(raw);
      if (isRemoteControlConversationId(trimmed)) return trimmed;
      if (!FULL_UUID_RE.test(trimmed)) return '';
      if (urlHexPrefix && trimmed.toLowerCase().startsWith(urlHexPrefix)) return trimmed;
      if (!bareUuid) bareUuid = trimmed;
      return '';
    };
    try {
      const fromMemo = extractConversationIdFromObject(fiber.memoizedProps);
      if (fromMemo) return { id: fromMemo, confidence: 'named' };
      if (fiber.pendingProps && fiber.pendingProps !== fiber.memoizedProps) {
        const fromPending = extractConversationIdFromObject(fiber.pendingProps);
        if (fromPending) return { id: fromPending, confidence: 'named' };
      }

      const ctxValues = [
        fiber.type?._context?._currentValue,
        fiber.type?._context?._currentValue2
      ];
      for (let i = 0; i < ctxValues.length; i++) {
        const v = ctxValues[i];
        if (v && typeof v === 'object') {
          const found = extractConversationIdFromObject(v);
          if (found) return { id: found, confidence: 'named' };
        }
      }

      const collectedBareStrings = [];
      if (typeof fiber.memoizedProps?.value === 'string') collectedBareStrings.push(fiber.memoizedProps.value);
      if (fiber.pendingProps && fiber.pendingProps !== fiber.memoizedProps && typeof fiber.pendingProps?.value === 'string') {
        collectedBareStrings.push(fiber.pendingProps.value);
      }
      for (let i = 0; i < ctxValues.length; i++) {
        if (typeof ctxValues[i] === 'string') collectedBareStrings.push(ctxValues[i]);
      }
      let dep = fiber.dependencies?.firstContext;
      let guard = 0;
      while (dep && typeof dep === 'object' && guard++ < 32) {
        const values = [dep.memoizedValue, dep.context?._currentValue, dep.context?._currentValue2];
        for (let i = 0; i < values.length; i++) {
          const v = values[i];
          if (v && typeof v === 'object') {
            const found = extractConversationIdFromObject(v);
            if (found) return { id: found, confidence: 'named' };
          } else if (typeof v === 'string') {
            collectedBareStrings.push(v);
          }
        }
        dep = dep.next;
      }
      for (let i = 0; i < collectedBareStrings.length; i++) {
        const prefixHit = considerBareString(collectedBareStrings[i]);
        if (prefixHit) return { id: prefixHit, confidence: 'named' };
      }
      if (bareUuid) return { id: bareUuid, confidence: 'bare' };
    } catch {  }
    return null;
  }

  function readUsableDomConversationIdAttr(el) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    const attrs = ['data-cascade-id', 'data-conversation-id', 'data-session-id'];
    for (let i = 0; i < attrs.length; i++) {
      const val = decodeCidCandidate(el.getAttribute(attrs[i]) || '');
      if (isUsableConversationId(val, false)) return val;
    }
    return '';
  }

  function extractUrlConversationIds(rawPathOrHash) {
    if (typeof rawPathOrHash !== 'string' || !rawPathOrHash) return [];
    const splitMatch = rawPathOrHash.match(/\/(?:c|conversation|cascade)\/([^/?#]+)(?:\/|$)/i);
    if (!splitMatch) return [];
    let rawSegment = splitMatch[1];
    try { rawSegment = decodeURIComponent(rawSegment); } catch { }
    return rawSegment
      .split('+')
      .map(part => decodeCidCandidate(part))
      .filter(part => isUsableConversationId(part, true));
  }

  function extractConversationIdFromDomOrUrl(node, getConversationId = null) {
    try {
      let cur = node && node.nodeType === 1 ? node : node?.parentElement;
      let guard = 0;
      while (cur && guard++ < 32) {
        const attrCid = readUsableDomConversationIdAttr(cur);
        if (attrCid) return attrCid;
        cur = cur.parentElement;
      }
      const ownView = node?.closest?.('[data-testid="conversation-view"]') || null;
      const allViews = typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
        ? Array.from(document.querySelectorAll('[data-testid="conversation-view"]'))
        : [];
      if (ownView) {
        const ownCid = readUsableDomConversationIdAttr(ownView);
        if (ownCid) return ownCid;
      } else if (allViews.length === 1) {
        const singleCid = readUsableDomConversationIdAttr(allViews[0]);
        if (singleCid) return singleCid;
      }
      if (typeof location !== 'undefined') {
        let focusedId = '';
        let queryCid = '';
        const searchSources = [];
        if (typeof location.search === 'string' && location.search) searchSources.push(location.search);
        if (typeof location.hash === 'string' && location.hash.includes('?')) {
          searchSources.push(location.hash.slice(location.hash.indexOf('?')));
        }
        for (let sIdx = 0; sIdx < searchSources.length; sIdx++) {
          try {
            const sp = new URLSearchParams(searchSources[sIdx]);
            if (!focusedId) {
              const focusedParam = decodeCidCandidate(sp.get('focused') || '');
              if (isUsableConversationId(focusedParam, true)) focusedId = focusedParam;
            }
            if (!queryCid) {
              const qKeys = ['conversationId', 'cascadeId', 'sessionId', 'cid'];
              for (let k = 0; k < qKeys.length; k++) {
                const qVal = decodeCidCandidate(sp.get(qKeys[k]) || '');
                if (isUsableConversationId(qVal, true)) {
                  queryCid = qVal;
                  break;
                }
              }
            }
          } catch { }
        }
        let urlIds = typeof location.pathname === 'string' ? extractUrlConversationIds(location.pathname) : [];
        if (!urlIds.length && typeof location.hash === 'string' && location.hash) {
          urlIds = extractUrlConversationIds(location.hash);
        }
        if (urlIds.length === 1) return urlIds[0];
        if (urlIds.length >= 2) {
          const paneIdx = ownView ? allViews.indexOf(ownView) : -1;
          if (ownView && allViews.length >= 2 && paneIdx >= 0 && paneIdx < urlIds.length) {
            return urlIds[paneIdx];
          }
          if (focusedId) return focusedId;
          if (paneIdx >= 0 && paneIdx < urlIds.length) return urlIds[paneIdx];
          if (allViews.length >= 2) {
            const focusedViewIdx = allViews.findIndex(v => v.getAttribute?.('data-focused') === 'true');
            if (focusedViewIdx >= 0 && focusedViewIdx < urlIds.length) return urlIds[focusedViewIdx];
          }
          return urlIds[0];
        }
        const inNonFocusedPane = allViews.length > 1 && ownView && ownView.getAttribute?.('data-focused') !== 'true';
        if (focusedId && !inNonFocusedPane) return focusedId;
        if (queryCid && !inNonFocusedPane) return queryCid;
      }
      if (typeof getConversationId === 'function') {
        const external = decodeCidCandidate(String(getConversationId() || ''));
        if (isUsableConversationId(external, false)) {
          const urlHexPrefix = extractShortUrlHexPrefix();
          const inMultiPaneOtherView = allViews.length > 1 && ownView && ownView.getAttribute?.('data-focused') !== 'true';
          if (!inMultiPaneOtherView && (!urlHexPrefix || external.toLowerCase().startsWith(urlHexPrefix))) {
            return external;
          }
        }
      }
    } catch {  }
    return '';
  }

  function extractConversationIdFromNodeFiber(node) {
    if (!node || typeof node !== 'object') return '';
    const urlHexPrefix = extractShortUrlHexPrefix();
    let bareFallback = '';
    const probe = (startEl, maxDepth) => {
      let fiber = safeReadFiber(startEl);
      for (let d = 0; fiber && d < maxDepth; d++) {
        const hit = extractConversationIdFromFiber(fiber, urlHexPrefix);
        if (hit && hit.id) {
          if (hit.confidence === 'named') return hit.id;
          if (!bareFallback) bareFallback = hit.id;
        }
        let next = fiber.return;
        if (next && next.alternate) next = resolveCurrentFiber(next);
        fiber = next;
      }
      return '';
    };
    const fromNode = probe(node, 28);
    if (fromNode) return fromNode;
    const convView = node.closest ? node.closest('[data-testid="conversation-view"]') : null;
    if (convView && convView !== node) {
      const fromView = probe(convView, 24);
      if (fromView) return fromView;
    }
    return bareFallback;
  }

  function resolveMediaConversationId(targetNode, fallbackCid = '', getConversationId = null) {
    const cleanFallback = decodeCidCandidate(fallbackCid);
    if (isUsableConversationId(cleanFallback, false)) return cleanFallback;
    const fromDomOrUrl = extractConversationIdFromDomOrUrl(targetNode, getConversationId);
    if (fromDomOrUrl) return fromDomOrUrl;
    return extractConversationIdFromNodeFiber(targetNode);
  }

  function isViewerWindows() {
    try {
      const nav = typeof navigator !== 'undefined' ? navigator : rootScope?.navigator;
      if (!nav) return false;
      const platform = String(nav.platform || '').toLowerCase();
      if (platform) return platform.includes('win');
      const ua = String(nav.userAgent || '').toLowerCase();
      if (ua) return ua.includes('windows');
    } catch { }
    return false;
  }

  function isCrossOsPathForViewer(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath) return false;
    const s = rawPath.trim();
    const isWinPath = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\|file:\/\/\/?[A-Za-z](?:%3A|:)[\\/])/i.test(s);
    const isPosixHomePath = /^(?:file:\/\/)?\/(?:Users|home)\//i.test(s);
    const viewerWin = isViewerWindows();
    if (isWinPath && !viewerWin) return true;
    if (isPosixHomePath && viewerWin) return true;
    return false;
  }

  function encodeUriPathPartPreservePct(part) {
    return String(part || '').replace(/(%[0-9A-Fa-f]{2})|([^A-Za-z0-9\-._~!$&'()*+,;=:@])/gu, (m, pct, ch) => {
      if (pct) return pct;
      return encodeURIComponent(ch);
    });
  }

  function toLanguageServerFileUri(rawPath) {
    if (typeof rawPath !== 'string') return '';
    const raw = rawPath.trim();
    if (!raw || raw.length > 32768 || /[\0-\x1f\x7f]/.test(raw)) return '';
    if (/^file:/i.test(raw)) {
      const normalizedSlash = raw.replace(/\\/g, '/');
      const fileMatch = normalizedSlash.match(/^file:\/\/([^/?#]*)(\/.*)$/i);
      if (!fileMatch) return '';
      let host = fileMatch[1] || '';
      let pathPart = fileMatch[2] || '';
      if (/^localhost$/i.test(host)) host = '';
      if (/^[A-Za-z](?:%3A|:)$/i.test(host)) {
        pathPart = '/' + host + pathPart;
        host = '';
      }
      const qhIdx = pathPart.search(/[?#]/);
      if (qhIdx >= 0) {
        const beforeQh = pathPart.slice(0, qhIdx);
        if (IMAGE.test(beforeQh) || OTHER.test(beforeQh)) {
          pathPart = beforeQh;
        }
      }
      const segments = pathPart.split('/').map((seg, idx) => {
        if (idx === 0 && seg === '') return '';
        if (idx === 1 && !host && /^[A-Za-z]%3A$/i.test(seg)) {
          return seg[0] + ':';
        }
        return encodeUriPathPartPreservePct(seg);
      });
      const joinedPath = segments.join('/');
      return 'file://' + host + (joinedPath.startsWith('/') ? joinedPath : '/' + joinedPath);
    }
    const uncMatch = raw.match(/^\\\\([^\\/]+)\\([^\\/]+)(?:\\(.*))?$/);
    if (uncMatch) {
      const server = uncMatch[1];
      const share = encodeUriPathPartPreservePct(uncMatch[2]);
      const restRaw = uncMatch[3] || '';
      const restParts = restRaw ? restRaw.split(/[\\/]/).map(encodeUriPathPartPreservePct) : [];
      return 'file://' + server + '/' + share + (restParts.length ? '/' + restParts.join('/') : '');
    }
    const winMatch = raw.match(/^([A-Za-z]:)[\\/](.*)$/);
    if (winMatch) {
      const drive = winMatch[1];
      const restParts = winMatch[2] ? winMatch[2].split(/[\\/]/).map(encodeUriPathPartPreservePct) : [];
      return 'file:///' + drive + '/' + restParts.join('/');
    }
    if (raw.startsWith('/')) {
      if (raw.startsWith('//')) return '';
      const restParts = raw.slice(1).split('/').map(encodeUriPathPartPreservePct);
      return 'file:///' + restParts.join('/');
    }
    return '';
  }

  function getParentDirFileUri(fileUri) {
    if (typeof fileUri !== 'string' || !fileUri) return '';
    const uri = toLanguageServerFileUri(fileUri);
    if (!uri) return '';
    if (uri.startsWith('file:///')) {
      const rest = uri.slice('file:///'.length).replace(/\/+$/, '');
      if (!rest || /^[A-Za-z]:$/.test(rest)) return '';
      const lastSlash = rest.lastIndexOf('/');
      if (lastSlash < 0) return 'file:///';
      const parent = rest.slice(0, lastSlash);
      if (/^[A-Za-z]:$/.test(parent)) return 'file:///' + parent + '/';
      return 'file:///' + parent;
    }
    if (uri.startsWith('file://')) {
      const afterScheme = uri.slice('file://'.length).replace(/\/+$/, '');
      const parts = afterScheme.split('/');
      if (parts.length <= 2) return '';
      return 'file://' + parts.slice(0, -1).join('/');
    }
    return '';
  }

  function getDecodedBasename(uriOrPath) {
    if (typeof uriOrPath !== 'string' || !uriOrPath) return '';
    const raw = uriOrPath.trim();
    if (!raw) return '';
    if (/^file:/i.test(raw)) {
      const normalized = toLanguageServerFileUri(raw) || raw;
      const trimmed = normalized.replace(/\/+$/, '');
      const idx = trimmed.lastIndexOf('/');
      const seg = idx >= 0 ? trimmed.slice(idx + 1) : '';
      if (!seg || /^[A-Za-z]:$/.test(seg)) return '';
      try { return decodeURIComponent(seg); } catch { return seg; }
    }
    const stripped = raw.replace(/[\\/]+$/, '');
    const parts = stripped.split(/[\\/]/);
    const last = parts[parts.length - 1] || '';
    if (/^[A-Za-z]:$/.test(last)) return '';
    return last;
  }

  function normalizeUriCompareKey(uri) {
    if (typeof uri !== 'string' || !uri) return '';
    const norm = toLanguageServerFileUri(uri) || uri;
    if (/^file:\/\/\/[A-Za-z]:\//i.test(norm)) {
      return norm.toLowerCase();
    }
    return norm;
  }

  function getThumbCacheKey(rawPath, cid) {
    if (!rawPath) return '';
    if (isRemoteControlConversationId(cid)) {
      const normUri = toLanguageServerFileUri(rawPath) || rawPath;
      return cid.trim() + '\0' + normUri;
    }
    return rawPath;
  }

  function decodeBase64ChunkToUint8Array(b64) {
    if (typeof b64 !== 'string') return null;
    let s = b64.replace(/\s+/g, '');
    if (!s) return new Uint8Array(0);
    s = s.replace(/-/g, '+').replace(/_/g, '/');
    if (s.length % 4 === 1) return null;
    while (s.length % 4 !== 0) s += '=';
    try {
      const bin = atob(s);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }

  function encodeUint8ArrayToBase64(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return '';
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.byteLength; i += CHUNK) {
      const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.byteLength));
      parts.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(parts.join(''));
  }

  function detectRemoteImageMime(bytes, cleanPath) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return '';
    if (/\.svg$/i.test(String(cleanPath || ''))) {
      let text = '';
      try {
        if (typeof TextDecoder === 'function') {
          text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        } else {
          let s = '';
          for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i]);
          text = s;
        }
      } catch {
        return '';
      }
      const trimmed = text.replace(/^\uFEFF/, '').trim();
      if (!/<svg(?:[\s/>]|$)/i.test(trimmed)) return '';
      if (SVG_UNSAFE_RE.test(trimmed)) return '';
      return 'image/svg+xml';
    }
    const len = bytes.byteLength;
    if (len >= 8
      && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
      return 'image/png';
    }
    if (len >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    if (len >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return 'image/gif';
    }
    if (len >= 12
      && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'image/webp';
    }
    if (len >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
      return 'image/bmp';
    }
    if (len >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00
      && (bytes[2] === 0x01 || bytes[2] === 0x02) && bytes[3] === 0x00) {
      return 'image/x-icon';
    }
    if (len >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
      const boxSize = Math.min(len, ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0 || len);
      const limit = Math.min(len, Math.max(12, Math.min(boxSize, 64)));
      for (let off = 8; off + 4 <= limit; off += 4) {
        if (off === 12) continue;
        if (bytes[off] === 0x61 && bytes[off + 1] === 0x76 && bytes[off + 2] === 0x69
          && (bytes[off + 3] === 0x66 || bytes[off + 3] === 0x73)) {
          return 'image/avif';
        }
      }
    }
    return '';
  }

  function readLanguageServerCsrfToken() {
    try {
      const cfgToken = rootScope?.__APP_CONFIG__?.csrfToken;
      if (typeof cfgToken === 'string' && cfgToken.trim()) return cfgToken.trim();
    } catch { }
    try {
      const lsToken = rootScope?.localStorage?.getItem?.('agy_session_csrf_token');
      if (typeof lsToken === 'string' && lsToken.trim()) return lsToken.trim();
    } catch { }
    try {
      const ssToken = rootScope?.sessionStorage?.getItem?.('agy_session_csrf_token');
      if (typeof ssToken === 'string' && ssToken.trim()) return ssToken.trim();
    } catch { }
    return '';
  }

  function resolveLanguageServerFetch() {
    try {
      if (typeof rootScope?.fetch === 'function') return rootScope.fetch.bind(rootScope);
    } catch { }
    if (typeof fetch === 'function') return fetch;
    return null;
  }

  function resolveLanguageServerRpcUrl(methodName) {
    const pathPart = '/exa.language_server_pb.LanguageServerService/' + methodName;
    try {
      const loc = typeof location !== 'undefined' ? location : rootScope?.location;
      if (loc && typeof loc.origin === 'string' && /^https?:/i.test(loc.origin)) {
        return loc.origin + pathPart;
      }
    } catch { }
    return pathPart;
  }

  function readRemoteMediaCache(cache, key) {
    if (!cache || !key) return null;
    const hit = cache.get(key);
    if (!hit) return null;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function writeRemoteMediaCache(cache, key, val) {
    if (!cache || !key || !val?.ok) return;
    if (cache.has(key)) cache.delete(key);
    while (cache.size >= MAX_REMOTE_MEDIA_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    cache.set(key, val);
  }

  const defaultRemoteMediaCacheState = {
    cache: new Map(),
    inFlight: new Map()
  };

  async function readRemoteImageViaLanguageServer(rawPath, conversationId, cacheState = defaultRemoteMediaCacheState) {
    const cid = decodeCidCandidate(conversationId);
    if (!isUsableConversationId(cid, false)) return { ok: false, reason: 'unavailable' };
    const uri = toLanguageServerFileUri(rawPath);
    if (!uri) return { ok: false, reason: 'invalid_path' };
    const name = getDecodedBasename(uri) || getDecodedBasename(rawPath);
    if (!name || !IMAGE.test(name)) return { ok: false, reason: 'unsupported_type' };
    const fetchFn = resolveLanguageServerFetch();
    if (typeof fetchFn !== 'function') return { ok: false, reason: 'unavailable' };
    const store = cacheState || defaultRemoteMediaCacheState;
    const cacheKey = cid + '\0' + uri;
    const cached = readRemoteMediaCache(store.cache, cacheKey);
    if (cached) return cached;
    if (store.inFlight.has(cacheKey)) return store.inFlight.get(cacheKey);
    const endpointUrl = resolveLanguageServerRpcUrl('ReadFile');
    const flight = (async () => {
      const chunks = [];
      let totalBytes = 0;
      let offset = 0;
      let chunkCount = 0;
      while (true) {
        chunkCount += 1;
        if (chunkCount > REMOTE_READ_MAX_CHUNKS) {
          return { ok: false, reason: 'too_large', remoteControl: true };
        }
        const headers = {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1'
        };
        const csrf = readLanguageServerCsrfToken();
        if (csrf) headers['x-codeium-csrf-token'] = csrf;
        const body = { uri, conversationId: cid, userInitiated: true };
        if (offset > 0) body.offset = String(offset);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { } }, REMOTE_READ_TIMEOUT_MS) : null;
        let res;
        try {
          res = await fetchFn(endpointUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            ...(controller ? { signal: controller.signal } : {})
          });
        } catch {
          return { ok: false, reason: 'unavailable', remoteControl: true };
        } finally {
          if (timer != null) clearTimeout(timer);
        }
        if (!res || !res.ok) return { ok: false, reason: 'unavailable', remoteControl: true };
        let json;
        try {
          json = await res.json();
        } catch {
          return { ok: false, reason: 'unavailable', remoteControl: true };
        }
        if (!json || typeof json.content !== 'string') {
          return { ok: false, reason: 'unavailable', remoteControl: true };
        }
        const chunkBytes = decodeBase64ChunkToUint8Array(json.content);
        if (!chunkBytes) return { ok: false, reason: 'corrupt_or_mismatch', remoteControl: true };
        if (chunkBytes.byteLength === 0) break;
        totalBytes += chunkBytes.byteLength;
        if (totalBytes > MAX_BYTES) {
          return { ok: false, reason: 'too_large', remoteControl: true };
        }
        chunks.push(chunkBytes);
        offset += chunkBytes.byteLength;
        if (!json.truncated) break;
      }
      if (totalBytes <= 0) return { ok: false, reason: 'unavailable', remoteControl: true };
      const merged = new Uint8Array(totalBytes);
      let cursor = 0;
      for (let i = 0; i < chunks.length; i++) {
        merged.set(chunks[i], cursor);
        cursor += chunks[i].byteLength;
      }
      const mime = detectRemoteImageMime(merged, name);
      if (!mime) return { ok: false, reason: 'unsupported_type', remoteControl: true };
      const base64 = encodeUint8ArrayToBase64(merged);
      if (!base64 || base64.length > MAX_DATA) {
        return { ok: false, reason: 'too_large', remoteControl: true };
      }
      const result = {
        ok: true,
        kind: 'image',
        name,
        path: rawPath,
        uri,
        bytes: totalBytes,
        mime,
        base64,
        remoteControl: true
      };
      writeRemoteMediaCache(store.cache, cacheKey, result);
      return result;
    })();
    store.inFlight.set(cacheKey, flight);
    try {
      return await flight;
    } finally {
      if (store.inFlight.get(cacheKey) === flight) store.inFlight.delete(cacheKey);
    }
  }

  async function listRemoteSiblingsViaLanguageServer(rawPath, conversationId) {
    const cid = decodeCidCandidate(conversationId);
    if (!isUsableConversationId(cid, false)) return null;
    const activeUri = toLanguageServerFileUri(rawPath);
    if (!activeUri) return null;
    const parentDirUri = getParentDirFileUri(activeUri);
    if (!parentDirUri) return null;
    const fetchFn = resolveLanguageServerFetch();
    if (typeof fetchFn !== 'function') return null;
    const endpointUrl = resolveLanguageServerRpcUrl('ReadDir');
    const headers = {
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1'
    };
    const csrf = readLanguageServerCsrfToken();
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch { } }, REMOTE_READ_DIR_TIMEOUT_MS) : null;
    let res;
    try {
      res = await fetchFn(endpointUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({ uri: parentDirUri, conversationId: cid, userInitiated: true }),
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch {
      return null;
    } finally {
      if (timer != null) clearTimeout(timer);
    }
    if (!res || !res.ok) return null;
    let data;
    try {
      data = await res.json();
    } catch {
      return null;
    }
    const rawEntries = Array.isArray(data?.entries) ? data.entries : null;
    if (!rawEntries) return null;
    const filtered = [];
    const seen = new Set();
    for (let i = 0; i < rawEntries.length; i++) {
      const entry = rawEntries[i];
      if (!entry || typeof entry !== 'object') continue;
      const ftStr = String(entry.fileType || '').toUpperCase();
      if (ftStr.includes('DIRECTORY') || entry.fileType === 2 || entry.isDirectory === true) continue;
      const entryUri = toLanguageServerFileUri(entry.uri);
      if (!entryUri) continue;
      const compareKey = normalizeUriCompareKey(entryUri);
      if (seen.has(compareKey)) continue;
      const name = getDecodedBasename(entryUri);
      if (!name || /^[.$]|^~\$/.test(name) || !IMAGE.test(name)) continue;
      seen.add(compareKey);
      filtered.push({
        name,
        path: entryUri,
        mediaKind: 'image',
        conversationId: cid,
        remoteControl: true
      });
    }
    if (!filtered.length) return null;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    filtered.sort((a, b) => collator.compare(a.name, b.name));
    const activeCompareKey = normalizeUriCompareKey(activeUri);
    const activeName = getDecodedBasename(activeUri) || getDecodedBasename(rawPath);
    let activeIdx = filtered.findIndex(it => normalizeUriCompareKey(it.path) === activeCompareKey);
    if (activeIdx < 0 && activeName) {
      activeIdx = filtered.findIndex(it => it.name === activeName);
    }
    if (activeIdx < 0 && activeName) {
      const lowerActive = activeName.toLowerCase();
      activeIdx = filtered.findIndex(it => it.name.toLowerCase() === lowerActive);
    }
    if (activeIdx < 0) return null;
    let truncated = false;
    let items = filtered;
    if (items.length > MAX_REMOTE_SIBLINGS) {
      truncated = true;
      const activeItem = items[activeIdx];
      if (activeIdx < MAX_REMOTE_SIBLINGS) {
        items = items.slice(0, MAX_REMOTE_SIBLINGS);
      } else {
        items = items.slice(0, MAX_REMOTE_SIBLINGS - 1).concat(activeItem);
        activeIdx = MAX_REMOTE_SIBLINGS - 1;
      }
    }
    return { ok: true, index: activeIdx, items, truncated };
  }

  function deriveMigratedUploadPaths(rawPath, conversationId = '') {
    if (typeof rawPath !== 'string' || !rawPath) return [];

    const match = rawPath.match(/^(.*[\\/])\.?tempmediaStorage([\\/][^\\/]+)$/i);
    if (!match) return [];
    const prefix = match[1];
    const fileSeg = match[2];
    const sep = fileSeg[0] || '/';
    const isTopLevelBrain = /[\\/]brain[\\/]$/i.test(prefix);
    if (isTopLevelBrain) {
      if (isUsableConversationId(conversationId, false)) {
        return [prefix + conversationId.trim() + sep + '.user_uploaded' + fileSeg];
      }
      return [];
    }
    return [prefix + '.user_uploaded' + fileSeg];
  }

  function isSafeSameOriginArtifactUrl(url) {
    if (typeof url !== 'string' || !url || url.length > 4096 || /["'\\\r\n]/.test(url)) return false;
    if (typeof location === 'undefined' || !location?.href || !location?.origin || location.origin === 'null') return false;
    try {
      const parsed = new URL(url, location.href);
      if (parsed.origin !== location.origin) return false;
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.pathname.startsWith('/static/artifacts/');
    } catch {
      return false;
    }
  }

  function deriveMigratedArtifactUrl(rawUrl, conversationId = '') {
    if (!isSafeSameOriginArtifactUrl(rawUrl)) return '';
    try {
      const parsed = new URL(rawUrl, location.href);
      const m = parsed.pathname.match(/^(\/static\/artifacts\/)(?:([^/]+)\/)?\.?tempmediaStorage(\/[^/]+)$/i);
      if (!m) return '';
      const cid = m[2] || (isUsableConversationId(conversationId, false) ? conversationId.trim() : '');
      if (!isSafeConversationId(cid)) return '';
      parsed.pathname = m[1] + cid + '/.user_uploaded' + m[3];
      return parsed.pathname + parsed.search + parsed.hash;
    } catch {
      return '';
    }
  }

  function isVideoMimeHint(mime) {
    const clean = String(mime || '').trim().toLowerCase().split(';')[0];
    return VIDEO_MIME.test(clean) || /^video\/[a-z0-9.+-]+$/.test(clean);
  }

  function isSafeMemoryVideoUrl(url) {
    return typeof url === 'string' && /^(?:blob:|data:video\/)/i.test(url) && !/["'\\\r\n]/.test(url);
  }

  function isSafeMemoryImageUrl(url) {
    return typeof url === 'string' && /^(?:blob:|data:image\/)/i.test(url) && !/["'\\\r\n]/.test(url);
  }

  function isVideoFileObj(fileObj) {
    if (!fileObj || typeof fileObj !== 'object') return false;
    const type = typeof fileObj.type === 'string' ? fileObj.type.trim().toLowerCase() : '';
    const name = typeof fileObj.name === 'string' ? fileObj.name.trim() : '';
    return isVideoMimeHint(type) || USER_VIDEO_EXT.test(name);
  }

  function detectInlineImageMime(bytes, hintMime) {
    const cleanHint = String(hintMime || '').trim().toLowerCase().split(';')[0];
    if (IMAGE_MIME.test(cleanHint)) return cleanHint;
    if (!bytes || bytes.byteLength < 4) return '';
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, Math.min(16, bytes.byteLength));
    if (u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return 'image/png';
    if (u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return 'image/jpeg';
    if (u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x38) return 'image/gif';
    if (u.byteLength >= 12 && u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46
      && u[8] === 0x57 && u[9] === 0x45 && u[10] === 0x42 && u[11] === 0x50) return 'image/webp';
    if (u[0] === 0x42 && u[1] === 0x4d) return 'image/bmp';
    return '';
  }

  function detectInlineVideoMime(bytes, hintMime, nameHint) {
    const cleanHint = String(hintMime || '').trim().toLowerCase().split(';')[0];
    if (isVideoMimeHint(cleanHint)) return cleanHint;
    if (bytes && bytes.byteLength >= 4) {
      const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, Math.min(16, bytes.byteLength));
      if (u.byteLength >= 8 && u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70) {
        return /\.mov$/i.test(String(nameHint || '')) ? 'video/quicktime' : 'video/mp4';
      }
      if (u[0] === 0x1a && u[1] === 0x45 && u[2] === 0xdf && u[3] === 0xa3) {
        return /\.mkv$/i.test(String(nameHint || '')) ? 'video/x-matroska' : 'video/webm';
      }
      if (u[0] === 0x4f && u[1] === 0x67 && u[2] === 0x67 && u[3] === 0x53) return 'video/ogg';
    }
    const lowerName = String(nameHint || '').trim().toLowerCase();
    if (/\.mp4$|\.m4v$/.test(lowerName)) return 'video/mp4';
    if (/\.webm$/.test(lowerName)) return 'video/webm';
    if (/\.og[gv]$/.test(lowerName)) return 'video/ogg';
    if (/\.mov$/.test(lowerName)) return 'video/quicktime';
    if (/\.mkv$/.test(lowerName)) return 'video/x-matroska';
    return '';
  }

  function memoryCandidateRank(kind, src = '') {
    if (kind === 'inline-data' || kind === 'file' || kind === 'file-capture') return 2;
    if (kind === 'url' || kind === 'fiber-url') {
      return (typeof src === 'string' && /^data:/i.test(src)) ? 1.5 : 1;
    }
    return 0;
  }

  function isCacheableThumbKey(src) {
    return typeof src === 'string' && src.length > 0 && src.length <= MAX_THUMB_KEY_LEN
      && (src.startsWith('data:image/') || src.startsWith('blob:'));
  }

  function estimateHdCandidateBytes(cand) {
    if (!cand || typeof cand !== 'object') return 0;
    if (Number.isFinite(cand.bytes) && cand.bytes > 0) return cand.bytes;
    if (cand.kind === 'inline-data' && cand.rawData) return Number(cand.rawData.byteLength || 0);
    if (cand.kind === 'file' && cand.file) return Number(cand.file.size || 0);
    if (cand.kind === 'url' && typeof cand.src === 'string') return cand.src.length;
    return 0;
  }

  function extractInlineDataEntry(bag) {
    if (!bag || typeof bag !== 'object') return null;
    const isPayloadInline = Boolean(bag.payload && typeof bag.payload === 'object' && bag.payload.case === 'inlineData' && bag.payload.value != null);
    const payloadVal = isPayloadInline ? bag.payload.value : null;
    const inlineObj = (payloadVal && typeof payloadVal === 'object' && !(payloadVal instanceof Uint8Array || ArrayBuffer.isView(payloadVal) || payloadVal instanceof ArrayBuffer))
      ? payloadVal
      : (bag.inlineData && typeof bag.inlineData === 'object' ? bag.inlineData : null);
    const rawData = (payloadVal instanceof Uint8Array || ArrayBuffer.isView(payloadVal) || payloadVal instanceof ArrayBuffer || typeof payloadVal === 'string')
      ? payloadVal
      : (inlineObj ? (inlineObj.data ?? inlineObj.bytes ?? inlineObj.buffer) : null);
    if (rawData == null) return null;
    const nameHint = bag.name || bag.fileName || bag.description || inlineObj?.name || inlineObj?.fileName || '';
    const mimeHint = inlineObj?.mimeType || inlineObj?.mime || bag.mimeType || bag.mime || '';
    if (rawData instanceof Uint8Array || ArrayBuffer.isView(rawData) || rawData instanceof ArrayBuffer) {
      const byteLength = rawData.byteLength || 0;
      if (byteLength <= 0) return null;
      const vidMime = detectInlineVideoMime(rawData, mimeHint, nameHint);
      if (vidMime) {
        if (byteLength > MAX_INLINE_VIDEO_BYTES) return null;
        return {
          kind: 'inline-data',
          rawData,
          mime: vidMime,
          mediaKind: 'video',
          bytes: byteLength,
          name: nameHint
        };
      }
      if (byteLength > MAX_BYTES) return null;
      const imgMime = detectInlineImageMime(rawData, mimeHint);
      if (!imgMime) return null;
      return {
        kind: 'inline-data',
        rawData,
        mime: imgMime,
        mediaKind: 'image',
        bytes: byteLength,
        name: nameHint
      };
    }
    if (typeof rawData === 'string' && rawData.length > 0 && rawData.length <= MAX_DATA + 64) {
      if (/^data:video\/[a-z0-9.+-]+;base64,/i.test(rawData)) {
        return { kind: 'url', src: rawData, bytes: rawData.length, mediaKind: 'video', name: nameHint };
      }
      if (/^data:image\/(?:png|jpeg|webp|gif|svg\+xml|bmp|avif);base64,/i.test(rawData)) {
        return { kind: 'url', src: rawData, bytes: rawData.length, mediaKind: 'image', name: nameHint };
      }
      const cleanHint = String(mimeHint || '').trim().toLowerCase().split(';')[0];
      if (isVideoMimeHint(cleanHint) && /^[A-Za-z0-9+/=\r\n]+$/.test(rawData)) {
        const normalized = 'data:' + cleanHint + ';base64,' + rawData.replace(/\s+/g, '');
        return { kind: 'url', src: normalized, bytes: normalized.length, mediaKind: 'video', name: nameHint };
      }
      if (IMAGE_MIME.test(cleanHint) && /^[A-Za-z0-9+/=\r\n]+$/.test(rawData)) {
        const normalized = 'data:' + cleanHint + ';base64,' + rawData.replace(/\s+/g, '');
        return { kind: 'url', src: normalized, bytes: normalized.length, mediaKind: 'image', name: nameHint };
      }
    }
    return null;
  }

  function extractHdCandidateFromProps(props, displaySrc = '', attachmentIdHint = '', itemIndexInScope = -1, allowListFallback = true) {
    if (!props || typeof props !== 'object') return null;
    let disk = null;
    let memory = null;
    let artifactUrl = '';
    let mediaKindHint = '';
    let nameHint = '';
    let sawEmptyMediaName = false;
    let sawItemBag = false;
    let conversationId = '';
    try {
      const rawCid = extractConversationIdFromObject(props);
      if (rawCid) conversationId = rawCid;
      const directItemBags = [props.mediaItem, props.attachment, props.item, props.part];
      for (let i = 0; i < directItemBags.length; i++) {
        if (directItemBags[i] && typeof directItemBags[i] === 'object' && !Array.isArray(directItemBags[i])) {
          sawItemBag = true;
          break;
        }
      }
      const bags = [
        props.mediaItem,
        props.attachment,
        props.item,
        props.media,
        props.part,
        props
      ];
      if (allowListFallback && attachmentIdHint && Array.isArray(props.attachments)) {
        const matched = props.attachments.find(a => a && typeof a === 'object' && String(a.id || '') === String(attachmentIdHint));
        if (matched) {
          bags.unshift(matched);
          sawItemBag = true;
        }
      }
      if (allowListFallback && Array.isArray(props.media) && Number.isInteger(itemIndexInScope) && itemIndexInScope >= 0 && itemIndexInScope < props.media.length) {
        const byIdx = props.media[itemIndexInScope];
        if (byIdx && typeof byIdx === 'object') bags.push(byIdx);
      }
      for (let i = 0; i < bags.length; i++) {
        const bag = bags[i];
        if (!bag || typeof bag !== 'object' || Array.isArray(bag)) continue;
        const bagMime = String(bag.mimeType || bag.mime || bag.type || '').trim().toLowerCase();
        const bagName = String(bag.name || bag.fileName || bag.description || '').trim();
        const bagIsVideo = isVideoMimeHint(bagMime) || USER_VIDEO_EXT.test(bagName);
        if (bagIsVideo) mediaKindHint = 'video';
        if (bag !== props) {
          if (!nameHint && isMeaningfulAlt(bagName)) {
            nameHint = bagName;
          } else if (!bagName && ('description' in bag || 'fileName' in bag || 'name' in bag)) {
            sawEmptyMediaName = true;
          }
        } else if (!nameHint && typeof bag.originalFilePath === 'string') {
          const origName = bag.originalFilePath.trim();
          if (origName && !localItem(origName, false) && isMeaningfulAlt(origName)) {
            nameHint = origName;
          }
        }
        if (memoryCandidateRank(memory?.kind, memory?.src) < 2 || (bagIsVideo && memory?.mediaKind !== 'video')) {
          const inlineHit = extractInlineDataEntry(bag);
          if (inlineHit && (inlineHit.kind !== 'url' || inlineHit.mediaKind === 'video' || !displaySrc || inlineHit.src !== displaySrc)) {
            if ((inlineHit.mediaKind === 'video' && memory?.mediaKind !== 'video')
              || (memory?.mediaKind !== 'video' && memoryCandidateRank(inlineHit.kind, inlineHit.src) > memoryCandidateRank(memory?.kind, memory?.src))) {
              memory = inlineHit;
              if (inlineHit.mediaKind === 'video') mediaKindHint = 'video';
            }
          }
        }
        if (memoryCandidateRank(memory?.kind, memory?.src) < 2 || (bagIsVideo && memory?.mediaKind !== 'video')) {
          const fileObj = bag.file || bag.rawFile || bag.originalFile;
          if (fileObj && typeof fileObj === 'object' && typeof fileObj.size === 'number'
            && fileObj.size > 0 && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            if (isVideoFileObj(fileObj) && fileObj.size <= MAX_VIDEO_FILE_BYTES) {
              memory = { kind: 'file', file: fileObj, mediaKind: 'video', bytes: fileObj.size, name: fileObj.name || bagName };
              mediaKindHint = 'video';
            } else if (typeof fileObj.type === 'string' && fileObj.type.startsWith('image/') && fileObj.size <= MAX_BYTES
              && memory?.mediaKind !== 'video' && memoryCandidateRank(memory?.kind, memory?.src) < 2) {
              memory = { kind: 'file', file: fileObj, mediaKind: 'image', bytes: fileObj.size, name: fileObj.name || bagName };
            }
          }
        }
        if ((!memory || !artifactUrl) && typeof bag.src === 'function') {
          try {
            const resolved = bag.src();
            if (typeof resolved === 'string' && resolved.length <= MAX_DATA + 64) {
              if (!memory && (/^data:video\//i.test(resolved) || (bagIsVideo && /^blob:/i.test(resolved)))) {
                memory = { kind: 'url', src: resolved, bytes: resolved.length, mediaKind: 'video', name: bagName };
                mediaKindHint = 'video';
              } else if (!memory && !bagIsVideo && /^(?:blob:|data:image\/)/i.test(resolved) && (!displaySrc || resolved !== displaySrc)) {
                memory = { kind: 'url', src: resolved, bytes: resolved.length, mediaKind: 'image', name: bagName };
              } else if (!artifactUrl && !bagIsVideo && isSafeSameOriginArtifactUrl(resolved) && (!displaySrc || resolved !== displaySrc)) {
                artifactUrl = resolved;
              }
            }
          } catch {  }
        }
        if (!memory || (bagIsVideo && memory.mediaKind !== 'video')) {
          const urlKeys = ['videoUrl', 'mediaUrl', 'originalUrl', 'fullUrl', 'previewUrl'];
          for (let j = 0; j < urlKeys.length; j++) {
            const u = bag[urlKeys[j]];
            if (typeof u !== 'string' || u.length > MAX_DATA + 64) continue;
            if (/^data:video\//i.test(u) || ((bagIsVideo || urlKeys[j] === 'videoUrl') && /^blob:/i.test(u))) {
              memory = { kind: 'url', src: u, bytes: u.length, mediaKind: 'video', name: bagName };
              mediaKindHint = 'video';
              break;
            }
            if (!bagIsVideo && !memory && /^(?:blob:|data:image\/)/i.test(u) && (!displaySrc || u !== displaySrc)) {
              memory = { kind: 'url', src: u, bytes: u.length, mediaKind: 'image', name: bagName };
              break;
            }
          }
        }
        if (!disk || (bagIsVideo && disk.mediaKind !== 'video')) {
          const pathKeys = ['uri', 'originalFilePath', 'filePath', 'localPath', 'absolutePath', 'path'];
          for (let j = 0; j < pathKeys.length; j++) {
            const val = bag[pathKeys[j]];
            if (typeof val === 'string' && val.trim()) {
              const parsed = localItem(val.trim(), false);
              if (parsed && (USER_VIDEO_EXT.test(parsed.name) || (bagIsVideo && PLAYABLE_VIDEO.test(parsed.name)))) {
                disk = { kind: 'disk', path: parsed.path, mediaKind: 'video', name: bagName || parsed.name };
                mediaKindHint = 'video';
                break;
              }
              if (!bagIsVideo && !disk && parsed && IMAGE.test(parsed.name)) {
                disk = { kind: 'disk', path: parsed.path, mediaKind: 'image', name: bagName || parsed.name };
                break;
              }
            }
          }
        }
        if (disk && memoryCandidateRank(memory?.kind, memory?.src) >= 2 && (!bagIsVideo || (disk.mediaKind === 'video' && memory.mediaKind === 'video'))) break;
      }
    } catch {  }
    if (!disk && !memory && !artifactUrl && !mediaKindHint && !nameHint && !sawEmptyMediaName && !sawItemBag && !conversationId) return null;
    return { disk, memory, artifactUrl, mediaKindHint, nameHint, sawEmptyMediaName, sawItemBag, conversationId };
  }

  function extractChipFilenameHint(node, card, buttonEl = null, fiberName = '', hasEmptyFiberName = false) {
    const cleanFiberName = String(fiberName || '').trim();
    if (cleanFiberName && isMeaningfulAlt(cleanFiberName)) return cleanFiberName;
    const explicitCandidates = [
      node?.dataset?.fileName,
      card?.dataset?.fileName,
      node?.getAttribute?.('title'),
      card?.getAttribute?.('title')
    ];
    for (let i = 0; i < explicitCandidates.length; i++) {
      const s = String(explicitCandidates[i] || '').trim();
      if (isMeaningfulAlt(s)) return s;
    }

    const isActionWrappedBtn = Boolean(
      buttonEl?.getAttribute?.('data-testid') === 'input-attachment-open'
      || buttonEl?.closest?.(QUEUED_MSG)
      || node?.closest?.(QUEUED_MSG)
      || card?.matches?.('[data-testid="input-attachment"],[data-testid="chat-composer-attachment"],.composer-attachment')
    );
    const labelEntries = [
      { raw: buttonEl?.getAttribute?.('aria-label'), allowSpaced: isActionWrappedBtn },
      { raw: node?.getAttribute?.('aria-label'), allowSpaced: isActionWrappedBtn },
      { raw: card?.getAttribute?.('aria-label'), allowSpaced: isActionWrappedBtn },
      { raw: node?.alt, allowSpaced: false }
    ];
    let firstMeaningful = '';
    for (let i = 0; i < labelEntries.length; i++) {
      const s = unwrapActionLabel(labelEntries[i].raw, labelEntries[i].allowSpaced);
      if (!isMeaningfulAlt(s)) continue;
      if (FILE_EXT_HINT_RE.test(s)) return s;
      if (!firstMeaningful) firstMeaningful = s;
    }
    if (firstMeaningful) {

      if (!hasEmptyFiberName) return firstMeaningful;
    }
    const textRoot = (card && card.getAttribute?.('data-testid') !== 'user-message-media-scroll') ? card : (buttonEl || node);
    if (textRoot && typeof textRoot.textContent === 'string') {
      const rawText = textRoot.textContent.replace(/\s+/g, ' ').trim();
      const videoMatch = rawText.match(/([^\s/\\:*?"<>|]+\.(?:mp4|webm|og[gv]|mov|m4v|mkv))(?![A-Za-z0-9._-])/i);
      if (videoMatch) return videoMatch[1];
      const imgMatch = rawText.match(/([^\s/\\:*?"<>|]+\.(?:png|jpe?g|webp|gif|svg|bmp|avif))(?![A-Za-z0-9._-])/i);
      if (imgMatch) return imgMatch[1];
      if (!hasEmptyFiberName && rawText && rawText.length <= 120 && isMeaningfulAlt(rawText)) return rawText;
    }
    return '';
  }

  function probeRawAttachmentHdFromFiber(node, displaySrc = '', itemIndexInScope = -1, preferKind = null, probeCtx = null) {
    let bestDisk = null;
    let bestMemoryRaw = null;
    let bestArtifactUrl = '';
    let detectedKind = preferKind === 'video' ? 'video' : '';
    let fiberName = '';
    let sawExplicitEmptyFiberName = false;
    let sawItemBag = false;
    let conversationId = '';
    let bareConversationIdFallback = '';
    const urlHexPrefix = extractShortUrlHexPrefix();
    const isFailedMem = typeof probeCtx?.isFailedMemoryCandidate === 'function' ? probeCtx.isFailedMemoryCandidate : null;
    const absorbFiberCid = (res) => {
      if (!res || !res.id) return;
      if (res.confidence === 'named') {
        if (!conversationId) conversationId = res.id;
      } else if (!bareConversationIdFallback) {
        bareConversationIdFallback = res.id;
      }
    };
    const absorbRawMemory = (cand) => {
      if (!cand) return;
      if (isFailedMem && isFailedMem(cand)) return;
      if (cand.kind === 'url' && cand.mediaKind !== 'video' && displaySrc && cand.src === displaySrc) return;
      if (cand.mediaKind === 'video') {
        if (!bestMemoryRaw || bestMemoryRaw.mediaKind !== 'video'
          || memoryCandidateRank(cand.kind, cand.src) > memoryCandidateRank(bestMemoryRaw.kind, bestMemoryRaw.src)) {
          bestMemoryRaw = cand;
          detectedKind = 'video';
        }
        return;
      }
      if (bestMemoryRaw?.mediaKind === 'video') return;
      if (memoryCandidateRank(cand.kind, cand.src) > memoryCandidateRank(bestMemoryRaw?.kind, bestMemoryRaw?.src)) {
        bestMemoryRaw = cand;
      }
    };
    const absorbFiberHit = (hit) => {
      if (!hit) return;
      if (hit.conversationId && !conversationId) conversationId = hit.conversationId;
      if (hit.sawItemBag) sawItemBag = true;
      if (hit.mediaKindHint === 'video') detectedKind = 'video';
      if (hit.nameHint && !fiberName) fiberName = hit.nameHint;
      if (hit.sawEmptyMediaName) sawExplicitEmptyFiberName = true;
      if (hit.artifactUrl && !bestArtifactUrl) bestArtifactUrl = hit.artifactUrl;
      if (hit.disk && (!bestDisk || (hit.disk.mediaKind === 'video' && bestDisk.mediaKind !== 'video'))) {
        bestDisk = hit.disk;
      }
      absorbRawMemory(hit.memory);
    };
    const buttonEl = node.closest ? node.closest('button') : null;
    const card = node.closest ? (node.closest(ATTACHMENT_CARD) || buttonEl) : null;
    const attachmentIdHint = node.dataset?.attachmentId || card?.dataset?.attachmentId || '';
    let effectiveIndex = itemIndexInScope;
    const mediaScroll = node.closest ? node.closest('[data-testid="user-message-media-scroll"]') : null;
    if (mediaScroll && node.tagName === 'IMG' && typeof mediaScroll.querySelectorAll === 'function') {
      const scrollImgs = Array.from(mediaScroll.querySelectorAll('img')).filter(
        n => !n.closest(IGNORE) && !n.closest('[data-testid*="avatar" i],[class*="avatar" i],[role="presentation"]')
      );
      const scrollIdx = scrollImgs.indexOf(node);
      if (scrollIdx >= 0) effectiveIndex = scrollIdx;
    }
    if (node.getAttribute?.('data-testid') === 'user-message-video-preview'
      || Boolean(card?.querySelector?.('[data-testid="user-message-video-preview"]'))) {
      detectedKind = 'video';
    }
    const attrNodes = Array.from(new Set([node, buttonEl, card].filter(Boolean)));
    for (let i = 0; i < attrNodes.length; i++) {
      const n = attrNodes[i];
      const mimeAttr = n.dataset?.mimeType || n.dataset?.mime || '';
      if (isVideoMimeHint(mimeAttr)) detectedKind = 'video';
      const raw = n.dataset?.originalPath || n.dataset?.filePath || n.dataset?.localPath || n.dataset?.uri;
      if (raw && (!bestDisk || detectedKind === 'video')) {
        const parsed = localItem(raw, false);
        if (parsed && USER_VIDEO_EXT.test(parsed.name)) {
          bestDisk = { kind: 'disk', path: parsed.path, mediaKind: 'video', name: extractChipFilenameHint(node, card, buttonEl) || parsed.name };
          detectedKind = 'video';
        } else if (!bestDisk && parsed && IMAGE.test(parsed.name)) {
          bestDisk = { kind: 'disk', path: parsed.path, mediaKind: 'image', name: (isMeaningfulAlt(node.alt) ? node.alt : '') || node.title || parsed.name };
        }
      }
      const origSrc = n.dataset?.originalSrc;
      if (origSrc && origSrc.length <= MAX_DATA + 64) {
        if (/^data:video\//i.test(origSrc) || (detectedKind === 'video' && /^blob:/i.test(origSrc))) {
          absorbRawMemory({ kind: 'url', src: origSrc, bytes: origSrc.length, mediaKind: 'video', name: extractChipFilenameHint(node, card, buttonEl) });
        } else if (/^(?:blob:|data:image\/)/i.test(origSrc) && (!displaySrc || origSrc !== displaySrc)) {
          absorbRawMemory({ kind: 'url', src: origSrc, bytes: origSrc.length, mediaKind: 'image', name: (isMeaningfulAlt(node.alt) ? node.alt : '') || node.title || '' });
        }
      }
    }

    const startNodes = Array.from(new Set([node, node.parentElement, buttonEl, card].filter(Boolean)));
    const needsConversationId = () => Boolean(
      !conversationId && (
        (bestDisk?.path && /[\\/]brain[\\/]\.?tempmediaStorage[\\/]/i.test(bestDisk.path))
        || (bestArtifactUrl && /\/static\/artifacts\/\.?tempmediaStorage\//i.test(bestArtifactUrl))
      )
    );
    const isComplete = () => Boolean(bestDisk && memoryCandidateRank(bestMemoryRaw?.kind, bestMemoryRaw?.src) >= 2
      && !needsConversationId()
      && (detectedKind !== 'video' || (bestDisk.mediaKind === 'video' && bestMemoryRaw.mediaKind === 'video')));
    for (let s = 0; s < startNodes.length && !isComplete(); s++) {
      const directProps = safeReadReactProps(startNodes[s]);
      absorbFiberHit(extractHdCandidateFromProps(directProps, displaySrc, attachmentIdHint, effectiveIndex, !sawItemBag));
      let fiber = safeReadFiber(startNodes[s]);
      for (let depth = 0; fiber && depth < FIBER_WALK_MAX_DEPTH && !isComplete(); depth++) {
        absorbFiberHit(extractHdCandidateFromProps(fiber.memoizedProps, displaySrc, attachmentIdHint, effectiveIndex, !sawItemBag));
        if (fiber.pendingProps && fiber.pendingProps !== fiber.memoizedProps && !isComplete()) {
          absorbFiberHit(extractHdCandidateFromProps(fiber.pendingProps, displaySrc, attachmentIdHint, effectiveIndex, !sawItemBag));
        }
        if (!conversationId) {
          absorbFiberCid(extractConversationIdFromFiber(fiber, urlHexPrefix));
        }
        let next = fiber.return;

        if (next && next.alternate) {
          next = resolveCurrentFiber(next);
        }
        fiber = next;
      }
    }

    if (!conversationId) {
      const stepEl = node.closest ? node.closest('[data-testid="user-input-step"],' + USER + ',[data-testid="conversation-view"]') : null;
      let stepFiber = stepEl ? safeReadFiber(stepEl) : null;
      for (let d = 0; stepFiber && d < STEP_FIBER_CID_MAX_DEPTH && !conversationId; d++) {
        absorbFiberCid(extractConversationIdFromFiber(stepFiber, urlHexPrefix));
        let next = stepFiber.return;
        if (next && next.alternate) next = resolveCurrentFiber(next);
        stepFiber = next;
      }
      if (!conversationId) {
        const ownConvView = node.closest ? node.closest('[data-testid="conversation-view"]') : null;
        let convViewEl = ownConvView;
        if (!convViewEl && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
          const allViews = Array.from(document.querySelectorAll('[data-testid="conversation-view"]'));
          if (allViews.length === 1) convViewEl = allViews[0];
          else if (allViews.length > 1) convViewEl = allViews.find(v => v.getAttribute?.('data-focused') === 'true') || null;
        }
        if (convViewEl && convViewEl !== stepEl) {
          let viewFiber = safeReadFiber(convViewEl);
          for (let d = 0; viewFiber && d < 24 && !conversationId; d++) {
            absorbFiberCid(extractConversationIdFromFiber(viewFiber, urlHexPrefix));
            let next = viewFiber.return;
            if (next && next.alternate) next = resolveCurrentFiber(next);
            viewFiber = next;
          }
        }
      }
    }
    if (!conversationId) conversationId = extractConversationIdFromDomOrUrl(node, probeCtx?.getConversationId);
    if (!conversationId && bareConversationIdFallback) conversationId = bareConversationIdFallback;
    return {
      disk: bestDisk,
      memoryRaw: bestMemoryRaw,
      artifactUrl: bestArtifactUrl,
      conversationId,
      detectedKind,
      buttonEl,
      card,
      fiberName,
      hasEmptyFiberName: !fiberName && sawExplicitEmptyFiberName
    };
  }

  function inspectAttachmentHd(node, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, itemIndexInScope, preferKind = null, thumbHdStore = null, probeCtx = null) {
    let bestDisk = null;
    let bestMemory = null;
    let bestMemoryRaw = null;
    let detectedKind = preferKind === 'video' ? 'video' : '';
    let resolvedName = '';
    let artifactUrl = '';
    let conversationId = '';
    const displaySrc = node?.tagName === 'IMG' ? (node.currentSrc || node.getAttribute?.('src') || '') : '';
    const isFailedMem = typeof probeCtx?.isFailedMemoryCandidate === 'function' ? probeCtx.isFailedMemoryCandidate : null;
    const absorbMemory = (cand) => {
      if (!cand) return;
      if (isFailedMem && isFailedMem(cand)) return;
      if (cand.kind === 'url' && cand.mediaKind !== 'video' && displaySrc && cand.src === displaySrc) return;
      const mk = cand.mediaKind === 'video' ? 'video' : 'image';
      const upgradesToVideo = mk === 'video' && bestMemory?.mediaKind !== 'video';
      if (bestMemory && !upgradesToVideo) {
        if (bestMemory.mediaKind === 'video' && mk !== 'video') return;
        if (memoryCandidateRank(cand.kind, cand.src) <= memoryCandidateRank(bestMemory.kind, bestMemory.src)) return;
      }
      if (cand.kind === 'inline-data') {
        const url = getInlineDataUrl(cand.rawData, cand.mime);
        if (url) {
          bestMemory = { kind: 'inline-data', src: url, name: cand.name, mediaKind: mk, rawRef: cand.rawData, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) };
          bestMemoryRaw = cand;
          if (mk === 'video') detectedKind = 'video';
        }
      } else if (cand.kind === 'file') {
        const url = getCapturedUrlForFile(cand.file);
        if (url) {
          bestMemory = { kind: 'file-capture', src: url, name: cand.name, mediaKind: mk, rawRef: cand.file, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) };
          bestMemoryRaw = cand;
          if (mk === 'video') detectedKind = 'video';
        }
      } else if (cand.kind === 'url' && cand.src) {
        bestMemory = { kind: 'fiber-url', src: cand.src, name: cand.name, mediaKind: mk, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) };
        bestMemoryRaw = cand;
        if (mk === 'video') detectedKind = 'video';
      }
    };
    try {
      const probed = probeRawAttachmentHdFromFiber(node, displaySrc, itemIndexInScope, preferKind, probeCtx);
      bestDisk = probed.disk;
      artifactUrl = probed.artifactUrl || '';
      conversationId = probed.conversationId || '';
      if (probed.detectedKind === 'video') detectedKind = 'video';
      absorbMemory(probed.memoryRaw);

      const labelHint = extractChipFilenameHint(node, probed.card, probed.buttonEl, probed.fiberName, probed.hasEmptyFiberName);
      resolvedName = labelHint;
      const effectiveKind = detectedKind || (USER_VIDEO_EXT.test(labelHint) ? 'video' : (preferKind || ''));

      const hasRevokableHostBlob = Boolean(bestMemory && bestMemory.kind === 'fiber-url' && /^blob:/i.test(bestMemory.src));
      if ((!bestMemory || hasRevokableHostBlob) && effectiveKind !== 'video' && thumbHdStore && typeof thumbHdStore.lookup === 'function' && displaySrc) {
        const cached = thumbHdStore.lookup(displaySrc, labelHint);
        if (cached) absorbMemory(cached);
      }

      const hasExplicitNonMediaExt = /\.[a-z0-9]{1,8}$/i.test(labelHint) && !USER_VIDEO_EXT.test(labelHint) && !IMAGE.test(labelHint);
      const isMediaTag = node.tagName === 'IMG' || node.tagName === 'VIDEO';
      const skipCapturedForNonMedia = hasExplicitNonMediaExt && !isMediaTag && detectedKind !== 'video';
      const inQueuedMsg = Boolean(node.closest?.(QUEUED_MSG));
      const inRealComposer = Boolean(node.closest?.(COMPOSER) && !inQueuedMsg);

      const skipAmbiguousCapturedForCommittedDisk = Boolean(
        !inRealComposer
        && bestDisk?.path
        && /[\\/]\.user_uploaded[\\/]/i.test(bestDisk.path)
        && AMBIGUOUS_CLIPBOARD_IMG_RE.test(labelHint)
      );
      const upgradeComposerHostBlob = Boolean(inRealComposer && bestMemory && bestMemory.kind === 'fiber-url' && /^blob:/i.test(bestMemory.src));
      if (!skipCapturedForNonMedia && !skipAmbiguousCapturedForCommittedDisk
        && (!bestMemory || upgradeComposerHostBlob || (effectiveKind === 'video' && bestMemory.mediaKind !== 'video'))) {
        let matchedCaptured = null;
        if (labelHint) {
          const exactOnly = !isMediaTag && !effectiveKind;
          const byName = findCapturedByName(labelHint, usedRecords, effectiveKind || null, exactOnly);
          if (byName && (!effectiveKind || byName.mediaKind === effectiveKind)
            && !(isFailedMem && isFailedMem({ kind: 'file', file: byName.file }))) {
            matchedCaptured = byName;
          }
        }

        const allowIndexFallback = Boolean(
          !matchedCaptured
          && !hasExplicitNonMediaExt
          && inRealComposer
          && typeof findCapturedByIndex === 'function'
          && (isMediaTag || effectiveKind === 'video')
        );
        if (allowIndexFallback) {
          const byIdx = findCapturedByIndex(itemIndexInScope, usedRecords, effectiveKind || null);
          if (byIdx && (!effectiveKind || byIdx.mediaKind === effectiveKind)
            && !(isFailedMem && isFailedMem({ kind: 'file', file: byIdx.file }))) {
            matchedCaptured = byIdx;
          }
        }
        if (matchedCaptured) {
          bestMemory = {
            kind: 'file-capture',
            src: matchedCaptured.objectUrl,
            name: matchedCaptured.name,
            mediaKind: matchedCaptured.mediaKind,
            rawRef: matchedCaptured.file,
            ...(Number.isFinite(matchedCaptured.size) ? { bytes: matchedCaptured.size } : {})
          };
          bestMemoryRaw = { kind: 'file', file: matchedCaptured.file, bytes: matchedCaptured.size, mediaKind: matchedCaptured.mediaKind, name: matchedCaptured.name };
          if (matchedCaptured.mediaKind === 'video') detectedKind = 'video';
        }
      }

      if (bestMemoryRaw && bestMemoryRaw.mediaKind !== 'video' && detectedKind !== 'video'
        && !(isFailedMem && isFailedMem(bestMemoryRaw))
        && thumbHdStore && typeof thumbHdStore.remember === 'function' && displaySrc) {
        thumbHdStore.remember(displaySrc, bestMemoryRaw);
      }
    } catch {  }
    if (!bestDisk && !bestMemory && !artifactUrl) return null;
    return {
      disk: bestDisk,
      memory: bestMemory,
      artifactUrl,
      conversationId,
      name: resolvedName,
      mediaKind: detectedKind || bestMemory?.mediaKind || bestDisk?.mediaKind || 'image'
    };
  }

  function uploadItem(img, canReadFiles, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, imgIndexInScope, thumbHdStore = null, probeCtx = null) {
    const anchor = img.closest('a[href]');
    if (anchor && !/^file:/i.test(anchor.getAttribute('href'))) return null;
    if (img.closest('[data-testid*="avatar" i],[class*="avatar" i],[role="presentation"]')) return null;
    const src = img.currentSrc || img.getAttribute('src');
    if (!src) return null;
    const file = localItem(src, true);
    if (file && IMAGE.test(file.name)) return { ...file, isUpload: true, hdSource: 'disk' };
    if (src.startsWith('data:')) {
      if (src.length > MAX_DATA + 50 || !/^data:image\/(?:png|jpeg|webp|gif|svg\+xml|bmp|avif);base64,/i.test(src)) return null;
    } else {
      try {
        const url = new URL(src, location.href);
        if (url.origin !== location.origin || !['blob:', 'http:', 'https:'].includes(url.protocol)) return null;
        if (url.protocol !== 'blob:' && !img.closest('[data-testid*="attachment" i],[data-attachment-id],.composer-attachment,[data-testid="user-message-media-scroll"],' + QUEUED_MSG)) return null;
      } catch { return null; }
    }
    const cleanAlt = isMeaningfulAlt(img.alt) ? img.alt.trim() : '';
    const baseName = cleanAlt || (img.title || '').trim() || (img.alt || '').trim();
    const imgCard = img.closest(ATTACHMENT_CARD);
    const isVideoPosterImg = img.getAttribute('data-testid') === 'user-message-video-preview'
      || Boolean(img.closest('[data-testid="user-message-video-preview"]'))
      || imgCard?.getAttribute?.('data-attachment-kind') === 'video'
      || /^video$/i.test(String(img.alt || '').trim())
      || USER_VIDEO_EXT.test(baseName);
    const imgPreferKind = isVideoPosterImg ? 'video' : (IMAGE.test(baseName) ? 'image' : null);
    const hd = inspectAttachmentHd(img, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, imgIndexInScope, imgPreferKind, thumbHdStore, probeCtx);
    const mem = hd?.memory || null;
    const disk = hd?.disk || null;
    const artifactUrl = hd?.artifactUrl && hd.artifactUrl !== src ? hd.artifactUrl : '';
    const conversationId = hd?.conversationId || '';
    const resolvedKind = (hd?.mediaKind === 'video' || mem?.mediaKind === 'video' || disk?.mediaKind === 'video') ? 'video' : 'image';
    if (resolvedKind === 'video') {
      const vidName = cleanAlt || mem?.name || disk?.name || hd?.name || extractChipFilenameHint(img, imgCard, img.closest?.('button')) || 'video.mp4';
      const posterSrc = isSafeMemoryImageUrl(src) ? src : '';
      if (mem && mem.src && isSafeMemoryVideoUrl(mem.src)) {
        return {
          name: vidName,
          src: mem.src,
          fallbackSrc: mem.src,
          ...(Number.isFinite(mem.bytes) ? { bytes: mem.bytes } : {}),
          ...(posterSrc ? { posterSrc } : {}),
          ...(disk && canReadFiles() ? { revealPath: disk.path } : {}),
          isUpload: true,
          hdSource: mem.kind,
          mediaKind: 'video'
        };
      }
      if (disk && canReadFiles()) {
        return {
          name: vidName,
          path: disk.path,
          ...(conversationId ? { conversationId } : {}),
          ...(mem && mem.src && isSafeMemoryVideoUrl(mem.src) ? { fallbackSrc: mem.src } : {}),
          ...(posterSrc ? { posterSrc } : {}),
          isUpload: true,
          hdSource: 'disk',
          mediaKind: 'video'
        };
      }
    }
    const sourceMeta = {
      sourceNode: img,
      ...(Number.isInteger(imgIndexInScope) && imgIndexInScope >= 0 ? { sourceIndex: imgIndexInScope } : {})
    };

    if (mem && mem.src && (mem.kind === 'inline-data' || mem.kind === 'file-capture' || (mem.kind === 'fiber-url' && mem.src !== src))) {
      return {
        name: cleanAlt || hd?.name || disk?.name || mem.name || baseName,
        src: mem.src,
        fallbackSrc: src,
        ...(mem.rawRef ? { _memoryRawRef: mem.rawRef } : {}),
        ...(Number.isFinite(mem.bytes) ? { bytes: mem.bytes } : {}),
        ...(disk && canReadFiles() ? { revealPath: disk.path, diskFallbackPath: disk.path } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(artifactUrl && isSafeSameOriginArtifactUrl(artifactUrl) ? { artifactFallbackSrc: artifactUrl } : {}),
        ...sourceMeta,
        isUpload: true,
        hdSource: mem.kind,
        mediaKind: 'image'
      };
    }
    if (disk && canReadFiles()) {
      return {
        name: cleanAlt || hd?.name || disk.name || baseName,
        path: disk.path,
        ...(conversationId ? { conversationId } : {}),
        ...(artifactUrl ? { artifactFallbackSrc: artifactUrl } : {}),
        fallbackSrc: mem?.src || src,
        ...sourceMeta,
        isUpload: true,
        hdSource: 'disk',
        mediaKind: 'image'
      };
    }
    if (artifactUrl && isSafeSameOriginArtifactUrl(artifactUrl)) {
      return {
        name: cleanAlt || hd?.name || disk?.name || baseName,
        src: artifactUrl,
        artifactFallbackSrc: artifactUrl,
        ...(conversationId ? { conversationId } : {}),
        fallbackSrc: src,
        ...sourceMeta,
        isUpload: true,
        hdSource: 'fiber-url',
        mediaKind: 'image'
      };
    }
    const isSameOriginArtifactSrc = isSafeSameOriginArtifactUrl(src);
    const inAttachContainer = Boolean(img.closest(ATTACHMENT_CARD + ',' + QUEUED_MSG));
    const undecodedThumb = !isSameOriginArtifactSrc && inAttachContainer && img.naturalWidth === 0 && !img.complete && isCacheableThumbKey(src);
    const likelyThumb = !isSameOriginArtifactSrc && inAttachContainer && ((img.naturalWidth > 0 && img.naturalWidth <= 400) || undecodedThumb);
    return {
      name: cleanAlt || hd?.name || baseName,
      src,
      ...(undecodedThumb ? { _provisionalThumb: true } : {}),
      ...(conversationId ? { conversationId } : {}),
      ...sourceMeta,
      isUpload: true,
      hdSource: likelyThumb ? 'thumbnail' : 'inline',
      mediaKind: 'image'
    };
  }

  function uploadVideoOrChipItem(node, canReadFiles, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, itemIndexInScope, thumbHdStore = null, probeCtx = null) {
    if (!node || node.nodeType !== 1) return null;
    if (node.closest('[data-testid*="avatar" i],[class*="avatar" i]')) return null;
    const card = node.closest(ATTACHMENT_CARD) || node;
    const vidEl = node.tagName === 'VIDEO' ? node : (node.querySelector ? node.querySelector('video') : null);
    if (vidEl) {
      const rawSrc = vidEl.currentSrc || vidEl.getAttribute('src') || vidEl.querySelector?.('source')?.getAttribute?.('src') || '';
      const poster = vidEl.getAttribute?.('poster') || '';
      const file = rawSrc ? localItem(rawSrc, true) : null;
      if (file && USER_VIDEO_EXT.test(file.name) && canReadFiles()) {
        return { ...file, ...(isSafeMemoryImageUrl(poster) ? { posterSrc: poster } : {}), isUpload: true, hdSource: 'disk', mediaKind: 'video' };
      }
      if (isSafeMemoryVideoUrl(rawSrc)) {
        return {
          name: extractChipFilenameHint(vidEl, card, vidEl.closest?.('button')) || 'video.mp4',
          src: rawSrc,
          fallbackSrc: rawSrc,
          ...(isSafeMemoryImageUrl(poster) ? { posterSrc: poster } : {}),
          isUpload: true,
          hdSource: 'inline',
          mediaKind: 'video'
        };
      }
    }
    const posterImg = node.tagName === 'IMG' ? node : (node.querySelector ? node.querySelector('img') : null);
    if (posterImg) {
      return uploadItem(posterImg, canReadFiles, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, itemIndexInScope, thumbHdStore, probeCtx);
    }
    const labelHint = extractChipFilenameHint(node, card, node.closest?.('button'));
    const hasVideoExtText = USER_VIDEO_EXT.test(labelHint);
    const hasVideocamBadge = Boolean(
      card.getAttribute?.('data-attachment-kind') === 'video'
      || /videocam|movie|video/i.test(String(card.getAttribute?.('aria-label') || ''))
      || (node.closest?.('[data-testid="user-message-media-scroll"]') && node.matches?.('button'))
    );
    const preferKind = (hasVideoExtText || hasVideocamBadge) ? 'video' : null;
    const hd = inspectAttachmentHd(node, getCapturedUrlForFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, itemIndexInScope, preferKind, thumbHdStore, probeCtx);
    if (!hd || hd.mediaKind !== 'video') return null;
    const mem = hd.memory;
    const disk = hd.disk;
    const vidName = mem?.name || disk?.name || labelHint || 'video.mp4';
    if (mem && mem.src && isSafeMemoryVideoUrl(mem.src)) {
      return {
        name: vidName,
        src: mem.src,
        fallbackSrc: mem.src,
        ...(Number.isFinite(mem.bytes) ? { bytes: mem.bytes } : {}),
        ...(disk && canReadFiles() ? { revealPath: disk.path } : {}),
        isUpload: true,
        hdSource: mem.kind,
        mediaKind: 'video'
      };
    }
    if (disk && canReadFiles()) {
      return {
        name: vidName,
        path: disk.path,
        ...(hd.conversationId ? { conversationId: hd.conversationId } : {}),
        ...(mem && mem.src && isSafeMemoryVideoUrl(mem.src) ? { fallbackSrc: mem.src } : {}),
        isUpload: true,
        hdSource: 'disk',
        mediaKind: 'video'
      };
    }
    return null;
  }

  function imageSource(data) {
    if (data?.ok && data.kind === 'image' && IMAGE_MIME.test(data.mime)
      && typeof data.base64 === 'string' && data.base64.length <= MAX_DATA) {
      return 'data:' + data.mime + ';base64,' + data.base64;
    }
    return '';
  }

  function sizeText(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return bytes + ' B';
    return bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB';
  }

  function reasonMessage(t, data) {
    const reason = data?.reason || data?.errorCode || '';
    switch (reason) {
      case 'image_too_large':
      case 'too_large': return t('media.tooLarge');
      case 'unsupported_type': return t('media.unsupported') || t('media.unavailable');
      case 'file_not_found':
      case 'path_not_found': return t('media.notFound') || t('media.unavailable');
      case 'permission_denied': return t('media.permissionDenied') || t('media.unavailable');
      case 'symlink_unsafe':
      case 'unsafe_path': return t('media.symlinkUnsafe') || t('media.unavailable');
      case 'unc_blocked': return t('media.uncBlocked') || t('media.unavailable');
      case 'corrupt_or_mismatch': return t('media.corruptOrMismatch') || t('media.unsupported');
      case 'media_changed': return t('media.mediaChanged') || t('media.unavailable');
      default:
        return data?.ok ? t('media.unsupported') : t('media.unavailable');
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function buildThemedShowcaseHtml(spec = {}) {
    const title = escapeHtml(spec.title || 'Visual Showcase');
    const subtitle = spec.subtitle ? `<p class="ag-sc-sub">${escapeHtml(spec.subtitle)}</p>` : '';
    const bodyHtml = typeof spec.bodyHtml === 'string' ? spec.bodyHtml : '';
    const tokens = spec.themeTokens || {};
    const accent = typeof tokens.accent === 'string' && /^#[0-9a-f]{3,8}$/i.test(tokens.accent) ? tokens.accent : '#509afa';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>
  :root{--ag-bg:#f6f8fb;--ag-fg:#1e2430;--ag-card:#ffffff;--ag-border:#d4dbe6;--ag-muted:#556070;--ag-accent:${accent}}
  @media (prefers-color-scheme:dark){:root{--ag-bg:#12151a;--ag-fg:#edf2f7;--ag-card:#1b2029;--ag-border:#323b49;--ag-muted:#9ca7b8;--ag-accent:${accent}}}
  *{box-sizing:border-box}
  body{margin:0;padding:20px;background:var(--ag-bg);color:var(--ag-fg);font:14px/1.55 system-ui,-apple-system,sans-serif}
  .ag-sc-shell{max-width:920px;margin:0 auto;background:var(--ag-card);border:1px solid var(--ag-border);border-radius:14px;padding:18px 20px}
  .ag-sc-title{margin:0 0 4px;font-size:18px;font-weight:500;letter-spacing:-.01em}
  .ag-sc-sub{margin:0 0 14px;color:var(--ag-muted);font-size:13px}
  .ag-sc-body{display:grid;gap:12px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{padding:8px 10px;border-bottom:1px solid var(--ag-border);text-align:left}
  th{color:var(--ag-muted);font-weight:500}
</style>
</head>
<body>
<main class="ag-sc-shell" data-ag-showcase="v1">
  <h1 class="ag-sc-title">${title}</h1>
  ${subtitle}
  <section class="ag-sc-body">${bodyHtml}</section>
</main>
</body>
</html>`;
  }

  const controlsCss = `
    *, *::before, *::after { box-sizing: border-box }
    [hidden] { display:none !important }
    button, select, summary { color:inherit; font:inherit; cursor:pointer }
    button, select { border:1px solid transparent; border-radius:8px; background:transparent; padding:5px 9px;
      transition: background-color 140ms ease, border-color 140ms ease, opacity 140ms ease }
    button:hover:not(:disabled), summary:hover { background:color-mix(in srgb,currentColor 12%,transparent) }
    :focus-visible { outline:2px solid var(--ag-host-accent,#509afa); outline-offset:2px }
    button:disabled { opacity:.42; cursor:default }
  `;

  const dialogCss = controlsCss + `
    :host {
      position:fixed; inset:0; pointer-events:none; color-scheme:dark;
      --ease-out:cubic-bezier(0.23, 1, 0.32, 1);
      --media-base-opaque:#151515;
      --media-bg:var(--ag-custom-panel-bg,var(--ag-host-bg,#151515));
      --media-stage-bg:color-mix(in srgb,var(--media-bg) 97%,#ffffff 3%);
      --media-header-bg:color-mix(in srgb,var(--media-bg) 92%,#ffffff 8%);
      --media-fg:var(--ag-host-fg,#eaeaea);
      --media-fg-muted:var(--ag-host-fg-secondary,color-mix(in srgb,var(--media-fg) 68%,transparent));
      --media-card:var(--media-header-bg);
      --media-surface:var(--media-stage-bg);
      --media-elevated:color-mix(in srgb,var(--media-bg) 85%,#ffffff 15%);
      --media-popover:var(--ag-panel-popover-bg,var(--media-header-bg));
      --media-row:color-mix(in srgb,var(--media-bg) 94%,#ffffff 6%);
      --media-border:color-mix(in srgb,var(--ag-host-fg,#ececec) 10%,transparent);
      --media-accent:var(--ag-host-accent,#509afa);
      --media-accent-border:var(--ag-host-accent-border,var(--media-accent));
      --media-accent-soft-bg:var(--ag-host-accent-soft-bg,color-mix(in srgb,var(--media-accent) 22%,var(--media-popover)));
      --media-accent-on-soft:var(--ag-host-accent-on-soft,var(--media-fg));
      --media-accent-text:var(--ag-host-accent-text,var(--media-accent));
      --media-glass:var(--media-header-bg);
      --media-pill-bg:color-mix(in srgb,var(--media-header-bg) 95%,transparent);
      --media-backdrop:rgba(0,0,0,.22);
      --media-highlight:transparent;
      --media-edge-idle-bg:rgba(40,40,40,.38);
      --media-edge-idle-border:rgba(255,255,255,.06);
      --media-shadow:none
    }
    :host([data-theme="light"]:not([data-panel-tone="dark"])),
    :host([data-panel-tone="light"]) {
      color-scheme:light;
      --media-base-opaque:#ffffff;
      --media-bg:var(--ag-custom-panel-bg,var(--ag-host-card,#ffffff));
      --media-stage-bg:var(--media-bg);
      --media-header-bg:color-mix(in srgb,var(--media-bg) 95.5%,#000000 4.5%);
      --media-fg:var(--ag-host-fg,#18181b);
      --media-fg-muted:var(--ag-host-fg-secondary,color-mix(in srgb,var(--media-fg) 68%,transparent));
      --media-card:var(--media-header-bg);
      --media-surface:var(--media-stage-bg);
      --media-elevated:color-mix(in srgb,var(--media-bg) 90%,#000000 10%);
      --media-popover:var(--ag-panel-popover-bg,#ffffff);
      --media-row:color-mix(in srgb,var(--media-bg) 94%,#000000 6%);
      --media-border:color-mix(in srgb,var(--ag-host-fg,#18181b) 10%,transparent);
      --media-accent-border:var(--ag-host-accent-border,var(--media-accent));
      --media-accent-soft-bg:var(--ag-host-accent-soft-bg,color-mix(in srgb,var(--media-accent) 16%,var(--media-popover)));
      --media-accent-on-soft:var(--ag-host-accent-on-soft,var(--media-fg));
      --media-accent-text:var(--ag-host-accent-text,var(--media-accent));
      --media-glass:var(--media-header-bg);
      --media-pill-bg:color-mix(in srgb,var(--media-popover) 96%,transparent);
      --media-backdrop:rgba(15,23,42,.12);
      --media-highlight:transparent;
      --media-edge-idle-bg:rgba(245,245,245,.52);
      --media-edge-idle-border:rgba(24,24,27,.08);
      --media-shadow:none
    }
    dialog {
      pointer-events:auto; background-color:var(--media-base-opaque);
      background-image:linear-gradient(var(--media-bg),var(--media-bg)); color:var(--media-fg);
      border:1px solid var(--media-border); border-radius:14px;
      width:min(88vw,1380px); max-width:88vw; height:min(86vh,900px); max-height:86vh; padding:0;
      box-sizing:border-box;
      font:13.5px/1.45 var(--ag-host-font-family,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);
      overflow:hidden; box-shadow:none;
      transition:opacity 180ms var(--ease-out), transform 180ms var(--ease-out)
    }
    :host([data-fullscreen="true"]) dialog,
    dialog[data-fullscreen="true"],
    dialog:fullscreen {
      inset:0 !important;
      width:100vw !important; max-width:100vw !important;
      height:100vh !important; max-height:100vh !important;
      margin:0 !important; border-radius:0 !important; border:0 !important; border-width:0 !important;
      box-shadow:none !important;
      transform:none !important
    }
    @starting-style { dialog[open] { opacity:0; transform:scale(0.96) } }
    dialog[open] { display:flex; flex-direction:column }
    dialog::backdrop {
      background:var(--media-backdrop);
      background-image:none;
      box-shadow:none;
      backdrop-filter:blur(14px) saturate(108%);
      -webkit-backdrop-filter:blur(14px) saturate(108%)
    }
    :host([data-backdrop-mode="transparent"]) dialog::backdrop,
    dialog[data-backdrop-mode="transparent"]::backdrop {
      background:transparent !important;
      background-image:none !important;
      box-shadow:none !important;
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important
    }
    header, footer, nav, .video, .external, .ag-lb-title, .ag-lb-vbar { display:flex; align-items:center; gap:6px }
    header, footer, [data-filmstrip] { user-select:none; -webkit-user-select:none }
    header {
      flex:0 0 auto; min-height:50px; box-sizing:border-box;
      padding:10px 14px; background:var(--media-header-bg); color:var(--media-fg);
      backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
      border-bottom:1px solid var(--media-border);
      transition:opacity 200ms var(--ease-out); z-index:3
    }
    header button[aria-pressed="true"] {
      background:var(--media-row); border-color:var(--media-border)
    }
    .ag-lb-title {
      flex:1 1 auto; min-width:0; overflow:hidden; gap:6px
    }
    header strong,
    header strong.ag-lb-filename {
      overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
      flex:0 1 auto; min-width:24px; font-weight:500; letter-spacing:-0.01em; color:var(--media-fg)
    }
    header button.ag-lb-copy-name {
      flex:0 0 auto; width:26px; height:26px; min-width:26px; min-height:26px;
      padding:0; border-radius:7px; color:var(--media-fg-muted);
      background:transparent; border:1px solid transparent
    }
    header button.ag-lb-copy-name:hover:not(:disabled) {
      color:var(--media-fg); background:var(--media-elevated); border-color:var(--media-border)
    }
    header button.ag-lb-copy-name[data-copied="true"],
    header button.ag-lb-copy-name[data-copied="true"]:hover:not(:disabled) {
      color:var(--ag-status-emerald,#22c55e);
      background:color-mix(in srgb,var(--ag-status-emerald,#22c55e) 12%,transparent);
      border-color:color-mix(in srgb,var(--ag-status-emerald,#22c55e) 34%,transparent)
    }
    [data-progress], .ag-lb-page-count, .info, output, [data-hd-badge], .ag-lb-vtime { font-variant-numeric:tabular-nums; color:var(--media-fg); white-space:nowrap; font-size:12px }
    [data-progress], .ag-lb-page-count {
      flex:0 0 auto; padding:2px 8px; border-radius:7px; direction:ltr; font-weight:500;
      color:var(--media-fg-muted); background:var(--media-row); border:1px solid var(--media-border)
    }
    .info { color:var(--media-fg-muted) }
    [data-hd-badge] { padding:2px 8px; border-radius:999px; font-size:11px; font-weight:500; color:var(--media-fg);
      border:1px solid var(--media-border); background:var(--media-row) }
    [data-hd-badge="hd"] { border-color:var(--media-accent-border);
      background:var(--media-accent-soft-bg); color:var(--media-accent-on-soft) }
    [data-stage] {
      flex:1 1 0%; min-height:0; width:100%; height:100%; overflow:hidden;
      display:flex; align-items:center; justify-content:center; position:relative;
      background-color:var(--media-base-opaque);
      background-image:linear-gradient(var(--media-stage-bg),var(--media-stage-bg))
    }
    [data-stage] > img, [data-stage] > video {
      max-width:100%; max-height:100%; object-fit:contain; touch-action:none;
      display:block; flex:0 0 auto; position:relative; z-index:2
    }
    [data-stage] > video { width:100%; height:100% }
    .ag-lb-stage-ghost {
      position:absolute; inset:0; pointer-events:none; z-index:1;
      background-position:center; background-repeat:no-repeat; background-size:contain
    }
    .ag-lb-loading-pill {
      position:absolute; left:50%; top:50%; transform:translate(-50%,-50%);
      z-index:3; pointer-events:none; padding:5px 12px; border-radius:999px;
      font-size:12px; color:var(--media-fg-muted);
      background:var(--media-pill-bg); border:1px solid var(--media-border);
      backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px)
    }
    button.ag-lb-edge-nav {
      position:absolute; top:50%; transform:translateY(-50%) scale(1); z-index:4;
      width:28px; height:56px; min-width:28px; min-height:56px; padding:0; border-radius:8px;
      display:inline-flex; align-items:center; justify-content:center;
      opacity:0.18;
      background:var(--media-edge-idle-bg); color:var(--media-fg);
      border:1px solid var(--media-edge-idle-border);
      box-shadow:none;
      direction:ltr;
      transition:opacity 150ms ease, background-color 150ms ease, border-color 150ms ease, transform 150ms ease
    }
    button.ag-lb-edge-nav.is-prev { left:14px }
    button.ag-lb-edge-nav.is-next { right:14px }
    dialog[data-edge-hover="prev"] button.ag-lb-edge-nav.is-prev:not(:disabled),
    [data-stage][data-edge-hover="prev"] ~ button.ag-lb-edge-nav.is-prev:not(:disabled),
    dialog[data-edge-hover="next"] button.ag-lb-edge-nav.is-next:not(:disabled),
    [data-stage][data-edge-hover="next"] ~ button.ag-lb-edge-nav.is-next:not(:disabled),
    button.ag-lb-edge-nav:hover:not(:disabled),
    button.ag-lb-edge-nav:focus-visible:not(:disabled) {
      opacity:0.96;
      background:var(--media-card); border-color:var(--media-border);
      transform:translateY(-50%) scale(1)
    }
    button.ag-lb-edge-nav:active:not(:disabled) {
      opacity:1;
      transform:translateY(-50%) scale(0.95)
    }
    button.ag-lb-edge-nav:disabled {
      opacity:0; cursor:default
    }
    [data-filmstrip] {
      flex:0 0 auto; height:50px; min-height:50px; box-sizing:border-box;
      display:flex; align-items:center; gap:6px; padding:7px 14px; overflow-x:auto; overscroll-behavior:contain;
      background:var(--media-header-bg);
      border-top:1px solid var(--media-border);
      scrollbar-width:none; transition:opacity 200ms var(--ease-out); z-index:2
    }
    [data-filmstrip]::-webkit-scrollbar { display:none }
    .ag-fs-item {
      flex:none; display:inline-flex; align-items:center; gap:5px; min-width:44px; max-width:132px; height:36px;
      padding:3px 7px; border-radius:8px; border:1px solid var(--media-border);
      background:var(--media-row); color:var(--media-fg); font-size:11.5px; overflow:hidden;
      transition:border-color 140ms ease, background-color 140ms ease, transform 140ms var(--ease-out)
    }
    .ag-fs-thumb {
      display:inline-block; width:28px; height:28px; border-radius:5px; flex:none;
      background-size:cover; background-position:center; background-repeat:no-repeat;
      border:1px solid var(--media-border)
    }
    .ag-fs-item span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    button.ag-fs-item[aria-current="true"],
    button.ag-fs-item[aria-current="true"]:hover:not(:disabled) {
      border-color:var(--media-accent-border);
      background:var(--media-accent-soft-bg); color:var(--media-accent-on-soft); font-weight:500
    }
    .ag-lb-dock {
      flex:0 0 auto; width:100%; box-sizing:border-box; position:relative;
      display:flex; flex-direction:column; align-items:center; gap:8px; padding:10px 56px 12px;
      background:linear-gradient(to top, color-mix(in srgb,var(--media-stage-bg) 88%,transparent), transparent);
      z-index:3; transition:opacity 200ms var(--ease-out)
    }
    button.ag-lb-fullscreen-btn {
      position:absolute; right:14px; bottom:17px;
      width:36px; height:36px; min-width:36px; min-height:36px; padding:0;
      display:inline-flex; align-items:center; justify-content:center;
      border-radius:10px;
      background:var(--media-pill-bg); color:var(--media-fg);
      border:1px solid var(--media-border);
      backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
      box-shadow:none;
      transition:background-color 120ms ease, border-color 120ms ease, transform 100ms var(--ease-out), opacity 120ms ease
    }
    button.ag-lb-fullscreen-btn:hover:not(:disabled) {
      background:var(--media-elevated); border-color:var(--media-border)
    }
    button.ag-lb-fullscreen-btn[aria-pressed="true"],
    button.ag-lb-fullscreen-btn[aria-pressed="true"]:hover:not(:disabled) {
      background:var(--media-row); border-color:var(--media-accent-border)
    }
    button.ag-lb-fullscreen-btn:active:not(:disabled) {
      transform:scale(0.95)
    }
    .ag-lb-vbar {
      width:min(760px, 100%); padding:6px 12px; border-radius:12px; gap:10px;
      background:var(--media-pill-bg); color:var(--media-fg); border:1px solid var(--media-border);
      backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
      box-shadow:0 8px 24px rgba(0,0,0,.20);
      direction:ltr
    }
    .ag-lb-scrub {
      flex:1 1 auto; min-width:90px; height:4px; accent-color:var(--media-accent); cursor:pointer;
      background:var(--media-border); border-radius:999px
    }
    .ag-lb-vol-wrap { display:inline-flex; align-items:center; gap:4px }
    .ag-lb-vol { width:56px; height:4px; accent-color:var(--media-accent); cursor:pointer }
    .ag-lb-rate-wrap { position:relative; display:inline-flex; align-items:center }
    .ag-lb-rate-native {
      position:absolute; width:1px; height:1px; opacity:0; pointer-events:none; margin:0; padding:0; border:0
    }
    .ag-lb-rate-menu {
      position:absolute; bottom:calc(100% + 8px); right:0; min-width:86px; padding:4px;
      display:flex; flex-direction:column; gap:2px; border-radius:10px;
      background:var(--media-popover); color:var(--media-fg); border:1px solid var(--media-border);
      backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px);
      box-shadow:0 12px 32px rgba(0,0,0,.28);
      transform-origin:bottom center; z-index:10;
      transition:opacity 150ms var(--ease-out), transform 150ms var(--ease-out)
    }
    @starting-style { .ag-lb-rate-menu:not([hidden]) { opacity:0; transform:scale(0.94) translateY(4px) } }
    footer {
      min-height:46px; box-sizing:border-box;
      max-width:100%; padding:5px 8px; border-radius:14px; gap:8px; justify-content:center; flex-wrap:wrap;
      background:var(--media-pill-bg); color:var(--media-fg); border:1px solid var(--media-border);
      backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px);
      box-shadow:0 10px 28px rgba(0,0,0,.22)
    }
    footer .ag-lb-group[data-loading="true"] { opacity:0.55 }
    .ag-lb-group {
      display:inline-flex; align-items:center; gap:3px; padding:2px;
      border-radius:10px; background:var(--media-row);
      border:1px solid var(--media-border)
    }
    .ag-lb-sep { width:1px; height:18px; background:var(--media-border); margin:0 2px; flex:none }
    footer button, header button, .ag-lb-vbar button {
      display:inline-flex; align-items:center; justify-content:center; gap:5px;
      min-width:30px; min-height:30px; padding:4px 7px; border-radius:8px; font-size:12.5px;
      background:transparent; color:var(--media-fg); border:1px solid transparent;
      transition:background-color 120ms ease, border-color 120ms ease, transform 100ms var(--ease-out), opacity 120ms ease
    }
    footer button:hover:not(:disabled), header button:hover:not(:disabled), .ag-lb-vbar button:hover:not(:disabled) {
      background:var(--media-elevated); border-color:var(--media-border)
    }
    footer button:active:not(:disabled), header button:active:not(:disabled), .ag-lb-vbar button:active:not(:disabled) {
      transform:scale(0.95)
    }
    .ag-lb-vbar button.ag-lb-rate-btn {
      min-width:46px; height:30px; padding:0 9px; font-size:12px; font-weight:500; font-variant-numeric:tabular-nums;
      border-radius:8px; border:1px solid var(--media-border);
      background:var(--media-row); color:var(--media-fg)
    }
    .ag-lb-vbar button.ag-lb-rate-btn:hover:not(:disabled) {
      background:var(--media-elevated); border-color:var(--media-accent-border)
    }
    .ag-lb-vbar button.ag-lb-rate-opt {
      width:100%; min-width:0; min-height:28px; padding:4px 10px; justify-content:space-between;
      display:flex; align-items:center; gap:8px; font-size:12px; font-variant-numeric:tabular-nums;
      border-radius:7px; background:transparent; color:var(--media-fg); border:1px solid transparent
    }
    .ag-lb-vbar button.ag-lb-rate-opt:hover:not(:disabled) { background:var(--media-row); border-color:transparent }
    .ag-lb-vbar button.ag-lb-rate-opt[aria-checked="true"],
    .ag-lb-vbar button.ag-lb-rate-opt[aria-checked="true"]:hover:not(:disabled) {
      background:var(--media-accent-soft-bg);
      color:var(--media-accent-on-soft); border-color:var(--media-accent-border); font-weight:500
    }
    .ag-lb-btn-lbl { font-size:12px; font-weight:500; white-space:nowrap }
    nav, .video { direction:ltr }
    output { min-width:44px; text-align:center; font-weight:500; color:var(--media-fg) }
    input.ag-lb-zoom-slider {
      -webkit-appearance:none; appearance:none;
      width:92px; height:4px; margin:0 4px; padding:0; border:0;
      border-radius:999px; cursor:pointer; outline:none; flex:0 0 auto;
      background:linear-gradient(to right, var(--media-fg) 0%, var(--media-fg) var(--ag-lb-zoom-pct, 40%), var(--media-border) var(--ag-lb-zoom-pct, 40%), var(--media-border) 100%)
    }
    input.ag-lb-zoom-slider::-webkit-slider-thumb {
      -webkit-appearance:none; appearance:none;
      width:12px; height:12px; border-radius:50%;
      background:var(--media-fg); border:1.5px solid var(--media-base-opaque);
      transition:transform 120ms var(--ease-out)
    }
    input.ag-lb-zoom-slider:hover:not(:disabled)::-webkit-slider-thumb {
      transform:scale(1.15)
    }
    input.ag-lb-zoom-slider:disabled {
      opacity:0.42; cursor:default
    }
    .ag-lb-vbar button[data-action="mute"][aria-pressed="true"],
    .ag-lb-vbar button[data-action="mute"][aria-pressed="true"]:hover:not(:disabled) {
      color:var(--media-accent-on-soft); background:var(--media-accent-soft-bg);
      border-color:var(--media-accent-border)
    }
    [data-fallback] { max-width:92%; padding:24px 28px; border:1px solid var(--media-border); border-radius:14px;
      text-align:center; background:var(--media-popover); color:var(--media-fg); overflow-wrap:anywhere; box-shadow:0 8px 28px rgba(0,0,0,.22) }
    [data-fallback] strong { display:block; margin-bottom:8px; color:var(--media-fg); letter-spacing:.04em }
    [role="status"] { font-size:12px; color:var(--media-fg-muted) }
    dialog[data-chrome-idle="true"] header,
    dialog[data-chrome-idle="true"] .ag-lb-dock,
    dialog[data-chrome-idle="true"] [data-filmstrip] { opacity:0.16 }
    dialog[data-chrome-idle="true"] button.ag-lb-edge-nav:not(:disabled) { opacity:0.18 }
    dialog[data-chrome-idle="true"][data-edge-hover="prev"] button.ag-lb-edge-nav.is-prev:not(:disabled),
    dialog[data-chrome-idle="true"][data-edge-hover="next"] button.ag-lb-edge-nav.is-next:not(:disabled),
    dialog[data-chrome-idle="true"] button.ag-lb-edge-nav:hover:not(:disabled),
    dialog[data-chrome-idle="true"] button.ag-lb-edge-nav:focus-visible:not(:disabled) { opacity:0.96 }
    @media (hover:hover) and (pointer:fine) {
      .ag-fs-item:hover { transform:translateY(-1px) }
    }
    @media (prefers-reduced-transparency:reduce) {
      header, footer, .ag-lb-fullscreen-btn, .ag-lb-vbar, .ag-lb-rate-menu, [data-filmstrip], .ag-lb-edge-nav, .ag-lb-loading-pill {
        background:var(--media-card); backdrop-filter:none; -webkit-backdrop-filter:none
      }
      dialog::backdrop { backdrop-filter:none }
    }
    @media (prefers-reduced-motion:reduce) {
      dialog, header, .ag-lb-dock, [data-filmstrip], .ag-fs-item, .ag-lb-rate-menu, .ag-lb-edge-nav, button, input.ag-lb-zoom-slider::-webkit-slider-thumb { transition:none !important }
      @starting-style { dialog[open], .ag-lb-rate-menu:not([hidden]) { transform:none } }
      footer button:active, header button:active, .ag-lb-vbar button:active, .ag-lb-fullscreen-btn:active { transform:none !important }
      button.ag-lb-edge-nav:hover:not(:disabled), button.ag-lb-edge-nav:active:not(:disabled) { transform:translateY(-50%) !important }
    }
    @media(max-width:680px) {
      header { flex-wrap:wrap; padding:6px 8px; gap:4px }
      .info { order:1; width:100%; text-align:center; font-size:11.5px }
      .ag-lb-btn-lbl { display:none }
      .ag-lb-vol { display:none }
      input.ag-lb-zoom-slider { width:64px }
      .ag-lb-dock { padding:6px 48px 8px }
      button.ag-lb-fullscreen-btn { right:8px; bottom:13px; width:34px; height:34px; min-width:34px; min-height:34px }
      button.ag-lb-edge-nav.is-prev { left:10px }
      button.ag-lb-edge-nav.is-next { right:10px }
    }
    :host([${LITE_MODE_ATTR}="true"]),
    :host-context(html[${LITE_MODE_ATTR}="true"]),
    :host-context(body[${LITE_MODE_ATTR}="true"]) {
      --media-glass:var(--media-card);
      --media-pill-bg:var(--media-card);
      --media-backdrop:rgba(0,0,0,.52);
      --media-shadow:none
    }
    :host([${LITE_MODE_ATTR}="true"][data-theme="light"]:not([data-panel-tone="dark"])),
    :host([${LITE_MODE_ATTR}="true"][data-panel-tone="light"]) {
      --media-backdrop:rgba(15,23,42,.28);
      --media-shadow:none
    }
    :host([${LITE_MODE_ATTR}="true"][data-theme="light"]:not([data-panel-tone="dark"])) dialog::backdrop,
    :host([${LITE_MODE_ATTR}="true"][data-panel-tone="light"]) dialog::backdrop {
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      background:rgba(15,23,42,.28) !important
    }
    :host([${LITE_MODE_ATTR}="true"]) dialog::backdrop,
    :host-context(html[${LITE_MODE_ATTR}="true"]) dialog::backdrop,
    :host-context(body[${LITE_MODE_ATTR}="true"]) dialog::backdrop {
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      background:var(--media-backdrop,rgba(0,0,0,.52)) !important;
      transition:none !important;
      transition-duration:0s !important;
      animation:none !important
    }
    :host([${LITE_MODE_ATTR}="true"][data-backdrop-mode="transparent"]) dialog::backdrop,
    :host([data-backdrop-mode="transparent"]) dialog[data-backdrop-mode="transparent"]::backdrop,
    :host-context(html[${LITE_MODE_ATTR}="true"]) dialog[data-backdrop-mode="transparent"]::backdrop,
    :host-context(body[${LITE_MODE_ATTR}="true"]) dialog[data-backdrop-mode="transparent"]::backdrop {
      background:transparent !important;
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important
    }
    :host([${LITE_MODE_ATTR}="true"]) header,
    :host([${LITE_MODE_ATTR}="true"]) footer,
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn,
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-vbar,
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-rate-menu,
    :host([${LITE_MODE_ATTR}="true"]) [data-filmstrip],
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-edge-nav,
    :host-context(html[${LITE_MODE_ATTR}="true"]) header,
    :host-context(html[${LITE_MODE_ATTR}="true"]) footer,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-vbar,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-rate-menu,
    :host-context(html[${LITE_MODE_ATTR}="true"]) [data-filmstrip],
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-edge-nav,
    :host-context(body[${LITE_MODE_ATTR}="true"]) header,
    :host-context(body[${LITE_MODE_ATTR}="true"]) footer,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-vbar,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-rate-menu,
    :host-context(body[${LITE_MODE_ATTR}="true"]) [data-filmstrip],
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-edge-nav {
      background:var(--media-card) !important;
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      box-shadow:none !important
    }
    :host([${LITE_MODE_ATTR}="true"]) *,
    :host([${LITE_MODE_ATTR}="true"]) *::before,
    :host([${LITE_MODE_ATTR}="true"]) *::after,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *::before,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *::after,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *::before,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *::after {
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      transition:none !important;
      transition-duration:0s !important;
      transition-delay:0s !important;
      animation:none !important;
      will-change:auto !important
    }
    :host([${LITE_MODE_ATTR}="true"]) footer button:active,
    :host([${LITE_MODE_ATTR}="true"]) header button:active,
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn:active,
    :host([${LITE_MODE_ATTR}="true"]) .ag-lb-vbar button:active,
    :host([${LITE_MODE_ATTR}="true"]) .ag-fs-item:hover,
    :host-context(html[${LITE_MODE_ATTR}="true"]) footer button:active,
    :host-context(html[${LITE_MODE_ATTR}="true"]) header button:active,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn:active,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-lb-vbar button:active,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-fs-item:hover,
    :host-context(body[${LITE_MODE_ATTR}="true"]) footer button:active,
    :host-context(body[${LITE_MODE_ATTR}="true"]) header button:active,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-fullscreen-btn:active,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-lb-vbar button:active,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-fs-item:hover {
      transform:none !important
    }
    :host([${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:hover:not(:disabled),
    :host([${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:active:not(:disabled),
    :host-context(html[${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:hover:not(:disabled),
    :host-context(html[${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:active:not(:disabled),
    :host-context(body[${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:hover:not(:disabled),
    :host-context(body[${LITE_MODE_ATTR}="true"]) button.ag-lb-edge-nav:active:not(:disabled) {
      transform:translateY(-50%) !important
    }
  `;

  function computeClampedPan(panX, panY, mediaW, mediaH, stageW, stageH, curScale, curAngle = 0) {
    if (!Number.isFinite(curScale) || curScale <= 1) return { x: 0, y: 0 };
    const rotated = Math.abs(curAngle % 180) === 90;
    const effW = rotated ? mediaH : mediaW;
    const effH = rotated ? mediaW : mediaH;
    if (!Number.isFinite(effW) || effW <= 0 || !Number.isFinite(effH) || effH <= 0) {
      return { x: 0, y: 0 };
    }
    const sw = Number.isFinite(stageW) && stageW > 0 ? stageW : effW;
    const sh = Number.isFinite(stageH) && stageH > 0 ? stageH : effH;
    const maxPanX = Math.max(0, (effW * curScale - sw) / 2);
    const maxPanY = Math.max(0, (effH * curScale - sh) / 2);
    const nextX = Math.max(-maxPanX, Math.min(maxPanX, Number.isFinite(panX) ? panX : 0));
    const nextY = Math.max(-maxPanY, Math.min(maxPanY, Number.isFinite(panY) ? panY : 0));
    return { x: nextX, y: nextY };
  }

  function computeCursorAnchoredZoom(params) {
    const prevScale = Number(params?.scale);
    const targetScale = Math.max(0.25, Math.min(8, Number(params?.nextScale)));
    const curX = Number(params?.x) || 0;
    const curY = Number(params?.y) || 0;
    if (!Number.isFinite(prevScale) || prevScale <= 0 || !Number.isFinite(targetScale) || targetScale === prevScale) {
      return { scale: Number.isFinite(targetScale) ? targetScale : 1, x: curX, y: curY };
    }
    const rect = params?.stageRect;
    const cx = params?.clientX;
    const cy = params?.clientY;
    if (!rect || !(rect.width > 0) || !(rect.height > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
      return { scale: targetScale, x: curX, y: curY };
    }
    const ratio = targetScale / prevScale;
    const ox = cx - (rect.left + rect.width / 2);
    const oy = cy - (rect.top + rect.height / 2);
    return {
      scale: targetScale,
      x: ox - ratio * (ox - curX),
      y: oy - ratio * (oy - curY)
    };
  }

  function computeWheelZoomFactor(deltaY, ctrlKey, deltaMode = 0) {
    const raw = Number(deltaY);
    if (!Number.isFinite(raw) || raw === 0) return 1;
    let dy = raw;
    if (deltaMode === 1) dy *= 16;
    else if (deltaMode === 2) dy *= 240;
    if (ctrlKey) {
      const clamped = Math.max(-120, Math.min(120, dy));
      return Math.exp(-clamped * 0.01);
    }
    return dy < 0 ? 1.12 : (1 / 1.12);
  }

  function zoomScaleToSliderValue(scale) {
    const clamped = Math.max(0.25, Math.min(8, Number(scale) || 1));
    return Math.round(Math.max(0, Math.min(1000, (Math.log2(clamped / 0.25) / 5) * 1000)));
  }

  function zoomSliderValueToScale(rawVal, snapNear100 = false) {
    let v = Math.max(0, Math.min(1000, Number(rawVal)));
    if (!Number.isFinite(v)) return 1;
    if (snapNear100 && Math.abs(v - 400) <= 12) v = 400;
    if (v === 400) return 1;
    return Math.max(0.25, Math.min(8, 0.25 * Math.pow(32, v / 1000)));
  }

  function createDialog(options, entries, first, opener, siblings, lang, thumbCache, onClose, helpers = null) {
    const { t, readMedia, revealFile, openFile } = options;
    const canReadFiles = helpers?.canReadFiles || options.canReadFiles || (() => typeof readMedia === 'function');
    const upgradeDelays = Array.isArray(options._hdUpgradeDelaysMs) && options._hdUpgradeDelaysMs.length
      ? options._hdUpgradeDelaysMs.map(n => Math.max(10, Number(n) || 1200)).slice(0, 6)
      : HD_UPGRADE_BACKOFF_MS;
    const host = element('div');
    host.dataset.agMediaLightbox = '';
    host.dir = lang === 'ar' ? 'rtl' : 'ltr';
    host.dataset.testid = 'ag-media-lightbox';
    const setTheme = theme => {
      const nextTheme = theme === 'light' ? 'light' : (theme === 'dark' ? 'dark' : (options.getTheme?.() === 'light' ? 'light' : (host.getAttribute('data-theme') || 'dark')));
      host.dataset.theme = nextTheme;
      if (nextTheme === 'dark' && host.getAttribute('data-panel-tone') === 'light') {
        host.removeAttribute('data-panel-tone');
      }
      try { options.syncThemeTarget?.(host); } catch { }
      const rootAccent = typeof document !== 'undefined' ? document.documentElement?.style?.getPropertyValue?.('--ag-host-accent') : '';
      if (rootAccent) {
        if (host.style.getPropertyValue('--ag-host-accent')) host.style.removeProperty('--ag-host-accent');
      } else if (typeof options.getAccent === 'function') {
        const accent = options.getAccent();
        if (accent) host.style.setProperty('--ag-host-accent', accent);
      }
      if (theme === 'light' || theme === 'dark') host.dataset.theme = theme;
    };
    setTheme(options.getTheme?.());
    let dialogLiteEventState = null;
    const setLiteMode = active => {
      if (typeof active === 'boolean') {
        applyHostLiteModeAttr(host, active);
        return;
      }
      const helperActive = typeof helpers?.isLiteModeActive === 'function' ? helpers.isLiteModeActive() : null;
      if (typeof helperActive === 'boolean') {
        applyHostLiteModeAttr(host, helperActive);
        return;
      }
      const domFlag = readDomLiteModeFlag(typeof document !== 'undefined' ? document : null);
      applyHostLiteModeAttr(host, domFlag !== null ? domFlag : dialogLiteEventState === true);
    };
    setLiteMode();
    const dialogLiteTargets = [];
    const onDialogLiteModeEvent = ev => {
      if (disposed) return;
      const domFlag = readDomLiteModeFlag(typeof document !== 'undefined' ? document : null);
      const evFlag = extractLiteModeEventFlag(ev);
      if (domFlag !== null) dialogLiteEventState = null;
      else if (evFlag !== null) dialogLiteEventState = evFlag;
      else dialogLiteEventState = null;
      setLiteMode(domFlag !== null ? domFlag : dialogLiteEventState === true);
    };
    if (typeof helpers?.isLiteModeActive !== 'function') {
      const cands = [];
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') cands.push(window);
      if (typeof document !== 'undefined' && document !== window && typeof document.addEventListener === 'function') cands.push(document);
      for (let tIdx = 0; tIdx < cands.length; tIdx += 1) {
        const tgt = cands[tIdx];
        for (let eIdx = 0; eIdx < LITE_MODE_EVENT_NAMES.length; eIdx += 1) {
          try { tgt.addEventListener(LITE_MODE_EVENT_NAMES[eIdx], onDialogLiteModeEvent); } catch { }
        }
        dialogLiteTargets.push(tgt);
      }
    }
    const root = mountShadow(host, dialogCss);
    const dialog = element('dialog');
    dialog.setAttribute('aria-label', t('media.preview'));
    const header = element('header');
    const titleWrap = element('div');
    titleWrap.className = 'ag-lb-title';
    titleWrap.dataset.testid = 'ag-lb-title';
    const title = element('strong');
    title.className = 'ag-lb-filename';
    title.dir = 'auto';
    title.setAttribute('aria-live', 'polite');
    const isZhLocale = () => {
      const cand = String(lang || (typeof document !== 'undefined' && document.documentElement?.getAttribute?.('lang')) || '');
      return /^zh/i.test(cand);
    };
    const resolveCopyLabel = (copied) => copied
      ? resolveLbText(t('codeCollapse.copied'), 'codeCollapse.copied', isZhLocale() ? '\u5df2\u590d\u5236' : 'Copied')
      : resolveLbText(t('codeCollapse.copy'), 'codeCollapse.copy', isZhLocale() ? '\u590d\u5236' : 'Copy');
    const copyNameBtn = button('copyFilename', resolveCopyLabel(false), '', LB_ICONS.copy);
    copyNameBtn.className = 'ag-lb-copy-name';
    copyNameBtn.dataset.testid = 'ag-lb-copy-filename';
    const progress = element('span');
    progress.className = 'ag-lb-page-count';
    progress.dataset.progress = '';
    titleWrap.append(title, copyNameBtn, progress);
    const hdBadge = element('span');
    hdBadge.dataset.hdBadge = '';
    hdBadge.hidden = true;
    const info = element('span');
    info.className = 'info';
    const backdropBtn = element('button');
    backdropBtn.type = 'button';
    backdropBtn.dataset.action = 'toggleBackdrop';
    backdropBtn.dataset.testid = 'ag-lb-backdrop-toggle';
    const fullscreenBtn = element('button');
    fullscreenBtn.type = 'button';
    fullscreenBtn.className = 'ag-lb-fullscreen-btn';
    fullscreenBtn.dataset.action = 'toggleFullscreen';
    fullscreenBtn.dataset.testid = 'ag-lb-fullscreen-btn';
    const close = button('close', t('common.close'), '', LB_ICONS.close);
    header.append(titleWrap, hdBadge, info, backdropBtn, close);
    const stage = element('div');
    stage.dataset.stage = '';
    stage.tabIndex = -1;
    stage.autofocus = true;
    const edgePrev = button('previous', t('media.previous'), '', LB_ICONS.edgePrev);
    edgePrev.className = 'ag-lb-edge-nav is-prev';
    edgePrev.dataset.testid = 'ag-lb-edge-prev';
    edgePrev.hidden = true;
    const edgeNext = button('next', t('media.next'), '', LB_ICONS.edgeNext);
    edgeNext.className = 'ag-lb-edge-nav is-next';
    edgeNext.dataset.testid = 'ag-lb-edge-next';
    edgeNext.hidden = true;
    const filmstrip = element('div');
    filmstrip.dataset.filmstrip = '';
    filmstrip.setAttribute('role', 'list');
    filmstrip.hidden = true;

    const dock = element('div');
    dock.className = 'ag-lb-dock';
    const vbar = element('div');
    vbar.className = 'ag-lb-vbar';
    vbar.dataset.testid = 'ag-lb-video-bar';
    vbar.hidden = true;
    const playBtn = button('play', t('media.play') || 'Play', '', LB_ICONS.play);
    const vTime = element('span', '0:00 / 0:00');
    vTime.className = 'ag-lb-vtime';
    const scrub = element('input');
    scrub.type = 'range';
    scrub.className = 'ag-lb-scrub';
    scrub.min = '0';
    scrub.max = '1000';
    scrub.step = '1';
    scrub.value = '0';
    scrub.setAttribute('aria-label', t('media.preview'));
    const volWrap = element('div');
    volWrap.className = 'ag-lb-vol-wrap';
    const muteBtn = button('mute', t('media.unmute') || 'Unmute', '', LB_ICONS.mute);
    muteBtn.setAttribute('aria-pressed', 'true');
    const volSlider = element('input');
    volSlider.type = 'range';
    volSlider.className = 'ag-lb-vol';
    volSlider.min = '0';
    volSlider.max = '1';
    volSlider.step = '0.05';
    volSlider.value = '0';
    volSlider.setAttribute('aria-label', t('media.mute') || 'Volume');
    volWrap.append(muteBtn, volSlider);

    const rateWrap = element('div');
    rateWrap.className = 'ag-lb-rate-wrap';
    const rate = element('select');
    rate.className = 'ag-lb-rate-native';
    rate.tabIndex = -1;
    rate.setAttribute('aria-hidden', 'true');
    rate.setAttribute('aria-label', t('media.speed'));
    const rateBtn = element('button', '1×');
    rateBtn.type = 'button';
    rateBtn.className = 'ag-lb-rate-btn';
    rateBtn.dataset.testid = 'ag-lb-rate-btn';
    rateBtn.setAttribute('aria-label', t('media.speed'));
    rateBtn.setAttribute('aria-haspopup', 'menu');
    rateBtn.setAttribute('aria-expanded', 'false');
    rateBtn.setAttribute('aria-controls', 'ag-lb-rate-menu');
    const rateMenu = element('div');
    rateMenu.id = 'ag-lb-rate-menu';
    rateMenu.className = 'ag-lb-rate-menu';
    rateMenu.dataset.testid = 'ag-lb-rate-menu';
    rateMenu.setAttribute('role', 'menu');
    rateMenu.hidden = true;
    const speedOpts = [];
    for (const speed of [0.5, 1, 1.25, 1.5, 2]) {
      rate.append(new Option(speed + '×', String(speed)));
      const optBtn = element('button', speed + '×');
      optBtn.type = 'button';
      optBtn.className = 'ag-lb-rate-opt';
      optBtn.setAttribute('role', 'menuitemradio');
      optBtn.setAttribute('aria-checked', speed === 1 ? 'true' : 'false');
      optBtn.tabIndex = speed === 1 ? 0 : -1;
      optBtn.dataset.speedVal = String(speed);
      rateMenu.append(optBtn);
      speedOpts.push(optBtn);
    }
    rateWrap.append(rate, rateBtn, rateMenu);
    vbar.append(playBtn, vTime, scrub, volWrap, rateWrap);

    const footer = element('footer');
    const nav = element('nav');
    nav.className = 'ag-lb-group';
    const zoomSlider = element('input');
    zoomSlider.type = 'range';
    zoomSlider.className = 'ag-lb-zoom-slider';
    zoomSlider.dataset.testid = 'ag-lb-zoom-slider';
    zoomSlider.min = '0';
    zoomSlider.max = '1000';
    zoomSlider.step = '1';
    zoomSlider.value = '400';
    zoomSlider.style.setProperty('--ag-lb-zoom-pct', '40%');
    zoomSlider.setAttribute('aria-label', t('media.zoomIn') || 'Zoom');
    const zoom = element('output');
    nav.append(
      button('zoomOut', t('media.zoomOut'), '', LB_ICONS.zoomOut),
      zoomSlider,
      zoom,
      button('zoomIn', t('media.zoomIn'), '', LB_ICONS.zoomIn),
      button('reset', t('media.reset'), '', LB_ICONS.reset),
      button('rotate', t('media.rotate'), '', LB_ICONS.rotate)
    );
    const videoTools = element('div');
    videoTools.className = 'video ag-lb-group';
    const previousFrame = button('previousFrame', t('media.previousFrame'), '', LB_ICONS.prevFrame);
    const nextFrame = button('nextFrame', t('media.nextFrame'), '', LB_ICONS.nextFrame);
    const pip = button('pip', t('media.pip'), '', LB_ICONS.pip);
    videoTools.append(
      button('back', t('media.back'), '−5s', LB_ICONS.back),
      previousFrame,
      nextFrame,
      button('forward', t('media.forward'), '+5s', LB_ICONS.forward),
      pip,
      button('snapshot', t('media.snapshot'), '', LB_ICONS.snapshot)
    );
    const external = element('div');
    external.className = 'external ag-lb-group';
    if (openFile) {
      external.append(
        button('open', t('media.open'), t('media.open'), LB_ICONS.open),
        button('open_with', t('media.openWith'), t('media.openWith'))
      );
    }
    external.append(button('reveal', t('media.reveal'), t('media.reveal'), LB_ICONS.folder));
    const status = element('span');
    status.setAttribute('role', 'status');
    footer.append(nav, videoTools, external, status);
    dock.append(vbar, footer, fullscreenBtn);
    dialog.append(header, stage, edgePrev, edgeNext, filmstrip, dock);
    root.append(dialog);
    document.body.append(host);

    const ZOOM_GLIDE_MS = 165;
    const ZOOM_SLIDER_GLIDE_MS = 95;
    const SLIDE_TRANSITION_MS = 180;
    const MAX_SLIDE_MEDIA_CACHE = 10;
    let index = first;
    let revision = 0;
    let activeReads = 0;
    let queued = null;
    let media = null;
    let actionPath;
    let ticket = null;
    let disposed = false;
    let targetScale = 1;
    let targetOffsetX = 0;
    let targetOffsetY = 0;
    let renderScale = 1;
    let renderOffsetX = 0;
    let renderOffsetY = 0;
    let zoomRafId = null;
    let zoomStartScale = 1;
    let zoomStartX = 0;
    let zoomStartY = 0;
    let zoomStartMs = 0;
    let activeZoomGlideMs = ZOOM_GLIDE_MS;
    let isScrubbingZoomSlider = false;
    let hasShownOnce = false;
    let loadingPillTimer = null;
    let activeSlideAnim = null;
    let activeGhostAnim = null;
    let activeGhostCleanupTimer = null;
    const slideMediaCache = new Map();
    const preloadInFlight = new Set();
    let angle = 0;
    let drag = null;
    let suppressNextVideoClick = false;
    let blankPointerDown = null;
    let suppressNextBlankClick = false;
    let frameDuration = 1 / 30;
    let idleTimer = null;
    let copyResetTimer = null;
    let savedVolume = 1;
    let upgradeTimer = null;
    let upgradePausedState = null;
    let upgradeVisListener = null;
    let activeUpgradeProbe = null;
    let remoteSiblingsAttempted = false;
    let currentData = null;

    function isRemoteEntryOrData(item, data) {
      if (data?.remoteControl === true || item?.remoteControl === true) return true;
      const cid = resolveMediaConversationId(opener, item?.conversationId, helpers?.probeCtx?.getConversationId);
      return isRemoteControlConversationId(cid);
    }

    function maybeLoadRemoteSiblings(item, data) {
      if (!siblings || remoteSiblingsAttempted || disposed || entries.length > 1) return;
      if (!item?.path || data?.remoteControl !== true || typeof helpers?.listRemoteSiblings !== 'function') return;
      const cid = resolveMediaConversationId(opener, item.conversationId, helpers?.probeCtx?.getConversationId);
      if (!isUsableConversationId(cid, false)) return;
      remoteSiblingsAttempted = true;
      const targetPath = item.path;
      void Promise.resolve().then(() => disposed ? null : helpers.listRemoteSiblings(targetPath, cid)).then(result => {
        if (disposed || !result?.ok || !result.items?.[result.index]) return;
        entries = result.items;
        index = result.index;
        if (result.truncated) progress.title = t('media.limit');
        updateProgress();
        preloadAdjacentSlides(index);
      }).catch(() => { });
    }

    function clearUpgradeRetry() {
      if (upgradeTimer != null) {
        clearTimeout(upgradeTimer);
        upgradeTimer = null;
      }
      upgradePausedState = null;
      if (upgradeVisListener && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', upgradeVisListener);
        upgradeVisListener = null;
      }
      if (activeUpgradeProbe) {
        const p = activeUpgradeProbe;
        activeUpgradeProbe = null;
        try { p.cancel(); } catch { }
      }
    }

    async function readMediaWithMigration(rawPath, conversationId, allowMigration) {
      if (!rawPath) return null;
      const cid = resolveMediaConversationId(opener, conversationId, helpers?.probeCtx?.getConversationId);
      const cleanName = getDecodedBasename(rawPath);
      const isImg = IMAGE.test(cleanName);
      const canRemote = isImg && typeof helpers?.readRemoteImage === 'function' && isUsableConversationId(cid, false);
      if (canRemote && isRemoteControlConversationId(cid)) {
        const remoteData = await helpers.readRemoteImage(rawPath, cid).catch(() => null);
        if (remoteData?.ok || remoteData?.reason === 'unsupported_type' || remoteData?.reason === 'too_large') {
          return remoteData;
        }
        if (typeof readMedia === 'function') {
          try {
            const localFallback = await readMedia({ path: rawPath });
            if (localFallback?.ok) return localFallback;
          } catch { }
        }
        return remoteData;
      }
      let data = null;
      if (typeof readMedia === 'function') {
        try {
          data = await readMedia({ path: rawPath });
        } catch {
          data = null;
        }

        if (allowMigration && shouldTryMigratedDiskPath(data)) {
          const migratedPaths = deriveMigratedUploadPaths(rawPath, cid);
          for (let i = 0; i < migratedPaths.length; i++) {
            const migratedPath = migratedPaths[i];
            if (!migratedPath || migratedPath === rawPath) continue;
            try {
              const retryData = await readMedia({ path: migratedPath });
              if (retryData?.ok) {
                data = retryData;
                break;
              }
            } catch {  }
          }
        }
      }
      if (!data?.ok && !isPermanentDiskError(data) && canRemote) {
        const remoteData = await helpers.readRemoteImage(rawPath, cid).catch(() => null);
        if (remoteData?.ok || remoteData?.reason === 'unsupported_type' || remoteData?.reason === 'too_large') {
          return remoteData;
        }
      }
      return data;
    }

    function preloadUpgradeImage(url, expectedRev, targetNode) {
      return new Promise(resolve => {
        if (disposed || revision !== expectedRev || media !== targetNode || !url || typeof Image !== 'function') {
          resolve(null);
          return;
        }
        const probe = new Image();
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          probe.onload = probe.onerror = null;
          if (activeUpgradeProbe && activeUpgradeProbe.probe === probe) activeUpgradeProbe = null;
          if (!ok) {
            try { probe.src = ''; } catch { }
            resolve(null);
            return;
          }
          resolve({ url, width: probe.naturalWidth || 0, height: probe.naturalHeight || 0 });
        };
        activeUpgradeProbe = { probe, cancel: () => finish(false) };
        probe.onload = () => finish(probe.naturalWidth > 0);
        probe.onerror = () => finish(false);
        probe.src = url;
      });
    }

    function focusRateOption(targetIdx) {
      if (!speedOpts.length) return;
      const idx = ((targetIdx % speedOpts.length) + speedOpts.length) % speedOpts.length;
      for (let i = 0; i < speedOpts.length; i++) {
        speedOpts[i].tabIndex = i === idx ? 0 : -1;
      }
      speedOpts[idx].focus({ preventScroll: true });
    }

    function getCheckedRateIndex() {
      const idx = speedOpts.findIndex(optBtn => optBtn.getAttribute('aria-checked') === 'true');
      return idx >= 0 ? idx : 0;
    }

    function closeRateMenu() {
      rateMenu.hidden = true;
      rateBtn.setAttribute('aria-expanded', 'false');
    }

    function applyPlaybackRate(val) {
      const num = Number(val);
      if (!Number.isFinite(num) || num <= 0) return;
      rate.value = String(num);
      rateBtn.textContent = num + '×';
      for (const optBtn of speedOpts) {
        const isChecked = optBtn.dataset.speedVal === String(num);
        optBtn.setAttribute('aria-checked', isChecked ? 'true' : 'false');
        optBtn.tabIndex = isChecked ? 0 : -1;
      }
      if (media?.tagName === 'VIDEO') media.playbackRate = num;
    }

    function syncVideoBar(video) {
      if (!video || video !== media) return;
      const paused = Boolean(video.paused);
      playBtn.innerHTML = paused ? LB_ICONS.play : LB_ICONS.pause;
      const playLbl = paused ? (t('media.play') || 'Play') : (t('media.pause') || 'Pause');
      playBtn.setAttribute('aria-label', playLbl);
      playBtn.title = playLbl;
      const muted = Boolean(video.muted || video.volume === 0);
      muteBtn.innerHTML = muted ? LB_ICONS.mute : LB_ICONS.volume;
      const muteLbl = muted ? (t('media.unmute') || 'Unmute') : (t('media.mute') || 'Mute');
      muteBtn.setAttribute('aria-label', muteLbl);
      muteBtn.title = muteLbl;
      muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
      volSlider.value = muted ? '0' : String(Number.isFinite(video.volume) ? video.volume : 1);
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      vTime.textContent = formatDuration(cur) + ' / ' + formatDuration(dur);
      if (dur > 0) scrub.value = String(Math.round((cur / dur) * 1000));
      else scrub.value = '0';
      previousFrame.disabled = nextFrame.disabled = !paused;
    }

    function wakeChrome(allowAutoHide = true) {
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      delete dialog.dataset.chromeIdle;
      if (!allowAutoHide || disposed || !media) return;
      idleTimer = setTimeout(() => {
        if (disposed || !media || !dialog.open) return;
        if (!rateMenu.hidden) return;
        const activeEl = root.activeElement;
        if (activeEl && (header.contains(activeEl) || dock.contains(activeEl) || filmstrip.contains(activeEl) || activeEl === edgePrev || activeEl === edgeNext)) return;
        if (media.tagName === 'VIDEO' && media.paused) return;
        dialog.dataset.chromeIdle = 'true';
      }, CHROME_IDLE_MS);
    }

    function renderFilmstrip() {
      if (entries.length < 2) {
        filmstrip.hidden = true;
        filmstrip.replaceChildren();
        return;
      }
      filmstrip.hidden = false;
      const maxShown = 25;
      let start = Math.max(0, index - Math.floor(maxShown / 2));
      let end = Math.min(entries.length, start + maxShown);
      if (end - start < maxShown) start = Math.max(0, end - maxShown);
      const frag = document.createDocumentFragment();
      for (let i = start; i < end; i++) {
        const entry = entries[i];
        const btn = element('button');
        btn.type = 'button';
        btn.className = 'ag-fs-item';
        btn.dataset.filmIndex = String(i);
        btn.setAttribute('role', 'listitem');
        btn.title = entry.name || String(i + 1);
        if (i === index) btn.setAttribute('aria-current', 'true');
        const entryThumbKey = entry.path ? getThumbCacheKey(entry.path, entry.conversationId) : '';
        const cachedSrc = entry.mediaKind === 'video'
          ? (entry.posterSrc || (entryThumbKey ? readThumbCache(thumbCache, entryThumbKey) : ''))
          : (entry.src || (entryThumbKey ? readThumbCache(thumbCache, entryThumbKey) : ''));
        if (cachedSrc && /^(?:data:image\/|blob:)/i.test(cachedSrc) && !/["'\\\r\n]/.test(cachedSrc)) {
          const thumb = element('span');
          thumb.className = 'ag-fs-thumb';
          thumb.setAttribute('aria-hidden', 'true');
          thumb.style.backgroundImage = 'url("' + cachedSrc + '")';
          btn.append(thumb);
        }
        const lbl = element('span', (i + 1) + '. ' + (entry.name || ''));
        btn.append(lbl);
        frag.append(btn);
      }
      filmstrip.replaceChildren(frag);
      const currentBtn = filmstrip.querySelector('[aria-current="true"]');
      try { currentBtn?.scrollIntoView?.({ inline: 'center', block: 'nearest' }); } catch { }
    }

    function release(id) {
      if (id) void readMedia({ release: id }).catch(() => {});
    }

    function isPictureInPicture(video) {
      return root.pictureInPictureElement === video || document.pictureInPictureElement === video;
    }

    function setNavLoadingState(loading) {
      if (loading) nav.dataset.loading = 'true';
      else delete nav.dataset.loading;
      for (const ctrl of nav.querySelectorAll('button, input')) {
        ctrl.disabled = Boolean(loading);
      }
    }

    function clearLoadingPill() {
      if (loadingPillTimer != null) {
        clearTimeout(loadingPillTimer);
        loadingPillTimer = null;
      }
      const existingPill = stage.querySelector?.('.ag-lb-loading-pill');
      if (existingPill) existingPill.remove();
    }

    function scheduleDelayedLoadingPill(expectedRev, delayMs = 165) {
      clearLoadingPill();
      loadingPillTimer = setTimeout(() => {
        loadingPillTimer = null;
        if (disposed || revision !== expectedRev || !dialog.open) return;
        if (!stage.querySelector?.('.ag-lb-loading-pill')) {
          const pill = element('span', t('common.loading'));
          pill.className = 'ag-lb-loading-pill';
          stage.append(pill);
        }
      }, delayMs);
    }

    function cancelSlideTransition() {
      clearLoadingPill();
      if (activeSlideAnim) {
        try { activeSlideAnim.cancel(); } catch { }
        activeSlideAnim = null;
      }
      if (activeGhostAnim) {
        try { activeGhostAnim.cancel(); } catch { }
        activeGhostAnim = null;
      }
      if (activeGhostCleanupTimer != null) {
        clearTimeout(activeGhostCleanupTimer);
        activeGhostCleanupTimer = null;
      }
      const ghosts = stage.querySelectorAll?.('.ag-lb-stage-ghost');
      if (ghosts && ghosts.length) {
        for (const g of ghosts) g.remove();
      }
      if (media && media.style && media.style.opacity === '0') {
        media.style.opacity = '';
      }
    }

    function getSlideMediaCacheKey(item) {
      if (!item || !item.path) return '';
      const cid = resolveMediaConversationId(opener, item.conversationId, helpers?.probeCtx?.getConversationId);
      return getThumbCacheKey(item.path, cid);
    }

    function rememberSlideMediaData(item, data) {
      if (!item || !item.path || !data || data.ok === false || data.kind !== 'image') return;
      const src = imageSource(data);
      if (!src) return;
      const key = getSlideMediaCacheKey(item);
      if (!key) return;
      if (slideMediaCache.has(key)) slideMediaCache.delete(key);
      while (slideMediaCache.size >= MAX_SLIDE_MEDIA_CACHE) {
        const oldestKey = slideMediaCache.keys().next().value;
        if (oldestKey === undefined) break;
        slideMediaCache.delete(oldestKey);
      }
      slideMediaCache.set(key, data);
    }

    function resolveImmediateSlideData(item) {
      if (!item) return null;
      if (item.src && !item.path) return { ok: true };
      if (item.mediaKind === 'video' || PLAYABLE_VIDEO.test(item.name || item.path || '')) return null;
      const key = getSlideMediaCacheKey(item);
      return (key && slideMediaCache.get(key)) || null;
    }

    function preloadAdjacentSlides(centerIdx) {
      if (disposed || entries.length < 2 || typeof readMedia !== 'function' || !canReadFiles()) return;
      const neighborIndices = [];
      if (centerIdx + 1 < entries.length) neighborIndices.push(centerIdx + 1);
      if (centerIdx - 1 >= 0) neighborIndices.push(centerIdx - 1);
      for (let i = 0; i < neighborIndices.length; i++) {
        const nIdx = neighborIndices[i];
        const neighbor = entries[nIdx];
        if (!neighbor || neighbor.src || !neighbor.path || neighbor.mediaKind !== 'image' || PLAYABLE_VIDEO.test(neighbor.name || neighbor.path || '')) continue;
        if (isRemoteEntryOrData(neighbor, null)) continue;
        const key = getSlideMediaCacheKey(neighbor);
        if (!key || slideMediaCache.has(key) || preloadInFlight.has(key)) continue;
        preloadInFlight.add(key);
        void (async () => {
          let data = null;
          try {
            if (disposed) return;
            data = await readMediaWithMigration(neighbor.path, neighbor.conversationId, Boolean(neighbor.isUpload && neighbor.path));
            if (data?.ticket) {
              release(data.ticket);
              return;
            }
            if (disposed || !data?.ok || data.kind !== 'image') return;
            const src = imageSource(data);
            if (!src) return;
            rememberSlideMediaData(neighbor, data);
            writeThumbCache(thumbCache, key, src);
            if (typeof Image === 'function') {
              const preImg = new Image();
              preImg.src = src;
              if (typeof preImg.decode === 'function') {
                preImg.decode().catch(() => {});
              }
            }
          } catch { } finally {
            preloadInFlight.delete(key);
          }
        })();
      }
    }

    function detachActiveMediaNode() {
      if (media) {
        const node = media;
        media = null;
        if (node._agVideoFrameCb != null && typeof node.cancelVideoFrameCallback === 'function') {
          try { node.cancelVideoFrameCallback(node._agVideoFrameCb); } catch { }
          node._agVideoFrameCb = null;
        }
        node.onload = node.onerror = node.onloadedmetadata = node.onplay = node.onpause = node.onseeking
          = node.ontimeupdate = node.onvolumechange = node.onended = null;
        if (node.tagName === 'VIDEO') {
          if (isPictureInPicture(node)) void document.exitPictureInPicture().catch(() => {});
          node.pause();
          node.removeAttribute('src');
          node.load();
        } else node.removeAttribute('src');
      }
      release(ticket);
      ticket = null;
    }

    function unload(keepChromeStable = false) {
      cancelZoomRaf(false);
      cancelSlideTransition();
      clearUpgradeRetry();
      closeRateMenu();
      const focused = root.activeElement;
      if (!disposed && dialog.open && (!focused || dock.contains(focused) || filmstrip.contains(focused) || media === focused)) {
        stage.focus({ preventScroll: true });
      }
      detachActiveMediaNode();
      stage.replaceChildren();
      if (keepChromeStable) {
        nav.hidden = false;
        setNavLoadingState(true);
      } else {
        nav.hidden = true;
        setNavLoadingState(false);
      }
      videoTools.hidden = vbar.hidden = true;
    }

    let onWindowBlur = null;
    let backdropMode = readStoredBackdropMode();
    let isFullscreen = false;
    let sawNativeFullscreen = false;
    let suppressNextEscapeAfterNativeFs = false;

    function syncBackdropUi() {
      const isTransparent = backdropMode === 'transparent';
      host.dataset.backdropMode = backdropMode;
      dialog.dataset.backdropMode = backdropMode;
      const shortLbl = isTransparent
        ? resolveLbText(t('media.backdropTransparent'), 'media.backdropTransparent', 'Clear')
        : resolveLbText(t('media.backdropBlur'), 'media.backdropBlur', 'Blur');
      const tipLbl = isTransparent
        ? resolveLbText(t('media.backdropTransparentTip'), 'media.backdropTransparentTip', 'Backdrop: Transparent (B for blur)')
        : resolveLbText(t('media.backdropBlurTip'), 'media.backdropBlurTip', 'Backdrop: Frosted blur (B for transparent)');
      backdropBtn.setAttribute('aria-label', tipLbl);
      backdropBtn.title = tipLbl;
      backdropBtn.setAttribute('aria-pressed', isTransparent ? 'true' : 'false');
      backdropBtn.innerHTML = isTransparent ? LB_ICONS.backdropTransparent : LB_ICONS.backdropBlur;
      const lblSpan = element('span', shortLbl);
      lblSpan.className = 'ag-lb-btn-lbl';
      backdropBtn.append(lblSpan);
    }

    function setBackdropMode(nextMode) {
      backdropMode = writeStoredBackdropMode(nextMode);
      syncBackdropUi();
    }

    function syncFullscreenUi() {
      if (isFullscreen) {
        host.dataset.fullscreen = 'true';
        dialog.dataset.fullscreen = 'true';
      } else {
        delete host.dataset.fullscreen;
        delete dialog.dataset.fullscreen;
      }
      const fsLbl = isFullscreen
        ? resolveLbText(t('media.fullscreenExit'), 'media.fullscreenExit', 'Exit fullscreen (F)')
        : resolveLbText(t('media.fullscreenEnter'), 'media.fullscreenEnter', 'Fullscreen (F)');
      fullscreenBtn.setAttribute('aria-label', fsLbl);
      fullscreenBtn.title = fsLbl;
      fullscreenBtn.setAttribute('aria-pressed', isFullscreen ? 'true' : 'false');
      fullscreenBtn.innerHTML = isFullscreen ? LB_ICONS.fullscreenExit : LB_ICONS.fullscreenEnter;
    }

    function setFullscreen(nextBool, fromNativeEvent = false) {
      const wantFs = Boolean(nextBool);
      const changed = isFullscreen !== wantFs;
      isFullscreen = wantFs;
      syncFullscreenUi();
      if (!fromNativeEvent && !disposed) {
        if (wantFs) {
          try { dialog.requestFullscreen?.()?.catch?.(() => {}); } catch { }
        } else {
          const docFsEl = typeof document !== 'undefined' ? document.fullscreenElement : null;
          const rootFsEl = root.fullscreenElement || null;
          if (docFsEl === dialog || rootFsEl === dialog) {
            try { document.exitFullscreen?.()?.catch?.(() => {}); } catch { }
          }
        }
      }
      if (changed) {
        commitZoomTarget(targetScale, targetOffsetX, targetOffsetY, true);
      }
    }

    const onFullscreenChange = () => {
      if (disposed) return;
      const docFsEl = typeof document !== 'undefined' ? document.fullscreenElement : null;
      const rootFsEl = root.fullscreenElement || null;
      const activeNative = docFsEl === dialog || rootFsEl === dialog;
      if (activeNative) {
        sawNativeFullscreen = true;
        if (!isFullscreen) setFullscreen(true, true);
      } else if (sawNativeFullscreen) {
        sawNativeFullscreen = false;
        if (isFullscreen) {
          suppressNextEscapeAfterNativeFs = true;
          setTimeout(() => { suppressNextEscapeAfterNativeFs = false; }, 0);
          setFullscreen(false, true);
        }
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('fullscreenchange', onFullscreenChange);
    }
    syncBackdropUi();
    syncFullscreenUi();

    function nowZoomMs() {
      return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
    }

    function cancelZoomRaf(snapToTarget = false) {
      if (zoomRafId != null) {
        if (typeof cancelAnimationFrame === 'function') {
          try { cancelAnimationFrame(zoomRafId); } catch { }
        }
        zoomRafId = null;
      }
      if (snapToTarget) {
        renderScale = targetScale;
        renderOffsetX = targetOffsetX;
        renderOffsetY = targetOffsetY;
      }
    }

    function shouldSnapZoomImmediately(forceSnap = false) {
      if (forceSnap || disposed || drag !== null || !media) return true;
      if (typeof requestAnimationFrame !== 'function') return true;
      if (host.getAttribute(LITE_MODE_ATTR) === 'true') return true;
      if (readDomLiteModeFlag(typeof document !== 'undefined' ? document : null) === true) return true;
      try {
        if (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          return true;
        }
      } catch { }
      return false;
    }

    function resetCopyBtnState(clearStatus = false) {
      if (copyResetTimer != null) {
        clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      delete copyNameBtn.dataset.copied;
      const lbl = resolveCopyLabel(false);
      copyNameBtn.setAttribute('aria-label', lbl);
      copyNameBtn.title = lbl;
      copyNameBtn.innerHTML = LB_ICONS.copy;
      if (clearStatus && status.dataset.copyFeedback === 'true') {
        delete status.dataset.copyFeedback;
        status.textContent = '';
      }
    }

    async function writeClipboardFilename(rawText) {
      const str = String(rawText || '');
      if (!str) return false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(str);
          return true;
        }
      } catch { }
      try {
        if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
          const container = (dialog && dialog.open) ? dialog : document.body;
          if (!container) return false;
          const prevFocus = root.activeElement || document.activeElement || null;
          const ta = document.createElement('textarea');
          ta.value = str;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none';
          container.appendChild(ta);
          ta.focus({ preventScroll: true });
          if (typeof ta.select === 'function') ta.select();
          if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(0, str.length);
          const ok = typeof document.execCommand === 'function' ? Boolean(document.execCommand('copy')) : false;
          ta.remove();
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus({ preventScroll: true }); } catch { }
          }
          return ok;
        }
      } catch { }
      return false;
    }

    function setEdgeHoverZone(zone) {
      if (zone === 'prev' || zone === 'next') {
        if (dialog.dataset.edgeHover !== zone) dialog.dataset.edgeHover = zone;
        if (stage.dataset.edgeHover !== zone) stage.dataset.edgeHover = zone;
      } else {
        if (dialog.dataset.edgeHover !== undefined) delete dialog.dataset.edgeHover;
        if (stage.dataset.edgeHover !== undefined) delete stage.dataset.edgeHover;
      }
    }

    function updateEdgeHoverFromPointer(event) {
      if (disposed || entries.length <= 1 || !event) {
        setEdgeHoverZone('');
        return;
      }
      const tgt = event.target;
      if (tgt && typeof tgt.closest === 'function') {
        const navBtn = tgt.closest('.ag-lb-edge-nav');
        if (navBtn === edgePrev && !edgePrev.disabled) {
          setEdgeHoverZone('prev');
          return;
        }
        if (navBtn === edgeNext && !edgeNext.disabled) {
          setEdgeHoverZone('next');
          return;
        }
        if (tgt.closest('header, .ag-lb-dock, [data-filmstrip]')) {
          setEdgeHoverZone('');
          return;
        }
      }
      const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
      if (!stageRect || !(stageRect.width > 0) || !(stageRect.height > 0)) {
        setEdgeHoverZone('');
        return;
      }
      const cx = event.clientX;
      const cy = event.clientY;
      if (!Number.isFinite(cx) || !Number.isFinite(cy) || cy < stageRect.top || cy > stageRect.bottom || cx < stageRect.left || cx > stageRect.right) {
        setEdgeHoverZone('');
        return;
      }
      const zoneW = Math.min(130, stageRect.width * 0.20);
      if (cx - stageRect.left <= zoneW && !edgePrev.disabled) {
        setEdgeHoverZone('prev');
      } else if (stageRect.right - cx <= zoneW && !edgeNext.disabled) {
        setEdgeHoverZone('next');
      } else {
        setEdgeHoverZone('');
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      isScrubbingZoomSlider = false;
      cancelZoomRaf(false);
      cancelSlideTransition();
      slideMediaCache.clear();
      preloadInFlight.clear();
      resetCopyBtnState(false);
      setEdgeHoverZone('');
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('fullscreenchange', onFullscreenChange);
      }
      const docFsEl = typeof document !== 'undefined' ? document.fullscreenElement : null;
      const rootFsEl = root.fullscreenElement || null;
      if (docFsEl === dialog || rootFsEl === dialog) {
        try { document.exitFullscreen?.()?.catch?.(() => {}); } catch { }
      }
      for (let tIdx = 0; tIdx < dialogLiteTargets.length; tIdx += 1) {
        const tgt = dialogLiteTargets[tIdx];
        if (!tgt || typeof tgt.removeEventListener !== 'function') continue;
        for (let eIdx = 0; eIdx < LITE_MODE_EVENT_NAMES.length; eIdx += 1) {
          try { tgt.removeEventListener(LITE_MODE_EVENT_NAMES[eIdx], onDialogLiteModeEvent); } catch { }
        }
      }
      dialogLiteTargets.length = 0;
      if (onWindowBlur && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('blur', onWindowBlur);
        onWindowBlur = null;
      }
      stage.onpointerdown = stage.onpointermove = stage.onpointerup = stage.onpointercancel = stage.onlostpointercapture = null;
      drag = null;
      blankPointerDown = null;
      suppressNextBlankClick = false;
      stage.style.cursor = '';
      clearUpgradeRetry();
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      revision++;
      unload();
      if (dialog.open) dialog.close();
      host.remove();
      queued = null;
      entries = [];
      onClose();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      opener = null;
    }

    function clampPanFor(curScale, panX, panY) {
      if (!media || curScale <= 1) return { x: 0, y: 0 };
      const mediaRect = typeof media.getBoundingClientRect === 'function' ? media.getBoundingClientRect() : null;
      const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
      const mediaW = media.clientWidth || media.offsetWidth || (mediaRect && renderScale > 0 ? mediaRect.width / renderScale : 0);
      const mediaH = media.clientHeight || media.offsetHeight || (mediaRect && renderScale > 0 ? mediaRect.height / renderScale : 0);
      const stageW = stage.clientWidth || stageRect?.width || 0;
      const stageH = stage.clientHeight || stageRect?.height || 0;
      return computeClampedPan(panX, panY, mediaW, mediaH, stageW, stageH, curScale, angle);
    }

    function applyMediaTransform() {
      zoom.textContent = Math.round(targetScale * 100) + '%';
      const sliderVal = zoomScaleToSliderValue(renderScale);
      if (!isScrubbingZoomSlider) {
        zoomSlider.value = String(sliderVal);
      }
      const pctVal = Number(isScrubbingZoomSlider ? zoomSlider.value : sliderVal) / 10;
      zoomSlider.style.setProperty('--ag-lb-zoom-pct', pctVal.toFixed(2) + '%');
      if (!media) return;
      media.style.transform = 'translate(' + renderOffsetX + 'px,' + renderOffsetY + 'px) rotate(' + angle + 'deg) scale(' + renderScale + ')';
      media.style.cursor = drag ? 'grabbing' : (Math.max(targetScale, renderScale) > 1 ? 'grab' : '');
    }

    function commitZoomTarget(nextScale, nextX, nextY, immediate = false, customGlideMs = ZOOM_GLIDE_MS) {
      if (activeSlideAnim && (Math.abs((Number(nextScale) || 1) - 1) > 0.001 || Math.abs(Number(nextX) || 0) > 0.5 || Math.abs(Number(nextY) || 0) > 0.5 || angle !== 0)) {
        cancelSlideTransition();
      }
      targetScale = Math.max(0.25, Math.min(8, Number(nextScale) || 1));
      const clamped = clampPanFor(targetScale, nextX, nextY);
      targetOffsetX = clamped.x;
      targetOffsetY = clamped.y;
      if (shouldSnapZoomImmediately(immediate)) {
        cancelZoomRaf(true);
        applyMediaTransform();
        return;
      }
      const scaleDiff = Math.abs(targetScale - renderScale);
      const xDiff = Math.abs(targetOffsetX - renderOffsetX);
      const yDiff = Math.abs(targetOffsetY - renderOffsetY);
      if (scaleDiff <= 0.001 && xDiff <= 0.25 && yDiff <= 0.25) {
        cancelZoomRaf(true);
        applyMediaTransform();
        return;
      }
      activeZoomGlideMs = Math.max(40, Number(customGlideMs) || ZOOM_GLIDE_MS);
      zoomStartScale = renderScale;
      zoomStartX = renderOffsetX;
      zoomStartY = renderOffsetY;
      const kickMs = 16;
      zoomStartMs = nowZoomMs() - kickMs;
      const u0 = Math.min(1, kickMs / activeZoomGlideMs);
      const eased0 = 1 - Math.pow(1 - u0, 3);
      renderScale = zoomStartScale + (targetScale - zoomStartScale) * eased0;
      renderOffsetX = zoomStartX + (targetOffsetX - zoomStartX) * eased0;
      renderOffsetY = zoomStartY + (targetOffsetY - zoomStartY) * eased0;
      applyMediaTransform();
      if (zoomRafId == null) {
        const stepZoom = () => {
          zoomRafId = null;
          if (disposed || !media || drag !== null || shouldSnapZoomImmediately(false)) {
            renderScale = targetScale;
            renderOffsetX = targetOffsetX;
            renderOffsetY = targetOffsetY;
            applyMediaTransform();
            return;
          }
          const elapsed = Math.max(kickMs, nowZoomMs() - zoomStartMs);
          const u = Math.min(1, elapsed / activeZoomGlideMs);
          const eased = 1 - Math.pow(1 - u, 3);
          const nextRScale = zoomStartScale + (targetScale - zoomStartScale) * eased;
          const nextRX = zoomStartX + (targetOffsetX - zoomStartX) * eased;
          const nextRY = zoomStartY + (targetOffsetY - zoomStartY) * eased;
          if (
            u >= 1
            || (Math.abs(targetScale - nextRScale) <= 0.001
              && Math.abs(targetOffsetX - nextRX) <= 0.25
              && Math.abs(targetOffsetY - nextRY) <= 0.25)
          ) {
            renderScale = targetScale;
            renderOffsetX = targetOffsetX;
            renderOffsetY = targetOffsetY;
            applyMediaTransform();
            return;
          }
          renderScale = nextRScale;
          renderOffsetX = nextRX;
          renderOffsetY = nextRY;
          applyMediaTransform();
          zoomRafId = requestAnimationFrame(stepZoom);
        };
        zoomRafId = requestAnimationFrame(stepZoom);
      }
    }

    function transform(factor = 1, anchor = null, immediate = false) {
      const prevScale = targetScale;
      const nextScale = Math.max(0.25, Math.min(8, prevScale * factor));
      if (anchor && Number.isFinite(anchor.clientX) && Number.isFinite(anchor.clientY) && media) {
        const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
        const anchored = computeCursorAnchoredZoom({
          scale: prevScale,
          nextScale,
          x: targetOffsetX,
          y: targetOffsetY,
          clientX: anchor.clientX,
          clientY: anchor.clientY,
          stageRect
        });
        commitZoomTarget(anchored.scale, anchored.x, anchored.y, immediate);
      } else {
        commitZoomTarget(nextScale, targetOffsetX, targetOffsetY, immediate);
      }
    }

    function reset(immediate = false) {
      const hadAngle = angle !== 0;
      angle = 0;
      drag = null;
      blankPointerDown = null;
      suppressNextBlankClick = false;
      stage.style.cursor = '';
      commitZoomTarget(1, 0, 0, immediate || hadAngle);
    }

    function updateProgress() {
      const hasMulti = entries.length > 1;
      progress.textContent = (index + 1) + ' / ' + entries.length;
      const prevDisabled = !hasMulti || index <= 0;
      const nextDisabled = !hasMulti || index >= entries.length - 1;
      edgePrev.hidden = !hasMulti;
      edgeNext.hidden = !hasMulti;
      edgePrev.disabled = prevDisabled;
      edgeNext.disabled = nextDisabled;
      if ((dialog.dataset.edgeHover === 'prev' && (!hasMulti || prevDisabled))
        || (dialog.dataset.edgeHover === 'next' && (!hasMulti || nextDisabled))) {
        setEdgeHoverZone('');
      }
      renderFilmstrip();
    }

    function updateHdBadge(item, usedFallback) {
      if (!item?.isUpload) {
        hdBadge.hidden = true;
        hdBadge.textContent = '';
        return;
      }
      if (!usedFallback && (item.hdSource === 'disk' || item.hdSource === 'inline-data' || item.hdSource === 'file-capture' || item.hdSource === 'fiber-url')) {
        hdBadge.hidden = false;
        hdBadge.dataset.hdBadge = 'hd';
        hdBadge.textContent = t('media.hdOriginal') || 'Original';
      } else if (usedFallback || item.hdSource === 'thumbnail') {
        hdBadge.hidden = false;
        hdBadge.dataset.hdBadge = 'thumb';
        hdBadge.textContent = t('media.thumbnailOnly') || 'Thumbnail';
      } else {
        hdBadge.hidden = true;
        hdBadge.textContent = '';
      }
    }

    function showFallback(item, data) {
      unload();
      wakeChrome(false);
      updateHdBadge(item, true);
      const panel = element('div');
      panel.dataset.fallback = '';
      const ext = item.name.includes('.') ? item.name.split('.').pop().toUpperCase() : '';
      const why = reasonMessage(t, data);
      panel.append(element('strong', [ext, sizeText(data?.bytes ?? item.bytes)].filter(Boolean).join(' · ')), element('span', why));
      stage.append(panel);
      const hasExternalPath = Boolean(item.path || item.revealPath);
      const isRemote = isRemoteEntryOrData(item, data);
      external.hidden = isRemote || !hasExternalPath || (data && !data.ok && data.reason !== 'image_too_large' && data.reason !== 'corrupt_or_mismatch');
    }

    function show(position) {
      const current = ++revision;
      const nextIndex = (position + entries.length) % entries.length;
      const switchDir = !hasShownOnce
        ? 0
        : (position > index ? 1 : (position < index ? -1 : (nextIndex > index ? 1 : (nextIndex < index ? -1 : 0))));
      hasShownOnce = true;
      const prevImgSrc = (!disposed && media && media.tagName === 'IMG')
        ? (media.currentSrc || media.getAttribute('src') || '')
        : '';
      cancelZoomRaf(false);
      cancelSlideTransition();
      clearUpgradeRetry();
      closeRateMenu();
      targetScale = renderScale = 1;
      targetOffsetX = renderOffsetX = 0;
      targetOffsetY = renderOffsetY = 0;
      angle = 0;
      resetCopyBtnState(true);
      wakeChrome(false);
      index = nextIndex;
      const item = entries[index];
      currentData = null;
      updateProgress();
      title.title = title.textContent = item.name || t('media.preview');
      info.textContent = status.textContent = '';
      delete status.dataset.copyFeedback;
      hdBadge.hidden = true;
      external.hidden = isRemoteEntryOrData(item, null) || !(item.path || item.revealPath);

      const immediateData = resolveImmediateSlideData(item);
      if (immediateData) {
        return display(item, immediateData, { prevImgSrc, switchDir });
      }

      if (media && media.tagName === 'IMG') {
        nav.hidden = false;
        setNavLoadingState(true);
        videoTools.hidden = vbar.hidden = true;
      } else {
        unload(true);
      }
      scheduleDelayedLoadingPill(current, prevImgSrc ? 180 : 140);
      queued = { item, current, prevImgSrc, switchDir };
      void loadSelection();
    }

    async function loadSelection() {
      if (!queued || activeReads >= 2) return;
      const { item, current, prevImgSrc, switchDir } = queued;
      queued = null;
      activeReads++;
      let data;
      try {
        data = await readMediaWithMigration(item.path, item.conversationId, Boolean(item.isUpload && item.path));
      } catch {  }
      activeReads--;
      if (revision === current) display(item, data, { prevImgSrc, switchDir });
      else release(data?.ticket);
      if (queued) void loadSelection();
    }

    function display(item, data, transOpts = null) {
      clearLoadingPill();
      cancelSlideTransition();
      clearUpgradeRetry();
      const displayRev = revision;
      let activeData = data;
      currentData = activeData;
      actionPath = activeData?.uri || item.path || item.revealPath;
      info.textContent = sizeText(activeData?.bytes ?? item.bytes);
      if (activeData?.remoteControl === true) maybeLoadRemoteSiblings(item, activeData);
      const isLoopbackVideo = activeData?.kind === 'video' && activeData.ok && /^[a-f0-9]{64}$/.test(activeData.ticket)
        && /^http:\/\/127\.0\.0\.1:\d+\/media\/[0-9a-f]{64}$/.test(data.url || activeData.url) && (activeData.url || '').endsWith('/' + activeData.ticket);
      const memVideoSrc = item.mediaKind === 'video'
        ? (isSafeMemoryVideoUrl(item.src) ? item.src : (isSafeMemoryVideoUrl(item.fallbackSrc) ? item.fallbackSrc : ''))
        : '';
      const isMemoryVideo = !isLoopbackVideo && Boolean(memVideoSrc);
      const isVideo = isLoopbackVideo || isMemoryVideo;
      const diskSrc = imageSource(activeData);
      let usedFallback = false;
      let retriedDiskFallback = Boolean(isVideo || item.path || !item.diskFallbackPath);
      let retriedArtifactFallback = false;
      let retriedArtifactMigration = false;
      let fallbackInFlight = false;
      let upgradeScheduled = false;
      const failedMemoryUrls = new Set();
      const permanentlyRejectedPaths = new Set();
      if (isPermanentDiskError(activeData) && item.path) permanentlyRejectedPaths.add(item.path);
      let src = isLoopbackVideo ? activeData.url : (isMemoryVideo ? memVideoSrc : (diskSrc || item.src || ''));
      if (!src && !isVideo && isSafeSameOriginArtifactUrl(item.artifactFallbackSrc)) {
        src = item.artifactFallbackSrc;
        retriedArtifactFallback = true;
      } else if (!isVideo && src && item.artifactFallbackSrc && src === item.artifactFallbackSrc) {
        retriedArtifactFallback = true;
      }
      if (!src && item.fallbackSrc) {
        src = item.fallbackSrc;
        usedFallback = !(item.hdSource === 'inline-data' || item.hdSource === 'file-capture' || item.hdSource === 'fiber-url');
      }
      if (diskSrc && item.path) {
        rememberSlideMediaData(item, activeData);
        const activeCid = resolveMediaConversationId(opener, item.conversationId, helpers?.probeCtx?.getConversationId);
        writeThumbCache(thumbCache, getThumbCacheKey(item.path, activeCid), diskSrc);
        if (entries.length > 1) renderFilmstrip();
      }
      if (isLoopbackVideo) {
        detachActiveMediaNode();
        ticket = activeData.ticket;
      } else {
        if (activeData?.ticket) release(activeData.ticket);
        detachActiveMediaNode();
        ticket = null;
      }
      if (!src) return showFallback(item, activeData);

      updateHdBadge(item, usedFallback);
      const node = element(isVideo ? 'video' : 'img');
      media = node;
      reset(true);
      external.hidden = isRemoteEntryOrData(item, activeData) || !(item.path || item.revealPath);

      const applyUpgradedImage = (nextSrc, nextHdSource, nextData, nextPath) => {
        if (disposed || revision !== displayRev || media !== node || !nextSrc) return false;
        clearUpgradeRetry();
        const prevDisplayed = node.getAttribute('src') || node.src || '';
        if (!item.fallbackSrc && item.src && item.src !== nextSrc && (usedFallback || item.hdSource === 'thumbnail')) {
          item.fallbackSrc = item.src;
        } else if (!item.fallbackSrc && usedFallback && prevDisplayed && prevDisplayed !== nextSrc) {
          item.fallbackSrc = prevDisplayed;
        }
        usedFallback = false;
        delete item._provisionalThumb;
        if (nextData) activeData = nextData;
        if (nextPath) {
          actionPath = nextPath;
          item.revealPath = nextPath;
          if (nextHdSource === 'disk') item.path = nextPath;
        }
        item.hdSource = nextHdSource;
        if (nextHdSource === 'disk') {
          delete item.src;
          delete item._memoryRawRef;
        } else {
          item.src = nextSrc;
          if (!nextData && nextHdSource === 'fiber-url') delete item.bytes;
        }
        if (Number.isFinite(nextData?.bytes)) item.bytes = nextData.bytes;
        if (nextHdSource === 'disk' && actionPath) {
          const upgCid = resolveMediaConversationId(opener, item.conversationId, helpers?.probeCtx?.getConversationId);
          writeThumbCache(thumbCache, getThumbCacheKey(actionPath, upgCid), nextSrc);
          if (entries.length > 1) renderFilmstrip();
        }
        external.hidden = isRemoteEntryOrData(item, activeData) || !(item.path || item.revealPath || actionPath);
        updateHdBadge(item, false);
        node.src = nextSrc;
        return true;
      };

      const continueImageFallbackAfterDiskFailure = () => {
        if (disposed || revision !== displayRev || media !== node) return;
        const curAttr = node.getAttribute('src') || node.src || '';
        if (!retriedArtifactFallback && isSafeSameOriginArtifactUrl(item.artifactFallbackSrc) && curAttr !== item.artifactFallbackSrc) {
          retriedArtifactFallback = true;
          item.hdSource = 'fiber-url';
          if (!activeData?.ok) delete item.bytes;
          updateHdBadge(item, false);
          node.src = item.artifactFallbackSrc;
          return;
        }
        const canRetryFallback = !usedFallback && item.fallbackSrc && curAttr !== item.fallbackSrc && node.src !== item.fallbackSrc;
        if (canRetryFallback) {
          usedFallback = true;
          if (!item.path && !item.src) {
            if (item.diskFallbackPath && canReadFiles()) {
              item.path = item.diskFallbackPath;
              item.hdSource = 'disk';
            } else {
              item.src = item.fallbackSrc;
              item.hdSource = 'thumbnail';
            }
          }
          updateHdBadge(item, true);
          node.src = item.fallbackSrc;
          return;
        }
        showFallback(item, activeData);
      };

      const findReplacementSourceImg = () => {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return null;
        const thumbKey = item.fallbackSrc || (item.hdSource === 'thumbnail' ? item.src : '') || '';
        if (!isCacheableThumbKey(thumbKey)) return null;
        const candidates = Array.from(document.querySelectorAll(
          '[data-testid="user-message-media-scroll"] img,[data-testid="user-input-step"] img,' + QUEUED_MSG + ' img'
        )).filter(el => {
          if (!el || !el.isConnected || el.closest(IGNORE)) return false;
          if (el.closest('[data-testid*="avatar" i],[class*="avatar" i],[role="presentation"]')) return false;
          const elSrc = el.currentSrc || el.getAttribute('src') || '';
          return elSrc === thumbKey;
        });
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1) {
          const itemNorm = normalizeAttachmentNameForCompare(item.name);
          if (itemNorm) {
            const byName = candidates.filter(el => {
              const lbl = extractChipFilenameHint(el, el.closest(ATTACHMENT_CARD), el.closest('button'));
              const norm = normalizeAttachmentNameForCompare(lbl);
              return Boolean(norm && (norm === itemNorm || norm.includes(itemNorm) || itemNorm.includes(norm)));
            });
            if (byName.length === 1) return byName[0];
          }
        }
        return null;
      };

      const scheduleUpgradeAttempt = (attempt) => {
        if (disposed || revision !== displayRev || media !== node || !dialog.open) return;
        if (attempt >= upgradeDelays.length) return;
        if (typeof document !== 'undefined' && document.hidden) {
          upgradePausedState = { attempt };
          if (!upgradeVisListener) {
            upgradeVisListener = () => {
              if (disposed || revision !== displayRev || media !== node || !dialog.open) {
                clearUpgradeRetry();
                return;
              }
              if (!document.hidden && upgradePausedState) {
                const nextAttempt = upgradePausedState.attempt;
                upgradePausedState = null;
                document.removeEventListener('visibilitychange', upgradeVisListener);
                upgradeVisListener = null;
                scheduleUpgradeAttempt(nextAttempt);
              }
            };
            document.addEventListener('visibilitychange', upgradeVisListener);
          }
          return;
        }
        upgradeTimer = setTimeout(() => {
          upgradeTimer = null;
          void runUpgradeAttempt(attempt);
        }, upgradeDelays[attempt]);
      };

      const runUpgradeAttempt = async (attempt) => {
        if (disposed || revision !== displayRev || media !== node || !dialog.open) return;
        if (typeof document !== 'undefined' && document.hidden) {
          scheduleUpgradeAttempt(attempt);
          return;
        }
        const candidatePaths = [];
        const addPath = p => { if (typeof p === 'string' && p && !candidatePaths.includes(p)) candidatePaths.push(p); };
        const candidateArtifacts = [];
        const addArtifact = u => {
          if (typeof u === 'string' && u && isSafeSameOriginArtifactUrl(u) && !candidateArtifacts.includes(u)) candidateArtifacts.push(u);
        };
        let candidateCid = item.conversationId || '';
        let candidateMem = null;
        const currentDisplayedSrc = node.getAttribute('src') || node.src || '';
        if (item.sourceNode && !item.sourceNode.isConnected) {
          const rebound = findReplacementSourceImg();
          if (rebound) item.sourceNode = rebound;
        }
        const sourceConnected = Boolean(item.sourceNode?.isConnected);
        if (sourceConnected) {
          try {
            const liveDisplaySrc = item.sourceNode.tagName === 'IMG'
              ? (item.sourceNode.currentSrc || item.sourceNode.getAttribute?.('src') || '')
              : '';
            const reprobed = probeRawAttachmentHdFromFiber(
              item.sourceNode,
              liveDisplaySrc,
              Number.isInteger(item.sourceIndex) ? item.sourceIndex : -1,
              'image',
              helpers?.probeCtx || null
            );
            if (reprobed.conversationId) {
              candidateCid = reprobed.conversationId;
              item.conversationId = candidateCid;
            }
            if (reprobed.disk?.path) {
              addPath(reprobed.disk.path);
              if (canReadFiles()) {
                if (!item.revealPath) item.revealPath = reprobed.disk.path;
                if (!item.diskFallbackPath && !item.path) item.diskFallbackPath = reprobed.disk.path;
              }
            }
            if (reprobed.artifactUrl && isSafeSameOriginArtifactUrl(reprobed.artifactUrl)) {
              item.artifactFallbackSrc = reprobed.artifactUrl;
              addArtifact(reprobed.artifactUrl);
            }
            if (reprobed.memoryRaw && reprobed.memoryRaw.mediaKind !== 'video' && helpers?.resolveMemoryCandidate) {
              const resolvedMem = helpers.resolveMemoryCandidate(reprobed.memoryRaw, liveDisplaySrc);
              if (resolvedMem?.src && !failedMemoryUrls.has(resolvedMem.src)
                && resolvedMem.src !== currentDisplayedSrc && resolvedMem.src !== item.fallbackSrc) {
                candidateMem = resolvedMem;
              }
            }
            if (liveDisplaySrc && liveDisplaySrc !== currentDisplayedSrc && isSafeSameOriginArtifactUrl(liveDisplaySrc)) {
              addArtifact(liveDisplaySrc);
            }
          } catch {  }
        }
        if (!candidateCid) {
          const lateCid = extractConversationIdFromDomOrUrl(item.sourceNode, helpers?.probeCtx?.getConversationId);
          if (lateCid) {
            candidateCid = lateCid;
            item.conversationId = lateCid;
          }
        }
        addPath(item.path);
        addPath(item.diskFallbackPath);
        addPath(item.revealPath);
        addArtifact(item.artifactFallbackSrc);
        if (isSafeSameOriginArtifactUrl(item.src)) addArtifact(item.src);

        if (!sourceConnected && !candidatePaths.length && !candidateArtifacts.length && !candidateMem) {
          return;
        }

        if (candidateMem) {
          const loaded = await preloadUpgradeImage(candidateMem.src, displayRev, node);
          if (disposed || revision !== displayRev || media !== node) return;
          if (loaded) {
            applyUpgradedImage(
              loaded.url,
              candidateMem.kind,
              Number.isFinite(candidateMem.bytes) ? { ok: true, bytes: candidateMem.bytes } : null,
              candidatePaths[0] || item.revealPath || ''
            );
            return;
          }
          failedMemoryUrls.add(candidateMem.src);
          helpers?.invalidateFailedMemorySource?.({ ...item, hdSource: candidateMem.kind, _memoryRawRef: candidateMem.rawRef }, candidateMem.src);
        }

        let sawPermanentDiskError = false;
        let sawRetryableDiskError = false;
        if (candidatePaths.length && typeof readMedia === 'function' && canReadFiles()) {
          for (let i = 0; i < candidatePaths.length; i++) {
            const p = candidatePaths[i];
            if (permanentlyRejectedPaths.has(p)) {
              sawPermanentDiskError = true;
              continue;
            }
            const diskRes = await readMediaWithMigration(p, candidateCid, true);
            if (disposed || revision !== displayRev || media !== node) {
              if (diskRes?.ticket) release(diskRes.ticket);
              return;
            }
            if (diskRes?.ticket) release(diskRes.ticket);
            const nextDiskSrc = imageSource(diskRes);
            if (nextDiskSrc) {
              const loaded = await preloadUpgradeImage(nextDiskSrc, displayRev, node);
              if (disposed || revision !== displayRev || media !== node) return;
              if (loaded) {
                applyUpgradedImage(nextDiskSrc, 'disk', diskRes, diskRes.uri || p);
                return;
              }
            }
            if (isPermanentDiskError(diskRes)) {
              permanentlyRejectedPaths.add(p);
              sawPermanentDiskError = true;
            } else {
              sawRetryableDiskError = true;
            }
          }
        }

        const expandedArtifacts = [];
        for (let i = 0; i < candidateArtifacts.length; i++) {
          const baseArt = candidateArtifacts[i];
          if (baseArt !== currentDisplayedSrc && !expandedArtifacts.includes(baseArt)) expandedArtifacts.push(baseArt);
          const migArt = deriveMigratedArtifactUrl(baseArt, candidateCid);
          if (migArt && migArt !== currentDisplayedSrc && !expandedArtifacts.includes(migArt)) expandedArtifacts.push(migArt);
        }
        for (let i = 0; i < expandedArtifacts.length; i++) {
          const loaded = await preloadUpgradeImage(expandedArtifacts[i], displayRev, node);
          if (disposed || revision !== displayRev || media !== node) return;
          if (loaded) {
            applyUpgradedImage(loaded.url, 'fiber-url', null, candidatePaths[0] || item.revealPath || '');
            return;
          }
        }

        if (sawPermanentDiskError && !sawRetryableDiskError && !expandedArtifacts.length && !sourceConnected) {
          return;
        }
        scheduleUpgradeAttempt(attempt + 1);
      };

      node.onerror = () => {
        if (node !== media || disposed || revision !== displayRev || fallbackInFlight) return;
        const currentAttrSrc = node.getAttribute('src') || node.src || '';
        const failedInitialMemoryHd = !isVideo && !usedFallback && !item.path && Boolean(item.src)
          && isSafeMemoryImageUrl(item.src)
          && (currentAttrSrc === item.src || node.src === item.src)
          && (item.hdSource === 'inline-data' || item.hdSource === 'file-capture' || item.hdSource === 'fiber-url');
        if (failedInitialMemoryHd) {
          failedMemoryUrls.add(item.src);
          helpers?.invalidateFailedMemorySource?.(item, item.src);
          delete item.src;
          delete item._memoryRawRef;
          delete item.bytes;
        }
        if (!isVideo && !retriedArtifactMigration) {
          const migratedArtUrl = deriveMigratedArtifactUrl(currentAttrSrc, item.conversationId);
          if (migratedArtUrl && migratedArtUrl !== currentAttrSrc) {
            retriedArtifactMigration = true;
            node.src = migratedArtUrl;
            return;
          }
        }
        if (!isVideo && !retriedDiskFallback && item.diskFallbackPath && typeof readMedia === 'function' && canReadFiles()) {
          retriedDiskFallback = true;
          fallbackInFlight = true;
          void (async () => {
            let diskData = null;
            try {
              diskData = await readMediaWithMigration(item.diskFallbackPath, item.conversationId, Boolean(item.isUpload));
            } catch {
              diskData = null;
            }
            if (disposed || revision !== displayRev || media !== node) {
              if (diskData?.ticket) release(diskData.ticket);
              return;
            }
            fallbackInFlight = false;
            if (diskData?.ticket) release(diskData.ticket);
            const nextDiskSrc = imageSource(diskData);
            if (nextDiskSrc) {
              activeData = diskData;
              const resolvedPath = diskData.uri || item.diskFallbackPath || item.revealPath;
              actionPath = resolvedPath;
              delete item.src;
              delete item._memoryRawRef;
              item.path = resolvedPath;
              item.revealPath = resolvedPath;
              item.hdSource = 'disk';
              if (Number.isFinite(diskData.bytes)) item.bytes = diskData.bytes;
              const fbCid = resolveMediaConversationId(opener, item.conversationId, helpers?.probeCtx?.getConversationId);
              writeThumbCache(thumbCache, getThumbCacheKey(resolvedPath, fbCid), nextDiskSrc);
              if (entries.length > 1) renderFilmstrip();
              external.hidden = isRemoteEntryOrData(item, activeData) || !actionPath;
              updateHdBadge(item, false);
              node.src = nextDiskSrc;
              return;
            }
            if (diskData) {
              activeData = diskData;
              if (isPermanentDiskError(diskData) && item.diskFallbackPath) {
                permanentlyRejectedPaths.add(item.diskFallbackPath);
              }
            }
            continueImageFallbackAfterDiskFailure();
          })();
          return;
        }
        if (!isVideo) {
          continueImageFallbackAfterDiskFailure();
          return;
        }
        const canRetryVideoFallback = !usedFallback && item.fallbackSrc && node.src !== item.fallbackSrc
          && isSafeMemoryVideoUrl(item.fallbackSrc);
        if (canRetryVideoFallback) {
          usedFallback = true;
          updateHdBadge(item, true);
          node.src = item.fallbackSrc;
          return;
        }
        showFallback(item, activeData);
      };
      const ready = () => {
        if (media !== node) return;
        const w = node.naturalWidth || node.videoWidth;
        const h = node.naturalHeight || node.videoHeight;
        if (item._provisionalThumb) {
          delete item._provisionalThumb;
          if (!usedFallback && w > 400 && item.hdSource === 'thumbnail') {
            item.hdSource = 'inline';
            updateHdBadge(item, false);
          }
        }
        if (!isVideo && !usedFallback && !item.path && !item.src) {
          const loadedSrc = node.getAttribute('src') || node.src || '';
          if (loadedSrc) item.src = loadedSrc;
        }
        const shownBytes = usedFallback ? undefined : (activeData?.bytes ?? item.bytes);
        info.textContent = [w && h ? (w + ' × ' + h) : '', sizeText(shownBytes)].filter(Boolean).join(' · ');
        if (targetScale > 1) commitZoomTarget(targetScale, targetOffsetX, targetOffsetY, true);
        nav.hidden = false;
        setNavLoadingState(false);
        videoTools.hidden = !isVideo;
        vbar.hidden = !isVideo;
        if (isVideo) syncVideoBar(node);
        wakeChrome(true);
        const hasAlternativeArtifact = Boolean(
          isSafeSameOriginArtifactUrl(item.artifactFallbackSrc)
          || isSafeSameOriginArtifactUrl(item.src)
        );
        const blockedByPermanentDisk = isPermanentDiskError(activeData) && !hasAlternativeArtifact;
        if (!upgradeScheduled && !isVideo && item.isUpload && (usedFallback || item.hdSource === 'thumbnail') && !blockedByPermanentDisk) {
          upgradeScheduled = true;
          scheduleUpgradeAttempt(0);
        }
        preloadAdjacentSlides(index);
      };
      const switchDir = Number(transOpts?.switchDir) || 0;
      const prevImgSrc = typeof transOpts?.prevImgSrc === 'string' ? transOpts.prevImgSrc : '';
      const canAnimateSwitch = Boolean(
        !isVideo
        && switchDir !== 0
        && prevImgSrc
        && prevImgSrc !== src
        && !/["'\\\r\n]/.test(prevImgSrc)
        && /^(?:data:image\/|blob:|https?:|file:)/i.test(prevImgSrc)
        && !shouldSnapZoomImmediately(false)
      );
      let switchAnimTriggered = false;
      let ghostNode = null;
      const triggerSwitchAnimation = () => {
        if (switchAnimTriggered || !canAnimateSwitch) return;
        switchAnimTriggered = true;
        node.style.opacity = '';
        if (disposed || revision !== displayRev || media !== node) {
          if (ghostNode) ghostNode.remove();
          return;
        }
        const enterDx = switchDir > 0 ? 22 : -22;
        const exitDx = switchDir > 0 ? -18 : 18;
        if (typeof node.animate === 'function') {
          try {
            activeSlideAnim = node.animate([
              { opacity: 0.08, transform: 'translate(' + enterDx + 'px,0px) rotate(0deg) scale(0.988)' },
              { opacity: 1, transform: 'translate(0px,0px) rotate(0deg) scale(1)' }
            ], {
              duration: SLIDE_TRANSITION_MS,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            });
            activeSlideAnim.onfinish = () => {
              if (activeSlideAnim) activeSlideAnim = null;
            };
          } catch {
            activeSlideAnim = null;
          }
        }
        if (ghostNode && ghostNode.isConnected) {
          const gRef = ghostNode;
          if (typeof gRef.animate === 'function') {
            try {
              activeGhostAnim = gRef.animate([
                { opacity: 1, transform: 'translate3d(0,0,0) scale(1)' },
                { opacity: 0, transform: 'translate3d(' + exitDx + 'px,0,0) scale(0.988)' }
              ], {
                duration: SLIDE_TRANSITION_MS - 15,
                easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
                fill: 'forwards'
              });
              activeGhostAnim.onfinish = () => {
                if (activeGhostAnim) activeGhostAnim = null;
                gRef.remove();
              };
            } catch {
              gRef.remove();
            }
          }
          activeGhostCleanupTimer = setTimeout(() => {
            activeGhostCleanupTimer = null;
            gRef.remove();
          }, SLIDE_TRANSITION_MS + 35);
        }
      };

      if (isVideo) {
        if (isLoopbackVideo) node.crossOrigin = 'anonymous';
        if (item.posterSrc && isSafeMemoryImageUrl(item.posterSrc)) node.poster = item.posterSrc;
        node.defaultMuted = true;
        node.muted = true;
        node.controls = false;
        node.playsInline = true;
        node.preload = 'metadata';
        node.onloadedmetadata = ready;
        configurePlayback(node);
        stage.replaceChildren(node);
      } else {
        node.alt = title.textContent;
        node.draggable = false;
        node.onload = () => {
          triggerSwitchAnimation();
          ready();
        };
        if (canAnimateSwitch) {
          ghostNode = element('span');
          ghostNode.className = 'ag-lb-stage-ghost';
          ghostNode.setAttribute('aria-hidden', 'true');
          ghostNode.style.backgroundImage = 'url("' + prevImgSrc + '")';
          node.style.opacity = '0';
          stage.replaceChildren(node, ghostNode);
        } else {
          stage.replaceChildren(node);
        }
      }
      node.src = src;
      if (canAnimateSwitch) {
        if (node.complete && node.naturalWidth > 0) {
          triggerSwitchAnimation();
        } else {
          setTimeout(triggerSwitchAnimation, 90);
        }
      }
    }

    function configurePlayback(video) {
      applyPlaybackRate('1');
      frameDuration = 1 / 30;
      pip.disabled = !document.pictureInPictureEnabled || !video.requestPictureInPicture;
      const sync = () => syncVideoBar(video);
      sync();
      video.onplay = video.onpause = video.ontimeupdate = video.onvolumechange = video.onended = sync;
      let last;
      function sample(_time, frame) {
        if (media !== video) return;
        if (video.paused || video.seeking) {
          last = null;
        } else {
          if (last && frame.presentedFrames === last.presentedFrames + 1) {
            const delta = frame.mediaTime - last.mediaTime;
            if (delta >= 1 / 240 && delta <= 0.2) frameDuration = delta;
          }
          last = frame;
        }
        video._agVideoFrameCb = video.requestVideoFrameCallback(sample);
      }
      video.onseeking = () => { last = null; sync(); };
      video._agVideoFrameCb = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(sample) : null;
    }

    async function snapshot(video) {
      if (!video.videoWidth || video.readyState < 2 || video.videoWidth * video.videoHeight > 33554432) {
        status.textContent = t('media.unavailable');
        return;
      }
      const canvas = element('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (media !== video) return;
      if (!blob) { status.textContent = t('media.unavailable'); return; }
      const link = element('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'frame-' + Math.round(video.currentTime * 1000) + '.png';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    async function perform(action) {
      wakeChrome(true);
      if (action === 'close') {
        if (isFullscreen) setFullscreen(false);
        return dispose();
      }
      if (action === 'copyFilename') {
        const currentName = String(title.textContent || '').trim();
        if (!currentName) return;
        await writeClipboardFilename(currentName);
        if (disposed) return;
        if (copyResetTimer != null) {
          clearTimeout(copyResetTimer);
          copyResetTimer = null;
        }
        const copiedLbl = resolveCopyLabel(true);
        copyNameBtn.dataset.copied = 'true';
        copyNameBtn.setAttribute('aria-label', copiedLbl);
        copyNameBtn.title = copiedLbl;
        copyNameBtn.innerHTML = LB_ICONS.copied;
        status.textContent = copiedLbl;
        status.dataset.copyFeedback = 'true';
        copyResetTimer = setTimeout(() => {
          copyResetTimer = null;
          if (!disposed) resetCopyBtnState(true);
        }, 1400);
        return;
      }
      if (action === 'toggleBackdrop') {
        setBackdropMode(backdropMode === 'transparent' ? 'blur' : 'transparent');
        return;
      }
      if (action === 'toggleFullscreen') {
        setFullscreen(!isFullscreen);
        return;
      }
      if (action === 'previous' || action === 'next') {
        if (action === 'previous' && index > 0) show(index - 1);
        else if (action === 'next' && index < entries.length - 1) show(index + 1);
        return;
      }
      if (action === 'zoomIn') return transform(1.25);
      if (action === 'zoomOut') return transform(0.8);
      if (action === 'reset') return reset(false);
      if (action === 'rotate') { angle = (angle + 90) % 360; return commitZoomTarget(targetScale, targetOffsetX, targetOffsetY, true); }
      if (['reveal', 'open', 'open_with'].includes(action) && !external.hidden) {
        const item = entries[index];
        if (!actionPath || isRemoteEntryOrData(item, currentData)) return;
        const out = action === 'reveal'
          ? (typeof revealFile === 'function' ? await revealFile(actionPath) : null)
          : (typeof openFile === 'function' ? await openFile(actionPath, action === 'open' ? 'default' : action) : null);
        if (!out?.ok && item === entries[index]) status.textContent = reasonMessage(t, out);
        return;
      }
      if (media?.tagName !== 'VIDEO') return;
      const video = media;
      if (action === 'play') return video.paused ? video.play() : video.pause();
      if (action === 'mute') {
        if (video.muted || video.volume === 0) {
          video.muted = false;
          if (video.volume === 0) video.volume = savedVolume > 0 ? savedVolume : 1;
        } else {
          if (video.volume > 0) savedVolume = video.volume;
          video.muted = true;
        }
        syncVideoBar(video);
        return;
      }
      if (action === 'pip') {
        if (isPictureInPicture(video)) return document.exitPictureInPicture();
        return video.requestPictureInPicture();
      }
      if (action === 'snapshot') return snapshot(video);
      const step = { back: -5, forward: 5, previousFrame: -frameDuration, nextFrame: frameDuration }[action];
      if (step && Number.isFinite(video.duration) && (Math.abs(step) === 5 || video.paused)) {
        video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + step));
      }
    }

    function run(action) {
      const current = revision;
      void perform(action).catch(() => {
        if (revision === current) status.textContent = t('media.unavailable');
      });
    }

    rate.onchange = () => { applyPlaybackRate(rate.value); };
    rateBtn.onclick = ev => {
      ev.stopPropagation();
      const willOpen = rateMenu.hidden;
      if (willOpen) {
        rateMenu.hidden = false;
        rateBtn.setAttribute('aria-expanded', 'true');
        focusRateOption(getCheckedRateIndex());
        wakeChrome(false);
      } else {
        closeRateMenu();
        wakeChrome(true);
      }
    };
    rateMenu.onclick = ev => {
      const optBtn = ev.target.closest('[data-speed-val]');
      if (!optBtn) return;
      ev.stopPropagation();
      applyPlaybackRate(optBtn.dataset.speedVal);
      closeRateMenu();
      rateBtn.focus({ preventScroll: true });
      wakeChrome(true);
    };
    scrub.oninput = () => {
      wakeChrome(false);
      if (media?.tagName === 'VIDEO' && Number.isFinite(media.duration) && media.duration > 0) {
        media.currentTime = (Number(scrub.value) / 1000) * media.duration;
        syncVideoBar(media);
      }
    };
    scrub.onchange = () => wakeChrome(true);
    volSlider.oninput = () => {
      wakeChrome(false);
      if (media?.tagName === 'VIDEO') {
        const v = Math.max(0, Math.min(1, Number(volSlider.value) || 0));
        media.volume = v;
        if (v > 0) { savedVolume = v; media.muted = false; }
        else media.muted = true;
        syncVideoBar(media);
      }
    };
    volSlider.onchange = () => wakeChrome(true);
    const finishZoomSliderScrub = () => {
      if (!isScrubbingZoomSlider) return;
      isScrubbingZoomSlider = false;
      applyMediaTransform();
      wakeChrome(true);
    };
    zoomSlider.onpointerdown = () => {
      isScrubbingZoomSlider = true;
      wakeChrome(false);
    };
    zoomSlider.onpointerup = finishZoomSliderScrub;
    zoomSlider.onpointercancel = finishZoomSliderScrub;
    zoomSlider.onblur = finishZoomSliderScrub;
    zoomSlider.oninput = () => {
      isScrubbingZoomSlider = true;
      wakeChrome(false);
      const snappedScale = zoomSliderValueToScale(zoomSlider.value, true);
      if (snappedScale === 1 && Math.abs(Number(zoomSlider.value) - 400) <= 12) {
        zoomSlider.value = '400';
      }
      zoomSlider.style.setProperty('--ag-lb-zoom-pct', (Number(zoomSlider.value) / 10).toFixed(2) + '%');
      if (!media) return;
      const baseScale = targetScale > 0 ? targetScale : 1;
      const ratio = snappedScale / baseScale;
      commitZoomTarget(
        snappedScale,
        snappedScale <= 1 ? 0 : targetOffsetX * ratio,
        snappedScale <= 1 ? 0 : targetOffsetY * ratio,
        false,
        ZOOM_SLIDER_GLIDE_MS
      );
    };
    zoomSlider.onchange = () => {
      isScrubbingZoomSlider = false;
      applyMediaTransform();
      wakeChrome(true);
    };
    dialog.addEventListener('pointerdown', event => {
      if (event.button !== 0) {
        blankPointerDown = null;
        suppressNextBlankClick = true;
        return;
      }
      if (event.target === dialog || event.target === stage) {
        blankPointerDown = { target: event.target, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
        suppressNextBlankClick = false;
      } else {
        blankPointerDown = null;
        suppressNextBlankClick = true;
      }
    });
    dialog.addEventListener('pointermove', event => {
      if (blankPointerDown && Math.hypot(event.clientX - blankPointerDown.x, event.clientY - blankPointerDown.y) > 6) {
        blankPointerDown = null;
        suppressNextBlankClick = true;
      }
      updateEdgeHoverFromPointer(event);
      wakeChrome(true);
    });
    dialog.addEventListener('pointerleave', () => {
      setEdgeHoverZone('');
    });
    stage.addEventListener('pointermove', event => {
      updateEdgeHoverFromPointer(event);
    });
    stage.addEventListener('pointerleave', event => {
      const rel = event?.relatedTarget;
      if (rel === edgePrev || rel === edgeNext || edgePrev.contains?.(rel) || edgeNext.contains?.(rel)) return;
      setEdgeHoverZone('');
    });
    dialog.addEventListener('pointercancel', () => {
      blankPointerDown = null;
      suppressNextBlankClick = true;
    });
    dialog.onclick = event => {
      const hadRateMenuOpen = !rateMenu.hidden;
      if (hadRateMenuOpen && !event.target.closest('.ag-lb-rate-wrap')) closeRateMenu();
      const filmBtn = event.target.closest('[data-film-index]');
      if (filmBtn) {
        blankPointerDown = null;
        suppressNextBlankClick = false;
        const nextIdx = Number(filmBtn.dataset.filmIndex);
        if (Number.isInteger(nextIdx) && nextIdx >= 0 && nextIdx < entries.length && nextIdx !== index) {
          show(nextIdx);
        }
        return;
      }
      const target = event.target.closest('[data-action]');
      if (target) {
        blankPointerDown = null;
        suppressNextBlankClick = false;
        run(target.dataset.action);
        return;
      }
      if (event.target === media && media?.tagName === 'VIDEO') {
        blankPointerDown = null;
        suppressNextBlankClick = false;
        if (suppressNextVideoClick) {
          suppressNextVideoClick = false;
          return;
        }
        run('play');
        return;
      }
      const isBlankTarget = event.target === dialog || event.target === stage;
      const wasSuppressed = suppressNextBlankClick || suppressNextVideoClick || Boolean(drag);
      const matchedDown = !blankPointerDown || blankPointerDown.target === event.target;
      blankPointerDown = null;
      suppressNextBlankClick = false;
      if (isBlankTarget && !hadRateMenuOpen && !wasSuppressed && matchedDown) {
        dispose();
      }
    };
    dialog.addEventListener('focusin', () => wakeChrome(false));
    dialog.oncancel = event => {
      event.preventDefault();
      if (suppressNextEscapeAfterNativeFs) {
        suppressNextEscapeAfterNativeFs = false;
        return;
      }
      if (isFullscreen) {
        setFullscreen(false);
        return;
      }
      dispose();
    };
    dialog.onclose = dispose;
    dialog.addEventListener('keydown', event => {
      wakeChrome(true);
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
      if (!rateMenu.hidden) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeRateMenu();
          rateBtn.focus({ preventScroll: true });
          return;
        }
        const activeEl = root.activeElement || document.activeElement;
        const focusedOpt = (event.target && typeof event.target.closest === 'function' ? event.target.closest('[data-speed-val]') : null)
          || (activeEl && typeof activeEl.closest === 'function' ? activeEl.closest('[data-speed-val]') : null);
        let curIdx = speedOpts.indexOf(focusedOpt);
        if (curIdx < 0) curIdx = getCheckedRateIndex();
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          event.stopPropagation();
          focusRateOption(curIdx + 1);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          event.stopPropagation();
          focusRateOption(curIdx - 1);
          return;
        }
        if (event.key === 'Home') {
          event.preventDefault();
          event.stopPropagation();
          focusRateOption(0);
          return;
        }
        if (event.key === 'End') {
          event.preventDefault();
          event.stopPropagation();
          focusRateOption(speedOpts.length - 1);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          event.stopPropagation();
          const chosen = speedOpts[curIdx];
          if (chosen) applyPlaybackRate(chosen.dataset.speedVal);
          closeRateMenu();
          rateBtn.focus({ preventScroll: true });
          wakeChrome(true);
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (suppressNextEscapeAfterNativeFs) {
          suppressNextEscapeAfterNativeFs = false;
          return;
        }
        if (isFullscreen) {
          setFullscreen(false);
          return;
        }
        dispose();
        return;
      }
      if (event.target === rate && event.key !== 'Escape') return;
      if (event.target === scrub || event.target === volSlider || event.target === zoomSlider) {
        if (event.key !== 'Escape') return;
      }
      if (event.key === ' ' && event.target.closest('button')) return;
      const action = {
        ArrowLeft: 'previous', ArrowUp: 'previous', ArrowRight: 'next', ArrowDown: 'next',
        '+': 'zoomIn', '=': 'zoomIn', '-': 'zoomOut', '0': 'reset', r: 'rotate', R: 'rotate',
        b: 'toggleBackdrop', B: 'toggleBackdrop', f: 'toggleFullscreen', F: 'toggleFullscreen',
        m: 'mute', M: 'mute'
      }[event.key] || (event.key === ' ' && media?.tagName === 'VIDEO' ? 'play' : null);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      run(action);
    });
    stage.addEventListener('wheel', event => {
      wakeChrome(true);
      if (!media || !event.deltaY) return;
      event.preventDefault();
      const factor = computeWheelZoomFactor(event.deltaY, Boolean(event.ctrlKey), event.deltaMode);
      transform(factor, { clientX: event.clientX, clientY: event.clientY }, Boolean(event.ctrlKey));
    }, { passive: false });
    stage.addEventListener('dblclick', event => {
      wakeChrome(true);
      if (!media || media.tagName !== 'IMG' || event.target !== media) return;
      event.preventDefault();
      blankPointerDown = null;
      suppressNextBlankClick = true;
      if (targetScale > 1.01) {
        commitZoomTarget(1, 0, 0, false);
      } else {
        const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
        const anchored = computeCursorAnchoredZoom({
          scale: targetScale,
          nextScale: 2,
          x: targetOffsetX,
          y: targetOffsetY,
          clientX: event.clientX,
          clientY: event.clientY,
          stageRect
        });
        commitZoomTarget(anchored.scale, anchored.x, anchored.y, false);
      }
    });
    const endDrag = () => {
      if (!drag) return;
      const activePointerId = drag.pointerId;
      drag = null;
      blankPointerDown = null;
      suppressNextBlankClick = true;
      stage.style.cursor = '';
      if (media) media.style.cursor = Math.max(targetScale, renderScale) > 1 ? 'grab' : '';
      if (activePointerId != null && typeof stage.releasePointerCapture === 'function') {
        try { stage.releasePointerCapture(activePointerId); } catch { }
      }
    };
    stage.onpointerdown = event => {
      wakeChrome(true);
      if (Math.max(targetScale, renderScale) <= 1 || event.button !== 0 || event.target !== media) return;
      if (zoomRafId != null) {
        cancelZoomRaf(true);
        applyMediaTransform();
      }
      suppressNextVideoClick = false;
      drag = {
        pointerId: event.pointerId,
        x: event.clientX - renderOffsetX,
        y: event.clientY - renderOffsetY,
        startX: event.clientX,
        startY: event.clientY
      };
      stage.style.cursor = 'grabbing';
      if (media) media.style.cursor = 'grabbing';
      try { stage.setPointerCapture(event.pointerId); } catch { }
    };
    stage.onpointermove = event => {
      if (!drag || !media) return;
      if (event.isTrusted !== false && event.pointerType === 'mouse' && event.buttons === 0) {
        endDrag();
        return;
      }
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
        suppressNextVideoClick = true;
      }
      cancelZoomRaf(false);
      const clamped = clampPanFor(renderScale, event.clientX - drag.x, event.clientY - drag.y);
      targetScale = renderScale;
      targetOffsetX = renderOffsetX = clamped.x;
      targetOffsetY = renderOffsetY = clamped.y;
      applyMediaTransform();
    };
    stage.onpointerup = endDrag;
    stage.onpointercancel = endDrag;
    stage.onlostpointercapture = endDrag;
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('lostpointercapture', endDrag);
    onWindowBlur = () => {
      blankPointerDown = null;
      suppressNextBlankClick = false;
      endDrag();
    };
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('blur', onWindowBlur);
    }

    dialog.showModal();
    stage.focus({ preventScroll: true });
    show(first);
    if (siblings && entries[first]?.path) {
      const path = entries[first].path;
      const firstCid = resolveMediaConversationId(opener, entries[first]?.conversationId, helpers?.probeCtx?.getConversationId);
      const isRemoteCid = isRemoteControlConversationId(firstCid);
      const canListRemote = typeof helpers?.listRemoteSiblings === 'function' && isUsableConversationId(firstCid, false);
      const canListLocal = typeof options.listSiblings === 'function';
      if (canListRemote || canListLocal) {
        void Promise.resolve().then(async () => {
          if (disposed) return null;
          if (isRemoteCid && canListRemote) {
            remoteSiblingsAttempted = true;
            const remoteRes = await helpers.listRemoteSiblings(path, firstCid);
            if (remoteRes?.ok) return remoteRes;
            return canListLocal ? options.listSiblings({ path }) : null;
          }
          let localRes = null;
          if (canListLocal) {
            try { localRes = await options.listSiblings({ path }); } catch { localRes = null; }
          }
          if (localRes?.ok) return localRes;
          if (canListRemote && (isCrossOsPathForViewer(path) || localRes?.reason === 'invalid_path' || localRes?.reason === 'file_not_found' || currentData?.remoteControl === true)) {
            remoteSiblingsAttempted = true;
            const remoteRes = await helpers.listRemoteSiblings(path, firstCid);
            if (remoteRes?.ok) return remoteRes;
          }
          return localRes;
        }).then(result => {
          if (disposed || !result?.ok || !result.items?.[result.index]) return;
          entries = result.items;
          index = result.index;
          if (result.truncated) progress.title = t('media.limit');
          updateProgress();
          preloadAdjacentSlides(index);
        }).catch(() => {  });
      }
    }
    return {
      dispose,
      setTheme,
      setLiteMode,
      getActiveSrc: () => media?.currentSrc || media?.src || '',
      getProtectedSrcs: () => {
        const set = new Set();
        const cur = media?.currentSrc || media?.src || '';
        if (cur) set.add(cur);
        for (let i = 0; i < entries.length; i++) {
          if (entries[i]?.src) set.add(entries[i].src);
          if (entries[i]?.fallbackSrc) set.add(entries[i].fallbackSrc);
        }
        return set;
      }
    };
  }

  const galleryCss = controlsCss + `
    :host {
      display:block; width:100%; max-width:100%; min-width:0; flex:0 0 auto; align-self:stretch; box-sizing:border-box;
      margin:2px 0 4px;
      color-scheme:dark;
      --gal-fg:var(--ag-host-fg,#ececef);
      --gal-fg-muted:var(--ag-host-fg-secondary,color-mix(in srgb,currentColor 72%,transparent));
      --gal-card:var(--ag-panel-card,var(--ag-host-card,#1b1c22));
      --gal-surface:var(--ag-panel-surface,var(--ag-host-surface,#16171c));
      --gal-row:var(--ag-panel-row-bg,color-mix(in srgb,currentColor 6%,var(--gal-card)));
      --gal-border:var(--ag-host-border,rgba(255,255,255,0.08));
      --gal-accent:var(--ag-host-accent,#509afa);
      --gal-accent-border:var(--ag-host-accent-border,var(--gal-accent));
      --gal-accent-soft-bg:var(--ag-host-accent-soft-bg,color-mix(in srgb,var(--gal-accent) 16%,transparent));
      --gal-accent-on-soft:var(--ag-host-accent-on-soft,var(--gal-fg));
      color:var(--gal-fg); font:13px/1.45 var(--ag-host-font-family,system-ui,-apple-system,sans-serif);
      --ease-out:cubic-bezier(0.23, 1, 0.32, 1)
    }
    :host([data-theme="light"]:not([data-panel-tone="dark"])),
    :host([data-panel-tone="light"]) {
      color-scheme:light;
      --gal-fg:var(--ag-host-fg,#18181b);
      --gal-fg-muted:var(--ag-host-fg-secondary,color-mix(in srgb,currentColor 72%,transparent));
      --gal-card:var(--ag-panel-card,var(--ag-host-card,#f4f4f5));
      --gal-surface:var(--ag-panel-surface,var(--ag-host-surface,#ededf0));
      --gal-row:var(--ag-panel-row-bg,color-mix(in srgb,currentColor 5%,var(--gal-card)));
      --gal-border:var(--ag-host-border,rgba(24,24,27,0.10));
      --gal-accent:var(--ag-host-accent,#2563eb);
      --gal-accent-border:var(--ag-host-accent-border,var(--gal-accent));
      --gal-accent-soft-bg:var(--ag-host-accent-soft-bg,color-mix(in srgb,var(--gal-accent) 14%,transparent));
      --gal-accent-on-soft:var(--ag-host-accent-on-soft,var(--gal-fg))
    }
    details { display:block; width:100%; min-width:0; margin:0 }
    details:not([open]) { line-height:1 }
    summary {
      list-style:none; display:inline-flex; align-items:center; justify-content:center; gap:3px;
      height:20px; min-width:20px; padding:0 5px;
      width:fit-content; max-width:100%; white-space:nowrap; overflow:hidden;
      border-radius:5px; border:1px solid transparent;
      background:color-mix(in srgb,var(--gal-fg) 5%,transparent);
      color:var(--gal-fg-muted); opacity:0.76;
      font-size:10.5px; font-weight:500; font-variant-numeric:tabular-nums; line-height:1;
      cursor:pointer; user-select:none;
      transition:opacity 140ms ease, background-color 140ms ease, border-color 140ms ease, color 140ms ease
    }
    summary:hover,
    details[open] > summary {
      opacity:1; color:var(--gal-fg);
      background:color-mix(in srgb,var(--gal-fg) 10%,transparent);
      border-color:var(--gal-border)
    }
    summary:focus-visible {
      opacity:1; outline:2px solid var(--gal-accent-border); outline-offset:1px
    }
    summary::-webkit-details-marker { display:none }
    .ag-gal-ico {
      display:inline-block; width:12.5px; height:12.5px; flex:0 0 auto;
      background-color:currentColor;
      -webkit-mask-position:center; mask-position:center;
      -webkit-mask-repeat:no-repeat; mask-repeat:no-repeat;
      -webkit-mask-size:contain; mask-size:contain;
      -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='2'/%3E%3Ccircle cx='5.6' cy='6' r='1.05' fill='%23000' stroke='none'/%3E%3Cpath d='M2.8 11.4 6.2 8.2 9 10.6 11.2 8.6 13.4 11.2'/%3E%3C/svg%3E");
      mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='2'/%3E%3Ccircle cx='5.6' cy='6' r='1.05' fill='%23000' stroke='none'/%3E%3Cpath d='M2.8 11.4 6.2 8.2 9 10.6 11.2 8.6 13.4 11.2'/%3E%3C/svg%3E")
    }
    .ag-gal-ico[data-kind="video"] {
      -webkit-mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='2'/%3E%3Cpath d='M6.7 5.7 10.8 8 6.7 10.3Z' fill='%23000' stroke='none'/%3E%3C/svg%3E");
      mask-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.35' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='2' y='2.5' width='12' height='11' rx='2'/%3E%3Cpath d='M6.7 5.7 10.8 8 6.7 10.3Z' fill='%23000' stroke='none'/%3E%3C/svg%3E")
    }
    .ag-gal-cnt {
      font-size:10.5px; line-height:1; font-variant-numeric:tabular-nums
    }
    .ag-gal-chev {
      display:inline-block; width:9px; height:9px; flex:0 0 auto;
      background-color:currentColor; opacity:0.72;
      transform:rotate(0deg); transition:transform 150ms var(--ease-out);
      -webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 2.75 7.75 6 4.5 9.25'/%3E%3C/svg%3E") center / contain no-repeat;
      mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='%23000' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 2.75 7.75 6 4.5 9.25'/%3E%3C/svg%3E") center / contain no-repeat
    }
    details[open] > summary .ag-gal-chev { transform:rotate(90deg); opacity:0.9 }
    section.ag-gallery-grid {
      display:grid; grid-template-columns:repeat(12, minmax(0, 1fr));
      gap:8px; padding:6px 0 4px; width:100%; min-width:0; align-items:stretch
    }
    section.ag-gallery-grid[data-masonry="true"] {
      display:flex; flex-direction:column; gap:8px; padding:6px 0 4px; width:100%; min-width:0
    }
    .ag-gal-masonry-row {
      display:flex; align-items:flex-start; gap:8px; width:100%; min-width:0
    }
    .ag-gal-masonry-col {
      flex:1 1 0; min-width:0; display:flex; flex-direction:column; gap:8px
    }
    section.ag-gallery-grid[data-masonry="true"] .ag-gal-card {
      display:flex; width:100%; flex:0 0 auto; margin:0
    }
    section.ag-gallery-grid[data-masonry="true"] > .ag-gal-more {
      width:100%; margin-top:4px
    }
    button.ag-gal-card {
      position:relative; display:flex; flex-direction:column; gap:0; width:100%; min-width:0; padding:0;
      grid-column:span var(--ag-gal-span, 12);
      border-radius:8px; overflow:hidden; text-align:start;
      border:1px solid var(--gal-border);
      background:var(--gal-card); color:var(--gal-fg);
      transition:border-color 150ms ease, background-color 150ms ease
    }
    button.ag-gal-card:hover:not(:disabled) {
      background:var(--gal-card);
      border-color:var(--gal-accent-border)
    }
    .ag-gal-media-box {
      position:relative; width:100%; flex:1 1 auto; min-width:0; min-height:0;
      height:var(--ag-gal-box-h, 180px);
      display:grid; grid-template-columns:minmax(0, 1fr); grid-template-rows:minmax(0, 1fr);
      place-items:center; overflow:hidden;
      background:var(--gal-surface)
    }
    section.ag-gallery-grid[data-masonry="true"] .ag-gal-media-box {
      height:var(--ag-gal-box-h, 240px); min-height:160px; max-height:460px
    }
    .ag-gal-media-box > img {
      display:block; min-width:0; min-height:0; max-width:100%; max-height:100%;
      width:auto; height:auto; object-fit:contain
    }
    section.ag-gallery-grid[data-masonry="true"] .ag-gal-media-box > img {
      max-width:100%; max-height:100%; width:auto; height:auto; object-fit:contain
    }
    .ag-gal-video-overlay {
      position:absolute; inset:0; display:flex; align-items:center; justify-content:center;
      pointer-events:none; background:linear-gradient(to top, rgba(0,0,0,0.34), transparent 48%)
    }
    .ag-gal-video-badge {
      display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px;
      padding:20px 12px; width:100%; height:100%; min-height:120px; text-align:center
    }
    .ag-gal-play-icon {
      display:inline-grid; place-items:center; width:42px; height:42px; border-radius:999px;
      background:rgba(15, 23, 42, 0.56); color:#f8fafc;
      backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);
      border:1px solid rgba(255, 255, 255, 0.32);
      box-shadow:0 4px 16px rgba(0, 0, 0, 0.28);
      font-size:16px; padding-inline-start:3px
    }
    .ag-gal-dur-badge {
      position:absolute; right:8px; bottom:8px; padding:2px 7px; border-radius:6px;
      background:rgba(15, 23, 42, 0.72); color:#f8fafc;
      border:1px solid rgba(255, 255, 255, 0.16);
      font-size:11px; font-weight:500; font-variant-numeric:tabular-nums; line-height:1.3
    }
    .ag-gal-tier-pill {
      position:absolute; left:8px; top:8px; padding:2px 6px; border-radius:6px;
      background:rgba(15, 23, 42, 0.68); color:#f8fafc;
      border:1px solid rgba(255, 255, 255, 0.18);
      font-size:10px; font-weight:500; letter-spacing:.04em; pointer-events:none
    }
    .ag-gal-meta {
      display:flex; align-items:center; justify-content:space-between; gap:8px;
      padding:5px 8px; width:100%; min-width:0; flex:0 0 auto;
      border-top:1px solid var(--gal-border);
      background:var(--gal-row); color:var(--gal-fg)
    }
    bdi { display:block; flex:1; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:11.5px; font-weight:450; color:var(--gal-fg) }
    small { display:block; flex:none; white-space:nowrap; font-size:10.5px; color:var(--gal-fg-muted); font-variant-numeric:tabular-nums }
    .ag-gal-more {
      grid-column:1 / -1; display:flex; align-items:center; justify-content:center; padding:7px 10px;
      border-radius:8px; border:1px dashed var(--gal-border);
      background:var(--gal-row); color:var(--gal-fg); cursor:pointer; font-size:12px; font-weight:500
    }
    .ag-gal-more:hover { border-color:var(--gal-accent-border); background:var(--gal-accent-soft-bg); color:var(--gal-accent-on-soft) }
    @media (prefers-reduced-motion:reduce) {
      summary, .ag-gal-chev, button.ag-gal-card { transition:none !important }
      button.ag-gal-card:hover { transform:none !important }
    }
    :host([${LITE_MODE_ATTR}="true"]) *,
    :host([${LITE_MODE_ATTR}="true"]) *::before,
    :host([${LITE_MODE_ATTR}="true"]) *::after,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *::before,
    :host-context(html[${LITE_MODE_ATTR}="true"]) *::after,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *::before,
    :host-context(body[${LITE_MODE_ATTR}="true"]) *::after {
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      transition:none !important;
      transition-duration:0s !important;
      transition-delay:0s !important;
      animation:none !important;
      will-change:auto !important
    }
    :host([${LITE_MODE_ATTR}="true"]) .ag-gal-play-icon,
    :host-context(html[${LITE_MODE_ATTR}="true"]) .ag-gal-play-icon,
    :host-context(body[${LITE_MODE_ATTR}="true"]) .ag-gal-play-icon {
      background:rgba(15, 23, 42, 0.86) !important;
      backdrop-filter:none !important;
      -webkit-backdrop-filter:none !important;
      box-shadow:none !important
    }
    :host([${LITE_MODE_ATTR}="true"]) button.ag-gal-card:hover,
    :host-context(html[${LITE_MODE_ATTR}="true"]) button.ag-gal-card:hover,
    :host-context(body[${LITE_MODE_ATTR}="true"]) button.ag-gal-card:hover {
      transform:none !important
    }
  `;

  function createMediaLightbox(options) {
    const { t, readMedia, canReadFiles = () => typeof readMedia === 'function' } = options;
    const galleries = new Map();
    const galleryByHost = new Map();
    const toolbars = new Map();
    const thumbCache = new Map();
    const videoPosterCache = new Map();
    const remoteMediaState = {
      cache: new Map(),
      inFlight: new Map()
    };
    const readRemoteImage = (rawPath, cid) => readRemoteImageViaLanguageServer(rawPath, cid, remoteMediaState);
    const listRemoteSiblings = (rawPath, cid) => listRemoteSiblingsViaLanguageServer(rawPath, cid);
    const capturedByFile = new WeakMap();
    const capturedList = [];
    const inlineDataCache = new WeakMap();
    const inlineDataUrls = [];
    const batchProtectedInlineUrls = new Set();
    let collectingBatchInline = false;
    let inlineDataTotalBytes = 0;
    const maxInlineUrlBytes = (Number.isFinite(Number(options._maxInlineUrlBytes)) && Number(options._maxInlineUrlBytes) > 0)
      ? Number(options._maxInlineUrlBytes)
      : MAX_INLINE_URL_BYTES;

    const failedMemoryRawRefs = new WeakSet();
    const failedMemoryDataUrls = new Set();
    function rememberFailedDataUrl(url) {
      if (typeof url !== 'string' || !/^data:image\//i.test(url)) return;
      failedMemoryDataUrls.delete(url);
      failedMemoryDataUrls.add(url);
      while (failedMemoryDataUrls.size > MAX_FAILED_MEMORY_URLS) {
        failedMemoryDataUrls.delete(failedMemoryDataUrls.values().next().value);
      }
    }
    function isFailedMemoryCandidate(cand) {
      if (!cand || typeof cand !== 'object') return false;
      if (cand.kind === 'file' && cand.file && typeof cand.file === 'object' && failedMemoryRawRefs.has(cand.file)) return true;
      if (cand.kind === 'inline-data' && cand.rawData && typeof cand.rawData === 'object' && failedMemoryRawRefs.has(cand.rawData)) return true;
      if (cand.kind === 'url' && typeof cand.src === 'string' && failedMemoryDataUrls.has(cand.src)) return true;
      return false;
    }
    const probeCtx = {
      getConversationId: typeof options.getConversationId === 'function' ? options.getConversationId : null,
      isFailedMemoryCandidate
    };
    const thumbHdMap = new Map();
    let thumbHdTotalBytes = 0;
    const thumbHdStore = {
      remember(thumbSrc, cand) {
        if (!isCacheableThumbKey(thumbSrc) || !cand || typeof cand !== 'object' || cand.mediaKind === 'video') return false;
        if (isFailedMemoryCandidate(cand)) return false;
        if (cand.kind === 'url' && cand.src === thumbSrc) return false;

        if (cand.kind === 'url' && (typeof cand.src !== 'string' || !/^data:image\//i.test(cand.src))) return false;
        const nextRank = memoryCandidateRank(cand.kind, cand.src);
        if (nextRank <= 0) return false;
        const entryBytes = estimateHdCandidateBytes(cand);
        if (entryBytes <= 0 || entryBytes > MAX_BYTES) return false;
        const nextNormName = normalizeAttachmentNameForCompare(cand.name);
        const prev = thumbHdMap.get(thumbSrc);
        const names = new Set();
        if (prev?.names instanceof Set) {
          for (const n of prev.names) {
            if (names.size < 16) names.add(n);
          }
        } else if (prev?.name) {
          const prevNorm = normalizeAttachmentNameForCompare(prev.name);
          if (prevNorm) names.add(prevNorm);
        }
        if (nextNormName && names.size < 16) names.add(nextNormName);
        if (prev) {
          if (memoryCandidateRank(prev.kind, prev.src) > nextRank) {
            prev.names = names;
            thumbHdMap.delete(thumbSrc);
            thumbHdMap.set(thumbSrc, prev);
            return true;
          }
          thumbHdTotalBytes = Math.max(0, thumbHdTotalBytes - (prev._bytes || 0));
          thumbHdMap.delete(thumbSrc);
        }
        const stored = { ...cand, _bytes: entryBytes, names };
        thumbHdMap.set(thumbSrc, stored);
        thumbHdTotalBytes += entryBytes;
        while (thumbHdMap.size > MAX_THUMB_HD_ENTRIES || thumbHdTotalBytes > MAX_THUMB_HD_BYTES) {
          const oldestKey = thumbHdMap.keys().next().value;
          if (oldestKey === undefined || oldestKey === thumbSrc) break;
          const oldest = thumbHdMap.get(oldestKey);
          thumbHdMap.delete(oldestKey);
          thumbHdTotalBytes = Math.max(0, thumbHdTotalBytes - (oldest?._bytes || 0));
        }
        return true;
      },
      _matchesHitName(hit, labelHint) {
        const queryName = normalizeAttachmentNameForCompare(labelHint);
        if (!queryName) return true;
        const names = hit?.names instanceof Set ? hit.names : null;
        if (!names || names.size === 0) {
          const hitName = normalizeAttachmentNameForCompare(hit?.name);
          if (!hitName) return true;
          return hitName === queryName || hitName.includes(queryName) || queryName.includes(hitName);
        }
        for (const known of names) {
          if (known === queryName || known.includes(queryName) || queryName.includes(known)) return true;
        }
        return false;
      },
      lookup(thumbSrc, labelHint = '') {
        if (!isCacheableThumbKey(thumbSrc)) return null;
        const hit = thumbHdMap.get(thumbSrc);
        if (!hit) return null;
        if (!this._matchesHitName(hit, labelHint)) return null;
        thumbHdMap.delete(thumbSrc);
        thumbHdMap.set(thumbSrc, hit);
        return hit;
      },
      matchesName(thumbSrc, labelHint = '') {
        if (!isCacheableThumbKey(thumbSrc)) return false;
        const hit = thumbHdMap.get(thumbSrc);
        if (!hit) return false;
        return this._matchesHitName(hit, labelHint);
      },
      getRank(thumbSrc) {
        if (!isCacheableThumbKey(thumbSrc)) return 0;
        const hit = thumbHdMap.get(thumbSrc);
        return hit ? memoryCandidateRank(hit.kind, hit.src) : 0;
      },
      has(thumbSrc) {
        return isCacheableThumbKey(thumbSrc) && thumbHdMap.has(thumbSrc);
      },
      invalidate(thumbSrc, failedHdSource = '', failedSrc = '') {
        if (!isCacheableThumbKey(thumbSrc)) return false;
        const prev = thumbHdMap.get(thumbSrc);
        if (!prev) return false;
        const matchesKind = !failedHdSource
          || (prev.kind === 'file' && failedHdSource === 'file-capture')
          || (prev.kind === 'inline-data' && failedHdSource === 'inline-data')
          || (prev.kind === 'url' && failedHdSource === 'fiber-url' && (!failedSrc || prev.src === failedSrc));
        if (!matchesKind) return false;
        thumbHdMap.delete(thumbSrc);
        thumbHdTotalBytes = Math.max(0, thumbHdTotalBytes - (prev._bytes || 0));
        return true;
      },
      clear() {
        thumbHdMap.clear();
        thumbHdTotalBytes = 0;
      }
    };
    let mode = options.mode || 'collapsed';
    let lightboxEnabled = options.lightboxEnabled !== false;
    let lang = options.lang;
    let conversationWidthPreset = normalizeConversationWidthPreset(options.conversationWidth || options.getConversationWidth?.());
    let currentDialog;
    let observer;
    let docStyleObserver;
    let lastObservedMaxConvWidthCss = '';
    let visible;
    const scrollRootObservers = new Map();
    const targetObserverMap = new WeakMap();
    let galleryResizeObserver = null;
    const observedAncestorRefs = new Map();
    let resizeRaf = null;
    const dirtyResizeHosts = new Set();
    let relayoutAllRaf = null;
    let deferredHiddenScan = false;
    let deferredHiddenRelayout = false;
    let deferredHiddenTheme = false;
    let activeReads = 0;
    const pending = new Map();
    let activePosters = 0;
    const posterPending = new Map();

    function captureFile(file) {
      if (!file || typeof file.size !== 'number' || !file.size
        || (typeof file === 'object' && failedMemoryRawRefs.has(file))
        || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
      const isVid = isVideoFileObj(file);
      const isImg = !isVid && typeof file.type === 'string' && file.type.startsWith('image/');
      if (!isImg && !isVid) return '';
      if (isImg && file.size > MAX_BYTES) return '';
      if (isVid && file.size > MAX_VIDEO_FILE_BYTES) return '';
      const existing = capturedByFile.get(file);
      if (existing) {
        const hitIdx = capturedList.indexOf(existing);
        if (hitIdx >= 0 && hitIdx < capturedList.length - 1) {
          capturedList.splice(hitIdx, 1);
          capturedList.push(existing);
        }
        return existing.objectUrl;
      }
      const objectUrl = URL.createObjectURL(file);
      const record = {
        file,
        objectUrl,
        name: String(file.name || '').trim(),
        size: file.size,
        mediaKind: isVid ? 'video' : 'image',
        mime: String(file.type || '').trim().toLowerCase(),
        ts: Date.now()
      };
      capturedByFile.set(file, record);
      capturedList.push(record);
      const activeSrc = currentDialog?.getActiveSrc?.() || '';
      while (capturedList.length > MAX_CAPTURED_FILES) {
        const evictIdx = capturedList.findIndex(entry => entry.objectUrl !== activeSrc);
        if (evictIdx < 0) break;
        const [evicted] = capturedList.splice(evictIdx, 1);
        capturedByFile.delete(evicted.file);
        try { URL.revokeObjectURL(evicted.objectUrl); } catch { }
      }
      return objectUrl;
    }

    function captureFileList(files) {
      if (!files || !files.length) return;
      for (let i = 0; i < files.length && i < 12; i++) captureFile(files[i]);
    }

    function findCapturedByName(label, usedRecords = null, preferredKind = null, exactOnly = false) {
      const needle = String(label || '').trim().toLowerCase();
      if (!needle) return null;
      const matches = [];
      for (let i = 0; i < capturedList.length; i++) {
        const rec = capturedList[i];
        if (!rec.name) continue;
        if (preferredKind && rec.mediaKind !== preferredKind) continue;
        const lower = rec.name.toLowerCase();
        if (lower === needle || (!exactOnly && (needle.includes(lower) || lower.includes(needle)))) matches.push(rec);
      }
      if (!matches.length) return null;
      if (usedRecords instanceof Set) {

        for (let i = 0; i < matches.length; i++) {
          if (!usedRecords.has(matches[i])) {
            usedRecords.add(matches[i]);
            return matches[i];
          }
        }
      }
      return matches[matches.length - 1];
    }

    function trimInlineDataUrls() {
      const protectedSet = currentDialog?.getProtectedSrcs?.() || null;
      const activeSrc = currentDialog?.getActiveSrc?.() || '';
      const isProtected = (u) => u === activeSrc || batchProtectedInlineUrls.has(u) || Boolean(protectedSet && protectedSet.has(u));
      while (inlineDataUrls.length > 32 || (inlineDataUrls.length > 1 && inlineDataTotalBytes > maxInlineUrlBytes)) {
        const evictIdx = inlineDataUrls.findIndex(entry => !isProtected(entry.url));
        if (evictIdx < 0) break;
        const [evicted] = inlineDataUrls.splice(evictIdx, 1);
        inlineDataTotalBytes = Math.max(0, inlineDataTotalBytes - (evicted.bytes || 0));
        inlineDataCache.delete(evicted.key);
        try { URL.revokeObjectURL(evicted.url); } catch { }
      }
    }

    function getInlineDataUrl(rawData, mime) {
      if (!rawData || !mime || (typeof rawData === 'object' && failedMemoryRawRefs.has(rawData))
        || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
      const existing = inlineDataCache.get(rawData);
      if (existing) {
        const hitIdx = inlineDataUrls.findIndex(entry => entry.key === rawData);
        if (hitIdx >= 0 && hitIdx < inlineDataUrls.length - 1) {
          const [rec] = inlineDataUrls.splice(hitIdx, 1);
          inlineDataUrls.push(rec);
        }
        if (collectingBatchInline) batchProtectedInlineUrls.add(existing);
        return existing;
      }
      try {
        const blob = new Blob([rawData], { type: mime });
        const url = URL.createObjectURL(blob);
        const entryBytes = Number(rawData.byteLength) || Number(blob.size) || 0;
        inlineDataCache.set(rawData, url);
        inlineDataUrls.push({ key: rawData, url, bytes: entryBytes });
        inlineDataTotalBytes += entryBytes;
        if (collectingBatchInline) batchProtectedInlineUrls.add(url);
        trimInlineDataUrls();
        return url;
      } catch {
        return '';
      }
    }

    function findCapturedByIndex(idx, usedRecords = null, preferredKind = null, scopeCount = 0) {
      if (!capturedList.length) return null;
      const unused = capturedList.filter(r => (!usedRecords || !(usedRecords instanceof Set) || !usedRecords.has(r))
        && (!preferredKind || r.mediaKind === preferredKind));
      if (!unused.length) return null;

      let pick = null;
      if (usedRecords instanceof Set) {
        pick = unused[0];
      } else if (Number.isInteger(idx) && idx >= 0) {
        const base = (Number.isInteger(scopeCount) && scopeCount > 0 && unused.length >= scopeCount)
          ? (unused.length - scopeCount)
          : 0;
        const targetIdx = base + idx;
        pick = targetIdx < unused.length ? unused[targetIdx] : unused[unused.length - 1];
      } else {
        pick = unused[unused.length - 1];
      }
      if (pick && usedRecords instanceof Set) usedRecords.add(pick);
      return pick || null;
    }

    function clearCapturedFiles() {
      while (capturedList.length) {
        const rec = capturedList.pop();
        capturedByFile.delete(rec.file);
        try { URL.revokeObjectURL(rec.objectUrl); } catch { }
      }
      while (inlineDataUrls.length) {
        const rec = inlineDataUrls.pop();
        inlineDataCache.delete(rec.key);
        try { URL.revokeObjectURL(rec.url); } catch { }
      }
      inlineDataTotalBytes = 0;
      failedMemoryDataUrls.clear();
      thumbHdStore.clear();
    }

    function indexAttachmentThumbImg(img) {
      if (!lightboxEnabled || !img || img.nodeType !== 1 || img.tagName !== 'IMG') return;
      if (img.closest(IGNORE)) return;
      if (img.closest('[data-testid*="avatar" i],[class*="avatar" i],[role="presentation"]')) return;
      if (img.getAttribute('data-testid') === 'user-message-video-preview'
        || Boolean(img.closest('[data-testid="user-message-video-preview"]'))) return;
      const inQueuedMsg = Boolean(img.closest(QUEUED_MSG));
      const inComposer = !inQueuedMsg && Boolean(img.closest(COMPOSER + ',[data-testid="input-attachment"],[data-testid="chat-composer-attachment"],.composer-attachment'));
      const inUserMsg = !inComposer && (inQueuedMsg || Boolean(img.closest('[data-testid="user-message-media-scroll"],' + USER)));
      if (!inComposer && !inUserMsg) return;
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (!isCacheableThumbKey(src)) return;
      if (thumbHdStore.getRank(src) >= 2) {
        if (!inComposer) return;
        const quickName = extractChipFilenameHint(img, img.closest(ATTACHMENT_CARD), img.closest('button'));
        if (thumbHdStore.matchesName(src, quickName)) return;
      }
      try {
        const scope = inQueuedMsg ? img.closest(QUEUED_MSG) : img.closest(inComposer ? COMPOSER : USER);
        let idxInScope = -1;
        let scopeCount = 0;
        if (scope && typeof scope.querySelectorAll === 'function') {
          const scopeImgs = Array.from(scope.querySelectorAll('img')).filter(
            n => !n.closest(IGNORE) && !n.closest('[data-testid*="avatar" i],[class*="avatar" i],[role="presentation"]')
              && (inQueuedMsg ? n.closest(QUEUED_MSG) === scope : (n.closest(inComposer ? COMPOSER : USER) === scope && (!inComposer || !n.closest(QUEUED_MSG))))
          );
          scopeCount = scopeImgs.length;
          idxInScope = scopeImgs.indexOf(img);
        }
        const probed = probeRawAttachmentHdFromFiber(img, src, idxInScope, null, probeCtx);
        if (probed.detectedKind === 'video' || probed.memoryRaw?.mediaKind === 'video') return;
        if (probed.memoryRaw && thumbHdStore.remember(src, probed.memoryRaw)) {
          return;
        }
        if (inComposer && capturedList.length) {
          const labelHint = extractChipFilenameHint(img, probed.card, probed.buttonEl, probed.fiberName, probed.hasEmptyFiberName);
          let matched = labelHint ? findCapturedByName(labelHint, null, 'image') : null;
          if (!matched && idxInScope >= 0) {
            matched = findCapturedByIndex(idxInScope, null, 'image', scopeCount);
          }
          if (matched?.file && matched.mediaKind !== 'video' && !failedMemoryRawRefs.has(matched.file)) {
            thumbHdStore.remember(src, { kind: 'file', file: matched.file, bytes: matched.size, mediaKind: 'image', name: matched.name });
          }
        }
      } catch {  }
    }

    function indexAttachmentThumbsInSubtree(rootNode) {
      if (!lightboxEnabled || !rootNode || rootNode.nodeType !== 1 || isPluginOwnPanelNode(rootNode)) return;
      if (rootNode.tagName === 'IMG') {
        indexAttachmentThumbImg(rootNode);
        return;
      }
      if (typeof rootNode.querySelectorAll !== 'function') return;
      const imgs = rootNode.querySelectorAll('img');
      for (let i = 0; i < imgs.length; i++) indexAttachmentThumbImg(imgs[i]);
    }

    function extractTransferFiles(transfer) {
      if (!transfer) return [];
      const files = transfer.files;
      if (files && files.length) return files;
      const items = transfer.items;
      if (!items || !items.length) return [];
      const out = [];
      for (let i = 0; i < items.length && out.length < 12; i++) {
        const item = items[i];
        if (item && item.kind === 'file' && typeof item.getAsFile === 'function') {
          try {
            const f = item.getAsFile();
            if (f) out.push(f);
          } catch { }
        }
      }
      return out;
    }

    function handleInputChange(event) {
      if (!lightboxEnabled) return;
      const target = event?.target;
      if (target && target.tagName === 'INPUT' && target.type === 'file' && target.files?.length) {
        captureFileList(target.files);
      }
    }

    function handlePaste(event) {
      if (!lightboxEnabled) return;
      const files = extractTransferFiles(event?.clipboardData);
      if (files.length) captureFileList(files);
    }

    function handleDrop(event) {
      if (!lightboxEnabled) return;
      const files = extractTransferFiles(event?.dataTransfer);
      if (files.length) captureFileList(files);
    }

    const dialogHelpers = {
      canReadFiles,
      probeCtx,
      readRemoteImage,
      listRemoteSiblings,
      resolveMemoryCandidate(cand, displaySrc = '') {
        if (!cand || typeof cand !== 'object' || cand.mediaKind === 'video' || isFailedMemoryCandidate(cand)) return null;
        if (cand.kind === 'inline-data') {
          const url = getInlineDataUrl(cand.rawData, cand.mime);
          return url ? { kind: 'inline-data', src: url, rawRef: cand.rawData, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) } : null;
        }
        if (cand.kind === 'file') {
          const url = captureFile(cand.file);
          return url ? { kind: 'file-capture', src: url, rawRef: cand.file, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) } : null;
        }
        if (cand.kind === 'url' && typeof cand.src === 'string' && isSafeMemoryImageUrl(cand.src) && (!displaySrc || cand.src !== displaySrc)) {
          return { kind: 'fiber-url', src: cand.src, ...(Number.isFinite(cand.bytes) ? { bytes: cand.bytes } : {}) };
        }
        return null;
      },
      invalidateFailedMemorySource(item, failedSrc) {
        if (!item || !failedSrc) return;
        if (item._memoryRawRef && typeof item._memoryRawRef === 'object') {
          failedMemoryRawRefs.add(item._memoryRawRef);
        }
        if (/^data:image\//i.test(failedSrc)) {
          rememberFailedDataUrl(failedSrc);
        }
        const thumbKey = item.fallbackSrc || '';
        if (thumbKey) thumbHdStore.invalidate(thumbKey, item.hdSource, failedSrc);
        const liveNodeSrc = item.sourceNode?.tagName === 'IMG'
          ? (item.sourceNode.currentSrc || item.sourceNode.getAttribute?.('src') || '')
          : '';
        if (liveNodeSrc && liveNodeSrc !== thumbKey) {
          thumbHdStore.invalidate(liveNodeSrc, item.hdSource, failedSrc);
        }
        const capIdx = capturedList.findIndex(rec => rec.objectUrl === failedSrc);
        if (capIdx >= 0) {
          const [removed] = capturedList.splice(capIdx, 1);
          if (removed.file && typeof removed.file === 'object') failedMemoryRawRefs.add(removed.file);
          capturedByFile.delete(removed.file);
          try { URL.revokeObjectURL(removed.objectUrl); } catch { }
        }
        const inlineIdx = inlineDataUrls.findIndex(entry => entry.url === failedSrc);
        if (inlineIdx >= 0) {
          const [removed] = inlineDataUrls.splice(inlineIdx, 1);
          if (removed.key && typeof removed.key === 'object') failedMemoryRawRefs.add(removed.key);
          inlineDataTotalBytes = Math.max(0, inlineDataTotalBytes - (removed.bytes || 0));
          inlineDataCache.delete(removed.key);
          try { URL.revokeObjectURL(removed.url); } catch { }
        }
      }
    };

    let switchingDialog = false;
    let liteModeEventState = null;
    let liteModeListener = null;
    let liteModeTargets = [];
    let bodyLiteModeObserver = null;

    function isLiteModeActive() {
      const domFlag = readDomLiteModeFlag(typeof document !== 'undefined' ? document : null);
      if (domFlag !== null) return domFlag;
      return liteModeEventState === true;
    }

    function syncAllLiteModeHosts() {
      const active = isLiteModeActive();
      currentDialog?.setLiteMode?.(active);
      for (const { host } of galleries.values()) {
        applyHostLiteModeAttr(host, active);
      }
    }

    function handleLiteModeEvent(ev) {
      const domFlag = readDomLiteModeFlag(typeof document !== 'undefined' ? document : null);
      const evFlag = extractLiteModeEventFlag(ev);
      if (domFlag !== null) {
        liteModeEventState = null;
      } else if (evFlag !== null) {
        liteModeEventState = evFlag;
      } else {
        liteModeEventState = null;
      }
      syncAllLiteModeHosts();
    }

    function attachLiteModeWatchers() {
      if (!liteModeListener) {
        liteModeListener = handleLiteModeEvent;
        const cands = [];
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') cands.push(window);
        if (typeof document !== 'undefined' && document !== window && typeof document.addEventListener === 'function') cands.push(document);
        for (let tIdx = 0; tIdx < cands.length; tIdx += 1) {
          const tgt = cands[tIdx];
          for (let eIdx = 0; eIdx < LITE_MODE_EVENT_NAMES.length; eIdx += 1) {
            try { tgt.addEventListener(LITE_MODE_EVENT_NAMES[eIdx], liteModeListener); } catch { }
          }
          liteModeTargets.push(tgt);
        }
      }
      if (!bodyLiteModeObserver && typeof document !== 'undefined' && document.body && document.body !== document.documentElement && typeof MutationObserver === 'function') {
        try {
          bodyLiteModeObserver = new MutationObserver(() => {
            const domFlag = readDomLiteModeFlag(document);
            if (domFlag !== null) liteModeEventState = null;
            syncAllLiteModeHosts();
          });
          bodyLiteModeObserver.observe(document.body, { attributes: true, attributeFilter: [LITE_MODE_ATTR] });
        } catch {
          bodyLiteModeObserver = null;
        }
      }
      syncAllLiteModeHosts();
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
      if (bodyLiteModeObserver) {
        try { bodyLiteModeObserver.disconnect(); } catch { }
        bodyLiteModeObserver = null;
      }
    }

    dialogHelpers.isLiteModeActive = isLiteModeActive;

    function open(items, index, opener, siblings = true) {
      const wasOpen = Boolean(currentDialog);
      switchingDialog = wasOpen;
      try {
        currentDialog?.dispose();
        currentDialog = createDialog(options, items, index, opener, siblings, lang, thumbCache, () => {
          currentDialog = null;
          trimInlineDataUrls();
          if (!switchingDialog) options.onVisibilityChange?.(false);
        }, dialogHelpers);
      } finally {
        switchingDialog = false;
      }
      if (!wasOpen && currentDialog) options.onVisibilityChange?.(true);
      else if (wasOpen && !currentDialog) options.onVisibilityChange?.(false);
    }

    function canPreview(path) {
      return Boolean(observer && lightboxEnabled && canReadFiles() && localItem(path));
    }

    function previewFile(path, opener) {
      if (!observer || !lightboxEnabled || !canReadFiles()) return;
      const item = localItem(path);
      if (!item) return;
      const cid = resolveMediaConversationId(opener, '', probeCtx.getConversationId);
      if (cid) item.conversationId = cid;
      open([item], 0, opener, true);
    }

    function openLocalPath(path, opener) {
      return previewFile(path, opener);
    }

    function pump() {
      while (activeReads < 2 && pending.size) {
        const [target, load] = pending.entries().next().value;
        pending.delete(target);
        if (!target.isConnected) continue;
        activeReads++;
        void load().finally(() => { activeReads--; pump(); });
      }
    }

    function pumpPosters() {
      while (activePosters < 2 && posterPending.size) {
        const [target, load] = posterPending.entries().next().value;
        posterPending.delete(target);
        if (!target.isConnected) continue;
        activePosters++;
        void load().finally(() => { activePosters--; pumpPosters(); });
      }
    }

    async function extractVideoPoster(item) {
      const cached = videoPosterCache.get(item.path);
      if (cached) return cached;
      if (typeof readMedia !== 'function') return null;
      const data = await readMedia({ path: item.path }).catch(() => null);
      const validTicket = data?.kind === 'video' && data.ok && /^[a-f0-9]{64}$/.test(data.ticket)
        && /^http:\/\/127\.0\.0\.1:\d+\/media\/[0-9a-f]{64}$/.test(data.url) && data.url.endsWith('/' + data.ticket);
      if (!validTicket) {
        if (data?.ticket) void readMedia({ release: data.ticket }).catch(() => {});
        return null;
      }
      const video = element('video');
      video.muted = true;
      video.defaultMuted = true;
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      video.preload = 'auto';
      try {
        const frame = await new Promise((resolve) => {
          let settled = false;
          const finish = val => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            video.onloadeddata = video.onseeked = video.onerror = null;
            resolve(val);
          };
          const capture = () => {
            try {
              const vw = video.videoWidth || 0;
              const vh = video.videoHeight || 0;
              if (!vw || !vh) { finish(null); return; }
              const scale = vw > 480 ? 480 / vw : 1;
              const cw = Math.max(1, Math.round(vw * scale));
              const ch = Math.max(1, Math.round(vh * scale));
              const canvas = element('canvas');
              canvas.width = cw;
              canvas.height = ch;
              const ctx = canvas.getContext('2d');
              if (!ctx) { finish(null); return; }
              ctx.drawImage(video, 0, 0, cw, ch);
              const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
              finish({
                dataUrl: dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : '',
                width: vw,
                height: vh,
                duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
              });
            } catch {
              finish(null);
            }
          };
          const timer = setTimeout(() => {
            if (video.readyState >= 2 && video.videoWidth > 0) capture();
            else finish(null);
          }, 4000);
          video.onerror = () => finish(null);
          video.onloadeddata = () => {
            const seekTarget = Number.isFinite(video.duration) && video.duration > 0.35
              ? Math.min(0.18, video.duration * 0.1)
              : 0;
            if (seekTarget > 0.02) {
              video.onseeked = capture;
              try { video.currentTime = seekTarget; } catch { capture(); }
            } else {
              capture();
            }
          };
          video.src = data.url;
        });
        if (frame?.dataUrl) {
          if (videoPosterCache.size >= MAX_POSTER_CACHE) {
            videoPosterCache.delete(videoPosterCache.keys().next().value);
          }
          videoPosterCache.set(item.path, frame);
          return frame;
        }
        return null;
      } finally {
        try { video.pause(); video.removeAttribute('src'); video.load(); } catch { }
        void readMedia({ release: data.ticket }).catch(() => {});
      }
    }

    function ensureCardSkeleton(target, item) {
      let mediaBox = target.querySelector?.('.ag-gal-media-box') || null;
      let meta = target.querySelector?.('.ag-gal-meta') || null;
      let caption = meta?.querySelector?.('small') || null;
      const extUpper = (item.name.split('.').pop() || 'VIDEO').toUpperCase();
      if (!mediaBox || !meta) {
        mediaBox = element('div');
        mediaBox.className = 'ag-gal-media-box';
        meta = element('div');
        meta.className = 'ag-gal-meta';
        const titleNode = element('bdi', item.name);
        caption = element('small', item.mediaKind === 'video' ? extUpper : t('common.loading'));
        meta.append(titleNode, caption);
        if (item.mediaKind === 'video') {
          const vBadge = element('div');
          vBadge.className = 'ag-gal-video-badge';
          const play = element('span', '▶');
          play.className = 'ag-gal-play-icon';
          play.setAttribute('aria-hidden', 'true');
          vBadge.append(play, element('small', t('media.videoCard') || t('media.preview')));
          mediaBox.append(vBadge);
          target.dataset.posterPending = 'true';
        } else {
          const image = element('img');
          image.alt = '';
          mediaBox.append(image);
          if (GIF_RE.test(item.name || '')) {
            const gifPill = element('span', 'GIF');
            gifPill.className = 'ag-gal-tier-pill';
            mediaBox.append(gifPill);
          }
        }
        target.replaceChildren(mediaBox, meta);
      }
      return { mediaBox, meta, caption, extUpper };
    }

    function loadThumbnail(target, item, onAspectKnown, hostNode = null) {
      const { mediaBox, caption, extUpper } = ensureCardSkeleton(target, item);

      if (item.mediaKind === 'video') {
        const applyPoster = (poster) => {
          if (!poster?.dataUrl) return;
          const img = element('img');
          img.className = 'ag-gal-poster';
          img.alt = '';
          img.src = poster.dataUrl;
          const overlay = element('div');
          overlay.className = 'ag-gal-video-overlay';
          const play = element('span', '▶');
          play.className = 'ag-gal-play-icon';
          play.setAttribute('aria-hidden', 'true');
          overlay.append(play);
          const tierPill = element('span', extUpper);
          tierPill.className = 'ag-gal-tier-pill';
          mediaBox.replaceChildren(img, overlay, tierPill);
          if (poster.duration > 0) {
            const dur = element('span', formatDuration(poster.duration));
            dur.className = 'ag-gal-dur-badge';
            mediaBox.append(dur);
          }
          target.dataset.thumbLoaded = 'true';
          delete target.dataset.thumbUnloaded;
          delete target.dataset.posterPending;
          if (poster.width > 0 && poster.height > 0) {
            if (caption) caption.textContent = poster.width + ' × ' + poster.height;
            const aspect = poster.width / poster.height;
            target.dataset.naturalAspect = aspect.toFixed(4);
            onAspectKnown?.(aspect);
          }
        };
        const cachedPoster = videoPosterCache.get(item.path);
        if (cachedPoster) {
          applyPoster(cachedPoster);
          return;
        }
        posterPending.set(target, async () => {
          const poster = await extractVideoPoster(item);
          if (!target.isConnected || !mediaBox.isConnected) return;
          if (poster?.dataUrl) applyPoster(poster);
        });
        pumpPosters();
        return;
      }

      let image = mediaBox.querySelector('img');
      if (!image) {
        image = element('img');
        image.alt = '';
        mediaBox.prepend(image);
      }
      const failed = () => { if (caption) caption.textContent = t('media.unavailable'); };
      image.onload = () => {
        target.dataset.thumbLoaded = 'true';
        delete target.dataset.thumbUnloaded;
        if (caption) caption.textContent = image.naturalWidth + ' × ' + image.naturalHeight;
        if (image.naturalHeight > 0) {
          const aspect = image.naturalWidth / image.naturalHeight;
          target.dataset.naturalAspect = aspect.toFixed(4);
          if (aspect >= 2.2) target.dataset.aspect = 'wide';
          else if (aspect < 0.85) target.dataset.aspect = 'portrait';
          else target.dataset.aspect = 'landscape';
          onAspectKnown?.(aspect);
        }
      };
      image.onerror = failed;
      const cid = resolveMediaConversationId(hostNode || target, item.conversationId, probeCtx.getConversationId);
      if (cid && !item.conversationId) item.conversationId = cid;
      const thumbKey = getThumbCacheKey(item.path, cid);
      const cached = readThumbCache(thumbCache, thumbKey);
      if (cached) {
        if (image.getAttribute('src') !== cached) image.src = cached;
        else if (image.complete && image.naturalHeight > 0) {
          target.dataset.thumbLoaded = 'true';
          delete target.dataset.thumbUnloaded;
        }
        return;
      }
      pending.set(target, async () => {
        let data = null;
        const remoteFirst = isRemoteControlConversationId(cid) && IMAGE.test(item.name || item.path);
        if (remoteFirst) {
          data = await readRemoteImage(item.path, cid).catch(() => null);
          if (!data?.ok && data?.reason !== 'unsupported_type' && data?.reason !== 'too_large' && typeof readMedia === 'function') {
            const localFallback = await readMedia({ path: item.path }).catch(() => null);
            if (localFallback?.ok) data = localFallback;
          }
        } else {
          data = typeof readMedia === 'function' ? await readMedia({ path: item.path }).catch(() => null) : null;
          if (!data?.ok && !isPermanentDiskError(data) && cid && isUsableConversationId(cid, false) && IMAGE.test(item.name || item.path)
            && (isCrossOsPathForViewer(item.path) || data?.reason === 'invalid_path' || data?.reason === 'file_not_found')) {
            const remoteData = await readRemoteImage(item.path, cid).catch(() => null);
            if (remoteData?.ok || remoteData?.reason === 'unsupported_type' || remoteData?.reason === 'too_large') {
              data = remoteData;
            }
          }
        }
        if (!image.isConnected || !target.isConnected) return;
        const src = imageSource(data);
        if (src) {
          writeThumbCache(thumbCache, thumbKey, src);
          if (target.dataset.thumbUnloaded === 'true') return;
          image.src = src;
        } else if (caption) caption.textContent = reasonMessage(t, data);
      });
      pump();
    }

    function clearThumbnail(target, forceUnload = false) {
      pending.delete(target);
      posterPending.delete(target);
      if (target.dataset?.mediaKind === 'video') {

        if (!target.querySelector('img.ag-gal-poster')) target.dataset.posterPending = 'true';
        return;
      }

      const totalCount = Number(target.dataset?.gallerySize || 0);
      if (!forceUnload && totalCount <= LARGE_GALLERY_OFFSCREEN_THRESHOLD) {
        return;
      }
      const mediaBox = target.querySelector?.('.ag-gal-media-box');
      if (mediaBox && typeof mediaBox.getBoundingClientRect === 'function') {
        const curH = Math.round(mediaBox.getBoundingClientRect().height || 0);
        if (curH > 40) target.style.setProperty('--ag-gal-box-h', curH + 'px');
      }
      const img = target.querySelector?.('img');
      if (img && img.hasAttribute('src')) {
        img.removeAttribute('src');
        target.dataset.thumbUnloaded = 'true';
      }
    }

    function layoutForCount(count) {
      if (count <= 1) return 'single';
      if (count === 2) return 'pair';
      if (count === 3) return 'bento';
      return 'grid';
    }

    function scheduleRelayoutAllGalleries() {
      if (typeof document !== 'undefined' && document.hidden) {
        deferredHiddenRelayout = true;
        return;
      }
      if (relayoutAllRaf != null || !galleries.size) return;
      const runAll = () => {
        relayoutAllRaf = null;
        if (typeof document !== 'undefined' && document.hidden) {
          deferredHiddenRelayout = true;
          return;
        }
        for (const rec of galleries.values()) {
          if (rec.host?.isConnected) rec.relayout();
        }
      };
      if (typeof requestAnimationFrame === 'function') relayoutAllRaf = requestAnimationFrame(runAll);
      else relayoutAllRaf = setTimeout(runAll, 16);
    }

    const handleWindowResize = () => scheduleRelayoutAllGalleries();
    const handleHostThemePaletteChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        deferredHiddenTheme = true;
        return;
      }
      setTheme();
    };
    let observerPausedForHidden = false;
    const BODY_OBSERVER_OPTS = {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['href', 'data-uri', 'data-file-path', 'data-local-path', 'src', 'title']
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (observer && !observerPausedForHidden) {
          try { observer.disconnect(); } catch { }
          observerPausedForHidden = true;
          deferredHiddenScan = true;
        }
        return;
      }
      if (observer && observerPausedForHidden && document.body) {
        observerPausedForHidden = false;
        try { observer.observe(document.body, BODY_OBSERVER_OPTS); } catch { }
      }
      if (deferredHiddenTheme) {
        deferredHiddenTheme = false;
        setTheme();
      }
      if (deferredHiddenScan) {
        deferredHiddenScan = false;
        scan();
      }
      if (deferredHiddenRelayout) {
        deferredHiddenRelayout = false;
        const nextCss = readLiveMaxConvWidthCss();
        if (nextCss !== lastObservedMaxConvWidthCss) lastObservedMaxConvWidthCss = nextCss;
        scheduleRelayoutAllGalleries();
      }
    };

    function observeSharedAncestor(el) {
      if (!el || el === document.body) return false;
      const ro = ensureGalleryResizeObserver();
      if (!ro) return false;
      const prev = observedAncestorRefs.get(el) || 0;
      observedAncestorRefs.set(el, prev + 1);
      if (prev === 0) {
        try { ro.observe(el); } catch { }
      }
      return true;
    }

    function unobserveSharedAncestor(el) {
      if (!el) return;
      const prev = observedAncestorRefs.get(el) || 0;
      if (prev <= 1) {
        observedAncestorRefs.delete(el);
        try { galleryResizeObserver?.unobserve?.(el); } catch { }
      } else {
        observedAncestorRefs.set(el, prev - 1);
      }
    }

    let frameMeasureCache = null;
    let frameCacheClearScheduled = false;

    function invalidateFrameMeasureCache() {
      frameMeasureCache = null;
      frameCacheClearScheduled = false;
    }

    function getFrameMeasureCache() {
      if (!frameMeasureCache) {
        frameMeasureCache = {
          rootStyle: null,
          viewportLocked: undefined,
          innerWidths: new WeakMap(),
          scrollRoots: new WeakMap()
        };
      }
      if (!frameCacheClearScheduled) {
        frameCacheClearScheduled = true;
        Promise.resolve().then(() => {
          frameMeasureCache = null;
          frameCacheClearScheduled = false;
        });
      }
      return frameMeasureCache;
    }

    function readRootStyleCached(forceFresh = false) {
      const cache = getFrameMeasureCache();
      if (!forceFresh && cache.rootStyle) return cache.rootStyle;
      let rootFontPx = 16;
      let cssMaxVar = '';
      try {
        if (typeof document !== 'undefined' && document.documentElement && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          const cs = window.getComputedStyle(document.documentElement);
          const fsPx = parseFloat(cs.fontSize);
          if (Number.isFinite(fsPx) && fsPx >= 10 && fsPx <= 32) rootFontPx = fsPx;
          cssMaxVar = String(cs.getPropertyValue('--max-conversation-width') || '').trim();
        }
      } catch { }
      cache.rootStyle = { rootFontPx, cssMaxVar };
      return cache.rootStyle;
    }

    function readLiveMaxConvWidthCss(forceFresh = false) {
      return readRootStyleCached(forceFresh).cssMaxVar;
    }

    let styleCheckRaf = null;
    function scheduleLiveMaxConvWidthCheck(records) {
      if (!galleries.size) return;
      if (typeof document !== 'undefined' && document.hidden) {
        deferredHiddenRelayout = true;
        return;
      }
      if (Array.isArray(records) && records.length) {
        const hasStyleChange = records.some(r => {
          if (r.type === 'attributes') return true;
          if (r.type === 'characterData') {
            const pEl = r.target?.parentElement;
            if (!pEl || pEl.tagName !== 'STYLE') return false;
            return !isPluginOwnStyleNode(pEl);
          }
          if (r.target?.tagName === 'STYLE') {
            return !isPluginOwnStyleNode(r.target);
          }
          const touchesHostStyle = list => Array.from(list || []).some(n => (
            n?.nodeType === 1 && (n.tagName === 'STYLE' || n.tagName === 'LINK') && !isPluginOwnStyleNode(n)
          ));
          return touchesHostStyle(r.addedNodes) || touchesHostStyle(r.removedNodes);
        });
        if (!hasStyleChange) return;
      }
      if (styleCheckRaf != null) return;
      const run = () => {
        styleCheckRaf = null;
        if (!galleries.size) return;
        if (typeof document !== 'undefined' && document.hidden) {
          deferredHiddenRelayout = true;
          return;
        }
        invalidateFrameMeasureCache();
        const next = readLiveMaxConvWidthCss(true);
        if (next !== lastObservedMaxConvWidthCss) {
          lastObservedMaxConvWidthCss = next;
          scheduleRelayoutAllGalleries();
        }
      };
      if (typeof requestAnimationFrame === 'function') styleCheckRaf = requestAnimationFrame(run);
      else styleCheckRaf = setTimeout(run, 16);
    }

    function ensureGalleryResizeObserver() {
      if (galleryResizeObserver || typeof ResizeObserver !== 'function') return galleryResizeObserver;
      galleryResizeObserver = new ResizeObserver(entries => {
        if (typeof document !== 'undefined' && document.hidden) {
          deferredHiddenRelayout = true;
          return;
        }
        let globalChanged = false;
        for (const entry of entries) {
          if (galleryByHost.has(entry.target)) dirtyResizeHosts.add(entry.target);
          else globalChanged = true;
        }
        if (globalChanged) {
          dirtyResizeHosts.clear();
          scheduleRelayoutAllGalleries();
          return;
        }
        if (resizeRaf != null) return;
        const flush = () => {
          resizeRaf = null;
          if (typeof document !== 'undefined' && document.hidden) {
            dirtyResizeHosts.clear();
            deferredHiddenRelayout = true;
            return;
          }
          const batch = Array.from(dirtyResizeHosts);
          dirtyResizeHosts.clear();
          for (const h of batch) {
            const rec = galleryByHost.get(h);
            if (rec && h.isConnected) rec.relayout();
          }
        };
        if (typeof requestAnimationFrame === 'function') resizeRaf = requestAnimationFrame(flush);
        else resizeRaf = setTimeout(flush, 16);
      });
      return galleryResizeObserver;
    }

    function measureAvailablePanelWidth(hostNode) {
      const configured = conversationWidthPreset || normalizeConversationWidthPreset(options.getConversationWidth?.());
      const cache = getFrameMeasureCache();
      const spec = resolveHostConversationWidthSpec(configured, document, window, readRootStyleCached());
      const readInnerWidth = el => {
        if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
        if (cache.innerWidths.has(el)) return cache.innerWidths.get(el);
        const rectW = el.getBoundingClientRect().width || 0;
        let out = rectW;
        if (rectW <= 40) {
          out = 0;
        } else {
          try {
            if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
              const cs = window.getComputedStyle(el);
              const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
              if (rectW - pad > 40) out = rectW - pad;
            }
          } catch { }
        }
        cache.innerWidths.set(el, out);
        return out;
      };
      const hostW = hostNode.getBoundingClientRect?.().width || 0;
      const parentW = readInnerWidth(hostNode.parentElement);
      const msgCol = hostNode.closest?.('[data-markdown-root],.prose,[data-testid="agent-response"],[data-testid="assistant-message"]');
      const msgColW = msgCol && msgCol !== hostNode.parentElement ? readInnerWidth(msgCol) : 0;
      const convView = hostNode.closest?.('[data-testid="conversation-view"]');
      const convViewW = convView ? readInnerWidth(convView) : 0;

      const measuredCandidates = [hostW, parentW, msgColW, convViewW].filter(v => v > 40);
      let effectiveW = measuredCandidates.length ? Math.min(...measuredCandidates) : 0;

      if (Number.isFinite(spec.capPx) && spec.capPx > 40) {
        const netCap = Math.max(240, spec.capPx - 48);
        if (effectiveW <= 40) effectiveW = netCap;
        else if (spec.hasExplicitCap && effectiveW > spec.capPx + 4) effectiveW = netCap;
      }
      if (effectiveW <= 40) {
        const vw = (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 40)
          ? Math.max(280, window.innerWidth - 96)
          : 720;
        effectiveW = Number.isFinite(spec.capPx) ? Math.min(vw, Math.max(240, spec.capPx - 48)) : vw;
      }
      return { width: Math.round(effectiveW), tier: spec.tier, capPx: spec.capPx };
    }

    function findScrollRoot(node) {
      if (!node || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return null;
      const cache = getFrameMeasureCache();
      if (cache.scrollRoots.has(node)) return cache.scrollRoots.get(node);
      let cur = node.parentElement;
      let firstScrollableCandidate = null;
      let found = null;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (cache.scrollRoots.has(cur)) {
          found = cache.scrollRoots.get(cur);
          break;
        }
        try {
          const cs = window.getComputedStyle(cur);
          const oy = cs?.overflowY || cs?.overflow || '';
          if (/(?:auto|scroll|overlay)/.test(oy)) {
            if (!firstScrollableCandidate) firstScrollableCandidate = cur;
            if (cur.clientHeight > 0 && cur.scrollHeight > cur.clientHeight + 2) {
              found = cur;
              break;
            }
          }
        } catch { }
        cur = cur.parentElement;
      }
      const result = found || firstScrollableCandidate;
      cache.scrollRoots.set(node, result);
      return result;
    }

    function createVisibilityObserver(rootEl) {
      if (typeof IntersectionObserver !== 'function') return null;
      try {
        return new IntersectionObserver(changes => {
          for (const { target, isIntersecting } of changes) {
            if (!target.isConnected) continue;
            if (!isIntersecting) clearThumbnail(target);
            else if (
              target.dataset.thumbLoaded !== 'true'
              || target.dataset.thumbUnloaded === 'true'
              || target.dataset.posterPending === 'true'
            ) {
              target.showThumbnail();
            }
          }
        }, { root: rootEl || null, rootMargin: rootEl ? '1200px 0px' : '1800px 0px' });
      } catch {
        return visible;
      }
    }

    function isViewportScrollLocked() {
      if (typeof document === 'undefined' || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false;
      const cache = getFrameMeasureCache();
      if (cache.viewportLocked !== undefined) return cache.viewportLocked;
      let locked = false;
      try {
        const bodyOy = document.body ? window.getComputedStyle(document.body).overflowY : '';
        const htmlOy = document.documentElement ? window.getComputedStyle(document.documentElement).overflowY : '';
        locked = bodyOy === 'hidden' && (htmlOy === 'hidden' || htmlOy === 'clip');
      } catch {
        locked = false;
      }
      cache.viewportLocked = locked;
      return locked;
    }

    function pruneDisconnectedScrollRootObservers() {
      for (const [el, obs] of scrollRootObservers.entries()) {
        if (!el || el.isConnected === false) {
          try { obs.disconnect(); } catch { }
          scrollRootObservers.delete(el);
        }
      }
    }

    function getObserverForHost(hostNode) {
      if (typeof IntersectionObserver !== 'function') return null;
      pruneDisconnectedScrollRootObservers();
      const rootEl = findScrollRoot(hostNode);
      if (!rootEl) {

        if (isViewportScrollLocked()) return null;
        return visible;
      }
      let obs = scrollRootObservers.get(rootEl);
      if (!obs) {
        obs = createVisibilityObserver(rootEl);
        if (obs) scrollRootObservers.set(rootEl, obs);
      }
      return obs || visible;
    }

    function observeCardVisibility(target, hostNode) {
      const obs = getObserverForHost(hostNode);
      if (!obs) {
        target.showThumbnail();
        return;
      }
      targetObserverMap.set(target, obs);
      obs.observe(target);
    }

    function unobserveCardVisibility(target) {
      const obs = targetObserverMap.get(target) || visible;
      targetObserverMap.delete(target);
      try { obs?.unobserve?.(target); } catch { }
    }

    function readElementStyleSafe(el) {
      try {
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
          return window.getComputedStyle(el);
        }
      } catch { }
      return null;
    }

    function isVerticalGalleryContainer(el, cs) {
      if (!el || el.nodeType !== 1) return false;
      if (INLINE_OR_CONTROL_TAGS.has(el.tagName)) return false;
      const role = el.getAttribute?.('role');
      if (role && INTERACTIVE_ROW_ROLES.has(role)) return false;
      const style = cs !== undefined ? cs : readElementStyleSafe(el);
      const cls = typeof el.className === 'string' ? el.className : '';
      if (style) {
        if (style.whiteSpace === 'nowrap') return false;
        if ((style.overflowX === 'hidden' || style.overflowX === 'clip') && style.textOverflow === 'ellipsis') return false;
        if (style.display === 'flex' && (style.flexDirection === 'column' || style.flexDirection === 'column-reverse')) {
          return true;
        }
      }
      if (cls && FLEX_COL_CLASS_RE.test(cls) && !UNSAFE_GALLERY_CLASS_RE.test(cls)) {
        return true;
      }
      return false;
    }

    function isUnsafeGalleryParent(el, cs) {
      if (!el || el.nodeType !== 1) return false;
      if (INLINE_OR_CONTROL_TAGS.has(el.tagName)) return true;
      const role = el.getAttribute?.('role');
      if (role && INTERACTIVE_ROW_ROLES.has(role)) return true;

      const style = cs !== undefined ? cs : readElementStyleSafe(el);
      if (style) {
        const disp = style.display || '';
        if (disp === 'inline' || disp === 'inline-block' || disp === 'inline-flex' || disp === 'inline-grid' || disp === 'inline-table') {
          return true;
        }
        if (disp === 'flex') {
          const dir = style.flexDirection || 'row';
          if (dir !== 'column' && dir !== 'column-reverse') return true;
        }
        if (style.whiteSpace === 'nowrap') return true;
        if ((style.overflowX === 'hidden' || style.overflowX === 'clip') && style.textOverflow === 'ellipsis') {
          return true;
        }
      }

      const cls = typeof el.className === 'string' ? el.className : '';
      if (cls) {
        const isExplicitFlexCol = Boolean(style && style.display === 'flex' && (style.flexDirection === 'column' || style.flexDirection === 'column-reverse'));
        if (UNSAFE_GALLERY_CLASS_RE.test(cls)) return true;
        if (!isExplicitFlexCol && FLEX_CLASS_RE.test(cls) && !FLEX_COL_CLASS_RE.test(cls)) return true;
      }
      return false;
    }

    function resolveGalleryBlock(node) {
      if (!node || node.nodeType !== 1) return null;
      const assistant = node.closest?.(ASSISTANT) || null;
      const directBlock = node.closest?.('p,li') || null;
      if (directBlock && (!assistant || assistant.contains(directBlock))) {
        return directBlock;
      }

      let anchor = node;
      let cur = node.parentElement;
      for (let hop = 0; cur && hop < GALLERY_BLOCK_MAX_HOPS; hop += 1) {
        if (cur === document.body || cur === document.documentElement) break;
        if (assistant && !assistant.contains(cur)) break;
        if (cur.matches?.(GALLERY_BLOCK_STOP)) break;
        const cs = readElementStyleSafe(cur);
        if (isVerticalGalleryContainer(cur, cs)) break;
        if (isUnsafeGalleryParent(cur, cs)) {
          anchor = cur;
        }
        cur = cur.parentElement;
      }
      return anchor;
    }

    function mountGallery(block, items) {
      const host = element('div');
      host.dataset.agMediaGallery = '';
      host.dir = lang === 'ar' ? 'rtl' : 'ltr';
      host.addEventListener('click', ev => { ev.stopPropagation(); });
      syncGalleryTheme(host);
      applyHostLiteModeAttr(host, isLiteModeActive());
      const root = mountShadow(host, galleryCss);
      const details = element('details');
      details.open = mode === 'expanded';
      const summaryLabel = t('media.gallery') + ' · ' + items.length;
      const summary = element('summary');
      summary.title = summaryLabel;
      summary.setAttribute('aria-label', summaryLabel);
      summary.setAttribute('data-count', String(items.length));
      const isVideoOnly = items.length > 0 && items.every(it => Boolean(it && (it.mediaKind === 'video' || PLAYABLE_VIDEO.test(it.name || it.path || ''))));
      const ico = element('span');
      ico.className = 'ag-gal-ico';
      ico.setAttribute('data-kind', isVideoOnly ? 'video' : 'image');
      ico.setAttribute('aria-hidden', 'true');
      summary.append(ico);
      if (items.length > 1) {
        const cnt = element('span', String(items.length));
        cnt.className = 'ag-gal-cnt';
        summary.append(cnt);
      }
      const chev = element('span');
      chev.className = 'ag-gal-chev';
      chev.setAttribute('aria-hidden', 'true');
      summary.append(chev);
      summary.addEventListener('click', ev => { ev.stopPropagation(); });
      const strip = element('section');
      strip.className = 'ag-gallery-grid';
      strip.dataset.layout = layoutForCount(items.length);
      details.append(summary, strip);
      root.append(details);
      const artifactCard = block.closest?.('[data-testid="artifact-card"]');
      if (artifactCard) artifactCard.after(host);
      else if (block.matches('li') && !isUnsafeGalleryParent(block)) block.append(host);
      else block.after(host);

      const targets = new Map();
      const cardList = [];
      const aspectByIndex = new Map();
      let expandedAll = false;
      let lastLayoutWidth = null;
      let lastLayoutCount = -1;
      let lastLayoutTier = '';
      let lastAspectSig = '';
      let lastMasonrySig = '';
      let lockedMasonryCols = 0;
      let lockedMasonryCardCols = null;

      function measureContainerWidth() {
        return measureAvailablePanelWidth(host);
      }

      function computeAspectSig(aspects) {
        let out = '';
        for (let i = 0; i < aspects.length; i++) {
          const a = aspects[i];
          out += (a == null ? '_' : a.toFixed(2)) + ',';
        }
        return out;
      }

      function restoreCardsToStripDirect() {
        const masonryRow = strip.querySelector('.ag-gal-masonry-row');
        if (!masonryRow) return;
        const moreEl = strip.querySelector('[data-expand-more]');
        for (const entry of cardList) {
          if (entry.target.parentElement !== strip) {
            if (moreEl && moreEl.parentElement === strip) strip.insertBefore(entry.target, moreEl);
            else strip.append(entry.target);
          }
        }
        masonryRow.remove();
        lastMasonrySig = '';
        lockedMasonryCols = 0;
        lockedMasonryCardCols = null;
      }

      function relayout(force = false) {
        if (!details.open || !cardList.length) return;
        const visibleItems = cardList.map(c => c.item);
        const aspects = cardList.map((_, i) => aspectByIndex.get(i) ?? null);
        const measured = measureContainerWidth();
        const width = measured.width;
        const aspectSig = computeAspectSig(aspects);
        if (
          !force
          && lastLayoutCount === cardList.length
          && lastLayoutWidth != null
          && Math.abs(width - lastLayoutWidth) < 4
          && lastLayoutTier === measured.tier
          && lastAspectSig === aspectSig
        ) {
          return;
        }
        lastLayoutWidth = width;
        lastLayoutCount = cardList.length;
        lastLayoutTier = measured.tier;
        lastAspectSig = aspectSig;

        const plan = planGalleryLayout(visibleItems, width, aspects);
        strip.dataset.layout = layoutForCount(items.length);
        strip.dataset.planMode = plan.mode;
        strip.dataset.widthTier = measured.tier;
        strip.dataset.measuredWidth = String(width);
        if (plan.stacked) strip.dataset.pairStacked = 'true';
        else delete strip.dataset.pairStacked;

        const gap = 10;
        if (plan.mode === 'masonry' && plan.masonryCols >= 2) {
          strip.dataset.masonry = 'true';
          strip.style.setProperty('--ag-gal-masonry-cols', String(plan.masonryCols));
          const colW = Math.max(120, (width - gap * Math.max(0, plan.masonryCols - 1)) / plan.masonryCols);
          let masonryRow = strip.querySelector('.ag-gal-masonry-row');
          const { columns, boxHeights } = assignMasonryColumns(cardList.length, aspects, plan.masonryCols, colW);

          if (masonryRow && lockedMasonryCols === plan.masonryCols && Array.isArray(lockedMasonryCardCols)) {
            const existingCols = Array.from(masonryRow.children).filter(c => c.classList?.contains('ag-gal-masonry-col'));
            if (existingCols.length === plan.masonryCols) {
              if (cardList.length > lockedMasonryCardCols.length) {
                const colH = new Array(plan.masonryCols).fill(0);
                for (let i = 0; i < lockedMasonryCardCols.length; i++) {
                  const c = lockedMasonryCardCols[i];
                  if (c >= 0 && c < plan.masonryCols) colH[c] += (boxHeights[i] || 220) + 46;
                }
                for (let i = lockedMasonryCardCols.length; i < cardList.length; i++) {
                  let best = 0;
                  for (let c = 1; c < plan.masonryCols; c++) {
                    if (colH[c] < colH[best]) best = c;
                  }
                  lockedMasonryCardCols.push(best);
                  colH[best] += (boxHeights[i] || 220) + 46;
                  const entry = cardList[i];
                  if (entry && entry.target.parentElement !== existingCols[best]) existingCols[best].append(entry.target);
                }
              }
            } else {
              masonryRow = null;
            }
          } else {
            masonryRow = masonryRow || null;
          }

          if (!masonryRow || lockedMasonryCols !== plan.masonryCols || !Array.isArray(lockedMasonryCardCols) || lockedMasonryCardCols.length !== cardList.length) {
            const masonrySig = plan.masonryCols + ':' + columns.map(col => col.join(',')).join('|');
            if (!masonryRow) {
              masonryRow = element('div');
              masonryRow.className = 'ag-gal-masonry-row';
              const moreEl = strip.querySelector('[data-expand-more]');
              if (moreEl && moreEl.parentElement === strip) strip.insertBefore(masonryRow, moreEl);
              else strip.prepend(masonryRow);
            }
            const colEls = [];
            const cardColMap = new Array(cardList.length).fill(0);
            for (let c = 0; c < columns.length; c++) {
              const colEl = element('div');
              colEl.className = 'ag-gal-masonry-col';
              colEl.dataset.masonryCol = String(c);
              for (const idx of columns[c]) {
                cardColMap[idx] = c;
                const entry = cardList[idx];
                if (entry) colEl.append(entry.target);
              }
              colEls.push(colEl);
            }
            masonryRow.replaceChildren(...colEls);
            lastMasonrySig = masonrySig;
            lockedMasonryCols = plan.masonryCols;
            lockedMasonryCardCols = cardColMap;
          }

          for (let i = 0; i < cardList.length; i++) {
            const entry = cardList[i];
            if (!entry) continue;
            entry.target.style.removeProperty('--ag-gal-span');
            entry.target.style.removeProperty('order');
            entry.target.dataset.rowCols = String(plan.masonryCols);
            const nextH = boxHeights[i] + 'px';
            if (entry.target.style.getPropertyValue('--ag-gal-box-h') !== nextH) {
              entry.target.style.setProperty('--ag-gal-box-h', nextH);
            }
          }
          return;
        }

        restoreCardsToStripDirect();
        delete strip.dataset.masonry;
        strip.style.removeProperty('--ag-gal-masonry-cols');
        const wideScale = width >= 960 ? 1.18 : (width >= 760 ? 1.06 : 1);
        let visualOrder = 0;
        for (const row of plan.rows) {
          const rowCols = row[0]?.rowCols || 1;
          const isPortraitRow = row[0]?.orientation === 'portrait';
          const colW = Math.max(96, (width - gap * Math.max(0, rowCols - 1)) / rowCols);
          const minH = rowCols === 1 ? 140 : (rowCols === 2 ? 140 : (isPortraitRow ? 150 : 118));
          const baseMaxH = rowCols === 1
            ? Math.min(480, Math.max(300, Math.round(width * 0.56)))
            : (rowCols === 2
              ? Math.round(268 * wideScale)
              : (rowCols === 3
                ? Math.round((isPortraitRow ? 260 : 218) * wideScale)
                : Math.round((isPortraitRow ? 248 : 188) * wideScale)));
          const maxH = Math.min(480, baseMaxH);
          const heights = [];
          for (const cell of row) {
            const a = aspects[cell.index];
            if (a && a > 0) {
              heights.push(Math.max(minH, Math.min(maxH, Math.round(colW / a))));
            }
          }
          let rowH;
          if (heights.length) {
            heights.sort((x, y) => x - y);
            rowH = heights[Math.floor(heights.length / 2)];
          } else {
            rowH = rowCols === 1 ? Math.round(240 * wideScale) : (rowCols === 2 ? Math.round(196 * wideScale) : (rowCols === 3 ? 168 : 152));
          }
          for (const cell of row) {
            const entry = cardList[cell.index];
            if (!entry) continue;
            entry.target.style.setProperty('--ag-gal-span', String(cell.span));
            const nextH = rowH + 'px';
            if (entry.target.style.getPropertyValue('--ag-gal-box-h') !== nextH) {
              entry.target.style.setProperty('--ag-gal-box-h', nextH);
            }
            entry.target.style.order = String(visualOrder++);
            entry.target.dataset.rowCols = String(rowCols);
          }
        }
        const moreEl = strip.querySelector('[data-expand-more]');
        if (moreEl) moreEl.style.order = '9999';
      }

      function clear() {
        for (const target of targets.keys()) {
          unobserveCardVisibility(target);
          clearThumbnail(target, true);
        }
        targets.clear();
        cardList.length = 0;
        aspectByIndex.clear();
        lastLayoutWidth = null;
        lastLayoutCount = -1;
        lastAspectSig = '';
        lastMasonrySig = '';
        lockedMasonryCols = 0;
        lockedMasonryCardCols = null;
        strip.replaceChildren();
      }

      function appendItemCard(item) {
        const cardIndex = cardList.length;
        const target = button('preview', item.name, '');
        target.className = 'ag-gal-card';
        target.dataset.mediaKind = item.mediaKind;
        target.dataset.tier = isDynamicMediaItem(item) ? '1' : '2';
        target.dataset.gallerySize = String(items.length);
        target.style.setProperty('--ag-gal-box-h', '196px');
        target.onclick = ev => {
          ev?.preventDefault?.();
          ev?.stopPropagation?.();
          const liveCid = resolveMediaConversationId(host, item.conversationId, probeCtx.getConversationId);
          const openItem = liveCid && !item.conversationId ? { ...item, conversationId: liveCid } : item;
          if (lightboxEnabled) open([openItem], 0, target, true);
          else if (item.path && typeof options.openFile === 'function') void options.openFile(item.path, 'default');
          else if (item.path && typeof options.revealFile === 'function') void options.revealFile(item.path);
        };
        ensureCardSkeleton(target, item);
        target.showThumbnail = () => {
          delete target.dataset.posterPending;
          loadThumbnail(target, item, (aspect) => {
            const prevAspect = aspectByIndex.get(cardIndex);
            if (prevAspect != null && Math.abs(aspect - prevAspect) <= 0.02) return;
            aspectByIndex.set(cardIndex, aspect);
            relayout();
          }, host);
        };
        targets.set(target, item);
        cardList.push({ target, item });
        strip.append(target);
        observeCardVisibility(target, host);
      }

      function sync() {
        if (!details.open) { clear(); return; }
        if (targets.size || !host.isConnected) return;
        const limit = expandedAll ? items.length : Math.min(items.length, GALLERY_INITIAL_VISIBLE);
        for (let i = 0; i < limit; i++) appendItemCard(items[i]);
        if (!expandedAll && items.length > GALLERY_INITIAL_VISIBLE) {
          const rest = items.length - GALLERY_INITIAL_VISIBLE;
          const more = element('div', (t('media.showMore') || '+{n}').replace('{n}', String(rest)));
          more.className = 'ag-gal-more';
          more.setAttribute('role', 'button');
          more.tabIndex = 0;
          more.dataset.expandMore = 'true';
          const expand = (ev) => {
            ev?.preventDefault?.();
            ev?.stopPropagation?.();
            expandedAll = true;
            more.remove();
            for (let i = GALLERY_INITIAL_VISIBLE; i < items.length; i++) appendItemCard(items[i]);
            relayout(true);
          };
          more.onclick = expand;
          more.onkeydown = ev => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); expand(); }
          };
          strip.append(more);
        }
        relayout(true);
      }
      details.ontoggle = sync;
      sync();
      const observedAncestors = [];
      const ro = ensureGalleryResizeObserver();
      if (ro) {
        ro.observe(host);
        const parentEl = host.parentElement;
        if (parentEl && observeSharedAncestor(parentEl)) observedAncestors.push(parentEl);
        const convEl = host.closest?.('[data-testid="conversation-view"]');
        if (convEl && convEl !== parentEl && observeSharedAncestor(convEl)) observedAncestors.push(convEl);
      }
      const record = {
        host, items, relayout, dispose() {
          details.ontoggle = null;
          galleryResizeObserver?.unobserve?.(host);
          for (const anc of observedAncestors) unobserveSharedAncestor(anc);
          dirtyResizeHosts.delete(host);
          galleryByHost.delete(host);
          clear();
          host.remove();
          galleries.delete(block);
        }
      };
      galleries.set(block, record);
      galleryByHost.set(host, record);
    }

    function syncBlock(block) {
      if (!block) return;
      const previous = galleries.get(block);
      const items = [];
      const seen = new Set();
      if (block.isConnected && mode !== 'off' && block.closest(ASSISTANT) && !block.closest(USER)) {
        const blockCid = resolveMediaConversationId(block, '', probeCtx.getConversationId);
        for (const link of [block, ...block.querySelectorAll(INLINE)]) {
          if (!link.matches(INLINE) || resolveGalleryBlock(link) !== block) continue;
          const item = link.tagName === 'IMG' ? assistantImage(link) : itemForLink(link, true);
          if (!item || seen.has(item.path)) continue;
          if (link.tagName === 'IMG' ? !IMAGE.test(item.name) : (!IMAGE.test(item.name) && !PLAYABLE_VIDEO.test(item.name))) continue;
          const linkCid = resolveMediaConversationId(link, blockCid, probeCtx.getConversationId);
          if (isRemoteControlConversationId(linkCid) && item.mediaKind === 'video') continue;
          if (linkCid) item.conversationId = linkCid;
          seen.add(item.path);
          items.push(item);
        }
      }
      if (previous?.host.isConnected && previous.items.length === items.length
        && previous.items.every((item, i) => item.path === items[i].path && (item.conversationId || '') === (items[i].conversationId || ''))) return;
      previous?.dispose();
      if (items.length) mountGallery(block, items);
    }

    function previewOwner(node) {
      return node.closest(PREVIEW_PANEL) || node.closest(PREVIEW_HEADER);
    }

    function headerItem(bar) {
      if (!bar || bar.closest(IGNORE)) return null;
      const target = options.extractPreviewHeaderTarget?.(bar);
      if (target) return localItem(target.rawUri);
      for (const node of [bar, ...bar.querySelectorAll(LINK + ',[title]')]) {
        if (node.closest(IGNORE)) continue;
        if (node.hasAttribute('href') && !node.matches(LINK)) continue;
        const item = itemForLink(node) || localItem(node.getAttribute('title'));
        if (item) return item;
      }
      return null;
    }

    function syncPreview(panel) {
      const bar = panel.matches(PREVIEW_HEADER) ? panel : panel.querySelector(TOOLBAR);
      const item = lightboxEnabled
        ? (itemForLink(panel) || headerItem(bar) || itemForLink(panel.querySelector(LINK))
          || localItem(panel.querySelector('img,video')?.getAttribute('src'), true))
        : null;
      const prev = toolbars.get(panel);
      if (prev?.isConnected && prev.parentElement === bar && prev.dataset.mediaPath === item?.path) return;
      prev?.remove();
      toolbars.delete(panel);
      if (!lightboxEnabled || !panel.isConnected || panel.closest(IGNORE) || !item || !bar || bar.closest(IGNORE)) return;
      const launch = button('preview', t('media.preview'));
      launch.dataset.agMediaPreview = '';
      markOwned(launch);
      launch.dataset.mediaPath = item.path;
      launch.style.cssText = 'font:inherit;color:inherit;border:1px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:7px;padding:3px 9px;cursor:pointer;background:color-mix(in srgb,currentColor 6%,transparent)';
      launch.onclick = ev => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        previewFile(item.path, launch);
      };
      bar.append(launch);
      toolbars.set(panel, launch);
    }

    function scan(records) {
      if (!records) {
        indexAttachmentThumbsInSubtree(document.body);
      } else {
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (rec.type === 'attributes' && rec.attributeName === 'src' && rec.target?.tagName === 'IMG') {
            indexAttachmentThumbImg(rec.target);
          } else if (rec.addedNodes?.length) {
            for (let j = 0; j < rec.addedNodes.length; j++) {
              indexAttachmentThumbsInSubtree(rec.addedNodes[j]);
            }
          }
        }
      }
      if (!canReadFiles()) {
        if (galleries.size || toolbars.size) clear();
        return;
      }
      const blocks = new Set();
      const panels = new Set();
      let removed = false;
      function addBlock(target) {
        const resolved = resolveGalleryBlock(target);
        if (resolved) blocks.add(resolved);
      }
      function add(node) {
        if (node.nodeType !== 1 || node.closest(IGNORE)) return;
        const panel = previewOwner(node);
        if (panel) panels.add(panel);
        if (mode !== 'off' && node.matches(INLINE)) addBlock(node);
        if (node.childElementCount > 0) {
          for (const child of node.querySelectorAll(mode === 'off' ? PREVIEW : PREVIEW + ',' + INLINE)) {
            if (child.matches(PREVIEW)) panels.add(previewOwner(child));
            else addBlock(child);
          }
        }
      }
      if (!records) add(document.body);
      else for (const record of records) {
        const node = record.target;
        if (node.nodeType !== 1 || node.closest(IGNORE)) continue;
        if (record.type === 'attributes') {
          const panel = previewOwner(node);
          if (panel) panels.add(panel);
          if (record.attributeName === 'title') continue;
          if (mode !== 'off' && (record.attributeName !== 'src' || (node.tagName === 'IMG' && node.closest(ASSISTANT)))) {
            addBlock(node);
          }
          continue;
        }
        if (record.removedNodes.length) {
          const panel = previewOwner(node);
          if (panel) panels.add(panel);
          if (galleries.size && node.closest?.(ASSISTANT)) {
            const block = resolveGalleryBlock(node);
            if (block && galleries.has(block)) blocks.add(block);
          }
          removed ||= Array.from(record.removedNodes).some(child => child.nodeType === 1);
        }
        for (const child of record.addedNodes) add(child);
      }
      if (removed) {
        for (const [block, value] of galleries) {
          if (!block.isConnected || !value.host.isConnected) blocks.add(block);
        }
        for (const [panel, target] of toolbars) if (!target.isConnected || !panel.isConnected) panels.add(panel);
      }
      blocks.forEach(syncBlock);
      panels.forEach(syncPreview);
    }

    function handleClick(event) {
      if (!lightboxEnabled) return;
      const target = event.target;
      if (!event.isTrusted || event.defaultPrevented || event.button !== 0 || event.shiftKey
        || event.ctrlKey || event.metaKey || !target?.closest || target.closest(IGNORE)) return;

      if (event.altKey) {
        if (canReadFiles() && target.closest(WORKSPACE_TREE) && typeof options.extractWorkspaceTreeTarget === 'function') {
          const treeHit = options.extractWorkspaceTreeTarget(event);
          if (treeHit && !treeHit.isDirectory) {
            const mediaItem = localItem(treeHit.rawUri);
            if (mediaItem) {
              const treeCid = resolveMediaConversationId(treeHit.rowEl || target, '', probeCtx.getConversationId);
              if ((mediaItem.mediaKind === 'video' || USER_VIDEO_EXT.test(mediaItem.name || '')) && isRemoteControlConversationId(treeCid)) return;
              if (treeCid) mediaItem.conversationId = treeCid;
              event.preventDefault();
              event.stopImmediatePropagation();
              open([mediaItem], 0, treeHit.rowEl || target, true);
            }
          }
        }
        return;
      }

      const anchor = target.closest('a[href]');
      if (anchor && !/^file:/i.test(anchor.getAttribute('href'))) return;

      if (target.closest(ATTACHMENT_ACTION_IGNORE)) return;

      if (target.tagName === 'IMG') {
        const local = assistantImage(target);
        if (local && canReadFiles()) {
          const imgCid = resolveMediaConversationId(target, '', probeCtx.getConversationId);
          if (imgCid) local.conversationId = imgCid;
          event.preventDefault();
          event.stopImmediatePropagation();
          open([local], 0, anchor || target, true);
          return;
        }
      }

      const queuedScope = target.closest(QUEUED_MSG);
      const userScope = queuedScope || target.closest(USER + ',' + COMPOSER);
      if (userScope) {
        const resolveAttachmentUnit = (el) => {
          if (!el || !el.closest) return null;
          if (queuedScope) {
            const btn = el.closest('button');
            if (btn && btn.closest(QUEUED_MSG) === queuedScope && btn.querySelector('img,video')) return btn;
            return null;
          }
          if (el.closest(QUEUED_MSG)) return null;
          const cardUnit = el.closest('[data-testid="input-attachment"],[data-testid="chat-composer-attachment"],[data-attachment-id],.composer-attachment');
          if (cardUnit && cardUnit.closest(USER + ',' + COMPOSER) === userScope) return cardUnit;
          if (el.closest('[data-testid="user-message-media-scroll"]')) {
            const btn = el.closest('button');
            if (btn && btn.closest(USER + ',' + COMPOSER) === userScope) return btn;
          }
          const videoWrap = el.closest('[data-testid="user-message-video-preview"]');
          if (videoWrap && videoWrap.closest(USER + ',' + COMPOSER) === userScope) return videoWrap;
          return null;
        };
        const clickedAttachUnit = resolveAttachmentUnit(target);
        const clickedInnerBtn = clickedAttachUnit && clickedAttachUnit.tagName !== 'BUTTON'
          ? target.closest('button')
          : null;
        if (clickedInnerBtn && clickedInnerBtn !== clickedAttachUnit && clickedAttachUnit.contains(clickedInnerBtn)) {
          const btnTestId = String(clickedInnerBtn.getAttribute('data-testid') || '');
          const btnLabel = String(clickedInnerBtn.getAttribute('aria-label') || clickedInnerBtn.getAttribute('title') || '');
          const btnText = String(clickedInnerBtn.textContent || '').replace(/\s+/g, ' ').trim();
          const isExplicitMediaBtn = /(?:open|preview)/i.test(btnTestId)
            || Boolean(clickedInnerBtn.querySelector('img,video,[data-testid="user-message-video-preview"]'))
            || USER_VIDEO_EXT.test(btnText)
            || IMAGE.test(btnText)
            || /(?:video|image|photo|preview|open|\u89c6\u9891|\u56fe\u7247|\u9884\u89c8)/i.test(btnLabel);
          if (!isExplicitMediaBtn) return;
        }
        const clickedMediaNode = (target.tagName === 'IMG' || target.tagName === 'VIDEO') ? target : clickedAttachUnit;
        if (clickedMediaNode) {
          const units = [];
          const seenCards = new Set();
          const candidates = userScope.querySelectorAll(queuedScope ? 'img,video,button' : ('img,video,' + USER_ATTACHMENT_ITEM_SEL));
          for (let i = 0; i < candidates.length; i++) {
            const elNode = candidates[i];
            if (queuedScope) {
              if (elNode.closest(QUEUED_MSG) !== queuedScope) continue;
              if (elNode.tagName === 'BUTTON' && !elNode.querySelector('img,video')) continue;
            } else {
              if (elNode.closest(QUEUED_MSG)) continue;
              if (elNode.closest(USER + ',' + COMPOSER) !== userScope) continue;
            }
            if (elNode.closest(ATTACHMENT_ACTION_IGNORE)) continue;
            const ownerUnit = resolveAttachmentUnit(elNode) || elNode;
            if (seenCards.has(ownerUnit)) continue;
            seenCards.add(ownerUnit);
            units.push(ownerUnit);
          }
          const clickedOwner = clickedAttachUnit || clickedMediaNode;
          const items = [];
          let index = -1;
          const usedRecords = new Set();
          let itemPos = 0;
          collectingBatchInline = true;
          batchProtectedInlineUrls.clear();
          try {
            for (let i = 0; i < units.length; i++) {
              const unit = units[i];
              const item = uploadVideoOrChipItem(unit, canReadFiles, captureFile, getInlineDataUrl, findCapturedByName, findCapturedByIndex, usedRecords, itemPos++, thumbHdStore, probeCtx);
              if (!item || (item.path && !item.fallbackSrc && !canReadFiles())) continue;
              if (unit === clickedOwner || unit.contains(clickedMediaNode)) index = items.length;
              items.push(item);
            }
            if (index >= 0) {
              event.preventDefault();
              event.stopImmediatePropagation();
              open(items, index, target.closest('button,a,[tabindex]') || clickedOwner, false);
              return;
            }
          } finally {
            collectingBatchInline = false;
            batchProtectedInlineUrls.clear();
            trimInlineDataUrls();
          }
        }
      }
      if (target.closest(PREVIEW) || !canReadFiles()) return;
      const explicit = target.closest(LINK);
      if (!explicit && !target.closest('a,button,[role="link"],[role="button"]')) return;
      const hit = options.extractFileTarget?.(target);
      const link = hit?.element || explicit;
      if (!link || (!hit && !link.closest(CHAT))) return;
      const item = hit ? localItem(hit.rawUri) : itemForLink(link);
      if (!item) return;
      const linkCid = resolveMediaConversationId(link, '', probeCtx.getConversationId);
      if ((item.mediaKind === 'video' || USER_VIDEO_EXT.test(item.name || '')) && isRemoteControlConversationId(linkCid)) return;
      if (linkCid) item.conversationId = linkCid;
      event.preventDefault();
      event.stopImmediatePropagation();
      open([item], 0, link, true);
    }

    let pendingMutationRecords = [];
    let mutationScanRaf = null;
    let mutationScanTimer = null;
    let routeEpoch = 0;
    let lastKnownHref = '';
    let pendingRemovalCleanup = false;
    const pendingAddedNodes = new Set();
    const pendingAttrRecords = [];
    const pendingBlockSet = new Set();
    const pendingPanelSet = new Set();

    function nowPerfMs() {
      return (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();
    }

    function readCurrentHref() {
      try {
        return typeof window !== 'undefined' ? String(window.location?.href || '') : '';
      } catch {
        return '';
      }
    }

    lastKnownHref = readCurrentHref();

    function cancelPendingMutationSlice() {
      if (mutationScanRaf != null) {
        if (typeof cancelAnimationFrame === 'function') { try { cancelAnimationFrame(mutationScanRaf); } catch { } }
        mutationScanRaf = null;
      }
      if (mutationScanTimer != null) {
        clearTimeout(mutationScanTimer);
        mutationScanTimer = null;
      }
    }

    function pruneDisconnectedMediaRefs() {
      for (const [block, value] of Array.from(galleries.entries())) {
        if (!block || !block.isConnected || !value?.host?.isConnected) {
          try { value?.dispose?.(); } catch { }
          galleries.delete(block);
        }
      }
      for (const [panel, target] of Array.from(toolbars.entries())) {
        if (!panel || !panel.isConnected || !target || !target.isConnected) {
          try { target?.remove?.(); } catch { }
          toolbars.delete(panel);
        }
      }
      for (const target of Array.from(pending.keys())) {
        if (!target || !target.isConnected) pending.delete(target);
      }
      for (const target of Array.from(posterPending.keys())) {
        if (!target || !target.isConnected) posterPending.delete(target);
      }
      pruneDisconnectedScrollRootObservers();
    }

    function extractSplitPaneSessionSetKey(href) {
      const raw = String(href || '').trim();
      if (!raw) return '';
      let pathname = '';
      try {
        pathname = new URL(raw, 'http://local.invalid').pathname || '';
      } catch {
        pathname = raw.split(/[?#]/)[0] || '';
      }
      const match = pathname.match(/\/(c|conversation|cascade)\/([^/]+)\/?$/i);
      if (!match || !match[2] || !match[2].includes('+')) return '';
      const rawIds = match[2].split('+');
      const ids = [];
      for (let i = 0; i < rawIds.length; i++) {
        let part = rawIds[i];
        try { part = decodeURIComponent(part); } catch { }
        part = String(part || '').trim().toLowerCase();
        if (part) ids.push(part);
      }
      const uniqueIds = Array.from(new Set(ids)).sort();
      if (uniqueIds.length < 2) return '';
      return match[1].toLowerCase() + ':' + uniqueIds.join('+');
    }

    function isSameSplitPaneSessionSet(prevHref, nextHref) {
      if (!prevHref || !nextHref || prevHref === nextHref) return false;
      const prevKey = extractSplitPaneSessionSetKey(prevHref);
      if (!prevKey) return false;
      return prevKey === extractSplitPaneSessionSetKey(nextHref);
    }

    function pruneDisconnectedPendingQueues() {
      for (const node of Array.from(pendingAddedNodes)) {
        if (!node || node.isConnected === false) pendingAddedNodes.delete(node);
      }
      if (pendingAttrRecords.length > 0) {
        let writeIdx = 0;
        for (let i = 0; i < pendingAttrRecords.length; i++) {
          const rec = pendingAttrRecords[i];
          if (rec?.target && rec.target.isConnected !== false) {
            pendingAttrRecords[writeIdx++] = rec;
          }
        }
        pendingAttrRecords.length = writeIdx;
      }
      for (const block of Array.from(pendingBlockSet)) {
        if (!block || block.isConnected === false) pendingBlockSet.delete(block);
      }
      for (const panel of Array.from(pendingPanelSet)) {
        if (!panel || panel.isConnected === false) pendingPanelSet.delete(panel);
      }
      pruneDisconnectedMediaRefs();
    }

    function notifyRouteChange(nextHref) {
      const prevHref = lastKnownHref;
      const curHref = typeof nextHref === 'string' && nextHref ? nextHref : readCurrentHref();
      if (curHref) lastKnownHref = curHref;
      if (isSameSplitPaneSessionSet(prevHref, curHref)) {
        pruneDisconnectedPendingQueues();
        if (hasPendingMutationWork()) scheduleMutationSlice();
        return false;
      }
      routeEpoch += 1;
      cancelPendingMutationSlice();
      pendingMutationRecords = [];
      pendingRemovalCleanup = false;
      pendingAddedNodes.clear();
      pendingAttrRecords.length = 0;
      pendingBlockSet.clear();
      pendingPanelSet.clear();
      pruneDisconnectedMediaRefs();
      return true;
    }

    function checkRouteChangedAndDiscard() {
      const curHref = readCurrentHref();
      if (curHref && lastKnownHref && curHref !== lastKnownHref) {
        return Boolean(notifyRouteChange(curHref));
      }
      if (curHref) lastKnownHref = curHref;
      return false;
    }

    function scheduleMutationSlice() {
      if (mutationScanRaf != null || mutationScanTimer != null) return;
      if (typeof requestAnimationFrame === 'function') {
        mutationScanRaf = requestAnimationFrame(flushPendingMutations);
      } else {
        mutationScanTimer = setTimeout(flushPendingMutations, 0);
        mutationScanTimer?.unref?.();
      }
    }

    function hasPendingMutationWork() {
      return pendingRemovalCleanup
        || pendingAddedNodes.size > 0
        || pendingAttrRecords.length > 0
        || pendingBlockSet.size > 0
        || pendingPanelSet.size > 0
        || pendingMutationRecords.length > 0;
    }

    function collectMediaTargetsFromAddedNode(node) {
      if (!node || node.nodeType !== 1 || node.isConnected === false || isPluginOwnPanelNode(node)) return;
      if (node.closest?.(IGNORE)) return;
      if (node.tagName === 'IMG') {
        indexAttachmentThumbImg(node);
      } else if (node.closest?.(COMPOSER + ',' + QUEUED_MSG + ',' + ATTACHMENT_CARD + ',' + USER)) {
        indexAttachmentThumbsInSubtree(node);
      } else if (node.childElementCount > 0 && typeof node.querySelector === 'function') {
        if (node.querySelector(USER + ',' + QUEUED_MSG + ',' + ATTACHMENT_CARD)) {
          indexAttachmentThumbsInSubtree(node);
        }
      }
      if (!canReadFiles()) return;
      const panel = previewOwner(node);
      if (panel) pendingPanelSet.add(panel);
      if (mode !== 'off' && typeof node.matches === 'function' && node.matches(INLINE)) {
        const resolved = resolveGalleryBlock(node);
        if (resolved) pendingBlockSet.add(resolved);
      }
      if (node.childElementCount > 0 && typeof node.querySelectorAll === 'function') {
        const sel = mode === 'off' ? PREVIEW : (PREVIEW + ',' + INLINE);
        const matched = node.querySelectorAll(sel);
        for (let i = 0; i < matched.length; i++) {
          const child = matched[i];
          if (child.matches(PREVIEW)) pendingPanelSet.add(previewOwner(child));
          else {
            const resolved = resolveGalleryBlock(child);
            if (resolved) pendingBlockSet.add(resolved);
          }
        }
      }
    }

    function flushPendingMutations() {
      mutationScanRaf = null;
      mutationScanTimer = null;
      if (!observer) return;
      if (typeof document !== 'undefined' && document.hidden) {
        pendingMutationRecords = [];
        pendingAddedNodes.clear();
        pendingAttrRecords.length = 0;
        pendingBlockSet.clear();
        pendingPanelSet.clear();
        pendingRemovalCleanup = false;
        deferredHiddenScan = true;
        return;
      }
      if (checkRouteChangedAndDiscard()) return;

      const sliceStart = nowPerfMs();
      const epochAtStart = routeEpoch;

      if (!canReadFiles() && (galleries.size || toolbars.size)) {
        clear();
      }

      if (pendingRemovalCleanup) {
        pendingRemovalCleanup = false;
        pruneDisconnectedMediaRefs();
      }

      while (pendingAttrRecords.length > 0 && (nowPerfMs() - sliceStart) < MUTATION_SLICE_BUDGET_MS) {
        const rec = pendingAttrRecords.shift();
        const node = rec?.target;
        if (!node || node.nodeType !== 1 || node.isConnected === false || isPluginOwnPanelNode(node) || node.closest?.(IGNORE)) continue;
        if (rec.attributeName === 'src' && node.tagName === 'IMG') {
          indexAttachmentThumbImg(node);
        }
        if (!canReadFiles()) continue;
        const panel = previewOwner(node);
        if (panel) pendingPanelSet.add(panel);
        if (rec.attributeName !== 'title' && mode !== 'off' && (rec.attributeName !== 'src' || (node.tagName === 'IMG' && node.closest(ASSISTANT)))) {
          const resolved = resolveGalleryBlock(node);
          if (resolved) pendingBlockSet.add(resolved);
        }
      }

      if (pendingAddedNodes.size > 0 && (nowPerfMs() - sliceStart) < MUTATION_SLICE_BUDGET_MS) {
        for (const added of pendingAddedNodes) {
          pendingAddedNodes.delete(added);
          collectMediaTargetsFromAddedNode(added);
          if ((nowPerfMs() - sliceStart) >= MUTATION_SLICE_BUDGET_MS) break;
        }
      }

      if (routeEpoch !== epochAtStart || checkRouteChangedAndDiscard()) return;

      if (pendingBlockSet.size > 0 && (nowPerfMs() - sliceStart) < MUTATION_SLICE_BUDGET_MS) {
        for (const block of pendingBlockSet) {
          pendingBlockSet.delete(block);
          syncBlock(block);
          if ((nowPerfMs() - sliceStart) >= MUTATION_SLICE_BUDGET_MS) break;
        }
      }

      if (pendingPanelSet.size > 0 && (nowPerfMs() - sliceStart) < MUTATION_SLICE_BUDGET_MS) {
        for (const panel of pendingPanelSet) {
          pendingPanelSet.delete(panel);
          syncPreview(panel);
          if ((nowPerfMs() - sliceStart) >= MUTATION_SLICE_BUDGET_MS) break;
        }
      }

      if (routeEpoch !== epochAtStart || checkRouteChangedAndDiscard()) return;
      if (hasPendingMutationWork()) {
        scheduleMutationSlice();
      }
    }

    function start() {
      if (observer || !document.body || typeof MutationObserver !== 'function' || !document.body.querySelectorAll) return;
      lastKnownHref = readCurrentHref();
      ensureMermaidCenterStyle();
      if (typeof IntersectionObserver === 'function') {
        visible = createVisibilityObserver(null);
      }
      document.addEventListener('click', handleClick, true);
      document.addEventListener('change', handleInputChange, true);
      document.addEventListener('paste', handlePaste, true);
      document.addEventListener('drop', handleDrop, true);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', handleWindowResize, { passive: true });
        window.addEventListener('ag-host-theme-palette-change', handleHostThemePaletteChange);
      }
      const syncPreindexScope = COMPOSER + ',' + QUEUED_MSG
        + ',[data-testid="input-attachment"],[data-testid="chat-composer-attachment"],.composer-attachment';
      observer = new MutationObserver(records => {
        if (typeof document !== 'undefined' && document.hidden) {
          deferredHiddenScan = true;
          return;
        }
        if (checkRouteChangedAndDiscard()) return;
        let queuedAny = false;
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          const target = rec && rec.target;
          if (!target || target.nodeType !== 1 || isPluginOwnPanelNode(target)) continue;
          if (rec.type === 'attributes') {
            if (rec.attributeName === 'src' && target.tagName !== 'IMG' && target.tagName !== 'VIDEO') continue;
            if (pendingAttrRecords.length < MAX_PENDING_MUTATION_NODES) {
              pendingAttrRecords.push({ target, attributeName: rec.attributeName });
              queuedAny = true;
            }
            continue;
          }
          if (rec.addedNodes && rec.addedNodes.length) {
            const inComposer = Boolean(target.closest?.(syncPreindexScope));
            for (let j = 0; j < rec.addedNodes.length; j++) {
              const added = rec.addedNodes[j];
              if (!added || added.nodeType !== 1 || isPluginOwnPanelNode(added)) continue;

              const isAttachmentRoot = added.getAttribute?.('data-queued-msg-id') != null
                || added.classList?.contains?.('surface-composer')
                || added.classList?.contains?.('composer-attachment')
                || (added.getAttribute?.('data-testid') && added.matches?.(syncPreindexScope));
              if (inComposer || isAttachmentRoot) {
                if (added.tagName === 'IMG') indexAttachmentThumbImg(added);
                else indexAttachmentThumbsInSubtree(added);
              }
              if (pendingAddedNodes.size >= MAX_PENDING_MUTATION_NODES) {
                const oldest = pendingAddedNodes.values().next().value;
                if (oldest !== undefined) pendingAddedNodes.delete(oldest);
              }
              pendingAddedNodes.add(added);
              queuedAny = true;
            }
          }
          if (rec.removedNodes && rec.removedNodes.length) {
            if (galleries.size > 0 || toolbars.size > 0) {
              for (let j = 0; j < rec.removedNodes.length; j++) {
                const rem = rec.removedNodes[j];
                if (rem && rem.nodeType === 1 && !isPluginOwnPanelNode(rem)) {
                  pendingRemovalCleanup = true;
                  if (toolbars.size > 0) {
                    const affectedPanel = previewOwner(target);
                    if (affectedPanel && toolbars.has(affectedPanel)) {
                      pendingPanelSet.add(affectedPanel);
                    }
                  }
                  if (galleries.size > 0 && target.closest?.(ASSISTANT)) {
                    for (const existingBlock of galleries.keys()) {
                      if (existingBlock === target || existingBlock.contains?.(target)) {
                        pendingBlockSet.add(existingBlock);
                      }
                    }
                  }
                  queuedAny = true;
                  break;
                }
              }
            }
          }
        }
        if (queuedAny) {
          scheduleMutationSlice();
        }
      });
      if (!(typeof document !== 'undefined' && document.hidden)) {
        observer.observe(document.body, BODY_OBSERVER_OPTS);
      } else {
        observerPausedForHidden = true;
        deferredHiddenScan = true;
      }
      lastObservedMaxConvWidthCss = readLiveMaxConvWidthCss(true);
      if (document.documentElement && typeof MutationObserver === 'function') {
        docStyleObserver = new MutationObserver(records => {
          const hasLiteChange = Array.isArray(records) && records.some(r => r && r.attributeName === LITE_MODE_ATTR);
          const hasOtherAttrChange = !Array.isArray(records) || records.some(r => r && r.attributeName !== LITE_MODE_ATTR);
          if (hasLiteChange) {
            const domFlag = readDomLiteModeFlag(document);
            if (domFlag !== null) liteModeEventState = null;
            syncAllLiteModeHosts();
          }
          if (hasOtherAttrChange) {
            scheduleLiveMaxConvWidthCheck(records);
          }
        });
        docStyleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', LITE_MODE_ATTR] });
      }
      attachLiteModeWatchers();
      scan();
    }

    function clear() {
      for (const gallery of galleries.values()) gallery.dispose();
      for (const target of toolbars.values()) target.remove();
      toolbars.clear();
    }

    function dispose() {
      routeEpoch += 1;
      document.removeEventListener('click', handleClick, true);
      document.removeEventListener('change', handleInputChange, true);
      document.removeEventListener('paste', handlePaste, true);
      document.removeEventListener('drop', handleDrop, true);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      deferredHiddenScan = false;
      deferredHiddenRelayout = false;
      deferredHiddenTheme = false;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', handleWindowResize);
        window.removeEventListener('ag-host-theme-palette-change', handleHostThemePaletteChange);
      }
      clearCapturedFiles();
      thumbCache.clear();
      thumbCache._totalBytes = 0;
      videoPosterCache.clear();
      remoteMediaState.cache.clear();
      remoteMediaState.inFlight.clear();
      pending.clear();
      posterPending.clear();
      cancelPendingMutationSlice();
      pendingMutationRecords = [];
      pendingRemovalCleanup = false;
      pendingAddedNodes.clear();
      pendingAttrRecords.length = 0;
      pendingBlockSet.clear();
      pendingPanelSet.clear();
      invalidateFrameMeasureCache();
      if (styleCheckRaf != null) {
        if (typeof cancelAnimationFrame === 'function') { try { cancelAnimationFrame(styleCheckRaf); } catch { } }
        try { clearTimeout(styleCheckRaf); } catch { }
        styleCheckRaf = null;
      }
      if (resizeRaf != null) {
        if (typeof cancelAnimationFrame === 'function') { try { cancelAnimationFrame(resizeRaf); } catch { } }
        try { clearTimeout(resizeRaf); } catch { }
        resizeRaf = null;
      }
      if (relayoutAllRaf != null) {
        if (typeof cancelAnimationFrame === 'function') { try { cancelAnimationFrame(relayoutAllRaf); } catch { } }
        try { clearTimeout(relayoutAllRaf); } catch { }
        relayoutAllRaf = null;
      }
      dirtyResizeHosts.clear();
      observedAncestorRefs.clear();
      galleryResizeObserver?.disconnect();
      galleryResizeObserver = null;
      docStyleObserver?.disconnect();
      docStyleObserver = null;
      detachLiteModeWatchers();
      observer?.disconnect();
      observer = null;
      visible?.disconnect();
      visible = null;
      for (const obs of scrollRootObservers.values()) {
        try { obs.disconnect(); } catch { }
      }
      scrollRootObservers.clear();
      currentDialog?.dispose();
      currentDialog = null;
      clear();
    }

    function setConfig(config = {}) {
      const changeLang = config.lang && config.lang !== lang;
      const changeMode = config.mode !== undefined && config.mode !== mode && ['off', 'collapsed', 'expanded'].includes(config.mode);
      const changeLightbox = typeof config.lightboxEnabled === 'boolean' && config.lightboxEnabled !== lightboxEnabled;
      const nextWidthPreset = config.conversationWidth !== undefined ? normalizeConversationWidthPreset(config.conversationWidth) : conversationWidthPreset;
      const changeWidth = config.conversationWidth !== undefined && nextWidthPreset !== conversationWidthPreset;
      if (!changeLang && !changeMode && !changeLightbox && !changeWidth) return;
      if (changeLang) {
        lang = config.lang;
        currentDialog?.dispose();
      }
      if (changeMode) mode = config.mode;
      if (changeLightbox) {
        lightboxEnabled = config.lightboxEnabled;
        if (!lightboxEnabled) {
          currentDialog?.dispose();
          for (const target of toolbars.values()) target.remove();
          toolbars.clear();
        }
      }
      if (changeWidth) {
        conversationWidthPreset = nextWidthPreset;
        scheduleRelayoutAllGalleries();
      }
      if (changeLang || changeMode) clear();
      if (observer && (changeLang || changeMode || changeLightbox)) scan();
    }

    function syncGalleryTheme(hostNode, theme = options.getTheme?.()) {
      if (!hostNode) return;
      const nextTheme = theme === 'light' ? 'light' : (theme === 'dark' ? 'dark' : (hostNode.getAttribute('data-theme') || 'dark'));
      hostNode.dataset.theme = nextTheme;
      if (nextTheme === 'dark' && hostNode.getAttribute('data-panel-tone') === 'light') {
        hostNode.removeAttribute('data-panel-tone');
      }
      const hadSync = typeof options.syncThemeTarget === 'function';
      if (hadSync) {
        try { options.syncThemeTarget(hostNode); } catch { }
      }
      if (typeof options.getAccent === 'function' && (!hadSync || !hostNode.style.getPropertyValue('--ag-host-accent'))) {
        const accent = options.getAccent();
        if (accent) hostNode.style.setProperty('--ag-host-accent', accent);
        else if (!hadSync) hostNode.style.removeProperty('--ag-host-accent');
      }
      if (theme === 'light' || theme === 'dark') {
        hostNode.dataset.theme = theme;
      } else if (!hostNode.getAttribute('data-theme')) {
        hostNode.dataset.theme = 'dark';
      }
    }

    function setTheme(theme = options.getTheme?.()) {
      currentDialog?.setTheme(theme);
      for (const { host } of galleries.values()) syncGalleryTheme(host, theme);
    }

    return {
      start,
      mount: start,
      dispose,
      notifyRouteChange,
      setConfig,
      canPreview,
      previewFile,
      openLocalPath,
      setTheme,
      getStats: () => ({
        observerActive: Boolean(observer),
        galleriesSize: galleries.size,
        toolbarsSize: toolbars.size,
        thumbCacheSize: thumbCache.size,
        videoPosterCacheSize: videoPosterCache.size,
        pendingAddedCount: pendingAddedNodes.size,
        liteModeActive: isLiteModeActive(),
        routeEpoch
      })
    };
  }

  rootScope.AGMediaLightbox = {
    LITE_MODE_ATTR,
    LITE_MODE_EVENT_NAMES,
    BACKDROP_MODE_STORAGE_KEY,
    LB_ICONS,
    REMOTE_CONTROL_CID_RE,
    dialogCss,
    galleryCss,
    createMediaLightbox,
    isRemoteControlConversationId,
    isCrossOsPathForViewer,
    toLanguageServerFileUri,
    getParentDirFileUri,
    getDecodedBasename,
    readRemoteImageViaLanguageServer,
    listRemoteSiblingsViaLanguageServer,
    extractConversationIdFromDomOrUrl,
    buildThemedShowcaseHtml,
    planGalleryLayout,
    assignMasonryColumns,
    partitionBalanced,
    normalizeConversationWidthPreset,
    resolveHostConversationWidthSpec,
    computeClampedPan,
    computeCursorAnchoredZoom,
    computeWheelZoomFactor
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
