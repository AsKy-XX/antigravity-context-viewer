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
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const { auditUiThemeTokens, auditUiThemeDiff } = require(
  path.join(ROOT_DIR, 'scripts', 'check-ui-theme-tokens.js')
);
const { CdpClient, findBrowserExecutable, waitForPageReady } = require(
  path.join(ROOT_DIR, 'tests', 'host-settings-browser-fixture.js')
);

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

function loadLexicalCommentScanner() {
  const w56Src = readRepoFile('tests/meter-w56-trace-requests-collab-collapse.test.js');
  const scannerBody = w56Src.slice(
    w56Src.indexOf('function scanOrdinaryCommentsLexical(src)'),
    w56Src.indexOf('function paethPredictor(')
  );
  return new Function(`${scannerBody}; return scanOrdinaryCommentsLexical;`)();
}

function extractAddedDiffLines(relPaths) {
  try {
    const raw = execFileSync('git', ['diff', '-U0', 'HEAD', '--', ...relPaths], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true
    });
    const out = [];
    for (const line of String(raw || '').split(/\r?\n/)) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        out.push(line.slice(1));
      }
    }
    return out.join('\n');
  } catch {
    return '';
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildValidPngBase64(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0;
    for (let x = 0; x < width; x += 1) {
      const pxOff = rowOff + 1 + x * 4;
      raw[pxOff] = rgba[0];
      raw[pxOff + 1] = rgba[1];
      raw[pxOff + 2] = rgba[2];
      raw[pxOff + 3] = rgba[3];
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0))
  ]).toString('base64');
}

function resolveW97BrowserBinary() {
  const priorityCandidates = [
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell.exe',
    'C:\\Users\\elvis\\AppData\\Local\\ms-playwright\\chromium_headless_shell-1260\\chrome-headless-shell-win64\\chrome-headless-shell.exe',
    process.env.AG_CM_TEST_BROWSER,
    process.env.AG_TEST_BROWSER_PATH
  ].filter(Boolean);
  for (const candidate of priorityCandidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  const fallback = findBrowserExecutable();
  return typeof fallback === 'string' ? fallback : fallback?.path || '';
}

async function openW97HeadlessBrowser(t) {
  const browserExe = resolveW97BrowserBinary();
  if (!browserExe) {
    t.skip('No local headless Chromium or Chrome binary found');
    return null;
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w97-lb-e2e-'));
  const html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body data-fixture="ready"></body></html>';
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
    res.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const isHeadlessShell = path.basename(browserExe).toLowerCase().includes('headless-shell');
  const args = [
    isHeadlessShell ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-crash-reporter',
    '--disable-extensions',
    '--disable-sync',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    '--window-size=1280,900',
    `${origin}/`
  ];
  const proc = spawn(browserExe, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true
  });
  let stderrPort = 0;
  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8');
    const match = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) stderrPort = Number(match[1]);
  });
  const closed = new Promise((resolve) => proc.once('close', resolve));
  let cdp = null;

  t.after(async () => {
    try {
      server.close();
      server.closeAllConnections?.();
    } catch {}
    if (cdp) {
      try {
        await Promise.race([
          closed,
          cdp.send('Browser.close').catch(() => {}),
          new Promise((r) => setTimeout(r, 500))
        ]);
      } catch {}
      cdp.close();
    }
    if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {}
      if (process.platform === 'win32') {
        try {
          spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true
          });
        } catch {}
      }
      await Promise.race([closed, new Promise((r) => setTimeout(r, 1000))]);
    }
    proc.unref();
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
    } catch {}
  });

  const deadline = Date.now() + 15000;
  while (!cdp && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 70));
    let port = stderrPort;
    if (!port) {
      try {
        port = Number(
          fs.readFileSync(path.join(profileDir, 'DevToolsActivePort'), 'utf8').split('\n')[0]
        );
      } catch {}
    }
    if (!port) continue;
    try {
      const listUrl = ['http:', '', `127.0.0.1:${port}`, 'json', 'list'].join('/');
      const tabs = await (await fetch(listUrl, { signal: AbortSignal.timeout(1500) })).json();
      const tab = Array.isArray(tabs)
        ? tabs.find((entry) => entry.type === 'page' && String(entry.url || '').startsWith(origin))
        : null;
      if (tab?.webSocketDebuggerUrl) {
        cdp = new CdpClient(tab.webSocketDebuggerUrl);
      }
    } catch {}
  }
  assert.ok(cdp, `Headless browser failed to expose CDP target (${browserExe})`);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await waitForPageReady(
    cdp,
    'document.body?.dataset.fixture === "ready" && document.readyState === "complete"',
    8000
  );

  const evaluate = (expr) => cdp.evaluate(expr);
  const waitFor = (expr) => waitForPageReady(cdp, `Boolean(${expr})`, 9000);
  const moveMouse = async (x, y) => {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none'
    });
  };
  const click = async (expr) => {
    const pt = await evaluate(
      `(() => { const el = ${expr}; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`
    );
    await moveMouse(pt.x, pt.y);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x: pt.x,
        y: pt.y,
        button: 'left',
        clickCount: 1
      });
    }
  };
  const pressKey = async (keyName) => {
    const vkMap = { Escape: 27, ArrowLeft: 37, ArrowRight: 39, b: 66, B: 66, f: 70, F: 70 };
    const vk = Object.hasOwn(vkMap, keyName) ? vkMap[keyName] : 0;
    const isShift = keyName === 'B' || keyName === 'F';
    const codeMap = {
      Escape: 'Escape',
      ArrowLeft: 'ArrowLeft',
      ArrowRight: 'ArrowRight',
      b: 'KeyB',
      B: 'KeyB',
      f: 'KeyF',
      F: 'KeyF'
    };
    const code = Object.hasOwn(codeMap, keyName) ? codeMap[keyName] : '';
    for (const type of ['keyDown', 'keyUp']) {
      await cdp.send('Input.dispatchKeyEvent', {
        type,
        key: keyName,
        code,
        modifiers: isShift ? 8 : 0,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk
      });
    }
  };

  return { browserExe, cdp, evaluate, waitFor, moveMouse, click, pressKey };
}

