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
const { spawn } = require('node:child_process');

const {
  findBrowserExecutable,
  CdpClient,
  waitForPageReady,
  CURRENT_PKG_VERSION
} = require('./host-settings-browser-fixture');
const { buildRenderer } = require('../scripts/build-renderer');

const ROOT_DIR = path.resolve(__dirname, '..');
const CORE_PATH = path.join(ROOT_DIR, 'lib', 'meter-core.js');

const OFFICIAL_NAV_IDS = Object.freeze([
  'settings-nav-item-General',
  'settings-nav-item-Appearance',
  'settings-nav-item-Permissions',
  'settings-nav-item-Browser',
  'settings-nav-item-Environment'
]);

const PLUGIN_NAV_IDS = Object.freeze([
  'ag-cm-host-settings-nav',
  'ag-cm-host-settings-accounts-nav',
  'ag-cm-host-settings-models-nav',
  'ag-cm-host-settings-usage-billing-nav'
]);

const EXPECTED_MUTED_RGB = 'rgb(158, 158, 166)';
const EXPECTED_ACTIVE_RGB = 'rgb(244, 244, 245)';
const EXPECTED_ACTIVE_BG = 'rgba(255, 255, 255, 0.08)';
const EXPECTED_TRANSPARENT_BG = 'rgba(0, 0, 0, 0)';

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
    if (ch === "'" || ch === '"' || ch === '`') {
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
    if (ch === '/' && nx === '/') {
      const end = source.indexOf('\n', i);
      found.push({
        line,
        text: source
          .slice(i, end === -1 ? source.length : end)
          .trim()
          .slice(0, 100)
      });
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === '/' && nx === '*') {
      const end = source.indexOf('*/', i + 2);
      found.push({
        line,
        text: source
          .slice(i, end === -1 ? source.length : end + 2)
          .trim()
          .slice(0, 100)
      });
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

function buildAntigravity2431SettingsHtml() {
  const iconSvg =
    '<svg class="host-nav-svg" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>';

  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark" class="dark">
<head>
<meta charset="utf-8" />
<title>Antigravity 2.43.1 Settings Sidebar Active Isolation Fixture</title>
<style>
  :root {
    --background: #141416;
    --foreground: #f4f4f5;
    --card: #1c1c20;
    --secondary: #18181b;
    --secondary-foreground: #f4f4f5;
    --muted: #202024;
    --muted-foreground: #9e9ea6;
    --sidebar-secondary: rgba(255, 255, 255, 0.08);
    --sidebar-muted: rgba(255, 255, 255, 0.05);
    --border: #2a2a30;
    --primary: #3b82f6;
    --accent: #3b82f6;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #0d0d0f;
    color: var(--foreground);
    font-family: "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif;
  }
  .settings-modal-container {
    position: relative;
    width: 1040px;
    height: 720px;
    margin: 36px auto;
    background: var(--background);
    border: 1px solid var(--border);
    border-radius: 14px;
    display: flex;
    overflow: hidden;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  }
  .relative.flex.w-full.h-full {
    position: relative;
    display: flex;
    width: 100%;
    height: 100%;
    min-height: 0;
  }
  [data-testid="settings-sidebar"] {
    width: 244px;
    flex: 0 0 244px;
    background: var(--secondary);
    border-right: 1px solid var(--border);
    padding: 12px 0 16px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .settings-nav-section {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-top: 4px;
  }
  .settings-nav-section:first-child { margin-top: 0; }
  .host-group-heading {
    font-size: 11.5px;
    font-weight: 500;
    line-height: 16px;
    color: var(--muted-foreground);
    padding: 6px 14px 4px 18px;
    margin-top: 8px;
    margin-bottom: 2px;
  }
  .settings-nav-section:first-child .host-group-heading { margin-top: 0; }
  .nav-row { margin: 0 8px; position: relative; }
  .host-nav-btn {
    width: 100%;
    height: 32px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted-foreground);
    font-size: 13px;
    font-weight: 400;
    line-height: 18px;
    cursor: pointer;
    text-align: left;
    font-family: inherit;
  }
  .host-nav-btn svg {
    width: 16px;
    height: 16px;
    flex: 0 0 16px;
    color: var(--muted-foreground);
  }
  .host-nav-btn span {
    color: inherit;
  }
  .host-nav-btn.bg-sidebar-secondary,
  .host-nav-btn[aria-selected="true"] {
    background: var(--sidebar-secondary);
    color: var(--foreground);
  }
  .host-nav-btn.bg-sidebar-secondary svg,
  .host-nav-btn[aria-selected="true"] svg {
    color: var(--foreground);
  }
  .host-right-pane {
    position: relative;
    flex: 1 1 0%;
    min-width: 0;
    height: 100%;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .native-pane { padding: 26px 32px; }
</style>
</head>
<body>
  <div id="host-settings-dialog" class="settings-modal-container" role="dialog" aria-label="Settings">
    <div class="relative flex w-full h-full">
      <aside data-testid="settings-sidebar">
        <div class="settings-nav-section" data-section="preferences">
          <div class="host-group-heading" data-testid="group-header-preferences">首选项</div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-General" data-testid="settings-nav-item-General" type="button" role="tab" aria-selected="false" class="host-nav-btn">${iconSvg}<span>常规</span></button>
          </div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-Appearance" data-testid="settings-nav-item-Appearance" type="button" role="tab" aria-selected="false" class="host-nav-btn">${iconSvg}<span>外观</span></button>
          </div>
        </div>
        <div class="settings-nav-section" data-section="agent">
          <div class="host-group-heading" data-testid="group-header-agent">智能体</div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-Permissions" data-testid="settings-nav-item-Permissions" type="button" role="tab" aria-selected="true" class="host-nav-btn bg-sidebar-secondary text-foreground">${iconSvg}<span>权限</span></button>
          </div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-Browser" data-testid="settings-nav-item-Browser" type="button" role="tab" aria-selected="false" class="host-nav-btn">${iconSvg}<span>浏览器</span></button>
          </div>
        </div>
        <div class="settings-nav-section" data-section="system">
          <div class="host-group-heading" data-testid="group-header-system">跟随系统</div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-Environment" data-testid="settings-nav-item-Environment" type="button" role="tab" aria-selected="false" class="host-nav-btn">${iconSvg}<span>运行环境</span></button>
          </div>
        </div>
        <div class="settings-nav-section" data-section="projects">
          <div class="host-group-heading" data-testid="group-header-projects">项目列表</div>
          <div class="nav-row relative group/nav-item mx-2">
            <button id="settings-nav-item-ProjectDemo" data-testid="settings-nav-item-ProjectDemo" type="button" role="tab" aria-selected="false" class="host-nav-btn">${iconSvg}<span>AntigravityContextViewer</span></button>
          </div>
        </div>
      </aside>
      <section id="host-right-pane" class="host-right-pane" data-settings-content-pane="true">
        <div id="native-permissions-body" class="native-pane"><h2>权限</h2><p>原生权限面板</p></div>
        <div id="native-browser-body" class="native-pane" hidden><h2>浏览器</h2><p>原生浏览器面板</p></div>
      </section>
    </div>
  </div>
  <script>
    (function () {
      const nativeIds = ${JSON.stringify(OFFICIAL_NAV_IDS.concat(['settings-nav-item-ProjectDemo']))};
      function selectNative(targetId) {
        for (const id of nativeIds) {
          const btn = document.getElementById(id);
          if (!btn) continue;
          const on = id === targetId;
          btn.setAttribute('aria-selected', on ? 'true' : 'false');
          btn.classList.toggle('bg-sidebar-secondary', on);
          btn.classList.toggle('text-foreground', on);
        }
        const permBody = document.getElementById('native-permissions-body');
        const browserBody = document.getElementById('native-browser-body');
        if (permBody) permBody.hidden = targetId !== 'settings-nav-item-Permissions';
        if (browserBody) browserBody.hidden = targetId !== 'settings-nav-item-Browser';
      }
      for (const id of nativeIds) {
        const btn = document.getElementById(id);
        if (btn) btn.addEventListener('click', () => selectNative(id));
      }
      window.__AGContextMeterBootBackend = {
        backendVersion: '${CURRENT_PKG_VERSION}',
        backendSource: 'electron-ipc',
        pid: 62880
      };
      window.contextMeterAPI = {
        getRuntimeInfo: async () => ({
          ok: true,
          backendVersion: '${CURRENT_PKG_VERSION}',
          backendSource: 'electron-ipc',
          pid: 62880
        }),
        getSettings: async () => ({
          ok: true,
          uiPreferences: { panelLanguage: 'zh-CN', themeMode: 'dark' }
        }),
        saveSettings: async () => ({ ok: true }),
        scan: async () => ({ ok: true, data: { session: null } }),
        getQuota: async () => ({
          ok: true,
          collectorVersion: '${CURRENT_PKG_VERSION}',
          data: { ok: true, snapshot: { pools: [] } }
        }),
        getTokenHistory: async () => ({
          ok: true,
          data: { totalTokens: 0, entries: [], summary: {} }
        }),
        getAccountsOverview: async () => ({
          ok: true,
          accounts: [],
          autoSwitch: { enabled: false },
          autoSwitchStatus: { state: 'disabled' }
        }),
        customModels: async () => ({
          ok: true,
          enabled: true,
          providers: [],
          brandMeta: []
        })
      };
    })();
  </script>
  <script src="/meter-core.js"></script>
  <script src="/meter-renderer.js"></script>
</body>
</html>`;
}

test('W88-S3-0: Zero-comment hygiene and Object.hasOwn compliance on Squad 3 files', () => {
  const checkedFiles = [
    'src/renderer/host-settings-nav-align.js',
    'src/renderer/host-settings.js',
    'tests/meter-batch03-ux-closeout.test.js',
    'tests/meter-w88-settings-sidebar-active-isolation.test.js'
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
});

test(
  'W88-S3-1 (Headless Chromium): Clicking plugin settings nav items isolates active highlight and causes 0 RGB jump on official nav items',
  { timeout: 60000 },
  async (t) => {
    const browserProbe = findBrowserExecutable();
    if (!browserProbe.path) {
      t.skip('No local Chrome/Edge/Chromium found');
      return;
    }

    const tmpDir = makeTempDir(t, 'acv-w88-sidebar-isolation-');
    const builtRendererPath = path.join(tmpDir, 'meter-renderer.js');
    buildRenderer({ rootDir: ROOT_DIR, targetFile: builtRendererPath });

    const coreSource = fs.readFileSync(CORE_PATH, 'utf8');
    const rendererSource = fs.readFileSync(builtRendererPath, 'utf8');
    const htmlContent = buildAntigravity2431SettingsHtml();

    const server = http.createServer((req, res) => {
      if (req.url === '/meter-core.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(coreSource);
        return;
      }
      if (req.url === '/meter-renderer.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(rendererSource);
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

    const userDataDir = makeTempDir(t, 'acv-w88-chrome-profile-');
    const chromeProc = spawn(
      browserProbe.path,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1280,860',
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let cdp = null;
    try {
      const wsUrl = await new Promise((resolve, reject) => {
        let buf = '';
        const tm = setTimeout(() => reject(new Error(`Chrome startup timeout: ${buf}`)), 12000);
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

      const listPort = new URL(wsUrl).port;
      let targetWs = null;
      for (let i = 0; i < 40; i += 1) {
        const resp = await fetch(`http://127.0.0.1:${listPort}/json/list`);
        const pages = await resp.json();
        const hit = pages.find(
          (p) => p.type === 'page' && String(p.url || '').startsWith(`http://127.0.0.1:${port}`)
        );
        if (hit?.webSocketDebuggerUrl) {
          targetWs = hit.webSocketDebuggerUrl;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      assert.ok(targetWs, 'Must resolve Chromium page CDP WebSocket URL');

      cdp = new CdpClient(targetWs);
      await cdp.connect();
      await cdp.send('Runtime.enable');

      await waitForPageReady(
        cdp,
        `Boolean(${PLUGIN_NAV_IDS.map((id) => `document.getElementById('${id}')`).join(' && ')})`,
        12000
      );
      await new Promise((r) => setTimeout(r, 260));

      const measureAllExpr = `(() => {
        const ids = ${JSON.stringify(OFFICIAL_NAV_IDS.concat(PLUGIN_NAV_IDS))};
        const out = {};
        for (const id of ids) {
          const btn = document.getElementById(id);
          const span = btn?.querySelector('span');
          const svg = btn?.querySelector('svg');
          const btnCs = btn ? getComputedStyle(btn) : null;
          const spanCs = span ? getComputedStyle(span) : null;
          const svgCs = svg ? getComputedStyle(svg) : null;
          out[id] = {
            bg: btnCs?.backgroundColor || null,
            color: btnCs?.color || null,
            spanColor: spanCs?.color || null,
            svgColor: svgCs?.color || null,
            mutedAttr: btn?.getAttribute('data-ag-hs-muted'),
            dataActive: btn?.getAttribute('data-active'),
            ariaSelected: btn?.getAttribute('aria-selected')
          };
        }
        return out;
      })()`;

      const assertSingleActiveState = (stepLabel, snap, activeId, opts = {}) => {
        const allIds = OFFICIAL_NAV_IDS.concat(PLUGIN_NAV_IDS);
        for (const id of allIds) {
          const m = snap[id];
          assert.ok(m, `${stepLabel}: missing measurement for ${id}`);
          if (id === activeId) {
            assert.equal(m.bg, EXPECTED_ACTIVE_BG, `${stepLabel}: ${id} bg must be active pill`);
            assert.equal(
              m.color,
              EXPECTED_ACTIVE_RGB,
              `${stepLabel}: ${id} text must be active bright`
            );
            assert.equal(
              m.spanColor,
              EXPECTED_ACTIVE_RGB,
              `${stepLabel}: ${id} span must be active bright`
            );
            assert.equal(
              m.svgColor,
              EXPECTED_ACTIVE_RGB,
              `${stepLabel}: ${id} svg must be active bright`
            );
          } else {
            assert.equal(
              m.bg,
              EXPECTED_TRANSPARENT_BG,
              `${stepLabel}: ${id} bg must be transparent`
            );
            assert.equal(
              m.color,
              EXPECTED_MUTED_RGB,
              `${stepLabel}: ${id} text must stay muted (0 RGB jump)`
            );
            assert.equal(
              m.spanColor,
              EXPECTED_MUTED_RGB,
              `${stepLabel}: ${id} span must stay muted (0 RGB jump)`
            );
            assert.equal(
              m.svgColor,
              EXPECTED_MUTED_RGB,
              `${stepLabel}: ${id} svg must stay muted (0 RGB jump)`
            );
          }
        }
        if (opts.expectUntouchedOfficialIds) {
          for (const id of opts.expectUntouchedOfficialIds) {
            assert.equal(
              snap[id].mutedAttr,
              null,
              `${stepLabel}: untouched unselected official item ${id} must not receive data-ag-hs-muted`
            );
          }
        }
        if (opts.expectMutedOfficialId) {
          assert.equal(
            snap[opts.expectMutedOfficialId].mutedAttr,
            'true',
            `${stepLabel}: previously active official item ${opts.expectMutedOfficialId} must carry data-ag-hs-muted="true"`
          );
        }
      };

      const initialSnap = await cdp.evaluate(measureAllExpr);
      assertSingleActiveState('initial(Permissions)', initialSnap, 'settings-nav-item-Permissions');

      const clickAndMeasure = async (targetId) => {
        await cdp.evaluate(`document.getElementById(${JSON.stringify(targetId)}).click()`);
        await new Promise((r) => setTimeout(r, 260));
        return cdp.evaluate(measureAllExpr);
      };

      const untouchedOfficials = [
        'settings-nav-item-General',
        'settings-nav-item-Appearance',
        'settings-nav-item-Browser',
        'settings-nav-item-Environment'
      ];

      const afterContextViewer = await clickAndMeasure('ag-cm-host-settings-nav');
      assertSingleActiveState(
        'click(Context Viewer)',
        afterContextViewer,
        'ag-cm-host-settings-nav',
        {
          expectMutedOfficialId: 'settings-nav-item-Permissions',
          expectUntouchedOfficialIds: untouchedOfficials
        }
      );

      const afterAccounts = await clickAndMeasure('ag-cm-host-settings-accounts-nav');
      assertSingleActiveState(
        'click(Accounts)',
        afterAccounts,
        'ag-cm-host-settings-accounts-nav',
        {
          expectMutedOfficialId: 'settings-nav-item-Permissions',
          expectUntouchedOfficialIds: untouchedOfficials
        }
      );

      const afterModels = await clickAndMeasure('ag-cm-host-settings-models-nav');
      assertSingleActiveState('click(Models)', afterModels, 'ag-cm-host-settings-models-nav', {
        expectMutedOfficialId: 'settings-nav-item-Permissions',
        expectUntouchedOfficialIds: untouchedOfficials
      });

      const afterUsageBilling = await clickAndMeasure('ag-cm-host-settings-usage-billing-nav');
      assertSingleActiveState(
        'click(UsageBilling)',
        afterUsageBilling,
        'ag-cm-host-settings-usage-billing-nav',
        {
          expectMutedOfficialId: 'settings-nav-item-Permissions',
          expectUntouchedOfficialIds: untouchedOfficials
        }
      );

      const afterBackToBrowser = await clickAndMeasure('settings-nav-item-Browser');
      assertSingleActiveState('click(Browser)', afterBackToBrowser, 'settings-nav-item-Browser', {
        expectUntouchedOfficialIds: OFFICIAL_NAV_IDS
      });

      const afterSecondPluginClick = await clickAndMeasure('ag-cm-host-settings-nav');
      assertSingleActiveState(
        'reclick(Context Viewer after Browser)',
        afterSecondPluginClick,
        'ag-cm-host-settings-nav',
        {
          expectMutedOfficialId: 'settings-nav-item-Browser',
          expectUntouchedOfficialIds: [
            'settings-nav-item-General',
            'settings-nav-item-Appearance',
            'settings-nav-item-Permissions',
            'settings-nav-item-Environment'
          ]
        }
      );

      const summary = {
        initial_Permissions: {
          Permissions: initialSnap['settings-nav-item-Permissions'],
          General: initialSnap['settings-nav-item-General'],
          Browser: initialSnap['settings-nav-item-Browser'],
          ContextViewer: initialSnap['ag-cm-host-settings-nav']
        },
        after_ContextViewer: {
          Permissions: afterContextViewer['settings-nav-item-Permissions'],
          General: afterContextViewer['settings-nav-item-General'],
          Browser: afterContextViewer['settings-nav-item-Browser'],
          ContextViewer: afterContextViewer['ag-cm-host-settings-nav'],
          Accounts: afterContextViewer['ag-cm-host-settings-accounts-nav']
        },
        after_Accounts: {
          Permissions: afterAccounts['settings-nav-item-Permissions'],
          General: afterAccounts['settings-nav-item-General'],
          Browser: afterAccounts['settings-nav-item-Browser'],
          ContextViewer: afterAccounts['ag-cm-host-settings-nav'],
          Accounts: afterAccounts['ag-cm-host-settings-accounts-nav']
        },
        after_Browser: {
          Permissions: afterBackToBrowser['settings-nav-item-Permissions'],
          General: afterBackToBrowser['settings-nav-item-General'],
          Browser: afterBackToBrowser['settings-nav-item-Browser'],
          ContextViewer: afterBackToBrowser['ag-cm-host-settings-nav'],
          Accounts: afterBackToBrowser['ag-cm-host-settings-accounts-nav']
        }
      };
      console.log('W88_SIDEBAR_RGB_EVIDENCE=' + JSON.stringify(summary));
    } finally {
      try {
        cdp?.close();
      } catch {}
      try {
        chromeProc.kill();
      } catch {}
    }
  }
);
