'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SIDEBAR_FOLDERS_PATH = path.join(REPO_ROOT, 'src', 'renderer', 'sidebar-folders.js');
const THIS_TEST_PATH = __filename;

const foldersUi = require(SIDEBAR_FOLDERS_PATH);
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(REPO_ROOT, 'scripts', 'check-ui-theme-tokens.js')
);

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
  const dynamicPlaywrightBins = [];
  if (localAppData) {
    const pwRoot = path.join(localAppData, 'ms-playwright');
    if (fs.existsSync(pwRoot)) {
      for (const entry of fs.readdirSync(pwRoot)) {
        if (entry.startsWith('chromium_headless_shell-')) {
          dynamicPlaywrightBins.push(
            path.join(pwRoot, entry, 'chrome-headless-shell.exe'),
            path.join(pwRoot, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
          );
        }
      }
    }
  }
  const candidates = [
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell.exe',
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
    ...dynamicPlaywrightBins,
    process.env.CHROME_PATH,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.EDGE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return '';
}

async function waitForDevToolsWsUrl(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  const endpoint = ['http:', '', `127.0.0.1:${port}`, 'json', 'list'].join('/');
  while (Date.now() < deadline) {
    try {
      const res = await fetch(endpoint, { signal: AbortSignal.timeout(1500) });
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
  assert.ok(bin, 'Chromium binary is required for W96 headless E2E verification');
  const isHeadlessShell = path.basename(bin).toLowerCase().includes('headless-shell');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w96-sf-chrome-'));
  const args = [
    isHeadlessShell ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--window-size=1280,900',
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
    const onData = (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = Number(m[1]);
        clearTimeout(timer);
        resolve();
      }
    };
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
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
      throw new Error(`Chromium eval failed: ${text}`);
    }
    return res?.result?.value;
  }

  async function close() {
    try {
      await send('Browser.close').catch(() => {});
    } catch {}
    try {
      ws.close();
    } catch {}
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {}
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true
          });
        } catch {}
      }
    }
    await new Promise((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) {
        resolve();
        return;
      }
      const t = setTimeout(resolve, 1200);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
    } catch {}
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });

  return { bin, send, evaluate, close };
}

test('W96-1: zero comments, Object.hasOwn, zero will-change, scrollbar contract, and UI theme token audit', () => {
  const sidebarSrc = fs.readFileSync(SIDEBAR_FOLDERS_PATH, 'utf8');
  const testSrc = fs.readFileSync(THIS_TEST_PATH, 'utf8');

  assert.deepEqual(
    findJsComments(sidebarSrc),
    [],
    'src/renderer/sidebar-folders.js must contain zero JS comments'
  );
  assert.deepEqual(findJsComments(testSrc), [], 'W96 test file must contain zero JS comments');

  const forbiddenHasOwn = ['.hasOwn', 'Property('].join('');
  assert.equal(
    sidebarSrc.includes(forbiddenHasOwn),
    false,
    'sidebar-folders.js must use Object.hasOwn instead of legacy hasOwnProperty'
  );
  assert.equal(
    testSrc.includes(forbiddenHasOwn),
    false,
    'W96 test file must use Object.hasOwn instead of legacy hasOwnProperty'
  );
  assert.equal(
    /will-change/i.test(sidebarSrc),
    false,
    'sidebar-folders.js must not contain will-change anywhere'
  );
  assert.equal(
    /scrollbar-width\s*:\s*thin/i.test(sidebarSrc),
    false,
    'sidebar-folders.js must not set scrollbar-width: thin per UI_COMPONENT_SPEC §2.6'
  );

  const cssText = foldersUi.buildSidebarFoldersCss();
  assert.match(cssText, /@keyframes\s+ag-sf-spin\b/);
  assert.match(cssText, /@keyframes\s+ag-sf-pop-in\b/);
  assert.match(
    cssText,
    /html\[data-ag-page-hidden="true"\]\s+\.ag-sf-icon-btn\.is-refreshing\s+svg\s*\{[^}]*animation-play-state\s*:\s*paused\s*!important/
  );
  assert.match(
    cssText,
    /\[data-testid="ag-sidebar-folders-section"\]\s+\.ag-sf-tree\[data-native-scrollbar="true"\]::-webkit-scrollbar/
  );

  const themeReport = auditUiThemeTokens({ rootDir: REPO_ROOT, checkDocs: true });
  assert.equal(
    themeReport.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(themeReport.violations)}`
  );

  const diffReport = auditUiThemeDiff({ rootDir: REPO_ROOT, diffBase: 'HEAD' });
  assert.equal(
    diffReport.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffReport.violations)}`
  );
});

