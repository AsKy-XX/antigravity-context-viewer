'use strict';

process.noAsar = true;
process.env.AG_METER_TEST_MODE = '1';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { CdpClient, findBrowserExecutable } = require(
  path.join(ROOT, 'tests', 'host-settings-browser-fixture.js')
);

const W64_TOUCHED_JS_FILES = [
  'src/renderer/insights-and-views.js',
  'src/renderer/quick-issue-pr-portal.js',
  'src/renderer/config-backup-sync-ui.js',
  'src/renderer/aux-file-tabs.js',
  'tests/meter-w64-insights-portal-sync-polarity.test.js'
];

function scanJsOrdinaryComments(src) {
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
    /@(?:ag-ide-exclude-(?:start|end)|INSERT_[A-Z0-9_]+)|(?:BEGIN|END)\s+FSP_PROTO|MIT License|Copyright\s*\(c\)|Environment:\s*Antigravity/i.test(
      txt
    );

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

  const scanTemplateChunk = (chunk, startLine) => {
    let pos = 0;
    while (pos < chunk.length) {
      const hIdx = chunk.indexOf(htmlOpen, pos);
      if (hIdx === -1) break;
      const hEnd = chunk.indexOf(htmlClose, hIdx + 4);
      const raw = hEnd >= 0 ? chunk.slice(hIdx, hEnd + 3) : chunk.slice(hIdx, hIdx + 48);
      if (!isAllowedDirective(raw)) {
        const nlCount = (chunk.slice(0, hIdx).match(/\n/g) || []).length;
        hits.push({ line: startLine + nlCount, kind: 'template_html', text: raw.slice(0, 80) });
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
        hits.push({ line: startLine + nlCount, kind: 'template_css', text: raw.slice(0, 80) });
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
        scanTemplateChunk(src.slice(chunkStart, i), chunkStartLine);
        i += 1;
        prevTokenType = 'value';
        prevWord = '';
        return;
      }
      if (code === DOLLAR && i + 1 < len && src.charCodeAt(i + 1) === LBRACE) {
        scanTemplateChunk(src.slice(chunkStart, i), chunkStartLine);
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
      i += 1;
      while (i < len) {
        const sc = src.charCodeAt(i);
        if (sc === BACKSLASH) {
          if (i + 1 < len && src.charCodeAt(i + 1) === NEWLINE) line += 1;
          i += 2;
          continue;
        }
        if (sc === NEWLINE) line += 1;
        i += 1;
        if (sc === q) break;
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
        if (!isAllowedDirective(raw)) hits.push({ line, kind: 'line', text: raw.slice(0, 80) });
        i = nl >= 0 ? nl : len;
        continue;
      }
      if (next === STAR) {
        const startLine = line;
        const end = src.indexOf(blockClose, i + 2);
        const raw = end >= 0 ? src.slice(i, end + 2) : src.slice(i);
        if (!isAllowedDirective(raw)) {
          hits.push({ line: startLine, kind: 'block', text: raw.slice(0, 80) });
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

function decodePng(buf) {
  assert.equal(
    buf.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    'Expected valid PNG signature'
  );
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatParts = [];
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }
  assert.equal(bitDepth, 8, 'Expected 8-bit PNG');
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(bpp === 3 || bpp === 4, `Unsupported PNG colorType=${colorType}`);
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 4);
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart];
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[rowStart + 1 + x];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let val = raw;
      if (filter === 1) val = (raw + a) & 255;
      else if (filter === 2) val = (raw + b) & 255;
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 255;
      else if (filter === 4) val = (raw + paeth(a, b, c)) & 255;
      curRow[x] = val;
    }
    for (let px = 0; px < width; px += 1) {
      const srcIdx = px * bpp;
      const dstIdx = (y * width + px) * 4;
      out[dstIdx] = curRow[srcIdx];
      out[dstIdx + 1] = curRow[srcIdx + 1];
      out[dstIdx + 2] = curRow[srcIdx + 2];
      out[dstIdx + 3] = bpp === 4 ? curRow[srcIdx + 3] : 255;
    }
    curRow.copy(prevRow);
  }
  return { width, height, data: out };
}

function srgbRelLum(r, g, b) {
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function wcagRatioRgb(r1, g1, b1, r2, g2, b2) {
  const l1 = srgbRelLum(r1, g1, b1);
  const l2 = srgbRelLum(r2, g2, b2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

async function measureDualFrameContrast(cdp, key, selectorFnJs, opts = {}) {
  const mode = opts.mode || 'text';
  const rect = await cdp.evaluate(`(() => {
    const el = (${selectorFnJs})();
    if (!el) return null;
    if (typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
    }
    const r = el.getBoundingClientRect();
    if (!r || r.width < 1 || r.height < 1) return null;
    return {
      x: Math.max(0, Math.floor(r.left) - 1),
      y: Math.max(0, Math.floor(r.top) - 1),
      width: Math.max(2, Math.ceil(r.width) + 2),
      height: Math.max(2, Math.ceil(r.height) + 2)
    };
  })()`);
  assert.ok(rect, `Target element not found or invisible for ${key}`);

  await cdp.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const shot1 = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 }
  });

  await cdp.evaluate(`(() => {
    const el = (${selectorFnJs})();
    if (!el) return;
    const mode = ${JSON.stringify(mode)};
    if (mode === 'placeholder') {
      const rn = typeof el.getRootNode === 'function' ? el.getRootNode() : document;
      const targetStyleHost = rn && rn.nodeType === 11 ? rn : document.head;
      if (targetStyleHost && !targetStyleHost.querySelector('#w64-hide-ph-style')) {
        const st = document.createElement('style');
        st.id = 'w64-hide-ph-style';
        st.textContent = '[data-w64-hide-ph="true"]::placeholder { color: transparent !important; opacity: 0 !important; }';
        targetStyleHost.appendChild(st);
      }
      el.setAttribute('data-w64-hide-ph', 'true');
      return;
    }
    el.__w64PrevColor = el.style.color;
    el.__w64PrevVis = el.style.visibility;
    el.__w64PrevTrans = el.style.transition;
    el.style.setProperty('transition', 'none', 'important');
    if (mode === 'icon') {
      el.style.setProperty('visibility', 'hidden', 'important');
      return;
    }
    el.style.setProperty('color', 'transparent', 'important');
    for (const ch of Array.from(el.querySelectorAll?.('span, strong, b, em, a, code') || [])) {
      ch.__w64PrevColor = ch.style.color;
      ch.__w64PrevTrans = ch.style.transition;
      ch.style.setProperty('transition', 'none', 'important');
      ch.style.setProperty('color', 'transparent', 'important');
    }
    for (const s of Array.from(el.querySelectorAll?.('svg') || [])) {
      s.__w64PrevVis = s.style.visibility;
      s.__w64PrevTrans = s.style.transition;
      s.style.setProperty('transition', 'none', 'important');
      s.style.setProperty('visibility', 'hidden', 'important');
    }
  })()`);

  await cdp.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const shot2 = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 }
  });

  await cdp.evaluate(`(() => {
    const el = (${selectorFnJs})();
    if (!el) return;
    el.removeAttribute('data-w64-hide-ph');
    el.style.removeProperty('color');
    el.style.removeProperty('visibility');
    el.style.removeProperty('transition');
    if (el.__w64PrevColor) el.style.color = el.__w64PrevColor;
    if (el.__w64PrevVis) el.style.visibility = el.__w64PrevVis;
    if (el.__w64PrevTrans) el.style.transition = el.__w64PrevTrans;
    for (const ch of Array.from(el.querySelectorAll?.('span, strong, b, em, a, code') || [])) {
      ch.style.removeProperty('color');
      ch.style.removeProperty('transition');
      if (ch.__w64PrevColor) ch.style.color = ch.__w64PrevColor;
      if (ch.__w64PrevTrans) ch.style.transition = ch.__w64PrevTrans;
    }
    for (const s of Array.from(el.querySelectorAll?.('svg') || [])) {
      s.style.removeProperty('visibility');
      s.style.removeProperty('transition');
      if (s.__w64PrevVis) s.style.visibility = s.__w64PrevVis;
      if (s.__w64PrevTrans) s.style.transition = s.__w64PrevTrans;
    }
  })()`);

  const png1 = decodePng(Buffer.from(shot1.data, 'base64'));
  const png2 = decodePng(Buffer.from(shot2.data, 'base64'));
  assert.equal(png1.width, png2.width, `Frame width mismatch for ${key}`);
  assert.equal(png1.height, png2.height, `Frame height mismatch for ${key}`);

  let maxRatio = 1;
  let diffPixels = 0;
  let bestFg = null;
  let bestBg = null;
  const totalPx = png1.width * png1.height;
  for (let p = 0; p < totalPx; p += 1) {
    const idx = p * 4;
    const r1 = png1.data[idx];
    const g1 = png1.data[idx + 1];
    const b1 = png1.data[idx + 2];
    const r2 = png2.data[idx];
    const g2 = png2.data[idx + 1];
    const b2 = png2.data[idx + 2];
    const diff = Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
    if (diff < 8) continue;
    diffPixels += 1;
    const ratio = wcagRatioRgb(r1, g1, b1, r2, g2, b2);
    if (ratio > maxRatio) {
      maxRatio = ratio;
      bestFg = [r1, g1, b1];
      bestBg = [r2, g2, b2];
    }
  }
  return {
    key,
    diffPixels,
    maxRatio: Number(maxRatio.toFixed(3)),
    fg: bestFg,
    bg: bestBg
  };
}

