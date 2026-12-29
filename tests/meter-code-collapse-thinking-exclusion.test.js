'use strict';

process.env.AG_METER_TEST_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

const {
  CODE_COLLAPSE_BAR_ATTR,
  CODE_COLLAPSE_STATE_ATTR,
  CODE_COLLAPSE_TARGET_ATTR,
  isInsideThoughtContainer,
  shouldSkipPre,
  createCodeBlockCollapseController
} = require('../src/renderer/code-block-collapse');

const { createCodeBlockEnhancer } = require('../src/renderer/command-palette-and-nav');

function createDomHarness() {
  function splitSelectors(sel) {
    const out = [];
    let cur = '';
    let depth = 0;
    const raw = String(sel || '');
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (ch === '[' || ch === '(') depth += 1;
      else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
      if (ch === ',' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function matchSimple(el, rawSel) {
    if (!el || el.nodeType !== 1) return false;
    const s = String(rawSel || '').trim();
    if (!s) return false;
    if (s.startsWith('#')) return el.id === s.slice(1);
    if (s.startsWith('.'))
      return String(el.className || '')
        .split(/\s+/)
        .includes(s.slice(1));
    const attrRe = /^([a-zA-Z0-9_-]+)?\[([^\]=*^$]+)(?:([*^$]?=)"([^"]*)"(?:\s+i)?)?\]$/;
    const m = s.match(attrRe);
    if (m) {
      if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
      const actual = el.getAttribute(m[2].trim());
      if (!m[3]) return actual !== null;
      if (actual === null) return false;
      const ci = /\s+i\]$/.test(s);
      const lhs = ci ? actual.toLowerCase() : actual;
      const rhs = ci ? (m[4] || '').toLowerCase() : m[4] || '';
      if (m[3] === '=') return lhs === rhs;
      if (m[3] === '*=') return lhs.includes(rhs);
      if (m[3] === '^=') return lhs.startsWith(rhs);
      if (m[3] === '$=') return lhs.endsWith(rhs);
      return false;
    }
    return el.tagName === s.toUpperCase();
  }

  class MockNode {
    constructor(nodeType, tagName, nodeValue = '') {
      this.nodeType = nodeType;
      this.tagName = tagName ? String(tagName).toUpperCase() : null;
      this.nodeValue = String(nodeValue ?? '');
      this.id = '';
      this.className = '';
      this.style = {};
      this.children = [];
      this.childNodes = [];
      this.parentNode = null;
      this._attrs = new Map();
      this._listeners = new Map();
    }

    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get childElementCount() {
      return this.children.length;
    }

    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
        ? this.parentNode.childNodes[idx + 1]
        : null;
    }

    get nextElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.children.length
        ? this.parentNode.children[idx + 1]
        : null;
    }

    get previousElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    }

    get textContent() {
      if (this.nodeType === 3) return this.nodeValue;
      let acc = '';
      for (let i = 0; i < this.childNodes.length; i += 1) {
        acc += this.childNodes[i].textContent;
      }
      return acc;
    }

    set textContent(v) {
      if (this.nodeType === 3) {
        this.nodeValue = String(v ?? '');
        return;
      }
      for (const ch of this.childNodes) ch.parentNode = null;
      this.childNodes = [];
      this.children = [];
      const str = String(v ?? '');
      if (str) this.appendChild(doc.createTextNode(str));
    }

    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this._attrs.set(key, val);
      if (key === 'id') this.id = val;
      if (key === 'class') this.className = val;
    }

    getAttribute(k) {
      const key = String(k);
      return this._attrs.has(key) ? this._attrs.get(key) : null;
    }

    removeAttribute(k) {
      const key = String(k);
      this._attrs.delete(key);
      if (key === 'id') this.id = '';
      if (key === 'class') this.className = '';
    }

    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    }

    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode && typeof newNode.parentNode.removeChild === 'function') {
        newNode.parentNode.removeChild(newNode);
      }
      const cnIdx = this.childNodes.indexOf(refNode);
      if (cnIdx < 0) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.childNodes.splice(cnIdx, 0, newNode);
      if (newNode.nodeType === 1) {
        const nextEl = this.childNodes.slice(cnIdx + 1).find((n) => n.nodeType === 1) || null;
        const elIdx = nextEl ? this.children.indexOf(nextEl) : this.children.length;
        this.children.splice(elIdx < 0 ? this.children.length : elIdx, 0, newNode);
      }
      return newNode;
    }

    removeChild(child) {
      const cnIdx = this.childNodes.indexOf(child);
      if (cnIdx >= 0) this.childNodes.splice(cnIdx, 1);
      const elIdx = this.children.indexOf(child);
      if (elIdx >= 0) this.children.splice(elIdx, 1);
      child.parentNode = null;
      return child;
    }

    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    matches(sel) {
      return splitSelectors(sel).some((part) => matchSimple(this, part));
    }

    closest(sel) {
      let cur = this.nodeType === 1 ? this : this.parentElement;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }

    querySelectorAll(sel) {
      const parts = splitSelectors(sel);
      const out = [];
      const walk = (node) => {
        for (let i = 0; i < node.children.length; i += 1) {
          const ch = node.children[i];
          if (parts.some((p) => matchSimple(ch, p))) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
  }

  const html = new MockNode(1, 'HTML');
  const head = new MockNode(1, 'HEAD');
  const body = new MockNode(1, 'BODY');
  html.appendChild(head);
  html.appendChild(body);

  const doc = {
    documentElement: html,
    head,
    body,
    createElement: (tag) => new MockNode(1, tag),
    createTextNode: (txt) => new MockNode(3, null, txt),
    getElementById(id) {
      const find = (node) => {
        if (!node) return null;
        if (node.id === id) return node;
        for (let i = 0; i < node.children.length; i += 1) {
          const hit = find(node.children[i]);
          if (hit) return hit;
        }
        return null;
      };
      return find(head) || find(body);
    },
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel)
  };

  function el(tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
    for (const ch of children) {
      node.appendChild(typeof ch === 'string' ? doc.createTextNode(ch) : ch);
    }
    return node;
  }

  function makePlainPre(lines = 18, prefix = 'line') {
    const code = el('code', {}, [
      Array.from({ length: lines }, (_, i) => `${prefix} ${i + 1}`).join('\n')
    ]);
    return el('pre', {}, [code]);
  }

  function makeNativeSurfacePre(lines = 20, prefix = 'code') {
    const codeBlock = el('div', { class: 'code-block' });
    for (let i = 1; i <= lines; i += 1) {
      const line = el('div', { class: 'code-line' }, [
        el('span', { class: 'line-content' }, [`${prefix} ${i}`])
      ]);
      codeBlock.appendChild(line);
    }
    const surface = el('div', { class: 'md-code-surface' }, [
      el('div', { class: 'code-header' }, ['javascript']),
      codeBlock
    ]);
    return { pre: el('pre', {}, [surface]), codeBlock };
  }

  return { doc, body, el, makePlainPre, makeNativeSurfacePre };
}

