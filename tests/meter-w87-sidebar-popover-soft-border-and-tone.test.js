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

const W87_S3_FILES = [
  'src/renderer/sidebar-account.js',
  'src/renderer/sidebar-recent.js',
  'src/renderer/plan-page-redesign.js',
  'tests/meter-w87-sidebar-popover-soft-border-and-tone.test.js'
];

function readRepoFile(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function scanOrdinaryCommentsLexical(src) {
  const SLASH = 47;
  const STAR = 42;
  const BACKSLASH = 92;
  const NEWLINE = 10;
  const SQUOTE = 39;
  const DQUOTE = 34;
  const BACKTICK = 96;
  const DOLLAR = 36;
  const LBRACE = 123;
  const RBRACE = 125;

  const htmlOpen = String.fromCharCode(60, 33, 45, 45);
  const htmlClose = String.fromCharCode(45, 45, 62);
  const blockOpen = String.fromCharCode(47, 42);
  const blockClose = String.fromCharCode(42, 47);

  const isAllowedDirective = (txt) =>
    /@(?:ag-ide-exclude-(?:start|end)|INSERT_[A-Z0-9_]+)/.test(txt);

  const hits = [];
  let i = 0;
  let line = 1;
  const len = src.length;
  let prevTokenType = 'start';
  let prevWord = '';
  const templateBraceStack = [];
  const regexPrefixWords = new Set([
    'return',
    'throw',
    'case',
    'delete',
    'void',
    'typeof',
    'instanceof',
    'in',
    'of',
    'new',
    'yield',
    'await',
    'else',
    'do'
  ]);
  const canStartRegex = () =>
    prevTokenType === 'start' ||
    prevTokenType === 'punct' ||
    (prevTokenType === 'word' && regexPrefixWords.has(prevWord));

  const scanStringChunk = (chunk, startLine, kindPrefix) => {
    let pos = 0;
    while (pos < chunk.length) {
      const hIdx = chunk.indexOf(htmlOpen, pos);
      if (hIdx === -1) break;
      const hEnd = chunk.indexOf(htmlClose, hIdx + 4);
      const raw = hEnd >= 0 ? chunk.slice(hIdx, hEnd + 3) : chunk.slice(hIdx, hIdx + 48);
      if (!isAllowedDirective(raw)) {
        const nlCount = (chunk.slice(0, hIdx).match(/\n/g) || []).length;
        hits.push({
          line: startLine + nlCount,
          kind: `${kindPrefix}_html`,
          text: raw.slice(0, 80)
        });
      }
      pos = hEnd >= 0 ? hEnd + 3 : chunk.length;
    }
    pos = 0;
    while (pos < chunk.length) {
      const cIdx = chunk.indexOf(blockOpen, pos);
      if (cIdx === -1) break;
      const cEnd = chunk.indexOf(blockClose, cIdx + 2);
      const raw = cEnd >= 0 ? chunk.slice(cIdx, cEnd + 2) : chunk.slice(cIdx, cIdx + 48);
      if (!isAllowedDirective(raw)) {
        const nlCount = (chunk.slice(0, cIdx).match(/\n/g) || []).length;
        hits.push({ line: startLine + nlCount, kind: `${kindPrefix}_css`, text: raw.slice(0, 80) });
      }
      pos = cEnd >= 0 ? cEnd + 2 : chunk.length;
    }
  };

  const readTemplateSegment = () => {
    const chunkStart = i;
    const chunkStartLine = line;
    while (i < len) {
      const code = src.charCodeAt(i);
      if (code === BACKSLASH) {
        if (i + 1 < len && src.charCodeAt(i + 1) === NEWLINE) line += 1;
        i += 2;
        continue;
      }
      if (code === NEWLINE) {
        line += 1;
        i += 1;
        continue;
      }
      if (code === BACKTICK) {
        scanStringChunk(src.slice(chunkStart, i), chunkStartLine, 'template');
        i += 1;
        prevTokenType = 'value';
        prevWord = '';
        return;
      }
      if (code === DOLLAR && i + 1 < len && src.charCodeAt(i + 1) === LBRACE) {
        scanStringChunk(src.slice(chunkStart, i), chunkStartLine, 'template');
        i += 2;
        templateBraceStack.push(0);
        prevTokenType = 'punct';
        prevWord = '';
        return;
      }
      i += 1;
    }
  };

  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === NEWLINE) {
      line += 1;
      i += 1;
      continue;
    }
    if (c === 32 || c === 9 || c === 13) {
      i += 1;
      continue;
    }
    if (c === SQUOTE || c === DQUOTE) {
      const q = c;
      const strStart = i + 1;
      const strStartLine = line;
      i += 1;
      while (i < len) {
        const sc = src.charCodeAt(i);
        if (sc === BACKSLASH) {
          if (i + 1 < len && src.charCodeAt(i + 1) === NEWLINE) line += 1;
          i += 2;
          continue;
        }
        if (sc === NEWLINE) line += 1;
        if (sc === q) {
          scanStringChunk(src.slice(strStart, i), strStartLine, 'string');
          i += 1;
          break;
        }
        i += 1;
      }
      prevTokenType = 'value';
      prevWord = '';
      continue;
    }
    if (c === BACKTICK) {
      i += 1;
      readTemplateSegment();
      continue;
    }
    if (c === LBRACE) {
      if (templateBraceStack.length > 0) templateBraceStack[templateBraceStack.length - 1] += 1;
      i += 1;
      prevTokenType = 'punct';
      prevWord = '';
      continue;
    }
    if (c === RBRACE) {
      if (
        templateBraceStack.length > 0 &&
        templateBraceStack[templateBraceStack.length - 1] === 0
      ) {
        templateBraceStack.pop();
        i += 1;
        readTemplateSegment();
        continue;
      }
      if (templateBraceStack.length > 0) templateBraceStack[templateBraceStack.length - 1] -= 1;
      i += 1;
      prevTokenType = 'close';
      prevWord = '';
      continue;
    }
    if (c === SLASH && i + 1 < len) {
      const next = src.charCodeAt(i + 1);
      if (next === SLASH) {
        const nl = src.indexOf('\n', i + 2);
        const raw = nl >= 0 ? src.slice(i, nl) : src.slice(i);
        if (!isAllowedDirective(raw)) hits.push({ line, kind: 'js_line', text: raw.slice(0, 80) });
        i = nl >= 0 ? nl : len;
        continue;
      }
      if (next === STAR) {
        const startLine = line;
        const end = src.indexOf(blockClose, i + 2);
        const raw = end >= 0 ? src.slice(i, end + 2) : src.slice(i);
        if (!isAllowedDirective(raw)) {
          hits.push({ line: startLine, kind: 'js_block', text: raw.slice(0, 80) });
        }
        for (const ch of raw) if (ch === '\n') line += 1;
        i = end >= 0 ? end + 2 : len;
        continue;
      }
      if (canStartRegex()) {
        i += 1;
        let inClass = false;
        while (i < len) {
          const rc = src.charCodeAt(i);
          if (rc === BACKSLASH) {
            i += 2;
            continue;
          }
          if (rc === 91) inClass = true;
          else if (rc === 93) inClass = false;
          else if (rc === SLASH && !inClass) {
            i += 1;
            while (i < len && /[a-z]/i.test(src[i])) i += 1;
            break;
          }
          if (rc === NEWLINE) {
            line += 1;
            break;
          }
          i += 1;
        }
        prevTokenType = 'value';
        prevWord = '';
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(src[i])) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      prevWord = src.slice(start, i);
      prevTokenType = 'word';
      continue;
    }
    const ch = src[i];
    i += 1;
    prevTokenType = ch === ')' || ch === ']' ? 'close' : 'punct';
    prevWord = '';
  }

  return hits;
}

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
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

