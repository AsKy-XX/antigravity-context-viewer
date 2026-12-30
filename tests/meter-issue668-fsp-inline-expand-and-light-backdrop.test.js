'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PROTO_A_JS = fs.readFileSync(
  path.join(ROOT, 'src', 'renderer', 'fsp-proto', 'proto-pack-a.js'),
  'utf8'
);
const PROTO_A_CSS = fs.readFileSync(
  path.join(ROOT, 'src', 'renderer', 'fsp-proto', 'proto-pack-a.css'),
  'utf8'
);
const PROTO_C_CSS = fs.readFileSync(
  path.join(ROOT, 'src', 'renderer', 'fsp-proto', 'proto-pack-c.css'),
  'utf8'
);
const ASSEMBLE_SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'assemble-fsp-protos.js'), 'utf8');
const STYLES_SRC = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8');
const TEMPLATE_SRC = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'template.html'), 'utf8');
const CORE_SRC = fs.readFileSync(path.join(ROOT, 'lib', 'meter-core.js'), 'utf8');
const FSP_SRC = fs.readFileSync(
  path.join(ROOT, 'src', 'renderer', 'full-session-panel.js'),
  'utf8'
);

function findBrowserExecutable() {
  const candidates = [
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

async function waitForJson(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timeout waiting for ${url}: ${lastErr?.message || 'no response'}`);
}

class MiniCdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.seq = 0;
    this.pending = new Map();
    this.exceptions = [];
    this.ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 12000);
      t.unref?.();
      this.ws.addEventListener(
        'open',
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true }
      );
      this.ws.addEventListener(
        'error',
        (err) => {
          clearTimeout(t);
          reject(err);
        },
        { once: true }
      );
      this.ws.addEventListener(
        'close',
        () => {
          clearTimeout(t);
          reject(new Error('CDP WebSocket closed before open'));
        },
        { once: true }
      );
    });
    this.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || ''));
        if (msg.method === 'Runtime.exceptionThrown') {
          const det = msg.params?.exceptionDetails || {};
          this.exceptions.push(det.exception?.description || det.text || JSON.stringify(det));
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        }
      } catch {}
    });
    this.ws.addEventListener('close', () => {
      for (const [, p] of this.pending.entries()) {
        try {
          p.reject(new Error('CDP WebSocket closed'));
        } catch {}
      }
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 15000);
      t.unref?.();
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(t);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(t);
          reject(e);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval exception'
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

function countOrdinaryJsComments(src) {
  let i = 0;
  let hits = 0;
  const len = src.length;
  let prevTok = 'punct';
  let prevWord = '';
  const regexWords = new Set([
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
  const slash = 47;
  const star = 42;
  const bs = 92;
  const nl = 10;
  const sq = 39;
  const dq = 34;
  const bt = 96;
  const readTemplate = () => {
    while (i < len) {
      const ch = src.charCodeAt(i);
      if (ch === bs) {
        i += 2;
        continue;
      }
      if (ch === bt) {
        i += 1;
        prevTok = 'val';
        prevWord = '';
        return;
      }
      if (ch === 36 && src.charCodeAt(i + 1) === 123) {
        i += 2;
        let depth = 1;
        while (i < len && depth > 0) {
          const ec = src.charCodeAt(i);
          if (ec === 123) {
            depth += 1;
            i += 1;
          } else if (ec === 125) {
            depth -= 1;
            i += 1;
          } else if (ec === sq || ec === dq) {
            const q = ec;
            i += 1;
            while (i < len) {
              if (src.charCodeAt(i) === bs) {
                i += 2;
                continue;
              }
              if (src.charCodeAt(i) === q) {
                i += 1;
                break;
              }
              i += 1;
            }
          } else if (ec === bt) {
            i += 1;
            readTemplate();
          } else if (ec === slash && src.charCodeAt(i + 1) === slash) {
            hits += 1;
            const end = src.indexOf('\n', i);
            i = end === -1 ? len : end + 1;
          } else if (ec === slash && src.charCodeAt(i + 1) === star) {
            hits += 1;
            const end = src.indexOf(String.fromCharCode(42, 47), i + 2);
            i = end === -1 ? len : end + 2;
          } else {
            i += 1;
          }
        }
        continue;
      }
      i += 1;
    }
  };
  while (i < len) {
    const c = src.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13 || c === nl) {
      i += 1;
      continue;
    }
    if (c === sq || c === dq) {
      const q = c;
      i += 1;
      while (i < len) {
        if (src.charCodeAt(i) === bs) {
          i += 2;
          continue;
        }
        if (src.charCodeAt(i) === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      prevTok = 'val';
      prevWord = '';
      continue;
    }
    if (c === bt) {
      i += 1;
      readTemplate();
      continue;
    }
    if (c === slash && src.charCodeAt(i + 1) === slash) {
      hits += 1;
      const end = src.indexOf('\n', i);
      i = end === -1 ? len : end + 1;
      continue;
    }
    if (c === slash && src.charCodeAt(i + 1) === star) {
      hits += 1;
      const end = src.indexOf(String.fromCharCode(42, 47), i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (c === slash && (prevTok === 'punct' || (prevTok === 'word' && regexWords.has(prevWord)))) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const rc = src.charCodeAt(i);
        if (rc === bs) {
          i += 2;
          continue;
        }
        if (rc === 91) inClass = true;
        else if (rc === 93) inClass = false;
        else if (rc === slash && !inClass) {
          i += 1;
          break;
        } else if (rc === nl) break;
        i += 1;
      }
      while (i < len && /[a-z]/i.test(src[i])) i += 1;
      prevTok = 'val';
      prevWord = '';
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(src[i])) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      prevTok = 'word';
      prevWord = src.slice(start, i);
      continue;
    }
    prevTok = c === 41 || c === 93 || c === 125 ? 'val' : 'punct';
    prevWord = '';
    i += 1;
  }
  return hits;
}

function parseRgbaAlpha(colorStr) {
  const s = String(colorStr || '').trim();
  const m = s.match(/^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/i);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
  const rgb = s.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgb) return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: 1 };
  return null;
}

function buildMockPayload() {
  const nowMs = Date.now();
  return {
    route: 'issue668-inline-expand-session',
    sessionId: 'issue668-inline-expand-session',
    conversationId: 'issue668-inline-expand-session',
    sessionTitle: 'Issue 668 Inline Expand & Light Backdrop',
    contextUsed: 58000,
    contextBudget: 200000,
    contextLimit: 200000,
    compactThreshold: 194000,
    calls: [
      {
        callId: 'req-1',
        stepIndex: 1,
        turnIndex: 1,
        status: 'completed',
        timestamp: nowMs - 18000,
        agentRole: 'main',
        model: 'gemini-4-neon-high',
        inputTokens: 4200,
        freshInputTokens: 4200,
        cacheReadTokens: 16000,
        cacheCreationInputTokens: 1200,
        outputTokens: 640,
        thinkingTokens: 180,
        ttftSec: 0.9,
        modelDurationSec: 2.1,
        toolDurationSec: 0.4,
        totalDurationSec: 2.5,
        costUSD: 0.018,
        isPriced: true
      },
      {
        callId: 'req-2',
        stepIndex: 2,
        turnIndex: 1,
        status: 'completed',
        timestamp: nowMs - 11000,
        agentRole: 'main',
        model: 'gemini-4-neon-high',
        inputTokens: 3100,
        freshInputTokens: 3100,
        cacheReadTokens: 28000,
        cacheCreationInputTokens: 0,
        outputTokens: 920,
        thinkingTokens: 260,
        ttftSec: 1.2,
        modelDurationSec: 2.8,
        toolDurationSec: 0.6,
        totalDurationSec: 3.4,
        costUSD: 0.024,
        isPriced: true
      },
      {
        callId: 'req-3',
        stepIndex: 3,
        turnIndex: 2,
        status: 'completed',
        timestamp: nowMs - 4000,
        agentRole: 'main',
        model: 'gemini-4-neon-high',
        inputTokens: 2600,
        freshInputTokens: 2600,
        cacheReadTokens: 44000,
        cacheCreationInputTokens: 800,
        outputTokens: 1150,
        thinkingTokens: 320,
        ttftSec: 1.5,
        modelDurationSec: 3.1,
        toolDurationSec: 0.8,
        totalDurationSec: 3.9,
        costUSD: 0.031,
        isPriced: true
      }
    ],
    timeline: {
      turns: [],
      fileActivities: [],
      commandExecutions: [],
      contextChangeEvents: []
    },
    latest: {
      actual: 58000,
      budget: 200000,
      model: 'gemini-4-neon-high',
      status: 'reported'
    }
  };
}

function buildHarnessHtml() {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #f3f4f7; overflow: hidden; }
</style>
</head>
<body>
<div id="meter-host" data-dock="page" data-theme="light" style="position:fixed;inset:0;width:880px;height:820px;display:flex;flex-direction:column;"></div>
<script src="/core.js"></script>
<script src="/fsp.js"></script>
<script>
(function () {
  const host = document.getElementById('meter-host');
  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = ${JSON.stringify(STYLES_SRC)};
  shadow.appendChild(styleEl);

  const tpl = document.createElement('template');
  tpl.innerHTML = ${JSON.stringify(TEMPLATE_SRC)};
  shadow.appendChild(tpl.content.cloneNode(true));

  const panelEl = shadow.getElementById('panel');
  panelEl.hidden = false;
  panelEl.setAttribute('data-panel-docked', 'true');
  const paneEl = shadow.getElementById('pane-ctx-session');
  paneEl.hidden = false;

  let curLight = true;
  let curLang = 'zh-CN';
  globalThis.currentPanelLanguage = curLang;

  const ctrl = window.__AGFullSessionPanel.createFullSessionPanelController({
    getShadowRoot: () => shadow,
    getHostEl: () => host,
    getPanelEl: () => panelEl,
    getLang: () => curLang,
    isLightTheme: () => curLight,
    isRtl: () => false,
    t: (k) => k
  });

  ctrl.mount();
  ctrl.applySavedLayout({
    version: 1,
    presetId: 'panorama',
    modified: true,
    forceGrid: true,
    guideHidden: true,
    cards: [
      { id: 'overview-kpi', vis: true, span24: 24, hWeight: 1, customH: 180 },
      { id: 'request-cost', vis: true, span24: 24, hWeight: 2, customH: 460 }
    ]
  }, { persistLocal: false });
  ctrl.updateData(${JSON.stringify(buildMockPayload())});
  ctrl.layout(true);
  ctrl.ensureCardMounted('request-cost');

  window.__TEST_ENV__ = {
    host,
    shadow,
    ctrl,
    setTheme(nextTheme) {
      curLight = nextTheme === 'light';
      host.setAttribute('data-theme', curLight ? 'light' : 'dark');
      ctrl.refreshI18nAndTheme();
    },
    setLang(nextLang) {
      curLang = nextLang;
      globalThis.currentPanelLanguage = nextLang;
      ctrl.refreshI18nAndTheme();
    }
  };
})();
</script>
</body>
</html>`;
}

test('Issue668-S2-0: Hygiene, Object.hasOwn, and assemble-fsp-protos parity check', () => {
  const selfSrc = fs.readFileSync(__filename, 'utf8');
  assert.equal(
    countOrdinaryJsComments(selfSrc),
    0,
    'New test file must contain zero ordinary JS comments'
  );
  const bannedHasOwnRe = new RegExp('\\.hasOwn' + 'Property\\b');
  assert.doesNotMatch(
    selfSrc,
    bannedHasOwnRe,
    'Use Object.hasOwn instead of legacy prototype property check'
  );
  assert.doesNotMatch(
    PROTO_A_JS,
    bannedHasOwnRe,
    'proto-pack-a.js must not use legacy prototype property check'
  );

  assert.match(
    PROTO_C_CSS,
    /#fsp-drawer,\s*#fsp-drawer-backdrop,\s*\.fsp-pc-tip/,
    'proto-pack-c.css must include #fsp-drawer-backdrop in --shade token scopes'
  );
  assert.match(
    PROTO_C_CSS,
    /--shade:\s*rgba\(15,\s*23,\s*42,\s*0\.08\);/,
    'proto-pack-c.css light --shade must be softened to rgba(15, 23, 42, 0.08)'
  );
  assert.match(
    STYLES_SRC,
    /--shade:\s*rgba\(15,\s*23,\s*42,\s*0\.08\);/,
    'styles.css assembled FSP_PROTO_CSS must mirror light --shade'
  );
  assert.match(
    STYLES_SRC,
    /:host\(\[data-panel-tone="light"\]\)\s*\.fsp-drawer-backdrop\s*\{\s*background:\s*rgba\(15,\s*23,\s*42,\s*0\.08\);/,
    'styles.css class selector must match light backdrop alpha 0.08'
  );

  assert.match(
    PROTO_A_JS,
    /function getSortedSubset\(\)/,
    'proto-pack-a.js must share getSortedSubset() across tableHTML, dxHTML, and prev/next navigation'
  );
  assert.match(
    PROTO_A_JS,
    /class="dx-detail"\s+data-a="detail"\s+data-fsp-f="req:\$\{r\.n\}"/,
    'proto-pack-a.js must render Details button inside .dx-nav'
  );
  assert.match(
    PROTO_A_CSS,
    /#fsp-card-request-cost\s+\.dx-nav\s+button\.dx-detail\b/,
    'proto-pack-a.css must style .dx-detail button'
  );
  assert.match(
    STYLES_SRC,
    /#fsp-card-request-cost\s+\.dx-nav\s+button\.dx-detail\b/,
    'styles.css assembled FSP_PROTO_CSS must include .dx-detail styles'
  );
  assert.match(
    ASSEMBLE_SRC,
    /\['详情 ↗',\s*'Details ↗'\]/,
    'assemble-fsp-protos.js must translate Details button label for English'
  );

  const protoBegin = FSP_SRC.indexOf('__initFspProtoPacks');
  assert.ok(protoBegin > 0, 'full-session-panel.js must contain assembled FSP_PROTO_JS');
  const assembledProto = FSP_SRC.slice(protoBegin);
  assert.match(
    assembledProto,
    /function getSortedSubset\(\)/,
    'full-session-panel.js must be assembled in parity with proto-pack-a.js'
  );
  assert.match(
    assembledProto,
    /class="dx-detail"\s+data-a="detail"/,
    'full-session-panel.js assembled Card 02 must include .dx-detail button'
  );
  assert.match(
    assembledProto,
    /"Details ↗"/,
    'full-session-panel.js assembled Card 02 must include English Details translation'
  );

  const sampleObj = { ok: true };
  assert.equal(Object.hasOwn(sampleObj, 'ok'), true);
});

test('Issue668-S2-1: Headless Chromium E2E inline-first request expand, up/down nav, details drawer, and light/dark backdrop scrim', async (t) => {
  const browserPath = findBrowserExecutable();
  if (!browserPath) {
    t.skip('No Chrome/Edge executable found for headless Chromium E2E test');
    return;
  }

  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-issue668-s2-'));
  const html = buildHarnessHtml();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/core.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(CORE_SRC);
      return;
    }
    if (urlPath === '/fsp.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(FSP_SRC);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolve) => server.listen(httpPort, '127.0.0.1', resolve));

  let proc = null;
  let cdp = null;
  try {
    proc = spawn(
      browserPath,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        '--window-size=920,860',
        `http://127.0.0.1:${httpPort}/`
      ],
      { stdio: 'ignore', windowsHide: true }
    );

    let pageTarget = null;
    const targetDeadline = Date.now() + 15000;
    while (Date.now() < targetDeadline) {
      const targets = await waitForJson(`http://127.0.0.1:${cdpPort}/json/list`, 15000);
      const ready = targets.find(
        (x) =>
          x.type === 'page' &&
          x.webSocketDebuggerUrl &&
          String(x.url || '').startsWith(`http://127.0.0.1:${httpPort}`)
      );
      if (ready) {
        pageTarget = ready;
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(pageTarget && pageTarget.webSocketDebuggerUrl, 'Missing CDP page target');

    cdp = new MiniCdp(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    await cdp.eval(`(async () => {
      const deadline = Date.now() + 10000;
      while (!window.__TEST_ENV__ && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      if (!window.__TEST_ENV__) throw new Error('Test harness did not initialize');
      window.__TEST_ENV__.ctrl.layout(true);
      window.__TEST_ENV__.ctrl.ensureCardMounted('request-cost');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return true;
    })()`);

    const metrics = await cdp.eval(`(async () => {
      const env = window.__TEST_ENV__;
      const sr = env.shadow;
      const card02 = sr.getElementById('fsp-card-request-cost');
      const drawer = sr.getElementById('fsp-drawer');
      const backdrop = sr.getElementById('fsp-drawer-backdrop');
      const waitFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const initialRows = Array.from(card02.querySelectorAll('tbody tr.r[data-fsp-f^="req:"]')).map((tr) => tr.getAttribute('data-fsp-f'));

      const r3Row = card02.querySelector('tbody tr.r[data-n="3"]');
      r3Row.click();
      await waitFrames();

      const dxAfterRowClick = card02.querySelector('tbody tr.dx');
      const rowsAfterRowClick = Array.from(card02.querySelectorAll('tbody tr.r[data-fsp-f^="req:"]')).map((tr) => tr.getAttribute('data-fsp-f'));
      const dxNavTextZh = dxAfterRowClick ? dxAfterRowClick.querySelector('.dx-nav').textContent.trim() : '';
      const prevBtn1 = dxAfterRowClick ? dxAfterRowClick.querySelector('[data-a="prev"]') : null;
      const nextBtn1 = dxAfterRowClick ? dxAfterRowClick.querySelector('[data-a="next"]') : null;
      const detailBtn1 = dxAfterRowClick ? dxAfterRowClick.querySelector('[data-a="detail"]') : null;
      const step1 = {
        dxPresent: Boolean(dxAfterRowClick),
        dxHeading: dxAfterRowClick ? dxAfterRowClick.querySelector('.dx-h b').textContent.trim() : '',
        dxText: dxAfterRowClick ? dxAfterRowClick.textContent : '',
        rowsAfterRowClick,
        drawerOpen: drawer.classList.contains('fsp-on'),
        backdropOn: backdrop.classList.contains('fsp-on'),
        backdropDisplay: getComputedStyle(backdrop).display,
        prevText: prevBtn1 ? prevBtn1.textContent.trim() : '',
        nextText: nextBtn1 ? nextBtn1.textContent.trim() : '',
        detailText: detailBtn1 ? detailBtn1.textContent.trim() : '',
        detailAttr: detailBtn1 ? detailBtn1.getAttribute('data-fsp-f') : '',
        prevDisabled: Boolean(prevBtn1 && prevBtn1.disabled),
        nextDisabled: Boolean(nextBtn1 && nextBtn1.disabled),
        dxNavTextZh
      };

      nextBtn1.click();
      await waitFrames();
      const dxAfterDown1 = card02.querySelector('tbody tr.dx');
      const step2DownToR2 = {
        dxPresent: Boolean(dxAfterDown1),
        dxHeading: dxAfterDown1 ? dxAfterDown1.querySelector('.dx-h b').textContent.trim() : '',
        drawerOpen: drawer.classList.contains('fsp-on'),
        prevDisabled: Boolean(dxAfterDown1 && dxAfterDown1.querySelector('[data-a="prev"]').disabled),
        nextDisabled: Boolean(dxAfterDown1 && dxAfterDown1.querySelector('[data-a="next"]').disabled)
      };

      dxAfterDown1.querySelector('[data-a="next"]').click();
      await waitFrames();
      const dxAfterDown2 = card02.querySelector('tbody tr.dx');
      const step3DownToR1 = {
        dxPresent: Boolean(dxAfterDown2),
        dxHeading: dxAfterDown2 ? dxAfterDown2.querySelector('.dx-h b').textContent.trim() : '',
        drawerOpen: drawer.classList.contains('fsp-on'),
        prevDisabled: Boolean(dxAfterDown2 && dxAfterDown2.querySelector('[data-a="prev"]').disabled),
        nextDisabled: Boolean(dxAfterDown2 && dxAfterDown2.querySelector('[data-a="next"]').disabled)
      };

      dxAfterDown2.querySelector('[data-a="prev"]').click();
      await waitFrames();
      const dxAfterUp1 = card02.querySelector('tbody tr.dx');
      const step4UpToR2 = {
        dxPresent: Boolean(dxAfterUp1),
        dxHeading: dxAfterUp1 ? dxAfterUp1.querySelector('.dx-h b').textContent.trim() : '',
        drawerOpen: drawer.classList.contains('fsp-on')
      };

      dxAfterUp1.querySelector('[data-a="detail"]').click();
      await waitFrames();
      const lightBackdropBg = getComputedStyle(backdrop).backgroundColor;
      const lightBackdropDisplay = getComputedStyle(backdrop).display;
      const step5DetailLight = {
        drawerOpen: drawer.classList.contains('fsp-on'),
        drawerTextHasR2: drawer.textContent.includes('R2'),
        backdropOn: backdrop.classList.contains('fsp-on'),
        backdropDisplay: lightBackdropDisplay,
        backdropBg: lightBackdropBg
      };

      backdrop.click();
      await waitFrames();
      const drawerClosedAfterBackdropClick = !drawer.classList.contains('fsp-on');

      card02.querySelector('tbody tr.dx [data-a="detail"]').click();
      await waitFrames();
      const drawerReopenedAfterDetailClick = drawer.classList.contains('fsp-on');

      env.setTheme('dark');
      await waitFrames();
      const darkBackdropBg = getComputedStyle(backdrop).backgroundColor;
      const darkBackdropOn = backdrop.classList.contains('fsp-on');

      backdrop.click();
      await waitFrames();
      card02.querySelector('tbody tr.r[data-n="2"]').click();
      await waitFrames();
      const collapseCheck = {
        dxRemoved: !card02.querySelector('tbody tr.dx'),
        drawerStillClosed: !drawer.classList.contains('fsp-on')
      };

      env.setTheme('light');
      env.setLang('en');
      await waitFrames();
      card02.querySelector('tbody tr.r[data-n="3"]').click();
      await waitFrames();
      const dxEn = card02.querySelector('tbody tr.dx');
      const enCheck = {
        dxPresent: Boolean(dxEn),
        drawerClosed: !drawer.classList.contains('fsp-on'),
        prevText: dxEn ? dxEn.querySelector('[data-a="prev"]').textContent.trim() : '',
        nextText: dxEn ? dxEn.querySelector('[data-a="next"]').textContent.trim() : '',
        detailText: dxEn ? dxEn.querySelector('[data-a="detail"]').textContent.trim() : '',
        navText: dxEn ? dxEn.querySelector('.dx-nav').textContent.trim() : ''
      };

      const row3ForKey = card02.querySelector('tbody tr.r[data-n="3"]');
      row3ForKey.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await waitFrames();
      const keyCollapseOk = !card02.querySelector('tbody tr.dx') && !drawer.classList.contains('fsp-on');
      card02.querySelector('tbody tr.r[data-n="3"]').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
      await waitFrames();
      const keyExpandOk = Boolean(card02.querySelector('tbody tr.dx')) && !drawer.classList.contains('fsp-on');

      const extBtn = document.createElement('button');
      extBtn.id = 'ext-req-trigger';
      extBtn.type = 'button';
      extBtn.setAttribute('data-fsp-f', 'req:1');
      extBtn.textContent = 'External R1';
      sr.getElementById('fsp-grid').appendChild(extBtn);
      extBtn.click();
      await waitFrames();
      const extClick1OpensDrawer = drawer.classList.contains('fsp-on');
      extBtn.click();
      await waitFrames();
      const extClick2ClosesDrawer = !drawer.classList.contains('fsp-on');
      extBtn.remove();

      return {
        initialRows,
        step1,
        step2DownToR2,
        step3DownToR1,
        step4UpToR2,
        step5DetailLight,
        drawerClosedAfterBackdropClick,
        drawerReopenedAfterDetailClick,
        darkBackdropBg,
        darkBackdropOn,
        collapseCheck,
        enCheck,
        keyCollapseOk,
        keyExpandOk,
        extClick1OpensDrawer,
        extClick2ClosesDrawer
      };
    })()`);

    assert.equal(
      cdp.exceptions.length,
      0,
      `Unexpected browser exceptions: ${cdp.exceptions.join('; ')}`
    );
    assert.deepEqual(metrics.initialRows, ['req:3', 'req:2', 'req:1']);

    assert.equal(
      metrics.step1.dxPresent,
      true,
      'Single-click request row must expand inline <tr class="dx"> immediately'
    );
    assert.equal(metrics.step1.dxHeading, 'R3');
    assert.ok(
      metrics.step1.dxText.includes('Token 对照') &&
        metrics.step1.dxText.includes('耗时拆解') &&
        metrics.step1.dxText.includes('费用与省费')
    );
    assert.deepEqual(
      metrics.step1.rowsAfterRowClick,
      ['req:3', 'req:2', 'req:1'],
      'Expanding one row inline must keep sibling rows visible'
    );
    assert.equal(
      metrics.step1.drawerOpen,
      false,
      'Single-click request row must NOT auto-open #fsp-drawer'
    );
    assert.equal(
      metrics.step1.backdropOn,
      false,
      '#fsp-drawer-backdrop must stay inactive when drawer is closed'
    );
    assert.equal(metrics.step1.backdropDisplay, 'none');

    assert.ok(
      metrics.step1.prevText.includes('↑'),
      `Prev button must use vertical up arrow, got: ${metrics.step1.prevText}`
    );
    assert.ok(
      metrics.step1.nextText.includes('↓'),
      `Next button must use vertical down arrow, got: ${metrics.step1.nextText}`
    );
    assert.doesNotMatch(
      metrics.step1.dxNavTextZh,
      /[‹›]/,
      'Inline .dx-nav must not render horizontal ‹ or › arrows'
    );
    assert.ok(
      metrics.step1.detailText.includes('详情'),
      `Details button must render 详情, got: ${metrics.step1.detailText}`
    );
    assert.equal(metrics.step1.detailAttr, 'req:3');
    assert.equal(metrics.step1.prevDisabled, true, 'Top row R3 must disable ↑ prev button');
    assert.equal(metrics.step1.nextDisabled, false, 'Top row R3 must enable ↓ next button');

    assert.equal(metrics.step2DownToR2.dxPresent, true);
    assert.equal(
      metrics.step2DownToR2.dxHeading,
      'R2',
      'Clicking ↓ from top row R3 must move inline panel to R2 below'
    );
    assert.equal(metrics.step2DownToR2.drawerOpen, false);
    assert.equal(metrics.step2DownToR2.prevDisabled, false);
    assert.equal(metrics.step2DownToR2.nextDisabled, false);

    assert.equal(metrics.step3DownToR1.dxPresent, true);
    assert.equal(
      metrics.step3DownToR1.dxHeading,
      'R1',
      'Clicking ↓ from R2 must move inline panel to bottom row R1'
    );
    assert.equal(metrics.step3DownToR1.drawerOpen, false);
    assert.equal(metrics.step3DownToR1.prevDisabled, false);
    assert.equal(metrics.step3DownToR1.nextDisabled, true);

    assert.equal(metrics.step4UpToR2.dxPresent, true);
    assert.equal(
      metrics.step4UpToR2.dxHeading,
      'R2',
      'Clicking ↑ from R1 must move inline panel back up to R2'
    );
    assert.equal(metrics.step4UpToR2.drawerOpen, false);

    assert.equal(
      metrics.step5DetailLight.drawerOpen,
      true,
      'Clicking Details button must open #fsp-drawer'
    );
    assert.equal(
      metrics.step5DetailLight.drawerTextHasR2,
      true,
      'Opened drawer must render details for selected request R2'
    );
    assert.equal(
      metrics.step5DetailLight.backdropOn,
      true,
      'Float drawer mode must activate #fsp-drawer-backdrop'
    );
    assert.notEqual(metrics.step5DetailLight.backdropDisplay, 'none');

    const lightRgba = parseRgbaAlpha(metrics.step5DetailLight.backdropBg);
    assert.ok(
      lightRgba,
      `Light backdrop backgroundColor must be valid rgb/rgba, got: ${metrics.step5DetailLight.backdropBg}`
    );
    assert.ok(
      lightRgba.a > 0 && lightRgba.a <= 0.16,
      `Light theme backdrop alpha must be soft (<= 0.16), got ${lightRgba.a} (${metrics.step5DetailLight.backdropBg})`
    );

    assert.equal(metrics.drawerClosedAfterBackdropClick, true);
    assert.equal(metrics.drawerReopenedAfterDetailClick, true);

    assert.equal(metrics.darkBackdropOn, true);
    const darkRgba = parseRgbaAlpha(metrics.darkBackdropBg);
    assert.ok(
      darkRgba,
      `Dark backdrop backgroundColor must be valid rgb/rgba, got: ${metrics.darkBackdropBg}`
    );
    assert.ok(
      darkRgba.a >= 0.35,
      `Dark theme backdrop alpha must stay >= 0.35, got ${darkRgba.a} (${metrics.darkBackdropBg})`
    );

    assert.equal(metrics.collapseCheck.dxRemoved, true);
    assert.equal(metrics.collapseCheck.drawerStillClosed, true);

    assert.equal(metrics.enCheck.dxPresent, true);
    assert.equal(metrics.enCheck.drawerClosed, true);
    assert.ok(metrics.enCheck.prevText.includes('↑') && metrics.enCheck.nextText.includes('↓'));
    assert.ok(metrics.enCheck.detailText.includes('Details'));
    assert.doesNotMatch(
      metrics.enCheck.navText,
      /[\u4e00-\u9fff]/,
      `English .dx-nav must not leak Chinese: ${metrics.enCheck.navText}`
    );
    assert.equal(
      metrics.keyCollapseOk,
      true,
      'Pressing Enter on expanded Card 02 row must collapse inline panel without opening drawer'
    );
    assert.equal(
      metrics.keyExpandOk,
      true,
      'Pressing Enter on collapsed Card 02 row must expand inline panel without opening drawer'
    );
    assert.equal(
      metrics.extClick1OpensDrawer,
      true,
      'External [data-fsp-f="req:1"] button outside Card 02 must still open #fsp-drawer immediately'
    );
    assert.equal(
      metrics.extClick2ClosesDrawer,
      true,
      'Second click on external [data-fsp-f="req:1"] button must still toggle-dismiss #fsp-drawer'
    );
    if (process.env.AG_ISSUE668_DUMP_METRICS === '1') {
      console.log('ISSUE668_S2_METRICS:' + JSON.stringify(metrics));
    }
  } finally {
    if (cdp) cdp.close();
    if (proc) {
      try {
        proc.kill();
      } catch {}
    }
    try {
      server.close();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
});