test('Antigravity 2.43.1 main thinking-collapsible-content skips both code collapse and quick-action bar, while sibling planner-response-text collapses normally', () => {
  const h = createDomHarness();
  const main = h.el('main', { 'data-testid': 'conversation-view' });
  h.body.appendChild(main);

  const thinkingPlainPre = h.makePlainPre(18, 'thought-plain');
  const thinkingNative = h.makeNativeSurfacePre(22, 'thought-native');
  const officialPlainPre = h.makePlainPre(18, 'official-plain');
  const officialNative = h.makeNativeSurfacePre(20, 'official-native');

  const turn = h.el('div', { class: 'flex flex-col gap-0.5' }, [
    h.el('div', { class: 'relative' }, [
      h.el('button', { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' }, [
        'Thought for 11s'
      ]),
      h.el('div', { class: 'overflow-y-auto bleed-contain pl-3 pt-0.5' }, [
        h.el('div', {}, [
          h.el(
            'div',
            {
              class: 'cursor-edit group relative text-secondary-foreground pl-2',
              'data-testid': 'thinking-collapsible-content'
            },
            [
              h.el('p', {}, ['Inspecting implementation details...']),
              thinkingPlainPre,
              thinkingNative.pre
            ]
          )
        ])
      ])
    ]),
    h.el('div', { class: 'px-2 py-1', 'data-testid': 'planner-response-text' }, [
      officialPlainPre,
      officialNative.pre
    ])
  ]);
  main.appendChild(turn);

  assert.equal(isInsideThoughtContainer(thinkingPlainPre), true);
  assert.equal(isInsideThoughtContainer(thinkingNative.pre), true);
  assert.equal(shouldSkipPre(thinkingPlainPre), true);
  assert.equal(shouldSkipPre(thinkingNative.pre), true);
  assert.equal(isInsideThoughtContainer(officialPlainPre), false);
  assert.equal(isInsideThoughtContainer(officialNative.pre), false);

  const ctrl = createCodeBlockCollapseController({
    document: h.doc,
    window: {},
    lang: 'zh-CN',
    prefs: { enabled: true, thresholdLines: 12, previewLines: 6 }
  });
  ctrl.scanOnce();

  const enhancer = createCodeBlockEnhancer({ document: h.doc, lang: 'zh-CN', enabled: true });
  enhancer.enhanceAll(main);

  assert.equal(thinkingPlainPre.getAttribute(CODE_COLLAPSE_STATE_ATTR), null);
  assert.equal(
    thinkingPlainPre.nextElementSibling?.getAttribute(CODE_COLLAPSE_BAR_ATTR) || null,
    null
  );
  assert.equal(thinkingPlainPre.nextElementSibling?.getAttribute('data-ag-cb-bar') || null, null);
  assert.equal(thinkingPlainPre.getAttribute('data-ag-cb-enhanced'), null);

  assert.equal(thinkingNative.pre.getAttribute(CODE_COLLAPSE_STATE_ATTR), null);
  assert.equal(thinkingNative.codeBlock.getAttribute(CODE_COLLAPSE_TARGET_ATTR), null);
  assert.equal(thinkingNative.pre.nextElementSibling, null);
  assert.equal(thinkingNative.pre.getAttribute('data-ag-cb-enhanced'), null);

  assert.equal(officialPlainPre.getAttribute(CODE_COLLAPSE_STATE_ATTR), 'true');
  assert.equal(officialPlainPre.nextElementSibling?.getAttribute(CODE_COLLAPSE_BAR_ATTR), 'true');
  assert.equal(officialPlainPre.getAttribute('data-ag-cb-enhanced'), 'true');

  assert.equal(officialNative.pre.getAttribute(CODE_COLLAPSE_STATE_ATTR), 'true');
  assert.equal(officialNative.codeBlock.getAttribute(CODE_COLLAPSE_TARGET_ATTR), 'true');
  assert.equal(officialNative.pre.nextElementSibling?.getAttribute(CODE_COLLAPSE_BAR_ATTR), 'true');

  ctrl.dispose();
  enhancer.dispose();
});

