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
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const core = require('../lib/meter-core');
require('../lib/meter-collector');
const storage = require('../lib/meter-storage');
const typingPredictorMod = require('../src/renderer/typing-predictor');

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

class MiniCdpClient {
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

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res && res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
    }
    return res && res.result ? res.result.value : undefined;
  }

  close() {
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {}
      this.socket = null;
    }
  }
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

async function launchHeadlessBrowser(url) {
  const exe = findBrowserExecutable();
  if (!exe) return null;
  const debugPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w77-browser-'));
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1360,920',
      url
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  let wsUrl = null;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const list = await httpGetJson(`http://127.0.0.1:${debugPort}/json/list`);
      const page = Array.isArray(list)
        ? list.find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl)
        : null;
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  if (!wsUrl) {
    try {
      proc.kill('SIGKILL');
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    throw new Error('Failed to obtain headless browser CDP endpoint');
  }

  const cdp = new MiniCdpClient(wsUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const waitReadyDeadline = Date.now() + 10000;
  while (Date.now() < waitReadyDeadline) {
    const ready = await cdp.eval('document.readyState');
    if (ready === 'complete' || ready === 'interactive') break;
    await new Promise((r) => setTimeout(r, 80));
  }

  return {
    cdp,
    async close() {
      cdp.close();
      try {
        proc.kill('SIGKILL');
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true });
      } catch {}
    }
  };
}

