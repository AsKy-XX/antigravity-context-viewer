'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const cmdkMod = require('../src/renderer/command-palette-and-nav.js');
const skillsUiMod = require('../src/renderer/skills-manager-ui.js');
const { auditUiThemeTokens } = require('../scripts/check-ui-theme-tokens.js');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function loadLexicalCommentScanner() {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  return new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
}

function buildI18nBundleScript() {
  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const bundles = {};
  for (const lf of fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith('.json'))
    .sort()) {
    bundles[lf.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
  }
  const slotToken = ['/', '* @INSERT_PANEL_LOCALES *', '/ {}'].join('');
  return (
    i18nSrc.replace(slotToken, () => JSON.stringify(bundles)) +
    '\nwindow.__W88_I18N__ = { tForLang, t, makeT: (l) => (k, v) => tForLang(l, k, v), PANEL_LOCALE_BUNDLES };\n'
  );
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.socket = null;
    this.buf = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const u = new URL(this.wsUrl);
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.connect(Number(u.port), u.hostname);
      this.socket = socket;
      let upgraded = false;
      let headerBuf = Buffer.alloc(0);

      socket.on('connect', () => {
        socket.write(
          `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
            `Host: ${u.host}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });

      socket.on('data', (chunk) => {
        if (!upgraded) {
          headerBuf = Buffer.concat([headerBuf, chunk]);
          const idx = headerBuf.indexOf('\r\n\r\n');
          if (idx === -1) return;
          upgraded = true;
          const rest = headerBuf.slice(idx + 4);
          headerBuf = Buffer.alloc(0);
          if (rest.length) this._onWsData(rest);
          resolve();
          return;
        }
        this._onWsData(chunk);
      });

      socket.on('error', reject);
    });
  }

  _onWsData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (this.buf.length < offset + len) return;
      const payload = this.buf.slice(offset, offset + len);
      this.buf = this.buf.slice(offset + len);
      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        this._writeFrame(payload, 0x0a);
        continue;
      }
      if (opcode === 0x01) {
        try {
          const msg = JSON.parse(payload.toString('utf8'));
          if (msg.id && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else p.resolve(msg.result);
          }
        } catch {}
      }
    }
  }

  _writeFrame(payloadBuf, opcode = 0x01) {
    const mask = crypto.randomBytes(4);
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
      mask.copy(header, 2);
    } else if (len < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
      mask.copy(header, 10);
    }
    const maskedPayload = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) maskedPayload[i] = payloadBuf[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, maskedPayload]));
  }

  send(method, params = {}) {
    const id = this.nextId++;
    const payload = Buffer.from(JSON.stringify({ id, method, params }), 'utf8');
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this._writeFrame(payload, 0x01);
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'evaluate error';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close() {
    try {
      this.socket?.end?.();
    } catch {}
    try {
      this.socket?.destroy?.();
    } catch {}
  }
}

async function withChromiumPage(t, routes, fn, opts = {}) {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chromium/Edge binary found');
    return;
  }
  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const handler = Object.hasOwn(routes, parsed.pathname) ? routes[parsed.pathname] : null;
    if (typeof handler === 'function') {
      handler(req, res, parsed);
      return;
    }
    if (handler) {
      res.writeHead(200, { 'Content-Type': handler.contentType, Connection: 'close' });
      res.end(handler.body);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain', Connection: 'close' });
    res.end('not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w88-e2e-'));
  const width = opts.width || 1280;
  const height = opts.height || 860;

  let proc = null;
  let cdp = null;
  try {
    proc = spawn(
      browserExe,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--window-size=${width},${height}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--disable-background-networking',
        `--user-data-dir=${profileDir}`,
        `http://127.0.0.1:${port}/`
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    );

    const cdpPort = await new Promise((resolve, reject) => {
      let buf = '';
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(poller);
        if (err) reject(err);
        else resolve(val);
      };
      const timer = setTimeout(
        () => done(new Error(`DevTools timeout: ${buf.slice(-300)}`)),
        20000
      );
      timer.unref?.();
      const dtpPath = path.join(profileDir, 'DevToolsActivePort');
      const tryReadDtp = () => {
        try {
          if (fs.existsSync(dtpPath)) {
            const firstLine = fs.readFileSync(dtpPath, 'utf8').split(/\r?\n/)[0];
            const parsedPort = Number(String(firstLine || '').trim());
            if (parsedPort > 0) {
              done(null, parsedPort);
              return true;
            }
          }
        } catch {}
        return false;
      };
      const poller = setInterval(tryReadDtp, 60);
      poller.unref?.();
      proc.stderr.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) done(null, Number(m[1]));
      });
      proc.once('exit', (code) => {
        if (tryReadDtp()) return;
        if (code === 0) return;
        done(new Error(`Browser exited ${code}: ${buf.slice(-300)}`));
      });
    });

    let wsUrl = '';
    for (let i = 0; i < 40; i += 1) {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      const target = list.find(
        (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
      );
      if (target?.webSocketDebuggerUrl) {
        wsUrl = target.webSocketDebuggerUrl;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(wsUrl, 'Expected CDP page target');

    cdp = new CdpClient(wsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 2,
      mobile: false
    });
    for (let attempt = 0; attempt < 25; attempt += 1) {
      try {
        const ready = await cdp.evaluate(`new Promise((resolve) => {
          const okUrl = String(location.href || '').includes('127.0.0.1:${port}');
          if (okUrl && document.readyState === 'complete') return resolve(true);
          window.addEventListener('load', () => resolve(String(location.href || '').includes('127.0.0.1:${port}')), { once: true });
          setTimeout(() => resolve(String(location.href || '').includes('127.0.0.1:${port}') && document.readyState === 'complete'), 600);
        })`);
        if (ready) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 80));
    }

    await fn(cdp, port);
  } finally {
    try {
      await Promise.race([
        cdp?.send?.('Browser.close')?.catch?.(() => {}),
        new Promise((r) => setTimeout(r, 600))
      ]);
    } catch {}
    try {
      cdp?.close?.();
    } catch {}
    try {
      proc?.kill?.();
    } catch {}
    await new Promise((r) => server.close(r));
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {}
  }
}

