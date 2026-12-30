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
const { auditUiThemeTokens, auditUiThemeDiff } = require('../scripts/check-ui-theme-tokens.js');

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
    '\nwindow.__I667_T__ = (k, v) => tForLang("zh-CN", k, v);\n' +
    'window.__I667_APPLY_I18N__ = (root) => {\n' +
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue667-e2e-'));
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
window.matchPluginSettingsSearch = window.AGContextSettingsUI.matchPluginSettingsSearch;`
    ),
    '/host-settings.js': wrapGlobalExport('src/renderer/host-settings.js')
  };
}

test('Issue667-0: Lexical zero-comment, Object.hasOwn, 32-locale parity, and UI theme token gate', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const allowedCommentLineRe =
    /^(?:\/\/\s*@ag-ide-exclude-(?:start|end):|\/\/\s*===\s*(?:BEGIN|END)\s+FSP_PROTO_I18N\s*===|\/\*\s*@INSERT_PANEL_LOCALES\s*\*\/)$/;
  const filterAllowedComments = (list) =>
    list.filter((item) => !allowedCommentLineRe.test(String(item?.text || '').trim()));

  const strictFiles = [
    'src/renderer/host-settings.js',
    'src/renderer/i18n.js',
    'tests/meter-issue667-smooth-blur-slider-and-settings-search.test.js'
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

  const csuSrc = readRepoFile('src/renderer/context-settings-ui.js');
  assert.deepEqual(
    filterAllowedComments(scanOrdinaryCommentsLexical(csuSrc)),
    [],
    'src/renderer/context-settings-ui.js must contain zero ordinary JS comments'
  );
  assert.equal(
    /\.hasOwnProperty\s*\(/.test(csuSrc),
    false,
    'src/renderer/context-settings-ui.js must use Object.hasOwn'
  );

  const newKeys = ['ns.viewFilter.useHostSearch', 'ns.viewFilter.searchResultsTitle'];
  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  for (const key of newKeys) {
    assert.ok(i18nSrc.includes(`'${key}':`), `Missing ${key} in src/renderer/i18n.js`);
  }

  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const localeFiles = fs
    .readdirSync(localesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  assert.equal(localeFiles.length, 29, 'Expected 29 extra locale files');

  const nonLatinChecks = {
    ar: /[\u0600-\u06ff]/,
    bn: /[\u0980-\u09ff]/,
    hi: /[\u0900-\u097f]/,
    ja: /[\u3040-\u30ff\u4e00-\u9fff]/,
    kk: /[\u0400-\u04ff]/,
    ko: /[\uac00-\ud7af]/,
    ru: /[\u0400-\u04ff]/,
    si: /[\u0d80-\u0dff]/,
    th: /[\u0e00-\u0e7f]/,
    uk: /[\u0400-\u04ff]/
  };

  for (const lf of localeFiles) {
    const code = lf.slice(0, -5);
    const dict = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    for (const key of newKeys) {
      assert.ok(
        Object.hasOwn(dict, key) && typeof dict[key] === 'string' && dict[key].trim().length > 0,
        `${lf} must define non-empty ${key}`
      );
      if (Object.hasOwn(nonLatinChecks, code)) {
        assert.match(dict[key], nonLatinChecks[code], `${lf} ${key} must use native script`);
      }
    }
  }

  const packed = JSON.parse(readRepoFile('i18n/panel-locales-packed.json'));
  const packedKeys = JSON.parse(packed.keysJson || '[]');
  for (const key of newKeys) {
    assert.ok(packedKeys.includes(key), `i18n/panel-locales-packed.json must include ${key}`);
  }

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

test('Issue667-1 (Headless Chromium CDP): Subpixel 24px smooth drag on blur & tone sliders, zero mid-drag clobbering, zero mid-drag persist, single commit on release', async (t) => {
  const pageHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root {
    --ag-host-bg: #161618;
    --ag-host-fg: #f4f4f6;
    --ag-host-fg-secondary: #a1a1aa;
    --ag-host-border: rgba(255, 255, 255, 0.12);
    --ag-host-control-border: rgba(255, 255, 255, 0.18);
    --ag-host-accent: #7748cf;
    --ag-host-accent-border: rgba(119, 72, 207, 0.65);
    --ag-panel-inset: rgba(255, 255, 255, 0.05);
    --ag-panel-row-bg: rgba(255, 255, 255, 0.06);
    --ag-panel-card: #1d1d21;
  }
  body { margin: 0; padding: 20px; background: #121214; color: #f4f4f6; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  #mount-host { width: 920px; height: 760px; overflow: auto; }
</style>
</head>
<body>
  <div id="mount-host"></div>
  <script src="/i18n.js"></script>
  <script src="/ui-feedback.js"></script>
  <script src="/typing-prediction-fx.js"></script>
  <script src="/dynamic-bg.js"></script>
  <script src="/config-backup-sync-ui.js"></script>
  <script src="/quick-issue-pr-portal.js"></script>
  <script src="/star-founder-badge.js"></script>
  <script src="/context-settings-ui.js"></script>
  <script>
    (function () {
      const host = document.getElementById('mount-host');
      const sr = host.attachShadow({ mode: 'open' });
      const styleUi = document.createElement('style');
      styleUi.textContent = window.AG_UI_FEEDBACK_CSS || '';
      const styleNs = document.createElement('style');
      styleNs.textContent = window.AGContextSettingsUI.buildNativeSettingsPageCss({ scope: 'settings', includeUiFeedback: true });
      const wrap = document.createElement('div');
      wrap.innerHTML = window.AGContextSettingsUI.buildNativeSettingsPageHtml();
      sr.appendChild(styleNs);
      sr.appendChild(styleUi);
      while (wrap.firstChild) sr.appendChild(wrap.firstChild);

      window.__i667OnChangeCalls = [];
      window.__i667OnActionCalls = [];
      window.__i667ApiSaveCalls = [];
      window.__i667PreviewEvents = [];
      window.__i667StorageWrites = [];

      const origSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (String(k).startsWith('ag_question_nav_capsule_')) {
          window.__i667StorageWrites.push({ key: String(k), value: String(v) });
        }
        return origSetItem.call(this, k, v);
      };

      window.contextMeterAPI = {
        saveSettings: async (payload) => {
          window.__i667ApiSaveCalls.push(payload);
          return { ok: true };
        }
      };

      window.addEventListener('ag:question-nav-capsule-appearance', (ev) => {
        window.__i667PreviewEvents.push(ev.detail);
      });

      window.AGContextSettingsUI.initContextSettingsUI(sr, {
        t: window.__I667_T__,
        onChange: (key, value, meta) => {
          window.__i667OnChangeCalls.push({ key, value, eventType: meta?.eventType || '' });
        },
        onAction: (name, payload) => {
          window.__i667OnActionCalls.push({ name, payload });
        }
      });
      if (typeof window.enhanceRangeSliders === 'function') {
        window.enhanceRangeSliders(sr);
      }
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', subpage: 'views' });
      window.AGContextSettingsUI.renderContextSettingsUI(sr, {
        t: window.__I667_T__,
        settings: {
          desktopUiTogglesAvailable: true,
          questionNavCapsuleAvailable: true,
          questionNavCapsuleEnabled: true,
          questionNavCapsuleStyle: 'full',
          questionNavCapsuleBlur: 10,
          questionNavCapsuleTone: 0
        },
        status: {}
      });
      window.__i667Shadow = sr;
    })();
  </script>
</body>
</html>`;

  await withChromiumPage(t, buildLiveRendererRoutes(pageHtml), async (cdp) => {
    const metrics = await cdp.evaluate(`(async () => {
      const sr = window.__i667Shadow;
      const blurInp = sr.getElementById('ag-ns-range-questionNavCapsuleBlur');
      const blurVal = sr.getElementById('ag-ns-val-questionNavCapsuleBlur');
      const toneInp = sr.getElementById('ag-ns-range-questionNavCapsuleTone');
      const toneVal = sr.getElementById('ag-ns-val-questionNavCapsuleTone');

      blurInp.scrollIntoView({ block: 'center', behavior: 'instant' });
      const blurRect = blurInp.getBoundingClientRect();
      const toneRect = toneInp.getBoundingClientRect();
      const blurCs = getComputedStyle(blurInp);
      const toneCs = getComputedStyle(toneInp);

      window.__i667OnChangeCalls.length = 0;
      window.__i667OnActionCalls.length = 0;
      window.__i667ApiSaveCalls.length = 0;
      window.__i667PreviewEvents.length = 0;
      window.__i667StorageWrites.length = 0;

      blurInp.focus();
      blurInp.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
      const blurSteps = ['4.3', '6.7', '8.2', '9.4', '10.6', '11.3', '12.8', '13.9', '14.5', '15.7', '16.4', '17.6'];
      let midDragValueAfterRender = '';
      let midDragDraggingAttr = '';
      let midDragFillPct = '';
      let midDragLabelAt128 = '';
      for (const stepVal of blurSteps) {
        blurInp.value = stepVal;
        blurInp.dispatchEvent(new Event('input', { bubbles: true }));
        if (stepVal === '12.8') {
          window.AGContextSettingsUI.renderContextSettingsUI(sr, {
            t: window.__I667_T__,
            settings: {
              desktopUiTogglesAvailable: true,
              questionNavCapsuleAvailable: true,
              questionNavCapsuleEnabled: true,
              questionNavCapsuleStyle: 'full',
              questionNavCapsuleBlur: 10,
              questionNavCapsuleTone: 0
            },
            status: {}
          });
          midDragValueAfterRender = blurInp.value;
          midDragDraggingAttr = blurInp.getAttribute('data-ag-range-dragging') || '';
          midDragFillPct = blurInp.style.getPropertyValue('--ag-range-pct').trim();
          midDragLabelAt128 = blurVal.textContent;
        }
      }

      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 170));
      const blurPreReleaseOnChangeCount = window.__i667OnChangeCalls.length;
      const blurPreReleaseApiSaveCount = window.__i667ApiSaveCalls.length;
      const blurPreReleaseStorageWrites = window.__i667StorageWrites.length;
      const blurPreReleasePreviewCount = window.__i667PreviewEvents.length;

      blurInp.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
      blurInp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 170));

      const blurPostRelease = {
        value: blurInp.value,
        label: blurVal.textContent,
        draggingAttr: blurInp.getAttribute('data-ag-range-dragging'),
        onChangeCount: window.__i667OnChangeCalls.length,
        onChangeLast: window.__i667OnChangeCalls.at(-1) || null,
        apiSaveCount: window.__i667ApiSaveCalls.length,
        storageLast: window.__i667StorageWrites.at(-1) || null,
        lsValue: localStorage.getItem('ag_question_nav_capsule_blur')
      };

      window.__i667OnChangeCalls.length = 0;
      window.__i667ApiSaveCalls.length = 0;
      window.__i667StorageWrites.length = 0;
      window.__i667PreviewEvents.length = 0;

      toneInp.focus();
      toneInp.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 2 }));
      const toneSteps = ['-12.4', '-9.1', '-6.8', '-3.2', '0.4', '3.3', '6.9', '9.5', '11.7', '12.6', '13.8', '14.4'];
      let toneMidDragValueAfterRender = '';
      for (const stepVal of toneSteps) {
        toneInp.value = stepVal;
        toneInp.dispatchEvent(new Event('input', { bubbles: true }));
        if (stepVal === '11.7') {
          window.AGContextSettingsUI.renderContextSettingsUI(sr, {
            t: window.__I667_T__,
            settings: {
              desktopUiTogglesAvailable: true,
              questionNavCapsuleAvailable: true,
              questionNavCapsuleEnabled: true,
              questionNavCapsuleStyle: 'full',
              questionNavCapsuleBlur: 18,
              questionNavCapsuleTone: 0
            },
            status: {}
          });
          toneMidDragValueAfterRender = toneInp.value;
        }
      }
      await new Promise((r) => setTimeout(r, 170));
      const tonePreReleaseOnChangeCount = window.__i667OnChangeCalls.length;
      const tonePreReleaseApiSaveCount = window.__i667ApiSaveCalls.length;
      const tonePreReleaseStorageWrites = window.__i667StorageWrites.length;

      toneInp.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 2 }));
      toneInp.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 170));

      const tonePostRelease = {
        value: toneInp.value,
        label: toneVal.textContent,
        draggingAttr: toneInp.getAttribute('data-ag-range-dragging'),
        onChangeCount: window.__i667OnChangeCalls.length,
        onChangeLast: window.__i667OnChangeCalls.at(-1) || null,
        apiSaveCount: window.__i667ApiSaveCalls.length,
        lsValue: localStorage.getItem('ag_question_nav_capsule_tone')
      };

      return {
        blurStep: blurInp.getAttribute('step'),
        toneStep: toneInp.getAttribute('step'),
        blurHeightPx: Number(blurRect.height.toFixed(1)),
        toneHeightPx: Number(toneRect.height.toFixed(1)),
        blurTouchAction: blurCs.touchAction,
        toneTouchAction: toneCs.touchAction,
        blurTrackCenterY: Number((blurRect.top + blurRect.height / 2).toFixed(1)),
        blurTrackLeft: Number(blurRect.left.toFixed(1)),
        blurTrackWidth: Number(blurRect.width.toFixed(1)),
        midDragValueAfterRender,
        midDragDraggingAttr,
        midDragFillPct,
        midDragLabelAt128,
        blurPreReleaseOnChangeCount,
        blurPreReleaseApiSaveCount,
        blurPreReleaseStorageWrites,
        blurPreReleasePreviewCount,
        blurPostRelease,
        toneMidDragValueAfterRender,
        tonePreReleaseOnChangeCount,
        tonePreReleaseApiSaveCount,
        tonePreReleaseStorageWrites,
        tonePostRelease
      };
    })()`);

    assert.equal(metrics.blurStep, '0.1', 'Blur slider must use step="0.1"');
    assert.equal(metrics.toneStep, '0.1', 'Tone slider must use step="0.1"');
    assert.ok(
      metrics.blurHeightPx >= 22,
      `Blur slider hit height must be >= 22px (got ${metrics.blurHeightPx})`
    );
    assert.ok(
      metrics.toneHeightPx >= 22,
      `Tone slider hit height must be >= 22px (got ${metrics.toneHeightPx})`
    );
    assert.equal(metrics.blurTouchAction, 'none');
    assert.equal(metrics.toneTouchAction, 'none');

    assert.equal(
      metrics.midDragValueAfterRender,
      '12.8',
      'Mid-drag blur value must stay fractional and resist renderContextSettingsUI clobbering'
    );
    assert.equal(metrics.midDragDraggingAttr, 'true');
    const expectedPct = (12.8 / 24) * 100;
    assert.ok(
      Math.abs(Number.parseFloat(metrics.midDragFillPct) - expectedPct) < 0.1,
      `Mid-drag --ag-range-pct must match fractional 12.8 (~${expectedPct.toFixed(2)}%, got ${metrics.midDragFillPct})`
    );
    assert.equal(metrics.midDragLabelAt128, '13px');
    assert.equal(
      metrics.blurPreReleaseOnChangeCount,
      0,
      'Zero persistence calls during active blur drag'
    );
    assert.equal(
      metrics.blurPreReleaseApiSaveCount,
      0,
      'Zero direct saveSettings IPC calls during drag'
    );
    assert.equal(metrics.blurPreReleaseStorageWrites, 0, 'Zero localStorage writes during drag');
    assert.ok(
      metrics.blurPreReleasePreviewCount >= 1 && metrics.blurPreReleasePreviewCount <= 3,
      `rAF coalesced preview events during synchronous 12-step drag must be coalesced (got ${metrics.blurPreReleasePreviewCount})`
    );
    assert.equal(
      metrics.blurPostRelease.value,
      '18',
      'Blur value snaps cleanly to integer on release'
    );
    assert.equal(metrics.blurPostRelease.label, '18px');
    assert.equal(metrics.blurPostRelease.draggingAttr, null);
    assert.equal(
      metrics.blurPostRelease.onChangeCount,
      1,
      'Must commit via onChange exactly once on release (pointerup + change)'
    );
    assert.equal(metrics.blurPostRelease.onChangeLast?.key, 'questionNavCapsuleBlur');
    assert.equal(metrics.blurPostRelease.onChangeLast?.value, 18);
    assert.equal(
      metrics.blurPostRelease.apiSaveCount,
      0,
      'Must not double-save via contextMeterAPI.saveSettings when onChange already handled persistence'
    );
    assert.equal(metrics.blurPostRelease.lsValue, '18');

    assert.equal(
      metrics.toneMidDragValueAfterRender,
      '11.7',
      'Mid-drag tone value must stay fractional and resist renderContextSettingsUI clobbering'
    );
    assert.equal(
      metrics.tonePreReleaseOnChangeCount,
      0,
      'Zero persistence calls during active tone drag'
    );
    assert.equal(metrics.tonePreReleaseApiSaveCount, 0);
    assert.equal(metrics.tonePreReleaseStorageWrites, 0);
    assert.equal(metrics.tonePostRelease.value, '14');
    assert.equal(metrics.tonePostRelease.label, '+14');
    assert.equal(metrics.tonePostRelease.onChangeCount, 1);
    assert.equal(metrics.tonePostRelease.onChangeLast?.value, 14);
    assert.equal(metrics.tonePostRelease.apiSaveCount, 0);
    assert.equal(metrics.tonePostRelease.lsValue, '14');

    const cdpTrackRect = await cdp.evaluate(`(() => {
      window.__i667OnChangeCalls.length = 0;
      window.__i667ApiSaveCalls.length = 0;
      window.__i667CdpMidValues = [];
      const sr = window.__i667Shadow;
      const blurInp = sr.getElementById('ag-ns-range-questionNavCapsuleBlur');
      blurInp.scrollIntoView({ block: 'center', behavior: 'instant' });
      blurInp.addEventListener('input', () => {
        window.__i667CdpMidValues.push({
          val: blurInp.value,
          dragging: blurInp.getAttribute('data-ag-range-dragging') === 'true'
        });
      });
      const r = blurInp.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    })()`);

    const y = cdpTrackRect.top + cdpTrackRect.height / 2;
    const xStart = cdpTrackRect.left + cdpTrackRect.width * 0.2;
    const xEnd = cdpTrackRect.left + cdpTrackRect.width * 0.85;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: xStart,
      y,
      button: 'left',
      clickCount: 1
    });
    for (let step = 1; step <= 12; step += 1) {
      const x = xStart + ((xEnd - xStart) * step) / 12;
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1
      });
    }
    const cdpMidPersistCount = await cdp.evaluate(`window.__i667OnChangeCalls.length`);
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: xEnd,
      y,
      button: 'left',
      clickCount: 1
    });
    await new Promise((r) => setTimeout(r, 80));
    const cdpDragResult = await cdp.evaluate(`({
      midValues: window.__i667CdpMidValues,
      onChangeCount: window.__i667OnChangeCalls.length,
      apiSaveCount: window.__i667ApiSaveCalls.length,
      finalVal: window.__i667Shadow.getElementById('ag-ns-range-questionNavCapsuleBlur').value
    })`);

    assert.equal(
      cdpMidPersistCount,
      0,
      'Real CDP mouse drag must emit 0 persists before mouseReleased'
    );
    assert.ok(
      cdpDragResult.midValues.length >= 4,
      'Real CDP mouse drag must emit continuous input events'
    );
    assert.ok(
      cdpDragResult.midValues.some((entry) => entry.val.includes('.')),
      `Real CDP mouse drag must produce subpixel fractional intermediate values (got ${JSON.stringify(cdpDragResult.midValues)})`
    );
    assert.ok(
      cdpDragResult.midValues.every((entry) => entry.dragging === true),
      'Every intermediate CDP input event must observe data-ag-range-dragging="true"'
    );
    assert.equal(
      cdpDragResult.onChangeCount,
      1,
      'Real CDP drag must commit exactly once on mouseReleased'
    );
    assert.equal(
      cdpDragResult.apiSaveCount,
      0,
      'Real CDP drag must not double-save via contextMeterAPI'
    );
    assert.equal(
      String(Math.round(Number(cdpDragResult.finalVal))),
      cdpDragResult.finalVal,
      'Final value after CDP release must snap cleanly to integer'
    );
    t.diagnostic(
      `ISSUE667_SLIDER_METRICS=${JSON.stringify({
        blurStep: metrics.blurStep,
        toneStep: metrics.toneStep,
        blurHeightPx: metrics.blurHeightPx,
        toneHeightPx: metrics.toneHeightPx,
        midDragValueAfterRender: metrics.midDragValueAfterRender,
        midDragFillPct: metrics.midDragFillPct,
        blurPreReleaseOnChangeCount: metrics.blurPreReleaseOnChangeCount,
        blurPreReleaseApiSaveCount: metrics.blurPreReleaseApiSaveCount,
        blurPreReleaseStorageWrites: metrics.blurPreReleaseStorageWrites,
        blurPreReleasePreviewCount: metrics.blurPreReleasePreviewCount,
        blurPostReleaseOnChangeCount: metrics.blurPostRelease.onChangeCount,
        blurPostReleaseFinalVal: metrics.blurPostRelease.value,
        toneMidDragValueAfterRender: metrics.toneMidDragValueAfterRender,
        tonePostReleaseOnChangeCount: metrics.tonePostRelease.onChangeCount,
        tonePostReleaseFinalVal: metrics.tonePostRelease.value,
        cdpDragMidEvents: cdpDragResult.midValues.length,
        cdpDragMidPersistCount: cdpMidPersistCount,
        cdpDragReleasePersistCount: cdpDragResult.onChangeCount,
        cdpDragFinalVal: cdpDragResult.finalVal
      })}`
    );
  });
});

