'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const {
  findBrowserExecutable,
  CdpClient,
  createHostFixtureHtml,
  waitForPageReady
} = require('./host-settings-browser-fixture');

const ROOT_DIR = path.resolve(__dirname, '..');

const EXPECTED_SMOOTH_CATEGORIES = Object.freeze([
  'panel',
  'topbar',
  'sidebar',
  'chat',
  'quota',
  'visual',
  'ambient',
  'views',
  'kernel',
  'network',
  'appearance',
  'sync',
  'about'
]);

const REQUIRED_UPDATE_IDS = Object.freeze([
  'ag-hs-sec-version',
  'ag-ns-update-meta',
  'ag-hs-update-stage-pill',
  'ag-hs-val-frontend',
  'ag-hs-val-backend',
  'ag-hs-val-bridge',
  'ag-hs-val-target',
  'ag-hs-update-detail',
  'ag-hs-btn-check-update',
  'ag-hs-btn-check-update-label',
  'ag-hs-btn-apply-update',
  'ag-hs-btn-restart-host',
  'ag-hs-btn-verify-runtime',
  'ag-hs-btn-release-page',
  'ag-ns-row-update-proxy',
  'ag-ns-row-auto-check-update',
  'ag-ns-row-beta-channel'
]);

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 80 });
    } catch {}
  });
  return dir;
}

