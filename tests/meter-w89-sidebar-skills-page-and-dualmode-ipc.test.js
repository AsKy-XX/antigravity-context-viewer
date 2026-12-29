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
const vm = require('node:vm');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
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

function extractTopLevelFunction(source, funcHeader) {
  const start = source.indexOf(funcHeader);
  assert.notEqual(start, -1, `Missing function header: ${funcHeader}`);
  const parenStart = source.indexOf('(', start);
  assert.notEqual(parenStart, -1, `Missing opening paren: ${funcHeader}`);
  let pDepth = 0;
  let parenEnd = -1;
  let pStr = '';
  let pEsc = false;
  for (let i = parenStart; i < source.length; i += 1) {
    const ch = source[i];
    if (pStr) {
      if (pEsc) {
        pEsc = false;
        continue;
      }
      if (ch === '\\') {
        pEsc = true;
        continue;
      }
      if (ch === pStr) pStr = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      pStr = ch;
      continue;
    }
    if (ch === '(') pDepth += 1;
    else if (ch === ')') {
      pDepth -= 1;
      if (pDepth === 0) {
        parenEnd = i;
        break;
      }
    }
  }
  assert.notEqual(parenEnd, -1, `Unclosed parameter list: ${funcHeader}`);
  const braceIdx = source.indexOf('{', parenEnd);
  assert.notEqual(braceIdx, -1, `Missing opening brace: ${funcHeader}`);
  let depth = 0;
  let inStr = '';
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = braceIdx; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] || '';
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === inStr) inStr = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function body: ${funcHeader}`);
}

function extractConstBlock(source, declHeader) {
  const start = source.indexOf(declHeader);
  assert.notEqual(start, -1, `Missing declaration: ${declHeader}`);
  const end = source.indexOf('});', start);
  assert.notEqual(end, -1, `Missing closing }); for: ${declHeader}`);
  return source.slice(start, end + 3);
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
    '\nwindow.__W89_I18N__ = { tForLang, t, makeT: (l) => (k, v) => tForLang(l, k, v), PANEL_LOCALE_BUNDLES };\n'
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w89-e2e-'));
  const width = opts.width || 1360;
  const height = opts.height || 880;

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

test('W89-1: Zero-comment hygiene, Object.hasOwn, UI theme token gate, i18n navLabel, and main.js wiring checks', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  for (const rel of [
    'src/renderer/skills-manager-ui.js',
    'tests/meter-w89-sidebar-skills-page-and-dualmode-ipc.test.js'
  ]) {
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

  const tokenAudit = auditUiThemeTokens({ rootDir: ROOT });
  assert.equal(
    tokenAudit.ok,
    true,
    `UI theme token audit must pass with 0 violations, got: ${JSON.stringify(tokenAudit.violations)}`
  );

  const i18nSrc = readRepoFile('src/renderer/i18n.js');
  assert.ok(i18nSrc.includes('"skillsManager.navLabel"'));
  const localesDir = path.join(ROOT, 'src', 'renderer', 'locales');
  const localeFiles = fs.readdirSync(localesDir).filter((f) => f.endsWith('.json'));
  assert.equal(localeFiles.length, 29);
  for (const lf of localeFiles) {
    const data = JSON.parse(fs.readFileSync(path.join(localesDir, lf), 'utf8'));
    assert.equal(typeof data['skillsManager.navLabel'], 'string', `${lf} missing navLabel`);
    assert.ok(data['skillsManager.navLabel'].trim().length > 0, `${lf} empty navLabel`);
  }
  const packed = JSON.parse(readRepoFile('i18n/panel-locales-packed.json'));
  const packedKeys = JSON.parse(packed.keysJson);
  assert.ok(packedKeys.includes('skillsManager.navLabel'));

  const mainSrc = readRepoFile('src/renderer/main.js');
  assert.ok(mainSrc.includes('turnStateDbContext: null'));
  assert.ok(mainSrc.includes('function recordTurnStateDbContext('));
  assert.ok(mainSrc.includes('turnStateDbContext,'));
  assert.ok(mainSrc.includes('breakdownPending,'));
  assert.ok(mainSrc.includes('needCompactFullFallbackNow'));
  assert.ok(mainSrc.includes('needCompactFullFallback'));
  assert.ok(mainSrc.includes("'ag-skills-manager-page'"));
  assert.ok(mainSrc.includes("'ag-sidebar-skills-btn'"));
  assert.ok(mainSrc.includes('function syncSkillsManagerSidebarPage('));
  assert.ok(mainSrc.includes('skillsManagerPageCtrl?.closeFullPage?.({ viaNativeNav: true })'));

  const css = skillsUiMod.buildSkillsManagerCss();
  assert.ok(css.includes(`#${skillsUiMod.SKILLS_FULLPAGE_ID}`));
  assert.ok(css.includes(`#${skillsUiMod.SIDEBAR_SKILLS_BTN_ID}`));
  assert.ok(css.includes('--ag-host-bg'));
  assert.ok(css.includes('--ag-host-accent-soft-bg'));
  assert.ok(css.includes('--ag-host-accent-border'));
});

