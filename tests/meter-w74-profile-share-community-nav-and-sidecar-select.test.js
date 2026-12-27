'use strict';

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

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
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

const KEY_DEFS = {
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 },
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 },
  ArrowDown: {
    key: 'ArrowDown',
    code: 'ArrowDown',
    windowsVirtualKeyCode: 40,
    nativeVirtualKeyCode: 40
  },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 }
};

async function pressKey(cdp, keyName) {
  const def = KEY_DEFS[keyName];
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 0, ...def });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 0, ...def });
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
  return (
    i18nSrc.replace('/* @INSERT_PANEL_LOCALES */ {}', () => JSON.stringify(bundles)) +
    '\nwindow.__TEST_I18N__ = { tForLang, t, PANEL_I18N };\n'
  );
}

async function withChromiumPage(t, routes, fn, opts = {}) {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chromium/Edge binary found');
    return;
  }
  const server = http.createServer((req, res) => {
    const reqUrl = String(req.url || '/').split('?')[0];
    const handler = Object.hasOwn(routes, reqUrl) ? routes[reqUrl] : null;
    if (typeof handler === 'function') {
      handler(req, res);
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w74-e2e-'));
  const width = opts.width || 1440;
  const height = opts.height || 960;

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
      const timer = setTimeout(
        () => reject(new Error(`DevTools timeout: ${buf.slice(-300)}`)),
        20000
      );
      timer.unref?.();
      proc.stderr.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited ${code}: ${buf.slice(-300)}`));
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

    await fn(cdp, port);
  } finally {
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

test('W74-0: Modified source files and new test maintain lexical zero ordinary comments, Object.hasOwn hygiene, and structural contracts', () => {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  const scanFn = new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();

  const targets = [
    'src/renderer/insights-and-views.js',
    'src/renderer/community-lounge.js',
    'src/renderer/request-replay-drawer.js',
    'src/renderer/command-palette-and-nav.js',
    'src/renderer/requests-table.js',
    'sidecars/panel/sidecar-ui.js',
    'tests/meter-w74-profile-share-community-nav-and-sidecar-select.test.js'
  ];
  for (const rel of targets) {
    const code = readRepoFile(rel);
    const hits = scanFn(code);
    assert.deepEqual(
      hits,
      [],
      `Unexpected ordinary comments in ${rel}: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      /\bObject\.prototype\.hasOwnProperty\.call\b/.test(code),
      false,
      `Legacy hasOwnProperty in ${rel}`
    );
  }

  const insightsSrc = readRepoFile('src/renderer/insights-and-views.js');
  assert.equal(
    insightsSrc.includes('data-ag-ph-activity-v2'),
    false,
    'Personal stats home must not mount duplicate activity-v2 panel'
  );
  assert.ok(
    insightsSrc.includes("data-ag-ph-action', 'share'") ||
      insightsSrc.includes('data-ag-ph-action="share"')
  );
  assert.ok(insightsSrc.includes('ag-sidebar-insights-mounted'));

  const communitySrc = readRepoFile('src/renderer/community-lounge.js');
  assert.ok(communitySrc.includes('ag-sidebar-insights-mounted'));
  assert.ok(communitySrc.includes('plugin-sidebar-item'));

  const mainSrc = readRepoFile('src/renderer/main.js');
  assert.ok(mainSrc.includes('plugin-sidebar-item'));
  assert.ok(mainSrc.includes('findSidebarInsightsAnchor'));
  assert.ok(mainSrc.includes('ag-sidebar-insights-mounted'));
});

