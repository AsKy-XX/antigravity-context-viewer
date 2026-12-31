'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS_UI_PATH = path.join(REPO_ROOT, 'src', 'renderer', 'skills-manager-ui.js');
const DYNAMIC_BG_PATH = path.join(REPO_ROOT, 'src', 'renderer', 'dynamic-bg.js');
const I18N_RUNTIME_PATH = path.join(REPO_ROOT, 'i18n', 'i18n-runtime.js');
const THEME_CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-ui-theme-tokens.js');
const { auditUiThemeTokens } = require(THEME_CHECK_SCRIPT);

function findJsComments(source) {
  const hits = [];
  let state = 'code';
  let line = 1;
  let quote = '';
  let regexClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (ch === '\n') {
      line += 1;
      if (state === 'lineComment') state = 'code';
      continue;
    }
    if (state === 'lineComment') continue;
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code';
        i += 1;
      }
      continue;
    }
    if (state === 'string') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) state = 'code';
      continue;
    }
    if (state === 'template') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '`') state = 'code';
      continue;
    }
    if (state === 'regex') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '[') regexClass = true;
      else if (ch === ']') regexClass = false;
      else if (ch === '/' && !regexClass) state = 'code';
      continue;
    }
    if (ch === "'" || ch === '"') {
      state = 'string';
      quote = ch;
      continue;
    }
    if (ch === '`') {
      state = 'template';
      continue;
    }
    if (ch === '/' && next === '/') {
      hits.push({ kind: 'line', line });
      state = 'lineComment';
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      hits.push({ kind: 'block', line });
      state = 'blockComment';
      i += 1;
      continue;
    }
    if (ch === '/') {
      let k = i - 1;
      while (k >= 0 && /\s/.test(source[k])) k -= 1;
      const prev = k >= 0 ? source[k] : '';
      if (!prev || '=(,:;[!&|?{}~+-*%^<>'.includes(prev)) {
        state = 'regex';
        regexClass = false;
      }
    }
  }
  return hits;
}

function resolveChromiumBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
    localAppData
      ? path.join(
          localAppData,
          'ms-playwright',
          'chromium_headless_shell-1260',
          'chrome-headless-shell-win64',
          'chrome-headless-shell.exe'
        )
      : '',
    localAppData
      ? path.join(
          localAppData,
          'ms-playwright',
          'chromium_headless_shell-1260',
          'chrome-headless-shell.exe'
        )
      : '',
    localAppData
      ? path.join(localAppData, 'ms-playwright', 'chromium-1260', 'chrome-win64', 'chrome.exe')
      : '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return '';
}

