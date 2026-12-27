'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const liveHost = require('../lib/live-host');
const installMod = require('../lib/install');
const { createSidebarAccountController } = require('../src/renderer/sidebar-account');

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
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w75-browser-'));
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,860',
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

test('W75-1: buildCdpTransportBootstrapScript yields to native-sidecar without CDP_BRIDGE_REBOUND', () => {
  let rejectedReason = null;
  const origInvoke = async () => ({ ok: true, from: 'native-sidecar' });
  const pendingMap = new Map();
  pendingMap.set('req-1', {
    timer: null,
    reject: (err) => {
      rejectedReason = err && err.message ? err.message : String(err);
    },
    resolve: () => {}
  });
  const sandbox = {
    window: {
      __AGContextMeterHostTransport: {
        backendSource: 'native-sidecar',
        version: '1.2.14',
        invoke: origInvoke
      },
      __AGContextMeterLive: {
        nativePlugin: true,
        backendSource: 'native-sidecar',
        version: '1.2.14'
      },
      __agMeterCdpPending: pendingMap,
      __agMeterCdpBridgeId: 'ag_cdp_native_1',
      location: { origin: 'http://127.0.0.1:41234' },
      dispatchEvent: () => {}
    },
    document: {
      documentElement: {
        getAttribute: (name) => (name === 'data-ag-native-plugin' ? 'true' : null)
      }
    },
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init && init.detail;
    },
    Map,
    Promise,
    Error,
    Number,
    String,
    Object,
    JSON,
    setTimeout,
    clearTimeout
  };

  const extScript = liveHost.buildCdpTransportBootstrapScript({
    token: 'ext-tok',
    origin: 'http://127.0.0.1:41234',
    version: '1.2.14',
    bridgeId: 'ag_cdp_ext_99',
    backendSource: 'live-host'
  });
  const extResult = vm.runInNewContext(extScript, sandbox);
  assert.equal(extResult, false);
  assert.equal(rejectedReason, null);
  assert.equal(pendingMap.size, 1);
  assert.equal(sandbox.window.__AGContextMeterHostTransport.backendSource, 'native-sidecar');
  assert.equal(sandbox.window.__AGContextMeterHostTransport.invoke, origInvoke);
  assert.equal(sandbox.window.__agMeterCdpBridgeId, 'ag_cdp_native_1');

  const nativeScript = liveHost.buildCdpTransportBootstrapScript({
    token: 'native-tok-2',
    origin: 'http://127.0.0.1:41234',
    version: '1.2.14',
    bridgeId: 'ag_cdp_native_2',
    backendSource: 'native-sidecar'
  });
  const nativeResult = vm.runInNewContext(nativeScript, sandbox);
  assert.equal(nativeResult, true);
  assert.equal(sandbox.window.__AGContextMeterHostTransport.backendSource, 'native-sidecar');
  assert.equal(sandbox.window.__agMeterCdpBridgeId, 'ag_cdp_native_2');
});