test('W97-S3-0: Lexical zero-comment, Object.hasOwn, zero will-change / scrollbar-width:thin / infinite animations, and UI theme-token audit', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const legacyHasOwnRe = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const ownedFiles = [
    'src/renderer/media-lightbox.js',
    'tests/meter-w96-lightbox-table-palette-backdrop-fullscreen.test.js',
    'tests/meter-issue668-compact-footer-lightbox-edges-archive-box.test.js',
    'tests/meter-w97-lightbox-msphotos-ux.test.js'
  ];
  for (const rel of ownedFiles) {
    const src = readRepoFile(rel);
    const hits = scanOrdinaryCommentsLexical(src).filter((hit) => hit && hit.kind !== 'string_css');
    assert.deepEqual(hits, [], `Unexpected JS comments in ${rel}: ${JSON.stringify(hits)}`);
    assert.equal(legacyHasOwnRe.test(src), false, `Disallowed legacy hasOwnProperty in ${rel}`);
  }

  const lbSrc = readRepoFile('src/renderer/media-lightbox.js');
  assert.equal(/scrollbar-width\s*:\s*thin/i.test(lbSrc), false);
  assert.equal(/animation[^;{}]*\binfinite\b/i.test(lbSrc), false);

  const lbAdded = extractAddedDiffLines(['src/renderer/media-lightbox.js']);
  assert.equal(/will-change/i.test(lbAdded), false);
  assert.equal(/scrollbar-width\s*:\s*thin/i.test(lbAdded), false);
  assert.equal(/animation[^;{}]*\binfinite\b/i.test(lbAdded), false);

  delete require.cache[require.resolve('../src/renderer/media-lightbox.js')];
  const prevWin = globalThis.window;
  if (!globalThis.window) globalThis.window = globalThis;
  try {
    require('../src/renderer/media-lightbox.js');
    const lbMod = globalThis.AGMediaLightbox;
    assert.ok(lbMod);
    assert.match(lbMod.dialogCss, /--media-shadow:none/);
    assert.match(lbMod.dialogCss, /dialog\s*\{[\s\S]*?box-shadow:none;/);
    assert.equal(/\.ag-lb-head-nav\b/.test(lbMod.dialogCss), false);
  } finally {
    if (!prevWin) delete globalThis.window;
  }

  const themeFull = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(themeFull.ok, true, JSON.stringify(themeFull.violations));
  assert.equal(themeFull.violations.length, 0);

  const themeDiff = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(themeDiff.ok, true, JSON.stringify(themeDiff.violations));
  assert.equal(themeDiff.violations.length, 0);
});

