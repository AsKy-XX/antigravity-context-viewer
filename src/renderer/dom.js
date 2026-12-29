const __AG_DOM_UTILS__ = (function (rootScope) {
  'use strict';

  function hasHtmlSpecialChars(input) {
    if (input === null || input === undefined) return false;
    const str = typeof input === 'string' ? input : String(input);
    const len = str.length;
    for (let i = 0; i < len; i++) {
      const code = str.charCodeAt(i);
      if (code <= 62 && (code === 38 || code === 60 || code === 62 || code === 34 || code === 39)) {
        return true;
      }
    }
    return false;
  }

  function escapeHtml(input) {
    if (input === null || input === undefined) return '';
    const str = typeof input === 'string' ? input : String(input);
    const len = str.length;
    if (len === 0) return '';
    let out = '';
    let last = 0;
    for (let i = 0; i < len; i++) {
      const code = str.charCodeAt(i);
      if (code > 62) continue;
      let ent = '';
      if (code === 38) ent = '&amp;';
      else if (code === 60) ent = '&lt;';
      else if (code === 62) ent = '&gt;';
      else if (code === 34) ent = '&quot;';
      else if (code === 39) ent = '&#39;';
      else continue;
      if (last !== i) out += str.slice(last, i);
      out += ent;
      last = i + 1;
    }
    if (last === 0) return str;
    return last < len ? out + str.slice(last) : out;
  }

  function escapeAttr(input) {
    return escapeHtml(input);
  }

  function setTextIfChanged(node, value) {
    if (!node) return false;
    const next = value === null || value === undefined ? '' : String(value);
    if (node.textContent === next) return false;
    node.textContent = next;
    return true;
  }

  function setHtmlIfChanged(node, html) {
    if (!node) return false;
    const next = html === null || html === undefined ? '' : String(html);
    if (node.innerHTML === next) return false;
    node.innerHTML = next;
    return true;
  }

  function removeAttrIfPresent(node, name) {
    if (!node || typeof node.removeAttribute !== 'function') return false;
    if (typeof node.hasAttribute === 'function') {
      if (!node.hasAttribute(name)) return false;
    } else if (typeof node.getAttribute === 'function' && node.getAttribute(name) === null) {
      return false;
    }
    node.removeAttribute(name);
    return true;
  }

  function setAttrIfChanged(node, name, value) {
    if (!node || typeof node.setAttribute !== 'function') return false;
    if (value === null || value === undefined) {
      return removeAttrIfPresent(node, name);
    }
    const next = String(value);
    if (typeof node.getAttribute === 'function' && node.getAttribute(name) === next) {
      return false;
    }
    node.setAttribute(name, next);
    return true;
  }

  function setStylePropIfChanged(node, prop, value, priority = '') {
    const style = node && node.style;
    if (!style || typeof style.setProperty !== 'function') return false;
    if (value === null || value === undefined || value === '') {
      const cur = typeof style.getPropertyValue === 'function' ? style.getPropertyValue(prop) : '';
      if (!cur) return false;
      if (typeof style.removeProperty === 'function') style.removeProperty(prop);
      else style.setProperty(prop, '');
      return true;
    }
    const next = String(value);
    if (typeof style.getPropertyValue === 'function' && style.getPropertyValue(prop) === next) {
      return false;
    }
    if (priority) style.setProperty(prop, next, priority);
    else style.setProperty(prop, next);
    return true;
  }

  function setClassIfChanged(node, className, enabled) {
    const cl = node && node.classList;
    if (!cl || typeof cl.contains !== 'function') return false;
    const want = Boolean(enabled);
    if (cl.contains(className) === want) return false;
    if (want) cl.add(className);
    else cl.remove(className);
    return true;
  }

  function setDatasetIfChanged(node, key, value) {
    const ds = node && node.dataset;
    if (!ds) return false;
    if (value === null || value === undefined) {
      if (!(key in ds)) return false;
      delete ds[key];
      return true;
    }
    const next = String(value);
    if (ds[key] === next) return false;
    ds[key] = next;
    return true;
  }

  function readComputedOverflowAxis(el, win, axis) {
    let raw = '';
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        raw = String((axis === 'x' ? cs?.overflowX : cs?.overflowY) || '').trim().toLowerCase();
        if (!raw && cs?.overflow) {
          const parts = String(cs.overflow).trim().toLowerCase().split(/\s+/);
          raw = axis === 'x' ? (parts[0] || '') : (parts[1] || parts[0] || '');
        }
      } catch { }
    }
    if (!raw && el?.style) {
      raw = String((axis === 'x' ? el.style.overflowX : el.style.overflowY) || '').trim().toLowerCase();
      if (!raw && el.style.overflow) {
        const parts = String(el.style.overflow).trim().toLowerCase().split(/\s+/);
        raw = axis === 'x' ? (parts[0] || '') : (parts[1] || parts[0] || '');
      }
    }
    return raw;
  }

  function isOverflowHiddenOrClip(val) {
    return val === 'hidden' || val === 'clip';
  }

  function isOverflowScrollableValue(val) {
    return val === 'auto' || val === 'scroll' || val === 'overlay';
  }

  function isGenuinelyScrollableY(el, win) {
    if (!el || typeof el !== 'object') return false;
    const sh = Number(el.scrollHeight);
    const ch = Number(el.clientHeight);
    if (!Number.isFinite(sh) || !Number.isFinite(ch) || ch <= 0 || sh <= ch + 1) {
      return false;
    }
    const oy = readComputedOverflowAxis(el, win, 'y');
    return isOverflowScrollableValue(oy);
  }

  function isHostWorkbenchOuterShell(el, doc) {
    if (!el || typeof el !== 'object') return true;
    if (doc && (el === doc || el === doc.body || el === doc.documentElement)) return true;
    const id = String(el.id || '');
    if (id === 'app-root') return true;
    if (
      el.classList?.contains?.('monaco-workbench')
      || el.classList?.contains?.('h-screen')
      || el.classList?.contains?.('agy-sheet')
    ) {
      return true;
    }
    if (typeof el.getAttribute === 'function') {
      const tid = el.getAttribute('data-testid');
      if (tid === 'sidebar-split') return true;
      if (el.getAttribute('data-ag-workbench-shell') === 'true') return true;
    }
    return false;
  }

  function isStrictPaneBoundary(el) {
    if (!el || typeof el !== 'object') return false;
    const id = String(el.id || '');
    if (
      id === 'ag-meter-panel'
      || id === 'panel'
      || id === 'panel-quota'
      || id === 'panel-tokens'
      || id === 'ag-host-settings-modal'
      || id === 'ag-context-insights-page'
      || id === 'ag-community-lounge-page'
    ) {
      return true;
    }
    if (el.classList?.contains?.('settings-modal-container')) return true;
    if (typeof el.getAttribute === 'function') {
      const tid = el.getAttribute('data-testid');
      if (tid === 'conversation-view' || tid === 'aux-pane-split') return true;
      if (
        el.getAttribute('data-side-panel-open') === 'true'
        || el.getAttribute('data-aux-pane-open') === 'true'
        || el.getAttribute('data-ag-modal-root') === 'true'
        || el.getAttribute('data-ag-panel-root') === 'true'
        || el.getAttribute('aria-modal') === 'true'
        || el.getAttribute('role') === 'dialog'
      ) {
        return true;
      }
    }
    return false;
  }

  function isSoftPaneBoundary(el) {
    if (!el || typeof el !== 'object') return false;
    if (typeof el.getAttribute === 'function') {
      const tid = el.getAttribute('data-testid');
      if (tid === 'overview-panel') return true;
      if (
        el.getAttribute('data-side-panel-body') === 'true'
        || el.getAttribute('data-side-panel-focus-scope') === 'true'
        || el.getAttribute('data-ag-compact-overview') === 'true'
        || el.getAttribute('data-ag-overview-scroll-container') !== null
      ) {
        return true;
      }
    }
    return false;
  }

  function resolveMeasurableTarget(targetEl, win) {
    if (!targetEl || typeof targetEl !== 'object') return null;
    let display = '';
    if (win && typeof win.getComputedStyle === 'function') {
      try { display = String(win.getComputedStyle(targetEl)?.display || '').trim().toLowerCase(); } catch { }
    }
    if (!display && targetEl.style?.display) {
      display = String(targetEl.style.display).trim().toLowerCase();
    }
    const isContents = display === 'contents'
      || (typeof targetEl.getAttribute === 'function' && targetEl.getAttribute('data-ag-split-flow') === 'true');
    if (isContents && targetEl.children && targetEl.children.length > 0) {
      for (let i = 0; i < targetEl.children.length; i += 1) {
        const ch = targetEl.children[i];
        if (!ch || ch.hidden) continue;
        if (typeof ch.getBoundingClientRect === 'function') {
          try {
            const r = ch.getBoundingClientRect();
            if (r && (r.width > 0 || r.height > 0)) return ch;
          } catch { }
        } else {
          return ch;
        }
      }
      return targetEl.children[0] || targetEl;
    }
    return targetEl;
  }

  function findConfiningPaneBoundary(startEl, doc, explicitBoundary) {
    if (explicitBoundary && typeof explicitBoundary === 'object') {
      let cur = startEl;
      let steps = 0;
      while (cur && steps < 64) {
        if (cur === explicitBoundary) return explicitBoundary;
        if (isHostWorkbenchOuterShell(cur, doc)) break;
        cur = cur.parentElement || null;
        steps += 1;
      }
    }
    let softBoundary = null;
    let cur = startEl;
    let steps = 0;
    while (cur && steps < 64) {
      if (isHostWorkbenchOuterShell(cur, doc)) break;
      if (isStrictPaneBoundary(cur)) return cur;
      if (isSoftPaneBoundary(cur)) softBoundary = cur;
      cur = cur.parentElement || null;
      steps += 1;
    }
    return softBoundary;
  }

  function scrollTargetWithinLocalPaneScroller(targetEl, options = {}) {
    if (!targetEl || typeof targetEl !== 'object') {
      return { scrolled: false, scroller: null, reason: 'no_target' };
    }
    const doc = targetEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
    const blockRaw = String(options?.block || 'nearest').trim().toLowerCase();
    const block = (blockRaw === 'start' || blockRaw === 'center' || blockRaw === 'end' || blockRaw === 'nearest')
      ? blockRaw
      : 'nearest';
    const behaviorRaw = String(options?.behavior || 'auto').trim().toLowerCase();
    const behavior = (behaviorRaw === 'smooth' || behaviorRaw === 'instant' || behaviorRaw === 'auto')
      ? behaviorRaw
      : 'auto';
    const marginNum = Number(options?.margin);
    const margin = Number.isFinite(marginNum) && marginNum > 0 ? marginNum : 0;

    const measureEl = resolveMeasurableTarget(targetEl, win) || targetEl;
    const boundary = findConfiningPaneBoundary(targetEl, doc, options?.boundary || null);

    let scroller = null;
    let cur = targetEl.parentElement || null;
    let steps = 0;
    while (cur && steps < 64) {
      if (isHostWorkbenchOuterShell(cur, doc)) break;
      if (isGenuinelyScrollableY(cur, win)) {
        scroller = cur;
        break;
      }
      if (boundary && cur === boundary) break;
      cur = cur.parentElement || null;
      steps += 1;
    }

    if (!scroller) {
      return { scrolled: false, scroller: null, reason: 'no_local_scroller' };
    }

    if (typeof scroller.getBoundingClientRect !== 'function' || typeof measureEl.getBoundingClientRect !== 'function') {
      return { scrolled: false, scroller, reason: 'no_rect' };
    }

    let sr = null;
    let tr = null;
    try {
      sr = scroller.getBoundingClientRect();
      tr = measureEl.getBoundingClientRect();
    } catch {
      return { scrolled: false, scroller, reason: 'rect_error' };
    }
    if (!sr || !tr || !Number.isFinite(sr.top) || !Number.isFinite(tr.top)) {
      return { scrolled: false, scroller, reason: 'invalid_rect' };
    }

    const curTop = Number(scroller.scrollTop) || 0;
    const clientHeight = Number(scroller.clientHeight) || Math.max(0, Number(sr.height) || (Number(sr.bottom) - Number(sr.top)) || 0);
    const scrollHeight = Number(scroller.scrollHeight) || clientHeight;
    const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
    const clientTop = Number(scroller.clientTop) || 0;
    const viewTop = sr.top + clientTop;
    const viewBottom = viewTop + clientHeight;
    const targetTop = tr.top;
    const targetBottom = Number.isFinite(tr.bottom) ? tr.bottom : (targetTop + (Number(tr.height) || 0));
    const targetHeight = Number.isFinite(tr.height) ? tr.height : Math.max(0, targetBottom - targetTop);
    const relTop = targetTop - viewTop;
    const relBottom = targetBottom - viewTop;

    let nextTop = curTop;
    if (block === 'start') {
      nextTop = curTop + relTop - margin;
    } else if (block === 'end') {
      nextTop = curTop + (relBottom - clientHeight) + margin;
    } else if (block === 'center') {
      nextTop = curTop + relTop - (clientHeight - targetHeight) / 2;
    } else {
      const fitsInsideView = targetTop >= viewTop + margin - 0.5 && targetBottom <= viewBottom - margin + 0.5;
      const coversEntireView = targetTop <= viewTop + 0.5 && targetBottom >= viewBottom - 0.5;
      if (fitsInsideView || coversEntireView) {
        return { scrolled: false, scroller, scrollTop: curTop, prevScrollTop: curTop, reason: 'already_visible' };
      }
      if (targetTop < viewTop + margin) {
        nextTop = curTop + relTop - margin;
      } else if (targetHeight <= Math.max(0, clientHeight - margin * 2)) {
        nextTop = curTop + (relBottom - clientHeight) + margin;
      } else {
        nextTop = curTop + relTop - margin;
      }
    }

    const clampedTop = Math.max(0, Math.min(maxScrollTop, Math.round(nextTop)));
    if (Math.abs(clampedTop - curTop) < 0.5) {
      return { scrolled: false, scroller, scrollTop: curTop, prevScrollTop: curTop, reason: 'no_delta' };
    }

    if (typeof scroller.scrollTo === 'function') {
      try {
        scroller.scrollTo({ top: clampedTop, behavior });
      } catch {
        try { scroller.scrollTop = clampedTop; } catch { }
      }
    } else {
      try { scroller.scrollTop = clampedTop; } catch { }
    }
    return {
      scrolled: true,
      scroller,
      scrollTop: clampedTop,
      prevScrollTop: curTop,
      reason: 'scrolled'
    };
  }

  function isPluginOwnedScrollerOrVirtualList(el, doc) {
    if (!el || typeof el !== 'object') return true;
    if (doc && typeof el.getRootNode === 'function') {
      try {
        const root = el.getRootNode();
        if (root && root !== doc && root !== el) return true;
      } catch { }
    }
    const id = String(el.id || '');
    if (
      id === 'ag-compact-right-pane-root'
      || id === 'ag-meter-host'
      || id === 'ag-meter-panel'
      || id.startsWith('ag-')
    ) {
      return true;
    }
    if (typeof el.getAttribute === 'function') {
      if (
        el.getAttribute('data-ag-compact-right-pane') === 'true'
        || el.getAttribute('data-ag-compact-overview') !== null
        || el.getAttribute('data-ag-overview-scroll-container') !== null
        || el.getAttribute('data-ag-ws-owned') !== null
        || el.getAttribute('data-virtualized') !== null
        || el.getAttribute('data-virtual-list') !== null
        || el.getAttribute('data-virtuoso-scroller') !== null
      ) {
        return true;
      }
      const role = String(el.getAttribute('role') || '').toLowerCase();
      if (role === 'grid' || role === 'treegrid' || role === 'listbox') return true;
    }
    const cls = typeof el.className === 'string' ? el.className : '';
    if (
      cls
      && /\b(?:ag-cp-|ag-fsp-|ag-panel-|ag-modal-|monaco-list|monaco-scrollable-element|virtual-list|ReactVirtualized|virtuoso)/i.test(cls)
    ) {
      return true;
    }
    return false;
  }

  function resetHostWorkbenchOverflowHiddenScroll(doc, targetHint = null) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc || typeof targetDoc !== 'object') {
      return { resetCount: 0, resetElements: [] };
    }
    const win = targetDoc.defaultView || (typeof window !== 'undefined' ? window : null);
    const candidates = new Set();

    const addCandidateAndAncestors = (node) => {
      let cur = node;
      let steps = 0;
      while (cur && steps < 64) {
        if (cur === targetDoc) break;
        candidates.add(cur);
        let next = cur.parentElement || null;
        if (!next && cur.parentNode && cur.parentNode.host) {
          next = cur.parentNode.host;
        }
        cur = next;
        steps += 1;
      }
    };

    if (targetDoc.documentElement) candidates.add(targetDoc.documentElement);
    if (targetDoc.body) candidates.add(targetDoc.body);
    if (targetHint) addCandidateAndAncestors(targetHint);

    if (typeof targetDoc.querySelectorAll === 'function') {
      try {
        const seeds = targetDoc.querySelectorAll(
          '[data-testid="conversation-view"], [data-testid="overview-panel"], [data-side-panel-open="true"], [data-aux-pane-open="true"], [data-testid="aux-pane-split"], #ag-compact-right-pane-root, [data-ag-compact-right-pane="true"], .monaco-workbench'
        );
        for (let i = 0; i < seeds.length; i += 1) {
          addCandidateAndAncestors(seeds[i]);
        }
      } catch { }
    }

    const bodyChildren = targetDoc.body?.children ? Array.from(targetDoc.body.children) : [];
    for (let i = 0; i < bodyChildren.length; i += 1) {
      const ch = bodyChildren[i];
      if (!ch) continue;
      candidates.add(ch);
      const grandChildren = ch.children ? Array.from(ch.children) : [];
      for (let j = 0; j < grandChildren.length; j += 1) {
        if (grandChildren[j]) candidates.add(grandChildren[j]);
      }
    }

    const bodyOvY = targetDoc.body ? readComputedOverflowAxis(targetDoc.body, win, 'y') : '';
    const bodyOvX = targetDoc.body ? readComputedOverflowAxis(targetDoc.body, win, 'x') : '';
    const resetElements = [];

    for (const el of candidates) {
      if (!el || typeof el !== 'object') continue;
      const tag = String(el.tagName || '').toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'HEAD' || tag === 'TITLE') {
        continue;
      }
      const isRootDocEl = el === targetDoc.documentElement || el === targetDoc.body;
      if (!isRootDocEl && isPluginOwnedScrollerOrVirtualList(el, targetDoc)) continue;

      const curTop = Number(el.scrollTop) || 0;
      const curLeft = Number(el.scrollLeft) || 0;
      if (curTop === 0 && curLeft === 0) continue;

      const oy = readComputedOverflowAxis(el, win, 'y');
      const ox = readComputedOverflowAxis(el, win, 'x');
      const hideY = isOverflowHiddenOrClip(oy)
        || (el === targetDoc.documentElement && isOverflowHiddenOrClip(bodyOvY));
      const hideX = isOverflowHiddenOrClip(ox)
        || (el === targetDoc.documentElement && isOverflowHiddenOrClip(bodyOvX));

      let didReset = false;
      if (curTop !== 0 && hideY) {
        try {
          el.scrollTop = 0;
          didReset = true;
        } catch { }
      }
      if (curLeft !== 0 && hideX) {
        try {
          el.scrollLeft = 0;
          didReset = true;
        } catch { }
      }
      if (didReset) resetElements.push(el);
    }

    if (win) {
      const winY = Number(win.scrollY) || 0;
      const winX = Number(win.scrollX) || 0;
      const docElOvY = targetDoc.documentElement ? readComputedOverflowAxis(targetDoc.documentElement, win, 'y') : '';
      const docElOvX = targetDoc.documentElement ? readComputedOverflowAxis(targetDoc.documentElement, win, 'x') : '';
      const rootHideY = isOverflowHiddenOrClip(docElOvY) || isOverflowHiddenOrClip(bodyOvY);
      const rootHideX = isOverflowHiddenOrClip(docElOvX) || isOverflowHiddenOrClip(bodyOvX);
      if ((winY !== 0 && rootHideY) || (winX !== 0 && rootHideX)) {
        try {
          win.scrollTo?.(rootHideX ? 0 : winX, rootHideY ? 0 : winY);
          if (targetDoc.documentElement && !resetElements.includes(targetDoc.documentElement)) {
            resetElements.push(targetDoc.documentElement);
          }
        } catch { }
      }
    }

    return { resetCount: resetElements.length, resetElements };
  }

  const api = Object.freeze({
    hasHtmlSpecialChars,
    escapeHtml,
    escapeAttr,
    setTextIfChanged,
    setHtmlIfChanged,
    setAttrIfChanged,
    removeAttrIfPresent,
    setStylePropIfChanged,
    setClassIfChanged,
    setDatasetIfChanged,
    scrollTargetWithinLocalPaneScroller,
    resetHostWorkbenchOverflowHiddenScroll
  });

  try {
    if (rootScope && typeof rootScope === 'object') {
      rootScope.__AGDomUtils = api;
    }
  } catch { }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  return api;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this));