function startFixtureServer(htmlBody) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(htmlBody);
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}/`,
        close: () => new Promise((r) => server.close(() => r()))
      });
    });
  });
}

test('W77-1: Full-page Profile Home plan settings portal stays visible under data-om-fullpage-active and expands custom form reliably in real Chromium', async (t) => {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chrome/Edge executable available');
    return;
  }

  const captureDir = process.env.AG_W77_CAPTURE_DIR
    ? path.resolve(process.env.AG_W77_CAPTURE_DIR)
    : '';
  if (captureDir) {
    fs.mkdirSync(captureDir, { recursive: true });
  }

  const fixtureHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Antigravity W77 Fixture</title>
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #141416; color: #ececef; font-family: system-ui, sans-serif; overflow: hidden; }
  #app-shell { display: flex; width: 100vw; height: 100vh; }
  #left-sidebar { width: 248px; height: 100vh; display: flex; flex-direction: column; justify-content: flex-end; padding: 12px; box-sizing: border-box; background: #1b1b1f; border-right: 1px solid rgba(255,255,255,0.08); }
  #main-shell { flex: 1; position: relative; height: 100vh; display: flex; flex-direction: column; }
  main[data-testid="conversation-view"] { flex: 1; position: relative; padding: 20px; box-sizing: border-box; }
</style>
</head>
<body class="dark">
  <div id="app-shell">
    <aside id="left-sidebar">
      <div id="sidebar-footer" style="display:flex;flex-direction:column;gap:8px;">
        <button data-testid="settings-button" type="button" style="width:210px;height:36px;">Settings</button>
      </div>
    </aside>
    <div id="main-shell">
      <main data-testid="conversation-view">
        <div id="pane-wrap">
          <form id="primary-composer" style="width:680px;height:68px;">
            <div contenteditable="true" data-lexical-editor="true">hello</div>
            <button data-testid="send-button" type="button">Send</button>
          </form>
        </div>
      </main>
    </div>
  </div>
</body>
</html>`;

  const server = await startFixtureServer(fixtureHtml);
  let browser = null;
  try {
    browser = await launchHeadlessBrowser(server.url);
    const { cdp } = browser;
    const coreSrc = readRepoFile('lib/meter-core.js');
    const rendererSrc = readRepoFile('lib/meter-renderer.js');

    await cdp.eval(`(() => {
      window.__w77CustomPlanSaves = [];
      const activeAccount = {
        email: 'w77-user@example.com',
        name: 'W77 Tester',
        tierName: 'Google AI Pro',
        tierKey: 'pro',
        isActive: true
      };
      const baseHistory = {
        ok: true,
        summary: { totalTokens: 1250000, totalCostUSD: 14.5, sessionCount: 12 },
        dailyMap: { '2026-12-28': { total: 1250000, input: 700000, cacheRead: 450000, output: 100000, costUSD: 14.5 } },
        dailyInsights: { '2026-12-28': { total: 1250000, input: 700000, cacheRead: 450000, output: 100000, costUSD: 14.5 } },
        dailyModelMap: {},
        planStatus: {
          email: 'w77-user@example.com',
          tierName: 'Google AI Pro',
          tierKey: 'pro',
          country: 'US 美国',
          region: 'US 美国',
          subscriptionRegion: 'US 美国',
          currency: 'USD',
          currencySymbol: '$',
          priceMode: 'preset',
          priceSource: 'preset_region',
          actualPricePaid: 19.99,
          billingCycle: '月付',
          acquisitionSource: 'normal_paid'
        }
      };
      window.__AGContextMeterHostTransport = {
        backendSource: 'native-sidecar',
        version: '1.2.17',
        capabilities: { nativePlugin: true },
        invoke: async (route, body) => {
          if (route === '/get-settings') {
            return {
              ok: true,
              panelLanguage: 'zh-CN',
              uiPreferences: { displayMode: 'compact', profileHomeEnabled: true, litePerformanceMode: false },
              customPlan: null
            };
          }
          if (route === '/accounts-overview') {
            return { ok: true, activeAccountEmail: activeAccount.email, accounts: [activeAccount] };
          }
          if (route === '/token-history') {
            return baseHistory;
          }
          if (route === '/save-custom-plan') {
            window.__w77CustomPlanSaves.push(body);
            return { ok: true, customPlan: body && body.customPlan ? body.customPlan : null };
          }
          if (route === '/save-settings') {
            return { ok: true };
          }
          return { ok: true };
        }
      };
      window.__AGContextMeterLive = {
        port: 49977,
        token: 'w77-tok',
        origin: window.location.origin,
        origins: [window.location.origin],
        version: '1.2.17',
        backendSource: 'native-sidecar',
        nativePlugin: true
      };
      window.__AGContextMeterHotReloadContext = {
        expectedVersion: '1.2.17',
        rendererBuildId: 'w77-build',
        source: 'native-sidecar',
        nativePlugin: true
      };
      return true;
    })()`);

    await cdp.eval(coreSrc);
    await cdp.eval(rendererSrc);

    const ready = await cdp.eval(`(async () => {
      const waitUntil = async (fn, ms = 6000) => {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          const v = fn();
          if (v) return v;
          await new Promise((r) => setTimeout(r, 60));
        }
        return null;
      };
      const avatarBtn = await waitUntil(() => {
        const saHost = document.getElementById('ag-sidebar-account-host');
        return saHost && saHost.shadowRoot ? saHost.shadowRoot.getElementById('ag-sa-avatar-btn') : null;
      }, 6000);
      if (!avatarBtn) return { ok: false, stage: 'no_avatar_btn' };
      avatarBtn.click();
      const profilePage = await waitUntil(() => {
        const p = document.getElementById('ag-profile-home-page');
        return p && !p.hidden ? p : null;
      }, 5000);
      if (!profilePage) return { ok: false, stage: 'no_profile_page' };
      const fullpageAttr = document.documentElement.getAttribute('data-om-fullpage-active');
      const planTabBtn = await waitUntil(() => profilePage.querySelector('[data-om-ph-subtab="plan"]'), 4000);
      if (!planTabBtn) return { ok: false, stage: 'no_plan_tab' };
      planTabBtn.click();
      const portal = await waitUntil(() => profilePage.querySelector('[data-om-plan-portal="true"]'), 4000);
      if (!portal || !portal.shadowRoot) return { ok: false, stage: 'no_portal' };
      await new Promise((r) => setTimeout(r, 150));

      const portalStyle = getComputedStyle(portal);
      const portalRect = portal.getBoundingClientRect();
      const detCard = portal.shadowRoot.getElementById('plan-detail-card');
      const detRect = detCard ? detCard.getBoundingClientRect() : { height: 0, width: 0 };
      const controlIds = [
        'direct-tier-trigger',
        'direct-country-trigger',
        'direct-region-trigger',
        'direct-currency-trigger',
        'btn-edit-plan-custom'
      ];
      const visibleControls = {};
      for (const cid of controlIds) {
        const node = portal.shadowRoot.getElementById(cid);
        const r = node ? node.getBoundingClientRect() : null;
        visibleControls[cid] = Boolean(node && r && r.height > 0 && r.width > 0);
      }
      return {
        ok: true,
        fullpageAttr,
        portalDisplay: portalStyle.display,
        portalVisibility: portalStyle.visibility,
        portalHeight: Math.round(portalRect.height),
        detCardHeight: Math.round(detRect.height),
        visibleControls
      };
    })()`);

    assert.equal(
      ready.ok,
      true,
      `Profile Home plan setup failed at stage: ${ready.stage || 'unknown'}`
    );
    assert.equal(ready.fullpageAttr, 'true');
    assert.equal(ready.portalDisplay, 'block');
    assert.equal(ready.portalVisibility, 'visible');
    assert.ok(
      ready.portalHeight > 400,
      `Expected plan portal height > 400px, got ${ready.portalHeight}px`
    );
    assert.ok(
      ready.detCardHeight > 300,
      `Expected #plan-detail-card height > 300px, got ${ready.detCardHeight}px`
    );
    for (const [cid, isVisible] of Object.entries(ready.visibleControls)) {
      assert.equal(
        isVisible,
        true,
        `Expected plan control #${cid} to be visible with positive dimensions`
      );
    }

    if (captureDir) {
      const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(
        path.join(captureDir, '01-profile-home-plan-settings-visible.png'),
        Buffer.from(shot1.data, 'base64')
      );
    }

    const customToggleRes = await cdp.eval(`(async () => {
      const profilePage = document.getElementById('ag-profile-home-page');
      const customBtn = profilePage.querySelector('[data-om-ph-plan-mode-btn="custom"]');
      const presetBtn = profilePage.querySelector('[data-om-ph-plan-mode-btn="preset"]');
      if (!customBtn || !presetBtn) return { ok: false, reason: 'missing_mode_btns' };

      customBtn.click();
      await new Promise((r) => setTimeout(r, 180));
      const portal1 = profilePage.querySelector('[data-om-plan-portal="true"]');
      const cf1 = portal1 && portal1.shadowRoot ? portal1.shadowRoot.getElementById('plan-custom-form') : null;
      const cf1Display = cf1 ? getComputedStyle(cf1).display : '';
      const cf1Height = cf1 ? Math.round(cf1.getBoundingClientRect().height) : 0;

      const customBtn2 = profilePage.querySelector('[data-om-ph-plan-mode-btn="custom"]');
      customBtn2.click();
      await new Promise((r) => setTimeout(r, 180));
      const portal2 = profilePage.querySelector('[data-om-plan-portal="true"]');
      const cf2 = portal2 && portal2.shadowRoot ? portal2.shadowRoot.getElementById('plan-custom-form') : null;
      const cf2Display = cf2 ? getComputedStyle(cf2).display : '';
      const cf2Height = cf2 ? Math.round(cf2.getBoundingClientRect().height) : 0;

      return {
        ok: true,
        cf1Display,
        cf1Height,
        cf2Display,
        cf2Height
      };
    })()`);

    assert.equal(customToggleRes.ok, true);
    assert.equal(customToggleRes.cf1Display, 'block');
    assert.ok(
      customToggleRes.cf1Height > 120,
      `Expected #plan-custom-form height > 120px on first click, got ${customToggleRes.cf1Height}px`
    );
    assert.equal(customToggleRes.cf2Display, 'block');
    assert.ok(
      customToggleRes.cf2Height > 120,
      `Expected #plan-custom-form height > 120px on second click, got ${customToggleRes.cf2Height}px`
    );

    if (captureDir) {
      const shot2 = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(
        path.join(captureDir, '02-profile-home-custom-form-expanded.png'),
        Buffer.from(shot2.data, 'base64')
      );
    }

    const cycleAndReopenRes = await cdp.eval(`(async () => {
      const profilePage = document.getElementById('ag-profile-home-page');
      const presetBtn = profilePage.querySelector('[data-om-ph-plan-mode-btn="preset"]');
      presetBtn.click();
      await new Promise((r) => setTimeout(r, 160));
      const portalPreset = profilePage.querySelector('[data-om-plan-portal="true"]');
      const cfPreset = portalPreset?.shadowRoot?.getElementById('plan-custom-form');
      const presetHidden = !cfPreset || getComputedStyle(cfPreset).display === 'none';

      const customBtn = profilePage.querySelector('[data-om-ph-plan-mode-btn="custom"]');
      customBtn.click();
      await new Promise((r) => setTimeout(r, 160));

      const tokensTab = profilePage.querySelector('[data-om-ph-subtab="tokens"]');
      const planTab = profilePage.querySelector('[data-om-ph-subtab="plan"]');
      tokensTab.click();
      await new Promise((r) => setTimeout(r, 140));
      planTab.click();
      await new Promise((r) => setTimeout(r, 180));

      const portalReopen = profilePage.querySelector('[data-om-plan-portal="true"]');
      const cfReopen = portalReopen?.shadowRoot?.getElementById('plan-custom-form');
      const cfReopenDisplay = cfReopen ? getComputedStyle(cfReopen).display : '';
      const cfReopenHeight = cfReopen ? Math.round(cfReopen.getBoundingClientRect().height) : 0;

      const normalSched = window.__AGContextMeter.getTickScheduleStateForTest();
      window.__AGContextMeter.setLitePerformanceModeForTest(true, { persist: false });
      await new Promise((r) => setTimeout(r, 60));
      const liteSched = window.__AGContextMeter.getTickScheduleStateForTest();
      window.__AGContextMeter.setLitePerformanceModeForTest(false, { persist: false });
      await new Promise((r) => setTimeout(r, 60));
      const restoredSched = window.__AGContextMeter.getTickScheduleStateForTest();

      return {
        presetHidden,
        cfReopenDisplay,
        cfReopenHeight,
        normalSched,
        liteSched,
        restoredSched
      };
    })()`);

    assert.equal(
      cycleAndReopenRes.presetHidden,
      true,
      'Switching back to preset must collapse #plan-custom-form'
    );
    assert.equal(
      cycleAndReopenRes.cfReopenDisplay,
      'block',
      'Re-entering Plan tab under custom mode must auto-expand #plan-custom-form'
    );
    assert.ok(
      cycleAndReopenRes.cfReopenHeight > 120,
      `Expected auto-expanded #plan-custom-form height > 120px, got ${cycleAndReopenRes.cfReopenHeight}px`
    );
    assert.equal(cycleAndReopenRes.normalSched.litePerformanceMode, false);
    assert.equal(cycleAndReopenRes.liteSched.litePerformanceMode, true);
    assert.ok(
      cycleAndReopenRes.liteSched.computedIntervalMs >= 2500,
      `Expected lite idle tick interval >= 2500ms, got ${cycleAndReopenRes.liteSched.computedIntervalMs}ms`
    );
    assert.ok(
      cycleAndReopenRes.liteSched.computedIntervalMs >
        cycleAndReopenRes.normalSched.computedIntervalMs,
      'Lite mode tick interval must be strictly slower than normal mode'
    );
    assert.equal(cycleAndReopenRes.restoredSched.litePerformanceMode, false);
    assert.equal(
      cycleAndReopenRes.restoredSched.computedIntervalMs,
      cycleAndReopenRes.normalSched.computedIntervalMs
    );
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
});