function parseRgbChannels(cssColor) {
  const m = String(cssColor || '').match(
    /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i
  );
  if (m) {
    return {
      r: Number(m[1]),
      g: Number(m[2]),
      b: Number(m[3]),
      a: m[4] === undefined ? 1 : Number(m[4])
    };
  }
  const sm = String(cssColor || '').match(
    /color\(\s*srgb\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)(?:\s*\/\s*([-+\d.eE]+))?\s*\)/i
  );
  if (sm) {
    return {
      r: Math.round(Number(sm[1]) * 255),
      g: Math.round(Number(sm[2]) * 255),
      b: Math.round(Number(sm[3]) * 255),
      a: sm[4] === undefined ? 1 : Number(sm[4])
    };
  }
  return null;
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w87-s3-'));
  const width = opts.width || 1280;
  const height = opts.height || 820;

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

function buildSidebarHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <style>
    :root {
      --ag-host-bg: #181818;
      --ag-panel-popover-bg: #323232;
      --ag-host-control-border: #8b8b8b;
      --ag-host-border: rgba(255, 255, 255, 0.08);
      --ag-host-fg: #f4f4f6;
      --ag-host-accent: #10b981;
      --ag-host-accent-fg: #ffffff;
      --ag-host-accent-border: #10b981;
      --ag-host-accent-text: #34d399;
      --ag-panel-popover-fg: #f4f4f6;
      --ag-panel-popover-fg-secondary: #c8cad2;
      --ag-panel-popover-fg-muted: #b8bcc6;
      --ag-panel-row-bg: #26262a;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      background: #181818;
      color: #f4f4f6;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    aside[data-sidebar="sidebar"] {
      position: fixed;
      left: 0;
      top: 0;
      width: 240px;
      height: 760px;
      padding: 8px;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      justify-content: flex-end;
      background: #181818;
      border-right: 1px solid rgba(255, 255, 255, 0.08);
    }
    .native-footer-slot {
      width: 100%;
    }
  </style>