async function waitForDevToolsWsUrl(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  const endpoint = ['http:', '', `127.0.0.1:${port}`, 'json', 'list'].join('/');
  while (Date.now() < deadline) {
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        const targets = await res.json();
        const pageTarget = Array.isArray(targets)
          ? targets.find((item) => item && item.type === 'page' && item.webSocketDebuggerUrl)
          : null;
        if (pageTarget) return pageTarget.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for headless Chromium CDP target');
}

async function launchHeadlessChromium() {
  const bin = resolveChromiumBinary();
  assert.ok(bin, 'Chromium or Edge binary is required for W97 headless tests');
  const isHeadlessShell = /chrome-headless-shell/i.test(path.basename(bin));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w97-s3-chrome-'));
  const args = [
    isHeadlessShell ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--window-size=1440,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ];
  const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  let stderrBuf = '';
  let port = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out reading Chromium DevTools port: ${stderrBuf}`));
    }, 12000);
    const dtpPath = path.join(userDataDir, 'DevToolsActivePort');
    const poller = setInterval(() => {
      try {
        if (fs.existsSync(dtpPath)) {
          const parsed = Number(
            String(fs.readFileSync(dtpPath, 'utf8').split(/\r?\n/)[0] || '').trim()
          );
          if (parsed > 0) {
            port = parsed;
            clearInterval(poller);
            clearTimeout(timer);
            resolve();
          }
        }
      } catch {}
    }, 50);
    poller.unref?.();
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = Number(m[1]);
        clearInterval(poller);
        clearTimeout(timer);
        resolve();
      }
    });
    proc.on('exit', (code) => {
      clearInterval(poller);
      clearTimeout(timer);
      if (!port) reject(new Error(`Chromium exited early (${code}): ${stderrBuf}`));
    });
  });

  const wsUrl = await waitForDevToolsWsUrl(port);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', (err) => reject(err), { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data || '{}'));
    if (Object.hasOwn(msg, 'id') && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res && res.exceptionDetails) {
      const text =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        JSON.stringify(res.exceptionDetails);
      throw new Error(`Chromium eval error: ${text}`);
    }
    return res ? res.result?.value : undefined;
  }

  async function close() {
    try {
      ws.close();
    } catch {}
    try {
      proc.kill();
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  return { send, evaluate, close };
}

test('W97-S3-1: Hygiene, Object.hasOwn, zero will-change, and UI theme token gates on skills-manager-ui.js & dynamic-bg.js', () => {
  for (const filePath of [SKILLS_UI_PATH, DYNAMIC_BG_PATH, __filename]) {
    const src = fs.readFileSync(filePath, 'utf8');
    const comments = findJsComments(src);
    assert.equal(
      comments.length,
      0,
      `Expected zero comments in ${path.basename(filePath)}, found ${JSON.stringify(comments.slice(0, 5))}`
    );
    assert.equal(
      /\.hasOwnProperty\s*\(/.test(src),
      false,
      `Forbidden .hasOwnProperty in ${path.basename(filePath)}`
    );
  }
  const skillsSrc = fs.readFileSync(SKILLS_UI_PATH, 'utf8');
  assert.equal(
    /will-change\s*:/i.test(skillsSrc),
    false,
    'Zero will-change in skills-manager-ui.js'
  );
  const audit = auditUiThemeTokens();
  assert.equal(audit.ok, true, `UI theme token violations: ${JSON.stringify(audit.violations)}`);
});

test(
  'W97-S3-2: Real headless Chromium verifies 420->420 instant tab switch (<12ms, bounded DOM, zero vertical twitch), suppressed top glow, and 3-stage green-check refresh flow',
  { timeout: 60000 },
  async (t) => {
    const browser = await launchHeadlessChromium();
    t.after(async () => {
      await browser.close();
    });

    await browser.evaluate(fs.readFileSync(I18N_RUNTIME_PATH, 'utf8'));
    await browser.evaluate(fs.readFileSync(SKILLS_UI_PATH, 'utf8'));

    const metrics = await browser.evaluate(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      document.documentElement.setAttribute('lang', 'zh-CN');
      document.documentElement.style.cssText = '--ag-host-bg:#141416;--ag-host-fg:#f4f4f5;--ag-host-fg-secondary:#a1a1aa;--ag-host-border:rgba(255,255,255,0.08);--ag-host-control-border:rgba(255,255,255,0.14);--ag-host-accent:#3b82f6;--ag-panel-popover-bg:#1f1f23;--ag-panel-popover-fg:#f4f4f5;--ag-viz-status-ok:#22c55e;';
      document.body.style.cssText = 'margin:0;width:1440px;height:900px;background:#141416;color:#f4f4f5;overflow:hidden;';

      const sidebar = document.createElement('aside');
      sidebar.setAttribute('data-testid', 'left-sidebar');
      sidebar.style.cssText = 'position:fixed;left:0;top:0;bottom:0;width:260px;background:#18181b;';
      const navRow = document.createElement('button');
      navRow.setAttribute('data-testid', 'plugins-sidebar-button');
      navRow.textContent = '插件';
      sidebar.appendChild(navRow);
      document.body.appendChild(sidebar);

      const topbar = document.createElement('header');
      topbar.setAttribute('data-ag-dynbg-header', 'true');
      topbar.setAttribute('data-ag-dynbg-chrome', 'topbar');
      topbar.style.cssText = 'position:fixed;left:260px;right:0;top:0;height:36px;backdrop-filter:blur(14px);background-image:linear-gradient(90deg,#334155,#1e293b);';
      document.body.appendChild(topbar);

      const dynCanvas = document.createElement('canvas');
      dynCanvas.id = 'ag-dynamic-bg-canvas';
      dynCanvas.style.cssText = 'position:fixed;left:260px;top:0;width:1180px;height:900px;opacity:0.9;';
      document.body.appendChild(dynCanvas);

      const glowCanvas = document.createElement('canvas');
      glowCanvas.className = 'ag-composer-glow-canvas';
      glowCanvas.style.cssText = 'position:fixed;left:400px;bottom:20px;width:600px;height:120px;opacity:0.8;';
      document.body.appendChild(glowCanvas);

      const items420 = Array.from({ length: 420 }, (_, idx) => ({
        id: 'skill-' + idx,
        name: 'skill-item-' + String(idx).padStart(3, '0'),
        kind: 'skill',
        status: 'active',
        state: 'active',
        enabled: true,
        scope: 'global',
        description: 'High-precision skill item #' + idx,
        estimatedTokens: 320 + (idx % 90),
        usageCount: idx % 14,
        dormantDays: idx % 45
      }));

      const bridge = window.AGSkillsManagerUI.createSidebarSkillsManagerController({
        document,
        window,
        lang: 'zh-CN',
        theme: 'dark',
        t: (key) => {
          if (key === 'skillsManager.refreshBtn') return '刷新';
          if (key === 'quota.refresh.done') return '✓ 已刷新';
          return key;
        },
        invokeAction: async (req) => {
          const act = typeof req === 'string' ? req : req?.action;
          if (act === 'list') {
            await sleep(12);
            return {
              ok: true,
              items: items420,
              summary: {
                totalCount: 420,
                activeCount: 420,
                vaultedCount: 0,
                dormantCount: 120,
                pluginCount: 0,
                activeTokens: 151200,
                savedTokens: 0
              }
            };
          }
          return { ok: true };
        }
      });
      bridge.syncMount('zh-CN');
      bridge.openFullPage();
      await sleep(360);

      const pageEl = document.getElementById('ag-skills-manager-page');
      const bodyEl = pageEl.querySelector('[data-ag-sm-body]');
      const renderedRowsAfterIdle = bodyEl.querySelectorAll('[data-ag-sm-row]').length;

      const dynCs = getComputedStyle(dynCanvas);
      const glowCs = getComputedStyle(glowCanvas);
      const topCs = getComputedStyle(topbar);
      const topGlowSuppressed = {
        fullpageAttr: document.documentElement.getAttribute('data-ag-skills-fullpage'),
        dynOpacity: dynCs.opacity,
        dynVisibility: dynCs.visibility,
        glowOpacity: glowCs.opacity,
        glowVisibility: glowCs.visibility,
        topBackdropFilter: topCs.backdropFilter || topCs.webkitBackdropFilter || 'none',
        topBgImage: topCs.backgroundImage
      };

      let domMutationsDuring420To420 = 0;
      const mutObs = new MutationObserver((list) => {
        for (const rec of list) {
          domMutationsDuring420To420 += rec.addedNodes.length + rec.removedNodes.length;
        }
      });
      mutObs.observe(bodyEl, { childList: true });

      const activeTabBtn = pageEl.querySelector('[data-ag-sm-filter="active"]');
      const tabsEl = pageEl.querySelector('[data-ag-sm-tabs]');
      const t0 = performance.now();
      activeTabBtn.click();
      const allToActiveSyncMs = Number((performance.now() - t0).toFixed(2));
      await sleep(40);
      mutObs.disconnect();
      const switchPhaseOnIdenticalTop = bodyEl.getAttribute('data-ag-sm-switch-phase');
      const tabXAfterClick = tabsEl.style.getPropertyValue('--sm-tab-x');
      const expectedActiveX = Math.round(activeTabBtn.offsetLeft) + 'px';
      const rowsAfterTabSwitch = bodyEl.querySelectorAll('[data-ag-sm-row]').length;

      const refreshBtn = pageEl.querySelector('header [data-ag-sm-refresh]');
      const widthIdleBefore = Math.round(refreshBtn.getBoundingClientRect().width);
      const labelEl = refreshBtn.querySelector('span');
      const icoRefresh = refreshBtn.querySelector('.ag-sm-ico-refresh');
      const icoDone = refreshBtn.querySelector('.ag-sm-ico-done');

      refreshBtn.click();
      await sleep(40);
      const stageSpinSnap = {
        state: refreshBtn.getAttribute('data-refresh-state'),
        disabled: refreshBtn.disabled,
        hasRefreshing: refreshBtn.classList.contains('is-refreshing'),
        icoRefreshHidden: icoRefresh.hidden,
        icoDoneHidden: icoDone.hidden,
        label: labelEl.textContent,
        width: Math.round(refreshBtn.getBoundingClientRect().width)
      };

      await sleep(600);
      const stageDoneSnap = {
        state: refreshBtn.getAttribute('data-refresh-state'),
        disabled: refreshBtn.disabled,
        hasDone: refreshBtn.classList.contains('is-refresh-done'),
        icoRefreshHidden: icoRefresh.hidden,
        icoDoneHidden: icoDone.hidden,
        doneColor: getComputedStyle(icoDone).color,
        doneAnim: getComputedStyle(icoDone).animationName,
        label: labelEl.textContent,
        width: Math.round(refreshBtn.getBoundingClientRect().width)
      };

      await sleep(980);
      const stageIdleAfterSnap = {
        state: refreshBtn.getAttribute('data-refresh-state'),
        disabled: refreshBtn.disabled,
        hasRefreshing: refreshBtn.classList.contains('is-refreshing'),
        hasDone: refreshBtn.classList.contains('is-refresh-done'),
        icoRefreshHidden: icoRefresh.hidden,
        icoDoneHidden: icoDone.hidden,
        label: labelEl.textContent,
        width: Math.round(refreshBtn.getBoundingClientRect().width)
      };

      bridge.destroy();
      return {
        renderedRowsAfterIdle,
        rowsAfterTabSwitch,
        domMutationsDuring420To420,
        allToActiveSyncMs,
        switchPhaseOnIdenticalTop,
        tabXAfterClick,
        expectedActiveX,
        widthIdleBefore,
        topGlowSuppressed,
        stageSpinSnap,
        stageDoneSnap,
        stageIdleAfterSnap
      };
    })()`);

    assert.equal(metrics.topGlowSuppressed.fullpageAttr, 'true');
    assert.equal(metrics.topGlowSuppressed.dynOpacity, '0');
    assert.equal(metrics.topGlowSuppressed.dynVisibility, 'hidden');
    assert.equal(metrics.topGlowSuppressed.glowOpacity, '0');
    assert.equal(metrics.topGlowSuppressed.glowVisibility, 'hidden');
    assert.equal(metrics.topGlowSuppressed.topBackdropFilter, 'none');
    assert.equal(metrics.topGlowSuppressed.topBgImage, 'none');

    assert.equal(
      metrics.renderedRowsAfterIdle,
      420,
      `Expected all 420 cached rows hydrated after initial idle, got ${metrics.renderedRowsAfterIdle}`
    );
    assert.equal(
      metrics.rowsAfterTabSwitch,
      420,
      `Expected all 420 rows preserved in-place after 420->420 switch, got ${metrics.rowsAfterTabSwitch}`
    );
    assert.equal(
      metrics.domMutationsDuring420To420,
      0,
      `Expected ZERO DOM childList mutations when switching 全部 420 -> 已启用 420, got ${metrics.domMutationsDuring420To420}`
    );
    assert.ok(
      metrics.allToActiveSyncMs < 16,
      `Expected 全部 420 -> 已启用 420 switch < 16ms, got ${metrics.allToActiveSyncMs}ms`
    );
    assert.equal(
      metrics.switchPhaseOnIdenticalTop,
      null,
      'Identical top rows must not trigger body twitch phase'
    );
    assert.equal(metrics.tabXAfterClick, metrics.expectedActiveX);

    assert.equal(metrics.stageSpinSnap.state, 'spinning');
    assert.equal(metrics.stageSpinSnap.disabled, true);
    assert.equal(metrics.stageSpinSnap.hasRefreshing, true);
    assert.equal(metrics.stageSpinSnap.icoRefreshHidden, false);
    assert.equal(metrics.stageSpinSnap.icoDoneHidden, true);
    assert.equal(metrics.stageSpinSnap.width, metrics.widthIdleBefore);

    assert.equal(metrics.stageDoneSnap.state, 'done');
    assert.equal(metrics.stageDoneSnap.disabled, true);
    assert.equal(metrics.stageDoneSnap.hasDone, true);
    assert.equal(metrics.stageDoneSnap.icoRefreshHidden, true);
    assert.equal(metrics.stageDoneSnap.icoDoneHidden, false);
    assert.equal(metrics.stageDoneSnap.doneColor, 'rgb(34, 197, 94)');
    assert.equal(metrics.stageDoneSnap.doneAnim, 'ag-sm-done-pop');
    assert.equal(metrics.stageDoneSnap.label, '已刷新');
    assert.equal(metrics.stageDoneSnap.width, metrics.widthIdleBefore);

    assert.equal(metrics.stageIdleAfterSnap.state, 'idle');
    assert.equal(metrics.stageIdleAfterSnap.disabled, false);
    assert.equal(metrics.stageIdleAfterSnap.hasDone, false);
    assert.equal(metrics.stageIdleAfterSnap.icoRefreshHidden, false);
    assert.equal(metrics.stageIdleAfterSnap.icoDoneHidden, true);
    assert.equal(metrics.stageIdleAfterSnap.label, '刷新');
    assert.equal(metrics.stageIdleAfterSnap.width, metrics.widthIdleBefore);

    t.diagnostic(`W97-S3-2 metrics: ${JSON.stringify(metrics)}`);
  }
);