test('Side-question / subagent J0 thinking without data-testid (EN & translated ZH) skips collapse, and fallback path in command-palette-and-nav also skips', () => {
  const h = createDomHarness();
  const main = h.el('main', { 'data-testid': 'conversation-view' });
  h.body.appendChild(main);

  const enSidePre = h.makePlainPre(16, 'en-side');
  const zhSidePre = h.makePlainPre(16, 'zh-side');
  const activeSidePre = h.makePlainPre(16, 'active-side');

  main.appendChild(
    h.el('div', { class: 'relative' }, [
      h.el('button', { type: 'button', 'aria-label': 'Thought for 8s', 'aria-expanded': 'true' }, [
        h.el('span', { class: 'text-secondary-foreground text-sm font-medium' }, ['Thought for 8s'])
      ]),
      h.el('div', { class: 'overflow-y-auto' }, [
        h.el('div', {}, [h.el('div', { class: 'pl-2 border-l border-border mt-1' }, [enSidePre])])
      ])
    ])
  );

  main.appendChild(
    h.el('div', { class: 'relative' }, [
      h.el('button', { type: 'button', 'aria-expanded': 'true' }, [
        h.el('span', {}, ['已思考 12 秒'])
      ]),
      h.el('div', { class: 'overflow-y-auto' }, [
        h.el('div', {}, [h.el('div', { class: 'pl-2 border-l border-border mt-1' }, [zhSidePre])])
      ])
    ])
  );

  main.appendChild(
    h.el('div', { class: 'relative' }, [
      h.el('button', { type: 'button', 'aria-expanded': 'true' }, [
        h.el('span', { class: 'opacity-70 animate-pulse' }, ['Thinking...'])
      ]),
      h.el('div', { class: 'overflow-y-auto' }, [h.el('div', {}, [activeSidePre])])
    ])
  );

  const ctrl = createCodeBlockCollapseController({
    document: h.doc,
    window: {},
    lang: 'zh-CN',
    prefs: { enabled: true }
  });
  ctrl.scanOnce();

  const savedGlobal = globalThis.AGCodeBlockCollapse;
  delete globalThis.AGCodeBlockCollapse;
  try {
    const enhancer = createCodeBlockEnhancer({ document: h.doc, lang: 'zh-CN', enabled: true });
    enhancer.enhanceAll(main);
    for (const pre of [enSidePre, zhSidePre, activeSidePre]) {
      assert.equal(pre.getAttribute(CODE_COLLAPSE_STATE_ATTR), null);
      assert.equal(pre.nextElementSibling, null);
      assert.equal(pre.getAttribute('data-ag-cb-enhanced'), null);
    }
    enhancer.dispose();
  } finally {
    if (savedGlobal !== undefined) globalThis.AGCodeBlockCollapse = savedGlobal;
  }
  ctrl.dispose();
});