async function withHeadlessChromium(html, routes, fn, opts = {}) {
  const { path: browserPath } = findBrowserExecutable();
  if (!browserPath) return { skipped: true };

  const queryStr = opts.query ? `?${opts.query}` : '';
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/').split('?')[0];
    if (reqPath === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (Object.hasOwn(routes, reqPath)) {
      const entry = routes[reqPath];
      res.writeHead(200, {
        'Content-Type': entry.contentType || 'application/javascript; charset=utf-8'
      });
      res.end(entry.body);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w64-chrome-'));
  let proc = null;
  let cdp = null;
  try {
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--force-color-profile=srgb',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${userDataDir}`,
      '--window-size=1440,960',
      '--remote-debugging-port=0',
      `http://127.0.0.1:${port}/${queryStr}`
    ];
    proc = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let wsUrl = '';
    const deadline = Date.now() + 20000;
    await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const onData = (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          wsUrl = m[1];
          cleanup();
          resolve();
        }
      };
      const onExit = (code) => {
        cleanup();
        reject(new Error(`Browser exited early (${code}): ${stderrBuf.slice(0, 400)}`));
      };
      const timer = setInterval(() => {
        if (Date.now() > deadline) {
          cleanup();
          reject(new Error(`Timed out waiting for DevTools URL: ${stderrBuf.slice(0, 400)}`));
        }
      }, 100);
      const cleanup = () => {
        clearInterval(timer);
        proc.stderr?.off('data', onData);
        proc.off('exit', onExit);
      };
      proc.stderr?.on('data', onData);
      proc.on('exit', onExit);
    });

    const dbgPort = new URL(wsUrl).port;
    let pageTarget = null;
    for (let i = 0; i < 60; i += 1) {
      const list = await new Promise((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${dbgPort}/json`, (r) => {
            let buf = '';
            r.on('data', (d) => {
              buf += d.toString('utf8');
            });
            r.on('end', () => {
              try {
                resolve(JSON.parse(buf));
              } catch (e) {
                reject(e);
              }
            });
          })
          .on('error', reject);
      });
      pageTarget = (Array.isArray(list) ? list : []).find(
        (x) => x.type === 'page' && String(x.url || '').includes(`127.0.0.1:${port}`)
      );
      if (pageTarget?.webSocketDebuggerUrl) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Expected headless Chromium page target');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    const exceptions = [];
    cdp.ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || ''));
        if (msg.method === 'Runtime.exceptionThrown') {
          exceptions.push(
            msg.params?.exceptionDetails?.exception?.description ||
              msg.params?.exceptionDetails?.text ||
              'exception'
          );
        }
      } catch {}
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 960,
      deviceScaleFactor: 2,
      mobile: false
    });
    let ready = false;
    for (let i = 0; i < 180; i += 1) {
      ready = await cdp.evaluate(
        'document.readyState === "complete" && Boolean(window.__W64_READY__)'
      );
      if (ready) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const bootErr = await cdp.evaluate('window.__W64_BOOT_ERR__ || null');
    assert.equal(bootErr, null, `Boot error: ${bootErr}`);
    assert.equal(
      ready,
      true,
      `Page did not reach ready state; exceptions=${JSON.stringify(exceptions)}`
    );
    const result = await fn(cdp);
    return { skipped: false, result };
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {}
    }
    if (proc) {
      try {
        proc.kill('SIGKILL');
      } catch {}
    }
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  }
}

async function dispatchKey(cdp, key, code, vk, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk
  });
}

function buildSharedRoutes() {
  return {
    '/meter-core.js': { body: fs.readFileSync(path.join(ROOT, 'lib/meter-core.js'), 'utf8') },
    '/ui-feedback.js': {
      body: fs.readFileSync(path.join(ROOT, 'src/renderer/ui-feedback.js'), 'utf8')
    },
    '/insights-and-views.js': {
      body: fs.readFileSync(path.join(ROOT, 'src/renderer/insights-and-views.js'), 'utf8')
    },
    '/quick-issue-pr-portal.js': {
      body: fs.readFileSync(path.join(ROOT, 'src/renderer/quick-issue-pr-portal.js'), 'utf8')
    },
    '/config-backup-sync-ui.js': {
      body: fs.readFileSync(path.join(ROOT, 'src/renderer/config-backup-sync-ui.js'), 'utf8')
    },
    '/aux-file-tabs.js': {
      body: fs.readFileSync(path.join(ROOT, 'src/renderer/aux-file-tabs.js'), 'utf8')
    }
  };
}

function buildHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <title>W64 Insights Portal Sync & Aux Tabs Polarity / Lite / Focus Audit</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 1440px;
      height: 960px;
      overflow: hidden;
      font-family: "Segoe UI", system-ui, sans-serif;
    }
    #host-workbench {
      display: grid;
      grid-template-columns: 220px 1fr 380px;
      width: 1440px;
      height: 960px;
      position: relative;
      background: var(--background);
      color: var(--foreground);
    }
    #left-sidebar {
      position: relative;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 12px 10px;
      background: var(--background);
      border-right: 1px solid rgba(128, 128, 128, 0.2);
      z-index: 30;
    }
    #left-sidebar button {
      height: 32px;
      padding: 0 10px;
      border-radius: 7px;
      border: 0;
      background: transparent;
      color: var(--foreground);
      font-size: 13px;
      text-align: left;
      cursor: pointer;
    }
    #main-workspace {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      padding: 12px;
      gap: 10px;
      overflow-y: auto;
      background: var(--background);
    }
    #views-topbar-host {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      background: var(--background);
      border-radius: 8px;
    }
    #ns-settings-host {
      display: block;
      width: 100%;
      background: var(--ag-custom-panel-bg);
      border-radius: 12px;
      padding: 12px;
    }
    #right-aux-pane {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 10px;
      border-left: 1px solid rgba(128, 128, 128, 0.2);
      background: var(--background);
      min-width: 0;
      overflow-y: auto;
    }
    #ag-context-meter {
      display: block;
      width: 100%;
      background: var(--ag-custom-panel-bg);
      border-radius: 10px;
      padding: 8px;
    }
    [data-side-panel-focus-scope="true"] {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 260px;
      background: var(--background);
    }
    [data-side-panel-strip="true"] {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px;
      background: var(--background);
      border-radius: 8px;
    }
    [data-side-panel-body="true"] {
      flex: 1 1 auto;
      min-height: 180px;
      background: var(--ag-custom-panel-bg);
      border-radius: 8px;
      overflow: hidden;
    }
  </style>
</head>
<body>
  <div id="host-workbench">
    <aside id="left-sidebar" data-testid="left-sidebar">
      <button id="native-plugins-btn" type="button" data-testid="plugins-button">Customizations</button>
    </aside>
    <main id="main-workspace" data-testid="main-content">
      <div id="views-topbar-host">
        <button id="underlying-chat-btn" type="button">Chat Action</button>
      </div>
      <div id="ns-settings-host"></div>
    </main>
    <section id="right-aux-pane">
      <div id="ag-context-meter"></div>
      <div data-side-panel-focus-scope="true">
        <div data-side-panel-strip="true">
          <button id="native-aux-tab" type="button" role="tab" aria-selected="true">Context</button>
        </div>
        <div data-side-panel-body="true">
          <div id="native-aux-body">Native Body</div>
        </div>
      </div>
    </section>
  </div>
  <script>window.module = undefined; window.exports = undefined;</script>
  <script src="/meter-core.js"></script>
  <script src="/ui-feedback.js"></script>
  <script src="/insights-and-views.js"></script>
  <script src="/quick-issue-pr-portal.js"></script>
  <script src="/config-backup-sync-ui.js"></script>
  <script src="/aux-file-tabs.js"></script>
  <script>
    (async function () {
      try {
        const params = new URLSearchParams(location.search);
        if (params.get('lite') === '1') {
          document.documentElement.setAttribute('data-ag-lite-mode', 'true');
        }

        const PRESETS = {
          A: {
            hostTheme: 'dark',
            panelTone: 'light',
            hostBg: '#18181c',
            hostFg: '#efefef',
            hostMutedFg: '#b4b4bb',
            panelVars: {
              '--ag-custom-panel-bg': '#ffffff',
              '--ag-panel-card': '#f9f9f9',
              '--ag-panel-surface': '#f4f4f6',
              '--ag-panel-elevated': '#ffffff',
              '--ag-panel-inset': '#f2f3f6',
              '--ag-panel-popover-bg': '#ffffff',
              '--ag-panel-popover-fg': '#18181b',
              '--ag-panel-popover-fg-secondary': '#3f3f46',
              '--ag-panel-popover-fg-muted': '#52525b',
              '--ag-panel-row-bg': '#f4f5f8',
              '--ag-host-bg': '#18181c',
              '--ag-host-theme-bg': '#ffffff',
              '--ag-host-fg': '#18181b',
              '--ag-host-fg-secondary': '#3f3f46',
              '--ag-host-fg-muted': '#52525b',
              '--ag-host-border': 'rgba(24, 24, 27, 0.14)',
              '--ag-host-control-border': 'rgba(24, 24, 27, 0.18)',
              '--ag-host-accent': '#1d4ed8',
              '--ag-host-accent-fg': '#ffffff',
              '--ag-host-accent-border': '#2563eb',
              '--ag-host-accent-soft-bg': '#e2ebfe',
              '--ag-host-accent-on-soft': '#1d4ed8'
            }
          },
          B: {
            hostTheme: 'light',
            panelTone: 'dark',
            hostBg: '#ffffff',
            hostFg: '#18181b',
            hostMutedFg: '#4b5563',
            panelVars: {
              '--ag-custom-panel-bg': '#18181c',
              '--ag-panel-card': '#212125',
              '--ag-panel-surface': '#26262b',
              '--ag-panel-elevated': '#2a2a2f',
              '--ag-panel-inset': '#141418',
              '--ag-panel-popover-bg': '#313134',
              '--ag-panel-popover-fg': '#ececef',
              '--ag-panel-popover-fg-secondary': '#c5c5c8',
              '--ag-panel-popover-fg-muted': '#a1a1aa',
              '--ag-panel-row-bg': '#242429',
              '--ag-host-bg': '#ffffff',
              '--ag-host-theme-bg': '#18181c',
              '--ag-host-fg': '#ececef',
              '--ag-host-fg-secondary': '#c5c5c8',
              '--ag-host-fg-muted': '#a1a1aa',
              '--ag-host-border': 'rgba(255, 255, 255, 0.14)',
              '--ag-host-control-border': 'rgba(255, 255, 255, 0.18)',
              '--ag-host-accent': '#1d4ed8',
              '--ag-host-accent-fg': '#ffffff',
              '--ag-host-accent-border': '#60a5fa',
              '--ag-host-accent-soft-bg': '#1b243b',
              '--ag-host-accent-on-soft': '#93c5fd'
            }
          }
        };

        const meterHost = document.getElementById('ag-context-meter');
        const meterShadow = meterHost.attachShadow({ mode: 'open' });
        const meterStyle = document.createElement('style');
        meterStyle.textContent = window.AGQuickIssuePrPortal.buildQuickPortalCss() + ' #panel { background: var(--ag-custom-panel-bg); padding: 6px; border-radius: 8px; } .panel-header-actions { display: flex; align-items: center; gap: 6px; }';
        meterShadow.appendChild(meterStyle);
        const meterInner = document.createElement('div');
        meterInner.id = 'panel';
        meterInner.innerHTML = '<div class="panel-header-actions"></div><div id="orch-mount"></div>';
        meterShadow.appendChild(meterInner);

        const nsHost = document.getElementById('ns-settings-host');
        const nsShadow = nsHost.attachShadow({ mode: 'open' });
        const nsStyle = document.createElement('style');
        nsStyle.textContent = window.AGQuickIssuePrPortal.buildQuickPortalCss()
          + '\\n' + window.AGConfigBackupSyncUI.buildConfigBackupSyncCss()
          + '\\n.ag-ns-page { background: var(--ag-custom-panel-bg); color: var(--ag-host-fg); display: flex; flex-direction: column; gap: 10px; }';
        nsShadow.appendChild(nsStyle);
        const nsPage = document.createElement('div');
        nsPage.className = 'ag-ns-page';
        nsPage.innerHTML = window.AGQuickIssuePrPortal.buildQuickPortalSettingsBarHtml()
          + window.AGConfigBackupSyncUI.buildConfigBackupSyncCardHtml();
        nsShadow.appendChild(nsPage);
        const cbsSecEl = nsShadow.getElementById('ag-ns-sec-config-sync');
        if (cbsSecEl) cbsSecEl.hidden = false;

        let currentHostTheme = 'dark';
        const qsmCtrl = window.AGQuickIssuePrPortal.createQuickSubmitModalController({
          document,
          window,
          getTheme: () => currentHostTheme,
          getRuntimeMeta: () => ({ appVersion: '1.2.1', mode: 'desktop', platform: 'win32' }),
          getCapability: async () => ({
            ok: true,
            canDirectSubmit: false,
            authSource: 'none',
            ghInstalled: false,
            ghAuthenticated: false
          }),
          submitIssue: async () => ({ ok: false, error: 'Simulated submission error for contrast check' })
        });

        const qpPanelCtrl = window.AGQuickIssuePrPortal.createQuickPortalPanelController({
          document,
          shadow: meterShadow,
          getContainerWidth: () => 460,
          composerController: qsmCtrl,
          onOpenIssue: (_url, ctx) => qsmCtrl.open('issue', ctx),
          onOpenPr: (_url, ctx) => qsmCtrl.open('pr', ctx)
        });
        qpPanelCtrl.render({ containerWidth: 460 });

        const qpSettingsCtrl = window.AGQuickIssuePrPortal.initQuickPortalSettings(nsShadow, {
          composerController: qsmCtrl,
          onCopyAiPrompt: async () => true,
          copiedFeedbackMs: 60000
        });
        window.AGQuickIssuePrPortal.renderQuickPortalSettings(nsShadow, {});

        let cbsSaveDelayMs = 0;
        let cbsSnapshots = [
          { id: 'snap-1', createdAt: '2026-12-27T09:00:00Z', reason: 'before-import', sizeBytes: 2048 },
          { id: 'snap-2', createdAt: '2026-12-27T10:00:00Z', reason: 'manual-backup', sizeBytes: 4096 }
        ];
        const cbsServerState = {
          provider: 'webdav',
          autoSync: false,
          includeCredentials: false,
          folderPath: '',
          gistId: '',
          gistTokenConfigured: false,
          webdavUrl: 'https://dav.example.com/old-server-path/antigravity/config-backup-snapshot-001.json',
          webdavUsername: 'elvis',
          webdavPasswordConfigured: false,
          lastSyncAt: '2026-12-27T10:05:00Z',
          lastSyncStatus: 'ok'
        };

        const cbsCtrl = window.AGConfigBackupSyncUI.initConfigBackupSyncSettings(nsShadow, {
          lang: 'zh-CN',
          autoLoad: false,
          request: async (route, payload) => {
            if (route === '/config-sync-status') {
              return { ok: true, config: { ...cbsServerState } };
            }
            if (route === '/config-sync-save') {
              const snapshotBefore = { ...cbsServerState, autoSync: Boolean(payload?.autoSync) };
              if (cbsSaveDelayMs > 0) {
                await new Promise((r) => setTimeout(r, cbsSaveDelayMs));
              }
              cbsServerState.autoSync = snapshotBefore.autoSync;
              return { ok: true, config: snapshotBefore };
            }
            if (route === '/config-backup-snapshots') {
              return { ok: true, snapshots: cbsSnapshots.map((s) => ({ ...s })) };
            }
            if (route === '/config-backup-preview') {
              return {
                ok: true,
                summary: { sectionsCount: 5, byteLength: 3200 },
                sectionsSummary: { encrypted: true, requiresPassphrase: true }
              };
            }
            return { ok: true };
          }
        });
        await cbsCtrl.refresh();

        const today = new Date();
        const pad2 = (n) => String(n).padStart(2, '0');
        const todayStr = today.getFullYear() + '-' + pad2(today.getMonth() + 1) + '-' + pad2(today.getDate());
        const sampleSessions = [
          {
            id: 'sess-current-1',
            sessionId: 'sess-current-1',
            title: 'W64 Polarity Verification Session Alpha',
            project: 'AntigravityContextViewer',
            projectName: 'AntigravityContextViewer',
            model: 'gemini-4-neon',
            totalTokens: 128000,
            inputTokens: 80000,
            outputTokens: 12000,
            cacheReadTokens: 36000,
            durationMs: 42000,
            timestamp: Date.now(),
            dateKey: todayStr,
            isCurrent: true,
            tools: [{ name: 'read_file', count: 6 }]
          },
          {
            id: 'sess-other-2',
            sessionId: 'sess-other-2',
            title: 'Secondary Session Beta',
            project: 'AntigravityContextViewer',
            projectName: 'AntigravityContextViewer',
            model: 'gemini-4-neon',
            totalTokens: 54000,
            inputTokens: 34000,
            outputTokens: 6000,
            cacheReadTokens: 14000,
            durationMs: 18000,
            timestamp: Date.now() - 3600000,
            dateKey: todayStr,
            isCurrent: false,
            tools: [{ name: 'edit_file', count: 3 }]
          }
        ];

        const insightsCtrl = window.AGInsightsAndViews.createSidebarInsightsHostController({
          document,
          window,
          lang: 'zh-CN',
          getConversationSnapshot: () => ({ sessionId: 'sess-current-1' }),
          getPlanStatus: () => ({
            tierKey: 'pro',
            tierLabel: 'Pro',
            currency: 'USD',
            actualPricePaid: 20,
            priceMode: 'preset'
          }),
          getInsightsData: () => ({
            summary: { totalTokens: 182000, totalSessions: 2, cacheHitPct: 42 },
            sessions: sampleSessions,
            heatmapCells: [{ date: todayStr, tokens: 182000, sessions: 2 }]
          }),
          accountState: {
            activeAccount: {
              name: 'Elvis',
              email: 'elvis@example.com',
              planName: 'Pro',
              planPrice: '$20 / mo'
            },
            planStatus: {
              tierKey: 'pro',
              tierLabel: 'Pro',
              currency: 'USD',
              actualPricePaid: 20,
              priceMode: 'preset'
            },
            accounts: []
          },
          liveState: { latest: { sessionId: 'sess-current-1', cacheHitPct: 42 } }
        });
        insightsCtrl.syncMount('zh-CN');

        const viewsStyle = document.createElement('style');
        viewsStyle.textContent = window.AGInsightsAndViews.INSIGHTS_VIEWS_CSS;
        document.head.appendChild(viewsStyle);

        const sessionViewsCtrl = window.AGInsightsAndViews.createSessionFourViewsController({
          document,
          window,
          lang: 'zh-CN'
        });
        sessionViewsCtrl.mountSwitcher(document.getElementById('views-topbar-host'), 'pane-main');

        const orchCtrl = window.AGInsightsAndViews.createOrchestratorVisualController({
          document,
          lang: 'zh-CN'
        });
        orchCtrl.mount(meterShadow.getElementById('orch-mount'));
        orchCtrl.render({
          direction: 'planner-to-executor',
          hasRuntimeEvidence: true,
          events: [{ from: 'planner', to: 'executor', label: 'Run W64 gate' }]
        });

        const auxFiles = {
          'D:/ws/alpha.js': {
            ok: true,
            realPath: 'D:/ws/alpha.js',
            name: 'alpha.js',
            ext: '.js',
            content: 'const alpha = 1;\\nconsole.log(alpha);',
            mtimeMs: 1000,
            sizeBytes: 36,
            isBinary: false,
            editable: true
          },
          'D:/ws/beta.js': {
            ok: true,
            realPath: 'D:/ws/beta.js',
            name: 'beta.js',
            ext: '.js',
            content: 'const beta = 2;\\nconsole.log(beta);',
            mtimeMs: 1000,
            sizeBytes: 34,
            isBinary: false,
            editable: true
          }
        };
        const auxCtrl = window.AGAuxFileTabs.createAuxFileTabsController({
          document,
          window,
          enabled: true,
          getConversationKey: () => 'conv-w64',
          onReadFile: async ({ path: filePath }) => auxFiles[filePath] || { ok: false, errorCode: 'not_found' },
          onWriteFile: async ({ path: filePath, content }) => {
            if (auxFiles[filePath]) {
              auxFiles[filePath].content = content;
              auxFiles[filePath].mtimeMs += 1000;
            }
            return { ok: true, mtimeMs: 2000, sizeBytes: String(content || '').length };
          }
        });
        await auxCtrl.openFile('D:/ws/alpha.js');
        await auxCtrl.openFile('D:/ws/beta.js');

        function applyPolarity(mode) {
          const p = PRESETS[mode];
          currentHostTheme = p.hostTheme;
          const de = document.documentElement;
          de.setAttribute('data-theme', p.hostTheme);
          de.setAttribute('data-ag-popover-tone', p.panelTone);
          de.style.setProperty('--background', p.hostBg);
          de.style.setProperty('--foreground', p.hostFg);
          de.style.setProperty('--muted-foreground', p.hostMutedFg);
          de.style.backgroundColor = p.hostBg;
          document.body.style.backgroundColor = p.hostBg;
          for (const [k, v] of Object.entries(p.panelVars)) {
            de.style.setProperty(k, v);
          }

          for (const host of [meterHost, nsHost]) {
            host.setAttribute('data-theme', p.hostTheme);
            host.setAttribute('data-panel-tone', p.panelTone);
            for (const [k, v] of Object.entries(p.panelVars)) {
              host.style.setProperty(k, v);
            }
          }
          nsPage.setAttribute('data-theme', p.hostTheme);
          nsPage.setAttribute('data-panel-tone', p.panelTone);
          window.AGConfigBackupSyncUI.renderConfigBackupSyncSettings(nsShadow, {
            isLightTheme: p.hostTheme === 'light'
          });
          window.dispatchEvent(
            new CustomEvent('ag-host-theme-palette-change', {
              detail: {
                activeTheme: p.hostTheme,
                panelTone: p.panelTone,
                isLight: p.panelTone === 'light'
              }
            })
          );
          qsmCtrl.syncTheme();
          auxCtrl.syncTheme();
        }

        function setLiteMode(enabled) {
          if (enabled) document.documentElement.setAttribute('data-ag-lite-mode', 'true');
          else document.documentElement.removeAttribute('data-ag-lite-mode');
          window.dispatchEvent(
            new CustomEvent('ag-lite-mode-change', { detail: { enabled: Boolean(enabled) } })
          );
        }

        window.__W64__ = {
          applyPolarity,
          setLiteMode,
          meterHost,
          meterShadow,
          nsHost,
          nsShadow,
          qsmCtrl,
          qpPanelCtrl,
          qpSettingsCtrl,
          cbsCtrl,
          insightsCtrl,
          auxCtrl,
          orchCtrl,
          setCbsSaveDelay(ms) {
            cbsSaveDelayMs = ms;
          },
          addCbsSnapshot(snap) {
            cbsSnapshots.unshift(snap);
          },
          setCbsFeedback(tone, text) {
            const fb = nsShadow.getElementById('ag-cbs-sync-feedback');
            if (!fb) return;
            fb.hidden = false;
            fb.setAttribute('data-tone', tone);
            fb.textContent = text;
          },
          prepareCbsVisuals() {
            const sec = nsShadow.getElementById('ag-ns-sec-config-sync');
            if (sec) sec.hidden = false;
            const previewBox = nsShadow.getElementById('ag-cbs-import-preview');
            const tagsBox = nsShadow.getElementById('ag-cbs-preview-tags');
            if (previewBox && tagsBox) {
              previewBox.hidden = false;
              tagsBox.innerHTML = '<span id="ag-cbs-probe-pill-sky" class="ag-cbs-pill is-sky">Sky Info Pill</span><span id="ag-cbs-probe-pill-warn" class="ag-cbs-pill is-warn">Warn Encrypted Pill</span>';
            }
            const passInp = nsShadow.getElementById('ag-cbs-inp-passphrase');
            if (passInp) {
              passInp.value = '';
              passInp.placeholder = 'Enter backup passphrase placeholder';
            }
            const copyBtn = nsShadow.getElementById('acv-settings-copy-ai-prompt-btn');
            if (copyBtn) copyBtn.classList.add('is-copied');
            return Boolean(sec);
          },
          prepareModalErrorAndInputs() {
            qsmCtrl.open('issue');
            const modal = qsmCtrl.getModalElement();
            if (!modal) return false;
            const titleInp = modal.querySelector('[data-testid="acv-issue-title-input"]');
            if (titleInp) {
              titleInp.value = '';
              titleInp.placeholder = 'Describe issue summary placeholder';
            }
            const bodyInp = modal.querySelector('[data-testid="acv-issue-body-input"]');
            if (bodyInp) {
              bodyInp.value = 'Actual issue description text body';
            }
            const alertEl = modal.querySelector('.acv-qsm-alert');
            if (alertEl) {
              alertEl.hidden = false;
              alertEl.className = 'acv-qsm-alert is-error';
              alertEl.textContent = 'Error alert contrast verification message';
            }
            return true;
          },
          readBackgroundLuminance(el) {
            if (!el) return null;
            const cs = getComputedStyle(el);
            const m = String(cs.backgroundColor || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
            if (!m) return null;
            const toLin = (c) => {
              const v = Number(c) / 255;
              return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
            };
            return 0.2126 * toLin(m[1]) + 0.7152 * toLin(m[2]) + 0.0722 * toLin(m[3]);
          },
          scanLiteState() {
            const roots = [document, meterShadow, nsShadow];
            const auxBodyHost = auxCtrl.getBodyHost();
            if (auxBodyHost?.shadowRoot) roots.push(auxBodyHost.shadowRoot);
            const scopeRoots = [
              document.getElementById('acv-quick-submit-modal'),
              document.getElementById('ag-context-insights-page'),
              document.getElementById('ag-profile-home-page'),
              auxBodyHost,
              nsShadow.getElementById('ag-ns-sec-config-sync'),
              nsShadow.getElementById('ag-ns-quick-portal-bar'),
              meterShadow.getElementById('panel')
            ].filter(Boolean);
            const backdropEls = [];
            const willChangeEls = [];
            const visit = (node) => {
              if (!node || node.nodeType !== 1) return;
              const cs = getComputedStyle(node);
              if (cs.display !== 'none') {
                if (cs.backdropFilter && cs.backdropFilter !== 'none') {
                  backdropEls.push(node.id || node.className || node.tagName);
                }
                if (cs.willChange && cs.willChange !== 'auto') {
                  willChangeEls.push({
                    tag: node.tagName,
                    id: node.id || '',
                    cls: String(node.className || '').slice(0, 60),
                    wc: cs.willChange
                  });
                }
              }
              if (node.shadowRoot) {
                for (const ch of Array.from(node.shadowRoot.children || [])) visit(ch);
              }
              for (const ch of Array.from(node.children || [])) visit(ch);
            };
            for (const r of scopeRoots) visit(r);

            const runningAnims = [];
            for (const r of roots) {
              if (typeof r.getAnimations !== 'function') continue;
              for (const a of r.getAnimations({ subtree: true })) {
                if (a.playState !== 'running') continue;
                const t = a.effect && typeof a.effect.getTiming === 'function' ? a.effect.getTiming() : null;
                const isInf = Boolean(t && t.iterations === Infinity);
                const tgt = a.effect && a.effect.target;
                const isRefreshSpin = Boolean(
                  tgt &&
                  (String(tgt.tagName || '').toLowerCase() === 'svg' ||
                    tgt.closest?.('.ag-refresh-btn, #ag-cbs-btn-refresh-snapshots'))
                );
                if (isInf || isRefreshSpin) {
                  runningAnims.push({
                    name: a.animationName || 'waapi',
                    iterations: t ? String(t.iterations) : 'unknown',
                    isRefreshSpin
                  });
                }
              }
            }

            return {
              attrs: {
                modal: document.getElementById('acv-quick-submit-modal')?.getAttribute('data-ag-lite-mode') || null,
                auxBody: auxBodyHost?.getAttribute('data-ag-lite-mode') || null,
                insights: document.getElementById('ag-context-insights-page')?.getAttribute('data-ag-lite-mode') || null,
                profile: document.getElementById('ag-profile-home-page')?.getAttribute('data-ag-lite-mode') || null,
                cbs: nsShadow.getElementById('ag-ns-sec-config-sync')?.getAttribute('data-ag-lite-mode') || null,
                orch: meterShadow.querySelector('.ag-orch-card')?.getAttribute('data-ag-lite-mode') || null
              },
              backdropEls,
              willChangeEls,
              runningAnims
            };
          }
        };

        window.__W64_READY__ = true;
      } catch (err) {
        window.__W64_BOOT_ERR__ = (err && err.stack) || String(err);
        window.__W64_READY__ = true;
      }
    })();
  </script>
</body>
</html>`;
}

test('W64-1/4: 触碰渲染白名单与测试文件词法级 0 普通注释且无损保留 activity-dashboard.js', () => {
  for (const rel of W64_TOUCHED_JS_FILES) {
    const abs = path.join(ROOT, rel);
    assert.equal(fs.existsSync(abs), true, `Missing file: ${rel}`);
    const src = fs.readFileSync(abs, 'utf8');
    const hits = scanJsOrdinaryComments(src);
    assert.deepEqual(
      hits,
      [],
      `${rel} must contain 0 ordinary comments, found: ${JSON.stringify(hits.slice(0, 5))}`
    );
  }
  const activityMod = require(path.join(ROOT, 'src', 'renderer', 'activity-dashboard.js'));
  assert.equal(typeof activityMod.createActivityDashboardController, 'function');
});

test('W64-2/4: 无头 Chromium (DPR=2) 双帧 PNG 像素差分验证 Preset A & Preset B 全量 C-01~C-17 对比度 >= 4.5:1', async (t) => {
  const routes = buildSharedRoutes();
  const html = buildHarnessHtml();

  const res = await withHeadlessChromium(html, routes, async (cdp) => {
    const report = {};
    for (const mode of ['A', 'B']) {
      await cdp.evaluate(`(() => {
        window.__W64__.applyPolarity(${JSON.stringify(mode)});
        window.__W64__.prepareCbsVisuals();
      })()`);

      const measurements = [];

      await cdp.evaluate(
        'window.__W64__.insightsCtrl.closeContextDetails?.(); window.__W64__.insightsCtrl.closeProfileHome?.(); window.__W64__.qsmCtrl.close?.();'
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-01:sidebar-btn-inactive',
          '() => document.getElementById("ag-sidebar-insights-btn")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-02:session-view-tab-active',
          '() => document.querySelector("#views-topbar-host .ag-session-view-tab[aria-selected=\\"true\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-03:session-view-tab-inactive',
          '() => document.querySelector("#views-topbar-host .ag-session-view-tab[aria-selected=\\"false\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-10:meter-qp-pill-issue',
          '() => window.__W64__.meterShadow.querySelector(".acv-qp-topbar .acv-qp-pill.acv-qp-issue")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-11:settings-qp-compare',
          '() => window.__W64__.nsShadow.querySelector(".acv-qp-compare-link")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-11:settings-qp-issue',
          '() => window.__W64__.nsShadow.querySelector(".acv-qp-action-btn.is-primary-issue")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-11:settings-qp-pr',
          '() => window.__W64__.nsShadow.querySelector(".acv-qp-action-btn.is-primary-pr")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-11:settings-qp-copied',
          '() => window.__W64__.nsShadow.querySelector(".acv-qp-action-btn.is-copied")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-12:cbs-primary-btn',
          '() => window.__W64__.nsShadow.getElementById("ag-cbs-btn-export")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-13:cbs-collapse-right',
          '() => window.__W64__.nsShadow.getElementById("ag-cbs-snap-toggle-label")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-14:cbs-pill-sky',
          '() => window.__W64__.nsShadow.getElementById("ag-cbs-probe-pill-sky")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-14:cbs-pill-warn',
          '() => window.__W64__.nsShadow.getElementById("ag-cbs-probe-pill-warn")'
        )
      );
      for (const tone of ['ok', 'busy', 'error']) {
        await cdp.evaluate(
          `window.__W64__.setCbsFeedback(${JSON.stringify(tone)}, "Feedback tone ${tone} contrast text")`
        );
        measurements.push(
          await measureDualFrameContrast(
            cdp,
            `C-15:cbs-feedback-${tone}`,
            '() => window.__W64__.nsShadow.getElementById("ag-cbs-sync-feedback")'
          )
        );
      }
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-16:cbs-input-placeholder',
          '() => window.__W64__.nsShadow.getElementById("ag-cbs-inp-passphrase")',
          { mode: 'placeholder' }
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-17:aux-tab-inactive-activate',
          '() => document.querySelector(".ag-aux-file-tab-wrap[data-ag-aux-file-tab-active=\\"false\\"] .ag-aux-file-tab-activate")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-17:aux-tab-inactive-close',
          '() => document.querySelector(".ag-aux-file-tab-wrap[data-ag-aux-file-tab-active=\\"false\\"] .ag-aux-file-tab-close")'
        )
      );

      const cbsBgLum = await cdp.evaluate(
        'window.__W64__.readBackgroundLuminance(window.__W64__.nsShadow.getElementById("ag-ns-sec-config-sync"))'
      );

      await cdp.evaluate('window.__W64__.insightsCtrl.openContextDetails();');
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-01:sidebar-btn-active',
          '() => document.getElementById("ag-sidebar-insights-btn")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-05:insights-sc-current',
          '() => document.querySelector("#ag-context-insights-page .ag-ci-sc-current")'
        )
      );

      await cdp.evaluate(`(() => {
        window.__W64__.insightsCtrl.openProfileHome();
        const planTab = document.querySelector('#ag-profile-home-page [data-om-ph-subtab="plan"]');
        if (planTab) planTab.click();
      })()`);
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-04:profile-plan-price-tag',
          '() => document.querySelector("#ag-profile-home-page .ag-ph-plan-price-tag")'
        )
      );
      await cdp.evaluate('window.__W64__.insightsCtrl.closeProfileHome?.();');

      await cdp.evaluate('window.__W64__.prepareModalErrorAndInputs();');
      const modalBgLum = await cdp.evaluate(
        'window.__W64__.readBackgroundLuminance(document.querySelector("#acv-quick-submit-modal .acv-qsm-card"))'
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-title',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-title")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-tab-active',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-tab.is-active")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-seg-active',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-seg-btn.is-active")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-body-input-value',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-issue-body-input\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-web-fallback-btn',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-issue-web-fallback-btn\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-06:modal-x-channel-btn',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-issue-x-channel-btn\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-tab-inactive',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-tab:not(.is-active)")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-seg-inactive',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-seg-btn:not(.is-active)")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-recheck-btn',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-submit-recheck-btn\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-env-badge',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-submit-env-badge\\"]")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-status-fallback',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-status-row .acv-qsm-status-text")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-07:modal-label',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-label")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-08:modal-alert-error',
          '() => document.querySelector("#acv-quick-submit-modal .acv-qsm-alert.is-error")'
        )
      );
      measurements.push(
        await measureDualFrameContrast(
          cdp,
          'C-09:modal-input-placeholder',
          '() => document.querySelector("#acv-quick-submit-modal [data-testid=\\"acv-issue-title-input\\"]")',
          { mode: 'placeholder' }
        )
      );

      await cdp.evaluate('window.__W64__.qsmCtrl.close();');
      report[mode] = { measurements, cbsBgLum, modalBgLum };
    }
    return report;
  });

  if (res.skipped) {
    t.skip('No local Chromium/Edge executable available');
    return;
  }

  for (const mode of ['A', 'B']) {
    const { measurements, cbsBgLum, modalBgLum } = res.result[mode];
    if (mode === 'B') {
      assert.ok(
        typeof modalBgLum === 'number' && modalBgLum < 0.08,
        `Preset B modal card must stay dark surface, got luminance=${modalBgLum}`
      );
      assert.ok(
        typeof cbsBgLum === 'number' && cbsBgLum < 0.08,
        `Preset B config-sync section must stay dark surface, got luminance=${cbsBgLum}`
      );
    } else {
      assert.ok(
        typeof modalBgLum === 'number' && modalBgLum > 0.7,
        `Preset A modal card must be light surface, got luminance=${modalBgLum}`
      );
    }
    for (const m of measurements) {
      assert.ok(m.diffPixels > 0, `Preset ${mode} ${m.key} produced 0 diff pixels`);
      assert.ok(
        m.maxRatio >= 4.5,
        `Preset ${mode} ${m.key} WCAG contrast must be >= 4.5:1, got ${m.maxRatio}:1 (fg=${JSON.stringify(m.fg)}, bg=${JSON.stringify(m.bg)}, diffPx=${m.diffPixels})`
      );
    }
  }
});