test('W88-1: Zero-comment hygiene, Object.hasOwn compliance, UI theme token gate, and hoisted openSkillsManagerModal scope', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const strictCommentFiles = [
    'src/renderer/command-palette-and-nav.js',
    'src/renderer/skills-manager-ui.js',
    'tests/meter-w88-bookmark-theme-nav-preview-skills-modal.test.js'
  ];
  for (const rel of strictCommentFiles) {
    const src = readRepoFile(rel);
    assert.deepEqual(
      scanOrdinaryCommentsLexical(src),
      [],
      `${rel} must contain zero ordinary JS comments`
    );
    assert.equal(
      /\.hasOwnProperty\s*\(/.test(src),
      false,
      `${rel} must use Object.hasOwn instead of .hasOwnProperty`
    );
  }

  const csuSrc = readRepoFile('src/renderer/context-settings-ui.js');
  assert.equal(
    /\.hasOwnProperty\s*\(/.test(csuSrc),
    false,
    'src/renderer/context-settings-ui.js must not use .hasOwnProperty'
  );
  const csuDirectiveCount = csuSrc
    .split(/\r?\n/)
    .filter((ln) => /\/\/\s*@ag-ide-exclude-(?:start|end):/.test(ln)).length;
  assert.ok(
    csuDirectiveCount >= 4,
    'Must preserve @ag-ide-exclude build directives in context-settings-ui.js'
  );

  const mainSrc = readRepoFile('src/renderer/main.js');
  const routeMapDeclIdx = mainSrc.indexOf('const RSI_IPC_METHOD_BY_ROUTE = Object.freeze(');
  const invokeDeclIdx = mainSrc.indexOf('async function invokePluginBackendRoute(');
  const openModalDeclIdx = mainSrc.indexOf('function openSkillsManagerModal(');
  const hostSettingsActionIdx = mainSrc.indexOf("else if (actionName === 'openSkillsManager')");
  const sessionViewHookIdx = mainSrc.indexOf('onOpenSkillsManager: () =>');
  const pluginGateIdx = mainSrc.indexOf(
    "if (typeof globalThis.AGPluginToggleGate?.createPluginToggleGate === 'function')"
  );

  assert.ok(routeMapDeclIdx > 0, 'RSI_IPC_METHOD_BY_ROUTE must be declared in main.js');
  assert.ok(
    invokeDeclIdx > routeMapDeclIdx,
    'invokePluginBackendRoute must be declared in main.js'
  );
  assert.ok(openModalDeclIdx > invokeDeclIdx, 'openSkillsManagerModal must be declared in main.js');
  assert.ok(
    openModalDeclIdx < hostSettingsActionIdx,
    'openSkillsManagerModal must be hoisted above hostSettingsCtrlConfig openSkillsManager handler'
  );
  assert.ok(
    openModalDeclIdx < sessionViewHookIdx,
    'openSkillsManagerModal must be hoisted above onOpenSkillsManager handler'
  );
  assert.ok(
    openModalDeclIdx < pluginGateIdx,
    'openSkillsManagerModal must be declared outside AGPluginToggleGate if-block'
  );
  assert.equal(
    mainSrc.indexOf('const openSkillsManagerModal', pluginGateIdx),
    -1,
    'Must not retain duplicate block-scoped const openSkillsManagerModal inside pluginToggleGate block'
  );
  assert.equal(
    mainSrc.indexOf('const invokePluginBackendRoute', pluginGateIdx),
    -1,
    'Must not retain duplicate block-scoped const invokePluginBackendRoute inside pluginToggleGate block'
  );
  assert.equal(
    mainSrc.indexOf('const RSI_IPC_METHOD_BY_ROUTE', pluginGateIdx),
    -1,
    'Must not retain duplicate block-scoped const RSI_IPC_METHOD_BY_ROUTE inside pluginToggleGate block'
  );

  const navCss = cmdkMod.buildCommandPaletteAndNavCss();
  assert.ok(navCss.includes('--ag-cp-drawer-bg:'));
  assert.ok(navCss.includes('--ag-cp-drawer-border:'));
  assert.ok(navCss.includes('--ag-cp-drawer-shadow:'));
  assert.ok(navCss.includes('#ag-cmdk-nav-root .ag-nav-capsule[data-ag-nav-preview="true"]'));

  const skillsCss = skillsUiMod.buildSkillsManagerCss();
  assert.ok(skillsCss.includes('z-index: 2147483646;'));
  assert.ok(skillsCss.includes('pointer-events: auto;'));

  const tokenAudit = auditUiThemeTokens({ rootDir: ROOT });
  assert.equal(
    tokenAudit.ok,
    true,
    `UI theme token audit must pass with 0 violations, got: ${JSON.stringify(tokenAudit.violations)}`
  );
});

test(
  'W88-2: Headless Chromium E2E verifies bookmark panel palette redesign, live Settings nav capsule preview, and Skills & Plugins modal portal stacking',
  { timeout: 60000 },
  async (t) => {
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    :root {
      --ag-host-bg: #161618;
      --ag-host-surface: #1b1b1e;
      --ag-panel-popover-bg: #323232;
      --ag-panel-popover-fg: #f3f4f6;
      --ag-panel-row-bg: rgba(255, 255, 255, 0.04);
      --ag-panel-elevated: #232328;
      --ag-panel-inset: #131316;
      --ag-host-fg: #ececef;
      --ag-host-fg-secondary: #a1a1aa;
      --ag-host-muted: #9ca3af;
      --ag-host-border: rgba(255, 255, 255, 0.14);
      --ag-host-control-border: rgba(255, 255, 255, 0.22);
      --ag-host-accent: #7c3aed;
      --ag-host-accent-soft: rgba(124, 58, 237, 0.18);
      --ag-host-accent-soft-bg: rgba(124, 58, 237, 0.18);
      --ag-host-accent-border: rgba(124, 58, 237, 0.42);
      --ag-host-accent-text: #c4b5fd;
      --ag-host-accent-on-soft: #ddd6fe;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 1280px;
      height: 860px;
      background: var(--ag-host-bg);
      color: var(--ag-host-fg);
      font-family: system-ui, -apple-system, sans-serif;
    }
    #app-root {
      width: 100%;
      height: 100%;
    }
    [data-testid="conversation-view"] {
      width: 1240px;
      height: 820px;
      padding: 24px;
      box-sizing: border-box;
    }
    [data-testid="user-message"] {
      max-width: 560px;
      padding: 12px 16px;
      margin: 16px 0;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.05);
    }
    [data-base-ui-portal] {
      position: fixed;
      inset: 0;
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(0, 0, 0, 0.56);
    }
    .settings-modal-container {
      width: 920px;
      height: 620px;
      display: flex;
      border-radius: 14px;
      overflow: hidden;
      background: #1a1a1d;
      border: 1px solid rgba(255, 255, 255, 0.12);
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
    }
    [data-testid="settings-sidebar"] {
      width: 210px;
      flex: 0 0 210px;
      background: #141416;
      border-right: 1px solid rgba(255, 255, 255, 0.1);
      padding: 14px;
      box-sizing: border-box;
    }
    #host-right-pane {
      flex: 1 1 auto;
      min-width: 0;
      height: 100%;
      overflow: auto;
    }
    #ag-cm-host-settings-page {
      display: block;
      width: 100%;
      height: 100%;
      overflow: auto;
    }
    #ag-cm-host-settings-page[hidden] {
      display: none !important;
    }
  </style>
  <script src="/i18n.js"></script>
  <script src="/command-palette-and-nav.js"></script>
  <script src="/context-settings-ui.js"></script>
  <script src="/skills-manager-ui.js"></script>
