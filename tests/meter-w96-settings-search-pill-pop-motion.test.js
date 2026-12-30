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
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { auditUiThemeTokens, auditUiThemeDiff } = require('../scripts/check-ui-theme-tokens.js');

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell.exe',
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium-1260\\chrome-win64\\chrome.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  const pwRoot = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (pwRoot && fs.existsSync(pwRoot)) {
    try {
      for (const entry of fs.readdirSync(pwRoot)) {
        if (entry.startsWith('chromium_headless_shell-')) {
          candidates.splice(
            4,
            0,
            path.join(pwRoot, entry, 'chrome-headless-shell.exe'),
            path.join(pwRoot, entry, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe')
          );
        }
      }
    } catch {}
  }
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

function splitBoxShadowLayers(boxShadowValue) {
  const raw = String(boxShadowValue || '').trim();
  if (!raw || raw === 'none') return [];
  const layers = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) layers.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) layers.push(cur.trim());
  return layers;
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
    '\nwindow.__W96_T__ = (k, v) => tForLang("zh-CN", k, v);\n' +
    'window.__W96_APPLY_I18N__ = (root) => {\n' +
    '  if (!root || typeof root.querySelectorAll !== "function") return;\n' +
    '  for (const el of root.querySelectorAll("[data-i18n]")) {\n' +
    '    const k = el.getAttribute("data-i18n");\n' +
    '    const tr = k ? tForLang("zh-CN", k) : "";\n' +
    '    if (tr && tr !== k) el.textContent = tr;\n' +
    '  }\n' +
    '};\n'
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
  const isHeadlessShell = path.basename(browserExe).toLowerCase().includes('headless-shell');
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w96-pill-pop-'));
  const width = opts.width || 1280;
  const height = opts.height || 860;

  let proc = null;
  let cdp = null;
  try {
    proc = spawn(
      browserExe,
      [
        isHeadlessShell ? '--headless' : '--headless=new',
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
        const m = buf.match(new RegExp('DevTools listening on ws://127\\.0\\.0\\.1:(\\d+)/'));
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

    await fn(cdp, { port, browserExe });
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

function buildLiveRendererRoutes(htmlBody) {
  const wrapGlobalExport = (rel, suffix = '') => ({
    contentType: 'application/javascript; charset=utf-8',
    body: `${readRepoFile(rel)}\n${suffix}\n`
  });
  return {
    '/': {
      contentType: 'text/html; charset=utf-8',
      body: htmlBody
    },
    '/i18n.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: buildI18nBundleScript()
    },
    '/ui-feedback.js': wrapGlobalExport('src/renderer/ui-feedback.js'),
    '/typing-prediction-fx.js': wrapGlobalExport('src/renderer/typing-prediction-fx.js'),
    '/dynamic-bg.js': wrapGlobalExport('src/renderer/dynamic-bg.js'),
    '/config-backup-sync-ui.js': wrapGlobalExport('src/renderer/config-backup-sync-ui.js'),
    '/quick-issue-pr-portal.js': wrapGlobalExport('src/renderer/quick-issue-pr-portal.js'),
    '/star-founder-badge.js': wrapGlobalExport('src/renderer/star-founder-badge.js'),
    '/context-settings-ui.js': wrapGlobalExport(
      'src/renderer/context-settings-ui.js',
      `window.buildNativeSettingsPageHtml = window.AGContextSettingsUI.buildNativeSettingsPageHtml;
window.buildNativeSettingsPageCss = window.AGContextSettingsUI.buildNativeSettingsPageCss;
window.initContextSettingsUI = window.AGContextSettingsUI.initContextSettingsUI;
window.renderContextSettingsUI = window.AGContextSettingsUI.renderContextSettingsUI;
window.setContextSettingsView = window.AGContextSettingsUI.setContextSettingsView;
window.applySettingsViewFilter = window.AGContextSettingsUI.applySettingsViewFilter;
window.buildPluginSettingsSearchIndex = window.AGContextSettingsUI.buildPluginSettingsSearchIndex;
window.matchPluginSettingsSearch = window.AGContextSettingsUI.matchPluginSettingsSearch;
window.resolveHostSearchGuidedPillTarget = window.AGContextSettingsUI.resolveHostSearchGuidedPillTarget;`
    ),
    '/host-settings.js': wrapGlobalExport('src/renderer/host-settings.js')
  };
}

function buildSettingsHostHtml(searchBoxMarkup, extraCss = '') {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root {
    --background: #141414;
    --foreground: #f4f4f4;
    --secondary: #202022;
    --muted-foreground: #9a9aa2;
    --border: #2e2e32;
    --primary: #7748cf;
    --ag-host-bg: #141414;
    --ag-host-fg: #f4f4f4;
    --ag-host-fg-secondary: #9a9aa2;
    --ag-host-border: #2e2e32;
    --ag-host-control-border: #2e2e32;
    --ag-host-accent: #7748cf;
    --ag-host-accent-border: rgba(119, 72, 207, 0.65);
    --ag-panel-inset: #1b1b1e;
    --ag-panel-row-bg: #232327;
    --ag-panel-card: #1b1b1e;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #0e0e10; color: var(--foreground); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .settings-modal-container {
    width: 1120px;
    height: 760px;
    margin: 24px auto;
    display: flex;
    background: var(--background);
    border: 1px solid var(--border);
    border-radius: 12px;
    overflow: hidden;
  }
  .relative.flex.w-full.h-full { display: flex; width: 100%; height: 100%; }
  [data-testid="settings-sidebar"] {
    width: 244px;
    flex: 0 0 244px;
    background: var(--secondary);
    border-right: 1px solid var(--border);
    padding: 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .sidebar-group { display: flex; flex-direction: column; gap: 4px; }
  .sidebar-group button {
    height: 32px;
    padding: 0 10px;
    border-radius: 7px;
    border: 0;
    background: transparent;
    color: var(--foreground);
    text-align: left;
    cursor: pointer;
  }
  .host-right-pane { position: relative; flex: 1 1 0%; min-width: 0; height: 100%; overflow: hidden; }
  .native-pane-body { height: 100%; overflow: auto; padding: 20px; }
  input[data-settings-search="true"]:focus { outline: 0; }
  ${extraCss}
</style>
</head>
<body>
  <div id="host-settings-dialog" class="settings-modal-container" role="dialog" aria-label="Settings">
    <div class="relative flex w-full h-full">
      <aside data-testid="settings-sidebar">
        ${searchBoxMarkup}
        <ul data-testid="settings-search-results" role="listbox"></ul>
        <div data-testid="settings-search-empty" hidden>No results</div>
        <div class="sidebar-group" data-group="main">
          <button id="settings-nav-item-General" type="button" role="tab" aria-selected="true">General</button>
          <button id="settings-nav-item-Models" type="button" role="tab" aria-selected="false">Models</button>
          <button id="settings-nav-item-Browser" type="button" role="tab" aria-selected="false">Browser</button>
        </div>
      </aside>
      <section id="host-right-pane" class="host-right-pane" data-settings-content-pane="true">
        <div id="native-general-body" class="native-pane-body"><h2>General</h2></div>
      </section>
    </div>
  </div>
  <script src="/i18n.js"></script>
  <script src="/ui-feedback.js"></script>
  <script src="/typing-prediction-fx.js"></script>
  <script src="/dynamic-bg.js"></script>
  <script src="/config-backup-sync-ui.js"></script>
  <script src="/quick-issue-pr-portal.js"></script>
  <script src="/star-founder-badge.js"></script>
  <script src="/context-settings-ui.js"></script>
  <script src="/host-settings.js"></script>
  <script>
    (function () {
      const ctrl = window.createHostSettingsController({
        t: window.__W96_T__,
        applyStaticTranslations: window.__W96_APPLY_I18N__,
        getSnapshot: () => ({
          lang: 'zh-CN',
          inlineMediaAvailable: true,
          desktopUiTogglesAvailable: true,
          questionNavCapsuleAvailable: true
        }),
        getNativeSettingsSnapshot: () => ({
          t: window.__W96_T__,
          lang: 'zh-CN',
          settings: {
            panelLanguage: 'zh-CN',
            desktopUiTogglesAvailable: true,
            questionNavCapsuleAvailable: true,
            questionNavCapsuleEnabled: true,
            questionNavCapsuleStyle: 'full',
            questionNavCapsuleBlur: 10,
            questionNavCapsuleTone: 0
          },
          status: {}
        })
      });
      ctrl.start();
      window.__w96HostCtrl = ctrl;
    })();
  </script>
</body>
</html>`;
}

test('W96-S2-0: Lexical zero-comment, Object.hasOwn, zero will-change, and UI theme token audit', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const allowedCommentLineRe =
    /^(?:\/\/\s*@ag-ide-exclude-(?:start|end):|\/\/\s*===\s*(?:BEGIN|END)\s+FSP_PROTO_I18N\s*===|\/\*\s*@INSERT_PANEL_LOCALES\s*\*\/)$/;
  const filterAllowedComments = (list) =>
    list.filter((item) => !allowedCommentLineRe.test(String(item?.text || '').trim()));

  const strictFiles = [
    'src/renderer/host-settings.js',
    'src/renderer/context-settings-ui.js',
    'tests/meter-w96-settings-search-pill-pop-motion.test.js'
  ];
  for (const rel of strictFiles) {
    const src = readRepoFile(rel);
    assert.deepEqual(
      filterAllowedComments(scanOrdinaryCommentsLexical(src)),
      [],
      `${rel} must contain zero ordinary JS comments`
    );
    assert.equal(
      /\.hasOwnProperty\s*\(/.test(src),
      false,
      `${rel} must use Object.hasOwn instead of .hasOwnProperty`
    );
  }

  const hostSettingsSrc = readRepoFile('src/renderer/host-settings.js');
  const popStart = hostSettingsSrc.indexOf('@keyframes ag-hs-search-pill-pop-a');
  assert.ok(popStart > 0, 'Expected @keyframes ag-hs-search-pill-pop-a in host-settings.js');
  const popSection = hostSettingsSrc.slice(popStart, popStart + 2600);
  assert.equal(
    /will-change/i.test(popSection),
    false,
    'Guided pill pop CSS section must not contain any will-change property'
  );
  const rendererDiff = execFileSync(
    'git',
    [
      'diff',
      '-U0',
      'HEAD',
      '--',
      'src/renderer/host-settings.js',
      'src/renderer/context-settings-ui.js'
    ],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true }
  );
  const addedDiffLines = rendererDiff
    .split(/\r?\n/)
    .filter((ln) => ln.startsWith('+') && !ln.startsWith('+++'));
  assert.equal(
    addedDiffLines.some((ln) => /will-change/i.test(ln)),
    false,
    'Added renderer lines must not introduce any will-change CSS property'
  );
  assert.ok(
    hostSettingsSrc.includes('@keyframes ag-hs-search-pill-pop-a') &&
      hostSettingsSrc.includes('@keyframes ag-hs-search-pill-pop-b'),
    'src/renderer/host-settings.js must define dual-phase pill pop keyframes'
  );
  assert.equal(
    /data-ag-hs-search-guided[\s\S]{0,400}0\s+0\s+0\s+4px/.test(hostSettingsSrc),
    false,
    'src/renderer/host-settings.js must never apply outward 4px spread box-shadow to search guide'
  );

  const tokenAudit = auditUiThemeTokens({ rootDir: ROOT });
  assert.equal(
    tokenAudit.ok,
    true,
    `UI theme token audit failed: ${JSON.stringify(tokenAudit.violations)}`
  );
  const diffAudit = auditUiThemeDiff({ rootDir: ROOT, diffBase: 'HEAD' });
  assert.equal(
    diffAudit.ok,
    true,
    `UI theme diff audit failed: ${JSON.stringify(diffAudit.violations)}`
  );
});

test('W96-S2-1 (Headless Chromium CDP — Layout A): Rounded pill wrapper inside overflow:hidden square clip-box receives inset pop motion with zero 4-corner outline/spread', async (t) => {
  const layoutAMarkup = `<div class="clip-box" style="overflow:hidden;border-radius:0"><div class="pill-wrap rounded-full" style="display:flex;align-items:center;border-radius:9999px;border:1px solid #2e2e32;padding:0 10px;height:34px"><svg width="14" height="14"></svg><input type="text" data-testid="settings-search-input" data-settings-search="true" style="border:0;border-radius:0;background:transparent;width:100%" /></div></div>`;
  const layoutAHtml = buildSettingsHostHtml(layoutAMarkup);

  await withChromiumPage(t, buildLiveRendererRoutes(layoutAHtml), async (cdp, meta) => {
    const res = await cdp.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(120);
      document.getElementById('ag-cm-host-settings-nav').click();
      await wait(120);

      const hostPage = document.getElementById('ag-cm-host-settings-page');
      const sr = hostPage.shadowRoot;
      const rootEl = sr.getElementById('ag-ns-root');
      const guideBtn = sr.getElementById('ag-ns-btn-focus-host-search');
      const clipBox = document.querySelector('.clip-box');
      const pillWrap = document.querySelector('.pill-wrap');
      const hostSearchInp = document.querySelector('[data-testid="settings-search-input"]');

      const resolvedIsPillWrap = window.resolveHostSearchGuidedPillTarget(hostSearchInp) === pillWrap;
      const restingBorderColor = getComputedStyle(pillWrap).borderTopColor;

      guideBtn.click();
      await wait(110);
      const pillCsPhaseA = getComputedStyle(pillWrap);
      const inpCsPhaseA = getComputedStyle(hostSearchInp);
      const clipCsPhaseA = getComputedStyle(clipBox);
      const phaseASnap = {
        activeIsInput: document.activeElement === hostSearchInp,
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided'),
        inputPillAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided-pill'),
        clipPillAttr: clipBox.getAttribute('data-ag-hs-search-guided-pill'),
        pillAttr: pillWrap.getAttribute('data-ag-hs-search-guided-pill'),
        inputOutlineStyle: inpCsPhaseA.outlineStyle,
        inputOutlineWidth: inpCsPhaseA.outlineWidth,
        inputBoxShadow: inpCsPhaseA.boxShadow,
        pillOutlineStyle: pillCsPhaseA.outlineStyle,
        pillOutlineWidth: pillCsPhaseA.outlineWidth,
        pillAnimationName: pillCsPhaseA.animationName,
        pillAnimationDuration: pillCsPhaseA.animationDuration,
        pillBorderColor: pillCsPhaseA.borderTopColor,
        pillBoxShadow: pillCsPhaseA.boxShadow,
        pillBorderRadius: pillCsPhaseA.borderTopLeftRadius,
        clipBoxShadow: clipCsPhaseA.boxShadow
      };

      guideBtn.click();
      await wait(110);
      const pillCsPhaseB = getComputedStyle(pillWrap);
      const inpCsPhaseB = getComputedStyle(hostSearchInp);
      const phaseBSnap = {
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided'),
        pillAttr: pillWrap.getAttribute('data-ag-hs-search-guided-pill'),
        pillAnimationName: pillCsPhaseB.animationName,
        pillOutlineStyle: pillCsPhaseB.outlineStyle,
        pillBoxShadow: pillCsPhaseB.boxShadow,
        inputOutlineStyle: inpCsPhaseB.outlineStyle,
        inputBoxShadow: inpCsPhaseB.boxShadow
      };

      await wait(720);
      const pillCsAfter = getComputedStyle(pillWrap);
      const inpCsAfter = getComputedStyle(hostSearchInp);
      const afterCleanupSnap = {
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided'),
        pillAttr: pillWrap.getAttribute('data-ag-hs-search-guided-pill'),
        pillAnimationName: pillCsAfter.animationName,
        pillBoxShadow: pillCsAfter.boxShadow,
        pillOutlineStyle: pillCsAfter.outlineStyle,
        inputBoxShadow: inpCsAfter.boxShadow,
        inputOutlineStyle: inpCsAfter.outlineStyle
      };

      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(90);
      const afterCtrlFSnap = {
        pillAttr: pillWrap.getAttribute('data-ag-hs-search-guided-pill'),
        pillAnimationName: getComputedStyle(pillWrap).animationName,
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided')
      };

      return {
        resolvedIsPillWrap,
        restingBorderColor,
        phaseASnap,
        phaseBSnap,
        afterCleanupSnap,
        afterCtrlFSnap
      };
    })()`);

    assert.equal(
      res.resolvedIsPillWrap,
      true,
      'Must resolve outer .pill-wrap as guided pill target'
    );
    assert.equal(res.phaseASnap.activeIsInput, true);
    assert.equal(res.phaseASnap.inputGuidedAttr, 'true');
    assert.equal(
      res.phaseASnap.inputPillAttr,
      null,
      'Inner borderless input must not carry pill animation attr'
    );
    assert.equal(
      res.phaseASnap.clipPillAttr,
      null,
      'Outer overflow:hidden clip-box must not carry pill animation attr'
    );
    assert.equal(res.phaseASnap.pillAttr, 'a');
    assert.equal(res.phaseASnap.inputOutlineStyle, 'none');
    assert.equal(res.phaseASnap.inputOutlineWidth, '0px');
    assert.equal(res.phaseASnap.inputBoxShadow, 'none');
    assert.equal(res.phaseASnap.pillOutlineStyle, 'none');
    assert.equal(res.phaseASnap.pillOutlineWidth, '0px');
    assert.equal(res.phaseASnap.pillAnimationName, 'ag-hs-search-pill-pop-a');
    assert.equal(res.phaseASnap.pillAnimationDuration, '0.62s');
    assert.notEqual(
      res.phaseASnap.pillBorderColor,
      res.restingBorderColor,
      'Pill border-color at t≈110ms must animate toward accent color'
    );

    const phaseALayers = splitBoxShadowLayers(res.phaseASnap.pillBoxShadow);
    assert.ok(
      phaseALayers.length >= 1,
      `Expected active inset boxShadow layers at t≈110ms, got: ${res.phaseASnap.pillBoxShadow}`
    );
    for (const layer of phaseALayers) {
      assert.match(
        layer,
        /\binset\b/i,
        `Every box-shadow layer on .pill-wrap must be strictly inset (zero outward spread): ${layer}`
      );
    }

    assert.equal(res.phaseBSnap.pillAttr, 'b', 'Immediate re-click must flip phase to b');
    assert.equal(res.phaseBSnap.pillAnimationName, 'ag-hs-search-pill-pop-b');
    assert.equal(res.phaseBSnap.pillOutlineStyle, 'none');
    assert.equal(res.phaseBSnap.inputOutlineStyle, 'none');
    assert.equal(res.phaseBSnap.inputBoxShadow, 'none');
    const phaseBLayers = splitBoxShadowLayers(res.phaseBSnap.pillBoxShadow);
    assert.ok(phaseBLayers.length >= 1);
    for (const layer of phaseBLayers) {
      assert.match(layer, /\binset\b/i);
    }

    assert.equal(
      res.afterCleanupSnap.inputGuidedAttr,
      null,
      'data-ag-hs-search-guided must be removed after 720ms'
    );
    assert.equal(
      res.afterCleanupSnap.pillAttr,
      null,
      'data-ag-hs-search-guided-pill must be removed after 720ms'
    );
    assert.equal(res.afterCleanupSnap.pillAnimationName, 'none');
    assert.equal(res.afterCleanupSnap.pillBoxShadow, 'none');
    assert.equal(res.afterCleanupSnap.pillOutlineStyle, 'none');
    assert.equal(res.afterCleanupSnap.inputBoxShadow, 'none');
    assert.equal(res.afterCleanupSnap.inputOutlineStyle, 'none');

    assert.equal(res.afterCtrlFSnap.pillAttr, 'a');
    assert.equal(res.afterCtrlFSnap.pillAnimationName, 'ag-hs-search-pill-pop-a');
    assert.equal(res.afterCtrlFSnap.inputGuidedAttr, 'true');

    t.diagnostic(
      `W96_LAYOUT_A_EVIDENCE=${JSON.stringify({
        browserExe: meta.browserExe,
        restingBorderColor: res.restingBorderColor,
        phaseA: res.phaseASnap,
        phaseB: res.phaseBSnap,
        afterCleanup: res.afterCleanupSnap,
        afterCtrlF: res.afterCtrlFSnap
      })}`
    );
  });
});