test('Legacy thought containers and <details><summary>Thought...</summary> skip collapse, while non-thought <details>, worked-for-collapsible steps, and untagged sibling responses collapse normally', () => {
  const h = createDomHarness();
  const main = h.el('main', { 'data-testid': 'conversation-view' });
  h.body.appendChild(main);

  const legacyTestIdPre = h.makePlainPre(16, 'legacy-tid');
  const legacyClassPre = h.makePlainPre(16, 'legacy-cls');
  const attrMarkedPre = h.makePlainPre(16, 'attr-marked');
  const thoughtDetailsPre = h.makePlainPre(16, 'thought-details');
  const normalDetailsPre = h.makePlainPre(16, 'normal-details');
  const workedForToolPre = h.makePlainPre(16, 'worked-for-tool');
  const workedForInnerThoughtPre = h.makePlainPre(16, 'worked-for-thought');
  const officialAfterExpandedCardPre = h.makePlainPre(16, 'official-after-card');
  const officialAfterCollapsedCardPre = h.makePlainPre(16, 'official-after-collapsed');
  const thinThoughtPre = h.makePlainPre(16, 'thin-thought');
  const officialAfterThinThoughtPre = h.makePlainPre(16, 'official-after-thin');
  const officialDetailsThoughtExamplePre = h.makePlainPre(16, 'official-example-details');

  main.appendChild(h.el('div', { 'data-testid': 'thought-content' }, [legacyTestIdPre]));
  main.appendChild(h.el('div', { class: 'thought-collapsible-body' }, [legacyClassPre]));
  main.appendChild(h.el('div', { 'data-ag-thought-body': 'true' }, [attrMarkedPre]));
  main.appendChild(
    h.el('details', { open: 'true' }, [h.el('summary', {}, ['Thought for 5s']), thoughtDetailsPre])
  );
  main.appendChild(
    h.el('details', { open: 'true' }, [
      h.el('summary', {}, ['1. .gitattributes']),
      normalDetailsPre
    ])
  );

  // worked-for-collapsible containing both a tool step <pre> and a nested thinking card
  main.appendChild(
    h.el('div', { class: 'relative' }, [
      h.el('button', { 'data-testid': 'worked-for-collapsible', 'aria-expanded': 'true' }, [
        'Worked for 9s'
      ]),
      h.el('div', { class: 'overflow-y-auto' }, [
        h.el('div', { 'data-testid': 'worked-for-collapsible' }, [
          h.el('div', { class: 'tool-step' }, [workedForToolPre]),
          h.el('div', { class: 'relative' }, [
            h.el(
              'button',
              { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' },
              ['Thought for 4s']
            ),
            h.el('div', { class: 'overflow-y-auto' }, [
              h.el('div', { 'data-testid': 'thinking-collapsible-content' }, [
                workedForInnerThoughtPre
              ])
            ])
          ])
        ])
      ])
    ])
  );

  // Turn 1: expanded thinking card followed by untagged official response
  main.appendChild(
    h.el('div', { class: 'flex flex-col gap-0.5' }, [
      h.el('div', { class: 'relative' }, [
        h.el('button', { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' }, [
          'Thought for 8s'
        ]),
        h.el('div', { class: 'overflow-y-auto' }, [
          h.el('div', { class: 'markdown-body' }, [h.el('p', {}, ['Thinking step'])])
        ])
      ]),
      h.el('div', { class: 'px-2 py-1' }, [
        h.el('div', { class: 'markdown-body' }, [officialAfterExpandedCardPre])
      ])
    ])
  );

  // Turn 2: collapsed thinking card followed by untagged official response
  main.appendChild(
    h.el('div', { class: 'flex flex-col gap-0.5' }, [
      h.el('div', { class: 'relative' }, [
        h.el(
          'button',
          { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'false' },
          ['Thought for 3s']
        )
      ]),
      h.el('div', { class: 'px-2 py-1' }, [
        h.el('div', { class: 'markdown-body' }, [officialAfterCollapsedCardPre])
      ])
    ])
  );

  // Turn 3: thin trigger wrapper -> thought body -> trailing untagged official response
  main.appendChild(
    h.el('div', { class: 'flex flex-col gap-0.5' }, [
      h.el('div', { class: 'header-only-thin-box' }, [
        h.el('button', { 'data-testid': 'thinking-collapsible-trigger', 'aria-expanded': 'true' }, [
          'Thought for 6s'
        ])
      ]),
      h.el('div', { class: 'markdown-body' }, [thinThoughtPre]),
      h.el('div', { class: 'markdown-body' }, [officialAfterThinThoughtPre])
    ])
  );

  // Official planner response containing an illustrative <details><summary>Thought for 5s</summary>
  main.appendChild(
    h.el('div', { 'data-testid': 'planner-response-text' }, [
      h.el('details', { open: 'true' }, [
        h.el('summary', {}, ['Thought for 5s']),
        officialDetailsThoughtExamplePre
      ])
    ])
  );

  const ctrl = createCodeBlockCollapseController({
    document: h.doc,
    window: {},
    lang: 'zh-CN',
    prefs: { enabled: true }
  });
  ctrl.scanOnce();

  const shouldBeSkipped = [
    ['legacyTestIdPre', legacyTestIdPre],
    ['legacyClassPre', legacyClassPre],
    ['attrMarkedPre', attrMarkedPre],
    ['thoughtDetailsPre', thoughtDetailsPre],
    ['workedForInnerThoughtPre', workedForInnerThoughtPre],
    ['thinThoughtPre', thinThoughtPre]
  ];
  for (const [name, pre] of shouldBeSkipped) {
    assert.equal(
      pre.getAttribute(CODE_COLLAPSE_STATE_ATTR),
      null,
      `${name} should NOT be collapsed`
    );
    assert.equal(pre.nextElementSibling, null, `${name} should NOT get a collapse bar`);
  }

  const shouldCollapse = [
    ['normalDetailsPre', normalDetailsPre],
    ['workedForToolPre', workedForToolPre],
    ['officialAfterExpandedCardPre', officialAfterExpandedCardPre],
    ['officialAfterCollapsedCardPre', officialAfterCollapsedCardPre],
    ['officialAfterThinThoughtPre', officialAfterThinThoughtPre],
    ['officialDetailsThoughtExamplePre', officialDetailsThoughtExamplePre]
  ];
  for (const [name, pre] of shouldCollapse) {
    assert.equal(
      pre.getAttribute(CODE_COLLAPSE_STATE_ATTR),
      'true',
      `${name} MUST remain collapsed`
    );
    assert.equal(
      pre.nextElementSibling?.getAttribute(CODE_COLLAPSE_BAR_ATTR),
      'true',
      `${name} MUST keep collapse bar`
    );
  }

  ctrl.dispose();
});

test('Previously enhanced <pre> automatically detaches collapse bar and quick-action bar once marked inside a thought container', () => {
  const h = createDomHarness();
  const main = h.el('main', { 'data-testid': 'conversation-view' });
  h.body.appendChild(main);

  const hostBox = h.el('div', { class: 'dynamic-box' });
  const pre = h.makePlainPre(18, 'late-thought');
  hostBox.appendChild(pre);
  main.appendChild(hostBox);

  const ctrl = createCodeBlockCollapseController({
    document: h.doc,
    window: {},
    lang: 'zh-CN',
    prefs: { enabled: true }
  });
  const enhancer = createCodeBlockEnhancer({ document: h.doc, lang: 'zh-CN', enabled: true });

  ctrl.scanOnce();
  enhancer.mountPre(pre);
  assert.equal(pre.getAttribute(CODE_COLLAPSE_STATE_ATTR), 'true');
  assert.equal(pre.getAttribute('data-ag-cb-enhanced'), 'true');
  assert.equal(pre.nextElementSibling?.getAttribute(CODE_COLLAPSE_BAR_ATTR), 'true');

  hostBox.setAttribute('data-ag-thought-body', 'true');
  ctrl.scanOnce();
  enhancer.mountPre(pre);

  assert.equal(pre.getAttribute(CODE_COLLAPSE_STATE_ATTR), null);
  assert.equal(pre.getAttribute('data-ag-code-collapse-enhanced'), null);
  assert.equal(pre.getAttribute('data-ag-cb-enhanced'), null);
  assert.equal(pre.nextElementSibling, null);

  ctrl.dispose();
  enhancer.dispose();
});

function findBrowser() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean);
  return (
    candidates.find((p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    }) || null
  );
}

