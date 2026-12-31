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
  const candidates = [
    process.env.CHROME_PATH,
    process.env.EDGE_PATH,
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
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error('Timed out waiting for headless Chromium CDP target');
}

async function launchHeadlessChromium() {
  const bin = resolveChromiumBinary();
  assert.ok(bin, 'Chromium or Edge binary is required for headless benchmark');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w90-chrome-'));
  const proc = spawn(
    bin,
    [
      '--headless=new',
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
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let stderrBuf = '';
  let port = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out reading Chromium DevTools port: ${stderrBuf}`));
    }, 10000);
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

  return { send, evaluate, close };
}

test('W90-1: Zero-comment hygiene, Object.hasOwn, i18n fast-skip IDs/selectors, and UI theme token gate', () => {
  const skillsSrc = fs.readFileSync(SKILLS_UI_PATH, 'utf8');
  const testSrc = fs.readFileSync(THIS_TEST_PATH, 'utf8');
  const i18nSrc = fs.readFileSync(I18N_RUNTIME_PATH, 'utf8');

  assert.deepEqual(
    findJsComments(skillsSrc),
    [],
    'skills-manager-ui.js must contain zero comments'
  );
  assert.deepEqual(findJsComments(testSrc), [], 'W90 test file must contain zero comments');

  const forbiddenHasOwn = '.hasOwn' + 'Property(';
  assert.equal(
    skillsSrc.includes(forbiddenHasOwn),
    false,
    'skills-manager-ui.js must use Object.hasOwn instead of legacy hasOwn check'
  );
  assert.equal(
    testSrc.includes(forbiddenHasOwn),
    false,
    'W90 test file must use Object.hasOwn instead of legacy hasOwn check'
  );

  assert.ok(
    skillsSrc.includes("el.className = 'ag-sm-page-scope ag-i18n-skip-editor-instance'"),
    'ensureFullPageEl must carry ag-i18n-skip-editor-instance'
  );
  assert.ok(
    skillsSrc.includes("el.className = 'ag-i18n-skip-editor-instance'"),
    'buildModalElement must carry ag-i18n-skip-editor-instance'
  );
  assert.ok(
    skillsSrc.includes('content-visibility: auto;'),
    'row CSS must include content-visibility: auto'
  );
  assert.ok(
    skillsSrc.includes('contain-intrinsic-size: auto 86px;'),
    'row CSS must include contain-intrinsic-size'
  );
  assert.ok(
    skillsSrc.includes('contain: layout style paint;'),
    'row CSS must include layout style paint containment'
  );

  assert.ok(
    i18nSrc.includes("'ag-skills-manager-page': 1"),
    'i18n PROTECTED_ID_SET must include ag-skills-manager-page'
  );
  assert.ok(
    i18nSrc.includes("'ag-skills-manager-modal': 1"),
    'i18n PROTECTED_ID_SET must include ag-skills-manager-modal'
  );
  assert.ok(
    i18nSrc.includes("'ag-sidebar-skills-btn': 1"),
    'i18n PROTECTED_ID_SET must include ag-sidebar-skills-btn'
  );
  assert.ok(
    i18nSrc.includes("'#ag-skills-manager-page'"),
    'i18n PLUGIN_OWNED_SELECTORS must include #ag-skills-manager-page'
  );
  assert.ok(
    i18nSrc.includes("'#ag-skills-manager-modal'"),
    'i18n PLUGIN_OWNED_SELECTORS must include #ag-skills-manager-modal'
  );

  const out = execFileSync(process.execPath, [THEME_CHECK_SCRIPT, '--diff-base', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8'
  });
  assert.ok(typeof out === 'string');
});

test('W90-2: Real headless Chromium 450-item tab switch benchmark (<16ms frame-1, <250ms full populate, cache reuse & mutation invalidation)', async (t) => {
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

    const result = await browser.evaluate(`(async () => {
      const items = [];
      for (let i = 0; i < 420; i += 1) {
        const isDormant = i < 114;
        const days = isDormant ? (30 + (i % 90)) : (i % 29);
        items.push({
          kind: 'skill',
          scope: i % 3 === 0 ? 'user' : (i % 3 === 1 ? 'agents' : 'workspace'),
          id: 'skill-' + String(i + 1).padStart(3, '0'),
          name: 'Skill Module ' + String(i + 1).padStart(3, '0'),
          description: 'Realistic local skill workflow descriptor #' + (i + 1) + ' for auditing, builds, and browser verification.',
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
          description: 'Previously vaulted skill archive entry #' + (i + 1),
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
          description: 'Third-party local plugin #' + (i + 1) + ' with rule bundles.',
          status: 'disabled',
          enabled: false,
          canVault: false,
          canToggle: true,
          isSelf: false,
          version: '1.' + i + '.0',
          ruleFilesCount: 1 + (i % 4),
          catalogTokens: 210 + i * 15,
          estimatedTokens: 210 + i * 15,
          usageCount: 0,
          lastUsedAtMs: 0,
          dormantDays: 0,
          isDormant: false
        });
      }

      function buildSummary() {
        let activeSkillsCount = 0;
        let vaultedSkillsCount = 0;
        let dormantSkillsCount = 0;
        let activeCatalogTokens = 0;
        let activeFullTokens = 0;
        let savedCatalogTokens = 0;
        let pluginsCount = 0;
        let enabledPluginsCount = 0;
        let disabledPluginsCount = 0;
        for (const it of items) {
          if (it.kind === 'plugin') {
            pluginsCount += 1;
            if (it.enabled) enabledPluginsCount += 1;
            else disabledPluginsCount += 1;
          } else if (it.status === 'vaulted') {
            vaultedSkillsCount += 1;
            savedCatalogTokens += it.catalogTokens;
          } else {
            activeSkillsCount += 1;
            activeCatalogTokens += it.catalogTokens;
            activeFullTokens += it.estimatedTokens;
            if (it.isDormant || it.dormantDays >= 30) dormantSkillsCount += 1;
          }
        }
        return {
          activeSkillsCount,
          vaultedSkillsCount,
          dormantSkillsCount,
          activeCatalogTokens,
          activeFullTokens,
          savedCatalogTokens,
          pluginsCount,
          enabledPluginsCount,
          disabledPluginsCount
        };
      }

      const invokeAction = async (payload) => {
        if (payload?.action === 'list') {
          return { ok: true, summary: buildSummary(), items: items.map((x) => ({ ...x })) };
        }
        if (payload?.action === 'set_skill_vault') {
          const hit = items.find((x) => x.kind === 'skill' && x.scope === payload.scope && x.id === payload.id);
          if (!hit) return { ok: false, error: 'not_found' };
          hit.status = payload.vaulted ? 'vaulted' : 'active';
          hit.enabled = !payload.vaulted;
          return { ok: true, summary: buildSummary(), items: items.map((x) => ({ ...x })) };
        }
        return { ok: false, error: 'unsupported' };
      };

      const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
      async function waitForRows(expectedCount, maxMs = 1500) {
        const t0 = performance.now();
        const page = document.getElementById('ag-skills-manager-page');
        while (performance.now() - t0 < maxMs) {
          const cnt = page.querySelectorAll('.ag-sm-row').length;
          if (cnt === expectedCount) {
            return { ok: true, elapsedMs: Number((performance.now() - t0).toFixed(2)), count: cnt };
          }
          await waitFrame();
        }
        return {
          ok: false,
          elapsedMs: Number((performance.now() - t0).toFixed(2)),
          count: page.querySelectorAll('.ag-sm-row').length
        };
      }

      const ctrl = window.AGSkillsManagerUI.createSidebarSkillsManagerController({
        document,
        window,
        lang: 'zh-CN',
        invokeAction
      });
      ctrl.syncMount('zh-CN');
      ctrl.openFullPage();

      const page = document.getElementById('ag-skills-manager-page');
      const initialWait = await waitForRows(450, 2000);
      await waitFrame();

      const pageHasSkipClass = page.classList.contains('ag-i18n-skip-editor-instance');
      const i18nIgnoresPage = typeof window.__AGY_SHOULD_IGNORE__ === 'function'
        ? Boolean(window.__AGY_SHOULD_IGNORE__(page))
        : true;

      const sampleRow = page.querySelector('.ag-sm-row');
      const rowCs = getComputedStyle(sampleRow);
      const cssCheck = {
        contentVisibility: rowCs.contentVisibility,
        contain: rowCs.contain
      };

      const initialTabBtns = Array.from(page.querySelectorAll('[data-ag-sm-filter]'));
      const initialStatCards = Array.from(page.querySelectorAll('.ag-sm-stat'));

      const sequence = [
        { filter: 'active', expected: 420 },
        { filter: 'dormant', expected: 114 },
        { filter: 'plugins', expected: 12 },
        { filter: 'vaulted', expected: 18 },
        { filter: 'all', expected: 450 },
        { filter: 'active', expected: 420 },
        { filter: 'dormant', expected: 114 }
      ];

      const switchMetrics = [];
      for (const step of sequence) {
        const btn = page.querySelector('[data-ag-sm-filter="' + step.filter + '"]');
        const tClickStart = performance.now();
        btn.click();
        const syncMs = Number((performance.now() - tClickStart).toFixed(3));
        const selectedAttr = btn.getAttribute('aria-selected');
        const otherSelected = Array.from(page.querySelectorAll('[data-ag-sm-filter]'))
          .filter((b) => b !== btn && b.getAttribute('aria-selected') === 'true').length;
        const immediateDomCount = page.querySelectorAll('.ag-sm-row').length;
        const immediateStateRendered = ctrl.getState().renderedRowCount;
        const tabNodesPreserved = Array.from(page.querySelectorAll('[data-ag-sm-filter]'))
          .every((b, idx) => b === initialTabBtns[idx]);
        const statNodesPreserved = Array.from(page.querySelectorAll('.ag-sm-stat'))
          .every((s, idx) => s === initialStatCards[idx]);

        const populateRes = await waitForRows(step.expected, 1000);
        const totalMs = Number((performance.now() - tClickStart).toFixed(2));
        const rowKeys = Array.from(page.querySelectorAll('.ag-sm-row')).map((r) => r.getAttribute('data-ag-sm-row'));
        const uniqueKeys = new Set(rowKeys);

        switchMetrics.push({
          filter: step.filter,
          expected: step.expected,
          syncMs,
          totalMs,
          selectedAttr,
          otherSelected,
          immediateDomCount,
          immediateStateRendered,
          finalDomCount: rowKeys.length,
          uniqueCount: uniqueKeys.size,
          finalStateRendered: ctrl.getState().renderedRowCount,
          tabNodesPreserved,
          statNodesPreserved,
          populateOk: populateRes.ok
        });
      }

      const noopBtn = page.querySelector('[data-ag-sm-filter="dormant"]');
      const tNoop = performance.now();
      noopBtn.click();
      const noopMs = Number((performance.now() - tNoop).toFixed(3));

      const rapidFilters = ['active', 'dormant', 'plugins', 'vaulted', 'all'];
      const rapidSyncTimes = [];
      for (const f of rapidFilters) {
        const b = page.querySelector('[data-ag-sm-filter="' + f + '"]');
        const t0 = performance.now();
        b.click();
        rapidSyncTimes.push(Number((performance.now() - t0).toFixed(3)));
      }
      const rapidWait = await waitForRows(450, 1000);
      const rapidKeys = Array.from(page.querySelectorAll('.ag-sm-row')).map((r) => r.getAttribute('data-ag-sm-row'));
      const rapidUnique = new Set(rapidKeys).size;

      page.querySelector('[data-ag-sm-filter="active"]').click();
      const bodyEl = page.querySelector('[data-ag-sm-body]');
      const beforeScrollCount = page.querySelectorAll('.ag-sm-row').length;
      bodyEl.scrollTop = bodyEl.scrollHeight;
      bodyEl.dispatchEvent(new Event('scroll'));
      const afterScrollCount = page.querySelectorAll('.ag-sm-row').length;
      const flushedActiveCount = ctrl.flushPendingRows();
      const domAfterFlush = page.querySelectorAll('.ag-sm-row').length;

      page.querySelector('[data-ag-sm-filter="all"]').click();
      ctrl.flushPendingRows();
      const targetKey = 'skill:user:skill-001';
      const siblingKey = 'skill:agents:skill-002';
      const targetRowBefore = page.querySelector('[data-ag-sm-row="' + targetKey + '"]');
      const siblingRowBefore = page.querySelector('[data-ag-sm-row="' + siblingKey + '"]');
      targetRowBefore.querySelector('[data-ag-sm-action="vault"]').click();
      await waitFrame();
      await waitFrame();
      ctrl.flushPendingRows();

      const activeTabCntAfterVault = page.querySelector('[data-ag-sm-filter="active"] .ag-sm-tab-cnt').textContent;
      const vaultedTabCntAfterVault = page.querySelector('[data-ag-sm-filter="vaulted"] .ag-sm-tab-cnt').textContent;
      const targetRowAfterVault = page.querySelector('[data-ag-sm-row="' + targetKey + '"]');
      const siblingRowAfterVault = page.querySelector('[data-ag-sm-row="' + siblingKey + '"]');
      const targetActionAfterVault = targetRowAfterVault?.querySelector('[data-ag-sm-action]')?.getAttribute('data-ag-sm-action');
      const tabsStillSameAfterVault = Array.from(page.querySelectorAll('[data-ag-sm-filter]'))
        .every((b, idx) => b === initialTabBtns[idx]);

      page.querySelector('[data-ag-sm-filter="vaulted"]').click();
      const vaultedRowsCount = page.querySelectorAll('.ag-sm-row').length;
      const vaultedTargetRow = page.querySelector('[data-ag-sm-row="' + targetKey + '"]');
      vaultedTargetRow.querySelector('[data-ag-sm-action="restore"]').click();
      await waitFrame();
      await waitFrame();
      ctrl.flushPendingRows();

      const activeTabCntAfterRestore = page.querySelector('[data-ag-sm-filter="active"] .ag-sm-tab-cnt').textContent;
      const vaultedTabCntAfterRestore = page.querySelector('[data-ag-sm-filter="vaulted"] .ag-sm-tab-cnt').textContent;
      page.querySelector('[data-ag-sm-filter="all"]').click();
      ctrl.flushPendingRows();
      const targetRowAfterRestore = page.querySelector('[data-ag-sm-row="' + targetKey + '"]');
      const siblingRowAfterRestore = page.querySelector('[data-ag-sm-row="' + siblingKey + '"]');
      const targetActionAfterRestore = targetRowAfterRestore?.querySelector('[data-ag-sm-action]')?.getAttribute('data-ag-sm-action');

      const searchInput = page.querySelector('[data-ag-sm-search]');
      searchInput.value = 'skill-042';
      searchInput.dispatchEvent(new Event('input'));
      const searchFlushed = ctrl.flushPendingRows();
      const searchResultCount = page.querySelectorAll('.ag-sm-row').length;

      ctrl.destroy();

      const modal = window.AGSkillsManagerUI.createSkillsManagerModal({
        document,
        window,
        invokeAction
      });
      modal.open();
      await waitFrame();
      await waitFrame();
      const modalEl = document.getElementById('ag-skills-manager-modal');
      const modalHasSkipClass = Boolean(modalEl && modalEl.classList.contains('ag-i18n-skip-editor-instance'));
      const modalFlushed = modal.flushPendingRows();
      const modalStateRendered = modal.getState().renderedRowCount;
      modal.dispose();

      return {
        initialWait,
        pageHasSkipClass,
        i18nIgnoresPage,
        cssCheck,
        switchMetrics,
        noopMs,
        rapidSyncTimes,
        rapidWait,
        rapidFinalCount: rapidKeys.length,
        rapidUnique,
        beforeScrollCount,
        afterScrollCount,
        flushedActiveCount,
        domAfterFlush,
        vaultCheck: {
          activeTabCntAfterVault,
          vaultedTabCntAfterVault,
          targetRebuilt: targetRowAfterVault !== targetRowBefore,
          siblingReused: siblingRowAfterVault === siblingRowBefore,
          targetActionAfterVault,
          tabsStillSameAfterVault,
          vaultedRowsCount,
          activeTabCntAfterRestore,
          vaultedTabCntAfterRestore,
          targetRestoredRebuilt: targetRowAfterRestore !== targetRowAfterVault,
          siblingStillReused: siblingRowAfterRestore === siblingRowBefore,
          targetActionAfterRestore
        },
        searchFlushed,
        searchResultCount,
        modalHasSkipClass,
        modalFlushed,
        modalStateRendered
      };
    })()`);

    t.diagnostic(`W90_CHROMIUM_BENCHMARK=${JSON.stringify(result)}`);

    assert.equal(result.initialWait.ok, true, 'Initial 450-item load should complete');
    assert.equal(result.initialWait.count, 450);
    assert.equal(
      result.pageHasSkipClass,
      true,
      '#ag-skills-manager-page must have ag-i18n-skip-editor-instance'
    );
    assert.equal(
      result.modalHasSkipClass,
      true,
      '#ag-skills-manager-modal must have ag-i18n-skip-editor-instance'
    );
    assert.equal(result.i18nIgnoresPage, true, 'i18n runtime must ignore #ag-skills-manager-page');
    assert.equal(result.cssCheck.contentVisibility, 'auto');
    assert.ok(
      result.cssCheck.contain === 'content' ||
        (result.cssCheck.contain.includes('layout') &&
          result.cssCheck.contain.includes('style') &&
          result.cssCheck.contain.includes('paint')),
      `Expected layout+style+paint containment (or shorthand content), got "${result.cssCheck.contain}"`
    );

    for (const m of result.switchMetrics) {
      assert.ok(
        m.syncMs < 16,
        `Tab "${m.filter}" synchronous click took ${m.syncMs}ms (must be < 16ms)`
      );
      assert.ok(
        m.totalMs < 250,
        `Tab "${m.filter}" full populate took ${m.totalMs}ms (must be < 250ms)`
      );
      assert.equal(m.selectedAttr, 'true', `Tab "${m.filter}" must flip aria-selected immediately`);
      assert.equal(m.otherSelected, 0, `Only "${m.filter}" tab should have aria-selected=true`);
      assert.equal(m.tabNodesPreserved, true, `Tab "${m.filter}" must update tab buttons in-place`);
      assert.equal(m.statNodesPreserved, true, `Tab "${m.filter}" must not teardown stats DOM`);
      if (m.expected > 36) {
        assert.ok(
          m.immediateDomCount >= 28 && m.immediateDomCount <= m.expected,
          `Large tab "${m.filter}" must mount >= 28 rows immediately (got ${m.immediateDomCount})`
        );
      } else {
        assert.equal(
          m.immediateDomCount,
          m.expected,
          `Small tab "${m.filter}" must mount all ${m.expected} rows synchronously`
        );
      }
      assert.equal(m.immediateStateRendered, m.immediateDomCount);
      assert.equal(m.populateOk, true);
      assert.equal(m.finalDomCount, m.expected, `Tab "${m.filter}" final DOM count mismatch`);
      assert.equal(m.uniqueCount, m.expected, `Tab "${m.filter}" had duplicate or missing rows`);
      assert.equal(m.finalStateRendered, m.expected);
    }

    assert.ok(
      result.noopMs < 4,
      `Re-clicking active tab should be instant no-op (got ${result.noopMs}ms)`
    );
    for (const ms of result.rapidSyncTimes) {
      assert.ok(ms < 16, `Rapid tab switch click took ${ms}ms (must be < 16ms)`);
    }
    assert.equal(result.rapidWait.ok, true);
    assert.equal(result.rapidFinalCount, 450);
    assert.equal(result.rapidUnique, 450);

    assert.ok(result.beforeScrollCount === 28 || result.beforeScrollCount === 420);
    assert.ok(
      result.afterScrollCount >= 88,
      `Scroll near bottom must prefetch rows (got ${result.afterScrollCount})`
    );
    assert.equal(result.flushedActiveCount, 420);
    assert.equal(result.domAfterFlush, 420);

    assert.equal(result.vaultCheck.activeTabCntAfterVault, '419');
    assert.equal(result.vaultCheck.vaultedTabCntAfterVault, '19');
    assert.equal(
      result.vaultCheck.targetRebuilt,
      true,
      'Vaulted row must invalidate its cached node'
    );
    assert.equal(
      result.vaultCheck.siblingReused,
      true,
      'Unchanged sibling row must reuse cached DOM node'
    );
    assert.equal(result.vaultCheck.targetActionAfterVault, 'restore');
    assert.equal(
      result.vaultCheck.tabsStillSameAfterVault,
      true,
      'Tab buttons must stay in-place across count updates'
    );
    assert.equal(result.vaultCheck.vaultedRowsCount, 19);
    assert.equal(result.vaultCheck.activeTabCntAfterRestore, '420');
    assert.equal(result.vaultCheck.vaultedTabCntAfterRestore, '18');
    assert.equal(
      result.vaultCheck.targetRestoredRebuilt,
      true,
      'Restored row must invalidate its cached node'
    );
    assert.equal(
      result.vaultCheck.siblingStillReused,
      true,
      'Unchanged sibling row must remain cached after restore'
    );
    assert.equal(result.vaultCheck.targetActionAfterRestore, 'vault');

    assert.equal(result.searchFlushed, 1);
    assert.equal(result.searchResultCount, 1);
    assert.equal(result.modalFlushed, 450);
    assert.equal(result.modalStateRendered, 450);
  } finally {
    await browser.close();
  }
});