</head>
<body>
  <aside id="left-sidebar" data-sidebar="sidebar">
    <div id="sidebar-footer-slot" class="native-footer-slot">
      <button id="native-settings-btn" type="button" data-testid="settings-button">Settings</button>
    </div>
  </aside>
  <script src="/plan-page-redesign.js"></script>
  <script src="/sidebar-account.js"></script>
  <script>
    window.__W87_MOUNT__ = () => {
      const slot = document.getElementById('sidebar-footer-slot');
      const labels = {
        'sidebarAccount.quickSwitch': '快捷切号',
        'sidebarAccount.profileHomeMenu': '个人用量主页',
        'sidebarAccount.refreshActive': '刷新当前账号',
        'sidebarAccount.addAccount': '添加账号',
        'accountsPage.navLabel': '账号与额度',
        'sidebarAccount.language': '语言',
        'sidebarAccount.settings': '设置',
        'sidebarAccount.chooseLanguage': '选择语言',
        'sidebarAccount.searchLanguages': '搜索语言',
        'sidebarAccount.noLanguages': '无匹配语言',
        'sidebarAccount.quota5h': '5 小时窗口',
        'sidebarAccount.quotaWeekly': '每周窗口',
        'sidebarAccount.quotaCredits': '积分余额',
        'sidebarAccount.manageUsage': '管理用量',
        'sidebarAccount.triggerAria': '切换账号',
        'common.close': '关闭',
        'fsp.fs.backShort': '返回'
      };
      const ctrl = window.createSidebarAccountController({
        t: (k) => (Object.hasOwn(labels, k) ? labels[k] : k),
        getTheme: () => 'dark',
        getState: () => ({
          lang: 'zh-CN',
          theme: 'dark',
          accountUsageByScope: {
            'elvis.primary@example.com': {
              rolling7dApiCostUsd: 1615.4,
              totalApiCostUsd: 4820.9,
              currentCycleApiCostUsd: 1615.4,
              cacheSavingsUsd: 210.5
            }
          },
          accounts: [
            {
              accountId: 'acc-1',
              name: 'Elvis Chen Primary',
              email: 'elvis.primary@example.com',
              isActive: true,
              tierCode: 'ULTRA20',
              planLabel: '20x ULTRA',
              hasRefreshToken: true,
              quotaSnapshot: {
                pools: [
                  {
                    poolKey: 'gemini_main',
                    title: 'Gemini Pro',
                    buckets: [
                      { windowKey: '5h', remainingFraction: 0.84, countdownText: '3h 15m' },
                      { windowKey: 'weekly', remainingFraction: 0.67, countdownText: '4d 2h' }
                    ]
                  }
                ]
              }
            },
            {
              accountId: 'acc-2',
              name: 'Secondary Studio Account',
              email: 'secondary.workspace.long@example.com',
              isActive: false,
              tierCode: 'PRO',
              planLabel: 'PRO',
              hasRefreshToken: true,
              quotaSnapshot: {
                pools: [
                  {
                    poolKey: 'gemini_main',
                    title: 'Gemini Pro',
                    buckets: [{ windowKey: '5h', remainingFraction: 0.52, countdownText: '2h' }]
                  }
                ]
              }
            },
            {
              accountId: 'acc-3',
              name: 'Backup Three',
              email: 'backup3@example.com',
              isActive: false,
              planLabel: 'Free',
              hasRefreshToken: true
            },
            {
              accountId: 'acc-4',
              name: 'Backup Four',
              email: 'backup4@example.com',
              isActive: false,
              planLabel: 'Free',
              hasRefreshToken: true
            },
            {
              accountId: 'acc-5',
              name: 'Backup Five',
              email: 'backup5@example.com',
              isActive: false,
              planLabel: 'Free',
              hasRefreshToken: true
            },
            {
              accountId: 'acc-6',
              name: 'Backup Six',
              email: 'backup6@example.com',
              isActive: false,
              planLabel: 'Free',
              hasRefreshToken: true
            },
            {
              accountId: 'acc-7',
              name: 'Backup Seven',
              email: 'backup7@example.com',
              isActive: false,
              planLabel: 'Free',
              hasRefreshToken: true
            }
          ]
        }),
        onSelectLanguage: () => {}
      });
      ctrl.start({ watchDom: false });
      const hostEl = ctrl.getHostElement();
      if (hostEl && hostEl.parentElement !== slot) {
        slot.appendChild(hostEl);
      }
      ctrl.render(true);
      window.__W87_CTRL__ = ctrl;
      return true;
    };
  </script>
