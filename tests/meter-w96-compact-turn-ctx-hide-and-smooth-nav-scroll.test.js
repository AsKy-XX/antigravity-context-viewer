'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { buildRenderer } = require(path.join(ROOT, 'scripts', 'build-renderer.js'));
const { findBrowserExecutable, CdpClient } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const HTTP_LOOPBACK = ['http:', '', '127.0.0.1'].join('/');

async function allocateFreeTcpPort() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const freePort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return freePort;
}

function readRepoUtf8(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractFunctionBlock(src, marker) {
  const startIdx = src.indexOf(marker);
  assert.ok(startIdx >= 0, `Missing marker: ${marker}`);
  const braceOpen = src.indexOf('{', startIdx);
  assert.ok(braceOpen >= 0, `Missing opening brace for: ${marker}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = braceOpen; i < src.length; i += 1) {
    const ch = src[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      if (inSingle || inDouble || inTemplate) escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return src.slice(startIdx, i + 1);
      }
    }
  }
  throw new Error(`Unbalanced braces for: ${marker}`);
}

function createUnitScrollHarness({
  quantizeStep = 0,
  liteMode = false,
  reducedMotion = false
} = {}) {
  const mainSrc = readRepoUtf8('src/renderer/main.js');
  const scrollFnCode = extractFunctionBlock(
    mainSrc,
    'const scrollElementIntoViewport = (el, cid, idx) =>'
  );

  let clockMs = 1000;
  let nextRafId = 1;
  const rafQueue = new Map();
  const listeners = new Map();

  let rawScrollTop = 0;
  const scroller = {
    scrollHeight: 6000,
    clientHeight: 600,
    get scrollTop() {
      return rawScrollTop;
    },
    set scrollTop(val) {
      if (quantizeStep > 0) {
        rawScrollTop = Math.round(val / quantizeStep) * quantizeStep;
      } else {
        rawScrollTop = val;
      }
    },
    getBoundingClientRect() {
      return { top: 50, bottom: 650, left: 0, right: 800, width: 800, height: 600 };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (set) {
        for (const fn of Array.from(set)) fn(ev);
      }
    }
  };

  function makeTargetEl(offsetTopInContent, label = 'Turn question') {
    const stateObj = { offsetTop: offsetTopInContent };
    return {
      isConnected: true,
      textContent: label,
      _state: stateObj,
      getBoundingClientRect() {
        const top = 50 + stateObj.offsetTop - scroller.scrollTop;
        return { top, bottom: top + 40, left: 20, right: 760, width: 740, height: 40 };
      }
    };
  }

  const rootAttrs = new Map();
  if (liteMode) rootAttrs.set('data-ag-lite-mode', 'true');

  const sandbox = {
    Math,
    Number,
    String,
    Boolean,
    Object,
    Date: { now: () => Math.round(clockMs) },
    performance: { now: () => clockMs },
    requestAnimationFrame: (fn) => {
      const id = nextRafId++;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame: (id) => {
      rafQueue.delete(id);
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    document: {
      documentElement: {
        getAttribute: (k) => (rootAttrs.has(k) ? rootAttrs.get(k) : null)
      }
    },
    window: {
      matchMedia: (q) => ({
        matches: Boolean(reducedMotion && String(q).includes('prefers-reduced-motion'))
      })
    },
    activeScrollCancel: null,
    navAnchor: null,
    lastNavTurnIdx: null,
    lastNavSessionId: '',
    cancelActiveNavScroll: () => {
      if (typeof sandbox.activeScrollCancel === 'function') {
        sandbox.activeScrollCancel();
        sandbox.activeScrollCancel = null;
      }
    },
    findScrollContainer: () => scroller,
    scrollTargetWithinLocalPaneScroller: () => {},
    flashNavTargetEl: () => {},
    resolveCmdPaletteSessionId: () => '11111111-1111-4111-8111-111111111111',
    normalizeCmdPaletteSessionId: (v) => String(v || '')
  };

  vm.createContext(sandbox);
  const scrollElementIntoViewport = vm.runInContext(
    `(() => { ${scrollFnCode}; return scrollElementIntoViewport; })()`,
    sandbox
  );

  function stepFrame(dtMs) {
    clockMs += dtMs;
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, fn] of pending) {
      fn(clockMs);
    }
  }

  return {
    scroller,
    listeners,
    rafQueue,
    sandbox,
    makeTargetEl,
    scrollElementIntoViewport,
    stepFrame,
    getClockMs: () => clockMs
  };
}

function runSimulatedJumpBenchmark({ dtMs, direction, quantizeStep = 0 }) {
  const h = createUnitScrollHarness({ quantizeStep });
  const startScrollTop = direction === 'down' ? 200 : 1400;
  const targetOffsetTop = direction === 'down' ? 1418 : 218;
  h.scroller.scrollTop = startScrollTop;
  const el = h.makeTargetEl(targetOffsetTop, `Question ${direction}`);

  const tStart = h.getClockMs();
  h.scrollElementIntoViewport(el, '11111111-1111-4111-8111-111111111111', 2);
  const syncJumpPx = Math.abs(h.scroller.scrollTop - startScrollTop);

  const animMs = Math.round(Math.min(480, Math.max(260, 220 + Math.sqrt(1200) * 4.2)));
  const samples = [];
  let guard = 0;
  while (h.rafQueue.size > 0 && guard < 2000) {
    guard += 1;
    h.stepFrame(dtMs);
    const elapsed = h.getClockMs() - tStart;
    const moved = h.scroller.scrollTop - startScrollTop;
    const signedMoved = direction === 'down' ? moved : -moved;
    samples.push({
      elapsed,
      scrollTop: h.scroller.scrollTop,
      signedMoved,
      progress: signedMoved / 1200,
      relTop: el.getBoundingClientRect().top - h.scroller.getBoundingClientRect().top
    });
  }

  const findNearest = (targetMs) => {
    let best = samples[0];
    for (const s of samples) {
      if (Math.abs(s.elapsed - targetMs) < Math.abs(best.elapsed - targetMs)) {
        best = s;
      }
    }
    return best;
  };

  return {
    animMs,
    syncJumpPx,
    at50ms: findNearest(50),
    atHalfAnim: findNearest(animMs * 0.5),
    atEndAnim: findNearest(animMs),
    finalSample: samples[samples.length - 1],
    samples,
    listenersRemaining:
      (h.listeners.get('wheel')?.size || 0) + (h.listeners.get('touchmove')?.size || 0)
  };
}

test('W96-Unit-1: source contract preserves legacy turn-ctx-btn hooks, compact CSS hide rules, and STABILIZE_MS=900', () => {
  const src = readRepoUtf8('src/renderer/main.js');
  const forbiddenProp = ['will', 'change'].join('-');
  const scrollBlock = extractFunctionBlock(
    src,
    'const scrollElementIntoViewport = (el, cid, idx) =>'
  );
  assert.equal(scrollBlock.includes(forbiddenProp), false);
  assert.match(src, /function syncTurnFooterCompactCtxButtons\(/);
  assert.match(
    src,
    /row\.querySelector\?\.\('button\.agy-button-icon:not\(\[data-ag-turn-ctx-btn\]\)'\)/
  );
  assert.match(
    src,
    /if \(badge\.nextElementSibling !== btn\) badge\.after \? badge\.after\(btn\) : row\.insertBefore\(btn, badge\.nextSibling\);/
  );
  assert.match(src, /const btn = ev\.target\?\.closest\?\.\('\[data-ag-turn-ctx-btn\]'\);/);
  assert.match(
    src,
    /toggleContextSidebarForTurn\(btn\.getAttribute\('data-ag-pane-session-id'\) \|\| ''\)/
  );
  assert.match(
    src,
    /if \(isContextSidebarShowingSession\(sessionId\)\) return closeContextSidebarFromTurn\(\);/
  );
  assert.match(
    src,
    /document\.querySelectorAll\('\[data-ag-turn-ctx-btn\]'\)\.forEach\(n => n\.remove\?\.\(\)\);/
  );
  assert.match(
    src,
    /:root\[data-ag-display-mode="compact"\]\s+\.ag-cm-turn-ctx-btn\s*\{\s*display:\s*none\s*!important;\s*\}/
  );
  assert.match(
    src,
    /:root\[data-ag-display-mode="compact"\]\[data-ag-turn-footer-on="true"\]\s+\[data-testid="cascade-system-message-toolbar"\]\[data-ag-has-turn-footer="true"\]:not\(\[data-ag-turn-footer-flow="true"\]\)\s+\.ag-cm-turn-footer\s*\{\s*inset-inline-start:\s*4px\s*!important;\s*max-width:\s*calc\(100%\s*-\s*10px\)\s*!important;\s*\}/
  );
  assert.match(src, /const STABILIZE_MS = 900;/);
});

test('W96-Unit-2: 60Hz vs 500Hz refresh-rate-independent scroll trajectory across 1200px up & down jumps, wheel cancel, virtualizer stabilization, and reduced-motion/lite-mode', () => {
  for (const quantizeStep of [0, 1]) {
    for (const direction of ['down', 'up']) {
      const run60 = runSimulatedJumpBenchmark({ dtMs: 1000 / 60, direction, quantizeStep });
      const run500 = runSimulatedJumpBenchmark({ dtMs: 2, direction, quantizeStep });

      assert.equal(run60.syncJumpPx, 0, 'Frame 0 synchronous jump must be 0px at 60Hz');
      assert.equal(run500.syncJumpPx, 0, 'Frame 0 synchronous jump must be 0px at 500Hz');

      assert.ok(
        run60.at50ms.progress > 0 && run60.at50ms.progress < 0.15,
        `60Hz progress at ~50ms must be < 15%, got ${(run60.at50ms.progress * 100).toFixed(2)}%`
      );
      assert.ok(
        run500.at50ms.progress > 0 && run500.at50ms.progress < 0.15,
        `500Hz progress at ~50ms must be < 15%, got ${(run500.at50ms.progress * 100).toFixed(2)}%`
      );

      assert.ok(
        run60.atHalfAnim.progress >= 0.45 && run60.atHalfAnim.progress <= 0.55,
        `60Hz midpoint progress must be 45%-55%, got ${(run60.atHalfAnim.progress * 100).toFixed(2)}%`
      );
      assert.ok(
        run500.atHalfAnim.progress >= 0.45 && run500.atHalfAnim.progress <= 0.55,
        `500Hz midpoint progress must be 45%-55%, got ${(run500.atHalfAnim.progress * 100).toFixed(2)}%`
      );
      assert.ok(
        Math.abs(run60.atHalfAnim.progress - run500.atHalfAnim.progress) < 0.03,
        `60Hz vs 500Hz midpoint difference must be < 3%, got ${(Math.abs(run60.atHalfAnim.progress - run500.atHalfAnim.progress) * 100).toFixed(2)}%`
      );

      for (const run of [run60, run500]) {
        for (let i = 1; i < run.samples.length; i += 1) {
          assert.ok(
            run.samples[i].signedMoved >= run.samples[i - 1].signedMoved - 1e-6,
            `Trajectory must be monotonic (${direction}, step ${i})`
          );
        }
        assert.ok(
          Math.abs(run.finalSample.relTop - 18) <= 1.5,
          `Final offset must land within <= 1.5px of TARGET_OFFSET=18, got ${run.finalSample.relTop}`
        );
        assert.equal(run.listenersRemaining, 0, 'Scroller interrupt listeners must be cleaned up');
      }
    }
  }

  const wheelHarness = createUnitScrollHarness();
  wheelHarness.scroller.scrollTop = 200;
  const wheelTarget = wheelHarness.makeTargetEl(1418, 'Wheel interrupt question');
  wheelHarness.scrollElementIntoViewport(wheelTarget, '11111111-1111-4111-8111-111111111111', 1);
  for (let i = 0; i < 6; i += 1) wheelHarness.stepFrame(16.67);
  const topAtWheel = wheelHarness.scroller.scrollTop;
  assert.ok(topAtWheel > 200 && topAtWheel < 900);
  assert.equal(wheelHarness.listeners.get('wheel')?.size, 1);
  assert.equal(wheelHarness.listeners.get('touchmove')?.size, 1);
  wheelHarness.scroller.dispatchEvent({ type: 'wheel' });
  assert.equal(wheelHarness.rafQueue.size, 0, 'Wheel event must cancel pending rAF immediately');
  assert.equal(wheelHarness.sandbox.activeScrollCancel, null);
  assert.equal(wheelHarness.listeners.get('wheel')?.size || 0, 0);
  assert.equal(wheelHarness.listeners.get('touchmove')?.size || 0, 0);
  wheelHarness.stepFrame(16.67);
  assert.equal(wheelHarness.scroller.scrollTop, topAtWheel);

  const driftHarness = createUnitScrollHarness();
  driftHarness.scroller.scrollTop = 200;
  const driftTarget = driftHarness.makeTargetEl(1418, 'Virtualizer drift question');
  driftHarness.scrollElementIntoViewport(driftTarget, '11111111-1111-4111-8111-111111111111', 1);
  for (let i = 0; i < 25; i += 1) driftHarness.stepFrame(16.67);
  assert.ok(Math.abs(driftHarness.scroller.scrollTop - 1400) <= 1.5);
  driftTarget._state.offsetTop += 60;
  driftHarness.stepFrame(16.67);
  const firstNudgeMoved = driftHarness.scroller.scrollTop - 1400;
  assert.ok(
    firstNudgeMoved > 10 && firstNudgeMoved < 30,
    `Stabilization phase should smoothly nudge ~32% instead of 100% snapping, got ${firstNudgeMoved}`
  );
  while (driftHarness.rafQueue.size > 0) driftHarness.stepFrame(16.67);
  assert.ok(Math.abs(driftHarness.scroller.scrollTop - 1460) <= 1.5);

  for (const fastOpts of [{ liteMode: true }, { reducedMotion: true }]) {
    const fastH = createUnitScrollHarness(fastOpts);
    fastH.scroller.scrollTop = 200;
    const fastTarget = fastH.makeTargetEl(1418, 'Instant jump');
    fastH.scrollElementIntoViewport(fastTarget, '11111111-1111-4111-8111-111111111111', 1);
    assert.equal(fastH.scroller.scrollTop, 1400);
    assert.equal(fastH.rafQueue.size, 0);
  }
});

function buildW96E2ePageHtml(cid) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>W96 Compact Turn Ctx & Smooth Nav Scroll E2E</title>
<style>
  :root {
    --background: #141414;
    --foreground: #ececef;
    --card: #1c1c1f;
    --muted: #1b1b1e;
    --muted-foreground: #94a3b8;
    --border: rgba(255, 255, 255, 0.12);
    --accent: rgba(128, 128, 128, 0.16);
    --primary: #3b82f6;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: var(--background);
    color: var(--foreground);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    overflow: hidden;
  }
  .workbench {
    display: flex;
    width: 100vw;
    height: 100vh;
  }
  .chat-column {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .pane-header {
    height: 38px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 0 12px;
    border-bottom: 1px solid var(--border);
    gap: 8px;
  }
  [data-testid="autoscroll-viewport"] {
    position: relative;
    height: 600px;
    flex: 0 0 600px;
    overflow-y: auto;
    padding: 0 24px;
  }
  .scroll-canvas {
    position: relative;
    height: 4600px;
    width: 100%;
  }
  .turn-block {
    position: absolute;
    left: 0;
    right: 0;
    width: 680px;
  }
  .user-q {
    height: 48px;
    padding: 12px 14px;
    border-radius: 10px;
    background: var(--card);
    border: 1px solid var(--border);
    font-size: 13px;
  }
  .assistant-reply {
    margin-top: 12px;
    padding: 12px 14px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.03);
    font-size: 13px;
  }
  .toolbar-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .agy-button-icon {
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--muted-foreground);
    cursor: pointer;
  }
  .composer-wrap {
    margin-top: auto;
    padding: 10px 24px;
    border-top: 1px solid var(--border);
  }
  .aux-sidebar {
    width: 360px;
    flex: 0 0 360px;
    border-left: 1px solid var(--border);
    background: var(--card);
  }
  .aux-sidebar[hidden] { display: none !important; }
</style>
</head>
<body>
<div class="workbench">
  <main class="chat-column" data-testid="conversation-view" data-focused="true" data-cascade-id="${cid}">
    <div class="pane-header" data-testid="pane-titlebar-toolbar">
      <button type="button" data-testid="toggle-aux-sidebar" aria-expanded="false">Aux</button>
      <button type="button" data-testid="toggle-overview-panel" aria-pressed="false">Overview</button>
    </div>
    <div id="chat-scroller" data-testid="autoscroll-viewport">
      <div class="scroll-canvas">
        <div class="turn-block" style="top: 218px;">
          <div class="user-q" id="user-turn-1" data-testid="user-message" data-step-index="1">第一轮提问：检查精简模式工具栏</div>
          <div class="assistant-reply">第一轮回答正文</div>
          <div data-testid="cascade-system-message-toolbar" id="tb-turn-1">
            <div class="toolbar-row">
              <button type="button" class="agy-button-icon" aria-label="Copy">C</button>
              <button type="button" class="agy-button-icon" aria-label="Good">G</button>
            </div>
          </div>
        </div>
        <div class="turn-block" style="top: 1418px;">
          <div class="user-q" id="user-turn-2" data-testid="user-message" data-step-index="3">第二轮提问：验证 60Hz 与 500Hz 平滑跳转</div>
          <div class="assistant-reply">第二轮回答正文</div>
          <div data-testid="cascade-system-message-toolbar" id="tb-turn-2">
            <div class="toolbar-row">
              <button type="button" class="agy-button-icon" aria-label="Copy">C</button>
              <button type="button" class="agy-button-icon" aria-label="Good">G</button>
            </div>
          </div>
        </div>
        <div class="turn-block" style="top: 2618px;">
          <div class="user-q" id="user-turn-3" data-testid="user-message" data-step-index="5">第三轮提问：验证滚轮打断与书签平滑定位</div>
          <div class="assistant-reply">第三轮回答正文</div>
          <div data-testid="cascade-system-message-toolbar" id="tb-turn-3">
            <div class="toolbar-row">
              <button type="button" class="agy-button-icon" aria-label="Copy">C</button>
              <button type="button" class="agy-button-icon" aria-label="Good">G</button>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="composer-wrap" data-testid="composer">
      <textarea aria-label="Chat input" rows="1" style="width:100%;background:transparent;color:inherit;border:1px solid var(--border);border-radius:8px;padding:6px;"></textarea>
      <div class="flex" style="display:flex;justify-content:flex-end;margin-top:4px;">
        <button type="button" aria-label="Send">Send</button>
      </div>
    </div>
  </main>
  <aside class="aux-sidebar" id="mock-aux-sidebar" data-testid="aux-pane-split" data-side-panel-open="false" hidden>
    <div data-testid="overview-panel" id="mock-overview-panel"></div>
  </aside>
</div>
<script>
  (function () {
    try { window.history.replaceState({}, '', '/c/${cid}'); } catch (e) {}
    try {
      localStorage.setItem('ag_display_mode', 'compact');
      localStorage.setItem('ag_dock_position', 'aux');
      localStorage.setItem('ag_question_nav_capsule_enabled', 'true');
    } catch (e) {}
    var prefs = {
      panelLanguage: 'zh-CN',
      themeMode: 'dark',
      displayMode: 'compact',
      dockPosition: 'aux',
      panelDockMode: 'aux',
      showTurnFooterStats: true,
      questionNavCapsuleEnabled: true,
      compactModeToggleGuideSeen: true,
      dualModeShowcaseV1017Seen: true
    };
    window.contextMeterAPI = {
      getSettings: async function () { return { ok: true, displayMode: prefs.displayMode, uiPreferences: Object.assign({}, prefs) }; },
      saveSettings: async function (patch) {
        if (patch && typeof patch === 'object') {
          if (patch.uiPreferences) Object.assign(prefs, patch.uiPreferences);
          if (typeof patch.displayMode === 'string') prefs.displayMode = patch.displayMode;
        }
        return { ok: true, uiPreferences: Object.assign({}, prefs) };
      },
      getPluginState: async function () { return { ok: true, pluginName: 'context-meter', enabled: true, explicit: true }; },
      getRuntimeInfo: async function () { return { ok: true, version: '1.2.36', backendVersion: '1.2.36', backendSource: 'electron-ipc' }; },
      getQuota: async function () { return { ok: true, data: { ok: true, snapshot: { syncState: 'fresh', pools: [] } } }; },
      getAccountsOverview: async function () { return { ok: true, accounts: [], autoSwitch: { enabled: false } }; },
      getTokenHistory: async function () { return { ok: true, ledger: { records: [] } }; },
      scan: async function () {
        return {
          ok: true,
          data: {
            found: true,
            cascadeId: '${cid}',
            conversation: '${cid}',
            model: 'gemini-4-neon-high',
            contextUsed: 96000,
            contextLimit: 1000000,
            turns: 3,
            steps: 6
          }
        };
      },
      getSessionTimeline: async function () {
        return {
          ok: true,
          data: {
            cascadeId: '${cid}',
            turns: [
              { turnIndex: 1, stepIndex: 1 },
              { turnIndex: 2, stepIndex: 3 },
              { turnIndex: 3, stepIndex: 5 }
            ],
            contextFromDb: { groups: [] }
          }
        };
      },
      onUpdate: function () { return function () {}; }
    };
  })();
</script>
<script src="/meter-core.js"></script>
<script src="/meter-renderer.js"></script>
</body>
</html>`;
}

test(
  'W96-Chromium-E2E: compact mode hides per-turn [|] button & shifts footer flush left (4px), full<->compact live syncs, and nav capsule/bookmark glides smoothly at 60Hz & 500Hz',
  { timeout: 90000 },
  async (t) => {
    const browserInfo = findBrowserExecutable();
    const browserExe = typeof browserInfo === 'string' ? browserInfo : browserInfo?.path;
    if (!browserExe) {
      t.skip('No local Chromium/Edge binary found');
      return;
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w96-e2e-'));
    const profileDir = path.join(tmpDir, 'profile');
    const tmpBundlePath = path.join(tmpDir, 'meter-renderer-w96.js');
    fs.mkdirSync(profileDir, { recursive: true });

    buildRenderer({ targetFile: tmpBundlePath });
    const rendererJs = fs.readFileSync(tmpBundlePath, 'utf8');
    const coreJs = readRepoUtf8('lib/meter-core.js');
    const cid = '96969696-9696-4969-9696-969696969696';
    const pageHtml = buildW96E2ePageHtml(cid);

    const server = http.createServer((req, res) => {
      const reqPath = String(req.url || '/').split('?')[0];
      if (reqPath === '/meter-core.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(coreJs);
        return;
      }
      if (reqPath === '/meter-renderer.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(rendererJs);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(pageHtml);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const cdpPort = await allocateFreeTcpPort();

    let proc = null;
    let cdp = null;
    let browserCdp = null;
    try {
      proc = spawn(
        browserExe,
        [
          '--headless=new',
          '--disable-gpu',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-extensions',
          '--disable-background-networking',
          '--window-size=1440,900',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${profileDir}`,
          `${HTTP_LOOPBACK}:${port}/c/${cid}`
        ],
        { stdio: 'ignore', windowsHide: true }
      );

      let wsUrl = '';
      let browserWsUrl = '';
      for (let i = 0; i < 80; i += 1) {
        try {
          const verRes = await fetch(`${HTTP_LOOPBACK}:${cdpPort}/json/version`);
          if (verRes.ok) {
            const verJson = await verRes.json();
            if (verJson?.webSocketDebuggerUrl) browserWsUrl = verJson.webSocketDebuggerUrl;
          }
          const listRes = await fetch(`${HTTP_LOOPBACK}:${cdpPort}/json/list`);
          if (listRes.ok) {
            const targets = await listRes.json();
            const pageTarget = targets.find(
              (item) => item.type === 'page' && String(item.url || '').includes(`:${port}/c/${cid}`)
            );
            if (pageTarget?.webSocketDebuggerUrl) {
              wsUrl = pageTarget.webSocketDebuggerUrl;
              break;
            }
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 120));
      }
      assert.ok(wsUrl, 'Expected Chromium CDP target');
      if (browserWsUrl) {
        browserCdp = new CdpClient(browserWsUrl);
        await browserCdp.connect();
      }

      cdp = new CdpClient(wsUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      for (let i = 0; i < 80; i += 1) {
        const ready = await cdp.evaluate(
          `Boolean(window.__AGContextMeter?.setComposerStateForTest && window.__agRsiProductivityCtrls?.cmd)`
        );
        if (ready) break;
        await new Promise((r) => setTimeout(r, 60));
      }

      const footerResult = await cdp.evaluate(`(() => {
        const api = window.__AGContextMeter;
        const cid = ${JSON.stringify(cid)};
        const calls = [1, 2, 3].flatMap((n) => [
          {
            callId: 'call-' + n + '-a',
            stepIndex: n * 2 - 1,
            attributedModelLabel: 'Gemini 4 Carbon',
            inputTokens: 32000,
            cacheReadTokens: 24000,
            outputTokens: 1400,
            streamingTps: 98
          },
          {
            callId: 'call-' + n + '-b',
            stepIndex: n * 2,
            attributedModelLabel: 'Gemini 4 Carbon',
            inputTokens: 34000,
            cacheReadTokens: 25000,
            outputTokens: 1800,
            streamingTps: 102
          }
        ]);
        const tl = {
          cascadeId: cid,
          turns: [1, 2, 3].map((n) => ({
            turnIndex: n,
            stepIndex: n * 2 - 1,
            calls: calls.slice((n - 1) * 2, n * 2)
          }))
        };
        api.setDisplayModeForTest('compact', { persist: false });
        api.setTurnFooterStatsEnabledForTest(true);
        api.setComposerStateForTest({
          sessionCalls: calls,
          sessionTimeline: tl,
          sessionStats: { usedTokens: 96000, limitTokens: 1000000, turnCount: 3, stepCount: 6 }
        });
        api.renderTurnFooterStatsForTest();

        const snapshotToolbars = () => {
          const tbs = Array.from(document.querySelectorAll('[data-testid="cascade-system-message-toolbar"]'));
          return {
            rootDisplayMode: document.documentElement.getAttribute('data-ag-display-mode'),
            ctxBtnCount: document.querySelectorAll('[data-ag-turn-ctx-btn]').length,
            hasCtxAttrCount: tbs.filter((tb) => tb.hasAttribute('data-ag-has-ctx-btn')).length,
            footerCount: document.querySelectorAll('.ag-cm-turn-footer').length,
            insetInlineStarts: tbs.map((tb) => {
              const badge = tb.querySelector('.ag-cm-turn-footer');
              return badge ? getComputedStyle(badge).insetInlineStart : null;
            })
          };
        };

        const initialCompact = snapshotToolbars();

        const tb1 = document.getElementById('tb-turn-1');
        const syntheticBtn = document.createElement('button');
        syntheticBtn.className = 'agy-button-icon ag-cm-turn-ctx-btn';
        tb1.firstElementChild.appendChild(syntheticBtn);
        tb1.setAttribute('data-ag-has-ctx-btn', 'true');
        const cssGuardDisplay = getComputedStyle(syntheticBtn).display;
        const cssGuardInset = getComputedStyle(tb1.querySelector('.ag-cm-turn-footer')).insetInlineStart;
        syntheticBtn.remove();
        tb1.removeAttribute('data-ag-has-ctx-btn');

        api.setDisplayModeForTest('full', { persist: false });
        const switchedFull = snapshotToolbars();

        api.setDisplayModeForTest('compact', { persist: false });
        const switchedBackCompact = snapshotToolbars();

        return {
          initialCompact,
          cssGuardDisplay,
          cssGuardInset,
          switchedFull,
          switchedBackCompact
        };
      })()`);

      assert.equal(footerResult.initialCompact.rootDisplayMode, 'compact');
      assert.equal(footerResult.initialCompact.footerCount, 3);
      assert.equal(footerResult.initialCompact.ctxBtnCount, 0);
      assert.equal(footerResult.initialCompact.hasCtxAttrCount, 0);
      assert.deepEqual(footerResult.initialCompact.insetInlineStarts, ['4px', '4px', '4px']);

      assert.equal(footerResult.cssGuardDisplay, 'none');
      assert.equal(footerResult.cssGuardInset, '4px');

      assert.equal(footerResult.switchedFull.rootDisplayMode, 'full');
      assert.equal(footerResult.switchedFull.ctxBtnCount, 3);
      assert.equal(footerResult.switchedFull.hasCtxAttrCount, 3);
      assert.deepEqual(footerResult.switchedFull.insetInlineStarts, ['30px', '30px', '30px']);

      assert.equal(footerResult.switchedBackCompact.rootDisplayMode, 'compact');
      assert.equal(footerResult.switchedBackCompact.ctxBtnCount, 0);
      assert.equal(footerResult.switchedBackCompact.hasCtxAttrCount, 0);
      assert.deepEqual(footerResult.switchedBackCompact.insetInlineStarts, ['4px', '4px', '4px']);

      const scrollE2e = await cdp.evaluate(`(() => {
        const scroller = document.getElementById('chat-scroller');
        const cmd = window.__agRsiProductivityCtrls.cmd;
        const cid = ${JSON.stringify(cid)};

        const origRaf = window.requestAnimationFrame.bind(window);
        const origCancelRaf = window.cancelAnimationFrame.bind(window);
        const origPerfNow = performance.now.bind(performance);

        let fakeClock = 5000;
        let rafSeq = 1;
        const rafMap = new Map();

        Object.defineProperty(performance, 'now', {
          configurable: true,
          writable: true,
          value: () => fakeClock
        });
        window.requestAnimationFrame = (cb) => {
          const id = rafSeq++;
          rafMap.set(id, cb);
          return id;
        };
        window.cancelAnimationFrame = (id) => {
          rafMap.delete(id);
        };

        const stepClock = (dt) => {
          fakeClock += dt;
          const batch = Array.from(rafMap.entries());
          rafMap.clear();
          for (const [, cb] of batch) cb(fakeClock);
        };

        const runChromiumTrajectory = (dtMs, direction, useBookmark = false) => {
          rafMap.clear();
          const startTop = direction === 'down' ? 200 : 1400;
          const targetEl = document.getElementById(direction === 'down' ? 'user-turn-2' : 'user-turn-1');
          scroller.scrollTop = startTop;
          document.dispatchEvent(new WheelEvent('wheel'));

          const t0 = fakeClock;
          if (useBookmark) {
            cmd.jumpToBookmark({
              id: 'bm-w96-' + direction,
              cascadeId: cid,
              stepIndex: direction === 'down' ? 3 : 1,
              turnIndex: direction === 'down' ? 2 : 1
            });
          } else {
            const btnSel =
              direction === 'down'
                ? '#ag-cmdk-nav-root [data-ag-nav-action="next"]'
                : '#ag-cmdk-nav-root [data-ag-nav-action="prev"]';
            const navBtn = document.querySelector(btnSel);
            if (navBtn && typeof navBtn.click === 'function') {
              navBtn.click();
            } else {
              cmd.jumpToQuestion(direction === 'down' ? 'next' : 'prev');
            }
          }

          const frame0Jump = Math.abs(scroller.scrollTop - startTop);
          const animMs = Math.round(Math.min(480, Math.max(260, 220 + Math.sqrt(1200) * 4.2)));
          const frames = [];
          let guard = 0;
          while (rafMap.size > 0 && guard < 2000) {
            guard += 1;
            stepClock(dtMs);
            const elapsed = fakeClock - t0;
            const moved = direction === 'down'
              ? (scroller.scrollTop - startTop)
              : (startTop - scroller.scrollTop);
            frames.push({
              elapsed,
              scrollTop: scroller.scrollTop,
              moved,
              progress: moved / 1200,
              relTop: targetEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top
            });
          }

          const nearest = (ms) => frames.reduce((best, cur) =>
            Math.abs(cur.elapsed - ms) < Math.abs(best.elapsed - ms) ? cur : best
          );
          let monotonic = true;
          for (let i = 1; i < frames.length; i += 1) {
            if (frames[i].moved < frames[i - 1].moved - 0.5) {
              monotonic = false;
              break;
            }
          }

          return {
            animMs,
            frame0Jump,
            at50ms: nearest(50),
            atHalf: nearest(animMs * 0.5),
            atAnimEnd: nearest(animMs),
            final: frames[frames.length - 1],
            monotonic,
            frameCount: frames.length
          };
        };

        try {
          const down60 = runChromiumTrajectory(1000 / 60, 'down', false);
          const down500 = runChromiumTrajectory(2, 'down', false);
          const up60 = runChromiumTrajectory(1000 / 60, 'up', false);
          const up500 = runChromiumTrajectory(2, 'up', true);

          rafMap.clear();
          scroller.scrollTop = 200;
          document.dispatchEvent(new WheelEvent('wheel'));
          cmd.jumpToQuestion('next');
          for (let i = 0; i < 6; i += 1) stepClock(16.67);
          const midWheelTop = scroller.scrollTop;
          scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: false }));
          const pendingAfterWheel = rafMap.size;
          stepClock(16.67);
          const afterWheelTop = scroller.scrollTop;

          return {
            down60,
            down500,
            up60,
            up500,
            wheelInterrupt: {
              midWheelTop,
              pendingAfterWheel,
              afterWheelTop
            }
          };
        } finally {
          window.requestAnimationFrame = origRaf;
          window.cancelAnimationFrame = origCancelRaf;
          Object.defineProperty(performance, 'now', {
            configurable: true,
            writable: true,
            value: origPerfNow
          });
        }
      })()`);

      for (const [label, r] of [
        ['down60', scrollE2e.down60],
        ['down500', scrollE2e.down500],
        ['up60', scrollE2e.up60],
        ['up500', scrollE2e.up500]
      ]) {
        assert.equal(r.frame0Jump, 0, `${label}: Frame 0 synchronous jump must be 0px`);
        assert.ok(
          r.at50ms.progress > 0 && r.at50ms.progress < 0.15,
          `${label}: progress at ~50ms must be < 15%, got ${(r.at50ms.progress * 100).toFixed(2)}%`
        );
        assert.ok(
          r.atHalf.progress >= 0.45 && r.atHalf.progress <= 0.55,
          `${label}: midpoint progress must be 45%-55%, got ${(r.atHalf.progress * 100).toFixed(2)}%`
        );
        assert.equal(r.monotonic, true, `${label}: progression must be monotonic`);
        assert.ok(
          Math.abs(r.final.relTop - 18) <= 1.5,
          `${label}: must land within <= 1.5px of TARGET_OFFSET=18, got ${r.final.relTop}`
        );
      }

      assert.ok(
        Math.abs(scrollE2e.down60.atHalf.progress - scrollE2e.down500.atHalf.progress) < 0.03,
        `Downward 60Hz vs 500Hz midpoint diff must be < 3%`
      );
      assert.ok(
        Math.abs(scrollE2e.up60.atHalf.progress - scrollE2e.up500.atHalf.progress) < 0.03,
        `Upward 60Hz vs 500Hz midpoint diff must be < 3%`
      );

      assert.ok(
        scrollE2e.wheelInterrupt.midWheelTop > 200 && scrollE2e.wheelInterrupt.midWheelTop < 900
      );
      assert.equal(scrollE2e.wheelInterrupt.pendingAfterWheel, 0);
      assert.equal(scrollE2e.wheelInterrupt.afterWheelTop, scrollE2e.wheelInterrupt.midWheelTop);

      if (process.env.AG_W96_PRINT_BENCH === '1') {
        console.log(JSON.stringify(scrollE2e));
      }
    } finally {
      try {
        await (browserCdp || cdp)?.send('Browser.close');
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
      try {
        cdp?.close();
      } catch {}
      try {
        browserCdp?.close();
      } catch {}
      try {
        proc?.kill();
      } catch {}
      try {
        server.close();
      } catch {}
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  }
);