async function runInChromium(html, routes = {}) {
  const browserPath = findBrowser();
  if (!browserPath) return { skipped: true };

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(html);
      return;
    }
    if (Object.hasOwn(routes, reqPath)) {
      const entry = routes[reqPath];
      res.writeHead(200, {
        'Content-Type': entry.contentType || 'application/javascript; charset=utf-8',
        Connection: 'close'
      });
      res.end(entry.body);
      return;
    }
    res.writeHead(404, { Connection: 'close' });
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-thinking-collapse-chrome-'));
  let cdpProc = null;
  try {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--mute-audio',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--window-size=1280,900',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      `http://127.0.0.1:${port}/`
    ];
    cdpProc = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let wsUrl = '';
    const deadline = Date.now() + 15000;
    await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const onData = (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          wsUrl = m[1];
          cleanup();
          resolve();
        }
      };
      const onExit = (code) => {
        cleanup();
        reject(new Error(`Browser exited early (${code}): ${stderrBuf.slice(0, 400)}`));
      };
      const timer = setInterval(() => {
        if (Date.now() > deadline) {
          cleanup();
          reject(new Error(`Timed out waiting for DevTools URL: ${stderrBuf.slice(0, 400)}`));
        }
      }, 100);
      const cleanup = () => {
        clearInterval(timer);
        cdpProc.stderr?.off('data', onData);
        cdpProc.off('exit', onExit);
      };
      cdpProc.stderr?.on('data', onData);
      cdpProc.on('exit', onExit);
    });

    const dbgPort = new URL(wsUrl).port;
    let pageTarget = null;
    for (let i = 0; i < 40; i += 1) {
      const list = await new Promise((resolve, reject) => {
        http
          .get({ host: '127.0.0.1', port: dbgPort, path: '/json', agent: false }, (r) => {
            let buf = '';
            r.on('data', (d) => {
              buf += d.toString('utf8');
            });
            r.on('end', () => {
              try {
                resolve(JSON.parse(buf));
              } catch (e) {
                reject(e);
              }
            });
          })
          .on('error', reject);
      });
      pageTarget = (Array.isArray(list) ? list : []).find(
        (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
      );
      if (pageTarget?.webSocketDebuggerUrl) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected Chromium page target');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    let rpcId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data || '{}'));
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result);
      }
    });
    const cdpCall = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++rpcId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalVal = async (expression) => {
      const r = await cdpCall('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true
      });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.text || 'JS eval error');
      return r?.result?.value;
    };
    try {
      await cdpCall('Runtime.enable');
      for (let i = 0; i < 120; i += 1) {
        const state = await evalVal(
          '({ done: Boolean(window.__TEST_DONE__), err: window.__TEST_ERROR__ || null })'
        );
        if (state?.err) throw new Error(`Page error: ${state.err}`);
        if (state?.done) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return { skipped: false, result: await evalVal('window.__TEST_RESULT__') };
    } finally {
      try {
        ws.close();
      } catch {}
    }
  } finally {
    if (cdpProc) {
      if (process.platform === 'win32' && cdpProc.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(cdpProc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5000
          });
        } catch {}
      }
      try {
        cdpProc.kill('SIGKILL');
      } catch {}
      try {
        cdpProc.stdout?.destroy();
      } catch {}
      try {
        cdpProc.stderr?.destroy();
      } catch {}
      try {
        cdpProc.unref();
      } catch {}
    }
    try {
      server.closeIdleConnections?.();
    } catch {}
    try {
      server.closeAllConnections?.();
    } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      t.unref?.();
      try {
        server.close(() => {
          clearTimeout(t);
          resolve();
        });
      } catch {
        clearTimeout(t);
        resolve();
      }
    });
    try {
      server.unref?.();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

test('Chromium E2E: thinking-collapsible-content & side-question J0 keep full unclipped height without mask/bars while planner-response-text collapses cleanly', async (t) => {
  const cbcSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'code-block-collapse.js'),
    'utf8'
  );
  const cmdkSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'renderer', 'command-palette-and-nav.js'),
    'utf8'
  );

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 16px; background: #1e222a; color: #e5e7eb; font-family: system-ui, monospace; font-size: 16px; }
  .thinking-scroll { max-height: 200px; overflow-y: auto; }
  .md-code-surface { border: 1px solid rgba(255,255,255,0.14); border-radius: 10px; padding: 8px 12px; background: #262b36; }
  .code-block { line-height: 22px; font-size: 14px; }
  .code-line { height: 22px; white-space: pre; }
</style>
</head>
<body>
  <main data-testid="conversation-view">
    <div class="flex flex-col gap-0.5">
      <div class="relative">
        <button type="button" data-testid="thinking-collapsible-trigger" aria-expanded="true">Thought for 11s</button>
        <div class="thinking-scroll overflow-y-auto">
          <div>
            <div data-testid="thinking-collapsible-content">
              <pre id="thinking-native-pre"></pre>
              <pre id="thinking-stream-pre"><code></code></pre>
            </div>
          </div>
        </div>
      </div>
      <div class="relative">
        <button type="button" aria-label="Thought for 6s" aria-expanded="true"><span>Thought for 6s</span></button>
        <div class="thinking-scroll overflow-y-auto">
          <div>
            <div class="pl-2 border-l border-border mt-1">
              <pre id="side-thinking-pre"></pre>
            </div>
          </div>
        </div>
      </div>
      <div data-testid="planner-response-text">
        <pre id="official-native-pre"></pre>
      </div>
    </div>
  </main>
  <script src="/code-block-collapse.js"></script>
  <script src="/command-palette-and-nav.js"></script>
  <script>
    (async function () {
      try {
        function fillNativePre(preEl, count, prefix) {
          const surface = document.createElement('div');
          surface.className = 'md-code-surface';
          const cb = document.createElement('div');
          cb.className = 'code-block';
          for (let i = 1; i <= count; i += 1) {
            const line = document.createElement('div');
            line.className = 'code-line';
            const content = document.createElement('span');
            content.className = 'line-content';
            content.textContent = prefix + ' line ' + i;
            line.appendChild(content);
            cb.appendChild(line);
          }
          surface.appendChild(cb);
          preEl.appendChild(surface);
          return cb;
        }

        const thinkingNative = document.getElementById('thinking-native-pre');
        const thinkingNativeCb = fillNativePre(thinkingNative, 20, 'thought');
        const sideThinking = document.getElementById('side-thinking-pre');
        const sideThinkingCb = fillNativePre(sideThinking, 18, 'side');
        const officialNative = document.getElementById('official-native-pre');
        const officialNativeCb = fillNativePre(officialNative, 20, 'official');

        const ctrl = window.AGCodeBlockCollapse.createCodeBlockCollapseController({
          document,
          window,
          lang: 'zh-CN',
          prefs: { enabled: true, thresholdLines: 12, previewLines: 6 }
        });
        ctrl.start();

        const enhancer = window.AGCommandPaletteAndNav.createCodeBlockEnhancer({
          document,
          lang: 'zh-CN',
          enabled: true
        });
        enhancer.enhanceAll();

        // Simulate streaming growth inside thinking-stream-pre (20 lines)
        const streamPre = document.getElementById('thinking-stream-pre');
        const streamCode = streamPre.querySelector('code');
        streamCode.textContent = Array.from({ length: 20 }, (_, i) => 'streaming thought line ' + (i + 1)).join('\\n');
        await new Promise((r) => setTimeout(r, 320));

        const thStyle = getComputedStyle(thinkingNativeCb);
        const sideStyle = getComputedStyle(sideThinkingCb);
        const offStyle = getComputedStyle(officialNativeCb);

        window.__TEST_RESULT__ = {
          thinkingCollapsedAttr: thinkingNative.getAttribute('data-ag-code-collapsed'),
          thinkingMaxHeight: thStyle.maxHeight,
          thinkingMask: thStyle.webkitMaskImage || thStyle.maskImage,
          thinkingFullHeight: thinkingNativeCb.getBoundingClientRect().height,
          thinkingHasBar: Boolean(thinkingNative.nextElementSibling?.getAttribute?.('data-ag-code-collapse-bar')),
          thinkingCbEnhanced: thinkingNative.getAttribute('data-ag-cb-enhanced'),
          streamCollapsedAttr: streamPre.getAttribute('data-ag-code-collapsed'),
          streamHasBar: Boolean(streamPre.nextElementSibling?.getAttribute?.('data-ag-code-collapse-bar')),
          sideCollapsedAttr: sideThinking.getAttribute('data-ag-code-collapsed'),
          sideMaxHeight: sideStyle.maxHeight,
          sideFullHeight: sideThinkingCb.getBoundingClientRect().height,
          sideHasBar: Boolean(sideThinking.nextElementSibling?.getAttribute?.('data-ag-code-collapse-bar')),
          sideCbEnhanced: sideThinking.getAttribute('data-ag-cb-enhanced'),
          officialCollapsedAttr: officialNative.getAttribute('data-ag-code-collapsed'),
          officialMaxHeight: offStyle.maxHeight,
          officialHeight: officialNativeCb.getBoundingClientRect().height,
          officialHasBar: Boolean(officialNative.nextElementSibling?.getAttribute?.('data-ag-code-collapse-bar'))
        };
        window.__TEST_DONE__ = true;
      } catch (err) {
        window.__TEST_ERROR__ = String(err && err.stack ? err.stack : err);
      }
    })();
  </script>
</body>
</html>`;

  const run = await runInChromium(html, {
    '/code-block-collapse.js': { body: cbcSrc },
    '/command-palette-and-nav.js': { body: cmdkSrc }
  });
  if (run.skipped) {
    t.skip('No local Chromium/Edge binary available');
    return;
  }

  const r = run.result;
  assert.equal(r.thinkingCollapsedAttr, null);
  assert.equal(r.thinkingMaxHeight, 'none');
  assert.equal(r.thinkingMask, 'none');
  assert.ok(
    r.thinkingFullHeight >= 400,
    `Expected full unclipped thinking code height >= 400px, got ${r.thinkingFullHeight}`
  );
  assert.equal(r.thinkingHasBar, false);
  assert.equal(r.thinkingCbEnhanced, null);

  assert.equal(r.streamCollapsedAttr, null);
  assert.equal(r.streamHasBar, false);

  assert.equal(r.sideCollapsedAttr, null);
  assert.equal(r.sideMaxHeight, 'none');
  assert.ok(
    r.sideFullHeight >= 350,
    `Expected full unclipped side thinking code height >= 350px, got ${r.sideFullHeight}`
  );
  assert.equal(r.sideHasBar, false);
  assert.equal(r.sideCbEnhanced, null);

  assert.equal(r.officialCollapsedAttr, 'true');
  assert.notEqual(r.officialMaxHeight, 'none');
  assert.ok(
    r.officialHeight < 200,
    `Expected collapsed official code height < 200px, got ${r.officialHeight}`
  );
  assert.equal(r.officialHasBar, true);
});