</body>
</html>`;
}

test('W87-S3-0: lexical zero-comment, Object.hasOwn, and control-border removal audit on Squad 3 files', () => {
  const legacyHasOwn = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));
  for (const rel of W87_S3_FILES) {
    const src = readRepoFile(rel);
    const hits = scanOrdinaryCommentsLexical(src);
    assert.deepEqual(
      hits,
      [],
      `${rel} must contain zero ordinary comments, found: ${JSON.stringify(hits.slice(0, 5))}`
    );
    assert.equal(
      legacyHasOwn.test(src),
      false,
      `${rel} must use Object.hasOwn instead of legacy call`
    );
  }

  const saSrc = readRepoFile('src/renderer/sidebar-account.js');
  assert.equal(
    saSrc.includes('--ag-host-control-border'),
    false,
    'sidebar-account.js must not reference high-contrast --ag-host-control-border'
  );

  const sbrSrc = readRepoFile('src/renderer/sidebar-recent.js');
  const submenuCssMatch = sbrSrc.match(/\.ag-sbr-submenu\s*\{[^}]*\}/);
  assert.ok(submenuCssMatch, 'Expected .ag-sbr-submenu CSS block');
  assert.equal(
    submenuCssMatch[0].includes('--ag-host-control-border'),
    false,
    '.ag-sbr-submenu outer border must not bind --ag-host-control-border'
  );

  const planSrc = readRepoFile('src/renderer/plan-page-redesign.js');
  const langOverlayBlocks = planSrc.match(
    /\.ag-plan-wheel-floating\[data-plan-wheel-overlay="language"\][^{]*\{[^}]*\}/g
  );
  assert.ok(
    langOverlayBlocks && langOverlayBlocks.length >= 2,
    'Expected dark & light language overlay blocks'
  );
  for (const blk of langOverlayBlocks) {
    assert.equal(
      blk.includes('--ag-host-control-border'),
      false,
      'plan-page-redesign language overlay must not bind --ag-host-control-border'
    );
  }
});

test('W87-S3-1: Chromium verifies soft popover border, host-aligned dark surface, elevation shadow, and accent alignment', async (t) => {
  const routes = {
    '/': { contentType: 'text/html; charset=utf-8', body: buildSidebarHarnessHtml() },
    '/plan-page-redesign.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: readRepoFile('src/renderer/plan-page-redesign.js')
    },
    '/sidebar-account.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: readRepoFile('src/renderer/sidebar-account.js')
    }
  };

  await withChromiumPage(t, routes, async (cdp) => {
    const mounted = await cdp.evaluate('window.__W87_MOUNT__()');
    assert.equal(mounted, true);

    const metrics = await cdp.evaluate(`(async () => {
      const ctrl = window.__W87_CTRL__;
      ctrl.openMenu();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sr = ctrl.getShadowRoot();
      const popSr = ctrl.getPopoverShadowRoot();
      const pop = popSr.getElementById('ag-sa-popover');
      const popHost = ctrl.getPopoverHostElement();
      const activeOpt = popSr.querySelector('.sa-opt.is-active');
      const rowEl = sr.querySelector('.sa-row');
      const popCs = getComputedStyle(pop);
      const activeCs = getComputedStyle(activeOpt);
      const rowCs = getComputedStyle(rowEl);
      const accentVal = getComputedStyle(popHost).getPropertyValue('--sa-accent').trim();

      const popSnap = {
        backgroundColor: popCs.backgroundColor,
        boxShadow: popCs.boxShadow,
        activeBg: activeCs.backgroundColor,
        activeBorder: activeCs.borderTopColor,
        rowBg: rowCs.backgroundColor,
        rowBorder: rowCs.borderTopColor,
        rowShadow: rowCs.boxShadow,
        accentVal
      };

      ctrl.closeMenu(false, true);
      ctrl.openQuotaCard();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const quotaSr = ctrl.getQuotaPortalShadowRoot();
      const quotaCard = quotaSr.getElementById('ag-sa-quota-card');
      const quotaCs = getComputedStyle(quotaCard);
      const quotaSnap = {
        backgroundColor: quotaCs.backgroundColor,
        borderColor: quotaCs.borderTopColor,
        boxShadow: quotaCs.boxShadow
      };
      ctrl.closeQuotaCard(false, true);
      return { popSnap, quotaSnap };
    })()`);

    assert.equal(
      metrics.popSnap.boxShadow.includes('rgb(139, 139, 139)'),
      false,
      `.sa-popover boxShadow must not contain #8b8b8b wire ring: ${metrics.popSnap.boxShadow}`
    );
    const shadowBlurValues = Array.from(
      metrics.popSnap.boxShadow.matchAll(
        /(?:rgba?\([^)]+\)|color\([^)]+\))\s+[-+\d.]+px\s+[-+\d.]+px\s+([\d.]+)px/gi
      )
    ).map((m) => Number(m[1]));
    const fallbackBlurValues = Array.from(
      metrics.popSnap.boxShadow.matchAll(/[-+\d.]+px\s+[-+\d.]+px\s+([\d.]+)px/gi)
    ).map((m) => Number(m[1]));
    const blurs = shadowBlurValues.length ? shadowBlurValues : fallbackBlurValues;
    assert.ok(
      blurs.length >= 3 && Math.max(...blurs) >= 60,
      `Expected deep multi-layer floating elevation shadow on .sa-popover, got: ${metrics.popSnap.boxShadow}`
    );

    const popBg = parseRgbChannels(metrics.popSnap.backgroundColor);
    assert.ok(
      popBg,
      `Could not parse .sa-popover backgroundColor: ${metrics.popSnap.backgroundColor}`
    );
    assert.ok(
      popBg.r >= 30 &&
        popBg.r <= 38 &&
        popBg.g >= 30 &&
        popBg.g <= 38 &&
        popBg.b >= 30 &&
        popBg.b <= 38,
      `Expected .sa-popover background closer to #181818 (~#212121, RGB 30..38), got ${metrics.popSnap.backgroundColor}`
    );

    assert.equal(
      metrics.popSnap.accentVal.toLowerCase(),
      '#10b981',
      `Expected --sa-accent to align to --ag-host-accent (#10b981), got "${metrics.popSnap.accentVal}"`
    );

    const activeBorder = parseRgbChannels(metrics.popSnap.activeBorder);
    assert.ok(
      activeBorder,
      `Could not parse .sa-opt.is-active borderTopColor: ${metrics.popSnap.activeBorder}`
    );
    assert.ok(
      activeBorder.g > activeBorder.r && activeBorder.a <= 0.35,
      `Expected .sa-opt.is-active border tinted softly by #10b981 with low contrast, got ${metrics.popSnap.activeBorder}`
    );

    const activeBg = parseRgbChannels(metrics.popSnap.activeBg);
    assert.ok(
      activeBg,
      `Could not parse .sa-opt.is-active backgroundColor: ${metrics.popSnap.activeBg}`
    );
    assert.ok(
      activeBg.g > activeBg.r && activeBg.a <= 0.25,
      `Expected .sa-opt.is-active subtle accent tint background, got ${metrics.popSnap.activeBg}`
    );

    assert.equal(
      metrics.popSnap.rowShadow,
      'none',
      'Open .sa-row trigger card must not emit harsh outer ring shadow'
    );
    assert.equal(
      metrics.quotaSnap.borderColor.includes('rgb(139, 139, 139)'),
      false,
      `.sa-quota-card border must not use #8b8b8b: ${metrics.quotaSnap.borderColor}`
    );
    const quotaBg = parseRgbChannels(metrics.quotaSnap.backgroundColor);
    assert.ok(
      quotaBg && quotaBg.r >= 30 && quotaBg.r <= 38,
      `Expected .sa-quota-card surface ~#212121, got ${metrics.quotaSnap.backgroundColor}`
    );
  });
});