test('Issue667-2 (Headless Chromium E2E): Mode A host client search guide & jump + Mode B standalone cross-tab search & hidden native cancel button', async (t) => {
  const modeAHtml = `<!DOCTYPE html>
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
    --ag-host-control-border: #3a3a40;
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
    width: 240px;
    flex: 0 0 240px;
    background: var(--secondary);
    border-right: 1px solid var(--border);
    padding: 12px 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  [data-testid="settings-search-input"] {
    width: 100%;
    height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--background);
    color: var(--foreground);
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
</style>
</head>
<body>
  <div id="host-settings-dialog" class="settings-modal-container" role="dialog" aria-label="Settings">
    <div class="relative flex w-full h-full">
      <aside data-testid="settings-sidebar">
        <div class="host-search-wrap">
          <input type="text" data-testid="settings-search-input" data-settings-search="true" placeholder="Search settings" />
        </div>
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
        t: window.__I667_T__,
        applyStaticTranslations: window.__I667_APPLY_I18N__,
        getSnapshot: () => ({
          lang: 'zh-CN',
          inlineMediaAvailable: true,
          desktopUiTogglesAvailable: true,
          questionNavCapsuleAvailable: true
        }),
        getNativeSettingsSnapshot: () => ({
          t: window.__I667_T__,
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
      window.__i667HostCtrl = ctrl;
    })();
  </script>
</body>
</html>`;

  await withChromiumPage(t, buildLiveRendererRoutes(modeAHtml), async (cdp) => {
    const modeARes = await cdp.evaluate(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(120);
      const navBtn = document.getElementById('ag-cm-host-settings-nav');
      navBtn.click();
      await wait(120);

      const hostPage = document.getElementById('ag-cm-host-settings-page');
      const sr = hostPage.shadowRoot;
      const rootEl = sr.getElementById('ag-ns-root');
      const filterWrap = sr.querySelector('.ag-ns-filter-search-wrap');
      const guideBtn = sr.getElementById('ag-ns-btn-focus-host-search');
      const hostSearchInp = document.querySelector('[data-testid="settings-search-input"]');

      const beforeClick = {
        hostSearchAvailable: rootEl.getAttribute('data-ag-ns-host-search-available'),
        filterWrapDisplay: getComputedStyle(filterWrap).display,
        guideBtnHidden: guideBtn.hidden,
        guideBtnDisplay: getComputedStyle(guideBtn).display,
        guideBtnHeight: Number(guideBtn.getBoundingClientRect().height.toFixed(1)),
        guideBtnText: guideBtn.textContent.trim()
      };

      guideBtn.click();
      const afterGuideClick = {
        activeIsHostSearch: document.activeElement === hostSearchInp,
        guidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided')
      };

      hostSearchInp.blur();
      hostSearchInp.removeAttribute('data-ag-hs-search-guided');
      sr.getElementById('ag-ns-flat-tab-panel').focus();
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
      const afterCtrlF = {
        activeIsHostSearch: document.activeElement === hostSearchInp,
        guidedAttr: hostSearchInp.getAttribute('data-ag-hs-search-guided')
      };

      hostSearchInp.value = '毛玻璃';
      hostSearchInp.dispatchEvent(new Event('input', { bubbles: true }));
      await wait(120);

      const blurResultItem = document.querySelector('li[data-ag-search-id="cvSession.questionNavCapsuleBlur"]');
      const hasBlurResult = Boolean(blurResultItem);
      if (blurResultItem) {
        blurResultItem.click();
      }
      await wait(180);

      const blurRow = sr.getElementById('ag-ns-row-question-nav-capsule-blur');
      const qnSec = sr.getElementById('ag-ns-sec-question-nav');
      return {
        beforeClick,
        afterGuideClick,
        afterCtrlF,
        hasBlurResult,
        activeTabAfterJump: rootEl.getAttribute('data-ag-ns-flat-active'),
        qnSecHidden: qnSec ? qnSec.hidden : null,
        blurRowDisplay: blurRow ? getComputedStyle(blurRow).display : null,
        blurRowHeight: blurRow ? Number(blurRow.getBoundingClientRect().height.toFixed(1)) : 0
      };
    })()`);

    assert.equal(modeARes.beforeClick.hostSearchAvailable, 'true');
    assert.equal(modeARes.beforeClick.filterWrapDisplay, 'none');
    assert.equal(modeARes.beforeClick.guideBtnHidden, false);
    assert.notEqual(modeARes.beforeClick.guideBtnDisplay, 'none');
    assert.ok(modeARes.beforeClick.guideBtnHeight >= 28);
    assert.ok(modeARes.beforeClick.guideBtnText.length > 0);
    assert.equal(modeARes.afterGuideClick.activeIsHostSearch, true);
    assert.equal(modeARes.afterGuideClick.guidedAttr, 'true');
    assert.equal(modeARes.afterCtrlF.activeIsHostSearch, true);
    assert.equal(modeARes.afterCtrlF.guidedAttr, 'true');
    assert.equal(
      modeARes.hasBlurResult,
      true,
      'Host search for 毛玻璃 must surface cvSession.questionNavCapsuleBlur'
    );
    assert.equal(modeARes.activeTabAfterJump, 'views');
    assert.equal(modeARes.qnSecHidden, false);
    assert.notEqual(modeARes.blurRowDisplay, 'none');
    assert.ok(modeARes.blurRowHeight > 20);
    t.diagnostic(
      `ISSUE667_SEARCH_MODE_A_METRICS=${JSON.stringify({
        hostSearchAvailable: modeARes.beforeClick.hostSearchAvailable,
        filterWrapDisplay: modeARes.beforeClick.filterWrapDisplay,
        guideBtnDisplay: modeARes.beforeClick.guideBtnDisplay,
        guideBtnHeight: modeARes.beforeClick.guideBtnHeight,
        activeIsHostSearchAfterClick: modeARes.afterGuideClick.activeIsHostSearch,
        guidedAttrAfterClick: modeARes.afterGuideClick.guidedAttr,
        activeIsHostSearchAfterCtrlF: modeARes.afterCtrlF.activeIsHostSearch,
        hasBlurResult: modeARes.hasBlurResult,
        activeTabAfterJump: modeARes.activeTabAfterJump,
        blurRowHeight: modeARes.blurRowHeight
      })}`
    );
  });

  const modeBHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root {
    --ag-host-bg: #161618;
    --ag-host-fg: #f4f4f6;
    --ag-host-fg-secondary: #a1a1aa;
    --ag-host-border: rgba(255, 255, 255, 0.12);
    --ag-host-control-border: rgba(255, 255, 255, 0.18);
    --ag-host-accent: #7748cf;
    --ag-host-accent-border: rgba(119, 72, 207, 0.65);
    --ag-panel-inset: rgba(255, 255, 255, 0.05);
    --ag-panel-row-bg: rgba(255, 255, 255, 0.06);
    --ag-panel-card: #1d1d21;
  }
  body { margin: 0; padding: 20px; background: #121214; color: #f4f4f6; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  #standalone-host { width: 920px; height: 760px; overflow: auto; }
</style>
</head>
<body>
  <div id="standalone-host"></div>
  <script src="/i18n.js"></script>
  <script src="/ui-feedback.js"></script>
  <script src="/typing-prediction-fx.js"></script>
  <script src="/dynamic-bg.js"></script>
  <script src="/config-backup-sync-ui.js"></script>
  <script src="/quick-issue-pr-portal.js"></script>
  <script src="/star-founder-badge.js"></script>
  <script src="/context-settings-ui.js"></script>
  <script>
    (function () {
      const host = document.getElementById('standalone-host');
      const sr = host.attachShadow({ mode: 'open' });
      const styleNs = document.createElement('style');
      styleNs.textContent = window.AGContextSettingsUI.buildNativeSettingsPageCss({ scope: 'settings', includeUiFeedback: true });
      const wrap = document.createElement('div');
      wrap.innerHTML = window.AGContextSettingsUI.buildNativeSettingsPageHtml();
      sr.appendChild(styleNs);
      while (wrap.firstChild) sr.appendChild(wrap.firstChild);
      window.__I667_APPLY_I18N__(sr);
      window.AGContextSettingsUI.initContextSettingsUI(sr, { t: window.__I667_T__ });
      window.AGContextSettingsUI.setContextSettingsView(sr, { view: 'flat', subpage: 'panel' });
      window.AGContextSettingsUI.renderContextSettingsUI(sr, {
        t: window.__I667_T__,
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
      });
      window.__i667StandaloneShadow = sr;
    })();
  </script>
</body>
</html>`;

  await withChromiumPage(t, buildLiveRendererRoutes(modeBHtml), async (cdp) => {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('DOM.getDocument', { depth: 1, pierce: true });
    const evalInput = await cdp.send('Runtime.evaluate', {
      expression: `window.__i667StandaloneShadow.getElementById('ag-ns-filter-search')`,
      returnByValue: false
    });
    const reqNode = await cdp.send('DOM.requestNode', { objectId: evalInput.result.objectId });
    const described = await cdp.send('DOM.describeNode', {
      nodeId: reqNode.nodeId,
      depth: -1,
      pierce: true
    });
    const findCancelNode = (node) => {
      if (!node || typeof node !== 'object') return null;
      const attrs = Array.isArray(node.attributes) ? node.attributes : [];
      for (let i = 0; i < attrs.length; i += 2) {
        if (attrs[i] === 'pseudo' && attrs[i + 1] === '-webkit-search-cancel-button') {
          return node;
        }
      }
      for (const list of [node.shadowRoots, node.children, node.pseudoElements]) {
        if (!Array.isArray(list)) continue;
        for (const ch of list) {
          const hit = findCancelNode(ch);
          if (hit) return hit;
        }
      }
      return null;
    };
    const cancelShadowNode = findCancelNode(described.node);
    let cancelComputedDisplay = null;
    if (cancelShadowNode) {
      const pushed = await cdp.send('DOM.pushNodesByBackendIdsToFrontend', {
        backendNodeIds: [cancelShadowNode.backendNodeId]
      });
      const cancelNodeId = pushed.nodeIds[0];
      const csRes = await cdp.send('CSS.getComputedStyleForNode', { nodeId: cancelNodeId });
      const dispProp = (csRes.computedStyle || []).find((p) => p.name === 'display');
      cancelComputedDisplay = dispProp ? dispProp.value : null;
    }

    const modeBRes = await cdp.evaluate(`(() => {
      const sr = window.__i667StandaloneShadow;
      const rootEl = sr.getElementById('ag-ns-root');
      const filterWrap = sr.querySelector('.ag-ns-filter-search-wrap');
      const filterInput = sr.getElementById('ag-ns-filter-search');
      const filterClear = sr.getElementById('ag-ns-filter-clear');
      const guideBtn = sr.getElementById('ag-ns-btn-focus-host-search');
      const titleEl = sr.getElementById('ag-ns-smooth-active-title');
      const qnSec = sr.getElementById('ag-ns-sec-question-nav');
      const blurRow = sr.getElementById('ag-ns-row-question-nav-capsule-blur');

      const initialState = {
        hostSearchAvailable: rootEl.getAttribute('data-ag-ns-host-search-available'),
        activeTab: rootEl.getAttribute('data-ag-ns-flat-active'),
        filterWrapDisplay: getComputedStyle(filterWrap).display,
        guideBtnHidden: guideBtn.hidden,
        guideBtnDisplay: getComputedStyle(guideBtn).display,
        initialTitle: titleEl.textContent.trim(),
        qnSecInitialDisplay: getComputedStyle(qnSec).display
      };

      filterInput.value = '导航';
      filterInput.dispatchEvent(new Event('input', { bubbles: true }));

      const duringSearch = {
        filteringAttr: rootEl.getAttribute('data-ag-ns-filtering'),
        clearBtnHidden: filterClear.hidden,
        titleText: titleEl.textContent.trim(),
        qnSecForceShow: qnSec.getAttribute('data-ag-ns-search-force-show'),
        qnSecDisplay: getComputedStyle(qnSec).display,
        qnSecHeight: Number(qnSec.getBoundingClientRect().height.toFixed(1)),
        blurRowDisplay: getComputedStyle(blurRow).display,
        blurRowHeight: Number(blurRow.getBoundingClientRect().height.toFixed(1))
      };

      filterClear.click();
      const afterClear = {
        filteringAttr: rootEl.getAttribute('data-ag-ns-filtering'),
        clearBtnHidden: filterClear.hidden,
        titleText: titleEl.textContent.trim(),
        qnSecDisplay: getComputedStyle(qnSec).display
      };

      return { initialState, duringSearch, afterClear };
    })()`);

    assert.equal(modeBRes.initialState.hostSearchAvailable, 'false');
    assert.equal(modeBRes.initialState.activeTab, 'panel');
    assert.notEqual(modeBRes.initialState.filterWrapDisplay, 'none');
    assert.equal(modeBRes.initialState.guideBtnHidden, true);
    assert.equal(modeBRes.initialState.guideBtnDisplay, 'none');
    assert.equal(
      cancelComputedDisplay,
      'none',
      `Chromium UA ::-webkit-search-cancel-button must have computed display:none (got ${cancelComputedDisplay})`
    );
    assert.equal(modeBRes.initialState.initialTitle, '面板与布局');
    assert.equal(modeBRes.initialState.qnSecInitialDisplay, 'none');

    assert.equal(modeBRes.duringSearch.filteringAttr, 'true');
    assert.equal(modeBRes.duringSearch.clearBtnHidden, false);
    assert.match(modeBRes.duringSearch.titleText, /^搜索结果 \(\d+\)$/);
    assert.equal(modeBRes.duringSearch.qnSecForceShow, 'true');
    assert.notEqual(modeBRes.duringSearch.qnSecDisplay, 'none');
    assert.ok(modeBRes.duringSearch.qnSecHeight > 40);
    assert.notEqual(modeBRes.duringSearch.blurRowDisplay, 'none');
    assert.ok(modeBRes.duringSearch.blurRowHeight > 20);

    assert.equal(modeBRes.afterClear.filteringAttr, 'false');
    assert.equal(modeBRes.afterClear.clearBtnHidden, true);
    assert.equal(modeBRes.afterClear.titleText, '面板与布局');
    assert.equal(modeBRes.afterClear.qnSecDisplay, 'none');
    t.diagnostic(
      `ISSUE667_SEARCH_METRICS=${JSON.stringify({
        modeB: {
          hostSearchAvailable: modeBRes.initialState.hostSearchAvailable,
          cancelComputedDisplay,
          duringTitle: modeBRes.duringSearch.titleText,
          qnSecDisplay: modeBRes.duringSearch.qnSecDisplay,
          qnSecHeight: modeBRes.duringSearch.qnSecHeight,
          blurRowDisplay: modeBRes.duringSearch.blurRowDisplay,
          blurRowHeight: modeBRes.duringSearch.blurRowHeight,
          afterClearTitle: modeBRes.afterClear.titleText
        }
      })}`
    );
  });
});