test('W75-2: external live-host bridge, reinject evaluator, hot-inject and --path guard yield to native-sidecar and isolate install roots', async () => {
  const cdpCalls = [];
  const fakeNativeCdpClient = {
    async call(method, params) {
      cdpCalls.push({ method, params });
      return {};
    },
    async evaluateValue(expr) {
      cdpCalls.push({ method: 'evaluateValue', expr });
      if (String(expr).includes('data-ag-native-plugin')) {
        if (String(expr).includes('ownerKind')) {
          return {
            mounted: true,
            suspended: false,
            ownerKind: 'native-sidecar',
            nativePluginActive: true,
            backendSource: 'native-sidecar',
            version: '1.2.14',
            port: 49999,
            pid: 9999,
            token: 'native-tok'
          };
        }
        return true;
      }
      return '';
    },
    async evaluate(expr) {
      cdpCalls.push({ method: 'evaluate', expr });
      if (String(expr).includes('data-ag-native-plugin')) {
        return { result: { value: true } };
      }
      return { result: { value: null } };
    },
    onEvent() {
      return () => {};
    },
    onClose() {
      return () => {};
    },
    close() {}
  };

  const samplePage = {
    id: 'page-native-1',
    type: 'page',
    title: 'Antigravity',
    url: 'http://127.0.0.1:42100/workbench',
    webSocketDebuggerUrl: 'ws://127.0.0.1:58321/devtools/page/page-native-1'
  };

  const extMgr = liveHost.createCdpBridgeManager({
    secret: 'ext-secret',
    getPort: () => 45001,
    backendSource: 'live-host',
    createCdpClientFn: async () => fakeNativeCdpClient
  });
  const attachRes = await extMgr.attachPage(samplePage);
  assert.equal(attachRes.ok, true);
  assert.equal(attachRes.skipped, true);
  assert.equal(attachRes.reason, 'native_plugin_active');
  assert.equal(
    cdpCalls.some((c) => c.method === 'Runtime.addBinding'),
    false
  );

  const verdict = await liveHost.evaluatePageNeedsReinject(samplePage, {
    expectedVer: '1.2.99',
    expectedPort: 45001,
    backendSource: 'live-host',
    cdpClientFactory: async () => fakeNativeCdpClient,
    probeOwnerHealthFn: async () => false
  });
  assert.equal(verdict.status, 'native_plugin_active');
  assert.equal(verdict.needsInject, false);
  assert.equal(verdict.ownedByAnother, true);
  assert.equal(verdict.skipped, true);

  const evalScriptsBeforeHot = cdpCalls.length;
  const hotReport = await installMod.tryHotInjectDetailed({
    targetPages: [samplePage],
    _createCdpClient: async () => fakeNativeCdpClient,
    stateDir: os.tmpdir(),
    bundleDir: ROOT,
    source: 'cli-watch',
    liveInfo: {
      port: 45001,
      token: 'ext-secret',
      origin: 'http://127.0.0.1:42100',
      origins: ['http://127.0.0.1:42100'],
      version: '1.2.14',
      backendSource: 'live-host',
      nativePlugin: false
    },
    liveVerified: true
  });
  assert.equal(hotReport.ok, true);
  assert.equal(hotReport.skipped, true);
  assert.equal(hotReport.reason, 'native_plugin_active');
  assert.equal(hotReport.injectedCount, 0);
  const newEvalCalls = cdpCalls.slice(evalScriptsBeforeHot);
  assert.equal(
    newEvalCalls.some((c) => String(c.expr || '').includes('__AGContextMeterLive=')),
    false
  );
  assert.equal(
    newEvalCalls.some((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument'),
    false
  );

  const pathMismatch = liveHost.doesCdpPortMatchCustomAsarPath(
    58321,
    'D:\\AntigravityContextViewer\\antigravity-test\\resources\\app.asar',
    {
      platform: 'win32',
      _inspectHostProcesses: () => [
        {
          pid: 1001,
          executablePath:
            'C:\\Users\\elvis\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
          commandLine:
            '"C:\\Users\\elvis\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe" --remote-debugging-port=58321'
        }
      ]
    }
  );
  assert.equal(pathMismatch.matched, false);
  assert.equal(pathMismatch.reason, 'target_install_path_mismatch');

  const targetNotRunning = liveHost.doesCdpPortMatchCustomAsarPath(
    58321,
    'D:\\AntigravityContextViewer\\antigravity-test\\resources\\app.asar',
    {
      platform: 'win32',
      _inspectHostProcesses: () => [
        {
          pid: 1002,
          executablePath:
            'C:\\Users\\elvis\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe',
          commandLine: '"C:\\Users\\elvis\\AppData\\Local\\Programs\\Antigravity\\Antigravity.exe"'
        }
      ]
    }
  );
  assert.equal(targetNotRunning.matched, false);
  assert.equal(targetNotRunning.reason, 'target_host_not_running');

  const pathMatched = liveHost.doesCdpPortMatchCustomAsarPath(
    58321,
    'D:\\AntigravityContextViewer\\antigravity-test\\resources\\app.asar',
    {
      platform: 'win32',
      _inspectHostProcesses: () => [
        {
          pid: 2001,
          executablePath: 'D:\\AntigravityContextViewer\\antigravity-test\\Antigravity.exe',
          commandLine:
            '"D:\\AntigravityContextViewer\\antigravity-test\\Antigravity.exe" --remote-debugging-port=58321'
        }
      ]
    }
  );
  assert.equal(pathMatched.matched, true);
});

test('W75-3: Compact Mode plan editor portal recovery, native renderer singleton lock, composer bar dedupe, and sidebar account LKG in real Chromium', async (t) => {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    t.skip('No local Chrome/Edge executable available');
    return;
  }

  const fixtureHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Antigravity Fixture</title></head>
<body class="dark">
  <div id="left-sidebar" style="width:240px;height:800px;display:flex;flex-direction:column;">
    <button data-testid="settings-button" type="button" style="width:200px;height:36px;">Settings</button>
  </div>
  <main data-testid="conversation-view" style="width:900px;height:760px;">
    <div id="pane-wrap">
      <form id="primary-composer" style="width:680px;height:68px;">
        <div contenteditable="true" data-lexical-editor="true">hello</div>
        <button data-testid="send-button" type="button">Send</button>
      </form>
    </div>
    <div id="plan-portal-host-container"></div>
  </main>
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
      window.__AGContextMeterHostTransport = {
        backendSource: 'native-sidecar',
        version: '1.2.14',
        capabilities: { nativePlugin: true },
        invoke: async (route) => {
          if (route === '/get-settings') return { ok: true, uiPreferences: { displayMode: 'compact' }, customPlan: null };
          if (route === '/accounts-overview') return { ok: true, accounts: [] };
          return { ok: true };
        }
      };
      window.__AGContextMeterLive = {
        port: 49900,
        token: 'native-test-tok',
        origin: window.location.origin,
        origins: [window.location.origin],
        version: '1.2.14',
        backendSource: 'native-sidecar',
        nativePlugin: true
      };
      window.__AGContextMeterHotReloadContext = {
        expectedVersion: '1.2.14',
        rendererBuildId: 'w75-build-1',
        source: 'native-sidecar',
        nativePlugin: true
      };
      return true;
    })()`);

    await cdp.eval(coreSrc);
    await cdp.eval(rendererSrc);

    const bootState = await cdp.eval(`(() => {
      const docFlag = document.documentElement.getAttribute('data-ag-native-plugin');
      const epoch1 = document.documentElement.getAttribute('data-ag-meter-instance');
      const host = document.getElementById('ag-context-meter');
      const hostFlag = host ? host.getAttribute('data-ag-native-plugin') : null;
      return { docFlag, epoch1, hostFlag, hasMountForTest: typeof window.__AGContextMeter?.mountPlanEditorPortalForTest === 'function' };
    })()`);
    assert.equal(bootState.docFlag, 'true');
    assert.equal(bootState.hostFlag, 'true');
    assert.ok(bootState.epoch1);
    assert.equal(bootState.hasMountForTest, true);

    await cdp.eval(`(() => {
      window.__AGContextMeterHostTransport = {
        backendSource: 'live-host',
        version: '1.2.14',
        invoke: async () => ({ ok: true })
      };
      window.__AGContextMeterLive = {
        port: 49901,
        token: 'ext-tok',
        origin: window.location.origin,
        version: '1.2.14',
        backendSource: 'live-host',
        nativePlugin: false
      };
      window.__AGContextMeterHotReloadContext = {
        expectedVersion: '1.2.14',
        rendererBuildId: 'w75-ext-rogue',
        source: 'cli-watch',
        nativePlugin: false
      };
      return true;
    })()`);
    await cdp.eval(rendererSrc);

    const epochAfterExtAttempt = await cdp.eval(
      `document.documentElement.getAttribute('data-ag-meter-instance')`
    );
    assert.equal(epochAfterExtAttempt, bootState.epoch1);

    const csbDedupeRes = await cdp.eval(`(() => {
      const form = document.getElementById('primary-composer');
      const orphan1 = document.createElement('div');
      orphan1.id = 'composer-status-bar';
      orphan1.textContent = 'orphan-ready';
      form.after(orphan1);
      const orphanClone = document.createElement('div');
      orphanClone.className = 'composer-status-bar ag-csb-pane-clone';
      orphanClone.setAttribute('data-ag-csb-pane-key', 'orphan-pane');
      orphan1.after(orphanClone);
      window.__AGContextMeter.ensureComposerStatusBarMountedForTest();
      const bars = Array.from(document.querySelectorAll('#composer-status-bar'));
      const clonesAfterPrimary = [];
      let sib = form.nextElementSibling;
      while (sib) {
        if (sib.classList && sib.classList.contains('ag-csb-pane-clone')) clonesAfterPrimary.push(sib);
        sib = sib.nextElementSibling;
      }
      return {
        barCount: bars.length,
        orphanRemoved: !orphan1.isConnected,
        clonesNextToPrimary: clonesAfterPrimary.length
      };
    })()`);
    assert.equal(csbDedupeRes.barCount, 1);
    assert.equal(csbDedupeRes.orphanRemoved, true);
    assert.equal(csbDedupeRes.clonesNextToPrimary, 0);

    const portalRes = await cdp.eval(`(() => {
      const host = document.getElementById('ag-context-meter');
      const mainShadow = host.shadowRoot;
      const sumBar = mainShadow.getElementById('plan-summary-bar');
      const detCard = mainShadow.getElementById('plan-detail-card');

      const fakeDialog = document.createElement('div');
      fakeDialog.setAttribute('role', 'dialog');
      fakeDialog.style.cssText = 'position:fixed;inset:0;display:flex;width:1000px;height:700px;';
      const fakeSidebar = document.createElement('div');
      fakeSidebar.style.cssText = 'width:220px;height:700px;display:flex;flex-direction:column;';
      const fakeNavList = document.createElement('div');
      fakeNavList.setAttribute('role', 'tablist');
      const navBtn1 = document.createElement('button');
      navBtn1.type = 'button';
      navBtn1.setAttribute('role', 'tab');
      navBtn1.textContent = 'General';
      const navBtn2 = document.createElement('button');
      navBtn2.type = 'button';
      navBtn2.setAttribute('role', 'tab');
      navBtn2.textContent = 'Account';
      fakeNavList.appendChild(navBtn1);
      fakeNavList.appendChild(navBtn2);
      fakeSidebar.appendChild(fakeNavList);
      const fakeContent = document.createElement('div');
      fakeContent.style.cssText = 'flex:1;height:700px;overflow:auto;';
      fakeDialog.appendChild(fakeSidebar);
      fakeDialog.appendChild(fakeContent);
      document.body.appendChild(fakeDialog);

      const hsCtrl = window.__AGContextMeter.getHostSettingsCtrlForTest();
      hsCtrl.syncModalMount();
      hsCtrl.openHostCompactionProgressPage();
      const cpShadow = hsCtrl.getCompactPageRoot();

      const cpStyle = document.createElement('style');
      cpStyle.id = 'ag-compact-extra-style-test';
      cpStyle.textContent = '.ag-compact-marker-test{opacity:1;}';
      cpShadow.appendChild(cpStyle);
      const cpOriginBox = document.createElement('div');
      cpOriginBox.id = 'cp-plan-origin-box';
      cpShadow.appendChild(cpOriginBox);
      if (sumBar) {
        sumBar.style.display = 'none';
        cpOriginBox.appendChild(sumBar);
      }
      if (detCard) {
        detCard.style.display = 'none';
        cpOriginBox.appendChild(detCard);
      }
      const inMainShadowAfterCompactMove = Boolean(mainShadow.getElementById('plan-summary-bar') || mainShadow.getElementById('plan-detail-card'));
      const foundViaCpShadow = Boolean(cpShadow.getElementById('plan-summary-bar') && cpShadow.getElementById('plan-detail-card'));

      const container = document.getElementById('plan-portal-host-container');
      const origPortalRoot = document.createElement('div');
      origPortalRoot.id = 'sim-portal-mount-1';
      container.appendChild(origPortalRoot);

      const mounted = window.__AGContextMeter.mountPlanEditorPortalForTest(origPortalRoot, { defaultExpanded: true });

      const portalSh = mounted && mounted.shadowRoot ? mounted.shadowRoot : null;
      const body = portalSh ? portalSh.querySelector('.ag-ph-plan-portal-body') : null;
      const mountedSum = body ? body.querySelector('#plan-summary-bar') : null;
      const mountedDet = body ? body.querySelector('#plan-detail-card') : null;
      const detDisplayStyle = mountedDet ? mountedDet.style.display : '';
      const detComputedDisplay = mountedDet ? getComputedStyle(mountedDet).display : '';
      const sumDisplayStyle = mountedSum ? mountedSum.style.display : '';
      const hasTierTrigger = Boolean(portalSh && portalSh.getElementById('direct-tier-trigger'));
      const hasCopiedCompactStyle = Boolean(portalSh && portalSh.getElementById('ag-compact-extra-style-test'));
      const hasRedesignStyle = Boolean(portalSh && portalSh.getElementById('ag-plan-page-redesign-styles'));

      const container2 = document.createElement('div');
      container2.id = 'sim-portal-mount-2';
      container.appendChild(container2);
      const mounted2 = window.__AGContextMeter.mountPlanEditorPortalForTest(container2, { defaultExpanded: true });
      const remountedDet = mounted2 && mounted2.shadowRoot ? mounted2.shadowRoot.getElementById('plan-detail-card') : null;
      const remountedVisible = Boolean(remountedDet && remountedDet.style.display !== 'none');

      if (mounted2 && typeof mounted2.destroy === 'function') mounted2.destroy();
      const restoredToCpRoot = Boolean(cpOriginBox.querySelector('#plan-summary-bar') && cpOriginBox.querySelector('#plan-detail-card'));
      fakeDialog.remove();

      return {
        inMainShadowAfterCompactMove,
        foundViaCpShadow,
        mountedOk: Boolean(mounted && mountedSum && mountedDet),
        detDisplayStyle,
        detComputedDisplay,
        sumDisplayStyle,
        hasTierTrigger,
        hasCopiedCompactStyle,
        hasRedesignStyle,
        remountedVisible,
        restoredToCpRoot
      };
    })()`);

    assert.equal(portalRes.inMainShadowAfterCompactMove, false);
    assert.equal(portalRes.foundViaCpShadow, true);
    assert.equal(portalRes.mountedOk, true);
    assert.notEqual(portalRes.detDisplayStyle, 'none');
    assert.notEqual(portalRes.detComputedDisplay, 'none');
    assert.notEqual(portalRes.sumDisplayStyle, 'none');
    assert.equal(portalRes.hasTierTrigger, true);
    assert.equal(portalRes.hasCopiedCompactStyle, true);
    assert.equal(portalRes.hasRedesignStyle, true);
    assert.equal(portalRes.remountedVisible, true);
    assert.equal(portalRes.restoredToCpRoot, true);

    const sidebarSrc = readRepoFile('src/renderer/sidebar-account.js');
    const lkgRes = await cdp.eval(`(() => {
      const mod = { exports: {} };
      const fn = new Function('module', 'exports', ${JSON.stringify(sidebarSrc)});
      fn(mod, mod.exports);
      const { createSidebarAccountController } = mod.exports;
      let curState = {
        accounts: [
          {
            accountId: 'acc-1',
            email: 'echenge0209@gmail.com',
            name: 'nan C',
            planLabel: 'Google AI Ultra 20x',
            tierName: 'Google AI Ultra 20x',
            tierCode: 'ULTRA',
            multiplier: 20,
            isActive: true
          }
        ],
        activeAccount: null,
        quotaView: null,
        planStatus: { tierKey: 'ultra', planTierOverride: 'ultra_20x', multiplier: 20, tierName: 'Google AI Ultra 20x' },
        lang: 'zh-CN',
        busy: false,
        hideEmail: false
      };
      const dict = {
        'sidebarAccount.unsigned': '未识别当前账号',
        'sidebarAccount.clickToSignIn': '点击登录',
        'sidebarAccount.quickSwitch': '快速切换',
        'sidebarAccount.triggerAria': '账号',
        'sidebarAccount.refreshActive': '刷新',
        'sidebarAccount.refreshing': '刷新中',
        'sidebarAccount.addAccount': '添加账号',
        'sidebarAccount.settings': '设置',
        'sidebarAccount.language': '语言',
        'sidebarAccount.emptyAccounts': '暂无账号',
        'accountsPage.navLabel': '账号管理'
      };
      const ctrl = createSidebarAccountController({
        t: (k) => (Object.hasOwn(dict, k) ? dict[k] : k),
        getState: () => curState
      });
      const started = ctrl.start({ watchDom: false });
      const sr = ctrl.getShadowRoot();
      const name1 = sr.getElementById('ag-sa-name').textContent;
      const plan1 = sr.getElementById('ag-sa-plan').textContent;
      const st1 = ctrl.getStateForTest();

      curState = {
        ...curState,
        accounts: [],
        activeAccount: null,
        quotaView: null,
        planStatus: null
      };
      ctrl.render(true);
      const nameAfterEmpty = sr.getElementById('ag-sa-name').textContent;
      const planAfterEmpty = sr.getElementById('ag-sa-plan').textContent;
      const stAfterEmpty = ctrl.getStateForTest();

      curState = {
        ...curState,
        accounts: [{ accountId: 'acc-2', email: 'other@example.com', name: 'Other', isActive: false }],
        activeAccount: null,
        quotaView: null,
        planStatus: null
      };
      ctrl.render(true);
      const nameAfterInactiveList = sr.getElementById('ag-sa-name').textContent;
      const stAfterInactiveList = ctrl.getStateForTest();

      curState = {
        ...curState,
        accounts: [],
        activeAccount: null,
        explicitSignedOut: true
      };
      ctrl.render(true);
      const nameAfterExplicitSignOut = sr.getElementById('ag-sa-name').textContent;
      const stAfterExplicitSignOut = ctrl.getStateForTest();
      ctrl.dispose();

      return {
        started,
        name1,
        plan1,
        st1UsingLkg: st1.usingLkgActiveAccount,
        nameAfterEmpty,
        planAfterEmpty,
        stAfterEmptyUsingLkg: stAfterEmpty.usingLkgActiveAccount,
        stAfterEmptyEmail: stAfterEmpty.lastKnownActiveEmail,
        nameAfterInactiveList,
        stAfterInactiveUsingLkg: stAfterInactiveList.usingLkgActiveAccount,
        nameAfterExplicitSignOut,
        stAfterSignOutUsingLkg: stAfterExplicitSignOut.usingLkgActiveAccount
      };
    })()`);

    assert.equal(lkgRes.started, true);
    assert.equal(lkgRes.name1, 'nan C');
    assert.equal(lkgRes.plan1, '20x ULTRA');
    assert.equal(lkgRes.st1UsingLkg, false);
    assert.equal(lkgRes.nameAfterEmpty, 'nan C');
    assert.equal(lkgRes.planAfterEmpty, '20x ULTRA');
    assert.equal(lkgRes.stAfterEmptyUsingLkg, true);
    assert.equal(lkgRes.stAfterEmptyEmail, 'echenge0209@gmail.com');
    assert.equal(lkgRes.nameAfterInactiveList, 'nan C');
    assert.equal(lkgRes.stAfterInactiveUsingLkg, true);
    assert.equal(lkgRes.nameAfterExplicitSignOut, '未识别当前账号');
    assert.equal(lkgRes.stAfterSignOutUsingLkg, false);
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
});

test('W75-4: source contract guards verify cross-root el() lookup in mountPlanEditorPortal and no bare shadow-only query', () => {
  const mainSrc = readRepoFile('src/renderer/main.js');
  const idx = mainSrc.indexOf('function mountPlanEditorPortal(');
  assert.ok(idx > 0);
  const block = mainSrc.slice(idx, idx + 4500);
  assert.equal(
    block.includes("['plan-summary-bar', 'plan-detail-card'].map(id => shadow.getElementById(id))"),
    false
  );
  assert.equal(block.includes('findPlanNode'), true);
  assert.equal(block.includes('getPluginSearchRoots'), true);
  assert.equal(block.includes('activePlanEditorPortalCleanup'), true);
  assert.equal(typeof createSidebarAccountController, 'function');
});