test('W89-2: Dual-mode native-sidecar + electron-ipc avoids deadlock, prefers IPC when matching/unversioned, and fails over in ~2.5s on hanging hot-reload transport', async () => {
  const mainSrc = readRepoFile('src/renderer/main.js');
  const hostTransportSrc = readRepoFile('src/renderer/host-transport.js');

  const hasLiveFn = extractTopLevelFunction(mainSrc, 'function hasLiveHttpBridge()');
  const shouldPreferFn = extractTopLevelFunction(mainSrc, 'function shouldPreferLiveHost(');
  const callBackendFn = extractTopLevelFunction(mainSrc, 'async function callBackendWithPriority(');
  const routeMapDecl = extractConstBlock(mainSrc, 'const RSI_IPC_METHOD_BY_ROUTE = Object.freeze(');
  const invokePluginFn = extractTopLevelFunction(
    mainSrc,
    'async function invokePluginBackendRoute('
  );

  let deadTransportCalls = 0;
  let ipcCalls = 0;
  const deadNativeTransport = {
    backendSource: 'native-sidecar',
    version: '1.2.28',
    capabilities: { skillsManager: true },
    invoke() {
      deadTransportCalls += 1;
      return new Promise(() => {});
    }
  };

  const makeSandbox = ({
    transport = deadNativeTransport,
    ipcBackendVersion = '',
    rendererVersion = '1.2.28',
    preferLiveHost = false,
    hasIpcApi = true
  } = {}) => {
    const fakeWindow = {
      __AGContextMeterLive: undefined,
      __AGContextMeterHotReloadContext: preferLiveHost ? { preferLiveHost: true } : undefined,
      contextMeterAPI: hasIpcApi
        ? {
            skillsManagerAction: async (body) => {
              ipcCalls += 1;
              return { ok: true, via: 'electron-ipc', action: body?.action || '' };
            }
          }
        : undefined
    };
    const sandbox = {
      window: fakeWindow,
      globalThis: null,
      console,
      URL,
      Set,
      Map,
      WeakMap,
      Promise,
      Date,
      Object,
      Array,
      Number,
      String,
      Boolean,
      RegExp,
      JSON,
      Math,
      Error,
      AbortController,
      setTimeout,
      clearTimeout,
      METER_RENDERER_VERSION: rendererVersion,
      failedLiveHostRoutes: new Set(),
      backendStatus: { liveHealthy: true, ipcBackendVersion },
      syncObservedBackendMeta: () => {}
    };
    sandbox.globalThis = sandbox;
    sandbox.__AGContextMeterHostTransport = transport;
    vm.createContext(sandbox);
    vm.runInContext(
      `${hostTransportSrc}\n${hasLiveFn}\n${shouldPreferFn}\n${callBackendFn}\n${routeMapDecl}\n${invokePluginFn}\n` +
        `this.shouldPreferLiveHost = shouldPreferLiveHost;\n` +
        `this.callBackendWithPriority = callBackendWithPriority;\n` +
        `this.invokePluginBackendRoute = invokePluginBackendRoute;\n`,
      sandbox
    );
    return sandbox;
  };

  const sbDualSame = makeSandbox({ ipcBackendVersion: '', rendererVersion: '1.2.28' });
  assert.equal(sbDualSame.shouldPreferLiveHost(true, '/skills-manager-action'), false);
  const t0 = Date.now();
  const rDual = await sbDualSame.invokePluginBackendRoute('/skills-manager-action', {
    action: 'list'
  });
  const dualElapsedMs = Date.now() - t0;
  assert.equal(rDual.ok, true);
  assert.equal(rDual.via, 'electron-ipc');
  assert.equal(
    deadTransportCalls,
    0,
    'Hanging native-sidecar must not be invoked when IPC matches'
  );
  assert.equal(ipcCalls, 1);
  assert.ok(dualElapsedMs < 100, `Expected <100ms via electron-ipc, got ${dualElapsedMs}ms`);

  const sbDualMatchedVer = makeSandbox({ ipcBackendVersion: '1.2.28', rendererVersion: '1.2.28' });
  assert.equal(sbDualMatchedVer.shouldPreferLiveHost(true, '/session-timeline'), false);

  const sbHotReload = makeSandbox({
    transport: {
      backendSource: 'native-sidecar',
      version: '1.2.29',
      invoke() {
        deadTransportCalls += 1;
        return new Promise(() => {});
      }
    },
    ipcBackendVersion: '1.2.28',
    rendererVersion: '1.2.29',
    preferLiveHost: false
  });
  assert.equal(sbHotReload.shouldPreferLiveHost(true, '/skills-manager-action'), true);
  const t1 = Date.now();
  let fallbackErr = null;
  const rFailover = await sbHotReload.callBackendWithPriority({
    ipcCall: () => sbHotReload.window.contextMeterAPI.skillsManagerAction({ action: 'list' }),
    liveRoute: '/skills-manager-action',
    liveBody: { action: 'list' },
    onFallback: (err) => {
      fallbackErr = err;
    }
  });
  const failoverElapsedMs = Date.now() - t1;
  assert.equal(rFailover.source, 'electron-ipc');
  assert.equal(rFailover.result.ok, true);
  assert.equal(rFailover.result.via, 'electron-ipc');
  assert.ok(fallbackErr && /HOST_TRANSPORT_FAILOVER_TIMEOUT/.test(String(fallbackErr.message)));
  assert.equal(sbHotReload.backendStatus.liveHealthy, false);
  assert.equal(sbHotReload.failedLiveHostRoutes.has('/skills-manager-action'), true);
  assert.ok(
    failoverElapsedMs >= 2300 && failoverElapsedMs < 4500,
    `Expected ~2.5s failover, got ${failoverElapsedMs}ms`
  );

  const t2 = Date.now();
  const rAfterFailover = await sbHotReload.invokePluginBackendRoute('/skills-manager-action', {
    action: 'list'
  });
  const afterMs = Date.now() - t2;
  assert.equal(rAfterFailover.via, 'electron-ipc');
  assert.ok(
    afterMs < 100,
    `Subsequent call after failover must skip dead sidecar (<100ms), got ${afterMs}ms`
  );

  let pureSidecarCalls = 0;
  const sbPureSidecar = makeSandbox({
    transport: {
      backendSource: 'native-sidecar',
      version: '1.2.29',
      async invoke(route, body) {
        pureSidecarCalls += 1;
        return { ok: true, via: 'native-sidecar', route, action: body?.action };
      }
    },
    hasIpcApi: false
  });
  assert.equal(sbPureSidecar.shouldPreferLiveHost(false, '/skills-manager-action'), true);
  const rPure = await sbPureSidecar.invokePluginBackendRoute('/skills-manager-action', {
    action: 'list'
  });
  assert.equal(rPure.ok, true);
  assert.equal(rPure.via, 'native-sidecar');
  assert.equal(pureSidecarCalls, 1);
});

