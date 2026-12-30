'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const SKILLS_UI_PATH = path.join(REPO_ROOT, 'src', 'renderer', 'skills-manager-ui.js');
const I18N_RUNTIME_PATH = path.join(REPO_ROOT, 'i18n', 'i18n-runtime.js');
const THIS_TEST_PATH = __filename;
const THEME_CHECK_SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-ui-theme-tokens.js');
const skillsUiMod = require(SKILLS_UI_PATH);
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

function parseCssRules(cssText) {
  const rules = [];
  function walk(str) {
    let i = 0;
    const len = str.length;
    while (i < len) {
      while (i < len && /[\s;]/.test(str[i])) i += 1;
      if (i >= len) break;
      const headerStart = i;
      let parenDepth = 0;
      let inQuote = '';
      while (i < len) {
        const ch = str[i];
        if (inQuote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inQuote) inQuote = '';
          i += 1;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inQuote = ch;
          i += 1;
          continue;
        }
        if (ch === '(') {
          parenDepth += 1;
          i += 1;
          continue;
        }
        if (ch === ')') {
          parenDepth = Math.max(0, parenDepth - 1);
          i += 1;
          continue;
        }
        if (parenDepth === 0 && (ch === '{' || ch === ';')) break;
        i += 1;
      }
      if (i >= len) break;
      if (str[i] === ';') {
        i += 1;
        continue;
      }
      const header = str.slice(headerStart, i).trim();
      let depth = 1;
      const bodyStart = i + 1;
      i += 1;
      inQuote = '';
      while (i < len && depth > 0) {
        const ch = str[i];
        if (inQuote) {
          if (ch === '\\') {
            i += 2;
            continue;
          }
          if (ch === inQuote) inQuote = '';
          i += 1;
          continue;
        }
        if (ch === '"' || ch === "'") {
          inQuote = ch;
          i += 1;
          continue;
        }
        if (ch === '{') depth += 1;
        else if (ch === '}') depth -= 1;
        i += 1;
      }
      const body = str.slice(bodyStart, i - 1);
      if (
        /^@(?:-\w+-)?keyframes\b/i.test(header) ||
        /^@property\b/i.test(header) ||
        /^@font-face\b/i.test(header)
      ) {
        continue;
      }
      if (/^@(?:media|supports|layer|container)\b/i.test(header)) {
        walk(body);
        continue;
      }
      if (header) {
        rules.push({ selector: header, body });
      }
    }
  }
  walk(String(cssText || ''));
  return rules;
}

function splitSelectors(selectorList) {
  const parts = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i];
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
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
  assert.ok(bin, 'Chromium or Edge binary is required for W96 headless motion tests');
  const isHeadlessShell = /chrome-headless-shell/i.test(path.basename(bin));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w96-chrome-'));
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
      throw new Error(`Chromium eval failed: ${text}`);
    }
    return res?.result?.value;
  }

  async function close() {
    try {
      ws.close();
    } catch {}
    try {
      proc.kill();
    } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }]
  });

  return { bin, send, evaluate, close };
}