</head>
<body>
  <div id="app-root">
    <main data-testid="conversation-view" data-cascade-id="88000001-8800-4800-8800-880000000001">
      <div data-testid="user-message" data-step-index="0">请帮我优化书签面板的配色</div>
      <div data-testid="user-message" data-step-index="1">设置里调滑块时右侧需要实时参考</div>
    </main>
  </div>
  <script>
    window.__W88_THEME__ = 'dark';
    window.__W88_ENABLED__ = true;
    window.__W88_SKILLS_CALLS__ = [];
    window.__W88_SETTINGS_ESC_CLOSES__ = 0;

    const zhT = window.__W88_I18N__.makeT('zh-CN');
    const mockSkillsPayload = {
      ok: true,
      summary: {
        activeSkillsCount: 2,
        vaultedSkillsCount: 0,
        dormantSkillsCount: 1,
        activeCatalogTokens: 420,
        activeFullTokens: 3200,
        savedCatalogTokens: 0,
        pluginsCount: 1,
        enabledPluginsCount: 1,
        disabledPluginsCount: 0
      },
      items: [
        {
          kind: 'skill',
          scope: 'user',
          id: 'skill-alpha',
          name: 'Alpha Design Skill',
          description: 'Improves UI contrast and hierarchy',
          status: 'active',
          canVault: true,
          catalogTokens: 210,
          estimatedTokens: 1600,
          usageCount: 5,
          dormantDays: 2
        },
        {
          kind: 'plugin',
          scope: 'plugin',
          id: 'third-party-helper',
          name: 'Third Party Helper',
          description: 'Sample third-party plugin entry',
          enabled: true,
          canToggle: true,
          version: '1.2.0',
          estimatedTokens: 140
        }
      ]
    };

    const ctrl = window.__AGCommandPaletteAndNav.createCommandPaletteAndNavController({
      document,
      window,
      getTheme: () => window.__W88_THEME__,
      getLang: () => 'zh-CN',
      showNavCapsule: true,
      isNavCapsuleEnabled: () => window.__W88_ENABLED__,
      getCurrentSessionId: () => '88000001-8800-4800-8800-880000000001',
      getCurrentSessionMessages: () => [
        { role: 'user', stepIndex: 0, turnIndex: 1, text: '请帮我优化书签面板的配色' },
        { role: 'user', stepIndex: 1, turnIndex: 2, text: '设置里调滑块时右侧需要实时参考' }
      ]
    });
    ctrl.start();
    ctrl.toggleBookmarkAt({
      cascadeId: '88000001-8800-4800-8800-880000000001',
      stepIndex: 0,
      turnIndex: 1,
      text: '请帮我优化书签面板的配色'
    });
    ctrl.syncNavCapsuleGeometry();
    window.__W88_CTRL__ = ctrl;

    window.__W88_OPEN_SETTINGS__ = () => {
      const appRoot = document.getElementById('app-root');
      appRoot.inert = true;
      appRoot.setAttribute('aria-hidden', 'true');
      const navRoot = document.getElementById('ag-cmdk-nav-root');
      if (navRoot) {
        navRoot.inert = true;
        navRoot.setAttribute('aria-hidden', 'true');
      }

      const portal = document.createElement('div');
      portal.id = 'w88-base-ui-portal';
      portal.setAttribute('data-base-ui-portal', '');

      const modal = document.createElement('div');
      modal.id = 'w88-settings-modal';
      modal.className = 'settings-modal-container';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');

      const sidebar = document.createElement('aside');
      sidebar.setAttribute('data-testid', 'settings-sidebar');
      sidebar.textContent = 'Context Viewer';

      const rightPane = document.createElement('section');
      rightPane.id = 'host-right-pane';

      const hostPage = document.createElement('section');
      hostPage.id = 'ag-cm-host-settings-page';
      hostPage.hidden = false;
      const sr = hostPage.attachShadow({ mode: 'open' });
      const styleNode = document.createElement('style');
      styleNode.textContent = window.AGContextSettingsUI.buildNativeSettingsPageCss();
      sr.appendChild(styleNode);
      const wrap = document.createElement('div');
      wrap.innerHTML = window.AGContextSettingsUI.buildNativeSettingsPageHtml();
      while (wrap.firstChild) sr.appendChild(wrap.firstChild);

      rightPane.appendChild(hostPage);
      modal.appendChild(sidebar);
      modal.appendChild(rightPane);
      portal.appendChild(modal);
      document.body.appendChild(portal);

      const onSettingsEscBubble = (ev) => {
        if (ev.key === 'Escape') {
          window.__W88_SETTINGS_ESC_CLOSES__ += 1;
          window.__W88_CLOSE_SETTINGS__();
        }
      };
      document.addEventListener('keydown', onSettingsEscBubble, false);
      portal._cleanupEsc = () => document.removeEventListener('keydown', onSettingsEscBubble, false);

      window.AGContextSettingsUI.initContextSettingsUI(sr, {
        t: zhT,
        onChange: (key, val) => {
          if (key === 'questionNavCapsuleEnabled') {
            window.__W88_ENABLED__ = Boolean(val);
            ctrl.setNavCapsuleEnabled(Boolean(val), { persist: false, emitEvent: false, source: 'settings-ui' });
          }
        },
        onAction: (actionName) => {
          if (actionName === 'openSkillsManager') {
            window.AGSkillsManagerUI.open({
              t: zhT,
              invokeAction: async (body) => {
                window.__W88_SKILLS_CALLS__.push(body);
                return mockSkillsPayload;
              }
            });
          }
        }
      });
      window.AGContextSettingsUI.renderContextSettingsUI(sr, {
        t: zhT,
        settings: {
          desktopUiTogglesAvailable: true,
          questionNavCapsuleAvailable: true,
          questionNavCapsuleEnabled: window.__W88_ENABLED__,
          questionNavCapsuleStyle: 'full',
          questionNavCapsuleBlur: 10,
          questionNavCapsuleTone: 0
        },
        status: {}
      });
      return { portal, modal, hostPage, sr };
    };

    window.__W88_CLOSE_SETTINGS__ = () => {
      const portal = document.getElementById('w88-base-ui-portal');
      if (portal) {
        if (typeof portal._cleanupEsc === 'function') portal._cleanupEsc();
        portal.remove();
      }
      const appRoot = document.getElementById('app-root');
      if (appRoot) {
        appRoot.inert = false;
        appRoot.removeAttribute('aria-hidden');
      }
      const navRoot = document.getElementById('ag-cmdk-nav-root');
      if (navRoot) {
        navRoot.inert = false;
        navRoot.removeAttribute('aria-hidden');
      }
    };
  </script>