test('W77-2: SQLite Electron main-process progressive backfill chunks sync work and completes safely in background without blocking', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w77-sqlite-'));
  const ledgerJson = path.join(tmp, 'pricing-ledger.json');
  const sqlitePath = storage.getPricingLedgerSqlitePath(ledgerJson);
  const pricingSig = String(core.getPricingCatalogVersion());

  try {
    const dbInit = new DatabaseSync(sqlitePath);
    try {
      dbInit.exec(`
        CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE calls (
          call_key TEXT PRIMARY KEY,
          response_id TEXT,
          cascade_id_lower TEXT,
          step_index INTEGER,
          source TEXT,
          account_scope_key TEXT,
          date TEXT,
          timestamp INTEGER,
          model_exact_id TEXT,
          payload TEXT NOT NULL,
          input_tokens INTEGER,
          cache_read_tokens INTEGER,
          output_tokens INTEGER,
          cost_usd REAL,
          cache_saved_usd REAL,
          allow_stored_cost INTEGER,
          is_in_flight INTEGER,
          fast_eligible INTEGER,
          pricing_date TEXT,
          cache_write_tokens INTEGER,
          is_priced INTEGER,
          is_unattributed INTEGER,
          has_speed_metrics INTEGER
        );
      `);
      dbInit.prepare("INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '2')").run();
      dbInit
        .prepare("INSERT INTO ledger_meta (key, value) VALUES ('response_id_backfill_version', ?)")
        .run(String(storage.CURRENT_RESPONSE_ID_BACKFILL_VERSION));

      const ins = dbInit.prepare(`
        INSERT INTO calls (
          call_key, response_id, cascade_id_lower, step_index, source, account_scope_key,
          date, timestamp, model_exact_id, payload, input_tokens, cache_read_tokens,
          output_tokens, cost_usd, cache_saved_usd, allow_stored_cost, is_in_flight,
          fast_eligible, pricing_date, cache_write_tokens, is_priced, is_unattributed, has_speed_metrics
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, 0, 1, ?, NULL, NULL, NULL, NULL)
      `);
      const nowMs = Date.UTC(2026, 11, 28, 2, 0, 0);
      dbInit.exec('BEGIN IMMEDIATE');
      for (let i = 1; i <= 4500; i += 1) {
        const key = `w77_call_${i}`;
        const payload = JSON.stringify({
          model: 'claude-opus-5-5',
          modelExactId: 'claude-opus-5-5',
          inputTokens: 1000,
          cacheCreationInputTokens: 200,
          cacheReadTokens: 800,
          outputTokens: 300,
          costUSD: 0.012,
          isPriced: true,
          date: '2026-12-28',
          timestampMs: nowMs + i,
          source: 'antigravity',
          accountScopeKey: 'acct_w77'
        });
        ins.run(
          key,
          `resp_${i}`,
          'casc_w77',
          i,
          'antigravity',
          'acct_w77',
          '2026-12-28',
          nowMs + i,
          'claude-opus-5-5',
          payload,
          1000,
          800,
          300,
          0.012,
          '2026-12-28'
        );
      }
      dbInit.exec('COMMIT');
    } finally {
      dbInit.close();
    }

    const res = storage.ensureSqliteLedgerMigratedSync(ledgerJson, {
      isElectronMainProcess: true,
      idleBackfillDelayMs: 50
    });
    assert.equal(res.ok, true);

    const dbMid = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const filledCount = dbMid
        .prepare('SELECT COUNT(*) AS cnt FROM calls WHERE is_priced IS NOT NULL')
        .get().cnt;
      const missingCount = dbMid
        .prepare('SELECT COUNT(*) AS cnt FROM calls WHERE is_priced IS NULL')
        .get().cnt;
      assert.equal(
        filledCount,
        storage.ELECTRON_MAIN_BACKFILL_CHUNK_ROWS,
        `Electron main process sync backfill must stop at ${storage.ELECTRON_MAIN_BACKFILL_CHUNK_ROWS} rows`
      );
      assert.equal(missingCount, 500, 'Remaining rows must be deferred for background chunks');
    } finally {
      dbMid.close();
    }

    const probeBeforeDone = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
      probeOnly: true,
      pricingSig
    });
    assert.equal(probeBeforeDone.ok, true);
    assert.equal(
      probeBeforeDone.twoTierReady,
      false,
      'twoTierReady must stay false until all deferred chunks finish'
    );

    const deadline = Date.now() + 8000;
    let probeDone = null;
    while (Date.now() < deadline) {
      probeDone = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJson, {
        probeOnly: true,
        pricingSig
      });
      if (probeDone && probeDone.twoTierReady === true && probeDone.callsCacheSavedReady === true) {
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }

    assert.ok(probeDone, 'Expected final two-tier probe result');
    assert.equal(
      probeDone.twoTierReady,
      true,
      'Background chunks must complete and unlock twoTierReady'
    );
    assert.equal(probeDone.callsWave1ColsReady, true);
    assert.equal(probeDone.callsCacheSavedReady, true);

    const dbEnd = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const remainingNullWave1 = dbEnd
        .prepare(
          'SELECT COUNT(*) AS cnt FROM calls WHERE is_priced IS NULL OR cache_write_tokens IS NULL'
        )
        .get().cnt;
      const remainingNullSaved = dbEnd
        .prepare(
          'SELECT COUNT(*) AS cnt FROM calls WHERE cache_saved_usd IS NULL OR cache_saved_usd <= 0'
        )
        .get().cnt;
      const cursorRow = dbEnd
        .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_backfill_rowid'")
        .get();
      assert.equal(remainingNullWave1, 0);
      assert.equal(remainingNullSaved, 0);
      assert.equal(cursorRow, undefined, 'Backfill cursor metadata must be cleared once complete');
    } finally {
      dbEnd.close();
    }

    const dbStale = new DatabaseSync(sqlitePath);
    try {
      dbStale.exec('UPDATE calls SET cache_saved_usd = 0.0001');
    } finally {
      dbStale.close();
    }
    const prevVer = core.getPricingCatalogVersion();
    core.setCustomPricingCatalog({
      'claude-opus-5-5': [{ inputPerM: 30, outputPerM: 60 }]
    });
    try {
      const bfChunk1 = storage.backfillCallsCacheSavedUsdSync(ledgerJson, {
        maxBackfillRows: 1500
      });
      assert.equal(bfChunk1.ok, true);
      assert.equal(bfChunk1.complete, false);
      assert.equal(bfChunk1.savedScanned, 1500);
      assert.equal(bfChunk1.savedUpdated, 1500);
      const dbCursor1 = new DatabaseSync(sqlitePath, { readOnly: true });
      let cursor1Val = 0;
      try {
        cursor1Val = Number(
          dbCursor1
            .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_backfill_rowid'")
            .get()?.value || 0
        );
      } finally {
        dbCursor1.close();
      }
      assert.ok(cursor1Val >= 1500, `Expected monotonic cursor >= 1500, got ${cursor1Val}`);

      const bfChunk2 = storage.backfillCallsCacheSavedUsdSync(ledgerJson, {
        maxBackfillRows: 1500
      });
      assert.equal(bfChunk2.ok, true);
      assert.equal(bfChunk2.complete, false);
      assert.equal(bfChunk2.savedScanned, 1500);
      assert.equal(bfChunk2.savedUpdated, 1500);

      const bfChunk3 = storage.backfillCallsCacheSavedUsdSync(ledgerJson, {
        maxBackfillRows: 2000
      });
      assert.equal(bfChunk3.ok, true);
      assert.equal(bfChunk3.complete, true);
      assert.equal(bfChunk3.savedScanned, 1500);
      assert.equal(bfChunk3.savedUpdated, 1500);

      const dbCursorDone = new DatabaseSync(sqlitePath, { readOnly: true });
      try {
        const curDone = dbCursorDone
          .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_backfill_rowid'")
          .get();
        const sigDone = dbCursorDone
          .prepare("SELECT value FROM ledger_meta WHERE key = 'calls_cache_saved_pricing_sig'")
          .get();
        assert.equal(curDone, undefined);
        assert.notEqual(sigDone?.value, prevVer);
        assert.equal(sigDone?.value, String(core.getPricingCatalogVersion()));
      } finally {
        dbCursorDone.close();
      }
    } finally {
      core.setCustomPricingCatalog({});
    }

    const ledgerJsonNode = path.join(tmp, 'pricing-ledger-node.json');
    const sqlitePathNode = storage.getPricingLedgerSqlitePath(ledgerJsonNode);
    fs.copyFileSync(sqlitePath, sqlitePathNode);
    const dbReset = new DatabaseSync(sqlitePathNode);
    try {
      dbReset.exec('UPDATE calls SET cache_saved_usd = NULL, is_priced = NULL');
      dbReset.exec(
        "DELETE FROM ledger_meta WHERE key IN ('calls_wave1_cols_ready', 'calls_cache_saved_backfilled', 'calls_cache_saved_pricing_sig', 'rollup_cost_breakdown_ready', 'rollup_pricing_sig')"
      );
    } finally {
      dbReset.close();
    }

    const nodeRes = storage.ensureSqliteLedgerMigratedSync(ledgerJsonNode, {
      isElectronMainProcess: false
    });
    assert.equal(nodeRes.ok, true);
    const nodeProbe = storage.querySqliteAccountUsageTwoTierDataSync(ledgerJsonNode, {
      probeOnly: true,
      pricingSig: String(core.getPricingCatalogVersion())
    });
    assert.equal(
      nodeProbe.twoTierReady,
      true,
      'Non-Electron Node/CLI process must keep immediate full synchronous backfill'
    );
  } finally {
    storage.cancelIdleLedgerBackfills();
    storage.cancelIdleSqliteWalCheckpoints();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('W77-3: typing-predictor dynamically suspends listeners and MutationObserver on ag-lite-mode-change and resumes cleanly', async () => {
  const docListeners = new Map();
  const winListeners = new Map();
  let observerCount = 0;
  let disconnectCount = 0;
  let liteAttr = null;

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.connected = false;
    }
    observe() {
      this.connected = true;
      observerCount += 1;
    }
    disconnect() {
      if (this.connected) {
        this.connected = false;
        disconnectCount += 1;
      }
    }
  }

  const fakeEditor = {
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    isContentEditable: true,
    textContent: '请帮我检查',
    innerText: '请帮我检查',
    getAttribute(name) {
      if (name === 'contenteditable') return 'true';
      if (name === 'data-lexical-editor') return 'true';
      return null;
    },
    closest() {
      return null;
    },
    contains(n) {
      return n === fakeEditor;
    },
    getBoundingClientRect() {
      return { width: 320, height: 42, top: 10, left: 10, right: 330, bottom: 52 };
    }
  };

  const fakeDoc = {
    hidden: false,
    visibilityState: 'visible',
    activeElement: fakeEditor,
    documentElement: {
      getAttribute(name) {
        return name === 'data-ag-lite-mode' ? liteAttr : null;
      }
    },
    body: {
      getAttribute(name) {
        return name === 'data-ag-lite-mode' ? liteAttr : null;
      }
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const list = docListeners.get(ev.type);
      if (!list) return;
      for (const fn of Array.from(list)) fn(ev);
    },
    querySelectorAll(sel) {
      if (String(sel || '').includes('data-lexical-editor')) return [fakeEditor];
      return [];
    },
    querySelector(sel) {
      if (String(sel || '').includes('data-lexical-editor')) return fakeEditor;
      return null;
    },
    createRange() {
      return {
        selectNodeContents() {},
        setStart() {},
        setEnd() {},
        toString() {
          return '';
        }
      };
    },
    getSelection() {
      return {
        rangeCount: 1,
        isCollapsed: true,
        getRangeAt() {
          return {
            collapsed: true,
            startContainer: fakeEditor,
            startOffset: fakeEditor.textContent.length,
            endContainer: fakeEditor,
            endOffset: fakeEditor.textContent.length,
            cloneRange() {
              return {
                selectNodeContents() {},
                setStart() {},
                toString() {
                  return '';
                }
              };
            }
          };
        }
      };
    }
  };

  const fakeWin = {
    MutationObserver: FakeMutationObserver,
    location: { pathname: '/c/11111111-1111-4111-8111-111111111111', search: '' },
    getSelection: () => fakeDoc.getSelection(),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const list = winListeners.get(ev.type);
      if (!list) return;
      for (const fn of Array.from(list)) fn(ev);
    }
  };

  let aiCalls = 0;
  const ctrl = typingPredictorMod.createTypingPredictorController({
    document: fakeDoc,
    window: fakeWin,
    enabled: true,
    getPredictBackend: () => 'local_only',
    getRouteId: () => '11111111-1111-4111-8111-111111111111',
    getRecentTurns: () => [],
    requestPrediction: async () => {
      aiCalls += 1;
      return { ok: true, suggestion: '并验证' };
    }
  });

  try {
    ctrl.start();
    assert.equal(ctrl.isEnabled(), true);
    assert.equal(ctrl.getState().liteModeSuspended, false);
    assert.equal(ctrl.getState().inputListenersBound, true);
    assert.equal(docListeners.get('input')?.size, 1);

    ctrl.triggerInlineForEditor(fakeEditor, 'test');
    assert.ok(
      ctrl.getActiveSuggestion(fakeEditor).length > 0,
      'Local inline suggestion should show when active'
    );
    assert.equal(ctrl.getState().editorObserverActive, true);
    assert.ok(observerCount >= 1);

    liteAttr = 'true';
    fakeWin.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: true } });

    assert.equal(ctrl.getState().liteModeSuspended, true);
    assert.equal(ctrl.getState().inputListenersBound, false);
    assert.equal(ctrl.getState().editorObserverActive, false);
    assert.equal(ctrl.isEnabled(), false);
    assert.equal(ctrl.getActiveSuggestion(fakeEditor), '');
    assert.equal(docListeners.get('input')?.size || 0, 0);
    assert.ok(disconnectCount >= 1, 'Editor MutationObserver must be disconnected in lite mode');

    const skipTurn = await ctrl.notifyTurnCompleted({
      editorEl: fakeEditor,
      source: 'turn-completed'
    });
    assert.equal(skipTurn.skipped, true);
    assert.equal(skipTurn.reason, 'lite_mode_suspended');

    const obsBeforeInput = observerCount;
    ctrl.triggerInlineForEditor(fakeEditor, 'test_while_lite');
    assert.equal(
      observerCount,
      obsBeforeInput,
      'No MutationObserver may reattach while lite mode is active'
    );
    assert.equal(ctrl.getActiveSuggestion(fakeEditor), '');
    assert.equal(aiCalls, 0);

    liteAttr = null;
    fakeWin.dispatchEvent({ type: 'ag-lite-mode-change', detail: { enabled: false } });
    assert.equal(ctrl.getState().liteModeSuspended, false);
    assert.equal(ctrl.getState().inputListenersBound, true);
    assert.equal(ctrl.isEnabled(), true);
    assert.equal(docListeners.get('input')?.size, 1);

    ctrl.triggerInlineForEditor(fakeEditor, 'test_resumed');
    assert.ok(
      ctrl.getActiveSuggestion(fakeEditor).length > 0,
      'Prediction must resume after exiting lite mode'
    );
    assert.equal(ctrl.getState().editorObserverActive, true);
  } finally {
    ctrl.dispose();
  }
});
