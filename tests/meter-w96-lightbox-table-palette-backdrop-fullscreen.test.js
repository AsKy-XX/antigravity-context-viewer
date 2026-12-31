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
const { validateAllLocales, PANEL_LANGUAGES } = require(
  path.join(ROOT_DIR, 'scripts', 'check-locales.js')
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

function resolveW96BrowserBinary() {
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

async function openW96HeadlessBrowser(t) {
  const browserExe = resolveW96BrowserBinary();
  if (!browserExe) {
    t.skip('No local headless Chromium or Chrome binary found');
    return null;
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-w96-lb-e2e-'));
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
  const click = async (expr) => {
    const pt = await evaluate(
      `(() => { const el = ${expr}; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`
    );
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
    const vkMap = { Escape: 27, b: 66, B: 66, f: 70, F: 70 };
    const vk = Object.hasOwn(vkMap, keyName) ? vkMap[keyName] : 0;
    const isShift = keyName === 'B' || keyName === 'F';
    const code =
      keyName === 'Escape'
        ? 'Escape'
        : keyName.toLowerCase() === 'b'
          ? 'KeyB'
          : keyName.toLowerCase() === 'f'
            ? 'KeyF'
            : '';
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

  return { browserExe, cdp, evaluate, waitFor, click, pressKey };
}

test('W96-S4-0: Lexical zero-comment, Object.hasOwn, zero added will-change, UI theme tokens, and 32-locale lightbox keys audit', () => {
  const scanOrdinaryCommentsLexical = loadLexicalCommentScanner();
  const legacyHasOwnRe = new RegExp(['\\.', 'hasOwn', 'Property\\b'].join(''));

  const strictJsFiles = [
    'src/renderer/media-lightbox.js',
    'tests/meter-lightbox-wcv-portal-overlay.test.js',
    'tests/meter-w96-lightbox-table-palette-backdrop-fullscreen.test.js'
  ];
  for (const rel of strictJsFiles) {
    const src = readRepoFile(rel);
    const hits = scanOrdinaryCommentsLexical(src).filter((hit) => hit && hit.kind !== 'string_css');
    assert.deepEqual(hits, [], `Unexpected JS comments in ${rel}: ${JSON.stringify(hits)}`);
    assert.equal(legacyHasOwnRe.test(src), false, `Disallowed legacy hasOwnProperty in ${rel}`);
  }

  const i18nAdded = extractAddedDiffLines(['src/renderer/i18n.js']);
  if (i18nAdded) {
    const i18nHits = scanOrdinaryCommentsLexical(i18nAdded).filter(
      (hit) => hit && hit.kind !== 'string_css'
    );
    assert.deepEqual(i18nHits, [], `Unexpected JS comments in added i18n.js lines`);
    assert.equal(legacyHasOwnRe.test(i18nAdded), false);
  }

  const lbAdded = extractAddedDiffLines(['src/renderer/media-lightbox.js']);
  assert.equal(
    /will-change/i.test(lbAdded),
    false,
    'Added diff in media-lightbox.js must not introduce any will-change property'
  );

  const themeFull = auditUiThemeTokens({ rootDir: ROOT_DIR, checkDocs: true });
  assert.equal(themeFull.ok, true, JSON.stringify(themeFull.violations));
  assert.equal(themeFull.violations.length, 0);

  const themeDiff = auditUiThemeDiff({ rootDir: ROOT_DIR, diffBase: 'HEAD' });
  assert.equal(themeDiff.ok, true, JSON.stringify(themeDiff.violations));
  assert.equal(themeDiff.violations.length, 0);

  const localeReport = validateAllLocales();
  assert.equal(localeReport.ok, true, JSON.stringify(localeReport));
  assert.equal(localeReport.packedLocales?.ok, true, JSON.stringify(localeReport.packedLocales));

  const requiredNewKeys = [
    'media.backdropBlur',
    'media.backdropTransparent',
    'media.backdropBlurTip',
    'media.backdropTransparentTip',
    'media.fullscreenEnter',
    'media.fullscreenExit'
  ];
  for (const langSpec of PANEL_LANGUAGES) {
    if (['zh-CN', 'zh-TW', 'en'].includes(langSpec.code)) continue;
    const bundle = JSON.parse(readRepoFile(`src/renderer/locales/${langSpec.code}.json`));
    for (const key of requiredNewKeys) {
      assert.equal(Object.hasOwn(bundle, key), true, `${langSpec.code} missing ${key}`);
      assert.ok(String(bundle[key] || '').trim().length > 0, `${langSpec.code} empty ${key}`);
      if (langSpec.nonLatinRe) {
        assert.equal(
          langSpec.nonLatinRe.test(bundle[key]),
          true,
          `Expected native script in ${langSpec.code} for ${key}, got "${bundle[key]}"`
        );
      }
    }
  }
});

test(
  'W96-S4-1: Real headless Chromium CDP verifies official table neutral palette, blur/transparent backdrop toggle + persistence, and fullscreen view + two-step Escape',
  { timeout: 60000 },
  async (t) => {
    const page = await openW96HeadlessBrowser(t);
    if (!page) return;
    const { browserExe, cdp, evaluate, waitFor, click, pressKey } = page;

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    await evaluate(readRepoFile('src/renderer/media-lightbox.js'));

    const pngA = buildValidPngBase64(320, 200, [52, 136, 246, 255]);
    const pngB = buildValidPngBase64(280, 180, [36, 178, 125, 255]);

    await evaluate(`(() => {
      localStorage.removeItem('ag_media_lightbox_backdrop_mode');
      document.documentElement.setAttribute('data-theme', 'dark');
      document.body.style.margin = '0';
      document.body.style.background = '#141414';

      const urlA = 'data:image/png;base64,' + ${JSON.stringify(pngA)};
      const urlB = 'data:image/png;base64,' + ${JSON.stringify(pngB)};
      const mediaMap = {
        'file:///mock/table-a.png': ${JSON.stringify(pngA)},
        'file:///mock/table-b.png': ${JSON.stringify(pngB)}
      };
      window.__w96Theme = 'dark';

      document.body.innerHTML = ''
        + '<section id="u-msg" data-testid="user-message" style="display:flex;gap:10px;padding:16px;">'
        + '  <img id="img-a" alt="table-a.png" width="160" height="100" src="' + urlA + '">'
        + '  <img id="img-b" alt="table-b.png" width="140" height="90" src="' + urlB + '">'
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
        'common.close': '关闭',
        'common.loading': '加载中'
      };

      window.__w96Viewer = window.AGMediaLightbox.createMediaLightbox({
        t: (k) => (Object.hasOwn(zhLabels, k) ? zhLabels[k] : k),
        mode: 'expanded',
        getTheme: () => window.__w96Theme,
        readMedia: async ({ path: p, release }) => {
          if (release) return { ok: true };
          const b64 = Object.hasOwn(mediaMap, p) ? mediaMap[p] : mediaMap['file:///mock/table-a.png'];
          return { ok: true, kind: 'image', mime: 'image/png', base64: b64, bytes: 512 };
        },
        revealFile: async () => ({ ok: true })
      });
      window.__w96Viewer.start();

      window.__parseRgb = (str) => {
        const s = String(str || '');
        const srgbM = s.match(/color\\(\\s*srgb\\s+([0-9.]+)\\s+([0-9.]+)\\s+([0-9.]+)(?:\\s*\\/\\s*([0-9.]+))?\\s*\\)/);
        if (srgbM) {
          const r = Number((Number(srgbM[1]) * 255).toFixed(3));
          const g = Number((Number(srgbM[2]) * 255).toFixed(3));
          const b = Number((Number(srgbM[3]) * 255).toFixed(3));
          const a = srgbM[4] === undefined ? 1 : Number(srgbM[4]);
          return { r, g, b, a, rbDiff: Math.abs(r - b) };
        }
        const m = s.match(/rgba?\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*,\\s*([0-9.]+)(?:\\s*,\\s*([0-9.]+))?\\s*\\)/);
        if (!m) return null;
        return {
          r: Number(m[1]),
          g: Number(m[2]),
          b: Number(m[3]),
          a: m[4] === undefined ? 1 : Number(m[4]),
          rbDiff: Math.abs(Number(m[1]) - Number(m[3]))
        };
      };

      window.__snapW96 = () => {
        const host = document.querySelector('[data-ag-media-lightbox]');
        const sr = host?.shadowRoot || null;
        if (!host || !sr) return { open: false };
        const dialog = sr.querySelector('dialog');
        const header = sr.querySelector('header');
        const stage = sr.querySelector('[data-stage]');
        const filmstrip = sr.querySelector('[data-filmstrip]');
        const dock = sr.querySelector('.ag-lb-dock');
        const footer = sr.querySelector('footer');
        const bdBtn = sr.querySelector('[data-testid="ag-lb-backdrop-toggle"]');
        const fsBtn = sr.querySelector('[data-testid="ag-lb-fullscreen-btn"]');
        const closeBtn = sr.querySelector('header [data-action="close"]');
        const dCs = getComputedStyle(dialog);
        const hCs = getComputedStyle(header);
        const sCs = getComputedStyle(stage);
        const fCs = getComputedStyle(filmstrip);
        const ftCs = getComputedStyle(footer);
        const bdCs = getComputedStyle(dialog, '::backdrop');
        const rect = dialog.getBoundingClientRect();
        const fsRect = fsBtn ? fsBtn.getBoundingClientRect() : null;
        const headerChildren = Array.from(header.children).map((el) => el.dataset.testid || el.dataset.action || el.tagName.toLowerCase());
        return {
          open: Boolean(dialog.open),
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          theme: host.dataset.theme || '',
          hostBackdropMode: host.dataset.backdropMode || '',
          dialogBackdropMode: dialog.dataset.backdropMode || '',
          storedBackdropMode: localStorage.getItem('ag_media_lightbox_backdrop_mode'),
          hostFullscreen: host.dataset.fullscreen || '',
          dialogFullscreen: dialog.dataset.fullscreen || '',
          hasHeadNav: Boolean(sr.querySelector('.ag-lb-head-nav')),
          headerOrderTail: headerChildren.slice(-2),
          rect: {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height
          },
          dialogStyle: {
            bgColor: dCs.backgroundColor,
            bgImage: dCs.backgroundImage,
            borderColor: dCs.borderTopColor,
            borderWidth: dCs.borderTopWidth,
            borderRadius: dCs.borderRadius,
            boxShadow: dCs.boxShadow
          },
          headerStyle: {
            bgColor: hCs.backgroundColor,
            rgb: window.__parseRgb(hCs.backgroundColor),
            backdropFilter: hCs.backdropFilter || hCs.webkitBackdropFilter || 'none'
          },
          stageStyle: {
            bgColor: sCs.backgroundColor,
            bgRgb: window.__parseRgb(sCs.backgroundColor),
            bgImage: sCs.backgroundImage,
            bgImageRgb: window.__parseRgb(sCs.backgroundImage),
            hasRadial: sCs.backgroundImage.includes('radial-gradient')
          },
          filmstripStyle: {
            bgColor: fCs.backgroundColor,
            rgb: window.__parseRgb(fCs.backgroundColor),
            backdropFilter: fCs.backdropFilter || fCs.webkitBackdropFilter || 'none'
          },
          footerStyle: {
            bgColor: ftCs.backgroundColor,
            rgb: window.__parseRgb(ftCs.backgroundColor)
          },
          backdropPseudo: {
            bgColor: bdCs.backgroundColor,
            backdropFilter: bdCs.backdropFilter || bdCs.webkitBackdropFilter || 'none'
          },
          backdropBtn: {
            pressed: bdBtn?.getAttribute('aria-pressed') || '',
            ariaLabel: bdBtn?.getAttribute('aria-label') || '',
            title: bdBtn?.title || '',
            shortText: bdBtn?.querySelector('.ag-lb-btn-lbl')?.textContent || '',
            hasSvg: Boolean(bdBtn?.querySelector('svg'))
          },
          fullscreenBtn: {
            pressed: fsBtn?.getAttribute('aria-pressed') || '',
            ariaLabel: fsBtn?.getAttribute('aria-label') || '',
            title: fsBtn?.title || '',
            hasSvg: Boolean(fsBtn?.querySelector('svg')),
            inDock: Boolean(dock && fsBtn && dock.contains(fsBtn)),
            closeFollowsBackdrop: closeBtn === bdBtn?.nextElementSibling,
            rightGap: fsRect ? rect.right - fsRect.right : -1,
            bottomGap: fsRect ? rect.bottom - fsRect.bottom : -1
          }
        };
      };
    })()`);

    await waitFor('document.getElementById("img-a")?.naturalWidth === 320');
    await click('document.getElementById("img-a")');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 320 && (document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog")?.getAnimations?.() || []).length === 0'
    );

    const darkSnap = await evaluate('window.__snapW96()');
    assert.equal(darkSnap.open, true);
    assert.equal(darkSnap.theme, 'dark');
    assert.equal(darkSnap.hasHeadNav, false);
    assert.equal(darkSnap.dialogStyle.boxShadow, 'none');
    assert.deepEqual(darkSnap.headerOrderTail, [
      'ag-lb-backdrop-toggle',
      'close'
    ]);
    assert.equal(darkSnap.fullscreenBtn.closeFollowsBackdrop, true);
    assert.equal(darkSnap.fullscreenBtn.inDock, true);
    assert.ok(darkSnap.fullscreenBtn.rightGap >= 8 && darkSnap.fullscreenBtn.rightGap <= 24);
    assert.ok(darkSnap.fullscreenBtn.bottomGap >= 8 && darkSnap.fullscreenBtn.bottomGap <= 28);

    assert.ok(
      darkSnap.headerStyle.rgb && darkSnap.headerStyle.rgb.rbDiff <= 3,
      `Expected neutral dark header |R-B| <= 3, got ${JSON.stringify(darkSnap.headerStyle)}`
    );
    assert.ok(
      darkSnap.stageStyle.bgRgb && darkSnap.stageStyle.bgRgb.rbDiff <= 3,
      `Expected neutral dark stage bgColor |R-B| <= 3, got ${JSON.stringify(darkSnap.stageStyle)}`
    );
    assert.ok(
      darkSnap.stageStyle.bgImageRgb && darkSnap.stageStyle.bgImageRgb.rbDiff <= 3,
      `Expected neutral dark stage gradient |R-B| <= 3, got ${JSON.stringify(darkSnap.stageStyle)}`
    );
    assert.equal(darkSnap.stageStyle.hasRadial, false);
    assert.equal(darkSnap.headerStyle.backdropFilter.includes('saturate'), false);
    assert.equal(darkSnap.filmstripStyle.backdropFilter, 'none');
    assert.ok(
      darkSnap.filmstripStyle.rgb && darkSnap.filmstripStyle.rgb.rbDiff <= 3,
      `Expected neutral dark filmstrip |R-B| <= 3, got ${JSON.stringify(darkSnap.filmstripStyle)}`
    );
    assert.ok(
      darkSnap.footerStyle.rgb && darkSnap.footerStyle.rgb.rbDiff <= 3,
      `Expected neutral dark footer |R-B| <= 3, got ${JSON.stringify(darkSnap.footerStyle)}`
    );
    assert.ok(
      darkSnap.headerStyle.rgb.r > darkSnap.stageStyle.bgImageRgb.r,
      `Expected table header bar lighter than stage body in dark mode (${darkSnap.headerStyle.rgb.r} vs ${darkSnap.stageStyle.bgImageRgb.r})`
    );

    const expectedWinW = 1280 * 0.88;
    const expectedWinH = 900 * 0.86;
    assert.ok(
      Math.abs(darkSnap.rect.width - expectedWinW) <= 2,
      `Expected normal dialog width ~${expectedWinW}px (88vw), got ${darkSnap.rect.width}`
    );
    assert.ok(
      Math.abs(darkSnap.rect.height - expectedWinH) <= 2,
      `Expected normal dialog height ~${expectedWinH}px (86vh), got ${darkSnap.rect.height}`
    );
    assert.ok(darkSnap.rect.left >= 70 && darkSnap.innerWidth - darkSnap.rect.right >= 70);
    assert.ok(darkSnap.rect.top >= 55 && darkSnap.innerHeight - darkSnap.rect.bottom >= 55);
    assert.equal(darkSnap.dialogStyle.borderRadius, '14px');

    assert.equal(darkSnap.hostBackdropMode, 'blur');
    assert.equal(darkSnap.dialogBackdropMode, 'blur');
    assert.equal(darkSnap.backdropBtn.pressed, 'false');
    assert.equal(darkSnap.backdropBtn.shortText, '模糊背景');
    assert.equal(darkSnap.backdropBtn.ariaLabel, '四周背景: 高斯模糊 (B 切换全透明)');
    assert.equal(darkSnap.backdropBtn.hasSvg, true);
    assert.ok(
      darkSnap.backdropPseudo.backdropFilter.includes('blur('),
      `Expected blurred ::backdrop by default, got ${JSON.stringify(darkSnap.backdropPseudo)}`
    );
    assert.notEqual(darkSnap.backdropPseudo.bgColor, 'rgba(0, 0, 0, 0)');

    const lightSnap = await evaluate(`(async () => {
      window.__w96Theme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
      window.__w96Viewer.setTheme('light');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const snap = window.__snapW96();
      window.__w96Theme = 'dark';
      document.documentElement.setAttribute('data-theme', 'dark');
      window.__w96Viewer.setTheme('dark');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return snap;
    })()`);
    assert.equal(lightSnap.theme, 'light');
    assert.ok(
      lightSnap.headerStyle.rgb && lightSnap.headerStyle.rgb.rbDiff <= 3,
      `Expected neutral light header |R-B| <= 3, got ${JSON.stringify(lightSnap.headerStyle)}`
    );
    assert.ok(
      lightSnap.stageStyle.bgRgb &&
        lightSnap.stageStyle.bgRgb.rbDiff <= 3 &&
        lightSnap.stageStyle.bgRgb.r >= 250,
      `Expected pure white neutral stage in light mode, got ${JSON.stringify(lightSnap.stageStyle)}`
    );
    assert.ok(
      lightSnap.headerStyle.rgb.r < lightSnap.stageStyle.bgRgb.r,
      `Expected light table header subtle off-white (< stage white), got ${lightSnap.headerStyle.rgb.r} vs ${lightSnap.stageStyle.bgRgb.r}`
    );

    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-backdrop-toggle\\"]")'
    );
    const transparentSnap = await evaluate('window.__snapW96()');
    assert.equal(transparentSnap.hostBackdropMode, 'transparent');
    assert.equal(transparentSnap.dialogBackdropMode, 'transparent');
    assert.equal(transparentSnap.storedBackdropMode, 'transparent');
    assert.equal(transparentSnap.backdropBtn.pressed, 'true');
    assert.equal(transparentSnap.backdropBtn.shortText, '透明背景');
    assert.equal(transparentSnap.backdropBtn.ariaLabel, '四周背景: 全透明 (B 切换高斯模糊)');
    assert.equal(transparentSnap.backdropPseudo.bgColor, 'rgba(0, 0, 0, 0)');
    assert.equal(transparentSnap.backdropPseudo.backdropFilter, 'none');

    await pressKey('b');
    const backToBlurViaKey = await evaluate('window.__snapW96()');
    assert.equal(backToBlurViaKey.hostBackdropMode, 'blur');
    assert.equal(backToBlurViaKey.storedBackdropMode, 'blur');
    assert.equal(backToBlurViaKey.backdropBtn.pressed, 'false');
    assert.ok(backToBlurViaKey.backdropPseudo.backdropFilter.includes('blur('));

    await pressKey('B');
    const transparentViaShiftB = await evaluate('window.__snapW96()');
    assert.equal(transparentViaShiftB.hostBackdropMode, 'transparent');
    assert.equal(transparentViaShiftB.storedBackdropMode, 'transparent');
    assert.equal(transparentViaShiftB.backdropPseudo.bgColor, 'rgba(0, 0, 0, 0)');
    assert.equal(transparentViaShiftB.backdropPseudo.backdropFilter, 'none');

    const liteTransparentAndBlur = await evaluate(`(async () => {
      document.documentElement.setAttribute('data-ag-lite-mode', 'true');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: true } }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const liteTransparent = window.__snapW96();
      return { liteTransparent };
    })()`);
    assert.equal(liteTransparentAndBlur.liteTransparent.backdropPseudo.bgColor, 'rgba(0, 0, 0, 0)');
    assert.equal(liteTransparentAndBlur.liteTransparent.backdropPseudo.backdropFilter, 'none');

    await evaluate(`(async () => {
      document.documentElement.removeAttribute('data-ag-lite-mode');
      window.dispatchEvent(new CustomEvent('ag:lite-mode-changed', { detail: { enabled: false } }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    })()`);

    await pressKey('Escape');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');

    await click('document.getElementById("img-b")');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog[open] [data-stage] img")?.naturalWidth === 280 && (document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog")?.getAnimations?.() || []).length === 0'
    );
    const persistedTransparentSnap = await evaluate('window.__snapW96()');
    assert.equal(persistedTransparentSnap.hostBackdropMode, 'transparent');
    assert.equal(persistedTransparentSnap.backdropPseudo.bgColor, 'rgba(0, 0, 0, 0)');
    assert.equal(persistedTransparentSnap.backdropPseudo.backdropFilter, 'none');

    await pressKey('b');
    const restoredBlurSnap = await evaluate('window.__snapW96()');
    assert.equal(restoredBlurSnap.hostBackdropMode, 'blur');
    assert.ok(restoredBlurSnap.backdropPseudo.backdropFilter.includes('blur('));

    assert.equal(restoredBlurSnap.hostFullscreen, '');
    assert.equal(restoredBlurSnap.fullscreenBtn.pressed, 'false');
    assert.equal(restoredBlurSnap.fullscreenBtn.ariaLabel, '全屏查看 (F)');

    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("[data-testid=\\"ag-lb-fullscreen-btn\\"]")'
    );
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen === "true"'
    );
    const fsEnterSnap = await evaluate('window.__snapW96()');
    assert.equal(fsEnterSnap.open, true);
    assert.equal(fsEnterSnap.hostFullscreen, 'true');
    assert.equal(fsEnterSnap.dialogFullscreen, 'true');
    assert.equal(fsEnterSnap.fullscreenBtn.pressed, 'true');
    assert.equal(fsEnterSnap.fullscreenBtn.ariaLabel, '退出全屏 (F)');
    assert.equal(fsEnterSnap.rect.left, 0);
    assert.equal(fsEnterSnap.rect.top, 0);
    assert.equal(fsEnterSnap.rect.width, fsEnterSnap.innerWidth);
    assert.equal(fsEnterSnap.rect.height, fsEnterSnap.innerHeight);
    assert.equal(fsEnterSnap.dialogStyle.borderRadius, '0px');
    assert.equal(fsEnterSnap.dialogStyle.borderWidth, '0px');
    assert.equal(fsEnterSnap.dialogStyle.boxShadow, 'none');

    await pressKey('f');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen');
    const fsExitViaKeySnap = await evaluate('window.__snapW96()');
    assert.equal(fsExitViaKeySnap.open, true);
    assert.equal(fsExitViaKeySnap.hostFullscreen, '');
    assert.equal(fsExitViaKeySnap.fullscreenBtn.pressed, 'false');
    assert.equal(fsExitViaKeySnap.dialogStyle.borderRadius, '14px');
    assert.ok(Math.abs(fsExitViaKeySnap.rect.width - expectedWinW) <= 2);
    assert.ok(Math.abs(fsExitViaKeySnap.rect.height - expectedWinH) <= 2);

    await pressKey('F');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen === "true"'
    );
    const fsReenterSnap = await evaluate('window.__snapW96()');
    assert.equal(Math.round(fsReenterSnap.rect.width), 1280);
    assert.equal(Math.round(fsReenterSnap.rect.height), 900);

    await pressKey('Escape');
    await waitFor(
      'Boolean(document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog")?.open) && !document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen'
    );
    const afterFirstEscapeSnap = await evaluate('window.__snapW96()');
    assert.equal(afterFirstEscapeSnap.open, true);
    assert.equal(afterFirstEscapeSnap.hostFullscreen, '');
    assert.equal(afterFirstEscapeSnap.dialogStyle.borderRadius, '14px');
    assert.ok(Math.abs(afterFirstEscapeSnap.rect.width - expectedWinW) <= 2);
    assert.ok(Math.abs(afterFirstEscapeSnap.rect.height - expectedWinH) <= 2);

    await pressKey('Escape');
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');
    const afterSecondEscapeSnap = await evaluate('window.__snapW96()');
    assert.equal(afterSecondEscapeSnap.open, false);

    await click('document.getElementById("img-a")');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.shadowRoot?.querySelector("dialog[open]")'
    );
    await pressKey('f');
    await waitFor(
      'document.querySelector("[data-ag-media-lightbox]")?.dataset?.fullscreen === "true"'
    );
    await click(
      'document.querySelector("[data-ag-media-lightbox]").shadowRoot.querySelector("header [data-action=\\"close\\"]")'
    );
    await waitFor('!document.querySelector("[data-ag-media-lightbox]")');

    await evaluate('window.__w96Viewer.dispose()');

    t.diagnostic(
      `W96-S4-1 metrics: ${JSON.stringify({
        browserExe,
        darkPalette: {
          headerBg: darkSnap.headerStyle.bgColor,
          headerRbDiff: darkSnap.headerStyle.rgb.rbDiff,
          stageBgColor: darkSnap.stageStyle.bgColor,
          stageGradient: darkSnap.stageStyle.bgImage,
          stageRbDiff: darkSnap.stageStyle.bgImageRgb.rbDiff,
          filmstripBg: darkSnap.filmstripStyle.bgColor,
          footerBg: darkSnap.footerStyle.bgColor,
          borderColor: darkSnap.dialogStyle.borderColor
        },
        lightPalette: {
          headerBg: lightSnap.headerStyle.bgColor,
          headerRbDiff: lightSnap.headerStyle.rgb.rbDiff,
          stageBgColor: lightSnap.stageStyle.bgColor,
          stageRbDiff: lightSnap.stageStyle.bgRgb.rbDiff
        },
        backdropToggle: {
          blurPseudo: darkSnap.backdropPseudo,
          transparentPseudo: transparentSnap.backdropPseudo,
          persistedStorage: transparentSnap.storedBackdropMode
        },
        geometry: {
          windowedRect: darkSnap.rect,
          windowedRadius: darkSnap.dialogStyle.borderRadius,
          fullscreenRect: fsEnterSnap.rect,
          fullscreenRadius: fsEnterSnap.dialogStyle.borderRadius,
          afterFirstEscapeOpen: afterFirstEscapeSnap.open,
          afterFirstEscapeRect: afterFirstEscapeSnap.rect,
          afterSecondEscapeOpen: afterSecondEscapeSnap.open
        }
      })}`
    );
  }
);