</body>
</html>`;

    const routes = {
      '/': { contentType: 'text/html; charset=utf-8', body: html },
      '/i18n.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: buildI18nBundleScript()
      },
      '/command-palette-and-nav.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/command-palette-and-nav.js')
      },
      '/context-settings-ui.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/context-settings-ui.js')
      },
      '/skills-manager-ui.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/skills-manager-ui.js')
      }
    };

    await withChromiumPage(t, routes, async (cdp) => {
      const report = await cdp.evaluate(`(async () => {
        const sampleRgba = (cssColor) => {
          const cv = document.createElement('canvas');
          cv.width = 1;
          cv.height = 1;
          const ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = cssColor;
          ctx.fillRect(0, 0, 1, 1);
          return Array.from(ctx.getImageData(0, 0, 1, 1).data);
        };
        const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        await raf2();

        const root = document.getElementById('ag-cmdk-nav-root');
        const cap = root.querySelector('.ag-nav-capsule');
        window.__W88_CTRL__.openBookmarksPanel();
        await raf2();

        const drawer = root.querySelector('.ag-cp-drawer[data-ag-bookmarks-panel="1"]');
        const addBtn = drawer.querySelector('.ag-cp-bookmark-add');
        const clearBtn = drawer.querySelector('.ag-cp-bookmark-clear');
        const rowEl = drawer.querySelector('.ag-cp-bookmark-row');
        const removeBtn = drawer.querySelector('.ag-cp-bookmark-remove');

        const drawerCs = getComputedStyle(drawer);
        const addCs = getComputedStyle(addBtn);
        const clearCs = getComputedStyle(clearBtn);
        const rowCs = getComputedStyle(rowEl);
        const removeCs = getComputedStyle(removeBtn);

        const task1Dark = {
          drawerBg: sampleRgba(drawerCs.backgroundColor),
          drawerBackdrop: drawerCs.backdropFilter,
          drawerShadow: drawerCs.boxShadow,
          addBg: sampleRgba(addCs.backgroundColor),
          addBorder: sampleRgba(addCs.borderTopColor),
          clearBg: sampleRgba(clearCs.backgroundColor),
          clearBorder: sampleRgba(clearCs.borderTopColor),
          rowBg: sampleRgba(rowCs.backgroundColor),
          rowRadius: rowCs.borderRadius,
          rowBorderBottomWidth: rowCs.borderBottomWidth,
          removeBg: sampleRgba(removeCs.backgroundColor),
          removeBorder: sampleRgba(removeCs.borderTopColor),
          removeRadius: removeCs.borderRadius,
          removeHeight: removeCs.height
        };

        window.__W88_THEME__ = 'light';
        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.style.setProperty('--ag-host-bg', '#f8fafc');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#ffffff');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await raf2();
        const task1LightDrawerBg = sampleRgba(getComputedStyle(drawer).backgroundColor);

        window.__W88_THEME__ = 'dark';
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.setProperty('--ag-host-bg', '#161618');
        document.documentElement.style.setProperty('--ag-panel-popover-bg', '#323232');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        window.__W88_CTRL__.closeBookmarksPanel();
        await raf2();

        window.__W88_CTRL__.setNavCapsuleCollapsed(true, { persist: false });
        await new Promise((r) => setTimeout(r, 180));
        await raf2();
        const preOpenCollapsedW = Number(cap.getBoundingClientRect().width.toFixed(1));

        window.__W88_OPEN_SETTINGS__();
        await raf2();

        const hostPage = document.getElementById('ag-cm-host-settings-page');
        const sr = hostPage.shadowRoot;
        const viewsTab = sr.querySelector('[data-ag-ns-flat-trigger="views"]');
        viewsTab.click();
        await raf2();

        const capPreviewCs = getComputedStyle(cap);
        const capPreviewRect = cap.getBoundingClientRect();
        const modalRect = document.getElementById('w88-settings-modal').getBoundingClientRect();
        const task2Open = {
          docPreviewAttr: document.documentElement.getAttribute('data-ag-nav-settings-preview'),
          hidden: cap.hidden,
          previewAttr: cap.getAttribute('data-ag-nav-preview'),
          collapsedAttr: cap.getAttribute('data-ag-nav-collapsed'),
          hasCollapsedClass: cap.classList.contains('is-collapsed'),
          display: capPreviewCs.display,
          zIndex: Number(capPreviewCs.zIndex),
          opacity: Number(capPreviewCs.opacity),
          width: Number(capPreviewRect.width.toFixed(1)),
          left: Number(capPreviewRect.left.toFixed(1)),
          modalRight: Number(modalRect.right.toFixed(1)),
          preOpenCollapsedW
        };

        sr.querySelector('[data-ag-qnav-style="icon"]').click();
        const blurInp = sr.getElementById('ag-ns-range-questionNavCapsuleBlur');
        blurInp.value = '18';
        blurInp.dispatchEvent(new Event('input', { bubbles: true }));
        const toneInp = sr.getElementById('ag-ns-range-questionNavCapsuleTone');
        toneInp.value = '16';
        toneInp.dispatchEvent(new Event('input', { bubbles: true }));
        await raf2();

        const task2LiveUpdated = {
          styleAttr: cap.getAttribute('data-ag-nav-style'),
          blurVar: cap.style.getPropertyValue('--ag-nav-blur-px').trim(),
          backdrop: getComputedStyle(cap).backdropFilter,
          toneMixPctVar: cap.style.getPropertyValue('--ag-nav-tone-mix-pct').trim(),
          width: Number(cap.getBoundingClientRect().width.toFixed(1)),
          hidden: cap.hidden,
          previewAttr: cap.getAttribute('data-ag-nav-preview')
        };

        const toggleSw = sr.getElementById('ag-ns-sw-questionNavCapsuleEnabled');
        toggleSw.click();
        await raf2();
        const task2DisabledWhileOpen = {
          hidden: cap.hidden,
          previewAttr: cap.getAttribute('data-ag-nav-preview'),
          hiddenReason: cap.getAttribute('data-ag-nav-hidden-reason')
        };
        toggleSw.click();
        await raf2();
        const task2ReenabledWhileOpen = {
          hidden: cap.hidden,
          previewAttr: cap.getAttribute('data-ag-nav-preview')
        };

        const kernelTab = sr.querySelector('[data-ag-ns-flat-trigger="kernel"]');
        kernelTab.click();
        await raf2();

        const openSkillsBtn = sr.getElementById('ag-ns-btn-open-skills-manager');
        openSkillsBtn.click();
        await new Promise((r) => setTimeout(r, 80));
        await raf2();

        const skillsModal = document.getElementById('ag-skills-manager-modal');
        const portalEl = document.getElementById('w88-base-ui-portal');
        const skillsCs = skillsModal ? getComputedStyle(skillsModal) : null;
        const skillsDialog = skillsModal ? skillsModal.querySelector('.ag-sm-dialog') : null;
        const skillsRowsBefore = skillsModal ? skillsModal.querySelectorAll('.ag-sm-row').length : 0;
        const searchInp = skillsModal ? skillsModal.querySelector('[data-ag-sm-search]') : null;
        if (searchInp) {
          searchInp.value = 'Alpha';
          searchInp.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await raf2();
        const skillsRowsFiltered = skillsModal ? skillsModal.querySelectorAll('.ag-sm-row').length : 0;

        const task3Open = {
          exists: Boolean(skillsModal),
          hidden: skillsModal ? skillsModal.hidden : null,
          inPortal: Boolean(skillsModal && skillsModal.closest('[data-base-ui-portal]') === portalEl),
          inert: skillsModal ? Boolean(skillsModal.inert) : null,
          inertAttr: skillsModal ? skillsModal.getAttribute('inert') : null,
          ariaHidden: skillsModal ? skillsModal.getAttribute('aria-hidden') : null,
          zIndex: skillsCs ? skillsCs.zIndex : null,
          pointerEvents: skillsCs ? skillsCs.pointerEvents : null,
          dialogBg: skillsDialog ? sampleRgba(getComputedStyle(skillsDialog).backgroundColor) : null,
          rowsLoaded: skillsRowsBefore,
          rowsFiltered: skillsRowsFiltered,
          backendCalls: window.__W88_SKILLS_CALLS__.length
        };

        const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
        (searchInp || skillsModal).dispatchEvent(escEv);
        await raf2();

        const task3AfterEsc = {
          skillsHidden: skillsModal ? skillsModal.hidden : null,
          skillsIsOpen: window.AGSkillsManagerUI.isOpen(),
          settingsStillMounted: Boolean(document.getElementById('w88-settings-modal')),
          settingsEscCloses: window.__W88_SETTINGS_ESC_CLOSES__
        };

        hostPage.hidden = true;
        hostPage.inert = true;
        await raf2();
        const task2PageSwitchedAway = {
          docPreviewAttr: document.documentElement.getAttribute('data-ag-nav-settings-preview'),
          capHidden: cap.hidden,
          capPreviewAttr: cap.getAttribute('data-ag-nav-preview')
        };

        hostPage.hidden = false;
        hostPage.inert = false;
        await raf2();
        const task2PageSwitchedBack = {
          docPreviewAttr: document.documentElement.getAttribute('data-ag-nav-settings-preview'),
          capHidden: cap.hidden,
          capPreviewAttr: cap.getAttribute('data-ag-nav-preview')
        };

        window.__W88_CLOSE_SETTINGS__();
        await new Promise((r) => setTimeout(r, 120));
        await raf2();
        window.__W88_CTRL__.syncNavCapsuleGeometry();
        await raf2();
        const task2AfterClose = {
          docPreviewAttr: document.documentElement.getAttribute('data-ag-nav-settings-preview'),
          capPreviewAttr: cap.getAttribute('data-ag-nav-preview'),
          capZIndex: Number(getComputedStyle(cap).zIndex),
          capHidden: cap.hidden
        };

        return {
          task1Dark,
          task1LightDrawerBg,
          task2Open,
          task2LiveUpdated,
          task2DisabledWhileOpen,
          task2ReenabledWhileOpen,
          task2PageSwitchedAway,
          task2PageSwitchedBack,
          task2AfterClose,
          task3Open,
          task3AfterEsc
        };
      })()`);

      assert.ok(
        report.task1Dark.drawerBg[0] <= 34 &&
          report.task1Dark.drawerBg[1] <= 34 &&
          report.task1Dark.drawerBg[2] <= 36,
        `Dark bookmark drawer surface must be deep host-aligned (RGB <= 34, not #323232 RGB 50), got ${JSON.stringify(report.task1Dark.drawerBg)}`
      );
      assert.match(report.task1Dark.drawerBackdrop, /blur\(20px\)/);
      assert.match(report.task1Dark.drawerBackdrop, /saturate\(1\.18\)/);
      assert.ok(report.task1Dark.drawerShadow && report.task1Dark.drawerShadow !== 'none');
      assert.ok(
        report.task1Dark.addBg[3] > 0 && report.task1Dark.addBg[2] > report.task1Dark.addBg[1],
        `Bookmark add button must be accent-tinted, got ${JSON.stringify(report.task1Dark.addBg)}`
      );
      assert.ok(
        report.task1Dark.addBorder[3] > 0 &&
          report.task1Dark.addBorder[2] > report.task1Dark.addBorder[1],
        `Bookmark add border must be accent-tinted, got ${JSON.stringify(report.task1Dark.addBorder)}`
      );
      assert.equal(
        report.task1Dark.clearBorder[3],
        0,
        `Bookmark clear button must be borderless at rest, got ${JSON.stringify(report.task1Dark.clearBorder)}`
      );
      assert.ok(
        report.task1Dark.clearBg[3] > 0 && report.task1Dark.clearBg[3] <= 40,
        `Bookmark clear button must have subtle translucent fill, got ${JSON.stringify(report.task1Dark.clearBg)}`
      );
      assert.equal(report.task1Dark.rowRadius, '9px');
      assert.equal(report.task1Dark.rowBorderBottomWidth, '0px');
      assert.ok(report.task1Dark.rowBg[3] > 0);
      assert.equal(report.task1Dark.removeBorder[3], 0);
      assert.equal(report.task1Dark.removeBg[3], 0);
      assert.equal(report.task1Dark.removeRadius, '6px');
      assert.equal(report.task1Dark.removeHeight, '22px');
      assert.ok(
        report.task1LightDrawerBg[0] >= 245 &&
          report.task1LightDrawerBg[1] >= 245 &&
          report.task1LightDrawerBg[2] >= 245,
        `Light bookmark drawer surface must be clean light tone, got ${JSON.stringify(report.task1LightDrawerBg)}`
      );

      assert.equal(report.task2Open.preOpenCollapsedW, 16);
      assert.equal(report.task2Open.docPreviewAttr, 'true');
      assert.equal(report.task2Open.hidden, false);
      assert.equal(report.task2Open.previewAttr, 'true');
      assert.equal(report.task2Open.collapsedAttr, 'false');
      assert.equal(report.task2Open.hasCollapsedClass, false);
      assert.notEqual(report.task2Open.display, 'none');
      assert.ok(
        report.task2Open.zIndex >= 2147483640,
        `Preview capsule z-index must be >= 2147483640, got ${report.task2Open.zIndex}`
      );
      assert.ok(
        report.task2Open.width >= 80,
        `Preview capsule must force expanded full width >= 80px, got ${report.task2Open.width}`
      );
      assert.ok(
        report.task2Open.left >= report.task2Open.modalRight,
        `Preview capsule must stay cleanly in right margin without overlapping Settings modal (left=${report.task2Open.left}, modalRight=${report.task2Open.modalRight})`
      );

      assert.equal(report.task2LiveUpdated.styleAttr, 'icon');
      assert.equal(report.task2LiveUpdated.blurVar, '18px');
      assert.match(report.task2LiveUpdated.backdrop, /blur\(18px\)/);
      assert.equal(report.task2LiveUpdated.toneMixPctVar, '16%');
      assert.ok(report.task2LiveUpdated.width >= 32 && report.task2LiveUpdated.width <= 42);
      assert.equal(report.task2LiveUpdated.hidden, false);
      assert.equal(report.task2LiveUpdated.previewAttr, 'true');

      assert.equal(report.task2DisabledWhileOpen.hidden, true);
      assert.equal(report.task2DisabledWhileOpen.previewAttr, null);
      assert.equal(report.task2DisabledWhileOpen.hiddenReason, 'disabled');
      assert.equal(report.task2ReenabledWhileOpen.hidden, false);
      assert.equal(report.task2ReenabledWhileOpen.previewAttr, 'true');

      assert.equal(report.task2PageSwitchedAway.docPreviewAttr, null);
      assert.equal(report.task2PageSwitchedAway.capHidden, true);
      assert.equal(report.task2PageSwitchedAway.capPreviewAttr, null);

      assert.equal(report.task2PageSwitchedBack.docPreviewAttr, 'true');
      assert.equal(report.task2PageSwitchedBack.capHidden, false);
      assert.equal(report.task2PageSwitchedBack.capPreviewAttr, 'true');

      assert.equal(report.task2AfterClose.docPreviewAttr, null);
      assert.equal(report.task2AfterClose.capPreviewAttr, null);
      assert.equal(report.task2AfterClose.capZIndex, 900);

      assert.equal(report.task3Open.exists, true);
      assert.equal(report.task3Open.hidden, false);
      assert.equal(report.task3Open.inPortal, true);
      assert.equal(report.task3Open.inert, false);
      assert.equal(report.task3Open.inertAttr, null);
      assert.equal(report.task3Open.ariaHidden, null);
      assert.equal(report.task3Open.zIndex, '2147483646');
      assert.equal(report.task3Open.pointerEvents, 'auto');
      assert.ok(report.task3Open.dialogBg[0] <= 34 && report.task3Open.dialogBg[1] <= 34);
      assert.equal(report.task3Open.rowsLoaded, 2);
      assert.equal(report.task3Open.rowsFiltered, 1);
      assert.ok(report.task3Open.backendCalls >= 1);

      assert.equal(report.task3AfterEsc.skillsHidden, true);
      assert.equal(report.task3AfterEsc.skillsIsOpen, false);
      assert.equal(report.task3AfterEsc.settingsStillMounted, true);
      assert.equal(report.task3AfterEsc.settingsEscCloses, 0);
      t.diagnostic(`W88_CHROMIUM_METRICS=${JSON.stringify(report)}`);
    });
  }
);