test(
  'W74-1: Headless Chromium E2E verifies personal stats first-screen layout without duplicate activity panel, topbar Share button, auto-injected modal styles, 4 finishes, and >= 4.5:1 contrast across 4 polarities',
  { timeout: 90000 },
  async (t) => {
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; width: 1440px; height: 960px; overflow: hidden; background: var(--ag-host-bg, #111318); color: var(--ag-host-fg, #e5e7eb); font-family: system-ui, -apple-system, sans-serif; }
    .bg-sidebar { width: 248px; height: 100vh; float: left; background: #16181e; }
    main { margin-left: 248px; height: 100vh; position: relative; }
  </style>
  <script src="/i18n.js"></script>
  <script src="/activity-dashboard.js"></script>
  <script src="/insights-and-views.js"></script>
</head>
<body>
  <div class="bg-sidebar"><div data-testid="sidebar-navigation-items"><button type="button">插件</button></div></div>
  <main><div data-testid="conversation-view"></div></main>
  <script>
    window.__W74_APPLY_THEME = function (preset) {
      const root = document.documentElement;
      const themes = {
        RESET_DARK: {
          theme: 'dark',
          vars: {
            '--ag-host-bg': '#111318', '--ag-host-fg': '#F3F4F6', '--ag-host-fg-secondary': '#C5CAD3',
            '--ag-host-border': '#2D313B', '--ag-host-control-border': '#4B5262',
            '--ag-panel-popover-bg': '#181B22', '--ag-panel-popover-fg': '#F3F4F6', '--ag-panel-popover-fg-secondary': '#C5CAD3',
            '--ag-panel-elevated': '#20242E', '--ag-panel-row-bg': '#1C2029', '--ag-panel-inset': '#12151C',
            '--ag-host-accent': '#60A5FA', '--ag-host-accent-soft-bg': '#1E3A5F', '--ag-host-accent-border': '#60A5FA', '--ag-host-accent-on-soft': '#F8FAFC'
          }
        },
        LIGHT: {
          theme: 'light',
          vars: {
            '--ag-host-bg': '#F6F7FA', '--ag-host-fg': '#111827', '--ag-host-fg-secondary': '#374151',
            '--ag-host-border': '#D1D5DB', '--ag-host-control-border': '#9CA3AF',
            '--ag-panel-popover-bg': '#FFFFFF', '--ag-panel-popover-fg': '#111827', '--ag-panel-popover-fg-secondary': '#374151',
            '--ag-panel-elevated': '#F3F4F6', '--ag-panel-row-bg': '#F9FAFB', '--ag-panel-inset': '#ECEFF4',
            '--ag-host-accent': '#2563EB', '--ag-host-accent-soft-bg': '#DBEAFE', '--ag-host-accent-border': '#2563EB', '--ag-host-accent-on-soft': '#1E3A8A'
          }
        },
        SLATE_MID: {
          theme: 'dark',
          vars: {
            '--ag-host-bg': '#242933', '--ag-host-fg': '#F1F5F9', '--ag-host-fg-secondary': '#CBD5E1',
            '--ag-host-border': '#434C5E', '--ag-host-control-border': '#64748B',
            '--ag-panel-popover-bg': '#2E3440', '--ag-panel-popover-fg': '#F8FAFC', '--ag-panel-popover-fg-secondary': '#D8DEE9',
            '--ag-panel-elevated': '#3B4252', '--ag-panel-row-bg': '#323947', '--ag-panel-inset': '#252B36',
            '--ag-host-accent': '#88C0D0', '--ag-host-accent-soft-bg': '#1D3549', '--ag-host-accent-border': '#88C0D0', '--ag-host-accent-on-soft': '#F0F9FF'
          }
        },
        PAPER_WARM: {
          theme: 'light',
          vars: {
            '--ag-host-bg': '#F4EFE6', '--ag-host-fg': '#1F1B16', '--ag-host-fg-secondary': '#4A433B',
            '--ag-host-border': '#D5CBB8', '--ag-host-control-border': '#9C907D',
            '--ag-panel-popover-bg': '#FCF9F2', '--ag-panel-popover-fg': '#1F1B16', '--ag-panel-popover-fg-secondary': '#4A433B',
            '--ag-panel-elevated': '#EFE8DA', '--ag-panel-row-bg': '#F5EFE3', '--ag-panel-inset': '#EAE2D2',
            '--ag-host-accent': '#B45309', '--ag-host-accent-soft-bg': '#FEF3C7', '--ag-host-accent-border': '#B45309', '--ag-host-accent-on-soft': '#78350F'
          }
        }
      };
      const cfg = themes[preset] || themes.RESET_DARK;
      root.setAttribute('data-theme', cfg.theme);
      for (const [k, v] of Object.entries(cfg.vars)) root.style.setProperty(k, v);
      window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
    };

    window.__W74_MEASURE_CONTRAST = function (selectors) {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const rgb = (s) => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = s;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      };
      const blend = (a, b) => b.map((v, i) => Math.round((a[i] * a[3]) / 255 + v * (1 - a[3] / 255)));
      const lum = (c) => c.slice(0, 3).map((x) => x / 255).reduce(
        (n, k, i) => n + [0.2126, 0.7152, 0.0722][i] * (k <= 0.04045 ? k / 12.92 : ((k + 0.055) / 1.055) ** 2.4),
        0.05
      );
      const out = {};
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (!el || !el.getClientRects().length) continue;
        const chain = [];
        let cur = el;
        while (cur) {
          chain.push(cur);
          cur = cur.parentElement;
        }
        let bg = [255, 255, 255];
        for (const anc of chain.reverse()) {
          bg = blend(rgb(getComputedStyle(anc).backgroundColor), bg);
        }
        const cs = getComputedStyle(el);
        const fgRaw = rgb(cs.color);
        fgRaw[3] *= Number(cs.opacity);
        const fg = blend(fgRaw, bg);
        const ratio = lum(fg) / lum(bg);
        out[sel] = Number(Math.max(ratio, 1 / ratio).toFixed(3));
      }
      return out;
    };
    window.__W74_READY = true;
  </script>
</body>
</html>`;

    const routes = {
      '/': { contentType: 'text/html; charset=utf-8', body: html },
      '/i18n.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: buildI18nBundleScript()
      },
      '/activity-dashboard.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/activity-dashboard.js')
      },
      '/insights-and-views.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/insights-and-views.js')
      }
    };

    await withChromiumPage(t, routes, async (cdp) => {
      for (let i = 0; i < 60; i += 1) {
        if (await cdp.evaluate('Boolean(window.__W74_READY)')) break;
        await new Promise((r) => setTimeout(r, 50));
      }

      const initialRes = await cdp.evaluate(`(() => {
        window.__W74_APPLY_THEME('RESET_DARK');
        const ctrl = window.AGInsightsAndViews.createSidebarInsightsHostController({
          document,
          window,
          lang: 'zh-CN',
          tokenData: {
            summary: { totalTokens: 1250000, grandTotalTokens: 1250000, totalConversations: 6 },
            todayStr: '2026-12-27',
            dailyMap: {
              '2026-12-25': { total: 320000, input: 100000, cacheRead: 200000, output: 20000 },
              '2026-12-26': { total: 430000, input: 130000, cacheRead: 270000, output: 30000 },
              '2026-12-27': { total: 500000, input: 150000, cacheRead: 310000, output: 40000 }
            }
          },
          accountState: {
            activeAccount: { name: 'Elvis', email: 'elvis@example.com', planLabel: 'Google AI Ultra' },
            accounts: [{ name: 'Elvis', email: 'elvis@example.com' }]
          }
        });
        window.__W74_CTRL = ctrl;
        ctrl.syncMount('zh-CN');
        window.dispatchEvent(new CustomEvent('ag-open-profile-home', { detail: { source: 'test' } }));

        const profileEl = ctrl.getProfilePageEl();
        const duplicateActivity = profileEl.querySelector('[data-ag-ph-activity-v2="true"]');
        const topActions = Array.from(profileEl.querySelectorAll('.ag-ph-topbar button')).map((b) => b.getAttribute('data-ag-ph-action'));
        const shareBtn = profileEl.querySelector('[data-ag-ph-action="share"]');
        const shareTextZh = shareBtn ? shareBtn.textContent.trim() : '';
        const periodGrid = profileEl.querySelector('[data-om-ph-period-kpis="true"]');
        const heatCard = profileEl.querySelector('[data-ag-ph-heatmap="true"]');
        const styleBeforeClick = Boolean(document.getElementById('ag-activity-v2-style'));

        shareBtn.focus();
        shareBtn.click();
        const styleAfterClick = Boolean(document.getElementById('ag-activity-v2-style'));
        const modal = document.getElementById('ag-activity-share-modal');
        const canvas = modal ? modal.querySelector('canvas') : null;
        const onyxDataLen = canvas ? canvas.toDataURL('image/png').length : 0;
        const finishOutputs = {};
        for (const fin of ['onyx', 'paper', 'phosphor', 'amber']) {
          modal.querySelector('[data-share-finish-opt="' + fin + '"]').click();
          finishOutputs[fin] = canvas.toDataURL('image/png').length;
        }
        return {
          hasDuplicateActivity: Boolean(duplicateActivity),
          topActions,
          shareTextZh,
          hasPeriodGrid: Boolean(periodGrid),
          hasHeatCard: Boolean(heatCard),
          periodTop: periodGrid ? Math.round(periodGrid.getBoundingClientRect().top) : -1,
          heatTop: heatCard ? Math.round(heatCard.getBoundingClientRect().top) : -1,
          styleBeforeClick,
          styleAfterClick,
          modalVisible: Boolean(modal && modal.isConnected),
          onyxDataLen,
          finishOutputs
        };
      })()`);

      assert.equal(initialRes.hasDuplicateActivity, false);
      assert.deepEqual(initialRes.topActions, ['refresh', 'share', 'back']);
      assert.equal(initialRes.shareTextZh, '分享');
      assert.equal(initialRes.hasPeriodGrid, true);
      assert.equal(initialRes.hasHeatCard, true);
      assert.ok(initialRes.periodTop > 0 && initialRes.periodTop < initialRes.heatTop);
      assert.equal(initialRes.styleBeforeClick, false);
      assert.equal(initialRes.styleAfterClick, true);
      assert.equal(initialRes.modalVisible, true);
      assert.ok(initialRes.onyxDataLen > 2000);
      for (const fin of ['onyx', 'paper', 'phosphor', 'amber']) {
        assert.ok(initialRes.finishOutputs[fin] > 2000, `Expected PNG output for finish ${fin}`);
      }

      const contrastSelectors = [
        '.ag-act-share-title',
        '.ag-act-share-lbl',
        '.ag-act-share-close',
        '.ag-act-share-opt-btn[aria-pressed="true"]',
        '.ag-act-share-opt-btn[aria-pressed="false"]',
        '.ag-act-share-primary',
        '.ag-act-share-secondary',
        '.ag-act-toggle-row span'
      ];
      for (const preset of ['RESET_DARK', 'LIGHT', 'SLATE_MID', 'PAPER_WARM']) {
        await cdp.evaluate(`window.__W74_APPLY_THEME(${JSON.stringify(preset)})`);
        const ratios = await cdp.evaluate(
          `window.__W74_MEASURE_CONTRAST(${JSON.stringify(contrastSelectors)})`
        );
        assert.equal(
          Object.keys(ratios).length,
          contrastSelectors.length,
          `Expected all selectors measured for ${preset}`
        );
        for (const [sel, val] of Object.entries(ratios)) {
          assert.ok(val >= 4.5, `Share modal contrast ${sel} in ${preset} was ${val} (< 4.5)`);
        }
      }

      await pressKey(cdp, 'Escape');
      const afterEsc = await cdp.evaluate(`(() => {
        const modalGone = !document.getElementById('ag-activity-share-modal');
        const focusedAction = document.activeElement?.getAttribute?.('data-ag-ph-action') || '';
        const shareBtn = document.querySelector('[data-ag-ph-action="share"]');
        shareBtn.click();
        const reopened = Boolean(document.getElementById('ag-activity-share-modal'));
        window.__W74_CTRL.closeProfileHome({ viaNativeNav: false });
        const closedOnExit = !document.getElementById('ag-activity-share-modal');
        window.__W74_CTRL.syncMount('en');
        window.dispatchEvent(new CustomEvent('ag-open-profile-home', { detail: { source: 'test-en' } }));
        const shareTextEn = document.querySelector('[data-ag-ph-action="share"]')?.textContent?.trim() || '';
        window.__W74_CTRL.destroy();
        return { modalGone, focusedAction, reopened, closedOnExit, shareTextEn };
      })()`);

      assert.equal(afterEsc.modalGone, true);
      assert.equal(afterEsc.focusedAction, 'share');
      assert.equal(afterEsc.reopened, true);
      assert.equal(afterEsc.closedOnExit, true);
      assert.equal(afterEsc.shareTextEn, 'Share');
    });
  }
);

test(
  'W74-2: Headless Chromium E2E verifies Antigravity 2.43.1 sidebar without legacy data-testid mounts both Insights and Community buttons and self-heals after wipes and full sidebar replacement',
  { timeout: 90000 },
  async (t) => {
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    html, body { margin: 0; padding: 0; width: 1280px; height: 820px; background: #14161a; color: #e5e7eb; display: flex; }
    .bg-sidebar { width: 256px; flex: 0 0 256px; display: flex; flex-direction: column; padding: 8px; box-sizing: border-box; }
    .nav-list { display: flex; flex-direction: column; gap: 4px; }
    .nav-row { display: flex; align-items: center; }
    .nav-row > button { width: 100%; height: 32px; display: flex; align-items: center; gap: 8px; padding: 0 10px; font-size: 13px; border: 0; background: transparent; color: inherit; cursor: pointer; }
    main { flex: 1; min-width: 0; }
  </style>
  <script src="/i18n.js"></script>
  <script src="/insights-and-views.js"></script>
  <script src="/community-lounge.js"></script>
</head>
<body>
  <script>
    window.__W74_RUN_SIDEBAR_243 = async function () {
      const waitFrames = (n = 3) => new Promise((resolve) => {
        let left = n;
        const step = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      function createSidebar243(tag) {
        const sidebar = document.createElement('div');
        sidebar.className = 'bg-sidebar';
        sidebar.setAttribute('data-build', tag);
        const navList = document.createElement('div');
        navList.className = 'nav-list';

        const mkRow = (label, extraAttr) => {
          const row = document.createElement('div');
          row.className = 'nav-row';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'flex items-center gap-2 px-2 py-1 rounded';
          if (extraAttr) btn.setAttribute(extraAttr[0], extraAttr[1]);
          const sp = document.createElement('span');
          sp.textContent = label;
          btn.appendChild(sp);
          row.appendChild(btn);
          return row;
        };

        navList.appendChild(mkRow('+ 新建对话'));
        navList.appendChild(mkRow('自动化'));
        navList.appendChild(mkRow('插件'));
        navList.appendChild(mkRow('AGY-Context', ['data-testid', 'plugin-sidebar-item']));
        navList.appendChild(mkRow('Canva', ['data-testid', 'plugin-sidebar-item']));
        sidebar.appendChild(navList);
        return { sidebar, navList };
      }

      const insightsCtrl = window.AGInsightsAndViews.createSidebarInsightsHostController({
        document,
        window,
        lang: 'zh-CN',
        getInsightsData: () => ({ summary: {}, dailyMap: {}, sessions: [] })
      });
      const communityCtrl = window.AGCommunityLounge.createCommunityLoungeController({
        document,
        window,
        lang: 'zh-CN',
        sidebarEntryVisible: true,
        version: '1.2.13',
        t: (k, vars, l) => window.__TEST_I18N__.tForLang(l || 'zh-CN', k, vars)
      });

      const bootIns = insightsCtrl.syncMount('zh-CN');
      const bootCom = communityCtrl.syncMount('zh-CN');

      const { sidebar: sb1, navList: nl1 } = createSidebar243('v243-1');
      const mainEl = document.createElement('main');
      document.body.appendChild(sb1);
      document.body.appendChild(mainEl);

      await waitFrames(4);

      const getOrder = (listEl) => Array.from(listEl.children).map((row) => {
        if (row.querySelector('#ag-sidebar-insights-btn')) return 'INSIGHTS';
        if (row.querySelector('#ag-sidebar-community-btn')) return 'COMMUNITY';
        return (row.textContent || '').trim();
      });

      const orderAfterHydrate = getOrder(nl1);

      const commNode = document.getElementById('ag-sidebar-community-btn');
      (commNode.closest('[data-ag-sidebar-community-row="true"]') || commNode).remove();
      await waitFrames(4);
      const orderAfterCommunityWipe = getOrder(nl1);

      sb1.remove();
      const { sidebar: sb2, navList: nl2 } = createSidebar243('v243-2');
      document.body.insertBefore(sb2, mainEl);
      await waitFrames(5);
      const orderAfterFullReplace = getOrder(nl2);
      const insCount = document.querySelectorAll('#ag-sidebar-insights-btn').length;
      const comCount = document.querySelectorAll('#ag-sidebar-community-btn').length;

      const anchorCheck = Boolean(window.AGInsightsAndViews.findSidebarInsightsAnchor(document));
      insightsCtrl.destroy();
      communityCtrl.destroy();

      return {
        bootIns,
        bootCom,
        orderAfterHydrate,
        orderAfterCommunityWipe,
        orderAfterFullReplace,
        insCount,
        comCount,
        anchorCheck
      };
    };
    window.__W74_SIDEBAR_READY = true;
  </script>
</body>
</html>`;

    const routes = {
      '/': { contentType: 'text/html; charset=utf-8', body: html },
      '/i18n.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: buildI18nBundleScript()
      },
      '/insights-and-views.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/insights-and-views.js')
      },
      '/community-lounge.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/community-lounge.js')
      }
    };

    await withChromiumPage(t, routes, async (cdp) => {
      for (let i = 0; i < 60; i += 1) {
        if (await cdp.evaluate('Boolean(window.__W74_SIDEBAR_READY)')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const res = await cdp.evaluate('window.__W74_RUN_SIDEBAR_243()');
      assert.equal(res.bootIns, false);
      assert.equal(res.bootCom, false);
      const expected = [
        '+ 新建对话',
        '自动化',
        '插件',
        'INSIGHTS',
        'COMMUNITY',
        'AGY-Context',
        'Canva'
      ];
      assert.deepEqual(res.orderAfterHydrate, expected);
      assert.deepEqual(res.orderAfterCommunityWipe, expected);
      assert.deepEqual(res.orderAfterFullReplace, expected);
      assert.equal(res.insCount, 1);
      assert.equal(res.comCount, 1);
      assert.equal(res.anchorCheck, true);
    });
  }
);