test(
  'W97-S3-1: Real headless Chromium CDP E2E verifies zero outer shadow + preserved Image 5 palette, copy filename button, bottom-right fullscreen, 28x56 capsule edge hover, and MS Photos smooth cursor-anchored zoom',
  { timeout: 75000 },
  async (t) => {
    const page = await openW97HeadlessBrowser(t);
    if (!page) return;
    const { browserExe, cdp, evaluate, waitFor, moveMouse, click, pressKey } = page;

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/media-lightbox.js'));

    const png1 = buildValidPngBase64(960, 640, [48, 128, 238, 255]);
    const png2 = buildValidPngBase64(480, 320, [34, 178, 118, 255]);
    const png3 = buildValidPngBase64(440, 300, [232, 118, 54, 255]);

    await evaluate(`(() => {
      localStorage.removeItem('ag_media_lightbox_backdrop_mode');
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.style.margin = '0';
      document.body.style.background = '#141414';

      window.__copiedTexts = [];
      try {
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: {
            writeText: async (txt) => {
              if (window.__forceClipboardReject) throw new Error('clipboard denied');
              window.__copiedTexts.push(String(txt));
            }
          }
        });
      } catch {
        if (navigator.clipboard) {
          navigator.clipboard.writeText = async (txt) => {
            if (window.__forceClipboardReject) throw new Error('clipboard denied');
            window.__copiedTexts.push(String(txt));
          };
        }
      }

      const origExec = document.execCommand ? document.execCommand.bind(document) : null;
      window.__execCopyTexts = [];
      document.execCommand = (cmd, showUi, val) => {
        if (cmd === 'copy') {
          const active = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
          window.__execCopyTexts.push(active?.value || window.getSelection?.()?.toString() || '');
          return true;
        }
        return origExec ? origExec(cmd, showUi, val) : false;
      };

      const url1 = 'data:image/png;base64,' + ${JSON.stringify(png1)};
      const url2 = 'data:image/png;base64,' + ${JSON.stringify(png2)};
      const url3 = 'data:image/png;base64,' + ${JSON.stringify(png3)};
      const mediaMap = {
        'file:///mock/single-shot.png': ${JSON.stringify(png1)}
      };

      window.__w97Theme = 'dark';
      document.body.innerHTML = ''
        + '<section id="u-gal" data-testid="user-message" style="display:flex;gap:10px;padding:16px;">'
        + '  <img id="img-1" alt="compact-3pane-zh-CN-dark.png" width="160" height="104" src="' + url1 + '">'
        + '  <img id="img-2" alt="compact-overview-zh-CN.png" width="150" height="100" src="' + url2 + '">'
        + '  <img id="img-3" alt="social-resets-expanded.png" width="140" height="95" src="' + url3 + '">'
        + '</section>';

      const zhLabels = {
        'media.gallery': '本地图片',
        'media.preview': '灯箱预览',
        'media.previous': '上一项',
        'media.next': '下一项',
        'media.zoomIn': '放大',
        'media.zoomOut': '缩小',
        'media.reset': '还原视图',
        'media.rotate': '顺时针旋转',
        'media.backdropBlur': '模糊背景',
        'media.backdropTransparent': '透明背景',
        'media.backdropBlurTip': '四周背景: 高斯模糊 (B 切换全透明)',
        'media.backdropTransparentTip': '四周背景: 全透明 (B 切换高斯模糊)',
        'media.fullscreenEnter': '全屏查看 (F)',
        'media.fullscreenExit': '退出全屏 (F)',
        'codeCollapse.copy': '复制',
        'codeCollapse.copied': '已复制',
        'common.close': '关闭',
        'common.loading': '加载中'
      };

      window.__w97Viewer = window.AGMediaLightbox.createMediaLightbox({
        t: (k) => (Object.hasOwn(zhLabels, k) ? zhLabels[k] : k),
        mode: 'expanded',
        getTheme: () => window.__w97Theme,
        readMedia: async ({ path: p, release }) => {
          if (release) return { ok: true };
          const b64 = Object.hasOwn(mediaMap, p) ? mediaMap[p] : ${JSON.stringify(png1)};
          return { ok: true, kind: 'image', mime: 'image/png', base64: b64, bytes: 512 };
        },
        revealFile: async () => ({ ok: true })
      });
      window.__w97Viewer.start();

      window.__parseRgb = (str) => {
        const s = String(str || '');
        const srgbM = s.match(/color\\(\\s*srgb\\s+([0-9.]+)\\s+([0-9.]+)\\s+([0-9.]+)(?:\\s*\\/\\s*([0-9.]+))?\\s*\\)/);
        if (srgbM) {
          const r = Number((Number(srgbM[1]) * 255).toFixed(3));
          const g = Number((Number(srgbM[2]) * 255).toFixed(3));
          const b = Number((Number(srgbM[3]) * 255).toFixed(3));
          return { r, g, b, rbDiff: Math.abs(r - b) };
        }
        const m = s.match(/rgba?\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*,\\s*([0-9.]+)(?:\\s*,\\s*([0-9.]+))?\\s*\\)/);
        if (!m) return null;
        const r = Number(m[1]);
        const g = Number(m[2]);
        const b = Number(m[3]);
        return { r, g, b, rbDiff: Math.abs(r - b) };
      };

      window.__parseTransform = (tf) => {
        const s = String(tf || '');
        const tm = s.match(/translate\\(([-0-9.]+)px,\\s*([-0-9.]+)px\\)/);
        const sm = s.match(/scale\\(([-0-9.]+)\\)/);
        return {
          raw: s,
          x: tm ? Number(tm[1]) : 0,
          y: tm ? Number(tm[2]) : 0,
          scale: sm ? Number(sm[1]) : 1
        };
      };

      window.__snapW97 = () => {
        const host = document.querySelector('[data-ag-media-lightbox]');
        const sr = host?.shadowRoot || null;
        if (!host || !sr) return { open: false };
        const dialog = sr.querySelector('dialog');
        const header = sr.querySelector('header');
        const titleWrap = sr.querySelector('.ag-lb-title');
        const filenameEl = sr.querySelector('.ag-lb-filename');
        const copyBtn = sr.querySelector('[data-testid="ag-lb-copy-filename"]');
        const pageCount = sr.querySelector('.ag-lb-page-count');
        const stage = sr.querySelector('[data-stage]');
        const edgePrev = sr.querySelector('[data-testid="ag-lb-edge-prev"]');
        const edgeNext = sr.querySelector('[data-testid="ag-lb-edge-next"]');
        const filmstrip = sr.querySelector('[data-filmstrip]');
        const dock = sr.querySelector('.ag-lb-dock');
        const footer = sr.querySelector('footer');
        const fsBtn = sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]');
        const dCs = getComputedStyle(dialog);
        const bdCs = getComputedStyle(dialog, '::backdrop');
        const hCs = getComputedStyle(header);
        const sCs = getComputedStyle(stage);
        const fCs = getComputedStyle(filmstrip);
        const copyCs = copyBtn ? getComputedStyle(copyBtn) : null;
        const pCs = edgePrev ? getComputedStyle(edgePrev) : null;
        const nCs = edgeNext ? getComputedStyle(edgeNext) : null;
        const dRect = dialog.getBoundingClientRect();
        const sRect = stage.getBoundingClientRect();
        const fnRect = filenameEl.getBoundingClientRect();
        const cpRect = copyBtn.getBoundingClientRect();
        const pgRect = pageCount.getBoundingClientRect();
        const pRect = edgePrev.getBoundingClientRect();
        const nRect = edgeNext.getBoundingClientRect();
        const ftRect = footer.getBoundingClientRect();
        const fsRect = fsBtn.getBoundingClientRect();
        return {
          open: Boolean(dialog.open),
          theme: host.dataset.theme || '',
          backdropMode: host.dataset.backdropMode || '',
          fullscreen: host.dataset.fullscreen || '',
          headNavCount: sr.querySelectorAll('.ag-lb-head-nav').length,
          headerPrevNextCount: sr.querySelectorAll('header [data-action="previous"], header [data-action="next"]').length,
          headerFullscreenCount: sr.querySelectorAll('header [data-testid="ag-lb-fullscreen-btn"], header [data-action="toggleFullscreen"]').length,
          titleChildrenClasses: Array.from(titleWrap.children).map((c) => c.className),
          filename: filenameEl.textContent || '',
          pageCountText: pageCount.textContent || '',
          copyBtn: {
            copied: copyBtn.dataset.copied || '',
            ariaLabel: copyBtn.getAttribute('aria-label') || '',
            title: copyBtn.title || '',
            width: Math.round(cpRect.width),
            height: Math.round(cpRect.height),
            borderRadius: copyCs.borderRadius,
            color: copyCs.color,
            colorRgb: window.__parseRgb(copyCs.color),
            gapFromFilename: Number((cpRect.left - fnRect.right).toFixed(2)),
            gapToPageCount: Number((pgRect.left - cpRect.right).toFixed(2))
          },
          dialogStyle: {
            boxShadow: dCs.boxShadow,
            mediaShadowVar: dCs.getPropertyValue('--media-shadow').trim(),
            borderWidth: dCs.borderTopWidth,
            borderRadius: dCs.borderRadius,
            bgColor: dCs.backgroundColor,
            bgRgb: window.__parseRgb(dCs.backgroundColor)
          },
          backdropStyle: {
            boxShadow: bdCs.boxShadow,
            bgImage: bdCs.backgroundImage,
            bgColor: bdCs.backgroundColor
          },
          palette: {
            headerBg: hCs.backgroundColor,
            headerRgb: window.__parseRgb(hCs.backgroundColor),
            stageBgColor: sCs.backgroundColor,
            stageBgRgb: window.__parseRgb(sCs.backgroundColor),
            stageBgImage: sCs.backgroundImage,
            stageGradRgb: window.__parseRgb(sCs.backgroundImage),
            filmstripBg: fCs.backgroundColor,
            filmstripRgb: window.__parseRgb(fCs.backgroundColor)
          },
          fullscreenBtn: {
            inDock: dock.contains(fsBtn),
            pressed: fsBtn.getAttribute('aria-pressed') || '',
            ariaLabel: fsBtn.getAttribute('aria-label') || '',
            svgWidth: fsBtn.querySelector('svg')?.getAttribute('width') || '',
            svgHeight: fsBtn.querySelector('svg')?.getAttribute('height') || '',
            rightGap: Number((dRect.right - fsRect.right).toFixed(2)),
            bottomGap: Number((dRect.bottom - fsRect.bottom).toFixed(2)),
            footerGap: Number((fsRect.left - ftRect.right).toFixed(2)),
            centerYDeltaFromFooter: Number(Math.abs((fsRect.top + fsRect.height / 2) - (ftRect.top + ftRect.height / 2)).toFixed(2))
          },
          edges: {
            stageEdgeHover: stage.dataset.edgeHover || '',
            dialogEdgeHover: dialog.dataset.edgeHover || '',
            prevDisabled: edgePrev.disabled,
            nextDisabled: edgeNext.disabled,
            prevWidth: Math.round(pRect.width),
            prevHeight: Math.round(pRect.height),
            nextWidth: Math.round(nRect.width),
            nextHeight: Math.round(nRect.height),
            prevRadius: pCs.borderRadius,
            nextRadius: nCs.borderRadius,
            prevOpacity: Number(pCs.opacity),
            nextOpacity: Number(nCs.opacity),
            prevLeftOffset: Number((pRect.left - sRect.left).toFixed(2)),
            nextRightOffset: Number((sRect.right - nRect.right).toFixed(2)),
            prevSvgSize: [edgePrev.querySelector('svg')?.getAttribute('width'), edgePrev.querySelector('svg')?.getAttribute('height')],
            nextSvgSize: [edgeNext.querySelector('svg')?.getAttribute('width'), edgeNext.querySelector('svg')?.getAttribute('height')],
            prevSvgFill: edgePrev.querySelector('svg')?.getAttribute('fill') || ''
          },
          stageRect: {
            left: sRect.left,
            top: sRect.top,
            right: sRect.right,
            bottom: sRect.bottom,
            width: sRect.width,
            height: sRect.height,
            centerX: sRect.left + sRect.width / 2,
            centerY: sRect.top + sRect.height / 2
          },
          zoomText: sr.querySelector('footer output')?.textContent || '',
          statusText: sr.querySelector('footer [role="status"]')?.textContent || ''
        };
      };
    })()`);

    await waitFor('document.getElementById("img-1")?.naturalWidth === 960');
    await click('document.getElementById("img-1")');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 960 && (document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog")?.getAnimations?.() || []).length === 0'
    );

    const centerInit = await evaluate('window.__snapW97().stageRect');
    await moveMouse(centerInit.centerX, centerInit.centerY);
    await evaluate('new Promise((r) => setTimeout(r, 180))');

    const darkBlurSnap = await evaluate('window.__snapW97()');
    assert.equal(darkBlurSnap.open, true);
    assert.equal(darkBlurSnap.dialogStyle.boxShadow, 'none');
    assert.equal(darkBlurSnap.dialogStyle.mediaShadowVar, 'none');
    assert.equal(darkBlurSnap.dialogStyle.borderWidth, '1px');
    assert.equal(darkBlurSnap.backdropStyle.boxShadow, 'none');
    assert.equal(darkBlurSnap.backdropStyle.bgImage, 'none');

    assert.deepEqual(
      [
        darkBlurSnap.dialogStyle.bgRgb.r,
        darkBlurSnap.dialogStyle.bgRgb.g,
        darkBlurSnap.dialogStyle.bgRgb.b
      ],
      [21, 21, 21]
    );
    assert.equal(darkBlurSnap.dialogStyle.bgRgb.rbDiff, 0);
    assert.equal(Math.round(darkBlurSnap.palette.headerRgb.r), 40);
    assert.equal(darkBlurSnap.palette.headerRgb.rbDiff, 0);
    assert.equal(darkBlurSnap.palette.stageGradRgb.rbDiff, 0);
    assert.equal(Math.round(darkBlurSnap.palette.filmstripRgb.r), 40);
    assert.equal(darkBlurSnap.palette.filmstripRgb.rbDiff, 0);

    assert.equal(darkBlurSnap.headNavCount, 0);
    assert.equal(darkBlurSnap.headerPrevNextCount, 0);
    assert.equal(darkBlurSnap.headerFullscreenCount, 0);
    assert.deepEqual(darkBlurSnap.titleChildrenClasses, [
      'ag-lb-filename',
      'ag-lb-copy-name',
      'ag-lb-page-count'
    ]);
    assert.equal(darkBlurSnap.filename, 'compact-3pane-zh-CN-dark.png');
    assert.equal(darkBlurSnap.pageCountText, '1 / 3');
    assert.equal(darkBlurSnap.copyBtn.width, 26);
    assert.equal(darkBlurSnap.copyBtn.height, 26);
    assert.equal(darkBlurSnap.copyBtn.borderRadius, '7px');
    assert.equal(darkBlurSnap.copyBtn.ariaLabel, '复制');
    assert.ok(
      darkBlurSnap.copyBtn.gapFromFilename >= 2 && darkBlurSnap.copyBtn.gapFromFilename <= 12
    );
    assert.ok(
      darkBlurSnap.copyBtn.gapToPageCount >= 2 && darkBlurSnap.copyBtn.gapToPageCount <= 12
    );

    assert.equal(darkBlurSnap.fullscreenBtn.inDock, true);
    assert.equal(darkBlurSnap.fullscreenBtn.pressed, 'false');
    assert.equal(darkBlurSnap.fullscreenBtn.svgWidth, '15');
    assert.equal(darkBlurSnap.fullscreenBtn.svgHeight, '15');
    assert.ok(
      darkBlurSnap.fullscreenBtn.rightGap >= 12 && darkBlurSnap.fullscreenBtn.rightGap <= 18
    );
    assert.ok(
      darkBlurSnap.fullscreenBtn.bottomGap >= 14 && darkBlurSnap.fullscreenBtn.bottomGap <= 22
    );
    assert.ok(darkBlurSnap.fullscreenBtn.footerGap >= 16);
    assert.ok(darkBlurSnap.fullscreenBtn.centerYDeltaFromFooter <= 2);

    assert.equal(darkBlurSnap.edges.prevWidth, 28);
    assert.equal(darkBlurSnap.edges.prevHeight, 56);
    assert.equal(darkBlurSnap.edges.nextWidth, 28);
    assert.equal(darkBlurSnap.edges.nextHeight, 56);
    assert.equal(darkBlurSnap.edges.prevRadius, '8px');
    assert.equal(darkBlurSnap.edges.nextRadius, '8px');
    assert.equal(Math.round(darkBlurSnap.edges.prevLeftOffset), 14);
    assert.equal(Math.round(darkBlurSnap.edges.nextRightOffset), 14);
    assert.deepEqual(darkBlurSnap.edges.prevSvgSize, ['10', '12']);
    assert.deepEqual(darkBlurSnap.edges.nextSvgSize, ['10', '12']);
    assert.equal(darkBlurSnap.edges.prevSvgFill, 'currentColor');
    assert.equal(darkBlurSnap.edges.prevDisabled, true);
    assert.equal(darkBlurSnap.edges.nextDisabled, false);
    assert.equal(darkBlurSnap.edges.prevOpacity, 0);
    assert.ok(
      Math.abs(darkBlurSnap.edges.nextOpacity - 0.18) <= 0.03,
      `Expected faint idle opacity ~0.18, got ${darkBlurSnap.edges.nextOpacity}`
    );

    const shadowSweep = await evaluate(`(async () => {
      const results = {};
      const sr = document.querySelector('[data-ag-media-lightbox]').shadowRoot;
      const dlg = sr.querySelector('dialog');

      sr.querySelector('[data-testid="ag-lb-backdrop-toggle"]').click();
      await new Promise((r) => requestAnimationFrame(r));
      results.darkTransparent = getComputedStyle(dlg).boxShadow;

      sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]').click();
      await new Promise((r) => requestAnimationFrame(r));
      results.darkFullscreen = getComputedStyle(dlg).boxShadow;
      results.darkFullscreenBorder = getComputedStyle(dlg).borderTopWidth;

      sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]').click();
      sr.querySelector('[data-testid="ag-lb-backdrop-toggle"]').click();
      window.__w97Theme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
      window.__w97Viewer.setTheme('light');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const lightSnap = window.__snapW97();
      results.lightBlur = lightSnap.dialogStyle.boxShadow;
      results.lightPalette = lightSnap.palette;
      results.lightDialogBgRgb = lightSnap.dialogStyle.bgRgb;

      sr.querySelector('[data-testid="ag-lb-backdrop-toggle"]').click();
      await new Promise((r) => requestAnimationFrame(r));
      results.lightTransparent = getComputedStyle(dlg).boxShadow;

      sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]').click();
      await new Promise((r) => requestAnimationFrame(r));
      results.lightFullscreen = getComputedStyle(dlg).boxShadow;

      sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]').click();
      sr.querySelector('[data-testid="ag-lb-backdrop-toggle"]').click();
      document.documentElement.setAttribute('data-ag-lite-mode', 'true');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: true } }));
      await new Promise((r) => requestAnimationFrame(r));
      results.lightLite = getComputedStyle(dlg).boxShadow;

      window.__w97Theme = 'dark';
      document.documentElement.setAttribute('data-theme', 'dark');
      window.__w97Viewer.setTheme('dark');
      await new Promise((r) => requestAnimationFrame(r));
      results.darkLite = getComputedStyle(dlg).boxShadow;

      document.documentElement.removeAttribute('data-ag-lite-mode');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: false } }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return results;
    })()`);

    assert.equal(shadowSweep.darkTransparent, 'none');
    assert.equal(shadowSweep.darkFullscreen, 'none');
    assert.equal(shadowSweep.darkFullscreenBorder, '0px');
    assert.equal(shadowSweep.lightBlur, 'none');
    assert.equal(shadowSweep.lightTransparent, 'none');
    assert.equal(shadowSweep.lightFullscreen, 'none');
    assert.equal(shadowSweep.lightLite, 'none');
    assert.equal(shadowSweep.darkLite, 'none');
    assert.deepEqual(
      [
        shadowSweep.lightDialogBgRgb.r,
        shadowSweep.lightDialogBgRgb.g,
        shadowSweep.lightDialogBgRgb.b
      ],
      [255, 255, 255]
    );
    assert.equal(shadowSweep.lightPalette.stageBgRgb.rbDiff, 0);
    assert.equal(shadowSweep.lightPalette.headerRgb.rbDiff, 0);
    assert.ok(
      shadowSweep.lightPalette.headerRgb.r >= 242 && shadowSweep.lightPalette.headerRgb.r <= 247
    );

    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-copy-filename\\"]")'
    );
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("[data-testid=\\"ag-lb-copy-filename\\"]")?.dataset?.copied === "true"'
    );
    const copiedSnap = await evaluate(
      '({ snap: window.__snapW97(), copiedTexts: window.__copiedTexts.slice() })'
    );
    assert.deepEqual(copiedSnap.copiedTexts, ['compact-3pane-zh-CN-dark.png']);
    assert.equal(copiedSnap.snap.copyBtn.copied, 'true');
    assert.equal(copiedSnap.snap.copyBtn.ariaLabel, '已复制');
    assert.equal(copiedSnap.snap.statusText, '已复制');
    assert.ok(
      copiedSnap.snap.copyBtn.colorRgb &&
        copiedSnap.snap.copyBtn.colorRgb.g > copiedSnap.snap.copyBtn.colorRgb.r + 80,
      `Expected green checkmark feedback color, got ${copiedSnap.snap.copyBtn.color}`
    );

    await waitFor(
      '!document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("[data-testid=\\"ag-lb-copy-filename\\"]")?.dataset?.copied'
    );
    const afterCopyResetSnap = await evaluate('window.__snapW97()');
    assert.equal(afterCopyResetSnap.copyBtn.copied, '');
    assert.equal(afterCopyResetSnap.copyBtn.ariaLabel, '复制');
    assert.equal(afterCopyResetSnap.statusText, '');

    await evaluate('window.__forceClipboardReject = true');
    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-copy-filename\\"]")'
    );
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("[data-testid=\\"ag-lb-copy-filename\\"]")?.dataset?.copied === "true"'
    );
    const fallbackCopied = await evaluate('window.__execCopyTexts.slice()');
    assert.deepEqual(fallbackCopied, ['compact-3pane-zh-CN-dark.png']);
    await evaluate('window.__forceClipboardReject = false');

    await pressKey('ArrowRight');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector(".ag-lb-page-count")?.textContent === "2 / 3" && document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("[data-stage] img")?.naturalWidth === 480'
    );
    const afterSwitchDuringCopy = await evaluate('window.__snapW97()');
    assert.equal(afterSwitchDuringCopy.copyBtn.copied, '');
    assert.equal(afterSwitchDuringCopy.filename, 'compact-overview-zh-CN.png');

    await moveMouse(
      afterSwitchDuringCopy.stageRect.centerX,
      afterSwitchDuringCopy.stageRect.centerY
    );
    await evaluate('new Promise((r) => setTimeout(r, 180))');
    const idleMidSnap = await evaluate('window.__snapW97()');
    assert.equal(idleMidSnap.edges.stageEdgeHover, '');
    assert.ok(Math.abs(idleMidSnap.edges.prevOpacity - 0.18) <= 0.03);
    assert.ok(Math.abs(idleMidSnap.edges.nextOpacity - 0.18) <= 0.03);

    await moveMouse(idleMidSnap.stageRect.left + 85, idleMidSnap.stageRect.centerY);
    await waitFor(
      'Number(getComputedStyle(document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")).opacity) >= 0.94'
    );
    const leftHoverSnap = await evaluate('window.__snapW97()');
    assert.equal(leftHoverSnap.edges.stageEdgeHover, 'prev');
    assert.ok(leftHoverSnap.edges.prevOpacity >= 0.94);
    assert.ok(Math.abs(leftHoverSnap.edges.nextOpacity - 0.18) <= 0.03);

    await moveMouse(idleMidSnap.stageRect.right - 85, idleMidSnap.stageRect.centerY);
    await waitFor(
      'Number(getComputedStyle(document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-edge-next\\"]")).opacity) >= 0.94'
    );
    const rightHoverSnap = await evaluate('window.__snapW97()');
    assert.equal(rightHoverSnap.edges.stageEdgeHover, 'next');
    assert.ok(rightHoverSnap.edges.nextOpacity >= 0.94);
    assert.ok(Math.abs(rightHoverSnap.edges.prevOpacity - 0.18) <= 0.03);

    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-edge-prev\\"]")'
    );
    const switchTransitionAudit = await evaluate(`(async () => {
      const sr = document.querySelector('[data-ag-media-lightbox]').shadowRoot;
      const stage = sr.querySelector('[data-stage]');
      let sawLoadingText = false;
      let maxImgNodes = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 230) {
        if ((stage.textContent || '').includes('加载中')) sawLoadingText = true;
        maxImgNodes = Math.max(maxImgNodes, stage.querySelectorAll('img').length);
        await new Promise((r) => requestAnimationFrame(r));
      }
      return {
        sawLoadingText,
        maxImgNodes,
        ghostClearedAfter: stage.querySelectorAll('.ag-lb-stage-ghost').length === 0,
        finalWidth: stage.querySelector('img')?.naturalWidth || 0
      };
    })()`);
    assert.equal(switchTransitionAudit.sawLoadingText, false);
    assert.equal(switchTransitionAudit.maxImgNodes, 1);
    assert.equal(switchTransitionAudit.ghostClearedAfter, true);
    assert.equal(switchTransitionAudit.finalWidth, 960);

    const sliderAudit = await evaluate(`(async () => {
      const sr = document.querySelector('[data-ag-media-lightbox]').shadowRoot;
      const stage = sr.querySelector('[data-stage]');
      const img = stage.querySelector('img');
      const slider = sr.querySelector('[data-testid="ag-lb-zoom-slider"]');
      const output = sr.querySelector('footer output');
      if (!slider) return { present: false };
      const initialVal = Number(slider.value);
      slider.value = '600';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      const sampled = [];
      const t0 = performance.now();
      while (performance.now() - t0 < 170) {
        sampled.push(window.__parseTransform(img.style.transform).scale);
        await new Promise((r) => requestAnimationFrame(r));
      }
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      const scaleAt600 = window.__parseTransform(img.style.transform).scale;
      const readoutAt600 = output.textContent;
      slider.value = '405';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      slider.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
      const scaleAfterSnap100 = window.__parseTransform(img.style.transform).scale;
      const valAfterSnap100 = Number(slider.value);
      return {
        present: true,
        initialVal,
        hasIntermediate: sampled.some((s) => s > 1.04 && s < 1.96),
        scaleAt600,
        readoutAt600,
        scaleAfterSnap100,
        valAfterSnap100
      };
    })()`);
    assert.equal(sliderAudit.present, true);
    assert.equal(sliderAudit.initialVal, 400);
    assert.equal(sliderAudit.hasIntermediate, true);
    assert.ok(Math.abs(sliderAudit.scaleAt600 - 2) <= 0.02);
    assert.equal(sliderAudit.readoutAt600, '200%');
    assert.ok(Math.abs(sliderAudit.scaleAfterSnap100 - 1) <= 0.01);
    assert.equal(sliderAudit.valAfterSnap100, 400);

    await moveMouse(10, 10);
    await evaluate('new Promise((r) => setTimeout(r, 180))');
    const leftStageClearSnap = await evaluate('window.__snapW97()');
    assert.equal(leftStageClearSnap.edges.stageEdgeHover, '');

    const zoomMetrics = await evaluate(`(async () => {
      const sr = document.querySelector('[data-ag-media-lightbox]').shadowRoot;
      const stage = sr.querySelector('[data-stage]');
      const img = stage.querySelector('img');
      const zoomInBtn = sr.querySelector('[data-action="zoomIn"]');
      const resetBtn = sr.querySelector('[data-action="reset"]');
      const output = sr.querySelector('footer output');

      const sampleFrames = (maxMs = 260) => new Promise((resolve) => {
        const samples = [window.__parseTransform(img.style.transform)];
        const t0 = performance.now();
        const tick = () => {
          samples.push(window.__parseTransform(img.style.transform));
          if (performance.now() - t0 < maxMs) {
            requestAnimationFrame(tick);
          } else {
            resolve(samples);
          }
        };
        requestAnimationFrame(tick);
      });

      zoomInBtn.click();
      const readoutImmediate125 = output.textContent;
      const frames125 = await sampleFrames(250);

      resetBtn.click();
      const framesReset = await sampleFrames(250);

      const sRect = stage.getBoundingClientRect();
      const anchorX = sRect.left + sRect.width * 0.62;
      const anchorY = sRect.top + sRect.height * 0.40;
      const ox = anchorX - (sRect.left + sRect.width / 2);
      const oy = anchorY - (sRect.top + sRect.height / 2);

      img.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: anchorX,
        clientY: anchorY
      }));
      const readoutImmediate200 = output.textContent;
      const framesDblIn = await sampleFrames(260);

      const worldXErrors = framesDblIn.map((f) => Math.abs(((ox - f.x) / f.scale) - ox));
      const worldYErrors = framesDblIn.map((f) => Math.abs(((oy - f.y) / f.scale) - oy));

      img.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        pointerId: 9,
        clientX: 500,
        clientY: 400
      }));
      const beforeDragTf = window.__parseTransform(img.style.transform);
      stage.dispatchEvent(new PointerEvent('pointermove', {
        bubbles: true,
        button: 0,
        buttons: 1,
        pointerType: 'mouse',
        pointerId: 9,
        clientX: 540,
        clientY: 425
      }));
      const duringDragTf = window.__parseTransform(img.style.transform);
      stage.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        button: 0,
        pointerId: 9,
        clientX: 540,
        clientY: 425
      }));

      img.dispatchEvent(new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: anchorX,
        clientY: anchorY
      }));
      const framesDblOut = await sampleFrames(260);

      for (let i = 0; i < 3; i += 1) {
        stage.dispatchEvent(new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: -100,
          deltaMode: 0,
          clientX: anchorX,
          clientY: anchorY
        }));
      }
      const readoutRapidWheel = output.textContent;
      const framesWheel = await sampleFrames(260);

      document.documentElement.setAttribute('data-ag-lite-mode', 'true');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: true } }));
      resetBtn.click();
      const liteResetImmediate = window.__parseTransform(img.style.transform);
      zoomInBtn.click();
      const liteZoomImmediate = window.__parseTransform(img.style.transform);
      resetBtn.click();
      document.documentElement.removeAttribute('data-ag-lite-mode');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: false } }));

      return {
        readoutImmediate125,
        scales125: frames125.map((f) => Number(f.scale.toFixed(4))),
        scalesReset: framesReset.map((f) => Number(f.scale.toFixed(4))),
        readoutImmediate200,
        scalesDblIn: framesDblIn.map((f) => Number(f.scale.toFixed(4))),
        maxWorldXErr: Math.max(...worldXErrors),
        maxWorldYErr: Math.max(...worldYErrors),
        dragDeltaX: Number((duringDragTf.x - beforeDragTf.x).toFixed(2)),
        dragDeltaY: Number((duringDragTf.y - beforeDragTf.y).toFixed(2)),
        scalesDblOut: framesDblOut.map((f) => Number(f.scale.toFixed(4))),
        readoutRapidWheel,
        scalesWheel: framesWheel.map((f) => Number(f.scale.toFixed(4))),
        liteResetImmediate,
        liteZoomImmediate
      };
    })()`);

    assert.equal(zoomMetrics.readoutImmediate125, '125%');
    const mid125 = zoomMetrics.scales125.filter((s) => s > 1.005 && s < 1.245);
    assert.ok(
      mid125.length >= 2,
      `Expected multi-frame smooth interpolation for 1 -> 1.25, got ${JSON.stringify(zoomMetrics.scales125)}`
    );
    assert.equal(zoomMetrics.scales125.at(-1), 1.25);

    const midReset = zoomMetrics.scalesReset.filter((s) => s > 1.005 && s < 1.245);
    assert.ok(midReset.length >= 2);
    assert.equal(zoomMetrics.scalesReset.at(-1), 1);

    assert.equal(zoomMetrics.readoutImmediate200, '200%');
    const midDblIn = zoomMetrics.scalesDblIn.filter((s) => s > 1.02 && s < 1.98);
    assert.ok(
      midDblIn.length >= 3,
      `Expected multi-frame smooth interpolation for dblclick 1 -> 2, got ${JSON.stringify(zoomMetrics.scalesDblIn)}`
    );
    assert.equal(zoomMetrics.scalesDblIn.at(-1), 2);
    assert.ok(
      zoomMetrics.maxWorldXErr < 1.5,
      `Expected cursor anchor fixed-point X error < 1.5px, got ${zoomMetrics.maxWorldXErr}`
    );
    assert.ok(
      zoomMetrics.maxWorldYErr < 1.5,
      `Expected cursor anchor fixed-point Y error < 1.5px, got ${zoomMetrics.maxWorldYErr}`
    );
    assert.equal(zoomMetrics.dragDeltaX, 40);
    assert.equal(zoomMetrics.dragDeltaY, 25);

    const midDblOut = zoomMetrics.scalesDblOut.filter((s) => s > 1.02 && s < 1.98);
    assert.ok(midDblOut.length >= 3);
    assert.equal(zoomMetrics.scalesDblOut.at(-1), 1);

    assert.equal(zoomMetrics.readoutRapidWheel, `${Math.round(Math.pow(1.12, 3) * 100)}%`);
    const midWheel = zoomMetrics.scalesWheel.filter(
      (s) => s > 1.02 && s < Math.pow(1.12, 3) - 0.01
    );
    assert.ok(midWheel.length >= 2);
    assert.ok(Math.abs(zoomMetrics.scalesWheel.at(-1) - Math.pow(1.12, 3)) <= 0.002);

    assert.equal(zoomMetrics.liteResetImmediate.scale, 1);
    assert.equal(zoomMetrics.liteZoomImmediate.scale, 1.25);

    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-fullscreen-btn\\"]")'
    );
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen === "true"'
    );
    const fsSnap = await evaluate('window.__snapW97()');
    assert.equal(fsSnap.fullscreen, 'true');
    assert.equal(fsSnap.fullscreenBtn.pressed, 'true');
    assert.equal(fsSnap.dialogStyle.boxShadow, 'none');

    await pressKey('Escape');
    await waitFor(
      'Boolean(document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog")?.open) && !document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen'
    );
    await pressKey('f');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen === "true"'
    );
    await pressKey('Escape');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen');
    await pressKey('Escape');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');

    await evaluate('window.__w97Viewer.openLocalPath("file:///mock/single-shot.png")');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 960'
    );
    const singleSnap = await evaluate('window.__snapW97()');
    assert.equal(singleSnap.headNavCount, 0);
    assert.equal(singleSnap.pageCountText, '1 / 1');
    assert.equal(singleSnap.dialogStyle.boxShadow, 'none');
    await pressKey('Escape');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');

    await evaluate('window.__w97Viewer.dispose()');

    t.diagnostic(
      `W97-S3-1 metrics: ${JSON.stringify({
        browserExe,
        dialogBoxShadow: {
          darkBlur: darkBlurSnap.dialogStyle.boxShadow,
          darkTransparent: shadowSweep.darkTransparent,
          darkFullscreen: shadowSweep.darkFullscreen,
          lightBlur: shadowSweep.lightBlur,
          lightTransparent: shadowSweep.lightTransparent,
          lightFullscreen: shadowSweep.lightFullscreen,
          darkLite: shadowSweep.darkLite,
          lightLite: shadowSweep.lightLite
        },
        darkPalette: {
          dialogBgRgb: darkBlurSnap.dialogStyle.bgRgb,
          headerRgb: darkBlurSnap.palette.headerRgb,
          stageGradRgb: darkBlurSnap.palette.stageGradRgb
        },
        lightPalette: {
          dialogBgRgb: shadowSweep.lightDialogBgRgb,
          headerRgb: shadowSweep.lightPalette.headerRgb,
          stageBgRgb: shadowSweep.lightPalette.stageBgRgb
        },
        topLeftToolbar: {
          headNavCount: darkBlurSnap.headNavCount,
          titleChildren: darkBlurSnap.titleChildrenClasses,
          copyBtnSize: [darkBlurSnap.copyBtn.width, darkBlurSnap.copyBtn.height],
          copyBtnRadius: darkBlurSnap.copyBtn.borderRadius,
          copiedTexts: copiedSnap.copiedTexts,
          fallbackCopied
        },
        bottomRightFullscreen: darkBlurSnap.fullscreenBtn,
        verticalCapsules: {
          size: [darkBlurSnap.edges.nextWidth, darkBlurSnap.edges.nextHeight],
          borderRadius: darkBlurSnap.edges.nextRadius,
          idleOpacity: darkBlurSnap.edges.nextOpacity,
          leftHoverOpacity: leftHoverSnap.edges.prevOpacity,
          rightHoverOpacity: rightHoverSnap.edges.nextOpacity
        },
        smoothZoom: {
          scales125Sample: zoomMetrics.scales125.slice(0, 6),
          scalesDblInSample: zoomMetrics.scalesDblIn.slice(0, 6),
          maxCursorAnchorErrorPx: Math.max(zoomMetrics.maxWorldXErr, zoomMetrics.maxWorldYErr),
          liteZoomImmediateScale: zoomMetrics.liteZoomImmediate.scale
        }
      })}`
    );
  }
);