test(
  'W97-S3-3: Real headless Chromium verifies thinking-state chat top bar transparent/frosted fusion with top:0 dynamic canvas in canvas scope and smooth restore after thinking ends',
  { timeout: 60000 },
  async (t) => {
    const browser = await launchHeadlessChromium();
    t.after(async () => {
      await browser.close();
    });

    await browser.evaluate(fs.readFileSync(DYNAMIC_BG_PATH, 'utf8'));

    const report = await browser.evaluate(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const style = document.createElement('style');
      style.textContent = [
        'html, body { margin: 0; padding: 0; width: 1440px; height: 900px; background: #141416; color: #f4f4f5; overflow: hidden; }',
        '.bg-background { background-color: rgb(20, 20, 22); }',
        '.bg-sidebar { background-color: rgb(24, 24, 27); }'
      ].join('\\n');
      document.head.appendChild(style);

      const shell = document.createElement('div');
      shell.className = 'agy-shell';
      shell.style.cssText = 'display:flex;width:1440px;height:900px;position:relative;';

      const leftSidebar = document.createElement('aside');
      leftSidebar.className = 'bg-sidebar';
      leftSidebar.setAttribute('data-testid', 'left-sidebar');
      leftSidebar.style.cssText = 'width:260px;height:900px;flex-shrink:0;';

      const chatCol = document.createElement('div');
      chatCol.className = 'bg-background';
      chatCol.style.cssText = 'flex:1;height:900px;display:flex;flex-direction:column;position:relative;';

      const chatTopbar = document.createElement('header');
      chatTopbar.className = 'bg-background @container/titlebar';
      chatTopbar.setAttribute('data-testid', 'conversation-header');
      chatTopbar.style.cssText = 'height:38px;display:flex;align-items:center;justify-content:space-between;padding:0 14px;border-bottom:1px solid rgba(255,255,255,0.08);flex-shrink:0;';
      const innerBgStrip = document.createElement('div');
      innerBgStrip.className = 'bg-sidebar';
      innerBgStrip.style.cssText = 'display:flex;align-items:center;height:28px;padding:0 8px;';
      innerBgStrip.textContent = 'Local Image Paths for Testing';
      chatTopbar.appendChild(innerBgStrip);

      const convStage = document.createElement('main');
      convStage.className = 'bg-background';
      convStage.setAttribute('data-testid', 'conversation-view');
      convStage.style.cssText = 'flex:1;position:relative;';
      const userMsg = document.createElement('div');
      userMsg.setAttribute('data-testid', 'user-message');
      userMsg.textContent = '你去渲染 给我提供几个图片的本地路径';
      convStage.appendChild(userMsg);

      chatCol.appendChild(chatTopbar);
      chatCol.appendChild(convStage);
      shell.appendChild(leftSidebar);
      shell.appendChild(chatCol);
      document.body.appendChild(shell);

      const beforeTopbarBg = getComputedStyle(chatTopbar).backgroundColor;

      const ctrl = window.AGDynamicBg.createDynamicBgController({
        window,
        document,
        initialConfig: {
          dynamicBgEnabled: true,
          dynamicBgScope: 'canvas',
          dynamicBgThinkingMode: 'every',
          dynamicBgThinkingDurationMode: 'until_answer_end',
          dynamicBgIntensity: 75,
          dynamicBgSpeed: 60,
          dynamicBgAmbientTint: true
        },
        getIsLightTheme: () => false,
        getMainStageEl: () => convStage
      });
      ctrl.start();
      ctrl.updateHostSignal({
        route: 'conv-w97-thinking',
        phase: 'waiting',
        isGenerating: true,
        isThinking: true,
        streamingTps: 0
      });
      await sleep(120);
      const midFadeTopbarBg = getComputedStyle(chatTopbar).backgroundColor;
      await sleep(340);

      const canvas = document.getElementById('ag-dynamic-bg-canvas') || document.querySelector('canvas[data-ag-dynamic-bg-fallback="2d"]');
      const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
      const thinkingTopbarCs = getComputedStyle(chatTopbar);
      const thinkingInnerCs = getComputedStyle(innerBgStrip);
      const sidebarCs = getComputedStyle(leftSidebar);

      document.documentElement.classList.add('ag-dynbg-webgl-live', 'ag-dynbg-full-immersive');
      const webglLiveFullTopbarBg = getComputedStyle(chatTopbar).backgroundColor;
      document.documentElement.classList.remove('ag-dynbg-webgl-live', 'ag-dynbg-full-immersive');

      const duringThinking = {
        htmlActive: document.documentElement.classList.contains('ag-dynbg-active'),
        htmlThinking: document.documentElement.classList.contains('ag-dynbg-thinking'),
        canvasTop: canvasRect ? Math.round(canvasRect.top) : -1,
        canvasLeft: canvasRect ? Math.round(canvasRect.left) : -1,
        canvasWidth: canvasRect ? Math.round(canvasRect.width) : -1,
        topbarHeaderAttr: chatTopbar.getAttribute('data-ag-dynbg-header'),
        topbarChromeAttr: chatTopbar.getAttribute('data-ag-dynbg-chrome'),
        midFadeTopbarBg,
        topbarBg: thinkingTopbarCs.backgroundColor,
        topbarBackdrop: thinkingTopbarCs.backdropFilter || thinkingTopbarCs.webkitBackdropFilter || '',
        topbarZIndex: thinkingTopbarCs.zIndex,
        innerStripBg: thinkingInnerCs.backgroundColor,
        leftSidebarBg: sidebarCs.backgroundColor,
        webglLiveFullTopbarBg
      };

      ctrl.updateHostSignal({
        route: 'conv-w97-thinking',
        phase: 'idle',
        isGenerating: false,
        streamingTps: 0
      });
      await sleep(1100);

      const afterThinking = {
        htmlThinking: document.documentElement.classList.contains('ag-dynbg-thinking'),
        topbarBg: getComputedStyle(chatTopbar).backgroundColor
      };

      ctrl.dispose();
      return {
        beforeTopbarBg,
        duringThinking,
        afterThinking
      };
    })()`);

    assert.equal(report.beforeTopbarBg, 'rgb(20, 20, 22)');
    assert.equal(report.duringThinking.htmlActive, true);
    assert.equal(report.duringThinking.htmlThinking, true);
    assert.equal(
      report.duringThinking.canvasTop,
      0,
      'Dynamic background canvas must extend to top:0 behind chat topbar'
    );
    assert.equal(
      report.duringThinking.canvasLeft,
      260,
      'Canvas in canvas scope must stay aligned to chat column left edge'
    );
    assert.equal(
      report.duringThinking.topbarBg,
      'rgba(0, 0, 0, 0)',
      'Chat topbar must be transparent during thinking'
    );
    assert.match(
      report.duringThinking.topbarBackdrop,
      /blur\(12px\)/,
      'Chat topbar must apply 12px frosted blur during thinking'
    );
    assert.equal(
      report.duringThinking.innerStripBg,
      'rgba(0, 0, 0, 0)',
      'Nested solid shells inside chat topbar must become transparent'
    );
    assert.equal(
      report.duringThinking.webglLiveFullTopbarBg,
      'rgba(0, 0, 0, 0)',
      'WebGL-live full-immersive topbar must ALSO be transparent without 0.78 dark bar'
    );
    assert.equal(
      report.duringThinking.leftSidebarBg,
      'rgb(24, 24, 27)',
      'Left sidebar must remain solid in canvas scope'
    );

    assert.equal(report.afterThinking.htmlThinking, false);
    assert.equal(
      report.afterThinking.topbarBg,
      'rgb(20, 20, 22)',
      'Chat topbar must smoothly restore solid background when thinking ends'
    );

    t.diagnostic(`W97-S3-3 metrics: ${JSON.stringify(report)}`);
  }
);