test('W96-S2-2 (Headless Chromium CDP — Layout B & prefers-reduced-motion): Direct rounded input receives inset pop motion + reduced-motion fallback keeps zero outline and zero outward spread', async (t) => {
  const layoutBMarkup = `<div class="host-search-wrap"><input type="text" data-testid="settings-search-input" data-settings-search="true" placeholder="Search settings" /></div>`;
  const layoutBCss = `
    [data-testid="settings-search-input"] {
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--background);
      color: var(--foreground);
    }
  `;
  const layoutBHtml = buildSettingsHostHtml(layoutBMarkup, layoutBCss);

  await withChromiumPage(t, buildLiveRendererRoutes(layoutBHtml), async (cdp) => {
    const normalMotion = await cdp.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(120);
      document.getElementById('ag-cm-host-settings-nav').click();
      await wait(120);

      const hostPage = document.getElementById('ag-cm-host-settings-page');
      const sr = hostPage.shadowRoot;
      const guideBtn = sr.getElementById('ag-ns-btn-focus-host-search');
      const wrap = document.querySelector('.host-search-wrap');
      const hostSearchInp = document.querySelector('[data-testid="settings-search-input"]');

      const resolvedIsSelf = window.resolveHostSearchGuidedPillTarget(hostSearchInp) === hostSearchInp;
      guideBtn.click();
      await wait(110);
      const csA = getComputedStyle(hostSearchInp);
      const snapA = {
        resolvedIsSelf,
        wrapPillAttr: wrap.getAttribute('data-ag-hs-search-guided-pill'),
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided'),
        inputPillAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided-pill'),
        outlineStyle: csA.outlineStyle,
        outlineWidth: csA.outlineWidth,
        animationName: csA.animationName,
        borderColor: csA.borderTopColor,
        boxShadow: csA.boxShadow
      };

      guideBtn.click();
      await wait(110);
      const csB = getComputedStyle(hostSearchInp);
      const snapB = {
        inputPillAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided-pill'),
        animationName: csB.animationName,
        outlineStyle: csB.outlineStyle,
        boxShadow: csB.boxShadow
      };

      await wait(720);
      const csDone = getComputedStyle(hostSearchInp);
      const snapDone = {
        inputGuidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided'),
        inputPillAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided-pill'),
        animationName: csDone.animationName,
        boxShadow: csDone.boxShadow,
        outlineStyle: csDone.outlineStyle
      };

      return { snapA, snapB, snapDone };
    })()`);

    assert.equal(normalMotion.snapA.resolvedIsSelf, true);
    assert.equal(normalMotion.snapA.wrapPillAttr, null);
    assert.equal(normalMotion.snapA.inputGuidedAttr, 'true');
    assert.equal(normalMotion.snapA.inputPillAttr, 'a');
    assert.equal(normalMotion.snapA.outlineStyle, 'none');
    assert.equal(normalMotion.snapA.outlineWidth, '0px');
    assert.equal(normalMotion.snapA.animationName, 'ag-hs-search-pill-pop-a');
    const layersA = splitBoxShadowLayers(normalMotion.snapA.boxShadow);
    assert.ok(layersA.length >= 1);
    for (const layer of layersA) {
      assert.match(layer, /\binset\b/i);
    }

    assert.equal(normalMotion.snapB.inputPillAttr, 'b');
    assert.equal(normalMotion.snapB.animationName, 'ag-hs-search-pill-pop-b');
    assert.equal(normalMotion.snapB.outlineStyle, 'none');

    assert.equal(normalMotion.snapDone.inputGuidedAttr, null);
    assert.equal(normalMotion.snapDone.inputPillAttr, null);
    assert.equal(normalMotion.snapDone.animationName, 'none');
    assert.equal(normalMotion.snapDone.boxShadow, 'none');

    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
    });

    const reducedMotion = await cdp.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const hostPage = document.getElementById('ag-cm-host-settings-page');
      const guideBtn = hostPage.shadowRoot.getElementById('ag-ns-btn-focus-host-search');
      const hostSearchInp = document.querySelector('[data-testid="settings-search-input"]');
      guideBtn.click();
      await wait(60);
      const cs = getComputedStyle(hostSearchInp);
      return {
        inputPillAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided-pill'),
        animationName: cs.animationName,
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
        borderColor: cs.borderTopColor,
        boxShadow: cs.boxShadow
      };
    })()`);

    assert.equal(reducedMotion.inputPillAttr, 'a');
    assert.equal(reducedMotion.animationName, 'none');
    assert.equal(reducedMotion.outlineStyle, 'none');
    assert.equal(reducedMotion.outlineWidth, '0px');
    assert.equal(reducedMotion.borderColor, 'rgb(119, 72, 207)');
    const reducedLayers = splitBoxShadowLayers(reducedMotion.boxShadow);
    assert.equal(reducedLayers.length, 1);
    assert.match(reducedLayers[0], /\binset\b/i);

    t.diagnostic(
      `W96_LAYOUT_B_EVIDENCE=${JSON.stringify({
        normalMotion,
        reducedMotion
      })}`
    );
  });
});