test(
  'W74-3: Headless Chromium E2E loads real sidecar-ui.html/css/js and verifies themed rounded dropdown replaces native select, syncs protocol value & endpoint URL, supports keyboard navigation, and passes >= 4.5:1 contrast in dark & light themes',
  { timeout: 90000 },
  async (t) => {
    const sidecarHtml = readRepoFile('sidecars/panel/sidecar-ui.html').replace(
      '__AG_SIDECAR_VIEW_MODE__',
      'panel'
    );
    const sidecarCss = readRepoFile('sidecars/panel/sidecar-ui.css');
    const sidecarJs = readRepoFile('sidecars/panel/sidecar-ui.js');

    const preloadMock = `
      window.__ANTIGRAVITY_SIDECAR_CONFIG__ = { token: 'test-token', conversationId: 'conv-w74' };
      window.__W74_MEASURE_CONTRAST = function (selectors) {
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgb = (s) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = s;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data];
        };
        const blend = (a, b) => b.map((v, i) => Math.round((a[i] * a[3]) / 255 + v * (1 - a[3] / 255)));
        const lum = (c) => c.slice(0, 3).map((x) => x / 255).reduce(
          (n, k, i) => n + [0.2126, 0.7152, 0.0722][i] * (k <= 0.04045 ? k / 12.92 : ((k + 0.055) / 1.055) ** 2.4),
          0.05
        );
        const out = {};
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (!el || !el.getClientRects().length) continue;
          const chain = [];
          let cur = el;
          while (cur) {
            chain.push(cur);
            cur = cur.parentElement;
          }
          let bg = [12, 13, 16];
          if (document.documentElement.getAttribute('data-theme') === 'light') bg = [244, 245, 248];
          for (const anc of chain.reverse()) {
            bg = blend(rgb(getComputedStyle(anc).backgroundColor), bg);
          }
          const cs = getComputedStyle(el);
          const fgRaw = rgb(cs.color);
          fgRaw[3] *= Number(cs.opacity);
          const fg = blend(fgRaw, bg);
          const ratio = lum(fg) / lum(bg);
          out[sel] = Number(Math.max(ratio, 1 / ratio).toFixed(3));
        }
        return out;
      };
    `;

    const mockCustomModelsRes = {
      ok: true,
      prices: {},
      presets: [
        {
          preset: 'deepseek',
          name: 'DeepSeek',
          protocol: 'responses',
          baseUrl: 'https://api.deepseek.com',
          bases: {
            responses: 'https://api.deepseek.com',
            chat: 'https://api.deepseek.com',
            claude: 'https://api.deepseek.com/anthropic'
          },
          models: [{ id: 'deepseek-chat', label: 'DeepSeek V3', context: 128000, enabled: true }]
        },
        {
          preset: 'claude',
          name: 'Claude',
          protocol: 'claude',
          baseUrl: 'https://api.anthropic.com/v1',
          models: [
            { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5', context: 200000, enabled: true }
          ]
        }
      ],
      config: {
        enabled: true,
        providers: [
          {
            id: 'official_deepseek',
            preset: 'deepseek',
            name: 'DeepSeek',
            protocol: 'responses',
            baseUrl: 'https://api.deepseek.com',
            enabled: true,
            deepseek: true,
            models: [{ id: 'deepseek-chat', label: 'DeepSeek V3', context: 128000, enabled: true }]
          }
        ]
      }
    };

    const mockSnapshotRes = {
      ok: true,
      version: '1.2.13',
      panelLanguage: 'zh-CN',
      isRtl: false,
      i18n: {
        'sidecar.subtitle': '上下文与配额监控',
        'sidecar.cm.protocol': '协议',
        'sidecar.cm.baseUrl': 'API 地址',
        'sidecar.cm.endpointPreview': '端点预览',
        'sidecar.cm.customProviders': '自定义提供方'
      },
      scan: { latest: { used: 32000, budget: 200000, percent: 16, modelLabel: 'Gemini 4' } },
      quota: { snapshot: { planTierName: 'Google AI Ultra', pools: [] } },
      accounts: { accounts: [] },
      nativeBridgeState: { mountMode: 'dual', cdpConnected: true, injectedWindowCount: 1 },
      modules: { data: { modules: { proxy: { enabled: false } } } },
      cloudCodeContext: { enabled: false, customModels: [] }
    };

    const routes = {
      '/': { contentType: 'text/html; charset=utf-8', body: sidecarHtml },
      '/preload.js': { contentType: 'application/javascript; charset=utf-8', body: preloadMock },
      '/sidecar-ui.css': { contentType: 'text/css; charset=utf-8', body: sidecarCss },
      '/sidecar-ui.js': { contentType: 'application/javascript; charset=utf-8', body: sidecarJs },
      '/api/snapshot': (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          Connection: 'close'
        });
        res.end(JSON.stringify(mockSnapshotRes));
      },
      '/api/custom-models': (req, res) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          Connection: 'close'
        });
        res.end(JSON.stringify(mockCustomModelsRes));
      }
    };

    await withChromiumPage(
      t,
      routes,
      async (cdp) => {
        for (let i = 0; i < 80; i += 1) {
          const ready = await cdp.evaluate(
            'Boolean(document.querySelector(\'.cv-tab-pane[data-tab-key="deepseek"] .ag-sc-dd-trigger[data-sc-dd-trigger="protocol"]\'))'
          );
          if (ready) break;
          await new Promise((r) => setTimeout(r, 50));
        }

        const openAndSelectRes = await cdp.evaluate(`(() => {
          const pane = document.querySelector('.cv-tab-pane[data-tab-key="deepseek"]');
          const nativeSel = pane.querySelector('select[name="protocol"]');
          const trigger = pane.querySelector('.ag-sc-dd-trigger[data-sc-dd-trigger="protocol"]');
          const endpoint = pane.querySelector('.cv-endpoint');
          const nativeHidden = nativeSel.classList.contains('ag-sc-select-native-proxy')
            && getComputedStyle(nativeSel).display === 'none';

          trigger.focus();
          trigger.click();
          const menu = document.querySelector('.ag-sc-dd-menu[data-sc-dd-menu="protocol"]');
          const menuRadius = menu ? parseFloat(getComputedStyle(menu).borderTopLeftRadius) : 0;
          const triggerRadius = parseFloat(getComputedStyle(trigger).borderTopLeftRadius);
          const opts = menu ? Array.from(menu.querySelectorAll('.ag-sc-dd-opt')).map((b) => ({
            val: b.getAttribute('data-sc-dd-value'),
            text: b.textContent.trim(),
            selected: b.getAttribute('aria-selected')
          })) : [];

          menu.querySelector('[data-sc-dd-value="chat"]').click();
          const afterChatVal = nativeSel.value;
          const afterChatTrigger = trigger.textContent.trim();
          const afterChatEndpoint = endpoint.textContent.trim();

          trigger.click();
          const menu2 = document.querySelector('.ag-sc-dd-menu[data-sc-dd-menu="protocol"]');
          menu2.querySelector('[data-sc-dd-value="claude"]').click();
          const afterClaudeVal = nativeSel.value;
          const afterClaudeEndpoint = endpoint.textContent.trim();

          return {
            nativeHidden,
            menuOpened: Boolean(menu),
            menuRadius,
            triggerRadius,
            opts,
            afterChatVal,
            afterChatTrigger,
            afterChatEndpoint,
            afterClaudeVal,
            afterClaudeEndpoint
          };
        })()`);

        assert.equal(openAndSelectRes.nativeHidden, true);
        assert.equal(openAndSelectRes.menuOpened, true);
        assert.ok(
          openAndSelectRes.menuRadius >= 10,
          `Expected rounded menu radius >= 10px, got ${openAndSelectRes.menuRadius}`
        );
        assert.ok(
          openAndSelectRes.triggerRadius >= 10,
          `Expected rounded trigger radius >= 10px, got ${openAndSelectRes.triggerRadius}`
        );
        assert.deepEqual(
          openAndSelectRes.opts.map((o) => o.val),
          ['responses', 'chat', 'claude']
        );
        assert.equal(openAndSelectRes.afterChatVal, 'chat');
        assert.equal(openAndSelectRes.afterChatTrigger, 'OpenAI Chat Completions');
        assert.equal(
          openAndSelectRes.afterChatEndpoint,
          'https://api.deepseek.com/chat/completions'
        );
        assert.equal(openAndSelectRes.afterClaudeVal, 'claude');
        assert.equal(
          openAndSelectRes.afterClaudeEndpoint,
          'https://api.deepseek.com/anthropic/v1/messages'
        );

        await cdp.evaluate(
          `document.querySelector('.cv-tab-pane[data-tab-key="deepseek"] .ag-sc-dd-trigger[data-sc-dd-trigger="protocol"]').focus()`
        );
        await pressKey(cdp, 'ArrowDown');
        const kbOpened = await cdp.evaluate(
          `Boolean(document.querySelector('.ag-sc-dd-menu[data-sc-dd-menu="protocol"]'))`
        );
        assert.equal(kbOpened, true);

        const ddContrastSelectors = [
          '.cv-tab-pane[data-tab-key="deepseek"] .ag-sc-dd-trigger[data-sc-dd-trigger="protocol"]',
          '.ag-sc-dd-menu .ag-sc-dd-opt[aria-selected="true"]',
          '.ag-sc-dd-menu .ag-sc-dd-opt[aria-selected="false"]'
        ];
        for (const theme of ['dark', 'light']) {
          await cdp.evaluate(
            `document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)})`
          );
          await new Promise((r) => setTimeout(r, 180));
          const ratios = await cdp.evaluate(
            `window.__W74_MEASURE_CONTRAST(${JSON.stringify(ddContrastSelectors)})`
          );
          assert.equal(
            Object.keys(ratios).length,
            ddContrastSelectors.length,
            `Expected all sidecar dropdown contrast items in ${theme}`
          );
          for (const [sel, val] of Object.entries(ratios)) {
            assert.ok(
              val >= 4.5,
              `Sidecar dropdown contrast ${sel} in ${theme} was ${val} (< 4.5)`
            );
          }
        }

        await pressKey(cdp, 'Escape');
        const afterEsc = await cdp.evaluate(`({
          menuClosed: !document.querySelector('.ag-sc-dd-menu'),
          focusedAttr: document.activeElement?.getAttribute?.('data-sc-dd-trigger') || ''
        })`);
        assert.equal(afterEsc.menuClosed, true);
        assert.equal(afterEsc.focusedAttr, 'protocol');

        await cdp.evaluate(`(() => {
          document.querySelector('.cv-tab-pane[data-tab-key="deepseek"] .ag-sc-dd-trigger[data-sc-dd-trigger="protocol"]').click();
          document.querySelector('.cv-tab-pill[data-tab-target="claude"]').click();
        })()`);
        const closedOnTabSwitch = await cdp.evaluate(`!document.querySelector('.ag-sc-dd-menu')`);
        assert.equal(closedOnTabSwitch, true);
      },
      { width: 960, height: 840 }
    );
  }
);