test(
  'W89-3: Headless Chromium E2E verifies left-sidebar peer Skills & Plugins page placement, theme redesign, caching, mutual exclusion, narrow-rail, and Settings redirect',
  { timeout: 60000 },
  async (t) => {
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    :root {
      --ag-host-bg: #181818;
      --ag-host-card: #222225;
      --ag-host-surface: #202024;
      --ag-host-surface-elevated: #27272b;
      --ag-host-surface-inset: #141416;
      --ag-panel-popover-bg: #26262a;
      --ag-panel-popover-fg: #f4f4f5;
      --ag-panel-row-bg: rgba(255, 255, 255, 0.04);
      --ag-host-fg: #f4f4f5;
      --ag-host-fg-secondary: #a1a1aa;
      --ag-host-fg-muted: #8e8e98;
      --ag-host-border: rgba(255, 255, 255, 0.08);
      --ag-host-control-border: rgba(255, 255, 255, 0.14);
      --ag-host-placeholder: #71717a;
      --ag-host-accent: #7c3aed;
      --ag-host-accent-soft: rgba(124, 58, 237, 0.18);
      --ag-host-accent-soft-bg: rgba(124, 58, 237, 0.18);
      --ag-host-accent-border: rgba(124, 58, 237, 0.45);
      --ag-host-accent-text: #c4b5fd;
      --ag-host-accent-on-soft: #ddd6fe;
      --foreground: #f4f4f5;
      --secondary-foreground: #a1a1aa;
      --sidebar-secondary: rgba(255, 255, 255, 0.09);
      --sidebar-muted: rgba(255, 255, 255, 0.055);
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 1360px;
      height: 880px;
      background: var(--ag-host-bg);
      color: var(--ag-host-fg);
      font-family: system-ui, -apple-system, sans-serif;
    }
    .agy-shell {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
    }
    .titlebar-row {
      height: 38px;
      flex: 0 0 38px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 12px;
      background: #181818;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      box-sizing: border-box;
    }
    .workspace-row {
      flex: 1 1 auto;
      display: flex;
      min-height: 0;
    }
    aside[data-testid="left-sidebar"] {
      width: 248px;
      flex: 0 0 248px;
      background: #151517;
      border-right: 1px solid rgba(255, 255, 255, 0.08);
      padding: 10px 8px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    [data-testid="sidebar-navigation-items"] {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .nav-btn {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      height: 32px;
      padding: 0 10px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: var(--secondary-foreground);
      font-size: 13px;
      font-weight: 400;
      line-height: 18px;
      cursor: pointer;
      box-sizing: border-box;
      text-align: left;
    }
    .nav-btn.is-active {
      background: var(--sidebar-secondary);
      color: var(--foreground);
    }
    .conv-list {
      margin-top: 10px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .agy-sheet {
      flex: 1 1 auto;
      min-width: 0;
      background: #181818;
      padding: 24px;
      box-sizing: border-box;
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
      width: 880px;
      height: 580px;
      display: flex;
      border-radius: 14px;
      overflow: hidden;
      background: #1a1a1d;
      border: 1px solid rgba(255, 255, 255, 0.12);
    }
    #ag-cm-host-settings-page {
      width: 100%;
      height: 100%;
      overflow: auto;
    }
  </style>
  <script src="/i18n.js"></script>
  <script src="/insights-and-views.js"></script>
  <script src="/community-lounge.js"></script>
  <script src="/context-settings-ui.js"></script>
  <script src="/skills-manager-ui.js"></script>
</head>
<body>
  <div class="agy-shell">
    <div class="titlebar-row shrink-0" data-testid="title-menu-bar">
      <button type="button" data-testid="sidebar-toggle">☰</button>
      <div data-testid="custom-window-controls" style="width:120px;height:36px;"></div>
    </div>
    <div class="workspace-row">
      <aside data-testid="left-sidebar" class="bg-sidebar">
        <div data-testid="sidebar-navigation-items" class="flex-col">
          <button type="button" class="nav-btn" data-testid="automations-button">
            <svg width="16" height="16" viewBox="0 0 24 24"></svg>
            <span class="truncate">自动化</span>
          </button>
          <button type="button" class="nav-btn" data-testid="plugins-button">
            <svg width="16" height="16" viewBox="0 0 24 24"></svg>
            <span class="truncate">插件</span>
          </button>
          <button type="button" class="nav-btn" data-testid="plugin-sidebar-item">
            <svg width="16" height="16" viewBox="0 0 24 24"></svg>
            <span class="truncate">AGY-Context</span>
          </button>
          <button type="button" class="nav-btn" data-testid="plugin-sidebar-item">
            <svg width="16" height="16" viewBox="0 0 24 24"></svg>
            <span class="truncate">Canva</span>
          </button>
        </div>
        <div class="conv-list">
          <a href="/c/conv-1" class="nav-btn left-nav-item bg-sidebar-secondary active" data-session-id="conv-1" aria-current="page">当前活跃会话</a>
        </div>
      </aside>
      <main class="agy-sheet" data-testid="conversation-view">
        <div id="composer-status-bar" style="height:28px;background:#222;">状态条</div>
      </main>
    </div>
  </div>
  <script>
    const zhT = window.__W89_I18N__.makeT('zh-CN');
    window.__W89_CALLS__ = 0;
    window.__W89_SLOW_NEXT__ = false;

    const mockItems = [
      {
        kind: 'skill',
        scope: 'user',
        id: 'old-dormant-skill',
        name: 'Old Dormant Skill',
        description: 'Unused helper waiting to be cold vaulted',
        status: 'active',
        enabled: true,
        canVault: true,
        catalogTokens: 90,
        estimatedTokens: 640,
        usageCount: 0,
        dormantDays: 42,
        isDormant: true
      },
      {
        kind: 'skill',
        scope: 'agents',
        id: 'vaulted-tool',
        name: 'Vaulted Tool',
        description: 'Previously cold-vaulted skill',
        status: 'vaulted',
        enabled: false,
        canVault: true,
        catalogTokens: 70,
        estimatedTokens: 480,
        usageCount: 3,
        dormantDays: 14,
        isDormant: false
      },
      {
        kind: 'plugin',
        scope: 'plugin',
        id: 'third-party-ext',
        name: 'Third Party Ext',
        description: 'Sample third-party plugin entry',
        status: 'active',
        enabled: true,
        canVault: false,
        canToggle: true,
        isSelf: false,
        version: '1.0.2',
        ruleFilesCount: 2,
        estimatedTokens: 160
      }
    ];
    const mockSummary = {
      activeSkillsCount: 1,
      vaultedSkillsCount: 1,
      dormantSkillsCount: 1,
      activeCatalogTokens: 90,
      activeFullTokens: 640,
      savedCatalogTokens: 70,
      pluginsCount: 1,
      enabledPluginsCount: 1,
      disabledPluginsCount: 0
    };

    const insightsCtrl = window.AGInsightsAndViews.createSidebarInsightsHostController({
      document,
      window,
      lang: 'zh-CN',
      tokenData: { summary: { totalTokens: 1000 }, dailyMap: {}, crossSessionInsights: { sessionArchives: [] } },
      liveState: {},
      accountState: { activeAccount: null, accounts: [] },
      onRouteChange: (ev) => {
        if (ev?.active) {
          communityCtrl.closeFullPage({ viaNativeNav: true });
          skillsCtrl.closeFullPage({ viaNativeNav: true });
        }
      }
    });

    const communityCtrl = window.AGCommunityLounge.createCommunityLoungeController({
      document,
      window,
      lang: 'zh-CN',
      sidebarEntryVisible: true,
      t: zhT,
      resolveTheme: () => document.documentElement.getAttribute('data-theme') || 'dark',
      fetchLoungeFeed: async () => ({ ok: true, threads: [], openIssuesCount: 0, openPrsCount: 0 }),
      onBeforeOpenFullPage: () => {
        insightsCtrl.closeContextDetails({ viaNativeNav: true });
        insightsCtrl.closeProfileHome({ viaNativeNav: true });
        skillsCtrl.closeFullPage({ viaNativeNav: true });
      }
    });

    const skillsCtrl = window.AGSkillsManagerUI.createSidebarSkillsManagerController({
      document,
      window,
      lang: 'zh-CN',
      t: zhT,
      resolveTheme: () => document.documentElement.getAttribute('data-theme') || 'dark',
      invokeAction: async (body) => {
        window.__W89_CALLS__ += 1;
        if (window.__W89_SLOW_NEXT__) {
          await new Promise((r) => setTimeout(r, 350));
        }
        return { ok: true, summary: mockSummary, items: mockItems };
      },
      onBeforeOpenFullPage: () => {
        insightsCtrl.closeContextDetails({ viaNativeNav: true });
        insightsCtrl.closeProfileHome({ viaNativeNav: true });
        communityCtrl.closeFullPage({ viaNativeNav: true });
      }
    });

    insightsCtrl.syncMount('zh-CN');
    communityCtrl.syncMount('zh-CN');
    skillsCtrl.syncMount('zh-CN');

    document.querySelector('[data-session-id="conv-1"]')?.addEventListener('click', (ev) => {
      ev.preventDefault();
    });

    window.__W89_CTRLS__ = { insightsCtrl, communityCtrl, skillsCtrl };

    window.__W89_OPEN_SETTINGS_AND_CLICK_SKILLS__ = () => {
      const portal = document.createElement('div');
      portal.id = 'w89-settings-portal';
      portal.setAttribute('data-base-ui-portal', '');
      const modal = document.createElement('div');
      modal.className = 'settings-modal-container';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('data-testid', 'settings-modal');
      const closeBtn = document.createElement('button');
      closeBtn.setAttribute('data-testid', 'settings-close');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => portal.remove());
      modal.appendChild(closeBtn);
      const hostPage = document.createElement('section');
      hostPage.id = 'ag-cm-host-settings-page';
      const sr = hostPage.attachShadow({ mode: 'open' });
      const st = document.createElement('style');
      st.textContent = window.AGContextSettingsUI.buildNativeSettingsPageCss();
      sr.appendChild(st);
      const wrap = document.createElement('div');
      wrap.innerHTML = window.AGContextSettingsUI.buildNativeSettingsPageHtml();
      while (wrap.firstChild) sr.appendChild(wrap.firstChild);
      modal.appendChild(hostPage);
      portal.appendChild(modal);
      document.body.appendChild(portal);

      window.AGContextSettingsUI.initContextSettingsUI(sr, {
        t: zhT,
        onAction: (actionName) => {
          if (actionName === 'openSkillsManager') {
            closeBtn.click();
            skillsCtrl.openFullPage();
          }
        }
      });
      window.AGContextSettingsUI.renderContextSettingsUI(sr, {
        t: zhT,
        settings: { desktopUiTogglesAvailable: true },
        status: {}
      });
      const kernelTab = sr.querySelector('[data-ag-ns-flat-trigger="kernel"]');
      kernelTab?.click();
      const openBtn = sr.getElementById('ag-ns-btn-open-skills-manager');
      openBtn?.click();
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
      '/insights-and-views.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/insights-and-views.js')
      },
      '/community-lounge.js': {
        contentType: 'application/javascript; charset=utf-8',
        body: readRepoFile('src/renderer/community-lounge.js')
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

        const sidebar = document.querySelector('aside[data-testid="left-sidebar"]');
        const titlebar = document.querySelector('[data-testid="title-menu-bar"]');
        const insightsBtn = document.getElementById('ag-sidebar-insights-btn');
        const communityBtn = document.getElementById('ag-sidebar-community-btn');
        const skillsBtn = document.getElementById('ag-sidebar-skills-btn');
        const agyItem = document.querySelector('[data-testid="plugin-sidebar-item"]');

        const sbRect = sidebar.getBoundingClientRect();
        const titleRect = titlebar.getBoundingClientRect();
        const insRect = insightsBtn.getBoundingClientRect();
        const comRect = communityBtn.getBoundingClientRect();
        const smRect = skillsBtn.getBoundingClientRect();
        const agyRect = agyItem.getBoundingClientRect();
        const comCs = getComputedStyle(communityBtn);
        const smCs = getComputedStyle(skillsBtn);

        const placement = {
          labelText: skillsBtn.querySelector('.ag-sidebar-skills-label')?.textContent || '',
          insTop: Math.round(insRect.top),
          comTop: Math.round(comRect.top),
          comBottom: Math.round(comRect.bottom),
          smTop: Math.round(smRect.top),
          smBottom: Math.round(smRect.bottom),
          agyTop: Math.round(agyRect.top),
          smHeight: Math.round(smRect.height),
          comHeight: Math.round(comRect.height),
          smFontSize: smCs.fontSize,
          comFontSize: comCs.fontSize
        };

        skillsBtn.click();
        await new Promise((r) => setTimeout(r, 40));
        await raf2();

        const smPage = document.getElementById('ag-skills-manager-page');
        const smPageRect = smPage.getBoundingClientRect();
        const statCard = smPage.querySelector('.ag-sm-stat');
        const searchInput = smPage.querySelector('.ag-sm-search');
        const activeTab = smPage.querySelector('.ag-sm-tab[aria-selected="true"]');
        const accentBtn = smPage.querySelector('.ag-sm-btn.is-accent');
        const csbBar = document.getElementById('composer-status-bar');

        const darkPage = {
          visible: !smPage.hidden,
          pageLeft: Math.round(smPageRect.left),
          sidebarRight: Math.round(sbRect.right),
          pageTop: Math.round(smPageRect.top),
          titleBottom: Math.round(titleRect.bottom),
          pageWidth: Math.round(smPageRect.width),
          pageHeight: Math.round(smPageRect.height),
          rowsLoaded: smPage.querySelectorAll('.ag-sm-row').length,
          pageBg: sampleRgba(getComputedStyle(smPage).backgroundColor),
          statBg: sampleRgba(getComputedStyle(statCard).backgroundColor),
          searchBorder: sampleRgba(getComputedStyle(searchInput).borderTopColor),
          activeTabBg: sampleRgba(getComputedStyle(activeTab).backgroundColor),
          activeTabBorder: sampleRgba(getComputedStyle(activeTab).borderTopColor),
          accentBtnBg: sampleRgba(getComputedStyle(accentBtn).backgroundColor),
          csbHiddenByCss: getComputedStyle(csbBar).display === 'none',
          skillsBtnActive: skillsBtn.getAttribute('data-active'),
          skillsBtnAriaCurrent: skillsBtn.getAttribute('aria-current'),
          fullPageAttr: document.documentElement.getAttribute('data-om-fullpage-active')
        };

        document.documentElement.setAttribute('data-theme', 'light');
        document.documentElement.style.setProperty('--ag-host-bg', '#f9fafb');
        document.documentElement.style.setProperty('--ag-host-card', '#ffffff');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await raf2();
        const lightPageBg = sampleRgba(getComputedStyle(smPage).backgroundColor);

        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.setProperty('--ag-host-bg', '#181818');
        document.documentElement.style.setProperty('--ag-host-card', '#222225');
        window.dispatchEvent(new CustomEvent('ag-host-theme-palette-change'));
        await raf2();

        window.__W89_SLOW_NEXT__ = true;
        skillsBtn.click();
        await raf2();
        const closedAfterToggle = smPage.hidden;
        skillsBtn.click();
        await raf2();
        const immediateCachedRows = smPage.querySelectorAll('.ag-sm-row').length;
        window.__W89_SLOW_NEXT__ = false;

        communityBtn.click();
        await raf2();
        const afterCommunity = {
          smHidden: smPage.hidden,
          smBtnActive: skillsBtn.getAttribute('data-active'),
          clVisible: !document.getElementById('ag-community-lounge-page')?.hidden,
          clBtnActive: communityBtn.getAttribute('data-active'),
          insBtnActive: insightsBtn.getAttribute('data-active')
        };

        insightsBtn.click();
        await raf2();
        const afterInsights = {
          smHidden: smPage.hidden,
          clHidden: Boolean(document.getElementById('ag-community-lounge-page')?.hidden),
          insVisible: !document.getElementById('ag-context-insights-page')?.hidden,
          smBtnActive: skillsBtn.getAttribute('data-active'),
          clBtnActive: communityBtn.getAttribute('data-active'),
          insBtnActive: insightsBtn.getAttribute('data-active')
        };

        skillsBtn.click();
        await raf2();
        const afterBackToSkills = {
          smVisible: !smPage.hidden,
          insHidden: Boolean(document.getElementById('ag-context-insights-page')?.hidden),
          clHidden: Boolean(document.getElementById('ag-community-lounge-page')?.hidden),
          smBtnActive: skillsBtn.getAttribute('data-active'),
          insBtnActive: insightsBtn.getAttribute('data-active'),
          clBtnActive: communityBtn.getAttribute('data-active')
        };

        const convRow = document.querySelector('[data-session-id="conv-1"]');
        convRow.click();
        await raf2();
        const afterConvClick = {
          smHidden: smPage.hidden,
          smBtnActive: skillsBtn.getAttribute('data-active'),
          fullPageAttr: document.documentElement.getAttribute('data-om-fullpage-active')
        };

        sidebar.style.width = '64px';
        sidebar.style.flex = '0 0 64px';
        window.dispatchEvent(new Event('resize'));
        await raf2();
        const narrowState = {
          narrowAttr: skillsBtn.getAttribute('data-ag-sm-narrow'),
          labelDisplay: getComputedStyle(skillsBtn.querySelector('.ag-sidebar-skills-label')).display
        };
        sidebar.style.width = '248px';
        sidebar.style.flex = '0 0 248px';
        window.dispatchEvent(new Event('resize'));
        await raf2();

        window.__W89_OPEN_SETTINGS_AND_CLICK_SKILLS__();
        await raf2();
        const afterSettingsRedirect = {
          settingsPortalRemoved: !document.getElementById('w89-settings-portal'),
          smVisible: !smPage.hidden,
          smBtnActive: skillsBtn.getAttribute('data-active')
        };

        return {
          placement,
          darkPage,
          lightPageBg,
          closedAfterToggle,
          immediateCachedRows,
          afterCommunity,
          afterInsights,
          afterBackToSkills,
          afterConvClick,
          narrowState,
          afterSettingsRedirect
        };
      })()`);

      assert.equal(report.placement.labelText, '技能与插件');
      assert.ok(
        report.placement.smTop >= report.placement.comBottom - 2,
        `Skills nav button must sit directly below Community nav button (smTop=${report.placement.smTop}, comBottom=${report.placement.comBottom})`
      );
      assert.ok(
        report.placement.smBottom <= report.placement.agyTop + 2,
        `Skills nav button must sit before plugin items (smBottom=${report.placement.smBottom}, agyTop=${report.placement.agyTop})`
      );
      assert.equal(report.placement.smHeight, report.placement.comHeight);
      assert.equal(report.placement.smFontSize, report.placement.comFontSize);

      assert.equal(report.darkPage.visible, true);
      assert.ok(
        report.darkPage.pageLeft >= report.darkPage.sidebarRight - 2,
        `Full-page left (${report.darkPage.pageLeft}) must not overlap sidebar right (${report.darkPage.sidebarRight})`
      );
      assert.ok(
        report.darkPage.pageTop >= report.darkPage.titleBottom - 2,
        `Full-page top (${report.darkPage.pageTop}) must stay below titlebar (${report.darkPage.titleBottom})`
      );
      assert.equal(report.darkPage.rowsLoaded, 3);
      assert.ok(
        report.darkPage.pageBg[0] <= 32 &&
          report.darkPage.pageBg[1] <= 32 &&
          report.darkPage.pageBg[2] <= 34,
        `Dark page background must match dark host surface (<=32, not #3b3b3b 59), got ${JSON.stringify(report.darkPage.pageBg)}`
      );
      assert.ok(
        report.darkPage.statBg[0] <= 48 &&
          report.darkPage.statBg[1] <= 48 &&
          report.darkPage.statBg[2] <= 50,
        `Dark stat card must be subtle lifted surface (<=48, not #3b3b3b 59), got ${JSON.stringify(report.darkPage.statBg)}`
      );
      assert.ok(
        report.darkPage.searchBorder[3] <= 80,
        `Search border must be subtle hair-line, not bright #8b8b8b wireframe, got ${JSON.stringify(report.darkPage.searchBorder)}`
      );
      assert.ok(
        report.darkPage.activeTabBg[3] > 0 &&
          report.darkPage.activeTabBg[2] > report.darkPage.activeTabBg[1],
        `Active tab must align to client --ag-host-accent, got ${JSON.stringify(report.darkPage.activeTabBg)}`
      );
      assert.ok(
        report.darkPage.accentBtnBg[3] > 0 &&
          report.darkPage.accentBtnBg[2] > report.darkPage.accentBtnBg[1],
        `Accent button must align to client --ag-host-accent, got ${JSON.stringify(report.darkPage.accentBtnBg)}`
      );
      assert.equal(report.darkPage.csbHiddenByCss, true);
      assert.equal(report.darkPage.skillsBtnActive, 'true');
      assert.equal(report.darkPage.skillsBtnAriaCurrent, 'page');
      assert.equal(report.darkPage.fullPageAttr, 'true');

      assert.ok(
        report.lightPageBg[0] >= 245 &&
          report.lightPageBg[1] >= 245 &&
          report.lightPageBg[2] >= 245,
        `Light mode page background must be clean light tone, got ${JSON.stringify(report.lightPageBg)}`
      );

      assert.equal(report.closedAfterToggle, true);
      assert.equal(
        report.immediateCachedRows,
        3,
        'Re-opening Skills & Plugins page must render cached items in 0ms without wiping to loading state'
      );

      assert.equal(report.afterCommunity.smHidden, true);
      assert.equal(report.afterCommunity.smBtnActive, 'false');
      assert.equal(report.afterCommunity.clVisible, true);
      assert.equal(report.afterCommunity.clBtnActive, 'true');
      assert.notEqual(report.afterCommunity.insBtnActive, 'true');

      assert.equal(report.afterInsights.smHidden, true);
      assert.equal(report.afterInsights.clHidden, true);
      assert.equal(report.afterInsights.insVisible, true);
      assert.equal(report.afterInsights.insBtnActive, 'true');
      assert.notEqual(report.afterInsights.smBtnActive, 'true');
      assert.notEqual(report.afterInsights.clBtnActive, 'true');

      assert.equal(report.afterBackToSkills.smVisible, true);
      assert.equal(report.afterBackToSkills.insHidden, true);
      assert.equal(report.afterBackToSkills.clHidden, true);
      assert.equal(report.afterBackToSkills.smBtnActive, 'true');
      assert.notEqual(report.afterBackToSkills.insBtnActive, 'true');
      assert.notEqual(report.afterBackToSkills.clBtnActive, 'true');

      assert.equal(report.afterConvClick.smHidden, true);
      assert.equal(report.afterConvClick.smBtnActive, 'false');
      assert.equal(report.afterConvClick.fullPageAttr, 'false');

      assert.equal(report.narrowState.narrowAttr, 'true');
      assert.equal(report.narrowState.labelDisplay, 'none');

      assert.equal(report.afterSettingsRedirect.settingsPortalRemoved, true);
      assert.equal(report.afterSettingsRedirect.smVisible, true);
      assert.equal(report.afterSettingsRedirect.smBtnActive, 'true');
    });
  }
);