test(
  'W96-2: Real headless Chromium E2E verifies native seamless dark/light surface, smart empty-folder collapse, in-place drawer motion, and 560ms refresh spin',
  { timeout: 45000 },
  async (t) => {
    const browser = await launchHeadlessChromium();
    t.after(async () => {
      await browser.close();
    });

    const sidebarFoldersCode = fs.readFileSync(SIDEBAR_FOLDERS_PATH, 'utf8');
    await browser.evaluate(sidebarFoldersCode);

    const result = await browser.evaluate(`(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

      const hostStyle = document.createElement('style');
      hostStyle.textContent = [
        ':root {',
        '  --ag-host-bg: #121214;',
        '  --ag-host-fg: #ececef;',
        '  --ag-host-fg-secondary: #a1a1aa;',
        '  --ag-host-fg-muted: #8b8b94;',
        '  --ag-host-border: rgba(255, 255, 255, 0.09);',
        '  --ag-host-control-border: rgba(255, 255, 255, 0.16);',
        '  --ag-host-accent: #6366f1;',
        '  --ag-host-accent-border: #818cf8;',
        '  --ag-host-accent-soft-bg: rgba(99, 102, 241, 0.16);',
        '  --ag-host-accent-on-soft: #e0e7ff;',
        '  --ag-panel-popover-bg: #1c1c20;',
        '  --ag-panel-popover-fg: #f4f4f5;',
        '  --ag-panel-row-bg: #2d2d30;',
        '  --ag-panel-inset: #000000;',
        '  --sidebar-muted: rgba(255, 255, 255, 0.06);',
        '  --sidebar-secondary: rgba(255, 255, 255, 0.10);',
        '  --muted-foreground: #8e8e98;',
        '  --secondary-foreground: #c8c8d0;',
        '}',
        ':root[data-host-theme="light"] {',
        '  --ag-host-bg: #f6f6f7;',
        '  --ag-host-fg: #18181b;',
        '  --ag-host-fg-secondary: #52525b;',
        '  --ag-host-fg-muted: #71717a;',
        '  --ag-host-border: rgba(24, 24, 27, 0.11);',
        '  --ag-host-control-border: rgba(24, 24, 27, 0.18);',
        '  --ag-panel-popover-bg: #ffffff;',
        '  --ag-panel-popover-fg: #18181b;',
        '  --ag-panel-row-bg: #e4e4e7;',
        '  --ag-panel-inset: #d4d4d8;',
        '  --sidebar-muted: rgba(24, 24, 27, 0.05);',
        '  --sidebar-secondary: rgba(24, 24, 27, 0.09);',
        '  --muted-foreground: #71717a;',
        '  --secondary-foreground: #3f3f46;',
        '}',
        'body { margin: 0; background: var(--ag-host-bg); color: var(--ag-host-fg); font-family: system-ui, sans-serif; }',
        '.sidebar-shell { width: 268px; min-height: 760px; padding: 8px 6px; background: var(--ag-host-bg); display: flex; flex-direction: column; }'
      ].join('\\n');
      document.head.appendChild(hostStyle);

      const shell = document.createElement('aside');
      shell.className = 'sidebar-shell';
      shell.setAttribute('data-testid', 'left-sidebar');
      const nativeList = document.createElement('div');
      nativeList.setAttribute('data-testid', 'conversation-list-sidebar');
      shell.appendChild(nativeList);
      document.body.appendChild(shell);

      let currentTheme = 'dark';
      let loadDelayMs = 5;
      const invokedActions = [];
      let persistedState = {
        sectionCollapsed: false,
        hideEmptyProjects: false,
        hideFiledFromNativeList: true,
        collapsedById: { 'outside-of-project': true },
        pinnedFolderIds: [],
        customFolders: [],
        sessionFolderOverrides: {}
      };

      const diskProjects = [
        { id: 'proj-empty-1', name: '代理问题', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'proj-empty-2', name: '副机调试', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'proj-empty-3', name: '光模块估值', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'proj-empty-4', name: '记忆迁移', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'proj-active', name: '极光遥测演示', isOutsideOfProject: false, isCliProject: false, rehomeEligible: true },
        { id: 'outside-of-project', name: 'Outside of project', isOutsideOfProject: true, isCliProject: false, rehomeEligible: true }
      ];

      const summaries = {
        'sess-1': {
          id: 'sess-1',
          projectId: 'proj-active',
          annotations: { title: '侧栏融合改造' },
          lastModifiedTime: Date.now() - 120000
        },
        'sess-2': {
          id: 'sess-2',
          projectId: 'proj-active',
          annotations: { title: '空文件夹折叠策略' },
          lastModifiedTime: Date.now() - 240000
        },
        'sess-3': {
          id: 'sess-3',
          projectId: 'proj-active',
          annotations: { title: '60fps 抽屉过渡验证' },
          lastModifiedTime: Date.now() - 360000
        }
      };

      const ctrl = window.AGSidebarFolders.createSidebarFoldersController({
        document,
        window,
        getTheme: () => currentTheme,
        getLang: () => 'zh-CN',
        getAccountScopeKey: () => 'w96-user',
        getCurrentSessionId: () => 'sess-1',
        readSummaries: () => summaries,
        invokeAction: async (req) => {
          invokedActions.push(JSON.parse(JSON.stringify(req)));
          if (req.action === 'load') {
            await sleep(loadDelayMs);
            return {
              ok: true,
              projects: diskProjects,
              state: JSON.parse(JSON.stringify(persistedState))
            };
          }
          if (req.action === 'save_state') {
            await sleep(6);
            if (typeof req.sectionCollapsed === 'boolean') {
              persistedState.sectionCollapsed = req.sectionCollapsed;
            }
            if (req.collapsedPatch && typeof req.collapsedPatch === 'object') {
              persistedState.collapsedById = {
                ...persistedState.collapsedById,
                ...req.collapsedPatch
              };
            }
            return {
              ok: true,
              state: JSON.parse(JSON.stringify(persistedState))
            };
          }
          return { ok: true, state: JSON.parse(JSON.stringify(persistedState)) };
        }
      });

      ctrl.mount();
      await sleep(40);

      const rootEl = document.querySelector('[data-testid="ag-sidebar-folders-section"]');
      const treeEl = rootEl.querySelector('.ag-sf-tree');
      const headerToggle = rootEl.querySelector('.ag-sf-header-toggle');
      const headerToggleClasses = Array.from(headerToggle.children).map((el) => el.className);
      const headerCountText = rootEl.querySelector('.ag-sf-header-count')?.textContent;

      const activeWrap = rootEl.querySelector('[data-ag-folder-row="proj-active"]');
      const activeCountEl = activeWrap.querySelector('.ag-sf-count');
      const empty1Wrap = rootEl.querySelector('[data-ag-folder-row="proj-empty-1"]');
      const empty1CountEl = empty1Wrap.querySelector('.ag-sf-count');
      const activeConvRow = activeWrap.querySelector('[data-ag-folder-conv-row="sess-1"]');

      const darkRootCs = getComputedStyle(rootEl);
      const darkCountCs = getComputedStyle(activeCountEl);
      const darkZeroCountCs = getComputedStyle(empty1CountEl);
      const darkActiveRowCs = getComputedStyle(activeConvRow);

      const darkMetrics = {
        rootBg: darkRootCs.backgroundColor,
        rootBorderTop: darkRootCs.borderTopWidth,
        rootRadius: darkRootCs.borderTopLeftRadius,
        countBg: darkCountCs.backgroundColor,
        countBorderTop: darkCountCs.borderTopWidth,
        zeroCountBg: darkZeroCountCs.backgroundColor,
        zeroCountDisplay: darkZeroCountCs.display,
        activeRowBg: darkActiveRowCs.backgroundColor,
        activeRowShadow: darkActiveRowCs.boxShadow,
        treeNativeScrollbar: treeEl.getAttribute('data-native-scrollbar')
      };

      currentTheme = 'light';
      document.documentElement.setAttribute('data-host-theme', 'light');
      window.dispatchEvent(new Event('ag-host-theme-palette-change'));

      const lightRootCs = getComputedStyle(rootEl);
      const lightCountCs = getComputedStyle(activeCountEl);
      const lightActiveRowCs = getComputedStyle(activeConvRow);
      const lightMetrics = {
        dataTheme: rootEl.getAttribute('data-theme'),
        rootBg: lightRootCs.backgroundColor,
        rootBorderTop: lightRootCs.borderTopWidth,
        countBg: lightCountCs.backgroundColor,
        activeRowBg: lightActiveRowCs.backgroundColor,
        activeRowShadow: lightActiveRowCs.boxShadow
      };

      currentTheme = 'dark';
      document.documentElement.removeAttribute('data-host-theme');
      window.dispatchEvent(new Event('ag-host-theme-palette-change'));

      const emptyIds = ['proj-empty-1', 'proj-empty-2', 'proj-empty-3', 'proj-empty-4'];
      const initialEmptyStates = emptyIds.map((id) => {
        const w = rootEl.querySelector('[data-ag-folder-row="' + id + '"]');
        const drawer = w.querySelector('.ag-sf-folder-drawer');
        const btn = w.querySelector('.ag-sf-folder-btn');
        const chev = btn.querySelector('.ag-sf-chev');
        return {
          id,
          drawerCollapsed: drawer.classList.contains('is-collapsed'),
          drawerInert: drawer.inert === true,
          drawerAriaHidden: drawer.getAttribute('aria-hidden'),
          drawerHeight: Math.round(drawer.getBoundingClientRect().height),
          ariaExpanded: btn.getAttribute('aria-expanded'),
          chevOpen: chev.classList.contains('is-open')
        };
      });

      const activeDrawer = activeWrap.querySelector('.ag-sf-folder-drawer');
      const activeConvRows = Array.from(activeWrap.querySelectorAll('.ag-sf-conv-row'));
      const initialActiveState = {
        drawerCollapsed: activeDrawer.classList.contains('is-collapsed'),
        drawerInert: activeDrawer.inert === true,
        ariaExpanded: activeWrap.querySelector('.ag-sf-folder-btn').getAttribute('aria-expanded'),
        chevOpen: activeWrap.querySelector('.ag-sf-chev').classList.contains('is-open'),
        visibleConvRows: activeConvRows.filter((r) => r.getBoundingClientRect().height > 18).length
      };

      const rootBeforeClick = rootEl;
      const emptyBtnBefore = empty1Wrap.querySelector('.ag-sf-folder-btn');
      const chevBefore = emptyBtnBefore.querySelector('.ag-sf-chev');
      const drawerBefore = empty1Wrap.querySelector('.ag-sf-folder-drawer');

      invokedActions.length = 0;
      emptyBtnBefore.click();
      await sleep(30);

      const rootAfterExpand = document.querySelector('[data-testid="ag-sidebar-folders-section"]');
      const empty1WrapAfterExpand = rootAfterExpand.querySelector('[data-ag-folder-row="proj-empty-1"]');
      const chevAfterExpand = empty1WrapAfterExpand.querySelector('.ag-sf-folder-btn .ag-sf-chev');
      const drawerAfterExpand = empty1WrapAfterExpand.querySelector('.ag-sf-folder-drawer');

      const expandCheck = {
        sameRoot: rootBeforeClick === rootAfterExpand,
        sameChev: chevBefore === chevAfterExpand,
        sameDrawer: drawerBefore === drawerAfterExpand,
        chevIsOpen: chevAfterExpand.classList.contains('is-open'),
        drawerIsCollapsed: drawerAfterExpand.classList.contains('is-collapsed'),
        drawerInert: drawerAfterExpand.inert === true,
        ariaExpanded: emptyBtnBefore.getAttribute('aria-expanded'),
        chevTransitionDuration: getComputedStyle(chevAfterExpand).transitionDuration,
        saveActions: invokedActions.filter((a) => a.action === 'save_state')
      };

      await sleep(210);
      const expandedDrawerHeight = Math.round(drawerAfterExpand.getBoundingClientRect().height);

      invokedActions.length = 0;
      emptyBtnBefore.click();
      await sleep(30);

      const chevAfterReCollapse = empty1Wrap.querySelector('.ag-sf-folder-btn .ag-sf-chev');
      const reCollapseCheck = {
        sameChev: chevBefore === chevAfterReCollapse,
        chevIsOpen: chevAfterReCollapse.classList.contains('is-open'),
        drawerIsCollapsed: drawerBefore.classList.contains('is-collapsed'),
        drawerInert: drawerBefore.inert === true,
        ariaExpanded: emptyBtnBefore.getAttribute('aria-expanded'),
        saveActions: invokedActions.filter((a) => a.action === 'save_state')
      };

      const hdrChevBefore = headerToggle.querySelector('.ag-sf-chev');
      const secDrawerBefore = rootEl.querySelector('.ag-sf-section-drawer');
      headerToggle.click();
      await sleep(30);
      const sectionCollapseCheck = {
        sameHeaderChev: hdrChevBefore === rootEl.querySelector('.ag-sf-header-toggle .ag-sf-chev'),
        sameSectionDrawer: secDrawerBefore === rootEl.querySelector('.ag-sf-section-drawer'),
        isCollapsed: secDrawerBefore.classList.contains('is-collapsed'),
        inert: secDrawerBefore.inert === true,
        chevOpen: hdrChevBefore.classList.contains('is-open')
      };
      headerToggle.click();
      await sleep(30);

      loadDelayMs = 10;
      const refreshBtnInitial = rootEl.querySelector('[data-ag-sf-refresh="true"]');
      const spinT0 = performance.now();
      refreshBtnInitial.click();

      const immediateBtn = rootEl.querySelector('[data-ag-sf-refresh="true"]');
      const immediateRefreshing = immediateBtn.classList.contains('is-refreshing');
      const immediateAnimName = getComputedStyle(immediateBtn.querySelector('svg')).animationName;

      await sleep(35);
      const postLoadBtn = rootEl.querySelector('[data-ag-sf-refresh="true"]');
      const postLoadRefreshing = postLoadBtn.classList.contains('is-refreshing');
      const postLoadAriaBusy = postLoadBtn.getAttribute('aria-busy');
      const postLoadAnimName = getComputedStyle(postLoadBtn.querySelector('svg')).animationName;

      document.documentElement.setAttribute('data-ag-page-hidden', 'true');
      const pausedPlayState = getComputedStyle(postLoadBtn.querySelector('svg')).animationPlayState;
      document.documentElement.removeAttribute('data-ag-page-hidden');
      const runningPlayState = getComputedStyle(postLoadBtn.querySelector('svg')).animationPlayState;

      let spinClearedAt = 0;
      const pollDeadline = performance.now() + 2000;
      while (performance.now() < pollDeadline) {
        const curBtn = rootEl.querySelector('[data-ag-sf-refresh="true"]');
        if (!curBtn.classList.contains('is-refreshing')) {
          spinClearedAt = performance.now();
          break;
        }
        await sleep(15);
      }
      const spinDurationMs = spinClearedAt > 0 ? Math.round(spinClearedAt - spinT0) : -1;
      const finalBtn = rootEl.querySelector('[data-ag-sf-refresh="true"]');
      const finalRefreshState = {
        immediateRefreshing,
        immediateAnimName,
        postLoadRefreshing,
        postLoadAriaBusy,
        postLoadAnimName,
        pausedPlayState,
        runningPlayState,
        spinDurationMs,
        clearedIsRefreshing: finalBtn.classList.contains('is-refreshing'),
        clearedAriaBusy: finalBtn.getAttribute('aria-busy'),
        clearedAnimName: getComputedStyle(finalBtn.querySelector('svg')).animationName
      };

      const liveHeaderChev = rootEl.querySelector('.ag-sf-header-toggle .ag-sf-chev');
      const optsBtn = rootEl.querySelectorAll('.ag-sf-header-actions .ag-sf-icon-btn')[2];
      optsBtn.click();
      const menuEl = document.querySelector('[data-testid="ag-sidebar-folders-menu"]');
      const menuAnimName = menuEl ? getComputedStyle(menuEl).animationName : '';
      document.documentElement.setAttribute('data-ag-lite-mode', 'true');
      const liteMenuAnimName = menuEl ? getComputedStyle(menuEl).animationName : '';
      const liteChevTransition = getComputedStyle(liveHeaderChev).transitionDuration;
      document.documentElement.removeAttribute('data-ag-lite-mode');

      ctrl.dispose();

      return {
        headerToggleClasses,
        headerCountText,
        darkMetrics,
        lightMetrics,
        initialEmptyStates,
        initialActiveState,
        expandCheck,
        expandedDrawerHeight,
        reCollapseCheck,
        sectionCollapseCheck,
        finalRefreshState,
        menuMotion: {
          menuAnimName,
          liteMenuAnimName,
          liteChevTransition
        }
      };
    })()`);

    assert.deepEqual(result.headerToggleClasses, [
      'ag-sf-header-title',
      'ag-sf-header-count',
      'ag-sf-chev is-open'
    ]);
    assert.equal(result.headerCountText, '5');

    assert.equal(result.darkMetrics.rootBg, 'rgba(0, 0, 0, 0)');
    assert.equal(result.darkMetrics.rootBorderTop, '0px');
    assert.equal(result.darkMetrics.rootRadius, '0px');
    assert.equal(result.darkMetrics.countBg, 'rgba(0, 0, 0, 0)');
    assert.equal(result.darkMetrics.countBorderTop, '0px');
    assert.equal(result.darkMetrics.zeroCountBg, 'rgba(0, 0, 0, 0)');
    assert.equal(result.darkMetrics.zeroCountDisplay, 'none');
    assert.equal(result.darkMetrics.activeRowShadow, 'none');
    assert.equal(result.darkMetrics.treeNativeScrollbar, 'true');

    assert.equal(result.lightMetrics.dataTheme, 'light');
    assert.equal(result.lightMetrics.rootBg, 'rgba(0, 0, 0, 0)');
    assert.equal(result.lightMetrics.rootBorderTop, '0px');
    assert.equal(result.lightMetrics.countBg, 'rgba(0, 0, 0, 0)');
    assert.equal(result.lightMetrics.activeRowShadow, 'none');

    assert.equal(result.initialEmptyStates.length, 4);
    for (const st of result.initialEmptyStates) {
      assert.equal(st.drawerCollapsed, true, `Empty project ${st.id} must start collapsed`);
      assert.equal(st.drawerInert, true, `Empty project ${st.id} drawer must be inert`);
      assert.equal(st.drawerAriaHidden, 'true');
      assert.equal(st.drawerHeight, 0, `Collapsed empty project ${st.id} drawer height must be 0`);
      assert.equal(st.ariaExpanded, 'false');
      assert.equal(st.chevOpen, false);
    }

    assert.equal(result.initialActiveState.drawerCollapsed, false);
    assert.equal(result.initialActiveState.drawerInert, false);
    assert.equal(result.initialActiveState.ariaExpanded, 'true');
    assert.equal(result.initialActiveState.chevOpen, true);
    assert.equal(result.initialActiveState.visibleConvRows, 3);

    assert.equal(result.expandCheck.sameRoot, true, 'rootEl identity must be preserved');
    assert.equal(
      result.expandCheck.sameChev,
      true,
      '.ag-sf-chev DOM node identity must be preserved'
    );
    assert.equal(
      result.expandCheck.sameDrawer,
      true,
      '.ag-sf-folder-drawer DOM node identity must be preserved'
    );
    assert.equal(result.expandCheck.chevIsOpen, true);
    assert.equal(result.expandCheck.drawerIsCollapsed, false);
    assert.equal(result.expandCheck.drawerInert, false);
    assert.equal(result.expandCheck.ariaExpanded, 'true');
    assert.notEqual(result.expandCheck.chevTransitionDuration, '0s');
    assert.equal(result.expandCheck.saveActions.length, 1);
    assert.deepEqual(result.expandCheck.saveActions[0].collapsedPatch, { 'proj-empty-1': false });
    assert.ok(
      result.expandedDrawerHeight > 16,
      `Expanded empty project drawer should reveal drop hint (>16px), got ${result.expandedDrawerHeight}`
    );

    assert.equal(result.reCollapseCheck.sameChev, true);
    assert.equal(result.reCollapseCheck.chevIsOpen, false);
    assert.equal(result.reCollapseCheck.drawerIsCollapsed, true);
    assert.equal(result.reCollapseCheck.drawerInert, true);
    assert.equal(result.reCollapseCheck.ariaExpanded, 'false');
    assert.equal(result.reCollapseCheck.saveActions.length, 1);
    assert.deepEqual(result.reCollapseCheck.saveActions[0].collapsedPatch, {
      'proj-empty-1': true
    });

    assert.equal(result.sectionCollapseCheck.sameHeaderChev, true);
    assert.equal(result.sectionCollapseCheck.sameSectionDrawer, true);
    assert.equal(result.sectionCollapseCheck.isCollapsed, true);
    assert.equal(result.sectionCollapseCheck.inert, true);
    assert.equal(result.sectionCollapseCheck.chevOpen, false);

    assert.equal(result.finalRefreshState.immediateRefreshing, true);
    assert.equal(result.finalRefreshState.immediateAnimName, 'ag-sf-spin');
    assert.equal(result.finalRefreshState.postLoadRefreshing, true);
    assert.equal(result.finalRefreshState.postLoadAriaBusy, 'true');
    assert.equal(result.finalRefreshState.postLoadAnimName, 'ag-sf-spin');
    assert.equal(result.finalRefreshState.pausedPlayState, 'paused');
    assert.equal(result.finalRefreshState.runningPlayState, 'running');
    assert.ok(
      result.finalRefreshState.spinDurationMs >= 520,
      `Refresh spin must last >= 520ms even when load resolves in 10ms, got ${result.finalRefreshState.spinDurationMs}ms`
    );
    assert.equal(result.finalRefreshState.clearedIsRefreshing, false);
    assert.equal(result.finalRefreshState.clearedAriaBusy, null);
    assert.equal(result.finalRefreshState.clearedAnimName, 'none');

    assert.equal(result.menuMotion.menuAnimName, 'ag-sf-pop-in');
    assert.equal(result.menuMotion.liteMenuAnimName, 'none');
    assert.equal(result.menuMotion.liteChevTransition, '0s');

    t.diagnostic(
      JSON.stringify({
        chromiumBin: browser.bin,
        darkRootBg: result.darkMetrics.rootBg,
        darkRootBorderTop: result.darkMetrics.rootBorderTop,
        darkCountBg: result.darkMetrics.countBg,
        lightRootBg: result.lightMetrics.rootBg,
        lightCountBg: result.lightMetrics.countBg,
        treeNativeScrollbar: result.darkMetrics.treeNativeScrollbar,
        emptyFoldersCollapsedCount: result.initialEmptyStates.length,
        activeFolderVisibleConvs: result.initialActiveState.visibleConvRows,
        inPlaceDomIdentityPreserved:
          result.expandCheck.sameRoot &&
          result.expandCheck.sameChev &&
          result.expandCheck.sameDrawer &&
          result.reCollapseCheck.sameChev &&
          result.sectionCollapseCheck.sameHeaderChev,
        expandedEmptyDrawerHeightPx: result.expandedDrawerHeight,
        refreshSpinDurationMs: result.finalRefreshState.spinDurationMs
      })
    );
  }
);