function scanJsCommentsLexical(source) {
  const found = [];
  let i = 0;
  let line = 1;
  while (i < source.length) {
    const ch = source[i];
    const nx = source[i + 1];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\n') line += 1;
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '`') {
      i += 1;
      while (i < source.length) {
        if (source[i] === '\n') line += 1;
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '`') {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === '/' && nx === '/') {
      const end = source.indexOf('\n', i);
      const text = source.slice(i, end === -1 ? source.length : end).trim();
      const allowedDirective =
        /^\/\/\s*@ag-ide-exclude-(?:start|end):/.test(text) ||
        /^\/\/\s*===\s*(?:BEGIN|END)\s+FSP_PROTO_I18N\s*===$/.test(text);
      if (!allowedDirective) {
        found.push({ line, text: text.slice(0, 100) });
      }
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === '/' && nx === '*') {
      const end = source.indexOf('*/', i + 2);
      const text = source.slice(i, end === -1 ? source.length : end + 2).trim();
      const allowedBlock = /^\/\*\s*@INSERT_PANEL_LOCALES\s*\*\/$/.test(text);
      if (!allowedBlock) {
        found.push({ line, text: text.slice(0, 100) });
      }
      for (let k = i; k < (end === -1 ? source.length : end + 2); k += 1) {
        if (source[k] === '\n') line += 1;
      }
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    i += 1;
  }
  return found;
}

function loadSettingsUiStatic() {
  const ctx = {
    window: null,
    globalThis: null,
    document: { createElement: () => ({}) },
    console,
    setTimeout,
    clearTimeout
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  const mods = [
    'src/renderer/typing-prediction-fx.js',
    'src/renderer/dynamic-bg.js',
    'src/renderer/config-backup-sync-ui.js',
    'src/renderer/quick-issue-pr-portal.js',
    'src/renderer/star-founder-badge.js',
    'src/renderer/context-settings-ui.js'
  ];
  for (const rel of mods) {
    const fp = path.join(ROOT_DIR, rel);
    if (fs.existsSync(fp)) {
      vm.runInNewContext(fs.readFileSync(fp, 'utf8'), ctx, { filename: rel });
    }
  }
  return ctx.AGContextSettingsUI;
}

test('W87-S1-0: Lexical zero-comment hygiene (W74-0) and Object.hasOwn compliance on modified JS files', () => {
  const checkedFiles = [
    'src/renderer/host-settings.js',
    'src/renderer/config-backup-sync-ui.js',
    'src/renderer/i18n.js',
    'tests/meter-w87-smooth-settings-and-switch-accent.test.js'
  ];
  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    const comments = scanJsCommentsLexical(src);
    assert.deepEqual(comments, [], `${rel} must contain zero ordinary JS comments`);
    assert.equal(
      /\.hasOwnProperty\s*\(/.test(src),
      false,
      `${rel} must use Object.hasOwn instead of .hasOwnProperty`
    );
  }
  const csuSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/renderer/context-settings-ui.js'),
    'utf8'
  );
  assert.equal(
    /\.hasOwnProperty\s*\(/.test(csuSrc),
    false,
    'src/renderer/context-settings-ui.js must use Object.hasOwn instead of .hasOwnProperty'
  );
  const csuLines = csuSrc.split(/\r?\n/);
  const csuDirectiveCount = csuLines.filter((l) =>
    /\/\/\s*@ag-ide-exclude-(?:start|end):/.test(l)
  ).length;
  assert.ok(
    csuDirectiveCount >= 4,
    'Must preserve @ag-ide-exclude build directives in context-settings-ui.js'
  );
});

test('W87-S1-1 & W87-S1-2 (Static HTML Contract): Zero-Lost-Switches invariant, 13 Smooth categories, and Smooth minimalist update card IDs', () => {
  const ui = loadSettingsUiStatic();
  assert.ok(ui && typeof ui.buildNativeSettingsPageHtml === 'function');
  const html = ui.buildNativeSettingsPageHtml();

  const collectAttr = (attrName) => {
    const re = new RegExp(attrName + '="([^"]+)"', 'g');
    const out = [];
    let m;
    while ((m = re.exec(html)) !== null) out.push(m[1]);
    return out;
  };

  assert.equal(
    collectAttr('data-ag-ns-switch').length,
    69,
    'Must preserve all 69 data-ag-ns-switch controls'
  );
  assert.equal(
    collectAttr('data-ag-ns-preset-sw').length,
    6,
    'Must preserve all 6 data-ag-ns-preset-sw controls'
  );
  assert.equal(
    collectAttr('data-ag-ns-seg').length,
    27,
    'Must preserve all 27 data-ag-ns-seg controls'
  );
  assert.equal(
    collectAttr('data-ag-ns-select').length,
    2,
    'Must preserve all 2 data-ag-ns-select controls'
  );
  assert.equal(
    collectAttr('data-ag-ns-input').length,
    5,
    'Must preserve all 5 data-ag-ns-input controls'
  );
  assert.equal(
    collectAttr('data-ag-ns-action').length,
    51,
    'Must preserve all 51 data-ag-ns-action controls'
  );

  const triggers = collectAttr('data-ag-ns-flat-trigger');
  assert.deepEqual(
    triggers,
    [...EXPECTED_SMOOTH_CATEGORIES],
    'Must render all 13 Smooth categories in exact order'
  );
  assert.match(html, /class="ag-ns-smooth-shell"/);
  assert.match(html, /class="ag-ns-smooth-rail"/);
  assert.match(html, /class="ag-ns-smooth-main"/);
  assert.match(html, /id="ag-ns-flat-tabs"[^>]*aria-orientation="vertical"/);
  assert.match(html, /id="ag-ns-flat-tabs"[^>]*data-ag-ns-smooth-vertical="true"/);

  for (const id of REQUIRED_UPDATE_IDS) {
    assert.ok(html.includes(`id="${id}"`), `Smooth update card must preserve required id="${id}"`);
  }
  assert.match(
    html,
    /<details id="ag-ns-update-tech-details" class="ag-ns-smooth-tech-details">/,
    'Technical version grid must be folded inside closed <details id="ag-ns-update-tech-details"> by default'
  );
  assert.equal(
    /<details id="ag-ns-update-tech-details"[^>]*\bopen\b/.test(html),
    false,
    'Technical version grid <details> must be closed by default'
  );

  const sidecarCss = fs.readFileSync(path.join(ROOT_DIR, 'sidecars/panel/sidecar-ui.css'), 'utf8');
  assert.match(sidecarCss, /--sc-accent:\s*var\(--ag-host-accent,/);
  assert.match(
    sidecarCss,
    /input\.cv-toggle-switch:checked\s*\{[\s\S]*?background:\s*var\(--ag-host-accent,/
  );
});

test('W87-S1-1, W87-S1-2 & W87-S1-3 (Headless Chromium): 13 Smooth categories <= 16 rows, cross-category search, targetId deep-link, responsive < 700px, and client accent alignment across all switches', async (t) => {
  const browserProbe = findBrowserExecutable();
  if (!browserProbe.path) {
    t.skip('No local Chrome/Edge/Chromium found');
    return;
  }

  const corePath = path.join(ROOT_DIR, 'lib', 'meter-core.js');
  const rendererPath = path.join(ROOT_DIR, 'lib', 'meter-renderer.js');
  const stylesPath = path.join(ROOT_DIR, 'src', 'renderer', 'styles.css');
  const sidecarCssPath = path.join(ROOT_DIR, 'sidecars', 'panel', 'sidecar-ui.css');
  const htmlContent = createHostFixtureHtml();

  const server = http.createServer((req, res) => {
    if (req.url === '/meter-core.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(corePath));
      return;
    }
    if (req.url === '/meter-renderer.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(rendererPath));
      return;
    }
    if (req.url === '/styles.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(fs.readFileSync(stylesPath));
      return;
    }
    if (req.url === '/sidecar-ui.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
      res.end(fs.readFileSync(sidecarCssPath));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlContent);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const userDataDir = makeTempDir(t, 'acv-w87-chrome-');
  const chromeProc = spawn(
    browserProbe.path,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
      `http://127.0.0.1:${port}/`
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let cdp = null;
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const tm = setTimeout(() => reject(new Error(`Chrome startup timeout: ${buf}`)), 10000);
      const onData = (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(tm);
          resolve(m[1]);
        }
      };
      chromeProc.stderr.on('data', onData);
      chromeProc.stdout.on('data', onData);
    });
    const pages = await (
      await fetch(
        `${wsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '/json/list')}`
      )
    ).json();
    const targetPage = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl) || pages[0];
    cdp = new CdpClient(targetPage.webSocketDebuggerUrl);
    await cdp.connect();
    await waitForPageReady(
      cdp,
      `Boolean(document.getElementById('ag-cm-host-settings-nav') && document.getElementById('ag-cm-host-settings-page'))`
    );

    await cdp.evaluate(`document.getElementById('ag-cm-host-settings-nav').click()`);
    await waitForPageReady(
      cdp,
      `Boolean(!document.getElementById('ag-cm-host-settings-page').hidden && document.getElementById('ag-cm-host-settings-page').shadowRoot?.getElementById('ag-ns-flat-tabs'))`
    );

    const smoothReport = await cdp.evaluate(`(() => {
      const pg = document.getElementById('ag-cm-host-settings-page');
      const sr = pg.shadowRoot;
      const rootEl = sr.getElementById('ag-ns-root');
      const shell = sr.querySelector('.ag-ns-smooth-shell');
      const rail = sr.querySelector('.ag-ns-smooth-rail');
      const main = sr.querySelector('.ag-ns-smooth-main');
      const tabs = Array.from(sr.querySelectorAll('[data-ag-ns-flat-trigger]'));
      const wideGrid = getComputedStyle(shell).display === 'grid';
      const railRect = rail.getBoundingClientRect();
      const mainRect = main.getBoundingClientRect();
      const twoColumnDesktop = wideGrid && railRect.width >= 190 && railRect.width <= 220 && mainRect.left > railRect.right;

      const perCategory = {};
      for (const tabBtn of tabs) {
        const key = tabBtn.getAttribute('data-ag-ns-flat-trigger');
        tabBtn.click();
        const activeAttr = rootEl.getAttribute('data-ag-ns-flat-active');
        const headerTitle = sr.getElementById('ag-ns-smooth-active-title')?.textContent?.trim() || '';
        const visibleGroups = Array.from(sr.querySelectorAll('.ag-ns-group[data-ag-ns-flat-tab]')).filter((g) => !g.hidden);
        let visibleDirectRows = 0;
        for (const g of visibleGroups) {
          const rows = Array.from(g.querySelectorAll('.ag-ns-row, .ag-ns-shortcut-row, .ag-ns-presets-card')).filter((r) => {
            if (r.hidden || r.getAttribute('data-ag-deprecated-host-i18n') === 'true') return false;
            if (r.closest('dialog')) return false;
            if (r.closest('[hidden]')) return false;
            const parentRow = r.parentElement && r.parentElement.closest ? r.parentElement.closest('.ag-ns-row, .ag-ns-shortcut-row, .ag-ns-presets-card') : null;
            return !parentRow;
          });
          visibleDirectRows += rows.length;
        }
        perCategory[key] = {
          activeAttr,
          headerTitle,
          visibleGroupIds: visibleGroups.map((g) => g.id),
          visibleDirectRows
        };
      }

      const techDetails = sr.getElementById('ag-ns-update-tech-details');
      const updateIdsPresent = ${JSON.stringify(REQUIRED_UPDATE_IDS)}.every((id) => Boolean(sr.getElementById(id)));
      const techClosedByDefault = Boolean(techDetails && techDetails.open === false);
      const techContains4Grid = Boolean(
        techDetails &&
        techDetails.querySelector('#ag-hs-val-frontend') &&
        techDetails.querySelector('#ag-hs-val-backend') &&
        techDetails.querySelector('#ag-hs-val-bridge') &&
        techDetails.querySelector('#ag-hs-val-target')
      );

      sr.getElementById('ag-ns-flat-tab-panel').click();
      const searchInput = sr.getElementById('ag-ns-filter-search');
      searchInput.value = 'proxyEnabled';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      const proxyVisibleDuringSearch = getComputedStyle(sr.getElementById('ag-ns-row-proxy-enabled')).display !== 'none';
      const proxyGroupForced = sr.getElementById('ag-ns-sec-proxy').getAttribute('data-ag-ns-search-force-show') === 'true';
      searchInput.value = '';
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', targetId: 'ag-ns-row-version-update' });
      const deepLinkAbout = rootEl.getAttribute('data-ag-ns-flat-active');
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', targetId: 'ag-ns-row-proxy-enabled' });
      const deepLinkNetwork = rootEl.getAttribute('data-ag-ns-flat-active');
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', targetId: 'ag-ns-row-panel-lang' });
      const deepLinkAppearance = rootEl.getAttribute('data-ag-ns-flat-active');
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', targetId: 'ag-ns-sec-config-sync' });
      const deepLinkSync = rootEl.getAttribute('data-ag-ns-flat-active');
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', subpage: 'topbar' });
      const legacyTopbar = rootEl.getAttribute('data-ag-ns-flat-active');
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', subpage: 'accounts' });
      const legacyAccounts = rootEl.getAttribute('data-ag-ns-flat-active');

      const prevMaxW = pg.style.maxWidth;
      pg.style.maxWidth = '480px';
      const narrowShellDisplay = getComputedStyle(shell).display;
      const narrowTabsDir = getComputedStyle(sr.getElementById('ag-ns-flat-tabs')).flexDirection;
      pg.style.maxWidth = prevMaxW;

      return {
        tabCount: tabs.length,
        twoColumnDesktop,
        perCategory,
        updateIdsPresent,
        techClosedByDefault,
        techContains4Grid,
        proxyVisibleDuringSearch,
        proxyGroupForced,
        deepLinkAbout,
        deepLinkNetwork,
        deepLinkAppearance,
        deepLinkSync,
        legacyTopbar,
        legacyAccounts,
        narrowShellDisplay,
        narrowTabsDir
      };
    })()`);

    assert.equal(smoothReport.tabCount, 13, 'Must render 13 Smooth categories');
    assert.equal(
      smoothReport.twoColumnDesktop,
      true,
      'Desktop wide viewport must render 2-column Smooth shell'
    );
    for (const key of EXPECTED_SMOOTH_CATEGORIES) {
      const cat = smoothReport.perCategory[key];
      assert.ok(cat, `Category ${key} must exist`);
      assert.equal(cat.activeAttr, key, `Clicking ${key} must activate ${key}`);
      assert.ok(cat.visibleGroupIds.length >= 1, `Category ${key} must show at least one section`);
      assert.ok(
        cat.visibleDirectRows <= 16,
        `Category ${key} must have <= 16 visible direct rows (got ${cat.visibleDirectRows})`
      );
      assert.ok(cat.headerTitle.length > 0, `Category ${key} must populate right header title`);
    }
    assert.equal(smoothReport.updateIdsPresent, true, 'All required update IDs must exist in DOM');
    assert.equal(
      smoothReport.techClosedByDefault,
      true,
      'Update technical details must be closed by default'
    );
    assert.equal(
      smoothReport.techContains4Grid,
      true,
      'Update technical details must contain 4-cell grid'
    );
    assert.equal(
      smoothReport.proxyVisibleDuringSearch,
      true,
      'Search must match across all 13 categories'
    );
    assert.equal(
      smoothReport.proxyGroupForced,
      true,
      'Matched cross-category group must force-show during search'
    );
    assert.equal(smoothReport.deepLinkAbout, 'about');
    assert.equal(smoothReport.deepLinkNetwork, 'network');
    assert.equal(smoothReport.deepLinkAppearance, 'appearance');
    assert.equal(smoothReport.deepLinkSync, 'sync');
    assert.equal(smoothReport.legacyTopbar, 'topbar');
    assert.equal(smoothReport.legacyAccounts, 'quota');
    assert.equal(
      smoothReport.narrowShellDisplay,
      'flex',
      'Narrow container < 700px must stack into single column'
    );
    assert.equal(
      smoothReport.narrowTabsDir,
      'row',
      'Narrow container < 700px must convert rail into horizontal pill strip'
    );

    const accentCheck = await cdp.evaluate(`(async () => {
      const accNav = document.getElementById('ag-cm-host-settings-accounts-nav');
      if (accNav) accNav.click();
      await new Promise((r) => setTimeout(r, 150));

      const stylesText = await (await fetch('/styles.css')).text();
      const sidecarText = await (await fetch('/sidecar-ui.css')).text();

      const probeHost = document.createElement('div');
      probeHost.id = 'ag-w87-switch-probe-host';
      document.body.appendChild(probeHost);
      const probeShadow = probeHost.attachShadow({ mode: 'open' });
      probeShadow.innerHTML =
        '<style>' + stylesText + '\\n' + sidecarText + '</style>' +
        '<label class="ctx-toggle"><input id="p-ctx-toggle" class="ctx-toggle-input" type="checkbox" checked /><span id="p-ctx-track" class="ctx-toggle-track"><span class="ctx-toggle-knob"></span></span></label>' +
        '<button id="p-toggle-switch" class="toggle-switch is-on" role="switch" aria-checked="true"></button>' +
        '<input id="p-sidecar-toggle" class="cv-toggle-switch" type="checkbox" checked />';

      const sampleAccent = async (hex, rgbExpected, themeMode) => {
        const nsHost = document.getElementById('ag-cm-host-settings-page');
        const acHost = document.getElementById('ag-cm-host-accounts-page');
        document.documentElement.classList.toggle('light-theme', themeMode === 'light');
        document.documentElement.style.setProperty('--primary', hex);
        document.documentElement.style.setProperty('--accent', hex);
        for (const h of [document.documentElement, nsHost, acHost, probeHost]) {
          if (!h) continue;
          h.style.setProperty('--ag-host-accent', hex);
          h.style.setProperty('--ag-host-accent-border', hex);
          h.style.setProperty('--ag-host-accent-knob', '#ffffff');
          h.setAttribute('data-theme', themeMode);
          h.setAttribute('data-panel-tone', themeMode);
        }

        const acSr = acHost.shadowRoot;
        const nsSr = nsHost.shadowRoot;
        const acRoot = acSr.getElementById('ag-ac-root');
        if (acRoot) {
          acRoot.setAttribute('data-theme', themeMode);
          acRoot.setAttribute('data-panel-tone', themeMode);
        }
        const acSec = acSr.getElementById('ag-ns-sec-accounts');
        if (acSec) acSec.open = true;

        let acSwitch = acSr.querySelector('#ag-ac-root .ag-ns-switch.is-on, #ag-ac-root .ag-ns-switch[aria-checked="true"]');
        if (!acSwitch) {
          acSwitch = acSr.querySelector('#ag-ac-root .ag-ns-switch');
          if (acSwitch) {
            acSwitch.classList.add('is-on');
            acSwitch.setAttribute('aria-checked', 'true');
          }
        }
        let acAutoSwitch = acSr.querySelector('.ag-ac-autoswitch-toggle');
        if (!acAutoSwitch && acRoot) {
          acAutoSwitch = document.createElement('input');
          acAutoSwitch.type = 'checkbox';
          acAutoSwitch.className = 'ag-ac-autoswitch-toggle';
          acRoot.appendChild(acAutoSwitch);
        }
        if (acAutoSwitch) acAutoSwitch.checked = true;

        const nsSwitch = nsSr.querySelector('#ag-ns-root .ag-ns-switch.is-on, #ag-ns-root .ag-ns-switch[aria-checked="true"]');

        await new Promise((r) => setTimeout(r, 460));

        return {
          expected: rgbExpected,
          acSwitchBg: acSwitch ? getComputedStyle(acSwitch).backgroundColor : null,
          acAutoSwitchBg: acAutoSwitch ? getComputedStyle(acAutoSwitch).backgroundColor : null,
          nsSwitchBg: nsSwitch ? getComputedStyle(nsSwitch).backgroundColor : null,
          ctxToggleBg: getComputedStyle(probeShadow.getElementById('p-ctx-track')).backgroundColor,
          toggleSwitchBg: getComputedStyle(probeShadow.getElementById('p-toggle-switch')).backgroundColor,
          sidecarToggleBg: getComputedStyle(probeShadow.getElementById('p-sidecar-toggle')).backgroundColor
        };
      };

      const emeraldDark = await sampleAccent('#10b981', 'rgb(16, 185, 129)', 'dark');
      const amberDark = await sampleAccent('#f59e0b', 'rgb(245, 158, 11)', 'dark');
      const emeraldLight = await sampleAccent('#10b981', 'rgb(16, 185, 129)', 'light');
      const amberLight = await sampleAccent('#f59e0b', 'rgb(245, 158, 11)', 'light');
      probeHost.remove();
      return { emeraldDark, amberDark, emeraldLight, amberLight };
    })()`);

    for (const [label, res] of Object.entries(accentCheck)) {
      assert.equal(
        res.acSwitchBg,
        res.expected,
        `${label}: #ag-ac-root switch must align to host accent`
      );
      assert.equal(
        res.acAutoSwitchBg,
        res.expected,
        `${label}: .ag-ac-autoswitch-toggle must align to host accent`
      );
      assert.equal(
        res.nsSwitchBg,
        res.expected,
        `${label}: #ag-ns-root switch must align to host accent`
      );
      assert.equal(
        res.ctxToggleBg,
        res.expected,
        `${label}: .ctx-toggle-input track must align to host accent`
      );
      assert.equal(
        res.toggleSwitchBg,
        res.expected,
        `${label}: .toggle-switch must align to host accent`
      );
      assert.equal(
        res.sidecarToggleBg,
        res.expected,
        `${label}: sidecar cv-toggle-switch must align to host accent`
      );
    }
  } finally {
    try {
      await cdp?.close();
    } catch {}
    try {
      chromeProc.kill();
    } catch {}
  }
});