test('W64-3/4: 无头 Chromium 验证 AC-2 冷启动与热切换轻量模式合成层、will-change 与无限/WAAPI 动画清零', async (t) => {
  const routes = buildSharedRoutes();
  const html = buildHarnessHtml();

  async function inspectLiteWithLayerTree(cdp, isColdBoot) {
    await cdp.send('LayerTree.enable');
    await cdp.evaluate(`(() => {
      window.__W64__.applyPolarity('A');
      window.__W64__.insightsCtrl.openContextDetails();
      window.__W64__.qsmCtrl.open('issue');
    })()`);
    await cdp.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

    let baselineWillChange = 0;
    if (!isColdBoot) {
      const base = await cdp.evaluate('window.__W64__.scanLiteState()');
      baselineWillChange = base.willChangeEls.length;
      await cdp.evaluate('window.__W64__.setLiteMode(true)');
      await cdp.evaluate(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))'
      );
    }

    await cdp.evaluate(`(() => {
      const ciRef = document.querySelector('#ag-context-insights-page .ag-refresh-btn');
      if (ciRef) ciRef.click();
      const snapRef = window.__W64__.nsShadow.getElementById('ag-cbs-btn-refresh-snapshots');
      if (snapRef) snapRef.click();
    })()`);

    const t0 = await cdp.evaluate('window.__W64__.scanLiteState()');
    await new Promise((r) => setTimeout(r, 320));
    const t1 = await cdp.evaluate('window.__W64__.scanLiteState()');

    let layers = [];
    const onMsg = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data || ''));
        if (msg.method === 'LayerTree.layerTreeDidChange' && Array.isArray(msg.params?.layers)) {
          layers = msg.params.layers;
        }
      } catch {}
    };
    cdp.ws.addEventListener('message', onMsg);
    await cdp.evaluate(
      'document.body.style.transform = "translateZ(0)"; void document.body.offsetHeight; document.body.style.transform = "";'
    );
    await new Promise((r) => setTimeout(r, 150));
    cdp.ws.removeEventListener('message', onMsg);

    const badReasons = [];
    const forbiddenRe =
      /WillChangeTransform|WillChangeOpacity|Trivial3DTransform|ActiveTransformAnimation|backdropFilter/i;
    for (const ly of layers) {
      if (!ly?.layerId) continue;
      try {
        const r = await cdp.send('LayerTree.compositingReasons', { layerId: ly.layerId });
        const all = [
          ...(Array.isArray(r?.compositingReasonIds) ? r.compositingReasonIds : []),
          ...(Array.isArray(r?.compositingReasons) ? r.compositingReasons : [])
        ];
        const hits = all.filter((x) => forbiddenRe.test(String(x)));
        if (hits.length > 0) {
          let nodeInfo = null;
          if (ly.backendNodeId) {
            try {
              const desc = await cdp.send('DOM.describeNode', { backendNodeId: ly.backendNodeId });
              nodeInfo = {
                nodeName: desc?.node?.nodeName,
                attrs: desc?.node?.attributes || []
              };
            } catch {}
          }
          const isExternalFeedbackToast = Boolean(
            nodeInfo &&
              Array.isArray(nodeInfo.attrs) &&
              nodeInfo.attrs.includes('ag-global-feedback-toast')
          );
          if (!isExternalFeedbackToast) {
            badReasons.push({ layerId: ly.layerId, hits, nodeInfo });
          }
        }
      } catch {}
    }

    await cdp.evaluate('window.__W64__.insightsCtrl.openProfileHome();');
    const profileLiteAttr = await cdp.evaluate(
      'document.getElementById("ag-profile-home-page")?.getAttribute("data-ag-lite-mode") || null'
    );

    return { baselineWillChange, t0, t1, badReasons, profileLiteAttr };
  }

  const hotRes = await withHeadlessChromium(html, routes, (cdp) =>
    inspectLiteWithLayerTree(cdp, false)
  );
  if (hotRes.skipped) {
    t.skip('No local Chromium/Edge executable available');
    return;
  }
  const coldRes = await withHeadlessChromium(
    html,
    routes,
    (cdp) => inspectLiteWithLayerTree(cdp, true),
    {
      query: 'lite=1'
    }
  );

  assert.ok(
    hotRes.result.baselineWillChange > 0,
    'Expected normal mode baseline to have active will-change glider pills'
  );
  for (const [label, r] of [
    ['hot-toggle', hotRes.result],
    ['cold-boot', coldRes.result]
  ]) {
    assert.equal(r.t0.attrs.modal, 'true', `${label}: modal must carry data-ag-lite-mode="true"`);
    assert.equal(
      r.t0.attrs.auxBody,
      'true',
      `${label}: aux bodyHostEl must carry data-ag-lite-mode="true"`
    );
    assert.equal(
      r.t0.attrs.insights,
      'true',
      `${label}: insights page must carry data-ag-lite-mode="true"`
    );
    assert.equal(
      r.profileLiteAttr,
      'true',
      `${label}: profile page must carry data-ag-lite-mode="true"`
    );
    assert.equal(
      r.t0.attrs.cbs,
      'true',
      `${label}: config-backup-sync section must carry data-ag-lite-mode="true"`
    );
    assert.equal(
      r.t0.attrs.orch,
      'true',
      `${label}: orchestrator card must carry data-ag-lite-mode="true"`
    );
    assert.deepEqual(r.t0.backdropEls, [], `${label}: expected 0 backdrop-filter nodes`);
    assert.deepEqual(r.t0.willChangeEls, [], `${label}: expected 0 will-change !== auto nodes`);
    assert.deepEqual(
      r.t0.runningAnims,
      [],
      `${label}: expected 0 running infinite/spin animations at t0`
    );
    assert.deepEqual(
      r.t1.runningAnims,
      [],
      `${label}: expected 0 running infinite/spin animations at t0+300ms`
    );
    assert.deepEqual(r.badReasons, [], `${label}: expected 0 forbidden CDP compositing layers`);
  }
});