test('W96-1: Zero-comment hygiene, Object.hasOwn, zero will-change, issue-515 idle GPU gate, and UI theme token checks', () => {
  const skillsSrc = fs.readFileSync(SKILLS_UI_PATH, 'utf8');
  const testSrc = fs.readFileSync(THIS_TEST_PATH, 'utf8');

  assert.deepEqual(
    findJsComments(skillsSrc),
    [],
    'skills-manager-ui.js must contain zero JS comments'
  );
  assert.deepEqual(findJsComments(testSrc), [], 'W96 test file must contain zero JS comments');

  const legacyHasOwn = '.hasOwn' + 'Property(';
  assert.equal(
    skillsSrc.includes(legacyHasOwn),
    false,
    'skills-manager-ui.js must use Object.hasOwn'
  );
  assert.equal(testSrc.includes(legacyHasOwn), false, 'W96 test file must use Object.hasOwn');

  assert.equal(
    /will-change\s*:/i.test(skillsSrc),
    false,
    'skills-manager-ui.js must not introduce any will-change CSS property'
  );

  const css = skillsUiMod.buildSkillsManagerCss();
  assert.equal(/will-change\s*:/i.test(css), false, 'Generated CSS must not contain will-change');
  assert.ok(
    css.includes('@keyframes ag-sm-refresh-spin'),
    'CSS must define @keyframes ag-sm-refresh-spin'
  );
  assert.ok(
    css.includes('@keyframes ag-sm-list-enter-a'),
    'CSS must define @keyframes ag-sm-list-enter-a'
  );
  assert.ok(
    css.includes('@keyframes ag-sm-list-enter-b'),
    'CSS must define @keyframes ag-sm-list-enter-b'
  );
  assert.ok(
    css.includes('.ag-sm-tab-indicator'),
    'CSS must style sliding capsule .ag-sm-tab-indicator'
  );
  assert.ok(
    css.includes('html[data-ag-page-hidden="true"]') &&
      css.includes('animation-play-state: paused !important'),
    'CSS must pause refresh spin when html[data-ag-page-hidden="true"]'
  );
  assert.ok(
    css.includes('html[data-ag-lite-mode="true"]'),
    'CSS must disable animations and transitions in lite mode'
  );

  const rules = parseCssRules(css);
  const infiniteRules = rules.filter((r) =>
    /\banimation(?:-[a-z-]+)?\s*:[^;]*\binfinite\b/i.test(r.body)
  );
  assert.ok(infiniteRules.length >= 1, 'Expected .is-refreshing svg infinite spin rule');
  for (const rule of infiniteRules) {
    for (const sel of splitSelectors(rule.selector)) {
      assert.match(
        sel,
        /\.is-refreshing\b/,
        `Every infinite animation selector must require .is-refreshing, got: ${sel}`
      );
    }
  }

  const tokenAudit = auditUiThemeTokens({ rootDir: REPO_ROOT });
  assert.equal(
    tokenAudit.ok,
    true,
    `UI theme token audit must pass with 0 violations: ${JSON.stringify(tokenAudit.violations)}`
  );

  const diffOut = execFileSync(process.execPath, [THEME_CHECK_SCRIPT, '--diff-base', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.ok(typeof diffOut === 'string');
});

test(
  'W96-2: Real headless Chromium verifies 560ms refresh spin completion on 10ms IPC, sliding capsule mid-transition interpolation, zero-jitter tab widths, <16ms 450-item clicks, and body phase alternation',
  { timeout: 45000 },
  async (t) => {
    const skillsSrc = fs.readFileSync(SKILLS_UI_PATH, 'utf8');
    const i18nSrc = fs.readFileSync(I18N_RUNTIME_PATH, 'utf8');
    const browser = await launchHeadlessChromium();
    try {
      await browser.evaluate(`(() => {
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.setProperty('--ag-host-bg', '#18181b');
        document.documentElement.style.setProperty('--ag-host-fg', '#f4f4f5');
        document.documentElement.style.setProperty('--ag-host-fg-secondary', '#a1a1aa');
        document.documentElement.style.setProperty('--ag-host-fg-muted', '#8e8e98');
        document.documentElement.style.setProperty('--ag-host-border', 'rgba(255,255,255,0.09)');
        document.documentElement.style.setProperty('--ag-host-accent', '#7c3aed');
        document.documentElement.style.setProperty('--ag-host-accent-soft-bg', 'rgba(124, 58, 237, 0.18)');
        document.documentElement.style.setProperty('--ag-host-accent-border', 'rgba(124, 58, 237, 0.45)');
        document.documentElement.style.setProperty('--ag-host-accent-on-soft', '#ddd6fe');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#232328');
        document.body.style.margin = '0';
        document.body.style.background = '#18181b';
        document.body.innerHTML =
          '<div style="display:flex;width:1440px;height:900px">' +
            '<aside data-testid="left-sidebar" class="bg-sidebar flex flex-col" style="width:240px;height:900px">' +
              '<div data-testid="sidebar-navigation-items" class="flex flex-col">' +
                '<button type="button" data-testid="new-conversation-button">New Conversation</button>' +
                '<button type="button" data-testid="automations-button">Automations</button>' +
                '<button type="button" data-testid="plugins-button">Plugins</button>' +
              '</div>' +
            '</aside>' +
            '<main style="flex:1;height:900px"></main>' +
          '</div>';
        return true;
      })()`);

      await browser.evaluate(i18nSrc);
      await browser.evaluate(skillsSrc);

      const metrics = await browser.evaluate(`(async () => {
        const items = [];
        for (let i = 0; i < 420; i += 1) {
          const isDormant = i < 114;
          const days = isDormant ? (30 + (i % 90)) : (i % 29);
          items.push({
            kind: 'skill',
            scope: i % 3 === 0 ? 'user' : (i % 3 === 1 ? 'agents' : 'workspace'),
            id: 'skill-' + String(i + 1).padStart(3, '0'),
            name: 'Skill Module ' + String(i + 1).padStart(3, '0'),
            description: 'Skill workflow #' + (i + 1) + ' for motion and progressive rendering benchmarks.',
            status: 'active',
            enabled: true,
            canVault: true,
            canToggle: false,
            isSelf: false,
            catalogTokens: 120 + (i % 240),
            estimatedTokens: 900 + (i % 1800),
            usageCount: isDormant ? (i % 2) : (1 + (i % 45)),
            lastUsedAtMs: isDormant ? 0 : (Date.now() - days * 86400000),
            dormantDays: days,
            isDormant
          });
        }
        for (let i = 0; i < 18; i += 1) {
          items.push({
            kind: 'skill',
            scope: 'user',
            id: 'vaulted-' + String(i + 1).padStart(3, '0'),
            name: 'Vaulted Skill ' + String(i + 1).padStart(3, '0'),
            description: 'Vaulted skill archive #' + (i + 1),
            status: 'vaulted',
            enabled: false,
            canVault: true,
            canToggle: false,
            isSelf: false,
            catalogTokens: 140 + i * 5,
            estimatedTokens: 1100 + i * 20,
            usageCount: 0,
            lastUsedAtMs: 0,
            dormantDays: 65 + i,
            isDormant: true
          });
        }
        for (let i = 0; i < 12; i += 1) {
          items.push({
            kind: 'plugin',
            scope: 'plugin',
            id: 'plugin-' + String(i + 1).padStart(2, '0'),
            name: 'Local Plugin ' + String(i + 1).padStart(2, '0'),
            description: 'Local plugin #' + (i + 1),
            status: 'disabled',
            enabled: false,
            canVault: false,
            canToggle: true,
            isSelf: false,
            version: '1.' + i + '.0',
            ruleFilesCount: 2,
            catalogTokens: 210 + i * 15,
            estimatedTokens: 210 + i * 15,
            usageCount: 0,
            lastUsedAtMs: 0,
            dormantDays: 0,
            isDormant: false
          });
        }

        function buildSummary() {
          return {
            activeSkillsCount: 420,
            vaultedSkillsCount: 18,
            dormantSkillsCount: 114,
            activeCatalogTokens: 98000,
            activeFullTokens: 740000,
            savedCatalogTokens: 3200,
            pluginsCount: 12,
            enabledPluginsCount: 0,
            disabledPluginsCount: 12
          };
        }

        let listDelayMs = 0;
        let listCalls = 0;
        const invokeAction = async (payload) => {
          if (payload?.action === 'list') {
            listCalls += 1;
            if (listDelayMs > 0) {
              await new Promise((r) => setTimeout(r, listDelayMs));
            }
            return { ok: true, summary: buildSummary(), items: items.map((x) => ({ ...x })) };
          }
          return { ok: false, error: 'unsupported' };
        };

        const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

        const ctrl = window.AGSkillsManagerUI.createSidebarSkillsManagerController({
          document,
          window,
          lang: 'zh-CN',
          invokeAction
        });
        ctrl.syncMount('zh-CN');
        ctrl.openFullPage();

        const page = document.getElementById('ag-skills-manager-page');
        const waitStart = performance.now();
        while (page.querySelectorAll('.ag-sm-row').length < 450 && performance.now() - waitStart < 2000) {
          await waitFrame();
        }
        await waitFrame();

        const refreshBtn = page.querySelector('[data-ag-sm-refresh]');
        const refreshSvg = refreshBtn.querySelector('svg');
        const tabsEl = page.querySelector('[data-ag-sm-tabs]');
        const indicatorEl = tabsEl.querySelector('[data-ag-sm-tab-indicator]');
        const bodyEl = page.querySelector('[data-ag-sm-body]');
        const initialTabBtns = Array.from(tabsEl.querySelectorAll('[data-ag-sm-filter]'));
        const initialWidths = initialTabBtns.map((b) => b.offsetWidth);

        const initialGlider = {
          indicatorExists: Boolean(indicatorEl),
          readyAttr: tabsEl.getAttribute('data-ag-sm-glider-ready'),
          animAttrOnOpen: tabsEl.getAttribute('data-ag-sm-glider-anim'),
          tabXVar: tabsEl.style.getPropertyValue('--sm-tab-x').trim(),
          tabWVar: tabsEl.style.getPropertyValue('--sm-tab-w').trim(),
          allOffsetLeft: initialTabBtns[0].offsetLeft,
          allOffsetWidth: initialTabBtns[0].offsetWidth,
          indicatorOpacity: Number(getComputedStyle(indicatorEl).opacity),
          indicatorRectLeft: Number(indicatorEl.getBoundingClientRect().left.toFixed(2)),
          allRectLeft: Number(initialTabBtns[0].getBoundingClientRect().left.toFixed(2)),
          indicatorRectWidth: Number(indicatorEl.getBoundingClientRect().width.toFixed(2)),
          allRectWidth: Number(initialTabBtns[0].getBoundingClientRect().width.toFixed(2)),
          initialBodyPhase: bodyEl.getAttribute('data-ag-sm-switch-phase')
        };

        const idleRefreshBefore = {
          isRefreshing: refreshBtn.classList.contains('is-refreshing'),
          spinningAttr: refreshBtn.getAttribute('data-ag-sm-spinning'),
          ariaBusy: refreshBtn.getAttribute('aria-busy'),
          svgAnimName: getComputedStyle(refreshSvg).animationName
        };

        listDelayMs = 10;
        const callsBeforeClick = listCalls;
        const tSpinStart = performance.now();
        refreshBtn.click();
        const immediateSpin = {
          isRefreshing: refreshBtn.classList.contains('is-refreshing'),
          spinningAttr: refreshBtn.getAttribute('data-ag-sm-spinning'),
          ariaBusy: refreshBtn.getAttribute('aria-busy'),
          stateSpinning: ctrl.getState().refreshSpinning,
          svgAnimName: getComputedStyle(refreshSvg).animationName,
          svgPlayState: getComputedStyle(refreshSvg).animationPlayState
        };

        await sleep(35);
        const afterFastIpcResolved = {
          listCallsDelta: listCalls - callsBeforeClick,
          loadingFinished: ctrl.getState().loading === false,
          stillRefreshingAfterRenderAll: refreshBtn.classList.contains('is-refreshing'),
          stillAriaBusy: refreshBtn.getAttribute('aria-busy') === 'true',
          svgAnimName: getComputedStyle(refreshSvg).animationName
        };

        await sleep(140);
        const midSpinTransform = getComputedStyle(refreshSvg).transform;
        document.documentElement.setAttribute('data-ag-page-hidden', 'true');
        const pausedPlayState = getComputedStyle(refreshSvg).animationPlayState;
        document.documentElement.removeAttribute('data-ag-page-hidden');
        const resumedPlayState = getComputedStyle(refreshSvg).animationPlayState;

        let spinClearedAtMs = -1;
        while (performance.now() - tSpinStart < 1500) {
          if (!refreshBtn.classList.contains('is-refreshing')) {
            spinClearedAtMs = Number((performance.now() - tSpinStart).toFixed(1));
            break;
          }
          await waitFrame();
        }
        const afterSpinCleared = {
          spinClearedAtMs,
          isRefreshing: refreshBtn.classList.contains('is-refreshing'),
          spinningAttr: refreshBtn.getAttribute('data-ag-sm-spinning'),
          ariaBusy: refreshBtn.getAttribute('aria-busy'),
          stateSpinning: ctrl.getState().refreshSpinning,
          svgAnimName: getComputedStyle(refreshSvg).animationName
        };

        const allBtn = tabsEl.querySelector('[data-ag-sm-filter="all"]');
        const pluginsBtn = tabsEl.querySelector('[data-ag-sm-filter="plugins"]');
        const startLeft = Number(allBtn.getBoundingClientRect().left.toFixed(2));
        const targetLeft = Number(pluginsBtn.getBoundingClientRect().left.toFixed(2));
        const targetWidth = Number(pluginsBtn.getBoundingClientRect().width.toFixed(2));

        const tSlideClick = performance.now();
        pluginsBtn.click();
        const slideClickSyncMs = Number((performance.now() - tSlideClick).toFixed(3));
        const afterPluginsClickVars = {
          animAttr: tabsEl.getAttribute('data-ag-sm-glider-anim'),
          tabXVar: tabsEl.style.getPropertyValue('--sm-tab-x').trim(),
          tabWVar: tabsEl.style.getPropertyValue('--sm-tab-w').trim(),
          expectedX: pluginsBtn.offsetLeft + 'px',
          expectedW: pluginsBtn.offsetWidth + 'px',
          phaseAfterFirstSwitch: bodyEl.getAttribute('data-ag-sm-switch-phase'),
          bodyAnimFirst: getComputedStyle(bodyEl).animationName
        };

        const sampledLefts = [];
        const sampleStart = performance.now();
        while (performance.now() - sampleStart < 275) {
          await waitFrame();
          sampledLefts.push(Number(indicatorEl.getBoundingClientRect().left.toFixed(2)));
        }
        await waitFrame();
        const settledRect = indicatorEl.getBoundingClientRect();
        const midInterpolatedLefts = sampledLefts.filter(
          (x) => x > startLeft + 8 && x < targetLeft - 8
        );

        const tabLatencyBench = [];
        const phasesObserved = [afterPluginsClickVars.phaseAfterFirstSwitch];
        const widthDriftByStep = [];
        for (const filterName of ['active', 'dormant', 'vaulted', 'all', 'active']) {
          const btn = tabsEl.querySelector('[data-ag-sm-filter="' + filterName + '"]');
          const t0 = performance.now();
          btn.click();
          const syncMs = Number((performance.now() - t0).toFixed(3));
          ctrl.flushPendingRows();
          const curBtns = Array.from(tabsEl.querySelectorAll('[data-ag-sm-filter]'));
          const nodesPreserved =
            curBtns.every((b, idx) => b === initialTabBtns[idx]) &&
            tabsEl.querySelector('[data-ag-sm-tab-indicator]') === indicatorEl;
          const maxWidthDelta = curBtns.reduce(
            (mx, b, idx) => Math.max(mx, Math.abs(b.offsetWidth - initialWidths[idx])),
            0
          );
          widthDriftByStep.push(maxWidthDelta);
          phasesObserved.push(bodyEl.getAttribute('data-ag-sm-switch-phase'));
          tabLatencyBench.push({
            filter: filterName,
            syncMs,
            nodesPreserved,
            maxWidthDelta,
            tabXVar: tabsEl.style.getPropertyValue('--sm-tab-x').trim(),
            tabWVar: tabsEl.style.getPropertyValue('--sm-tab-w').trim(),
            btnOffsetLeftPx: btn.offsetLeft + 'px',
            btnOffsetWidthPx: btn.offsetWidth + 'px'
          });
        }

        const phaseBeforeNoop = bodyEl.getAttribute('data-ag-sm-switch-phase');
        tabsEl.querySelector('[data-ag-sm-filter="active"]').click();
        const phaseAfterNoop = bodyEl.getAttribute('data-ag-sm-switch-phase');

        page.querySelector('[data-ag-sm-sort-trigger]').click();
        page.querySelector('[data-ag-sm-sort="tokens"]').click();
        const phaseAfterSortSwitch = bodyEl.getAttribute('data-ag-sm-switch-phase');
        const bodyAnimAfterSort = getComputedStyle(bodyEl).animationName;

        document.documentElement.setAttribute('data-ag-lite-mode', 'true');
        const liteModeCheck = {
          bodyAnimName: getComputedStyle(bodyEl).animationName,
          indicatorTransitionDuration: getComputedStyle(indicatorEl).transitionDuration
        };
        document.documentElement.removeAttribute('data-ag-lite-mode');

        const modal = window.AGSkillsManagerUI.createSkillsManagerModal({
          document,
          window,
          invokeAction
        });
        modal.open();
        await waitFrame();
        const modalEl = document.getElementById('ag-skills-manager-modal');
        const modalRefreshBtn = modalEl.querySelector('[data-ag-sm-refresh]');
        modalRefreshBtn.click();
        const modalSpinStarted = modal.getState().refreshSpinning && modalRefreshBtn.classList.contains('is-refreshing');
        modal.close();
        const modalSpinCanceledOnClose =
          modal.getState().refreshSpinning === false &&
          modalRefreshBtn.classList.contains('is-refreshing') === false;
        modal.dispose();

        return {
          initialGlider,
          idleRefreshBefore,
          immediateSpin,
          afterFastIpcResolved,
          midSpinTransform,
          pausedPlayState,
          resumedPlayState,
          afterSpinCleared,
          slideTransition: {
            startLeft,
            targetLeft,
            targetWidth,
            slideClickSyncMs,
            afterPluginsClickVars,
            sampledCount: sampledLefts.length,
            midInterpolatedCount: midInterpolatedLefts.length,
            sampleMidLeft: midInterpolatedLefts[Math.floor(midInterpolatedLefts.length / 2)] ?? null,
            settledLeft: Number(settledRect.left.toFixed(2)),
            settledWidth: Number(settledRect.width.toFixed(2))
          },
          tabLatencyBench,
          widthDriftByStep,
          phasesObserved,
          phaseBeforeNoop,
          phaseAfterNoop,
          phaseAfterSortSwitch,
          bodyAnimAfterSort,
          liteModeCheck,
          modalSpinStarted,
          modalSpinCanceledOnClose
        };
      })()`);

      await browser.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
      });
      const reducedMotionCheck = await browser.evaluate(`(() => {
        const page = document.getElementById('ag-skills-manager-page');
        const bodyEl = page.querySelector('[data-ag-sm-body]');
        const indicatorEl = page.querySelector('[data-ag-sm-tab-indicator]');
        const refreshBtn = page.querySelector('[data-ag-sm-refresh]');
        refreshBtn.click();
        const refreshSvg = refreshBtn.querySelector('svg');
        return {
          bodyAnimName: getComputedStyle(bodyEl).animationName,
          refreshSvgAnimName: getComputedStyle(refreshSvg).animationName,
          indicatorTransitionDuration: getComputedStyle(indicatorEl).transitionDuration
        };
      })()`);

      await browser.evaluate(`(() => {
        const page = document.getElementById('ag-skills-manager-page');
        const backBtn = page.querySelector('[data-ag-sm-back]');
        backBtn.click();
        return true;
      })()`);

      t.diagnostic(
        `W96_CHROMIUM_MOTION_METRICS=${JSON.stringify({
          browser: browser.bin,
          metrics,
          reducedMotionCheck
        })}`
      );

      assert.equal(metrics.initialGlider.indicatorExists, true);
      assert.equal(metrics.initialGlider.readyAttr, 'true');
      assert.equal(
        metrics.initialGlider.animAttrOnOpen,
        null,
        'Initial open must position glider without sliding from 0px'
      );
      assert.equal(metrics.initialGlider.tabXVar, `${metrics.initialGlider.allOffsetLeft}px`);
      assert.equal(metrics.initialGlider.tabWVar, `${metrics.initialGlider.allOffsetWidth}px`);
      assert.equal(metrics.initialGlider.indicatorOpacity, 1);
      assert.ok(
        Math.abs(metrics.initialGlider.indicatorRectLeft - metrics.initialGlider.allRectLeft) <= 1,
        `Initial glider left (${metrics.initialGlider.indicatorRectLeft}) must match first tab (${metrics.initialGlider.allRectLeft})`
      );
      assert.ok(
        Math.abs(metrics.initialGlider.indicatorRectWidth - metrics.initialGlider.allRectWidth) <=
          1,
        `Initial glider width (${metrics.initialGlider.indicatorRectWidth}) must match first tab (${metrics.initialGlider.allRectWidth})`
      );
      assert.equal(metrics.initialGlider.initialBodyPhase, null);

      assert.equal(metrics.idleRefreshBefore.isRefreshing, false);
      assert.equal(metrics.idleRefreshBefore.spinningAttr, null);
      assert.equal(metrics.idleRefreshBefore.ariaBusy, null);
      assert.equal(metrics.idleRefreshBefore.svgAnimName, 'none');

      assert.equal(metrics.immediateSpin.isRefreshing, true);
      assert.equal(metrics.immediateSpin.spinningAttr, 'true');
      assert.equal(metrics.immediateSpin.ariaBusy, 'true');
      assert.equal(metrics.immediateSpin.stateSpinning, true);
      assert.equal(metrics.immediateSpin.svgAnimName, 'ag-sm-refresh-spin');
      assert.equal(metrics.immediateSpin.svgPlayState, 'running');

      assert.equal(metrics.afterFastIpcResolved.listCallsDelta, 1);
      assert.equal(metrics.afterFastIpcResolved.loadingFinished, true);
      assert.equal(
        metrics.afterFastIpcResolved.stillRefreshingAfterRenderAll,
        true,
        'renderAll() after 10ms response must NOT wipe .is-refreshing mid-cycle'
      );
      assert.equal(metrics.afterFastIpcResolved.stillAriaBusy, true);
      assert.equal(metrics.afterFastIpcResolved.svgAnimName, 'ag-sm-refresh-spin');

      assert.notEqual(metrics.midSpinTransform, 'none');
      assert.notEqual(metrics.midSpinTransform, 'matrix(1, 0, 0, 1, 0, 0)');
      assert.equal(metrics.pausedPlayState, 'paused');
      assert.equal(metrics.resumedPlayState, 'running');

      assert.ok(
        metrics.afterSpinCleared.spinClearedAtMs >= 520 &&
          metrics.afterSpinCleared.spinClearedAtMs < 1100,
        `Refresh spin on 10ms response must stay active >= 520ms for full 360deg turn, got ${metrics.afterSpinCleared.spinClearedAtMs}ms`
      );
      assert.equal(metrics.afterSpinCleared.isRefreshing, false);
      assert.equal(metrics.afterSpinCleared.spinningAttr, null);
      assert.equal(metrics.afterSpinCleared.ariaBusy, null);
      assert.equal(metrics.afterSpinCleared.stateSpinning, false);
      assert.equal(metrics.afterSpinCleared.svgAnimName, 'none');

      assert.ok(
        metrics.slideTransition.slideClickSyncMs < 16,
        `Slide click took ${metrics.slideTransition.slideClickSyncMs}ms (must be < 16ms)`
      );
      assert.equal(metrics.slideTransition.afterPluginsClickVars.animAttr, 'true');
      assert.equal(
        metrics.slideTransition.afterPluginsClickVars.tabXVar,
        metrics.slideTransition.afterPluginsClickVars.expectedX
      );
      assert.equal(
        metrics.slideTransition.afterPluginsClickVars.tabWVar,
        metrics.slideTransition.afterPluginsClickVars.expectedW
      );
      assert.ok(
        metrics.slideTransition.midInterpolatedCount >= 2,
        `Expected >= 2 mid-transition interpolated frames between ${metrics.slideTransition.startLeft} and ${metrics.slideTransition.targetLeft}, got ${metrics.slideTransition.midInterpolatedCount}`
      );
      assert.ok(
        Math.abs(metrics.slideTransition.settledLeft - metrics.slideTransition.targetLeft) <= 1,
        `Settled glider left (${metrics.slideTransition.settledLeft}) must align with target tab (${metrics.slideTransition.targetLeft})`
      );
      assert.ok(
        Math.abs(metrics.slideTransition.settledWidth - metrics.slideTransition.targetWidth) <= 1,
        `Settled glider width (${metrics.slideTransition.settledWidth}) must align with target tab (${metrics.slideTransition.targetWidth})`
      );

      for (const step of metrics.tabLatencyBench) {
        assert.ok(
          step.syncMs < 16,
          `450-item tab switch "${step.filter}" took ${step.syncMs}ms (must be < 16ms)`
        );
        assert.equal(step.nodesPreserved, true, 'Tab button and indicator DOM nodes must persist');
        assert.equal(step.maxWidthDelta, 0, 'Tab button widths must have 0px jitter on selection');
        assert.equal(step.tabXVar, step.btnOffsetLeftPx);
        assert.equal(step.tabWVar, step.btnOffsetWidthPx);
      }

      assert.deepEqual(metrics.phasesObserved, ['a', 'b', 'a', 'b', 'a', 'b']);
      assert.equal(
        metrics.slideTransition.afterPluginsClickVars.bodyAnimFirst,
        'ag-sm-list-enter-a'
      );
      assert.equal(metrics.phaseBeforeNoop, 'b');
      assert.equal(metrics.phaseAfterNoop, 'b', 'Re-clicking active tab must not re-animate body');
      assert.equal(metrics.phaseAfterSortSwitch, 'a');
      assert.equal(metrics.bodyAnimAfterSort, 'ag-sm-list-enter-a');

      assert.equal(metrics.liteModeCheck.bodyAnimName, 'none');
      assert.equal(metrics.liteModeCheck.indicatorTransitionDuration, '0s');

      assert.equal(reducedMotionCheck.bodyAnimName, 'none');
      assert.equal(reducedMotionCheck.refreshSvgAnimName, 'none');
      assert.equal(reducedMotionCheck.indicatorTransitionDuration, '0s');

      assert.equal(metrics.modalSpinStarted, true);
      assert.equal(metrics.modalSpinCanceledOnClose, true);
    } finally {
      await browser.close();
    }
  }
);