test('W87-S3-2: Chromium verifies popover and language wheel clamp strictly inside 240px left sidebar with zero horizontal overflow', async (t) => {
  const routes = {
    '/': { contentType: 'text/html; charset=utf-8', body: buildSidebarHarnessHtml() },
    '/plan-page-redesign.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: readRepoFile('src/renderer/plan-page-redesign.js')
    },
    '/sidebar-account.js': {
      contentType: 'application/javascript; charset=utf-8',
      body: readRepoFile('src/renderer/sidebar-account.js')
    }
  };

  await withChromiumPage(t, routes, async (cdp) => {
    const mounted = await cdp.evaluate('window.__W87_MOUNT__()');
    assert.equal(mounted, true);

    const layout = await cdp.evaluate(`(async () => {
      const ctrl = window.__W87_CTRL__;
      const sidebar = document.getElementById('left-sidebar');
      const sbRect = sidebar.getBoundingClientRect();

      ctrl.openMenu();
      await new Promise((r) => setTimeout(r, 340));
      const popSr = ctrl.getPopoverShadowRoot();
      const pop = popSr.getElementById('ag-sa-popover');
      const popRect = pop.getBoundingClientRect();
      const titleRect = popSr.getElementById('ag-sa-pop-title').getBoundingClientRect();
      const apiValRect = popSr.getElementById('ag-sa-pop-api-val').getBoundingClientRect();
      const countRect = popSr.getElementById('ag-sa-pop-count').getBoundingClientRect();
      const accountsSnap = {
        sidebarRight: sbRect.right,
        popLeft: popRect.left,
        popRight: popRect.right,
        popWidth: popRect.width,
        scrollWidth: pop.scrollWidth,
        clientWidth: pop.clientWidth,
        headerSameRow: Math.abs(titleRect.top - countRect.top) < 8 && Math.abs(apiValRect.top - countRect.top) < 8,
        headerFitsInside: countRect.right <= popRect.right + 0.5
      };

      popSr.getElementById('ag-sa-act-language').click();
      await new Promise((r) => setTimeout(r, 260));
      const wheel = popSr.getElementById('ag-sa-language-view');
      const wheelRect = wheel.getBoundingClientRect();
      const popWheelRect = pop.getBoundingClientRect();
      const wheelSnap = {
        wheelLeft: wheelRect.left,
        wheelRight: wheelRect.right,
        wheelWidth: wheelRect.width,
        popWidth: popWheelRect.width,
        popScrollWidth: pop.scrollWidth,
        popClientWidth: pop.clientWidth,
        wheelScrollWidth: wheel.scrollWidth,
        wheelClientWidth: wheel.clientWidth
      };

      ctrl.closeMenu(false, true);
      ctrl.openQuotaCard();
      await new Promise((r) => setTimeout(r, 340));
      const quotaCard = ctrl.getQuotaPortalShadowRoot().getElementById('ag-sa-quota-card');
      const quotaRect = quotaCard.getBoundingClientRect();
      const quotaSnap = {
        quotaLeft: quotaRect.left,
        quotaRight: quotaRect.right,
        quotaWidth: quotaRect.width,
        quotaScrollWidth: quotaCard.scrollWidth,
        quotaClientWidth: quotaCard.clientWidth
      };
      ctrl.closeQuotaCard(false, true);

      return { accountsSnap, wheelSnap, quotaSnap };
    })()`);

    const a = layout.accountsSnap;
    assert.ok(
      a.popRight <= a.sidebarRight - 6,
      `Accounts popover right (${a.popRight}) must stay <= sidebarRight - 6 (${a.sidebarRight - 6})`
    );
    assert.ok(
      a.popWidth >= 196 && a.popWidth <= 236,
      `Accounts popover width (${a.popWidth}) must stay in compact [196, 236] range`
    );
    assert.ok(
      a.scrollWidth <= a.clientWidth + 1,
      `Accounts popover must have zero horizontal overflow (scrollWidth=${a.scrollWidth}, clientWidth=${a.clientWidth})`
    );
    assert.equal(
      a.headerSameRow,
      true,
      'Header title, 7D cost pill, and account count pill must stay on one line'
    );
    assert.equal(
      a.headerFitsInside,
      true,
      'Header pills must fit cleanly inside popover right edge'
    );

    const w = layout.wheelSnap;
    assert.ok(
      w.wheelRight <= a.sidebarRight - 6,
      `Language wheel right (${w.wheelRight}) must stay <= sidebarRight - 6 (${a.sidebarRight - 6})`
    );
    assert.ok(
      w.popScrollWidth <= w.popClientWidth + 1 && w.wheelScrollWidth <= w.wheelClientWidth + 1,
      `Language wheel must have zero horizontal overflow (pop=${w.popScrollWidth}/${w.popClientWidth}, wheel=${w.wheelScrollWidth}/${w.wheelClientWidth})`
    );

    const q = layout.quotaSnap;
    assert.ok(
      q.quotaRight <= a.sidebarRight - 6,
      `Quota card right (${q.quotaRight}) must stay <= sidebarRight - 6 (${a.sidebarRight - 6})`
    );
    assert.ok(
      q.quotaWidth >= 196 && q.quotaWidth <= 236,
      `Quota card width (${q.quotaWidth}) must stay compact`
    );
    assert.ok(
      q.quotaScrollWidth <= q.quotaClientWidth + 1,
      `Quota card must have zero horizontal overflow (scrollWidth=${q.quotaScrollWidth}, clientWidth=${q.quotaClientWidth})`
    );
  });
});