test('W64-4/4: 无头 Chromium + CDP 真实键盘验证 AC-3 异步草稿/backward选区/scrollLeft 与 AC-4 模态回焦/inert/Roving TabIndex', async (t) => {
  const routes = buildSharedRoutes();
  const html = buildHarnessHtml();

  const res = await withHeadlessChromium(html, routes, async (cdp) => {
    await cdp.evaluate('window.__W64__.applyPolarity("A")');

    const cbsBeforeKey = await cdp.evaluate(`(async () => {
      window.__W64__.setCbsSaveDelay(160);
      const ns = window.__W64__.nsShadow;
      const urlInp = ns.getElementById('ag-cbs-inp-webdav-url');
      const passInp = ns.getElementById('ag-cbs-inp-webdav-pass');
      const sw = ns.getElementById('ag-cbs-sw-auto-sync');
      urlInp.style.width = '180px';
      sw.click();
      await new Promise((r) => setTimeout(r, 20));
      const draftUrl = 'https://dav.custom-draft.internal.example.com/workspaces/antigravity/sync-bundle-v64-latest.json';
      urlInp.focus();
      urlInp.value = draftUrl;
      urlInp.dispatchEvent(new Event('input', { bubbles: true }));
      urlInp.setSelectionRange(8, 22, 'backward');
      urlInp.scrollLeft = 150;
      const expectedScroll = Math.round(urlInp.scrollLeft);
      passInp.value = 'secret-draft-in-flight';
      passInp.dispatchEvent(new Event('input', { bubbles: true }));
      urlInp.focus();
      urlInp.setSelectionRange(8, 22, 'backward');
      urlInp.scrollLeft = expectedScroll;
      await new Promise((r) => setTimeout(r, 240));
      return {
        focused: ns.activeElement === urlInp,
        urlValue: urlInp.value,
        passValue: passInp.value,
        start: urlInp.selectionStart,
        end: urlInp.selectionEnd,
        dir: urlInp.selectionDirection,
        scrollLeft: Math.round(urlInp.scrollLeft),
        expectedScroll
      };
    })()`);

    await dispatchKey(cdp, 'ArrowLeft', 'ArrowLeft', 37, 8);
    const cbsAfterKey = await cdp.evaluate(`(() => {
      const inp = window.__W64__.nsShadow.getElementById('ag-cbs-inp-webdav-url');
      return { start: inp.selectionStart, end: inp.selectionEnd, dir: inp.selectionDirection };
    })()`);

    const cbsFocusFlow = await cdp.evaluate(`(async () => {
      const ns = window.__W64__.nsShadow;
      const preview = ns.getElementById('ag-cbs-import-preview');
      const cancelBtn = ns.getElementById('ag-cbs-btn-cancel-import');
      preview.hidden = false;
      cancelBtn.focus();
      cancelBtn.click();
      const afterCancelId = ns.activeElement?.id || null;

      const toggleSnapBtn = ns.getElementById('ag-cbs-btn-toggle-snapshots');
      if (toggleSnapBtn && toggleSnapBtn.getAttribute('aria-expanded') !== 'true') toggleSnapBtn.click();
      await window.__W64__.cbsCtrl.loadSnapshots({ showLoading: false });
      const restoreBtn = ns.querySelector('[data-snapshot-restore="snap-2"]');
      restoreBtn.focus();
      window.__W64__.addCbsSnapshot({ id: 'snap-3', createdAt: '2026-12-27T11:00:00Z', reason: 'auto', sizeBytes: 1024 });
      await window.__W64__.cbsCtrl.loadSnapshots({ showLoading: false });
      const afterRefreshSnap = ns.activeElement?.getAttribute?.('data-snapshot-restore') || null;
      return { afterCancelId, afterRefreshSnap };
    })()`);

    const modalOpenState = await cdp.evaluate(`(() => {
      const pill = window.__W64__.meterShadow.querySelector('[data-testid="acv-quick-issue-btn"]');
      pill.focus();
      pill.click();
      window.__W64__.qpPanelCtrl.render({ containerWidth: 420 });
      const titleInp = document.querySelector('#acv-quick-submit-modal [data-testid="acv-issue-title-input"]');
      const titleCs = titleInp ? getComputedStyle(titleInp) : null;
      const workbench = document.getElementById('host-workbench');
      return {
        modalOpen: window.__W64__.qsmCtrl.isOpen(),
        workbenchInertWhileOpen: Boolean(workbench.inert),
        titleFocused: document.activeElement === titleInp,
        titleHasFocusRing: Boolean(
          titleCs &&
            (titleCs.boxShadow !== 'none' || (titleCs.outlineStyle && titleCs.outlineStyle !== 'none'))
        ),
        pillStillConnected: Boolean(pill.isConnected)
      };
    })()`);

    await dispatchKey(cdp, 'Escape', 'Escape', 27, 0);
    const modalClosedState = await cdp.evaluate(`(() => {
      const workbench = document.getElementById('host-workbench');
      const activeInMeter = window.__W64__.meterShadow.activeElement;
      return {
        modalOpen: window.__W64__.qsmCtrl.isOpen(),
        workbenchInertAfterClose: Boolean(workbench.inert),
        restoredTestId: activeInMeter?.getAttribute?.('data-testid') || null
      };
    })()`);

    const insightsState = await cdp.evaluate(`(async () => {
      window.__W64__.insightsCtrl.openContextDetails();
      const workbench = document.getElementById('host-workbench');
      const mainWs = document.getElementById('main-workspace');
      const chatBtn = document.getElementById('underlying-chat-btn');
      const sidebar = document.getElementById('left-sidebar');
      const inertWhileOpen = {
        mainInert: Boolean(mainWs.inert),
        chatBtnInert: Boolean(chatBtn.closest('[inert]') || chatBtn.inert),
        sidebarInert: Boolean(sidebar.inert)
      };

      const searchInp = document.querySelector('#ag-context-insights-page [data-om-ci-search="true"]');
      searchInp.style.width = '140px';
      const queryText =
        'W64-polarity-search-query-long-horizontal-scroll-verification-string-extra-segment-001-002-003-004-005-006-007-008';
      searchInp.focus();
      searchInp.value = queryText;
      searchInp.setSelectionRange(8, 26, 'backward');
      searchInp.scrollLeft = 180;
      const beforeScroll = Math.round(searchInp.scrollLeft);
      searchInp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const afterInputEl = document.querySelector('#ag-context-insights-page [data-om-ci-search="true"]');
      const afterInput = {
        focused: document.activeElement === afterInputEl,
        value: afterInputEl?.value,
        start: afterInputEl?.selectionStart,
        end: afterInputEl?.selectionEnd,
        dir: afterInputEl?.selectionDirection,
        scrollLeft: Math.round(afterInputEl?.scrollLeft || 0),
        beforeScroll
      };

      window.dispatchEvent(new CustomEvent('ag-heatmap-threshold-change'));
      const afterPollEl = document.querySelector('#ag-context-insights-page [data-om-ci-search="true"]');
      const afterPoll = {
        focused: document.activeElement === afterPollEl,
        start: afterPollEl?.selectionStart,
        end: afterPollEl?.selectionEnd,
        dir: afterPollEl?.selectionDirection,
        scrollLeft: Math.round(afterPollEl?.scrollLeft || 0)
      };

      const dateChip = document.querySelector('#ag-context-insights-page [data-om-date-range-chip="true"]');
      dateChip.click();
      const clearBtn = document.querySelector('#ag-context-insights-page .ag-ci-date-popover .ag-ci-clear-btn');
      clearBtn.focus();
      clearBtn.click();
      const refocusAfterClear = document.activeElement === dateChip;

      window.__W64__.insightsCtrl.closeContextDetails();
      const inertAfterClose = Boolean(mainWs.inert || workbench.inert);
      return { inertWhileOpen, afterInput, afterPoll, refocusAfterClear, inertAfterClose };
    })()`);

    const auxBeforeEnter = await cdp.evaluate(`(() => {
      const inactiveWrap = document.querySelector('.ag-aux-file-tab-wrap[data-ag-aux-file-tab-active="false"]');
      const activateBtn = inactiveWrap.querySelector('.ag-aux-file-tab-activate');
      const closeBtn = inactiveWrap.querySelector('.ag-aux-file-tab-close');
      const inactiveTabId = inactiveWrap.getAttribute('data-ag-aux-file-tab-id');
      activateBtn.focus();
      return {
        inactiveTabId,
        inactiveCloseTabIndex: closeBtn.tabIndex,
        focusedBeforeEnter: document.activeElement === activateBtn
      };
    })()`);

    await dispatchKey(cdp, 'Enter', 'Enter', 13, 0);
    const auxAfterActivate = await cdp.evaluate(`(() => {
      const activeEl = document.activeElement;
      const wrap = activeEl?.closest?.('.ag-aux-file-tab-wrap');
      const closeBtn = wrap?.querySelector?.('.ag-aux-file-tab-close');
      const activatedTabId = wrap?.getAttribute?.('data-ag-aux-file-tab-id') || null;
      const isActiveTab = wrap?.getAttribute?.('data-ag-aux-file-tab-active') === 'true';
      if (closeBtn) closeBtn.focus();
      return {
        activeTag: activeEl?.tagName || null,
        activatedTabId,
        isActiveTab,
        activeCloseTabIndex: closeBtn ? closeBtn.tabIndex : null
      };
    })()`);

    await dispatchKey(cdp, 'Enter', 'Enter', 13, 0);
    const auxAfterClose = await cdp.evaluate(`(() => {
      const activeEl = document.activeElement;
      const wrap = activeEl?.closest?.('.ag-aux-file-tab-wrap');
      return {
        activeTag: activeEl?.tagName || null,
        activeClass: activeEl?.className || '',
        isRemainingActiveTab: wrap?.getAttribute?.('data-ag-aux-file-tab-active') === 'true'
      };
    })()`);

    return {
      cbsBeforeKey,
      cbsAfterKey,
      cbsFocusFlow,
      modalOpenState,
      modalClosedState,
      insightsState,
      auxBeforeEnter,
      auxAfterActivate,
      auxAfterClose
    };
  });

  if (res.skipped) {
    t.skip('No local Chromium/Edge executable available');
    return;
  }

  const {
    cbsBeforeKey,
    cbsAfterKey,
    cbsFocusFlow,
    modalOpenState,
    modalClosedState,
    insightsState,
    auxBeforeEnter,
    auxAfterActivate,
    auxAfterClose
  } = res.result;

  assert.equal(
    cbsBeforeKey.focused,
    true,
    'AC-3.1: webdav URL input must keep focus after stale save response'
  );
  assert.equal(
    cbsBeforeKey.urlValue,
    'https://dav.custom-draft.internal.example.com/workspaces/antigravity/sync-bundle-v64-latest.json',
    'AC-3.1: in-flight URL draft must survive stale server response'
  );
  assert.equal(
    cbsBeforeKey.passValue,
    'secret-draft-in-flight',
    'AC-3.1: in-flight secret draft must survive'
  );
  assert.deepEqual(
    [cbsBeforeKey.start, cbsBeforeKey.end, cbsBeforeKey.dir],
    [8, 22, 'backward'],
    'AC-3.1: backward selection must survive save response'
  );
  assert.ok(
    Math.abs(cbsBeforeKey.scrollLeft - cbsBeforeKey.expectedScroll) <= 1,
    `AC-3.1: scrollLeft drift too high (${cbsBeforeKey.scrollLeft} vs ${cbsBeforeKey.expectedScroll})`
  );
  assert.deepEqual(
    [cbsAfterKey.start, cbsAfterKey.end, cbsAfterKey.dir],
    [7, 22, 'backward'],
    'AC-3.1: real CDP Shift+ArrowLeft must extend backward selection to [7, 22, backward]'
  );

  assert.equal(
    cbsFocusFlow.afterCancelId,
    'ag-cbs-btn-pick-import',
    'AC-4.2: cancel import preview must refocus pick button'
  );
  assert.equal(
    cbsFocusFlow.afterRefreshSnap,
    'snap-2',
    'AC-4.2: snapshot refresh must preserve restore button focus'
  );

  assert.equal(modalOpenState.modalOpen, true);
  assert.equal(
    modalOpenState.workbenchInertWhileOpen,
    true,
    'AC-4.1: background workbench must be inert while modal open'
  );
  assert.equal(
    modalOpenState.titleHasFocusRing,
    true,
    'AC-4.1: modal input must render visible focus ring'
  );
  assert.equal(
    modalOpenState.pillStillConnected,
    true,
    'AC-4.1: qpPanelCtrl.render must reuse pill node in place'
  );
  assert.equal(modalClosedState.modalOpen, false);
  assert.equal(
    modalClosedState.workbenchInertAfterClose,
    false,
    'AC-4.1: workbench inert must reset on modal close'
  );
  assert.equal(
    modalClosedState.restoredTestId,
    'acv-quick-issue-btn',
    'AC-4.1: Escape close must return focus to trigger pill inside ShadowRoot'
  );

  assert.equal(
    insightsState.inertWhileOpen.mainInert,
    true,
    'AC-4.2: occluded main workspace must be inert'
  );
  assert.equal(
    insightsState.inertWhileOpen.chatBtnInert,
    true,
    'AC-4.2: underlying chat button must be inert'
  );
  assert.equal(
    insightsState.inertWhileOpen.sidebarInert,
    false,
    'AC-4.2: left sidebar must remain interactive'
  );
  assert.equal(
    insightsState.inertAfterClose,
    false,
    'AC-4.2: inert must restore on insights close'
  );
  assert.equal(
    insightsState.afterInput.focused,
    true,
    'AC-3.2: insights search must keep focus after input rerender'
  );
  assert.deepEqual(
    [insightsState.afterInput.start, insightsState.afterInput.end, insightsState.afterInput.dir],
    [8, 26, 'backward'],
    'AC-3.2: insights search must keep backward selection after input rerender'
  );
  assert.ok(
    insightsState.afterInput.beforeScroll >= 120 &&
      Math.abs(insightsState.afterInput.scrollLeft - insightsState.afterInput.beforeScroll) <= 1,
    `AC-3.2: insights search scrollLeft lost after input (${insightsState.afterInput.scrollLeft} vs ${insightsState.afterInput.beforeScroll})`
  );
  assert.equal(
    insightsState.afterPoll.focused,
    true,
    'AC-3.2: insights search must keep focus after poll rerender'
  );
  assert.deepEqual(
    [insightsState.afterPoll.start, insightsState.afterPoll.end, insightsState.afterPoll.dir],
    [8, 26, 'backward'],
    'AC-3.2: insights search must keep backward selection after poll rerender'
  );
  assert.ok(
    Math.abs(insightsState.afterPoll.scrollLeft - insightsState.afterInput.beforeScroll) <= 1,
    `AC-3.2: insights search scrollLeft lost after poll (${insightsState.afterPoll.scrollLeft} vs ${insightsState.afterInput.beforeScroll})`
  );
  assert.equal(
    insightsState.refocusAfterClear,
    true,
    'AC-4.2: closing date popover must refocus date range chip'
  );

  assert.equal(
    auxBeforeEnter.inactiveCloseTabIndex,
    -1,
    'AC-4.3: inactive aux tab close button must have tabIndex -1'
  );
  assert.equal(
    auxAfterActivate.activatedTabId,
    auxBeforeEnter.inactiveTabId,
    'AC-4.3: Enter must activate focused aux tab'
  );
  assert.equal(
    auxAfterActivate.isActiveTab,
    true,
    'AC-4.3: focus must remain on activated aux tab after Enter'
  );
  assert.equal(
    auxAfterActivate.activeCloseTabIndex,
    0,
    'AC-4.3: active aux tab close button must have tabIndex 0'
  );
  assert.equal(
    auxAfterClose.activeTag,
    'BUTTON',
    'AC-4.3: Enter closing clean tab must not drop focus to BODY'
  );
  assert.equal(
    auxAfterClose.isRemainingActiveTab,
    true,
    'AC-4.3: focus must move to remaining active aux tab'
  );
});