test('W89-4: Skills & Plugins refresh timeout renders actionable Retry button instead of spinning forever', async () => {
  const bodyEl = { innerHTML: '' };
  const statsEl = { innerHTML: '' };
  const tabsEl = { innerHTML: '' };
  const sortBtn = { innerHTML: '', setAttribute() {} };
  const sortMenu = { innerHTML: '', hidden: true };
  const toastEl = { textContent: '', setAttribute() {} };

  const makeEl = (tag) => {
    const attrs = new Map();
    const styles = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id: '',
      hidden: false,
      isConnected: true,
      parentElement: null,
      children,
      style: {
        setProperty(k, v) {
          styles.set(k, String(v));
        },
        getPropertyValue(k) {
          return styles.get(k) || '';
        },
        removeProperty(k) {
          styles.delete(k);
        }
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') el.id = String(v);
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(c) {
        c.parentElement = el;
        children.push(c);
        return c;
      },
      remove() {
        el.isConnected = false;
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector(sel) {
        if (sel === '[data-ag-sm-body]') return bodyEl;
        if (sel === '[data-ag-sm-stats]') return statsEl;
        if (sel === '[data-ag-sm-tabs]') return tabsEl;
        if (sel === '[data-ag-sm-sort-trigger]') return sortBtn;
        if (sel === '[data-ag-sm-sort-menu]') return sortMenu;
        if (sel === '[data-ag-sm-toast]') return toastEl;
        return null;
      }
    };
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const htmlEl = makeEl('html');
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' })
  };
  const doc = {
    head,
    body,
    documentElement: htmlEl,
    defaultView: win,
    createElement: (tag) => makeEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };

  const ctrl = skillsUiMod.createSidebarSkillsManagerController({
    document: doc,
    window: win,
    invokeAction: () => new Promise(() => {})
  });
  ctrl.openFullPage();
  await ctrl.refresh({ timeoutMs: 120 });
  assert.equal(ctrl.getState().loading, false);
  assert.equal(ctrl.getState().error, 'timeout');
  assert.ok(bodyEl.innerHTML.includes('data-ag-sm-refresh="true"'));
  assert.ok(bodyEl.innerHTML.includes('Retry'));
  ctrl.destroy();
});
